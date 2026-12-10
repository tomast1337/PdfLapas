import { mkdtemp, readdir, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { JSDOM } from "jsdom";
import pptxgen from "pptxgenjs";
import { PuppeteerGen } from "../../packages/pptxgenjs/src/node";
import { PARITY_REGIONS, populateParityFixture } from "./fixture";
import { galleryPageTitles, writeVisualGallery } from "./gallery";
import { CROP_TARGET, PAGE_THRESHOLD } from "./thresholds";

const threshold = Number(process.env.VISUAL_DIFF_THRESHOLD ?? PAGE_THRESHOLD);

if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new Error("VISUAL_DIFF_THRESHOLD must be a number between 0 and 1");
}

const requiredTools = ["libreoffice", "pdftoppm", "magick"] as const;

for (const tool of requiredTools) {
    if (!Bun.which(tool)) {
        throw new Error(`Visual comparison requires '${tool}' on PATH`);
    }
}

async function run(command: string[], acceptedExitCodes = [0]): Promise<string> {
    const process = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
    const [exitCode, stdout, stderr] = await Promise.all([process.exited, new Response(process.stdout).text(), new Response(process.stderr).text()]);

    if (!acceptedExitCodes.includes(exitCode)) {
        throw new Error(`${command.join(" ")} failed (${exitCode})\n${stderr || stdout}`);
    }

    return `${stdout}\n${stderr}`.trim();
}

const artifacts = await mkdtemp(join(tmpdir(), "puppeteer-gen-parity-"));
const referencePptx = join(artifacts, "reference.pptx");
const referencePdf = join(artifacts, "reference.pdf");
const actualPdf = join(artifacts, "actual.pdf");
const wasmPdf = join(artifacts, "wasm.pdf");

// PptxGenJS's tableToSlides API reads a browser-global DOM. JSDOM supplies
// computed styles, while these two layout/text shims provide the properties
// its synchronous extractor consumes.
const sourceDom = new JSDOM("<!DOCTYPE html><html><body></body></html>");

Object.defineProperty(sourceDom.window.HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
        return parseFloat(this.style.width) || Number(this.getAttribute("width")) || 0;
    },
});
Object.defineProperty(sourceDom.window.HTMLElement.prototype, "innerText", {
    configurable: true,
    get(this: HTMLElement) {
        const read = (node: Node): string => (node.nodeType === node.TEXT_NODE ? (node.nodeValue ?? "") : node instanceof sourceDom.window.HTMLBRElement ? "\n" : Array.from(node.childNodes).map(read).join(""));

        return read(this).trim();
    },
});
// PptxGenJS asks for the same computed style dozens of times per table cell.
// JSDOM computes a new declaration on every call. Under Bun 1.4.0, creating
// all those duplicates makes a later cssstyle mutation grow native memory
// without bound, so reuse declarations for this immutable fixture DOM.
const computedStyles = new WeakMap<Element, CSSStyleDeclaration>();
const getComputedStyle = sourceDom.window.getComputedStyle.bind(sourceDom.window);

sourceDom.window.getComputedStyle = ((element: Element, pseudoElement?: string | null) => {
    if (pseudoElement) {
        return getComputedStyle(element, pseudoElement);
    }

    const cached = computedStyles.get(element);

    if (cached) {
        return cached;
    }

    const style = getComputedStyle(element);

    computedStyles.set(element, style);

    return style;
}) as typeof sourceDom.window.getComputedStyle;
Object.assign(globalThis, { document: sourceDom.window.document, window: sourceDom.window });
const progress = (stage: string) => {
    if (process.env.VISUAL_PROGRESS) {
        console.log(`[visual] ${stage}`);
    }
};

const reference = new pptxgen();

reference.defineLayout({ name: "PARITY", width: 10, height: 5.625 });
reference.layout = "PARITY";
progress("populate reference");
populateParityFixture(reference);
progress("write reference pptx");
await reference.writeFile({ fileName: referencePptx });

