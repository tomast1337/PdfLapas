// Browser-safe WASM text renderer ("@pdflapas/wasm" under the browser/default conditions).
// Must not load node:* modules, puppeteer or jsdom (enforced by tests/wasm.test.ts and scripts/build.ts).
import { assertHtmlPresentationDocument, type HtmlPresentationDocument, isProfileDocument, type MissingFont, type MissingFontPolicy, type ModelHtmlRequest, missingFontPolicy, type PresentationRenderer, reportMissingFonts } from "@pdflapas/model";
import init, { Renderer } from "./pdf_wasm.js";

export { type MissingFont, MissingFontError, type MissingFontPolicy } from "@pdflapas/model";

/** One entry of the binding's `missingFonts()`: a wasm-owned object, released with `free()`. */
export type MissingFontBinding = {
    readonly face: string;
    readonly used?: string | undefined;
    readonly objects: string[];
    free(): void;
};

/** The wasm-bindgen surface the loader relies on; tests/wasm.test.ts checks the generated class against it. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- a class implements this contract
export interface TextPdfBinding {
    addFont(data: Uint8Array): number;
    renderHtml(html: string): Uint8Array;
    renderDocument(html: string, widthIn: number, heightIn: number): Uint8Array;
    setResources(baseUrl: string | undefined, loader: boolean): void;
    addResource(kind: string, url: string, bytes: Uint8Array): void;
    documentResources(html: string, widthIn: number, heightIn: number): string[];
    componentDisplayList(html: string): string;
    warnings(): string[];
    missingFonts(): MissingFontBinding[];
    free(): void;
}

/** Where to load `pdf_wasm_bg.wasm` from; a subset of wasm-bindgen's `InitInput` without DOM-only types. */
export type WasmSource = URL | string | Response | ArrayBuffer | ArrayBufferView | WebAssembly.Module;

export type WasmRendererOptions = {
    /** TTF/OTF/TTC font files. WASM cannot see system fonts; at least one is required. */
    fonts: readonly Uint8Array[];
    /** The `pdf_wasm_bg.wasm` module: a URL, bytes, a Response or a compiled module. Defaults to the file next to this module. */
    wasm?: WasmSource | Promise<WasmSource>;
    /**
     * What to do when the renderer skips something it cannot draw; each skip is one line of
     * `warnings()`. `"error"` (default) throws and lists them; `"warn"` returns the PDF and leaves
     * the list in `warnings()`.
     */
    onUnsupported?: "error" | "warn";
    /**
     * What to do when a text run asks for a face none of `fonts` provides, neither the face nor its metric-compatible
     * alias (Calibri -> Carlito, Arial -> Liberation Sans, ...): `"warn"` (default), `"throw"` (`MissingFontError`),
     * `"ignore"`, or a function receiving the list. Not part of `onUnsupported`: the text is drawn, in a fallback face.
     */
    onMissingFont?: MissingFontPolicy;
};

export type WasmRendererPoolOptions = Omit<WasmRendererOptions, "wasm"> & {
    /**
     * Worker threads, each with its own renderer and its own copy of `fonts` in WASM memory (about 330 MB of RSS per worker with
     * `loadSystemFonts()`'s default set, less with only the faces the decks use). Default: one per core but one, at most 8.
     */
    workers?: number;
    /**
     * `true`: `toPdf()` posts the deck's model to a worker, which builds the HTML there (#614): about 1 ms less CPU per
     * request on the calling thread, for about 30-50 MB more RSS per worker (each loads the HTML builder). Default
     * `false`: the HTML is built on the calling thread and the workers never load the builder.
     */
    buildHtmlInWorkers?: boolean;
};

/** What createWasmRendererPool() returns (Node/Bun): a renderer whose renders run in worker threads. */
export type WasmRendererPool = PresentationRenderer & {
    /** Builds the HTML from the model in a worker, then renders it there; toPdf() uses it when present (#614). Only with `buildHtmlInWorkers: true`. */
    renderModelHtml?: (request: ModelHtmlRequest) => Promise<Uint8Array>;
    /** What the last render to finish could not draw; with several in flight, read the error of the one you need instead. */
    warnings(): string[];
    /** The font faces the last render to finish asked for that none of the fonts provides. */
    missingFonts(): MissingFont[];
    /** Terminates the workers; queued and in-flight renders reject. */
    close(): Promise<void>;
    [Symbol.asyncDispose](): Promise<void>;
};

/** What a paginated document's `loadResource` is asked to load: an `<img>` or `url()` image, a linked or imported stylesheet, an `@font-face` font. */
export type DocumentResourceKind = "image" | "stylesheet" | "font";

