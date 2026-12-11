// Component objects (docs/COMPONENTS.md "PDFKit"): nested sized boxes are read and drawn here; any other markup is
// drawn from the display list @pdflapas/wasm lays it out into (#871), so PDFKit draws what WASM draws without a CSS
// engine of its own.
import type { DisplayListComponent, DisplayListOp, DocumentRenderOptions, HtmlPresentationDocument, MissingFont } from "@pdflapas/model";
import type { ComponentLayout, DocumentLayout } from "./document";
import { type Color, color, type Parsed, px, readStyle, take } from "./css";
import { children, type Element, hasAttribute, textContent } from "./dom";
import type { Face } from "./fonts";
import { DATA_URI, dataUriBytes, rasterOf } from "./imageData";
import { internals, opacityGroup, type PdfkitFont } from "./internals";
import { captureFill, fill, type Paint, pdfNumber, stroke, useFace } from "./paint";
import { drawSvgImage } from "./svgImage";
import { reportUnread } from "./text/read";

/** A box of a component made of nested sized boxes, each at its parent's top-left. */
export type ComponentBox = { readonly width: number; readonly height: number; readonly background: Color | undefined };

/**
 * The nested sized `<div>` boxes styled inline a component's markup is, as PDFKit draws them itself (in a box
 * `size` px), or what else it holds, which needs a layout.
 */
export type ComponentBoxes = { readonly kind: "boxes"; readonly boxes: readonly ComponentBox[] } | { readonly kind: "layout"; readonly reason: string };

/** A component box's `width` or `height`: px, % of its parent's, or 0. */
function componentLength(value: string, parent: number): Parsed<number> {
    const percent = /^(\d*\.?\d+)%$/.exec(value)?.[1];

    if (percent !== undefined) {
        return { kind: "parsed", value: (Number(percent) / 100) * parent };
    }

    return value === "0" ? { kind: "parsed", value: 0 } : px(value);
}

export function componentBoxes(element: Element, size: { readonly width: number; readonly height: number }): ComponentBoxes {
    const boxes: ComponentBox[] = [];
    let parent = size;

    if (textContent(element).trim()) {
        return { kind: "layout", reason: "text" };
    }

    for (let level = children(element); level.length;) {
        const [child, second] = level;

        if (!child || second || child.tagName !== "div" || hasAttribute(child, "class")) {
            return { kind: "layout", reason: `<${second?.tagName ?? child?.tagName ?? ""}>` };
        }

        const style = readStyle(child);
        const width = componentLength(take(style, "width", ""), parent.width);
        const height = componentLength(take(style, "height", ""), parent.height);
        const paintValue = take(style, "background-color", take(style, "background", ""));
        const background = paintValue ? color(paintValue) : undefined;
        const unread: string[] = [];

        reportUnread(child, style, [], what => unread.push(what));
        if (width.kind === "invalid" || height.kind === "invalid" || background?.kind === "invalid" || unread.length) {
            return { kind: "layout", reason: "<div> styled past a px or % width and height and a colour" };
        }

        boxes.push({ width: width.value, height: height.value, background: background?.value });
        parent = { width: width.value, height: height.value };
        level = children(child);
    }

    return { kind: "boxes", boxes };
}

/** A face of the display list, as the render's faces resolve it; none for one PDFKit has no outlines for. */
export type ListFace = { readonly kind: "face"; readonly face: Face } | { readonly kind: "none"; readonly family: string };

/** Draws `component`'s display list: its operations under its box's corner, clipped to the box. */
export function drawComponent(paint: Paint, component: DisplayListComponent, faces: readonly ListFace[]): void {
    const doc = paint.doc;

    doc.save();
    doc.rect(component.x, component.y, component.width, component.height).clip();
    doc.translate(component.x, component.y);
    drawOps(paint, component.ops, faces);
    doc.restore();
}

