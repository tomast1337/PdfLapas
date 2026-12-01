// #740, measured against PowerPoint's PDF export of synthetic decks: PowerPoint stacks a `wordArtVert` box whose text
// holds a keycap by glyph ink, each character its face's room above (0.166 of its win height), its glyf ink and a room
// below (369/2048 em in Arial and Calibri), a keycap its emoji and then its U+20E3 square (RENDERING_TARGETS.powerpoint.stackedText.ink).
import { afterAll, describe, expect, test } from "bun:test";
import type PptxGenJS from "pptxgenjs";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NormalizedTextRun } from "@pdflapas/model";
import { PuppeteerGenPowerPoint, readFontWinMetrics, readGlyphAdvances } from "../packages/pptxgenjs/src/index";
import type { GlyphAdvances } from "../packages/pptxgenjs/src/defaults";
import { fontMetricsLookup } from "../packages/pptxgenjs/src/fontMetrics";
import { normalizeText } from "../packages/pptxgenjs/src/normalize/text";
import { RENDERING_TARGETS } from "../packages/pptxgenjs/src/target";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";

afterAll(closeBrowser);

const KEYCAP = "1️⃣";
const NO_WARNINGS = () => {};
const codePoint = (character: string) => character.codePointAt(0) ?? 0;
// Arial's ink of L, o and m (glyf yMin, yMax) and its advances, the space mapped without ink.
const ARIAL_INK: GlyphAdvances = {
    unitsPerEm: 2048,
    advances: new Map([..."Lo m"].map(character => [codePoint(character), 1139])),
    ink: new Map<number, readonly [number, number]>([
        [codePoint("L"), [0, 1466]],
        [codePoint("o"), [-24, 1086]],
        [codePoint("m"), [0, 1086]],
    ]),
};
const lookup = fontMetricsLookup(undefined, null, () => ({ kind: "advances", advances: ARIAL_INK }), NO_WARNINGS);
const BOX: PptxGenJS.TextPropsOptions = { fontFace: "Arial", fontSize: 18, vert: "wordArtVert" };
const stack = (text: string, options: PptxGenJS.TextPropsOptions = {}, fonts = lookup) => normalizeText(text, { ...BOX, ...options }, "powerpoint", fonts);
const texts = (runs: readonly NormalizedTextRun[] = []) => runs.map(run => run.text);

