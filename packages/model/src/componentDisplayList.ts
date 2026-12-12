// The component display list (#871): the laid-out drawing operations @pdflapas/wasm exports for a deck's components
// and for a paginated document's pages (crates/pdf-core/src/display_list.rs writes it), which PDFKit draws. Read and
// checked here, where it enters TypeScript: everything past readComponentDisplayList() and readDocumentDisplayList()
// may trust its shape.
import { MAX_ELEMENT_DEPTH } from "./elementDepth";

/** The format version this reader takes; the writer's `display_list::VERSION`. */
export const COMPONENT_DISPLAY_LIST_VERSION = 1;

/** An RGB colour (0-255 each) and its alpha (0-1). */
export type DisplayListColor = readonly [number, number, number, number];

/** A face a text run names by its index in `ComponentDisplayList.faces`. */
export type DisplayListFace =
    /** Face `index` (0 unless a TTC) of the renderer's font file `file`, counted in the order the fonts were given; `family` is the family it was found under. */
    | { readonly kind: "file"; readonly file: number; readonly index: number; readonly family: string }
    /** The `font`th `@font-face` font of the deck's `<style id="pdflapas-fonts">`, of the family `family`. */
    | { readonly kind: "embedded"; readonly font: number; readonly family: string };

/** A glyph: id, advance to the next pen, x and y offset from its pen (px, right and down), and the UTF-16 range of the run's text it shows. */
export type DisplayListGlyph = readonly [id: number, advance: number, dx: number, dy: number, start: number, end: number];

/** One drawing operation, in paint order; lengths in px from the component box's top-left corner. */
export type DisplayListOp =
    /** `path` (SVG path data: M, L, C, Q and Z, absolute) filled. */
    | { readonly kind: "fill"; readonly path: string; readonly evenOdd: boolean; readonly color: DisplayListColor }
    /** `path` stroked `width` wide, with butt caps and mitred joins: a box's square border of one width all round. */
    | { readonly kind: "stroke"; readonly path: string; readonly width: number; readonly color: DisplayListColor }
    /** `ops` drawn as one group at `opacity`. */
    | { readonly kind: "opacity"; readonly opacity: number; readonly ops: readonly DisplayListOp[] }
    /** `ops` clipped to `path` (nonzero). */
    | { readonly kind: "clip"; readonly path: string; readonly ops: readonly DisplayListOp[] }
    /**
     * A shaped run: `glyphs` in face `face` at `size` px from the pen at `x` on the baseline at `y`. `embolden` is the
     * width of a stroke around the glyphs (synthetic bold, 0 for none); `skew` the shear to the right per px above
     * the baseline (synthetic italic, 0 for none).
     */
    | {
          readonly kind: "text";
          readonly face: number;
          readonly size: number;
          readonly x: number;
          readonly y: number;
          readonly color: DisplayListColor;
          readonly text: string;
          readonly glyphs: readonly DisplayListGlyph[];
          readonly embolden: number;
          readonly skew: number;
      }
    /**
     * The picture of `src`, a base64 data URI (PNG, JPEG, GIF, WebP or SVG), drawn over the rectangle at `x, y`, `width`
     * by `height`: a component's `<img>`, or its inline `<svg>` as an SVG image.
     */
    | { readonly kind: "image"; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly src: string }
    /**
     * `path` (nonzero) filled with a linear gradient from `x1, y1` (offset 0) to `x2, y2` (offset 1), padded past both
     * ends with their colours.
     */
    | {
          readonly kind: "linearGradient";
          readonly x1: number;
          readonly y1: number;
          readonly x2: number;
          readonly y2: number;
          readonly path: string;
          readonly stops: readonly DisplayListStop[];
      }
    /**
     * `path` (nonzero) filled with a radial gradient from the centre `cx, cy` (offset 0) to the ellipse of radii `rx`
     * and `ry` (offset 1), padded past it with the last colour.
     */
    | {
          readonly kind: "radialGradient";
          readonly cx: number;
          readonly cy: number;
          readonly rx: number;
          readonly ry: number;
          readonly path: string;
          readonly stops: readonly DisplayListStop[];
      }
    /** `ops` drawn through the affine `matrix` [a, b, c, d, e, f] (x' = a x + c y + e, y' = b x + d y + f). */
    | { readonly kind: "transform"; readonly matrix: readonly [number, number, number, number, number, number]; readonly ops: readonly DisplayListOp[] }
    /**
     * A blurred shadow: `color` through the `width` x `height` px mask `alpha` (base64, one byte of coverage per px, row
     * by row from the top), its top-left corner at the whole px `x, y`.
     */
    | { readonly kind: "shadow"; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly color: DisplayListColor; readonly alpha: string };

