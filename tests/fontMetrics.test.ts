import { describe, expect, test } from "vitest";
import type PptxGenJS from "pptxgenjs";
import { existsSync, readFileSync } from "node:fs";
import { FontFileError, PdfLapas, PdfLapasLibreOffice, PdfLapasPowerPoint, readFontWinMetrics } from "../packages/pptxgenjs/src/index";
import { FONT_WIN_METRICS, type FontMetricsLookup, type FontMetricsResult, type FontWinMetrics } from "../packages/pptxgenjs/src/defaults";
import { normalizeText } from "./normalizers";
import { fontMetricsLookup } from "../packages/pptxgenjs/src/fontMetrics";
import { resolveInstalledFontMetrics, resolveInstalledGlyphAdvances } from "../packages/pptxgenjs/src/node";
import { spawnSync } from "node:child_process";

// The `warn` of a lookup whose resolvers never report an unreadable font file.
const NO_WARNINGS = (): void => {};
/**
 * A first line's baseline where the renderers draw it on the PowerPoint target's 1/600 in grid (data-baseline-grid,
 * 0.16px), a half step to the lower one (#826): its model and HTML baselines are unrounded.
 */
const onGrid = (value: number | undefined) => Math.round(Math.round((value ?? Number.NaN) / 0.16 + 1e-3) * 0.16 * 1e6) / 1e6;

/**
 * A minimal sfnt: a head table with unitsPerEm and an OS/2 table with usWinAscent and usWinDescent (`os2Length` bytes),
 * `kern` as its kern table when given, an empty GPOS table with `gpos`, an empty CFF table with `cff`, and `version` as
 * its sfnt version (TrueType's 0x00010000, or OpenType CFF's OTTO).
 */
function sfnt({
    unitsPerEm = 1000,
    winAscent = 950,
    winDescent = 250,
    os2Length = 78,
    base = 0,
    kern = undefined as Uint8Array | undefined,
    gpos = false,
    cff = false,
    version = 0x00010000,
    hhea = undefined as readonly [number, number] | undefined,
    typo = undefined as readonly [number, number] | undefined,
    vhea = undefined as readonly [number, number] | undefined,
} = {}): Uint8Array {
    const tables = [
        { tag: "OS/2", length: os2Length },
        { tag: "head", length: 54 },
        ...(kern ? [{ tag: "kern", length: kern.length }] : []),
        ...(gpos ? [{ tag: "GPOS", length: 10 }] : []),
        ...(cff ? [{ tag: "CFF ", length: 4 }] : []),
        ...(hhea ? [{ tag: "hhea", length: 36 }] : []),
        ...(vhea ? [{ tag: "vhea", length: 36 }] : []),
    ];
    const directory = 12 + 16 * tables.length;
    let tableBytes = 0;

    for (const table of tables) {
        tableBytes += table.length;
    }

    const bytes = new Uint8Array(directory + tableBytes);
    const view = new DataView(bytes.buffer);

    view.setUint32(0, version);
    view.setUint16(4, tables.length);
    let offset = directory;

    for (const [index, table] of tables.entries()) {
        const record = 12 + 16 * index;

        bytes.set(
            [...table.tag].map(char => char.charCodeAt(0)),
            record,
        );
        view.setUint32(record + 8, base + offset);
        view.setUint32(record + 12, table.length);
        if (table.tag === "head") {
            view.setUint16(offset + 18, unitsPerEm);
        } else if (table.tag === "kern" && kern) {
            bytes.set(kern, offset);
        } else if (table.tag === "OS/2" && os2Length >= 78) {
            view.setUint16(offset + 74, winAscent);
            view.setUint16(offset + 76, winDescent);

            // fsSelection USE_TYPO_METRICS, sTypoAscender, sTypoDescender.
            if (typo) {
                view.setUint16(offset + 62, 1 << 7);
                view.setInt16(offset + 68, typo[0]);
                view.setInt16(offset + 70, typo[1]);
            }
        } else if (table.tag === "hhea" && hhea) {
            view.setInt16(offset + 4, hhea[0]);
            view.setInt16(offset + 6, hhea[1]);
        } else if (table.tag === "vhea" && vhea) {
            view.setInt16(offset + 4, vhea[0]);
            view.setInt16(offset + 6, vhea[1]);
        }

        offset += table.length;
    }

    return bytes;
}

/** A TrueType collection holding `faces`, each built for the offset it is given. */
function ttc(...faces: ((base: number) => Uint8Array)[]): Uint8Array {
    const header = 12 + 4 * faces.length;
    const fonts: Uint8Array[] = [];
    let offset = header;

    for (const face of faces) {
        const font = face(offset);

        fonts.push(font);
        offset += font.length;
    }

    const bytes = new Uint8Array(offset);
    const view = new DataView(bytes.buffer);

    view.setUint32(0, 0x74746366); // ttcf
    view.setUint32(4, 0x00010000);
    view.setUint32(8, faces.length);
    offset = header;
    for (const [index, font] of fonts.entries()) {
        view.setUint32(12 + 4 * index, offset);
        bytes.set(font, offset);
        offset += font.length;
    }

    return bytes;
}

