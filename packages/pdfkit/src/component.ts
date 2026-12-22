// Component objects (docs/COMPONENTS.md "PDFKit"): nested sized boxes are read and drawn here; any other markup is
// drawn from the display list @pdflapas/wasm lays it out into (#871), so PDFKit draws what WASM draws without a CSS
// engine of its own.
import type { DisplayListComponent, DisplayListOp, DocumentRenderOptions, HtmlPresentationDocument, MissingFont } from "@pdflapas/model";
import type { ComponentLayout, DocumentLayout } from "./document";
import { type Color, color, type Parsed, px, readStyle, take } from "./css";
import { children, type Drawn, type Element, hasAttribute, textContent } from "./dom";
import type { Face } from "./fonts";
import { DATA_URI, dataUriBytes } from "./imageData";
import { internals, opacityGroup } from "./internals";
import { captureFill, captureStroke, fill, type Paint, pdfNumber, pictureOf, stroke, useFace } from "./paint";
import { PDF_MITER_LIMIT } from "./path";
import { drawSvgImage } from "./svgImage";
import { bitmapGlyph } from "./text/bitmap";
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
    const percent = /^(\d+(?:\.\d+)?|\.\d+)%$/.exec(value)?.[1];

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
export function drawComponent(paint: Paint, component: DisplayListComponent, faces: readonly ListFace[]): Drawn {
    const doc = paint.doc;

    doc.save();
    doc.rect(component.x, component.y, component.width, component.height).clip();
    doc.translate(component.x, component.y);
    const drawn = drawOps(paint, component.ops, faces);

    doc.restore();

    return drawn;
}

