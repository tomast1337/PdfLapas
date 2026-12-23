// The native library of @pdflapas/native, whichever FFI loaded it: where each platform's library is, and the renderer and
// pool over its C ABI (crates/pdf-ffi lib.rs, pool.rs). bun.ts loads it with bun:ffi, node.ts with koffi; each hands
// these the library's functions as a NativeLibrary.
import {
    assertHtmlPresentationDocument,
    type DocumentRenderOptions,
    type HtmlPresentationDocument,
    isProfileDocument,
    type MissingFont,
    type MissingFontPolicy,
    missingFontPolicy,
    reportMissingFonts,
    type TextBoxMeasurements,
    withDocumentResources,
} from "@pdflapas/model";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import type { NativeRenderer, NativeRendererOptions, NativeRendererPool, NativeRendererPoolOptions } from "./index";

/**
 * The C ABI's functions as an FFI calls them. `P` is a pointer as that FFI hands it over (bun:ffi a number, koffi a
 * bigint), `W` the `wake` it hands `pdflapas_pool_new`, `out` the `PdflapasBuffer` or `PdflapasCompletion` the library
 * writes; `usize` arguments are numbers.
 */
export type NativeSymbols<P, W> = {
    // eslint-disable-next-line pdflapas/no-nullable-return -- the C ABI's signature: a null pointer when it cannot allocate
    pdflapas_renderer_new: () => P | null;
    pdflapas_add_font: (handle: P, data: Uint8Array, length: number) => number;
    pdflapas_render: (handle: P, html: Uint8Array, length: number, out: BigUint64Array) => number;
    pdflapas_render_document: (handle: P, html: Uint8Array, length: number, width: number, height: number, out: BigUint64Array) => number;
    pdflapas_set_resources: (handle: P, baseUrl: Uint8Array | null, length: number, loader: number, out: BigUint64Array) => number;
    pdflapas_add_resource: (handle: P, entry: Uint8Array, entryLength: number, bytes: Uint8Array, length: number, out: BigUint64Array) => number;
    pdflapas_document_resources: (handle: P, html: Uint8Array, length: number, width: number, height: number, out: BigUint64Array) => number;
    pdflapas_measure_text: (handle: P, html: Uint8Array, length: number, out: BigUint64Array) => number;
    pdflapas_component_display_list: (handle: P, html: Uint8Array, length: number, out: BigUint64Array) => number;
    pdflapas_document_display_list: (handle: P, html: Uint8Array, length: number, width: number, height: number, out: BigUint64Array) => number;
    pdflapas_report: (handle: P, out: BigUint64Array) => number;
    pdflapas_last_error: (handle: P, out: BigUint64Array) => number;
    pdflapas_renderer_free: (handle: P) => void;
    // eslint-disable-next-line pdflapas/no-nullable-return -- the C ABI's signature: a null pointer for 0 threads
    pdflapas_pool_new: (threads: number, wake: W) => P | null;
    pdflapas_pool_add_font: (pool: P, data: Uint8Array, length: number) => number;
    pdflapas_pool_start: (pool: P) => number;
    pdflapas_pool_submit: (pool: P, id: number, html: Uint8Array, length: number) => number;
    pdflapas_pool_submit_document: (pool: P, id: number, html: Uint8Array, length: number, width: number, height: number) => number;
    pdflapas_pool_next: (pool: P, out: BigUint64Array) => number;
    pdflapas_pool_free: (pool: P) => void;
};

/** A loaded library: its functions, the copy-and-free of a buffer it handed over, and unloading it. */
export type NativeLibrary<P, W> = {
    readonly symbols: NativeSymbols<P, W>;
    /** Copies the buffer at `address` into JS memory and frees it in the library (`pdflapas_buffer_free`). */
    readonly take: (address: bigint, length: bigint) => Uint8Array;
    readonly close: () => void;
};