/** The file fontconfig matches `family` to, when it exists. */
function installedFont(family: string): { kind: "installed"; file: string } | { kind: "missing" } {
    try {
        const file = spawnSync("fc-match", ["-f", "%{file}", family]).stdout.toString();

        return file && existsSync(file) ? { kind: "installed", file } : { kind: "missing" };
    } catch {
        return { kind: "missing" };
    }
}

/** Big-endian 16-bit words, the units a kern table is made of. */
function words(...values: number[]): Uint8Array {
    const bytes = new Uint8Array(2 * values.length);
    const view = new DataView(bytes.buffer);

    for (const [index, value] of values.entries()) {
        view.setUint16(2 * index, value);
    }

    return bytes;
}
/** A version 0 kern subtable: version, `length` bytes, `coverage`, then format 0's nPairs, search fields and pairs. */
const subtable = (coverage: number, pairs: number, length = 14 + 6 * pairs) => [0, length, coverage, pairs, 0, 0, 0, ...Array<number>(3 * pairs).fill(0)];
/** A Microsoft-format (version 0) kern table holding `subtables`. */
const kernV0 = (...subtables: number[][]) => words(0, subtables.length, ...subtables.flat());
const HORIZONTAL_FORMAT_0 = 0x0001;
const OTTO = 0x4f54544f;
/** An Apple-format (version 1.0) kern table: 32-bit version 0x00010000, nTables 1, then a horizontal format 0 subtable. */
const KERN_APPLE = words(1, 0, 0, 1, 0, 20, 0x0001, 2, 0, 0, 0);

const BRAND = { unitsPerEm: 1000, winAscent: 950, winDescent: 250 };

