import { describe, expect, test } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { MAX_TEXT_FIT_STEPS, pointsToPixels, pt } from "@pdflapas/model";
import { create as createFont, type Font } from "fontkit";
import { decodePng, encodePng, MemoryImage } from "image-in-browser";
import { JSDOM } from "jsdom";
import PDFDocument from "pdfkit";
import type PptxGenJS from "pptxgenjs";
import { modelToHtml, PuppeteerGen } from "../packages/pptxgenjs/src/html";
import { PuppeteerGen as NodePuppeteerGen } from "../packages/pptxgenjs/src/node";
import { PAGE_SIZES } from "../packages/pptxgenjs/src/pageLayouts";
import { RENDERING_TARGETS } from "../packages/pptxgenjs/src/target";
import { createPdfkitRenderer as createBrowserPdfkitRenderer, loadSystemFonts as browserLoadSystemFonts, type PdfkitRenderer } from "../packages/pdfkit/src/browser";
import { createPdfkitRenderer, loadSystemFonts } from "../packages/pdfkit/src/node";
import { createWasmRenderer, loadSystemFonts as loadWasmSystemFonts } from "../packages/wasm/src/node";
import { boxRadii, dilate, gaussianBlur } from "../packages/pdfkit/src/effect/filter";
import { composite } from "../packages/pdfkit/src/effect/raster";
import { filterChannel, outputChannel, readsSourceColors, runFilter, underSource } from "../packages/pdfkit/src/effect/svgFilter";
import { breakOpportunities } from "../packages/pdfkit/src/lineBreak";
import { record, strokeOutline } from "../packages/pdfkit/src/path";
import { layoutText } from "../packages/pdfkit/src/text/layout";
import { createShaper } from "../packages/pdfkit/src/text/shaper";
import { bitmapGlyph } from "../packages/pdfkit/src/text/bitmap";
import { type Face, faceChain, parseFonts, withEmbeddedFaces } from "../packages/pdfkit/src/fonts";
import { wasmComponentLayout } from "../packages/pdfkit/src/component";
import { type RenderResult, renderHtml } from "../packages/pdfkit/src/document";
import { px } from "../packages/pdfkit/src/css";
import { populateWebpDeck } from "./visual/wasm/format-deck";
import { spawnSync } from "node:child_process";
import { onPath } from "./onPath";

const PAGE = PAGE_SIZES.SCREEN_16X9.landscape;
/** The page height in points: PDFKit flips each text object about it, so a baseline `y` px from the top is written as `PAGE_HEIGHT_PT - y`. */
const PAGE_HEIGHT_PT = 405;
// A margin-0, top-anchored text block at 1 in, as the PowerPoint target draws it: moved down by its stretch (textStretchInches).
const STRETCHED_INCH = 96 * (1 + (RENDERING_TARGETS.powerpoint.textStretchInches ?? 0) / (PAGE_HEIGHT_PT / 72));
// Its underlines and strikes stay where the unstretched text puts them (data-decoration-shift, #942): that move up.
const STRETCH_DOWN = STRETCHED_INCH - 96;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
/** A 2x1 lossless WebP (ImageMagick 7.1), pdf-core's test picture. */
const WEBP = "data:image/webp;base64,UklGRhwAAABXRUJQVlA4TA8AAAAvAQAAAAcQ/Y/+ByKi/wEA";
const createDocument = () => new JSDOM("<!DOCTYPE html><html><head></head><body></body></html>").window.document;
const systemFonts = await loadSystemFonts();
const liberationSans = await loadSystemFonts({ match: /^LiberationSans-Regular\.ttf$/ });
const cjkSans = await loadSystemFonts({ match: /^NotoSansCJK-Regular\.ttc$/ }).catch(() => []);
const emojiFont = await loadSystemFonts({ match: /^NotoColorEmoji\.ttf$/ }).catch(() => []);
const pdftotext = onPath("pdftotext") ? "pdftotext" : null;

/** renderHtml() of a document the test knows to be valid. */
async function rendered(...args: Parameters<typeof renderHtml>): Promise<RenderResult> {
    const result = await renderHtml(...args);

    if (result.kind === "invalid") {
        throw new Error(result.message, { cause: result.cause });
    }

    return result;
}

/** The faces of font files the test knows to be intact. */
function facesOf(files: readonly Uint8Array[]): Face[] {
    const parsed = parseFonts(files);

    if (parsed.kind === "invalid") {
        throw new Error(parsed.message, { cause: parsed.cause });
    }

    return parsed.faces;
}

/** The inflated content streams of every page, in page order (PDFKit starts each with its y flip). */
function pageContents(pdf: Uint8Array): string[] {
    const bytes = Buffer.from(pdf);
    const contents: string[] = [];

    for (const match of bytes.toString("latin1").matchAll(/stream\n/g)) {
        const start = (match.index ?? 0) + match[0].length;

        try {
            const text = inflateSync(bytes.subarray(start, bytes.indexOf("endstream", start))).toString("latin1");

            if (text.startsWith("1 0 0 -1 0 ")) {
                contents.push(text);
            }
        } catch {
            // a stream that is not deflated (or not a content stream): fonts and images
        }
    }

    return contents;
}

/** The dictionaries of the image XObjects in `pdf`, in object order. */
function imageObjects(pdf: Uint8Array): string[] {
    const images: string[] = [];

    for (const [image] of Buffer.from(pdf)
        .toString("latin1")
        .matchAll(/<<[^<>]*\/Subtype \/Image[^<>]*>>/g)) {
        if (!image.includes("/DeviceGray")) {
            images.push(image);
        }
    }

    return images;
}

/**
 * Each drawn piece's position in CSS px from the slide's top left, and its font size in px: a text object's start, and
 * each piece a Td steps on to inside it (a line's run is one text object, #836).
 */
function texts(content: string): { x: number; baseline: number; size: number }[] {
    const pieces: { x: number; baseline: number; size: number }[] = [];
    // The text line's start and baseline (the last Tm, and the Tds after it) and the font size.
    let [line, baseline, size] = [0, 0, 0];

    for (const [, x, y, fontSize, step] of content.matchAll(/1 0 0 1 ([\d.-]+) ([\d.-]+) Tm(?:\n\/F\d+ ([\d.]+) Tf)?|\n([\d.-]+) 0 Td/g)) {
        if (step !== undefined) {
            line += Number(step);
            pieces.push({ x: line, baseline, size });
            continue;
        }

        [line, baseline] = [Number(x), PAGE_HEIGHT_PT - Number(y)];
        // A Tm without Tf moves to a mark, or back to the pen after it.
        if (fontSize !== undefined) {
            size = Number(fontSize);
            pieces.push({ x: line, baseline, size });
        }
    }

    return pieces;
}

async function render(renderer: PdfkitRenderer, populate: (pres: PuppeteerGen) => void): Promise<Uint8Array> {
    const pres = new PuppeteerGen(PAGE, { renderer, createDocument });

    populate(pres);

    return pres.toPdf();
}