/** `PDFLAPAS_OK` in crates/pdf-ffi. */
const OK = 0;
/** `pdflapas_pool_next` wrote a completion. */
const COMPLETED = 1;
/** u64 fields of a `PdflapasCompletion`: id, status, then (ptr, len) of pdf, report and error. */
const COMPLETION_FIELDS = 8;
// Caps the default thread count. Threads share the font bytes, so the cap is not about memory as the WASM pool's is;
// past 8 the bench:load mix is bound by the event loop building the HTML, not by rendering.
const MAX_DEFAULT_POOL_THREADS = 8;
// Caps an explicit thread count: the library takes a u32, and each thread has an 8 MiB stack and its own parsed
// fonts, so a typo such as 100000 would exhaust memory or the process limit before the library could refuse it.
const MAX_POOL_THREADS = 256;
/** The platform packages of @pdflapas/native's optionalDependencies, by nativeTarget(). */
const NATIVE_TARGETS: ReadonlySet<string> = new Set(["linux-x64-gnu", "linux-arm64-gnu", "linux-x64-musl", "linux-arm64-musl", "darwin-arm64", "darwin-x64", "win32-x64-msvc"]);
/** The library in each platform package: `.so`, `.dylib` or `.dll`, as the OS names one (bun:ffi's `suffix`). */
const NATIVE_LIBRARY = `pdflapas_native.${process.platform === "darwin" ? "dylib" : process.platform === "win32" ? "dll" : "so"}`;
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

/** `pdflapas_report`'s JSON: `warnings()` and `missingFonts()` of crates/pdf-wasm. */
type Report = { readonly warnings: string[]; readonly missingFonts: readonly { readonly face: string; readonly used?: string; readonly objects: string[] }[] };

/**
 * The platform this process needs a library for, as the suffix of its package `@pdflapas/native-<target>`:
 * `linux-x64-gnu`, `linux-arm64-musl`, `darwin-arm64`, `win32-x64-msvc`, ... Only NATIVE_TARGETS have a package.
 * `platform`, `arch` and the Linux `libc` default to this process's.
 */
export function nativeTarget(platform: string = process.platform, arch: string = process.arch, libc?: "gnu" | "musl"): string {
    if (platform === "win32") {
        // Bun and Node for Windows are MSVC builds, and the library links the MSVC runtime statically (build-native.sh).
        return `win32-${arch}-msvc`;
    }

    if (platform !== "linux") {
        return `${platform}-${arch}`;
    }

    // Only a glibc process reports glibcVersionRuntime: how napi-rs and detect-libc tell musl apart. The declarations
    // type the report as a plain object.
    const { header } = process.report.getReport() as { header?: { glibcVersionRuntime?: string } };

    return `linux-${arch}-${libc ?? (header?.glibcVersionRuntime ? "gnu" : "musl")}`;
}

/** This platform's library, or why it could not be loaded: `message` is the error the factories throw. */
export type OpenedLibrary<P, W> = { readonly kind: "loaded"; readonly library: NativeLibrary<P, W> } | { readonly kind: "unsupported" | "missing" | "unloadable"; readonly message: string; readonly cause?: unknown };

/** Loads this platform's library from its package, an optional dependency of @pdflapas/native, with `load`. */
export function openLibrary<P, W>(load: (path: string) => NativeLibrary<P, W>): OpenedLibrary<P, W> {
    const target = nativeTarget();

    if (!NATIVE_TARGETS.has(target)) {
        return { kind: "unsupported", message: `@pdflapas/native has no library for ${target}, only for ${[...NATIVE_TARGETS].join(", ")}; use @pdflapas/wasm (createWasmRenderer / createWasmRendererPool) on this platform` };
    }

    const name = `@pdflapas/native-${target}`;
    let path: string;

    try {
        // In this repository the workspace links every platform package, and `npm run build:native` builds into it.
        path = createRequire(import.meta.url).resolve(`${name}/${NATIVE_LIBRARY}`);
    } catch (error) {
        return {
            kind: "missing",
            message: `${name}/${NATIVE_LIBRARY}, the library of @pdflapas/native for ${target}, is not installed: reinstall without --omit=optional or --no-optional (in this repository, \`npm run build:native\`), or use @pdflapas/wasm`,
            cause: error,
        };
    }

    try {
        return { kind: "loaded", library: load(path) };
    } catch (error) {
        return { kind: "unloadable", message: `${name} could not load ${path}; reinstall it, or use @pdflapas/wasm`, cause: error };
    }
}