/** A gradient stop: its offset (0-1, ascending) and colour; two stops at one offset make a hard edge. */
export type DisplayListStop = readonly [offset: number, r: number, g: number, b: number, a: number];

/** One component: its box in slide px and its operations, clipped to the box. */
export type DisplayListComponent = { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly ops: readonly DisplayListOp[] };

/** Every component of a deck, in document order, and the faces their runs are drawn in. */
export type ComponentDisplayList = { readonly version: typeof COMPONENT_DISPLAY_LIST_VERSION; readonly faces: readonly DisplayListFace[]; readonly components: readonly DisplayListComponent[] };

export type ReadComponentDisplayList = { readonly kind: "list"; readonly list: ComponentDisplayList } | { readonly kind: "invalid"; readonly reason: string };

/** A face of a paginated document's runs: a listed one, or face `index` of the font its loader loaded from `url` for its `@font-face` family `family`. */
export type DocumentDisplayListFace = DisplayListFace | { readonly kind: "resource"; readonly url: string; readonly index: number; readonly family: string };

/** A link's box on a page (px from the page's top-left corner), where it goes, and its tooltip. */
export type DisplayListLink = {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    /** A URL (http, https or mailto), or the page (from 0) and px from its top a link inside the document lands on. */
    readonly target: { readonly kind: "uri"; readonly uri: string } | { readonly kind: "page"; readonly page: number; readonly top: number };
    readonly tooltip: string | undefined;
};

/** One page of a paginated document: its size in px, its operations from its top-left corner, and its links. */
export type DisplayListPage = { readonly width: number; readonly height: number; readonly ops: readonly DisplayListOp[]; readonly links: readonly DisplayListLink[] };

/** A paginated document laid out into pages, its `<title>`, and the faces their runs are drawn in. */
export type DocumentDisplayList = {
    readonly version: typeof COMPONENT_DISPLAY_LIST_VERSION;
    readonly faces: readonly DocumentDisplayListFace[];
    readonly title: string | undefined;
    readonly pages: readonly DisplayListPage[];
};

export type ReadDocumentDisplayList = { readonly kind: "list"; readonly list: DocumentDisplayList } | { readonly kind: "invalid"; readonly reason: string };

type Invalid = { readonly kind: "invalid"; readonly reason: string };

const NUMBER = String.raw`-?\d+(?:\.\d+)?`;
const POINT = `${NUMBER},${NUMBER}`;
/** kurbo's `BezPath::to_svg`: absolute commands, each point `x,y`, one space between commands and between points. */
const PATH = new RegExp(`^(?:(?:[ML]${POINT}|Q${POINT} ${POINT}|C${POINT} ${POINT} ${POINT}|Z)(?: |$))*$`);
/** An element pushes at most a transform, an opacity group and a clip; its shadows and border sides each one clip more. */
const MAX_OP_DEPTH = 3 * MAX_ELEMENT_DEPTH + 1;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isFinite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isIndex = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
const isColor = (value: unknown): value is DisplayListColor => {
    if (!Array.isArray(value) || value.length !== 4) {
        return false;
    }

    const [r, g, b, a] = value as unknown[];

    for (const channel of [r, g, b]) {
        if (!isIndex(channel) || channel > 255) {
            return false;
        }
    }

    return isFinite(a) && a >= 0 && a <= 1;
};

