// "@pdflapas/native" under Bun: the Rust renderer (crates/pdf-ffi, pdf-core) as a native library loaded with bun:ffi.
// Same surface, options and errors as @pdflapas/wasm's WasmRenderer and WasmRendererPool; the renderer and pool are in
// library.ts, shared with the Node entry.
import { dlopen, FFIType, JSCallback, type Pointer, toArrayBuffer } from "bun:ffi";
import { createLibraryPool, createLibraryRenderer, type NativeLibrary, openLibrary, type OpenedLibrary } from "./library";
import type { NativeRenderer, NativeRendererOptions, NativeRendererPool, NativeRendererPoolOptions } from "./index";

export type { MissingFont, MissingFontPolicy, NativeRenderer, NativeRendererOptions, NativeRendererPool, NativeRendererPoolOptions } from "./index";
export { MissingFontError, UnsupportedRuntimeError } from "./index";
export { nativeTarget } from "./library";

/** The C ABI of crates/pdf-ffi (lib.rs, pool.rs). `usize` is `u64`: every target is 64-bit. */
const SYMBOLS = {
    pdflapas_renderer_new: { args: [], returns: FFIType.ptr },
    pdflapas_add_font: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.u32 },
    pdflapas_render: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
    pdflapas_render_document: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.f32, FFIType.f32, FFIType.ptr], returns: FFIType.i32 },
    pdflapas_set_resources: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
    pdflapas_add_resource: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
    pdflapas_document_resources: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.f32, FFIType.f32, FFIType.ptr], returns: FFIType.i32 },
    pdflapas_measure_text: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
    pdflapas_component_display_list: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
    pdflapas_document_display_list: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.f32, FFIType.f32, FFIType.ptr], returns: FFIType.i32 },
    pdflapas_report: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    pdflapas_last_error: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    pdflapas_buffer_free: { args: [FFIType.ptr, FFIType.u64], returns: FFIType.void },
    pdflapas_renderer_free: { args: [FFIType.ptr], returns: FFIType.void },
    pdflapas_pool_new: { args: [FFIType.u32, FFIType.function], returns: FFIType.ptr },
    pdflapas_pool_add_font: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.u32 },
    pdflapas_pool_start: { args: [FFIType.ptr], returns: FFIType.i32 },
    pdflapas_pool_submit: { args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
    pdflapas_pool_submit_document: { args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.f32, FFIType.f32], returns: FFIType.i32 },
    pdflapas_pool_next: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    pdflapas_pool_free: { args: [FFIType.ptr], returns: FFIType.void },
} as const;

// The wake-up rings `drain()`; this timer is only the safety net should one ever be lost.
const IN_FLIGHT_DRAIN_MS = 1000;

/** Loads this platform's library with bun:ffi. */
function open(): OpenedLibrary<Pointer | bigint, Pointer | JSCallback> {
    return openLibrary(path => {
        const library = dlopen(path, SYMBOLS);

        return {
            symbols: library.symbols,
            take: (address, length) => {
                // A Rust pointer; Number keeps every 48-bit user-space address of x64 and arm64 exactly.
                const pointer = Number(address) as Pointer;
                const bytes = length === 0n ? new Uint8Array() : new Uint8Array(toArrayBuffer(pointer, 0, Number(length))).slice();

                library.symbols.pdflapas_buffer_free(pointer, length);

                return bytes;
            },
            close: () => library.close(),
        };
    });
}

/** Loads the platform's library next to this module and the fonts into one renderer. */
export async function createNativeRenderer(options: NativeRendererOptions): Promise<NativeRenderer> {
    return createLibraryRenderer(options, open);
}

/**
 * Starts `threads` render threads in the library behind one handle, the font files read once and shared by every
 * thread. `render()` returns at once and resolves on the event loop when a thread has drawn the PDF.
 */
export async function createNativeRendererPool(options: NativeRendererPoolOptions): Promise<NativeRendererPool> {
    return createLibraryPool(options, open, {
        drainEveryMs: IN_FLIGHT_DRAIN_MS,
        // A doorbell only: it carries no data, so a late or coalesced call is harmless. It lives as long as the process
        // (shortcut: closing it races a wake-up Bun may already have queued; one callback per pool, pools are long-lived).
        wake: drain => new JSCallback(drain, { args: [], returns: FFIType.void, threadsafe: true }),
    });
}
