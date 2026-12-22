import { afterAll, describe, expect, test } from "vitest";
import type PptxGenJS from "pptxgenjs";
import { existsSync, readFileSync } from "node:fs";
import { closeBrowser, withBrowser } from "../packages/puppeteer/src/browser";
import { FontFileError, PuppeteerGenLibreOffice, PuppeteerGenPowerPoint, readFontWinMetrics, readGlyphAdvances } from "../packages/pptxgenjs/src/index";
import type { GlyphAdvances, GlyphAdvancesResult } from "../packages/pptxgenjs/src/defaults";
import { RENDERING_TARGETS } from "../packages/pptxgenjs/src/target";
import { fontMetricsLookup, readVariableInstances } from "../packages/pptxgenjs/src/fontMetrics";
import { advanceGridWordSpacing, type DeviceTextArea, devicePositions, type GridCursor, type InWordAdvances, isWord, type PairKerning, runPieces, type WordSpacing, wordAfter } from "../packages/pptxgenjs/src/normalize/advanceGrid";
import { floorTextWrapWidth } from "../packages/pptxgenjs/src/normalize/text";
import { normalizeText } from "./normalizers";
import { installedAdvances, installedFontFile } from "./installedFonts";
import { pdfContentStreams } from "./pdfContentStreams";
import { PRINT_ZOOM, printHtml } from "../packages/puppeteer/src/printWorkarounds";
import { BREAK_UNITS_PER_PX, inchesToPixels, LAYOUT_UNITS_PER_PX, type NormalizedTextBox, type NormalizedWordPiece, pixelsToPoints, POINTS_PER_INCH, pointsToPixels, type Px, px, inches, pt } from "@pdflapas/model";
import { type BoxFloorCase, boxFloorCases, boxFloorDeck, contextFloorCases } from "./boxFloorCases";
import { kernWrapCases, kernWrapDeck } from "./kernWrapCases";
import { wrapLimitCases, wrapLimitDeck } from "./wrapLimitCases";
import { DEVICE_ADVANCE_CASES } from "./deviceAdvanceCases";

// The `warn` of a lookup whose resolvers never report an unreadable font file.
const NO_WARNINGS = (): void => {};

afterAll(closeBrowser);

const GRID = RENDERING_TARGETS.powerpoint.advanceGridPt;
// PowerPoint's kerning, each pair rounded to its kern grid, and none.
const PAIRS: PairKerning = { kind: "kerned", grid: { kind: "rounded", gridPt: RENDERING_TARGETS.powerpoint.kernGridPt ?? 0 } };
const NO_PAIRS: PairKerning = { kind: "none" };
/** The size the PowerPoint target draws `sizePt`'s glyphs at: the nearest 0.12pt, on whole LayoutUnits off it (normalizeTextRun). */
const drawnAt = (sizePt: number) => {
    const gridPt = Math.round((sizePt * 600) / POINTS_PER_INCH) * (POINTS_PER_INCH / 600);

    return gridPt === sizePt ? sizePt : pixelsToPoints(px(Math.round(pointsToPixels(pt(gridPt)) * LAYOUT_UNITS_PER_PX) / LAYOUT_UNITS_PER_PX));
};

if (GRID === undefined) {
    throw new Error("The PowerPoint target has no advance grid (advanceGridPt in target/powerpoint.ts).");
}

const DEVICE_RULE = RENDERING_TARGETS.powerpoint.inWordDeviceAdvances;

if (DEVICE_RULE === undefined) {
    throw new Error("The PowerPoint target draws no glyph inside a word at device widths (inWordDeviceAdvances in target/powerpoint.ts).");
}

// PowerPoint's in-word positions, as normalizeText asks advanceGridWordSpacing for them with glyphPositions: "device".
const DEVICE: InWordAdvances = { kind: "device", rule: DEVICE_RULE };

// Arial's (and Liberation Sans's) unitsPerEm and advances: space 569, "a" 1139, "i" 455.
const ARIAL: GlyphAdvances = { unitsPerEm: 2048, advances: new Map([..." ai"].map((character, index) => [character.codePointAt(0) ?? 0, [569, 1139, 455][index] ?? 0])) };

/** advanceGridWordSpacing's spacing, for a font with a space: such a run is laid out on the grid. */
function wordSpacing(...args: Parameters<typeof advanceGridWordSpacing>): WordSpacing {
    const spacing = advanceGridWordSpacing(...args);

    if (spacing.kind === "natural") {
        throw new Error("natural advances: the font has no space");
    }

    return spacing.spacing;
}

/** The letter-spacing of a word that is not cut at a kern pair (`WordSpacing.words`). */
function whole(spacing: Px | readonly NormalizedWordPiece[] | undefined): Px {
    if (typeof spacing !== "number") {
        throw new Error(`a word cut at its kern pairs or missing: ${JSON.stringify(spacing)}`);
    }

    return spacing;
}

/** A resolver's result for `advances`; `unknown` without. */
function found(advances: GlyphAdvances | undefined): GlyphAdvancesResult {
    return advances === undefined ? { kind: "unknown" } : { kind: "advances", advances };
}

/** Big-endian 16-bit words. */
function words(...values: number[]): Uint8Array {
    const bytes = new Uint8Array(2 * values.length);
    const view = new DataView(bytes.buffer);

    for (const [index, value] of values.entries()) {
        view.setUint16(2 * index, value & 0xffff);
    }

    return bytes;
}

/** A minimal sfnt with head, hhea (numberOfHMetrics = advances.length), maxp, hmtx and the given cmap; `omit` leaves a table out. */
function sfnt({ cmap, advances, glyphs, omit = "", kern, extra = [] }: { cmap: Uint8Array; advances: number[]; glyphs: number; omit?: string; kern?: Uint8Array; extra?: { tag: string; bytes: Uint8Array }[] }): Uint8Array {
    const tables = [
        { tag: "cmap", bytes: cmap },
        ...(kern ? [{ tag: "kern", bytes: kern }] : []),
        { tag: "head", bytes: new Uint8Array(54) },
        { tag: "hhea", bytes: new Uint8Array(36) },
        { tag: "hmtx", bytes: words(...advances.flatMap(advance => [advance, 0])) },
        { tag: "maxp", bytes: words(0x0000, 0x5000, glyphs) },
        ...extra,
    ].filter(table => table.tag !== omit);
    const directory = 12 + 16 * tables.length;
    let tableBytes = 0;

    for (const table of tables) {
        tableBytes += table.bytes.length;
    }

    const bytes = new Uint8Array(directory + tableBytes);
    const view = new DataView(bytes.buffer);

    view.setUint32(0, 0x00010000);
    view.setUint16(4, tables.length);
    let offset = directory;

    for (const [index, { tag, bytes: table }] of tables.entries()) {
        const record = 12 + 16 * index;

        bytes.set(
            [...tag].map(character => character.charCodeAt(0)),
            record,
        );
        view.setUint32(record + 8, offset);
        view.setUint32(record + 12, table.length);
        bytes.set(table, offset);
        if (tag === "head") {
            view.setUint16(offset + 18, 1000);
        }

        if (tag === "hhea") {
            view.setUint16(offset + 34, advances.length);
        }

        offset += table.length;
    }

    return bytes;
}

// cmap with one (3,1) format 4 subtable: A-B through idDelta (glyphs 1, 2), C through glyphIdArray (glyph 3), the 0xFFFF end segment.
const CMAP_FORMAT_4 = words(0, 1, 3, 1, 0, 12, 4, 42, 0, 6, 4, 1, 2, 66, 67, 0xffff, 0, 65, 67, 0xffff, -64, 0, 1, 0, 4, 0, 3);
// cmap with one (3,10) format 12 subtable: U+1F600-U+1F601 to glyphs 4 and 5.
const CMAP_FORMAT_12 = words(0, 1, 3, 10, 0, 12, 12, 0, 0, 28, 0, 0, 0, 1, 0x1, 0xf600, 0x1, 0xf601, 0, 4);

// Arial's advances (space 569, "A" and "V" 1366, "T" 1251, "o" 1139) and kern pairs "A " -113, " T" -37, "To" -227,
// "AV" and "VA" -152.
const codePoint = (character: string) => character.codePointAt(0) ?? 0;
const KERNED: GlyphAdvances = {
    unitsPerEm: 2048,
    advances: new Map([..." AToV"].map((character, index) => [codePoint(character), [569, 1366, 1251, 1139, 1366][index] ?? 0])),
    kerning: new Map([
        [
            codePoint("A"),
            new Map([
                [codePoint(" "), -113],
                [codePoint("V"), -152],
            ]),
        ],
        [codePoint("V"), new Map([[codePoint("A"), -152]])],
        [codePoint(" "), new Map([[codePoint("T"), -37]])],
        [codePoint("T"), new Map([[codePoint("o"), -227]])],
    ]),
};

