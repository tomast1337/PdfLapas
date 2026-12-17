// Cold start and per-deck time for the text deck on every renderer: Puppeteer, WASM and PDFKit,
// each through PuppeteerGen.toPdf(), which hands it the toHtml() document. `npm run bench:renderers` spawns
// fresh processes for cold numbers, then runs warm loops. Medians over BENCH_RUNS (default 20 warm, 7 cold).
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PdfkitRenderer } from "../packages/pdfkit/src/node.ts";
import type { NativeRenderer } from "../packages/native/src/node.ts";
import type { WasmRenderer } from "../packages/wasm/src/node.ts";
import { benchRuns } from "./benchConfig.ts";

// native: @pdflapas/native (koffi under Node), after `npm run build:native`; BENCH_RENDERERS picks a subset.
const ALL_ENGINES = ["puppeteer", "wasm", "pdfkit", "native"] as const;
const ENGINES = process.env.BENCH_RENDERERS ? ALL_ENGINES.filter(engine => process.env.BENCH_RENDERERS?.split(",").includes(engine)) : ALL_ENGINES;

type Engine = (typeof ALL_ENGINES)[number];
/** The renderer each engine hands PuppeteerGen: the Node entry's "puppeteer" renderer, or a WASM or PDFKit renderer. */
type Backend = { readonly kind: "puppeteer" } | { readonly kind: "wasm"; readonly renderer: WasmRenderer } | { readonly kind: "pdfkit"; readonly renderer: PdfkitRenderer } | { readonly kind: "native"; readonly renderer: NativeRenderer };
const median = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!;

async function deckPdf(backend: Backend): Promise<Uint8Array> {
    const [{ PuppeteerGen }, { PAGE_SIZES }, { populateTextDeck }] = await Promise.all([import("../packages/pptxgenjs/src/node.ts"), import("../packages/pptxgenjs/src/pageLayouts.ts"), import("../tests/visual/wasm/deck.ts")]);
    const page = PAGE_SIZES.SCREEN_16X9.landscape;

    return populateTextDeck(new PuppeteerGen(page, { renderer: backend.kind === "puppeteer" ? "puppeteer" : backend.renderer })).toPdf();
}

async function setup(engine: Engine): Promise<Backend> {
    if (engine === "puppeteer") {
        return { kind: "puppeteer" };
    }

    if (engine === "wasm") {
        const { createRenderer } = await import("../tests/visual/wasm/backend.ts");

        return { kind: "wasm", renderer: await createRenderer() };
    }

    if (engine === "native") {
        const [{ createNativeRenderer }, { loadSystemFonts }] = await Promise.all([import("../packages/native/src/node.ts"), import("../packages/wasm/src/node.ts")]);

        return { kind: "native", renderer: await createNativeRenderer({ fonts: await loadSystemFonts({ dirs: process.env.FONT_DIRS?.split(":") }), onUnsupported: "warn" }) };
    }

    // Like the WASM backend: system fonts once per process, unsupported objects reported, not thrown.
    const { createPdfkitRenderer, loadSystemFonts } = await import("../packages/pdfkit/src/node.ts");

    return { kind: "pdfkit", renderer: await createPdfkitRenderer({ fonts: await loadSystemFonts({ dirs: process.env.FONT_DIRS?.split(":") }), onUnsupported: "warn" }) };
}

if (process.argv[2] === "cold") {
    // One engine in this process: setup and first deck, measured from before its first import.
    const t0 = performance.now();
    const backend = await setup(process.argv[3] as Engine);
    const t1 = performance.now();

    if (!(await deckPdf(backend)).length) {
        throw new Error("empty pdf");
    }

    console.log(JSON.stringify({ setup: t1 - t0, firstDeck: performance.now() - t1 }));
    process.exit(0);
}

const warmRuns = benchRuns("rendererWarm");
const coldRuns = Number(process.env.BENCH_COLD_RUNS ?? 7);
const results: Record<string, unknown> = {};

for (const engine of ENGINES) {
    const setups: number[] = [];
    const firsts: number[] = [];
    const walls: number[] = [];

    for (let i = 0; i < coldRuns; i++) {
        const start = performance.now();
        // Same runtime as this process: a fresh one per cold run.
        const child = spawnSync(process.execPath, [...process.execArgv, import.meta.filename, "cold", engine], { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
        const output = child.stdout;

        if (child.status !== 0) {
            throw new Error(`cold ${engine} failed`);
        }

        walls.push(performance.now() - start);
        const { setup, firstDeck } = JSON.parse(output.trim().split("\n").at(-1)!);

        setups.push(setup);
        firsts.push(firstDeck);
    }

    // Warm: same process, engine already initialised. Deck time includes the model and toHtml() builds.
    const backend = await setup(engine);

    await deckPdf(backend);
    const deckMs: number[] = [];
    let size = 0;

    for (let i = 0; i < warmRuns; i++) {
        const start = performance.now();

        size = (await deckPdf(backend)).length;
        deckMs.push(performance.now() - start);
    }

    results[engine] = { coldSetupMs: median(setups), coldFirstDeckMs: median(firsts), coldProcessWallMs: median(walls), warmDeckMs: median(deckMs), pdfBytes: size };
    console.log(engine, JSON.stringify(results[engine]));
}

if (process.env.BENCH_OUT) {
    writeFileSync(join(process.env.BENCH_OUT, "bench.json"), JSON.stringify({ warmRuns, coldRuns, results }, null, 2));
}

process.exit(0);
