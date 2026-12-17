import { afterAll, describe, expect, test } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BREAK_UNITS_PER_PX, pointsToPixels, pt } from "@pdflapas/model";
import type { GlyphAdvances } from "../packages/pptxgenjs/src/defaults";
import { PuppeteerGenPowerPoint } from "../packages/pptxgenjs/src/node";
import { installedAdvances } from "./installedFonts";
import { advanceGridWordSpacing, fullWidthStretches, type GridCursor, type PairKerning } from "../packages/pptxgenjs/src/normalize/advanceGrid";
import { RENDERING_TARGETS } from "../packages/pptxgenjs/src/target";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";
import { type FitVariant, fullWidthFitCases, fullWidthFitDeck } from "./fullWidthFitCases";
import { spawnSync } from "node:child_process";
import { onPath } from "./onPath";

afterAll(() => closeBrowser());

const GRID = RENDERING_TARGETS.powerpoint.advanceGridPt ?? 0;
const NO_PAIRS: PairKerning = { kind: "none" };
/** A Latin face with Arial's digit and space and no Han, as a fallback face draws it. */
const LATIN: GlyphAdvances = { unitsPerEm: 2048, advances: new Map([[" ".codePointAt(0) ?? 0, 569], ..."0123456789".split("").map(digit => [digit.codePointAt(0) ?? 0, 1139] as const)]) };