describe("fontMetrics option", () => {
    test("rejects invalid metrics with an error naming the face, the field and the fix", () => {
        const cases: [unknown, string][] = [
            [{ "My Brand Sans": { ...BRAND, unitsPerEm: 0 } }, '`fontMetrics["My Brand Sans"].unitsPerEm` must be a positive integer (head.unitsPerEm)'],
            [{ "My Brand Sans": { ...BRAND, winAscent: -1 } }, '`fontMetrics["My Brand Sans"].winAscent` must be a non-negative integer (OS/2 usWinAscent)'],
            [{ "My Brand Sans": { ...BRAND, winDescent: 250.5 } }, '`fontMetrics["My Brand Sans"].winDescent` must be a non-negative integer (OS/2 usWinDescent)'],
            [{ "My Brand Sans": { unitsPerEm: 1000, winAscent: 950 } }, '`fontMetrics["My Brand Sans"].winDescent` must be a non-negative integer'],
            [{ "My Brand Sans": { ...BRAND, winAscent: 0, winDescent: 0 } }, '`fontMetrics["My Brand Sans"]` winAscent + winDescent must be greater than 0'],
            [{ "My Brand Sans": { ...BRAND, pairKerning: "yes" } }, '`fontMetrics["My Brand Sans"].pairKerning` must be a boolean (whether PowerPoint pair-kerns the font)'],
            [{ "My Brand Sans": { ...BRAND, ascent: 900 } }, '`fontMetrics["My Brand Sans"]`'],
            [{ "My Brand Sans": { ...BRAND, underline: -45 } }, '`fontMetrics["My Brand Sans"].underline` must be { position, thickness } in font units'],
            [{ "My Brand Sans": { ...BRAND, underline: { position: Number.NaN, thickness: 72 } } }, '`fontMetrics["My Brand Sans"].underline.position` must be a finite number'],
            [{ "My Brand Sans": { ...BRAND, underline: { position: Number.POSITIVE_INFINITY, thickness: 72 } } }, '`fontMetrics["My Brand Sans"].underline.position` must be a finite number'],
            [{ "My Brand Sans": { ...BRAND, underline: { position: -45 } } }, '`fontMetrics["My Brand Sans"].underline.thickness` must be a positive number (font units)'],
            [{ "My Brand Sans": { ...BRAND, underline: { position: -45, thickness: 0 } } }, '`fontMetrics["My Brand Sans"].underline.thickness` must be a positive number (font units)'],
            [{ "My Brand Sans": { ...BRAND, underline: { position: -45, thickness: Number.POSITIVE_INFINITY } } }, '`fontMetrics["My Brand Sans"].underline.thickness` must be a positive number'],
            [{ "My Brand Sans": { ...BRAND, underline: { position: -45, thickness: 72, offset: 1 } } }, '`fontMetrics["My Brand Sans"].underline`'],
            ["My Brand Sans", "`fontMetrics` must be an object keyed by font face name"],
        ];

        for (const [fontMetrics, message] of cases) {
            // `as`: the option arrives unchecked from JavaScript callers.
            const create = () => new PdfLapas(undefined, { fontMetrics: fontMetrics as Record<string, typeof BRAND> });

            expect(create).toThrow(TypeError);
            expect(create).toThrow(message);
            expect(create).toThrow("readFontWinMetrics(fontBytes)");
        }

        expect(() => new PdfLapasPowerPoint(undefined, { fontMetrics: { "My Brand Sans": BRAND, "MY BRAND SANS": BRAND } })).toThrow('lists "My Brand Sans" and "MY BRAND SANS", the same face');
    });

    test("an entry's underline replaces the face's post band on the PowerPoint target only, in em in the model and the HTML (#391)", async () => {
        const underline = { position: -45, thickness: 72 };
        const lookup = fontMetricsLookup({ "My Brand Sans": { ...BRAND, underline }, "My Brand Serif": BRAND }, null, undefined, NO_WARNINGS);
        const decoration = (fontFace: string, target: "powerpoint" | "libreoffice" = "powerpoint", options: PptxGenJS.TextPropsOptions = { underline: { style: "sng" } }) =>
            normalizeText("Line", { fontFace, fontSize: 18, ...options }, target, lookup).paragraphs[0]?.runs[0]?.decoration;

        // PowerPoint rounds T to its 1/600 in grid (#794): 0.072em at 18pt is 1.296pt, drawn 1.32 (11 steps).
        const step = 72 / 600;

        expect(decoration("My Brand Sans")?.underlineShape).toEqual({ band: { position: -0.045, thickness: (11 * step) / 18 }, pieces: [{ kind: "line", top: 0, height: 1 }] });
        expect(decoration("My Brand Sans")?.underlineLineBand).toBe(true);
        // Without one, the post band, which only the renderer reads here (no glyph advances lookup); not underlined, no
        // shape; on the LibreOffice target, the band from the face's descent (250 / 1000: d/4 tall, centred d/2 below).
        expect(decoration("My Brand Serif")?.underlineShape?.band).toBeUndefined();
        expect(decoration("My Brand Sans", "powerpoint", {})?.underlineShape).toBeUndefined();
        expect(decoration("My Brand Sans", "libreoffice")?.underlineShape?.band).toEqual({ position: 0.03125 - 0.125, thickness: 0.0625 });
        // The heavy band derives from the same band.
        expect(decoration("My Brand Sans", "powerpoint", { underline: { style: "heavy" } })?.underlineShape).toEqual({ band: { position: -0.045, thickness: (11 * step) / 18 }, pieces: [{ kind: "line", top: -1, height: 1.5 }] });

        const html = async (presentation: PdfLapas) => {
            presentation.addSlide().addText(
                [
                    { text: "Band ", options: { fontFace: "My Brand Sans", underline: { style: "sng" } } },
                    { text: "Post", options: { fontFace: "My Brand Serif", underline: { style: "sng" } } },
                ],
                { x: 1, y: 1, w: 4, h: 1, fontSize: 18 },
            );

            return (await presentation.toHtml()).html;
        };

        const fontMetrics = { "My Brand Sans": { ...BRAND, underline }, "My Brand Serif": BRAND };
        const powerPoint = await html(new PdfLapasPowerPoint(undefined, { fontMetrics }));

        // CSS's offset is the band's top below the baseline: post's position negated.
        expect([...powerPoint.matchAll(/class="text-run"[^>]*style="[^"]*?(text-decoration-thickness: [^;]*;(?: text-underline-[a-z]*: [^;]*;)?)/g)].map(match => match[1])).toEqual([
            "text-decoration-thickness: 0.073333em; text-underline-offset: 0.045em;",
            "text-decoration-thickness: from-font; text-underline-position: from-font;",
        ]);
        expect(await html(new PdfLapasPowerPoint(undefined, { fontMetrics }))).toBe(powerPoint);
        // The LibreOffice target reads the descent, not the entry's underline.
        expect(await html(new PdfLapasLibreOffice(undefined, { fontMetrics }))).toBe(await html(new PdfLapasLibreOffice(undefined, { fontMetrics: { "My Brand Sans": BRAND, "My Brand Serif": BRAND } })));
    });

    test("looks the caller's faces up over FONT_WIN_METRICS, case-insensitively, frozen", () => {
        const lookup = fontMetricsLookup({ "My Brand Sans": BRAND, ARIAL: { unitsPerEm: 1000, winAscent: 800, winDescent: 200 } }, null, undefined, NO_WARNINGS);

        expect(lookup("my brand sans")).toEqual({ kind: "metrics", metrics: BRAND });
        expect(lookup("Arial")).toEqual({ kind: "metrics", metrics: { unitsPerEm: 1000, winAscent: 800, winDescent: 200 } });
        expect(lookup("Calibri")).toEqual({ kind: "metrics", metrics: FONT_WIN_METRICS.calibri! });
        const brand = lookup("My Brand Sans");

        expect(brand.kind === "metrics" && Object.isFrozen(brand.metrics)).toBe(true);
        expect(lookup("constructor")).toEqual({ kind: "unknown" });
        expect(fontMetricsLookup(undefined, undefined, undefined, NO_WARNINGS)("ARIAL")).toEqual({ kind: "metrics", metrics: FONT_WIN_METRICS.arial! });
    });

    // 18pt = 24px on a 28.8px line: the baseline is the line's winAscent share, on the PowerPoint target's 1/600 in grid.
    test("the PowerPoint target places a single-spaced baseline from the caller's metrics; LibreOffice ignores them", () => {
        const baseline = (fontFace: string, target: "libreoffice" | "powerpoint", fontMetrics?: FontMetricsLookup) => {
            const lineBox = normalizeText("Line", { fontFace, fontSize: 18 }, target, fontMetrics).paragraphs[0]?.lineBox;

            return lineBox?.baselineGrid === undefined ? lineBox?.baseline : onGrid(lineBox.baseline);
        };
        const table = fontMetricsLookup({ "My Brand Sans": BRAND, Arial: { unitsPerEm: 1000, winAscent: 800, winDescent: 200 } }, null, undefined, NO_WARNINGS);

        // An unlisted face: 1em without the option, 28.8 x 950/1200 = 22.8 (22.88 on the grid, 142.5 steps) with it.
        expect(baseline("My Brand Sans", "powerpoint")).toBeCloseTo(24, 6);
        expect(baseline("my brand sans", "powerpoint", table)).toBeCloseTo(22.88, 6);
        // A built-in face overridden: 28.8 x 1854/2288 = 23.337 (23.36) before, 28.8 x 800/1000 = 23.04 after.
        expect(baseline("Arial", "powerpoint")).toBeCloseTo(23.36, 6);
        expect(baseline("Arial", "powerpoint", table)).toBeCloseTo(23.04, 6);
        for (const face of ["My Brand Sans", "Arial"]) {
            expect(baseline(face, "libreoffice", table)).toBeCloseTo(24, 6);
        }

        // A face matching an Object.prototype member is not listed.
        expect(baseline("constructor", "powerpoint", table)).toBeCloseTo(24, 6);
    });

    test("toHtml() writes data-line-baseline from the caller's metrics only for the PowerPoint target, the same on every call", async () => {
        const html = async (presentation: PdfLapas) => {
            const slide = presentation.addSlide();

            slide.addText("Line", { x: 1, y: 1, w: 3, h: 2, fontFace: "My Brand Sans", fontSize: 18 });
            slide.addTable([[{ text: "Cell" }]], { x: 1, y: 3, w: 3, fontFace: "My Brand Sans", fontSize: 18 });

            return (await presentation.toHtml()).html;
        };
        const baselines = (document: string) => [...document.matchAll(/class="text-paragraph" data-line-baseline="([^"]*)"/g)].map(match => Number(match[1]));
        const fontMetrics = { "My Brand Sans": BRAND };
        const powerPoint = await html(new PdfLapasPowerPoint(undefined, { fontMetrics }));

        // 22.8px, 22.88 on the 1/600 in grid.
        expect(baselines(powerPoint).map(onGrid)).toEqual([22.88, 22.88]);
        expect(await html(new PdfLapasPowerPoint(undefined, { fontMetrics }))).toBe(powerPoint);
        expect(baselines(await html(new PdfLapasPowerPoint(undefined, { resolveFontMetrics: null })))).toEqual([expect.closeTo(24, 6), expect.closeTo(24, 6)]);
        const libreOffice = await html(new PdfLapasLibreOffice(undefined, { fontMetrics }));

        expect(baselines(libreOffice)).toEqual([expect.closeTo(24, 6), expect.closeTo(24, 6)]);
        expect(libreOffice).toBe(await html(new PdfLapasLibreOffice()));
    });
});