describe("stacked by glyph ink (#740)", () => {
    const ink = RENDERING_TARGETS.powerpoint.stackedText.kind === "columns" ? RENDERING_TARGETS.powerpoint.stackedText.ink : undefined;
    // 18pt is 24px; Arial's win height 2288 of 2048 units, its room above 0.166 of it.
    const em = 24 / 2048;
    const above = 0.166 * 2288 * em;
    const below = (369 / 2048) * 24;
    const line = 2288 * em;
    const emojiAbove = (0.166 * 2724) / 2048;

    test("the PowerPoint target's values: Arial and Calibri's room below, the emoji's win metrics and room, the U+20E3 square", () => {
        expect(ink).toEqual({ textBelow: 369 / 2048, emoji: { winAscent: 2210 / 2048, winDescent: 514 / 2048 }, emojiBelow: 305 / 2048, mark: { size: 1434 / 2048, stroke: 124 / 2048 } });
        expect(RENDERING_TARGETS.libreoffice.stackedText).toEqual({ kind: "characterPerLine" });
    });

    test("steps each character its room above, its ink and its room below, its glyph shifted down to its ink's place", () => {
        const box = stack(`${KEYCAP}Lo m`);
        const paragraph = box.paragraphs[0];
        const runs = paragraph?.runs ?? [];
        // The run's own spacing (the advance grid's for its spaces), as the horizontal run has it.
        const spacing = normalizeText(`${KEYCAP}Lo m`, { fontFace: "Arial", fontSize: 18 }, "powerpoint", lookup).paragraphs[0]?.runs[1]?.characterSpacing ?? 0;

        expect(texts(runs)).toEqual([KEYCAP, "L", "o", " ", "m"]);
        // A character's advance (Arial's line, 2288 units) plus its letter-spacing is its box: room, ink, room.
        const step = (run?: NormalizedTextRun) => line + (run?.characterSpacing ?? 0) - spacing;

        expect(step(runs[1])).toBeCloseTo(above + 1466 * em + below, 9);
        expect(step(runs[2])).toBeCloseTo(above + 1110 * em + below, 9);
        expect(step(runs[3])).toBeCloseTo(above + below, 9);
        // Its ink top the room above below the advance's start, where the line puts the baseline 1854 units down.
        expect(runs[1]?.baselineOffset).toBeCloseTo(-(above + 1466 * em - 1854 * em), 9);
        expect(runs[2]?.baselineOffset).toBeCloseTo(-(above + 1086 * em - 1854 * em), 9);
        // The keycap: its ring the emoji's room above down, its square below it, the two boxes' rooms in its spacing.
        expect(runs[0]?.baselineOffset).toBeCloseTo(-emojiAbove * 24, 9);
        expect(runs[0]?.characterSpacing).toBeCloseTo((emojiAbove + 305 / 2048) * 24, 9);
        expect(runs[0]?.keycap?.mark?.gap).toBeCloseTo(305 / 2048 + emojiAbove, 12);
        expect(runs[0]?.keycap?.mark).toMatchObject({ size: 1434 / 2048, stroke: 124 / 2048 });
        // No cell room: the first box starts at the top inset. The paragraph's last column reaches the emoji's win ascent
        // and the mark's (Calibri's) win descent: 28.28pt at 18pt, 28.2 measured.
        expect(paragraph?.lineBox.cellRoom).toBeUndefined();
        expect(paragraph?.lineBox.height).toBeCloseTo(1.166 * 2288 * em, 9);
        expect(paragraph?.lineBox.markHeight).toBeCloseTo(1.166 * (2210 + 550) * em, 9);
    });

    test("keeps cells without a keycap, without the face's ink, with a bullet, and for an emoji that is not a keycap", () => {
        const cells = (text: string, options: PptxGenJS.TextPropsOptions = {}, fonts = lookup) => {
            const paragraph = stack(text, options, fonts).paragraphs[0];

            return { texts: texts(paragraph?.runs), room: paragraph?.lineBox.cellRoom !== undefined };
        };

        expect(cells("Lo m")).toEqual({ texts: ["Lo m"], room: true });
        expect(cells(`${KEYCAP}Lo m`, {}, fontMetricsLookup(undefined, null, null, NO_WARNINGS))).toEqual({ texts: [KEYCAP, "Lo m"], room: true });
        expect(cells(`${KEYCAP}Lo x`)).toEqual({ texts: [KEYCAP, "Lo x"], room: true });
        expect(cells(`${KEYCAP}Lo m`, { bullet: true })).toEqual({ texts: [KEYCAP, "Lo m"], room: true });
        expect(cells("L☺️o")).toEqual({ texts: ["L☺️o"], room: true });
        // The LibreOffice target keeps one character per line and writes no keycap.
        expect(texts(normalizeText(`${KEYCAP}Lo m`, BOX, "libreoffice", lookup).paragraphs[0]?.runs)).toEqual([`${KEYCAP}Lo m`]);
    });

    test("writes the keycap's square below its ring in the <svg>, the viewBox reaching its foot", async () => {
        const presentation = new PuppeteerGenPowerPoint(undefined, { resolveGlyphAdvances: () => ({ kind: "advances", advances: ARIAL_INK }) });

        presentation.addSlide().addText(`${KEYCAP}Lo m`, { x: 1, y: 1, w: 1, h: 3, ...BOX });
        const html = (await presentation.toHtml()).html;
        const height = 2300 / 2048 + 305 / 2048 + emojiAbove + 1434 / 2048;
        const svg = /<svg class="keycap" viewBox="0 -([\d.]+) 1.375 ([\d.]+)" style="width: 1.375em; height: ([\d.]+)em;[^"]*">(.*?)<\/svg>/.exec(html);
        const rects = [...(svg?.[4] ?? "").matchAll(/<rect x="([\d.]+)" y="([\d.-]+)" width="([\d.]+)"/g)].map(match => match.slice(1).map(Number));

        expect(Number(svg?.[2])).toBeCloseTo(height, 9);
        expect(Number(svg?.[3])).toBeCloseTo(height, 9);
        expect(rects).toHaveLength(2);
        // The square centred on the advance, its stroke inside it, `gap` below the ring's bottom (431 units below the baseline).
        const [x, y, width] = rects[1] ?? [];

        expect(x).toBeCloseTo((1.375 - 1434 / 2048 + 124 / 2048) / 2, 9);
        expect(y).toBeCloseTo(431 / 2048 + 305 / 2048 + emojiAbove + 62 / 2048, 9);
        expect(width).toBeCloseTo(1310 / 2048, 9);
        // One span per character, each moved along its advance, the keycap's too.
        expect([...html.matchAll(/<span class="text-run" style="[^"]*position: relative; top: [-\d.]+px;[^"]*"[^>]*>(<svg|[^<]*)/g)].map(match => match[1])).toEqual(["<svg", "L", "o", " ", "m"]);
    });

    // Both renderers step the glyphs where the HTML puts them: from one baseline to the next the first glyph's ink below
    // its baseline, the room below it, the next one's room above and its ink above its baseline; a space adds its rooms.
    const liberationSans = "/usr/share/fonts/liberation/LiberationSans-Regular.ttf";
    const pdftotext = Bun.which("pdftotext");

    test.skipIf(!existsSync(liberationSans) || !pdftotext)("steps the glyphs by their ink in Chromium and in WASM", async () => {
        const bytes = readFileSync(liberationSans);
        const glyphs = readGlyphAdvances(bytes);
        const metrics = readFontWinMetrics(bytes);
        const presentation = new PuppeteerGenPowerPoint(undefined, {
            fontMetrics: { "Liberation Sans": metrics },
            resolveGlyphAdvances: (fontFace: string) => (fontFace === "Liberation Sans" ? { kind: "advances", advances: glyphs } : { kind: "unknown" }),
        });

        presentation.addSlide().addText(`${KEYCAP}Lo m`, { x: 1, y: 0.5, w: 1, h: 4, margin: 0, valign: "top", ...BOX, fontFace: "Liberation Sans" });
        const inkOf = (character: string) => glyphs.ink?.get(codePoint(character)) ?? [0, 0];
        const pt = 18 / 2048;
        const room = 0.166 * (metrics.winAscent + metrics.winDescent) * pt;
        const roomBelow = 369 * pt;
        const step = (from: string, to: string, spaces = 0) => -inkOf(from)[0] * pt + roomBelow + spaces * (room + roomBelow) + room + inkOf(to)[1] * pt;
        const dir = await mkdtemp(join(tmpdir(), "stacked-ink-"));

        try {
            const baselines = async (pdf: Uint8Array) => {
                const file = join(dir, "deck.pdf");

                await writeFile(file, pdf);
                const bbox = Bun.spawnSync([pdftotext ?? "pdftotext", "-bbox", file, "-"]).stdout.toString();
                const words: { text: string; bottom: number }[] = [];

                for (const [, bottom, text] of bbox.matchAll(/<word xMin="[\d.]+" yMin="[\d.]+" xMax="[\d.]+" yMax="([\d.]+)">([^<]*)<\/word>/g)) {
                    words.push({ text: text ?? "", bottom: Number(bottom) });
                }

                // Down the column by position: pdftotext's reading order of one-glyph words varies with the fonts installed.
                return words.toSorted((a, b) => a.bottom - b.bottom);
            };
            const renderer = await createWasmRenderer({ fonts: await loadSystemFonts({ match: /^(?:LiberationSans-Regular|DejaVuSans)\.ttf$/i }) });

            for (const words of [await baselines(await presentation.toPdf()), await baselines(await renderer.render(await presentation.toHtml()))]) {
                const [, l, o, m] = words;

                // The base character first, then the letters; a word's bottom is its baseline plus the face's descent.
                expect(words.map(word => word.text).slice(1)).toEqual(["L", "o", "m"]);
                expect((o?.bottom ?? 0) - (l?.bottom ?? 0)).toBeCloseTo(step("L", "o"), 0);
                expect((m?.bottom ?? 0) - (o?.bottom ?? 0)).toBeCloseTo(step("o", "m", 1), 0);
            }
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