/** The warnings and missing fonts of one render, from `pdflapas_report`'s JSON. */
function readReport(json: Uint8Array): { warnings: string[]; missingFonts: MissingFont[] } {
    // The library's own output, built by crates/pdf-ffi's report_json.
    const report = JSON.parse(DECODER.decode(json)) as Report;
    const missingFonts: MissingFont[] = [];

    for (const { face, used, objects } of report.missingFonts) {
        missingFonts.push({ face, objects, ...(used ? { usedFace: used } : {}) });
    }

    return { warnings: report.warnings, missingFonts };
}

/** What `onUnsupported: "error"` throws, as WasmRenderer does. */
function unsupportedError(warnings: readonly string[]): Error {
    return new Error(`The native renderer cannot draw everything in this presentation (pass { onUnsupported: "warn" } to render anyway):\n- ${warnings.join("\n- ")}`);
}

/** One renderer: each render is one synchronous FFI call that blocks the event loop, as a WasmRenderer render does. */
class NativeLibraryRenderer<P, W> implements NativeRenderer {
    readonly #library: NativeLibrary<P, W>;
    readonly #onUnsupported: "error" | "warn";
    readonly #onMissingFont: MissingFontPolicy;
    /** The `PdflapasBuffer` (`ptr`, `len`) every call writes its output to, reused. */
    readonly #out = new BigUint64Array(2);
    #handle: P | null;
    #warnings: string[] = [];
    #missingFonts: MissingFont[] = [];

    constructor(library: NativeLibrary<P, W>, handle: P, onUnsupported: "error" | "warn" = "error", onMissingFont?: MissingFontPolicy) {
        this.#library = library;
        this.#handle = handle;
        this.#onUnsupported = onUnsupported;
        this.#onMissingFont = missingFontPolicy(onMissingFont);
    }

