import type { NormalizedPresentation, PresentationRenderer } from "@pdflapas/model";
import { parseModel } from "#src/modelSchema";
import { imageResolver, resolveRemoteImageSource } from "#src/normalize/image";
import { type ModelToHtmlOptions, resolveModelImages, type TrustedModelToHtmlOptions, trustedModelToHtml } from "./document";
import { modelFontFaces } from "./fontFace";
import { createBrowserDocument } from "./slide";

/** What modelToPdf() needs besides the model: modelToHtml()'s options and the renderer that draws the HTML. */
export type ModelToPdfOptions = ModelToHtmlOptions & {
    /**
     * Turns the model's HTML into PDF bytes, as PuppeteerGenOptions.renderer does for toPdf(). Required in the
     * browser-safe entry; the Node entry ("@pdflapas/pptxgenjs") defaults to its shared WASM renderer.
     */
    renderer?: PresentationRenderer;
};

/** toPdf()'s pipeline after the model is built, given the checked renderer. */
export type TrustedModelToPdfOptions = TrustedModelToHtmlOptions & {
    renderer: PresentationRenderer;
    /** URL of the module (./modelHtml) a renderer with renderModelHtml() loads to build the HTML in its own threads. */
    htmlModule?: string;
};

/**
 * `renderer` as the public call `api` was given it, or the error that names what is missing and how to fix it
 * (`missing`). Called only at the public API, which throws.
 */
export function checkedRenderer(api: string, renderer: PresentationRenderer | undefined, missing: string): PresentationRenderer {
    if (!renderer) {
        throw new Error(`${api} requires a renderer: ${missing}`);
    }

    // A renderer with only renderModel() (the model input, removed in #69) would otherwise fail as "render is not a function".
    if (typeof renderer.render !== "function") {
        throw new Error(`${api} renderer must implement render(document: HtmlPresentationDocument): every renderer reads the toHtml() document, renderModel(model) was removed (#69)`);
    }

    return renderer;
}

/**
 * The PDF of a model: what toPdf() draws, and modelToPdf() for a model from getModel(), parseModel() or
 * @pdflapas/diff. The renderer reads the modelToHtml() document, or builds the same one itself (renderModelHtml).
 */
export async function trustedModelToPdf(model: NormalizedPresentation, options: TrustedModelToPdfOptions): Promise<Uint8Array> {
    const { renderer, htmlModule, ...html } = options;
    // Component definitions are user functions, which cannot cross into another thread: such a deck builds its HTML
    // here, as does one with embedded fonts, which the worker's modelHtml() does not take.
    const hasComponents = model.slides.some(slide => !slide.hidden && slide.objects.some(object => object.kind === "component"));

    if (htmlModule !== undefined && renderer.renderModelHtml !== undefined && !hasComponents && !html.fontFaces) {
        // The images are resolved here, with the injected resolver; the renderer builds the same HTML toHtml() does.
        const images = await resolveModelImages(model, new Map(), html.resolveImage ?? resolveRemoteImageSource, html.maxTotalImageBytes);

        return renderer.renderModelHtml({ model, images, htmlModule });
    }

    return renderer.render(await trustedModelToHtml(model, html));
}

/**
 * The PDF of a model (from getModel(), parseModel() or @pdflapas/diff), drawn by `options.renderer` from the same
 * document modelToHtml() returns with the same options. The model is checked first, as untrusted input
 * (InvalidModelError), and not modified; its `metadata` is the PDF's document properties.
 */
export async function modelToPdf(model: unknown, options: ModelToPdfOptions = {}): Promise<Uint8Array> {
    const renderer = checkedRenderer("modelToPdf()", options.renderer, 'pass { renderer } in its options, or import modelToPdf from the Node entry ("@pdflapas/pptxgenjs") for its default WASM renderer');

    const parsed = parseModel(model);
    const resolver = imageResolver(options, resolveRemoteImageSource);

    if (resolver.kind === "invalid") {
        throw resolver.error;
    }

    return trustedModelToPdf(parsed, {
        renderer,
        components: options.components,
        resolveImage: resolver.resolve,
        createDocument: options.createDocument ?? createBrowserDocument,
        fontFaces: modelFontFaces(parsed, options),
        maxTotalImageBytes: options.imageSources?.maxTotalBytes,
    });
}