// The same layout calls as the reference, so the parity run exercises pres.layout too. Puppeteer, opted into, is
// gated below; the default renderer (WASM) draws the same deck after it and is reported (test:visual:wasm gates it per deck).
const actual = new PuppeteerGen(undefined, { renderer: "puppeteer" });
const wasmActual = new PuppeteerGen();

for (const [deck, file] of [
    [actual, actualPdf],
    [wasmActual, wasmPdf],
] as const) {
    deck.defineLayout({ name: "PARITY", width: 10, height: 5.625 });
    deck.layout = "PARITY";
    progress(`populate ${file}`);
    populateParityFixture(deck);
    progress(`write ${file}`);
    await deck.writeFile({ fileName: file });
}

const libreOfficeProfile = join(artifacts, "libreoffice-profile");

progress("convert reference pdf");
await run(["libreoffice", "--headless", `-env:UserInstallation=file://${libreOfficeProfile}`, "--convert-to", "pdf", "--outdir", artifacts, referencePptx]);
progress("rasterize PDFs");
await run(["pdftoppm", "-png", "-r", "96", referencePdf, join(artifacts, "reference")]);
await run(["pdftoppm", "-png", "-r", "96", actualPdf, join(artifacts, "actual")]);
await run(["pdftoppm", "-png", "-r", "96", wasmPdf, join(artifacts, "wasm")]);

const files = await readdir(artifacts);
const pageNumber = (file: string) => Number(file.match(/-(\d+)\.png$/)?.[1]);
const referencePages = files.filter(file => /^reference-\d+\.png$/.test(file)).sort((a, b) => pageNumber(a) - pageNumber(b));
const actualPages = files.filter(file => /^actual-\d+\.png$/.test(file)).sort((a, b) => pageNumber(a) - pageNumber(b));
const wasmPages = files.filter(file => /^wasm-\d+\.png$/.test(file)).sort((a, b) => pageNumber(a) - pageNumber(b));

if (referencePages.length !== actualPages.length || referencePages.length !== wasmPages.length || referencePages.length === 0) {
    throw new Error(`Page count mismatch: reference=${referencePages.length}, actual=${actualPages.length}, wasm=${wasmPages.length}`);
}

// Checked on every run, gallery or not, so a title rule that stops matching the printed pages fails in CI (#225).
const pageTitles = galleryPageTitles(actual.getModel());

if (pageTitles.length !== referencePages.length) {
    throw new Error(`Gallery titles do not match the pages: titles=${pageTitles.length}, pages=${referencePages.length}`);
}

const pageDigits = Math.max(2, String(referencePages.length).length);
const pageFiles = await Promise.all(
    referencePages.map(async (referencePage, index) => {
        const page = String(index + 1).padStart(pageDigits, "0");
        const referenceName = `${page}-reference.png`;
        const actualName = `${page}-actual.png`;

        await Promise.all([rename(join(artifacts, referencePage), join(artifacts, referenceName)), rename(join(artifacts, actualPages[index]!), join(artifacts, actualName))]);

        return { page, title: pageTitles[index] ?? "", referenceName, actualName };
    }),
);

const pageScores: number[] = [];

for (const page of pageFiles) {
    const output = await run(["magick", "compare", "-metric", "RMSE", join(artifacts, page.referenceName), join(artifacts, page.actualName), join(artifacts, `${page.page}-diff.png`)], [0, 1]);
    const normalizedScore = output.match(/\((\d*\.?\d+(?:e-?\d+)?)\)/)?.[1];

    if (!normalizedScore) {
        throw new Error(`Could not parse ImageMagick metric: ${output}`);
    }

    pageScores.push(Number(normalizedScore));
}

const regionFailures: string[] = [];