describe("readFontWinMetrics", () => {
    const liberationSans = installedFont("Liberation Sans");

    test.skipIf(liberationSans.kind === "missing" || !liberationSans.file.endsWith("LiberationSans-Regular.ttf"))("reads Liberation Sans, Arial's metric-compatible face, as FONT_WIN_METRICS.arial", () => {
        const metrics = readFontWinMetrics(readFileSync(liberationSans.kind === "installed" ? liberationSans.file : ""));

        expect(metrics).toEqual({ unitsPerEm: 2048, winAscent: 1854, winDescent: 434, pairKerning: true });
        expect(metrics).toEqual(FONT_WIN_METRICS.arial!);
        expect(() => new PdfLapasPowerPoint(undefined, { fontMetrics: { "My Brand Sans": metrics } })).not.toThrow();
    });

    test("reads a TrueType font, a subarray of a larger buffer and a collection's first face", () => {
        const unkerned = { ...BRAND, pairKerning: false };

        expect(readFontWinMetrics(sfnt())).toEqual(unkerned);
        const padded = new Uint8Array(8 + sfnt().length);

        padded.set(sfnt(), 8);
        expect(readFontWinMetrics(padded.subarray(8))).toEqual(unkerned);
        expect(readFontWinMetrics(ttc(base => sfnt({ base })))).toEqual(unkerned);
    });

    // #712: a browser advances an upright glyph by these, which the PowerPoint target stacks its cells over.
    test("reads the line ascent and descent from hhea, or OS/2 typo with USE_TYPO_METRICS, where they differ from win", () => {
        expect(readFontWinMetrics(sfnt({ hhea: [950, -250] })).line).toBeUndefined();
        expect(readFontWinMetrics(sfnt({ hhea: [750, -250] })).line).toEqual({ ascent: 750, descent: 250 });
        expect(readFontWinMetrics(sfnt({ hhea: [750, -250], typo: [800, -200] })).line).toEqual({ ascent: 800, descent: 200 });
        // Calibri's: hhea 1536 and -512 under win 1950 and 550.
        expect(FONT_WIN_METRICS.calibri?.line).toEqual({ ascent: 1536, descent: 512 });
    });

    // #756: Chromium steps an upright glyph of a face with vertical metrics by its vmtx advance, the vhea pair's sum
    // (1000 here, where hhea gives 1300); fonts write the descender with either sign.
    test("reads the line ascent and descent from vhea when the face has vertical metrics", () => {
        expect(readFontWinMetrics(sfnt({ hhea: [1050, -250], vhea: [880, 120] })).line).toEqual({ ascent: 880, descent: 120 });
        expect(readFontWinMetrics(sfnt({ hhea: [1050, -250], typo: [800, -200], vhea: [880, -120] })).line).toEqual({ ascent: 880, descent: 120 });
    });

    // #942: a turned run in a face with vertical metrics is centred from its hhea pair, kept where it is the win pair
    // too (Malgun Gothic's) but not the vhea one.
    test("keeps a vertical face's hhea pair where it differs from its win or its vhea pair", () => {
        expect(readFontWinMetrics(sfnt({ hhea: [950, -250], vhea: [500, 500] })).horizontalLine).toEqual({ ascent: 950, descent: 250 });
        expect(readFontWinMetrics(sfnt({ hhea: [900, -250], vhea: [880, 120] })).horizontalLine).toEqual({ ascent: 900, descent: 250 });
        expect(readFontWinMetrics(sfnt({ hhea: [950, -250], vhea: [950, 250] })).horizontalLine).toBeUndefined();
        expect(readFontWinMetrics(sfnt({ hhea: [900, -250] })).horizontalLine).toBeUndefined();
    });

    test("reports pair kerning only for a version 0 kern table with a horizontal format 0 subtable holding pairs", () => {
        const pairKerning = (kern?: Uint8Array) => readFontWinMetrics(sfnt({ kern })).pairKerning;

        expect(pairKerning()).toBe(false);
        expect(pairKerning(kernV0(subtable(HORIZONTAL_FORMAT_0, 2)))).toBe(true);
        // Found after subtables that do not count: no pairs, not horizontal, format 2.
        expect(pairKerning(kernV0(subtable(HORIZONTAL_FORMAT_0, 0), subtable(0x0000, 1), subtable(0x0201, 1), subtable(HORIZONTAL_FORMAT_0, 1)))).toBe(true);
        expect(pairKerning(kernV0(subtable(HORIZONTAL_FORMAT_0, 0), subtable(0x0000, 3)))).toBe(false);
        expect(pairKerning(kernV0())).toBe(false);
        // Apple's format: a 32-bit version 1.0 and nTables, then a subtable that would read as horizontal format 0.
        expect(pairKerning(KERN_APPLE)).toBe(false);
        expect(readFontWinMetrics(ttc(base => sfnt({ base, kern: kernV0(subtable(HORIZONTAL_FORMAT_0, 1)) }))).pairKerning).toBe(true);
    });

    test("without a kern table, reports pair kerning only for a CFF face with GPOS: PowerPoint kerns only those from GPOS", () => {
        expect(readFontWinMetrics(sfnt({ version: OTTO, cff: true, gpos: true })).pairKerning).toBe(true);
        expect(readFontWinMetrics(sfnt({ gpos: true })).pairKerning).toBe(false);
        expect(readFontWinMetrics(sfnt({ version: OTTO, cff: true })).pairKerning).toBe(false);
        expect(readFontWinMetrics(sfnt())).toEqual({ ...BRAND, pairKerning: false });
    });

    test("a kern table decides alone: an Apple-format one gives false and a version 0 one true, GPOS or not", () => {
        expect(readFontWinMetrics(sfnt({ kern: KERN_APPLE, gpos: true })).pairKerning).toBe(false);
        expect(readFontWinMetrics(sfnt({ version: OTTO, cff: true, kern: KERN_APPLE, gpos: true })).pairKerning).toBe(false);
        expect(readFontWinMetrics(sfnt({ kern: kernV0(subtable(HORIZONTAL_FORMAT_0, 0)), gpos: true })).pairKerning).toBe(false);
        expect(readFontWinMetrics(sfnt({ kern: kernV0(subtable(HORIZONTAL_FORMAT_0, 1)), gpos: true })).pairKerning).toBe(true);
    });

    test("throws FontFileError on a malformed version 0 kern table", () => {
        const cases: [Uint8Array, string][] = [
            [words(0), "the kern table is 2 bytes, too short for nTables"],
            [words(0, 1, 0, 14), "the kern table is 8 bytes, too short for subtable 0 coverage"],
            [words(0, 1, 0, 14, HORIZONTAL_FORMAT_0), "the kern table is 10 bytes, too short for subtable 0 nPairs"],
            [kernV0(subtable(0x0000, 1, 0), subtable(HORIZONTAL_FORMAT_0, 1)), "kern subtable 0 is 0 bytes long, shorter than its header"],
            [kernV0(subtable(0x0000, 1, 400), subtable(HORIZONTAL_FORMAT_0, 1)), "too short for subtable 1 coverage"],
        ];

        for (const [kern, message] of cases) {
            expect(() => readFontWinMetrics(sfnt({ kern }))).toThrow(FontFileError);
            expect(() => readFontWinMetrics(sfnt({ kern }))).toThrow(message);
        }
    });

    test("reads a collection's face at faceIndex, and rejects a face it does not have", () => {
        const collection = ttc(
            base => sfnt({ base }),
            base => sfnt({ base, unitsPerEm: 2048, winAscent: 1900, winDescent: 500 }),
        );

        expect(readFontWinMetrics(collection, 0)).toEqual({ ...BRAND, pairKerning: false });
        expect(readFontWinMetrics(collection, 1)).toEqual({ unitsPerEm: 2048, winAscent: 1900, winDescent: 500, pairKerning: false });
        expect(() => readFontWinMetrics(collection, 2)).toThrow("the collection has 2 faces, so no face 2");
        expect(() => readFontWinMetrics(sfnt(), 1)).toThrow("a single font has only face 0, not face 1");
        expect(() => readFontWinMetrics(sfnt(), -1)).toThrow(FontFileError);
    });

    test("throws FontFileError on bytes it cannot read", () => {
        const truncated = sfnt().subarray(0, 60);
        const cases: [Uint8Array, string][] = [
            [new Uint8Array(), "the sfnt version at byte 0 is past the end of the 0-byte file"],
            [new TextEncoder().encode("wOFF0000000000000000"), "not a TrueType or OpenType font (WOFF and WOFF2 must be decompressed first)"],
            [truncated, "past the end of the 60-byte file; the font is truncated"],
            [sfnt({ os2Length: 70 }), "the OS/2 table is 70 bytes, too short for usWinAscent"],
            [sfnt({ unitsPerEm: 0 }), "head.unitsPerEm is 0"],
            [sfnt({ winAscent: 0, winDescent: 0 }), "OS/2 usWinAscent and usWinDescent are both 0"],
            [ttc(() => new Uint8Array(4)).subarray(0, 12), "the collection's font 0 offset at byte 12 is past the end"],
        ];

        for (const [bytes, message] of cases) {
            expect(() => readFontWinMetrics(bytes)).toThrow(FontFileError);
            expect(() => readFontWinMetrics(bytes)).toThrow(message);
        }

        const noOs2 = sfnt();

        noOs2.set([0x78, 0x78, 0x78, 0x78], 12); // rename the OS/2 record
        expect(() => readFontWinMetrics(noOs2)).toThrow("the font has no OS/2 table");
        // `as`: JavaScript callers may pass anything.
        expect(() => readFontWinMetrics("font" as unknown as Uint8Array)).toThrow("expected the font file's bytes as a Uint8Array");
    });
});