/** How WasmRenderer.render() draws a paginated (not profile) HTML document's URLs. */
export type DocumentRenderOptions = {
    /** Absolute URL relative URLs resolve against, unless the document's `<base href>` says otherwise (resolved against it). */
    baseUrl?: string;
    /**
     * Returns the bytes at `url`, an absolute URL, or nothing. Without it, a document loads no file or URL. The renderer
     * never fetches anything itself; a URL the loader returns nothing for, or throws for, fails the render.
     */
    // eslint-disable-next-line pdflapas/no-nullable-return -- the caller's loader: nothing is its plain "not found", which render() refuses with the URL
    loadResource?: (url: string, kind: DocumentResourceKind) => Promise<Uint8Array | undefined> | Uint8Array | undefined;
};

/**
 * What one render() loads through `loadResource` at most; past any limit render() throws naming it. Loaded images also
 * pass the pixel limits a data URI does (IMAGE_PIXEL_LIMITS), their format read from the bytes; fonts must be TrueType or
 * OpenType files, as `fonts` must.
 */
export const DOCUMENT_RESOURCE_LIMITS = {
    /** URLs loaded. */
    maxResources: 256,
    /** Bytes of one resource. */
    maxResourceBytes: 50 * 1024 * 1024,
    /** Bytes of all resources together. */
    maxTotalBytes: 128 * 1024 * 1024,
    /** Rounds of loading: the document's own URLs, then each level of stylesheets that loaded stylesheets import. */
    maxStylesheetDepth: 8,
} as const;

export type SystemFontOptions = {
    /** Directories searched recursively. Defaults to the platform's system and user font directories. */
    dirs?: readonly string[];
    /** Font file basenames to load. Defaults to the metric-compatible fallback set and the Office faces they stand in for. */
    match?: RegExp;
};

/**
 * PDF backend in WebAssembly instead of Chromium: renders the PdfLapas HTML profile document
 * `toHtml()` returns (docs/HTML_PROFILE.md), and paginates any other HTML document (docs/BACKENDS.md
 * "Rendering your own HTML").
 */
export class WasmRenderer implements PresentationRenderer {
    readonly #binding: TextPdfBinding;
    readonly #onUnsupported: "error" | "warn";
    readonly #onMissingFont: MissingFontPolicy;

    constructor(binding: TextPdfBinding, onUnsupported: "error" | "warn" = "error", onMissingFont?: MissingFontPolicy) {
        this.#binding = binding;
        this.#onUnsupported = onUnsupported;
        this.#onMissingFont = missingFontPolicy(onMissingFont);
    }

