// Builds examples/COMPARISON.md: every page of the examples that use only the PptxGenJS API, as PowerPoint's PDF export
// and LibreOffice draw the .pptx pptxgenjs writes, and as PdfLapas (WASM renderer) draws the same code on its PowerPoint
// and LibreOffice targets, with the RMSE of each PdfLapas page against its reference. Pages are scored like the paged
// and CSS suites: rasterised at SUPERSAMPLE_DPI and area-averaged onto the 96 dpi grid (tests/visual/thresholds.ts).
//
// 1. `bun examples/comparison/build.ts decks <dir>` (after `bun run build`, as for any example) writes <dir>/<deck>.pptx
//    from pptxgenjs. PowerPoint's PDF export is not available in CI or Docker: export each one by hand as <deck>.pdf
//    into .visual-parity/powerpoint/.
// 2. In the visual Docker image (LibreOffice and the fonts are pinned there; --tsconfig-override lets the examples import
//    @pdflapas/* from the sources, as the image has no built packages):
//      sh scripts/test-visual-docker.sh --tsconfig-override=tsconfig.json examples/comparison/build.ts build /out/examples /out/powerpoint
//    writes COMPARISON.md and comparison/ into .visual-parity/examples/. The last argument rasterises the PowerPoint PDFs
//    into comparison/powerpoint/; leave it out to keep the committed PowerPoint pages and refresh the other columns.
// 3. `rm -rf examples/comparison/images examples/comparison/powerpoint && cp -r .visual-parity/examples/. examples/`
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import PptxGenJS from "pptxgenjs";
import { closeDefaultRenderer, PuppeteerGen, PuppeteerGenLibreOffice, PuppeteerGenPowerPoint } from "@pdflapas/pptxgenjs";
import { SUPERSAMPLE_DPI } from "../../tests/visual/thresholds";
import { buildCompanyReport } from "../company-report";
import { createCustomLayoutSlide, createMultiSlidePresentation, createPositioningSlide, createTableSlide, createTextStylingSlide } from "../comprehensive-example";
import { buildImagesDeck, png } from "../images";
import { buildMedicalReport } from "../medical-report";
import { buildMigrationDeck } from "../migration";
import { buildShapesDeck } from "../shapes";
import { buildTablesDeck } from "../tables";
import { buildTextDeck } from "../text";

/** Width in px of the pictures COMPARISON.md shows. */
const THUMBNAIL_WIDTH = 360;
// shortcut: committed pictures are palette PNGs to keep the folder small. The PowerPoint pages, which are also the
// scoring reference, keep 256 colours (0.001 to 0.003 RMSE from the full raster); go lossless if that ever matters.
const REFERENCE_COLOURS = "256";
const THUMBNAIL_COLOURS = "64";
const COLUMNS = ["powerpoint", "libreoffice", "pdflapas-powerpoint", "pdflapas-libreoffice"] as const;
const [mode, ...dirs] = process.argv.slice(2);
// Resolved before the script moves into its working directory.
const [dir, powerPointPdfs] = dirs.map(arg => resolve(arg));
const work = mkdtempSync(join(tmpdir(), "examples-comparison-"));
// The images example names its file relative to the working directory, as PptxGenJS resolves it.
const pixelPath = "pixel.png";

writeFileSync(join(work, pixelPath), Buffer.from(png, "base64"));
process.chdir(work);

// Every deck is built by the example's own code. comprehensive-example's page-size example is left out: its PDF half
// sizes the pages with PdfLapas's PAGE_SIZES, so it is not the same code on both.
// `issue` names the open issue behind a known difference, shown where the deck cannot be scored.
const DECKS: readonly { name: string; source: string; build: (pres: PuppeteerGen) => void; issue?: string }[] = [
    { name: "migration", source: "migration.ts", build: buildMigrationDeck },
    { name: "text", source: "text.ts", build: buildTextDeck },
    { name: "tables", source: "tables.ts", build: buildTablesDeck },
    { name: "shapes", source: "shapes.ts", build: buildShapesDeck },
    { name: "images", source: "images.ts", build: pres => buildImagesDeck(pres, pixelPath) },
    { name: "company-report", source: "company-report.ts", build: buildCompanyReport },
    { name: "medical-report", source: "medical-report.ts", build: buildMedicalReport },
    { name: "comprehensive-positioning", source: "comprehensive-example.ts", build: createPositioningSlide },
    { name: "comprehensive-text-styling", source: "comprehensive-example.ts", build: createTextStylingSlide },
    { name: "comprehensive-tables", source: "comprehensive-example.ts", build: createTableSlide },
    { name: "comprehensive-multiple-slides", source: "comprehensive-example.ts", build: createMultiSlidePresentation },
    { name: "comprehensive-custom-layout", source: "comprehensive-example.ts", build: createCustomLayoutSlide, issue: "#962" },
];

