import { afterAll, describe, expect, test } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { inflateSync } from "node:zlib";
import { join, resolve } from "node:path";
import { JSDOM } from "jsdom";
import { z } from "zod";
import type PptxGenJS from "pptxgenjs";
import { PuppeteerGen as HtmlPuppeteerGen, type HtmlPresentationDocument, type PresentationRenderer } from "../packages/pptxgenjs/src/html";
import { closeBrowser, withBrowser } from "../packages/puppeteer/src/browser";
import { PRINT_ZOOM, printHtml } from "../packages/puppeteer/src/printWorkarounds";
import { PuppeteerGen, PuppeteerGenLibreOffice, PuppeteerGenPowerPoint } from "../packages/pptxgenjs/src/node";
import { installedAdvances } from "./installedFonts";
import { CORE_SVG_SHAPES } from "../packages/pptxgenjs/src/normalize/shape";
import { PAGE_SIZES } from "../packages/pptxgenjs/src/pageLayouts";
import { completeProfileHtml, pptxHtmlDocument } from "../packages/pptxgenjs/src/render/completion";
import { loadSystemFonts as browserLoadSystemFonts, type MissingFontBinding, type TextPdfBinding, WasmRenderer, type WasmSource } from "../packages/wasm/src/browser";
import { createWasmRenderer, DOCUMENT_RESOURCE_LIMITS, type DocumentRenderOptions, loadSystemFonts, WasmWorkerPool } from "../packages/wasm/src/node";
import { Worker } from "node:worker_threads";
import type { InitInput, Renderer } from "../packages/wasm/src/pdf_wasm.js";
import { inchesToPoints, MAX_ELEMENT_DEPTH, MAX_TEXT_FIT_STEPS, pixelsToInches, pointsToPixels, pt, px, readDocumentDisplayList } from "@pdflapas/model";
import { HAND_WRITTEN_OBJECTS, handWrittenDocument } from "./handWrittenHtml";
import { pdfContentStreams } from "./pdfContentStreams";
import { boxFloorCases, boxFloorDeck } from "./boxFloorCases";
import { kernBreakCases, kernBreakDeck } from "./kernBreakCases";
import { wrapLimitCases, wrapLimitDeck } from "./wrapLimitCases";
import { EXTRA_CELL_ROW_TOPS_IN, extraCellTable } from "./extraCellTable";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { onPath } from "./onPath";
import { svg as coreSvg, toPdf as coreToPdf } from "../packages/pptxgenjs/src/core/node";
import * as esbuild from "esbuild";

// Type-level checks against the committed wasm-bindgen declarations: regenerating them with an
// incompatible binding fails `npm run typecheck`.
type Assert<T extends true> = T;
type _Binding = Assert<Renderer extends TextPdfBinding ? true : false>;
type _Source = Assert<WasmSource extends InitInput ? true : false>;
type _Renderer = Assert<WasmRenderer extends PresentationRenderer ? true : false>;

const PAGE = PAGE_SIZES.SCREEN_16X9.landscape;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const createDocument = () => new JSDOM("<!DOCTYPE html><html><head></head><body></body></html>").window.document;
const ascii = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

/** The deck's HTML with its first shape's shadow marked inset: hand-written HTML, since addShape rejects an inner shadow. */
async function innerShadowHtml(pres: PuppeteerGen): Promise<HtmlPresentationDocument> {
    const { html, pageSize } = await pres.toHtml();
    const inner = html.replace('<svg class="shape-svg"', '<svg class="shape-svg" data-shadow-inset=""');

    expect(inner).not.toBe(html);

    return { html: inner, pageSize };
}
const EMPTY = { html: "<html></html>", pageSize: PAGE };

afterAll(() => closeBrowser());

class FakeBinding implements TextPdfBinding {
    rendered: string[] = [];
    constructor(private readonly skipped: string[] = []) {}
    addFont(): number {
        return 1;
    }
    renderHtml(html: string): Uint8Array {
        this.rendered.push(html);

        return new TextEncoder().encode("%PDF-fake");
    }
    renderDocument(html: string, width: number, height: number): Uint8Array {
        this.rendered.push(`document ${width}x${height}: ${html}`);

        return new TextEncoder().encode("%PDF-fake");
    }
    setResources(): void {}
    addResource(): void {}
    documentResources(): string[] {
        return [];
    }
    warnings(): string[] {
        return this.skipped;
    }
    missingFonts(): MissingFontBinding[] {
        return [];
    }
    componentDisplayList(): string {
        return "";
    }
    measureText(): string {
        return '{"boxes":[]}';
    }
    documentDisplayList(html: string, width: number, height: number): string {
        this.rendered.push(`list ${width}x${height}: ${html}`);

        return "{}";
    }
    free(): void {}
}

