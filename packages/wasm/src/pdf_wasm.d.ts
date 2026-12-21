/* tslint:disable */
/* eslint-disable */

/**
 * A run face no registered font provides (`pdf_core::MissingFont`).
 */
export class MissingFont {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly face: string;
    /**
     * `slide <n> '<object name>'` of each object asking for the face, sorted.
     */
    readonly objects: string[];
    /**
     * The fallback face Latin text was drawn in, when one is registered.
     */
    readonly used: string | undefined;
}

export class Renderer {
    free(): void;
    [Symbol.dispose](): void;
    addFont(data: Uint8Array | number[]): number;
    /**
     * Adds the bytes loaded for the resource `kind` (`image`, `stylesheet` or `font`) at `url`, an absolute URL
     * `documentResources` listed.
     */
    addResource(kind: string, url: string, bytes: Uint8Array | number[]): void;
    /**
     * The display list of every component of a PdfLapas HTML profile document, as JSON (docs/COMPONENTS.md
     * "Display list"): what `@pdflapas/pdfkit` draws components from.
     */
    componentDisplayList(html: string): string;
    /**
     * The display list of an HTML document's pages, laid out as `renderDocument` lays them out, as JSON
     * (docs/COMPONENTS.md "Display list"): what `@pdflapas/pdfkit` draws a paginated document from.
     */
    documentDisplayList(html: string, width: number, height: number): string;
    /**
     * The resources an HTML document names that `addResource` has not added, each `"<kind> <url>"` with its absolute
     * URL, in the order to load them; empty without a loader.
     */
    documentResources(html: string, width: number, height: number): string[];
    /**
     * Every text box of a PdfLapas HTML profile document laid out as `renderHtml` lays it out, its lines reported
     * instead of drawn, as JSON (`measureText`, docs/CORE.md "Measuring text").
     */
    measureText(html: string): string;
    /**
     * The run faces of the last render no registered font provides.
     */
    missingFonts(): MissingFont[];
    constructor();
    /**
     * Renders an HTML document that is not a profile document, split into pages: `width` by `height` inches unless its
     * `@page` rule sets a size (docs/BACKENDS.md "Paginated HTML documents (WASM)").
     */
    renderDocument(html: string, width: number, height: number): Uint8Array;
    /**
     * Renders a PdfLapas HTML profile document (`toHtml().html`).
     */
    renderHtml(html: string): Uint8Array;
    /**
     * Starts the resources of the next `renderDocument`s over: relative URLs resolve against `base_url`, an absolute
     * URL; with `loader` the URLs a document names are drawn from the bytes `addResource` adds, without it a document
     * loads no file or URL.
     */
    setResources(base_url: string | null | undefined, loader: boolean): void;
    warnings(): string[];
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_get_missingfont_face: (a: number, b: number) => void;
    readonly __wbg_get_missingfont_objects: (a: number, b: number) => void;
    readonly __wbg_get_missingfont_used: (a: number, b: number) => void;
    readonly __wbg_missingfont_free: (a: number, b: number) => void;
    readonly __wbg_renderer_free: (a: number, b: number) => void;
    readonly renderer_addFont: (a: number, b: number, c: number) => number;
    readonly renderer_addResource: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly renderer_componentDisplayList: (a: number, b: number, c: number, d: number) => void;
    readonly renderer_documentDisplayList: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly renderer_documentResources: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly renderer_measureText: (a: number, b: number, c: number, d: number) => void;
    readonly renderer_missingFonts: (a: number, b: number) => void;
    readonly renderer_new: () => number;
    readonly renderer_renderDocument: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly renderer_renderHtml: (a: number, b: number, c: number, d: number) => void;
    readonly renderer_setResources: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly renderer_warnings: (a: number, b: number) => void;
    readonly Servo_NumericType_MatchesAngle: (a: number) => number;
    readonly Servo_NumericType_MatchesLength: (a: number) => number;
    readonly Servo_NumericType_MatchesLengthPercentage: (a: number) => number;
    readonly Servo_NumericType_MatchesPercentage: (a: number) => number;
    readonly Servo_NumericType_MatchesNumber: (a: number) => number;
    readonly __wbindgen_export: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export3: (a: number, b: number) => void;
    readonly __wbindgen_export4: (a: number, b: number) => number;
    readonly __wbindgen_export5: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export6: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