export function drawOps(paint: Paint, ops: readonly DisplayListOp[], faces: readonly ListFace[]): void {
    const doc = paint.doc;

    for (const op of ops) {
        if (op.kind === "fill") {
            const paintColor = { rgb: [op.color[0], op.color[1], op.color[2]] as const, alpha: op.color[3] };
            const rule = op.evenOdd ? "even-odd" : "non-zero";

            fill(paint, paintColor);
            doc.path(op.path).fill(rule);
            captureFill(paint, paintColor, pen => pen.path(op.path));
        } else if (op.kind === "linearGradient" || op.kind === "radialGradient") {
            // The ellipse as pdf-core draws it: a circle of radius rx about the origin, stretched and moved.
            // `as`: PDFKit 0.20's gradients have the stop and setTransform its typings leave out.
            const gradient = (op.kind === "linearGradient" ? doc.linearGradient(op.x1, op.y1, op.x2, op.y2) : doc.radialGradient(0, 0, 0, 0, 0, op.rx)) as unknown as {
                stop(offset: number, color: number[], opacity: number): void;
                setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
            };

            if (op.kind === "radialGradient") {
                gradient.setTransform(1, 0, 0, op.ry / op.rx, op.cx, op.cy);
            }

            for (const [offset, r, g, b, a] of op.stops) {
                gradient.stop(offset, [r, g, b], a * paint.opacity);
            }

            doc.fillColor(gradient as unknown as PDFKit.PDFGradient);
            doc.path(op.path).fill("non-zero");
            captureFill(paint, { rgb: [op.stops[0]?.[1] ?? 0, op.stops[0]?.[2] ?? 0, op.stops[0]?.[3] ?? 0], alpha: 1 }, pen => pen.path(op.path));
        } else if (op.kind === "transform") {
            doc.save();
            doc.transform(...op.matrix);
            drawOps(paint, op.ops, faces);
            doc.restore();
        } else if (op.kind === "shadow") {
            // The colour through the mask, as Effects draws an effect image: an RGB image XObject with the mask as
            // its soft mask, painted with the fill alpha.
            const pdf = internals(doc);
            const pixels = op.width * op.height;
            const mask = pdf.ref({ Type: "XObject", Subtype: "Image", Width: op.width, Height: op.height, BitsPerComponent: 8, ColorSpace: "DeviceGray", Decode: [0, 1] });

            mask.end(Uint8Array.from(atob(op.alpha), char => char.charCodeAt(0)));
            const rgb = new Uint8Array(pixels * 3);

            for (let index = 0; index < pixels; index++) {
                rgb.set([op.color[0], op.color[1], op.color[2]], index * 3);
            }

            const xobject = pdf.ref({ Type: "XObject", Subtype: "Image", Width: op.width, Height: op.height, BitsPerComponent: 8, ColorSpace: "DeviceRGB", Interpolate: true, SMask: mask });

            xobject.end(rgb);
            const name = `CS${Object.keys(pdf.page.xobjects).length + 1}`;

            pdf.page.xobjects[name] = xobject;
            doc.save();
            doc.fillOpacity(op.color[3] * paint.opacity);
            doc.transform(op.width, 0, 0, -op.height, op.x, op.y + op.height);
            pdf.addContent(`/${name} Do`);
            doc.restore();
        } else if (op.kind === "opacity") {
            opacityGroup(doc, op.opacity, () => drawOps(paint, op.ops, faces));
        } else if (op.kind === "clip") {
            doc.save();
            doc.path(op.path).clip();
            drawOps(paint, op.ops, faces);
            doc.restore();
        } else if (op.kind === "image") {
            // A picture as image.ts draws one: PNG and JPEG as they are, GIF and WebP as PNG, SVG as vector paths.
            const dataUri = DATA_URI.exec(op.src);
            const decoded = dataUri && dataUriBytes(dataUri);

            if (!dataUri || decoded?.kind !== "bytes") {
                paint.report("a component image whose data: URI does not decode is not drawn");
                continue;
            }

            const mime = dataUri[1] || "unknown";
            const raster = rasterOf(decoded.bytes, mime);

            if (raster.kind === "raster") {
                doc.save();
                // An image XObject is painted with the fill alpha (ISO 32000-1 11.6.4.4).
                doc.fillOpacity(paint.opacity);
                // `as`: a slice owns a fresh ArrayBuffer of exactly its bytes (never shared memory), which PDFKit takes whole.
                doc.image(raster.bytes.slice().buffer as ArrayBuffer, op.x, op.y, { width: op.width, height: op.height });
                doc.restore();
            } else if (mime.toLowerCase() === "image/svg+xml") {
                // The picture fades as one, as Chromium composites an `<img>`.
                opacityGroup(doc, paint.opacity, () => drawSvgImage(new TextDecoder().decode(decoded.bytes), { ...paint, opacity: 1 }, op));
            } else {
                paint.report(`component image format '${mime}' is not drawn (not a PNG, JPEG, GIF, WebP or SVG image)`);
            }
        } else {
            const listFace = faces[op.face];

            if (listFace?.kind !== "face") {
                paint.report(`component text "${op.text}" in ${listFace?.family ?? "a face"}, which has no outline glyphs PDFKit can draw, is not drawn`);
                continue;
            }

            // One text object per run, as pdf-core writes it: the glyphs given, each pen stepped to the next by the
            // run's advance (a TJ number where it differs from the glyph's width), a glyph off its pen by its own Tm.
            const face = listFace.face;
            const runColor = { rgb: [op.color[0], op.color[1], op.color[2]] as const, alpha: op.color[3] };
            const pdf = internals(doc);

            // PDFKit's PDF font descriptor holds a face's hhea ascent and descent, and text extraction boxes each word by
            // them. Chromium's (Skia over FreeType) holds the OS/2 typo ones for a TrueType face that sets
            // USE_TYPO_METRICS; a CFF face it writes as Type1C without them, so readers take the subset's FontBBox, which
            // for a CJK face (glyphs on the ideographic em box) is its typo ascent and descent, as pdf-core's
            // `component_pdf_font` writes. Where they differ, component text draws in a font of its own with those, so
            // its words extract where Chromium's do; slide text keeps the face's font, so a deck's PDF does not change.
            // shortcut: other CFF faces' subset bounds differ from their typo metrics; write the subset's glyph bounds if
            // a fixture shows it.
            const os2 = face.font["OS/2"] as { fsSelection?: { useTypoMetrics?: boolean }; typoAscender?: number; typoDescender?: number } | undefined; // `as`: the declared Os2Table omits these fields
            // `as`: as in fonts.ts, the table directory @types/fontkit does not declare.
            const cff = !("glyf" in ((face.font as unknown as { directory?: { tables?: Record<string, unknown> } }).directory?.tables ?? {}));
            const typo =
                (cff || os2?.fsSelection?.useTypoMetrics) && os2?.typoAscender !== undefined && os2.typoDescender !== undefined && (os2.typoAscender !== face.font.ascent || os2.typoDescender !== face.font.descent)
                    ? { ascent: os2.typoAscender, descent: os2.typoDescender }
                    : undefined;

            useFace(paint, face, op.size);
            if (typo) {
                const key = `${face.key}T`;

                // A font of its own, built as PDFKit builds the face's (an EmbeddedFont): PDFKit's `font()` hands back
                // the face's font for any other name of the same face, since it keeps one font per PostScript name.
                if (!pdf._fontFamilies[key]) {
                    // `as`: `_font` is the face's EmbeddedFont, just opened by useFace, whose constructor takes these.
                    const Embedded = pdf._font.constructor as new (document: PDFKit.PDFDocument, font: unknown, id: string) => PdfkitFont;
                    const own = new Embedded(doc, face.font, `F${++pdf._fontCount}`);

                    own.ascender = typo.ascent * own.scale;
                    own.descender = typo.descent * own.scale;
                    pdf._fontFamilies[key] = own;
                }

                doc.font(key);
            }

            const font = pdf._font;

            doc.save();
            fill(paint, runColor);
            if (op.embolden > 0) {
                stroke(paint, runColor, op.embolden);
            }

            // Synthetic italic: a shear about the baseline.
            if (op.skew !== 0) {
                doc.transform(1, 0, -op.skew, 1, op.skew * op.y, 0);
            }

            doc.transform(1, 0, 0, -1, 0, pdf.page.height);
            pdf.page.fonts[font.id] ??= font.ref();
            const on = pdf.page.height - op.y;
            const commands: string[] = [];
            const flush = () => {
                if (commands.length) {
                    pdf.addContent(`[${commands.join(" ")}] TJ`);
                    commands.length = 0;
                }
            };
            let pen = op.x;
            let previous: readonly [number, number] | undefined;

            pdf.addContent("BT");
            pdf.addContent(`1 0 0 1 ${pdfNumber(pen)} ${pdfNumber(on)} Tm`);
            pdf.addContent(`/${font.id} ${pdfNumber(op.size)} Tf`);
            if (op.embolden > 0) {
                pdf.addContent("2 Tr");
            }

            for (const [id, advance, dx, dy, start, end] of op.glyphs) {
                const gid = font.subset.includeGlyph(id);
                // ToUnicode: the first glyph of a cluster maps to its text, the others of it to nothing.
                const codePoints: number[] = [];

                if (previous?.[0] !== start || previous[1] !== end) {
                    for (const character of op.text.slice(start, end)) {
                        codePoints.push(character.codePointAt(0) ?? 0);
                    }
                }

                font.unicode[gid] ??= codePoints;
                // fontkit caches a glyph with the code points it is first given, and PDFKit's `encode` writes those
                // to ToUnicode for later text in the face: without them, that text would not extract.
                const width = (font.widths[gid] ??= face.font.getGlyph(id, codePoints).advanceWidth * font.scale);

                previous = [start, end];
                const hex = `0000${gid.toString(16)}`.slice(-4);
                const step = pdfNumber(width - (advance * 1000) / op.size);

                if (dx !== 0 || dy !== 0) {
                    flush();
                    pdf.addContent(`1 0 0 1 ${pdfNumber(pen + dx)} ${pdfNumber(on - dy)} Tm`);
                    pdf.addContent(`<${hex}> Tj`);
                    pdf.addContent(`1 0 0 1 ${pdfNumber(pen + advance)} ${pdfNumber(on)} Tm`);
                } else {
                    commands.push(step === 0 ? `<${hex}>` : `<${hex}> ${step}`);
                }

                pen += advance;
            }

            flush();
            pdf.addContent("ET");
            doc.restore();
        }
    }
}