describe("PDFKit renderer", () => {
    test("places a line at the box's inset and the profile's baseline, at the run's size", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const pdf = await render(renderer, pres => pres.addSlide().addText("Hello", { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial", fontSize: 18, margin: 0, valign: "top" }));

        // 1 in = 96 px; 18 pt = 24 px; the first baseline sits data-line-baseline (24 px for 1.2 x 24 px lines) below the top.
        expect(texts(pageContents(pdf)[0] ?? "")).toEqual([{ x: 96, baseline: 120, size: 24 }]);
        expect(renderer.warnings()).toEqual([]);
    });

    // #836: measured against PowerPoint's PDF export of synthetic decks, a line's run is one text object (its words and
    // spaces, which the PowerPoint target lays out as runs of their own), each later word placed with a Td from the one
    // before; a change of paint starts another.
    test("draws a line's run as one text object, a new one where the paint changes", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument, target: "powerpoint" });

        pres.addSlide().addText([{ text: "Lorem ipsum dolor sit " }, { text: "amet", options: { color: "FF0000" } }], { x: 0.5, y: 0.5, w: 6, h: 1, fontFace: "Arial", fontSize: 12 });
        const content = pageContents(await pres.toPdf())[0] ?? "";

        expect(content.match(/\bBT\b/g)?.length).toBe(2);
        // "ipsum", "dolor" and "sit" (each with the space after it): a step on from the word before.
        expect(content.match(/ 0 Td\n/g)?.length).toBe(3);
        expect(renderer.warnings()).toEqual([]);
    });

    test("mirrors the text back inside a box flipped one way, about its text area's middle (#627)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const options = { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial", fontSize: 18, margin: 0, valign: "top" } as const;
        const pdf = await render(renderer, pres => {
            pres.addSlide().addText("Hello", { ...options, flipH: true });
            pres.addSlide().addText("Hello", { ...options, flipH: true, flipV: true });
        });
        const [mirrored = "", turned = ""] = pageContents(pdf);
        // The text area runs from 96 to 480 px, so x maps to 576 - x; under both flips the box only turns.
        const mirror = /\n-1 0 -?0 1 576 0 cm\n/;

        expect(mirrored).toMatch(mirror);
        expect(turned).not.toMatch(mirror);
        expect(texts(mirrored)).toEqual([{ x: 96, baseline: 120, size: 24 }]);
        expect(renderer.warnings()).toEqual([]);
    });

    test("wraps a paragraph onto line boxes one line-height apart, and centres each line", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const words = "one two three four five six seven eight nine ten eleven twelve";
        const pdf = await render(renderer, pres => pres.addSlide().addText(words, { x: 1, y: 1, w: 1.5, h: 2, fontFace: "Arial", fontSize: 12, margin: 0, valign: "top", align: "center" }));
        // Each word is its own text object; a line is the words on one baseline.
        const drawn = texts(pageContents(pdf)[0] ?? "");
        const baselines = [...new Set(drawn.map(text => text.baseline))];

        expect(baselines.length).toBeGreaterThan(2);
        // 12 pt = 16 px at 1.2 line spacing: 19.2 px per line.
        for (const [index, baseline] of baselines.entries()) {
            expect(baseline).toBeCloseTo((baselines[0] ?? 0) + index * 19.2, 3);
        }

        for (const baseline of baselines) {
            const xs: number[] = [];

            for (const text of drawn) {
                if (text.baseline === baseline) {
                    xs.push(text.x);
                }
            }

            expect(Math.min(...xs)).toBeGreaterThan(96);
        }
    });

    test("draws a stretched image over its box, clipped to it", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: PNG, x: 2, y: 1, w: 1, h: 0.5 }));
        const content = pageContents(pdf)[0] ?? "";

        expect(content).toContain("192 96 96 48 re\nW n");
        // The image matrix maps the unit square onto the box, flipped to PDFKit's y-down space: bottom edge at 144 px.
        expect(content).toContain("96 0 0 -48 192 144 cm\n/I1 Do");
    });

    test("paginates HTML that is not a profile document, at the page size when it sets none", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const pdf = Buffer.from(await renderer.render({ html: "<!DOCTYPE html><p>Any HTML</p>", pageSize: PAGE })).toString("latin1");

        expect(pdf.match(/\/MediaBox \[[^\]]*\]/g)).toEqual(["/MediaBox [0 0 720 405]"]);
        await renderer.close();
    });

    test("reads a data URI's parameters before base64, and names the image whose payload does not decode (#448)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument });

        pres.addSlide().addImage({ data: PNG, x: 2, y: 1, w: 1, h: 0.5 });
        const document = await pres.toHtml();
        const html = (src: string) => ({ ...document, html: document.html.replace(PNG, src) });

        expect(document.html).toContain(PNG);
        expect(pageContents(await renderer.render(html(PNG.replace(";base64", ";charset=utf-8;base64"))))[0]).toContain("/I1 Do");
        await expect(renderer.render(html("data:image/png;base64,!!!!"))).rejects.toThrow("invalid PdfLapas HTML: image 'Image 0' has a data: URI whose payload is not base64; encode the image bytes as base64 after ';base64,'");
        await expect(renderer.render(html("data:image/png,%zz"))).rejects.toThrow("image 'Image 0' has a data: URI whose payload is not percent-encoded (%XX)");
    });

    test("throws on what it cannot draw, or lists it in warnings() under onUnsupported: warn", async () => {
        // A keycap's ring (the PowerPoint target writes keycaps) is one thing PDFKit still reports.
        const render = (renderer: PdfkitRenderer) => {
            const pres = new PuppeteerGen(PAGE, { renderer, createDocument, target: "powerpoint" });

            pres.addSlide().addTable([[{ text: "x1\uFE0F\u20E3", options: { fontFace: "Arial" } }]], { x: 1, y: 1, w: 2 });

            return pres.toPdf();
        };

        await expect(render(await createPdfkitRenderer({ fonts: systemFonts }))).rejects.toThrow(
            /The PDFKit renderer cannot draw everything in this presentation \(pass \{ onUnsupported: "warn" \} to render anyway\):\n- slide 1: object 'Table 0': a keycap is drawn as its base character, without its ring/,
        );
        const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const pdf = await render(renderer);

        expect(Buffer.from(pdf).toString("latin1").startsWith("%PDF-")).toBe(true);
        expect(renderer.warnings()).toEqual(["slide 1: object 'Table 0': a keycap is drawn as its base character, without its ring"]);
    });

    test("draws a chart's SVG in its box, clipped to it, as pdf-core draws it (#651)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const deck = new NodePuppeteerGen(PAGE);

        deck.addSlide().addChart("bar", [{ name: "Lorem", labels: ["ipsum", "dolor"], values: [1, 2] }], { x: 1, y: 1, w: 4, h: 3 });
        const content = pageContents(await renderer.render(await deck.toHtml()))[0] ?? "";

        // The 384 x 288 px box at (96, 96) clips the drawing, whose axis labels are text.
        expect(content).toContain("96 96 384 288 re\nW n");
        expect(texts(content).length).toBeGreaterThan(2);
        expect(renderer.warnings()).toEqual([]);
    });

    test("draws a paginated document's pages from @pdflapas/wasm's display list, a loaded font embedded (#873)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const [mono] = await loadWasmSystemFonts({ match: /^LiberationMono-Regular\.ttf$/ });
        const html = `<!DOCTYPE html><html><head><title>Pages</title><style>@font-face { font-family: Loaded; src: url(mono.ttf) } @page { size: 4in 3in; margin: 0 } @page wide { size: 6in 3in } p { font: 16px Loaded } #b { page: wide }</style></head><body><p><a href="#b">Ahead</a></p><p id="b"><a href="https://example.com/" title="Out">Back</a></p></body></html>`;
        const loaded: string[] = [];
        const pdf = Buffer.from(
            await renderer.render(
                { html, pageSize: PAGE },
                {
                    baseUrl: "https://example.test/",
                    loadResource: url => {
                        loaded.push(url);

                        return mono;
                    },
                },
            ),
        ).toString("latin1");

        expect(loaded).toEqual(["https://example.test/mono.ttf"]);
        // Each page at its own size; the named page's link, the other page's jump to it, the title.
        expect(pdf.match(/\/MediaBox \[0 0 \d+ \d+\]/g)).toEqual(["/MediaBox [0 0 288 216]", "/MediaBox [0 0 432 216]"]);
        expect(pdf).toContain("/URI (https://example.com/)");
        expect(pdf).toContain("/Contents (Out)");
        expect(pdf).toMatch(/\/S \/GoTo\n\/D \(page-1-16\)/);
        // 16px down the 216pt page: 204pt up from its bottom.
        expect(pdf).toMatch(/\(page-1-16\) \[\d+ 0 R \/XYZ null 204 null\]/);
        expect(pdf).toMatch(/\/Title \d+ 0 R/);
        expect(pdf).toContain("(Pages)");
        expect(pdf).toMatch(/\/FontName \/[A-Z]{6}\+LiberationMono/);
        expect(renderer.warnings()).toEqual([]);
        await expect(renderer.render({ html: `<img src="a.png">`, pageSize: PAGE })).rejects.toThrow("a document loads no file or URL");
        await renderer.close();
    });

    // #1084: another render on the renderer's WASM layout resets its warnings while this one awaits its resources.
    test("overlapping paginated renders each report their own warnings", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const tile = Buffer.from(PNG.slice(PNG.indexOf(",") + 1), "base64");
        const options = { baseUrl: "https://example.test/", loadResource: async () => tile };
        const broken = { html: `<p><a href="#nowhere">Lorem</a></p><img src="a.png">`, pageSize: PAGE };
        const clean = { html: `<p>Lorem</p><img src="a.png">`, pageSize: PAGE };

        for (const order of [
            [broken, clean],
            [clean, broken],
        ]) {
            const results = await Promise.allSettled(order.map(document => renderer.render(document, options)));

            expect(results.map(result => (result.status === "rejected" ? String(result.reason) : "pdf"))).toEqual(order.map(document => (document === broken ? expect.stringContaining("no element has the id 'nowhere'") : "pdf")));
        }
    });

    test("writes no link to a slide that has no page, which it reports (#1086)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const pdf = Buffer.from(
            await render(renderer, pres => {
                pres.addSlide()
                    .addText("hidden", { x: 1, y: 1, w: 3, h: 1, hyperlink: { slide: 2 } })
                    .addShape("rect", { x: 1, y: 2, w: 1, h: 1, fill: { color: "FF0000" }, hyperlink: { slide: 2 } })
                    .addText("first", { x: 1, y: 3, w: 3, h: 1, hyperlink: { slide: 1 } });
                pres.addSlide().hidden = true;
            }),
        ).toString("latin1");

        expect(renderer.warnings()).toContain("a link to slide 2, which has no page, is not drawn");
        expect(pdf).not.toContain("(slide-2)");
        expect(pdf.match(/\/S \/GoTo\n\/D \(slide-1\)/g)).toHaveLength(1);
    });

    test("draws a component's nested sized boxes itself and other markup from @pdflapas/wasm's display list (#651, #871)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const deck = new NodePuppeteerGen(PAGE);

        deck.registerComponent("test/bar", 1, { render: () => `<div style="width:100%;height:100%;background:#E0E0E0"><div style="width:75%;height:200%;background:#4472C4"></div></div>` });
        deck.registerComponent("test/text", 1, { render: () => `<div style="width:100%;height:100%;background:#E0E0E0;font-family:Arial"><strong>Lorem</strong> ipsum</div>` });
        deck.addSlide().addComponent({ type: "test/bar", version: 1, props: {} }, { x: 1, y: 1, w: 4, h: 0.5 });
        deck.addSlide().addComponent({ type: "test/text", version: 1, props: {} }, { x: 1, y: 1, w: 4, h: 0.5 });
        const pdf = await renderer.render(await deck.toHtml());
        const [bar = "", text = ""] = pageContents(pdf);

        // Each box at the component's top-left, the inner one 75% wide and 200% tall, clipped to the 384 x 48 px box.
        expect(bar).toContain("96 96 384 48 re\nW n");
        expect(bar).toMatch(/0\.87843\d* 0\.87843\d* 0\.87843\d* scn\n\/Gs1 gs\n96 96 384 48 re\nf/);
        expect(bar).toContain("96 96 288 96 re\nf");
        // The text component's laid-out box, filled under the box, and its two runs (bold, regular) in glyph ids.
        expect(text).toContain("96 96 384 48 re\nW n");
        expect(text).toContain("1 0 0 1 96 96 cm");
        const runs = [...text.matchAll(/\/(F\d+) [\d.]+ Tf\n\[([^\]]*)\] TJ/g)];

        expect(runs.map(([, font]) => font)).toHaveLength(2);
        expect(new Set(runs.map(([, font]) => font)).size).toBe(2);
        // ToUnicode: the glyphs of each run read back as the run's text.
        const unicode: string[][] = [];

        for (const match of Buffer.from(pdf)
            .toString("latin1")
            .matchAll(/stream\n/g)) {
            const start = (match.index ?? 0) + match[0].length;
            const bytes = Buffer.from(pdf).subarray(start, Buffer.from(pdf).indexOf("endstream", start));
            let cmap: string;

            try {
                cmap = inflateSync(bytes).toString("latin1");
            } catch {
                continue;
            }

            for (const [, first, entries] of cmap.matchAll(/<([0-9a-f]{4})> <[0-9a-f]{4}> \[([^\]]*)\]/g)) {
                const map: string[] = [];

                for (const [index, [, hex]] of [...(entries ?? "").matchAll(/<([0-9a-f ]*)>/g)].entries()) {
                    let text = "";

                    for (const [unit] of (hex ?? "").matchAll(/[0-9a-f]{4}/g)) {
                        text += String.fromCharCode(Number.parseInt(unit, 16));
                    }

                    map[Number.parseInt(first ?? "0", 16) + index] = text;
                }

                unicode.push(map);
            }
        }

        // Fonts are numbered in the order PDFKit embeds them; try each CMap for each run.
        const read = runs.map(([, , glyphs]) => {
            const ids = [...(glyphs ?? "").matchAll(/<([0-9a-f]{4})>/g)].map(([, hex]) => Number.parseInt(hex ?? "0", 16));

            return unicode.map(map => ids.map(id => map[id] ?? "?").join(""));
        });

        expect(read[0]).toContain("Lorem");
        expect(read[1]).toContain(" ipsum");
        expect(renderer.warnings()).toEqual([]);
        await renderer.close();
    });

    test("draws a component's <img> and inline <svg> from the display list, clipped to their content boxes (#890)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const deck = new NodePuppeteerGen(PAGE);

        deck.registerComponent("test/pictures", 1, {
            render: () => `<div style="display:flex"><img src="${PNG}" style="width:40px;height:20px;border-radius:4px"><svg width="40" height="20"><rect width="40" height="20" fill="#FF0000"/></svg></div>`,
        });
        deck.addSlide().addComponent({ type: "test/pictures", version: 1, props: {} }, { x: 1, y: 1, w: 4, h: 0.5 });
        const [content = ""] = pageContents(await renderer.render(await deck.toHtml()));

        // The PNG as an image XObject over its 40 x 20 px box, under a clip with the rounded corners' curves.
        expect(content).toMatch(/ c\n[^]*W n\nq\n[^]*40 0 0 -20 0 20 cm\n\/I1 Do/);
        // The SVG as vector paths in red, beside it.
        expect(content).toMatch(/1 0 0 scn\n[^]*re\nf/);
        expect(renderer.warnings()).toEqual([]);
        await renderer.close();
    });

    test("draws a component's gradients, shadows, transforms and dashed borders from the display list (#892)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const deck = new NodePuppeteerGen(PAGE);

        deck.registerComponent("test/effects", 1, {
            render: () =>
                `<div style="display:flex;gap:20px;padding:10px"><div style="width:60px;height:30px;background:linear-gradient(to right, #FF0000, #0000FF)"></div><div style="width:60px;height:30px;background:radial-gradient(#FFFF00, transparent)"></div><div style="width:60px;height:30px;box-shadow:2px 2px 4px rgba(0,0,0,0.5)"></div><div style="width:60px;height:30px;border:3px dashed #00FF00;transform:rotate(90deg)"></div></div>`,
        });
        deck.addSlide().addComponent({ type: "test/effects", version: 1, props: {} }, { x: 1, y: 1, w: 4, h: 1 });
        const pdf = await renderer.render(await deck.toHtml());
        const [content = ""] = pageContents(pdf);
        const text = new TextDecoder("latin1").decode(pdf);

        // The gradients as shading patterns, the radial one fading through a soft mask.
        expect(content).toMatch(/\/Pattern cs\n\/Sh\d+ scn/);
        expect(text).toContain("/ShadingType 2");
        expect(text).toContain("/ShadingType 3");
        // The shadow as an image XObject masked by its blur, at its whole px box.
        expect(content).toMatch(/\/CS\d+ Do/);
        expect(text).toMatch(/\/ColorSpace \/DeviceGray[^]*\/Decode/);
        // The rotated box about its centre (a quarter turn), its dashes clipped side by side.
        expect(content).toMatch(/0 1 -1 0 [\d.-]+ [\d.-]+ cm/);
        expect(renderer.warnings()).toEqual([]);
        await renderer.close();
    });

    test.skipIf(!pdftotext)("keeps the text of a transformed component box extractable, in PDFKit and WASM (#892)", async () => {
        const pdfkit = await createPdfkitRenderer({ fonts: systemFonts });
        const wasm = await createWasmRenderer({ fonts: await loadWasmSystemFonts() });
        const deck = new NodePuppeteerGen(PAGE);

        deck.registerComponent("test/turned", 1, {
            render: () => `<div style="margin:20px;width:200px;font-family:Arial;font-size:16px;transform:rotate(-5deg) scale(1.2);box-shadow:0 2px 6px #808080;background:linear-gradient(#FFFFFF, #E0E0E0)">Lorem ipsum dolor</div>`,
        });
        deck.addSlide().addComponent({ type: "test/turned", version: 1, props: {} }, { x: 1, y: 1, w: 4, h: 1 });
        const directory = await mkdtemp(join(tmpdir(), "pdfkit-turned-"));

        try {
            for (const renderer of [pdfkit, wasm]) {
                const file = join(directory, "deck.pdf");

                await writeFile(file, await renderer.render(await deck.toHtml()));
                const text = spawnSync(pdftotext ?? "pdftotext", ["-raw", "-enc", "UTF-8", file, "-"]).stdout.toString();

                expect(text.trim().split(/\s+/)).toEqual(["Lorem", "ipsum", "dolor"]);
            }
        } finally {
            await rm(directory, { recursive: true, force: true });
            await pdfkit.close();
            await wasm.close();
        }
    });

    test.skipIf(!pdftotext || !emojiFont.length)("draws a component's colour emoji as a Type 3 font of PNG glyphs, with the word box WASM's has (#880)", async () => {
        const [cbdtFont] = facesOf(emojiFont);
        const glyphs = cbdtFont?.glyphs;

        // Noto Color Emoji's one strike: 136 x 128 px PNGs at 109 ppem.
        expect(glyphs?.kind).toBe("bitmap");
        if (glyphs?.kind === "bitmap") {
            // `as`: fontkit gives a bitmap face no glyph objects, so its cmap is read directly.
            const id = (cbdtFont?.font as unknown as { _cmapProcessor: { lookup(code: number): number } })._cmapProcessor.lookup(0x1f642);
            const glyph = bitmapGlyph(glyphs.cblc, glyphs.cbdt, id, 20);

            expect(glyph.kind === "png" && [glyph.ppem, glyph.width, glyph.height, [...glyph.png.subarray(1, 4)]]).toEqual([109, 136, 128, [0x50, 0x4e, 0x47]]);
            expect(bitmapGlyph(glyphs.cblc, glyphs.cbdt, 0xffff, 20).kind).toBe("none");
            expect(bitmapGlyph(glyphs.cblc.subarray(0, 20), glyphs.cbdt, 1, 20).kind).toBe("none");
        }

        const pdfkit = await createPdfkitRenderer({ fonts: [...liberationSans, ...emojiFont] });
        const wasm = await createWasmRenderer({ fonts: [...liberationSans, ...emojiFont] });
        const deck = new NodePuppeteerGen(PAGE);

        deck.registerComponent("test/emoji", 1, { render: () => `<p style="margin:0;font-family:'Liberation Sans';font-size:20px">Lorem 🙂 ipsum</p>` });
        deck.addSlide().addComponent({ type: "test/emoji", version: 1, props: {} }, { x: 1, y: 1, w: 4, h: 1 });
        const directory = await mkdtemp(join(tmpdir(), "pdfkit-emoji-"));
        const boxes: string[][] = [];

        try {
            for (const renderer of [pdfkit, wasm]) {
                const file = join(directory, "deck.pdf");
                const pdf = await renderer.render(await deck.toHtml());

                await writeFile(file, pdf);
                if (renderer === pdfkit) {
                    const text = new TextDecoder("latin1").decode(pdf);

                    // A colour picture (RGB with an alpha mask), not an outline glyph or a missing one.
                    expect(text).toContain("/Subtype /Type3");
                    expect(imageObjects(pdf).some(image => image.includes("/DeviceRGB") && image.includes("/SMask"))).toBe(true);
                    expect(pdfkit.warnings()).toEqual([]);
                }

                const words = spawnSync(pdftotext ?? "pdftotext", ["-bbox", file, "-"]).stdout.toString();

                boxes.push(
                    [...words.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="[\d.]+" yMax="([\d.]+)">(.*?)<\/word>/g)].map(([, x, top, bottom, word]) => `${word} ${Number(x).toFixed(1)} ${Number(top).toFixed(1)} ${Number(bottom).toFixed(1)}`),
                );
            }

            // Neither writes the emoji font's ascent or descent, as Chromium does not: a reader's default box for both.
            expect(boxes[0]?.map(box => box.split(" ")[0])).toEqual(["Lorem", "🙂", "ipsum"]);
            expect(boxes[0]).toEqual(boxes[1]!);
        } finally {
            await rm(directory, { recursive: true, force: true });
            await pdfkit.close();
            await wasm.close();
        }
    });

    test.skipIf(!pdftotext)("writes the text of an SVG picture so a reader extracts it, after a component drew its glyphs (#890)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><text x="10" y="30" font-family="Liberation Sans" font-size="16">Lorem</text></svg>`;
        const directory = await mkdtemp(join(tmpdir(), "pdfkit-svg-text-"));
        const text = async (deck: NodePuppeteerGen) => {
            const file = join(directory, "deck.pdf");

            await writeFile(file, await renderer.render(await deck.toHtml()));

            return spawnSync(pdftotext ?? "pdftotext", ["-enc", "UTF-8", file, "-"])
                .stdout.toString()
                .trim();
        };

        try {
            // A component's text in the same face comes first: its glyphs are fontkit's cached ones from then on.
            const first = new NodePuppeteerGen(PAGE);

            first.registerComponent("test/text", 1, { render: () => `<p style="margin:0;font-family:'Liberation Sans';font-size:16px">Lorem</p>` });
            first.addSlide().addComponent({ type: "test/text", version: 1, props: {} }, { x: 1, y: 1, w: 2, h: 1 });
            expect(await text(first)).toBe("Lorem");

            const second = new NodePuppeteerGen(PAGE);

            second.registerComponent("test/svg", 1, { render: () => svg });
            second.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 2, h: 1 });
            second.addSlide().addComponent({ type: "test/svg", version: 1, props: {} }, { x: 1, y: 1, w: 2, h: 1 });
            expect((await text(second)).split("\f").map(page => page.trim())).toEqual(["Lorem", "Lorem"]);
            expect(renderer.warnings()).toEqual([]);
        } finally {
            await rm(directory, { recursive: true, force: true });
            await renderer.close();
        }
    });

    test.skipIf(!cjkSans.length)("writes a font's ascent and descent as Chromium does, for slide and component text alike (#880, #922)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: [...liberationSans, ...cjkSans] });
        const deck = new NodePuppeteerGen(PAGE);
        const slide = deck.addSlide();

        slide.addText("Lorem 日本", { x: 1, y: 3, w: 4, h: 0.5, fontFace: "Noto Sans CJK JP" });
        deck.registerComponent("test/cjk", 1, { render: () => `<p style="margin:0;font-family:'Noto Sans CJK JP'">Lorem 日本</p>` });
        slide.addComponent({ type: "test/cjk", version: 1, props: {} }, { x: 1, y: 1, w: 4, h: 0.5 });
        const pdf = new TextDecoder("latin1").decode(await renderer.render(await deck.toHtml()));

        // Chromium writes a CFF face without an ascent or descent, and readers take its subset's bounds, the typo ones
        // (880 and -120 of 1000 units) for CJK glyphs, not PDFKit's hhea ones (1160 and -288): the slide and the
        // component share the face's one font, with the typo ones.
        expect(pdf).not.toContain("/Ascent 1160\n/Descent -288");
        expect(pdf.split("/Ascent 880\n/Descent -120").length).toBe(2);
        await renderer.close();
    });

    test.skipIf(!pdftotext)("reads each span of a component line once, where its spans share one face and size (#878)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const deck = new NodePuppeteerGen(PAGE);

        // The plain style comes back after the red span, in the same shaped run.
        deck.registerComponent("test/spans", 1, {
            render: () => `<p style="margin:0;font-family:Arial;font-size:16px">Lorem ipsum <span style="color:#C00000">dolor</span> sit amet</p>`,
        });
        deck.addSlide().addComponent({ type: "test/spans", version: 1, props: {} }, { x: 1, y: 1, w: 4, h: 0.5 });
        const directory = await mkdtemp(join(tmpdir(), "pdfkit-spans-"));

        try {
            const file = join(directory, "deck.pdf");

            await writeFile(file, await renderer.render(await deck.toHtml()));
            const text = spawnSync(pdftotext ?? "pdftotext", ["-enc", "UTF-8", file, "-"]).stdout.toString();

            expect(text.trim()).toBe("Lorem ipsum dolor sit amet");
        } finally {
            await rm(directory, { recursive: true, force: true });
            await renderer.close();
        }
    });

    test.skipIf(!pdftotext)("keeps justified, letter-spaced and word-spaced component text extractable as the same words, in PDFKit and WASM (#894)", async () => {
        const pdfkit = await createPdfkitRenderer({ fonts: systemFonts });
        const wasm = await createWasmRenderer({ fonts: await loadWasmSystemFonts() });
        const deck = new NodePuppeteerGen(PAGE);
        const words = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore";
        const p = "margin:0;font-family:Arial;font-size:14px;line-height:16px";

        // Justified spaces widen, letter-spacing follows every character: neither splits a word or joins two.
        deck.registerComponent("test/spaced", 1, {
            render: () => `<p style="${p};width:220px;text-align:justify">${words}</p><p style="${p};letter-spacing:0.2em">Lorem ipsum</p><p style="${p};letter-spacing:-0.5px;word-spacing:6px">dolor sit amet</p>`,
        });
        deck.addSlide().addComponent({ type: "test/spaced", version: 1, props: {} }, { x: 1, y: 1, w: 4, h: 1.5 });
        const directory = await mkdtemp(join(tmpdir(), "pdfkit-spaced-"));

        try {
            for (const renderer of [pdfkit, wasm]) {
                const file = join(directory, "deck.pdf");

                await writeFile(file, await renderer.render(await deck.toHtml()));
                // Reading order, not -raw's stream order: -raw splits letter-spaced words, Chromium's PDF too.
                const text = spawnSync(pdftotext ?? "pdftotext", ["-enc", "UTF-8", file, "-"]).stdout.toString();

                expect(text.trim().split(/\s+/)).toEqual([...words.split(" "), "Lorem", "ipsum", "dolor", "sit", "amet"]);
            }
        } finally {
            await rm(directory, { recursive: true, force: true });
            await pdfkit.close();
            await wasm.close();
        }
    });

    test.skipIf(!pdftotext)("draws decorations, list markers, floats and <hr>, the text extracting as Chromium's does, in PDFKit and WASM (#873)", async () => {
        const pdfkit = await createPdfkitRenderer({ fonts: systemFonts });
        const wasm = await createWasmRenderer({ fonts: await loadWasmSystemFonts() });
        const deck = new NodePuppeteerGen(PAGE);

        // Underlined words read as the same words; bullets are shapes, numbers text before their item, as in Chromium's PDF.
        deck.registerComponent("test/inline", 1, {
            render: () =>
                `<div style="font-family:Arial;font-size:14px;color:#C00000"><p style="margin:0"><u>Lorem gypsy</u> <s>ipsum</s> <a href="https://example.com/">dolor</a></p><hr><div style="float:left;width:30px;height:20px;background:#4472C4"></div><ul style="margin:0"><li>Alpha</li><li>Bravo</li></ul><ol start="9" style="margin:0"><li>Nine</li><li>Ten</li></ol></div>`,
        });
        deck.addSlide().addComponent({ type: "test/inline", version: 1, props: {} }, { x: 1, y: 1, w: 4, h: 2.5 });
        const directory = await mkdtemp(join(tmpdir(), "pdfkit-inline-"));

        try {
            for (const renderer of [pdfkit, wasm]) {
                const file = join(directory, "deck.pdf");
                const pdf = await renderer.render(await deck.toHtml());

                await writeFile(file, pdf);
                const text = spawnSync(pdftotext ?? "pdftotext", ["-enc", "UTF-8", file, "-"]).stdout.toString();

                expect(text.trim().split(/\s+/)).toEqual(["Lorem", "gypsy", "ipsum", "dolor", "Alpha", "Bravo", "9.", "Nine", "10.", "Ten"]);
            }

            // The underline in the text's red, the link's in its blue, the <hr>'s greys.
            const [content = ""] = pageContents(await pdfkit.render(await deck.toHtml()));

            expect(content).toMatch(/0\.7529\d* 0 0 scn\n\/Gs1 gs\n0 13\.625 m/);
            expect(content).toMatch(/0 0 0\.9333\d* scn\n\/Gs1 gs\n[\d.]+ 13\.625 m/);
            expect(content).toMatch(/0\.6039\d* 0\.6039\d* 0\.6039\d* scn/);
            expect(pdfkit.warnings()).toEqual([]);
        } finally {
            await rm(directory, { recursive: true, force: true });
            await pdfkit.close();
            await wasm.close();
        }
    });

    test.skipIf(!pdftotext)("leaves the glyphs a component clips away out of the text layer, as Chromium does, in PDFKit and WASM (#879)", async () => {
        const pdfkit = await createPdfkitRenderer({ fonts: systemFonts });
        const wasm = await createWasmRenderer({ fonts: await loadWasmSystemFonts() });
        const deck = new NodePuppeteerGen(PAGE);
        const line = "white-space:nowrap;overflow:hidden;font-family:Arial;font-size:14px";

        // Partly outside (the glyph the clip cuts stays), fully outside (the line below the box), and nested clips.
        deck.registerComponent("test/clipped", 1, {
            render: () =>
                `<div style="${line};width:100px">Alpha Bravo Charlie Delta</div><div style="overflow:hidden;font-family:Arial;font-size:20px;line-height:20px;height:12px">Gamma<br>Kilo</div><div style="overflow:hidden;width:100px"><div style="${line};width:300px">Lima Mike November</div></div>`,
        });
        deck.addSlide().addComponent({ type: "test/clipped", version: 1, props: {} }, { x: 1, y: 1, w: 4, h: 1 });
        const directory = await mkdtemp(join(tmpdir(), "pdfkit-clipped-"));

        try {
            for (const renderer of [pdfkit, wasm]) {
                const file = join(directory, "deck.pdf");

                await writeFile(file, await renderer.render(await deck.toHtml()));
                const text = spawnSync(pdftotext ?? "pdftotext", ["-enc", "UTF-8", file, "-"]).stdout.toString();

                expect(text.trim().split(/\s+/)).toEqual(["Alpha", "Bravo", "Cha", "Gamma", "Lima", "Mike", "Nove"]);
            }
        } finally {
            await rm(directory, { recursive: true, force: true });
            await pdfkit.close();
            await wasm.close();
        }
    });

    test("loads @pdflapas/wasm only for a component it cannot draw as boxes, and reports by name when it is not installed (#871)", async () => {
        const faces = facesOf(liberationSans);
        const html = async (markup: string | undefined) => {
            const deck = new NodePuppeteerGen(PAGE);

            deck.addSlide().addText("Lorem", { x: 1, y: 1, w: 3, h: 1 });
            if (markup !== undefined) {
                deck.registerComponent("test/markup", 1, { render: () => markup });
                deck.addSlide().addComponent({ type: "test/markup", version: 1, props: {} }, { x: 1, y: 1, w: 4, h: 0.5, objectName: "Lorem" });
            }

            return (await deck.toHtml()).html;
        };
        let imports = 0;
        const missing = wasmComponentLayout(liberationSans, async () => {
            imports += 1;
            throw new Error("Cannot find package '@pdflapas/wasm'");
        });

        for (const markup of [undefined, `<div style="width:50%;height:100%;background:#E0E0E0"></div>`]) {
            expect((await rendered(await html(markup), faces, missing.layOut)).warnings).toEqual([]);
        }

        expect(imports).toBe(0);
        const { warnings } = await rendered(await html("<p>Lorem</p>"), faces, missing.layOut);

        expect(imports).toBe(1);
        expect(warnings).toEqual(["slide 2: object 'Lorem': component markup other than nested <div> boxes styled inline (text) is not drawn: install @pdflapas/wasm to draw it, PDFKit lays components out with it"]);
        await missing.close();
    });

    test("rejects the component markup the WASM renderer rejects, with its message (#871)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const deck = new NodePuppeteerGen(PAGE);

        deck.registerComponent("test/filter", 1, { render: () => '<div style="filter: blur(2px)">Lorem</div>' });
        deck.addSlide().addComponent({ type: "test/filter", version: 1, props: {} }, { x: 1, y: 2, w: 2, h: 1, objectName: "Lorem" });
        await expect(renderer.render(await deck.toHtml())).rejects.toThrow(
            "invalid PdfLapas HTML: slide 1: object 'Lorem': component 'test/filter' v1: CSS property 'filter' on <div> is not drawn by the WASM renderer: render this component with Puppeteer",
        );
        await renderer.close();
    });

    test("turns vertical text a quarter, its lines down or up the box as pdf-core's draw_text does (#647)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        // A 1 x 3 in box at (1 in, 1 in): 96 x 288 px from (96, 96), two lines of 18 pt Arial, top-anchored.
        const box = (vert: PptxGenJS.TextPropsOptions["vert"]) => (pres: PuppeteerGen) => pres.addSlide().addText("Ab\nCd", { x: 1, y: 1, w: 1, h: 3, fontFace: "Arial", fontSize: 18, margin: 0, valign: "top", vert });
        const drawn = async (vert: PptxGenJS.TextPropsOptions["vert"]) => {
            const content = pageContents(await render(renderer, box(vert)))[0] ?? "";

            return { frame: content.match(/(0 -?1 -?1 0 [\d.]+ [\d.]+) cm/)?.[1], baselines: texts(content).map(text => text.baseline) };
        };
        const vertical = await drawn("vert");
        const mongolian = await drawn("mongolianVert");

        // Clockwise from the box's top-right corner (192, 96) px; counter-clockwise from its bottom-left one (96, 384).
        expect(vertical.frame).toBe("0 1 -1 0 192 96");
        expect((await drawn("eaVert")).frame).toBe("0 1 -1 0 192 96");
        expect((await drawn("vert270")).frame).toBe("0 -1 1 0 96 384");
        expect(mongolian.frame).toBe("0 1 -1 0 192 96");
        // In the turned frame the lines stack down from its top (the box's right side); Mongolian ones from its bottom
        // (the box's left side), the first line furthest down, each the same distance from its slot's top.
        const [first = 0, second = 0] = vertical.baselines;
        const [mongolianFirst = 0, mongolianSecond = 0] = mongolian.baselines;

        expect(second).toBeGreaterThan(first);
        expect(mongolianFirst).toBeGreaterThan(mongolianSecond);
        expect(mongolianFirst - mongolianSecond).toBeCloseTo(second - first, 6);
        expect(renderer.warnings()).toEqual([]);
    });

    test("stands East Asian characters upright on an eaVert line's central baseline, as pdf-core does (#828)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const content = pageContents(await render(renderer, pres => pres.addSlide().addText("縦書", { x: 1, y: 1, w: 1, h: 3, margin: 0, fontFace: "Noto Sans CJK JP", fontSize: 24, vert: "eaVert", valign: "top" })))[0] ?? "";

        // The line turned from the box's top-right corner; in it each 32 px character turned back, its pen 16 px (the
        // vhea ascender, 0.5 em) further along, its middle on the 38.4 px line's middle (19.2 px) plus half its advance.
        expect(content).toContain("0 1 -1 0 192 96 cm");
        expect(content).toContain("0 -1 1 0 16 35.2 cm");
        expect(content).toContain("0 -1 1 0 48 35.2 cm");
        expect(renderer.warnings()).toEqual([]);
    });

    test("grows a turned fit: resize box down by its lines' extent across it, as pdf-core does (#828)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument });

        // A 0.5 x 0.5 in box at (1 in, 1 in): five lines of 12 pt Arial wrapped at the 48 px height, 19.2 px each, as WASM draws it.
        pres.addSlide().addText("Lorem ipsum dolor sit amet", { x: 1, y: 1, w: 0.5, h: 0.5, margin: 0, fontFace: "Arial", fontSize: 12, fill: { color: "E0E0E0" }, vert: "vert270" });
        // addText() never gives a box fit "resize" (#971), so the model states it, as a model written by hand can.
        const model = structuredClone(pres.getModel());
        const box = model.slides[0]?.objects[0];

        if (box?.kind !== "text") {
            throw new Error("expected the text box");
        }

        box.text.fit = "resize";
        const content = pageContents(await renderer.render(await modelToHtml(model, { createDocument })))[0] ?? "";
        const fill = content.match(/96 96 48 ([\d.]+) re\nf/)?.[1];
        const frame = content.match(/0 -1 1 0 96 ([\d.]+) cm/)?.[1];

        expect(texts(content)).toHaveLength(5);
        expect(Number(fill)).toBeCloseTo(96, 3);
        // Turned from the grown box's bottom-left corner.
        expect(Number(frame)).toBeCloseTo(96 + Number(fill), 6);
        expect(renderer.warnings()).toEqual([]);
    });

    test("stacks wordArtVert text one character a line on the LibreOffice target, as pdf-core's stack_lines does (#828)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument, target: "libreoffice" });

        pres.addSlide().addText("Lorem ipsum", { x: 1, y: 1, w: 2, h: 1.5, margin: 0, fontFace: "Arial", fontSize: 18, vert: "wordArtVert", valign: "top" });
        const placed = texts(pageContents(await pres.toPdf())[0] ?? "");

        // Every character (the space too) on a 28.8 px line of its own, at the box's left.
        expect(placed).toHaveLength(11);
        for (const [index, { x, baseline }] of placed.entries()) {
            expect(x).toBe(96);
            expect(baseline - (placed[0]?.baseline ?? 0)).toBeCloseTo(28.8 * index, 6);
        }

        expect(renderer.warnings()).toEqual([]);
    });

    test("stacks wordArtVert and wordArtVertRtl text in columns on the PowerPoint target, as pdf-core does (#828)", async () => {
        const draw = async (vert: "wordArtVert" | "wordArtVertRtl") => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const pres = new PuppeteerGen(PAGE, { renderer, createDocument, target: "powerpoint" });

            pres.addSlide().addText("Lorem ipsum", { x: 1, y: 1, w: 2, h: 1.5, margin: 0, fontFace: "Arial", fontSize: 18, underline: { style: "sng" }, vert, valign: "top" });
            const content = pageContents(await pres.toPdf())[0] ?? "";

            expect(renderer.warnings()).toEqual([]);

            // Each column's first character, on the first baseline.
            const placed = texts(content);
            const columns: number[] = [];

            for (const { x, baseline } of placed) {
                if (baseline === placed[0]?.baseline) {
                    columns.push(x);
                }
            }

            return { content, columns };
        };
        const ltr = await draw("wordArtVert");
        const rtl = await draw("wordArtVertRtl");

        // "Lorem" is cut where it reaches the 144 px column, "ipsum" passes the next column's room and starts a third:
        // four columns from the left, each column's characters stepping down it; right to left, from the right.
        expect(texts(ltr.content)).toHaveLength(11);
        expect(ltr.columns).toHaveLength(4);
        expect(ltr.columns).toEqual([...ltr.columns].sort((a, b) => a - b));
        expect(rtl.columns).toEqual([...rtl.columns].sort((a, b) => b - a));
        // Each column's underline runs down it, left of its widest character: a band turned a quarter.
        expect(ltr.content.match(/0 1 -1 0 [\d.]+ [\d.]+ cm\n[\d.-]+ [\d.]+ [\d.]+ [\d.]+ re/g)).toHaveLength(4);
    });

    test("wraps a vertical table cell's text against its row (#647)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const content =
            pageContents(
                await render(renderer, pres => pres.addSlide().addTable([[{ text: "Lorem ipsum dolor sit amet", options: { textDirection: "vert270" } }]], { x: 1, y: 1, w: 1, colW: [1], rowH: [0.5], margin: 0, fontFace: "Arial", fontSize: 12 })),
            )[0] ?? "";

        // Turned counter-clockwise from the cell's bottom-left corner (96, 144) px, a word on each line of the 48 px row,
        // where the 96 px column would hold two.
        expect(content).toContain("0 -1 1 0 96 144 cm");
        expect(texts(content)).toHaveLength(5);
        expect(renderer.warnings()).toEqual([]);
    });

    describe("tables", () => {
        const solid = { type: "solid", pt: 3, color: "FF0000" } as const;
        const none = { type: "none" } as const;
        // Two 1 in columns, two 0.5 in rows, at (1 in, 1 in): grid lines at x 96/192/288 px and y 96/144/192 px.
        const grid = { x: 1, y: 1, colW: [1, 1], rowH: [0.5, 0.5], margin: 0, fontFace: "Arial", fontSize: 12 } satisfies PptxGenJS.TableProps;

        test("fills each cell's rect on the column grid, a merged cell over every column it spans", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const pdf = await render(renderer, pres => pres.addSlide().addTable([[{ text: "", options: { colspan: 2, fill: { color: "00FF00" } } }], [{ text: "", options: { fill: { color: "0000FF" } } }, { text: "" }]], grid));
            const content = pageContents(pdf)[0] ?? "";

            expect(content).toContain("0 1 0 scn\n/Gs1 gs\n96 96 192 48 re\nf");
            expect(content).toContain("0 0 1 scn\n/Gs1 gs\n96 144 96 48 re\nf");
            expect(renderer.warnings()).toEqual([]);
        });

        test("keeps the height of a row a merged cell ends in, which the HTML carries as its cells' text min-height", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const pdf = await render(renderer, pres => pres.addSlide().addTable([[{ text: "", options: { rowspan: 2 } }, { text: "" }], [{ text: "", options: { fill: { color: "0000FF" } } }]], grid));

            // The second row ends the merged cell: its <tr> has no height and its cells' text min-height is 48 px.
            expect(pageContents(pdf)[0] ?? "").toContain("0 0 1 scn\n/Gs1 gs\n192 144 96 48 re\nf");
            expect(renderer.warnings()).toEqual([]);
        });

        test("strokes each shared grid edge once, a run of equal edges as one line centred on the grid line", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const pdf = await render(renderer, pres =>
                pres.addSlide().addTable(
                    [
                        [
                            { text: "", options: { border: [solid, none, none, none] } },
                            { text: "", options: { border: [solid, none, none, none] } },
                        ],
                        [{ text: "" }, { text: "", options: { border: [none, none, none, { type: "dash", pt: 3, color: "0000FF" }] } }],
                    ],
                    { ...grid, border: none },
                ),
            );
            const strokes = [...(pageContents(pdf)[0] ?? "").matchAll(/([\d.]+) w\n(\d+) J\n(?:\[[^\]]*\] [\d.]+ d\n)?([\d.]+) ([\d.]+) m\n([\d.]+) ([\d.]+) l\nS/g)].map(([, width, cap, ...points]) => ({
                width: Number(width),
                cap: Number(cap),
                points: points.map(Number),
            }));

            // 3 pt = 4 px: the two top sides are one square-capped line across both columns; the dashed left side of the
            // second row's second cell is the shared vertical edge at x 192, butt-capped.
            expect(strokes).toEqual([
                { width: 4, cap: 2, points: [96, 96, 288, 96] },
                { width: 4, cap: 0, points: [192, 144, 192, 192] },
            ]);
        });

        test("places a cell's text at its margins, anchored in the row, and grows a row to its text", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const pdf = await render(renderer, pres =>
                pres.addSlide().addTable(
                    [
                        [
                            { text: "Top", options: { valign: "top", margin: [6, 0, 0, 12] } },
                            { text: "Bottom", options: { valign: "bottom" } },
                        ],
                        [{ text: "one\ntwo\nthree\nfour", options: { colspan: 2 } }],
                    ],
                    grid,
                ),
            );
            const drawn = texts(pageContents(pdf)[0] ?? "");
            // 12 pt = 16 px Arial: 19.2 px line boxes with the baseline (data-line-baseline) 16 px below their top.
            const baseline = 16;

            // Margins are in pt: top 6 pt = 8 px, left 12 pt = 16 px.
            expect(drawn[0]).toEqual({ x: 112, baseline: 104 + baseline, size: 16 });
            // Bottom anchored in the 48 px first row: one 19.2 px line box ending at 144.
            expect(drawn[1]?.x).toBe(192);
            expect(drawn[1]?.baseline).toBeCloseTo(144 - 19.2 + baseline, 3);
            // Four 19.2 px lines are taller than the 48 px row minimum, so the second row grows to 76.8 px.
            expect(drawn.slice(2).map(text => text.baseline)).toEqual([0, 1, 2, 3].map(line => expect.closeTo(144 + line * 19.2 + baseline, 3)));
            expect(renderer.warnings()).toEqual([]);
        });

        test("reports a table whose grid has more cells than the renderer draws, in bounded time (#448)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            const pres = new PuppeteerGen(PAGE, { renderer, createDocument });

            pres.addSlide().addTable([[{ text: "a" }, { text: "b" }]], grid);
            const document = await pres.toHtml();
            const [col = "", row = ""] = [/<col [^>]*>/.exec(document.html)?.[0], /<tr[\s\S]*?<\/tr>/.exec(document.html)?.[0]];
            // 4 000 columns and 300 rows of two cells each: 1.2 million grid cells from 400 KB of HTML.
            const html = document.html.replace(/<colgroup>[\s\S]*?<\/colgroup>/, `<colgroup>${col.repeat(4000)}</colgroup>`).replace(row, row.repeat(300));
            const start = performance.now();

            await renderer.render({ ...document, html });
            expect(performance.now() - start).toBeLessThan(1000);
            expect(renderer.warnings()).toEqual(["slide 1: object 'Table 0': a table of 300 rows and 4000 columns, past 1000000 grid cells, is not drawn; split it into several tables (addTable's autoPage)"]);
            await renderer.render(document);
            expect(renderer.warnings()).toEqual([]);
        });
    });

    test("draws shadows and glows within a per-render mask sample budget, as pdf-core does (GHSA-mc68-2mrj-jwhm)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        // Shapes larger than the mask's longest side each take a full mask: the budget holds four of them.
        const shadowed = (count: number) => (pres: PuppeteerGen) => {
            const slide = pres.addSlide();

            for (let index = 0; index < count; index++) {
                slide.addShape("rect", { x: 0, y: 0, w: 45, h: 45, fill: { color: "4472C4" }, shadow: { type: "outer", blur: 1, offset: 1, angle: 45, color: "000000", opacity: 0.5 } });
            }
        };

        await render(renderer, shadowed(5));
        expect(renderer.warnings()).toEqual(["slide 1: object 'Shape 4': shadows and glows past 67108864 mask samples per render not rendered"]);
        // The budget is per render.
        await render(renderer, shadowed(1));
        expect(renderer.warnings()).toEqual([]);
    }, 60_000);

    test("cuts an effect outline's dashes only where a mask can show them (GHSA-mc68-2mrj-jwhm)", () => {
        const style = { width: 1, cap: "butt", join: "miter", miterLimit: 10 } as const;
        const line = (length: number) => [
            {
                points: [
                    [0, 0],
                    [length, 0],
                ] as [number, number][],
                closed: false,
            },
        ];

        // A 2-unit pattern over 100 units: 50 dashes, one quadrilateral each.
        expect(strokeOutline(line(100), { ...style, dashes: [1, 1] })).toHaveLength(50);
        // A pattern finer than a mask sample is stroked solid: one quadrilateral, not 500,000.
        expect(strokeOutline(line(100), { ...style, dashes: [0.0001, 0.0001] })).toHaveLength(1);
        // Past tiny-skia's 1,000,000 dashes the stroke casts nothing, as in pdf-core.
        expect(strokeOutline(line(4_000_000), { ...style, dashes: [1, 1] })).toEqual([]);
    });

    test("draws a hairline dotted outline's shadow in bounded time", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const start = performance.now();

        await render(renderer, pres =>
            pres.addSlide().addShape("rect", { x: 0.5, y: 0.5, w: 9, h: 4.5, line: { color: "000000", width: 0.001, dashType: "sysDot" }, shadow: { type: "outer", blur: 4, offset: 4, angle: 45, color: "000000", opacity: 0.5 } }),
        );
        // About 3 s before the fix, about 25 ms after.
        expect(performance.now() - start).toBeLessThan(1000);
    });

    // #448: the mask budget counted samples, not edges; a shadowed path of 40 000 tall curves took 3.9 s and +1 GB.
    test("charges a shadow's outline edges to the budget, and reports one with too many", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument });

        pres.addSlide().addShape("triangle", { x: 1, y: 1, w: 4, h: 3, fill: { color: "4472C4" }, shadow: { type: "outer", blur: 6, offset: 4, angle: 45, color: "000000", opacity: 0.5 } });
        const document = await pres.toHtml();
        const curves = (count: number) => {
            let d = "M0 270";

            for (let index = 0; index < count; index++) {
                d += ` C${index * 0.02 + 10} 0 ${index * 0.02 + 20} 540 ${index * 0.02 + 30} 270`;
            }

            return document.html.replace(/(<path class="shape-face" d=")[^"]*"/, `$1${d}"`);
        };
        const start = performance.now();
        const shadowed = (pdf: Uint8Array) => (pageContents(pdf)[0] ?? "").includes("/FX1 Do");

        expect(shadowed(await renderer.render({ ...document, html: curves(40_000) }))).toBe(false);
        expect(performance.now() - start).toBeLessThan(1000);
        expect(renderer.warnings()).toEqual(["slide 1: object 'Shape 0': a shadow or glow whose outline has more than 500000 edges is not rendered"]);
        expect(shadowed(await renderer.render({ ...document, html: curves(100) }))).toBe(true);
        expect(renderer.warnings()).toEqual([]);
    });

    test("draws with the fonts as they were passed, whatever the caller writes into them afterwards (#1021)", async () => {
        const fonts: Uint8Array[] = [];

        for (const font of liberationSans) {
            fonts.push(font.slice());
        }

        const renderer = await createPdfkitRenderer({ fonts });
        const reference = await createPdfkitRenderer({ fonts: liberationSans });
        const populate = (pres: PuppeteerGen) => pres.addSlide().addText("Lorem ipsum", { x: 1, y: 1, w: 4, h: 1, fontFace: "Liberation Sans" });

        for (const font of fonts) {
            font.fill(0);
        }

        expect(Buffer.from(await render(renderer, populate)).equals(Buffer.from(await render(reference, populate)))).toBe(true);
    });

    describe("pictures", () => {
        test("draws a GIF's and a WebP's first frame, embedded as PNG", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const pdf = await render(renderer, pres => {
                pres.addSlide().addImage({ data: GIF, x: 1, y: 1, w: 1, h: 1 });
                pres.addSlide().addImage({ data: WEBP, x: 1, y: 1, w: 2, h: 1 });
            });

            expect(
                imageObjects(pdf)
                    .map(image => [/\/Width (\d+)/.exec(image)?.[1], /\/Height (\d+)/.exec(image)?.[1]])
                    .sort(),
            ).toEqual([
                ["1", "1"],
                ["2", "1"],
            ]);
            expect(pageContents(pdf).every(content => /\/I\d+ Do/.test(content))).toBe(true);
            expect(renderer.warnings()).toEqual([]);
        });

        test("decodes a PNG with transparency once per renderer, not once per render (#1087)", async () => {
            const image = new MemoryImage({ width: 2, height: 1, numChannels: 4 });

            image.setPixelRgba(0, 0, 255, 0, 0, 0);
            image.setPixelRgba(1, 0, 255, 0, 0, 255);
            const data = `data:image/png;base64,${Buffer.from(encodePng({ image })).toString("base64")}`;
            const deck = new PuppeteerGen(PAGE, { createDocument });

            deck.addSlide().addImage({ data, x: 1, y: 1, w: 2, h: 1 });
            const { html } = await deck.toHtml();
            const faces = facesOf(liberationSans);
            const layOut = wasmComponentLayout(liberationSans, async () => {
                throw new Error("not used");
            }).layOut;
            const rasters = { entries: new Map<string, Uint8Array>(), bytes: 0 };
            const first = await rendered(html, faces, layOut, rasters);
            const [kept] = rasters.entries.values();

            expect([...rasters.entries.keys()]).toEqual([data]);
            // The second render draws the kept raster, with the same bytes as a render with a cache of its own.
            expect((await rendered(html, faces, layOut, rasters)).pdf).toEqual(first.pdf);
            expect(rasters.entries.get(data)).toBe(kept);
            expect((await rendered(html, faces, layOut)).pdf).toEqual(first.pdf);
        });

        test("embeds a picture drawn on every slide once (#1015)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const pdf = await render(renderer, pres => {
                for (let index = 0; index < 3; index++) {
                    pres.addSlide().addImage({ data: WEBP, x: 1, y: 1, w: 2, h: 1 }).addImage({ data: WEBP, x: 4, y: 1, w: 2, h: 1 });
                }
            });

            expect(imageObjects(pdf)).toHaveLength(1);
            expect(pageContents(pdf).map(content => content.match(/\/I1 Do/g)?.length)).toEqual([2, 2, 2]);
        });

        test("writes the same bytes for the same deck: pictures are embedded in drawing order (#424)", async () => {
            // The WebP deck's pictures go to PDFKit as PNGs with alpha, whose embedding PDFKit finishes after an
            // asynchronous inflate: unordered, the object numbers followed whichever inflate ended first.
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            // The Node entry reads the deck's picture files.
            const html = await populateWebpDeck(new NodePuppeteerGen()).toHtml();
            const first = await renderer.render(html);
            const second = await renderer.render(html);

            expect(imageObjects(first).length).toBeGreaterThan(2);
            expect(Buffer.from(second).equals(Buffer.from(first))).toBe(true);
        });

        test("refuses a GIF whose first frame does not fill its screen, as pdf-core does", async () => {
            // GIF89a: a 2x1 screen, a two-colour table, then a 1x1 first frame at (1, 0).
            const gif = Buffer.concat([Buffer.from("GIF89a\x02\x00\x01\x00\x80\x00\x00\xff\x00\x00\x00\x00\xff", "latin1"), Buffer.from([0x2c, 1, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x0a, 0, 0x3b])]);
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });

            await expect(render(renderer, pres => pres.addSlide().addImage({ data: `data:image/gif;base64,${gif.toString("base64")}`, x: 1, y: 1, w: 1, h: 1 }))).rejects.toThrow(
                "the GIF's first frame (1x1 at 1,0) does not fill its 2x1 screen; save it with a full first frame",
            );
        });

        test("draws an SVG picture as vector paths and reports what is outside the SVG subset", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><title>t</title><rect width="10" height="10" fill="red"/><circle cx="15" cy="5" r="4" fill="none" stroke="#0000FF" stroke-width="2"/><foreignObject/></svg>`;
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 2, h: 1 }));

            expect(imageObjects(pdf)).toEqual([]);
            const [content = ""] = pageContents(pdf);

            // The viewBox maps 20 x 10 units onto the 192 x 96 px picture: 9.6 px per unit.
            expect(content).toContain("9.6 0 0 9.6 96 96 cm");
            expect(content).toContain("1 0 0 scn\n/Gs1 gs\n0 0 10 10 re\nf");
            expect(content).toContain("0 0 1 SCN");
            expect(renderer.warnings()).toEqual(["slide 1: object 'Image 0': <foreignObject> in an SVG image is not drawn"]);
        });

        test("draws an SVG picture's text, gradients and clip paths, as pdf-core's subset reads them (#650)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const svg = [
                `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50">`,
                `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff0000"/><stop offset="100%" stop-color="blue" stop-opacity="0.5"/></linearGradient>`,
                `<radialGradient id="r"><stop offset="0" stop-color="#00ff00"/><stop offset="1" stop-color="#000000"/></radialGradient>`,
                `<clipPath id="c"><rect x="0" y="0" width="50" height="25"/></clipPath></defs>`,
                `<rect x="10" y="20" width="40" height="20" fill="url(#g)"/><circle cx="80" cy="25" r="10" fill="url('#r')"/>`,
                `<g clip-path="url(#c)" font-family="Arial, sans-serif" style="font-size: 10px"><text x="50" y="10" text-anchor="end" dominant-baseline="central" fill="#000">Lorem</text></g>`,
                `</svg>`,
            ].join("");
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 2, h: 1 }));
            const [content = ""] = pageContents(pdf);
            const file = Buffer.from(pdf).toString("latin1");

            // A linear shading, with a second one for its half-opaque stop's soft mask, and a radial one.
            expect(file.match(/\/ShadingType 2/g)).toHaveLength(2);
            expect(file).toContain("/SMask");
            expect(file.match(/\/ShadingType 3/g)).toHaveLength(1);
            expect(content).toMatch(/\/Pattern cs\n\/Sh\d+ scn\n10 20 40 20 re\nf/);
            // The clip rectangle, then the text: in user units, flipped by the text matrix, its baseline 10 plus half
            // Liberation Sans's ascent less its descent (0.905 - 0.212 em) at 10 px below the top, its end at x 50.
            expect(content).toContain("0 0 m\n50 0 l\n50 25 l\n0 25 l\nh\nW n");
            const [x = "", y = ""] = /1 0 0 1 ([\d.]+) ([\d.]+) Tm\n\/F1 10 Tf/.exec(content)?.slice(1) ?? [];

            expect(405 - Number(y)).toBeCloseTo(10 + ((0.905 - 0.212) / 2) * 10, 2);
            expect(Number(x)).toBeLessThan(50);
            expect(renderer.warnings()).toEqual([]);
        });

        test("draws SVG gradient transforms, spreads, href inheritance and gradient strokes, as Chromium paints them (#829)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const svg = [
                `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 50"><defs>`,
                `<linearGradient id="base" x2="0.25" spreadMethod="reflect"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>`,
                `<linearGradient id="turned" xlink:href="#base" gradientTransform="rotate(90)"/>`,
                `<linearGradient id="line" href="#base" gradientUnits="userSpaceOnUse" x1="0" x2="100" spreadMethod="pad"/></defs>`,
                `<rect width="50" height="50" fill="url(#base)"/><rect x="50" width="50" height="50" fill="url(#turned)"/>`,
                `<path d="M0 25 H100" stroke="url(#line)" stroke-width="4"/></svg>`,
            ].join("");
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 2, h: 1 }));
            const file = Buffer.from(pdf).toString("latin1");
            const [content = ""] = pageContents(pdf);

            // Reflected: the 0.25-long vector four times across the box, its stops mirrored every other time; the second
            // square's gradient takes the stops, vector and spread it names, turned a quarter.
            expect(file.match(/\/Coords \[0 0 1 0\]/g)).toHaveLength(2);
            expect(file).toMatch(/\/Bounds \[0\.25 0\.25 0\.5 0\.5 0\.75 0\.75\]/);
            expect(file).toMatch(/\/Matrix \[0 -?72 -?72 0 /);
            // The line's stroke takes its gradient, in user space over the whole picture, padded.
            expect(file).toContain("/Coords [0 0 100 0]");
            expect(content).toMatch(/\/Pattern CS\n\/Sh\d+ SCN/);
            expect(renderer.warnings()).toEqual([]);
        });

        test("draws SVG tspans, gradient text, clipped shapes, text clip paths and use elements, as Chromium does (#829)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const svg = [
                `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" font-family="Arial" font-size="10"><defs>`,
                `<linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>`,
                `<clipPath id="c" transform="translate(5 0)"><rect width="20" height="20"/><text x="30" y="40">Lorem</text></clipPath>`,
                `<rect id="box" width="4" height="4" fill="green"/></defs>`,
                `<text x="50" y="10" text-anchor="middle">Lorem <tspan fill="red">ipsum</tspan><tspan x="50" dy="12">dolor</tspan></text>`,
                `<text x="0" y="45" fill="url(#g)">sit</text><rect width="100" height="50" fill="orange" clip-path="url(#c)"/>`,
                `<use href="#box" x="90" y="40"/><use href="#box" x="80" y="40" fill="purple"/></svg>`,
            ].join("");
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 2, h: 1 }));
            const [content = ""] = pageContents(pdf);
            const texts = [...content.matchAll(/1 0 0 1 ([\d.]+) ([\d.]+) Tm/g)].map(([, x = "", y = ""]) => [Number(x), 405 - Number(y)]);

            // "Lorem " and "ipsum" share a chunk centred on 50 and a baseline; "dolor" starts a chunk of its own, centred
            // on 50 again, 12 units lower.
            expect(texts).toHaveLength(3);
            const [[loremX = 0, loremY = 0] = [], [ipsumX = 0, ipsumY = 0] = [], [dolorX = 0, dolorY = 0] = []] = texts;

            expect(ipsumY).toBeCloseTo(loremY, 5);
            expect(ipsumX).toBeGreaterThan(loremX);
            expect(dolorY).toBeCloseTo(loremY + 12, 5);
            expect(dolorX).toBeGreaterThan(loremX);
            // The gradient text is its glyph outlines filled with the shading; the clip path's rectangle and text
            // outlines, moved 5 units right, clip the orange rectangle.
            expect(content).toMatch(/\/Pattern cs\n\/Sh\d+ scn\n[\d.]+ [\d.]+ m\n/);
            expect(content).toContain("5 0 m\n25 0 l\n25 20 l\n5 20 l\nh\n");
            expect(content).toMatch(/h\nW n\n\/DeviceRGB cs\n1 0\.647\d* 0 scn/);
            // Each use draws the rectangle at its x and y, filled as it inherits from the use: green from the
            // rectangle itself, which a use's fill does not override.
            expect(content.match(/0 0\.50196\d* 0 scn/g)).toHaveLength(2);
            expect(content).toContain("1 0 0 1 90 40 cm");
            expect(renderer.warnings()).toEqual([]);
        });

        test("draws an SVG drop shadow filter as a soft-masked image under the element, which stays vector (#834)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const svg = [
                `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><defs><filter id="d"><feDropShadow dx="2" dy="2" stdDeviation="1.5" flood-color="#000080" flood-opacity="0.5"/></filter>`,
                `<filter id="m" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur in="SourceAlpha" stdDeviation="2"/><feOffset dx="3" dy="3" result="o"/><feFlood flood-color="purple"/><feComposite in2="o" operator="in"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>`,
                `<rect x="10" y="10" width="30" height="20" fill="red" filter="url(#d)"/><g filter="url(#m)"><circle cx="70" cy="25" r="10" fill="#00ff00"/></g></svg>`,
            ].join("");
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 2, h: 1 }));
            const [content = ""] = pageContents(pdf);
            const images = imageObjects(pdf).filter(object => object.includes("/SMask"));

            // One shadow image per filter, each drawn before the element it shadows, which is then drawn clipped to
            // the filter region: the rectangle's box grown 10% a side (SVG's default region).
            expect(images).toHaveLength(2);
            expect(content.indexOf("/FX1 Do")).toBeLessThan(content.indexOf("10 10 30 20 re\nf"));
            expect(content).toContain("7 8 36 24 re\nW n");
            expect(content.indexOf("/FX2 Do")).toBeLessThan(content.indexOf("0 1 0 scn"));
            // Rasterized at two samples per px: the region's 36 x 24 units at 1.92 px each, rounded up.
            expect(images[0]).toContain("/Width 139\n/Height 93");
            expect(renderer.warnings()).toEqual([]);
        });

        test("rasterizes an SVG filter that blurs the element's colours in its place, and reports a filter outside the subset (#834)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            const svg = [
                `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><defs><filter id="b"><feGaussianBlur stdDeviation="2 0"/></filter>`,
                `<filter id="c"><feImage href="#x"/></filter></defs>`,
                `<rect x="10" y="10" width="30" height="20" fill="red" filter="url(#b)"/><rect x="60" y="10" width="30" height="20" fill="blue" filter="url(#c)"/>`,
                `<rect x="60" y="35" width="10" height="10" fill="lime" filter="url(#none)"/></svg>`,
            ].join("");
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 2, h: 1 }));
            const [content = ""] = pageContents(pdf);

            // The blurred rectangle is the image alone; the others are drawn without their filters.
            expect(imageObjects(pdf).filter(object => object.includes("/SMask"))).toHaveLength(1);
            expect(content).not.toContain("10 10 30 20 re");
            expect(content).toContain("60 10 30 20 re\nf");
            expect(content).toContain("60 35 10 10 re\nf");
            expect(renderer.warnings()).toEqual([
                `slide 1: object 'Image 0': <filter id="c"> in an SVG image is not drawn (<feImage> is outside the subset); what it filters is drawn without it`,
                "slide 1: object 'Image 0': filter 'url(#none)' in an SVG image is not a url() naming a <filter>; the <rect> is drawn without it",
            ]);
        });

        test("rasterizes SVG feColorMatrix, feComponentTransfer and feMorphology filters (#854)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            const svg = [
                `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><defs><filter id="g"><feColorMatrix type="saturate" values="0"/></filter>`,
                `<filter id="t"><feComponentTransfer><feFuncR type="table" tableValues="1 0"/><feFuncA type="linear" slope="0.5"/></feComponentTransfer></filter>`,
                `<filter id="m"><feMorphology operator="dilate" radius="2"/></filter><filter id="x"><feColorMatrix type="matrix" values="1 0 0"/></filter></defs>`,
                `<rect x="10" y="10" width="20" height="20" fill="red" filter="url(#g)"/><rect x="40" y="10" width="20" height="20" fill="red" filter="url(#t)"/>`,
                `<rect x="70" y="10" width="20" height="20" fill="blue" filter="url(#m)"/><rect x="70" y="35" width="10" height="10" fill="lime" filter="url(#x)"/></svg>`,
            ].join("");
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 2, h: 1 }));
            const [content = ""] = pageContents(pdf);

            // Each filtered rectangle is its image; the one whose matrix is not 20 numbers is drawn without it.
            expect(imageObjects(pdf).filter(object => object.includes("/SMask"))).toHaveLength(3);
            expect(content).toContain("70 35 10 10 re\nf");
            expect(renderer.warnings()).toEqual([`slide 1: object 'Image 0': <filter id="x"> in an SVG image is not drawn (values '1 0 0' on <feColorMatrix type="matrix"> is outside the subset); what it filters is drawn without it`]);
        });

        test("draws an SVG image element from a data: URI in its viewport, and reports one from elsewhere (#829)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><image href="${PNG}" x="10" y="5" width="40" height="20"/><image href="https://example.com/a.png" width="10" height="10"/></svg>`;
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 2, h: 1 }));
            const [content = ""] = pageContents(pdf);

            // The 1x1 pixel met into the 40 x 20 viewport: 20 x 20, centred, clipped to the viewport.
            expect(content).toContain("10 5 40 20 re\nW n");
            expect(content).toMatch(/20 0 0 -20 20 25 cm\n\/I\d+ Do/);
            expect(renderer.warnings()).toEqual(["slide 1: object 'Image 0': an <image> in an SVG image is drawn from a data: URI only, as in an <img>; this one is not drawn"]);
        });

        test("sizes an SVG image element without a width or height from its picture (#854)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            // The 2x1 WebP: auto on both sides is 2 x 1 user units; a height of 10 alone makes it 20 wide. An SVG
            // without a size or ratio takes CSS's default object size, 300 x 150.
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><image href="${WEBP}" x="10" y="5"/><image href="${WEBP}" x="30" y="5" height="10" width="auto"/><image href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E" x="60"/></svg>`;
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 2, h: 1 }));
            const [content = ""] = pageContents(pdf);

            expect(content).toContain("10 5 2 1 re\nW n");
            expect(content).toMatch(/2 0 0 -1 10 6 cm\n\/I\d+ Do/);
            expect(content).toContain("30 5 20 10 re\nW n");
            expect(content).toMatch(/20 0 0 -10 30 15 cm\n\/I\d+ Do/);
            expect(content).toContain("60 0 300 150 re\nW n");
            expect(renderer.warnings()).toEqual([]);
        });

        test("composites what a filtered element's content clips, masks, fades and filters as SVG does, in its colours (#854)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            const svg = [
                `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><defs><filter id="b"><feGaussianBlur stdDeviation="1"/></filter><filter id="s"><feDropShadow dx="1" dy="1" stdDeviation="0.5"/></filter>`,
                `<clipPath id="c"><rect x="10" y="10" width="5" height="5"/></clipPath><mask id="m"><rect x="20" y="10" width="10" height="10" fill="#808080"/></mask>`,
                `<linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs>`,
                `<g filter="url(#b)"><rect x="5" y="5" width="20" height="20" fill="red" opacity="0.5" clip-path="url(#c)"/><rect x="20" y="10" width="10" height="10" fill="url(#g)" mask="url(#m)"/>`,
                `<g filter="url(#s)"><rect x="40" y="10" width="10" height="10" fill="teal"/></g><image href="${PNG}" x="60" y="10" width="10" height="10"/></g></svg>`,
            ].join("");
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 2, h: 1 }));

            const [content = ""] = pageContents(pdf);

            // The inner shadow is drawn into what the outer filter reads, which the page paints alone: its image
            // (besides the 1x1 picture's) is written, but only the outer one is painted. No reports.
            expect(imageObjects(pdf).filter(object => object.includes("/SMask") && !object.includes("/Width 1\n"))).toHaveLength(2);
            expect(content.match(/\/FX\d+ Do/g)).toHaveLength(1);
            expect(renderer.warnings()).toEqual([]);
        });

        test("clips and masks in objectBoundingBox units over the element's geometry (#854)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            const svg = [
                `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><defs><clipPath id="c" clipPathUnits="objectBoundingBox"><rect x="0" y="0" width="0.5" height="1"/></clipPath>`,
                `<mask id="m" maskContentUnits="objectBoundingBox"><rect x="0.5" y="0" width="0.5" height="1" fill="white"/></mask></defs>`,
                `<rect x="10" y="10" width="20" height="10" fill="red" stroke="black" stroke-width="4" clip-path="url(#c)"/><rect x="40" y="10" width="20" height="10" fill="blue" mask="url(#m)"/></svg>`,
            ].join("");
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 2, h: 1 }));
            const [content = ""] = pageContents(pdf);

            // The clip's half of the box, strokes left out; the mask region is the box grown 10% a side.
            expect(content).toContain("10 10 m\n20 10 l\n20 20 l\n10 20 l\nh\nW n");
            expect(renderer.warnings()).toEqual([]);
        });

        test("keeps a gradient in place inside a translucent group, whose form is painted in default space", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs><rect x="10" y="10" width="80" height="30" fill="url(#g)" opacity="0.5"/></svg>`;
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 2, h: 1 }));
            const bytes = Buffer.from(pdf);
            const forms: string[] = [];

            for (const match of bytes.toString("latin1").matchAll(/\/Subtype \/Form[^]*?stream\n/g)) {
                const start = (match.index ?? 0) + match[0].length;

                forms.push(inflateSync(bytes.subarray(start, bytes.indexOf("endstream", start))).toString("latin1"));
            }

            // PDFKit places a gradient's pattern in the page's default space, so the group's form is painted there: it
            // sets the page flip, the px-to-pt scale and the picture's 1.92 scale at (96, 96) px itself.
            expect(forms).toHaveLength(1);
            expect(forms[0]).toStartWith("1.44 0 0 -1.44 72 333 cm\n");
            expect(forms[0]).toMatch(/\/Pattern cs\n\/Sh\d+ scn/);
        });

        test("draws an SVG mask as a luminance or alpha soft mask over the masked element as one group (#829)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            const svg = [
                `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><defs>`,
                `<mask id="m"><rect width="100" height="50" fill="white"/><circle cx="50" cy="25" r="10" fill="black"/></mask>`,
                `<mask id="a" style="mask-type: alpha" maskUnits="userSpaceOnUse" x="0" y="0" width="50" height="50"><rect width="100" height="50" fill="red"/></mask></defs>`,
                `<g mask="url(#m)"><rect width="60" height="50" fill="teal"/><rect x="40" width="60" height="50" fill="navy"/></g>`,
                `<rect width="100" height="50" fill="orange" mask="url(#a)"/><rect width="10" height="10" mask="url(#none)"/></svg>`,
            ].join("");
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 2, h: 1 }));
            const file = Buffer.from(pdf).toString("latin1");
            const [content = ""] = pageContents(pdf);

            expect(file).toMatch(/\/SMask <<\n\/Type \/Mask\n\/S \/Luminosity/);
            expect(file).toMatch(/\/SMask <<\n\/Type \/Mask\n\/S \/Alpha/);
            // Each soft mask is set, then its element painted as one group under it.
            expect(content).toMatch(/\/SM\d+ gs\n[^]*?\/FG\d+ Do[^]*\/SM\d+ gs\n[^]*?\/FG\d+ Do/);
            expect(renderer.warnings()).toEqual(["slide 1: object 'Image 0': mask 'url(#none)' in an SVG image names no <mask>; the <rect> is not drawn"]);
        });

        test("reports an SVG paint or clip reference to nothing, and draws nothing for it, as SVG does", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="url(#missing)"/><g clip-path="url(#none)"><rect width="5" height="5"/></g></svg>`;
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 1, h: 1 }));

            expect(pageContents(pdf)[0]).not.toContain("0 0 10 10 re");
            expect(pageContents(pdf)[0]).not.toContain("0 0 5 5 re");
            expect(renderer.warnings()).toEqual([
                "slide 1: object 'Image 0': fill 'url(#missing)' in an SVG image is not drawn (no gradient in <defs> has that id)",
                "slide 1: object 'Image 0': clip-path 'url(#none)' in an SVG image names no <clipPath> in <defs>; the <g> is not drawn",
            ]);
        });

        test("reads generated SVG as MathJax writes it: metadata, the root's vertical-align and currentColor (#918)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            const svg = `<svg style="vertical-align: -0.798ex;" xmlns="http://www.w3.org/2000/svg" color="#0000FF" role="img" focusable="false" aria-hidden="true" viewBox="0 0 10 10"><g stroke="currentColor" fill="currentColor" stroke-width="0" data-mml-node="math"><rect data-c="78" width="10" height="10"/></g></svg>`;
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 1, h: 1 }));

            expect(pageContents(pdf)[0]).toContain("0 0 1 scn");
            expect(renderer.warnings()).toEqual([]);
        });

        test("fades a translucent SVG picture as one group, as Chromium composites an img", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="red"/><circle cx="5" cy="5" r="3" fill="white"/></svg>`;
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 1, h: 1, transparency: 50 }));
            const [content = ""] = pageContents(pdf);

            // Both shapes are in the group, painted once with the picture's alpha: the circle hides the rect under it.
            expect(content).toContain("/FG1 Do");
            expect(content).not.toContain("0 0 10 10 re");
            expect(Buffer.from(pdf).toString("latin1")).toMatch(/\/Subtype \/Form\n\/BBox \[[^\]]*\]\n\/Group <<\n\/Type \/Group\n\/S \/Transparency\n>>/);
            expect(renderer.warnings()).toEqual([]);
        });

        test("names the invalid opacity an SVG picture's style declares, not its attribute (#430)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="red" fill-opacity="0.5" style="fill-opacity: half"/><rect width="5" height="5" style="stroke-opacity: none"/></svg>`;

            await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 1, y: 1, w: 1, h: 1 }));
            expect(renderer.warnings()).toEqual(["slide 1: object 'Image 0': fill-opacity 'half' in an SVG image is not a number; inherited instead", "slide 1: object 'Image 0': stroke-opacity 'none' in an SVG image is not a number; inherited instead"]);
        });

        // #448: each large curve flattened into up to 1024 points for the area test; 10 000 took 0.9 s and +850 MB.
        test("reports and skips filled SVG shapes past the render's flattened-point budget, in bounded time", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            const picture = (d: string) => `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><path d="${d}" fill="#ff0000"/></svg>`)}`;
            let d = "M0 0";

            for (let index = 0; index < 10_000; index++) {
                d += ` C${index * 3e6 + 1e6} 1e6 ${index * 3e6 + 2e6} 1e6 ${index * 3e6 + 3e6} 0`;
            }

            const start = performance.now();

            await render(renderer, pres => pres.addSlide().addImage({ data: picture(d), x: 1, y: 1, w: 1, h: 1 }));
            expect(performance.now() - start).toBeLessThan(1000);
            expect(renderer.warnings()).toEqual(["slide 1: object 'Image 0': filled shapes in SVG images past 1000000 flattened points per render are not drawn"]);
            const pdf = await render(renderer, pres => pres.addSlide().addImage({ data: picture("M0 0 C30 0 60 30 60 60 L0 60 Z"), x: 1, y: 1, w: 1, h: 1 }));

            expect(renderer.warnings()).toEqual([]);
            expect(pageContents(pdf)[0]).toMatch(/ c\n[^]*\nf\n/);
        });

        // #1023: groups of ten <use> of the level below draw 10^depth copies; six levels took 5.7 s from 1 KB.
        test("reports and skips SVG elements past the render's element budget, <use> copies counted, in bounded time", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect id="l0" width="1" height="1"/>`;

            for (let level = 1; level <= 8; level++) {
                svg += `<g id="l${level}">${`<use href="#l${level - 1}"/>`.repeat(10)}</g>`;
            }

            const start = performance.now();

            await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${btoa(`${svg}</svg>`)}`, x: 1, y: 1, w: 1, h: 1 }));
            expect(performance.now() - start).toBeLessThan(5000);
            expect(renderer.warnings()).toEqual(["slide 1: object 'Image 0': SVG image elements past 100000 per render, each <use> copy counted, are not drawn"]);
        });

        // #1023: digit runs split two ways between `\d+\.?\d*` made a failed match backtrack quadratically (17 s at 100k digits).
        test("rejects a 100k-digit SVG number and px length in linear time", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            const digits = "1".repeat(100_000);
            const start = performance.now();

            expect(px(`${digits}x`)).toEqual({ kind: "invalid" });
            expect(px("1.5px")).toEqual({ kind: "parsed", value: 1.5 });
            await render(renderer, pres => pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect x="${digits}x" width="1" height="1"/></svg>`)}`, x: 1, y: 1, w: 1, h: 1 }));
            expect(performance.now() - start).toBeLessThan(1000);
            expect(renderer.warnings()).toHaveLength(1);
        });

        test("fails the render, not the process, on a corrupt PNG whose pixels PDFKit would decode (GHSA-mc68-2mrj-jwhm)", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const chunk = (type: string, data: Buffer) => {
                const head = Buffer.alloc(8);
                const crc = Buffer.alloc(4);

                head.writeUInt32BE(data.length, 0);
                head.write(type, 4, "latin1");
                crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "latin1"), data])), 0);

                return Buffer.concat([head, data, crc]);
            };
            // A 4x4 RGBA PNG: IDAT is a valid zlib stream of filter bytes 9 (no such filter), or 68 good bytes.
            const png = (idat: Buffer) => {
                const ihdr = Buffer.from([0, 0, 0, 4, 0, 0, 0, 4, 8, 6, 0, 0, 0]);

                return `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]).toString("base64")}`;
            };

            await expect(render(renderer, pres => pres.addSlide().addImage({ data: png(deflateSync(Buffer.alloc(68, 9))), x: 1, y: 1, w: 1, h: 1 }))).rejects.toThrow("cannot decode image/png data");
            await expect(render(renderer, pres => pres.addSlide().addImage({ data: png(Buffer.from([0x78, 0x9c, 0xff, 0xff, 0xff, 0x00])), x: 1, y: 1, w: 1, h: 1 }))).rejects.toThrow("cannot decode image/png data");
            expect((await render(renderer, pres => pres.addSlide().addImage({ data: png(deflateSync(Buffer.alloc(68))), x: 1, y: 1, w: 1, h: 1 }))).length).toBeGreaterThan(0);
            // #448: 255 KB of IDAT inflating to 256 MB took image-in-browser 3.7.0 1.9 s and 500 MB; 3.8.0 stops at the
            // 68 bytes the header declares and draws them, as a browser does.
            // Timed on the decode alone, 6 ms here: the whole render's fonts and layout took over a second under a loaded
            // test run, and inflating the 256 MB alone takes 240 ms, so 100 ms tells the two apart.
            const bomb = png(deflateSync(Buffer.alloc(256 * 1024 * 1024)));
            const start = performance.now();

            decodePng({ data: Buffer.from(bomb.split(",")[1] ?? "", "base64") });
            expect(performance.now() - start).toBeLessThan(100);
            expect((await render(renderer, pres => pres.addSlide().addImage({ data: bomb, x: 1, y: 1, w: 1, h: 1 }))).length).toBeGreaterThan(0);

            // An RGB PNG goes to PDFKit as it is, whose reader copies as many bytes as a chunk's length says, one at a
            // time: an IDAT claiming 3 GB ran minutes and took gigabytes. A bad colour type wrote an image no viewer reads.
            const rgb = (colourType: number, idatLength: number) => {
                const ihdr = Buffer.from([0, 0, 0, 4, 0, 0, 0, 4, 8, colourType, 0, 0, 0]);
                const idat = chunk("IDAT", deflateSync(Buffer.alloc(52)));

                idat.writeUInt32BE(idatLength, 0);

                return `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), idat, chunk("IEND", Buffer.alloc(0))]).toString("base64")}`;
            };
            const goodLength = deflateSync(Buffer.alloc(52)).length;

            expect((await render(renderer, pres => pres.addSlide().addImage({ data: rgb(2, goodLength), x: 1, y: 1, w: 1, h: 1 }))).length).toBeGreaterThan(0);
            await expect(render(renderer, pres => pres.addSlide().addImage({ data: rgb(2, 0xc770c064), x: 1, y: 1, w: 1, h: 1 }))).rejects.toThrow(
                /cannot decode image\/png data: a chunk at byte 33 is 3346055268 bytes long, past the end of the \d+-byte file/,
            );
            await expect(render(renderer, pres => pres.addSlide().addImage({ data: rgb(255, goodLength), x: 1, y: 1, w: 1, h: 1 }))).rejects.toThrow("cannot decode image/png data: its header names colour type 255 at bit depth 8, which PNG does not have");
        });

        test("reports image formats it does not decode", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });

            await render(renderer, pres => pres.addSlide().addImage({ data: "data:image/bmp;base64,Qk0=", x: 1, y: 1, w: 1, h: 1 }));
            expect(renderer.warnings()).toEqual(["slide 1: object 'Image 0': image format 'image/bmp' is not drawn (not a PNG, JPEG, GIF, WebP or SVG image)"]);
        });
    });

    test("draws a strike in the text colour when the underline has its own (#430)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const pdf = await render(renderer, pres => pres.addSlide().addText("Hi", { x: 1, y: 1, w: 3, h: 1, fontFace: "Arial", color: "0000FF", underline: { style: "sng", color: "FF0000" }, strike: "sngStrike" }));

        // The underline's band in its red, then the strike's in the run's blue, as PowerPoint and pdf-core draw them.
        expect(pageContents(pdf)[0]).toMatch(/ re\n\/DeviceRGB cs\n1 0 0 scn\n\/Gs1 gs\nf\n[\d. ]+ re\n\/DeviceRGB cs\n0 0 1 scn\n\/Gs1 gs\nf\nQ\n$/);
    });

    test("reports a -webkit-text-stroke with a width or a colour alone, the profile's form being both (#430)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument });

        pres.addSlide().addText("Hi", { x: 1, y: 1, w: 3, h: 1, fontFace: "Arial", outline: { size: 1, color: "00FF00" } });
        const document = await pres.toHtml();

        for (const value of ["2px", "#00FF00"]) {
            const pdf = await renderer.render({ ...document, html: document.html.replace(/-webkit-text-stroke: [^;"]*/, `-webkit-text-stroke: ${value}`) });

            expect(pageContents(pdf)[0]).not.toContain("1 Tr");
            expect(renderer.warnings()).toEqual([`slide 1: object 'Text 0': -webkit-text-stroke '${value}' is not drawn`]);
        }
    });

    test("drops a tab no face draws, without counting it as text in a missing face (#430)", () => {
        const color = { rgb: [0, 0, 0], alpha: 1 } as const;
        const run = { text: "a\tb", face: { family: "Nothing", fallbacks: [], bold: false, italic: false }, size: 16, color, letterSpacing: 0, kerning: true, shift: 0, softBreakBefore: false, synthesis: { boldStroke: 0, italicShear: 0 } };
        const paragraph = {
            runs: [run],
            align: "left",
            rtl: false,
            lineHeight: 19.2,
            baseline: 15,
            markBaseline: 15,
            breakBaseline: 15,
            spaceBefore: 0,
            spaceAfter: 0,
            tabSize: 48,
            tabStops: [],
            indent: 0,
            textIndent: 0,
            lineStartFaces: new Map(),
        } as const;
        const missing: string[] = [];
        // No faces at all: the renderer refuses an empty font list, so only a direct call reaches an empty chain.
        const layout = layoutText({ paragraphs: [paragraph], padding: [0, 0, 0, 0], anchor: "flex-start", wrap: true, fit: { kind: "none" }, mirrored: false, direction: "horizontal" }, 200, createShaper([]), missed => missing.push(missed.text));

        expect(layout.lines.flatMap(line => line.fragments)).toEqual([]);
        // "a" and "b" are text in a missing face; the tab between them is not.
        expect(missing).toEqual(["a\tb", "a\tb"]);
    });

    test("records a quadratic as the cubic with its curve, not PDFKit's `v`", () => {
        const doc = new PDFDocument({ autoFirstPage: false });

        // The controls sit two thirds of the way from each end to the quadratic's control (30, 60).
        expect(record(doc, pen => pen.path("M 0 0 Q 30 60 90 0"))).toEqual([
            ["M", 0, 0],
            ["C", 20, 40, 50, 40, 90, 0],
        ]);
    });

    describe("line heads and effects", () => {
        test("fills each line head in the line's colour at its end, turned along the line", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const pdf = await render(renderer, pres => pres.addSlide().addShape("line", { x: 1, y: 1, w: 2, h: 0, line: { color: "FF0000", width: 2, beginArrowType: "oval", endArrowType: "triangle" } }));
            const [content = ""] = pageContents(pdf);

            // The page background, the stroke, then two filled heads; the line runs left to right, so the end head is not
            // turned (cos 1, sin 0) and the start head points back (cos -1).
            expect(content.match(/^f$/gm)?.length).toBe(3);
            expect(content).toMatch(/\n-1 0 -?0 -1 0 0 cm\n/);
            expect(content).toMatch(/\n1 0 -?0 1 192 0 cm\n/);
            expect(renderer.warnings()).toEqual([]);
        });

        test("puts an outer shadow under its shape, as a blurred image whose soft mask is the silhouette", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const pdf = await render(renderer, pres => pres.addSlide().addShape("rect", { x: 1, y: 1, w: 1, h: 1, fill: { color: "FF0000" }, shadow: { type: "outer", blur: 6, offset: 4, angle: 45, color: "000000", opacity: 0.5 } }));
            const [image = ""] = imageObjects(pdf).filter(object => object.includes("/SMask"));

            expect(image).toContain("/Interpolate true");
            expect(image).toContain("/ColorSpace /DeviceRGB");
            const [content = ""] = pageContents(pdf);

            expect(content.indexOf("/FX1 Do")).toBeGreaterThan(-1);
            expect(content.indexOf("/FX1 Do")).toBeLessThan(content.indexOf("1 0 0 scn"));
            expect(renderer.warnings()).toEqual([]);
        });

        // A shape's drop-shadow() states the Gaussian's deviation, a box's box-shadow twice it (#840): the same shadow on
        // both gives the same blur, so the same shadow image around the same square.
        test("blurs a shape's drop-shadow() as much as a box's box-shadow", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const shadow = (): PptxGenJS.ShadowProps => ({ type: "outer", blur: 12, offset: 4, angle: 45, color: "000000", opacity: 0.5 });
            const size = async (add: (slide: PptxGenJS.Slide) => void) => {
                const pdf = await render(renderer, pres => add(pres.addSlide()));
                const [image = ""] = imageObjects(pdf).filter(object => object.includes("/SMask"));

                return `${/\/Width (\d+)/.exec(image)?.[1]}x${/\/Height (\d+)/.exec(image)?.[1]}`;
            };
            const shape = await size(slide => slide.addShape("rect", { x: 1, y: 1, w: 1, h: 1, fill: { color: "FF0000" }, shadow: shadow() }));

            expect(shape).toMatch(/^\d+x\d+$/);
            expect(shape).toBe(await size(slide => slide.addText("", { x: 1, y: 1, w: 1, h: 1, fill: { color: "FF0000" }, shadow: shadow() })));
        });

        test("casts a picture's outer shadow from its alpha, as pdf-core does", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            // 2x1 PNGs: an opaque one, and one whose left pixel is clear.
            const png = (leftAlpha: number) => {
                const image = new MemoryImage({ width: 2, height: 1, numChannels: 4 });

                image.setPixelRgba(0, 0, 255, 0, 0, leftAlpha);
                image.setPixelRgba(1, 0, 255, 0, 0, 255);

                return `data:image/png;base64,${Buffer.from(encodePng({ image })).toString("base64")}`;
            };
            // The sum of the largest soft mask's samples: the shadow's (the PNG's own alpha is 2x1).
            const shadowSum = async (data: string) => {
                const pdf = Buffer.from(await render(renderer, pres => pres.addSlide().addImage({ data, x: 1, y: 1, w: 1, h: 1, shadow: { type: "outer", blur: 2, offset: 4, angle: 45, color: "000000", opacity: 1 } })));
                let largest: Uint8Array = new Uint8Array();

                for (const match of pdf.toString("latin1").matchAll(/\/DeviceGray[^<>]*>>\nstream\n/g)) {
                    const start = (match.index ?? 0) + match[0].length;
                    const samples = inflateSync(pdf.subarray(start, pdf.indexOf("endstream", start)));

                    largest = samples.length > largest.length ? samples : largest;
                }

                let sum = 0;

                for (const sample of largest) {
                    sum += sample;
                }

                return sum;
            };
            const ratio = (await shadowSum(png(0))) / (await shadowSum(png(255)));

            expect(ratio).toBeGreaterThan(0.45);
            expect(ratio).toBeLessThan(0.55);
            expect(renderer.warnings()).toEqual([]);
        });

        test("glows text under its glyphs", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts });
            const pdf = await render(renderer, pres => pres.addSlide().addText("Glow", { x: 1, y: 1, w: 3, h: 1, glow: { size: 8, opacity: 0.5, color: "FFC000" } }));
            const [content = ""] = pageContents(pdf);

            expect(content.indexOf("/FX1 Do")).toBeGreaterThan(-1);
            expect(content.indexOf("/FX1 Do")).toBeLessThan(content.indexOf("BT"));
            expect(renderer.warnings()).toEqual([]);
        });

        test("draws a picture's inner shadow over it, and reports one on a shape as pdf-core does", async () => {
            const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
            const picture = new PuppeteerGen(PAGE, { renderer, createDocument, target: "powerpoint" });

            picture.addSlide().addImage({ data: PNG, x: 1, y: 1, w: 1, h: 1, shadow: { type: "inner", blur: 6, offset: 4, angle: 45, color: "000000", opacity: 0.5 } });
            const [content = ""] = pageContents(await picture.toPdf());

            expect(content.indexOf("/FX1 Do")).toBeGreaterThan(content.indexOf("/I1 Do"));
            const shape = new PuppeteerGen(PAGE, { renderer, createDocument });

            shape.addSlide().addShape("rect", { x: 1, y: 1, w: 1, h: 1, fill: { color: "FF0000" }, shadow: { type: "outer", blur: 6, offset: 4, angle: 45, color: "000000", opacity: 0.5 } });
            const { html, pageSize } = await shape.toHtml();
            const pdf = await renderer.render({ html: html.replace('<svg class="shape-svg"', '<svg class="shape-svg" data-shadow-inset=""'), pageSize });

            expect(pageContents(pdf).join("")).not.toContain(" Do");
            expect(renderer.warnings()).toEqual(["slide 1: object 'Shape 0': inner shadow not rendered"]);
        });

        test("runs SVG filter primitives on premultiplied planes, keeping a SourceGraphic on top vector (#834)", () => {
            const [w, h] = [4, 1];
            const plane = (values: number[]) => Float32Array.from(values);
            // A half-transparent red sample at x 1.
            const source = [plane([0, 0.5, 0, 0]), plane([0, 0, 0, 0]), plane([0, 0, 0, 0]), plane([0, 0.5, 0, 0])] as const;
            const flood = { kind: "flood", color: { rgb: [0, 0, 255], alpha: 1 } } as const;
            const moved = runFilter([{ kind: "offset", input: { kind: "source-alpha" }, dx: 1, dy: 0 }], false, source, w, h, 2);

            // Two samples per unit: SourceAlpha moved two samples right, black.
            expect([...moved[3]]).toEqual([0, 0, 0, 0.5]);
            expect([...moved[0]]).toEqual([0, 0, 0, 0]);
            const inside = runFilter([flood, { kind: "composite", input: { kind: "result", index: 0 }, input2: { kind: "source-graphic" }, operator: "in", k: [0, 0, 0, 0] }], false, source, w, h, 1);

            expect([...inside[2]]).toEqual([0, 0.5, 0, 0]);
            const xor = runFilter([flood, { kind: "composite", input: { kind: "source-graphic" }, input2: { kind: "result", index: 0 }, operator: "xor", k: [0, 0, 0, 0] }], false, source, w, h, 1);

            expect([...xor[3]]).toEqual([1, 0.5, 1, 1]);
            const sum = runFilter([flood, { kind: "composite", input: { kind: "source-graphic" }, input2: { kind: "result", index: 0 }, operator: "arithmetic", k: [0, 1, 0.5, 0] }], false, source, w, h, 1);

            // Colour is kept within alpha: red 0.5 at x 1, blue 0.5 everywhere, alpha min(1, 0.5 + 0.5).
            expect([...sum[3]]).toEqual([0.5, 1, 0.5, 0.5]);
            expect([...sum[0]]).toEqual([0, 0.5, 0, 0]);
            expect([...sum[2]]).toEqual([0.5, 0.5, 0.5, 0.5]);
            // A merge ending in SourceGraphic, or a drop shadow of it, leaves the element to be drawn on top; a blur
            // of it reads its colours.
            const merge = underSource([flood, { kind: "merge", inputs: [{ kind: "result", index: 0 }, { kind: "source-graphic" }] }]);

            expect(merge.sourceOnTop).toBe(true);
            expect(merge.primitives[1]).toEqual({ kind: "merge", inputs: [{ kind: "result", index: 0 }] });
            const shadow = underSource([{ kind: "drop-shadow", input: { kind: "source-graphic" }, dx: 2, dy: 2, sx: 2, sy: 2, color: { rgb: [0, 0, 0], alpha: 1 }, shadowOnly: false }]);

            expect(shadow.sourceOnTop).toBe(true);
            expect(readsSourceColors(shadow.primitives)).toBe(false);
            expect(readsSourceColors(underSource([{ kind: "blur", input: { kind: "source-graphic" }, sx: 1, sy: 1 }]).primitives)).toBe(true);
            // feColorMatrix on unpremultiplied colour: saturate 0 turns the red sample grey, alpha kept.
            const r = 0.213;
            const grey = runFilter([{ kind: "color-matrix", input: { kind: "source-graphic" }, matrix: [r, 0.715, 0.072, 0, 0, r, 0.715, 0.072, 0, 0, r, 0.715, 0.072, 0, 0, 0, 0, 0, 1, 0] }], false, source, w, h, 1);

            expect(grey[3][1]).toBe(0.5);
            expect(grey[0][1]).toBeCloseTo(r * 0.5, 6);
            expect(grey[1][1]).toBeCloseTo(r * 0.5, 6);
            // feComponentTransfer: red inverted by a table, alpha halved, both before premultiplying.
            const identity = { kind: "identity" } as const;
            const transfer = runFilter(
                [{ kind: "component-transfer", input: { kind: "source-graphic" }, functions: [{ kind: "table", values: [1, 0] }, identity, { kind: "discrete", values: [0.25, 0.75] }, { kind: "linear", slope: 0.5, intercept: 0 }] }],
                false,
                source,
                w,
                h,
                1,
            );

            expect([...transfer[3]]).toEqual([0, 0.25, 0, 0]);
            expect([...transfer[0]]).toEqual([0, 0, 0, 0]);
            expect([...transfer[2]]).toEqual([0, 0.0625, 0, 0]);
            // feMorphology: a dilate takes each channel's maximum over the radius, an erode its minimum.
            const dilated = runFilter([{ kind: "morphology", input: { kind: "source-alpha" }, dilate: true, rx: 1, ry: 0 }], false, source, w, h, 1);
            const eroded = runFilter([{ kind: "morphology", input: { kind: "source-alpha" }, dilate: false, rx: 1, ry: 0 }], false, source, w, h, 1);

            expect([...dilated[3]]).toEqual([0.5, 0.5, 0.5, 0]);
            expect([...eroded[3]]).toEqual([0, 0, 0, 0]);
            // A subregion clips a flood to it; feTile repeats it across the filter region.
            const tiled = runFilter(
                [
                    { kind: "flood", color: { rgb: [0, 0, 255], alpha: 1 } },
                    { kind: "tile", input: { kind: "result", index: 0 } },
                ],
                false,
                source,
                w,
                h,
                1,
                {
                    x: 0,
                    y: 0,
                    pixel: 1,
                    subregions: [
                        { x: 1, y: 0, width: 1, height: undefined },
                        { x: undefined, y: undefined, width: undefined, height: undefined },
                    ],
                },
            );

            expect([...tiled[3]]).toEqual([1, 1, 1, 1]);
            const clipped = runFilter([{ kind: "flood", color: { rgb: [0, 0, 255], alpha: 1 } }], false, source, w, h, 1, { x: 0, y: 0, pixel: 1, subregions: [{ x: 1, y: undefined, width: 2, height: undefined }] });

            expect([...clipped[3]]).toEqual([0, 1, 1, 0]);
            // feBlend multiply: blue over the red sample's half makes black there.
            const blended = runFilter([flood, { kind: "blend", input: { kind: "result", index: 0 }, input2: { kind: "source-graphic" }, mode: "multiply" }], false, source, w, h, 1);

            expect([...blended[3]]).toEqual([1, 1, 1, 1]);
            expect(blended[0][1]).toBeCloseTo(0, 6);
            expect(blended[2][1]).toBeCloseTo(0.5, 6);
            // feConvolveMatrix: a kernel picking the sample to the left moves the red sample right.
            const convolved = runFilter([{ kind: "convolve", input: { kind: "source-graphic" }, orderX: 3, orderY: 1, kernel: [0, 0, 1], divisor: 1, bias: 0, targetX: 1, targetY: 0, edgeMode: "none", preserveAlpha: false }], false, source, w, h, 1);

            expect([...convolved[3]]).toEqual([0, 0, 0.5, 0]);
            // feDisplacementMap: a map whose red is 1 reads the sample `scale / 2` to the right, its green about 0.5 none down.
            const displaced = runFilter(
                [
                    { kind: "flood", color: { rgb: [255, 128, 0], alpha: 1 } },
                    { kind: "displacement", input: { kind: "source-graphic" }, input2: { kind: "result", index: 0 }, scale: 2, xChannel: 0, yChannel: 1 },
                ],
                false,
                source,
                w,
                h,
                1,
            );

            expect([...displaced[3]]).toEqual([0.5, 0, 0, 0]);
            // feTurbulence is the reference code's noise, the same for the same seed; flat diffuse light from straight above is the light's colour.
            const turbulence = { kind: "turbulence", fractal: true, fx: 0.3, fy: 0.3, octaves: 2, seed: 4, stitch: false } as const;
            const noise = runFilter([turbulence], false, source, w, h, 1);

            expect([...runFilter([turbulence], false, source, w, h, 1)[0]]).toEqual([...noise[0]]);
            expect(new Set(noise[3]).size).toBeGreaterThan(1);
            const lit = runFilter(
                [{ kind: "lighting", input: { kind: "source-alpha" }, specular: false, surfaceScale: 0, constant: 1, exponent: 1, color: { rgb: [255, 0, 0], alpha: 1 }, light: { kind: "distant", azimuth: 0, elevation: 90 } }],
                false,
                source,
                w,
                h,
                1,
            );

            expect([...lit[0]]).toEqual([1, 1, 1, 1]);
            expect([...lit[1]]).toEqual([0, 0, 0, 0]);
            // linearRGB round-trips each byte.
            for (let value = 0; value <= 255; value++) {
                expect(outputChannel(filterChannel(value, true), true)).toBe(value);
            }
        });

        test("blurs one axis of a mask alone when the other's deviation is zero", () => {
            const [w, h] = [9, 9];
            const mask = new Float32Array(w * h);

            mask[4 * w + 4] = 1;
            gaussianBlur(mask, w, h, 1.5, 0);
            // The row spreads; the rows above and below stay clear.
            expect(mask[4 * w + 3]).toBeGreaterThan(0);
            expect(mask[3 * w + 4]).toBe(0);
        });

        test("blurs and dilates a mask as pdf-core's filters do", () => {
            const [w, h] = [21, 21];
            const mask = new Float32Array(w * h);

            composite(
                [
                    [8, 8, 13, 8],
                    [13, 8, 13, 13],
                    [13, 13, 8, 13],
                    [8, 13, 8, 8],
                ],
                () => 1,
                w,
                h,
                new Float32Array(w * h + 2),
                mask,
            );
            const sum = (values: Float32Array) => {
                let total = 0;

                for (const value of values) {
                    total += value;
                }

                return total;
            };

            // The 5 x 5 square is covered exactly.
            expect(sum(mask)).toBeCloseTo(25, 4);
            expect(mask[10 * w + 10]).toBe(1);
            gaussianBlur(mask, w, h, 1.5);
            // A blur away from the edges moves coverage, never adds or loses it.
            expect(sum(mask)).toBeCloseTo(25, 2);
            expect(mask[10 * w + 10]).toBeLessThan(1);
            const point = new Float32Array(w * h);

            point[10 * w + 10] = 1;
            dilate(point, w, h, 3);
            // Grown by 3 px with an anti-aliased edge, half a px each side of it.
            expect(point[10 * w + 12]).toBe(1);
            expect(point[10 * w + 13]).toBe(0.5);
            expect(point[10 * w + 14]).toBe(0);
            expect(point[10 * w + 10]).toBe(1);
            // The three box blurs' cascade has about the Gaussian's standard deviation (pdf-core's own test).
            for (const sigma of [1, 2.5, 3.7, 7, 20]) {
                let variance = 0;

                for (const radius of boxRadii(sigma)) {
                    variance += ((2 * radius + 1) ** 2 - 1) / 12;
                }

                expect(Math.abs(Math.sqrt(variance) - sigma)).toBeLessThan(0.25 * Math.max(sigma, 1));
            }
        });
    });

    test("lists a face no font provides, with the face drawn instead", async () => {
        const missing: unknown[] = [];
        const renderer = await createPdfkitRenderer({ fonts: systemFonts, onMissingFont: list => missing.push(...list) });

        await render(renderer, pres => pres.addSlide().addText("x", { x: 1, y: 1, w: 1, h: 1, fontFace: "No Such Face" }));
        expect(missing).toEqual([{ face: "No Such Face", objects: ["slide 1 'Text 0'"], usedFace: expect.any(String) }]);
        expect(renderer.missingFonts()).toEqual(missing as never);
    });

    test("writes the same bytes for the same deck, produced by PdfLapas", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const populate = (pres: PuppeteerGen) => pres.addSlide().addText("Same", { x: 1, y: 1, w: 2, h: 1 });
        const pdf = Buffer.from(await render(renderer, populate));

        expect(pdf.equals(Buffer.from(await render(renderer, populate)))).toBe(true);
        // PDFKit derives the file ID from a date: the fixed epoch keeps it stable, and the Info dictionary has no date.
        const source = pdf.toString("latin1");

        expect(source).toMatch(/\/Producer \d+ 0 R\n\/Creator \d+ 0 R\n>>/);
        expect(source).toContain("(PdfLapas)");
        expect(source).not.toContain("/CreationDate");
    });

    test("writes the deck's PDF properties, a date alone as both dates, and refuses a date that is not UTC ISO", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument, pdfMetadata: { keywords: "a, b", creator: "Maker", producer: "Press", creationDate: new Date("2026-11-19T12:34:56.789Z") } });

        pres.addSlide();
        const source = Buffer.from(await pres.toPdf()).toString("latin1");

        for (const value of ["(a, b)", "(Maker)", "(Press)"]) {
            expect(source).toContain(value);
        }

        expect(source.match(/\(D:20261119123456Z\)/g)?.length).toBe(2);
        const document = await pres.toHtml();
        const html = document.html.replace("2026-11-19T12:34:56.789Z", "2026-11-19T12:34:56+01:00");

        await expect(renderer.render({ ...document, html })).rejects.toThrow('"2026-11-19T12:34:56+01:00" is not a UTC date');
    });

    test("reads the PowerPoint target's word spans, fallback faces and non-breaking hyphen", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument, target: "powerpoint" });

        pres.addSlide().addText("Lorem ipsum dolor sit amet non\u2011breaking", { x: 1, y: 1, w: 6, h: 1, fontFace: "Arial", fontSize: 10, margin: 0 });
        const document = await pres.toHtml();

        expect(document.html).toContain("font-family: &quot;Arial&quot;, &quot;Cambria Math&quot;");
        expect(document.html).toContain('data-non-breaking-hyphen="hyphen-minus"');
        // Word spans as the profile writes them under 12pt for a face whose advances are known.
        const html = document.html.replace(">Lorem ipsum", '><span style="letter-spacing: 1.5px;">Lorem</span> <span style="letter-spacing: 0.5px;">ipsum</span>');
        const content = pageContents(await renderer.render({ ...document, html }))[0] ?? "";

        expect(renderer.warnings()).toEqual([]);
        // Each word at its own spacing (Tc), and the text between them at the run's 0, inside the line's one text object.
        expect([...content.matchAll(/([\d.-]+) Tc/g)].map(match => match[1])).toEqual(["1.5", "0", "0.5", "0"]);
        const doc = new PuppeteerGen(PAGE, { renderer, createDocument, target: "powerpoint" });

        doc.addSlide().addText("x", { x: 1, y: 1, w: 1, h: 1 });
        const bare = await doc.toHtml();

        await expect(renderer.render({ ...bare, html: bare.html.replace("font-family: &quot;", "font-family: Arial, &quot;") })).rejects.toThrow("is not one or more quoted families");
    });

    test("draws a keycap as its base character and reports its ring", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument, target: "powerpoint" });

        pres.addSlide().addText("x1\uFE0F\u20E3", { x: 1, y: 1, w: 6, h: 1, fontFace: "Arial", fontSize: 24, margin: 0 });
        const document = await pres.toHtml();

        expect(document.html).toContain('<svg class="keycap"');
        await renderer.render(document);
        expect(renderer.warnings()).toEqual(["slide 1: object 'Text 0': a keycap is drawn as its base character, without its ring"]);
    });

    test("reports text-align-last: justify on a paragraph that is not justified, as the WASM reader refuses it (#1135)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument, target: "powerpoint" });

        pres.addSlide().addText("x", { x: 1, y: 1, w: 6, h: 1, fontFace: "Arial", margin: 0 });
        const document = await pres.toHtml();

        await renderer.render({ ...document, html: document.html.replace("text-align: left;", "text-align: left; text-align-last: justify;") });
        expect(renderer.warnings()).toEqual(["slide 1: object 'Text 0': text-align-last 'justify' is not drawn with text-align 'left'"]);
    });

    test("reads the LibreOffice target's non-breaking hyphen, U+2010, and rejects an unknown one", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument });

        pres.addSlide().addText("non‑breaking", { x: 1, y: 1, w: 6, h: 1, fontFace: "Arial", fontSize: 10, margin: 0 });
        const document = await pres.toHtml();

        expect(document.html).toContain('data-non-breaking-hyphen="hyphen"');
        await renderer.render(document);
        expect(renderer.warnings()).toEqual([]);
        await expect(renderer.render({ ...document, html: document.html.replace('data-non-breaking-hyphen="hyphen"', 'data-non-breaking-hyphen="dash"') })).rejects.toThrow("attribute 'data-non-breaking-hyphen' 'dash' is not hyphen-minus or hyphen");
    });

    test("kerns a pair across a break opportunity, as one shaped run", async () => {
        const fonts = await loadSystemFonts({ match: /^LiberationSans-Regular\.ttf$/ });
        const [file] = fonts;

        if (!file) {
            throw new Error("Liberation Sans is not installed");
        }

        const font = createFont(Buffer.from(file)) as Font; // `as`: a .ttf holds one font, not a collection
        const renderer = await createPdfkitRenderer({ fonts });
        const pdf = await render(renderer, pres => pres.addSlide().addText("Same API", { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial", fontSize: 18, margin: 0 }));
        const [same, api] = texts(pageContents(pdf)[0] ?? "");
        // " A" is a kern pair: "API" starts where shaping the whole run puts it, not after an unkerned "Same ".
        const kerned = (font.layout("Same API").advanceWidth - font.layout("API").advanceWidth) / font.unitsPerEm;

        expect(font.layout("Same ").advanceWidth / font.unitsPerEm).not.toBeCloseTo(kerned, 4);
        expect((api?.x ?? 0) - (same?.x ?? 0)).toBeCloseTo(kerned * 24, 3);
    });

    // #819: the PowerPoint target's highlight is the band `data-highlight-band` states, filled before every glyph of the box;
    // LibreOffice's fills the face's line box.
    test("fills a highlight band about the baseline under the glyphs, and the line box without one", async () => {
        const renderer = await createPdfkitRenderer({ fonts: await loadSystemFonts({ match: /^LiberationSans-Regular\.ttf$/ }), onUnsupported: "warn" });
        const highlighted = async (target: "powerpoint" | "libreoffice", edit: (html: string) => string = html => html) => {
            const pres = new PuppeteerGen(PAGE, { renderer, createDocument, target });

            pres.addSlide().addText("Ab cd", { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial", fontSize: 18, highlight: "FFFF00", margin: 0, valign: "top" });
            const document = await pres.toHtml();
            const content = pageContents(await renderer.render({ ...document, html: edit(document.html) }))[0] ?? "";
            const [text] = texts(content);
            // The first rect is the slide background.
            const [rect = []] = [...content.matchAll(/([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) re/g)].slice(1).map(match => match.slice(1).map(Number));

            return { html: document.html, content, top: (rect[1] ?? 0) - (text?.baseline ?? 0), height: rect[3] ?? 0, warnings: renderer.warnings() };
        };
        const band = await highlighted("powerpoint");

        expect(band.html).toContain('data-highlight-band="-0.957em 1.222em"');
        expect(band.top).toBeCloseTo(-0.957 * 24, 3);
        expect(band.height).toBeCloseTo(1.222 * 24, 3);
        expect(band.content.indexOf(" re")).toBeLessThan(band.content.indexOf("BT"));
        expect(band.warnings).toEqual([]);
        const lineBox = await highlighted("libreoffice");

        expect(lineBox.html).not.toContain("data-highlight-band");
        // Liberation Sans's line box: its hhea ascent and descent, 0.905 em and 0.212 em.
        expect(lineBox.top).toBeCloseTo(-0.905 * 24, 1);
        expect(lineBox.height).toBeCloseTo(1.117 * 24, 1);
        const malformed = await highlighted("powerpoint", html => html.replace('data-highlight-band="-0.957em 1.222em"', 'data-highlight-band="1em"'));

        expect(malformed.warnings).toEqual(["slide 1: object 'Text 0': attribute 'data-highlight-band' '1em' is not drawn: it is '<top>em <thickness>em' with a positive thickness (drawn on the face's line box)"]);
        expect(malformed.height).toBeCloseTo(lineBox.height, 3);
        await expect(highlighted("powerpoint", html => html.replace("background-color: #FFFF00;", ""))).rejects.toThrow("attribute 'data-highlight-band' bands no highlight");
    });

    describe("underline and strike geometry (docs/HTML_PROFILE.md)", () => {
        // "Ab cd" at 24px underlined on the LibreOffice target, its HTML rewritten by `edit`; its band and the drawn rects.
        const underlined = async (edit: (html: string) => string = html => html, options: PptxGenJS.TextPropsOptions = {}) => {
            const renderer = await createPdfkitRenderer({ fonts: await loadSystemFonts({ match: /^LiberationSans-Regular\.ttf$/ }), onUnsupported: "warn" });
            const pres = new PuppeteerGen(PAGE, { renderer, createDocument });

            pres.addSlide().addText("Ab cd", { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial", fontSize: 18, underline: { style: "sng" }, margin: 0, valign: "top", ...options });
            const document = await pres.toHtml();
            const offset = Number(/text-underline-offset: ([\d.-]+)em/.exec(document.html)?.[1]);
            const thickness = Number(/text-decoration-thickness: ([\d.]+)em/.exec(document.html)?.[1]);
            const content = pageContents(await renderer.render({ ...document, html: edit(document.html) }))[0] ?? "";
            const [text] = texts(content);
            // The first rect is the slide background.
            const rects = [...content.matchAll(/([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) re/g)].slice(1).map(match => match.slice(1).map(Number));

            return { content, rects, x: text?.x ?? 0, top: (text?.baseline ?? 0) + offset * 24, t: thickness * 24, warnings: renderer.warnings() };
        };

        test("draws the band the HTML states with the target's pieces: LibreOffice's double lines", async () => {
            const double = await underlined(html => html, { underline: { style: "dbl" } });

            expect(double.rects.map(rect => rect[1])).toEqual([expect.closeTo(double.top - 0.46 * double.t, 3), expect.closeTo(double.top + 1.46 * double.t, 3)]);
            expect(double.rects.map(rect => rect[3])).toEqual([expect.closeTo(0.64 * double.t, 3), expect.closeTo(0.64 * double.t, 3)]);
            expect(double.warnings).toEqual([]);
        });

        test("cuts a line into dashes from the run's start, the last one cut at its end", async () => {
            const solid = await underlined();
            const [, , width = 0] = solid.rects[0] ?? [];
            const dashed = await underlined(html => html.replace('<span class="text-run"', '<span class="text-run" data-underline="line(0 1 4 2)"'));
            const t = dashed.t;

            expect(dashed.rects.length).toBe(Math.ceil(width / (6 * t)));
            expect(dashed.rects[1]?.[0]).toBeCloseTo((dashed.rects[0]?.[0] ?? 0) + 6 * t, 3);
            const last = dashed.rects.at(-1) ?? [];

            expect((last[0] ?? 0) + (last[2] ?? 0)).toBeCloseTo((solid.rects[0]?.[0] ?? 0) + width, 3);
            expect(last[2]).toBeLessThanOrEqual(4 * t + 1e-6);
        });

        // #448: a dash, half-wave or zigzag step is a path each, and a run spaced 1e7 pt took 4 s and 1.7 GB.
        test("reports and skips decorations past the render's piece budget, in bounded time", async () => {
            for (const pieces of ["line(0 1 0.01 0.01)", "wave(0.5 2 0.01 0.03px)", "zigzag(-0.5 0.01 0.01)"]) {
                const start = performance.now();
                const wide = await underlined(html =>
                    html.replace('<span class="text-run"', `<span class="text-run" data-underline="${pieces}"`).replace("text-decoration-line: underline;", "text-decoration-line: underline; letter-spacing: 1000000px;").replace(">Ab cd<", ">Abcd<"),
                );

                expect(performance.now() - start, pieces).toBeLessThan(1000);
                expect(wide.rects, pieces).toEqual([]);
                expect(wide.warnings, pieces).toEqual(["slide 1: object 'Text 0': underlines and strikes past 1000000 dashes, waves and zigzag steps per render are not drawn"]);
            }

            expect((await underlined(html => html.replace('<span class="text-run"', '<span class="text-run" data-underline="line(0 1 4 2)"'))).warnings).toEqual([]);
        });

        test("strokes a wave and fills a zigzag around the band", async () => {
            const wave = await underlined(html => html.replace('<span class="text-run"', '<span class="text-run" data-underline="wave(0.5 2 4 0.03px)"'));

            // Cubic half-waves stroked 0.03px wide: no filled band.
            expect(wave.rects).toEqual([]);
            expect(wave.content).toMatch(/0\.03 w\n/);
            expect(wave.content).toMatch(/ c\n[^]*\nS\n/);
            const zigzag = await underlined(html => html.replace('<span class="text-run"', '<span class="text-run" data-underline="zigzag(-0.5 2 0.16px)"'));

            expect(zigzag.rects).toEqual([]);
            expect(zigzag.content).toMatch(/ l\nh\n[^]*\nf\n/);
            // A unitless line is in thicknesses: the same zigzag as its px length.
            const inBand = await underlined(html => html.replace('<span class="text-run"', `<span class="text-run" data-underline="zigzag(-0.5 2 ${0.16 / zigzag.t})"`));

            expect(inBand.content).toBe(zigzag.content);
            expect(inBand.warnings).toEqual([]);
        });

        test("reports a malformed piece or strike band and draws one stripe filling the face's band", async () => {
            const malformed = await underlined(html => html.replace('<span class="text-run"', '<span class="text-run" data-underline="line(0)" data-strike-band="1em"'), { strike: "sngStrike" });

            expect(malformed.warnings).toEqual([
                "slide 1: object 'Text 0': attribute 'data-strike-band' '1em' is not drawn: it is '<top>em <thickness>em' with a positive thickness (drawn with the face's strikeout band)",
                "slide 1: object 'Text 0': attribute 'data-underline' 'line(0)' is not drawn: 'line(0)' is not line(<top> <height>) with a height and an even count of dash lengths of at least 0.01 (drawn as line(0 1))",
            ]);
            expect(malformed.rects.map(rect => rect[1])[0]).toBeCloseTo(malformed.top, 3);
        });

        test("ends a data-strike-trim strike before the spaces hanging at a wrap, as pdf-core (#948)", async () => {
            // "Lorem  " and "ipsum " wrap; "dolor" ends the paragraph. Each line's strike, with and without the attribute.
            const struck = (edit: (html: string) => string) => underlined(edit, { underline: undefined, strike: "sngStrike", w: 0.9 });
            const full = await struck(html => html.replace(">Ab cd<", ">Lorem  ipsum dolor<"));
            const trimmed = await struck(html => html.replace(">Ab cd<", ">Lorem  ipsum dolor<").replace('<span class="text-run"', '<span class="text-run" data-strike-trim'));
            const cut: number[] = [];

            for (const [index, rect] of full.rects.entries()) {
                cut.push((rect[2] ?? 0) - (trimmed.rects[index]?.[2] ?? 0));
            }

            // Two spaces off the first line, one off the second, none off the last; the strikes start where they did.
            expect(cut).toHaveLength(3);
            expect(cut[0]).toBeGreaterThan(1);
            expect(cut[0]).toBeCloseTo(2 * (cut[1] ?? 0), 3);
            expect(cut[2]).toBe(0);
            expect(trimmed.rects.map(rect => rect[0])).toEqual(full.rects.map(rect => rect[0]));
            expect(trimmed.warnings).toEqual([]);
        });
    });

    test("draws the PowerPoint target's double and heavy underlines and one averaged band per line, as PowerPoint does (#379)", async () => {
        const fonts = await loadSystemFonts({ match: /^LiberationSans-Regular\.ttf$/ });
        const [file] = fonts;

        if (!file) {
            throw new Error("Liberation Sans is not installed");
        }

        const font = createFont(Buffer.from(file)) as Font; // `as`: a .ttf holds one font, not a collection
        const renderer = await createPdfkitRenderer({ fonts });
        const underlined = async (runs: PptxGenJS.TextProps[]) => {
            const pres = new PuppeteerGen(PAGE, { renderer, createDocument, target: "powerpoint" });

            pres.addSlide().addText(runs, { x: 1, y: 1, w: 8, h: 1, fontFace: "Arial", margin: 0, valign: "top" });
            const content = pageContents(await pres.toPdf())[0] ?? "";
            // The first rect is the slide background.
            const rects = [...content.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re/g)].slice(1).map(match => match.slice(1).map(Number));

            return { baseline: texts(content)[0]?.baseline ?? 0, lefts: rects.map(rect => rect[0] ?? 0), tops: rects.map(rect => rect[1] ?? 0), heights: rects.map(rect => rect[3] ?? 0) };
        };
        // The post band at `px`: its top below the baseline and its thickness.
        const band = (px: number) => [(-font.underlinePosition * px) / font.unitsPerEm, (font.underlineThickness * px) / font.unitsPerEm] as const;
        const [p, t] = band(24);
        const double = await underlined([{ text: "Double", options: { fontSize: 18, underline: { style: "dbl" } } }]);

        // The band on the 1/600 in grid (0.16px), each piece T/2 rounded up to it, the second ending 2T down (#794).
        const grid = 96 / 600;
        const [gridded, piece] = [Math.round(t / grid) * grid, Math.ceil(t / 2 / grid) * grid];
        // The band's top on the grid from the text block's top, the box's at 1 in (#794): the baseline and the band's
        // offset each rounded to it, as PowerPoint places 390 of 390 underlines on synthetic decks (#942).
        const onGrid = (baseline: number, offset: number) => STRETCHED_INCH + (Math.round((baseline - STRETCHED_INCH) / grid) + Math.round(offset / grid)) * grid - STRETCH_DOWN;

        expect(double.tops).toEqual([expect.closeTo(onGrid(double.baseline, p - gridded), 2), expect.closeTo(onGrid(double.baseline, p - gridded) + 2 * gridded - piece, 2)]);
        expect(double.heights).toEqual([expect.closeTo(piece, 2), expect.closeTo(piece, 2)]);
        const heavy = await underlined([{ text: "Heavy", options: { fontSize: 18, underline: { style: "heavy" } } }]);

        expect(heavy.tops).toEqual([expect.closeTo(onGrid(heavy.baseline, p - gridded), 2)]);
        expect(heavy.heights).toEqual([expect.closeTo(Math.ceil((1.5 * gridded) / grid) * grid, 2)]);
        // A 12pt then a 24pt run: one band for the line, between the two runs' own, the same under both.
        const mixed = await underlined([
            { text: "Small run ", options: { fontSize: 12, underline: { style: "sng" } } },
            { text: "Large run", options: { fontSize: 24, underline: { style: "sng" } } },
        ]);

        expect(new Set(mixed.tops).size).toBe(1);
        expect(new Set(mixed.heights).size).toBe(1);
        expect(mixed.heights[0]).toBeGreaterThan(band(16)[1]);
        expect(mixed.heights[0]).toBeLessThan(band(32)[1]);
        // Its thickness on the PowerPoint target's 1/600 in grid (0.12pt), as the line's averaged band is (#794).
        const steps = (mixed.heights[0] ?? 0) / 0.12;

        expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-3);
        // A double's pieces T/2 of that band rounded up, 0.72pt, as PowerPoint draws them, not each run's (0.75, 0.70).
        const mixedDouble = await underlined([
            { text: "Small run ", options: { fontSize: 12, underline: { style: "dbl" } } },
            { text: "Large run", options: { fontSize: 24, underline: { style: "dbl" } } },
        ]);

        expect(mixedDouble.heights).toEqual([expect.closeTo(6 * grid, 3), expect.closeTo(6 * grid, 3)]);
        // A line starting with East Asian text takes the East Asian double, its pieces rounded down (0.84pt, not 0.96, at
        // 24pt), whichever run each piece is under; one starting with Latin keeps `dbl` (#794). Liberation Sans has no Han:
        // the boxes are drawn with that reported.
        const lineStart = async (runs: PptxGenJS.TextProps[]) => {
            const pres = new PuppeteerGen(PAGE, { renderer: await createPdfkitRenderer({ fonts, onUnsupported: "warn" }), createDocument, target: "powerpoint" });

            pres.addSlide().addText(runs, { x: 1, y: 1, w: 8, h: 1, fontFace: "Arial", fontSize: 24, margin: 0, valign: "top" });
            const content = pageContents(await pres.toPdf())[0] ?? "";

            return [...content.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re/g)].slice(1).map(match => Number(match[4]));
        };

        expect(
            await lineStart([
                { text: "中文 ", options: { underline: { style: "dbl" } } },
                { text: "Lorem", options: { underline: { style: "dbl" } } },
            ]),
        ).toEqual([expect.closeTo(7 * grid, 3), expect.closeTo(7 * grid, 3)]);
        expect(
            await lineStart([
                { text: "Lorem ", options: { underline: { style: "dbl" } } },
                { text: "中文", options: { underline: { style: "dbl" } } },
            ]),
        ).toEqual([expect.closeTo(8 * grid, 3), expect.closeTo(8 * grid, 3)]);
        // Its top a whole number of steps from the text block's top, here the box's top and its 5.3pt inset (#794), where
        // the unstretched text puts it (#942).
        const inset = new PuppeteerGen(PAGE, { renderer, createDocument, target: "powerpoint" });

        inset.addSlide().addText("Lorem ipsum", { x: 1, y: 1.0137, w: 3, h: 1, fontFace: "Arial", fontSize: 24, margin: 5.3, valign: "top", underline: { style: "sng" } });
        // The first rect is the slide background.
        const [, insetTop] = [...(pageContents(await inset.toPdf())[0] ?? "").matchAll(/([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re/g)].map(match => Number(match[2]));
        const insetSteps = ((insetTop ?? 0) - (1.0137 * 96 + (5.3 * 96) / 72)) / grid;

        expect(Math.abs(insetSteps - Math.round(insetSteps))).toBeLessThan(1e-3);
        // Dashes under a 24pt then a 12pt run run on as one pattern of 3T on, 2T off in the line's band; a colour change
        // starts a new one at its run (#397).
        const dashed = await underlined([
            { text: "Large ", options: { fontSize: 24, underline: { style: "dash" } } },
            { text: "small ", options: { fontSize: 12, underline: { style: "dash" } } },
            { text: "other", options: { fontSize: 12, underline: { style: "dash", color: "C00000" } } },
        ]);
        const period = 5 * (dashed.heights[0] ?? 0);
        const restarts = [];

        for (const [index, left] of dashed.lefts.entries()) {
            const previous = dashed.lefts[index - 1];

            if (previous !== undefined && Math.abs(left - previous - period) > 0.01) {
                restarts.push(index);
            }
        }

        expect(restarts.length).toBe(1);
        expect(renderer.warnings()).toEqual([]);
    });

    test("draws a fontMetrics entry's underline band in place of the face's post band on the PowerPoint target (#391)", async () => {
        const fonts = await loadSystemFonts({ match: /^LiberationSans-Regular\.ttf$/ });
        const [file] = fonts;

        if (!file) {
            throw new Error("Liberation Sans is not installed");
        }

        const font = createFont(Buffer.from(file)) as Font; // `as`: a .ttf holds one font, not a collection
        const renderer = await createPdfkitRenderer({ fonts });
        const arial = { unitsPerEm: font.unitsPerEm, winAscent: 1854, winDescent: 434 };
        const underlined = async (underline?: { position: number; thickness: number }, style: PptxGenJS.TextPropsOptions["underline"] = { style: "sng" }) => {
            const fontMetrics = { Arial: { ...arial, ...(underline ? { underline } : {}) } };
            const pres = new PuppeteerGen(PAGE, { renderer, createDocument, target: "powerpoint", fontMetrics });

            pres.addSlide().addText("Band", { x: 1, y: 1, w: 8, h: 1, fontFace: "Arial", fontSize: 18, underline: style, margin: 0, valign: "top" });
            const content = pageContents(await pres.toPdf())[0] ?? "";
            // The first rect is the slide background.
            const rects = [...content.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re/g)].slice(1).map(match => match.slice(1).map(Number));

            return { content, baseline: texts(content)[0]?.baseline ?? 0, tops: rects.map(rect => rect[1] ?? 0), heights: rects.map(rect => rect[3] ?? 0) };
        };
        // 45 and 72 of 2048 units at 24px.
        const [p, t] = [(45 * 24) / font.unitsPerEm, (72 * 24) / font.unitsPerEm];
        const band = await underlined({ position: -45, thickness: 72 });
        // The band's top on the 1/600 in grid from the text block's top, the box's at 1 in: the baseline and the band's
        // offset each rounded to it (#794, #942).
        const onGrid = (baseline: number, offset: number) => STRETCHED_INCH + (Math.round((baseline - STRETCHED_INCH) / (96 / 600)) + Math.round(offset / (96 / 600))) * (96 / 600) - STRETCH_DOWN;

        expect(band.tops).toEqual([expect.closeTo(onGrid(band.baseline, p), 2)]);
        // On PowerPoint's 1/600 in grid (#794): T 0.63pt is drawn 0.60, the heavy line's 1.5T (0.90pt) rounded up to 0.96.
        const grid = pointsToPixels(pt(0.6));

        expect(t).toBeCloseTo(pointsToPixels(pt(0.63)), 2);
        expect(band.heights).toEqual([expect.closeTo(grid, 2)]);
        const heavy = await underlined({ position: -45, thickness: 72 }, { style: "heavy" });

        expect(heavy.tops).toEqual([expect.closeTo(onGrid(heavy.baseline, p - grid), 2)]);
        expect(heavy.heights).toEqual([expect.closeTo(pointsToPixels(pt(0.96)), 2)]);
        // The face's own post values, given explicitly, draw what the post band draws (to the 6 decimals of em the HTML writes).
        const post = await underlined({ position: font.underlinePosition, thickness: font.underlineThickness });
        const face = await underlined();

        expect(post.tops).toEqual(face.tops.map(top => expect.closeTo(top, 4)));
        // Stated in em, the thickness is on the grid (18pt: 1.318pt drawn 1.32); a `from-font` band is the renderer's own.
        expect(post.heights).toEqual([expect.closeTo(pointsToPixels(pt(1.32)), 4)]);
        expect(renderer.warnings()).toEqual([]);
    });

    // #942: measured against PowerPoint's PDF export of synthetic decks (390 underlines, 234 strikes), each band's top is
    // the baseline's whole 1/600 in steps from the text block's top plus its own offset rounded to whole steps.
    test("puts the PowerPoint target's underline and strike tops on the grid, baseline and offset rounded apart (#942)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: liberationSans });
        // Arial's post band (217 and 150 of 2048) and Liberation Sans's OS/2 strike band, Arial's (530 and 102).
        const fontMetrics = { Arial: { unitsPerEm: 2048, winAscent: 1854, winDescent: 434, underline: { position: -217, thickness: 150 } } };
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument, target: "powerpoint", fontMetrics });

        pres.addSlide().addText(
            [
                { text: "Lorem", options: { strike: "sngStrike" } },
                { text: " ipsum", options: { underline: { style: "sng" } } },
            ],
            { x: 1, y: 1, w: 8, h: 1, fontFace: "Arial", fontSize: 11, margin: 0, valign: "top" },
        );
        const content = pageContents(await pres.toPdf())[0] ?? "";
        // The first rect is the slide background; the strike is drawn first, with its run.
        const [strike, underline] = [...content.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re/g)].slice(1).map(match => Number(match[2]));
        const step = 96 / 600;
        const baseline = Math.round(((texts(content)[0]?.baseline ?? 0) - STRETCHED_INCH) / step);

        // 11pt: PowerPoint's underline 10 steps below the baseline (post's 9.71 rounded, where flooring gives 9), its
        // strike 24 above it (OS/2's 4.57-step band, centred at the 11.04pt the glyphs are drawn at, 5 steps tall).
        expect([Number((((underline ?? 0) + STRETCH_DOWN - STRETCHED_INCH) / step - baseline).toFixed(3)), Number((((strike ?? 0) + STRETCH_DOWN - STRETCHED_INCH) / step - baseline).toFixed(3))]).toEqual([10, -24]);
        expect(renderer.warnings()).toEqual([]);
        await renderer.close();
    });

    test("moves a box's underlines and strikes by its data-decoration-shift, its glyphs staying put (#942)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: liberationSans });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument, target: "powerpoint" });

        pres.addSlide().addText(
            [
                { text: "Lorem", options: { strike: "sngStrike" } },
                { text: " ipsum", options: { underline: { style: "sng" } } },
            ],
            { x: 3, y: 3, w: 4, h: 1, fontFace: "Arial", fontSize: 18, margin: 0, valign: "bottom" },
        );
        const document = await pres.toHtml();
        const [, x = "", y = ""] = /data-decoration-shift="(\S+)px (\S+)px"/.exec(document.html) ?? [];
        const drawn = async (html: string) => {
            const content = pageContents(await renderer.render({ ...document, html }))[0] ?? "";

            // The first rect is the slide background.
            return { rects: [...content.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re/g)].slice(1).map(match => match.slice(1, 4).map(Number)), baseline: texts(content)[0]?.baseline };
        };
        const [shifted, unshifted] = [await drawn(document.html), await drawn(document.html.replace(/ data-decoration-shift="[^"]*"/, ""))];

        expect(Number(x)).toBeLessThan(0);
        expect(Number(y)).toBeLessThan(0);
        expect(shifted.baseline).toBe(unshifted.baseline ?? Number.NaN);
        expect(shifted.rects.length).toBe(2);
        expect(shifted.rects).toEqual(unshifted.rects.map(([left = 0, top = 0, width = 0]) => [expect.closeTo(left + Number(x), 3), expect.closeTo(top + Number(y), 3), expect.closeTo(width, 3)]));
        await renderer.close();
    });

    test("puts text on explicit tab stops: a right stop ends it there, a decimal stop puts its '.' there", async () => {
        const fonts = await loadSystemFonts({ match: /^LiberationSans-Regular\.ttf$/ });
        const [file] = fonts;

        if (!file) {
            throw new Error("Liberation Sans is not installed");
        }

        const font = createFont(Buffer.from(file)) as Font; // `as`: a .ttf holds one font, not a collection
        const width = (text: string) => (font.layout(text).advanceWidth / font.unitsPerEm) * 24;
        const renderer = await createPdfkitRenderer({ fonts });
        const tabStops = [
            { position: 2, alignment: "r" },
            { position: 3, alignment: "dec" },
        ] as PptxGenJS.TextPropsOptions["tabStops"]; // `as`: PptxGenJS types the alignment as a string union the literals widen from
        const pdf = await render(renderer, pres => pres.addSlide().addText("a\tbb\t12.5", { x: 1, y: 1, w: 5, h: 1, fontFace: "Arial", fontSize: 18, margin: 0, tabStops }));

        expect(renderer.warnings()).toEqual([]);
        const [, right, decimal] = texts(pageContents(pdf)[0] ?? "");

        // Stops are measured from the text area's left edge: the box's x, 96 px.
        expect((right?.x ?? 0) + width("bb")).toBeCloseTo(96 + 192, 2);
        expect((decimal?.x ?? 0) + width("12")).toBeCloseTo(96 + 288, 2);
    });

    test("finds a face by its legacy family and full name, as PowerPoint finds Calibri Light (#946)", () => {
        // Liberation Sans renamed as a Light weight of a family: typographic family (name ID 16) "Lorem Sans", legacy
        // family (1) "Lorem Sans Light", full name (4) "Lorem Sans Light Book". The new name table goes at the end.
        const source = liberationSans[0] ?? new Uint8Array();
        const names: readonly [number, string][] = [
            [1, "Lorem Sans Light"],
            [4, "Lorem Sans Light Book"],
            [16, "Lorem Sans"],
        ];
        const strings: number[] = [];
        const table: number[] = [0, 0, 0, names.length, 0, 6 + 12 * names.length];

        for (const [id, name] of names) {
            const utf16: number[] = [];

            for (const unit of name.split("")) {
                utf16.push(unit.charCodeAt(0) >> 8, unit.charCodeAt(0) & 0xff);
            }

            for (const field of [3, 1, 0x409, id, utf16.length, strings.length]) {
                table.push(field >> 8, field & 0xff);
            }

            strings.push(...utf16);
        }

        table.push(...strings);

        const offset = Math.ceil(source.length / 4) * 4;
        const renamed = new Uint8Array(offset + table.length);

        renamed.set(source);
        renamed.set(table, offset);

        const view = new DataView(renamed.buffer);

        for (let record = 12; record < 12 + 16 * view.getUint16(4); record += 16) {
            if (String.fromCharCode(...renamed.subarray(record, record + 4)) === "name") {
                view.setUint32(record + 8, offset);
                view.setUint32(record + 12, table.length);
            }
        }

        const faces = facesOf([source, renamed]);

        for (const family of ["Lorem Sans", "Lorem Sans Light", "lorem sans light book"]) {
            const chain = faceChain(faces, { family, fallbacks: [], bold: false, italic: false });

            expect({ family, found: chain.found, face: chain.faces[0]?.key }).toEqual({ family, found: true, face: "F1" });
        }
    });

    test("a family or lang named like an Object prototype key is looked up as any unknown name (#1015)", () => {
        const faces = facesOf(liberationSans);

        for (const name of ["constructor", "__proto__", "toString"]) {
            const chain = faceChain(faces, { family: name, fallbacks: [name], lang: name, bold: false, italic: false });

            expect({ name, found: chain.found, faces: chain.faces.length }).toEqual({ name, found: false, faces: 1 });
        }
    });

    test("aligns wrapping text on a right, center or decimal stop by its part on the stop's line, as pdf-core (#649)", () => {
        const faces = facesOf(liberationSans);
        const color = { rgb: [0, 0, 0], alpha: 1 } as const;
        const run = { text: "", face: { family: "Liberation Sans", fallbacks: [], bold: false, italic: false }, size: 24, color, letterSpacing: 0, kerning: true, shift: 0, softBreakBefore: false, synthesis: { boldStroke: 0, italicShear: 0 } };
        const paragraph = {
            runs: [run],
            align: "left",
            rtl: false,
            lineHeight: 28.8,
            baseline: 22,
            markBaseline: 22,
            breakBaseline: 22,
            spaceBefore: 0,
            spaceAfter: 0,
            tabSize: 96,
            tabStops: [{ position: 144, alignment: "right" }],
            indent: 0,
            textIndent: 0,
            lineStartFaces: new Map(),
        } as const;
        const shaper = createShaper(faces);
        const lay = (text: string, alignment: "right" | "center" | "decimal") =>
            layoutText(
                { paragraphs: [{ ...paragraph, runs: [{ ...run, text }], tabStops: [{ position: 144, alignment }] }], padding: [0, 0, 0, 0], anchor: "flex-start", wrap: true, fit: { kind: "none" }, mirrored: false, direction: "horizontal" },
                192,
                shaper,
                () => {},
            );
        // The end of the line's ink: its last fragment's end less its trailing spaces.
        const lineEnd = (fragments: readonly { text: string; x: number; face: (typeof faces)[number] }[]) => {
            const last = fragments.at(-1);

            return last ? last.x + shaper.width(last.face, last.text.trimEnd(), 24, {}, 0) : 0;
        };
        const right = lay("a\tbb cc dddddddddd", "right");
        const [first, second] = right.lines;

        // "bb cc" is the part on the stop's line, the long word wrapping past the 192 px edge: that part ends on the
        // 144 px stop, where its whole width would start it at the tab.
        expect(right.lines.length).toBe(2);
        expect(lineEnd(first?.fragments.slice(1) ?? [])).toBeCloseTo(144, 2);
        expect(second?.fragments[0]?.x).toBe(0);
        expect(right.tabsCapped).toBe(false);
        // Centred: the part on the line has its middle on the stop.
        const center = lay("a\tbb cc dddddddddd", "center").lines[0]?.fragments.slice(1) ?? [];

        expect(((center[0]?.x ?? 0) + lineEnd(center)) / 2).toBeCloseTo(144, 2);
        // Text that does not wrap is aligned by its whole width, as before.
        const short = lay("a\tbb", "right").lines;

        expect(short.length).toBe(1);
        expect(lineEnd(short[0]?.fragments.slice(1) ?? [])).toBeCloseTo(144, 2);
    });

    test("puts each line's baseline on data-baseline-grid from the block's top, as pdf-core (#826)", () => {
        const faces = facesOf(liberationSans);
        const color = { rgb: [0, 0, 0], alpha: 1 } as const;
        const run = { text: "Lorem", face: { family: "Liberation Sans", fallbacks: [], bold: false, italic: false }, size: 16, color, letterSpacing: 0, kerning: true, shift: 0, softBreakBefore: false, synthesis: { boldStroke: 0, italicShear: 0 } };
        const paragraph = {
            runs: [run],
            align: "left",
            rtl: false,
            lineHeight: 23,
            baseline: 16.56,
            markBaseline: 16.56,
            breakBaseline: 16.56,
            spaceBefore: 0,
            spaceAfter: 0,
            tabSize: 96,
            tabStops: [],
            indent: 0,
            textIndent: 0,
            lineStartFaces: new Map(),
        } as const;
        const baselines = (baselineGrid?: number) =>
            layoutText(
                { paragraphs: [0, 1].map(() => ({ ...paragraph, ...(baselineGrid === undefined ? {} : { baselineGrid }) })), padding: [0, 0, 0, 0], anchor: "flex-start", wrap: true, fit: { kind: "none" }, mirrored: false, direction: "horizontal" },
                400,
                createShaper(faces),
                () => {},
            ).lines.map(line => line.baseline);

        // 16.56 px is 103.5 steps of 0.16 px, a half step to the lower one (16.64); 23 + 16.56 px is 247.25 (39.52).
        const [first, second] = baselines(0.16);

        expect(first).toBeCloseTo(16.64, 6);
        expect(second).toBeCloseTo(39.52, 6);
        expect(baselines()).toEqual([16.56, 39.56]);
    });

    test("refuses elements nested past the renderer's depth instead of exhausting the stack (#448)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument });

        pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">${"<g>".repeat(300)}<rect width="1" height="1"/>${"</g>".repeat(300)}</svg>`)}`, x: 1, y: 1, w: 1, h: 1 });
        const document = await pres.toHtml();

        await renderer.render(document);
        expect(renderer.warnings()).toEqual(["slide 1: object 'Image 0': an SVG image's elements nest deeper than 256 levels; the picture is not drawn"]);
        await expect(renderer.render({ ...document, html: document.html.replace("</body>", `${"<div>".repeat(300)}</body>`) })).rejects.toThrow("invalid PdfLapas HTML: elements nest deeper than 256 levels");
    });

    test("stops parsing at the depth limit, so deep nesting costs milliseconds, not seconds (GHSA-mc68-2mrj-jwhm)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument });

        // HTML elements inside <svg> leave SVG parsing, which is where parse5 is quadratic in depth (100k took 14 s)
        pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">${"<div>".repeat(100_000)}</svg>`)}`, x: 1, y: 1, w: 1, h: 1 });
        const document = await pres.toHtml();
        let start = performance.now();

        await renderer.render(document);
        expect(performance.now() - start).toBeLessThan(500);
        expect(renderer.warnings()).toEqual(["slide 1: object 'Image 0': an SVG image's elements nest deeper than 256 levels; the picture is not drawn"]);
        const html = document.html.replace("</body>", `${"<div>".repeat(100_000)}</body>`);

        start = performance.now();
        await expect(renderer.render({ ...document, html })).rejects.toThrow("invalid PdfLapas HTML: elements nest deeper than 256 levels");
        expect(performance.now() - start).toBeLessThan(500);
    });

    test("refuses a number too large to be finite with the input it read, and reports such a shadow (#448)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument });
        const slide = pres.addSlide();

        slide.addShape("rect", { x: 1, y: 1, w: 2, h: 1, fill: { color: "4472C4" }, line: { color: "000000", width: 1 }, shadow: { type: "outer", blur: 6, offset: 4, angle: 45, color: "000000", opacity: 0.5 } });
        slide.addText("Text", { x: 1, y: 3, w: 2, h: 1, margin: 4 });
        const document = await pres.toHtml();
        const replace = (pattern: RegExp, value: string) => {
            expect(document.html).toMatch(pattern);

            return renderer.render({ ...document, html: document.html.replace(pattern, value) });
        };

        await renderer.render(document);
        expect(renderer.warnings()).toEqual([]);
        await expect(replace(/top: 96px; width: 192px/, "top: 96px; width: 1e999px")).rejects.toThrow("invalid PdfLapas HTML: width '1e999px' is not a finite px length");
        await expect(replace(/(style="left: 96px; top: 96px;[^"]*)"/, '$1 opacity: 1e999;"')).rejects.toThrow("an opacity of Infinity; both must be finite numbers");
        await expect(replace(/(style="left: 96px; top: 96px;[^"]*)"/, '$1 transform: rotate(1e999deg);"')).rejects.toThrow("a rotation of Infinity deg");
        await expect(replace(/stroke-width="[\d.]+"/, 'stroke-width="1e999"')).rejects.toThrow("has stroke-width '1e999'");
        await expect(replace(/viewBox="0 0 [\d.]+/, 'viewBox="0 0 1e999')).rejects.toThrow("svg.shape-svg has no viewBox of four finite numbers");
        await expect(replace(/padding: 5\.3+px/, "padding: 1e999px")).rejects.toThrow("a text box's padding '1e999px");
        await replace(/drop-shadow\(([\d.]+)px/, "drop-shadow(1e999px");
        expect(renderer.warnings()).toEqual([expect.stringMatching(/^slide 1: object 'Shape 0': shadow '1e999px .*' is not '<x>px <y>px <blur>px <color>'$/)]);
    });

    test("throws an invalid table cell, cell text, shape path or picture from render(), as read deep in the drawing (#1082)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument });
        const slide = pres.addSlide();

        slide.addTable([[{ text: "Cell" }]], { x: 1, y: 1, w: 2 });
        slide.addShape("rightArrow", { x: 4, y: 1, w: 2, h: 1, fill: { color: "4472C4" } });
        slide.addImage({ data: PNG, x: 1, y: 3, w: 1, h: 1 });
        const document = await pres.toHtml();
        const replace = (pattern: RegExp, value: string) => {
            expect(document.html).toMatch(pattern);

            return renderer.render({ ...document, html: document.html.replace(pattern, value) });
        };

        await renderer.render(document);
        await expect(replace(/colspan="1"/, 'colspan="x"')).rejects.toThrow("invalid PdfLapas HTML: a table cell's colspan 'x' is missing or not a whole number");
        await expect(replace(/(<td[^>]*>\s*<div[^>]*class="table-cell-text"[^>]*>[\s\S]*?)font-size: [\d.]+px;/, "$1")).rejects.toThrow("invalid PdfLapas HTML: a run's font-size is missing or not a number");
        await expect(replace(/(<path class="shape-face") d="[^"]*"/, "$1")).rejects.toThrow("invalid PdfLapas HTML: a shape <path> has no 'd'");
        await expect(replace(/src="data:image\/png/, 'src="https://example.com/image/png')).rejects.toThrow("invalid PdfLapas HTML: an image's src is not a data: URI");
    });

    test("refuses a shrink rule that never fits or takes more steps than toHtml() writes, and shrinks with its own (#448)", async () => {
        const renderer = await createPdfkitRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE, { renderer, createDocument });

        pres.addSlide().addText("Shrink ".repeat(400), { x: 1, y: 1, w: 2, h: 1, fontSize: 18, fit: "shrink" });
        const document = await pres.toHtml();

        expect(document.html).toContain('data-text-fit-scales="1 0.9, ');
        expect((await renderer.render(document)).byteLength).toBeGreaterThan(0);

        for (const [from, to] of [
            [/data-text-fit-scales="[^"]*"/, 'data-text-fit-scales="1.5 0.9"'],
            [
                /data-text-fit-scales="[^"]*"/,
                `data-text-fit-scales="${Array<string>(MAX_TEXT_FIT_STEPS + 1)
                    .fill("0.99 0.99")
                    .join(", ")}"`,
            ],
            [/data-text-fit-scales="[^"]*"/, 'data-text-fit-scales="0.9"'],
            [/data-text-fit-scales="[^"]*"/, 'data-text-fit-scales="0.9 0.9 0.9"'],
            [/data-text-fit-scales="[^"]*"/, ""],
            ['data-text-fit-tolerance="0.5"', 'data-text-fit-tolerance="-1"'],
        ] as const) {
            const start = performance.now();

            await expect(renderer.render({ ...document, html: document.html.replace(from, to) })).rejects.toThrow(
                `invalid PdfLapas HTML: a shrink box needs data-text-fit-scales, 1 to ${MAX_TEXT_FIT_STEPS} comma-separated pairs of a font and a spacing scale above 0 and at most 1`,
            );
            expect(performance.now() - start).toBeLessThan(500);
        }
    });

    test("runs a right-to-left paragraph's words from the right", async () => {
        const renderer = await createPdfkitRenderer({ fonts: liberationSans, onUnsupported: "warn" });
        const pdf = await render(renderer, pres => pres.addSlide().addText("שלום עולם", { x: 1, y: 1, w: 5, h: 1, fontFace: "Arial", align: "right", rtlMode: true }));

        expect(renderer.warnings()).toEqual([]);
        const [first, second] = texts(pageContents(pdf)[0] ?? "");

        // Drawn left to right: the second word first.
        expect(second?.x ?? 0).toBeGreaterThan(first?.x ?? 0);
        await render(renderer, pres => pres.addSlide().addText("PDF שלום\tא", { x: 1, y: 1, w: 5, h: 1, fontFace: "Arial", rtlMode: true }));
        expect(renderer.warnings()).toEqual([]);
    });

    describe("mixed directions (UAX #9, #648)", () => {
        const color = { rgb: [0, 0, 0], alpha: 1 } as const;
        const run = { text: "", face: { family: "Liberation Sans", fallbacks: [], bold: false, italic: false }, size: 24, color, letterSpacing: 0, kerning: true, shift: 0, softBreakBefore: false, synthesis: { boldStroke: 0, italicShear: 0 } };
        const paragraph = {
            runs: [run],
            align: "left",
            rtl: false,
            lineHeight: 28.8,
            baseline: 22,
            markBaseline: 22,
            breakBaseline: 22,
            spaceBefore: 0,
            spaceAfter: 0,
            tabSize: 96,
            tabStops: [],
            indent: 0,
            textIndent: 0,
            lineStartFaces: new Map(),
        } as const;
        const shaper = createShaper(facesOf(liberationSans));
        // The fragments of `text` laid out in 300 px, left to right.
        const lay = (text: string, options: { rtl?: boolean; align?: "left" | "right"; tabStops?: readonly { position: number; alignment: "left" }[] } = {}) =>
            layoutText(
                { paragraphs: [{ ...paragraph, ...options, runs: [{ ...run, text }] }], padding: [0, 0, 0, 0], anchor: "flex-start", wrap: true, fit: { kind: "none" }, mirrored: false, direction: "horizontal" },
                300,
                shaper,
                () => {},
            ).lines[0]?.fragments.toSorted((a, b) => a.x - b.x) ?? [];
        // The words drawn, left to right.
        const words = (fragments: readonly { text: string }[]) => {
            const drawn: string[] = [];

            for (const fragment of fragments) {
                if (fragment.text.trim()) {
                    drawn.push(fragment.text.trim());
                }
            }

            return drawn;
        };

        test("reverses the right-to-left words of a left-to-right paragraph, in place", () => {
            const fragments = lay("abc שלום עולם def");

            expect(words(fragments)).toEqual(["abc", "עולם", "שלום", "def"]);
            // Each fragment starts where the one left of it ends, the line as wide as before.
            for (const [index, fragment] of fragments.slice(1).entries()) {
                const left = fragments[index];

                expect(fragment.x).toBeCloseTo((left?.x ?? 0) + (left?.width ?? 0), 6);
            }

            expect(fragments[0]?.x).toBe(0);
        });

        test("keeps a left-to-right word's order in a right-to-left paragraph, and mirrors brackets and neutrals", () => {
            // "PDF ok" reads left to right, right of the Hebrew word that follows it.
            expect(words(lay("PDF ok שלום", { rtl: true, align: "right" }))).toEqual(["שלום", "PDF", "ok"]);
            // The brackets are mirrored, and fontkit shapes the Hebrew right to left; "?!" has no letter, so it is reversed here.
            expect(lay("(שלום)", { rtl: true, align: "right" }).map(fragment => fragment.text)).toEqual([")שלום("]);
            expect(lay("שלום ?!", { rtl: true, align: "right" }).map(fragment => fragment.text)).toEqual(["!?", "שלום "]);
        });

        test("measures a right-to-left paragraph's tab stops from the right", () => {
            const [after, before] = lay("א\tב", { rtl: true, align: "right", tabStops: [{ position: 96, alignment: "left" }] });

            // The text after the tab starts 96 px from the right edge of the 300 px text area, the first letter at the edge.
            expect((after?.x ?? 0) + (after?.width ?? 0)).toBeCloseTo(300 - 96, 6);
            expect((before?.x ?? 0) + (before?.width ?? 0)).toBeCloseTo(300, 6);
        });
    });

    test("synthesizes bold and italic where the face has neither, as the HTML says", async () => {
        const regularOnly = await loadSystemFonts({ match: /^LiberationSans-Regular\.ttf$/ });
        const renderer = await createPdfkitRenderer({ fonts: regularOnly });
        const pdf = await render(renderer, pres => pres.addSlide().addText("Bold", { x: 1, y: 1, w: 2, h: 1, fontFace: "Arial", fontSize: 18, bold: true, italic: true, margin: 0 }));
        const content = pageContents(pdf)[0] ?? "";

        // The LibreOffice target writes a 1/30 em stroke (24 px / 30) and a 0.3462535606 shear about the baseline.
        expect(content).toContain("0.8 w");
        expect(content).toContain("2 Tr");
        expect(content).toMatch(/1 0 -0\.34625\d* 1 [\d.]+ 0 cm/);
    });

    test("needs font bytes, and reads system fonts only under Node/Bun", async () => {
        await expect(createBrowserPdfkitRenderer({ fonts: [] })).rejects.toThrow("createPdfkitRenderer() requires at least one font");
        await expect(createBrowserPdfkitRenderer({ fonts: [new Uint8Array([1, 2, 3])] })).rejects.toThrow("Font #0 is not a TTF, OTF or TTC font file");
        // Internally a value, thrown only by the renderer's constructor (#1021).
        expect(parseFonts([new Uint8Array([1, 2, 3])])).toMatchObject({ kind: "invalid", message: "Font #0 is not a TTF, OTF or TTC font file" });
        expect(withEmbeddedFaces("p { color: red; }", [])).toMatchObject({ kind: "invalid", message: expect.stringContaining("not an @font-face rule of the profile's form") });
        expect(withEmbeddedFaces('@font-face { font-family: "X"; font-style: normal; font-weight: 400; src: url(data:font/ttf;base64,AQID); }', [])).toMatchObject({
            kind: "invalid",
            message: 'invalid PdfLapas HTML: the @font-face font of "X" cannot be drawn: Font #0 is not a TTF, OTF or TTC font file',
        });
        await expect(browserLoadSystemFonts()).rejects.toThrow("only available under Node/Bun");
        await expect(createBrowserPdfkitRenderer({ fonts: systemFonts, onUnsupported: "ignore" as never })).rejects.toThrow('onUnsupported must be "error" or "warn"');
    });

    test("loadSystemFonts reads every matching file with a g or y pattern (#1084)", async () => {
        const directory = await mkdtemp(join(tmpdir(), "pdfkit-fonts-"));

        try {
            for (const name of ["a.ttf", "b.ttf", "c.ttf", "d.ttf"]) {
                await writeFile(join(directory, name), new Uint8Array([1]));
            }

            // A g or y flag would make test() skip the name after each match.
            expect(await loadSystemFonts({ dirs: [directory], match: /\.ttf$/g })).toHaveLength(4);
            expect(await loadSystemFonts({ dirs: [directory], match: /[a-d]/y })).toHaveLength(4);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });

    test("refuses a font it could not draw from when the renderer is created, naming the file (#448)", async () => {
        const [font = new Uint8Array()] = await loadSystemFonts({ match: /^LiberationSans-Regular\.ttf$/ });
        // The font with one table's tag in the table directory (16-byte records from byte 12) renamed, so fontkit finds no such table.
        const without = (tag: string) => {
            const bytes = font.slice();
            const view = new DataView(bytes.buffer);
            const tables = view.getUint16(4);

            for (let record = 12; record < 12 + tables * 16; record += 16) {
                if (String.fromCharCode(...bytes.subarray(record, record + 4)) === tag) {
                    bytes[record] = "x".charCodeAt(0);
                }
            }

            return bytes;
        };

        expect(await createBrowserPdfkitRenderer({ fonts: [font] })).toBeDefined();
        await expect(createBrowserPdfkitRenderer({ fonts: [font, without("head")] })).rejects.toThrow("Font #1 has no 'head' table, which PDFKit needs to lay out and embed its glyphs");
        await expect(createBrowserPdfkitRenderer({ fonts: [without("loca")] })).rejects.toThrow("Font #0 has no 'loca' table");
        await expect(createBrowserPdfkitRenderer({ fonts: [without("name")] })).rejects.toThrow("Font #0 has no family name in its 'name' table");
    });

    test("breaks lines where Chromium does: after spaces, not inside a minus before a digit", () => {
        const split = (text: string) => {
            const cuts = [0, ...breakOpportunities(text), text.length];

            return cuts.slice(1).map((end, index) => text.slice(cuts[index], end));
        };

        expect(split("Hello world. Again")).toEqual(["Hello ", "world. ", "Again"]);
        expect(split("a - b x-1 AA-22")).toEqual(["a ", "- ", "b ", "x-", "1 ", "AA-", "22"]);
        expect(split("foo  bar")).toEqual(["foo  ", "bar"]);
    });
});