/** Parses the JSON of a display list and checks its version and faces (`resource` faces only where `resources`). */
function open(json: string, resources: boolean): { kind: "open"; root: Record<string, unknown>; faces: DocumentDisplayListFace[] } | Invalid {
    let root: unknown;

    try {
        root = JSON.parse(json);
    } catch (error) {
        return { kind: "invalid", reason: `not JSON (${error instanceof Error ? error.message : String(error)})` };
    }

    if (!isRecord(root)) {
        return { kind: "invalid", reason: "not an object" };
    }

    if (root.version !== COMPONENT_DISPLAY_LIST_VERSION) {
        return { kind: "invalid", reason: `version ${JSON.stringify(root.version)}, expected ${COMPONENT_DISPLAY_LIST_VERSION}` };
    }

    if (!Array.isArray(root.faces)) {
        return { kind: "invalid", reason: "faces is not an array" };
    }

    const faces: DocumentDisplayListFace[] = [];

    for (const [index, face] of root.faces.entries()) {
        if (!isRecord(face) || typeof face.family !== "string") {
            return { kind: "invalid", reason: `face ${index} has no family` };
        }

        if (face.kind === "file" && isIndex(face.file) && isIndex(face.index)) {
            faces.push({ kind: "file", file: face.file, index: face.index, family: face.family });
        } else if (face.kind === "embedded" && isIndex(face.font)) {
            faces.push({ kind: "embedded", font: face.font, family: face.family });
        } else if (resources && face.kind === "resource" && typeof face.url === "string" && isIndex(face.index)) {
            faces.push({ kind: "resource", url: face.url, index: face.index, family: face.family });
        } else {
            return { kind: "invalid", reason: `face ${index} is neither a font file's face nor an embedded font` };
        }
    }

    return { kind: "open", root, faces };
}

/** Parses and checks the JSON `componentDisplayList()` returned; names the first thing that is not in the format. */
export function readComponentDisplayList(json: string): ReadComponentDisplayList {
    const opened = open(json, false);

    if (opened.kind === "invalid") {
        return opened;
    }

    const { root } = opened;
    const faces = opened.faces as DisplayListFace[];

    if (!Array.isArray(root.components)) {
        return { kind: "invalid", reason: "components is not an array" };
    }

    const components: DisplayListComponent[] = [];

    for (const [index, component] of root.components.entries()) {
        if (!isRecord(component) || !isFinite(component.x) || !isFinite(component.y) || !isFinite(component.width) || !isFinite(component.height)) {
            return { kind: "invalid", reason: `component ${index} has no box` };
        }

        const checked = readOps(component.ops, `component ${index}`, 0, faces.length);

        if (checked.kind === "invalid") {
            return checked;
        }

        components.push({ x: component.x, y: component.y, width: component.width, height: component.height, ops: checked.ops });
    }

    return { kind: "list", list: { version: COMPONENT_DISPLAY_LIST_VERSION, faces, components } };
}

/** Parses and checks the JSON `documentDisplayList()` returned; names the first thing that is not in the format. */
export function readDocumentDisplayList(json: string): ReadDocumentDisplayList {
    const opened = open(json, true);

    if (opened.kind === "invalid") {
        return opened;
    }

    const { root, faces } = opened;

    if (!Array.isArray(root.pages) || (root.title !== null && typeof root.title !== "string")) {
        return { kind: "invalid", reason: "pages is not an array or title is not a string or null" };
    }

    const pages: DisplayListPage[] = [];

    for (const [index, page] of root.pages.entries()) {
        if (!isRecord(page) || !isFinite(page.width) || page.width <= 0 || !isFinite(page.height) || page.height <= 0 || !Array.isArray(page.links)) {
            return { kind: "invalid", reason: `page ${index} has no size or links` };
        }

        const checked = readOps(page.ops, `page ${index}`, 0, faces.length);

        if (checked.kind === "invalid") {
            return checked;
        }

        const links: DisplayListLink[] = [];

        for (const link of page.links as unknown[]) {
            const at = `page ${index} link ${links.length}`;

            if (!isRecord(link) || !isFinite(link.x) || !isFinite(link.y) || !isFinite(link.width) || !isFinite(link.height) || (link.tooltip !== undefined && typeof link.tooltip !== "string")) {
                return { kind: "invalid", reason: `${at} has no box` };
            }

            let target: DisplayListLink["target"];

            if (typeof link.uri === "string") {
                target = { kind: "uri", uri: link.uri };
            } else if (isIndex(link.page) && link.page < root.pages.length && isFinite(link.top)) {
                target = { kind: "page", page: link.page, top: link.top };
            } else {
                return { kind: "invalid", reason: `${at} goes neither to a URL nor to a page` };
            }

            links.push({ x: link.x, y: link.y, width: link.width, height: link.height, target, tooltip: link.tooltip as string | undefined });
        }

        pages.push({ width: page.width, height: page.height, ops: checked.ops, links });
    }

    return { kind: "list", list: { version: COMPONENT_DISPLAY_LIST_VERSION, faces, title: root.title ?? undefined, pages } };
}

