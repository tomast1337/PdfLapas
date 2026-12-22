// Drop shadows and text glow: a blurred silhouette drawn under what casts it; a picture's inner shadow: the blurred
// outside of the silhouette, kept inside it and drawn over it. pdf-core's effect/mod.rs, step for step.
//
// PDF has no blur, so the effect is an image. While an object (or the glowing runs of a text box) is drawn, every
// fill, stroke and glyph run it draws is also flattened into a silhouette in the space the effect began in; the
// silhouette is rasterized (raster.ts), dilated for glow and blurred (filter.ts), and drawn as an image in the effect
// colour whose soft mask is the result, under what was drawn (pdf-core draws into a sub-stream; here the drawn
// content is moved after the effect in the page's content stream).
//
// Parameters follow LibreOffice, the visual reference (pdf-core measured them on LibreOffice 26.2 at 96 dpi):
// - outer shadow `blurRad` b: a Gaussian of sigma 0.46 b;
// - `glow rad` r: the glyphs grown by 0.45 r (50% there), then blurred with sigma 0.18 r;
// - inner shadow (pictures only): CSS's `box-shadow: inset`, as Chromium draws it, a Gaussian of sigma blur / 2.
//
// An SVG picture's `filter` is captured the same way, in colour, and run on the rasterized element (svgFilter.ts).
import { CSS_PX_PER_INCH, POINTS_PER_INCH } from "@pdflapas/model";
import { type Color, color as parseColor, px } from "#src/css";
import { currentTransform, internals } from "#src/internals";
import { apply, flatten, invert, type Matrix, multiply, type Point, type Polyline, type Segment, type StrokeStyle, scaleOf, strokeOutline } from "#src/path";
import { dilate, gaussianBlur } from "./filter";
import { composite, type Line } from "./raster";
import { filterChannel, outputChannel, type Planes, runFilter, type SvgFilter, underSource } from "./svgFilter";

const SHADOW_SIGMA_PER_BLUR = 0.46;
const GLOW_SPREAD_PER_RADIUS = 0.45;
const GLOW_SIGMA_PER_RADIUS = 0.18;
/** CSS: a shadow's blur radius is twice the Gaussian's standard deviation. */
const INNER_SHADOW_SIGMA_PER_BLUR = 0.5;
/** A Gaussian is below 0.5% of its peak past three standard deviations. */
const SIGMAS_KEPT = 3;
/** Mask samples per px: viewers interpolate the image, and a blurred edge has no detail finer than a px. */
const SAMPLES_PER_PX = 1;
/** An SVG filter's samples per px: its result may keep sharp edges (an offset or flooded copy of the element). */
const FILTER_SAMPLES_PER_PX = 2;
/** The resolution Chromium rasterizes filters at when it prints. */
const CHROMIUM_PRINT_DPI = 300;
/** The red, green, blue and alpha planes a filter works on. */
const FILTER_PLANES = 4;
/** Longest mask side; a larger silhouette is sampled more coarsely. */
const MAX_SIDE = 4096;
/**
 * Mask samples one render may blur, four masks of MAX_SIDE squared, as pdf-core's `MAX_RENDER_SAMPLES`: a mask costs
 * time in its samples, so a deck of many large shadows or glows would cost seconds of CPU. An effect past it is
 * reported and not drawn; an ordinary deck spends a few percent of it.
 */
const MAX_RENDER_SAMPLES = 4 * MAX_SIDE * MAX_SIDE;
/**
 * Silhouette edge work one render may spend, in mask rows the edges cross (compositing walks each, 211 ns a row) and
 * two rows for capturing each edge (flattening and outlining, about 400 ns): about the time MAX_RENDER_SAMPLES of
 * dilate and blur takes (132 ns a sample). The sample budget does not see edges: a shadowed path of 40 000 curves
 * (1.7 MB) made 2 million edges crossing 14 million rows, 3.9 s and +1 GB, under a mask of 224 000 samples (#448).
 */
const MAX_RENDER_EDGE_ROWS = MAX_RENDER_SAMPLES / 2;
const EDGE_CAPTURE_ROWS = 2;
/**
 * Most edges one silhouette holds, each an array kept until the mask is drawn (about 350 bytes with what flattening
 * makes): a text box of 4 000 glyphs holds about 250 000.
 */
const MAX_CAPTURE_EDGES = 500_000;
/** Curve flattening tolerance (px). */
const FLATTEN_TOLERANCE = 0.1;
const CHANNEL_MAX = 255;
const CHANNEL_INDICES = [0, 1, 2, 3] as const;
/** Luminance weights of a `<mask>`'s colours (SVG's luminance-to-alpha, sRGB). */
const LUMINANCE = [0.2125, 0.7154, 0.0721] as const;
const SHADOW = /^(\S+)\s+(\S+)\s+(\S+)\s+(.+)$/;