describe("resolveFontMetrics option", () => {
    const INSTALLED = { unitsPerEm: 2000, winAscent: 1500, winDescent: 500 };
    const baselines = async (presentation: PdfLapas, faces: string[]) => {
        const slide = presentation.addSlide();

        for (const [index, fontFace] of faces.entries()) {
            slide.addText("Line", { x: 1, y: 0.5 + index, w: 3, h: 1, fontFace, fontSize: 18 });
        }

        const { html } = await presentation.toHtml();

        return [...html.matchAll(/class="text-paragraph" data-line-baseline="([^"]*)"/g)].map(match => Number(match[1]));
    };

    // 18pt = 24px on a 28.8px line: caller 22.8 (950/1200), resolver 21.6 (1500/2000), Calibri 22.464 (1950/2500), else 24;
    // on the 1/600 in baseline grid 22.88, 21.6, 22.4 and 24.
    test("the caller's fontMetrics come before the resolver, the resolver before FONT_WIN_METRICS, which comes before 1em", async () => {
        const resolveFontMetrics = (face: string): FontMetricsResult => (["My Brand Sans", "My Brand Serif", "Arial"].includes(face) ? { kind: "metrics", metrics: INSTALLED } : { kind: "unknown" });
        const presentation = new PdfLapasPowerPoint(undefined, { fontMetrics: { "My Brand Sans": BRAND }, resolveFontMetrics });

        expect((await baselines(presentation, ["My Brand Sans", "My Brand Serif", "Arial", "Calibri", "No Such Font 123"])).map(onGrid)).toEqual([22.88, 21.6, 21.6, 22.4, 24]);
    });

    test("is called once per face per presentation, only for faces fontMetrics does not list, and never for the LibreOffice target", async () => {
        const calls: string[] = [];
        const resolveFontMetrics = (face: string) => (calls.push(face), { kind: "metrics", metrics: INSTALLED } as const);

        await baselines(new PdfLapasPowerPoint(undefined, { fontMetrics: { "My Brand Sans": BRAND }, resolveFontMetrics }), ["My Brand Serif", "my brand serif", "My Brand Sans", "My Brand Serif"]);
        // The paragraph mark is set in the theme font, Calibri, which is looked up as well.
        expect(calls).toEqual(["My Brand Serif", "Calibri"]);
        calls.length = 0;
        expect(await baselines(new PdfLapasLibreOffice(undefined, { resolveFontMetrics }), ["My Brand Serif"])).toEqual([expect.closeTo(24, 6)]);
        expect(await baselines(new PdfLapas(undefined, { resolveFontMetrics }), ["My Brand Serif"])).toEqual([expect.closeTo(24, 6)]);
        expect(calls).toEqual([]);
    });

    test("null turns the lookup off; the result is checked and an invalid one throws naming the face", async () => {
        expect((await baselines(new PdfLapasPowerPoint(undefined, { resolveFontMetrics: null }), ["Arial", "My Brand Sans"])).map(onGrid)).toEqual([23.36, 24]);
        const broken = () => ({ kind: "metrics", metrics: { unitsPerEm: 0, winAscent: 1, winDescent: 1 } }) as const;

        await expect(baselines(new PdfLapasPowerPoint(undefined, { resolveFontMetrics: broken }), ["My Brand Sans"])).rejects.toThrow('`resolveFontMetrics` returned invalid metrics for "My Brand Sans": unitsPerEm must be a positive integer');
        // A resolver written for the result before #425 (bare metrics, or undefined) is named, with the shape to return.
        const bare = () => INSTALLED as unknown as FontMetricsResult;

        await expect(baselines(new PdfLapasPowerPoint(undefined, { resolveFontMetrics: bare }), ["My Brand Sans"])).rejects.toThrow(
            '`resolveFontMetrics` returned invalid metrics for "My Brand Sans": must be { kind: "metrics", metrics } or { kind: "unknown" }. Return { kind: "unknown" } for a face it cannot find, or { kind: "metrics", metrics: readFontWinMetrics(fontBytes) }.',
        );
        // `as`: the option arrives unchecked from JavaScript callers.
        expect(() => new PdfLapasPowerPoint(undefined, { resolveFontMetrics: "fc-match" as unknown as null })).toThrow("`resolveFontMetrics` must be a function, or null to turn the lookup off");
    });

    // #456: the default resolvers used to report a font file they could not parse only with console.warn.
    test("an unreadable font file lays the face out as unknown and is listed once in warnings(), naming the face, not the file", async () => {
        const unreadable = { kind: "unreadable", face: "My Brand Sans", path: "/fonts/MyBrandSans.woff", reason: "WOFF is not read" } as const;
        const calls: string[] = [];
        const resolveFontMetrics = (face: string) => (calls.push(face), face === "My Brand Sans" ? unreadable : ({ kind: "unknown" } as const));
        const resolveGlyphAdvances = (face: string) => (face === "My Brand Sans" ? unreadable : ({ kind: "unknown" } as const));
        const presentation = new PdfLapasPowerPoint(undefined, { resolveFontMetrics, resolveGlyphAdvances });

        expect(presentation.warnings()).toEqual([]);
        // The same baseline as a face the resolver does not know.
        expect(await baselines(presentation, ["My Brand Sans", "My Brand Sans", "No Such Font 123"])).toEqual([24, 24, 24]);
        await presentation.toHtml();
        expect(calls.filter(face => face === "My Brand Sans")).toHaveLength(1);
        expect(presentation.warnings()).toEqual([
            'cannot read the metrics of "My Brand Sans" (WOFF is not read); the PowerPoint target uses FONT_WIN_METRICS or the font-independent baseline for it.',
            'cannot read the advances of "My Brand Sans" (WOFF is not read); the PowerPoint target keeps its natural advances.',
        ]);
        // Each presentation has its own list.
        expect(new PdfLapasPowerPoint(undefined, { resolveFontMetrics }).warnings()).toEqual([]);
    });

    test("an unreadable result is checked like the others", async () => {
        const incomplete = () => ({ kind: "unreadable", face: "My Brand Sans" }) as unknown as FontMetricsResult;

        await expect(baselines(new PdfLapasPowerPoint(undefined, { resolveFontMetrics: incomplete }), ["My Brand Sans"])).rejects.toThrow('`resolveFontMetrics` returned invalid metrics for "My Brand Sans"');
    });
});