describe("advanceGridWordSpacing", () => {
    const BREAK_UNIT = 1 / BREAK_UNITS_PER_PX;
    /** Arial 8pt natural advances in px: space 2.2227pt, "a" 4.4492pt, "i" 1.7773pt. */
    const natural = (units: number) => pointsToPixels(pt((units * 8) / 2048));
    /** The profile's width of a piece laid out with `spacing` after each of its `count` characters: rounded up to a break unit. */
    const laidOut = (naturalPx: number, count: number, spacing: number) => Math.ceil((naturalPx + count * spacing) * BREAK_UNITS_PER_PX) / BREAK_UNITS_PER_PX;
    /** The profile's width of a word of `naturals` (px per character) laid out with its `WordSpacing.words` entry: each piece rounded up to a break unit. */
    const wordLaidOut = (naturals: readonly number[], spacing: number | readonly NormalizedWordPiece[] | undefined) => {
        const pieces = typeof spacing === "number" ? [{ characters: naturals.length, spacing }] : (spacing ?? [{ characters: naturals.length, spacing: Number.NaN }]);
        let at = 0;
        let width = 0;

        for (const piece of pieces) {
            let naturalPx = 0;

            for (const advance of naturals.slice(at, at + piece.characters)) {
                naturalPx += advance;
            }

            width += laidOut(naturalPx, piece.characters, piece.spacing);
            at += piece.characters;
        }

        return width;
    };

    test("is PowerPoint's 1/576 in grid on the PowerPoint target and none on LibreOffice", () => {
        expect(GRID).toBe(0.125);
        expect(RENDERING_TARGETS.libreoffice.advanceGridPt).toBeUndefined();
    });

    test("splits a run into its words and the spaces and tabs between them, in order", () => {
        expect(runPieces("  Lorem ipsum\t dolor, sit  ")).toEqual(["  ", "Lorem", " ", "ipsum", "\t ", "dolor,", " ", "sit", "  "]);
        expect(runPieces("  Lorem ipsum\t dolor, sit  ").filter(isWord)).toEqual(["Lorem", "ipsum", "dolor,", "sit"]);
        expect(runPieces("")).toEqual([]);
    });

    test("ends each word on its rounded advances floored to a break unit and lays each space out as wide as its rounded advance", () => {
        const spacing = wordSpacing("a i", 8, ARIAL, GRID, 0, NO_PAIRS);

        if (!spacing) {
            throw new Error("no spacing");
        }

        const [a, i] = spacing.words;

        // "a" rounds to 4.5pt, 6 px, a whole number of break units; laid out 1/32 unit under it.
        expect(laidOut(natural(1139), 1, whole(a))).toBe(6);
        // The space rounds to 2.25pt, 3 px.
        expect(laidOut(natural(569), 1, spacing.space)).toBe(3);
        // "i" rounds to 1.75pt: the run's rounded 8.5pt (11.333 px) floored to 5802/512, less what "a" and the space took.
        expect(laidOut(natural(455), 1, whole(i))).toBe(5802 / 512 - 6 - 3);
    });

    const font = installedAdvances("Arial", false, false);

    /**
     * Each line of `text` from a word's start to a later word's end: PowerPoint's width (rounded advances plus
     * charSpacing, plus each pair on `kerning`'s grid, the pair with the next space included) and the profile's laid-out
     * width (each piece rounded up to a break unit).
     */
    const lines = (text: string, fontSize: number, advances: GlyphAdvances, charSpacing: number, kerning: PairKerning) => {
        const spacing = wordSpacing(text, fontSize, advances, GRID, charSpacing, kerning);
        const code = (character: string | undefined) => character?.codePointAt(0) ?? 0;
        const units = (value: number) => pointsToPixels(pt((value * fontSize) / advances.unitsPerEm));
        // PowerPoint's pair in px: rounded to the kern grid, half away from zero (target/powerpoint.ts).
        const kern = (left: string | undefined, right: string | undefined) => {
            const pairPt = ((advances.kerning?.get(code(left))?.get(code(right)) ?? 0) * fontSize) / advances.unitsPerEm;

            return kerning.kind === "none" || kerning.grid.kind === "unrounded" ? 0 : pointsToPixels(pt(Math.sign(pairPt) * Math.round(Math.abs(pairPt) / kerning.grid.gridPt) * kerning.grid.gridPt));
        };
        const pieces = runPieces(text);
        let word = 0;
        let stretch = 0;
        let rounded = 0;
        let laid = 0;
        const words: { roundedStart: number; roundedEnd: number; start: number; end: number }[] = [];

        for (const [index, piece] of pieces.entries()) {
            const characters = [...piece];
            let inner = 0;
            let advancesPx = 0;
            let roundedPx = 0;
            const naturals: number[] = [];

            for (const [at, character] of characters.entries()) {
                const advance = advances.advances.get(code(character)) ?? 0;

                inner += kern(characters[at - 1], character);
                naturals.push(units(advance));
                advancesPx += units(advance);
                roundedPx += pointsToPixels(pt(Math.round((advance * fontSize) / advances.unitsPerEm / GRID) * GRID + charSpacing));
            }

            const edge = kern(characters.at(-1), pieces[index + 1]?.[0]);
            // The renderers draw the run unkerned: the letter-spacing carries its pairs.
            const width = isWord(piece) ? wordLaidOut(naturals, spacing.words[word]) : laidOut(advancesPx, characters.length, spacing.spaces?.[stretch] ?? spacing.space);
            const start = { rounded, laid };

            rounded += inner + edge + roundedPx;
            laid += width;
            if (isWord(piece)) {
                words.push({ roundedStart: start.rounded, roundedEnd: rounded, start: start.laid, end: laid });
                word++;
            } else {
                stretch++;
            }
        }

        const result: { at: number; powerPoint: number; width: number }[] = [];

        for (const [at, first] of words.entries()) {
            for (const last of words.slice(at)) {
                result.push({ at, powerPoint: last.roundedEnd - first.roundedStart, width: last.end - first.start });
            }
        }

        return result;
    };

    // The profile's fit (docs/HTML_PROFILE.md): the line's pieces rounded up to break units, kept within the width
    // floored to a break unit plus one, as Chromium at the print zoom and the WASM renderer test it. PowerPoint keeps a
    // line within the box floored to its grid (`wrapWidthGridPt`, normalize/text.ts floors every box): a line keeps in
    // the narrowest grid box at or over its width and wraps in the next narrower, from any start on or off the grid (#395).
    const expectPowerPointFit = (label: object, { powerPoint, width }: { powerPoint: number; width: number }) => {
        const step = pointsToPixels(pt(GRID));
        const kept = Math.ceil(powerPoint / step - 1e-9) * step;
        const fits = (box: number) => width <= (Math.floor(box * BREAK_UNITS_PER_PX + 1e-9) + 1) / BREAK_UNITS_PER_PX + 1e-9;

        expect({ ...label, kept: fits(kept), wrapped: fits(kept - step) }).toEqual({ ...label, kept: true, wrapped: false });
    };

    test.skipIf(!font)("keeps every line of a long run in the narrowest box on the grid PowerPoint keeps it in, and wraps it in the next narrower, in Arial and charSpacing", () => {
        if (!font) {
            throw new Error("unreachable: skipped without Arial");
        }

        const text = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.";

        for (const [fontSize, charSpacing] of [
            [7, 0],
            [8, 0],
            [8.5, 0],
            [10, 0],
            [8, 1.5],
            [8, -0.3],
        ] as const) {
            for (const line of lines(text, fontSize, font, charSpacing, NO_PAIRS)) {
                expectPowerPointFit({ fontSize, charSpacing, at: line.at }, line);
            }
        }
    });

    test.skipIf(!font)("keeps every line of a long kerned run, on or off the grid, in the narrowest box on the grid PowerPoint keeps it in, and wraps it in the next narrower", () => {
        if (!font) {
            throw new Error("unreachable: skipped without Arial");
        }

        const text = "AVAVA To Ty, Lorem AVA ipsum Wo Yo. dolor LT sit Va amet, PA consectetur AW adipiscing Te elit, sed AV do Ty";

        for (const fontSize of [8, 10.5, 12, 13, 14, 18, 24]) {
            for (const line of lines(text, fontSize, font, 0, PAIRS)) {
                expectPowerPointFit({ fontSize, at: line.at }, line);
            }
        }
    });

    // PowerPoint's PDF export of a synthetic deck (#395, target/powerpoint.ts): a kerned line that starts off the grid
    // and ends 0.005pt, one kern step, past its box wraps there.
    test("wraps a kerned line that starts off the grid one kern step past its box, and keeps it in a box as wide", () => {
        const step = pointsToPixels(pt(RENDERING_TARGETS.powerpoint.kernGridPt ?? Number.NaN));
        // "A To": " T" puts "To" off the grid, and "To" pulls its end back; the line "To" alone.
        const [, , to] = lines("A To", 12, KERNED, 0, PAIRS);

        if (to === undefined) {
            throw new Error("no line To");
        }

        const fits = (box: number) => to.width <= (Math.floor(box * BREAK_UNITS_PER_PX + 1e-9) + 1) / BREAK_UNITS_PER_PX + 1e-9;

        expect({ at: to.at, exact: fits(to.powerPoint), over: fits(to.powerPoint - step) }).toEqual({ at: 1, exact: true, over: false });
    });

    // Measured against PowerPoint's PDF export (target/powerpoint.ts): a kerned run's word starts are its advances
    // rounded to the grid plus every kern pair rounded to 1/14400 in, the pairs with a space included.
    test("adds a kerned run's pairs rounded to the kern grid to PowerPoint's width, each across a span's edge on the piece of its left character", () => {
        const size = 12;
        const kernGrid = RENDERING_TARGETS.powerpoint.kernGridPt ?? Number.NaN;
        const em = (units: number) => pointsToPixels(pt((units * size) / 2048));
        const roundedPair = (units: number) => pointsToPixels(pt(Math.sign(units) * Math.round(Math.abs((units * size) / 2048) / kernGrid) * kernGrid));
        const rounded = (units: number) => pointsToPixels(pt(Math.round((units * size) / 2048 / GRID) * GRID));

        for (const kerned of [true, false]) {
            const spacing = wordSpacing("A To", size, KERNED, GRID, 0, kerned ? PAIRS : NO_PAIRS);

            if (!spacing) {
                throw new Error("no spacing");
            }

            const [a, to] = spacing.words;
            const pair = (units: number) => (kerned ? roundedPair(units) : 0);

            // " T" starts on the space, which takes it in a span of its own; unkerned, the space keeps the run's.
            expect(spacing.spaces?.length ?? 0).toBe(kerned ? 1 : 0);
            // The renderers draw every pair unkerned (font-kerning: none): the letter-spacing carries "To" too.
            const start = laidOut(em(1366), 1, whole(a)) + laidOut(em(569), 1, spacing.spaces?.[0] ?? spacing.space);
            const end = start + wordLaidOut([em(1251), em(1139)], to);
            const powerPointStart = rounded(1366) + rounded(569) + pair(-113) + pair(-37);
            const powerPointEnd = powerPointStart + rounded(1251) + rounded(1139) + pair(-227);

            // Each word ends a break unit under PowerPoint's end at most, each space ends within one of it.
            expect({ kerned, start: Math.abs(start - powerPointStart) < 2 * BREAK_UNIT }).toEqual({ kerned, start: true });
            expect({ kerned, end: powerPointEnd - end < BREAK_UNIT && end <= powerPointEnd + 1e-9 }).toEqual({ kerned, end: true });
            // Kerned, "T" is a piece of its own, so "o" starts where PowerPoint's does, its pair on "T" (#577); unkerned, "To" is one span.
            expect({ kerned, cut: typeof to !== "number" }).toEqual({ kerned, cut: kerned });
            if (typeof to !== "number") {
                const o = start + wordLaidOut([em(1251)], to?.slice(0, 1));
                const powerPointO = powerPointStart + rounded(1251) + pair(-227);

                expect(o - powerPointO).toBeLessThan(BREAK_UNIT);
                expect(o - powerPointO).toBeGreaterThan(-2 * BREAK_UNIT);
            }
        }
    });

    // Measured against PowerPoint's PDF export (#577): inside a 48pt word each glyph sits at the rounded advances plus
    // the pairs before it, each pair on its left glyph.
    test("starts each glyph of a kerned word within a break unit of PowerPoint's, each pair's left glyph a piece of its own", () => {
        const size = 48;
        const kernGrid = RENDERING_TARGETS.powerpoint.kernGridPt ?? Number.NaN;
        const em = (units: number) => pointsToPixels(pt((units * size) / 2048));
        const pair = (units: number) => pointsToPixels(pt(Math.sign(units) * Math.round(Math.abs((units * size) / 2048) / kernGrid) * kernGrid));
        const rounded = (units: number) => pointsToPixels(pt(Math.round((units * size) / 2048 / GRID) * GRID));
        const text = "AVATo";
        const advances = [1366, 1366, 1366, 1251, 1139];
        const pairs = [-152, -152, 0, -227, 0];
        const pieces = wordSpacing(text, size, KERNED, GRID, 0, PAIRS).words[0];

        if (typeof pieces === "number" || pieces === undefined) {
            throw new Error(`${text} is not cut at its pairs`);
        }

        // "A", "V", "A" ("AV", "VA"), then "T" ("To") alone, so "A" before it is one too, and "o".
        expect(pieces.map(piece => piece.characters)).toEqual([1, 1, 1, 1, 1]);
        let laid = 0;
        let powerPoint = 0;

        for (const [at, piece] of pieces.entries()) {
            expect({ at, within: laid - powerPoint > -BREAK_UNIT - 1e-9 && laid - powerPoint <= 1e-9 }).toEqual({ at, within: true });
            laid += laidOut(em(advances[at] ?? 0), 1, piece.spacing);
            powerPoint += rounded(advances[at] ?? 0) + pair(pairs[at] ?? 0);
        }
    });

    test('keeps "A " in the word before a break and leaves " T" on the space after it, as PowerPoint\'s fit does', () => {
        const spacing = wordSpacing("A T", 12, KERNED, GRID, 0, PAIRS);
        const unkerned = wordSpacing("A T", 12, KERNED, GRID, 0, NO_PAIRS);
        const pair = (units: number) => pointsToPixels(pt((units * 12) / 2048));

        // "A " (-113 units at 12pt) narrows "A", the line's end were it to break there; " T" (-37) narrows the space.
        expect(whole(spacing?.words[0]) - whole(unkerned?.words[0])).toBeCloseTo(pair(-113), 1);
        expect((spacing?.spaces?.[0] ?? 0) - (unkerned?.space ?? 0)).toBeCloseTo(pair(-37), 1);
        expect(whole(spacing?.words[1])).toBeCloseTo(whole(unkerned?.words[1]), 1);
    });

    test("cuts a word split across kerned runs at its pairs as in one run, and kerns a pair across the run edge as inside one run", () => {
        const one = wordSpacing("AVA To", 24, KERNED, GRID, 0, PAIRS);
        const cursor = { rounded: 0, laidOut: 0 };
        const split = ["A", "V", "A ", "To"].map((text, index, texts) => wordSpacing(text, 24, KERNED, GRID, 0, PAIRS, cursor, wordAfter(texts.slice(index + 1).join(""))));
        const pieces = one?.words[0];

        // "AVA" is cut around each pair's left glyph ("AV", "VA", "A "): each run takes its piece of the word in one run.
        expect(typeof pieces === "number" ? [] : pieces?.map(piece => piece.characters)).toEqual([1, 1, 1]);
        expect(split.slice(0, 3).map(spacing => spacing?.words[0])).toEqual(typeof pieces === "number" ? [] : (pieces?.map(piece => piece.spacing) ?? []));
        // " T", across the edge after "A ", is on the space as in one run, and "To" ends where it does in one run.
        expect(split[2]?.spaces).toEqual(one?.spaces ?? []);
        expect(split[3]?.words).toEqual(one?.words.slice(1) ?? []);
    });

    test("cuts a piece that crosses a run edge in two of the same letter-spacing", () => {
        const one = wordSpacing("AToo", 24, KERNED, GRID, 0, PAIRS);
        const cursor = { rounded: 0, laidOut: 0 };
        const split = ["ATo", "o"].map((text, index, texts) => wordSpacing(text, 24, KERNED, GRID, 0, PAIRS, cursor, wordAfter(texts.slice(index + 1).join(""))));
        const pieces = one?.words[0];

        if (typeof pieces === "number" || pieces === undefined) {
            throw new Error("AToo is not cut at its pair");
        }

        // "AToo" is cut around "T" ("To"): "oo" crosses the edge after "ATo", and each side keeps its letter-spacing.
        expect(pieces.map(piece => piece.characters)).toEqual([1, 1, 2]);
        const oo = pieces[2];

        expect(split[0]?.words[0]).toEqual([...pieces.slice(0, 2), { characters: 1, spacing: oo?.spacing ?? px(Number.NaN) }]);
        expect(split[1]?.words[0]).toBe(oo?.spacing ?? px(Number.NaN));
    });

    test("spaces a stretch of spaces with no pair as the run, and leaves a tab's neighbours unkerned", () => {
        expect(wordSpacing("T o", 12, KERNED, GRID, 0, PAIRS)?.spaces).toBeUndefined();
        const tab = (kerned: boolean) => wordSpacing("A\tT", 12, KERNED, GRID, 0, kerned ? PAIRS : NO_PAIRS);

        expect(tab(true)).toEqual(tab(false) ?? { space: Number.NaN, words: [] });
    });

    test("starts the sums again after a tab, and leaves an unmapped character unrounded", () => {
        const spacing = wordSpacing("a\ta Z", 8, ARIAL, GRID, 0, NO_PAIRS);

        expect(spacing?.words[1]).toBe(spacing?.words[0] ?? px(Number.NaN));
        // "Z" is not in ARIAL: no natural advance and no rounding, so it ends where the space does, 1/32 unit under and
        // 1/1024 unit per px of size.
        expect(spacing?.words[2]).toBeCloseTo(-BREAK_UNIT / 32 - (BREAK_UNIT / 1024) * pointsToPixels(pt(8)), 6);
    });

    test("carries the sums across a paragraph's runs through the cursor, as one run would (#370)", () => {
        const whole = wordSpacing("i a i", 7, ARIAL, GRID, 0, NO_PAIRS);
        const cursor = { rounded: 0, laidOut: 0 };

        wordSpacing("i a", 7, ARIAL, GRID, 0, NO_PAIRS, cursor);
        // At 7pt the first run ends off a LayoutUnit: started again at 0, " i" would end on another one.
        expect(wordSpacing(" i", 7, ARIAL, GRID, 0, NO_PAIRS, cursor)?.words).toEqual(whole?.words.slice(2) ?? []);
        expect(wordSpacing(" i", 7, ARIAL, GRID, 0, NO_PAIRS)?.words).not.toEqual(whole?.words.slice(2) ?? []);
        // A run whose font has no space starts the sums again (normalizeTextRun does it for a run without a grid or font).
        expect(advanceGridWordSpacing("a", 7, { unitsPerEm: 2048, advances: new Map([[97, 1139]]) }, GRID, 0, NO_PAIRS, cursor)).toEqual({ kind: "natural" });
        expect(cursor).toEqual({ rounded: 0, laidOut: 0 });
    });

    test("keeps the natural advances for a font without a space, and has no words for a run without any", () => {
        expect(advanceGridWordSpacing("a i", 8, { unitsPerEm: 2048, advances: new Map([[97, 1139]]) }, GRID, 0, NO_PAIRS)).toEqual({ kind: "natural" });
        expect(wordSpacing("  ", 8, ARIAL, GRID, 0, NO_PAIRS)?.words).toEqual([]);
        expect(wordSpacing("", 8, ARIAL, GRID, 0, NO_PAIRS)?.words).toEqual([]);
    });
});