/** A blurred silhouette: its colour, how far it grows and blurs, its offset (px), and whether it is an inner shadow. */
export type Effect = {
    readonly color: Color;
    readonly spread: number;
    readonly sigma: number;
    readonly dx: number;
    readonly dy: number;
    readonly inner: boolean;
};

/** `<x>px <y>px <blur>px <color>`, the CSS shadow form the profile writes; invalid for anything else. */
function readShadow(value: string): { kind: "shadow"; x: number; y: number; blur: number; color: Color } | { kind: "invalid" } {
    const [, x = "", y = "", blur = "", shadowColor = ""] = SHADOW.exec(value.trim()) ?? [];
    const [dx, dy, radius, parsed] = [px(x), px(y), px(blur), parseColor(shadowColor)];

    if (dx.kind === "invalid" || dy.kind === "invalid" || radius.kind === "invalid" || parsed.kind === "invalid") {
        return { kind: "invalid" };
    }

    return { kind: "shadow", x: dx.value, y: dy.value, blur: radius.value, color: parsed.value };
}

/** An effect a CSS value states: one to draw, one that draws nothing, or a value not drawn, with the report that says why. */
export type EffectValue = { readonly kind: "effect"; readonly effect: Effect } | { readonly kind: "invisible" } | { readonly kind: "invalid"; readonly report: string };

/** The shadow a `box-shadow` (`inset` for an inner one) or `drop-shadow()` value states; invisible when transparent. */
export function shadowEffect(value: string, inner: boolean): EffectValue {
    const shadow = readShadow(value);

    if (shadow.kind === "invalid") {
        return { kind: "invalid", report: `shadow '${value}' is not '<x>px <y>px <blur>px <color>'` };
    }

    if (shadow.color.alpha <= 0) {
        return { kind: "invisible" };
    }

    return { kind: "effect", effect: { color: shadow.color, spread: 0, sigma: Math.max(shadow.blur, 0) * (inner ? INNER_SHADOW_SIGMA_PER_BLUR : SHADOW_SIGMA_PER_BLUR), dx: shadow.x, dy: shadow.y, inner } };
}

/** A run's glow from its `text-shadow` glow entry (the blur is the glow radius); invisible when transparent or without a radius. */
export function glowEffect(value: string): EffectValue {
    const glow = readShadow(value);

    if (glow.kind === "invalid") {
        return { kind: "invalid", report: `glow '${value}' is not '<x>px <y>px <blur>px <color>'` };
    }

    const radius = Math.max(glow.blur, 0);

    if (glow.color.alpha <= 0 || !(radius > 0) || !Number.isFinite(radius)) {
        return { kind: "invisible" };
    }

    return { kind: "effect", effect: { color: glow.color, spread: radius * GLOW_SPREAD_PER_RADIUS, sigma: radius * GLOW_SIGMA_PER_RADIUS, dx: 0, dy: 0, inner: false } };
}

export function sameEffect(a: Effect, b: Effect): boolean {
    return a.spread === b.spread && a.sigma === b.sigma && a.dx === b.dx && a.dy === b.dy && a.inner === b.inner && a.color.alpha === b.color.alpha && a.color.rgb.every((channel, index) => channel === b.color.rgb[index]);
}

/** A picture's alpha channel, row by row, which weighs its silhouette where a shadow samples it. */
export type Alpha = { readonly width: number; readonly height: number; readonly data: Uint8Array };

/**
 * An `Alpha` and the map onto its pixels: from user space when passed to `fill`, from the capture's when captured. With
 * `rgb` (three sRGB bytes a pixel), it colours what it weighs, for a filter that reads colours: a picture's or a
 * gradient's.
 */
export type Texture = { readonly alpha: Alpha; readonly toPixels: Matrix; readonly rgb?: Uint8Array };

/**
 * A group of an SVG element's content under a filter, which the filter sees as SVG composites it: clipped by the clip
 * outlines given in it (ranges of the capture's `clipLines`), masked by the mask group opened in it, and faded by its
 * opacity. A mask group (`role: "mask"`) holds a `<mask>`'s content.
 */
type Group = { readonly role: "content" | "mask"; readonly clips: { readonly start: number; readonly end: number }[]; opacity: number; mask: "luminance" | "alpha" | "none" };

/** What a capture saw, in drawing order: a shape (by index), or a group opening or closing. */
type CaptureEvent = { readonly kind: "shape"; readonly shape: number } | { readonly kind: "open"; readonly group: Group } | { readonly kind: "close"; readonly group: Group };

