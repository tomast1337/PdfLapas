import { describe, expect, test } from "vitest";
import { resolve } from "node:path";
import type { HtmlPresentationDocument, ModelHtmlRequest, PresentationRenderer } from "@pdflapas/model";
import { blacklineSideBySide, sideBySideComponents } from "@pdflapas/diff";
import { modelToHtml as coreModelToHtml, modelToPdf as coreModelToPdf, InvalidModelError } from "../packages/pptxgenjs/src/html";
import { modelToHtml, modelToPdf, PuppeteerGen } from "../packages/pptxgenjs/src/node";

// An image by file path: the Node entry resolves it as toHtml() does, the browser-safe entry refuses it.
const IMAGE_PATH = resolve(import.meta.dirname, "visual/wasm/images/sample.png");
const PDF = new TextEncoder().encode("%PDF-fake");

/** Records what it was asked to draw and returns fixed bytes. */
class RecordingRenderer implements PresentationRenderer {
    readonly documents: HtmlPresentationDocument[] = [];
    async render(document: HtmlPresentationDocument): Promise<Uint8Array> {
        this.documents.push(document);

        return PDF;
    }
}

/** A deck with a path image, a component and document properties; `renderer` is its toPdf() renderer. */
function deck(renderer?: PresentationRenderer): PuppeteerGen {
    const pres = new PuppeteerGen(undefined, { renderer, resolveFontMetrics: null, resolveGlyphAdvances: null, pdfMetadata: { keywords: "lorem" } });

    pres.title = "Lorem ipsum";
    pres.addSlide().addText("Lorem ipsum dolor", { x: 0.5, y: 0.5, w: 4, h: 1, fontFace: "Arial", color: "336699" });
    pres.addSlide().addImage({ path: IMAGE_PATH, x: 1, y: 1, w: 2, h: 2 });

    return pres;
}

describe("modelToHtml() and modelToPdf()", () => {
    test("the model of a deck, as JSON, gives toHtml()'s bytes with the Node entry's defaults", async () => {
        const pres = deck();
        const json: unknown = JSON.parse(JSON.stringify(pres.getModel()));
        const { html } = await pres.toHtml();

        expect((await modelToHtml(json)).html).toBe(html);
        expect(html).toContain("<title>Lorem ipsum</title>");
        // The browser-safe entry has no filesystem: the path image fails there, naming the path.
        await expect(coreModelToHtml(json)).rejects.toThrow(IMAGE_PATH);
    });

    test("components given as a lookup draw as the deck's registered ones do", async () => {
        const pres = deck();
        const definition = { render: (props: Record<string, unknown>) => `<b>${String(props.label)}</b>` };

        pres.registerComponent("test/badge", 1, definition);
        pres.addSlide().addComponent({ type: "test/badge", version: 1, props: { label: "Badge" } }, { x: 1, y: 1, w: 2, h: 1 });
        const components = { get: () => definition };

        expect((await modelToHtml(pres.getModel(), { components })).html).toBe((await pres.toHtml()).html);
    });

    test("modelToPdf() renders modelToHtml()'s document through the injected renderer", async () => {
        const renderer = new RecordingRenderer();
        const pres = deck(renderer);
        const model = pres.getModel();

        expect(await modelToPdf(model, { renderer })).toBe(PDF);
        expect(await pres.toPdf()).toBe(PDF);
        const document = await modelToHtml(model);

        expect(renderer.documents).toEqual([document, document]);
    });

    test("a renderer that builds the HTML itself gets the request toPdf() sends", async () => {
        const requests: ModelHtmlRequest[] = [];
        const renderer: PresentationRenderer = {
            render: async () => PDF,
            renderModelHtml: async request => {
                requests.push(request);

                return PDF;
            },
        };
        const pres = deck(renderer);

        await pres.toPdf();
        await modelToPdf(JSON.parse(JSON.stringify(pres.getModel())), { renderer });
        expect(requests.length).toBe(2);
        expect(requests.slice(1)).toEqual(requests.slice(0, 1));
        expect(requests[0]?.htmlModule).toMatch(/modelHtml\.ts$/);
    });

    test("a side-by-side blackline renders with its summary components", async () => {
        const renderer = new RecordingRenderer();
        const before = deck().getModel();
        const changed = deck();

        changed.addSlide().addText("Sed do eiusmod", { x: 0.5, y: 0.5, w: 4, h: 1, fontFace: "Arial" });
        const view = blacklineSideBySide(before, changed.getModel());

        await modelToPdf(view, { renderer, components: sideBySideComponents() });
        expect(renderer.documents[0]?.html).toBe((await modelToHtml(view, { components: sideBySideComponents() })).html);
        await expect(modelToPdf(view, { renderer })).rejects.toThrow("pdflapas/diff-summary");
    });

    test("invalid input fails at the call, naming what is wrong", async () => {
        const renderer = new RecordingRenderer();
        const model = JSON.parse(JSON.stringify(deck().getModel()));

        model.slides[0].background = "#FF0000; color: red";
        await expect(modelToPdf(model, { renderer })).rejects.toBeInstanceOf(InvalidModelError);
        await expect(modelToPdf(model, { renderer })).rejects.toThrow("model.slides[0].background");
        await expect(modelToPdf(null, { renderer })).rejects.toBeInstanceOf(InvalidModelError);
        expect(renderer.documents).toEqual([]);
        await expect(coreModelToPdf(deck().getModel())).rejects.toThrow('modelToPdf() requires a renderer: pass { renderer } in its options, or import modelToPdf from the Node entry ("@pdflapas/pptxgenjs")');
        // `as`: a renderer from before #69, which a JavaScript caller can still pass.
        await expect(modelToPdf(deck().getModel(), { renderer: { renderModel: async () => PDF } as unknown as PresentationRenderer })).rejects.toThrow("modelToPdf() renderer must implement render(document: HtmlPresentationDocument)");
        await expect(modelToPdf(deck().getModel(), { renderer, imageSources: { allowLocalPaths: false } })).rejects.toThrow("Local image paths are not allowed");
        await expect(modelToPdf(deck().getModel(), { renderer, imageSources: {}, resolveImage: async source => source })).rejects.toThrow("cannot be combined");
    });
});
