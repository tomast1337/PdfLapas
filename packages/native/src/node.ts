// "@pdflapas/native" under Node (the node condition): the Rust renderer (crates/pdf-ffi) loaded with koffi, a dependency
// imported on the first factory call, so importing this entry works without it. Same surface, options and
// errors as the Bun entry; the renderer and pool are in library.ts, shared with it.
//
// shortcut: koffi until node:ffi leaves Experimental (https://nodejs.org/api/ffi.html, Node 26.1+, Stability 1); then
// load the library with node:ffi here and drop the koffi dependency (#612 phase 4). node:ffi has
// dlopen(path, { fn: { arguments: [...], return } }), suffix and toArrayBuffer(ptr, len, copy), so `opener` below maps
// almost 1:1. Its registerCallback callback must also run on the thread that created it, so the pool keeps polling as
// it does here. node:ffi is disabled under the Permission Model unless the process runs with --allow-ffi.
import { createLibraryPool, createLibraryRenderer, type NativeLibrary, openLibrary, type OpenedLibrary } from "./library";
import { type NativeRenderer, type NativeRendererOptions, type NativeRendererPool, type NativeRendererPoolOptions, UnsupportedRuntimeError } from "./index";

export type { MissingFont, MissingFontPolicy, NativeRenderer, NativeRendererOptions, NativeRendererPool, NativeRendererPoolOptions } from "./index";
export { MissingFontError, UnsupportedRuntimeError } from "./index";
export { nativeTarget } from "./library";

// koffi runs a callback a foreign thread calls on the main thread and blocks that thread until it has run, so a pool
// thread ringing `wake` while close() joins it in pdflapas_pool_free would deadlock. The pool passes no `wake` and
// drains on this timer while renders are in flight: at most this much latency per render, an idle event loop otherwise.
const POLL_MS = 1;

/** Loads this platform's library with koffi, imported now: a missing koffi is an UnsupportedRuntimeError. */
async function opener(): Promise<() => OpenedLibrary<bigint, null>> {
    let koffi: typeof import("koffi").default;

    try {
        koffi = (await import("koffi")).default;
    } catch (error) {
        throw new UnsupportedRuntimeError(
            "node",
            "@pdflapas/native on Node loads its library with koffi, which could not be loaded (not installed, or no build of it for this platform): reinstall @pdflapas/native without --omit=optional or --no-optional, or use @pdflapas/wasm (createWasmRenderer / createWasmRendererPool)",
            { cause: error },
        );
    }

    return () =>
        openLibrary(path => {
            const library = koffi.load(path);
            // The C ABI of crates/pdf-ffi (lib.rs, pool.rs). Pointers are koffi's bigints; a TypedArray passed as a
            // pointer is its own memory, so the library writes `out` in place.
            const free = library.func("void pdflapas_buffer_free(void *ptr, size_t len)");

            return {
                symbols: {
                    pdflapas_renderer_new: library.func("void *pdflapas_renderer_new()"),
                    pdflapas_add_font: library.func("uint32_t pdflapas_add_font(void *handle, const uint8_t *data, size_t len)"),
                    pdflapas_render: library.func("int32_t pdflapas_render(void *handle, const uint8_t *html, size_t len, void *out)"),
                    pdflapas_render_document: library.func("int32_t pdflapas_render_document(void *handle, const uint8_t *html, size_t len, float width, float height, void *out)"),
                    pdflapas_set_resources: library.func("int32_t pdflapas_set_resources(void *handle, const uint8_t *base_url, size_t len, int32_t loader, void *out)"),
                    pdflapas_add_resource: library.func("int32_t pdflapas_add_resource(void *handle, const uint8_t *entry, size_t entry_len, const uint8_t *bytes, size_t len, void *out)"),
                    pdflapas_document_resources: library.func("int32_t pdflapas_document_resources(void *handle, const uint8_t *html, size_t len, float width, float height, void *out)"),
                    pdflapas_measure_text: library.func("int32_t pdflapas_measure_text(void *handle, const uint8_t *html, size_t len, void *out)"),
                    pdflapas_component_display_list: library.func("int32_t pdflapas_component_display_list(void *handle, const uint8_t *html, size_t len, void *out)"),
                    pdflapas_document_display_list: library.func("int32_t pdflapas_document_display_list(void *handle, const uint8_t *html, size_t len, float width, float height, void *out)"),
                    pdflapas_report: library.func("int32_t pdflapas_report(void *handle, void *out)"),
                    pdflapas_last_error: library.func("int32_t pdflapas_last_error(void *handle, void *out)"),
                    pdflapas_renderer_free: library.func("void pdflapas_renderer_free(void *handle)"),
                    pdflapas_pool_new: library.func("void *pdflapas_pool_new(uint32_t threads, void *wake)"),
                    pdflapas_pool_add_font: library.func("uint32_t pdflapas_pool_add_font(void *pool, const uint8_t *data, size_t len)"),
                    pdflapas_pool_start: library.func("int32_t pdflapas_pool_start(void *pool)"),
                    pdflapas_pool_submit: library.func("int32_t pdflapas_pool_submit(void *pool, uint64_t id, const uint8_t *html, size_t len)"),
                    pdflapas_pool_submit_document: library.func("int32_t pdflapas_pool_submit_document(void *pool, uint64_t id, const uint8_t *html, size_t len, float width, float height)"),
                    pdflapas_pool_next: library.func("int32_t pdflapas_pool_next(void *pool, void *out)"),
                    pdflapas_pool_free: library.func("void pdflapas_pool_free(void *pool)"),
                },
                take: (address, length) => {
                    const bytes = length === 0n ? new Uint8Array() : new Uint8Array(koffi.view(address, Number(length))).slice();

                    free(address, length);

                    return bytes;
                },
                close: () => library.unload(),
            };
        });
}

/** Loads the platform's library and the fonts into one renderer. */
export async function createNativeRenderer(options: NativeRendererOptions): Promise<NativeRenderer> {
    return createLibraryRenderer(options, await opener());
}

/**
 * Starts `threads` render threads in the library behind one handle, the font files read once and shared by every
 * thread. `render()` returns at once and resolves on the event loop when a thread has drawn the PDF.
 */
export async function createNativeRendererPool(options: NativeRendererPoolOptions): Promise<NativeRendererPool> {
    return createLibraryPool(options, await opener(), { drainEveryMs: POLL_MS, wake: () => null });
}
