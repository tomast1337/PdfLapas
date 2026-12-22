// The PDFKit calls every object kind shares, and the state one object is drawn with. PDFKit draws in CSS px: each
// page starts with a scale to points, so lengths from the HTML go to PDFKit unconverted.
import type { Color } from "./css";
import type { Effect, Effects, Texture } from "./effect/index";
import type { Face, FaceChain } from "./fonts";
import { type InvalidImage, type Raster, rasterOf } from "./imageData";
import { internals } from "./internals";
import { record, type Segment, type StrokeStyle } from "./path";
import type { Report } from "./text/read";
import type { Features, Shaper } from "./text/shaper";

/** What drawing one slide object needs; `report` and `missingFace` name that object. */
export type Paint = {
    readonly doc: PDFKit.PDFDocument;
    readonly shaper: Shaper;
    readonly report: Report;
    /** Records that a run asked for `face`, which no font provides; `chain` holds the faces it is drawn in instead. */
    readonly missingFace: (face: string, chain: FaceChain) => void;
    /** The object's `opacity`, multiplied into every fill and stroke alpha. */
    readonly opacity: number;
    /** Faces already registered with this document. */
    readonly registered: Set<string>;
    /** Pictures already decoded for this document, by their data: URI, so one drawn on every slide is embedded once. */
    readonly pictures: Map<string, Picture>;
    /** The document's shadow and glow captures: what is drawn adds to their silhouettes. */
    readonly effects: Effects;
    /** The render's work counts, shared by every object, each held to its limit. */
    readonly budget: RenderBudget;
    /** The slide numbers that have a page: a link to any other (a hidden slide) is not written. */
    readonly slides: ReadonlySet<number>;
    /** The renderer's decoded and re-encoded rasters, kept across its renders. */
    readonly rasters: RasterCache;
};

/**
 * Rasters `rasterOf` decoded and encoded again (a PNG with transparency, a GIF, a WebP), by data: URI, oldest first, so
 * a logo every render draws is decoded once per renderer, not once per render. `bytes` counts the URIs and rasters held.
 */
export type RasterCache = { readonly entries: Map<string, Uint8Array>; bytes: number };

/** What a RasterCache holds at most; past it the least recently used rasters go. */
const RASTER_CACHE_BYTES = 64 * 1024 * 1024;

/** Work one render has spent where the input, not its size, sets the count. */
export type RenderBudget = {
    /** Dashes, half-waves and zigzag halves drawn for underlines and strikes (text/draw.ts). */
    decorationPieces: number;
    /** Points SVG image shapes are flattened into to tell a filled area from bare lines (svgImage.ts). */
    svgPoints: number;
    /** SVG image elements drawn or measured, each `<use>` instance again (svgImage.ts). */
    svgElements: number;
};

/** A picture's raster (as `rasterOf` returns it) and the PDFKit image that embeds it, or `other` for an SVG or unknown format. */
export type Picture = { readonly kind: "raster"; readonly bytes: Uint8Array; readonly image: { readonly width: number; readonly height: number } } | { readonly kind: "other" };

