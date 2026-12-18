import { afterAll, describe, expect, test } from "vitest";
import { JSDOM } from "jsdom";
import { htmlDocument } from "../packages/model/src/index";
import { pptxHtmlDocument } from "../packages/pptxgenjs/src/html";
import { PuppeteerGen } from "../packages/pptxgenjs/src/index";
import { PAGE_SIZES, pageSize } from "../packages/pptxgenjs/src/pageLayouts";
import { closeBrowser, PuppeteerPdfRenderer, printHtml } from "../packages/puppeteer/src/index";
import { HAND_WRITTEN_OBJECTS, handWrittenDocument } from "./handWrittenHtml";

afterAll(() => closeBrowser());

const ascii = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

describe("htmlDocument() from @pdflapas/model", () => {
    const head = (extra: string) => `<!DOCTYPE html><html><head><meta name="pdflapas-profile" content="2">${extra}</head><body></body></html>`;

    test("returns the document unchanged with the page size of its @page rule and its pdflapas-page-size name", () => {
        const named = head(`<meta content='Wide' name=pdflapas-page-size><style>@page { size: 13.333in 7.5in; margin: 0 }</style>`);

        expect(htmlDocument(named)).toEqual({ html: named, pageSize: pageSize(13.333, 7.5, "Wide") });
        expect(htmlDocument(head(`<style>@page{size:4in 3in}</style>`)).pageSize).toEqual(pageSize(4, 3, "Custom"));
    });

    // #1023: a lazy scan from every unclosed `@page{` took 4.7 s on 240 KB.
    test("finds the size in the first @page rule that has one, in linear time on unclosed rules", () => {
        expect(htmlDocument(head(`<style>@page :first { size: 1in 1in } @page{margin:0} @page { size: 4in 3in; }</style>`)).pageSize).toEqual(pageSize(4, 3, "Custom"));
        expect(htmlDocument(head(`<style>@page { size: 4in 3in;</style>`)).pageSize).toEqual(pageSize(4, 3, "Custom"));
        const start = performance.now();

        expect(() => htmlDocument(head(`<style>${"@page{".repeat(100_000)}${"size:".repeat(100_000)}</style>`))).toThrow("the stylesheet's @page rule has no 'size: <width>in <height>in'");
        expect(performance.now() - start).toBeLessThan(1000);
    });

    test("reads only version 2", () => {
        expect(() => htmlDocument(`<meta name="pdflapas-profile" content="1">`)).toThrow(`profile version '1' in <meta name="pdflapas-profile"> is not supported (this library reads <meta name="pdflapas-profile" content="2">)`);
    });

    test("fills nothing: a missing page size is an error, as is anything that is not a profile document", () => {
        expect(() => htmlDocument(head(""))).toThrow("the stylesheet's @page rule has no 'size: <width>in <height>in'");
        expect(() => htmlDocument(head(`<style>@page { size: A4 }</style>`))).toThrow("write the page size in inches");
        expect(() => htmlDocument("  ")).toThrow("expected a non-empty HTML string, got an empty string");
        expect(() => htmlDocument("<p>Hi</p>")).toThrow('not a PdfLapas profile document: add <meta name="pdflapas-profile" content="2"> to <head>');
        expect(() => htmlDocument(`<meta name="pdflapas-profile" content="3">`)).toThrow(`profile version '3' in <meta name="pdflapas-profile"> is not supported (this library reads <meta name="pdflapas-profile" content="2">)`);
    });

    test("reads only real tags and stylesheets: not inside comments, raw text, CDATA or CSS comments", () => {
        const profile = `<meta name="pdflapas-profile" content="2">`;
        const page = "<style>@page { size: 4in 3in }</style>";
        const hidden = `<meta name="pdflapas-page-size" content="Hidden"><style>@page { size: 9in 9in }</style>`;
        const read = (html: string) => htmlDocument(html).pageSize;

        for (const wrap of [
            (x: string) => `<!-- ${x} -->`,
            (x: string) => `<!-- ${x} --!>`,
            (x: string) => `<script>const s = '${x}';</script>`,
            (x: string) => `<textarea>${x}</textarea>`,
            (x: string) => `<title>${x}</title>`,
            (x: string) => `<svg><![CDATA[${x}]]></svg>`,
        ]) {
            expect(read(`${wrap(hidden)}${profile}${page}`)).toEqual(pageSize(4, 3, "Custom"));
        }

        // "<!-->" is an empty comment: what follows it is read.
        expect(read(`<!-->${profile}${page}`)).toEqual(pageSize(4, 3, "Custom"));
        // A comment that hides the profile meta leaves a document without one.
        expect(() => htmlDocument(`<!-- ${profile} -->${page}`)).toThrow("not a PdfLapas profile document");
        // A "<script>" inside an attribute value or a <script>'s text is not a tag either.
        expect(read(`<p title="<script>">${profile}<script>"</script>"</script>${page}`)).toEqual(pageSize(4, 3, "Custom"));
        expect(read(`${profile}<style>/* @page { size: 9in 9in } */ @page { size: 4in 3in }</style>`)).toEqual(pageSize(4, 3, "Custom"));
        // Attribute values are decoded; the first of repeated attributes wins, as in HTML.
        expect(read(`${profile}<meta name="pdflapas-page-size" content="A&amp;B &#8211; &#x41;" content="no">${page}`).name).toBe("A&B \u2013 A");
    });
});

