// "@pdflapas/native" outside Bun and Node (the default condition): the public types, and factories that say what to use
// instead. The renderer itself is in library.ts, over the Rust library that bun.ts loads with bun:ffi and node.ts with koffi.
import type { DocumentRenderOptions, HtmlPresentationDocument, MissingFont, MissingFontPolicy, PresentationRenderer, TextBoxMeasurements } from "@pdflapas/model";

export { type MissingFont, MissingFontError, type MissingFontPolicy } from "@pdflapas/model";

/** The options of `createWasmRenderer` from @pdflapas/wasm that apply to a native library. */
export type NativeRendererOptions = {
    /** TTF/OTF/TTC font files, loaded once into the renderer; at least one. @pdflapas/wasm's `loadSystemFonts()` reads the system's. */
    fonts: readonly Uint8Array[];
    /** As in @pdflapas/wasm: `"error"` (default) throws on what the renderer skips, `"warn"` leaves it in `warnings()`. */
    onUnsupported?: "error" | "warn";
    /** As in @pdflapas/wasm: what to do when a text run asks for a face none of `fonts` provides. */
    onMissingFont?: MissingFontPolicy;
};

/**
 * What createNativeRenderer() returns: the WASM renderer's surface over the same Rust code, plus `close()`, which frees
 * the native memory (fonts included) without waiting for a garbage collection. A render is one synchronous FFI call:
 * it blocks the event loop for its length, as a WasmRenderer render does.
 */
export type NativeRenderer = PresentationRenderer & {
    /** A paginated (not profile) document's URLs load through `options.loadResource`, as in WasmRenderer.render(). */
    render(document: HtmlPresentationDocument, options?: DocumentRenderOptions): Promise<Uint8Array>;
    /** What the last render could not draw. */
    warnings(): string[];
    /** The font faces the last render asked for that none of the renderer's fonts provides. */
    missingFonts(): MissingFont[];
    /** As WasmRenderer.measureText(): a profile document's text boxes laid out as render() lays them out. */
    measureText(document: HtmlPresentationDocument): Promise<TextBoxMeasurements>;
    /** As WasmRenderer.componentDisplayList(): the display list of a profile document's components, as JSON. */
    componentDisplayList(document: HtmlPresentationDocument): string;
    /** As WasmRenderer.documentDisplayList(): the display list of a paginated document's pages, as JSON. */
    documentDisplayList(document: HtmlPresentationDocument, options?: DocumentRenderOptions): Promise<string>;
    /** Frees the renderer; later renders throw. */
    close(): void;
    [Symbol.dispose](): void;
};

export type NativeRendererPoolOptions = NativeRendererOptions & {
    /** Render threads, all sharing one copy of `fonts`, at most 256. Default: one per core but one, at most 8. */
    threads?: number;
};

/**
 * What createNativeRendererPool() returns: the surface of @pdflapas/wasm's WasmRendererPool. Renders run on threads in
 * the library, so `render()` does not block the event loop; only copying the HTML in and the PDF out does.
 */
export type NativeRendererPool = PresentationRenderer & {
    /** What the last render to finish could not draw; with several in flight, read the error of the one you need instead. */
    warnings(): string[];
    /** The font faces the last render to finish asked for that none of the fonts provides. */
    missingFonts(): MissingFont[];
    /** Stops the threads; queued and in-flight renders reject. */
    close(): Promise<void>;
    [Symbol.asyncDispose](): Promise<void>;
};

/** Thrown by the factories outside Bun and Node, and by Node's when koffi, which loads the library there, is missing. */
export class UnsupportedRuntimeError extends Error {
    readonly runtime: string;

    constructor(runtime: string, message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "UnsupportedRuntimeError";
        this.runtime = runtime;
    }
}

const NEEDS_BUN = "@pdflapas/native needs Bun (bun:ffi) or Node (koffi), which this runtime is not; use @pdflapas/wasm (createWasmRenderer / createWasmRendererPool) instead.";

export async function createNativeRenderer(_options: NativeRendererOptions): Promise<NativeRenderer> {
    throw new UnsupportedRuntimeError("unknown", NEEDS_BUN);
}

export async function createNativeRendererPool(_options: NativeRendererPoolOptions): Promise<NativeRendererPool> {
    throw new UnsupportedRuntimeError("unknown", NEEDS_BUN);
}
