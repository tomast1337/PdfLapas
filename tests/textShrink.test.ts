import { afterAll, describe, expect, test } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PuppeteerGenLibreOffice, PuppeteerGenPowerPoint } from "../packages/pptxgenjs/src/node";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { createPdfkitRenderer, loadSystemFonts as loadPdfkitFonts } from "../packages/pdfkit/src/node";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";
import { installedAdvances } from "./installedFonts";
import { normalizeText } from "../packages/pptxgenjs/src/normalize/text";
import type { RenderingTarget } from "../packages/pptxgenjs/src/target/index";
import { spawnSync } from "node:child_process";
import { onPath } from "./onPath";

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
    const pdftotext = onPath("pdftotext") ? "pdftotext" : null;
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
            const pages = spawnSync(pdftotext ?? "pdftotext", ["-bbox", file, "-"])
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

describe("a shrunk spaced line moves as LibreOffice shortens it (ImpEditEngine::CreateLines)", () => {
    test("normalization states each spaced line's rule on the LibreOffice target only", () => {
        const shrinkOf = (options: Parameters<typeof normalizeText>[1], target: RenderingTarget = "libreoffice") => normalizeText("Lorem ipsum", { fontSize: 16, fit: "shrink", ...options }, target).paragraphs[0]?.lineBox.shrink;

        expect(shrinkOf({ lineSpacing: 30 })).toEqual({ kind: "fixed" });
        expect(shrinkOf({ lineSpacing: 10 })).toEqual({ kind: "fixed" });
        expect(shrinkOf({ lineSpacingMultiple: 1.5 })).toEqual({ kind: "bottom" });
        expect(shrinkOf({ lineSpacingMultiple: 0.8 })).toEqual({ kind: "top", share: 0.8 });
        expect(shrinkOf({ lineSpacingMultiple: 1 })).toBeUndefined();
        expect(shrinkOf({})).toBeUndefined();
        expect(shrinkOf({ lineSpacing: 30 }, "powerpoint")).toBeUndefined();
    });

    test("the HTML writes data-text-fit-line only in a shrink box", async () => {
        const html = async (fit: "shrink" | "none") => {
            const presentation = new PuppeteerGenLibreOffice();

            presentation.addSlide().addText("Lorem ipsum", { x: 0.5, y: 0.5, w: 4, h: 1, fontSize: 16, lineSpacingMultiple: 0.8, fit });
            presentation.addSlide().addText("Lorem ipsum", { x: 0.5, y: 0.5, w: 4, h: 1, fontSize: 16, lineSpacing: 30, fit });

            return (await presentation.toHtml()).html;
        };

        expect((await html("shrink")).match(/data-text-fit-line="[^"]*"/g)).toEqual(['data-text-fit-line="top 0.8"', 'data-text-fit-line="fixed"']);
        expect(await html("none")).not.toContain("data-text-fit-line");
    });

    // LibreOffice 26.2.7's PDF export of synthetic decks: one-line "LoremN ipsum dolor" paragraphs of 16pt Arial in a
    // 4.4 x 1.6in box at (0.5, 0.5)in. Each case's size, its first word's bottom (pdftotext -bbox yMax, pt) and the line pitch.
    const SPACED = [
        { spacing: { lineSpacingMultiple: 0.8 }, lines: 10, valign: "top", sizePt: 14, firstPt: 51.09, pitchPt: 10.77 },
        { spacing: { lineSpacingMultiple: 1.5 }, lines: 6, valign: "top", sizePt: 12, firstPt: 56.9, pitchPt: 17.26 },
        { spacing: { lineSpacingMultiple: 2 }, lines: 5, valign: "top", sizePt: 11, firstPt: 60.74, pitchPt: 21.12 },
        { spacing: { lineSpacing: 30 }, lines: 4, valign: "bottom", sizePt: 16, firstPt: 66.84, pitchPt: 26.99 },
        // No level fits a fixed 30pt line six times: the last level's 4pt text on 24pt lines.
        { spacing: { lineSpacing: 30 }, lines: 6, valign: "top", sizePt: 4, firstPt: 63.55, pitchPt: 23.98 },
        // Exact lines shorter than the text's ascent less its descent (#977): Chromium went to 15pt, 9.66pt apart, for
        // 11 lines and to 12pt instead of 14pt for 13.
        { spacing: { lineSpacing: 10 }, lines: 11, valign: "top", sizePt: 16, firstPt: 48.7, pitchPt: 9.01 },
        { spacing: { lineSpacing: 10 }, lines: 11, valign: "bottom", sizePt: 16, firstPt: 57.66, pitchPt: 9.02 },
        { spacing: { lineSpacing: 10 }, lines: 13, valign: "top", sizePt: 14, firstPt: 47.66, pitchPt: 7.99 },
    ] as const;
    const pdftotext = onPath("pdftotext") ? "pdftotext" : null;
    const ready = pdftotext !== null && installedAdvances("Arial", false, false) !== undefined;
    const deck = (presentation: PuppeteerGenLibreOffice) => {
        for (const { spacing, lines, valign } of SPACED) {
            const runs: { text: string; options: { breakLine: boolean } }[] = [];

            for (let line = 0; line < lines; line++) {
                runs.push({ text: `Lorem${line} ipsum dolor`, options: { breakLine: line < lines - 1 } });
            }

            presentation.addSlide().addText(runs, { x: 0.5, y: 0.5, w: 4.4, h: 1.6, fontSize: 16, fontFace: "Arial", valign, fit: "shrink", ...spacing });
        }

        return presentation;
    };
    const check = async (pdf: Uint8Array) => {
        const directory = await mkdtemp(join(tmpdir(), "text-shrink-spaced-"));

        try {
            const file = join(directory, "deck.pdf");

            await writeFile(file, pdf);
            const pages = spawnSync(pdftotext ?? "pdftotext", ["-bbox", file, "-"])
                .stdout.toString()
                .split("<page ")
                .slice(1);

            for (const [index, { spacing, lines, sizePt, firstPt, pitchPt }] of SPACED.entries()) {
                const words = new Map<string, { top: number; bottom: number }>();

                for (const [, yMin = "", yMax = "", word = ""] of (pages[index] ?? "").matchAll(/yMin="([\d.]+)" xMax="[\d.]+" yMax="([\d.]+)">(Lorem[01])</g)) {
                    words.set(word, { top: Number(yMin), bottom: Number(yMax) });
                }

                const [first, second] = [words.get("Lorem0"), words.get("Lorem1")];
                const size = first ? (first.bottom - first.top) / WORD_HEIGHT_PER_PT : 0;

                expect({ spacing, lines, size: Math.abs(size - sizePt) < 0.1, first: Math.abs((first?.bottom ?? 0) - firstPt) < 0.35, pitch: Math.abs((second?.bottom ?? 0) - (first?.bottom ?? 0) - pitchPt) < 0.1 }).toEqual({
                    spacing,
                    lines,
                    size: true,
                    first: true,
                    pitch: true,
                });
            }
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    };

    test.skipIf(!ready)("in the WASM renderer", async () => check(await deck(new PuppeteerGenLibreOffice(undefined, { renderer: await createWasmRenderer({ fonts: await loadSystemFonts() }) })).toPdf()), 60_000);
    test.skipIf(!ready)("in the PDFKit renderer", async () => check(await deck(new PuppeteerGenLibreOffice(undefined, { renderer: await createPdfkitRenderer({ fonts: await loadPdfkitFonts() }) })).toPdf()), 60_000);
    test.skipIf(!ready)("in Chromium", async () => check(await deck(new PuppeteerGenLibreOffice(undefined, { renderer: "puppeteer" })).toPdf()), 60_000);
});

// Chromium put each run's 0-height inline box at its glyphs' middle, above an exact line shorter than the text's ascent less
// its descent, which grew the line (#977): 16pt Arial on exact 10pt lines 10.59pt apart, 24pt 13.41pt, and 12 and 28pt runs
// on 8pt lines 13.69pt, on either target. LibreOffice 26.2.7's PDF export of the same synthetic decks keeps the exact pitch.
describe("exact line spacing shorter than the text keeps its pitch in Chromium", () => {
    const pdftotext = onPath("pdftotext") ? "pdftotext" : null;
    const ready = pdftotext !== null && installedAdvances("Arial", false, false) !== undefined;
    const CASES = [
        { sizes: [16], pitchPt: 10 },
        { sizes: [24], pitchPt: 10 },
        { sizes: [12, 28], pitchPt: 8 },
    ] as const;
    const pitches = async (presentation: PuppeteerGenLibreOffice | PuppeteerGenPowerPoint) => {
        for (const { sizes, pitchPt } of CASES) {
            const runs: { text: string; options: { fontSize: number; breakLine?: boolean } }[] = [];

            for (let line = 0; line < 4; line++) {
                for (const [index, fontSize] of sizes.entries()) {
                    runs.push({ text: index ? " dolor" : `Lorem${line} ipsum`, options: { fontSize, breakLine: index === sizes.length - 1 && line < 3 } });
                }
            }

            presentation.addSlide().addText(runs, { x: 0.3, y: 0.3, w: 9, h: 4.5, fontFace: "Arial", valign: "top", lineSpacing: pitchPt });
        }

        const directory = await mkdtemp(join(tmpdir(), "text-exact-spacing-"));

        try {
            const file = join(directory, "deck.pdf");

            await writeFile(file, await presentation.toPdf());
            const pages = spawnSync(pdftotext ?? "pdftotext", ["-bbox", file, "-"])
                .stdout.toString()
                .split("<page ")
                .slice(1);
            const found: number[] = [];

            for (const page of pages) {
                const bottoms: number[] = [];

                for (const [, yMax = ""] of page.matchAll(/yMax="([\d.]+)">Lorem\d</g)) {
                    bottoms.push(Number(yMax));
                }

                found.push(Math.round((((bottoms.at(-1) ?? 0) - (bottoms[0] ?? 0)) / (bottoms.length - 1)) * 10) / 10);
            }

            return found;
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    };
    const expected = CASES.map(({ pitchPt }) => pitchPt);

    test.skipIf(!ready)("on the LibreOffice target", async () => expect(await pitches(new PuppeteerGenLibreOffice(undefined, { renderer: "puppeteer" }))).toEqual(expected), 60_000);
    test.skipIf(!ready)("on the PowerPoint target", async () => expect(await pitches(new PuppeteerGenPowerPoint(undefined, { renderer: "puppeteer" }))).toEqual(expected), 60_000);
});