    /**
     * Parses the profile HTML in Rust; out-of-profile or malformed HTML throws, naming slide, object and property. Images
     * must be data URIs. Any other HTML document is paginated (docs/BACKENDS.md "Paginated HTML documents"), its URLs
     * loaded through `options.loadResource` as WasmRenderer.render() loads them.
     */
    async render(document: HtmlPresentationDocument, options: DocumentRenderOptions = {}): Promise<Uint8Array> {
        assertHtmlPresentationDocument(document);
        const html = ENCODER.encode(document.html);
        const size = [Number(document.pageSize?.width), Number(document.pageSize?.height)] as const;
        const { symbols, take } = this.#library;
        const out = this.#out;

        // A failed render reports nothing of the one before, as WasmRenderer's warnings() and missingFonts() do.
        this.#warnings = [];
        this.#missingFonts = [];
        // One call into the library on the open renderer (the loader may close it between rounds): its output, or its error thrown.
        const call = (run: (handle: P) => number): Uint8Array => {
            const handle = this.#handle;

            if (handle === null) {
                throw new Error("This native renderer is closed; create another with createNativeRenderer()");
            }

            if (run(handle) !== OK) {
                symbols.pdflapas_last_error(handle, out);
                throw new Error(DECODER.decode(take(out[0] ?? 0n, out[1] ?? 0n)));
            }

            return take(out[0] ?? 0n, out[1] ?? 0n);
        };
        // The report is read with the PDF, before any await: another render on this renderer resets it.
        const withReport = (pdf: Uint8Array) => ({ pdf, report: readReport(call(handle => symbols.pdflapas_report(handle, out))) });
        const { pdf, report } = isProfileDocument(document.html)
            ? withReport(call(handle => symbols.pdflapas_render(handle, html, html.byteLength, out)))
            : await withDocumentResources(
                  {
                      setResources: (baseUrl, loader) => {
                          const base = baseUrl === undefined ? null : ENCODER.encode(baseUrl);

                          call(handle => symbols.pdflapas_set_resources(handle, base, base?.byteLength ?? 0, loader ? 1 : 0, out));
                      },
                      addResource: (kind, url, bytes) => {
                          const entry = ENCODER.encode(`${kind} ${url}`);

                          call(handle => symbols.pdflapas_add_resource(handle, entry, entry.byteLength, bytes, bytes.byteLength, out));
                      },
                      // The library's own output: a JSON array of strings.
                      documentResources: (_, width, height) => JSON.parse(DECODER.decode(call(handle => symbols.pdflapas_document_resources(handle, html, html.byteLength, width, height, out)))) as string[],
                  },
                  document.html,
                  size,
                  options,
                  "render",
                  () => withReport(call(handle => symbols.pdflapas_render_document(handle, html, html.byteLength, ...size, out))),
              );

        ({ warnings: this.#warnings, missingFonts: this.#missingFonts } = report);
        if (this.#warnings.length && this.#onUnsupported !== "warn") {
            throw unsupportedError(this.#warnings);
        }

        reportMissingFonts(this.#missingFonts, this.#onMissingFont);

        return pdf;
    }

    /**
     * Every text box of a profile document laid out as render() lays it out, its lines reported instead of drawn
     * (`measureText`, docs/CORE.md "Measuring text"). Its missing fonts are returned, not passed to `onMissingFont`.
     */
    async measureText(document: HtmlPresentationDocument): Promise<TextBoxMeasurements> {
        assertHtmlPresentationDocument(document);
        if (!isProfileDocument(document.html)) {
            throw new Error("measureText(): only a PdfLapas profile document (toHtml()) has text boxes to measure");
        }

        const html = ENCODER.encode(document.html);
        const { symbols } = this.#library;
        const out = this.#out;
        // `as`: the JSON is pdf-core's measure_text output, whose shape TextBoxMeasurements["boxes"] states.
        const { boxes } = JSON.parse(DECODER.decode(this.#reported(handle => symbols.pdflapas_measure_text(handle, html, html.byteLength, out)))) as Pick<TextBoxMeasurements, "boxes">;

        return { boxes, warnings: this.warnings(), missingFonts: this.missingFonts() };
    }

    /**
     * The display list of the document's components, laid out as render() lays them out, as JSON: what
     * @pdflapas/pdfkit draws components from. Read it with `readComponentDisplayList` from @pdflapas/model.
     */
    componentDisplayList(document: HtmlPresentationDocument): string {
        assertHtmlPresentationDocument(document);
        const html = ENCODER.encode(document.html);
        const { symbols } = this.#library;
        const out = this.#out;

        return DECODER.decode(this.#reported(handle => symbols.pdflapas_component_display_list(handle, html, html.byteLength, out)));
    }

    /**
     * The display list of a paginated (not profile) HTML document's pages, laid out as render() lays them out, as JSON:
     * what @pdflapas/pdfkit draws a paginated document from. Its URLs load through `options` as render()'s do. Read it
     * with `readDocumentDisplayList` from @pdflapas/model.
     */
    async documentDisplayList(document: HtmlPresentationDocument, options: DocumentRenderOptions = {}): Promise<string> {
        assertHtmlPresentationDocument(document);
        if (isProfileDocument(document.html)) {
            throw new Error("documentDisplayList(): a PdfLapas profile document has no pages to lay out: draw it with render(), or its components with componentDisplayList()");
        }

        const html = ENCODER.encode(document.html);
        const size = [Number(document.pageSize?.width), Number(document.pageSize?.height)] as const;
        const { symbols } = this.#library;
        const out = this.#out;
        const list = await withDocumentResources(
            {
                setResources: (baseUrl, loader) => {
                    const base = baseUrl === undefined ? null : ENCODER.encode(baseUrl);

                    this.#call(handle => symbols.pdflapas_set_resources(handle, base, base?.byteLength ?? 0, loader ? 1 : 0, out));
                },
                addResource: (kind, url, bytes) => {
                    const entry = ENCODER.encode(`${kind} ${url}`);

                    this.#call(handle => symbols.pdflapas_add_resource(handle, entry, entry.byteLength, bytes, bytes.byteLength, out));
                },
                // The library's own output: a JSON array of strings.
                documentResources: (_, width, height) => JSON.parse(DECODER.decode(this.#call(handle => symbols.pdflapas_document_resources(handle, html, html.byteLength, width, height, out)))) as string[],
            },
            document.html,
            size,
            options,
            "documentDisplayList",
            () => this.#reported(handle => symbols.pdflapas_document_display_list(handle, html, html.byteLength, ...size, out)),
        );

        return DECODER.decode(list);
    }

    /** `#call(run)`, its report kept for warnings() and missingFonts() (none if it fails), as WasmRenderer's binding keeps the last call's. */
    #reported(run: (handle: P) => number): Uint8Array {
        this.#warnings = [];
        this.#missingFonts = [];
        const output = this.#call(run);

        ({ warnings: this.#warnings, missingFonts: this.#missingFonts } = readReport(this.#call(handle => this.#library.symbols.pdflapas_report(handle, this.#out))));

        return output;
    }

    /** One call into the library on the open renderer: its output, or its error thrown. */
    #call(run: (handle: P) => number): Uint8Array {
        const handle = this.#handle;
        const { symbols, take } = this.#library;
        const out = this.#out;

        if (handle === null) {
            throw new Error("This native renderer is closed; create another with createNativeRenderer()");
        }

        if (run(handle) !== OK) {
            symbols.pdflapas_last_error(handle, out);
            throw new Error(DECODER.decode(take(out[0] ?? 0n, out[1] ?? 0n)));
        }

        return take(out[0] ?? 0n, out[1] ?? 0n);
    }

    warnings(): string[] {
        return [...this.#warnings];
    }

    missingFonts(): MissingFont[] {
        return [...this.#missingFonts];
    }

    close(): void {
        if (this.#handle !== null) {
            this.#library.symbols.pdflapas_renderer_free(this.#handle);
            this.#handle = null;
            this.#library.close();
        }
    }

    [Symbol.dispose](): void {
        this.close();
    }
}

/** Opens the library with `open` and loads the fonts into one renderer. */
export async function createLibraryRenderer<P, W>(options: NativeRendererOptions, open: () => OpenedLibrary<P, W>): Promise<NativeRenderer> {
    if (!options.fonts?.length) {
        throw new Error("createNativeRenderer() requires at least one font: pass { fonts: [Uint8Array, ...] } (@pdflapas/wasm's loadSystemFonts() reads the system's)");
    }

    const opened = open();

    if (opened.kind !== "loaded") {
        throw new Error(opened.message, "cause" in opened ? { cause: opened.cause } : {});
    }

    const library = opened.library;
    const handle = library.symbols.pdflapas_renderer_new();

    if (handle === null) {
        library.close();
        throw new Error("The native renderer could not be created");
    }

    const renderer = new NativeLibraryRenderer(library, handle, options.onUnsupported, options.onMissingFont);

    for (const [index, font] of options.fonts.entries()) {
        if (library.symbols.pdflapas_add_font(handle, font, font.byteLength) === 0) {
            renderer.close();
            throw new Error(`Font #${index} contains no usable font faces`);
        }
    }

    return renderer;
}

type PoolJob = { readonly resolve: (pdf: Uint8Array) => void; readonly reject: (error: unknown) => void };

/**
 * Render threads in the library behind one handle (crates/pdf-ffi/src/pool.rs). `render()` copies the HTML into the
 * library's queue and returns; a thread renders it; `drain()`, on the event loop, takes every finished job and settles
 * its promise. The runtime's FFI calls `drain()` when the library rings its `wake` (Bun), or a timer does (Node).
 */
class NativeLibraryPool<P, W> implements NativeRendererPool {
    readonly #library: NativeLibrary<P, W>;
    readonly #onUnsupported: "error" | "warn";
    readonly #onMissingFont: MissingFontPolicy;
    readonly #drainEveryMs: number;
    /** The `PdflapasCompletion` `pdflapas_pool_next` writes, reused. */
    readonly #completion = new BigUint64Array(COMPLETION_FIELDS);
    readonly #pending = new Map<number, PoolJob>();
    #handle: P | null;
    #nextId = 0;
    #inFlight: ReturnType<typeof setInterval> | undefined;
    #warnings: string[] = [];
    #missingFonts: MissingFont[] = [];

    constructor(library: NativeLibrary<P, W>, handle: P, drainEveryMs: number, onUnsupported: "error" | "warn" = "error", onMissingFont?: MissingFontPolicy) {
        this.#library = library;
        this.#handle = handle;
        this.#drainEveryMs = drainEveryMs;
        this.#onUnsupported = onUnsupported;
        this.#onMissingFont = missingFontPolicy(onMissingFont);
    }

    /** Queues the document for the first free thread; rejects with the error a NativeRenderer throws for it. */
    async render(document: HtmlPresentationDocument): Promise<Uint8Array> {
        assertHtmlPresentationDocument(document);
        if (this.#handle === null) {
            throw new Error("This native renderer pool is closed; create another with createNativeRendererPool()");
        }

        const html = ENCODER.encode(document.html);
        const id = this.#nextId++;
        // A paginated document has no loader here, as in WasmRendererPool: its URLs fail the render.
        const queued = isProfileDocument(document.html)
            ? this.#library.symbols.pdflapas_pool_submit(this.#handle, id, html, html.byteLength)
            : this.#library.symbols.pdflapas_pool_submit_document(this.#handle, id, html, html.byteLength, Number(document.pageSize?.width), Number(document.pageSize?.height));

        if (queued !== OK) {
            throw new Error("The native renderer pool could not queue this document");
        }

        // While renders are in flight this timer keeps the process alive (neither a threadsafe JSCallback nor polling
        // does) and drains the queue: under Bun as a safety net should a wake-up ever be lost, under Node as the only way.
        this.#inFlight ??= setInterval(() => this.drain(), this.#drainEveryMs);

        return new Promise((resolve, reject) => {
            this.#pending.set(id, { resolve, reject });
        });
    }

    /**
     * Settles the oldest finished job and, if it got one, comes back for the next in a later macrotask, as a worker's
     * messages arrive one per task: settling a whole batch at once would run every caller's continuation before any timer
     * or I/O. Called by the library's wake-up and the in-flight timer; never throws.
     */
    drain(): void {
        if (this.#handle === null || this.#library.symbols.pdflapas_pool_next(this.#handle, this.#completion) !== COMPLETED) {
            if (this.#pending.size === 0) {
                clearInterval(this.#inFlight);
                this.#inFlight = undefined;
            }

            return;
        }

        setImmediate(() => this.drain());
        const { take } = this.#library;
        const [id = 0n, status = 0n, pdfAt = 0n, pdfLength = 0n, reportAt = 0n, reportLength = 0n, errorAt = 0n, errorLength = 0n] = this.#completion;
        const pdf = take(pdfAt, pdfLength);
        const report = readReport(take(reportAt, reportLength));
        const message = DECODER.decode(take(errorAt, errorLength));
        const job = this.#pending.get(Number(id));

        this.#pending.delete(Number(id));
        ({ warnings: this.#warnings, missingFonts: this.#missingFonts } = report);
        if (job === undefined) {
            return;
        }

        if (status !== BigInt(OK)) {
            job.reject(new Error(message));
        } else if (report.warnings.length && this.#onUnsupported !== "warn") {
            job.reject(unsupportedError(report.warnings));
        } else {
            try {
                reportMissingFonts(report.missingFonts, this.#onMissingFont);
                job.resolve(pdf);
            } catch (error) {
                job.reject(error);
            }
        }
    }

    /** What the last render to finish could not draw; with several in flight, read the error of the one you need instead. */
    warnings(): string[] {
        return [...this.#warnings];
    }

    /** The font faces the last render to finish asked for that none of the fonts provides. */
    missingFonts(): MissingFont[] {
        return [...this.#missingFonts];
    }

    /** Stops the threads (renders in flight finish first, queued ones are dropped); pending renders reject. */
    async close(): Promise<void> {
        if (this.#handle === null) {
            return;
        }

        // Joins the threads: no wake-up comes after this.
        this.#library.symbols.pdflapas_pool_free(this.#handle);
        this.#handle = null;
        this.#library.close();
        clearInterval(this.#inFlight);
        this.#inFlight = undefined;
        const closed = new Error("The native renderer pool was closed before this document rendered");

        for (const job of this.#pending.values()) {
            job.reject(closed);
        }

        this.#pending.clear();
    }

    async [Symbol.asyncDispose](): Promise<void> {
        await this.close();
    }
}

/** How a runtime runs a pool: the `wake` it hands `pdflapas_pool_new` to call `drain` (or null to poll), and how often to drain. */
export type PoolDrain<W> = { readonly drainEveryMs: number; readonly wake: (drain: () => void) => W };

/**
 * Starts `threads` render threads in the library behind one handle, the font files read once and shared by every
 * thread. `render()` returns at once and resolves on the event loop when a thread has drawn the PDF.
 */
export async function createLibraryPool<P, W>(options: NativeRendererPoolOptions, open: () => OpenedLibrary<P, W>, drain: PoolDrain<W>): Promise<NativeRendererPool> {
    if (!options.fonts?.length) {
        throw new Error("createNativeRendererPool() requires at least one font: pass { fonts: [Uint8Array, ...] } (@pdflapas/wasm's loadSystemFonts() reads the system's)");
    }

    // One thread per core but one, which is left to the event loop that builds the HTML.
    const threads = options.threads ?? Math.max(1, Math.min(availableParallelism() - 1, MAX_DEFAULT_POOL_THREADS));

    if (!Number.isInteger(threads) || threads < 1 || threads > MAX_POOL_THREADS) {
        throw new Error(`createNativeRendererPool() needs a positive integer number of threads, at most ${MAX_POOL_THREADS}, got ${threads}`);
    }

    const opened = open();

    if (opened.kind !== "loaded") {
        throw new Error(opened.message, "cause" in opened ? { cause: opened.cause } : {});
    }

    const library = opened.library;
    let pool: NativeLibraryPool<P, W> | undefined;
    const handle = library.symbols.pdflapas_pool_new(
        threads,
        drain.wake(() => pool?.drain()),
    );

    if (handle === null) {
        library.close();
        throw new Error("The native renderer pool could not be created");
    }

    pool = new NativeLibraryPool(library, handle, drain.drainEveryMs, options.onUnsupported, options.onMissingFont);
    for (const [index, font] of options.fonts.entries()) {
        if (library.symbols.pdflapas_pool_add_font(handle, font, font.byteLength) === 0) {
            await pool.close();
            throw new Error(`Font #${index} contains no usable font faces`);
        }
    }

    if (library.symbols.pdflapas_pool_start(handle) !== OK) {
        await pool.close();
        throw new Error(`The native renderer pool could not start ${threads} threads`);
    }

    return pool;
}
