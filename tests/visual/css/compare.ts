// The CSS fidelity suite (#872): draws every fixture of fixtures.ts as one component with Chromium (the Puppeteer
// default, the reference), WASM and PDFKit, and scores the WASM and PDFKit crops against Chromium's on the 96 dpi grid
// (rasterised at SUPERSAMPLE_DPI and area-averaged, see thresholds.ts): ImageMagick RMSE, plus the largest distance between the
// bottom-left corners of the words pdftotext reads and the words one draws and the other does not. Run in the pinned
// visual image:
//   bun run test:visual:css:docker [fixture or group ...]
//
// Each result is pass, fail or unsupported (the renderer threw; its message). The gate: every result equals
// baseline.json's, so a pass cannot regress and an improvement has to be recorded. WASM_BASELINE_UPDATE=1 writes the
// measured results to <out>/baseline.json and the doc to <out>/CSS_SUPPORT.md instead; review the diff and copy them to
// tests/visual/css/baseline.json and docs/CSS_SUPPORT.md.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { inches, inchesToPixels, type PresentationRenderer } from "@pdflapas/model";
import { createPdfkitRenderer, loadSystemFonts as loadPdfkitFonts } from "../../../packages/pdfkit/src/node";
import { PuppeteerGen } from "../../../packages/pptxgenjs/src/node";
import { PAGE_SIZES } from "../../../packages/pptxgenjs/src/pageLayouts";
import { createWasmRenderer, loadSystemFonts } from "../../../packages/wasm/src/node";
import { CSS_FIXTURE_RMSE, CSS_FIXTURE_TEXT_DELTA, SUPERSAMPLE_DPI } from "../thresholds";
import { readWords } from "../words";
import baseline from "./baseline.json";
import { CSS_RENDERERS, cssSupportDoc, type CssBaseline, type CssRenderer, type CssResult } from "./doc";
import { CSS_FIXTURE_BOX, CSS_FIXTURES, wrapFixture } from "./fixtures";

const selected = process.argv.slice(2);
const fixtures = selected.length ? CSS_FIXTURES.filter(fixture => selected.includes(fixture.name) || selected.includes(fixture.group)) : CSS_FIXTURES;
const root = join(tmpdir(), "css-fidelity");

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

// The crop: the component box padded by 3 px, as the other suites crop objects.
const x0 = Math.floor(inchesToPixels(inches(CSS_FIXTURE_BOX.x))) - 3;
const y0 = Math.floor(inchesToPixels(inches(CSS_FIXTURE_BOX.y))) - 3;
const width = Math.ceil(inchesToPixels(inches(CSS_FIXTURE_BOX.w))) + 7;
const height = Math.ceil(inchesToPixels(inches(CSS_FIXTURE_BOX.h))) + 7;

/** The words pdftotext reads inside the crop of `pdf` (see readWords). */
async function words(pdf: string): Promise<{ text: string; x: number; y: number }[]> {
    const out: { text: string; x: number; y: number }[] = [];

    for (const word of readWords(await run(["pdftotext", "-bbox", "-f", "1", "-l", "1", pdf, "-"]))) {
        if (word.x >= x0 && word.y >= y0 && word.x < x0 + width && word.y < y0 + height) {
            out.push(word);
        }
    }

    return out;
}

const dirs = process.env.FONT_DIRS?.split(":");
// Each renderer with its own default fonts (PDFKit's leave out bitmap colour emoji, which it cannot draw). Missing faces
// are part of what the fonts fixtures measure: the text is drawn in a fallback face and scored.
const wasm = await createWasmRenderer({ fonts: await loadSystemFonts({ dirs }), onMissingFont: "ignore" });
const pdfkit = await createPdfkitRenderer({ fonts: await loadPdfkitFonts({ dirs }), onMissingFont: "ignore" });
const renderers: readonly (readonly [CssRenderer, PresentationRenderer])[] = [
    ["wasm", wasm],
    ["pdfkit", pdfkit],
];
const expected = baseline as CssBaseline;
const measured: Record<string, Record<CssRenderer, CssResult>> = {};
const failures: string[] = [];
const started = performance.now();

