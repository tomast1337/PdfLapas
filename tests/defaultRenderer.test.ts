import { afterAll, describe, expect, test } from "bun:test";
import { z } from "zod";
import { closeBrowser, PuppeteerPdfRenderer } from "../packages/puppeteer/src/index";
import { closeDefaultRenderer, modelToPdf, PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";

afterAll(async () => {
    await closeDefaultRenderer();
    await closeBrowser();
});

const deck = (options: ConstructorParameters<typeof PuppeteerGen>[1] = {}) => {
    const pres = new PuppeteerGen(undefined, options);

    pres.addSlide().addText("Lorem ipsum dolor", { x: 1, y: 1, w: 6, h: 1, fontFace: "Arial", fontSize: 24 });

    return pres;
};

describe("the Node entry's default renderer", () => {
    test("is the WASM renderer over the system fonts: the same bytes as one the caller creates", async () => {
        const renderer = await createWasmRenderer({ fonts: await loadSystemFonts() });
        const expected = await renderer.render(await deck().toHtml());

        expect(await deck().toPdf()).toEqual(expected);
        expect(await modelToPdf(deck().getModel())).toEqual(expected);
        renderer.close();
    });

    test("starts again after closeDefaultRenderer(), and closing twice is harmless", async () => {
        const first = await deck().toPdf();

        await closeDefaultRenderer();
        await closeDefaultRenderer();
        expect(await deck().toPdf()).toEqual(first);
    });

    test("draws components, and throws for what the WASM renderer does not draw", async () => {
        const pres = deck();

        pres.registerComponent("test/bar", 1, { schema: z.object({}), render: () => '<div style="width:50%;height:100%;background:#4472C4">Bar</div>' });
        pres.addSlide().addComponent({ type: "test/bar", version: 1, props: {} }, { x: 1, y: 2, w: 2, h: 1 });
        expect(new TextDecoder("latin1").decode((await pres.toPdf()).subarray(0, 5))).toBe("%PDF-");

        const refused = deck();

        refused.registerComponent("test/filter", 1, { schema: z.object({}), render: () => '<div style="filter: blur(2px)">Badge</div>' });
        refused.addSlide().addComponent({ type: "test/filter", version: 1, props: {} }, { x: 1, y: 2, w: 2, h: 1, objectName: "Badge" });
        await expect(refused.toPdf()).rejects.toThrow("CSS property 'filter' on <div> is not drawn by the WASM renderer: render this component with Puppeteer");
    });

    test("names the options it takes when the WASM renderer skips something, not the WASM renderer's own", async () => {
        // The WASM renderer does not write PDF comments: one it reports, refusing unless onUnsupported is "warn".
        const model = deck().getModel();
        const slide = model.slides[0]!;
        const object = slide.objects[0]!;
        const commented = { ...model, slides: [{ ...slide, objects: [{ ...object, style: { ...object.style, comments: ["Lorem ipsum"] } }] }] };
        const error = await modelToPdf(commented).catch((thrown: unknown) => thrown);

        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain('The WASM renderer cannot draw everything in this presentation (pass { renderer }: createWasmRenderer({ fonts, onUnsupported: "warn" }) from @pdflapas/wasm to render anyway, or "puppeteer"):\n- ');
        expect((error as Error).message).toContain("PDF comments (data-pdf-comment) not written");
    });

    test('renderer: "puppeteer" prints with Chromium, as PuppeteerPdfRenderer does', async () => {
        const pres = deck({ renderer: "puppeteer" });
        const expected = await new PuppeteerPdfRenderer().render(await pres.toHtml());

        expect(await pres.toPdf()).toEqual(expected);
        expect(await modelToPdf(pres.getModel(), { renderer: "puppeteer" })).toEqual(expected);
    }, 60_000);

    test("a caller's renderer is used instead of the default", async () => {
        const rendered: string[] = [];
        const renderer = { render: async ({ html }: { html: string }) => (rendered.push(html), new Uint8Array([1])) };

        expect(await deck({ renderer }).toPdf()).toEqual(new Uint8Array([1]));
        expect(rendered).toHaveLength(1);
    });
});