describe("resolveInstalledFontMetrics (the Node entry's default)", () => {
    const liberationSans = installedFont("Liberation Sans");

    test.skipIf(liberationSans.kind === "missing" || !liberationSans.file.endsWith("LiberationSans-Regular.ttf"))("reads the installed Liberation Sans through fontconfig, case-insensitively", () => {
        // Liberation Sans carries a version 0 kern table, as Arial does.
        expect(resolveInstalledFontMetrics("Liberation Sans")).toEqual({ kind: "metrics", metrics: { unitsPerEm: 2048, winAscent: 1854, winDescent: 434, pairKerning: true } });
        expect(resolveInstalledFontMetrics("LIBERATION SANS")).toEqual({ kind: "metrics", metrics: { unitsPerEm: 2048, winAscent: 1854, winDescent: 434, pairKerning: true } });
    });

    const liberationMono = installedFont("Liberation Mono");

    test.skipIf(liberationMono.kind === "missing" || !liberationMono.file.endsWith("LiberationMono-Regular.ttf"))("reports a font with a GPOS table and no kern table as not pair-kerned", () => {
        expect(resolveInstalledFontMetrics("Liberation Mono")).toMatchObject({ kind: "metrics", metrics: { pairKerning: false } });
    });

    test("does not take the substitute fontconfig answers with for a face that is not installed", () => {
        expect(resolveInstalledFontMetrics("No Such Font 123")).toEqual({ kind: "unknown" });
        // fontconfig pattern syntax in a name stays part of the name.
        expect(resolveInstalledFontMetrics("Liberation Sans:weight=200")).toEqual({ kind: "unknown" });
        expect(resolveInstalledFontMetrics("Liberation Sans-12")).toEqual({ kind: "unknown" });
    });

    // #1023: every prefix of the face's words was joined and looked up, 0.5 s per lookup at 10k words.
    test("looks up a face of 50,000 words in linear time", () => {
        const face = "x ".repeat(50_000).trim();

        // The first lookup reads the installed families.
        resolveInstalledFontMetrics("Warm Up The Family List");
        const start = performance.now();

        expect(resolveInstalledFontMetrics(face)).toEqual({ kind: "unknown" });
        expect(resolveInstalledGlyphAdvances(face, false, false)).toEqual({ kind: "unknown" });
        expect(performance.now() - start).toBeLessThan(500);
    });

    // Each lookup used to spawn fc-match synchronously: 300 made-up names blocked the event loop for about 7 s.
    test("answers a face that is not installed from the installed families, without spawning fc-match", () => {
        resolveInstalledFontMetrics("Warm Up The Family List");
        const start = performance.now();

        for (let index = 0; index < 300; index++) {
            expect(resolveInstalledFontMetrics(`Made Up Face ${index}`)).toEqual({ kind: "unknown" });
            expect(resolveInstalledGlyphAdvances(`Made Up Face ${index}`, true, false)).toEqual({ kind: "unknown" });
        }

        expect(performance.now() - start).toBeLessThan(100);
    });
});