describe("readGlyphAdvances", () => {
    test("maps a format 4 cmap through idDelta and glyphIdArray, glyphs past numberOfHMetrics taking the last advance", () => {
        const advances = readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_4, advances: [500, 600, 700], glyphs: 4 }));

        expect(advances.unitsPerEm).toBe(1000);
        expect([...advances.advances]).toEqual([
            [65, 600],
            [66, 700],
            [67, 700],
        ]);
    });

    test("prefers the full-repertoire format 12 cmap and leaves out glyphs past numGlyphs", () => {
        const advances = readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_12, advances: [500, 600, 700, 800, 900], glyphs: 5 }));

        expect([...advances.advances]).toEqual([[0x1f600, 900]]);
    });

    // A version 0 kern subtable: version, a length field, coverage, nPairs, three search fields, then the pairs
    // (left glyph, right glyph, value).
    const kernSubtable = (coverage: number, pairs: number[][], length = 14 + 6 * pairs.length) => [0, length, coverage, pairs.length, 0, 0, 0, ...pairs.flat()];

    test("reads the kern table's horizontal format 0 pairs by character, summed over subtables, past a length that overflowed", () => {
        const kern = words(
            0,
            4,
            // Arial's one subtable says 29,178 bytes for its 160,250: stepped over by its pairs, not its length.
            ...kernSubtable(
                0x0001,
                [
                    [1, 3, -50],
                    [3, 1, 20],
                ],
                6,
            ),
            ...kernSubtable(0x0001, [[1, 3, -10]]),
            // Vertical, then format 2 (stepped over by its length): neither is read.
            ...kernSubtable(0x0000, [[1, 2, -99]]),
            ...[0, 8, 0x0201, 0],
        );
        const { kerning } = readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_4, advances: [500, 600, 700], glyphs: 4, kern }));

        // Glyph 3 is "C" only; glyph 1 is "A".
        expect(kerning).toEqual(
            new Map([
                [65, new Map([[67, -60]])],
                [67, new Map([[65, 20]])],
            ]),
        );
        // An Apple-format table (version 1.0), or none, gives no kerning.
        expect(readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_4, advances: [500], glyphs: 4, kern: words(1, 0, 0, 0) }))).not.toHaveProperty("kerning");
        expect(readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_4, advances: [500], glyphs: 4 }))).not.toHaveProperty("kerning");
        // A pair list past the table's end is a truncated font.
        expect(() => readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_4, advances: [500], glyphs: 4, kern: words(0, 1, 0, 20, 0x0001, 3, 0, 0, 0, 1, 2, 3) }))).toThrow(FontFileError);
    });

    test("reads a CFF face's GPOS kern feature without a kern table: first subtable per lookup, lookups summed", () => {
        // GPOS: header, a feature list with "kern" (lookups 2 and 0) and "mark" (lookup 1), then three lookups. Lookup 0:
        // a format 1 pair subtable (A C -50), then a format 2 one over glyphs 1-3 whose value records also hold an
        // XPlacement (classes: C is class 1 first, A class 1 second; class 0 then A -30, class 1 then A 15). Lookup 1
        // (A B -999) is not in "kern"; lookup 2 is an extension to a format 1 subtable (A C -5).
        const pairSubtable = (second: number, value: number) => [1, 18, 4, 0, 1, 12, 1, second, value, 1, 1, 1];
        const gpos = words(
            ...[1, 0, 10, 10, 38],
            ...[2, 0x6b65, 0x726e, 14, 0x6d61, 0x726b, 22, 0, 2, 2, 0, 0, 1, 1],
            ...[3, 8, 106, 138],
            ...[2, 0, 2, 10, 34, ...pairSubtable(3, -50)],
            ...[2, 32, 5, 0, 42, 54, 2, 2, 7, 0, 7, -30, 0, 0, 0, 15, 2, 1, 1, 3, 0, 1, 1, 3, 0, 0, 1, 2, 1, 1, 1, 1],
            ...[2, 0, 1, 8, ...pairSubtable(2, -999)],
            ...[9, 0, 1, 8, 1, 2, 0, 8, ...pairSubtable(3, -5)],
        );
        const face = (tables: string, kern?: Uint8Array) =>
            readGlyphAdvances(
                sfnt({
                    cmap: CMAP_FORMAT_4,
                    advances: [500, 600, 700],
                    glyphs: 4,
                    ...(kern ? { kern } : {}),
                    extra: [...(tables.includes("cff") ? [{ tag: "CFF ", bytes: words(0) }] : []), { tag: "GPOS", bytes: gpos }],
                }),
            );

        expect(face("cff").kerning).toEqual(
            new Map([
                [
                    65,
                    new Map([
                        [67, -55],
                        [65, -30],
                    ]),
                ],
                [66, new Map([[65, -30]])],
                [67, new Map([[65, 15]])],
            ]),
        );
        // A TrueType face's GPOS is not read, and a kern table, even Apple's, replaces GPOS.
        expect(face("truetype")).not.toHaveProperty("kerning");
        expect(face("cff", words(1, 0, 0, 0))).not.toHaveProperty("kerning");
        // A variable TrueType face whose lookups mix formats 1 and 2 is not kerned from GPOS, as Sitka is not (#861).
        expect(
            readGlyphAdvances(
                sfnt({
                    cmap: CMAP_FORMAT_4,
                    advances: [500, 600, 700],
                    glyphs: 4,
                    extra: [
                        { tag: "fvar", bytes: words(0) },
                        { tag: "GPOS", bytes: gpos },
                    ],
                }),
            ),
        ).not.toHaveProperty("kerning");
    });

    test("kerns a variable TrueType face from GPOS only when its kern lookups are format 1 with varying values, as PowerPoint kerns Segoe UI Variable (#861)", () => {
        // GPOS: one "kern" feature with lookup 0, a format 1 pair subtable (A C -50) whose valueFormat1 is `valueFormat`:
        // 0x44 is XAdvance and XAdvDevice (a VariationIndex offset, 0 here), 0x04 XAdvance alone.
        const gpos = (valueFormat: number) => words(1, 0, 10, 10, 24, 1, 0x6b65, 0x726e, 8, 0, 1, 0, 1, 4, 2, 0, 1, 8, ...(valueFormat === 0x44 ? [1, 20, 0x44, 0, 1, 12, 1, 3, -50, 0, 1, 1, 1] : [1, 18, 0x04, 0, 1, 12, 1, 3, -50, 1, 1, 1]));
        const face = (variable: boolean, valueFormat: number) =>
            sfnt({
                cmap: CMAP_FORMAT_4,
                advances: [500, 600, 700],
                glyphs: 4,
                extra: [{ tag: "OS/2", bytes: words(...new Array<number>(37).fill(0), 950, 250) }, ...(variable ? [{ tag: "fvar", bytes: words(0) }] : []), { tag: "GPOS", bytes: gpos(valueFormat) }],
            });

        expect(readGlyphAdvances(face(true, 0x44)).kerning).toEqual(new Map([[65, new Map([[67, -50]])]]));
        expect(readFontWinMetrics(face(true, 0x44)).pairKerning).toBe(true);

        // Fixed values (Sitka's, Bahnschrift's) or a static face (Segoe UI Variable's own default instance) are not.
        for (const [variable, valueFormat] of [
            [true, 0x04],
            [false, 0x44],
        ] as const) {
            expect(readGlyphAdvances(face(variable, valueFormat))).not.toHaveProperty("kerning");
            expect(readFontWinMetrics(face(variable, valueFormat)).pairKerning).toBe(false);
        }
    });

    test("names a variable font's instances as Windows lists them and reads advances at their location, as PowerPoint lays out Segoe UI Variable Display (#861)", () => {
        // Axes opsz 6-12-36 and wght 100-400-900. fvar: header, two axis records, four instances (opsz, wght): Text
        // Regular, Display Regular, Semibold and Bold.
        const fixed = (value: number) => [value, 0];
        const fvar = words(
            1,
            0,
            16,
            2,
            2,
            20,
            4,
            12,
            0x6f70,
            0x737a,
            ...fixed(6),
            ...fixed(12),
            ...fixed(36),
            0,
            256,
            0x7767,
            0x6874,
            ...fixed(100),
            ...fixed(400),
            ...fixed(900),
            0,
            257,
            ...[
                [12, 400],
                [36, 400],
                [36, 600],
                [36, 700],
            ].flatMap(([opsz = 0, wght = 0]) => [258, 0, ...fixed(opsz), ...fixed(wght)]),
        );
        // STAT 1.1: design axes wght (ordering 1) then opsz (ordering 0); axis values Text (opsz 6-18) and Display
        // (18-36), format 2, then Regular (elidable), Semibold and Bold, format 1.
        const stat = words(
            1,
            1,
            8,
            2,
            0,
            20,
            5,
            0,
            36,
            2,
            0x7767,
            0x6874,
            257,
            1,
            0x6f70,
            0x737a,
            256,
            0,
            10,
            30,
            50,
            62,
            74,
            2,
            1,
            0,
            260,
            ...fixed(12),
            ...fixed(6),
            ...fixed(18),
            2,
            1,
            0,
            261,
            ...fixed(36),
            ...fixed(18),
            ...fixed(36),
            1,
            0,
            2,
            2,
            ...fixed(400),
            1,
            0,
            0,
            262,
            ...fixed(600),
            1,
            0,
            0,
            263,
            ...fixed(700),
        );
        const strings: [number, string][] = [
            [16, "Lorem Sans"],
            [2, "Regular"],
            [260, "Text"],
            [261, "Display"],
            [262, "Semibold"],
            [263, "Bold"],
        ];
        const records: number[] = [];
        const text: number[] = [];

        for (const [id, value] of strings) {
            records.push(3, 1, 0x409, id, 2 * value.length, 2 * text.length);
            text.push(...[...value].map(character => character.charCodeAt(0)));
        }

        const name = words(0, strings.length, 6 + 12 * strings.length, ...records, ...text);
        // avar maps opsz 0.5 to 0.25; HVAR adds 40 units to glyph 1 ("A") at opsz's max, through one region.
        const avar = words(1, 0, 0, 2, 4, 0xc000, 0xc000, 0, 0, 0x2000, 0x1000, 0x4000, 0x4000, 3, 0xc000, 0xc000, 0, 0, 0x4000, 0x4000);
        const hvar = words(1, 0, 0, 20, 0, 0, 0, 0, 0, 0, 1, 0, 12, 1, 0, 28, 2, 1, 0, 0x4000, 0x4000, 0, 0, 0, 4, 0, 1, 0, 0x0028, 0);
        const font = sfnt({
            cmap: CMAP_FORMAT_4,
            advances: [500, 600, 700],
            glyphs: 4,
            extra: [
                { tag: "fvar", bytes: fvar },
                { tag: "STAT", bytes: stat },
                { tag: "name", bytes: name },
                { tag: "avar", bytes: avar },
                { tag: "HVAR", bytes: hvar },
            ],
        });

        expect(readVariableInstances(font)).toEqual([
            { family: "Lorem Sans Text", weight: 400, variation: { opsz: 12, wght: 400 } },
            { family: "Lorem Sans Display", weight: 400, variation: { opsz: 36, wght: 400 } },
            { family: "Lorem Sans Display Semibold", weight: 600, variation: { opsz: 36, wght: 600 } },
            { family: "Lorem Sans Display", weight: 700, variation: { opsz: 36, wght: 700 } },
        ]);

        for (const [variation, advance] of [
            [{}, 600],
            [{ opsz: 36, wght: 400 }, 640],
            [{ opsz: 24 }, 610],
            [{ opsz: 6 }, 600],
            [{ wght: 900 }, 600],
        ] as const) {
            expect(readGlyphAdvances(font, 0, variation).advances.get(65)).toBe(advance);
        }

        // A static font has no instances.
        expect(readVariableInstances(sfnt({ cmap: CMAP_FORMAT_4, advances: [500], glyphs: 4 }))).toEqual([]);
    });

    test("kerns a glyph several code points map only as the last of them, and as the space, as PowerPoint does (#539)", () => {
        // cmap (3,1) format 4, six segments (endCode, startCode, idDelta): U+0020 and U+00A0 to glyph 2, U+002D and
        // U+2010 to glyph 1 (Segoe UI's hyphen), "C" to glyph 3.
        const cmap = words(0, 1, 3, 1, 0, 12, 4, 64, 0, 12, 8, 2, 4, 0x20, 0x2d, 0x43, 0xa0, 0x2010, 0xffff, 0, 0x20, 0x2d, 0x43, 0xa0, 0x2010, 0xffff, 2 - 0x20, 1 - 0x2d, 3 - 0x43, 2 - 0xa0, 1 - 0x2010, 1, 0, 0, 0, 0, 0, 0);
        const kern = words(
            0,
            1,
            ...kernSubtable(0x0001, [
                [1, 3, -50],
                [2, 3, 20],
            ]),
        );
        const { kerning } = readGlyphAdvances(sfnt({ cmap, advances: [500, 600, 700], glyphs: 4, kern }));

        expect(kerning).toEqual(
            new Map([
                [0x2010, new Map([[0x43, -50]])],
                [0x20, new Map([[0x43, 20]])],
                [0xa0, new Map([[0x43, 20]])],
            ]),
        );
    });

    test("reads the face's post underline and OS/2 strikeout bands, signed, and leaves out a band without thickness", () => {
        // post: version, italicAngle, then underlinePosition and underlineThickness; OS/2: yStrikeoutSize at 26, yStrikeoutPosition at 28.
        const post = (position: number, thickness: number) => ({ tag: "post", bytes: words(3, 0, 0, 0, position, thickness, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) });
        const os2 = (position: number, size: number) => ({ tag: "OS/2", bytes: words(...new Array<number>(13).fill(0), size, position, ...new Array<number>(24).fill(0)) });
        const bands = readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_4, advances: [500], glyphs: 4, extra: [post(-217, 150), os2(530, 102)] }));

        expect(bands.underline).toEqual({ position: -217, thickness: 150 });
        expect(bands.strikeout).toEqual({ position: 530, thickness: 102 });
        expect(readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_4, advances: [500], glyphs: 4, extra: [post(-217, 0), os2(530, 0)] }))).not.toContainAnyKeys(["underline", "strikeout"]);
        expect(readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_4, advances: [500], glyphs: 4 }))).not.toContainAnyKeys(["underline", "strikeout"]);
    });

    test("throws FontFileError naming readGlyphAdvances on a font it cannot read", () => {
        expect(() => readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_4, advances: [500], glyphs: 4, omit: "hhea" }))).toThrow(new FontFileError("the font has no hhea table", "readGlyphAdvances"));
        expect(() => readGlyphAdvances(new Uint8Array([0, 1]))).toThrow("readGlyphAdvances: the sfnt version at byte 0 is past the end of the 2-byte file; the font is truncated");
        // A glyphIdArray offset past the cmap table.
        const truncated = CMAP_FORMAT_4.slice(0, -2);

        expect(() => readGlyphAdvances(sfnt({ cmap: truncated, advances: [500, 600, 700], glyphs: 4 }))).toThrow(FontFileError);
    });

    const liberationSans = installedFontFile("Liberation Sans", "LiberationSans-Regular.ttf");

    test.skipIf(!existsSync(liberationSans))("reads Liberation Sans, Arial's metric twin, with Arial's advances", () => {
        const advances = readGlyphAdvances(readFileSync(liberationSans));

        expect(advances.unitsPerEm).toBe(2048);
        expect([..." ai"].map(character => advances.advances.get(character.codePointAt(0) ?? 0))).toEqual([569, 1139, 455]);
        // Its glyph ink (fontTools' glyf bounds), the space without any.
        expect([..."Ap "].map(character => advances.ink?.get(character.codePointAt(0) ?? 0))).toEqual([[0, 1409], [-425, 1101], undefined]);
    });

    // #740: the PowerPoint target stacks a box with a keycap by glyph ink, each glyph's glyf yMin and yMax.
    test("reads each character's glyph ink from glyf through loca, an empty glyph with none, and none without glyf", () => {
        // A (glyph 1) -20..700, B (glyph 2) empty, C (glyph 3) 0..1466: short loca offsets in halves of a byte offset.
        const glyf = words(1, 0, -20, 500, 700, 1, 0, 0, 400, 1466);
        const loca = words(0, 0, 5, 5, 10);
        const ink = (extra: { tag: string; bytes: Uint8Array }[]) => readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_4, advances: [500, 600, 700, 800], glyphs: 4, extra })).ink;
        const inked = ink([
            { tag: "glyf", bytes: glyf },
            { tag: "loca", bytes: loca },
        ]);

        expect(inked).toEqual(
            new Map<number, readonly [number, number]>([
                [65, [-20, 700]],
                [67, [0, 1466]],
            ]),
        );
        expect(ink([{ tag: "glyf", bytes: glyf }])).toBeUndefined();
        // A loca too short for B's end (glyph 3's offset) names the entry.
        expect(() =>
            ink([
                { tag: "glyf", bytes: glyf },
                { tag: "loca", bytes: words(0, 0, 5) },
            ]),
        ).toThrow("too short for glyph 3's offset");
    });
});

