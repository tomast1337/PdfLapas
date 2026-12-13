// The paginated HTML suite (#873): prints every document of fixtures.ts with Chromium (the Puppeteer renderer, the
// reference) and the WASM, PDFKit and (when its library is built) native renderers, and compares where the pages break
// and what they show: the page count, each page's size, each page's words in order (so a break at another line or row
// fails), the largest distance between the bottom-left corners of matching words, and each page's ImageMagick RMSE on
// the 96 dpi grid (rasterised at SUPERSAMPLE_DPI and area-averaged, see thresholds.ts). Run in the pinned visual image:
//   sh scripts/test-visual-docker.sh tests/visual/paged/compare.ts [fixture or group ...]
//
// Each result is pass, fail or unsupported (the renderer threw; its message), keyed by the fixture's name for WASM and
// by `<fixture>@pdfkit` and `<fixture>@native` for the others. The gate: every result equals baseline.json's, so a pass
// cannot regress and an improvement has to be recorded. WASM_BASELINE_UPDATE=1 writes the measured results to
// <out>/baseline.json instead; review it and copy it to tests/visual/paged/baseline.json.
//
// A fixture's `files` are what its relative URLs name: the other renderers load them through `loadResource` against
// PAGED_BASE_URL; Chromium, which loads nothing but data: URLs here, gets the same bytes with each reference (src, href,
// url() and @import, in the document and in its stylesheets) rewritten to a data: URL, so it loads them honestly from
// the same links, imports and @font-face rules.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CUSTOM_PAGE_SIZE_NAME, type DocumentRenderOptions, type HtmlPresentationDocument, inches } from "@pdflapas/model";
import { createPdfkitRenderer, loadSystemFonts as loadPdfkitFonts } from "../../../packages/pdfkit/src/node";
import { closeBrowser } from "../../../packages/puppeteer/src/browser";
import { PuppeteerPdfRenderer } from "../../../packages/puppeteer/src/index";
import { createWasmRenderer, loadSystemFonts } from "../../../packages/wasm/src/node";
import { CSS_FIXTURE_RMSE, CSS_FIXTURE_TEXT_DELTA, SUPERSAMPLE_DPI } from "../thresholds";
import { readWords } from "../words";
import baseline from "./baseline.json";
import { PAGED_BASE_URL, PAGED_FALLBACK, PAGED_FIXTURES, type PagedFixture } from "./fixtures";

type PagedResult = { result: "pass" | "fail"; pages: number; chromiumPages: number; rmse: number; textDelta: number; unmatched: number } | { result: "unsupported"; message: string };

const selected = process.argv.slice(2);
const fixtures = selected.length ? PAGED_FIXTURES.filter(fixture => selected.includes(fixture.name) || selected.includes(fixture.name.split("/")[0] ?? "")) : PAGED_FIXTURES;
const root = join(tmpdir(), "paged-fidelity");

if (!fixtures.length) {
    throw new Error(`no fixture or group named ${selected.join(", ")}`);
}

async function run(command: string[], ok = [0]): Promise<string> {
    const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);

    if (!ok.includes(code)) {
        throw new Error(`${command.join(" ")} failed (${code})\n${stderr || stdout}`);
    }

    return `${stdout}\n${stderr}`;
}

async function rmse(a: string, b: string): Promise<number> {
    const output = await run(["magick", "compare", "-metric", "RMSE", a, b, "null:"], [0, 1]);
    const value = output.match(/\((\d*\.?\d+(?:e-?\d+)?)\)/)?.[1];

    if (value === undefined) {
        throw new Error(`cannot parse RMSE: ${output}`);
    }

    return Number(value);
}

type Page = { width: number; height: number; words: { text: string; x: number; y: number }[] };

/** Each page of `pdf`: its size in pt and the words pdftotext reads, at their bottom-left corners in 96 dpi px. */
async function pages(pdf: string): Promise<Page[]> {
    const xhtml = await run(["pdftotext", "-bbox", pdf, "-"]);
    const out: Page[] = [];

    for (const page of xhtml.split("<page ").slice(1)) {
        const size = page.match(/^width="([\d.]+)" height="([\d.]+)"/);

        out.push({ width: Number(size?.[1]), height: Number(size?.[2]), words: readWords(page) });
    }

    return out;
}

const pageSize = { width: inches(PAGED_FALLBACK.width), height: inches(PAGED_FALLBACK.height), name: CUSTOM_PAGE_SIZE_NAME };
const chromium = new PuppeteerPdfRenderer();