describe("renderer contract", () => {
    test("toPdf, write and stream hand toHtml() to the WASM renderer", async () => {
        const binding = new FakeBinding();
        const pres = new HtmlPuppeteerGen(PAGE, { createDocument, renderer: new WasmRenderer(binding) });

        pres.addSlide().addText("Html", { x: 1, y: 1, w: 3, h: 1 });
        expect(ascii(await pres.toPdf())).toBe("%PDF-fake");
        expect(await pres.write({ outputType: "base64" })).toBe(btoa("%PDF-fake"));
        expect(ascii((await pres.stream()) as Uint8Array)).toBe("%PDF-fake");
        const { html } = await pres.toHtml();

        expect(binding.rendered).toEqual([html, html, html]);
    });

    test("resolves path and URL images to data URIs once per source before the renderer sees them", async () => {
        const documents: HtmlPresentationDocument[] = [];
        const renderer: PresentationRenderer = { render: async document => (documents.push(document), new TextEncoder().encode("%PDF-html")) };
        const requested: string[] = [];
        const resolveImage = async (source: string) => (requested.push(source), PNG);
        const pres = new HtmlPuppeteerGen(PAGE, { createDocument, renderer, resolveImage });

        pres.addSlide().addImage({ path: "logo.png", x: 1, y: 1, w: 1, h: 1 }).addImage({ path: "logo.png", x: 3, y: 1, w: 1, h: 1 });
        pres.addSlide().addImage({ path: "https://example.com/a.png", x: 1, y: 1, w: 1, h: 1 }).addImage({ data: PNG, x: 3, y: 1, w: 1, h: 1 });
        await pres.toPdf();
        expect(requested).toEqual(["logo.png", "https://example.com/a.png"]);
        expect(documents[0]?.html.match(/<img [^>]*src="([^"]*)"/g)?.map(img => img.includes(`src="${PNG}"`))).toEqual([true, true, true, true]);
        // getModel() itself keeps the sources the caller passed.
        expect(pres.getModel().slides[0]?.objects[0]).toMatchObject({ image: { source: "logo.png", sourceKind: "path" } });
    });

    test("a renderer without render() fails with an error that says what toPdf() calls", async () => {
        const renderer = { renderModel: async () => new Uint8Array() } as unknown as PresentationRenderer; // a model-only renderer from plain JS
        const pres = new HtmlPuppeteerGen(PAGE, { createDocument, renderer });

        await expect(pres.toPdf()).rejects.toThrow("toPdf() renderer must implement render(document: HtmlPresentationDocument)");
    });

    test("the Node entry renders writeFile() through the WASM renderer", async () => {
        const directory = await mkdtemp(join(tmpdir(), "wasm-file-"));

        try {
            const renderer = new WasmRenderer(new FakeBinding());
            const pres = new PuppeteerGen(PAGE, { renderer });

            pres.addSlide().addText("File", { x: 1, y: 1, w: 3, h: 1 });
            const fileName = join(directory, "deck.pdf");

            await pres.writeFile({ fileName });
            expect(await readFile(fileName, "utf8")).toBe("%PDF-fake");
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });
});

describe("WasmRenderer failure behavior", () => {
    test("throws and lists what the backend skipped by default", async () => {
        const binding = new FakeBinding(["object kind 'image' not rendered", "tab stops ignored"]);
        const error = await new WasmRenderer(binding).render(EMPTY).catch((e: Error) => e);

        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain("- object kind 'image' not rendered\n- tab stops ignored");
        expect((error as Error).message).toContain('onUnsupported: "warn"');
    });

    test('onUnsupported: "warn" returns the PDF and surfaces warnings()', async () => {
        const renderer = new WasmRenderer(new FakeBinding(["inner shadow not rendered"]), "warn");

        expect(ascii(await renderer.render(EMPTY))).toBe("%PDF-fake");
        expect(renderer.warnings()).toEqual(["inner shadow not rendered"]);
    });

    test("render() passes the HTML to the binding", async () => {
        const binding = new FakeBinding();

        await new WasmRenderer(binding).render(EMPTY);
        await new WasmRenderer(binding).render({ ...EMPTY, html: '<meta name="pdflapas-profile" content="2">' });
        // HTML that is not a profile document is paginated, at the page size when its @page rule sets none.
        expect(binding.rendered).toEqual([`document ${PAGE.width}x${PAGE.height}: ${EMPTY.html}`, '<meta name="pdflapas-profile" content="2">']);
    });

    test("createWasmRenderer requires fonts before loading the binary", async () => {
        await expect(createWasmRenderer({ fonts: [] })).rejects.toThrow("requires at least one font");
    });
});

describe("font loading", () => {
    test("loadSystemFonts reads matching files recursively and rejects empty results", async () => {
        const directory = await mkdtemp(join(tmpdir(), "wasm-fonts-"));

        try {
            await mkdir(join(directory, "nested"));
            await writeFile(join(directory, "nested/Carlito-Regular.ttf"), new Uint8Array([1, 2]));
            await writeFile(join(directory, "Unrelated.ttf"), new Uint8Array([3]));
            await writeFile(join(directory, "DejaVuSans.ttf"), new Uint8Array([4]));
            await writeFile(join(directory, "NotoColorEmoji.ttf"), new Uint8Array([5]));
            expect(await loadSystemFonts({ dirs: [directory] })).toEqual([new Uint8Array([4]), new Uint8Array([5]), new Uint8Array([1, 2])]);
            expect(await loadSystemFonts({ dirs: [directory], match: /^Unrelated\.ttf$/ })).toEqual([new Uint8Array([3])]);
            // #1017: a g or y flag would make test() skip the name after each match.
            expect(await loadSystemFonts({ dirs: [directory], match: /\.ttf$/g })).toHaveLength(4);
            await expect(loadSystemFonts({ dirs: [join(directory, "missing")] })).rejects.toThrow("No font files matching");
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });

    // #1017: a worker that exits before it is ready is not replaced, so the error must not say it was.
    test("a pool worker that never started rejects its render saying the pool shrank", async () => {
        const pool = new WasmWorkerPool(() => new Worker("setTimeout(() => process.exit(3), 200)", { eval: true }), 1, "ignore");

        await expect(pool.render({ html: "<p>x</p>", pageSize: PAGE })).rejects.toThrow("the worker failed to start and is not replaced; the pool now has 0 workers");
        await pool.close();
    });

    test("the browser entry's loadSystemFonts is an explicit error", async () => {
        await expect(browserLoadSystemFonts()).rejects.toThrow("only available under Node/Bun");
    });
});

test("the browser WASM entry bundles without puppeteer, jsdom or node:* modules", async () => {
    // node:* stays an import, as a browser bundler that leaves it to the page would, so the check below names it.
    const build = await esbuild.build({ entryPoints: [resolve(import.meta.dirname, "../packages/wasm/src/browser.ts")], bundle: true, platform: "browser", format: "esm", metafile: true, write: false, external: ["node:*"], logLevel: "silent" });

    expect(build.errors).toEqual([]);
    const forbidden = /(^|\/)node_modules\/(puppeteer(-core)?|@puppeteer\/[^/]+|jsdom)\/|^node:/;
    const inputs = build.metafile.inputs;

    expect(Object.keys(inputs).filter(path => forbidden.test(path))).toEqual([]);
    const forbiddenImports: string[] = [];

    for (const input of Object.values(inputs)) {
        for (const entry of input.imports) {
            if (forbidden.test(entry.path)) {
                forbiddenImports.push(entry.path);
            }
        }
    }

    expect(forbiddenImports).toEqual([]);
});

// These need the binary from `npm run build:wasm` and real fonts. CI downloads the binary from its
// "WASM build" job, so there a missing binary or font set fails instead of skipping.
const wasmBuilt = existsSync(resolve(import.meta.dirname, "../packages/wasm/src/pdf_wasm_bg.wasm"));
const systemFonts = wasmBuilt ? await loadSystemFonts().catch(() => []) : [];
const canRender = wasmBuilt && systemFonts.length > 0;

if (!canRender) {
    const reason = wasmBuilt ? "no system fonts found" : "packages/wasm/src/pdf_wasm_bg.wasm is not built (npm run build:wasm)";

    if (process.env.CI === "true") {
        throw new Error(`WASM render tests cannot run in CI: ${reason}`);
    }

    console.warn(`Skipping WASM render tests: ${reason}`);
}

describe.skipIf(!canRender)("WASM backend render", () => {
    test("renders text slides to a PDF with one page per slide", async () => {
        const pres = new PuppeteerGen(PAGE, { renderer: await createWasmRenderer({ fonts: systemFonts }) });

        pres.addSlide().addText("Hello", { x: 1, y: 1, w: 3, h: 1, fontFace: "Calibri", bold: true });
        // Arial -> Liberation Sans has a real italic; on a host without Carlito/DejaVu, Calibri italic
        // would land on Noto Sans CJK and need synthetic italic, which (correctly) throws.
        pres.addSlide().addText([{ text: "Rich " }, { text: "text", options: { italic: true, color: "FF0000" } }], { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial", fill: { color: "EEEEEE" } });
        pres.addSlide().addShape("roundRect", { x: 1, y: 1, w: 2, h: 1, fill: { color: "0088CC" }, rectRadius: 0.2 });
        const pdf = await pres.toPdf();
        const source = ascii(pdf);

        expect(source.startsWith("%PDF-")).toBe(true);
        expect(source.match(/\/Type\s*\/Page\b(?!s)/g)).toHaveLength(3);
    });

    test("paginates HTML that is not a profile document, links on every page it shows on", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const rows = Array.from({ length: 30 }, (_, row) => `<tr><td>Row ${row}</td></tr>`).join("");
        const html = `<!DOCTYPE html><html><head><title>Report</title><style>@page { size: 4in 3in; margin: 0.25in } body { margin: 0; font: 16px Arial } a { text-decoration: none } h1 { break-before: page }</style></head><body><a href="https://example.com/" style="display: block; height: 400px">Tall link</a><h1>Table</h1><table><thead><tr><th>Head</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
        const pdf = ascii(await renderer.render({ html, pageSize: PAGE }));
        const pages = pdf.match(/\/Type\s*\/Page\b(?!s)/g) ?? [];

        expect(pages.length).toBeGreaterThanOrEqual(4);
        expect(pdf).toMatch(/\/MediaBox\s*\[0 0 288 216\]/);
        // The 400 px link is cut by the first page break: an annotation on each of the first two pages.
        expect(pdf.match(/\/URI\s*\(https:\/\/example\.com\/\)/g)).toHaveLength(2);
        // A fixed box repeats on every page; a named page breaks and takes its own @page rule's size.
        const named = ascii(await renderer.render({ html: `<style>@page { size: 4in 3in } @page wide { size: 6in 3in }</style><div style="position: fixed; top: 0">Head</div><p>A</p><p style="page: wide">B</p>`, pageSize: PAGE }));

        expect(named.match(/\/Type\s*\/Page\b(?!s)/g)).toHaveLength(2);
        expect(named).toMatch(/\/MediaBox\s*\[0 0 432 216\]/);
        // Page selectors and margin boxes are drawn: a footer with the page number on a :first page with its own margins.
        const footer = `<style>@page { size: 4in 3in; margin: 0.25in; @bottom-center { content: "Page " counter(page) " of " counter(pages) } } @page :first { margin-top: 1in }</style><p>Lorem</p>`;

        expect(ascii(await renderer.render({ html: footer, pageSize: PAGE }))).toMatch(/\/MediaBox\s*\[0 0 288 216\]/);
    });

    test("loads a paginated document's URLs through loadResource, and only through it", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const tile = Buffer.from(PNG.slice(PNG.indexOf(",") + 1), "base64");
        const files: Record<string, string | Uint8Array> = {
            "https://example.test/site/css/main.css": "@import 'more.css'; .tile { width: 20px; height: 20px; background: url(../img/tile.png) }",
            "https://example.test/site/css/more.css": "h1 { break-before: page }",
            "https://example.test/site/img/tile.png": tile,
            "https://example.test/site/img/photo.png": tile,
        };
        const html = `<html><head><base href="site/"><link rel="stylesheet" href="css/main.css"></head><body><img src="img/photo.png"><div class="tile"></div><h1>Two</h1></body></html>`;
        const render = async (delay: (url: string) => number) => {
            const asked: string[] = [];
            const loadResource = async (url: string, kind: string) => {
                asked.push(`${kind} ${url}`);
                await new Promise(resolve => setTimeout(resolve, delay(url)));
                const file = files[url];

                return typeof file === "string" ? new TextEncoder().encode(file) : file;
            };
            const pdf = await renderer.render({ html, pageSize: PAGE }, { baseUrl: "https://example.test/", loadResource });

            return { asked, pdf };
        };
        // The same PDF whichever load finishes first.
        const fast = await render(() => 0);
        const slow = await render(url => (url.endsWith(".png") ? 20 : 0));

        expect(fast.asked).toEqual(["stylesheet https://example.test/site/css/main.css", "image https://example.test/site/img/photo.png", "stylesheet https://example.test/site/css/more.css", "image https://example.test/site/img/tile.png"]);
        expect(Buffer.from(slow.pdf).equals(Buffer.from(fast.pdf))).toBe(true);
        // The imported stylesheet's break-before split the document in two.
        expect(ascii(fast.pdf).match(/\/Type\s*\/Page\b(?!s)/g)).toHaveLength(2);
        // Without a loader nothing is loaded, as before.
        await expect(renderer.render({ html, pageSize: PAGE }, { baseUrl: "https://example.test/" })).rejects.toThrow("is not drawn by the WASM renderer");
        await expect(renderer.render({ html: `<img src="a.png">`, pageSize: PAGE })).rejects.toThrow("a document loads no file or URL");
    });

    // #1017: another render on the renderer resets its warnings while this one awaits its resources.
    test("overlapping paginated renders each report their own warnings", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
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

    test("lays a paginated document out into the display list PDFKit draws", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const html = `<!DOCTYPE html><html><head><title>Pages</title><style>@page { size: 4in 3in; margin: 0 } p { font: 16px Arial } #b { break-before: page }</style></head><body><p><a href="#b">A</a></p><p id="b"><a href="https://example.com/" title="Out">B</a></p></body></html>`;
        const read = readDocumentDisplayList(await renderer.documentDisplayList({ html, pageSize: PAGE }));

        if (read.kind !== "list") {
            throw new Error(read.reason);
        }

        expect(read.list.title).toBe("Pages");
        expect(read.list.pages.map(({ width, height }) => [width, height])).toEqual([
            [384, 288],
            [384, 288],
        ]);
        expect(read.list.pages[0]?.links[0]?.target).toMatchObject({ kind: "page", page: 1 });
        expect(read.list.pages[1]?.links.find(({ target }) => target.kind === "uri")).toMatchObject({ target: { kind: "uri", uri: "https://example.com/" }, tooltip: "Out" });
        await expect(renderer.documentDisplayList({ html: `<meta name="pdflapas-profile" content="1">`, pageSize: PAGE })).rejects.toThrow("documentDisplayList(): a PdfLapas profile document has no pages to lay out");
    });

    test("refuses resources the loader fails, and past DOCUMENT_RESOURCE_LIMITS", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const options = (loadResource: DocumentRenderOptions["loadResource"]) => ({ baseUrl: "https://example.test/", loadResource });
        const doc = (html: string) => ({ html, pageSize: PAGE });
        const failing = async () => {
            throw new Error("offline");
        };

        await expect(renderer.render(doc(`<img src="a.png">`), options(failing))).rejects.toThrow("loadResource failed for the image https://example.test/a.png: offline");
        await expect(
            renderer.render(
                doc(`<img src="a.png">`),
                options(async () => undefined),
            ),
        ).rejects.toThrow("loadResource returned nothing for the image https://example.test/a.png");
        // A loaded image passes the pixel limit a data URI does: this PNG header claims 10000 x 10000 pixels.
        const huge = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x27, 0x10, 0, 0, 0x27, 0x10, 8, 2, 0, 0, 0]);

        await expect(
            renderer.render(
                doc(`<img src="a.png">`),
                options(async () => huge),
            ),
        ).rejects.toThrow("over the limit of 67108864 pixels per image");
        // Each stylesheet imports the next: the rounds stop at the depth limit.
        const chain = async (url: string) => new TextEncoder().encode(`@import '${Number(url.match(/(\d+)\.css$/)?.[1]) + 1}.css';`);

        await expect(renderer.render(doc(`<link rel="stylesheet" href="0.css">`), options(chain))).rejects.toThrow(`more than ${DOCUMENT_RESOURCE_LIMITS.maxStylesheetDepth} levels deep`);
        const many = Array.from({ length: DOCUMENT_RESOURCE_LIMITS.maxResources + 1 }, (_, i) => `<img src="${i}.png">`).join("");

        await expect(
            renderer.render(
                doc(many),
                options(async () => huge),
            ),
        ).rejects.toThrow("more than 256 resources");
        const big = new Uint8Array(DOCUMENT_RESOURCE_LIMITS.maxResourceBytes + 1);

        await expect(
            renderer.render(
                doc(`<img src="a.png">`),
                options(async () => big),
            ),
        ).rejects.toThrow("over the limit of 52428800 (DOCUMENT_RESOURCE_LIMITS.maxResourceBytes)");
        const third = new Uint8Array(DOCUMENT_RESOURCE_LIMITS.maxTotalBytes / 3 + 1);

        await expect(
            renderer.render(
                doc(`<img src="a.png"><img src="b.png"><img src="c.png">`),
                options(async () => third),
            ),
        ).rejects.toThrow("(DOCUMENT_RESOURCE_LIMITS.maxTotalBytes)");
    });

    // PowerPoint draws only the cells inside the grid and keeps each row at its rowH (#286).
    test("keeps the rows of a table with cells beyond its grid at their rowH", async () => {
        const pres = new PuppeteerGen(PAGE, { renderer: await createWasmRenderer({ fonts: systemFonts }) });
        const { rows, options } = extraCellTable({ colW: [1, 1, 1] });

        pres.addSlide().addTable(rows, options);
        const pdf = Buffer.from(await pres.toPdf());
        // The page's content stream, the object its /Contents names.
        const contents = ascii(pdf).match(/\/Contents (\d+) 0 R/)?.[1];

        expect(contents).toBeDefined();
        const start = pdf.indexOf("stream\n", pdf.indexOf(`\n${contents} 0 obj`)) + "stream\n".length;
        const content = inflateSync(pdf.subarray(start, pdf.indexOf("endstream", start))).toString("latin1");
        // The horizontal grid lines, in CSS px from the slide top: each row's top, then the table's bottom.
        const lines: number[] = [];

        for (const [, from, to] of content.matchAll(/ ([\d.]+) m [\d.]+ ([\d.]+) l\n/g)) {
            if (from === to) {
                lines.push(pixelsToInches(px(Number(from))));
            }
        }

        expect(lines.slice(0, -1)).toEqual(EXTRA_CELL_ROW_TOPS_IN.map(inches => expect.closeTo(inches, 3)));
    });

    // A hand-written td without padding took the stylesheet's table margin in Chromium on top of the cell text's
    // padding: 32px rows against WASM's 22.4px (#291). Completion writes padding: 0px, so both lay out the same rows.
    test("gives a completed hand-written table the row heights Chromium gives it", async () => {
        const cell = (text: string) =>
            `<td style="border-top: 1px solid #000000; border-bottom: 1px solid #000000;"><div class="table-cell-text"><div class="text-content"><div class="text-paragraph"><span class="text-run">${text}</span></div></div></div></td>`;
        const table = `<div class="slide-element slide-table-container" data-object-name="Grid" style="left: 96px; top: 96px; width: 288px;">
          <table class="slide-table" style="width: 288px; table-layout: fixed; border-collapse: collapse;">
            <colgroup><col style="width: 144px;"><col style="width: 144px;"></colgroup>
            <tr>${cell("A")}${cell("B")}</tr><tr>${cell("C")}${cell("D")}</tr>
          </table></div>`;
        const html = completeProfileHtml(handWrittenDocument(table));
        const chromium = await withBrowser(async browser => {
            const page = await browser.newPage();

            try {
                // As the Puppeteer renderer prints it: zoomed, with the collapsed borders kept out of the row heights.
                await page.setContent(printHtml(html));

                return await page.evaluate(zoom => [...document.querySelectorAll("tr")].map(row => row.getBoundingClientRect().height / zoom), PRINT_ZOOM);
            } finally {
                await page.close();
            }
        });
        const pdf = Buffer.from(await (await createWasmRenderer({ fonts: systemFonts })).render({ html, pageSize: PAGE }));
        const contents = ascii(pdf).match(/\/Contents (\d+) 0 R/)?.[1];
        const start = pdf.indexOf("stream\n", pdf.indexOf(`\n${contents} 0 obj`)) + "stream\n".length;
        const content = inflateSync(pdf.subarray(start, pdf.indexOf("endstream", start))).toString("latin1");
        // The horizontal grid lines, in CSS px: each row's top, then the table's bottom.
        const lines: number[] = [];

        for (const [, from, to] of content.matchAll(/ ([\d.]+) m [\d.]+ ([\d.]+) l\n/g)) {
            if (from === to) {
                lines.push(Number(from));
            }
        }

        const wasm = lines.slice(1).map((y, i) => y - (lines[i] ?? 0));

        // The cell text's 4.8px margins around a 19.2px line; the stylesheet's td padding made Chromium's 38.4px.
        expect(chromium).toEqual([expect.closeTo(28.8, 1), expect.closeTo(28.8, 1)]);
        expect(wasm).toEqual(chromium.map(height => expect.closeTo(height, 1)));
    });

    // Arial 32px "mmmm mmmm" is 222.140625px from its advances. In a box exactly that wide, with or without
    // letter spacing or insets whose px carry float noise, Chromium keeps one line and WASM wrapped "mmmm" (#288).
    test("breaks a line as wide as its box where Chromium does", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const cases: [string, PptxGenJS.TextPropsOptions][] = [
            ["exact", { w: pixelsToInches(px(222.140625)), margin: 0 }],
            ["0.1in insets", { w: pixelsToInches(px(222.140625 + 19.2)), margin: 7.2 }],
            ["letter spacing", { w: pixelsToInches(px(222.140625 + 9 * 0.4)), margin: 0, charSpacing: 0.3 }],
            ["a hair narrower", { w: pixelsToInches(px(222.140625 - 0.04)), margin: 0 }],
        ];

        for (const [name, options] of cases) {
            const pres = new PuppeteerGen(PAGE, { renderer });

            pres.addSlide().addText("mmmm mmmm", { x: 1, y: 1, h: 1, fontFace: "Arial", fontSize: 24, ...options });
            const deck = await pres.toHtml();
            const chromium = await withBrowser(async browser => {
                const page = await browser.newPage();

                try {
                    await page.setContent(printHtml(deck.html));

                    // The run's lines: its client rects' distinct tops (a hanging space can take a rect of its own).
                    return await page.evaluate(() => new Set([...(document.querySelector(".text-run")?.getClientRects() ?? [])].map(rect => Math.round(rect.top))).size);
                } finally {
                    await page.close();
                }
            });
            const pdf = Buffer.from(await renderer.render(deck));
            const contents = ascii(pdf).match(/\/Contents (\d+) 0 R/)?.[1];
            const start = pdf.indexOf("stream\n", pdf.indexOf(`\n${contents} 0 obj`)) + "stream\n".length;
            const content = inflateSync(pdf.subarray(start, pdf.indexOf("endstream", start))).toString("latin1");

            // One text object per drawn line.
            expect({ name, lines: content.match(/\bBT\b/g)?.length }).toEqual({ name, lines: chromium });
        }
    });

    // The PowerPoint target lays each word out at its advances rounded to 0.125pt: a last line exactly as wide as its
    // box or 0.125pt narrower fits, 0.125pt wider wraps, as in PowerPoint and Chromium (tests/advanceGrid.test.ts).
    const arial = (bold: boolean) => installedAdvances("Arial", bold, false);

    test.skipIf(!arial(false) || !arial(true))("breaks the PowerPoint target's lines at the box's width by the rounded advances, as PowerPoint does", async () => {
        const cases = wrapLimitCases(bold => arial(bold) ?? { unitsPerEm: 1, advances: new Map() });
        const deck = await wrapLimitDeck(new PuppeteerGenPowerPoint(), cases).toHtml();
        const pdf = Buffer.from(await (await createWasmRenderer({ fonts: systemFonts })).render(deck));
        // A page's lines: the distinct baselines of its text objects, `1 0 0 -1 x y Tm`.
        const drawn = [...ascii(pdf).matchAll(/\/Contents (\d+) 0 R/g)].map(([, id]) => {
            const start = pdf.indexOf("stream\n", pdf.indexOf(`\n${id} 0 obj`)) + "stream\n".length;
            const content = inflateSync(pdf.subarray(start, pdf.indexOf("endstream", start))).toString("latin1");

            return new Set([...content.matchAll(/(-?[\d.]+) Tm/g)].map(([, y]) => y)).size;
        });

        expect(cases.map(({ fontSize, bold, lines, steps }, index) => ({ fontSize, bold, lines, steps, drawn: drawn[index] }))).toEqual(
            cases.map(({ fontSize, bold, lines, steps, expectedLines }) => ({ fontSize, bold, lines, steps, drawn: expectedLines })),
        );
    });

    // Measured against PowerPoint's PDF export of the same deck (tests/boxFloorCases.ts), the two 14pt "Dolor sit AVA"
    // boxes whose line ends 0.002pt past the floored width included (#341).
    test.skipIf(!arial(false))("keeps or wraps the last word of each box floor case as PowerPoint does", async () => {
        const pdftotext = onPath("pdftotext") ? "pdftotext" : null;

        if (!pdftotext) {
            return console.warn("pdftotext (poppler-utils) not installed: box floor cases not compared");
        }

        const cases = boxFloorCases(arial(false) ?? { unitsPerEm: 1, advances: new Map() });
        const deck = await boxFloorDeck(new PuppeteerGenPowerPoint(), cases).toHtml();
        const dir = await mkdtemp(join(tmpdir(), "box-floor-"));

        try {
            const file = join(dir, "deck.pdf");

            await writeFile(file, await (await createWasmRenderer({ fonts: systemFonts })).render(deck));
            const pages = spawnSync(pdftotext, ["-layout", file, "-"]).stdout.toString().split("\f");
            // Whether the first line drawn on each case's page ends with its text's last word.
            const kept = cases.map(({ text }, index) =>
                (pages[index] ?? "")
                    .split("\n")
                    .find(line => line.trim())
                    ?.trim()
                    .endsWith(text.split(" ").at(-1) ?? ""),
            );

            expect(cases.map(({ label }, index) => ({ label, fits: kept[index] }))).toEqual(cases.map(({ label, fits }) => ({ label, fits })));
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    // Measured against PowerPoint's PDF export of the same synthetic deck (tests/kernBreakCases.ts, #395): kerned lines
    // that start on or off the advance grid and end at their box, or 0.005pt past it, break where PowerPoint breaks them.
    const kernBreak = kernBreakCases({ Arial: installedAdvances("Arial"), Calibri: installedAdvances("Calibri") });

    test.skipIf(!kernBreak.length)("breaks kerned lines on and off the advance grid as PowerPoint does, in Chromium and in WASM", async () => {
        const pdftotext = onPath("pdftotext") ? "pdftotext" : null;

        if (!pdftotext) {
            return console.warn("pdftotext (poppler-utils) not installed: kerned breaks not compared");
        }

        const pres = kernBreakDeck(new PuppeteerGenPowerPoint(undefined, { renderer: "puppeteer" }), kernBreak);
        const dir = await mkdtemp(join(tmpdir(), "kern-break-"));

        try {
            // Each page's words per line: words grouped by their top and read left to right, as pdftotext's reading order
            // of a line's pieces varies between environments, then matched to the case's words.
            const lines = async (pdf: Uint8Array) => {
                const file = join(dir, "deck.pdf");

                await writeFile(file, pdf);
                const pages = spawnSync(pdftotext, ["-bbox", file, "-"]).stdout.toString().split("<page ").slice(1);
                const result: (number | string)[][] = [];

                for (const [index, page] of pages.entries()) {
                    const rows = new Map<number, { left: number; text: string }[]>();

                    for (const [, left, top, text] of page.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="[\d.]+" yMax="[\d.]+">([^<]*)<\/word>/g)) {
                        const row = Math.round(Number(top) / 2);

                        rows.set(row, [...(rows.get(row) ?? []), { left: Number(left), text: text ?? "" }]);
                    }

                    const words = kernBreak[index]?.text.split(" ") ?? [];
                    const counts: (number | string)[] = [];
                    let next = 0;

                    for (const [, row] of [...rows].sort(([a], [b]) => a - b)) {
                        let drawn = "";

                        for (const word of row.sort((a, b) => a.left - b.left)) {
                            drawn += word.text;
                        }

                        let taken = "";
                        let count = 0;

                        while (next + count < words.length && taken.length < drawn.length) {
                            taken += words[next + count];
                            count++;
                        }

                        counts.push(taken === drawn ? count : drawn);
                        next += count;
                    }

                    result.push(counts);
                }

                return result;
            };
            const expected = kernBreak.map(({ face, fontSize, widthPt, lines }) => ({ face, fontSize, widthPt, lines: [...lines] }));
            const renderer = await createWasmRenderer({ fonts: systemFonts });

            for (const drawn of [await lines(await pres.toPdf()), await lines(await renderer.render(await pres.toHtml()))]) {
                expect(kernBreak.map(({ face, fontSize, widthPt }, index) => ({ face, fontSize, widthPt, lines: drawn[index] }))).toEqual(expected);
            }
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    // #606, measured against PowerPoint's PDF export of a synthetic deck: a keycap is 2812/2048 em on the 0.125pt grid,
    // 33pt at 24pt, with its base centred in its ring. Both renderers draw the <svg class="keycap"> at the same places.
    test("draws a keycap as wide as PowerPoint does, its base centred in its ring, in Chromium and in WASM", async () => {
        const pdftotext = onPath("pdftotext") ? "pdftotext" : null;

        if (!pdftotext) {
            return console.warn("pdftotext (poppler-utils) not installed: keycaps not compared");
        }

        const pres = new PuppeteerGenPowerPoint(PAGE, { renderer: "puppeteer" });

        pres.addSlide().addText("x1\uFE0F\u20E3x x#\uFE0F\u20E3x", { x: 0.5, y: 0.5, w: 6, h: 1, fontFace: "Arial", fontSize: 24, margin: 0 });
        const dir = await mkdtemp(join(tmpdir(), "keycap-"));

        try {
            const words = async (pdf: Uint8Array) => {
                const file = join(dir, "deck.pdf");

                await writeFile(file, pdf);
                const bbox = spawnSync(pdftotext, ["-bbox", file, "-"]).stdout.toString();

                return [...bbox.matchAll(/<word xMin="([\d.]+)" yMin="[\d.]+" xMax="([\d.]+)" yMax="[\d.]+">([^<]*)<\/word>/g)].map(([, left, right, text]) => ({ text, left: Number(left), right: Number(right) }));
            };
            const renderer = await createWasmRenderer({ fonts: systemFonts });

            for (const drawn of [await words(await pres.toPdf()), await words(await renderer.render(await pres.toHtml()))]) {
                expect(drawn.map(word => word.text)).toEqual(["x", "1", "x", "x", "#", "x"]);
                const [first, one, second, third, hash] = drawn;
                // Arial's "x" is 0.5 em; the keycap 33pt; in pt from the page's left.
                const start = (first?.left ?? 0) + 12;

                expect((second?.left ?? 0) - start).toBeCloseTo(33, 1);
                // The base is centred on the ring, whose centre is 1406/2048 em (16.48pt) after the keycap's start.
                expect(((one?.left ?? 0) + (one?.right ?? 0)) / 2 - start).toBeCloseTo(16.48, 0);
                expect(((hash?.left ?? 0) + (hash?.right ?? 0)) / 2 - ((third?.left ?? 0) + 12)).toBeCloseTo(16.48, 0);
            }
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    // #741, measured against PowerPoint's PDF export of a synthetic deck: in a `vert` box PowerPoint steps "A", a keycap
    // and "B" at 18pt Arial 25.2, 37.2 and 61.94pt from the box's top: the keycap 24.72pt (2812/2048 em) along the line.
    // Stacked, the keycap takes a cell of its own, or with the face's glyph ink its emoji's and its square's boxes (#740).
    test("steps a keycap its advance down a vertical line and a cell down a stacked column, its base in its ring, in Chromium and in WASM", async () => {
        const pdftotext = onPath("pdftotext") ? "pdftotext" : null;

        if (!pdftotext) {
            return console.warn("pdftotext (poppler-utils) not installed: vertical keycaps not compared");
        }

        const pres = new PuppeteerGenPowerPoint(PAGE, { renderer: "puppeteer" });
        const box = { y: 0.5, w: 1, h: 4, fontFace: "Arial", fontSize: 18, margin: 0, valign: "top" } as const;

        pres.addSlide()
            .addText("1\uFE0F\u20E3A2\uFE0F\u20E3B", { ...box, x: 0.5, vert: "vert" })
            .addText("1\uFE0F\u20E3A2\uFE0F\u20E3B", { ...box, x: 3, vert: "wordArtVert" });
        const dir = await mkdtemp(join(tmpdir(), "vertical-keycap-"));

        try {
            const words = async (pdf: Uint8Array) => {
                const file = join(dir, "deck.pdf");

                await writeFile(file, pdf);
                const bbox = spawnSync(pdftotext, ["-bbox", file, "-"]).stdout.toString();

                return [...bbox.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)].map(([, left, top, right, bottom, text]) => ({
                    text,
                    left: Number(left),
                    top: Number(top),
                    right: Number(right),
                    bottom: Number(bottom),
                }));
            };
            const renderer = await createWasmRenderer({ fonts: systemFonts });
            const chromium = await words(await pres.toPdf());
            const wasm = await words(await renderer.render(await pres.toHtml()));

            for (const drawn of [chromium, wasm]) {
                const vertical: typeof drawn = [];
                const stacked: typeof drawn = [];

                for (const word of drawn) {
                    (word.left < 216 ? vertical : stacked).push(word);
                }

                // Down the line by position: pdftotext's reading order of one-glyph words in a column varies with the fonts installed.
                vertical.sort((above, below) => above.top - below.top);
                stacked.sort((above, below) => above.top - below.top);

                expect(vertical.map(word => word.text)).toEqual(["1", "A", "2", "B"]);
                expect(stacked.map(word => word.text)).toEqual(["1", "A", "2", "B"]);
                const [one, a, two, b] = vertical;
                const middle = (word?: { top: number; bottom: number }) => ((word?.top ?? 0) + (word?.bottom ?? 0)) / 2;

                // From the box's top (36pt): the keycap 24.75pt (on the 0.125pt grid), Arial's "A" 12pt, the next keycap,
                // each base centred on its ring, 1406/2048 em (12.36pt) along it.
                expect((a?.top ?? 0) - 36).toBeCloseTo(24.75, 0);
                expect((b?.top ?? 0) - (a?.top ?? 0)).toBeCloseTo(12 + 24.75, 0);
                expect(middle(one) - 36).toBeCloseTo(12.36, 0);
                expect(middle(two) - (a?.top ?? 0) - 12).toBeCloseTo(12.36, 0);
                // The bases lie on the line, across it where its letters lie.
                expect((one?.left ?? 0) > (a?.left ?? 0) && (one?.right ?? 0) < (a?.right ?? 0)).toBe(true);

                // Stacked: the first keycap in the box, each glyph after the one before, the bases centred in the column.
                const [first, ...rest] = stacked;

                expect(first?.top ?? 0).toBeGreaterThan(36);
                let previous = first;

                for (const word of rest) {
                    expect(word.top).toBeGreaterThan(previous?.bottom ?? 0);
                    expect((word.left + word.right) / 2).toBeCloseTo(((first?.left ?? 0) + (first?.right ?? 0)) / 2, -0.5);
                    previous = word;
                }
            }

            // Both renderers step the letters alike: along a vertical line from the glyph's origin (its box's top), down a
            // stacked column at the baseline (about its box's bottom). The bases' faces differ where Segoe UI is missing.
            // Keyed by box and letter, as pdftotext's reading order differs between the renderers' PDFs.
            const letters = (drawn: typeof chromium) => {
                const at = new Map<string, number>();

                for (const word of drawn) {
                    if (word.text === "A" || word.text === "B") {
                        at.set(`${word.left < 216 ? "vertical" : "stacked"} ${word.text}`, word.left < 216 ? word.top : word.bottom);
                    }
                }

                return at;
            };
            const chromiumLetters = letters(chromium);
            const wasmLetters = letters(wasm);

            expect([...wasmLetters.keys()].sort()).toEqual([...chromiumLetters.keys()].sort());
            for (const [key, at] of chromiumLetters) {
                expect(wasmLetters.get(key) ?? 0).toBeCloseTo(at, 0);
            }
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    // Chromium takes the fallback face for a character the run's face lacks from fontconfig, by the run's lang:
    // Noto Sans CJK SC for zh-CN, TC for zh-TW, KR for ko, JP for ja and any lang without a rule (#289). Liberation Sans,
    // Arial's alias, has the issue's modifier letters, so neither backend falls back for them. U+2011 is left out: see
    // the shortcut at family_stack (crates/pdf-core/src/text/font.rs).
    test("falls back to the CJK face Chromium picks for the run's lang", async () => {
        const pdffonts = onPath("pdffonts") ? "pdffonts" : null;

        if (!pdffonts) {
            return console.warn("pdffonts (poppler-utils) not installed: CJK fallback faces not compared");
        }

        const runs = [
            ["zh-CN", "简体中文的文本"],
            ["zh-TW", "繁體中文的文本"],
            ["ja", "日本語のテキスト"],
            ["ko", "한국어 텍스트"],
            ["en-US", "中文"],
            ["en-US", "lorem 1ᵉʳ dolor"],
        ] as const;
        const pdf = async (pres: PuppeteerGen) => {
            for (const [lang, text] of runs) {
                pres.addSlide().addText(text, { x: 1, y: 1, w: 6, h: 1, fontFace: "Arial", fontSize: 24, lang });
            }

            return pres.toPdf();
        };
        const dir = await mkdtemp(join(tmpdir(), "cjk-fallback-"));

        try {
            // The distinct faces pdffonts lists for each page, without the subset tag (Chromium embeds a face once per run)
            // or the CMap a Type 0 font name may end in (PDF 32000-1 9.7.6.1: krilla writes "-Identity-H").
            const faces = async (name: string, bytes: Uint8Array) => {
                const file = join(dir, `${name}.pdf`);

                await writeFile(file, bytes);

                return runs.map((_, page) => {
                    const listing = spawnSync(pdffonts, ["-f", String(page + 1), "-l", String(page + 1), file]).stdout.toString();

                    const names = new Set<string | undefined>();

                    for (const line of listing.split("\n").slice(2)) {
                        if (line) {
                            names.add(
                                line
                                    .split(/\s+/)[0]
                                    ?.replace(/^[A-Z]{6}\+/, "")
                                    .replace(/-Identity-H$/, ""),
                            );
                        }
                    }

                    return [...names].sort();
                });
            };
            const chromium = await faces("chromium", await pdf(new PuppeteerGen(PAGE, { renderer: "puppeteer" })));

            // Elsewhere fontconfig can pick faces loadSystemFonts does not load (Arch: Droid Sans Fallback, Arial); the
            // pinned visual image (tests/visual/Dockerfile) has Liberation, fonts-noto-cjk and its lang rules.
            if (chromium.flat().some(face => !/^(?:NotoSansCJK|LiberationSans)/.test(face ?? ""))) {
                return console.warn(`Chromium used ${JSON.stringify(chromium)}, not only Liberation Sans and Noto Sans CJK: fallback faces not compared`);
            }

            const cjk = ["NotoSansCJKsc-Regular", "NotoSansCJKtc-Regular", "NotoSansCJKjp-Regular", "NotoSansCJKkr-Regular", "NotoSansCJKjp-Regular"].map(face => [face]);

            expect(chromium.map(page => page.filter(face => face?.startsWith("NotoSansCJK")))).toEqual([...cjk, []]);
            expect(await faces("wasm", await pdf(new PuppeteerGen(PAGE, { renderer: await createWasmRenderer({ fonts: systemFonts }) })))).toEqual(chromium);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    test("follows the PowerPoint target's font-kerning: none, so the unkerned runs move", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const pdf = async (pres: PuppeteerGen) => {
            pres.addSlide().addText("AVATAR WAVY Tower Toy Yay", { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial", fontSize: 10 });

            return ascii(await pres.toPdf());
        };
        const powerPoint = await pdf(new PuppeteerGenPowerPoint(PAGE, { renderer }));

        expect(powerPoint).toBe(await pdf(new PuppeteerGenPowerPoint(PAGE, { renderer })));
        expect(powerPoint).not.toBe(await pdf(new PuppeteerGenLibreOffice(PAGE, { renderer })));
    });

    // A regular-only face: bold and italic are synthesized, LibreOffice's way from the run's data-synthetic-*, and on the
    // PowerPoint target with its own 0.0286 em stroke (#798) and 1/3 shear (#714), which it writes.
    test("strokes and shears a face without bold or italic as the target says", async () => {
        const renderer = await createWasmRenderer({ fonts: await loadSystemFonts({ match: /^LiberationSans-Regular\.ttf$/ }) });
        const content = async (pres: PuppeteerGen, options: PptxGenJS.TextPropsOptions) => {
            pres.addSlide().addText("Synthetic", { x: 1, y: 1, w: 6, h: 1, fontFace: "Liberation Sans", fontSize: 36, ...options });
            const pdf = Buffer.from(await pres.toPdf());
            const contents = ascii(pdf).match(/\/Contents (\d+) 0 R/)?.[1];
            const start = pdf.indexOf("stream\n", pdf.indexOf(`\n${contents} 0 obj`)) + "stream\n".length;

            return inflateSync(pdf.subarray(start, pdf.indexOf("endstream", start))).toString("latin1");
        };
        const stroke = async (pres: PuppeteerGen) => Number((await content(pres, { bold: true })).match(/ ([\d.]+) w\n/)?.[1]);
        // The page's y flip and the shear in one matrix: shear = -c / a.
        const shear = async (pres: PuppeteerGen) => {
            const [, a, c] = (await content(pres, { italic: true })).match(/q ([\d.]+) 0 (-[\d.]+) -[\d.]+ [\d.]+ [\d.]+ cm\b/) ?? [];

            return -Number(c) / Number(a);
        };

        // 36pt is 48px: LibreOffice's stroke 48/30, PowerPoint's 48 x 0.0286.
        expect(await stroke(new PuppeteerGenLibreOffice(PAGE, { renderer }))).toBeCloseTo(48 / 30, 5);
        expect(await stroke(new PuppeteerGenPowerPoint(PAGE, { renderer }))).toBeCloseTo(48 * 0.0286, 5);
        expect(await shear(new PuppeteerGenLibreOffice(PAGE, { renderer }))).toBeCloseTo(0.3462535606, 5);
        expect(await shear(new PuppeteerGenPowerPoint(PAGE, { renderer }))).toBeCloseTo(1 / 3, 5);
    });

    // An empty run's U+200B only holds its line. Printed as a glyph, PDF text extraction reads it as a word and joins
    // the cells beside it into one line; PowerPoint's PDF has no text for an empty cell.
    test("prints no text for an empty table cell or paragraph, in Chromium and in WASM", async () => {
        // On the layout's advances inside a word, so Chromium draws each word as one text object.
        const pres = new PuppeteerGenPowerPoint(PAGE, { glyphPositions: "layout", renderer: "puppeteer" });

        pres.addSlide()
            .addTable(
                [
                    [{ text: "" }, { text: "Lorem" }],
                    [{ text: "" }, { text: "" }],
                ],
                { x: 0.5, y: 0.5, w: 4, fontFace: "Arial", fontSize: 10 },
            )
            .addText([{ text: "", options: { breakLine: true } }, { text: "Ipsum" }], { x: 5, y: 0.5, w: 3, h: 1, fontFace: "Arial" });
        const textObjects = (contents: string[]) => contents.join("\n").match(/\bBT\b/g)?.length;

        // One text object for each word: "Lorem" and "Ipsum".
        expect(textObjects(pdfContentStreams(await pres.toPdf()))).toBe(2);
        expect(textObjects(pdfContentStreams(await (await createWasmRenderer({ fonts: systemFonts })).render(await pres.toHtml())))).toBe(2);
    });

    // #836: measured against PowerPoint's PDF export of synthetic decks, a line's run is one text object (its words and
    // spaces, which the PowerPoint target lays out as glyph runs of their own), and a change of paint starts another.
    test("draws a line's run as one text object, a new one where the paint changes", async () => {
        const pres = new PuppeteerGenPowerPoint(PAGE);

        pres.addSlide().addText([{ text: "Lorem ipsum dolor sit " }, { text: "amet", options: { color: "FF0000" } }], { x: 0.5, y: 0.5, w: 6, h: 1, fontFace: "Arial", fontSize: 12 });
        const content = pdfContentStreams(await (await createWasmRenderer({ fonts: systemFonts })).render(await pres.toHtml())).join("\n");

        expect(content.match(/\bBT\b/g)?.length).toBe(2);
    });

    // 20pt is 26.666666px in Tf, a hair under its size: a run that starts on a whole px (every third full-width
    // glyph) gets its own Tm, which puts it there exactly, rather than at the sum of the advances before it.
    test("starts a new text object where a run starts on a whole px", async () => {
        const pres = new PuppeteerGen(PAGE);

        pres.addSlide().addText("日本語の文章を狭い箱で折り返す。", { x: 3, y: 2.4, w: 2.2, h: 2.8, fontFace: "Arial", fontSize: 20, margin: 6 });
        const fonts = await loadSystemFonts({ match: /^(LiberationSans-Regular\.ttf|NotoSansCJK-Regular\.ttc)$/ });
        const content = pdfContentStreams(await (await createWasmRenderer({ fonts })).render(await pres.toHtml())).join("\n");
        const starts = [...content.matchAll(/\bBT 0 Tr\/f\d+ [\d.]+ Tf 1 0 0 -1 ([\d.]+) /g)].map(([, x]) => x);

        expect(starts.slice(0, 4)).toEqual(["0", "80", "160", "0"]);
    });

    // #298: PowerPoint keeps the line where a lowered run sticks out of it, LibreOffice grows it. Middle-anchored 20pt
    // Arial "Hxg" then "Hxg" at baseline -1000 (10pt down, drawn at the target's escapement size), beside a plain box.
    test("puts the base line of a line with a lowered run where the target does, in Chromium and in WASM", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const pageTopPt = inchesToPoints(PAGE.height);

        for (const [pres, growth] of [
            // On the layout's advances inside a word, so Chromium draws each run as one text object.
            [new PuppeteerGenPowerPoint(PAGE, { glyphPositions: "layout", renderer: "puppeteer" }), 0],
            // LibreOffice: the 11.6pt run reaches 0.2 x 11.6 + 10pt below its line's baseline, 8.32pt past the 20pt
            // line's 4pt; the middle-anchored line moves up by half of that.
            [new PuppeteerGenLibreOffice(PAGE, { renderer: "puppeteer" }), pointsToPixels(pt((0.2 * 11.6 + 10 - 4) / 2))],
        ] as const) {
            // Each text object's baseline in CSS px from the page top, in drawing order, from both renderers' PDFs.
            const options = { y: 0.4, w: 4, h: 2.2, fontFace: "Arial", fontSize: 20, valign: "middle" } as const;

            pres.addSlide()
                .addText([{ text: "Hxg" }, { text: "Hxg" }], { ...options, x: 0.5 })
                .addText([{ text: "Hxg" }, { text: "Hxg", options: { baseline: -1000 } }], { ...options, x: 5 });
            // The presentation's own renderer is Puppeteer's.
            const chromiumContents = pdfContentStreams(await pres.toPdf());
            // Chromium draws in 1/PRINT_ZOOM CSS px from the page top; WASM in CSS px from a `cm` origin in pt from the bottom.
            const chromium = chromiumContents.flatMap(content => [...content.matchAll(/\n1 0 0 -1 [\d.]+ ([\d.]+) Tm\n/g)].map(([, y]) => Number(y) / PRINT_ZOOM));
            const wasm = pdfContentStreams(await renderer.render(await pres.toHtml())).flatMap(content =>
                [...content.matchAll(/ -0\.75 [\d.]+ ([\d.]+) cm[^\n]*\nBT [^\n]*? 1 0 0 -1 [\d.]+ ([\d.]+) Tm/g)].map(([, origin, y]) => pointsToPixels(pt(pageTopPt - Number(origin))) + Number(y)),
            );

            // Plain box, then the box with the lowered run: each draws its two runs.
            expect(chromium).toHaveLength(4);
            expect(wasm).toHaveLength(4);
            const [plain = 0, , escaped = 0] = chromium;

            expect(plain - escaped).toBeCloseTo(growth, 1);
            // WASM draws what Chromium does: within Chromium's 1/8 px text grid.
            for (const [index, y] of wasm.entries()) {
                expect(Math.abs(y - (chromium[index] ?? 0))).toBeLessThan(1 / PRINT_ZOOM + 0.05);
            }
        }
    });

    // #761, #769: measured against PowerPoint's PDF export of synthetic decks, a 12pt run before a 28pt one in one stacked
    // column, or after it, is underlined in the 28pt run's band (2.04pt thick), not its own (0.84pt): the band of the
    // run with the column's widest character, here the 28pt "m".
    test("underlines every run of a stacked column in the band of the run with its widest character", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGenPowerPoint(PAGE);

        // "Lo" at 12pt, then "rem" at 28pt in the same column and "ipsum" in the next.
        pres.addSlide().addText(
            [
                { text: "Lo", options: { fontSize: 12, underline: { style: "sng" } } },
                { text: "rem ipsum", options: { fontSize: 28, underline: { style: "sng" } } },
            ],
            { x: 1, y: 0.3, w: 2, h: 4, fontFace: "Arial", vert: "wordArtVert", valign: "top" },
        );
        const content = pdfContentStreams(await renderer.render(await pres.toHtml())).join("\n");
        // Each band in its column's frame turned a quarter (`0 -0.75 -0.75 0 x y cm`): its column's x and its top and bottom
        // across the column.
        const bands: string[] = [];

        for (const [, x, top, bottom] of content.matchAll(/q 0 -0\.75 -0\.75 0 ([\d.]+) [\d.]+ cm 0 0 0 rg -?[\d.]+ (-?[\d.]+) m -?[\d.]+ \2 l -?[\d.]+ (-?[\d.]+) l/g)) {
            bands.push(`${x} ${top} ${bottom}`);
        }

        expect(bands).toHaveLength(3);
        const [lo, rem, ipsum] = bands.map(band => band.split(" "));

        // "Lo" and "rem" in one band of one column; "ipsum" in the 28pt band of the next.
        expect(lo).toEqual(rem ?? []);
        expect(ipsum?.slice(1)).toEqual(rem?.slice(1) ?? []);
        expect(ipsum?.[0]).not.toBe(rem?.[0]);
    });

    // #819: measured against PowerPoint's PDF export of synthetic decks, PowerPoint's highlight is a band 1.222 em tall over Latin text
    // whose top is 0.957 em above the baseline, under the glyphs; LibreOffice's fills the face's line box.
    test("draws a highlight in the target's band before the glyphs", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        // The yellow fill's top and bottom, and the baseline the text is drawn on, in the box's px frame.
        const highlight = async (pres: PuppeteerGen) => {
            pres.addSlide().addText("Lorem", { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial", fontSize: 24, highlight: "FFFF00", valign: "top" });
            const content = pdfContentStreams(await renderer.render(await pres.toHtml())).join("\n");
            const fill = content.match(/ 1 1 0 rg -?[\d.]+ (-?[\d.]+) m [^\n]* -?[\d.]+ (-?[\d.]+) l\n/);
            const baseline = content.match(/1 0 0 -1 [\d.]+ (-?[\d.]+) Tm/);

            expect(fill?.index ?? Infinity).toBeLessThan(content.indexOf("BT"));

            return { top: Number(fill?.[1]), bottom: Number(fill?.[2]), baseline: Number(baseline?.[1]) };
        };
        const powerPoint = await highlight(new PuppeteerGenPowerPoint(PAGE));
        const size = pointsToPixels(pt(24));

        expect(powerPoint.baseline - powerPoint.top).toBeCloseTo(0.957 * size, 3);
        expect(powerPoint.bottom - powerPoint.top).toBeCloseTo(1.222 * size, 3);
        const libreOffice = await highlight(new PuppeteerGenLibreOffice(PAGE));

        // Arial's line box: its hhea ascent and descent, 0.905 em and 0.212 em.
        expect(libreOffice.bottom - libreOffice.top).toBeCloseTo(1.117 * size, 1);
    });

    // #769: "Lore" at 28pt then "m" at 20pt in one stacked column: one underline in the 20pt run's band (1.44pt in
    // PowerPoint's PDF export of synthetic decks), whose "m" is the column's widest character.
    test("underlines a stacked column in its widest character's run's band, not its largest run's", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGenPowerPoint(PAGE);

        pres.addSlide().addText(
            [
                { text: "Lore", options: { fontSize: 28, underline: { style: "sng" } } },
                { text: "m", options: { fontSize: 20, underline: { style: "sng" } } },
            ],
            { x: 1, y: 0.3, w: 2, h: 4, fontFace: "Arial", vert: "wordArtVert", valign: "top" },
        );
        const document = await pres.toHtml();
        const thicknesses: number[] = [];

        for (const [, size, thickness] of document.html.matchAll(/font-size: ([\d.]+)px;[^"]*?text-decoration-thickness: ([\d.]+)em;/g)) {
            thicknesses.push(Number(size) * Number(thickness));
        }

        const content = pdfContentStreams(await renderer.render(document)).join("\n");
        // Each band's top and bottom across its column, in its column's frame turned a quarter.
        const bands: number[] = [];

        for (const [, top, bottom] of content.matchAll(/q 0 -0\.75 -0\.75 0 [\d.]+ [\d.]+ cm 0 0 0 rg -?[\d.]+ (-?[\d.]+) m -?[\d.]+ \1 l -?[\d.]+ (-?[\d.]+) l/g)) {
            bands.push(Math.abs(Number(bottom) - Number(top)));
        }

        expect(thicknesses).toHaveLength(2);
        expect(bands).toHaveLength(2);

        // On the PowerPoint target's 1/600 in grid (0.16px), as its line pieces are drawn (#794).
        for (const band of bands) {
            expect(band).toBeCloseTo(Math.round((thicknesses[1] ?? 0) / 0.16) * 0.16, 3);
        }
    });

    // #797: each line on the lowest win baseline of its own underlined runs, as the print step draws it.
    test("underlines each eaVert line on the lowest baseline of its own underlined runs", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        // Each face's metrics stated, the machine's fonts not read, so the HTML is the same wherever it runs: the East
        // Asian run's win baseline lies left of the Latin runs' (synthetic 1950/550 of 2048 against 220/36 of 256).
        const fontMetrics = {
            Calibri: { unitsPerEm: 2048, winAscent: 1950, winDescent: 550, underline: { position: -113, thickness: 134 } },
            "MS Gothic": { unitsPerEm: 256, winAscent: 220, winDescent: 36, underline: { position: -24, thickness: 13 } },
        };
        const presentation = new PuppeteerGenPowerPoint(undefined, { fontMetrics, resolveFontMetrics: null, resolveGlyphAdvances: null });
        const box = { x: 1, y: 0.3, w: 5, h: 3, fontFace: "Calibri", fontSize: 40, vert: "eaVert", valign: "top", margin: 0 } as const;
        const latin = " Lorem ipsum dolor sit amet consectetur";

        // The same wrapped paragraph, its East Asian characters underlined on the first slide only.
        presentation.addSlide().addText(
            [
                { text: "中文", options: { fontFace: "MS Gothic", underline: { style: "sng" } } },
                { text: latin, options: { underline: { style: "sng" } } },
            ],
            { ...box },
        );
        presentation.addSlide().addText(
            [
                { text: "中文", options: { fontFace: "MS Gothic" } },
                { text: latin, options: { underline: { style: "sng" } } },
            ],
            { ...box },
        );
        const streams = pdfContentStreams(await renderer.render(await presentation.toHtml()));
        // Each page's underlines that start their line, by where they start and end: the wrapped lines of Latin alone.
        const pages: string[][] = [];

        for (const content of streams) {
            const lines = [...content.matchAll(/\s0 (-?[\d.]+) m\s+(-?[\d.]+) \1 l\s/g)].map(([, across = "", end = ""]) => `${across} ${end}`);

            if (lines.length) {
                pages.push(lines);
            }
        }

        const [first, second] = pages;

        expect(second?.length).toBeGreaterThanOrEqual(2);

        for (const line of second ?? []) {
            expect(first).toContain(line);
        }
    });

    test("takes a line's double underline shape from its first character, East Asian or not (#794)", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        // Arial's metrics and post band stated, and its advances Liberation Sans's (no Han, so East Asian text falls back
        // to another face's run), so the HTML does not depend on which fonts the machine has.
        const fontMetrics = { Arial: { unitsPerEm: 2048, winAscent: 1854, winDescent: 434, underline: { position: -217, thickness: 150 } } };
        const advances = installedAdvances("Liberation Sans");

        if (!advances) {
            throw new Error("Liberation Sans is not installed");
        }

        const presentation = new PuppeteerGenPowerPoint(undefined, {
            fontMetrics,
            resolveFontMetrics: null,
            resolveGlyphAdvances: face => (face === "Arial" ? { kind: "advances", advances } : { kind: "unknown" }),
        });
        const box = { x: 1, y: 1, w: 2.6, h: 3, fontFace: "Arial", fontSize: 24, margin: 0, valign: "top" } as const;

        // A Latin run then an East Asian one, the other way round, and one run whose wrapped lines start East Asian.
        presentation.addSlide().addText(
            [
                { text: "Lorem ", options: { underline: { style: "dbl" } } },
                { text: "中文", options: { underline: { style: "dbl" } } },
            ],
            { ...box },
        );
        presentation.addSlide().addText(
            [
                { text: "中文 ", options: { underline: { style: "dbl" } } },
                { text: "Lorem", options: { underline: { style: "dbl" } } },
            ],
            { ...box },
        );
        presentation.addSlide().addText([{ text: "Lorem ipsum 中文中文中文中文中文中文中文中文中文中文", options: { underline: { style: "dbl" } } }], { ...box });
        const streams = pdfContentStreams(await renderer.render(await presentation.toHtml()));
        const heights: number[][] = [];

        for (const content of streams) {
            const found: number[] = [];

            for (const match of content.matchAll(/(-?[\d.]+) (-?[\d.]+) m (-?[\d.]+) \2 l \3 (-?[\d.]+) l (-?[\d.]+) \4 l\n/g)) {
                found.push(Number((Number(match[4]) - Number(match[2])).toFixed(2)));
            }

            if (found.length) {
                heights.push(found);
            }
        }

        // Its pieces among the box's other fills: the page's background is far taller.
        for (const [index, page] of heights.entries()) {
            heights[index] = page.filter(height => height < 3);
        }

        // 24pt Arial's pieces in px: 0.96pt on a line starting with Latin, 0.84pt on one starting with East Asian text.
        const [latin, eastAsian] = [1.28, 1.12];

        expect(heights).toHaveLength(3);
        expect(heights[0]?.every(height => height === latin)).toBe(true);
        expect(heights[1]?.every(height => height === eastAsian)).toBe(true);
        expect(heights[2]?.filter(height => height === latin)).toHaveLength(2);
        expect(heights[2]?.filter(height => height === eastAsian).length).toBeGreaterThanOrEqual(2);
        expect(heights[2]?.every(height => height === latin || height === eastAsian)).toBe(true);
    });

    // As PowerPoint's PDF export of synthetic decks draws it: each band edge a whole number of 1/600 in steps from the
    // text block's top, through insets and anchoring, horizontal and eaVert (target/powerpoint.ts).
    test("floors a line-band underline's top to the grid from the text block's top (#794)", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const presentation = new PuppeteerGenPowerPoint();

        // Off the grid: the box's top 0.0137 in, its inset 5.3pt.
        presentation.addSlide().addText("Lorem ipsum", { x: 1, y: 1.0137, w: 3, h: 1, fontFace: "Arial", fontSize: 24, margin: 5.3, valign: "top", underline: { style: "sng" } });
        const tops: number[] = [];
        const document = await presentation.toHtml();
        // The stretch's move, which the bars leave (data-decoration-shift, #942): they start at the unstretched text's start.
        const [, x = "", y = ""] = /data-decoration-shift="(\S+)px (\S+)px"/.exec(document.html) ?? [];

        // The pieces are drawn in the stretched text area's frame, its top-left at the origin, in CSS px.
        for (const content of pdfContentStreams(await renderer.render(document))) {
            for (const match of content.matchAll(/ (-?[\d.]+) (-?[\d.]+) m ([\d.]+) \2 l /g)) {
                if (Math.abs(Number(match[1]) - Number(x)) < 1e-3) {
                    tops.push(Number(match[2]) - Number(y));
                }
            }
        }

        const grid = 0.16;

        expect(Number(y)).toBeLessThan(0);
        expect(tops).toHaveLength(1);
        expect(Math.abs((tops[0] ?? 0) / grid - Math.round((tops[0] ?? 0) / grid))).toBeLessThan(1e-3);
    });

    test("throws on unsupported objects by default and lists them", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE);

        pres.addSlide()
            .addText("Text", { x: 1, y: 1, w: 3, h: 1 })
            .addShape("ellipse", { x: 4, y: 1, w: 1, h: 1, shadow: { type: "outer", blur: 3, offset: 3, angle: 45 } });
        await expect(renderer.render(await innerShadowHtml(pres))).rejects.toThrow(/inner shadow not rendered/);
    });

    test("lays out component HTML and CSS, its text extractable, and names the slide, object and element it does not draw", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const drawn = new PuppeteerGen(PAGE, { renderer });

        drawn.registerComponent("test/bar", 1, { schema: z.object({}), render: () => '<div style="width:50%;height:100%;background:#4472C4"></div>' });
        drawn.registerComponent("test/badge", 1, { schema: z.object({}), render: () => '<style>.pill{display:inline-block;padding:4px 8px;border-radius:9px;background:#EEF2FF}</style><div class="pill"><b>Badge</b> 42</div>' });
        drawn.addSlide().addComponent({ type: "test/bar", version: 1, props: {} }, { x: 1, y: 2, w: 2, h: 1 }).addComponent({ type: "test/badge", version: 1, props: {} }, { x: 4, y: 2, w: 2, h: 1 });
        const pdf = await drawn.toPdf();

        expect(ascii(pdf).startsWith("%PDF-")).toBe(true);
        expect(renderer.warnings()).toEqual([]);
        const pdftotext = onPath("pdftotext") ? "pdftotext" : null;

        if (pdftotext) {
            const dir = await mkdtemp(join(tmpdir(), "component-"));

            try {
                await writeFile(join(dir, "deck.pdf"), pdf);
                expect(
                    spawnSync(pdftotext, [join(dir, "deck.pdf"), "-"])
                        .stdout.toString()
                        .trim(),
                ).toBe("Badge 42");
            } finally {
                await rm(dir, { recursive: true, force: true });
            }
        }

        // Not skipped even with onUnsupported: "warn": nothing in a component is dropped.
        const unsupported = new PuppeteerGen(PAGE, { renderer });

        unsupported.registerComponent("test/filter", 1, { schema: z.object({}), render: () => '<div style="filter: blur(2px)">Badge</div>' });
        unsupported.addSlide().addComponent({ type: "test/filter", version: 1, props: {} }, { x: 1, y: 2, w: 2, h: 1, objectName: "Badge" });
        await expect(unsupported.toPdf()).rejects.toThrow("invalid PdfLapas HTML: slide 1: object 'Badge': component 'test/filter' v1: CSS property 'filter' on <div> is not drawn by the WASM renderer: render this component with Puppeteer");
        // A font or stylesheet the component would fetch is not loaded: an error too, never a silent fallback.
        const fetching = new PuppeteerGen(PAGE, { renderer });

        fetching.registerComponent("test/font", 1, { schema: z.object({}), render: () => '<style>@font-face{font-family:Lorem;src:url(lorem.woff2)}</style><p style="font-family:Lorem">Badge</p>' });
        fetching.addSlide().addComponent({ type: "test/font", version: 1, props: {} }, { x: 1, y: 2, w: 2, h: 1, objectName: "Badge" });
        await expect(fetching.toPdf()).rejects.toThrow("invalid PdfLapas HTML: slide 1: object 'Badge': component 'test/font' v1: CSS '@font-face' in a <style> is not loaded by the WASM renderer: render this component with Puppeteer");
    });

    test("draws every chart type and chart extensions as SVG, with nothing skipped", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE, { renderer });
        const series = [
            { name: "North", labels: ["Q1", "Q2", "Q3"], values: [3, 5, 4] },
            { name: "South", labels: ["Q1", "Q2", "Q3"], values: [5, 2, 6] },
        ];
        const xy = [
            { name: "X", values: [1, 2, 3] },
            { name: "Y", values: [3, 5, 4], sizes: [1, 4, 2] },
        ];
        const box = { x: 1, y: 1, w: 5, h: 3.5, showLegend: true, showTitle: true, title: "Sales <&>" };

        for (const type of ["bar", "line", "area", "radar", "bar3D"] as const) {
            pres.addSlide().addChart(type, series, box);
        }

        for (const type of ["pie", "doughnut"] as const) {
            pres.addSlide().addChart(type, series.slice(0, 1), box);
        }

        for (const type of ["scatter", "bubble"] as const) {
            pres.addSlide().addChart(type, xy, box);
        }

        pres.addSlide().addChart("bar3D", series, { ...box, bar3DShape: "cylinder", chartColorsOpacity: 50 });
        pres.addSlide()
            .addChartEx({ renderer: "echarts", option: { series: [{ type: "pie", data: [1, 2, 3] }] } }, { x: 1, y: 1, w: 3, h: 3 })
            .addChartEx({ renderer: "svg", svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="5" fill="#C00000"/></svg>' }, { x: 5, y: 1, w: 3, h: 3 });
        const source = ascii(await pres.toPdf());

        expect(renderer.warnings()).toEqual([]);
        expect(source.match(/\/Type\s*\/Page\b(?!s)/g)).toHaveLength(11);

        // A caller's SVG outside the subset the reader knows is an error naming the place, not a blank box.
        const odd = new PuppeteerGen(PAGE, { renderer });

        odd.addSlide().addChartEx({ renderer: "svg", svg: '<svg xmlns="http://www.w3.org/2000/svg"><use href="#a"/></svg>' }, { x: 1, y: 1, w: 3, h: 3 });
        await expect(odd.toPdf()).rejects.toThrow("slide 1: object 'Chart 0': <use> is not in the SVG subset");
    });

    test("makes linked runs, shapes, images and table cells clickable", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE, { renderer });

        pres.addSlide()
            .addText([{ text: "Docs", options: { hyperlink: { url: "https://example.com/docs", tooltip: "Open the docs" } } }], { x: 1, y: 1, w: 3, h: 0.5 })
            .addShape("rect", { x: 1, y: 2, w: 2, h: 1, rotate: 30, fill: { color: "0088CC" }, hyperlink: { slide: 2 } })
            .addImage({ data: PNG, x: 4, y: 2, w: 1, h: 1, hyperlink: { url: "mailto:team@example.com" } })
            // A linked cell and a linked run in a cell, as PptxGenJS writes a hlinkClick for both.
            .addTable([[{ text: "Cell", options: { hyperlink: { url: "https://example.com/cell" } } }, { text: [{ text: "Run", options: { hyperlink: { slide: 2 } } }] }]], { x: 1, y: 4, w: 4 });
        pres.addSlide().addText("Second", { x: 1, y: 1, w: 3, h: 0.5 });
        const source = ascii(await pres.toPdf());

        expect(renderer.warnings()).toEqual([]);
        const links = source.match(/\/Type\/Annot\/Subtype\/Link[^\n]*/g) ?? [];

        expect(links).toHaveLength(5);
        expect(links.filter(link => link.includes("/URI(https://example.com/docs)") && link.includes("/Contents(Open the docs)"))).toHaveLength(1);
        expect(links.filter(link => link.includes("/URI(mailto:team@example.com)"))).toHaveLength(1);
        expect(links.filter(link => link.includes("/URI(https://example.com/cell)"))).toHaveLength(1);
        // The rotated shape and the cell run jump to page 2; the shape carries its turned outline.
        expect(links.filter(link => /\/QuadPoints\[[^\]]+\]\/Dest \d+ 0 R/.test(link))).toHaveLength(2);
    });

    test("draws every preset shape the model emits, with dashed lines and arrowheads, without warnings", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE, { renderer });
        const line = { color: "17365D", width: 1.5, dashType: "dash", beginArrowType: "oval", endArrowType: "stealth" } as const;
        let slide = pres.addSlide();

        for (const [index, shape] of CORE_SVG_SHAPES.entries()) {
            if (index > 0 && index % 30 === 0) {
                slide = pres.addSlide();
            }

            const options = { x: (index % 6) * 1.6, y: Math.floor((index % 30) / 6), w: 1.4, h: 0.9, fill: { color: "5B9BD5", transparency: 20 }, line, rotate: 15, flipH: index % 2 === 0 };
            const points = [{ x: 0, y: 0 }, { x: 1.4, y: 0.9, curve: { type: "arc", wR: 0.7, hR: 0.45, stAng: 0, swAng: 90 } }, { close: true }] as const;

            slide.addShape(shape as PptxGenJS.SHAPE_NAME, shape === "custGeom" ? { ...options, points: [...points] } : options);
        }

        expect(ascii(await pres.toPdf()).startsWith("%PDF-")).toBe(true);
        expect(renderer.warnings()).toEqual([]);
    });

    test('onUnsupported: "warn" renders and reports skipped objects', async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const pres = new PuppeteerGen(PAGE, { renderer });

        pres.addSlide()
            .addText("Text", { x: 1, y: 1, w: 3, h: 1 })
            .addImage({ data: PNG, x: 1, y: 2, w: 1, h: 1 })
            .addImage({ data: "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==", x: 3, y: 2, w: 1, h: 1 })
            .addShape("ellipse", { x: 5, y: 2, w: 1, h: 1, shadow: { type: "outer", blur: 3, offset: 3, angle: 45 } });
        expect(ascii(await renderer.render(await innerShadowHtml(pres))).startsWith("%PDF-")).toBe(true);
        expect(renderer.warnings()).toEqual(["inner shadow not rendered"]);
    });

    // The profile draws an inner shadow only on a picture; PptxGenJS writes no other inner shadow well-formed.
    test("draws a picture's inner shadow from its inset box-shadow, as a soft-masked image", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const deck = (shadow?: PptxGenJS.ShadowProps) => {
            const pres = new PuppeteerGenPowerPoint(PAGE, { renderer });

            pres.addSlide().addImage({ data: PNG, x: 1, y: 1, w: 2, h: 2, shadow });

            return pres;
        };
        const shadowed = deck({ type: "inner", color: "000000", opacity: 0.75, blur: 8, offset: 6, angle: 45 });

        expect((await shadowed.toHtml()).html).toContain("box-shadow: inset ");
        const masks = (pdf: Uint8Array) => ascii(pdf).split("/SMask").length - 1;
        const drawn = masks(await shadowed.toPdf());

        expect(renderer.warnings()).toEqual([]);
        expect(drawn).toBe(masks(await deck().toPdf()) + 1);
    });

    test("draws SVG images and names the slide, picture and element of one outside the subset", async () => {
        const svg = (body: string) => `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 2">${body}</svg>`)}`;
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const drawn = new PuppeteerGen(PAGE, { renderer });

        drawn.addSlide().addImage({ data: svg('<circle cx="1" cy="1" r="1" fill="tomato"/>'), x: 1, y: 1, w: 2, h: 1 });
        expect(ascii(await drawn.toPdf()).startsWith("%PDF-")).toBe(true);
        expect(renderer.warnings()).toEqual([]);
        const broken = new PuppeteerGen(PAGE, { renderer });

        broken.addSlide();
        broken.addSlide().addImage({ data: svg('<image href="https://example.com/a.png"/>'), x: 1, y: 1, w: 2, h: 1, altText: "Logo" });
        await expect(broken.toPdf()).rejects.toThrow(/^slide 2: image '[^']+': SVG image: <image> is not in the SVG subset/);
    });

    test("rejects an image over the pixel limit by its header and the same renderer keeps rendering (#160)", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        // The 1x1 PNG with an IHDR claiming 100000 x 100000 pixels (40 GB as RGBA).
        const bomb = Uint8Array.from(atob(PNG.split(",")[1] ?? ""), c => c.charCodeAt(0));

        new DataView(bomb.buffer).setUint32(16, 100_000);
        new DataView(bomb.buffer).setUint32(20, 100_000);
        const broken = new PuppeteerGen(PAGE, { renderer });

        broken.addSlide().addImage({ data: `data:image/png;base64,${btoa(String.fromCharCode(...bomb))}`, x: 1, y: 1, w: 1, h: 1 });
        await expect(broken.toPdf()).rejects.toThrow(/^slide 1: image '[^']+': 100000x100000 pixels is over the limit of 67108864 pixels per image/);
        const drawn = new PuppeteerGen(PAGE, { renderer });

        drawn.addSlide().addImage({ data: PNG, x: 1, y: 1, w: 1, h: 1 });
        expect(ascii(await drawn.toPdf()).startsWith("%PDF-")).toBe(true);
    });

    test("draws data, path and repeated images in every sizing mode without warnings", async () => {
        const directory = await mkdtemp(join(tmpdir(), "wasm-image-"));

        try {
            const path = join(directory, "pixel.png");

            await writeFile(path, Buffer.from(PNG.split(",")[1] ?? "", "base64"));
            const renderer = await createWasmRenderer({ fonts: systemFonts });
            const pres = new PuppeteerGen(PAGE, { renderer });

            pres.addSlide()
                .addImage({ path, x: 0.5, y: 0.5, w: 1, h: 1, rotate: 20, flipV: true, transparency: 40 })
                .addImage({ data: PNG, x: 2, y: 0.5, w: 2, h: 1, sizing: { type: "contain", w: 1, h: 1 }, rounding: true })
                .addImage({ data: PNG, x: 4, y: 0.5, w: 2, h: 1, sizing: { type: "cover", w: 1, h: 1 } })
                .addImage({ path, x: 6, y: 0.5, w: 2, h: 1, sizing: { type: "crop", x: 0.5, y: 0.25, w: 1, h: 0.5 } });
            expect(ascii(await pres.toPdf()).startsWith("%PDF-")).toBe(true);
            expect(renderer.warnings()).toEqual([]);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });

    test("names the image whose data cannot be decoded", async () => {
        const pres = new PuppeteerGen(PAGE, { renderer: await createWasmRenderer({ fonts: systemFonts }) });

        pres.addSlide().addImage({ data: "data:image/png;base64,iVBORw0KGgoAAAA=", x: 1, y: 1, w: 1, h: 1, objectName: "Logo" });
        await expect(pres.toPdf()).rejects.toThrow("image 'Logo': cannot decode image/png data");
    });

    test("rejects bytes that are not a font", async () => {
        await expect(createWasmRenderer({ fonts: [new Uint8Array([1, 2, 3])] })).rejects.toThrow("Font #0 contains no usable font faces");
    });

    test("the html and browser WASM entries produce a PDF in Chromium, loading the .wasm by URL", async () => {
        const bundle = async (entry: string) => {
            const build = await esbuild.build({ entryPoints: [resolve(import.meta.dirname, `../packages/${entry}.ts`)], bundle: true, platform: "browser", format: "esm", write: false, logLevel: "silent" });

            expect(build.errors).toEqual([]);

            return build.outputFiles[0]!.text;
        };
        const [html, wasm] = await Promise.all([bundle("pptxgenjs/src/html"), bundle("wasm/src/browser")]);
        const files: Record<string, { body: Uint8Array; contentType: string }> = {
            "https://assets.test/pdf_wasm_bg.wasm": { body: new Uint8Array(await readFile(resolve(import.meta.dirname, "../packages/wasm/src/pdf_wasm_bg.wasm"))), contentType: "application/wasm" },
            "https://assets.test/font.ttf": { body: systemFonts[0]!, contentType: "font/ttf" },
        };
        const result = await withBrowser(async browser => {
            const page = await browser.newPage();
            const errors: string[] = [];

            page.on("pageerror", error => errors.push(`pageerror: ${error}`));
            await page.setRequestInterception(true);
            page.on("request", request => {
                const file = files[request.url()];

                if (file) {
                    return void request.respond({ status: 200, contentType: file.contentType, headers: { "access-control-allow-origin": "*" }, body: Buffer.from(file.body) });
                }

                if (request.url().startsWith("data:") || request.url().startsWith("blob:")) {
                    return void request.continue();
                }

                errors.push(`request: ${request.url()}`);
                void request.abort();
            });
            try {
                await page.setContent("<!DOCTYPE html><html><head></head><body></body></html>");
                const output = await page.evaluate(
                    async (htmlSource: string, wasmSource: string) => {
                        // Vitest rewrites an import() in the test file, this function's source included: Chromium gets one Vite does not see.
                        const load = (source: string) => new Function("url", "return import(url)")(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
                        const [{ default: PuppeteerGen }, { createWasmRenderer }] = await Promise.all([load(htmlSource), load(wasmSource)]);
                        const font = new Uint8Array(await (await fetch("https://assets.test/font.ttf")).arrayBuffer());
                        const renderer = await createWasmRenderer({ fonts: [font], wasm: "https://assets.test/pdf_wasm_bg.wasm" });
                        const pres = new PuppeteerGen(undefined, { renderer });

                        pres.addSlide().addText("Browser WASM", { x: 1, y: 1, w: 4, h: 1 });
                        pres.addSlide().addText("Second", { x: 1, y: 1, w: 4, h: 1 });
                        const pdf = new TextDecoder("latin1").decode(await pres.toPdf());

                        return { header: pdf.slice(0, 5), pages: pdf.match(/\/Type\s*\/Page\b(?!s)/g)?.length };
                    },
                    html,
                    wasm,
                );

                return { ...output, errors };
            } finally {
                await page.close();
            }
        });

        expect(result).toEqual({ header: "%PDF-", pages: 2, errors: [] });
    }, 60_000);
});

// Byte-for-byte PDF checks of every WASM deck run in the pinned visual image (tests/visual/wasm/compare.ts,
// pdf-sha256.json), where the fonts are fixed.
describe.skipIf(!canRender)("WASM HTML profile input", () => {
    test("out-of-profile HTML throws naming the slide, object and property", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE);

        pres.addSlide().addText("Hi", { x: 1, y: 1, w: 3, h: 1, objectName: "Title" });
        const { html, pageSize } = await pres.toHtml();
        const tampered = html.replace('style="left: 96px;', 'style="filter: blur(2px); left: 96px;');

        await expect(renderer.render({ html: tampered, pageSize })).rejects.toThrow("slide 1: object 'Title': CSS property 'filter'");
        await expect(renderer.render({ html: html.replace('<meta name="pdflapas-profile" content="2">', '<meta name="pdflapas-profile" content="3">'), pageSize })).rejects.toThrow(
            `profile version '3' in <meta name="pdflapas-profile"> is not supported (this renderer reads <meta name="pdflapas-profile" content="2">)`,
        );
    });

    test("writes title, author, subject, creator and producer to the PDF Info dictionary", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE, { renderer });

        pres.title = "Q3 plan";
        pres.author = "Ana";
        pres.subject = "Sales";
        pres.addSlide().addText("Hi", { x: 1, y: 1, w: 3, h: 1 });

        expect(Buffer.from(await pres.toPdf()).toString("latin1")).toContain("<</Title(Q3 plan)/Subject(Sales)/Author(Ana)/Creator(PdfLapas)/Producer(PdfLapas)>>");
    });

    test("hand-written minimal documents render after the completion step", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });

        for (const [kind, object] of Object.entries(HAND_WRITTEN_OBJECTS)) {
            const pdf = await renderer.render({ html: completeProfileHtml(handWrittenDocument(object)), pageSize: PAGE });

            expect({ kind, pdf: ascii(pdf.subarray(0, 5)) }).toEqual({ kind, pdf: "%PDF-" });
        }

        // Without completion the reader names the first value the profile requires.
        await expect(renderer.render({ html: handWrittenDocument(HAND_WRITTEN_OBJECTS.text), pageSize: PAGE })).rejects.toThrow("invalid PdfLapas HTML: the stylesheet has no '@page");
    });

    test("HTML nested deeper than MAX_ELEMENT_DEPTH is refused as the other backends refuse it (#667)", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const depth = 100_000;

        const nested = `${"<div>".repeat(depth)}${"</div>".repeat(depth)}`;

        await expect(renderer.render({ html: `<meta name="pdflapas-profile" content="2">${nested}`, pageSize: PAGE })).rejects.toThrow("invalid PdfLapas HTML: elements nest deeper than 256 levels (toHtml() nests about a dozen)");
        // HTML that is not a profile document, paginated, has the same limit.
        await expect(renderer.render({ html: nested, pageSize: PAGE })).rejects.toThrow("HTML document: elements nest deeper than 256 levels");
        // Blitz parses with scripting off: a <noscript>'s content is counted as elements before html5ever builds it (#1134).
        const start = performance.now();

        await expect(renderer.render({ html: `<p>x</p><noscript>${"<div>".repeat(40_000)}</noscript>`, pageSize: PAGE })).rejects.toThrow("HTML document: elements nest deeper than 256 levels");
        expect(performance.now() - start).toBeLessThan(1_000);
    });

    test("the render_document fuzzer's documents are refused or drawn, and the renderer keeps rendering (#1154)", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });

        // `<?xml` sends Blitz to its XML parser, which builds no element here.
        await expect(renderer.render({ html: "<?xml\r\r\r\r\r<style>\u0012\r<#hpc\0", pageSize: PAGE })).rejects.toThrow("HTML document: it has no root element");
        expect(ascii(await renderer.render({ html: "<math><mi>x</ath>6m<div>ath>6", pageSize: PAGE }))).toMatch(/^%PDF/);
        expect(ascii(await renderer.render({ html: "<p>next</p>", pageSize: PAGE }))).toMatch(/^%PDF/);
    });

    test("an SVG image draws every group within MAX_ELEMENT_DEPTH and is reported and skipped past it, as PDFKit does (#669)", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const pres = new PuppeteerGen(PAGE, { renderer });
        // Every level transforms, fades and clips, so the wasm stack holds the deepest reading and drawing.
        const group = '<g transform="translate(0.01 0)" opacity="0.99" clip-path="url(#c)">';
        const svg = (depth: number) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><defs><clipPath id="c"><rect width="1" height="1"/></clipPath></defs>${group.repeat(depth)}${"</g>".repeat(depth)}</svg>`;

        // The root <svg> is level 1, so 255 nested <g> reach the limit.
        for (const depth of [33, 255, 256]) {
            pres.addSlide().addImage({ data: `data:image/svg+xml;base64,${btoa(svg(depth))}`, x: 1, y: 1, w: 1, h: 1 });
        }

        expect(ascii((await pres.toPdf()).subarray(0, 5))).toBe("%PDF-");
        expect(renderer.warnings()).toEqual(["image 'Image 0': an SVG image's elements nest deeper than 256 levels; the picture is not drawn"]);
    });

    test.skipIf(!onPath("pdftoppm"))("draws a clip-path on an SVG shape as on a <g> around it, as core svg() accepts it (#1080)", async () => {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><defs><clipPath id="c"><rect width="2" height="4"/></clipPath></defs><circle clip-path="url(#c)" cx="2" cy="2" r="2"/></svg>';
        const { value: pdf } = await coreToPdf({ version: 1, pageSize: "16:9", pages: [{ objects: [coreSvg({ x: 1, y: 1, w: 1, h: 1 }, svg)] }] });
        // At 72 dpi the 1in box spans px 72 to 144; the clip keeps the circle's left half.
        const pgm = spawnSync("pdftoppm", ["-gray", "-r", "72", "-f", "1", "-l", "1", "-"], { input: pdf, maxBuffer: 1 << 24 }).stdout;
        const width = Number(ascii(pgm.subarray(0, 20)).split(/\s+/)[1]);
        const pixels = pgm.subarray(pgm.length - width * 405);
        const gray = (x: number, y: number) => pixels[y * width + x];

        expect(width).toBe(720);
        expect([gray(90, 108), gray(105, 108)]).toEqual([0, 0]);
        expect([gray(111, 108), gray(126, 108), gray(140, 108)]).toEqual([255, 255, 255]);
    });

    // #671: a 1e7 px letter-spacing under a dashed underline took 16.6 s and +1.4 GB before the budget.
    test("reports decorations past the render's piece budget, as the PDFKit renderer does (#671)", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const pres = new PuppeteerGen(PAGE);

        pres.addSlide().addText("Abcd", { x: 1, y: 1, w: 5, h: 1, fontSize: 18, underline: { style: "dash" } });
        const document = await pres.toHtml();

        await renderer.render(document);
        expect(renderer.warnings()).toEqual([]);

        for (const pieces of ["line(0 1 4 2)", "wave(0.5 2 0.01 0.03px)", "zigzag(-0.5 0.01 0.01)"]) {
            const html = document.html.replace(/data-underline="[^"]*"/, `data-underline="${pieces}"`).replace("text-decoration-line: underline;", "text-decoration-line: underline; letter-spacing: 10000000px;");
            const start = performance.now();

            expect(html, pieces).not.toBe(document.html);
            await renderer.render({ ...document, html });
            expect(performance.now() - start, pieces).toBeLessThan(1000);
            expect(renderer.warnings(), pieces).toEqual(["underlines and strikes past 1000000 dashes, waves and zigzag steps per render are not drawn"]);
        }
    });

    // #671: 1 000 steps of a step that never fits took 7.2 s, and 100 000 over 10 minutes, before the bound.
    test("refuses a shrink rule past the steps toHtml() writes, with the PDFKit renderer's message (#671)", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE);

        pres.addSlide().addText("Shrink ".repeat(400), { x: 1, y: 1, w: 2, h: 1, fontSize: 18, fit: "shrink", objectName: "Fit" });
        const document = await pres.toHtml();

        expect(document.html).toContain('data-text-fit-scales="1 0.9, ');
        await renderer.render(document);
        const start = performance.now();
        const scales = Array<string>(100_000).fill("0.99 0.99").join(", ");

        await expect(renderer.render({ ...document, html: document.html.replace(/data-text-fit-scales="[^"]*"/, `data-text-fit-scales="${scales}"`) })).rejects.toThrow(
            `invalid PdfLapas HTML: slide 1: object 'Fit': a shrink box needs data-text-fit-scales, 1 to ${MAX_TEXT_FIT_STEPS} comma-separated pairs of a font and a spacing scale above 0 and at most 1, and data-text-fit-tolerance not negative, got "0.99 0.99, `,
        );
        expect(performance.now() - start).toBeLessThan(500);
    });

    // #671: a 10 000 x 10 000 grid took 2.6 s and +2.4 GB before the limit, and 20 000 x 20 000 ran out of wasm memory.
    test("reports a table whose grid has more cells than the renderer draws, in bounded time (#671)", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts, onUnsupported: "warn" });
        const pres = new PuppeteerGen(PAGE);

        pres.addSlide().addTable([[{ text: "a" }, { text: "b" }]], { x: 0.5, y: 0.5, w: 9, colW: [4.5, 4.5], border: { type: "solid", pt: 1, color: "000000" } });
        const document = await pres.toHtml();
        const [col = "", row = ""] = [/<col [^>]*>/.exec(document.html)?.[0], /<tr[\s\S]*?<\/tr>/.exec(document.html)?.[0]];
        // 10 000 columns and 10 000 rows of two cells each: 100 million grid cells from a few MB of HTML.
        const html = document.html.replace(/<colgroup>[\s\S]*?<\/colgroup>/, `<colgroup>${col.repeat(10_000)}</colgroup>`).replace(row, row.repeat(10_000));

        // V8 compiles this path's hot WASM functions on their first use, on background threads; time the bound, not that.
        // CPU time, not wall time, so other test files sharing the runner's cores do not count. One render takes about
        // 600 ms of it, but a CI runner has measured 1,250 and 3,040 ms for the same code (V8's GC threads count too), so
        // the fastest of three renders is held to the bound; laying out the 100 million cells would cost far more.
        await renderer.render({ ...document, html });
        let fastest = Number.POSITIVE_INFINITY;

        for (let run = 0; run < 3; run++) {
            const start = process.cpuUsage();

            await renderer.render({ ...document, html });
            const { user, system } = process.cpuUsage(start);

            fastest = Math.min(fastest, (user + system) / 1000);
        }

        expect(fastest).toBeLessThan(3000);
        expect(renderer.warnings()).toEqual(["a table of 10000 rows and 10000 columns, past 1000000 grid cells, is not drawn; split it into several tables (addTable's autoPage)"]);
        await renderer.render(document);
        expect(renderer.warnings()).toEqual([]);
        // Five renders of a few MB of HTML outlast the 5 s default on a busy runner; the CPU bound above is the check.
    }, 60_000);

    test("an edited toHtml() document renders through pptxHtmlDocument() and draws the edit", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE);

        pres.addSlide().addText("Draft", { x: 1, y: 1, w: 3, h: 1 });
        const { html } = await pres.toHtml();
        const draft = await renderer.render(pptxHtmlDocument(html));
        const final = await renderer.render(pptxHtmlDocument(html.replace(">Draft</span>", ">Final</span>")));

        expect(ascii(final.subarray(0, 5))).toBe("%PDF-");
        expect(ascii(final)).not.toBe(ascii(draft));
    });

    test("an out-of-profile hand-written document fails naming the slide, the object and the property", async () => {
        const renderer = await createWasmRenderer({ fonts: systemFonts });
        const render = (object: string) => renderer.render({ html: completeProfileHtml(handWrittenDocument(object)), pageSize: PAGE });

        await expect(render(HAND_WRITTEN_OBJECTS.text.replace("font-weight: bold;", "font-variant: small-caps;"))).rejects.toThrow(
            "invalid PdfLapas HTML: slide 1: object 'Title': paragraph 1: run 1: CSS property 'font-variant' on <span> is not in profile v2",
        );
        await expect(render(HAND_WRITTEN_OBJECTS.text.replace("font-weight: bold;", "font-family: &quot;Calibri&quot;, Arial;"))).rejects.toThrow("font-family '\"Calibri\", Arial' is not a list of quoted families");
    });
});

test("the Rust renderer's MAX_ELEMENT_DEPTH and MAX_TEXT_FIT_STEPS are the model's", async () => {
    const source = await readFile(resolve(import.meta.dirname, "../crates/pdf-core/src/profile/dom.rs"), "utf8");
    const model = await readFile(resolve(import.meta.dirname, "../crates/pdf-core/src/model.rs"), "utf8");

    expect(Number(/const MAX_ELEMENT_DEPTH: usize = (\d+);/.exec(source)?.[1])).toBe(MAX_ELEMENT_DEPTH);
    expect(Number(/const MAX_TEXT_FIT_STEPS: u32 = (\d+);/.exec(model)?.[1])).toBe(MAX_TEXT_FIT_STEPS);
});