/** The silhouette of what is drawn while a capture is active, in the user space it began in (px). */
type Capture = {
    /** Glow captures take only the glyph runs with this glow; shadow captures (undefined) take everything. */
    readonly glow: Effect | undefined;
    /** From device space back to the capture's user space. */
    readonly inverse: Matrix;
    readonly lines: Line[];
    /** Each drawn outline: its lines, its colour (which only a filter reads) and the texture that weighs it. */
    readonly shapes: { start: number; end: number; color: Color; texture: Texture | undefined }[];
    /** Why capturing stopped, if it did: the silhouette passed MAX_CAPTURE_EDGES, or the render's MAX_RENDER_EDGE_ROWS. */
    over: "edges" | "budget" | undefined;
    /** The box [x0, y0, x1, y1] of the geometry drawn, strokes left out (SVG's bounding box), which a filter region may span. */
    readonly box: [number, number, number, number];
    /** Clip outlines' edges, apart from the silhouette's: only a filter's groups read them. */
    readonly clipLines: Line[];
    readonly events: CaptureEvent[];
    /** The groups open now, innermost last. */
    readonly open: Group[];
};

/** An effect ready to draw: its colour and mask (three bytes and one alpha byte per sample), size in samples, and box in user space (px). */
type EffectImage = {
    readonly rgb: Uint8Array;
    readonly alpha: Uint8Array;
    readonly w: number;
    readonly h: number;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
};

/** The captures in progress (innermost last) for one document. */
export class Effects {
    readonly #active: Capture[] = [];
    #paused: Capture[] = [];
    #images = 0;
    /** Mask samples spent in this render, against MAX_RENDER_SAMPLES. */
    #samples = 0;
    /** Edge work spent in this render, against MAX_RENDER_EDGE_ROWS. */
    #edgeRows = 0;

    capturing(): boolean {
        return this.#active.length > 0;
    }

    /** Stops capturing until `resume`: for drawing whose silhouette was captured as a whole. */
    pause(): void {
        this.#paused = this.#active.splice(0);
    }

    resume(): void {
        this.#active.push(...this.#paused.splice(0));
    }

    /**
     * Adds the area `segments` fill (user space of `doc` now) in `color` to the captures that take it, weighed by
     * `texture`'s alpha (a picture's, for the shadow it casts) when given.
     */
    fill(doc: PDFKit.PDFDocument, segments: readonly Segment[], color: Color, glow?: Effect, texture?: Texture): void {
        this.#add(doc, segments, color, glow, lines => lines.map(line => line.points), texture);
    }

    /** Adds the area `segments` stroked with `style` paints, as `fill` does. */
    stroke(doc: PDFKit.PDFDocument, segments: readonly Segment[], style: StrokeStyle, color: Color, texture?: Texture): void {
        this.#add(doc, segments, color, undefined, (lines, scale) => strokeOutline(lines, { ...style, width: style.width * scale, ...(style.dashes ? { dashes: style.dashes.map(length => length * scale) } : {}) }), texture);
    }

    /** Opens a group of content (or of a `<mask>`'s content) in each capture, for a filter to composite as SVG does. */
    openGroup(role: "content" | "mask"): void {
        for (const capture of this.#active) {
            const group: Group = { role, clips: [], opacity: 1, mask: "none" };

            capture.open.push(group);
            capture.events.push({ kind: "open", group });
        }
    }

    /** Clips the innermost open group by the area `segments` enclose (nonzero, user space of `doc` now). */
    clip(doc: PDFKit.PDFDocument, segments: readonly Segment[]): void {
        const ctm = currentTransform(doc);

        for (const capture of this.#active) {
            const group = capture.open.at(-1);

            if (!group || capture.over) {
                continue;
            }

            const flat = flatten(segments, multiply(ctm, capture.inverse), FLATTEN_TOLERANCE, MAX_CAPTURE_EDGES - capture.clipLines.length);

            if (flat.kind === "too-many") {
                capture.over = "edges";
                continue;
            }

            const start = capture.clipLines.length;

            for (const { points } of flat.lines) {
                for (const [index, [ax, ay]] of points.entries()) {
                    const [bx, by] = points[(index + 1) % points.length] ?? [ax, ay];

                    capture.clipLines.push([ax, ay, bx, by]);
                }
            }

            group.clips.push({ start, end: capture.clipLines.length });
        }
    }

    /** Closes the innermost open group: faded by `opacity`, masked by its mask group's luminance or alpha. */
    closeGroup(opacity: number, mask: "luminance" | "alpha" | "none"): void {
        for (const capture of this.#active) {
            const group = capture.open.pop();

            if (group) {
                group.opacity = opacity;
                group.mask = mask;
                capture.events.push({ kind: "close", group });
            }
        }
    }