describe("pptxHtmlDocument()", () => {
    test("returns a toHtml() document as it is, with its page size", async () => {
        const pres = new PuppeteerGen(PAGE_SIZES.LETTER.portrait);

        pres.addSlide().addText("Stored", { x: 1, y: 1, w: 3, h: 1 });
        const stored = await pres.toHtml();

        expect(pptxHtmlDocument(stored.html)).toEqual({ html: stored.html, pageSize: { ...PAGE_SIZES.LETTER.portrait } });
    });

    test("reads the page size of a hand-written document from its name, its @page rule or PptxGenJS's default", () => {
        const named = pptxHtmlDocument(handWrittenDocument("", `<meta name="pdflapas-profile" content="2"><meta name="pdflapas-page-size" content="A4 Landscape">`));

        expect(named.pageSize).toEqual({ ...PAGE_SIZES.A4.landscape });
        expect(pptxHtmlDocument(handWrittenDocument("")).pageSize).toEqual({ ...PAGE_SIZES.SCREEN_16X9.landscape });
        const own = pptxHtmlDocument(handWrittenDocument("", `<meta name="pdflapas-profile" content="2"><style>@page { size: 4in 3in; margin: 0; }</style>`));

        expect(own.pageSize).toEqual(pageSize(4, 3, "Custom"));
        expect(() => pptxHtmlDocument(handWrittenDocument("", `<meta name="pdflapas-profile" content="2"><style>@page { size: A4; }</style>`))).toThrow("the stylesheet's @page rule has no 'size: <width>in <height>in'");
    });
});

describe("printHtml()", () => {
    test("writes the Puppeteer print step into the document, without a script", async () => {
        const pres = new PuppeteerGen();

        pres.addSlide().addText("Preview", { x: 1, y: 1, w: 3, h: 1 });
        const preview = printHtml((await pres.toHtml()).html);

        expect(preview).not.toContain("<script");
        const page = new JSDOM(preview).window.document;

        // 18pt (24px) default: the paragraph moves 24 - 14.375 down (the strut baseline, printWorkarounds), as in the PDF.
        expect(parseFloat(page.querySelector<HTMLElement>(".text-paragraph")?.style.top ?? "")).toBeCloseTo(9.625, 9);
        expect(page.querySelector<HTMLElement>(".text-run")?.getAttribute("style")).toContain('font-family: "Calibri", "Carlito", "DejaVu Sans", "Noto Sans CJK SC", "Noto Sans", Arial');
    });
});