async function run(command: string[], ok = [0]): Promise<string> {
    const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);

    if (!ok.includes(code)) {
        throw new Error(`${command.join(" ")} failed (${code})\n${stderr || stdout}`);
    }

    return `${stdout}\n${stderr}`;
}

/** Writes `<dir>/<deck>.pptx` for every deck, from pptxgenjs. */
async function writeDecks(dir: string): Promise<void> {
    mkdirSync(dir, { recursive: true });
    for (const deck of DECKS) {
        const pres = new PptxGenJS();

        // The examples call only the PptxGenJS API on it, which pptxgenjs implements; they are typed for PdfLapas's class.
        deck.build(pres as unknown as PuppeteerGen);
        console.log(await pres.writeFile({ fileName: join(dir, `${deck.name}.pptx`) }));
    }
}

/**
 * Rasterises every page of `pdf` to `<prefix>-<n>.png` on its 96 dpi grid: drawn at SUPERSAMPLE_DPI, cut or padded to
 * that grid's size at SUPERSAMPLE_DPI and area-averaged onto it, as tests/visual/paged/compare.ts does. The grid is
 * rounded, not ceiled, so LibreOffice's 960.009 pt wide 13.33 in pages land on the same 1280 px as everyone else's.
 * `colours` writes palette PNGs. Returns the files.
 */
async function rasterise(pdf: string, prefix: string, colours?: string): Promise<string[]> {
    const sizes = [...(await run(["pdfinfo", "-f", "1", "-l", "9999", pdf])).matchAll(/^Page +\d+ size: +([\d.]+) x ([\d.]+) pts/gm)];
    const raw = join(work, "raw");
    const files: string[] = [];

    await run(["pdftoppm", "-r", String(SUPERSAMPLE_DPI), pdf, raw]);
    for (const [index, size] of sizes.entries()) {
        const [w, h] = [Math.round((Number(size[1]) * 96) / 72), Math.round((Number(size[2]) * 96) / 72)];
        const source = `${Math.round((w * SUPERSAMPLE_DPI) / 96)}x${Math.round((h * SUPERSAMPLE_DPI) / 96)}`;
        // pdftoppm numbers the pages of a document with more than one with as many digits as the last one has.
        const ppm = `${raw}-${sizes.length > 1 ? String(index + 1).padStart(String(sizes.length).length, "0") : "1"}.ppm`;
        const file = `${prefix}-${index + 1}.png`;

        await run(["magick", ppm, "-background", "white", "-extent", source, "-scale", `${w}x${h}!`, "-strip", ...(colours ? ["-colors", colours, `PNG8:${file}`] : [file])]);
        rmSync(ppm);
        files.push(file);
    }

    return files;
}

/** Normalized RMSE of two pages of one size. */
async function rmse(a: string, b: string): Promise<{ kind: "score"; value: number } | { kind: "size-differs" }> {
    const [sizeA, sizeB] = await Promise.all([run(["magick", "identify", "-format", "%wx%h", a]), run(["magick", "identify", "-format", "%wx%h", b])]);

    if (sizeA.trim() !== sizeB.trim()) {
        return { kind: "size-differs" };
    }

    const output = await run(["magick", "compare", "-metric", "RMSE", a, b, "null:"], [0, 1]);
    const value = output.match(/\((\d*\.?\d+(?:e-?\d+)?)\)/)?.[1];

    if (value === undefined) {
        throw new Error(`cannot parse RMSE: ${output}`);
    }

    return { kind: "score", value: Number(value) };
}