/** The picture of the data: URI `src` (its payload `bytes`, of type `mime`), decoded and opened once per document; `invalid` when corrupt. */
export function pictureOf(paint: Paint, src: string, bytes: Uint8Array, mime: string): Picture | InvalidImage {
    const cached = paint.pictures.get(src);

    if (cached) {
        return cached;
    }

    const { rasters } = paint;
    const kept = rasters.entries.get(src);
    const raster: Raster = kept ? { kind: "raster", bytes: kept } : rasterOf(bytes, mime);

    if (kept) {
        // Most recently used last.
        rasters.entries.delete(src);
        rasters.entries.set(src, kept);
    } else if (raster.kind === "raster" && raster.bytes !== bytes && src.length + raster.bytes.byteLength <= RASTER_CACHE_BYTES) {
        rasters.entries.set(src, raster.bytes);
        rasters.bytes += src.length + raster.bytes.byteLength;
        for (const [oldest, old] of rasters.entries) {
            if (rasters.bytes <= RASTER_CACHE_BYTES) {
                break;
            }

            rasters.entries.delete(oldest);
            rasters.bytes -= oldest.length + old.byteLength;
        }
    }

    if (raster.kind === "invalid") {
        return raster;
    }

    let picture: Picture = { kind: "other" };

    if (raster.kind === "raster") {
        try {
            // `as`: PDFKit 0.20's openImage returns the parsed image with its pixel size (@types/pdfkit 0.17 omits it);
            // a slice owns a fresh ArrayBuffer of exactly its bytes, which PDFKit takes whole. Its image() takes the
            // parsed image as its source and embeds it once, however many pages draw it.
            const image = (paint.doc as unknown as { openImage(src: ArrayBuffer): { width: number; height: number } }).openImage(raster.bytes.slice().buffer as ArrayBuffer);

            picture = { kind: "raster", bytes: raster.bytes, image };
        } catch (error) {
            // PDFKit's JPEG reader throws a bare string ("Invalid JPEG."), not an Error.
            return { kind: "invalid", message: `cannot decode ${mime} data: ${error instanceof Error ? error.message : String(error)}`, cause: error };
        }
    }

    paint.pictures.set(src, picture);

    return picture;
}

/** Adds the area the path `trace` builds (filled with `color`, drawn now) to the silhouettes being captured. */
export function captureFill(paint: Paint, color: Color, trace: (pen: PDFKit.PDFDocument) => void, texture?: Texture): void {
    if (paint.effects.capturing()) {
        paint.effects.fill(paint.doc, record(paint.doc, trace), color, undefined, texture);
    }
}

/** Adds the area the path `trace` builds paints when stroked with `style` to the silhouettes being captured. */
export function captureStroke(paint: Paint, color: Color, style: StrokeStyle, trace: (pen: PDFKit.PDFDocument) => void, texture?: Texture): void {
    if (paint.effects.capturing()) {
        paint.effects.stroke(paint.doc, record(paint.doc, trace), style, color, texture);
    }
}

/** Adds the glyph outlines `glyphs` draws for `text` (filled with `color`, glowing with `glow`) to the silhouettes being captured. */
export function captureGlyphs(paint: Paint, face: Face, size: number, text: string, x: number, y: number, options: { features: Features; letterSpacing: number; color: Color; glow?: Effect }): void {
    if (paint.effects.capturing()) {
        paint.effects.fill(paint.doc, glyphOutline(face, size, text, x, y, options), options.color, options.glow);
    }
}

/** The outlines of `text` shaped in `face` at `size` px with its pen at `x` and baseline at `y`, as `glyphs` draws it. */
export function glyphOutline(face: Face, size: number, text: string, x: number, y: number, options: { features: Features; letterSpacing: number }): Segment[] {
    const run = face.font.layout(text, { ...options.features });
    const scale = size / face.font.unitsPerEm;
    const segments: Segment[] = [];
    let pen = x;

    for (const [index, glyph] of run.glyphs.entries()) {
        const position = run.positions[index];
        const [gx, gy] = [pen + (position?.xOffset ?? 0) * scale, y - (position?.yOffset ?? 0) * scale];
        const at = (px: number, py: number): [number, number] => [gx + px * scale, gy - py * scale];
        let current: [number, number] = [gx, gy];

        for (const { command, args } of glyph.path.commands) {
            const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = args;

            if (command === "moveTo") {
                segments.push(["M", ...(current = at(a, b))]);
            } else if (command === "lineTo") {
                segments.push(["L", ...(current = at(a, b))]);
            } else if (command === "quadraticCurveTo") {
                // The cubic with the same curve: each control two thirds of the way to the quadratic's.
                const [control, end] = [at(a, b), at(c, d)];
                const third = (from: [number, number]): [number, number] => [from[0] + (2 / 3) * (control[0] - from[0]), from[1] + (2 / 3) * (control[1] - from[1])];

                segments.push(["C", ...third(current), ...third(end), ...end]);
                current = end;
            } else if (command === "bezierCurveTo") {
                segments.push(["C", ...at(a, b), ...at(c, d), ...(current = at(e, f))]);
            } else if (command === "closePath") {
                segments.push(["Z"]);
            }
        }

        pen += (position?.xAdvance ?? 0) * scale + options.letterSpacing;
    }

    return segments;
}

