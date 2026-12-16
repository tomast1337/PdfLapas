import { suffix } from "bun:ffi";
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createNativeRenderer, createNativeRendererPool, nativeTarget } from "../packages/native/src/bun";
import { createNativeRenderer as createOutsideBun, createNativeRendererPool as createPoolOutsideBun } from "../packages/native/src/index";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { PAGE_SIZES } from "../packages/pptxgenjs/src/pageLayouts";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";
import { populateParityFixture } from "./visual/fixture";
import { DECKS } from "./visual/wasm/decks";
import { PAGED_BASE_URL, PAGED_FALLBACK, PAGED_FIXTURES } from "./visual/paged/fixtures";
import { CUSTOM_PAGE_SIZE_NAME, inches } from "@pdflapas/model";

const PAGE = PAGE_SIZES.SCREEN_16X9.landscape;
// Both renderers are needed: the native output is checked against the WASM output of the same pdf-core.
const nativeLibrary = `packages/native-${nativeTarget()}/pdflapas_native.${suffix}`;
const nativeBuilt = await Bun.file(resolve(import.meta.dir, `../${nativeLibrary}`)).exists();
const wasmBuilt = await Bun.file(resolve(import.meta.dir, "../packages/wasm/src/pdf_wasm_bg.wasm")).exists();
const systemFonts = nativeBuilt && wasmBuilt ? await loadSystemFonts().catch(() => []) : [];
const canRender = nativeBuilt && wasmBuilt && systemFonts.length > 0;

if (!canRender) {
    const reason = !nativeBuilt ? `${nativeLibrary} is not built (bun run build:native)` : !wasmBuilt ? "the WASM renderer is not built" : "no system fonts found";

    // Set by CI's "Native byte identity" jobs, where a skip would pass without comparing anything.
    if (process.env.NATIVE_TEST_REQUIRED) {
        throw new Error(`NATIVE_TEST_REQUIRED is set, but ${reason}`);
    }

    test.skip(`native backend render (${reason})`, () => {});
}

describe("native library lookup", () => {
    test.skipIf(process.platform !== "linux")("names this Linux process's platform package by CPU and libc", async () => {
        expect(nativeTarget()).toMatch(/^linux-(x64|arm64)-(gnu|musl)$/);
        // Told apart another way, by detect-libc's fallback: musl's ldd is a script that runs its dynamic loader.
        const ldd = Bun.file("/usr/bin/ldd");

        if (await ldd.exists()) {
            expect(nativeTarget().endsWith("-musl")).toBe((await ldd.text()).includes("musl"));
        }
    });

    test("names the platform package of each OS and CPU Bun runs on", () => {
        expect([nativeTarget("linux", "x64", "gnu"), nativeTarget("linux", "arm64", "musl"), nativeTarget("darwin", "arm64"), nativeTarget("darwin", "x64"), nativeTarget("win32", "x64")]).toEqual([
            "linux-x64-gnu",
            "linux-arm64-musl",
            "darwin-arm64",
            "darwin-x64",
            "win32-x64-msvc",
        ]);
        // No package: the loader's error names the target and points at @pdflapas/wasm.
        expect([nativeTarget("win32", "arm64"), nativeTarget("freebsd", "x64")]).toEqual(["win32-arm64-msvc", "freebsd-x64"]);
    });

    test("@pdflapas/native lists one optional platform package per target, each with its os, cpu and libc", async () => {
        const manifest = await Bun.file(resolve(import.meta.dir, "../packages/native/package.json")).json();
        const platforms: Record<string, unknown> = {};

        for (const name of Object.keys(manifest.optionalDependencies)) {
            const { os, cpu, libc, version, files } = await Bun.file(resolve(import.meta.dir, `../packages/${name.replace("@pdflapas/", "")}/package.json`)).json();

            platforms[name] = { os, cpu, libc, version, files };
        }

        const platform = (cpu: string, libc: string) => ({ os: ["linux"], cpu: [cpu], libc: [libc], version: manifest.version, files: ["pdflapas_native.so", "THIRD_PARTY_NOTICES.md"] });
        const other = (os: string, cpu: string, library: string) => ({ os: [os], cpu: [cpu], libc: undefined, version: manifest.version, files: [library, "THIRD_PARTY_NOTICES.md"] });

        expect(platforms).toEqual({
            "@pdflapas/native-darwin-arm64": other("darwin", "arm64", "pdflapas_native.dylib"),
            "@pdflapas/native-darwin-x64": other("darwin", "x64", "pdflapas_native.dylib"),
            "@pdflapas/native-linux-arm64-gnu": platform("arm64", "glibc"),
            "@pdflapas/native-linux-arm64-musl": platform("arm64", "musl"),
            "@pdflapas/native-linux-x64-gnu": platform("x64", "glibc"),
            "@pdflapas/native-linux-x64-musl": platform("x64", "musl"),
            "@pdflapas/native-win32-x64-msvc": other("win32", "x64", "pdflapas_native.dll"),
        });
    });
});