/** Writes COMPARISON.md and comparison/{images,powerpoint}/ into `out`. */
async function build(out: string, powerPointPdfs: string | undefined): Promise<void> {
    const images = join(out, "comparison", "images");
    const powerPointPages = join(out, "comparison", "powerpoint");
    const committedPowerPoint = join(import.meta.dir, "powerpoint");

    mkdirSync(images, { recursive: true });
    mkdirSync(powerPointPages, { recursive: true });
    if (!powerPointPdfs && resolve(committedPowerPoint) !== resolve(powerPointPages)) {
        cpSync(committedPowerPoint, powerPointPages, { recursive: true });
    }

    await writeDecks(work);
    const profile = join(work, "libreoffice-profile");

    await run(["libreoffice", "--headless", `-env:UserInstallation=file://${profile}`, "--convert-to", "pdf", "--outdir", work, ...DECKS.map(deck => join(work, `${deck.name}.pptx`))]);

    const summary: string[] = [];
    const sections: string[] = [];

    for (const deck of DECKS) {
        const pages: Record<(typeof COLUMNS)[number], string[]> = { powerpoint: [], libreoffice: [], "pdflapas-powerpoint": [], "pdflapas-libreoffice": [] };

        if (powerPointPdfs) {
            pages.powerpoint = await rasterise(join(powerPointPdfs, `${deck.name}.pdf`), join(powerPointPages, deck.name), REFERENCE_COLOURS);
        } else {
            for (let page = 1; existsSync(join(powerPointPages, `${deck.name}-${page}.png`)); page++) {
                pages.powerpoint.push(join(powerPointPages, `${deck.name}-${page}.png`));
            }
        }

        pages.libreoffice = await rasterise(join(work, `${deck.name}.pdf`), join(work, `${deck.name}-libreoffice`));
        for (const [column, Target] of [
            ["pdflapas-powerpoint", PuppeteerGenPowerPoint],
            ["pdflapas-libreoffice", PuppeteerGenLibreOffice],
        ] as const) {
            const pres = new Target();

            deck.build(pres);
            writeFileSync(join(work, `${deck.name}-${column}.pdf`), await pres.toPdf());
            pages[column] = await rasterise(join(work, `${deck.name}-${column}.pdf`), join(work, `${deck.name}-${column}`));
        }

        const count = Math.max(...COLUMNS.map(column => pages[column].length));
        const scores: { powerpoint: number[]; libreoffice: number[] } = { powerpoint: [], libreoffice: [] };
        const rows: string[] = [];

        for (let page = 1; page <= count; page++) {
            const cells: string[] = [];

            for (const column of COLUMNS) {
                const file = pages[column][page - 1];

                if (!file) {
                    cells.push("no page");
                    continue;
                }

                // The PowerPoint page is committed already, so the page itself is shown, scaled down.
                const src = column === "powerpoint" ? `comparison/powerpoint/${deck.name}-${page}.png` : `comparison/images/${deck.name}-${page}-${column}.png`;

                if (column !== "powerpoint") {
                    await run(["magick", file, "-resize", `${THUMBNAIL_WIDTH}x`, "-strip", "-colors", THUMBNAIL_COLOURS, `PNG8:${join(out, src)}`]);
                }

                let cell = `<img src="${src}" width="${THUMBNAIL_WIDTH}" alt="${deck.name} page ${page}, ${column}">`;

                if (column.startsWith("pdflapas-")) {
                    const target = column === "pdflapas-powerpoint" ? "powerpoint" : "libreoffice";
                    const reference = pages[target][page - 1];
                    const score = reference ? await rmse(reference, file) : undefined;

                    if (score?.kind === "score") {
                        scores[target].push(score.value);
                        cell += `<br>RMSE ${score.value.toFixed(4)}`;
                    } else {
                        cell += `<br>RMSE n/a (${score ? `page size differs${deck.issue ? `, ${deck.issue}` : ""}` : "no reference page"})`;
                    }
                }

                cells.push(cell);
            }

            rows.push(`| ${page} | ${cells.join(" | ")} |`);
        }

        const mean = (values: number[]) => {
            let sum = 0;

            for (const value of values) {
                sum += value;
            }

            return values.length ? (sum / values.length).toFixed(4) : "n/a";
        };

        summary.push(`| [${deck.name}](#${deck.name}) | [\`${deck.source}\`](./${deck.source}) | ${count} | ${mean(scores.powerpoint)} | ${mean(scores.libreoffice)} |`);
        sections.push(`## ${deck.name}

From [\`${deck.source}\`](./${deck.source}).

| Page | PowerPoint | LibreOffice | PdfLapas, PowerPoint target | PdfLapas, LibreOffice target |
| ---- | ---------- | ----------- | --------------------------- | ---------------------------- |
${rows.join("\n")}`);
        console.log(`${deck.name}: ${count} pages, RMSE ${mean(scores.powerpoint)} (PowerPoint target), ${mean(scores.libreoffice)} (LibreOffice target)`);
    }

    await closeDefaultRenderer();
    writeFileSync(
        join(out, "COMPARISON.md"),
        `<!-- Generated by examples/comparison/build.ts (see its header for the steps); do not edit by hand. -->

# Examples compared with PowerPoint and LibreOffice

The examples below use only the PptxGenJS API, so the same code runs on pptxgenjs and on PdfLapas. Two parts that are
PdfLapas-only are left out: \`tables.ts\`'s \`tableToSlides()\` from HTML markup, and \`comprehensive-example.ts\`'s
page-size example, which sizes its PDFs with \`PAGE_SIZES\`. Each deck is drawn four ways:

- **PowerPoint**: the \`.pptx\` that pptxgenjs 4.0.1 writes, through PowerPoint's PDF export.
- **LibreOffice**: the same \`.pptx\`, converted to PDF by LibreOffice in the visual Docker image (\`tests/visual/Dockerfile\`).
- **PdfLapas, PowerPoint target**: the same code on \`PuppeteerGenPowerPoint\`, drawn by the default WASM renderer.
- **PdfLapas, LibreOffice target**: the same code on \`PuppeteerGenLibreOffice\` (the default export), drawn by the WASM renderer.

Each PdfLapas page has its normalized RMSE against its target's reference (0 is identical), scored as the paged and CSS
suites score: each page rasterised at ${SUPERSAMPLE_DPI} dpi and area-averaged onto the 96 dpi grid. A page without a score says
why. The PowerPoint pages are kept as 256-colour PNGs on that grid, which adds about 0.001 to 0.003 to the
PowerPoint-target scores. The PdfLapas and LibreOffice pages use the fonts of the Docker image (Liberation Sans for
Arial); PowerPoint's PDF export embeds the fonts it drew with.

## Refreshing

The LibreOffice and PdfLapas columns are regenerated in the visual Docker image, with the PowerPoint pages kept:

\`\`\`bash
sh scripts/test-visual-docker.sh --tsconfig-override=tsconfig.json examples/comparison/build.ts build /out/examples
rm -rf examples/comparison/images examples/comparison/powerpoint && cp -r .visual-parity/examples/. examples/
\`\`\`

The PowerPoint column is refreshed by hand, since PowerPoint's PDF export runs in neither CI nor Docker: after
\`bun run build\`, \`bun examples/comparison/build.ts decks <dir>\` writes each deck's \`.pptx\`; export each one from
PowerPoint as \`.visual-parity/powerpoint/<deck>.pdf\`, then run the Docker command above with \`/out/powerpoint\` as its
last argument.

## Summary

Mean RMSE over each deck's pages.

| Deck | Example | Pages | PowerPoint target | LibreOffice target |
| ---- | ------- | ----- | ----------------- | ------------------ |
${summary.join("\n")}

${sections.join("\n\n")}
`,
    );
    console.log(`Wrote ${join(out, "COMPARISON.md")}`);
}

try {
    if (mode === "decks" && dir) {
        await writeDecks(dir);
    } else if (mode === "build" && dir) {
        await build(dir, powerPointPdfs);
    } else {
        throw new Error("usage: bun examples/comparison/build.ts decks <dir> | build <out-dir> [<powerpoint-pdf-dir>]");
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}
