import type { DataUri, HtmlPresentationDocument, NormalizedPresentation, NormalizedSlideObject } from "@pdflapas/model";
import { parseModel } from "#src/modelSchema";
import { IMAGE_SOURCE_LIMITS, type ImageSourceOptions, imageResolver, resolvedImageDataUri, resolveRemoteImageSource, shownImageSource } from "#src/normalize/image";
import { componentImageSources, type RenderedComponent } from "./component";
import { type FontFileLookup, modelFontFaces } from "./fontFace";
import { type ComponentLookup, createBrowserDocument, presentationHtml, type RenderPass, renderComponents } from "./slide";

// The renderer interfaces are the model package's contract; re-exported for existing imports.
export type { HtmlPresentationDocument, PresentationRenderer } from "@pdflapas/model";

/** What modelToHtml() needs besides the model; each one is supplied by the caller (the Node entry passes jsdom and file paths). */
export type ModelToHtmlOptions = {
    /** Definitions for the model's `component` objects; required when it has any. */
    components?: ComponentLookup;
    /**
     * Turns an image path or URL into a `data:image/…;base64,` URI; any other result throws UnresolvedImageError.
     * Default: data URIs and http(s) URLs only; from the Node entry, file paths as well, as toHtml() resolves them.
     */
    resolveImage?: (source: string) => Promise<string>;
    /**
     * Limits and confinement of the default resolver, as PuppeteerGenOptions.imageSources (`baseDir` and
     * `allowLocalPaths` apply in the Node entry, which reads file paths). Cannot be combined with `resolveImage`.
     */
    imageSources?: ImageSourceOptions;
    /**
     * Creates the document a component's `context.document` returns, called only when a component reads it.
     * Default: the global `document`'s implementation; from the Node entry, jsdom.
     */
    createDocument?: () => Document;
    /**
     * `"subset"`: the HTML embeds the fonts its text is drawn in, subset to the characters drawn, as
     * PuppeteerGenOptions.embedFonts does; a face left out (its licence forbids it, or it cannot be read) is a console warning.
     */
    embedFonts?: "subset";
    /** Finds the font files `embedFonts` reads, as PuppeteerGenOptions.resolveFontFile. Default: none; from the Node entry, fontconfig. */
    resolveFontFile?: FontFileLookup | null;
};

/**
 * trustedModelToHtml()'s options: the resolver is the one to use, `imageSources` already applied to it, and the
 * `embedFonts` @font-face rules (render/fontFace.ts), if any.
 */
export type TrustedModelToHtmlOptions = Omit<ModelToHtmlOptions, "imageSources" | "embedFonts" | "resolveFontFile"> & {
    fontFaces?: string;
    /** `imageSources.maxTotalBytes`, which the deck's images are held to together. Default IMAGE_SOURCE_LIMITS.maxTotalBytes. */
    maxTotalImageBytes?: number;
};

/** One document per call, created on first use. */
export function lazyDocument(createDocument: () => Document): () => Document {
    let document: Document | undefined;

    return () => (document ??= createDocument());
}

/** renderComponents()'s components, its `invalid` thrown as an Error. */
function renderedComponents(model: NormalizedPresentation, components: ComponentLookup | undefined, createDocument: () => Document): Map<NormalizedSlideObject, RenderedComponent> {
    const rendered = renderComponents(model, components, lazyDocument(createDocument));

    if (rendered.kind === "invalid") {
        throw new Error(rendered.reason);
    }

    return rendered.components;
}

/** presentationHtml()'s document, its `invalid` (a chart's SVG) thrown as a TypeError. */
function writtenHtml(model: NormalizedPresentation, pass: RenderPass): string {
    const written = presentationHtml(model, pass);

    if (written.kind === "invalid") {
        throw new TypeError(written.reason);
    }

    return written.html;
}

/** The model's HTML before images are resolved: path and URL images keep `data-source-path` or `data-source-url`. */
export function unresolvedModelHtml(model: NormalizedPresentation, components?: ComponentLookup, createDocument: () => Document = createBrowserDocument): string {
    return writtenHtml(model, { components: renderedComponents(model, components, createDocument) });
}