for (const region of PARITY_REGIONS) {
    const pageIndex = region.page - 1;
    const page = pageFiles[pageIndex]!;
    const geometry = `${region.w}x${region.h}+${region.x}+${region.y}`;
    const referenceCrop = join(artifacts, `${page.page}-${region.name}-reference.png`);
    const actualCrop = join(artifacts, `${page.page}-${region.name}-actual.png`);

    await run(["magick", join(artifacts, page.referenceName), "-crop", geometry, "+repage", referenceCrop]);
    await run(["magick", join(artifacts, page.actualName), "-crop", geometry, "+repage", actualCrop]);
    const output = await run(["magick", "compare", "-metric", "RMSE", referenceCrop, actualCrop, join(artifacts, `${page.page}-${region.name}-diff.png`)], [0, 1]);
    const metric = output.match(/\((\d*\.?\d+(?:e-?\d+)?)\)/)?.[1];

    if (!metric) {
        throw new Error(`Could not parse region metric: ${output}`);
    }

    const score = Number(metric);

    console.log(`${region.name}: ${score.toFixed(4)} (limit ${region.threshold.toFixed(4)})`);
    if (score > region.threshold) {
        regionFailures.push(`${region.name}: ${score.toFixed(4)} > ${region.threshold}`);
    }
}

// The default renderer (WASM) on the same pages and crops, against the same reference: reported, not gated.
const wasmPageScores: number[] = [];
const wasmCropScores: number[] = [];

for (const [index, wasmPage] of wasmPages.entries()) {
    const output = await run(["magick", "compare", "-metric", "RMSE", join(artifacts, pageFiles[index]!.referenceName), join(artifacts, wasmPage), "null:"], [0, 1]);
    const metric = output.match(/\((\d*\.?\d+(?:e-?\d+)?)\)/)?.[1];

    if (!metric) {
        throw new Error(`Could not parse ImageMagick metric: ${output}`);
    }

    wasmPageScores.push(Number(metric));
}

for (const region of PARITY_REGIONS) {
    const page = pageFiles[region.page - 1]!;
    const wasmCrop = join(artifacts, `${page.page}-${region.name}-wasm.png`);

    await run(["magick", join(artifacts, wasmPages[region.page - 1]!), "-crop", `${region.w}x${region.h}+${region.x}+${region.y}`, "+repage", wasmCrop]);
    const output = await run(["magick", "compare", "-metric", "RMSE", join(artifacts, `${page.page}-${region.name}-reference.png`), wasmCrop, "null:"], [0, 1]);
    const metric = output.match(/\((\d*\.?\d+(?:e-?\d+)?)\)/)?.[1];

    if (!metric) {
        throw new Error(`Could not parse region metric: ${output}`);
    }

    console.log(`${region.name} (WASM): ${Number(metric).toFixed(4)}`);
    wasmCropScores.push(Number(metric));
}

const median = (scores: readonly number[]) => [...scores].sort((a, b) => a - b)[Math.floor(scores.length / 2)] ?? 0;

console.log(`WASM (default renderer) RMSE by page: ${wasmPageScores.map(score => score.toFixed(4)).join(", ")}`);
console.log(
    `WASM pages: median ${median(wasmPageScores).toFixed(4)}, max ${Math.max(...wasmPageScores).toFixed(4)}; crops: median ${median(wasmCropScores).toFixed(4)}, ${wasmCropScores.filter(score => score <= CROP_TARGET).length} of ${wasmCropScores.length} at or below ${CROP_TARGET}`,
);

const worstScore = Math.max(...pageScores);

console.log(`Visual parity RMSE by page: ${pageScores.map(score => score.toFixed(4)).join(", ")}`);
console.log(`Acceptance threshold: ${threshold.toFixed(4)}`);
console.log(`Artifacts: ${artifacts}`);

if (worstScore > threshold) {
    throw new Error(`Visual difference ${worstScore.toFixed(4)} exceeds ${threshold.toFixed(4)}`);
}

if (regionFailures.length) {
    throw new Error(`Feature crop differences exceed acceptance:\n${regionFailures.join("\n")}`);
}

if (process.env.VISUAL_GALLERY_DIR) {
    const galleryDirectory = resolve(process.env.VISUAL_GALLERY_DIR);

    if (galleryDirectory === resolve(".")) {
        throw new Error("VISUAL_GALLERY_DIR must not be the repository root");
    }

    await writeVisualGallery(artifacts, pageFiles, pageScores, threshold, galleryDirectory);
    console.log(`Gallery: ${galleryDirectory}`);
}