describe("Puppeteer renderer", () => {
    test("prints any HTML, including documents outside the profile", async () => {
        const html = `<!DOCTYPE html><html><head><style>@page { size: 4in 3in; margin: 0 } h1 { font: bold 40px serif; color: rebeccapurple }</style></head><body><h1>Custom HTML</h1><p style="display: grid">Anything Chromium prints.</p></body></html>`;
        const pdf = await new PuppeteerPdfRenderer().render({ html, pageSize: pageSize(4, 3, "Custom") });

        expect(ascii(pdf.subarray(0, 5))).toBe("%PDF-");
        expect(ascii(pdf)).toContain("/MediaBox [0 0 288 216]");
    }, 60_000);

    // Under a zoomed <html> Chromium multiplied the 0.5in margins by PRINT_ZOOM, found no room left on the page and
    // dropped the rule: the page came out on the 8.5 x 11in fallback.
    test("prints a document outside the profile on its @page size, with its margins", async () => {
        const html = `<!DOCTYPE html><html><head><style>@page { size: 4in 3in; margin: 0.5in; @bottom-center { content: "Page " counter(page) } } body { margin: 0 }</style></head><body><p>Lorem ipsum</p></body></html>`;
        const pdf = await new PuppeteerPdfRenderer().render({ html, pageSize: pageSize(8.5, 11, "Custom") });

        expect(ascii(pdf)).toContain("/MediaBox [0 0 288 216]");
    }, 60_000);

    // Under the print zoom on <body> viewport units resolved PRINT_ZOOM times too large: each box ran over several pages (#913).
    test("resolves viewport units in a document outside the profile against the page, as Chromium does unzoomed", async () => {
        const renderer = new PuppeteerPdfRenderer();

        // On the 4in x 3in (384 x 288px) page: 90vh is 259.2px, 70vw 268.8px; each box fits on one page.
        for (const height of ["90vh", "70vw", "90vmin", "70vmax"]) {
            const html = `<!DOCTYPE html><html><head><style>@page { size: 4in 3in; margin: 0 } body { margin: 0 } div { height: ${height}; background: #ccc }</style></head><body><div>Lorem ipsum</div></body></html>`;
            const pdf = ascii(await renderer.render({ html, pageSize: pageSize(4, 3, "Custom") }));

            expect({ height, pages: pdf.match(/\/Type\s*\/Page\b(?!s)/g)?.length }).toEqual({ height, pages: 1 });
        }
    }, 60_000);

    // Without preferCSSPageSize Chromium printed this page on 595.92 x 842.88pt paper with the @page box centred
    // at a whole CSS px, so everything moved 0.75pt right and down.
    test("prints on the document's @page size, not a paper centred around it", async () => {
        const html = `<!DOCTYPE html><html><head><style>@page { size: 8.2646in 11.695in; margin: 0 }</style></head><body></body></html>`;
        const pdf = await new PuppeteerPdfRenderer().render({ html, pageSize: pageSize(8.2646, 11.695, "Custom") });

        // 594.96 x 841.92pt: Chromium's paper no longer rounds up past the 595.05 x 842.04pt page.
        expect(ascii(pdf)).toContain("/MediaBox [0 0 594.95996 841.91998]");
    }, 60_000);

    test("prints an edited toHtml() document and a hand-written one through pptxHtmlDocument()", async () => {
        const pres = new PuppeteerGen();

        pres.addSlide().addText("Draft", { x: 1, y: 1, w: 3, h: 1 });
        const edited = (await pres.toHtml()).html.replace(">Draft</span>", ">Final</span>");
        const renderer = new PuppeteerPdfRenderer();

        for (const html of [edited, handWrittenDocument(Object.values(HAND_WRITTEN_OBJECTS).join(""))]) {
            expect(ascii((await renderer.render(pptxHtmlDocument(html))).subarray(0, 5))).toBe("%PDF-");
        }
    }, 60_000);
});