console.log(`| fixture | ${Object.values(CSS_RENDERERS).join(" | ")} |\n|---|---|---|`);
for (const fixture of fixtures) {
    const out = join(root, fixture.name);
    // Chromium, opted into by name, is the reference.
    const deck = (renderer: PresentationRenderer | "puppeteer") => {
        const presentation = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { renderer });

        presentation.registerComponent("css/fixture", 1, { schema: z.object({}), render: () => wrapFixture(fixture.html) });
        presentation.addSlide().addComponent({ type: "css/fixture", version: 1, props: {} }, { ...CSS_FIXTURE_BOX, objectName: fixture.name });

        return presentation;
    };
    const crop = async (name: string, pdf: Uint8Array) => {
        const at = (px: number) => String(Math.round((px * SUPERSAMPLE_DPI) / 96));

        writeFileSync(join(out, `${name}.pdf`), pdf);
        // The crop at SUPERSAMPLE_DPI, area-averaged onto its 96 dpi px.
        await run(["pdftoppm", "-r", String(SUPERSAMPLE_DPI), "-f", "1", "-l", "1", "-x", at(x0), "-y", at(y0), "-W", at(width), "-H", at(height), "-singlefile", join(out, `${name}.pdf`), join(out, name)]);
        await run(["magick", join(out, `${name}.ppm`), "-scale", `${width}x${height}!`, join(out, `${name}.png`)]);
        rmSync(join(out, `${name}.ppm`));
    };

    mkdirSync(out, { recursive: true });
    await crop("chromium", await deck("puppeteer").toPdf());
    const chromiumWords = await words(join(out, "chromium.pdf"));
    const results: Partial<Record<CssRenderer, CssResult>> = {};

    for (const [engine, renderer] of renderers) {
        let pdf: Uint8Array;

        try {
            pdf = await deck(renderer).toPdf();
        } catch (error) {
            results[engine] = { result: "unsupported", message: (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim() };
            continue;
        }

        await crop(engine, pdf);
        const engineWords = await words(join(out, `${engine}.pdf`));
        let textDelta = 0;
        let unmatched = Math.abs(chromiumWords.length - engineWords.length);

        for (const [i, word] of chromiumWords.entries()) {
            const other = engineWords[i];

            if (other === undefined || other.text !== word.text) {
                unmatched++;
                continue;
            }

            textDelta = Math.max(textDelta, Math.hypot(other.x - word.x, other.y - word.y));
        }

        const score = Number((await rmse(join(out, "chromium.png"), join(out, `${engine}.png`))).toFixed(4));
        const delta = Number(textDelta.toFixed(2));
        const pass = score <= CSS_FIXTURE_RMSE && delta <= CSS_FIXTURE_TEXT_DELTA && unmatched === 0;

        results[engine] = { result: pass ? "pass" : "fail", rmse: score, textDelta: delta, unmatched };
    }

    const notMeasured = { result: "unsupported", message: "not measured" } as const;
    const fixtureResults = { wasm: results.wasm ?? notMeasured, pdfkit: results.pdfkit ?? notMeasured };
    const cells: string[] = [];

    measured[fixture.name] = fixtureResults;
    for (const [engine] of renderers) {
        const result = fixtureResults[engine];
        const before = expected[fixture.name]?.[engine];
        const text = result.result === "unsupported" ? `unsupported: ${result.message}` : `${result.result} (${result.rmse.toFixed(4)}, ${result.textDelta.toFixed(2)} px, ${result.unmatched} unmatched)`;
        let status = "";

        if (before === undefined) {
            failures.push(`${fixture.name} ${engine}: no baseline entry`);
            status = " CHANGED (no baseline)";
        } else if (before.result !== result.result || (before.result === "unsupported" && result.result === "unsupported" && before.message !== result.message)) {
            failures.push(`${fixture.name} ${engine}: ${before.result} in baseline.json, now ${text}${before.result === "pass" ? " (regression)" : " (record it with WASM_BASELINE_UPDATE=1)"}`);
            status = ` CHANGED (was ${before.result})`;
        }

        cells.push(`${text.replaceAll("|", "\\|")}${status}`);
    }

    console.log(`| ${fixture.name} | ${cells.join(" | ")} |`);
}

for (const stale of Object.keys(expected).filter(name => !CSS_FIXTURES.some(fixture => fixture.name === name))) {
    failures.push(`${stale}: in baseline.json but not a fixture`);
}

console.log(`\n${fixtures.length} fixtures in ${((performance.now() - started) / 1000).toFixed(1)} s (${root})`);
await wasm.close();
await pdfkit.close();

if (process.env.WASM_BASELINE_UPDATE === "1") {
    const next = { ...expected, ...measured };

    writeFileSync(join(root, "baseline.json"), `${JSON.stringify(next, null, 2)}\n`);
    writeFileSync(join(root, "CSS_SUPPORT.md"), cssSupportDoc(next));
    console.log(`Wrote ${join(root, "baseline.json")} and ${join(root, "CSS_SUPPORT.md")}; review them and copy them to tests/visual/css/baseline.json and docs/CSS_SUPPORT.md.`);
} else if (failures.length) {
    console.error(`\nCSS fidelity suite failed (results differ from tests/visual/css/baseline.json):\n- ${failures.join("\n- ")}`);
    process.exit(1);
} else {
    console.log(`CSS fidelity suite passed: every result matches tests/visual/css/baseline.json.`);
}