    /** Flattens `segments` into each capture that takes `glow`, as the closed outlines `outline` makes of them. */
    #add(doc: PDFKit.PDFDocument, segments: readonly Segment[], color: Color, glow: Effect | undefined, outline: (lines: Polyline[], scale: number) => readonly (readonly Point[])[], texture?: Texture): void {
        if (!this.#active.length) {
            return;
        }

        const ctm = currentTransform(doc);

        for (const capture of this.#active) {
            if (capture.over || (capture.glow && (!glow || !sameEffect(capture.glow, glow)))) {
                continue;
            }

            const affine = multiply(ctm, capture.inverse);
            // The mask is at most MAX_SIDE samples across, so detail finer than extent / MAX_SIDE is lost anyway;
            // flattening a huge path at a fixed tolerance would push billions of lines. The box of `segments`' points
            // and control points mapped by `affine`:
            let [x0, y0, x1, y1] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];

            for (const segment of segments) {
                for (let index = 1; index + 1 < segment.length; index += 2) {
                    const [x, y] = apply(affine, segment[index] as number, segment[index + 1] as number); // `as`: odd indices of a segment are coordinates

                    [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
                }
            }

            if (!Number.isFinite(x1 - x0) || !Number.isFinite(y1 - y0)) {
                continue;
            }

            const tolerance = Math.max(FLATTEN_TOLERANCE, Math.max(x1 - x0, y1 - y0) / MAX_SIDE);
            const start = capture.lines.length;
            // Each point flattened makes an edge at least.
            const flat = flatten(segments, affine, tolerance, MAX_CAPTURE_EDGES - start);

            if (flat.kind === "too-many") {
                capture.over = "edges";
                continue;
            }

            for (const { points } of flat.lines) {
                for (const [x, y] of points) {
                    const box = capture.box;

                    [box[0], box[1], box[2], box[3]] = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
                }
            }

            for (const polygon of outline(flat.lines, scaleOf(affine))) {
                for (const [index, [ax, ay]] of polygon.entries()) {
                    const [bx, by] = polygon[(index + 1) % polygon.length] ?? [ax, ay];

                    if (ax !== bx || ay !== by) {
                        capture.lines.push([ax, ay, bx, by]);
                    }
                }
            }

            const added = capture.lines.length - start;

            if (capture.lines.length > MAX_CAPTURE_EDGES || this.#edgeRows + added * EDGE_CAPTURE_ROWS > MAX_RENDER_EDGE_ROWS) {
                capture.over = capture.lines.length > MAX_CAPTURE_EDGES ? "edges" : "budget";
                capture.lines.length = 0;
                continue;
            }

            this.#edgeRows += added * EDGE_CAPTURE_ROWS;

            if (capture.lines.length > start) {
                const back = texture && invert(affine);
                const weight = texture && back?.kind === "inverse" ? { alpha: texture.alpha, toPixels: multiply(back.matrix, texture.toPixels) } : undefined;

                capture.events.push({ kind: "shape", shape: capture.shapes.length });
                capture.shapes.push({ start, end: capture.lines.length, color: { ...color, alpha: Math.min(Math.max(color.alpha, 0), 1) }, texture: weight && texture?.rgb ? { ...weight, rgb: texture.rgb } : weight });
            }
        }
    }

    /**
     * Runs `draw` while capturing the silhouette of what it draws (only the glyph runs glowing with `effect` when
     * `glowing`), then puts `effect` under it (over it for an inner shadow). `opacity` is the object's. Returns what
     * `draw` returns.
     */
    under<T>(doc: PDFKit.PDFDocument, effect: Effect, glowing: boolean, opacity: number, report: (what: string) => void, draw: () => T): T {
        const content = internals(doc).page.content.buffer;
        const contentStart = content.length;
        const inverse = invert(currentTransform(doc));

        if (inverse.kind === "singular") {
            report("an effect on a degenerate transform is not drawn");

            return draw();
        }

        this.#active.push({
            glow: glowing ? effect : undefined,
            inverse: inverse.matrix,
            lines: [],
            shapes: [],
            over: undefined,
            box: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
            clipLines: [],
            events: [],
            open: [],
        });
        const result = draw();
        // Ends the innermost capture and rasterizes its silhouette into the effect's mask (pdf-core's
        // `Effects::render`); nothing is drawn when nothing was captured.
        const capture = this.#active.pop();

        if (capture?.over === "edges") {
            report(`a shadow or glow whose outline has more than ${MAX_CAPTURE_EDGES} edges is not rendered`);

            return result;
        }

        if (capture?.over === "budget") {
            report(`shadows and glows past ${MAX_RENDER_EDGE_ROWS} mask rows of outline edges per render not rendered`);

            return result;
        }

        if (!capture || !capture.lines.length) {
            return result;
        }

        let [x0, y0, x1, y1] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];

        for (const [ax, ay, bx, by] of capture.lines) {
            [x0, y0, x1, y1] = [Math.min(x0, ax, bx), Math.min(y0, ay, by), Math.max(x1, ax, bx), Math.max(y1, ay, by)];
        }

        // An inner shadow is cast by the outside of the offset silhouette: the mask keeps 3 sigma of it around the
        // silhouette, so the blur's zero past the mask edge never reaches inside.
        const reach = effect.inner ? Math.max(Math.abs(effect.dx), Math.abs(effect.dy)) : 0;
        const margin = effect.spread + SIGMAS_KEPT * effect.sigma + reach + 1;

        [x0, y0, x1, y1] = [x0 - margin, y0 - margin, x1 + margin, y1 + margin];
        const [areaWidth, areaHeight] = [x1 - x0, y1 - y0];

        if (!(Number.isFinite(areaWidth) && Number.isFinite(areaHeight) && areaWidth > 0 && areaHeight > 0)) {
            return result;
        }

        const scale = Math.min(SAMPLES_PER_PX, MAX_SIDE / Math.max(areaWidth, areaHeight));
        const [w, h] = [Math.ceil(areaWidth * scale), Math.ceil(areaHeight * scale)];
        // The mask rows the edges cross, which compositing walks.
        let rows = 0;

        for (const [, ay, , by] of capture.lines) {
            rows += Math.min(Math.ceil(Math.abs(by - ay) * scale) + 1, h);
        }

        // An inner shadow composites its offset copy too.
        const edgeRows = rows * (effect.inner ? 2 : 1);

        if (this.#samples + w * h > MAX_RENDER_SAMPLES) {
            report(`shadows and glows past ${MAX_RENDER_SAMPLES} mask samples per render not rendered`);

            return result;
        }

        if (!(this.#edgeRows + edgeRows <= MAX_RENDER_EDGE_ROWS)) {
            report(`shadows and glows past ${MAX_RENDER_EDGE_ROWS} mask rows of outline edges per render not rendered`);

            return result;
        }

        this.#samples += w * h;
        this.#edgeRows += edgeRows;
        const toMask =
            (dx: number, dy: number) =>
            (line: Line): Line => [(line[0] - x0) * scale + dx, (line[1] - y0) * scale + dy, (line[2] - x0) * scale + dx, (line[3] - y0) * scale + dy];
        const cells = new Float32Array(w * h + 2);
        const mask = new Float32Array(w * h);
        const lines = capture.lines.map(toMask(0, 0));

        for (const shape of capture.shapes) {
            composite(lines.slice(shape.start, shape.end), sampleWeight(shape, w, scale, x0, y0), w, h, cells, mask);
        }

        if (effect.inner) {
            // The outside of the silhouette moved by the offset, blurred, kept inside the silhouette. The moved
            // silhouette is opaque, so a translucent picture still has no outside within it.
            const moved = capture.lines.map(toMask(effect.dx * scale, effect.dy * scale));
            const offset = new Float32Array(w * h);

            for (const { start, end } of capture.shapes) {
                composite(moved.slice(start, end), () => 1, w, h, cells, offset);
            }

            gaussianBlur(offset, w, h, effect.sigma * scale);
            for (let index = 0; index < mask.length; index++) {
                mask[index] = (mask[index] ?? 0) * (1 - (offset[index] ?? 0));
            }
        } else {
            dilate(mask, w, h, effect.spread * scale);
            gaussianBlur(mask, w, h, effect.sigma * scale);
        }

        const alpha = Uint8Array.from(mask, value => Math.round(value * effect.color.alpha * CHANNEL_MAX));

        if (alpha.every(value => value === 0)) {
            return result;
        }

        // An inner shadow's offset is in its mask already.
        const [dx, dy] = effect.inner ? [0, 0] : [effect.dx, effect.dy];
        const drawn = effect.inner ? [] : content.splice(contentStart);
        const rgb = new Uint8Array(w * h * 3);

        for (let index = 0; index < rgb.length; index += 3) {
            rgb.set(effect.color.rgb, index);
        }

        this.#image(doc, { rgb, alpha, w, h, x: x0 + dx, y: y0 + dy, width: w / scale, height: h / scale }, opacity);
        content.push(...drawn);

        return result;
    }

    /**
     * Runs `draw` (an SVG element, in its user space now) while capturing what it draws in colour, then draws `filter`'s
     * result in its place, as Chromium filters it: rasterized into the filter region at FILTER_SAMPLES_PER_PX and drawn
     * as a soft-masked image faded by `opacity`. The element's own drawing, when the filter paints it unchanged on top
     * (a drop shadow's element), stays vector, clipped to the region. The content's groups (openGroup) are composited
     * as SVG composites them. Outer captures take nothing of the drawing; a filter inside another (`nested`) gives the
     * outer capture its result, as a picture in its colours.
     */
    filter(doc: PDFKit.PDFDocument, filter: SvgFilter, opacity: number, nested: boolean, report: (what: string) => void, draw: () => void): void {
        const content = internals(doc).page.content.buffer;
        const contentStart = content.length;
        const ctm = currentTransform(doc);
        const inverse = invert(ctm);

        // A degenerate transform shows nothing, filtered or not.
        if (inverse.kind === "singular") {
            draw();

            return;
        }

        const outer = this.#active.splice(0);

        this.#active.push({
            glow: undefined,
            inverse: inverse.matrix,
            lines: [],
            shapes: [],
            over: undefined,
            box: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
            clipLines: [],
            events: [],
            open: [],
        });
        draw();
        const capture = this.#active.pop();

        this.#active.push(...outer);
        if (!capture || capture.over) {
            report(`an SVG filter on an element whose outline has more than ${MAX_CAPTURE_EDGES} edges, or past ${MAX_RENDER_EDGE_ROWS} mask rows of outline edges per render, is not drawn; the element is drawn without it`);

            return;
        }

        // SVG's bounding box: the geometry's, strokes left out.
        const [bx0, by0, bx1, by1] = capture.box;
        const { region } = filter;
        const [x0, y0, width, height] = region.boundingBox ? [bx0 + region.x * (bx1 - bx0), by0 + region.y * (by1 - by0), region.width * (bx1 - bx0), region.height * (by1 - by0)] : [region.x, region.y, region.width, region.height];

        // An empty filter region (or the empty box of an element that paints nothing) shows nothing.
        if (!(Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0)) {
            content.splice(contentStart);

            return;
        }

        const scale = Math.min((FILTER_SAMPLES_PER_PX * scaleOf(ctm) * CSS_PX_PER_INCH) / POINTS_PER_INCH, MAX_SIDE / Math.max(width, height));
        const [w, h] = [Math.ceil(width * scale), Math.ceil(height * scale)];
        const toSamples = (line: Line): Line => [(line[0] - x0) * scale, (line[1] - y0) * scale, (line[2] - x0) * scale, (line[3] - y0) * scale];
        let [rows, groups] = [0, 0];

        for (const [, ay, , by] of [...capture.lines, ...capture.clipLines]) {
            rows += Math.min(Math.ceil(Math.abs(by - ay) * scale) + 1, h);
        }

        for (const event of capture.events) {
            groups += event.kind === "open" ? 1 : 0;
        }

        // Four planes, each worth a shadow's mask, for the element and for each group of its content.
        if (this.#samples + FILTER_PLANES * w * h * (1 + groups) > MAX_RENDER_SAMPLES || !(this.#edgeRows + rows <= MAX_RENDER_EDGE_ROWS)) {
            report(`SVG filters, shadows and glows past ${MAX_RENDER_SAMPLES} mask samples or ${MAX_RENDER_EDGE_ROWS} mask rows of outline edges per render are not drawn; the element is drawn without its filter`);

            return;
        }

        this.#samples += FILTER_PLANES * w * h * (1 + groups);
        this.#edgeRows += rows;
        const planes = (): Planes => [new Float32Array(w * h), new Float32Array(w * h), new Float32Array(w * h), new Float32Array(w * h)];
        // SourceGraphic: each shape's coverage in its colour (or its texture's) over what is below it, each group
        // composited over what was below it once closed.
        const source = planes();
        const cells = new Float32Array(w * h + 2);
        const coverage = new Float32Array(w * h);
        const lines = capture.lines.map(toSamples);
        const channel = new Float32Array(CHANNEL_MAX + 1);

        // Chromium paints the element in sRGB, then filters it in the filter's colour space.
        for (let value = 0; value <= CHANNEL_MAX; value++) {
            channel[value] = value / CHANNEL_MAX;
        }

        const stack: { readonly planes: Planes; mask: Planes | undefined }[] = [{ planes: source, mask: undefined }];

        for (const event of capture.events) {
            const top = stack.at(-1) ?? { planes: source, mask: undefined };

            if (event.kind === "open") {
                stack.push({ planes: planes(), mask: undefined });
                continue;
            }

            if (event.kind === "close") {
                const closed = stack.length > 1 ? stack.pop() : undefined;
                const below = stack.at(-1);

                if (!closed || !below) {
                    continue;
                }

                if (event.group.role === "mask") {
                    below.mask = closed.planes;
                    continue;
                }

                // Its weight at each sample: its clip outlines' coverage, its mask's luminance or alpha, its opacity.
                const weight = new Float32Array(w * h).fill(event.group.opacity);

                for (const { start, end } of event.group.clips) {
                    composite(capture.clipLines.slice(start, end).map(toSamples), () => 1, w, h, cells, coverage);
                    for (let index = 0; index < weight.length; index++) {
                        weight[index] = (weight[index] ?? 0) * (coverage[index] ?? 0);
                        coverage[index] = 0;
                    }
                }

                if (event.group.mask !== "none") {
                    const [mr, mg, mb, ma] = closed.mask ?? planes();

                    for (let index = 0; index < weight.length; index++) {
                        // A luminance mask's luminance (of its premultiplied sRGB colours) is its colours' times its alpha.
                        const value = event.group.mask === "alpha" ? (ma[index] ?? 0) : LUMINANCE[0] * (mr[index] ?? 0) + LUMINANCE[1] * (mg[index] ?? 0) + LUMINANCE[2] * (mb[index] ?? 0);

                        weight[index] = (weight[index] ?? 0) * value;
                    }
                }

                const [r, g, b, a] = closed.planes;

                for (let index = 0; index < weight.length; index++) {
                    const k = weight[index] ?? 0;
                    const keep = 1 - (a[index] ?? 0) * k;

                    below.planes[0][index] = (r[index] ?? 0) * k + (below.planes[0][index] ?? 0) * keep;
                    below.planes[1][index] = (g[index] ?? 0) * k + (below.planes[1][index] ?? 0) * keep;
                    below.planes[2][index] = (b[index] ?? 0) * k + (below.planes[2][index] ?? 0) * keep;
                    below.planes[3][index] = (a[index] ?? 0) * k + (below.planes[3][index] ?? 0) * keep;
                }

                continue;
            }

            const shape = capture.shapes[event.shape];

            if (!shape) {
                continue;
            }

            const outline = lines.slice(shape.start, shape.end);
            const [r, g, b] = shape.color.rgb;
            const color = [channel[r] ?? 0, channel[g] ?? 0, channel[b] ?? 0, 1];
            const texture = shape.texture?.rgb ? shape.texture : undefined;
            let [first, last] = [h, 0];

            for (const [, ay, , by] of outline) {
                [first, last] = [Math.min(first, Math.floor(Math.min(ay, by))), Math.max(last, Math.ceil(Math.max(ay, by)))];
            }

            composite(outline, sampleWeight(shape, w, scale, x0, y0), w, h, cells, coverage);
            // The rows compositing wrote, then left for the next shape.
            for (let index = Math.max(first, 0) * w; index < Math.min(last, h) * w; index++) {
                const c = coverage[index] ?? 0;

                coverage[index] = 0;
                if (texture?.rgb && c > 0) {
                    const pixel = texel(texture, w, scale, x0, y0, index);

                    color[0] = channel[texture.rgb[pixel * 3] ?? 0] ?? 0;
                    color[1] = channel[texture.rgb[pixel * 3 + 1] ?? 0] ?? 0;
                    color[2] = channel[texture.rgb[pixel * 3 + 2] ?? 0] ?? 0;
                }

                for (const [index_, plane] of top.planes.entries()) {
                    plane[index] = (color[index_] ?? 0) * c + (plane[index] ?? 0) * (1 - c);
                }
            }
        }

        if (filter.linearRgb) {
            const [red, green, blue, alphaPlane] = source;

            for (let index = 0; index < w * h; index++) {
                const a = alphaPlane[index] ?? 0;

                if (a > 0) {
                    red[index] = filterChannel(((red[index] ?? 0) / a) * CHANNEL_MAX, true) * a;
                    green[index] = filterChannel(((green[index] ?? 0) / a) * CHANNEL_MAX, true) * a;
                    blue[index] = filterChannel(((blue[index] ?? 0) / a) * CHANNEL_MAX, true) * a;
                }
            }
        }

        const { primitives, sourceOnTop } = underSource(filter.primitives);
        // Samples per device pixel of Chromium's print, which its convolution steps by.
        const pixel = (scale * POINTS_PER_INCH) / (scaleOf(ctm) * CHROMIUM_PRINT_DPI);
        const result = runFilter(primitives, filter.linearRgb, source, w, h, scale, { x: x0, y: y0, pixel, subregions: filter.subregions });
        // The image of `image`: unpremultiplied sRGB bytes and its alpha.
        const bytes = (image: Planes) => {
            const [red, green, blue, alphaPlane] = image;
            const alpha = Uint8Array.from(alphaPlane, value => Math.round(Math.min(Math.max(value, 0), 1) * CHANNEL_MAX));
            const rgb = new Uint8Array(w * h * 3);

            for (let index = 0; index < alphaPlane.length; index++) {
                const a = alphaPlane[index] ?? 0;

                if (a > 0) {
                    rgb[index * 3] = outputChannel((red[index] ?? 0) / a, filter.linearRgb);
                    rgb[index * 3 + 1] = outputChannel((green[index] ?? 0) / a, filter.linearRgb);
                    rgb[index * 3 + 2] = outputChannel((blue[index] ?? 0) / a, filter.linearRgb);
                }
            }

            return { rgb, alpha };
        };
        const { rgb, alpha } = bytes(result);
        const drawn = content.splice(contentStart);

        if (alpha.some(value => value > 0)) {
            this.#image(doc, { rgb, alpha, w, h, x: x0, y: y0, width: w / scale, height: h / scale }, opacity);
        }

        if (sourceOnTop) {
            doc.save();
            doc.rect(x0, y0, width, height).clip();
            content.push(...drawn);
            doc.restore();
        }

        // What an outer filter reads of this one: its result, with the element on top when it is.
        if (nested && this.#active.length) {
            let seen = result;

            if (sourceOnTop) {
                seen = planes();
                for (let index = 0; index < w * h; index++) {
                    const keep = 1 - (source[3][index] ?? 0);

                    for (const plane of CHANNEL_INDICES) {
                        seen[plane][index] = (source[plane][index] ?? 0) + (result[plane][index] ?? 0) * keep;
                    }
                }
            }

            const image = sourceOnTop ? bytes(seen) : { rgb, alpha };

            this.fill(doc, [["M", x0, y0], ["L", x0 + w / scale, y0], ["L", x0 + w / scale, y0 + h / scale], ["L", x0, y0 + h / scale], ["Z"]], { rgb: [0, 0, 0], alpha: 1 }, undefined, {
                alpha: { width: w, height: h, data: image.alpha },
                rgb: image.rgb,
                toPixels: [scale, 0, 0, scale, -x0 * scale, -y0 * scale],
            });
        }
    }

    /** Draws `image` (an image XObject whose soft mask is its alpha) faded by `opacity`. */
    #image(doc: PDFKit.PDFDocument, image: EffectImage, opacity: number): void {
        const pdf = internals(doc);
        const maskImage = pdf.ref({ Type: "XObject", Subtype: "Image", Width: image.w, Height: image.h, BitsPerComponent: 8, ColorSpace: "DeviceGray", Decode: [0, 1] });

        maskImage.end(image.alpha);
        // Interpolate, as krilla writes pdf-core's effect images: the mask is sampled at one or two samples per px.
        const xobject = pdf.ref({ Type: "XObject", Subtype: "Image", Width: image.w, Height: image.h, BitsPerComponent: 8, ColorSpace: "DeviceRGB", Interpolate: true, SMask: maskImage });

        xobject.end(image.rgb);
        const name = `FX${++this.#images}`;

        pdf.page.xobjects[name] = xobject;
        doc.save();
        if (opacity < 1) {
            doc.fillOpacity(opacity);
        }

        doc.transform(image.width, 0, 0, -image.height, image.x, image.y + image.height);
        pdf.addContent(`/${name} Do`);
        doc.restore();
    }
}

/** The texture pixel under mask sample `index`'s centre, or -1 outside the picture. */
function texel(texture: Texture, w: number, scale: number, x0: number, y0: number, index: number): number {
    const [px, py] = apply(texture.toPixels, ((index % w) + 0.5) / scale + x0, (Math.floor(index / w) + 0.5) / scale + y0);
    const [x, y] = [Math.floor(px), Math.floor(py)];

    return x >= 0 && y >= 0 && x < texture.alpha.width && y < texture.alpha.height ? y * texture.alpha.width + x : -1;
}

/** A captured shape's weight at each mask sample: its alpha, times its texture's pixel under the sample's centre (0 outside the picture). */
function sampleWeight(shape: { readonly color: Color; readonly texture: Texture | undefined }, w: number, scale: number, x0: number, y0: number): (index: number) => number {
    const { color, texture } = shape;

    return (index: number) => {
        if (!texture) {
            return color.alpha;
        }

        const pixel = texel(texture, w, scale, x0, y0, index);

        return pixel < 0 ? 0 : (color.alpha * (texture.alpha.data[pixel] ?? 0)) / CHANNEL_MAX;
    };
}