/** Each op of `value` and its nested ops, depth first, rebuilt from checked fields only; a text run names one of `faces` faces. */
function readOps(value: unknown, where: string, depth: number, faces: number): { kind: "ops"; ops: DisplayListOp[] } | Invalid {
    if (!Array.isArray(value)) {
        return { kind: "invalid", reason: `${where}: ops is not an array` };
    }

    if (depth > MAX_OP_DEPTH) {
        return { kind: "invalid", reason: `${where}: groups nest deeper than ${MAX_OP_DEPTH}` };
    }

    const out: DisplayListOp[] = [];

    for (const [index, op] of value.entries()) {
        const at = `${where} op ${index}`;

        if (!isRecord(op)) {
            return { kind: "invalid", reason: `${at} is not an object` };
        }

        if (op.kind === "fill" || op.kind === "stroke" || op.kind === "clip" || op.kind === "linearGradient" || op.kind === "radialGradient") {
            if (typeof op.path !== "string" || !PATH.test(op.path)) {
                return { kind: "invalid", reason: `${at}: path is not absolute SVG path data` };
            }
        }

        if (op.kind === "fill") {
            const fill = op.color;

            if (!isColor(fill) || typeof op.evenOdd !== "boolean") {
                return { kind: "invalid", reason: `${at}: a fill needs a colour and evenOdd` };
            }

            out.push({ kind: "fill", path: op.path as string, evenOdd: op.evenOdd, color: [fill[0], fill[1], fill[2], fill[3]] });
        } else if (op.kind === "stroke") {
            const { width, color } = op;

            if (!isColor(color) || !isFinite(width) || width < 0) {
                return { kind: "invalid", reason: `${at}: a stroke needs a colour and a width of 0 or more` };
            }

            out.push({ kind: "stroke", path: op.path as string, width, color: [color[0], color[1], color[2], color[3]] });
        } else if (op.kind === "linearGradient" || op.kind === "radialGradient") {
            const path = op.path as string;
            const stops: DisplayListStop[] = [];

            if (!Array.isArray(op.stops) || op.stops.length === 0) {
                return { kind: "invalid", reason: `${at}: a gradient needs stops` };
            }

            for (const stop of op.stops as unknown[]) {
                const [offset, r, g, b, a] = Array.isArray(stop) && stop.length === 5 ? (stop as unknown[]) : [];
                const color = [r, g, b, a];
                const previous = stops.at(-1)?.[0] ?? 0;

                if (!isFinite(offset) || offset < previous || offset > 1 || !isColor(color)) {
                    return { kind: "invalid", reason: `${at}: stop ${stops.length} is not [offset, r, g, b, a] with offsets ascending from 0 to 1` };
                }

                stops.push([offset, color[0], color[1], color[2], color[3]]);
            }

            if (op.kind === "linearGradient") {
                const { x1, y1, x2, y2 } = op;

                if (!isFinite(x1) || !isFinite(y1) || !isFinite(x2) || !isFinite(y2)) {
                    return { kind: "invalid", reason: `${at}: a linear gradient needs its two ends` };
                }

                out.push({ kind: "linearGradient", x1, y1, x2, y2, path, stops });
            } else {
                const { cx, cy, rx, ry } = op;

                if (!isFinite(cx) || !isFinite(cy) || !isFinite(rx) || rx <= 0 || !isFinite(ry) || ry <= 0) {
                    return { kind: "invalid", reason: `${at}: a radial gradient needs a centre and radii above 0` };
                }

                out.push({ kind: "radialGradient", cx, cy, rx, ry, path, stops });
            }
        } else if (op.kind === "transform") {
            const { matrix } = op;

            if (!Array.isArray(matrix) || matrix.length !== 6 || !matrix.every(isFinite)) {
                return { kind: "invalid", reason: `${at}: a transform needs six numbers` };
            }

            const inner = readOps(op.ops, at, depth + 1, faces);

            if (inner.kind === "invalid") {
                return inner;
            }

            const [a, b, c, d, e, f] = matrix as number[];

            out.push({ kind: "transform", matrix: [a!, b!, c!, d!, e!, f!], ops: inner.ops });
        } else if (op.kind === "shadow") {
            const { x, y, width, height, color, alpha } = op;

            if (!Number.isInteger(x) || !Number.isInteger(y) || !isIndex(width) || width === 0 || !isIndex(height) || height === 0 || !isColor(color) || typeof alpha !== "string") {
                return { kind: "invalid", reason: `${at}: a shadow needs a whole px rectangle, a colour and its mask` };
            }

            // Base64 of width x height bytes, its padding included.
            if (!/^[A-Za-z0-9+/]*={0,2}$/.test(alpha) || alpha.length !== Math.ceil((width * height) / 3) * 4) {
                return { kind: "invalid", reason: `${at}: a shadow's mask is not base64 of width x height bytes` };
            }

            out.push({ kind: "shadow", x: x as number, y: y as number, width, height, color: [color[0], color[1], color[2], color[3]], alpha });
        } else if (op.kind === "opacity" || op.kind === "clip") {
            const inner = readOps(op.ops, at, depth + 1, faces);

            if (inner.kind === "invalid") {
                return inner;
            }

            if (op.kind === "clip") {
                out.push({ kind: "clip", path: op.path as string, ops: inner.ops });
            } else if (isFinite(op.opacity) && op.opacity >= 0 && op.opacity <= 1) {
                out.push({ kind: "opacity", opacity: op.opacity, ops: inner.ops });
            } else {
                return { kind: "invalid", reason: `${at}: opacity is not between 0 and 1` };
            }
        } else if (op.kind === "text") {
            const { color, text, glyphs } = op;

            if (!isIndex(op.face) || op.face >= faces || !isFinite(op.size) || op.size <= 0 || !isFinite(op.x) || !isFinite(op.y) || !isFinite(op.embolden) || op.embolden < 0 || !isFinite(op.skew)) {
                return { kind: "invalid", reason: `${at}: a text run needs a listed face, a size, a pen, embolden and skew` };
            }

            if (!isColor(color) || typeof text !== "string" || !Array.isArray(glyphs)) {
                return { kind: "invalid", reason: `${at}: a text run needs a colour, its text and its glyphs` };
            }

            const checked: DisplayListGlyph[] = [];

            for (const glyph of glyphs as unknown[]) {
                if (!Array.isArray(glyph) || glyph.length !== 6) {
                    return { kind: "invalid", reason: `${at}: a glyph is not [id, advance, dx, dy, start, end]` };
                }

                const [id, advance, dx, dy, start, end] = glyph as unknown[];

                if (!isIndex(id) || !isFinite(advance) || !isFinite(dx) || !isFinite(dy) || !isIndex(start) || !isIndex(end) || start > end || end > text.length) {
                    return { kind: "invalid", reason: `${at}: glyph ${checked.length} is not [id, advance, dx, dy, start, end] within the run's text` };
                }

                checked.push([id, advance, dx, dy, start, end]);
            }

            out.push({ kind: "text", face: op.face, size: op.size, x: op.x, y: op.y, color: [color[0], color[1], color[2], color[3]], text, glyphs: checked, embolden: op.embolden, skew: op.skew });
        } else if (op.kind === "image") {
            const { x, y, width, height, src } = op;

            if (!isFinite(x) || !isFinite(y) || !isFinite(width) || width < 0 || !isFinite(height) || height < 0 || typeof src !== "string" || !src.startsWith("data:")) {
                return { kind: "invalid", reason: `${at}: an image needs a rectangle and a data: URI` };
            }

            out.push({ kind: "image", x, y, width, height, src });
        } else {
            return { kind: "invalid", reason: `${at}: unknown kind ${JSON.stringify(op.kind)}` };
        }
    }

    return { kind: "ops", ops: out };
}
