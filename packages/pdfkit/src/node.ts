// Node/Bun PDFKit renderer ("@pdflapas/pdfkit" under the node/bun conditions): the browser-safe renderer plus
// loading fonts from the system font directories and rendering in worker threads.
import { assertHtmlPresentationDocument, type HtmlPresentationDocument, imagePixelLimits, type MissingFont, type MissingFontPolicy, missingFontPolicy, reportMissingFonts } from "@pdflapas/model";
import { readdir, readFile } from "node:fs/promises";
import { availableParallelism, homedir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { PdfkitRendererPool, PdfkitRendererPoolOptions, SystemFontOptions } from "./browser";
import type { PoolWorkerData, PoolWorkerMessage } from "./nodeWorker";

export {
    createPdfkitRenderer,
    type MissingFont,
    MissingFontError,
    type MissingFontPolicy,
    PdfkitRenderer,
    type PdfkitRendererOptions,
    type PdfkitRendererPool,
    type PdfkitRendererPoolOptions,
    type SystemFontOptions,
    type UnsupportedPolicy,
} from "./browser";

// Caps the default worker count by memory rather than cores: each worker parses the fonts into its own faces.
const MAX_DEFAULT_POOL_WORKERS = 8;
// A worker's default heap limit: room for the largest decks the visual and load benches render, which stay far below
// it, while eight workers at the limit still fit a 16 GB host.
const DEFAULT_WORKER_HEAP_MB = 2048;

type PoolJob = { readonly document: HtmlPresentationDocument; readonly resolve: (pdf: Uint8Array) => void; readonly reject: (error: unknown) => void };

/** A worker thread and the one document it renders, if any: one document in flight per worker. */
type PoolSlot = { readonly thread: Worker; job: PoolJob | undefined; ready: boolean; crash: Error | undefined; timer: ReturnType<typeof setTimeout> | undefined; timedOut: boolean };

/**
 * PdfkitRenderers in worker threads (Node/Bun only), so renders use several cores and never block the caller's event
 * loop. Documents wait in one FIFO queue and go to the first free worker. A worker that crashes is replaced and its
 * render rejects. An idle pool does not keep the process alive; `close()` terminates the workers.
 * The same queue as @pdflapas/wasm's WasmWorkerPool, which this package cannot import (tests/packages.test.ts).
 */
export class PdfkitWorkerPool implements PdfkitRendererPool {
    readonly #spawn: () => Worker;
    readonly #onMissingFont: MissingFontPolicy;
    readonly #slots: PoolSlot[] = [];
    readonly #queue: PoolJob[] = [];
    readonly #renderTimeoutMs: number | undefined;
    #closed = false;
    #startError: Error | undefined;
    #warnings: readonly string[] = [];
    #missingFonts: readonly MissingFont[] = [];

    /** createPdfkitRendererPool() is the way in: it builds `spawn`, which starts one worker thread on nodeWorker. */
    constructor(spawn: () => Worker, workers: number, onMissingFont?: MissingFontPolicy, renderTimeoutMs?: number) {
        this.#spawn = spawn;
        this.#renderTimeoutMs = renderTimeoutMs;
        this.#onMissingFont = missingFontPolicy(onMissingFont);
        for (let index = 0; index < workers; index++) {
            this.#start();
        }
    }

    /** Resolves once the workers the pool started with have parsed their fonts; rejects with the first that could not. */
    async started(): Promise<void> {
        const pending: Promise<void>[] = [];

        for (const { thread } of this.#slots) {
            pending.push(
                new Promise((resolve, reject) => {
                    thread.once("message", (message: PoolWorkerMessage) => (message.kind === "failed-to-start" ? reject(message.error) : resolve()));
                    thread.once("exit", code => reject(new Error(`A PdfkitRendererPool worker exited with code ${code} while starting`)));
                }),
            );
        }

        await Promise.all(pending);
    }

    #start(): void {
        const slot: PoolSlot = { thread: this.#spawn(), job: undefined, ready: false, crash: undefined, timer: undefined, timedOut: false };

        this.#slots.push(slot);
        slot.thread.on("message", (message: PoolWorkerMessage) => {
            if (message.kind === "ready") {
                slot.ready = true;
                if (slot.job === undefined) {
                    slot.thread.unref();
                } else {
                    this.#arm(slot);
                }

                return;
            }

            if (message.kind === "failed-to-start") {
                this.#startError = message.error;

                return;
            }

            const job = slot.job;

            clearTimeout(slot.timer);
            slot.job = undefined;
            slot.thread.unref();
            this.#warnings = message.warnings;
            this.#missingFonts = message.missingFonts;
            if (message.kind === "error") {
                job?.reject(message.error);
            } else {
                // As PdfkitRenderer.render() does once the document rendered.
                try {
                    reportMissingFonts(message.missingFonts, this.#onMissingFont);
                    job?.resolve(message.pdf);
                } catch (error) {
                    job?.reject(error);
                }
            }

            this.#pump();
        });
        // An uncaught exception in the worker; "exit" follows.
        slot.thread.on("error", error => {
            slot.crash = error;
        });
        slot.thread.on("exit", code => {
            clearTimeout(slot.timer);
            this.#slots.splice(this.#slots.indexOf(slot), 1);
            if (slot.job !== undefined) {
                // `as`: Node's worker errors carry a string `code`; ERR_WORKER_OUT_OF_MEMORY is the heap limit (workerHeapMb).
                const outOfMemory = (slot.crash as { code?: unknown } | undefined)?.code === "ERR_WORKER_OUT_OF_MEMORY";
                // A worker that never started is not replaced (below), so the pool keeps one worker fewer from now on.
                const next = slot.ready || slot.timedOut ? "the pool replaced the worker, render the document again" : `the worker failed to start and is not replaced; the pool now has ${this.#slots.length} workers`;
                const message = slot.timedOut
                    ? `A PdfkitRendererPool render took longer than renderTimeoutMs (${this.#renderTimeoutMs} ms), so the pool ended its worker; ${next}`
                    : outOfMemory
                      ? "A PdfkitRendererPool worker reached its heap limit (workerHeapMb) while rendering this document, and the pool replaced it; check the document's images and the pool's fonts, or raise workerHeapMb"
                      : `A PdfkitRendererPool worker exited (code ${code}) while rendering this document; ${next}`;

                slot.job.reject(new Error(message, { cause: slot.crash ?? this.#startError }));
                slot.job = undefined;
            }

            if (this.#closed) {
                return;
            }

            // A worker that never started would fail again the same way: replace only one that had started, or that the pool ended.
            if (slot.ready || slot.timedOut) {
                this.#start();
            } else if (this.#slots.length === 0) {
                for (const job of this.#queue.splice(0)) {
                    job.reject(this.#noWorkersError());
                }
            }

            this.#pump();
        });
    }

    /** Hands queued documents to free workers, oldest first. */
    #pump(): void {
        for (const slot of this.#slots) {
            if (slot.job !== undefined) {
                continue;
            }

            const job = this.#queue.shift();

            if (job === undefined) {
                return;
            }

            slot.job = job;
            // A render in flight keeps the process alive until it settles.
            slot.thread.ref();
            // A worker still parsing its fonts arms the timer once it posts "ready": start-up is not render time.
            if (slot.ready) {
                this.#arm(slot);
            }

            // Structured clone copies the document once; its image data URIs are strings, which cannot be transferred.
            slot.thread.postMessage(job.document);
        }
    }

    /** Starts the job's renderTimeoutMs timer; ending the worker rejects the job and replaces the worker (the "exit" handler). */
    #arm(slot: PoolSlot): void {
        if (this.#renderTimeoutMs === undefined) {
            return;
        }

        slot.timer = setTimeout(() => {
            slot.timedOut = true;
            void slot.thread.terminate();
        }, this.#renderTimeoutMs);
    }

    #noWorkersError(): Error {
        return new Error(`No PdfkitRendererPool worker could start${this.#startError ? `: ${this.#startError.message}` : ""}`, { cause: this.#startError });
    }

    /** Renders in the first free worker; rejects with the error PdfkitRenderer.render() throws for the same document. */
    async render(document: HtmlPresentationDocument): Promise<Uint8Array> {
        assertHtmlPresentationDocument(document);
        if (this.#closed) {
            throw new Error("This PdfkitRendererPool is closed; create another with createPdfkitRendererPool()");
        }

        if (this.#slots.length === 0) {
            throw this.#noWorkersError();
        }

        // Only the profile's fields: anything else on the object might not clone into the worker.
        const { html, pageSize } = document;

        return new Promise((resolve, reject) => {
            this.#queue.push({ document: { html, pageSize }, resolve, reject });
            this.#pump();
        });
    }

    /** What the last render to finish could not draw; with several in flight, read the error of the one you need instead. */
    warnings(): string[] {
        return [...this.#warnings];
    }

    /** The font faces the last render to finish asked for that none of the fonts provides. */
    missingFonts(): MissingFont[] {
        return [...this.#missingFonts];
    }

    /** Terminates the workers; queued and in-flight renders reject. */
    async close(): Promise<void> {
        this.#closed = true;
        const closed = new Error("The PdfkitRendererPool was closed before this document rendered");

        for (const job of this.#queue.splice(0)) {
            job.reject(closed);
        }

        const exits: Promise<number>[] = [];

        for (const slot of this.#slots) {
            slot.job?.reject(closed);
            slot.job = undefined;
            exits.push(slot.thread.terminate());
        }

        await Promise.all(exits);
    }

    async [Symbol.asyncDispose](): Promise<void> {
        await this.close();
    }
}

/**
 * Starts `workers` worker threads, each parsing `fonts` into its own PdfkitRenderer, and resolves once all have.
 * Node/Bun only. close() the pool when the service stops; an idle pool does not keep the process alive either way.
 */
export async function createPdfkitRendererPool(options: PdfkitRendererPoolOptions): Promise<PdfkitWorkerPool> {
    if (!options.fonts?.length) {
        throw new Error("createPdfkitRendererPool() requires at least one font: pass { fonts: [Uint8Array, ...] } (await loadSystemFonts())");
    }

    const onUnsupported = options.onUnsupported ?? "error";

    if (onUnsupported !== "error" && onUnsupported !== "warn") {
        throw new Error(`onUnsupported must be "error" or "warn", got ${JSON.stringify(onUnsupported)}`);
    }

    // One worker per core but one, which is left to the event loop that builds the HTML.
    const workers = options.workers ?? Math.max(1, Math.min(availableParallelism() - 1, MAX_DEFAULT_POOL_WORKERS));

    if (!Number.isInteger(workers) || workers < 1) {
        throw new Error(`createPdfkitRendererPool() needs a positive integer number of workers, got ${workers}`);
    }

    const heapMb = options.workerHeapMb ?? DEFAULT_WORKER_HEAP_MB;

    if (!Number.isInteger(heapMb) || heapMb < 1) {
        throw new Error(`createPdfkitRendererPool() needs workerHeapMb, each worker's heap limit in MB, as a positive integer, got ${heapMb}`);
    }

    const timeout = options.renderTimeoutMs;

    // setTimeout's longest delay is 2^31 - 1 ms.
    if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 1 || timeout > 2 ** 31 - 1)) {
        throw new Error(`createPdfkitRendererPool() needs renderTimeoutMs to be a positive integer number of milliseconds, got ${timeout}`);
    }

    // The font bytes once, in shared memory, rather than a copy per worker.
    const fonts: Uint8Array[] = [];

    for (const font of options.fonts) {
        const shared = new Uint8Array(new SharedArrayBuffer(font.byteLength));

        shared.set(font);
        fonts.push(shared);
    }

    // The limits are checked here, so a bad option fails before any worker starts.
    const workerData: PoolWorkerData = { fonts, onUnsupported, imageLimits: imagePixelLimits(options.imageLimits) };
    // The worker's file sits next to this one: nodeWorker.ts beside the sources, nodeWorker.js in dist/.
    const script = new URL(`./nodeWorker${extname(fileURLToPath(import.meta.url))}`, import.meta.url);
    const pool = new PdfkitWorkerPool(() => new Worker(script, { workerData, resourceLimits: { maxOldGenerationSizeMb: heapMb } }), workers, options.onMissingFont, timeout);

    try {
        await pool.started();
    } catch (error) {
        await pool.close();
        throw error;
    }

    return pool;
}

// The faces the renderer's fallback chain maps Office fonts to (Calibri->Carlito, Cambria->Caladea, Arial->Liberation
// Sans, ... then DejaVu Sans), CJK fallbacks and the LibreOffice target's fallback faces (DejaVu Sans, Serif and Sans
// Mono, Noto Sans and Serif CJK, Noto Color Emoji, whose bitmaps components draw), plus the Office faces themselves.
const DEFAULT_FONT_FILES =
    /^(?:(?:Carlito|Caladea|LiberationSans|LiberationSerif|LiberationMono)-.*|DejaVu(?:Sans|Serif|SansMono)(?:-Bold|-Oblique|-BoldOblique|-Italic|-BoldItalic)?|NotoColorEmoji|Noto(?:Sans|Serif)CJK-(?:Regular|Bold)|calibri.*|cambria.*|arial.*|times.*|cour.*)\.(?:ttf|otf|ttc)$/i;

async function fontFiles(dir: string, match: RegExp): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const files: string[] = [];
    const nested: Promise<string[]>[] = [];

    for (const entry of entries) {
        if (entry.isDirectory()) {
            nested.push(fontFiles(join(dir, entry.name), match));
        } else if (match.test(entry.name)) {
            files.push(join(dir, entry.name));
        }
    }

    for (const found of await Promise.all(nested)) {
        files.push(...found);
    }

    return files;
}

/** Reads font files from the system font directories, for `createPdfkitRenderer({ fonts })`. Throws when none match. */
export async function loadSystemFonts({ dirs: given, match = DEFAULT_FONT_FILES }: SystemFontOptions = {}): Promise<Uint8Array[]> {
    // The platform's system and user font directories, unless the caller names some.
    let dirs: readonly string[];

    if (given !== undefined) {
        dirs = given;
    } else if (process.platform === "win32") {
        // Without LOCALAPPDATA the user directory would be a path relative to the working directory.
        const user = process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, "Microsoft/Windows/Fonts")] : [];

        dirs = [join(process.env.WINDIR ?? "C:\\Windows", "Fonts"), ...user];
    } else if (process.platform === "darwin") {
        dirs = ["/System/Library/Fonts", "/Library/Fonts", join(homedir(), "Library/Fonts")];
    } else {
        dirs = ["/usr/share/fonts", "/usr/local/share/fonts", join(homedir(), ".local/share/fonts"), join(homedir(), ".fonts")];
    }

    // A g or y flag makes test() stateful, and the directories are scanned at once: copy the pattern without them.
    const pattern = new RegExp(match.source, match.flags.replace(/[gy]/g, ""));
    const files: string[] = [];

    for (const found of await Promise.all(dirs.map(dir => fontFiles(dir, pattern)))) {
        files.push(...found);
    }

    files.sort();

    if (!files.length) {
        throw new Error(`No font files matching ${match} in ${dirs.join(", ")}; install Carlito, Caladea, Liberation and DejaVu fonts or pass { dirs, match }`);
    }

    return Promise.all(files.map(async file => new Uint8Array(await readFile(file))));
}