describe("pair kerning on the PowerPoint target", () => {
    const UNKERNED = { ...BRAND, pairKerning: false };
    const run = (fontSize: number, target: "libreoffice" | "powerpoint", metrics: FontWinMetrics | undefined) =>
        normalizeText("AV", { fontFace: "My Brand Sans", fontSize }, target, () => (metrics === undefined ? { kind: "unknown" } : { kind: "metrics", metrics })).paragraphs[0]?.runs[0];

    // Without its advances (a font that is not found or cannot be read), a face is kerned only when its metrics say
    // `pairKerning: true`: PowerPoint does not kern from GPOS, the only kerning of most recent faces (#607).
    test("kerns from 12pt only a face whose pairKerning is true when its advances are not read; LibreOffice kerns every run", () => {
        expect(run(12, "powerpoint", { ...BRAND, pairKerning: true })).not.toHaveProperty("kerning");
        expect(run(11, "powerpoint", { ...BRAND, pairKerning: true })?.kerning).toBe(false);

        for (const metrics of [undefined, BRAND, UNKERNED]) {
            for (const fontSize of [11, 12, 18, 40]) {
                expect(run(fontSize, "powerpoint", metrics)?.kerning).toBe(false);
            }
        }

        for (const fontSize of [11, 18]) {
            expect(run(fontSize, "libreoffice", UNKERNED)).not.toHaveProperty("kerning");
        }
    });

    // Whether each "AVATAR" run is drawn unkerned: a text box, an Arial text box, a table cell and a shape's text.
    const unkerned = async (presentation: PdfLapas) => {
        const slide = presentation.addSlide();

        slide.addText("AVATAR", { x: 1, y: 0.5, w: 3, h: 1, fontFace: "My Brand Sans", fontSize: 12 });
        slide.addText("AVATAR", { x: 1, y: 1.5, w: 3, h: 1, fontFace: "Arial", fontSize: 12 });
        slide.addTable([[{ text: "AVATAR", options: { fontFace: "My Brand Sans", fontSize: 12 } }]], { x: 1, y: 3, w: 3 });
        slide.addText("AVATAR", { shape: "rect", x: 5, y: 0.5, w: 3, h: 1, fontFace: "My Brand Sans", fontSize: 18 });
        const { html } = await presentation.toHtml();

        return [...html.matchAll(/class="text-run"[^>]*>AVATAR</g)].map(match => match[0].includes("font-kerning: none;"));
    };

    // Without glyph advances, so no advance grid, whose runs are all drawn unkerned (their letter-spacing carries the pairs).
    test("a resolver reporting no pair kerning leaves the face unkerned in text boxes, table cells and shapes", async () => {
        const resolveFontMetrics = (face: string): FontMetricsResult => (face === "My Brand Sans" ? { kind: "metrics", metrics: UNKERNED } : { kind: "unknown" });

        expect(await unkerned(new PdfLapasPowerPoint(undefined, { resolveFontMetrics, resolveGlyphAdvances: null }))).toEqual([true, false, true, true]);
        expect(await unkerned(new PdfLapasPowerPoint(undefined, { fontMetrics: { "My Brand Sans": { ...BRAND, pairKerning: true } }, resolveFontMetrics, resolveGlyphAdvances: null }))).toEqual([false, false, false, false]);
        // A face nothing knows is unkerned too; Arial is kerned from FONT_WIN_METRICS (#607).
        expect(await unkerned(new PdfLapasPowerPoint(undefined, { resolveFontMetrics: null, resolveGlyphAdvances: null }))).toEqual([true, false, true, true]);
        expect(await unkerned(new PdfLapasLibreOffice(undefined, { resolveFontMetrics }))).toEqual([false, false, false, false]);
    });
});
