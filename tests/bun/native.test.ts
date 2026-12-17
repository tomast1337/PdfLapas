// The bun:ffi binding of @pdflapas/native, the one Bun users load. Vitest runs Node, where tests/native.test.ts checks
// the koffi binding and the renderer and pool they share (library.ts); this file runs only under Bun, in CI's "Native
// byte identity" jobs: `bun test tests/bun`. It covers what differs: bun:ffi's calls, the pool's wake callback, and that
// both bindings give the same bytes.
import { suffix } from "bun:ffi";
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createNativeRenderer, createNativeRendererPool, nativeTarget } from "../../packages/native/src/bun";
import { PuppeteerGen } from "../../packages/pptxgenjs/src/node";
import { PAGE_SIZES } from "../../packages/pptxgenjs/src/pageLayouts";
import { createWasmRenderer, loadSystemFonts } from "../../packages/wasm/src/node";
import { populateParityFixture } from "../visual/fixture";
import { DECKS } from "../visual/wasm/decks";

const PAGE = PAGE_SIZES.SCREEN_16X9.landscape;
const nativeLibrary = `packages/native-${nativeTarget()}/pdflapas_native.${suffix}`;
const nativeBuilt = await Bun.file(resolve(import.meta.dirname, `../../${nativeLibrary}`)).exists();
const wasmBuilt = await Bun.file(resolve(import.meta.dirname, "../../packages/wasm/src/pdf_wasm_bg.wasm")).exists();
const systemFonts = nativeBuilt && wasmBuilt ? await loadSystemFonts().catch(() => []) : [];
const canRender = nativeBuilt && wasmBuilt && systemFonts.length > 0;

if (!canRender) {
    const reason = !nativeBuilt ? `${nativeLibrary} is not built (npm run build:native)` : !wasmBuilt ? "the WASM renderer is not built" : "no system fonts found";

    // Set by CI's "Native byte identity" jobs, where a skip would pass without comparing anything.
    if (process.env.NATIVE_TEST_REQUIRED) {
        throw new Error(`NATIVE_TEST_REQUIRED is set, but ${reason}`);
    }

    test.skip(`native backend render under Bun (${reason})`, () => {});
}

// Node's entry loads the library with koffi: Node runs it in a child process, node.ts bundled (as scripts/build.ts bundles
// it, koffi left an import) beside a node_modules link, so it resolves koffi and the platform package.
const hasNode = Bun.spawnSync(["node", "--version"]).exitCode === 0;