describe("resolveGlyphAdvances option", () => {
    const font = (fontFace: string) => ({ fontFace, fontSize: 8, margin: 0 });

    test("carries the grid's sums from run to run of a paragraph, and starts them again at a soft break", () => {
        const lookup = fontMetricsLookup(undefined, null, () => found(ARIAL), NO_WARNINGS);
        const runs = normalizeText([{ text: "i a" }, { text: " i" }, { text: "i a", options: { softBreakBefore: true } }, { text: "a", options: { softBreakBefore: true } }], { ...font("Arial"), fontSize: 7 }, "powerpoint", lookup).paragraphs[0]?.runs;
        // 7pt is drawn at 6.96pt (`glyphSizeGridPerInch`).
        const words = (text: string) => wordSpacing(text, 7, ARIAL, GRID, 0, NO_PAIRS, undefined, "", drawnAt(7))?.words;

        expect(runs?.[1]?.wordCharacterSpacing).toEqual(words("i a i")?.slice(2) ?? []);
        // At 7pt "i a" ends off a LayoutUnit: carried on, the "a" after it would take another spacing.
        expect(runs?.[3]?.characterSpacing).toBe(whole(words("a")?.[0]));
    });

    test("lays the PowerPoint target's words out on the grid as letter-spacing, composed with charSpacing", () => {
        const lookup = fontMetricsLookup(undefined, null, () => found(ARIAL), NO_WARNINGS);
        const run = (text: string, options: PptxGenJS.TextPropsOptions = {}, target: "powerpoint" | "libreoffice" = "powerpoint") => normalizeText(text, { ...font("Arial"), ...options }, target, lookup).paragraphs[0]?.runs[0];
        // 8pt is drawn at 8.04pt (`glyphSizeGridPerInch`).
        const spacing = (charSpacing: number) => wordSpacing("a i", 8, ARIAL, GRID, charSpacing, NO_PAIRS, undefined, "", drawnAt(8));

        for (const charSpacing of [0, 2]) {
            expect(run("a i", { charSpacing })).toMatchObject({ characterSpacing: spacing(charSpacing)?.space, wordCharacterSpacing: spacing(charSpacing)?.words });
        }

        // A superscript at 2/3 of 12pt is rounded at the 8pt it is drawn at.
        expect(run("a i", { fontSize: 12, superscript: true })).toMatchObject({ characterSpacing: spacing(0)?.space, wordCharacterSpacing: spacing(0)?.words });
        // A run of one word takes its spacing on the run; the LibreOffice target has no grid.
        expect(run("a")).toMatchObject({ characterSpacing: wordSpacing("a", 8, ARIAL, GRID, 0, NO_PAIRS, undefined, "", drawnAt(8))?.words[0] });
        expect(run("a")).not.toHaveProperty("wordCharacterSpacing");
        expect(run("a i", { charSpacing: 2 }, "libreoffice")).toMatchObject({ characterSpacing: pointsToPixels(pt(2)) });
        expect(run("a i", {}, "libreoffice")).not.toHaveProperty("wordCharacterSpacing");
    });

    // #869: measured against PowerPoint's PDF export of synthetic decks, a bold line of MS Gothic or SimSun (no bold
    // face) lays every advance, its spaces too, out 0.12pt wider from 16pt, and none wider at 8 to 14pt.
    test("lays a bold run of MS Gothic out one 1/600 in step wider a glyph from 16pt on the PowerPoint target", () => {
        const lookup = fontMetricsLookup(undefined, null, () => found(ARIAL), NO_WARNINGS);
        const run = (fontFace: string, fontSize: number, bold: boolean, target: "powerpoint" | "libreoffice" = "powerpoint") => normalizeText("a i", { ...font(fontFace), fontSize, bold }, target, lookup).paragraphs[0]?.runs[0];
        // How much wider the bold run's spaces and its first word are laid out than the regular run's, px.
        const widening = (fontFace: string, fontSize: number, target: "powerpoint" | "libreoffice" = "powerpoint") => [
            (run(fontFace, fontSize, true, target)?.characterSpacing ?? 0) - (run(fontFace, fontSize, false, target)?.characterSpacing ?? 0),
            whole(run(fontFace, fontSize, true, target)?.wordCharacterSpacing?.[0] ?? px(0)) - whole(run(fontFace, fontSize, false, target)?.wordCharacterSpacing?.[0] ?? px(0)),
        ];
        const step = pointsToPixels(pt(0.12));

        for (const fontFace of ["MS Gothic", "SimSun"]) {
            for (const fontSize of [16, 24]) {
                for (const value of widening(fontFace, fontSize)) {
                    expect(value).toBeCloseTo(step, 3);
                }
            }

            expect(widening(fontFace, 14)).toEqual([0, 0]);
            expect(widening(fontFace, 24, "libreoffice")).toEqual([0, 0]);
        }

        // A face with a bold, or one not measured, keeps its advances.
        expect(widening("Arial", 24)).toEqual([0, 0]);
        expect(widening("Impact", 24)).toEqual([0, 0]);
    });

    test("draws the PowerPoint target's glyphs at the size on its 1/600 in grid, laid out at the run's own", async () => {
        const lookup = fontMetricsLookup(undefined, null, () => found(ARIAL), NO_WARNINGS);
        const run = (fontSize: number, target: "powerpoint" | "libreoffice" = "powerpoint") => normalizeText("a i", { ...font("Arial"), fontSize }, target, lookup).paragraphs[0]?.runs[0];

        // 10pt is drawn at 9.96pt, 7pt at 6.96, 8pt at 8.04: the nearest 0.12pt (PowerPoint's PDF export draws them so),
        // on the nearest whole LayoutUnit (9.96pt at 13.28125px).
        for (const [fontSize, drawnPt] of [
            [10, drawnAt(10)],
            [7, drawnAt(7)],
            [8, drawnAt(8)],
        ] as const) {
            expect(run(fontSize)?.drawnFontSize).toBeCloseTo(pointsToPixels(pt(drawnPt)), 9);
            // The letter-spacing takes the advances drawn at 9.96pt, so the words end where the rounded 10pt ones do.
            expect(run(fontSize)?.wordCharacterSpacing).toEqual(wordSpacing("a i", fontSize, ARIAL, GRID, 0, NO_PAIRS, undefined, "", drawnPt)?.words);
        }

        const end = (drawnPt: number) => {
            const spacing = wordSpacing("a", 10, ARIAL, GRID, 0, NO_PAIRS, undefined, "", drawnPt);

            return (1139 * pointsToPixels(pt(drawnPt))) / 2048 + whole(spacing?.words[0]);
        };

        expect(end(drawnAt(10))).toBeCloseTo(end(10), 5);
        // On the grid already, or on the LibreOffice target, the run is drawn at its size.
        expect(run(9)).not.toHaveProperty("drawnFontSize");
        expect(run(10, "libreoffice")).not.toHaveProperty("drawnFontSize");
        // Not in a paragraph that breaks without spaces, the Latin runs beside its Han ones included (breaksWithoutSpaces).
        expect(
            normalizeText(
                [
                    { text: "a i", options: { ...font("Arial"), fontSize: 10 } },
                    { text: "示例", options: { ...font("Arial"), fontSize: 10 } },
                ],
                {},
                "powerpoint",
                lookup,
            ).paragraphs[0]?.runs[0],
        ).not.toHaveProperty("drawnFontSize");
        // Without the face's advances there is no letter-spacing to keep the layout: drawn at its size.
        expect(
            normalizeText(
                "a i",
                { ...font("Arial"), fontSize: 10 },
                "powerpoint",
                fontMetricsLookup(undefined, null, () => ({ kind: "unknown" }), NO_WARNINGS),
            ).paragraphs[0]?.runs[0],
        ).not.toHaveProperty("drawnFontSize");

        // The HTML draws the run and its bullet marker at the drawn size.
        const presentation = new PuppeteerGenPowerPoint(undefined, { resolveFontMetrics: null, resolveGlyphAdvances: () => found(ARIAL) });

        presentation.addSlide().addText("a i", { ...font("Arial"), fontSize: 10, bullet: true });
        const { html } = await presentation.toHtml();

        // After the stylesheet's two defaults.
        expect(html.match(/font-size: ([\d.]+)px/g)?.slice(2)).toEqual(["font-size: 13.28125px", "font-size: 13.28125px"]);
    });

    test("is asked once per face, weight and style, and never for the LibreOffice target", () => {
        const calls: string[] = [];
        const resolve = (fontFace: string, bold: boolean, italic: boolean) => {
            calls.push(`${fontFace} ${bold} ${italic}`);

            return { kind: "unknown" } as const;
        };
        const deck = (presentation: PuppeteerGenPowerPoint | PuppeteerGenLibreOffice) => {
            const slide = presentation.addSlide();

            slide.addText("one", font("Arial"));
            slide.addText("two", font("ARIAL"));
            slide.addText("three", { ...font("Arial"), bold: true });
            slide.addText("four", { ...font("Arial"), bold: true, italic: true });
        };

        deck(new PuppeteerGenLibreOffice(undefined, { resolveGlyphAdvances: resolve }));
        expect(calls).toEqual([]);
        deck(new PuppeteerGenPowerPoint(undefined, { resolveGlyphAdvances: resolve }));
        expect(calls).toEqual(["Arial false false", "Arial true false", "Arial true true"]);
    });

    test("keeps the natural advances for a face it does not find, or with null", async () => {
        const html = async (options: ConstructorParameters<typeof PuppeteerGenPowerPoint>[1]) => {
            // On the layout's advances, so each word starts on its layout start (wordSpacing).
            const presentation = new PuppeteerGenPowerPoint(undefined, { resolveFontMetrics: null, glyphPositions: "layout", ...options });

            presentation.addSlide().addText("a i", font("Arial"));

            return (await presentation.toHtml()).html;
        };

        expect(await html({ resolveGlyphAdvances: () => ({ kind: "unknown" }) })).not.toContain("letter-spacing");
        expect(await html({ resolveGlyphAdvances: null })).not.toContain("letter-spacing");
        // Each word in a span of its own letter-spacing; the space between keeps the run's, and the text reads as before.
        const spacing = wordSpacing("a i", 8, ARIAL, GRID, 0, NO_PAIRS, undefined, "", drawnAt(8));
        const grid = await html({ resolveGlyphAdvances: () => found(ARIAL) });

        expect(grid).toContain(`letter-spacing: ${spacing?.space}px; font-kerning: none;" lang="en-US"><span style="letter-spacing: ${spacing?.words[0]}px;">a</span> <span style="letter-spacing: ${spacing?.words[1]}px;">i</span></span>`);
    });

    test("puts the spaces a kern pair starts on in a span of their own letter-spacing", async () => {
        const presentation = new PuppeteerGenPowerPoint(undefined, { resolveFontMetrics: null, resolveGlyphAdvances: () => found(KERNED), glyphPositions: "layout" });

        presentation.addSlide().addText("A T o", { fontFace: "Arial", fontSize: 12, margin: 0 });
        const { html } = await presentation.toHtml();
        const spacing = wordSpacing("A T o", 12, KERNED, GRID, 0, PAIRS);

        // " T" starts on the first space; the second, before "o", has no pair and keeps the run's.
        expect(spacing?.spaces?.[1]).toBe(spacing?.space ?? Number.NaN);
        expect(html).toContain(`>A</span><span style="letter-spacing: ${spacing?.spaces?.[0]}px;"> </span><span style="letter-spacing: ${spacing?.words[1]}px;">T</span> <span`);
    });

    test("throws a TypeError naming the option for a resolver that is not a function or returns invalid advances", () => {
        expect(() => new PuppeteerGenPowerPoint(undefined, { resolveGlyphAdvances: "fc-match" as unknown as null })).toThrow("`resolveGlyphAdvances` must be a function, or null to turn the lookup off; got string");
        const invalid = new PuppeteerGenPowerPoint(undefined, { resolveGlyphAdvances: () => ({ kind: "advances", advances: { unitsPerEm: 0, advances: new Map() } }) });

        expect(() => invalid.addSlide().addText("a", font("Arial"))).toThrow('`resolveGlyphAdvances` returned invalid advances for "Arial": unitsPerEm must be a positive integer');
        const kerning = new PuppeteerGenPowerPoint(undefined, { resolveGlyphAdvances: () => found({ ...ARIAL, kerning: new Map([[65, { 86: -152 }]]) } as unknown as GlyphAdvances) });

        expect(() => kerning.addSlide().addText("a", font("Arial"))).toThrow("kerning must be a Map from the left character's code point to a Map from the right one's to the pair's kerning in font units");
        const notMap = new PuppeteerGenPowerPoint(undefined, { resolveGlyphAdvances: () => found({ unitsPerEm: 2048, advances: { 97: 1139 } } as unknown as GlyphAdvances) });

        expect(() => notMap.addSlide().addText("a", font("Arial"))).toThrow("advances must be a Map from code point to advance width in font units");
        // A resolver written for the result before #425 (bare advances, or undefined) is named, with the shape to return.
        const bare = new PuppeteerGenPowerPoint(undefined, { resolveGlyphAdvances: () => ARIAL as unknown as GlyphAdvancesResult });

        expect(() => bare.addSlide().addText("a", font("Arial"))).toThrow('`resolveGlyphAdvances` returned invalid advances for "Arial": must be { kind: "advances", advances } or { kind: "unknown" }. Return { kind: "unknown" } for a face it cannot find');
    });
});