describe("native backend outside Bun", () => {
    test("the default entry says what to use instead", async () => {
        for (const create of [createOutsideBun, createPoolOutsideBun]) {
            await expect(create({ fonts: [new Uint8Array(1)] })).rejects.toThrow("@pdflapas/native needs Bun (bun:ffi) or Node (koffi), which this runtime is not; use @pdflapas/wasm");
        }
    });
});

// Node's entry loads the library with koffi; bun test runs Bun, so Node runs it in a child process: node.ts bundled (as
// scripts/build.ts bundles it, koffi left an import) beside a node_modules link, so it resolves koffi and the platform package.
const hasNode = Bun.spawnSync(["node", "--version"]).exitCode === 0;

describe.skipIf(!nativeBuilt || !hasNode)("native backend under Node (koffi)", () => {
    const run = async (withModules: boolean, html: string, font: string): Promise<{ error: unknown } | { single: Uint8Array; pool: Uint8Array }> => {
        const directory = await mkdtemp(join(tmpdir(), "pdflapas-native-node-"));

        try {
            const bundle = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../packages/native/src/node.ts")], outdir: directory, target: "node", format: "esm", external: ["koffi"] });

            expect(bundle.success).toBe(true);
            if (withModules) {
                await symlink(resolve(import.meta.dir, "../node_modules"), join(directory, "node_modules"), "dir");
            }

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
    const font = resolve(import.meta.dir, "visual/paged/katex/KaTeX_Main-Regular.ttf");
    const deck = new PuppeteerGen(PAGE);

    deck.addSlide().addText("Lorem ipsum dolor sit amet", { x: 1, y: 1, w: 6, h: 1, fontFace: "KaTeX_Main", fontSize: 24 });

    test("renders through koffi, alone and on pool threads, to the Bun renderer's bytes", async () => {
        const document = await deck.toHtml();
        const options = { fonts: [new Uint8Array(await Bun.file(font).arrayBuffer())], onUnsupported: "warn", onMissingFont: "ignore" } as const;

        using bun = await createNativeRenderer(options);
        const expected = await bun.render(document);
        const fromNode = await run(true, document.html, font);

        expect(Buffer.from(expected.subarray(0, 5)).toString()).toBe("%PDF-");
        expect(fromNode).toEqual({ single: expected, pool: expected });
    }, 60_000);

    test("without koffi installed, the Node entry imports and its factories throw UnsupportedRuntimeError", async () => {
        expect(await run(false, "", font)).toEqual({
            error: {
                name: "UnsupportedRuntimeError",
                runtime: "node",
                message:
                    "@pdflapas/native on Node loads its library with koffi, which could not be loaded (not installed, or no build of it for this platform): reinstall @pdflapas/native without --omit=optional or --no-optional, or use @pdflapas/wasm (createWasmRenderer / createWasmRendererPool)",
            },
        });
    }, 60_000);
});

describe.skipIf(!canRender)("native backend render", () => {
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

    test("renders every paginated fixture to the WASM renderer's bytes, its URLs loaded the same way, alone and on pool threads", async () => {
        const options = { fonts: systemFonts, onMissingFont: "ignore" } as const;

        using native = await createNativeRenderer(options);
        await using pool = await createNativeRendererPool({ ...options, threads: 2 });
        const wasm = await createWasmRenderer(options);
        const pageSize = { width: inches(PAGED_FALLBACK.width), height: inches(PAGED_FALLBACK.height), name: CUSTOM_PAGE_SIZE_NAME };
        const different: string[] = [];
        const outcome = (rendering: Promise<Uint8Array>) =>
            rendering.then(
                pdf => Buffer.from(pdf).toString("base64"),
                (error: Error) => error.message,
            );

        for (const fixture of PAGED_FIXTURES) {
            const files = new Map<string, Uint8Array>();

            for (const [path, file] of Object.entries(fixture.files ?? {})) {
                // A system font stands in as bytes: the comparison needs the same bytes on both, not a face.
                files.set(new URL(path, PAGED_BASE_URL).href, typeof file === "string" ? new TextEncoder().encode(file) : "path" in file ? await Bun.file(file.path).bytes() : systemFonts[0]!);
            }

            const document = { html: fixture.html, pageSize };
            const loader = files.size ? { baseUrl: PAGED_BASE_URL, loadResource: async (url: string) => files.get(url) } : {};
            const fromWasm = await outcome(wasm.render(document, loader));

            if ((await outcome(native.render(document, loader))) !== fromWasm || (!files.size && (await outcome(pool.render(document))) !== fromWasm)) {
                different.push(fixture.name);
            }
        }

        expect(different).toEqual([]);
        // The loader's errors are the WASM renderer's.
        await expect(native.render({ html: `<img src="a.png">`, pageSize }, { baseUrl: "https://example.test/", loadResource: async () => undefined })).rejects.toThrow("render(): loadResource returned nothing for the image https://example.test/a.png");
    }, 120_000);

    test("the pool fails each document with the WASM renderer's error and goes on", async () => {
        await using pool = await createNativeRendererPool({ fonts: systemFonts, threads: 2 });
        const wasm = await createWasmRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE);

        pres.addSlide().addText("Hi", { x: 1, y: 1, w: 3, h: 1, objectName: "Title" });
        const document = await pres.toHtml();
        const tampered = { ...document, html: document.html.replace('style="left: 96px;', 'style="filter: blur(2px); left: 96px;') };
        const wasmError = await wasm.render(tampered).then(
            () => "",
            (error: Error) => error.message,
        );
        const [failed, rendered] = await Promise.allSettled([pool.render(tampered), pool.render(document)]);

        expect(failed).toMatchObject({ status: "rejected", reason: { message: wasmError } });
        expect(rendered).toMatchObject({ status: "fulfilled", value: await wasm.render(document) });
    });

    test("the pool applies onMissingFont, frees the event loop and rejects what is in flight when closed", async () => {
        const strict = await createNativeRendererPool({ fonts: systemFonts, threads: 1, onMissingFont: "throw" });
        const pres = new PuppeteerGen(PAGE);

        pres.addSlide().addText("Hi", { x: 1, y: 1, w: 3, h: 1, fontFace: "No Such Face", objectName: "Body" });
        await expect(strict.render(await pres.toHtml())).rejects.toThrow("No Such Face");
        expect(strict.missingFonts()).toMatchObject([{ face: "No Such Face", objects: ["slide 1 'Body'"] }]);
        await strict.close();
        // The shapes deck asks for Arial, which a CI image (Alpine) may not have.
        const pool = await createNativeRendererPool({ fonts: systemFonts, threads: 1, onMissingFont: "ignore" });

        // render() returns before the thread has drawn anything: a timer queued after it fires first.
        const big = DECKS.shapes!.populate(new PuppeteerGen(PAGE));
        const order: string[] = [];
        const rendering = pool.render(await big.toHtml()).then(() => order.push("rendered"));

        await new Promise(resolve => setTimeout(resolve, 0)).then(() => order.push("timer"));
        await rendering;
        expect(order).toEqual(["timer", "rendered"]);
        const inFlight = pool.render(await big.toHtml());

        await pool.close();
        await expect(inFlight).rejects.toThrow("closed before this document rendered");
        await expect(pool.render(await big.toHtml())).rejects.toThrow("This native renderer pool is closed");
        await expect(createNativeRendererPool({ fonts: systemFonts, threads: 0 })).rejects.toThrow("positive integer number of threads");
        await expect(createNativeRendererPool({ fonts: [new Uint8Array([1, 2, 3])] })).rejects.toThrow("Font #0 contains no usable font faces");
    });

    test("fails with the WASM renderer's errors", async () => {
        using native = await createNativeRenderer({ fonts: systemFonts });
        const wasm = await createWasmRenderer({ fonts: systemFonts });
        const pres = new PuppeteerGen(PAGE);

        pres.addSlide().addText("Hi", { x: 1, y: 1, w: 3, h: 1, objectName: "Title" });
        const { html, pageSize } = await pres.toHtml();
        const tampered = { html: html.replace('style="left: 96px;', 'style="filter: blur(2px); left: 96px;'), pageSize };
        const wasmError = await wasm.render(tampered).then(
            () => "",
            (error: Error) => error.message,
        );

        expect(wasmError).toContain("slide 1: object 'Title': CSS property 'filter'");
        await expect(native.render(tampered)).rejects.toThrow(wasmError);
        // The renderer stays usable after an error.
        expect(new TextDecoder("latin1").decode(await native.render({ html, pageSize })).startsWith("%PDF-")).toBe(true);
    });

    test("applies onUnsupported and onMissingFont as the WASM renderer does", async () => {
        using native = await createNativeRenderer({ fonts: systemFonts, onMissingFont: "throw" });
        const pres = new PuppeteerGen(PAGE);

        pres.addSlide().addText("Hi", { x: 1, y: 1, w: 3, h: 1, fontFace: "No Such Face", objectName: "Body" });
        await expect(native.render(await pres.toHtml())).rejects.toThrow("No Such Face");
        expect(native.missingFonts()).toMatchObject([{ face: "No Such Face", objects: ["slide 1 'Body'"] }]);
    });

    test("rejects fonts it cannot use and renders nothing once closed", async () => {
        await expect(createNativeRenderer({ fonts: [] })).rejects.toThrow("requires at least one font");
        await expect(createNativeRenderer({ fonts: [new Uint8Array([1, 2, 3])] })).rejects.toThrow("Font #0 contains no usable font faces");
        const native = await createNativeRenderer({ fonts: systemFonts });

        native.close();
        native.close();
        await expect(native.render(await new PuppeteerGen(PAGE).toHtml())).rejects.toThrow("This native renderer is closed");
    });
});