    /**
     * Parses the profile HTML in WebAssembly; out-of-profile or malformed HTML throws, naming slide, object and property.
     * HTML without `<meta name="pdflapas-profile">` is laid out and split into pages, `pageSize` being the page size when
     * its `@page` rule sets none; what the renderer does not draw throws, naming element and property. Its images are data
     * URIs, or URLs `options.loadResource` loads, as are its stylesheets and fonts (docs/BACKENDS.md "Loading resources").
     * A profile document loads nothing and ignores `options`.
     */
    async render(document: HtmlPresentationDocument, options: DocumentRenderOptions = {}): Promise<Uint8Array> {
        assertHtmlPresentationDocument(document);
        const { baseUrl, loadResource } = options;

        if (loadResource !== undefined && typeof loadResource !== "function") {
            throw new TypeError("render(): options.loadResource must be a function (url, kind) => Promise<Uint8Array | undefined>");
        }

        const { html } = document;
        const [width, height] = [Number(document.pageSize?.width), Number(document.pageSize?.height)];
        // The binding's resources are set and added again right before each call into it, with no await between, so
        // renders interleaving on one renderer never see each other's.
        const loaded: [DocumentResourceKind, string, Uint8Array][] = [];
        const setResources = (): void => {
            this.#binding.setResources(baseUrl, loadResource !== undefined);

            for (const [kind, url, bytes] of loaded) {
                this.#binding.addResource(kind, url, bytes);
            }
        };
        let pdf: Uint8Array;

        if (isProfileDocument(html)) {
            pdf = this.#binding.renderHtml(html);
        } else {
            let total = 0;

            for (let round = 0; loadResource !== undefined; round++) {
                setResources();
                const wanted = this.#binding.documentResources(html, width, height);

                if (wanted.length === 0) {
                    break;
                }

                if (round === DOCUMENT_RESOURCE_LIMITS.maxStylesheetDepth) {
                    throw new Error(`render(): stylesheets import stylesheets more than ${DOCUMENT_RESOURCE_LIMITS.maxStylesheetDepth} levels deep (DOCUMENT_RESOURCE_LIMITS.maxStylesheetDepth); next: ${wanted[0]}`);
                }

                if (loaded.length + wanted.length > DOCUMENT_RESOURCE_LIMITS.maxResources) {
                    throw new Error(`render(): the document names more than ${DOCUMENT_RESOURCE_LIMITS.maxResources} resources (DOCUMENT_RESOURCE_LIMITS.maxResources)`);
                }

                // All of a round at once; applied in the order listed, so the PDF does not depend on which loads first.
                const results = await Promise.all(
                    wanted.map(async entry => {
                        const space = entry.indexOf(" ");
                        const kind = entry.slice(0, space) as DocumentResourceKind;
                        const url = entry.slice(space + 1);
                        let bytes: unknown;

                        try {
                            bytes = await loadResource(url, kind);
                        } catch (error) {
                            throw new Error(`render(): loadResource failed for the ${kind} ${url}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
                        }

                        return [kind, url, bytes] as const;
                    }),
                );

                for (const [kind, url, bytes] of results) {
                    if (bytes === undefined || bytes === null) {
                        throw new Error(`render(): loadResource returned nothing for the ${kind} ${url}, which the document needs`);
                    }

                    if (!(bytes instanceof Uint8Array)) {
                        throw new TypeError(`render(): loadResource must return a Uint8Array or nothing; it returned ${typeof bytes} for the ${kind} ${url}`);
                    }

                    if (bytes.byteLength > DOCUMENT_RESOURCE_LIMITS.maxResourceBytes) {
                        throw new Error(`render(): the ${kind} ${url} is ${bytes.byteLength} bytes, over the limit of ${DOCUMENT_RESOURCE_LIMITS.maxResourceBytes} (DOCUMENT_RESOURCE_LIMITS.maxResourceBytes)`);
                    }

                    total += bytes.byteLength;

                    if (total > DOCUMENT_RESOURCE_LIMITS.maxTotalBytes) {
                        throw new Error(`render(): the document's resources are over ${DOCUMENT_RESOURCE_LIMITS.maxTotalBytes} bytes together at the ${kind} ${url} (DOCUMENT_RESOURCE_LIMITS.maxTotalBytes)`);
                    }

                    // A copy: the caller may reuse its buffer while a later round loads.
                    loaded.push([kind, url, new Uint8Array(bytes)]);
                }
            }

            setResources();

            try {
                pdf = this.#binding.renderDocument(html, width, height);
            } finally {
                // Frees the loaded bytes in WASM memory.
                this.#binding.setResources(undefined, false);
            }
        }

        const skipped = this.#binding.warnings();

        if (skipped.length && this.#onUnsupported !== "warn") {
            throw new Error(`The WASM renderer cannot draw everything in this presentation (pass { onUnsupported: "warn" } to render anyway):\n- ${skipped.join("\n- ")}`);
        }

        reportMissingFonts(this.missingFonts(), this.#onMissingFont);

        return pdf;
    }

    /**
     * The display list of the document's components, laid out as render() lays them out, as JSON: what
     * @pdflapas/pdfkit draws components from. Read it with `readComponentDisplayList` from @pdflapas/model.
     */
    componentDisplayList(document: HtmlPresentationDocument): string {
        assertHtmlPresentationDocument(document);

        return this.#binding.componentDisplayList(document.html);
    }

    /** Frees the renderer's WebAssembly memory, its fonts included; it cannot be used afterwards. */
    close(): void {
        this.#binding.free();
    }

    /** What the last render could not draw. */
    warnings(): string[] {
        return this.#binding.warnings();
    }

    /** The font faces the last render asked for that none of the renderer's fonts provides. */
    missingFonts(): MissingFont[] {
        const missing: MissingFont[] = [];

        for (const entry of this.#binding.missingFonts()) {
            const { face, used, objects } = entry;

            entry.free();
            missing.push({ face, objects, ...(used ? { usedFace: used } : {}) });
        }

        return missing;
    }
}

export async function createWasmRenderer(options: WasmRendererOptions): Promise<WasmRenderer> {
    if (!options.fonts?.length) {
        throw new Error("createWasmRenderer() requires at least one font: pass { fonts: [Uint8Array, ...] } (Node/Bun: await loadSystemFonts())");
    }

    await init({ module_or_path: options.wasm ?? new URL("./pdf_wasm_bg.wasm", import.meta.url) });
    const binding: TextPdfBinding = new Renderer();

    for (const [index, font] of options.fonts.entries()) {
        if (binding.addFont(font) === 0) {
            throw new Error(`Font #${index} contains no usable font faces`);
        }
    }

    return new WasmRenderer(binding, options.onUnsupported, options.onMissingFont);
}

export async function createWasmRendererPool(_options: WasmRendererPoolOptions): Promise<WasmRendererPool> {
    throw new Error("createWasmRendererPool() starts worker threads and is only available under Node/Bun; in a browser use createWasmRenderer(), in a Web Worker to keep the page responsive");
}

export async function loadSystemFonts(_options?: SystemFontOptions): Promise<Uint8Array[]> {
    throw new Error("loadSystemFonts() reads the filesystem and is only available under Node/Bun; in a browser pass font bytes to createWasmRenderer({ fonts })");
}