describe.skipIf(!nativeBuilt || !hasNode)("native backend under Node (koffi)", () => {
    const run = async (html: string, font: string): Promise<{ error: unknown } | { single: Uint8Array; pool: Uint8Array }> => {
        const directory = await mkdtemp(join(tmpdir(), "pdflapas-native-node-"));

        try {
            const bundle = await Bun.build({ entrypoints: [resolve(import.meta.dirname, "../../packages/native/src/node.ts")], outdir: directory, target: "node", format: "esm", external: ["koffi"] });

            expect(bundle.success).toBe(true);
            await symlink(resolve(import.meta.dirname, "../../node_modules"), join(directory, "node_modules"), "dir");

            await writeFile(join(directory, "deck.html"), html);
            await writeFile(
                join(directory, "render.mjs"),
                `import { readFile, writeFile } from "node:fs/promises";
import { createNativeRenderer, createNativeRendererPool } from "./node.js";
const document = { html: await readFile(process.argv[2], "utf8") };
const options = { fonts: [await readFile(process.argv[3])], onUnsupported: "warn", onMissingFont: "ignore" };
try {
    const renderer = await createNativeRenderer(options);
    const pool = await createNativeRendererPool({ ...options, threads: 2 });
    const [single, pooled] = await Promise.all([renderer.render(document), pool.render(document), pool.render(document)]);
    renderer.close();
    await pool.close();
    await writeFile(process.argv[4] + "/single.pdf", single);
    await writeFile(process.argv[4] + "/pool.pdf", pooled);
} catch (error) {
    console.log(JSON.stringify({ name: error.name, runtime: error.runtime, message: error.message }));
}
`,
            );
            // No timer or callback may keep Node alive once the pool is closed: a hang fails on the test timeout.
            const child = Bun.spawnSync(["node", join(directory, "render.mjs"), join(directory, "deck.html"), font, directory], { stdout: "pipe", stderr: "pipe" });

            expect(child.stderr.toString()).toBe("");
            expect(child.exitCode).toBe(0);
            const output = child.stdout.toString();

            return output ? { error: JSON.parse(output) as unknown } : { single: new Uint8Array(await Bun.file(join(directory, "single.pdf")).arrayBuffer()), pool: new Uint8Array(await Bun.file(join(directory, "pool.pdf")).arrayBuffer()) };
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    };
    const font = resolve(import.meta.dirname, "../visual/paged/katex/KaTeX_Main-Regular.ttf");
    const deck = new PuppeteerGen(PAGE);

    deck.addSlide().addText("Lorem ipsum dolor sit amet", { x: 1, y: 1, w: 6, h: 1, fontFace: "KaTeX_Main", fontSize: 24 });

    test("renders through koffi, alone and on pool threads, to the Bun renderer's bytes", async () => {
        const document = await deck.toHtml();
        const options = { fonts: [new Uint8Array(await Bun.file(font).arrayBuffer())], onUnsupported: "warn", onMissingFont: "ignore" } as const;

        using bun = await createNativeRenderer(options);
        const expected = await bun.render(document);
        const fromNode = await run(document.html, font);

        expect(Buffer.from(expected.subarray(0, 5)).toString()).toBe("%PDF-");
        expect(fromNode).toEqual({ single: expected, pool: expected });
    }, 60_000);
});

describe.skipIf(!canRender)("native backend render under Bun (bun:ffi)", () => {
    test("renders every visual deck and the shared fixture to the same bytes as the WASM renderer, alone and on pool threads", async () => {
        const options = { fonts: systemFonts, onUnsupported: "warn", onMissingFont: "ignore" } as const;

        using native = await createNativeRenderer(options);
        await using pool = await createNativeRendererPool({ ...options, threads: 4 });
        const wasm = await createWasmRenderer(options);
        const decks: [string, PuppeteerGen][] = [["fixture", new PuppeteerGen()]];

        populateParityFixture(decks[0]![1]);
        for (const [name, deck] of Object.entries(DECKS)) {
            decks.push([name, deck.populate(new PuppeteerGen(PAGE))]);
        }

        const different: string[] = [];
        const pooled: Promise<void>[] = [];

        for (const [name, deck] of decks) {
            const document = await deck.toHtml();
            const [fromWasm, fromNative] = [await wasm.render(document), await native.render(document)];

            if (Buffer.compare(fromWasm, fromNative) !== 0 || JSON.stringify([wasm.warnings(), wasm.missingFonts()]) !== JSON.stringify([native.warnings(), native.missingFonts()])) {
                different.push(name);
            }

            // All decks in flight at once, so the threads render them interleaved.
            pooled.push(
                pool.render(document).then(fromPool => {
                    if (Buffer.compare(fromWasm, fromPool) !== 0) {
                        different.push(`${name} (pool)`);
                    }
                }),
            );
        }

        await Promise.all(pooled);
        expect(different).toEqual([]);
    }, 120_000);

    test("the pool applies onMissingFont, frees the event loop and rejects what is in flight when closed", async () => {
        const strict = await createNativeRendererPool({ fonts: systemFonts, threads: 1, onMissingFont: "throw" });
        const pres = new PuppeteerGen(PAGE);

        pres.addSlide().addText("Hi", { x: 1, y: 1, w: 3, h: 1, fontFace: "No Such Face", objectName: "Body" });
        await expect(strict.render(await pres.toHtml())).rejects.toThrow("No Such Face");
        expect(strict.missingFonts()).toMatchObject([{ face: "No Such Face", objects: ["slide 1 'Body'"] }]);
        await strict.close();
        // The shapes deck asks for Arial, which a CI image (Alpine) may not have.
        const pool = await createNativeRendererPool({ fonts: systemFonts, threads: 1, onMissingFont: "ignore" });

        // render() hands the document to the thread and returns: its promise is still pending right after the call (one
        // already settled would win the race), and the event loop runs a timer while the thread draws. Whether the timer
        // or the render ends first depends on the runner's speed, so only that both happen is checked (#1010).
        const big = DECKS.shapes!.populate(new PuppeteerGen(PAGE));
        const pending = Symbol("pending");
        const rendering = pool.render(await big.toHtml());
        const events: string[] = [];

        expect(await Promise.race([rendering, pending])).toBe(pending);
        await Promise.all([new Promise(resolve => setTimeout(resolve, 0)).then(() => events.push("timer")), rendering.then(() => events.push("rendered"))]);
        expect(events.toSorted()).toEqual(["rendered", "timer"]);
        const inFlight = pool.render(await big.toHtml());

        await pool.close();
        await expect(inFlight).rejects.toThrow("closed before this document rendered");
        await expect(pool.render(await big.toHtml())).rejects.toThrow("This native renderer pool is closed");
        await expect(createNativeRendererPool({ fonts: systemFonts, threads: 0 })).rejects.toThrow("positive integer number of threads");
        await expect(createNativeRendererPool({ fonts: [new Uint8Array([1, 2, 3])] })).rejects.toThrow("Font #0 contains no usable font faces");
    });
});