export function drawOps(paint: Paint, ops: readonly DisplayListOp[], faces: readonly ListFace[]): Drawn {
    const doc = paint.doc;

    for (const op of ops) {
        if (op.kind === "fill") {
            const paintColor = { rgb: [op.color[0], op.color[1], op.color[2]] as const, alpha: op.color[3] };
            const rule = op.evenOdd ? "even-odd" : "non-zero";

            fill(paint, paintColor);
            doc.path(op.path).fill(rule);
            captureFill(paint, paintColor, pen => pen.path(op.path));
        } else if (op.kind === "stroke") {
            const paintColor = { rgb: [op.color[0], op.color[1], op.color[2]] as const, alpha: op.color[3] };

            doc.save();
            stroke(paint, paintColor, op.width);
            doc.path(op.path).stroke();
            captureStroke(paint, paintColor, { width: op.width, cap: "butt", join: "miter", miterLimit: PDF_MITER_LIMIT, dashes: [] }, pen => pen.path(op.path));
            doc.restore();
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
            const drawn = drawOps(paint, op.ops, faces);

            doc.restore();
            if (drawn.kind === "invalid") {
                return drawn;
            }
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
            const drawn = opacityGroup(doc, op.opacity, () => drawOps(paint, op.ops, faces));

            if (drawn.kind === "invalid") {
                return drawn;
            }
        } else if (op.kind === "clip") {
            doc.save();
            doc.path(op.path).clip();
            const drawn = drawOps(paint, op.ops, faces);

            doc.restore();
            if (drawn.kind === "invalid") {
                return drawn;
            }
        } else if (op.kind === "image") {
            // A picture as image.ts draws one: PNG and JPEG as they are, GIF and WebP as PNG, SVG as vector paths.
            const dataUri = DATA_URI.exec(op.src);
            const decoded = dataUri && dataUriBytes(dataUri);

            if (!dataUri || decoded?.kind !== "bytes") {
                paint.report("a component image whose data: URI does not decode is not drawn");
                continue;
            }

            const mime = dataUri[1] || "unknown";
            const raster = pictureOf(paint, op.src, decoded.bytes, mime);

            if (raster.kind === "invalid") {
                return raster;
            }

            if (raster.kind === "raster") {
                doc.save();
                // An image XObject is painted with the fill alpha (ISO 32000-1 11.6.4.4).
                doc.fillOpacity(paint.opacity);
                // `as`: the parsed image PDFKit's image() takes as its source.
                doc.image(raster.image as unknown as ArrayBuffer, op.x, op.y, { width: op.width, height: op.height });
                doc.restore();
            } else if (mime.toLowerCase() === "image/svg+xml") {
                // The picture fades as one, as Chromium composites an `<img>`.
                const drawn = opacityGroup(doc, paint.opacity, () => drawSvgImage(new TextDecoder().decode(decoded.bytes), { ...paint, opacity: 1 }, op));

                if (drawn.kind === "invalid") {
                    return drawn;
                }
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

            if (face.glyphs.kind === "bitmap") {
                // Colour bitmap glyphs as Chromium writes them: a Type 3 font (1000 units an em) whose glyphs paint their
                // PNGs, each glyph at its pen by its own Tm, so the run still extracts as text. No FontDescriptor: a
                // reader then gives the glyphs its default ascent and descent, as for Chromium's.
                // shortcut: each run embeds its own copy of a glyph's PNG; share them per document if emoji-heavy decks grow.
                const { cblc, cbdt } = face.glyphs;
                const codes = new Map<number, number>();
                const procs: Record<string, unknown> = {};
                const images: Record<string, unknown> = {};
                const names: string[] = [];
                const widths: number[] = [];
                const unicode: string[] = [];
                const box = [0, 0, 0, 0];
                const name = `CE${Object.keys(pdf.page.fonts).length + 1}`;
                const shown: string[] = [];
                const on = pdf.page.height - op.y;
                let pen = op.x;
                let previous: readonly [number, number] | undefined;

                for (const [id, advance, dx, dy, start, end] of op.glyphs) {
                    let code = codes.get(id);

                    // One-byte codes: a run of more distinct glyphs draws its first 256.
                    if (code === undefined && codes.size < 256) {
                        const glyph = bitmapGlyph(cblc, cbdt, id, op.size);
                        const width = (advance * 1000) / op.size;
                        let proc = `${pdfNumber(width)} 0 d0`;

                        code = codes.size;
                        codes.set(id, code);
                        if (glyph.kind === "png") {
                            const image = pdf.openImage(glyph.png.slice().buffer);
                            const scale = 1000 / glyph.ppem;
                            const [x, y, w, h] = [glyph.bearingX * scale, (glyph.bearingY - glyph.height) * scale, glyph.width * scale, glyph.height * scale];

                            if (!image.obj) {
                                image.embed(doc);
                            }

                            images[`I${code}`] = image.obj;
                            proc += ` q ${pdfNumber(w)} 0 0 ${pdfNumber(h)} ${pdfNumber(x)} ${pdfNumber(y)} cm /I${code} Do Q`;
                            [box[0], box[1], box[2], box[3]] = [Math.min(box[0]!, x), Math.min(box[1]!, y), Math.max(box[2]!, x + w), Math.max(box[3]!, y + h)];
                        }

                        const stream = pdf.ref({});

                        stream.end(new TextEncoder().encode(proc));
                        procs[`g${code}`] = stream;
                        names.push(`g${code}`);
                        widths.push(width);
                        // ToUnicode: the first glyph of a cluster maps to its text (UTF-16BE), the others of it to nothing.
                        let hex = "";

                        if (previous?.[0] !== start || previous[1] !== end) {
                            for (let index = start; index < end; index++) {
                                hex += op.text.charCodeAt(index).toString(16).padStart(4, "0");
                            }
                        }

                        unicode.push(hex);
                    }

                    previous = [start, end];
                    if (code !== undefined) {
                        shown.push(`1 0 0 1 ${pdfNumber(pen + dx)} ${pdfNumber(on - dy)} Tm <${code.toString(16).padStart(2, "0")}> Tj`);
                    }

                    pen += advance;
                }

                if (codes.size === 256 && shown.length < op.glyphs.length) {
                    paint.report(`component text "${op.text}" has more than 256 distinct colour bitmap glyphs in one run; the rest are not drawn`);
                }

                let cmap =
                    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <00> <ff> endcodespacerange";
                const mapped: string[] = [];

                for (const [code, hex] of unicode.entries()) {
                    if (hex) {
                        mapped.push(`<${code.toString(16).padStart(2, "0")}> <${hex}>`);
                    }
                }

                // At most 100 mappings a bfchar block.
                for (let index = 0; index < mapped.length; index += 100) {
                    const block = mapped.slice(index, index + 100);

                    cmap += ` ${block.length} beginbfchar ${block.join(" ")} endbfchar`;
                }

                cmap += " endcmap CMapName currentdict /CMap defineresource pop end end";
                const toUnicode = pdf.ref({});
                const font = pdf.ref({
                    Type: "Font",
                    Subtype: "Type3",
                    FontBBox: box,
                    FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
                    CharProcs: procs,
                    Encoding: { Type: "Encoding", Differences: [0, ...names] },
                    FirstChar: 0,
                    LastChar: Math.max(codes.size - 1, 0),
                    Widths: widths,
                    Resources: { XObject: images },
                    ToUnicode: toUnicode,
                });

                toUnicode.end(new TextEncoder().encode(cmap));
                font.end();
                pdf.page.fonts[name] = font;
                doc.save();
                fill(paint, runColor);
                // Synthetic italic: a shear about the baseline, as for outline glyphs.
                if (op.skew !== 0) {
                    doc.transform(1, 0, -op.skew, 1, op.skew * op.y, 0);
                }

                doc.transform(1, 0, 0, -1, 0, pdf.page.height);
                pdf.addContent(`BT /${name} ${pdfNumber(op.size)} Tf ${shown.join(" ")} ET`);
                doc.restore();
                continue;
            }

            useFace(paint, face, op.size);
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

    return { kind: "drawn" };
}

/** The part of @pdflapas/wasm the layout uses; typed here so this package's declarations never name the optional package. */
export type WasmModule = {
    createWasmRenderer(options: { fonts: readonly Uint8Array[] }): Promise<{
        componentDisplayList(document: HtmlPresentationDocument): string;
        documentDisplayListWithReport(document: HtmlPresentationDocument, options: DocumentRenderOptions): Promise<{ json: string; warnings: string[]; missingFonts: MissingFont[] }>;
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

            // The report comes with the JSON: read after the await, it could be another render's on this renderer.
            return { kind: "json", ...(await wasm.renderer.documentDisplayListWithReport(document, options)) };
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
