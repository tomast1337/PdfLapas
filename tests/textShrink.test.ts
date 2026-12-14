import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PuppeteerGenLibreOffice } from "../packages/pptxgenjs/src/node";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { createPdfkitRenderer, loadSystemFonts as loadPdfkitFonts } from "../packages/pdfkit/src/node";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";
import { installedAdvances } from "./installedFonts";

afterAll(closeBrowser);

// fit: "shrink" measured against LibreOffice 26.2's PDF export of synthetic decks (#970): 16pt Arial in a 4.4 x 1.6in box
// of repeated placeholder sentences, 19.2pt lines unshrunk. It takes the first autofit level that fits: 5 sentences keep
// 16pt on 0.9 of the line (17.28pt), 6 go to 16pt x 0.85, 14pt (0.925 gives 15pt, which needs a seventh line), on
// 0.9 of 16.8pt, and 9 to 16pt x 0.775, 12pt, on 0.8 of 14.4pt. Glyph heights and line pitches from pdftotext -bbox.
const SENTENCE = "Placeholder text that wraps over several lines.";
const CASES = [
    { sentences: 5, sizePt: 16, pitchPt: 17.28 },
    { sentences: 6, sizePt: 14, pitchPt: 15.12 },
    { sentences: 9, sizePt: 12, pitchPt: 11.52 },
] as const;
// Arial's (Liberation Sans's) hhea ascent plus descent, the height pdftotext gives a word, per pt of size.
const WORD_HEIGHT_PER_PT = 0.905 + 0.212;

describe("a shrink box takes LibreOffice's first autofit level that fits, in every renderer", () => {
    const pdftotext = Bun.which("pdftotext");
    const ready = pdftotext !== null && installedAdvances("Arial", false, false) !== undefined;
    const deck = (presentation: PuppeteerGenLibreOffice) => {
        for (const { sentences } of CASES) {
            presentation.addSlide().addText(Array<string>(sentences).fill(SENTENCE).join(" "), { x: 0.5, y: 0.5, w: 4.4, h: 1.6, fontSize: 16, fontFace: "Arial", valign: "top", fit: "shrink" });
        }

        return presentation;
    };
    const check = async (pdf: Uint8Array) => {
        const directory = await mkdtemp(join(tmpdir(), "text-shrink-"));

        try {
            const file = join(directory, "deck.pdf");

            await writeFile(file, pdf);
            const pages = Bun.spawnSync([pdftotext ?? "pdftotext", "-bbox", file, "-"])
                .stdout.toString()
                .split("<page ")
                .slice(1);

            for (const [index, { sentences, sizePt, pitchPt }] of CASES.entries()) {
                const bottoms: number[] = [];
                let height = 0;

                for (const [, yMin = "", yMax = ""] of (pages[index] ?? "").matchAll(/yMin="([\d.]+)" xMax="[\d.]+" yMax="([\d.]+)"/g)) {
                    height = Math.max(height, Number(yMax) - Number(yMin));
                    if (!bottoms.some(bottom => Math.abs(bottom - Number(yMax)) < 1)) {
                        bottoms.push(Number(yMax));
                    }
                }

                const pitch = ((bottoms.at(-1) ?? 0) - (bottoms[0] ?? 0)) / (bottoms.length - 1);

                expect({ sentences, size: Math.abs(height / WORD_HEIGHT_PER_PT - sizePt) < 0.1, pitch: Math.abs(pitch - pitchPt) < 0.1 }).toEqual({ sentences, size: true, pitch: true });
            }
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    };

    test.skipIf(!ready)("in the WASM renderer", async () => check(await deck(new PuppeteerGenLibreOffice(undefined, { renderer: await createWasmRenderer({ fonts: await loadSystemFonts() }) })).toPdf()), 60_000);
    test.skipIf(!ready)("in the PDFKit renderer", async () => check(await deck(new PuppeteerGenLibreOffice(undefined, { renderer: await createPdfkitRenderer({ fonts: await loadPdfkitFonts() }) })).toPdf()), 60_000);
    test.skipIf(!ready)("in Chromium", async () => check(await deck(new PuppeteerGenLibreOffice(undefined, { renderer: "puppeteer" })).toPdf()), 60_000);
});