describe("kerning from the kern table only on the PowerPoint target", () => {
    // A GPOS-only face: its advances are read, and it has no kern table, so no `kerning`.
    const GPOS_ONLY: GlyphAdvances = { unitsPerEm: KERNED.unitsPerEm, advances: KERNED.advances };
    const run = (fontSize: number, target: "libreoffice" | "powerpoint", advances: GlyphAdvances | undefined) =>
        normalizeText(
            "A To",
            { fontFace: "My Brand Sans", fontSize },
            target,
            fontMetricsLookup(undefined, null, () => found(advances), NO_WARNINGS),
        ).paragraphs[0]?.runs[0];

    test("draws a face whose advances carry no kern pairs unkerned at 12pt and above; LibreOffice is unchanged", () => {
        for (const fontSize of [12, 18]) {
            expect(run(fontSize, "powerpoint", GPOS_ONLY)?.kerning).toBe(false);
            // The word grid adds no pair: "A " and " T" leave the words as an unkerned run's.
            const unkerned = wordSpacing("A To", fontSize, KERNED, GRID, 0, NO_PAIRS)?.words ?? [];

            expect(run(fontSize, "powerpoint", GPOS_ONLY)?.wordCharacterSpacing).toEqual(unkerned);
            expect(run(fontSize, "powerpoint", KERNED)?.wordCharacterSpacing).not.toEqual(unkerned);
            // A face with `kern` pairs is drawn unkerned too: its letter-spacing carries them, so GPOS adds nothing (#399).
            expect(run(fontSize, "powerpoint", KERNED)?.kerning).toBe(false);
            for (const advances of [GPOS_ONLY, KERNED, undefined]) {
                expect(run(fontSize, "libreoffice", advances)).not.toHaveProperty("kerning");
            }
        }

        // Without advances (a font that cannot be read) and no `pairKerning: true`, the face is drawn unkerned (#607).
        expect(run(12, "powerpoint", undefined)?.kerning).toBe(false);
    });

    test("writes font-kerning: none on a GPOS-only run at 12pt", async () => {
        const presentation = new PuppeteerGenPowerPoint(undefined, { resolveFontMetrics: null, resolveGlyphAdvances: () => found(GPOS_ONLY) });

        presentation.addSlide().addText("A To", { fontFace: "My Brand Sans", fontSize: 12, margin: 0 });
        expect((await presentation.toHtml()).html).toMatch(/class="text-run"[^>]*font-kerning: none;/);
    });

    const arial = installedAdvances("Arial", false, false);

    test.skipIf(!arial?.kerning?.size)("carries the installed Arial's kern pairs in its letter-spacing at 12pt, not the renderer's kerning", () => {
        if (!arial) {
            throw new Error("unreachable: skipped without Arial");
        }

        const kerned = normalizeText(
            "A To",
            { fontFace: "Arial", fontSize: 12 },
            "powerpoint",
            fontMetricsLookup(undefined, null, () => found(arial), NO_WARNINGS),
        ).paragraphs[0]?.runs[0];

        expect(kerned?.kerning).toBe(false);
        expect(kerned?.wordCharacterSpacing).toEqual(wordSpacing("A To", 12, arial, GRID, 0, PAIRS)?.words);
        expect(kerned?.wordCharacterSpacing).not.toEqual(wordSpacing("A To", 12, arial, GRID, 0, NO_PAIRS)?.words);
    });

    // Noto Sans kerns from GPOS alone (no kern table).
    const noto = installedAdvances("Noto Sans", false, false);

    test.skipIf(!noto || noto.kerning !== undefined)("draws the installed Noto Sans, kerned from GPOS alone, unkerned at 12pt", () => {
        expect(
            normalizeText(
                "AVATAR",
                { fontFace: "Noto Sans", fontSize: 12 },
                "powerpoint",
                fontMetricsLookup(undefined, null, () => found(noto), NO_WARNINGS),
            ).paragraphs[0]?.runs[0]?.kerning,
        ).toBe(false);
    });
});

describe("the PowerPoint advance grid in Chromium", () => {
    const installed = installedAdvances("Liberation Sans", false, false) !== undefined;
    const TEXT = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore";
    const CASES = [8, 9, 10].flatMap(fontSize => [false, true].map(bold => ({ fontSize, bold })));

    // Under 12pt (unkerned) each word and each space is laid out at its advances rounded to the grid, so a run, printed
    // at the print zoom as the PDF is, is as wide as its rounded advances: less one LayoutUnit at most, and less what
    // FreeType's 26.6 font size takes off Chromium's advances (the size in device px truncated to 1/64, at the zoom).
    test.skipIf(!installed)("lays an unkerned run out as wide as its advances rounded to 0.125pt, with the installed font", async () => {
        const presentation = new PuppeteerGenPowerPoint();
        const slide = presentation.addSlide();

        for (const [index, { fontSize, bold }] of CASES.entries()) {
            slide.addText(TEXT, { fontFace: "Liberation Sans", fontSize, bold, margin: 0, wrap: false, x: 0.1, y: 0.1 + 0.3 * index, w: 9, h: 0.2 });
        }

        const { html } = await presentation.toHtml();
        const widths = await withBrowser(async browser => {
            const page = await browser.newPage();

            try {
                await page.setContent(printHtml(html));

                return await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>(".text-run"), run => run.getBoundingClientRect().width));
            } finally {
                await page.close();
            }
        });

        expect(widths).toHaveLength(CASES.length);
        for (const [index, { fontSize, bold }] of CASES.entries()) {
            const font = installedAdvances("Liberation Sans", bold, false);
            const natural = (character: string) => ((font?.advances.get(character.codePointAt(0) ?? 0) ?? 0) * fontSize) / (font?.unitsPerEm ?? 1);
            let roundedPt = 0;
            let naturalPt = 0;

            for (const character of TEXT) {
                roundedPt += Math.round(natural(character) / GRID) * GRID;
                naturalPt += natural(character);
            }

            const rounded = pointsToPixels(pt(roundedPt));
            // Chromium draws the glyphs at the size on the 1/600 in grid (`glyphSizeGridPerInch`), 8pt at 8.04pt.
            const drawnPt = drawnAt(fontSize);
            const size = pointsToPixels(pt(drawnPt)) * PRINT_ZOOM * LAYOUT_UNITS_PER_PX;
            const truncation = (pointsToPixels(pt(naturalPt)) * drawnPt * (1 - Math.floor(size) / size)) / fontSize;

            // 8pt rounds 2.7px wider than the natural advances: the grid, not the font, sets the width.
            if (fontSize === 8 && !bold) {
                expect(rounded - pointsToPixels(pt(naturalPt))).toBeGreaterThan(2);
            }

            const width = (widths[index] ?? 0) / PRINT_ZOOM;

            expect({ fontSize, bold, under: Math.abs(rounded - truncation - width) < 1 / LAYOUT_UNITS_PER_PX }).toEqual({ fontSize, bold, under: true });
        }
    });
});

describe("the PowerPoint glyph size grid in Chromium", () => {
    const installed = installedAdvances("Liberation Sans", false, false) !== undefined;

    // PowerPoint's PDF export draws 10pt at 9.96pt and 9pt at 9pt (the 1/600 in grid), which moves where text
    // extraction splits two table cells. The layout stays the 10pt one ("lays an unkerned run out as wide as its
    // advances rounded to 0.125pt" above).
    test.skipIf(!installed)("prints a 10pt run's glyphs at 9.96pt and a 9pt run's at 9pt", async () => {
        const presentation = new PuppeteerGenPowerPoint(undefined, { renderer: "puppeteer" });
        const slide = presentation.addSlide();

        for (const [index, fontSize] of [10, 9].entries()) {
            slide.addText("Lorem ipsum dolor", { fontFace: "Liberation Sans", fontSize, margin: 0, x: 0.5, y: 0.5 + index, w: 6, h: 0.5 });
        }

        const sizes: number[] = [];

        for (const content of pdfContentStreams(await presentation.toPdf())) {
            for (const match of content.matchAll(/ ([\d.]+) Tf\n/g)) {
                sizes.push(Number(match[1]));
            }
        }

        // The page's scale is the same for both runs: their sizes' ratio is 9.96 : 9.
        const [first, second, ...others] = new Set(sizes);

        expect(others).toEqual([]);
        expect((first ?? 0) / (second ?? 1)).toBeCloseTo(drawnAt(10) / 9, 4);
    });
});

describe("a kerned run on the PowerPoint grid in Chromium", () => {
    const font = installedAdvances("Arial", false, false);
    // The kern-heavy line measured against PowerPoint's PDF export (target/powerpoint.ts), with pairs across spaces.
    const LINE = "AVAVA To Ty Wa Yo LT P. Te Vo AV Fa";
    const SIZES = [12, 18, 36];

    // From 12pt PowerPoint puts each word at the run's advances rounded to the grid plus every kern pair rounded to its own,
    // "A " and " T" too, which Chromium leaves out across a word span's edge, and each glyph after a pair inside a word
    // at the pair on its left glyph (#577): the word is cut there, a span per piece.
    test.skipIf(!font?.kerning?.size)("starts each word, and each glyph after a pair inside one, where PowerPoint's rounded advances and kern pairs put it, with the installed Arial", async () => {
        if (!font) {
            throw new Error("unreachable: skipped without Arial");
        }

        // On the layout's advances inside a word, where a word is cut only at its pairs.
        const presentation = new PuppeteerGenPowerPoint(undefined, { glyphPositions: "layout" });
        const slide = presentation.addSlide();

        for (const [index, fontSize] of SIZES.entries()) {
            slide.addText(LINE, { fontFace: "Arial", fontSize, margin: 0, wrap: false, x: 0.1, y: 0.1 + 0.9 * index, w: 9.8, h: 0.8 });
        }

        const { html } = await presentation.toHtml();
        const starts = await withBrowser(async browser => {
            const page = await browser.newPage();

            try {
                await page.setContent(printHtml(html));

                return await page.evaluate(() =>
                    Array.from(document.querySelectorAll<HTMLElement>(".text-run"), run => {
                        const left = run.getBoundingClientRect().left;
                        const words = Array.from(run.querySelectorAll("span")).filter(span => span.textContent?.trim());

                        return words.map(word => word.getBoundingClientRect().left - left);
                    }),
                );
            } finally {
                await page.close();
            }
        });
        const characters = [...LINE];

        for (const [index, fontSize] of SIZES.entries()) {
            const units = (value: number) => (value * fontSize) / font.unitsPerEm;
            const expected: number[] = [];
            let x = 0;

            const kernGrid = RENDERING_TARGETS.powerpoint.kernGridPt ?? Number.NaN;
            const pair = (left: string | undefined, right: string | undefined) => {
                const pairPt = units(left === undefined || right === undefined ? 0 : (font.kerning?.get(left.codePointAt(0) ?? 0)?.get(right.codePointAt(0) ?? 0) ?? 0));

                return Math.sign(pairPt) * Math.round(Math.abs(pairPt) / kernGrid) * kernGrid;
            };
            // Whether each expected start is a word's (else a piece's after a pair inside a word).
            const wordStarts: boolean[] = [];

            for (const [at, character] of characters.entries()) {
                const previous = characters[at - 1];
                const wordStart = at === 0 || previous === " ";

                if (character !== " " && (wordStart || pair(previous, character) !== 0)) {
                    expected.push(pointsToPixels(pt(x)));
                    wordStarts.push(wordStart);
                }

                x += Math.round(units(font.advances.get(character.codePointAt(0) ?? 0) ?? 0) / GRID) * GRID + pair(character, characters[at + 1]);
            }

            const drawn = (starts[index] ?? []).map(start => start / PRINT_ZOOM);

            // A word's or a piece's start within two break units of PowerPoint's (advanceGridWordSpacing: a word ends floored to
            // one, a stretch of spaces rounded up to one).
            expect(drawn.map((start, word) => ({ fontSize, word, within: Math.abs(start - (expected[word] ?? Number.NaN)) < 2 / BREAK_UNITS_PER_PX }))).toEqual(expected.map((_, word) => ({ fontSize, word, within: true })));
        }
    });
});