export function fill(paint: Paint, color: Color): void {
    paint.doc.fillColor([...color.rgb], color.alpha * paint.opacity);
}

export function stroke(paint: Paint, color: Color, width: number): void {
    paint.doc.strokeColor([...color.rgb], color.alpha * paint.opacity).lineWidth(width);
}

/** Selects `face` at `size` px, registering it with the document the first time. */
export function useFace(paint: Paint, face: Face, size: number): void {
    if (!paint.registered.has(face.key)) {
        // `as`: PDFKit 0.20 takes a parsed fontkit font (anything with `layout`), so each file is parsed once per
        // renderer, not once per document; @types/pdfkit 0.17 lists only paths and bytes.
        paint.doc.registerFont(face.key, face.font as unknown as Uint8Array);
        paint.registered.add(face.key);
        paint.doc.font(face.key);

        // PDFKit's PDF font descriptor holds a face's hhea ascent and descent, and text extraction boxes each word by
        // them. Chromium's (Skia over FreeType) holds the OS/2 typo ones for a TrueType face that sets
        // USE_TYPO_METRICS; a CFF face it writes as Type1C without them, so readers take the subset's FontBBox, which
        // for a CJK face (glyphs on the ideographic em box) is its typo ascent and descent, as pdf-core's `pdf_font`
        // writes. The face's font takes those, so its words extract where Chromium's do; nothing draws by them.
        // shortcut: other CFF faces' subset bounds differ from their typo metrics; write the subset's glyph bounds if a
        // fixture shows it.
        const os2 = face.font["OS/2"] as { fsSelection?: { useTypoMetrics?: boolean }; typoAscender?: number; typoDescender?: number } | undefined; // `as`: the declared Os2Table omits these fields
        // `as`: as in fonts.ts, the table directory @types/fontkit does not declare.
        const cff = !("glyf" in ((face.font as unknown as { directory?: { tables?: Record<string, unknown> } }).directory?.tables ?? {}));

        if ((cff || os2?.fsSelection?.useTypoMetrics) && os2?.typoAscender !== undefined && os2.typoDescender !== undefined) {
            const font = internals(paint.doc)._font;

            font.ascender = os2.typoAscender * font.scale;
            font.descender = os2.typoDescender * font.scale;
        }
    }

    paint.doc.font(face.key).fontSize(size);
}

/** A piece of one text object: `text` with its pen at `x`, shaped with `features`, its glyphs `letterSpacing` apart. */
export type GlyphPiece = {
    readonly text: string;
    readonly x: number;
    readonly features: Features;
    readonly letterSpacing: number;
};

/** PDFKit's number in content (PDFObject.number): six decimals. */
export const pdfNumber = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * Draws `pieces`, unwrapped, in the current face, fill (`fill`) and stroke (`stroke`), with their baseline at `y`, as
 * one text object, as PowerPoint writes a line's run (#836). The glyphs are written as PDFKit's `text` writes them
 * (its `_fragment`; one piece gives the same bytes); each later piece starts with a `Td` from where the one before
 * started, so its start is exact whatever widths a reader takes from the font's fractional `/W`.
 */
