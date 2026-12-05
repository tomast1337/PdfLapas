import { afterAll, describe, expect, test } from "bun:test";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { PuppeteerPdfRenderer } from "../packages/puppeteer/src/puppeteerPdf";

afterAll(closeBrowser);

/** A deck with a link and a table, printed by `renderer`, as latin1 text. Layout does not matter here, only the PDF's objects. */
async function printed(renderer: PuppeteerPdfRenderer): Promise<string> {
    const pres = new PuppeteerGen(undefined, { renderer });
    const slide = pres.addSlide();

    slide.addText([{ text: "Lorem ipsum", options: { hyperlink: { url: "https://example.com/" } } }], { x: 1, y: 0.5, w: 4, h: 0.5, fontFace: "Arial" });
    slide.addTable(
        [
            [{ text: "A" }, { text: "B" }],
            [{ text: "1" }, { text: "2" }],
        ],
        { x: 1, y: 1.5, w: 4, fontFace: "Arial" },
    );

    return new TextDecoder("latin1").decode(await pres.toPdf());
}

describe("tagged PDF", () => {
    test("is off by default: no structure tree, links kept", async () => {
        const pdf = await printed(new PuppeteerPdfRenderer());

        expect(pdf).not.toContain("/StructTreeRoot");
        expect(pdf).toContain("/URI (https://example.com/)");
    }, 60_000);

    test("tagged: true prints Chromium's structure tree, with the table's rows and cells", async () => {
        const pdf = await printed(new PuppeteerPdfRenderer({ tagged: true }));

        expect(pdf).toContain("/StructTreeRoot");
        expect(pdf).toContain("/S /TR");
        expect(pdf).toContain("/S /TD");
        expect(pdf).toContain("/URI (https://example.com/)");
    }, 60_000);

    test("a value other than a boolean is rejected where the renderer is created", () => {
        expect(() => new PuppeteerPdfRenderer({ tagged: "yes" as unknown as boolean })).toThrow('tagged must be true or false, got "yes"'); // `as`: plain JS callers can pass anything
    });
});