/**
 * The model's self-contained HTML document (images inlined as data URIs), the same bytes for the same model.
 * Model JSON from another producer is untrusted, so it is checked first (parseModel(), InvalidModelError); plain
 * JSON is accepted. Written as strings: only a component that reads `context.document` needs a DOM. The model is
 * not modified.
 */
export async function modelToHtml(model: unknown, options: ModelToHtmlOptions = {}): Promise<HtmlPresentationDocument> {
    const parsed = parseModel(model);
    const resolver = imageResolver(options, resolveRemoteImageSource);

    if (resolver.kind === "invalid") {
        throw resolver.error;
    }

    return trustedModelToHtml(parsed, {
        components: options.components,
        resolveImage: resolver.resolve,
        createDocument: options.createDocument,
        fontFaces: modelFontFaces(parsed, options),
        maxTotalImageBytes: options.imageSources?.maxTotalBytes,
    });
}

/** modelToHtml() without the check, for a model our own normalizer built (toHtml()): its values are already branded. */
export async function trustedModelToHtml(model: NormalizedPresentation, options: TrustedModelToHtmlOptions = {}): Promise<HtmlPresentationDocument> {
    const components = renderedComponents(model, options.components, options.createDocument ?? createBrowserDocument);
    const images = await resolveModelImages(model, components, options.resolveImage ?? resolveRemoteImageSource, options.maxTotalImageBytes);

    return { html: writtenHtml(model, { components, images, fontFaces: options.fontFaces }), pageSize: model.pageSize };
}

/**
 * The data URI of each path and URL image source of the model's shown slides and of its rendered `components`, as
 * `resolveImage` resolves it: what trustedModelToHtml() inlines, and what toPdf() hands a renderer that builds the HTML itself.
 * Throws once the images are larger than `maxTotalBytes` together, before base64.
 */
export async function resolveModelImages(
    model: NormalizedPresentation,
    components: ReadonlyMap<NormalizedSlideObject, RenderedComponent>,
    resolveImage: (source: string) => Promise<string>,
    maxTotalBytes = IMAGE_SOURCE_LIMITS.maxTotalBytes,
): Promise<Map<string, DataUri>> {
    const sources = new Set<string>();

    for (const slide of model.slides) {
        for (const object of slide.hidden ? [] : slide.objects) {
            if (object.kind === "image" && object.image.sourceKind !== "data") {
                sources.add(object.image.source);
            }
        }
    }

    for (const component of components.values()) {
        for (const source of componentImageSources(component)) {
            sources.add(source);
        }
    }

    // Each distinct source is resolved once, IMAGE_SOURCE_LIMITS.concurrency at a time, so a deck of many images
    // does not open as many fetches and file reads at once.
    const images = new Map<string, DataUri>();
    const pending = sources.values();
    let totalBytes = 0;
    const worker = async () => {
        for (const source of pending) {
            const uri = resolvedImageDataUri(source, await resolveImage(source));

            // The base64 payload's decoded size: 3 bytes per 4 characters, less one per `=` of padding.
            totalBytes += Math.floor(((uri.length - uri.indexOf(",") - 1) * 3) / 4) - (uri.endsWith("==") ? 2 : uri.endsWith("=") ? 1 : 0);
            if (totalBytes > maxTotalBytes) {
                throw new Error(`Images are larger than ${maxTotalBytes} bytes together (${totalBytes} bytes with ${shownImageSource(source)}); shrink them or raise the PuppeteerGen option imageSources.maxTotalBytes`);
            }

            images.set(source, uri);
        }
    };

    await Promise.all(Array.from({ length: Math.min(IMAGE_SOURCE_LIMITS.concurrency, sources.size) }, worker));

    return images;
}

/**
 * The toHtml() document of a model without `component` objects whose images `resolveModelImages()` resolved: the
 * `modelHtml` export of the module PresentationRenderer.renderModelHtml() loads, so it can run in another thread.
 */
export function modelHtml(model: NormalizedPresentation, images: ReadonlyMap<string, DataUri>): HtmlPresentationDocument {
    return { html: writtenHtml(model, { components: new Map(), images }), pageSize: model.pageSize };
}