export function glyphs(paint: Paint, pieces: readonly GlyphPiece[], y: number, { fill, stroke }: { readonly fill: boolean; readonly stroke: boolean }): void {
    const doc = paint.doc;
    const pdf = internals(doc);
    const font = pdf._font;
    const scale = pdf._fontSize / 1000;
    const on = pdf.page.height - y;
    const mode = fill && stroke ? 2 : stroke ? 1 : 0;
    // Whether the text object is open; its text line's start, the last Tm or Td (undefined after a mark's Tm, which moves
    // it off the line); its character spacing.
    let open = false;
    let line: number | undefined;
    let spacing = 0;

    for (const piece of pieces) {
        const text = piece.text.replace(/\n/g, "");

        if (!text) {
            continue;
        }

        let x = piece.x;

        if (!open) {
            open = true;
            line = x;
            doc.save();
            doc.transform(1, 0, 0, -1, 0, pdf.page.height);
            pdf.page.fonts[font.id] ??= font.ref();
            pdf.addContent("BT");
            pdf.addContent(`1 0 0 1 ${pdfNumber(x)} ${pdfNumber(on)} Tm`);
            pdf.addContent(`/${font.id} ${pdfNumber(pdf._fontSize)} Tf`);
            if (mode) {
                pdf.addContent(`${mode} Tr`);
            }
        }

        if (piece.letterSpacing !== spacing) {
            spacing = piece.letterSpacing;
            pdf.addContent(`${pdfNumber(spacing)} Tc`);
        }

        if (line === undefined) {
            pdf.addContent(`1 0 0 1 ${pdfNumber(x)} ${pdfNumber(on)} Tm`);
        } else if (line !== x) {
            pdf.addContent(`${pdfNumber(x - line)} 0 Td`);
        }

        line = x;
        const [encoded, positions] = font.encode(text, { ...piece.features });
        // As `_fragment`: the glyphs in one TJ, a number after a glyph whose advance is not its width; a glyph moved off
        // its pen (a mark) is placed with a Tm of its own, and the line set back to the pen after it.
        const commands: string[] = [];
        let last = 0;
        const segment = (end: number) => {
            const position = positions[end - 1];

            if (last < end && position) {
                commands.push(`<${encoded.slice(last, end).join("")}> ${pdfNumber(-(position.xAdvance - position.advanceWidth))}`);
            }

            last = end;
        };
        const flush = (end: number) => {
            segment(end);
            if (commands.length) {
                pdf.addContent(`[${commands.join(" ")}] TJ`);
                commands.length = 0;
            }
        };

        for (const [index, position] of positions.entries()) {
            if (position.xOffset || position.yOffset) {
                flush(index);
                pdf.addContent(`1 0 0 1 ${pdfNumber(x + position.xOffset * scale)} ${pdfNumber(on + position.yOffset * scale)} Tm`);
                flush(index + 1);
                line = undefined;
            } else {
                if (line === undefined) {
                    pdf.addContent(`1 0 0 1 ${pdfNumber(x)} ${pdfNumber(on)} Tm`);
                    line = x;
                }

                if (position.xAdvance - position.advanceWidth !== 0) {
                    segment(index + 1);
                }
            }

            x += position.xAdvance * scale;
        }

        flush(positions.length);
    }

    if (open) {
        pdf.addContent("ET");
        doc.restore();
    }
}

/**
 * Sets an SVG `stroke-dasharray` (`lengths`, already in drawing units) as the PDF dash pattern. PDFKit refuses zero
 * lengths, which SVG allows (a zero dash draws nothing with butt caps), so they are folded into their neighbours and
 * a pattern that starts with a gap begins at its first dash, with a phase. Gaps only: nothing is stroked (false).
 */
export function dash(doc: PDFKit.PDFDocument, lengths: readonly number[]): boolean {
    if (!lengths.length || !lengths.every(length => Number.isFinite(length) && length >= 0)) {
        return true;
    }

    const pattern = lengths.length % 2 ? [...lengths, ...lengths] : lengths;
    const segments: { on: boolean; length: number }[] = [];

    for (const [index, length] of pattern.entries()) {
        const on = index % 2 === 0;
        const last = segments.at(-1);

        if (length === 0) {
            continue;
        }

        if (last?.on === on) {
            last.length += length;
        } else {
            segments.push({ on, length });
        }
    }

    if (!segments.some(segment => segment.on)) {
        return false;
    }

    if (segments.every(segment => segment.on)) {
        return true;
    }

    // Rotate so the pattern starts with a dash; the phase puts the original start back at the path's start.
    let phase = 0;

    while (!segments[0]?.on || segments.at(-1)?.on) {
        const last = segments.pop();

        if (!last) {
            break;
        }

        phase += last.length;
        const first = segments[0];

        if (first && first.on === last.on) {
            first.length += last.length;
        } else {
            segments.unshift(last);
        }
    }

    let total = 0;

    for (const segment of segments) {
        total += segment.length;
    }

    doc.dash(
        segments.map(segment => segment.length),
        { phase: phase % total },
    );

    return true;
}