describe("kerning across a run edge in Chromium", () => {
    const font = installedAdvances("Arial", false, false);

    type Piece = { readonly text: string; readonly options?: PptxGenJS.TextPropsOptions };
    type Case = readonly [name: string, pieces: readonly Piece[], measuredPt: number];
    const split = (each: (index: number) => PptxGenJS.TextPropsOptions): Piece[] => [..."AVAVAVAV"].map((text, index) => ({ text, options: each(index) }));
    // Measured against PowerPoint's PDF export of a synthetic deck: "<pieces> xo" in Arial at 24pt, margin 0, the x of
    // "xo" from the line's start, in pt. A pair split across runs is kerned while both runs keep the face, size and
    // weight (colour, the same options, underline: within 0.03pt of one run), and not across a bold or size change.
    const LETTER_CASES: readonly Case[] = [
        ["one run", [{ text: "AVAVAVAV" }], 122.143],
        ["colour", split(index => ({ color: index % 2 ? "000000" : "C00000" })), 122.136],
        ["same options", split(() => ({})), 122.143],
        ["bold", split(index => ({ bold: index % 2 === 1 })), 134.67],
        ["size", split(index => ({ fontSize: index % 2 ? 20 : 24 })), 124.08],
        ["underline", split(index => (index % 2 ? { underline: { style: "sng" } } : {})), 122.16],
    ];
    // The same for the space pairs "A " and " T" of "AVA To": PowerPoint kerns them across a run edge too.
    const SPACE_CASES: readonly Case[] = [
        ['"A" | " To"', [{ text: "AVA" }, { text: " To", options: { color: "C00000" } }], 81.24],
        ['"AVA " | "To"', [{ text: "AVA " }, { text: "To", options: { color: "C00000" } }], 81.24],
        ['"A" | " " | "To"', [{ text: "AVA" }, { text: " ", options: { color: "C00000" } }, { text: "To" }], 81.248],
    ];
    /** Whether each case's "xo" starts within 0.1pt of PowerPoint's: word starts on the advance grid are that close (advanceGridWordSpacing). */
    const matches = async (cases: readonly Case[]) => {
        const presentation = new PuppeteerGenPowerPoint();
        const slide = presentation.addSlide();

        for (const [index, [, pieces]] of cases.entries()) {
            const runs = [...pieces, { text: " xo" }].map(({ text, options }) => ({ text, options: { fontFace: "Arial", fontSize: 24, ...options } }));

            slide.addText(runs, { x: 0.25, y: 0.15 + 0.52 * index, w: 8.3, h: 0.5, margin: 0, valign: "top", fontFace: "Arial", fontSize: 24 });
        }

        const { html } = await presentation.toHtml();
        const starts = await withBrowser(async browser => {
            const page = await browser.newPage();

            try {
                await page.setContent(printHtml(html));

                return await page.evaluate(() =>
                    Array.from(document.querySelectorAll(".slide-text"), box => {
                        const left = box.querySelector(".text-run")?.getBoundingClientRect().left ?? Number.NaN;
                        // "xo" may be cut into pieces of its own letter-spacing (inWordDeviceAdvances): its first starts it.
                        const xo = Array.from(box.querySelectorAll(".text-run span")).find(word => word.textContent?.startsWith("x"));

                        return (xo?.getBoundingClientRect().left ?? Number.NaN) - left;
                    }),
                );
            } finally {
                await page.close();
            }
        });

        expect(cases.map(([name, , measured], index) => ({ name, near: Math.abs(pixelsToPoints(px((starts[index] ?? Number.NaN) / PRINT_ZOOM)) - measured) < 0.1 }))).toEqual(cases.map(([name]) => ({ name, near: true })));
    };

    test.skipIf(!font)("kerns a pair split across runs of one face, size and weight, as PowerPoint does", () => matches(LETTER_CASES));
    test.skipIf(!font)("kerns a space pair split across runs, as PowerPoint does", () => matches(SPACE_CASES));
});

describe("a kerned line at the wrap limit in Chromium", () => {
    const font = installedAdvances("Arial", false, false);
    const cases = font ? kernWrapCases(font) : [];

    // Measured against PowerPoint's PDF export of the same deck: "A " counts in the line, " T" leaves with the space.
    test.skipIf(!cases.length)("keeps or wraps the last word of each measured box as PowerPoint does", async () => {
        // On the layout's advances inside a word, so each word is a span this finds by its text (the lines break the same).
        const { html } = await kernWrapDeck(new PuppeteerGenPowerPoint(undefined, { glyphPositions: "layout" }), cases).toHtml();
        // Whether "AVAVA" is on its box's first line, for each case, printed as the PDF is.
        const drawn = await withBrowser(async browser => {
            const page = await browser.newPage();

            try {
                await page.setContent(printHtml(html));

                return await page.evaluate(() =>
                    Array.from(document.querySelectorAll(".slide-text"), box => {
                        const words = Array.from(box.querySelectorAll(".text-run span"));
                        const top = (text: string) => words.find(word => word.textContent === text)?.getBoundingClientRect().top;

                        // "AVAVA" is cut at its pairs (#577), a span per letter; only it has an "A".
                        return top("A") === top("Lorem");
                    }),
                );
            } finally {
                await page.close();
            }
        });

        expect(cases.map(({ label }, index) => ({ label, fits: drawn[index] }))).toEqual(cases.map(({ label, fits }) => ({ label, fits })));
    });
});

describe("a line in a box whose width inside the insets is off the 1/576 in grid, in Chromium", () => {
    const font = installedAdvances("Arial", false, false);
    const cases = font ? boxFloorCases(font) : [];
    /** Whether the line's last word is on its box's first line, for each case, printed as the PDF is. */
    const fits = async (selected: readonly BoxFloorCase[]) => {
        // On the layout's advances inside a word, so a word is not cut into pieces this would count (the lines break the same).
        const { html } = await boxFloorDeck(new PuppeteerGenPowerPoint(undefined, { glyphPositions: "layout" }), selected).toHtml();

        return withBrowser(async browser => {
            const page = await browser.newPage();

            try {
                await page.setContent(printHtml(html));

                return await page.evaluate(() =>
                    Array.from(document.querySelectorAll(".slide-container"), box => {
                        const words = Array.from(box.querySelectorAll(".text-run span")).filter(word => word.textContent?.trim());
                        const top = (word: Element | undefined) => word?.getBoundingClientRect().top;

                        return top(words.at(-2)) === top(words[0]);
                    }),
                );
            } finally {
                await page.close();
            }
        });
    };

    // Measured against PowerPoint's PDF export of the same deck: the width inside the insets floored to 0.125pt. The two
    // 14pt "Dolor sit AVA" boxes end 0.002pt past it, under a LayoutUnit (0.0117pt), and wrap (#341).
    test.skipIf(!cases.length)("keeps or wraps the last word of each measured box as PowerPoint does", async () => {
        expect(cases.some(({ overflowPt }) => overflowPt > 0 && overflowPt < pixelsToPoints(px(1 / LAYOUT_UNITS_PER_PX)))).toBe(true);
        const drawn = await fits(cases);

        expect(cases.map(({ label }, index) => ({ label, fits: drawn[index] }))).toEqual(cases.map(({ label, fits }) => ({ label, fits })));
    });
    test.skipIf(!font)("floors a centered, right-aligned, justified, shape, table cell and right-to-left line's width as PowerPoint does", async () => {
        const measured = contextFloorCases();
        const drawn = await fits(measured);

        expect(measured.map(({ label }, index) => ({ label, fits: drawn[index] }))).toEqual(measured.map(({ label, fits }) => ({ label, fits })));
    });
});

describe("floorTextWrapWidth", () => {
    const box = (margin: NormalizedTextBox["margin"], extra: Partial<NormalizedTextBox> = {}): NormalizedTextBox => ({ paragraphs: [], margin, verticalAlign: "top", wrap: true, fit: "none", direction: "horizontal", rtl: false, ...extra });
    const step = pointsToPixels(pt(GRID));

    test("moves the width's remainder past the 1/576 in grid into the right inset on the PowerPoint target", () => {
        // 7.2pt insets (0.1 in) leave 100 - 9.6 - 9.6 px, 484.8 steps: 0.8 of a step goes to the end inset.
        const [top, right, bottom, left] = floorTextWrapWidth(box([px(0), px(9.6), px(0), px(9.6)]), 100, "powerpoint").margin;

        expect([top, right - 9.6, bottom, left].map(value => Number((value / step).toFixed(9)))).toEqual([0, 0.8, 0, 9.6 / step]);
        // Right-to-left text too: PowerPoint starts its left-aligned lines at the left inset whatever the remainder.
        const rtl = floorTextWrapWidth(box([px(0), px(9.6), px(0), px(9.6)], { rtl: true }), 100, "powerpoint").margin;

        expect(Number(((rtl[1] - 9.6) / step).toFixed(9))).toBe(0.8);
        expect(rtl[3]).toBe(px(9.6));
    });
    test("keeps a width on the grid, text that does not wrap or runs vertically, and the LibreOffice target", () => {
        const level = box([px(0), px(0), px(0), px(0)]);

        expect(floorTextWrapWidth(level, inchesToPixels(inches(7.5)), "powerpoint")).toBe(level);
        expect(floorTextWrapWidth(box([px(0), px(9.6), px(0), px(9.6)], { wrap: false }), 100, "powerpoint").margin).toEqual([px(0), px(9.6), px(0), px(9.6)]);
        expect(floorTextWrapWidth(box([px(0), px(9.6), px(0), px(9.6)], { direction: "vertical" }), 100, "powerpoint").margin).toEqual([px(0), px(9.6), px(0), px(9.6)]);
        expect(floorTextWrapWidth(box([px(0), px(9.6), px(0), px(9.6)]), 100, "libreoffice").margin).toEqual([px(0), px(9.6), px(0), px(9.6)]);
    });
});

describe("the PowerPoint target's wrap limit in Chromium", () => {
    const arial = (bold: boolean) => installedAdvances("Arial", bold, false);
    const installed = arial(false) !== undefined && arial(true) !== undefined;

    // A line fits in PowerPoint while its rounded advances are no wider than the box: exactly as wide or 0.125pt
    // narrower keeps the last word, 0.125pt wider wraps it, on the first, second or third line of one long run.
    test.skipIf(!installed)("keeps a last line exactly as wide as the box or 0.125pt narrower, and wraps one 0.125pt wider, as PowerPoint does", async () => {
        const cases = wrapLimitCases(bold => arial(bold) ?? { unitsPerEm: 1, advances: new Map() });
        const { html } = await wrapLimitDeck(new PuppeteerGenPowerPoint(), cases).toHtml();
        const drawn = await withBrowser(async browser => {
            const page = await browser.newPage();

            try {
                // Printed as the PDF is: at the print zoom.
                await page.setContent(printHtml(html));

                return await page.evaluate(() => Array.from(document.querySelectorAll(".slide-text"), box => new Set(Array.from(box.querySelectorAll(".text-run"), run => Array.from(run.getClientRects(), rect => Math.round(rect.top))).flat()).size));
            } finally {
                await page.close();
            }
        });

        expect(cases.map(({ fontSize, bold, lines, steps }, index) => ({ fontSize, bold, lines, steps, drawn: drawn[index] }))).toEqual(
            cases.map(({ fontSize, bold, lines, steps, expectedLines }) => ({ fontSize, bold, lines, steps, drawn: expectedLines })),
        );
    });
});