/** Each of `fixture`'s files by its absolute URL. */
async function fixtureFiles(fixture: PagedFixture): Promise<Map<string, Uint8Array>> {
    const files = new Map<string, Uint8Array>();

    for (const [path, file] of Object.entries(fixture.files ?? {})) {
        let bytes: Uint8Array;

        if (typeof file === "string") {
            bytes = new TextEncoder().encode(file);
        } else if ("path" in file) {
            bytes = await Bun.file(file.path).bytes();
        } else {
            const match = new RegExp(`^${file.systemFont.replaceAll(".", "\\.")}$`);
            const [font] = await loadSystemFonts({ dirs: process.env.FONT_DIRS?.split(":"), match });

            if (font === undefined) {
                throw new Error(`${fixture.name}: the system font ${file.systemFont} is not installed`);
            }

            bytes = font;
        }

        files.set(new URL(path, PAGED_BASE_URL).href, bytes);
    }

    return files;
}

const MIME: Record<string, string> = { css: "text/css", png: "image/png", svg: "image/svg+xml", ttf: "font/ttf" };

/** `text` (HTML or CSS at `base`) with each reference to one of `files` a data: URL; a stylesheet's own references first. */
function inlineFiles(text: string, base: string, files: Map<string, Uint8Array>, depth = 0): string {
    const pattern = /(\b(?:src|href)=")([^"]+)(")|(url\(\s*['"]?)([^'")]+)(['"]?\s*\))|(@import\s+['"])([^'"]+)(['"])/g;

    return text.replace(pattern, (whole, ...groups: (string | undefined)[]) => {
        const [before, ref, after] = [groups[0] ?? groups[3] ?? groups[6], groups[1] ?? groups[4] ?? groups[7], groups[2] ?? groups[5] ?? groups[8]];
        const url = ref === undefined ? undefined : new URL(ref, base).href;
        const bytes = url === undefined ? undefined : files.get(url);

        if (url === undefined || bytes === undefined) {
            return whole;
        }

        const extension = url.slice(url.lastIndexOf(".") + 1);
        const content = extension === "css" && depth < 8 ? new TextEncoder().encode(inlineFiles(new TextDecoder().decode(bytes), url, files, depth + 1)) : bytes;

        return `${before}data:${MIME[extension] ?? "application/octet-stream"};base64,${Buffer.from(content).toString("base64")}${after}`;
    });
}

const dirs = process.env.FONT_DIRS?.split(":");
const wasm = await createWasmRenderer({ fonts: await loadSystemFonts({ dirs }), onMissingFont: "ignore" });
// PDFKit with its own default fonts, as the CSS suite gives it (it leaves out bitmap colour emoji, which it cannot draw).
const pdfkit = await createPdfkitRenderer({ fonts: await loadPdfkitFonts({ dirs }), onMissingFont: "ignore" });

type Backend = { name: string; render: (document: HtmlPresentationDocument, options: DocumentRenderOptions) => Promise<Uint8Array>; close: () => Promise<void> | void };

const backends: Backend[] = [
    { name: "wasm", render: (document, options) => wasm.render(document, options), close: () => wasm.close() },
    { name: "pdfkit", render: (document, options) => pdfkit.render(document, options), close: () => pdfkit.close() },
];

// The native library is in the image only when `bun run build:native` built it into its platform package: without it
// the native results are not measured, and their baseline entries are kept.
try {
    const { createNativeRenderer } = await import("../../../packages/native/src/bun");
    const native = await createNativeRenderer({ fonts: await loadSystemFonts({ dirs }), onMissingFont: "ignore" });

    backends.push({ name: "native", render: (document, options) => native.render(document, options), close: () => native.close() });
} catch (error) {
    console.log(`Native renderer not measured: ${error instanceof Error ? error.message : String(error)}\n`);
}

const expected = baseline as Record<string, PagedResult>;
const measured: Record<string, PagedResult> = {};
const failures: string[] = [];
const started = performance.now();

/** The baseline key of `fixture`'s result on `backend`: the fixture's name for WASM, as before the other backends. */
const key = (fixture: string, backend: string) => (backend === "wasm" ? fixture : `${fixture}@${backend}`);

console.log(`| fixture | ${backends.map(({ name }) => `${name} vs Chromium`).join(" | ")} |\n|---|${backends.map(() => "---|").join("")}`);
for (const fixture of fixtures) {
    const out = join(root, fixture.name);
    const files = await fixtureFiles(fixture);
    const document = { html: fixture.html, pageSize };
    const options = files.size ? { baseUrl: PAGED_BASE_URL, loadResource: async (url: string) => files.get(url) } : {};
    const print = async (name: string, pdf: Uint8Array) => {
        writeFileSync(join(out, `${name}.pdf`), pdf);
        const read = await pages(join(out, `${name}.pdf`));

        // Each page at SUPERSAMPLE_DPI, area-averaged onto the page's 96 dpi grid (as many px as pdftoppm gives it at 96
        // dpi). The source is first cut or padded to that grid's size at SUPERSAMPLE_DPI, so pages of one size in pt
        // scale by the same factor whatever px pdftoppm rounded them to.
        await run(["pdftoppm", "-r", String(SUPERSAMPLE_DPI), join(out, `${name}.pdf`), join(out, name)]);
        for (const [index, page] of read.entries()) {
            const file = join(out, read.length > 1 ? `${name}-${String(index + 1).padStart(String(read.length).length, "0")}` : `${name}-1`);
            const [w, h] = [Math.ceil((page.width * 96) / 72), Math.ceil((page.height * 96) / 72)];
            const source = `${Math.round((w * SUPERSAMPLE_DPI) / 96)}x${Math.round((h * SUPERSAMPLE_DPI) / 96)}`;

            await run(["magick", `${file}.ppm`, "-background", "white", "-extent", source, "-scale", `${w}x${h}!`, `${file}.png`]);
            rmSync(`${file}.ppm`);
        }

        return read;
    };

    mkdirSync(out, { recursive: true });
    const reference = await print("chromium", await chromium.render({ html: files.size ? inlineFiles(fixture.html, PAGED_BASE_URL, files) : fixture.html, pageSize }));
    const cells: string[] = [];

    for (const backend of backends) {
        let result: PagedResult;

        try {
            const drawn = await print(backend.name, await backend.render(document, options));
            let textDelta = 0;
            let unmatched = 0;
            let worst = 0;
            let sameSize = drawn.length === reference.length;

            for (const [index, page] of reference.entries()) {
                const other = drawn[index];

                if (other === undefined) {
                    unmatched += page.words.length;
                    continue;
                }

                sameSize &&= Math.abs(other.width - page.width) < 0.5 && Math.abs(other.height - page.height) < 0.5;
                unmatched += Math.abs(other.words.length - page.words.length);
                for (const [i, word] of page.words.entries()) {
                    const match = other.words[i];

                    if (match === undefined || match.text !== word.text) {
                        unmatched++;
                        continue;
                    }

                    textDelta = Math.max(textDelta, Math.hypot(match.x - word.x, match.y - word.y));
                }

                // pdftoppm numbers the pages of a document with more than one with as many digits as the last one has.
                const digits = String(reference.length).length;
                const png = (name: string) => join(out, reference.length > 1 ? `${name}-${String(index + 1).padStart(digits, "0")}.png` : `${name}-1.png`);

                if (sameSize) {
                    worst = Math.max(worst, await rmse(png("chromium"), png(backend.name)));
                }
            }

            const score = Number(worst.toFixed(4));
            const delta = Number(textDelta.toFixed(2));
            const pass = sameSize && unmatched === 0 && score <= CSS_FIXTURE_RMSE && delta <= CSS_FIXTURE_TEXT_DELTA;

            result = { result: pass ? "pass" : "fail", pages: drawn.length, chromiumPages: reference.length, rmse: score, textDelta: delta, unmatched };
        } catch (error) {
            result = { result: "unsupported", message: (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim() };
        }

        const name = key(fixture.name, backend.name);
        const before = expected[name];
        const text = result.result === "unsupported" ? `unsupported: ${result.message}` : `${result.result} (${result.pages}/${result.chromiumPages} pages, RMSE ${result.rmse.toFixed(4)}, ${result.textDelta.toFixed(2)} px, ${result.unmatched} unmatched)`;
        let status = "";

        measured[name] = result;
        if (before === undefined) {
            failures.push(`${name}: no baseline entry`);
            status = " CHANGED (no baseline)";
        } else if (before.result !== result.result || (before.result === "unsupported" && result.result === "unsupported" && before.message !== result.message)) {
            failures.push(`${name}: ${before.result} in baseline.json, now ${text}${before.result === "pass" ? " (regression)" : " (record it with WASM_BASELINE_UPDATE=1)"}`);
            status = ` CHANGED (was ${before.result})`;
        }

        cells.push(`${text.replaceAll("|", "\\|")}${status}`);
    }

    console.log(`| ${fixture.name} | ${cells.join(" | ")} |`);
}

for (const stale of Object.keys(expected).filter(name => !PAGED_FIXTURES.some(fixture => name === fixture.name || name.startsWith(`${fixture.name}@`)))) {
    failures.push(`${stale}: in baseline.json but not a fixture`);
}

console.log(`\n${fixtures.length} fixtures in ${((performance.now() - started) / 1000).toFixed(1)} s (${root})`);
for (const backend of backends) {
    await backend.close();
}

await closeBrowser();

if (process.env.WASM_BASELINE_UPDATE === "1") {
    writeFileSync(join(root, "baseline.json"), `${JSON.stringify({ ...expected, ...measured }, null, 2)}\n`);
    console.log(`Wrote ${join(root, "baseline.json")}; review it and copy it to tests/visual/paged/baseline.json.`);
} else if (failures.length) {
    console.error(`\nPaginated HTML suite failed (results differ from tests/visual/paged/baseline.json):\n- ${failures.join("\n- ")}`);
    process.exit(1);
} else {
    console.log("Paginated HTML suite passed: every result matches tests/visual/paged/baseline.json.");
}