describe("Han next to Latin text on the advance grid", () => {
    test("cuts a run where it goes from Han and full-width marks to other characters and back", () => {
        expect(fullWidthStretches("根据条款(ii)将会执行", LATIN)).toEqual(["根据条款", "(ii)", "将会执行"]);
        expect(fullWidthStretches("参见Alpha「Beta」，1999", LATIN)).toEqual(["参见", "Alpha", "「", "Beta", "」，", "1999"]);
        expect(fullWidthStretches("Alpha Beta", LATIN)).toEqual(["Alpha Beta"]);
        expect(fullWidthStretches("", LATIN)).toEqual([""]);
        // A break marker stays with the stretch before it, and a face that maps Han draws it itself: no cut.
        expect(fullWidthStretches("​参见​1999​（", LATIN)).toEqual(["​参见​", "1999​", "（"]);
        const han: GlyphAdvances = { ...LATIN, advances: new Map([...LATIN.advances, ["参".codePointAt(0) ?? 0, 2048]]) };

        expect(fullWidthStretches("参1999", han)).toEqual(["参1999"]);
    });

    test("keeps an empty paragraph's run when the face's advances are known", async () => {
        const pres = new PuppeteerGenPowerPoint(undefined, { resolveGlyphAdvances: () => ({ kind: "advances", advances: LATIN }) });

        pres.addSlide().addText("1\n\n2", { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial", fontSize: 10 });
        const paragraphs = pres.getModel().slides[0]?.objects.flatMap(object => (object.kind === "text" ? object.text.paragraphs : []));

        expect(paragraphs?.map(paragraph => paragraph.runs.map(run => run.text))).toEqual([["1"], [""], ["2"]]);
    });

    test("counts Han and full-width marks the face does not map as 1em, as the fallback face draws them", () => {
        const cursor: GridCursor = { rounded: 0, laidOut: 0 };

        advanceGridWordSpacing("示例，", 10, LATIN, GRID, 0, NO_PAIRS, cursor);
        expect(cursor.rounded).toBeCloseTo(pointsToPixels(pt(30)), 9);
        // A character neither mapped nor full-width still counts 0.
        advanceGridWordSpacing("́", 10, LATIN, GRID, 0, NO_PAIRS, cursor);
        expect(cursor.rounded).toBeCloseTo(pointsToPixels(pt(30)), 9);
    });

    test("cuts a Han word after each character, each piece ending at its rounded end floored to a break unit", () => {
        // After a Latin word whose floored end is 0.0013px before its rounded end: the first piece takes that catch-up.
        const start = 35669 / BREAK_UNITS_PER_PX;
        const cursor: GridCursor = { rounded: 69 + 2 / 3, laidOut: start };
        const spacing = advanceGridWordSpacing("将会执行", 10, LATIN, GRID, 0, NO_PAIRS, cursor);
        const em = pointsToPixels(pt(10));
        // Laid out 1/32 break unit under, and half a unit more: Chromium rounds up each span.
        const under = 1 / (32 * BREAK_UNITS_PER_PX) + 1 / (2 * BREAK_UNITS_PER_PX);
        const ends: number[] = [];
        let end = start;

        expect(spacing.kind).toBe("grid");

        const [pieces] = spacing.kind === "grid" ? spacing.spacing.words : [];

        for (const piece of typeof pieces === "object" ? pieces : []) {
            expect(piece.characters).toBe(1);
            end += em + piece.spacing + under;
            ends.push(Math.round(end * BREAK_UNITS_PER_PX));
        }

        const rounded: number[] = [];

        for (let count = 1; count <= 4; count += 1) {
            rounded.push(Math.floor((69 + 2 / 3 + count * em) * BREAK_UNITS_PER_PX + 1e-6));
        }

        expect(ends).toEqual(rounded);
    });

    test("keeps each break marker of a cut Han word in the piece before it", async () => {
        const pres = new PuppeteerGenPowerPoint(undefined, { resolveGlyphAdvances: () => ({ kind: "advances", advances: LATIN }) });

        pres.addSlide().addText("示例，然后继续", { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial", fontSize: 10 });
        const { html } = await pres.toHtml();

        expect(html).toContain(">例​</span>");
        expect(html).toContain(">，​</span>");
    });

    test("does not go on with a word from digits into Han or a full-width mark in the next run, or back", () => {
        const spaced = (text: string, after: string) => {
            const cursor: GridCursor = { rounded: 0, laidOut: 0 };

            return { spacing: advanceGridWordSpacing(text, 10, LATIN, GRID, 0, NO_PAIRS, cursor, after), word: cursor.word };
        };

        expect(spaced("1999", "，然后")).toEqual(spaced("1999", ""));
        expect(spaced("然后", "1999")).toEqual(spaced("然后", ""));
        expect(spaced("1999", "2000").word).toBeDefined();
    });
});

/** The lines of the first `pages` pages, as pdftotext reads them, by their number of characters other than white space and U+200B. */
async function drawnLines(pdf: Uint8Array, pages: number, pdftotext: string): Promise<number[][]> {
    const directory = await mkdtemp(join(tmpdir(), "full-width-fit-"));

    try {
        const file = join(directory, "deck.pdf");

        await writeFile(file, pdf);
        const text = spawnSync(pdftotext, ["-raw", "-enc", "UTF-8", file, "-"]).stdout.toString();

        return text
            .split("\f")
            .slice(0, pages)
            .map(page => {
                const counts: number[] = [];

                for (const line of page.split("\n")) {
                    const count = [...line.replace(/[\s　​⁠]/gu, "")].length;

                    if (count) {
                        counts.push(count);
                    }
                }

                return counts;
            });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}

describe("the measured boxes of Han next to digits, Latin words and ASCII parentheses, in both renderers", () => {
    const arial = installedAdvances("Arial", false, false);
    const times = installedAdvances("Times New Roman", false, false);
    const pdftotext = onPath("pdftotext") ? "pdftotext" : null;
    const cases = fullWidthFitCases();
    const expected = cases.map(({ label, lines }) => ({ label, lines: [...lines] }));
    const drawn = (lines: number[][]) => cases.map(({ label }, index) => ({ label, lines: lines[index] }));
    const fonts = (fontFace: FitVariant["fontFace"]) => {
        const font = fontFace === "Arial" ? arial : times;

        if (!font) {
            throw new Error(`${fontFace} is not installed: the measured boxes need its advances`);
        }

        return font;
    };

    test.skipIf(!arial || !times || !pdftotext)(
        "breaks each box where PowerPoint does, in Chromium",
        async () => {
            const pdf = await fullWidthFitDeck(new PuppeteerGenPowerPoint(undefined, { renderer: "puppeteer" }), cases, fonts).toPdf();

            expect(drawn(await drawnLines(pdf, cases.length, pdftotext ?? "pdftotext"))).toEqual(expected);
        },
        120_000,
    );

    test.skipIf(!arial || !times || !pdftotext)(
        "breaks each box where PowerPoint does, in the WASM renderer",
        async () => {
            const renderer = await createWasmRenderer({ fonts: await loadSystemFonts() });
            const pdf = await fullWidthFitDeck(new PuppeteerGenPowerPoint(undefined, { renderer }), cases, fonts).toPdf();

            expect(drawn(await drawnLines(pdf, cases.length, pdftotext ?? "pdftotext"))).toEqual(expected);
        },
        120_000,
    );
});