describe("glyphs inside a word at PowerPoint's device widths (inWordDeviceAdvances, #699)", () => {
    // 600 dpi px per 1/8 pt.
    const EIGHTH = 600 / 576;

    test("devicePositions gives every measured TJ group's total within half a px", () => {
        for (const { face, text, device, eighths, groups } of DEVICE_ADVANCE_CASES) {
            // Each glyph's position from the run's start: each word from its layout start, the space after it where the word ends.
            const positions: number[] = [];
            let ideal = 0;
            let start = 0;

            while (start < text.length) {
                const space = text.indexOf(" ", start);
                const end = space < 0 ? text.length : space + 1;
                const glyphs = [...text.slice(start, end)].map(character => ({ device: device[character] ?? Number.NaN, ideal: (eighths[character] ?? Number.NaN) * EIGHTH }));
                const word = devicePositions(glyphs, ideal, DEVICE_RULE);

                positions.push(...word);
                for (const glyph of glyphs) {
                    ideal += glyph.ideal;
                }

                start = end;
            }

            const drawn = groups.map(([from, to, measured]) => ({ face, from, near: Math.abs((positions[to] ?? Number.NaN) - (positions[from] ?? Number.NaN) - measured) <= 0.5 }));

            expect(drawn).toEqual(groups.map(([from]) => ({ face, from, near: true })));
        }
    });

    test("devicePositions catches up a glyph narrower than its layout advance a px at a time, and holds one wider back", () => {
        // Arial "x" at 6pt: 24px wide at 50 ppem, 25px on the layout: a px is added each time the next glyph's end lags 5.5px.
        expect(
            devicePositions(
                Array.from({ length: 8 }, () => ({ device: 24, ideal: 24 * EIGHTH })),
                0,
                DEVICE_RULE,
            ),
        ).toEqual([0, 24, 48, 72, 96, 121, 146, 171]);
        // Arial bold "n" at 12pt: 61px wide, 61.46px on the layout, so it stays at 61 until the lead passes 4.5px.
        expect(
            devicePositions(
                Array.from({ length: 4 }, () => ({ device: 61, ideal: 59 * EIGHTH })),
                0,
                DEVICE_RULE,
            ),
        ).toEqual([0, 61, 122, 183]);
        // A word starts on its layout position rounded to the px.
        expect(devicePositions([{ device: 10, ideal: 10 }], 99.4, DEVICE_RULE)).toEqual([99]);
    });

    // Arial "x": 1024 of 2048 units, 24px wide at 50 ppem (6pt) in its hdmx, 25px rounded.
    const X_FONT: GlyphAdvances = {
        unitsPerEm: 2048,
        advances: new Map([
            [codePoint(" "), 569],
            [codePoint("x"), 1024],
        ]),
        deviceWidths: new Map([[50, new Map([[codePoint("x"), 24]])]]),
    };

    test("cuts a word where its glyphs' advance changes, each piece ending at the next glyph's device position, and keeps the word's end", () => {
        const layout = wordSpacing("xxxxxxxx x", 6, X_FONT, GRID, 0, NO_PAIRS);
        const device = wordSpacing("xxxxxxxx x", 6, X_FONT, GRID, 0, NO_PAIRS, undefined, "", 6, DEVICE);
        const [pieces] = device.words;

        if (typeof pieces === "number" || pieces === undefined) {
            throw new Error(`the word is not cut: ${JSON.stringify(device.words)}`);
        }

        // 24, 24, 24, 24 px, then 25, 25, 25, then the last glyph to the word's end.
        expect(pieces.map(piece => piece.characters)).toEqual([4, 3, 1]);
        // Each piece's width: its glyphs' natural advances (6pt "x" is 4px) and letter-spacing.
        const natural = pointsToPixels(pt(6 / 2));
        const ends: number[] = [];
        let end = 0;

        for (const piece of pieces) {
            end += piece.characters * (natural + piece.spacing);
            ends.push(end);
        }

        // 96 and 171 px at 600 dpi, floored to a break unit, then the layout's end: 8 glyphs of 3pt, 32px.
        expect(ends.map(value => Math.round(value * BREAK_UNITS_PER_PX))).toEqual([Math.floor((96 / 6.25) * BREAK_UNITS_PER_PX), Math.floor((171 / 6.25) * BREAK_UNITS_PER_PX), 32 * BREAK_UNITS_PER_PX]);
        // A one-glyph word, and the spaces, as on the layout.
        expect(device.words.slice(1)).toEqual(layout.words.slice(1));
        expect(device.space).toBe(layout.space);
    });

    test("ends each word of a right-aligned or centred paragraph at its device end from the paragraph's start, the next word starting on its device position (#837)", () => {
        const layout = wordSpacing("xxxxxxxx xxxxxxxx", 6, X_FONT, GRID, 0, NO_PAIRS, undefined, "", 6, DEVICE);
        const cursor: GridCursor = { rounded: 0, laidOut: 0, endsByDevice: true };
        const device = wordSpacing("xxxxxxxx xxxxxxxx", 6, X_FONT, GRID, 0, NO_PAIRS, cursor, "", 6, DEVICE);
        const natural = pointsToPixels(pt(6 / 2));
        const spaceNatural = pointsToPixels(pt((6 * 569) / 2048));
        // A word's width in break units: its glyphs' natural advances and letter-spacing.
        const width = (word: Px | readonly NormalizedWordPiece[] | undefined, count: number) => {
            if (typeof word === "number") {
                return Math.round(count * (natural + word) * BREAK_UNITS_PER_PX);
            }

            let sum = 0;

            for (const piece of word ?? []) {
                sum += piece.characters * (natural + piece.spacing);
            }

            return Math.round(sum * BREAK_UNITS_PER_PX);
        };
        // The 8th glyph starts at 171 px at 600 dpi and steps 24: the word ends at 195, short of the layout's 32 px by
        // its trim, floored to a break unit.
        const trim = Math.floor((32 - 195 / 6.25) * BREAK_UNITS_PER_PX);
        const deviceEnd = 32 * BREAK_UNITS_PER_PX - trim;
        const spaceWidth = (spacing: Px | undefined) => Math.round((spaceNatural + (spacing ?? 0)) * BREAK_UNITS_PER_PX);

        expect(width(layout.words[0], 8)).toBe(32 * BREAK_UNITS_PER_PX);
        expect(width(device.words[0], 8)).toBe(deviceEnd);
        // The second word ends at its last glyph's device end from the paragraph's start, a whole px at 600 dpi (within
        // the break unit it is ceiled to), short of the layout's end.
        const lineEnd = deviceEnd + spaceWidth(device.spaces?.[0]) + width(device.words[1], 8);
        const layoutLineEnd = 32 * BREAK_UNITS_PER_PX + spaceWidth(layout.space) + width(layout.words[1], 8);

        expect(Math.abs((lineEnd / BREAK_UNITS_PER_PX) * 6.25 - Math.round((lineEnd / BREAK_UNITS_PER_PX) * 6.25))).toBeLessThan(6.25 / BREAK_UNITS_PER_PX);
        expect(lineEnd).toBeLessThan(layoutLineEnd);
        // The second word starts on its first glyph's device position, its layout start rounded to a whole px at 600 dpi
        // (floored to a break unit), as PowerPoint's does.
        const start = ((deviceEnd + spaceWidth(device.spaces?.[0])) / BREAK_UNITS_PER_PX) * 6.25;
        const layoutStart = ((32 * BREAK_UNITS_PER_PX + spaceWidth(layout.space)) / BREAK_UNITS_PER_PX) * 6.25;

        expect(Math.abs(start - Math.round(start))).toBeLessThan(6.25 / BREAK_UNITS_PER_PX);
        expect(Math.abs(start - layoutStart)).toBeLessThanOrEqual(0.5);
        expect(start).not.toBeCloseTo(layoutStart, 2);
        // The last word's trim (its own, from where it starts) waits for the spaces of the next run, whose word after
        // them starts on its device position too.
        expect(cursor.trim ?? 0).toBeGreaterThan(0);
        const laidOut = cursor.laidOut;
        const next = (laidOut + (wordSpacing(" x", 6, X_FONT, GRID, 0, NO_PAIRS, cursor, "", 6, DEVICE).spaces?.[0] ?? 0) + spaceNatural) * 6.25;

        expect(Math.abs(next - Math.round(next))).toBeLessThan(6.25 / BREAK_UNITS_PER_PX);
    });

    test("ends a right-aligned or centred line's word where PowerPoint's line starts on its text area (#837)", () => {
        const natural = pointsToPixels(pt(6 / 2));
        // The word's width, 600 dpi px, ending a line alone in `area`.
        const width = (area: DeviceTextArea) => {
            const [word] = wordSpacing("xxxxxxxx", 6, X_FONT, GRID, 0, NO_PAIRS, { rounded: 0, laidOut: 0, endsByDevice: true, area }, "", 6, DEVICE).words;
            let sum = 0;

            if (typeof word === "number" || word === undefined) {
                throw new Error("a word in device mode carries its pieces");
            }

            for (const piece of word) {
                sum += piece.characters * (natural + piece.spacing);
            }

            return sum * 6.25;
        };

        // The word's device width is 195 px (see above). Right-aligned, the line starts at the area's right edge less
        // that, rounded to a whole px from the box's edge; centred, half the remainder plus half the room left, floored
        // after a quarter px, into the area. Each within a break unit.
        for (const [left, areaWidth, remainder, start] of [
            [0, 1000, 0, 805],
            [10.3, 1000, 0, 815],
            [10.6, 1000, 0, 816],
        ] as const) {
            expect(left + areaWidth - width({ align: "right", left, width: areaWidth, remainder })).toBeCloseTo(start, 1);
        }

        for (const [areaWidth, remainder, start] of [
            [1000, 0, 402],
            [1000.5, 0.5, 403.25],
            [1001.6, 0.2, 403.1],
        ] as const) {
            expect((areaWidth - width({ align: "center", left: 0, width: areaWidth, remainder })) / 2).toBeCloseTo(start, 1);
        }
    });

    test("starts the third word of a line on its text area gapLeadPx left of its device position, per stretch of spaces after the first, counted per line (#857, #859)", () => {
        const natural = pointsToPixels(pt(6 / 2));
        const spaceNatural = pointsToPixels(pt((6 * 569) / 2048));
        // Each word's start, 600 dpi px from the paragraph's start.
        const starts = (area: DeviceTextArea | undefined) => {
            const spacing = wordSpacing("xxxxxxxx xxxxxxxx xxxxxxxx xxxxxxxx", 6, X_FONT, GRID, 0, NO_PAIRS, { rounded: 0, laidOut: 0, endsByDevice: true, ...(area === undefined ? {} : { area }) }, "", 6, DEVICE);
            const result: number[] = [];
            let at = 0;

            for (const [index, word] of spacing.words.entries()) {
                result.push(at * 6.25);

                if (typeof word === "number" || word === undefined) {
                    throw new Error("a word in device mode carries its pieces");
                }

                for (const piece of word) {
                    at += piece.characters * (natural + piece.spacing);
                }

                at += spaceNatural + (spacing.spaces?.[index] ?? 0);
            }

            return result;
        };
        const free = starts(undefined);
        const near = (value: number | undefined, expected: number | undefined) => Math.abs((value ?? Number.NaN) - (expected ?? Number.NaN)) < 6.25 / BREAK_UNITS_PER_PX + 1e-9;

        expect(DEVICE_RULE.gapLeadPx).toBe(0.2);
        for (const align of ["left", "right", "center"] as const) {
            const onArea = starts({ align, left: 0, width: 1000, remainder: 0 });

            expect(onArea[0]).toBe(0);
            expect(onArea[1]).toBeCloseTo(free[1] ?? Number.NaN, 1);
            expect({ align, third: near(onArea[2], (free[2] ?? Number.NaN) - DEVICE_RULE.gapLeadPx), fourth: near(onArea[3], (free[3] ?? Number.NaN) - 2 * DEVICE_RULE.gapLeadPx) }).toEqual({ align, third: true, fourth: true });

            // 24pt words, 200 px each: in 450 px the third starts the second line, which counts its own stretches and
            // places its words from its own start, as the first line does.
            const wrapped = starts({ align, left: 0, width: 450, remainder: 0 });

            expect({ align, fourth: near((wrapped[3] ?? Number.NaN) - (wrapped[2] ?? Number.NaN), free[1]) }).toEqual({ align, fourth: true });
        }
    });

    test("starts the next run's first word on its device position with no lead when the run's options change (#859)", () => {
        const area: DeviceTextArea = { align: "left", left: 0, width: 1000, remainder: 0 };
        // The trailing spaces' letter-spacing, the next run's first word given by the cursor (GridCursor.next).
        const trailing = (restarts: boolean) => {
            const cursor: GridCursor = { rounded: 0, laidOut: 0, endsByDevice: true, area, next: { word: "xxxxxxxx", restarts } };
            const spacing = wordSpacing("xxxxxxxx xxxxxxxx ", 6, X_FONT, GRID, 0, NO_PAIRS, cursor, "", 6, DEVICE);

            return { spacing: spacing.spaces?.[1] ?? Number.NaN, gaps: cursor.gaps };
        };
        const same = trailing(false);
        const changed = trailing(true);

        // Measured against PowerPoint's PDF export of synthetic decks: lines of six words, each run a colour of its own,
        // start all 270 words within 0.5 px (600 dpi) of PowerPoint's, from 208 with the lead and 217 before (#859).
        expect({ same: same.gaps, changed: changed.gaps }).toEqual({ same: 2, changed: 0 });
        expect(Math.abs(changed.spacing - same.spacing - DEVICE_RULE.gapLeadPx / 6.25)).toBeLessThan(1 / BREAK_UNITS_PER_PX + 1e-9);
    });

    test("starts the first word of a run after a run that ends in spaces as one run does, when the runs are kerned together (#859)", () => {
        const natural = pointsToPixels(pt(6 / 2));
        const spaceNatural = pointsToPixels(pt((6 * 569) / 2048));
        const area: DeviceTextArea = { align: "right", left: 0, width: 1000, remainder: 0 };
        // Each word's start, then where the word after the text's last spaces starts, 600 dpi px from the line's start.
        const starts = (text: string, after: string) => {
            const spacing = wordSpacing(text, 6, X_FONT, GRID, 0, NO_PAIRS, { rounded: 0, laidOut: 0, endsByDevice: true, area }, after, 6, DEVICE);
            const result: number[] = [];
            let at = 0;

            for (const [index, word] of spacing.words.entries()) {
                result.push(at * 6.25);

                if (typeof word === "number" || word === undefined) {
                    throw new Error("a word in device mode carries its pieces");
                }

                for (const piece of word) {
                    at += piece.characters * (natural + piece.spacing);
                }

                at += spaceNatural + (spacing.spaces?.[index] ?? 0);
            }

            result.push(at * 6.25);

            return result;
        };
        const oneRun = starts("xxxxxxxx xxxxxxxx xxxxxxxx", "")[2] ?? Number.NaN;
        // Kerned with the next run (the caller passes its text from 12pt in one face): where one run starts it.
        const kernedTogether = starts("xxxxxxxx xxxxxxxx ", "xxxxxxxx").at(-1) ?? Number.NaN;
        // Not kerned with it (below 12pt or across a face change, no text after): its layout start, no device start or lead.
        const apart = starts("xxxxxxxx xxxxxxxx ", "").at(-1) ?? Number.NaN;

        expect(Math.abs(kernedTogether - oneRun)).toBeLessThan(6.25 / BREAK_UNITS_PER_PX + 1e-9);
        expect(Math.abs(apart - oneRun)).toBeGreaterThan(6.25 / BREAK_UNITS_PER_PX);
    });

    test("keeps the layout's advances inside a word with character spacing, or a character the font lacks", () => {
        expect(wordSpacing("xxxxxxxx", 6, X_FONT, GRID, 1, NO_PAIRS, undefined, "", 6, DEVICE)).toEqual(wordSpacing("xxxxxxxx", 6, X_FONT, GRID, 1, NO_PAIRS));
        expect(wordSpacing("xxxxxxxy", 6, X_FONT, GRID, 0, NO_PAIRS, undefined, "", 6, DEVICE)).toEqual(wordSpacing("xxxxxxxy", 6, X_FONT, GRID, 0, NO_PAIRS));
    });

    // #754: measured against PowerPoint's PDF export of synthetic decks (Arial runs of 16 of 这 or 한 at 8 to 28pt),
    // Microsoft JhengHei's and Malgun Gothic's glyphs step ppem px by the rule, 180 of 180 steps within 0.5 px (600 dpi),
    // the layout 67.
    test("steps full-width characters a fallback face draws at its device widths", () => {
        const han = "这".codePointAt(0) ?? 0;
        const drawing: GlyphAdvances = { unitsPerEm: 2048, advances: new Map([[han, 2048]]) };
        // 8pt is drawn at 8.04pt: 1em is 67 px at 600 dpi, its layout advance 66.67.
        const natural = pointsToPixels(pt(drawnAt(8)));
        const starts = (spacing: WordSpacing) => {
            const glyphs = [0];
            const pieces = spacing.words[0];

            if (pieces === undefined || typeof pieces === "number") {
                throw new Error("a word not cut into pieces");
            }

            for (const piece of pieces) {
                for (let index = 0; index < piece.characters; index++) {
                    glyphs.push((glyphs.at(-1) ?? 0) + natural + piece.spacing);
                }
            }

            return glyphs.slice(0, -1);
        };
        const run = (text: string, cursor?: GridCursor) => starts(wordSpacing(text, 8, ARIAL, GRID, 0, NO_PAIRS, cursor, "", drawnAt(8), DEVICE, 0, 0, drawing));
        const device = devicePositions(
            Array.from({ length: 16 }, () => ({ device: 67, ideal: (2 * 600) / 18 })),
            0,
            DEVICE_RULE,
        );
        const layout = pointsToPixels(pt(8));

        for (const [index, start] of run("这".repeat(16)).entries()) {
            expect(Math.abs(start * 6.25 - (device[index] ?? 0))).toBeLessThan(0.25);
        }

        // In a box that wraps (#754), 5 a line in 340 device px, each line counts its device positions from its own
        // start and starts where the layout breaks it: wp-start's wrapped lines, 1,010 of 1,312 glyphs within 0.5 px of
        // PowerPoint's from 838 on the layout, every break PowerPoint's.
        const area: DeviceTextArea = { align: "left", left: 0, width: 340, remainder: 0 };
        const wrapped = run("这".repeat(16), { rounded: 0, laidOut: 0, area });
        const line = devicePositions(
            Array.from({ length: 5 }, () => ({ device: 67, ideal: (2 * 600) / 18 })),
            0,
            DEVICE_RULE,
        );

        for (const lineStart of [0, 5, 10]) {
            const first = wrapped[lineStart] ?? Number.NaN;

            // On the layout within 1/8 of a 600 dpi px, the letter-spacing's rounding summed over the line before.
            expect(Math.abs(first - lineStart * layout)).toBeLessThan(0.02);

            for (let at = 1; at < 5; at++) {
                expect(Math.abs(((wrapped[lineStart + at] ?? Number.NaN) - first) * 6.25 - (line[at] ?? 0))).toBeLessThan(0.25);
            }
        }

        // Without the drawing face the word keeps the layout's advances, 0.8 px short of the device steps at its end.
        expect(Math.abs((starts(wordSpacing("这".repeat(16), 8, ARIAL, GRID, 0, NO_PAIRS, undefined, "", drawnAt(8), DEVICE)).at(-1) ?? 0) - 15 * layout)).toBeLessThan(0.05);
    });

    // #754: measured against PowerPoint's PDF export of synthetic decks (lines of 5 that start in MS Gothic and go on in
    // another face, 8 to 24pt), MS Gothic's glyphs on the in-word rule step their device width rounded up to an even px:
    // 76 at 9pt (ppem 75), 84 at 10pt (83); 1,206 of 1,312 glyphs within 0.5 px of PowerPoint's, 1,010 at ppem px.
    test("rounds a fallback face's device widths up to an even px with evenFallbackWidths", () => {
        const kana = "あ".codePointAt(0) ?? 0;
        const drawing: GlyphAdvances = { unitsPerEm: 256, advances: new Map([[kana, 256]]) };
        const natural = pointsToPixels(pt(drawnAt(9)));
        const steps = (inWord: InWordAdvances) => {
            const pieces = wordSpacing("あ".repeat(4), 9, ARIAL, GRID, 0, NO_PAIRS, undefined, "", drawnAt(9), inWord, 0, 0, drawing).words[0];

            if (pieces === undefined || typeof pieces === "number") {
                throw new Error("a word not cut into pieces");
            }

            const glyphs = [0];

            for (const piece of pieces) {
                for (let index = 0; index < piece.characters; index++) {
                    glyphs.push((glyphs.at(-1) ?? 0) + natural + piece.spacing);
                }
            }

            return glyphs.slice(0, 4);
        };
        const expected = (device: number) =>
            devicePositions(
                Array.from({ length: 4 }, () => ({ device, ideal: (9 * 600) / 72 })),
                0,
                DEVICE_RULE,
            );

        for (const [inWord, device] of [
            [DEVICE, 75],
            [{ ...DEVICE, evenFallbackWidths: true }, 76],
        ] as const) {
            for (const [index, start] of steps(inWord).entries()) {
                expect(Math.abs(start * 6.25 - (expected(device)[index] ?? 0))).toBeLessThan(0.25);
            }
        }
    });

    // #869, #699: measured against PowerPoint's PDF export of synthetic decks, a bold run of Franklin Gothic Medium or
    // Segoe UI Light (no bold face) steps each glyph inside a word 1 px (600 dpi) wider than its hdmx width, its words
    // starting where the regular run's do: with that, 373 of 400 in-word positions of Franklin Gothic Medium at 8 to 24pt
    // and 371 of 402 of Segoe UI Light fall within 0.07pt of PowerPoint's, from 32 and 36 without.
    test("steps a synthetic bold word's glyphs boldDevicePx wider, its layout unchanged", () => {
        // 24 px "x" one wider is 25 px, the 3pt layout advance at 600 dpi: the word is not cut.
        const bold = wordSpacing("xxxxxxxx x", 6, X_FONT, GRID, 0, NO_PAIRS, undefined, "", 6, DEVICE, 0, 1);

        expect(bold).toEqual(wordSpacing("xxxxxxxx x", 6, X_FONT, GRID, 0, NO_PAIRS));
        expect(bold).not.toEqual(wordSpacing("xxxxxxxx x", 6, X_FONT, GRID, 0, NO_PAIRS, undefined, "", 6, DEVICE));
    });

    test("widens the in-word steps of a bold run of Franklin Gothic Medium and Segoe UI Light only, on the PowerPoint target", async () => {
        const html = async (fontFace: string, bold: boolean) => {
            const presentation = new PuppeteerGenPowerPoint(undefined, { resolveFontMetrics: null, resolveGlyphAdvances: () => found(X_FONT), glyphPositions: "device" });

            presentation.addSlide().addText("xxxxxxxx", { fontFace, fontSize: 6, margin: 0, bold });

            return (await presentation.toHtml()).html.includes("data-pieces=");
        };

        for (const fontFace of ["Franklin Gothic Medium", "Segoe UI Light"]) {
            expect([await html(fontFace, false), await html(fontFace, true)]).toEqual([true, false]);
        }

        expect(await html("Arial", true)).toBe(true);
    });

    test('writes the word\'s pieces in data-pieces on the PowerPoint target, by default or with glyphPositions: "device", and none with "layout"', async () => {
        const html = async (presentation: PuppeteerGenPowerPoint | PuppeteerGenLibreOffice) => {
            presentation.addSlide().addText("xxxxxxxx", { fontFace: "My Brand Sans", fontSize: 6, margin: 0 });

            return (await presentation.toHtml()).html;
        };
        const options = { resolveFontMetrics: null, resolveGlyphAdvances: () => found(X_FONT) };

        expect(await html(new PuppeteerGenPowerPoint(undefined, { ...options, glyphPositions: "device" }))).toMatch(/class="text-run"[^>]*><span style="letter-spacing: [-\d.]+px;" data-pieces="4:[-\d.]+ 3:[-\d.]+ 1:[-\d.]+">xxxxxxxx<\/span><\/span>/);
        expect(await html(new PuppeteerGenPowerPoint(undefined, options))).toMatch(/class="text-run"[^>]*><span style="letter-spacing: [-\d.]+px;" data-pieces="4:[-\d.]+ 3:[-\d.]+ 1:[-\d.]+">xxxxxxxx<\/span><\/span>/);
        expect(await html(new PuppeteerGenPowerPoint(undefined, { ...options, glyphPositions: "layout" }))).toMatch(/class="text-run"[^>]*>xxxxxxxx<\/span>/);
        expect(await html(new PuppeteerGenLibreOffice(undefined, options))).toMatch(/class="text-run"[^>]*>xxxxxxxx<\/span>/);
    });

    test("ends a right-aligned text box's words by where the box's right edge falls in device px (#837)", async () => {
        // The run's spans: what the word ends and pieces carry. A box a whole px (600 dpi) wider ends its words alike, one
        // half a px wider does not (its line starts on a whole px from the box's edge).
        const runs = async (w: number, align: "right" | "left") => {
            const presentation = new PuppeteerGenPowerPoint(undefined, { resolveFontMetrics: null, resolveGlyphAdvances: () => found(X_FONT), glyphPositions: "device" });

            presentation.addSlide().addText("xxxxxxxx xxxxxxxx", { fontFace: "My Brand Sans", fontSize: 6, margin: 0, wrap: false, align, x: 0, y: 0, w, h: 1 });

            return (await presentation.toHtml()).html.match(/class="text-run".*?<\/span><\/span>/g);
        };

        expect(await runs(1 + 1 / 600, "right")).toEqual(await runs(1, "right"));
        expect(await runs(1 + 0.5 / 600, "right")).not.toEqual(await runs(1, "right"));
        expect(await runs(1 + 0.5 / 600, "left")).toEqual(await runs(1, "left"));
    });

    test("ends a centred table cell's words by its column's width (#837)", async () => {
        // A column half a px (600 dpi) wider leaves the wrap floor's remainder, half of which a centred line moves by.
        const runs = async (colW: number, align: "center" | "left") => {
            const presentation = new PuppeteerGenPowerPoint(undefined, { resolveFontMetrics: null, resolveGlyphAdvances: () => found(X_FONT), glyphPositions: "device" });

            presentation.addSlide().addTable([[{ text: "xxxxxxxx xxxxxxxx", options: { align } }]], { x: 0, y: 0, colW: [colW], fontFace: "My Brand Sans", fontSize: 6, margin: 0 });

            return (await presentation.toHtml()).html.match(/class="text-run".*?<\/span><\/span>/g);
        };

        expect(await runs(1 + 0.5 / 600, "center")).not.toEqual(await runs(1, "center"));
        expect(await runs(1 + 0.5 / 600, "left")).toEqual(await runs(1, "left"));
    });

    test("keeps neighbouring glyphs in one piece while each starts within 0.25 px at 600 dpi of its device position", () => {
        // At 6pt (50 ppem) "x" steps 24 px for its 25 natural, "y" (1100 units) 26 px in hdmx for its 26.86: their
        // letter-spacings differ by 0.14 px, so a cut wherever it changes would make "xyxy" four pieces. Starts at
        // 0, 24, 50 and 74 px fit one letter-spacing to within 0.07 px; the last "y" ends at the layout's 104.17 px, which
        // does not.
        const uneven: GlyphAdvances = {
            ...X_FONT,
            advances: new Map([...X_FONT.advances, [codePoint("y"), 1100]]),
            deviceWidths: new Map([
                [
                    50,
                    new Map([
                        [codePoint("x"), 24],
                        [codePoint("y"), 26],
                    ]),
                ],
            ]),
        };
        const [pieces] = wordSpacing("xyxy", 6, uneven, GRID, 0, NO_PAIRS, undefined, "", 6, DEVICE).words;

        if (typeof pieces === "number" || pieces === undefined) {
            throw new Error(`the word is not cut: ${JSON.stringify(pieces)}`);
        }

        expect(pieces.map(piece => piece.characters)).toEqual([3, 1]);
    });
});