/** The part of @pdflapas/wasm the layout uses; typed here so this package's declarations never name the optional package. */
export type WasmModule = {
    createWasmRenderer(options: { fonts: readonly Uint8Array[] }): Promise<{
        componentDisplayList(document: HtmlPresentationDocument): string;
        documentDisplayList(document: HtmlPresentationDocument, options: DocumentRenderOptions): Promise<string>;
        warnings(): string[];
        missingFonts(): MissingFont[];
        close(): void;
    }>;
};

type LoadedWasm = { readonly kind: "renderer"; readonly renderer: Awaited<ReturnType<WasmModule["createWasmRenderer"]>> } | { readonly kind: "unavailable"; readonly reason: string };

/**
 * Component and paginated document layout by @pdflapas/wasm, an optional peer dependency: imported and given `fonts`
 * on the first deck or document that needs it, then kept (one WASM renderer) until `close()`.
 */
export function wasmComponentLayout(fonts: readonly Uint8Array[], importWasm: () => Promise<WasmModule>): { readonly layOut: ComponentLayout; readonly layOutDocument: DocumentLayout; close(): Promise<void> } {
    const kept = [...fonts];
    let loaded: Promise<LoadedWasm> | undefined;
    const load = async (): Promise<LoadedWasm> => {
        loaded ??= importWasm().then(
            async wasm => ({ kind: "renderer", renderer: await wasm.createWasmRenderer({ fonts: kept }) }) as const,
            () => ({ kind: "unavailable", reason: "install @pdflapas/wasm to draw it, PDFKit lays components out with it" }) as const,
        );
        // A renderer that failed to start (a broken install) is not kept: the next deck tries again.
        loaded.catch(() => {
            loaded = undefined;
        });

        return await loaded;
    };

    return {
        layOut: async document => {
            const wasm = await load();

            return wasm.kind === "unavailable" ? wasm : { kind: "json", json: wasm.renderer.componentDisplayList(document) };
        },
        layOutDocument: async (document, options) => {
            const wasm = await load();

            if (wasm.kind === "unavailable") {
                return wasm;
            }

            const json = await wasm.renderer.documentDisplayList(document, options);

            return { kind: "json", json, warnings: wasm.renderer.warnings(), missingFonts: wasm.renderer.missingFonts() };
        },
        close: async () => {
            const wasm = await loaded?.catch(() => undefined);

            loaded = undefined;
            if (wasm?.kind === "renderer") {
                wasm.renderer.close();
            }
        },
    };
}