describe("readGlyphAdvances's hdmx device widths", () => {
    // hdmx: version 0, two records of 8 bytes (pixelSize, maxWidth, a width per glyph of 4, padded to 4 bytes).
    const hdmx = (records: number, recordSize: number, ...bytes: number[]) => ({ tag: "hdmx", bytes: new Uint8Array([0, 0, 0, records, 0, 0, 0, recordSize, ...bytes]) });

    test("keeps each width that differs from the advance scaled to its ppem and rounded, by ppem then character", () => {
        // "A" 500, "B" 600, "C" 700 units of 1000: at 10 ppem 5, 6 and 7 px rounded, at 20 ppem 10, 12 and 14.
        const font = readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_4, advances: [0, 500, 600, 700], glyphs: 4, extra: [hdmx(2, 8, 10, 7, 0, 5, 7, 7, 0, 0, 20, 15, 0, 10, 12, 15, 0, 0)] }));

        expect(font.deviceWidths).toEqual(
            new Map([
                [10, new Map([[codePoint("B"), 7]])],
                [20, new Map([[codePoint("C"), 15]])],
            ]),
        );
        expect(readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_4, advances: [0, 500, 600, 700], glyphs: 4, extra: [hdmx(1, 8, 10, 7, 0, 5, 6, 7, 0, 0)] }))).not.toHaveProperty("deviceWidths");
    });

    test("throws FontFileError on records too short for the glyphs or past the table", () => {
        expect(() => readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_4, advances: [0, 500, 600, 700], glyphs: 4, extra: [hdmx(1, 4, 10, 7, 0, 5)] }))).toThrow(FontFileError);
        expect(() => readGlyphAdvances(sfnt({ cmap: CMAP_FORMAT_4, advances: [0, 500, 600, 700], glyphs: 4, extra: [hdmx(2, 8, 10, 7, 0, 5, 6, 7, 0, 0)] }))).toThrow(FontFileError);
    });
});
