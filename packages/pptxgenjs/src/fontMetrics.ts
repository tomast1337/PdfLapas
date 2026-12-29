// Font win metrics: the caller's `fontMetrics` option and `resolveFontMetrics` resolver over FONT_WIN_METRICS, and
// reading them from font bytes; glyph advances for the PowerPoint target's advance grid (`resolveGlyphAdvances`) the same
// way. Browser-safe: bytes in, no node:* module.
import { z } from "zod";
import { FONT_WIN_METRICS, type FontMetricsLookup, type FontMetricsResult, type FontMetricsTable, type FontWinMetrics, type GlyphAdvanceLookup, type GlyphAdvances, type GlyphAdvancesResult, type UnreadableFont } from "./defaults";

const integer = (min: 0 | 1, what: string) => z.int({ error: `must be ${what}` }).min(min, { error: `must be ${what}` });

/** A decoration band in font units: its top above the baseline (negative below) and its height. */
const FONT_BAND_SCHEMA = z.strictObject(
    {
        position: z.number({ error: "must be a finite number (font units, the band's top above the baseline, negative below)" }),
        thickness: z.number({ error: "must be a positive number (font units)" }).positive({ error: "must be a positive number (font units)" }),
    },
    { error: "must be { position, thickness } in font units" },
);

const FONT_WIN_METRICS_SCHEMA = z
    .strictObject({
        unitsPerEm: integer(1, "a positive integer (head.unitsPerEm)"),
        winAscent: integer(0, "a non-negative integer (OS/2 usWinAscent)"),
        winDescent: integer(0, "a non-negative integer (OS/2 usWinDescent)"),
        pairKerning: z.boolean({ error: "must be a boolean (whether PowerPoint pair-kerns the font)" }).optional(),
        underline: FONT_BAND_SCHEMA.optional(),
        line: z
            .strictObject(
                {
                    ascent: integer(0, "a non-negative integer (hhea ascender, or OS/2 sTypoAscender with USE_TYPO_METRICS)"),
                    descent: integer(0, "a non-negative integer (minus hhea descender, or minus OS/2 sTypoDescender with USE_TYPO_METRICS)"),
                },
                { error: "must be { ascent, descent } in font units" },
            )
            .optional(),
        horizontalLine: z
            .strictObject(
                {
                    ascent: integer(0, "a non-negative integer (hhea ascender)"),
                    descent: integer(0, "a non-negative integer (minus hhea descender)"),
                },
                { error: "must be { ascent, descent } in font units" },
            )
            .optional(),
    })
    .refine(metrics => metrics.winAscent + metrics.winDescent > 0, { error: "winAscent + winDescent must be greater than 0" });

const FONT_METRICS_OPTION_SCHEMA = z.record(z.string(), FONT_WIN_METRICS_SCHEMA, { error: "must be an object keyed by font face name" });

const UNKNOWN = { kind: "unknown" } as const;
const RESULT_ERROR = (found: string) => `must be { kind: "${found}", ${found} } or { kind: "unknown" }`;
// A font file a resolver could not read (UnreadableFont); either resolver may return it.
const UNREADABLE_SCHEMA = z.strictObject({ kind: z.literal("unreadable"), face: z.string(), path: z.string(), reason: z.string() });
// A resolver's result: the discriminator checked first, so an old-style bare value or undefined names the result shape.
const FONT_METRICS_RESULT_SCHEMA = z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("metrics"), metrics: FONT_WIN_METRICS_SCHEMA }), z.strictObject({ kind: z.literal("unknown") }), UNREADABLE_SCHEMA], {
    error: RESULT_ERROR("metrics"),
});

const HOW_TO_FIX = 'Pass font units from the font\'s head and OS/2 tables, e.g. fontMetrics: { "My Brand Sans": readFontWinMetrics(fontBytes) }.';

/**
 * The metrics the PowerPoint target reads for a face, case-insensitively: the caller's `fontMetrics` option, else
 * `resolve` (the Node entry reads the installed font), else FONT_WIN_METRICS; `unknown` keeps the font-independent
 * baseline. `resolve` runs only when a face is looked up, at most once per face for the presentation that owns the lookup.
 * Its `glyphAdvances` looks a face's advances up through `resolveAdvances` the same way, per weight and style; without
 * one, no face has advances. A font file either resolver could not read is laid out as unknown, and `warn` gets a line
 * naming it, once per face (and weight and style) for this lookup.
 */
export function fontMetricsLookup(option: unknown, resolve: ((fontFace: string) => FontMetricsResult | UnreadableFont) | null | undefined, resolveAdvances: unknown, warn: (message: string) => void): FontMetricsLookup {
    if (resolve !== undefined && resolve !== null && typeof resolve !== "function") {
        throw new TypeError(`PdfLapas option \`resolveFontMetrics\` must be a function, or null to turn the lookup off; got ${typeof resolve}.`);
    }

    // The `fontMetrics` option checked and keyed by lower-case face name, frozen.
    let caller: FontMetricsTable = Object.freeze({});

    if (option !== undefined) {
        const parsed = FONT_METRICS_OPTION_SCHEMA.safeParse(option);

        if (!parsed.success) {
            const issue = parsed.error.issues[0];
            const [face, ...fields] = issue?.path ?? [];
            const where = face === undefined ? "" : `[${JSON.stringify(String(face))}]${fields.map(field => `.${String(field)}`).join("")}`;

            throw new TypeError(`PdfLapas option \`fontMetrics${where}\` ${issue?.message ?? "is invalid"}. ${HOW_TO_FIX}`);
        }

        const faces = new Map<string, string>();

        for (const face of Object.keys(parsed.data)) {
            const other = faces.get(face.toLowerCase());

            if (other !== undefined) {
                throw new TypeError(`PdfLapas option \`fontMetrics\` lists ${JSON.stringify(other)} and ${JSON.stringify(face)}, the same face (names are case-insensitive); keep one.`);
            }

            faces.set(face.toLowerCase(), face);
        }

        // fromEntries defines own properties, so a face named "__proto__" stays an entry.
        caller = Object.freeze(Object.fromEntries(Object.entries(parsed.data).map(([face, metrics]) => [face.toLowerCase(), Object.freeze({ ...metrics })])));
    }

    if (resolveAdvances !== undefined && resolveAdvances !== null && typeof resolveAdvances !== "function") {
        throw new TypeError(`PdfLapas option \`resolveGlyphAdvances\` must be a function, or null to turn the lookup off; got ${typeof resolveAdvances}.`);
    }

    const resolved = new Map<string, FontMetricsResult>();
    const lookup = (fontFace: string): FontMetricsResult => {
        const key = fontFace.toLowerCase();
        const own = Object.hasOwn(caller, key) ? caller[key] : undefined;

        if (own !== undefined) {
            return { kind: "metrics", metrics: own };
        }

        if (resolve) {
            // `resolve(fontFace)` checked: unknown (not found) or valid metrics. Anything else is the resolver's bug, so it throws.
            let metrics = resolved.get(key);

            if (metrics === undefined) {
                const parsed = FONT_METRICS_RESULT_SCHEMA.safeParse(resolve(fontFace));

                if (!parsed.success) {
                    const issue = parsed.error.issues[0];
                    const path = issue?.path.slice(1) ?? [];
                    const field = path.length ? `${path.map(String).join(".")} ` : "";

                    throw new TypeError(
                        `PdfLapas option \`resolveFontMetrics\` returned invalid metrics for ${JSON.stringify(fontFace)}: ${field}${issue?.message ?? "is invalid"}. Return { kind: "unknown" } for a face it cannot find, or { kind: "metrics", metrics: readFontWinMetrics(fontBytes) }.`,
                    );
                }

                if (parsed.data.kind === "unreadable") {
                    const { face, reason } = parsed.data;

                    warn(`cannot read the metrics of ${JSON.stringify(face)} (${reason}); the PowerPoint target uses FONT_WIN_METRICS or the font-independent baseline for it.`);
                }

                metrics = parsed.data.kind === "metrics" ? { kind: "metrics", metrics: Object.freeze(parsed.data.metrics) } : UNKNOWN;
                resolved.set(key, metrics);
            }

            if (metrics.kind === "metrics") {
                return metrics;
            }
        }

        return builtInFontMetrics(fontFace);
    };

    if (resolveAdvances === undefined || resolveAdvances === null) {
        return lookup;
    }

    // `resolveAdvances`'s results cached per face (case-insensitive), weight and style.
    const resolvedAdvances = new Map<string, GlyphAdvancesResult>();
    const glyphAdvances: GlyphAdvanceLookup = (fontFace, bold, italic) => {
        const key = `${bold ? "b" : ""}${italic ? "i" : ""}:${fontFace.toLowerCase()}`;
        const cached = resolvedAdvances.get(key);

        if (cached !== undefined) {
            return cached;
        }

        // Its result checked: unknown (not found) or valid advances. Anything else is the resolver's bug, so it throws.
        // `as`: typeof checked it is a function, and the schema checks what it returns.
        const parsed = GLYPH_ADVANCES_RESULT_SCHEMA.safeParse((resolveAdvances as (face: string, bold: boolean, italic: boolean) => unknown)(fontFace, bold, italic));

        if (!parsed.success) {
            const issue = parsed.error.issues[0];
            const field = issue?.path[1] === undefined ? "" : `${String(issue.path[1])} `;

            throw new TypeError(
                `PdfLapas option \`resolveGlyphAdvances\` returned invalid advances for ${JSON.stringify(fontFace)}: ${field}${issue?.message ?? "is invalid"}. Return { kind: "unknown" } for a face it cannot find, or { kind: "advances", advances: readGlyphAdvances(fontBytes) }.`,
            );
        }

        if (parsed.data.kind === "unreadable") {
            const { face, reason } = parsed.data;

            warn(`cannot read the advances of ${JSON.stringify(face)}${bold ? " bold" : ""}${italic ? " italic" : ""} (${reason}); the PowerPoint target keeps its natural advances.`);
        }

        const result: GlyphAdvancesResult = parsed.data.kind === "advances" ? { kind: "advances", advances: Object.freeze(parsed.data.advances) } : UNKNOWN;

        resolvedAdvances.set(key, result);

        return result;
    };

    return Object.assign(lookup, { glyphAdvances });
}

/** `fontFace`'s FONT_WIN_METRICS, case-insensitively; an own property only, so a face named "constructor" finds nothing. */
export function builtInFontMetrics(fontFace: string): FontMetricsResult {
    const key = fontFace.toLowerCase();
    const metrics = Object.hasOwn(FONT_WIN_METRICS, key) ? FONT_WIN_METRICS[key] : undefined;

    return metrics === undefined ? UNKNOWN : { kind: "metrics", metrics };
}

/** Font bytes readFontWinMetrics() or readGlyphAdvances() cannot read: not an sfnt (TrueType/OpenType) font, or truncated or inconsistent. */
export class FontFileError extends Error {
    constructor(message: string, reader: FontReader = "readFontWinMetrics") {
        super(`${reader}: ${message}`);
        this.name = "FontFileError";
    }
}

// sfnt offsets (OpenType spec): table directory, then 16-byte table records (tag, checksum, offset, length).
const SFNT_VERSIONS: ReadonlySet<number> = new Set([0x00010000, 0x4f54544f /* OTTO */, 0x74727565 /* true */]);
const TTC_TAG = 0x74746366; // ttcf
// TTC header: tag, version, numFonts at 8, then one uint32 font offset per face from 12.
const TTC_FONT_COUNT = 8;
const TTC_FONT_OFFSETS = 12;
const TABLE_DIRECTORY_SIZE = 12;
const TABLE_RECORD_SIZE = 16;
const HEAD_UNITS_PER_EM = 18;
const HHEA_NUMBER_OF_H_METRICS = 34;
// head int16 indexToLocFormat (0: loca holds uint16 offsets / 2, 1: uint32 offsets); a glyf glyph's header is int16
// numberOfContours, xMin, yMin, xMax, yMax.
const HEAD_INDEX_TO_LOC_FORMAT = 50;
const GLYF_Y_MIN = 4;
const GLYF_Y_MAX = 8;
const MAXP_NUM_GLYPHS = 4;
// hmtx: a uint16 advanceWidth and an int16 lsb per long metric; glyphs past numberOfHMetrics take the last advance.
const HMTX_RECORD_SIZE = 4;
// cmap: uint16 version and numTables, then 8-byte encoding records (uint16 platformID, encodingID, uint32 offset) from 4.
const CMAP_TABLES = 2;
const CMAP_RECORDS = 4;
const CMAP_RECORD_SIZE = 8;
// Format 4 (BMP segments): uint16 segCountX2 at 6, then the endCode, startCode (after a uint16 pad), idDelta and
// idRangeOffset arrays from 14.
const CMAP4_SEG_COUNT_X2 = 6;
const CMAP4_END_CODES = 14;
// Format 12 (32-bit groups): uint32 numGroups at 12, then 12-byte groups (startCharCode, endCharCode, startGlyphID) from 16.
const CMAP12_GROUP_COUNT = 12;
const CMAP12_GROUPS = 16;
const CMAP12_GROUP_SIZE = 12;
// Unicode has 0x110000 code points; a cmap mapping more (overlapping or bogus ranges) is not read further.
const UNICODE_CODE_POINTS = 0x110000;
// platformID << 16 | encodingID of the Unicode subtables: Windows full repertoire, Unicode full, then the BMP ones.
const UNICODE_CMAPS: readonly number[] = [(3 << 16) | 10, (0 << 16) | 6, (0 << 16) | 4, (3 << 16) | 1, (0 << 16) | 3, (0 << 16) | 2, (0 << 16) | 1, (0 << 16) | 0];
const OS2_WIN_ASCENT = 74;
const OS2_WIN_DESCENT = 76;
// OS/2 uint16 fsSelection (bit 7 USE_TYPO_METRICS), int16 sTypoAscender and sTypoDescender; hhea int16 ascender and descender.
const OS2_FS_SELECTION = 62;
const USE_TYPO_METRICS = 1 << 7;
const OS2_TYPO_ASCENDER = 68;
const OS2_TYPO_DESCENDER = 70;
const HHEA_ASCENDER = 4;
const HHEA_DESCENDER = 6;
// vhea: vertTypoAscender and vertTypoDescender, at hhea's offsets.
const VHEA_ASCENDER = 4;
const VHEA_DESCENDER = 6;
// OS/2 int16 yStrikeoutSize and yStrikeoutPosition; post int16 underlinePosition and underlineThickness (FWORDs).
const OS2_STRIKEOUT_SIZE = 26;
const OS2_STRIKEOUT_POSITION = 28;
const POST_UNDERLINE_POSITION = 8;
const POST_UNDERLINE_THICKNESS = 10;
/** An sfnt uint16 read as the int16 (FWORD) it holds. */
const int16 = (value: number): number => (value << 16) >> 16;
// kern table (OpenType spec): Microsoft format uint16 version 0 then uint16 nTables; each subtable has uint16 version,
// length and coverage (format in the high byte, horizontal in bit 0), then format 0's uint16 nPairs. Apple's format starts
// with a 32-bit version 0x00010000, so its first uint16 is 1.
const KERN_TABLES = 2;
const KERN_SUBTABLES = 4;
const KERN_SUBTABLE_LENGTH = 2;
const KERN_SUBTABLE_COVERAGE = 4;
const KERN_SUBTABLE_PAIRS = 6;
const KERN_HORIZONTAL = 0x0001;
// Format 0: nPairs, then uint16 searchRange, entrySelector and rangeShift, then 6-byte pairs (uint16 left and right glyph, FWORD value).
const KERN_FORMAT_0_PAIRS = 14;
const KERN_PAIR_SIZE = 6;
// hdmx: uint16 version, int16 numRecords at 2, uint32 sizeDeviceRecord at 4, then the records from 8, each a uint8
// pixelSize, a uint8 maxWidth and a uint8 width per glyph from 2.
const HDMX_RECORD_COUNT = 2;
const HDMX_RECORD_SIZE = 4;
const HDMX_RECORDS = 8;
const HDMX_WIDTHS = 2;
/** U+0020 SPACE, which PowerPoint kerns as itself whatever else its glyph maps (readGlyphAdvances). */
const SPACE_CODE_POINT = 0x20;
// GPOS (OpenType spec): uint16 major and minor version, then Offset16 scriptList, featureList and lookupList. A feature
// record is a 4-byte tag and an Offset16 to the feature (uint16 featureParams, lookupIndexCount, then the indices).
// Lookup type 2 is pair adjustment, type 9 an extension (uint16 format, extensionLookupType, Offset32 to the subtable).
// A value format's bit 0x0004 is XAdvance, after XPlacement (0x0001) and YPlacement (0x0002).
const GPOS_FEATURE_LIST = 6;
const GPOS_LOOKUP_LIST = 8;
const GPOS_FEATURE_RECORD_SIZE = 6;
const GPOS_KERN_TAG = 0x6b65726e; // kern
const GPOS_PAIR_ADJUSTMENT = 2;
const GPOS_EXTENSION = 9;
const GPOS_X_ADVANCE = 0x0004;
// 0x0040 is XAdvDevice: in a variable font, the variation of the XAdvance across the design space.
const GPOS_X_ADVANCE_DEVICE = 0x0040;
/** The set bits of `bits`. */
const popCount = (bits: number): number => bits.toString(2).replaceAll("0", "").length;

/**
 * The GPOS `kern` lookups PowerPoint kerns a face without a `kern` table from (target/powerpoint.ts), in lookup list
 * order, or "none" for a face it does not kern from GPOS. A CFF-flavoured face with GPOS is kerned from it whatever its
 * lookups hold. A TrueType face is kerned from GPOS only when it is variable (fvar) and its `kern` lookups are format 1
 * pair subtables only, at least one of which varies its XAdvance (XAdvDevice): Segoe UI Variable is, Sitka and
 * Bahnschrift (format 1 and 2, fixed values) and static faces are not (#861).
 */
function gposKernLookups(tables: ReadonlyMap<string, SfntTable>, field: TableField, field32: TableField): { kind: "gpos"; lookups: number[] } | { kind: "none" } {
    const variable = tables.has("fvar") && !tables.has("CFF ");

    if (tables.has("kern") || !tables.has("GPOS") || !(variable || tables.has("CFF "))) {
        return { kind: "none" };
    }

    const lookupList = field("GPOS", GPOS_LOOKUP_LIST, "lookupListOffset");
    const featureList = field("GPOS", GPOS_FEATURE_LIST, "featureListOffset");
    const lookups = new Set<number>();

    for (let index = 0; index < field("GPOS", featureList, "featureCount"); index++) {
        const record = featureList + 2 + index * GPOS_FEATURE_RECORD_SIZE;

        if (field32("GPOS", record, `feature ${index} tag`) !== GPOS_KERN_TAG) {
            continue;
        }

        const feature = featureList + field("GPOS", record + 4, `feature ${index} offset`);

        for (let lookup = 0; lookup < field("GPOS", feature + 2, `feature ${index} lookupIndexCount`); lookup++) {
            lookups.add(field("GPOS", feature + 4 + 2 * lookup, `feature ${index} lookup ${lookup}`));
        }
    }

    const lookupCount = field("GPOS", lookupList, "lookupCount");
    const sorted = [...lookups].filter(index => index < lookupCount).sort((a, b) => a - b);

    if (!variable) {
        return { kind: "gpos", lookups: sorted };
    }

    let varies = false;

    for (const index of sorted) {
        const lookup = lookupList + field("GPOS", lookupList + 2 + 2 * index, `lookup ${index} offset`);
        const lookupType = field("GPOS", lookup, `lookup ${index} type`);

        for (let sub = 0; sub < field("GPOS", lookup + 4, `lookup ${index} subTableCount`); sub++) {
            let subtable = lookup + field("GPOS", lookup + 6 + 2 * sub, `lookup ${index} subtable ${sub}`);

            if (lookupType === GPOS_EXTENSION) {
                if (field("GPOS", subtable + 2, "extensionLookupType") !== GPOS_PAIR_ADJUSTMENT) {
                    continue;
                }

                subtable += field32("GPOS", subtable + 4, "extensionOffset");
            } else if (lookupType !== GPOS_PAIR_ADJUSTMENT) {
                continue;
            }

            if (field("GPOS", subtable, "pair adjustment format") !== 1) {
                return { kind: "none" };
            }

            varies ||= (field("GPOS", subtable + 4, "valueFormat1") & GPOS_X_ADVANCE_DEVICE) !== 0;
        }
    }

    return varies ? { kind: "gpos", lookups: sorted } : { kind: "none" };
}

/**
 * A font's head.unitsPerEm and OS/2 usWinAscent and usWinDescent, from TrueType or OpenType (CFF) bytes, for the
 * `fontMetrics` option, and `pairKerning`: whether PowerPoint pair-kerns it. PowerPoint kerns from the `kern` table, and
 * from GPOS only in a CFF-flavoured face without one or a variable one whose pair values vary (gposKernLookups), so
 * true only when it is version 0 with a horizontal format 0 subtable holding pairs, or for such a face kerned from GPOS:
 * an Apple-format one, or any other TrueType face without one, gives false whatever GPOS holds. A TrueType
 * collection (.ttc) gives the face at `faceIndex`, the first by default; a single font has only face 0. WOFF and WOFF2
 * are not read: decompress first.
 */
export function readFontWinMetrics(bytes: Uint8Array, faceIndex = 0): FontWinMetrics {
    const { tables, field, field32 } = sfntTables(bytes, faceIndex, "readFontWinMetrics");
    const unitsPerEm = field("head", HEAD_UNITS_PER_EM, "unitsPerEm");
    const winAscent = field("OS/2", OS2_WIN_ASCENT, "usWinAscent");
    const winDescent = field("OS/2", OS2_WIN_DESCENT, "usWinDescent");
    // Whether the `kern` table is version 0 (not Apple's version 1.0 format, which PowerPoint does not kern from) with a
    // horizontal format 0 subtable holding pairs; stops at the first.
    // A face without one that PowerPoint kerns from GPOS (gposKernLookups) is kerned; a CFF face's GPOS is the evidence.
    let pairKerning = gposKernLookups(tables, field, field32).kind === "gpos";

    if (tables.has("kern") && field("kern", 0, "its version") === 0) {
        const count = field("kern", KERN_TABLES, "nTables");
        let subtable = KERN_SUBTABLES;

        for (let index = 0; index < count; index++) {
            const coverage = field("kern", subtable + KERN_SUBTABLE_COVERAGE, `subtable ${index} coverage`);

            if (coverage >> 8 === 0 && (coverage & KERN_HORIZONTAL) !== 0 && field("kern", subtable + KERN_SUBTABLE_PAIRS, `subtable ${index} nPairs`) > 0) {
                pairKerning = true;
                break;
            }

            const length = field("kern", subtable + KERN_SUBTABLE_LENGTH, `subtable ${index} length`);

            if (length < KERN_SUBTABLE_PAIRS) {
                throw new FontFileError(`kern subtable ${index} is ${length} bytes long, shorter than its header`);
            }

            subtable += length;
        }
    }

    // The line ascent and descent a browser lays an upright glyph out with (FontWinMetrics.line), kept where they differ
    // from the win ones. A face with vertical metrics: its vhea ascender and descender, whose sum is the vmtx advance
    // Chromium steps an upright glyph by (2048 units in Yu Gothic and Microsoft JhengHei, where hhea gives 2257 and 2724),
    // its baseline about the ascender below the advance's start. Fonts write the descender with either sign (Yu Gothic
    // 246, Microsoft JhengHei -242), so its size counts.
    // shortcut: Chromium puts the baseline each glyph's vmtx top side bearing plus glyf yMax down (Microsoft JhengHei's 这
    // 1823 units, against its ascender's 1806; Malgun Gothic's 한 1878, against an ascender of 1088 measured from the
    // centre line); read a glyph's when a deck shows the difference.
    const typo = tables.has("OS/2") && (field("OS/2", OS2_FS_SELECTION, "fsSelection") & USE_TYPO_METRICS) !== 0;
    const vertical = tables.has("vhea");
    const lineAscent = vertical ? int16(field("vhea", VHEA_ASCENDER, "vertTypoAscender")) : typo ? int16(field("OS/2", OS2_TYPO_ASCENDER, "sTypoAscender")) : tables.has("hhea") ? int16(field("hhea", HHEA_ASCENDER, "ascender")) : winAscent;
    const lineDescent = vertical
        ? Math.abs(int16(field("vhea", VHEA_DESCENDER, "vertTypoDescender")))
        : -(typo ? int16(field("OS/2", OS2_TYPO_DESCENDER, "sTypoDescender")) : tables.has("hhea") ? int16(field("hhea", HHEA_DESCENDER, "descender")) : -winDescent);
    const line = lineAscent >= 0 && lineDescent >= 0 && (lineAscent !== winAscent || lineDescent !== winDescent) ? { line: Object.freeze({ ascent: lineAscent, descent: lineDescent }) } : {};
    // A face with vertical metrics: its hhea pair too, where it is not both its win pair and its line pair (Yu Gothic's
    // differs from both, Malgun Gothic's from its vhea pair alone, #942).
    const hheaAscent = vertical && tables.has("hhea") ? int16(field("hhea", HHEA_ASCENDER, "ascender")) : winAscent;
    const hheaDescent = vertical && tables.has("hhea") ? -int16(field("hhea", HHEA_DESCENDER, "descender")) : winDescent;
    const horizontalLine =
        hheaAscent >= 0 && hheaDescent >= 0 && (hheaAscent !== winAscent || hheaDescent !== winDescent || (vertical && (hheaAscent !== lineAscent || hheaDescent !== lineDescent)))
            ? { horizontalLine: Object.freeze({ ascent: hheaAscent, descent: hheaDescent }) }
            : {};
    const metrics = { unitsPerEm, winAscent, winDescent, pairKerning, ...line, ...horizontalLine };

    if (metrics.unitsPerEm === 0) {
        throw new FontFileError("head.unitsPerEm is 0");
    }

    if (metrics.winAscent + metrics.winDescent === 0) {
        throw new FontFileError("OS/2 usWinAscent and usWinDescent are both 0");
    }

    return Object.freeze(metrics);
}

/** Reads a big-endian unsigned integer at an offset into a named sfnt table, bounds-checked. */
type TableField = (table: string, offset: number, what: string) => number;
type FontReader = "readFontWinMetrics" | "readGlyphAdvances" | "readVariableInstances" | "subsetFont";
/** A table record: where the table starts in the file and how long it says it is (not checked against the file). */
export type SfntTable = { readonly offset: number; readonly length: number };

/** The tables of the font at `faceIndex` in `bytes` (a single font or a TrueType collection), errors naming `reader`. */
export function sfntTables(bytes: Uint8Array, faceIndex: number, reader: FontReader): { tables: ReadonlyMap<string, SfntTable>; field: TableField; field32: TableField; field8: TableField } {
    if (!(bytes instanceof Uint8Array)) {
        throw new FontFileError("expected the font file's bytes as a Uint8Array", reader);
    }

    if (!Number.isInteger(faceIndex) || faceIndex < 0) {
        throw new FontFileError(`faceIndex must be a non-negative integer, got ${faceIndex}`, reader);
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const read = (offset: number, size: 1 | 2 | 4, what: string): number => {
        if (offset + size > view.byteLength) {
            throw new FontFileError(`${what} at byte ${offset} is past the end of the ${view.byteLength}-byte file; the font is truncated`, reader);
        }

        if (size === 1) {
            return view.getUint8(offset);
        }

        return size === 2 ? view.getUint16(offset) : view.getUint32(offset);
    };
    let directory = 0;
    const tag = read(0, 4, "the sfnt version");

    if (tag === TTC_TAG) {
        const faces = read(TTC_FONT_COUNT, 4, "the collection's font count");

        if (faceIndex >= faces) {
            throw new FontFileError(`the collection has ${faces} faces, so no face ${faceIndex}`, reader);
        }

        directory = read(TTC_FONT_OFFSETS + 4 * faceIndex, 4, `the collection's font ${faceIndex} offset`);
    } else if (!SFNT_VERSIONS.has(tag)) {
        throw new FontFileError("not a TrueType or OpenType font (WOFF and WOFF2 must be decompressed first)", reader);
    } else if (faceIndex !== 0) {
        throw new FontFileError(`a single font has only face 0, not face ${faceIndex}`, reader);
    }

    const tableCount = read(directory + 4, 2, "the table count");
    const tables = new Map<string, SfntTable>();

    for (let index = 0; index < tableCount; index++) {
        const record = directory + TABLE_DIRECTORY_SIZE + index * TABLE_RECORD_SIZE;
        const name = String.fromCharCode(...bytes.subarray(record, record + 4));

        tables.set(name, { offset: read(record + 8, 4, `table record ${index}`), length: read(record + 12, 4, `table record ${index}`) });
    }

    const field =
        (size: 1 | 2 | 4): TableField =>
        (table, offset, what) => {
            const entry = tables.get(table);

            if (!entry) {
                throw new FontFileError(`the font has no ${table} table`, reader);
            }

            if (offset + size > entry.length) {
                throw new FontFileError(`the ${table} table is ${entry.length} bytes, too short for ${what}`, reader);
            }

            return read(entry.offset + offset, size, `${table} ${what}`);
        };

    return { tables, field: field(2), field32: field(4), field8: field(1) };
}

const DEVICE_WIDTHS_ERROR = "must be a Map from ppem to a Map from code point to the glyph's hdmx width in whole pixels";
const KERNING_ERROR = "must be a Map from the left character's code point to a Map from the right one's to the pair's kerning in font units";
const CODE_POINT = z
    .int()
    .min(0)
    .max(UNICODE_CODE_POINTS - 1);
const GLYPH_ADVANCES_SCHEMA = z.strictObject({
    unitsPerEm: integer(1, "a positive integer (head.unitsPerEm)"),
    advances: z.map(CODE_POINT, z.number().min(0).max(Number.MAX_SAFE_INTEGER), { error: "must be a Map from code point to advance width in font units" }),
    kerning: z.map(CODE_POINT, z.map(CODE_POINT, z.number().finite(), { error: KERNING_ERROR }), { error: KERNING_ERROR }).optional(),
    underline: FONT_BAND_SCHEMA.optional(),
    strikeout: FONT_BAND_SCHEMA.optional(),
    ink: z.map(CODE_POINT, z.tuple([z.number().finite(), z.number().finite()]), { error: "must be a Map from code point to the glyph's [yMin, yMax] in font units" }).optional(),
    vertical: z.strictObject({ ascent: z.number().finite().min(0), descent: z.number().finite().min(0) }).optional(),
    deviceWidths: z.map(integer(1, "a positive integer (a ppem)"), z.map(CODE_POINT, z.int().min(0), { error: DEVICE_WIDTHS_ERROR }), { error: DEVICE_WIDTHS_ERROR }).optional(),
});
const GLYPH_ADVANCES_RESULT_SCHEMA = z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("advances"), advances: GLYPH_ADVANCES_SCHEMA }), z.strictObject({ kind: z.literal("unknown") }), UNREADABLE_SCHEMA], {
    error: RESULT_ERROR("advances"),
});

/**
 * Each character's advance width (hmtx) in font units, keyed by Unicode code point through the font's Unicode cmap
 * (format 12, else format 4), and head.unitsPerEm: what the PowerPoint target lays text out on its advance grid with
 * (RENDERING_TARGETS.advanceGridPt). A character the font does not map is left out, and so is every one of a font
 * without a Unicode cmap (a symbol font). `kerning` holds the pair kerning of a version 0 `kern` table, or of the
 * GPOS `kern` feature of a face PowerPoint kerns from GPOS (gposKernLookups), what PowerPoint kerns a run from 12pt with, keyed as PowerPoint kerns it: a glyph that several code points map is kerned
 * only as the last of them, and as the space; it is left out without one. `underline` (post underlinePosition and
 * underlineThickness) and `strikeout` (OS/2 yStrikeoutPosition and yStrikeoutSize) are the face's decoration bands,
 * left out without the table or a positive thickness. `ink` holds each character's glyph ink (glyf yMin and yMax),
 * for the PowerPoint target's ink stacking (StackedInk), left out without glyf outlines, and `vertical` its vhea pair. `deviceWidths` holds the hdmx table's device widths, the ones that differ from the
 * advance scaled to their ppem and rounded, for the PowerPoint target's in-word positions (`inWordDeviceAdvances`). A TrueType collection (.ttc) gives the face at
 * `faceIndex`; WOFF and WOFF2 are not read. A variable font's advances are at `variation` (HVAR, through avar), a named
 * instance's location from readVariableInstances; its kerning stays the default instance's, as PowerPoint kerns Segoe
 * UI Variable Text and Small. Browser-safe: bytes in.
 */
export function readGlyphAdvances(bytes: Uint8Array, faceIndex = 0, variation: FontVariation = {}): GlyphAdvances {
    const { tables, field, field32, field8 } = sfntTables(bytes, faceIndex, "readGlyphAdvances");
    const unitsPerEm = field("head", HEAD_UNITS_PER_EM, "unitsPerEm");

    if (unitsPerEm === 0) {
        throw new FontFileError("head.unitsPerEm is 0", "readGlyphAdvances");
    }

    const longMetrics = field("hhea", HHEA_NUMBER_OF_H_METRICS, "numberOfHMetrics");

    if (longMetrics === 0) {
        throw new FontFileError("hhea.numberOfHMetrics is 0", "readGlyphAdvances");
    }

    const advances = new Map<number, number>();
    const characters = new Map<number, number[]>();
    // The glyphs' ink, read only from TrueType outlines (glyf and loca).
    const ink = tables.has("glyf") && tables.has("loca") ? new Map<number, readonly [number, number]>() : undefined;
    const longOffsets = ink !== undefined && field("head", HEAD_INDEX_TO_LOC_FORMAT, "indexToLocFormat") !== 0;

    // A variable font's advances at `variation`: hmtx plus HVAR's delta, rounded as an instance's hmtx would be.
    const location = Object.keys(variation).length && tables.has("fvar") && tables.has("HVAR") ? normalizedLocation(field, fvarAxes(field, field32), variation, tables.has("avar")) : undefined;

    for (const [codePoint, glyph] of unicodeGlyphs(field, field32, "readGlyphAdvances")) {
        const advance = field("hmtx", HMTX_RECORD_SIZE * Math.min(glyph, longMetrics - 1), `glyph ${glyph}'s advanceWidth`);

        advances.set(codePoint, location ? Math.round(advance + advanceDelta(field, field32, field8, location, glyph)) : advance);
        characters.set(glyph, [...(characters.get(glyph) ?? []), codePoint]);

        if (ink) {
            // Its glyf entry from loca; an empty one draws no ink.
            const [start, end] = longOffsets
                ? [field32("loca", 4 * glyph, `glyph ${glyph}'s offset`), field32("loca", 4 * glyph + 4, `glyph ${glyph + 1}'s offset`)]
                : [2 * field("loca", 2 * glyph, `glyph ${glyph}'s offset`), 2 * field("loca", 2 * glyph + 2, `glyph ${glyph + 1}'s offset`)];

            if (end > start) {
                ink.set(codePoint, [int16(field("glyf", start + GLYF_Y_MIN, `glyph ${glyph}'s yMin`)), int16(field("glyf", start + GLYF_Y_MAX, `glyph ${glyph}'s yMax`))]);
            }
        }
    }

    // The pair kerning of a version 0 `kern` table's horizontal format 0 subtables, the ones PowerPoint kerns from (as
    // readFontWinMetrics's `pairKerning`), summed, keyed by the left then the right character of each glyph pair through
    // `kernCharacters`; empty for an Apple-format table. A subtable is stepped over by its pairs, not its uint16 length,
    // which a large one overflows (Arial's 160,250 bytes say 29,178).
    const kerning = new Map<number, Map<number, number>>();
    // The characters PowerPoint kerns a glyph as: only the last code point the cmap maps to it, and the space. Measured
    // in its PDF export of a synthetic deck at 24pt (#539): Segoe UI's hyphen glyph is U+002D and U+2010, and "f‐ k‐ r‐
    // t‐" are kerned with U+2010 but "f- k- r- t-" with U+002D are not; its "(" is also U+FD3E and ")" U+FD3F, and "(j"
    // and "f)" are not kerned where "[j", "{j", "f]" and "f}", whose glyphs have one code point, are. Palatino Linotype's
    // hyphen is U+002D, U+00AD, U+2010 and U+2011, and "T- V- W- Y-" are kerned with neither U+002D nor U+2010, where its
    // "f)" and "(J" are. The 400 other pairs measured in Segoe UI, Palatino Linotype, Arial, Times New Roman and Calibri
    // follow this, the space included: its glyph is also U+00A0, and Arial's "Y " and " T" are kerned.
    const kernCharacters = new Map<number, number[]>();

    for (const [glyph, codePoints] of characters) {
        const last = Math.max(...codePoints);
        const kept: number[] = [];

        for (const codePoint of codePoints) {
            if (codePoint === last || codePoint === SPACE_CODE_POINT) {
                kept.push(codePoint);
            }
        }

        kernCharacters.set(glyph, kept);
    }

    if (tables.has("kern") && field("kern", 0, "its version") === 0) {
        const kernSubtables = field("kern", KERN_TABLES, "nTables");
        let subtable = KERN_SUBTABLES;

        for (let index = 0; index < kernSubtables; index++) {
            const coverage = field("kern", subtable + KERN_SUBTABLE_COVERAGE, `subtable ${index} coverage`);

            if (coverage >> 8 !== 0) {
                const length = field("kern", subtable + KERN_SUBTABLE_LENGTH, `subtable ${index} length`);

                if (length < KERN_SUBTABLE_PAIRS) {
                    throw new FontFileError(`kern subtable ${index} is ${length} bytes long, shorter than its header`, "readGlyphAdvances");
                }

                subtable += length;
                continue;
            }

            const pairCount = field("kern", subtable + KERN_SUBTABLE_PAIRS, `subtable ${index} nPairs`);
            const first = subtable + KERN_FORMAT_0_PAIRS;

            subtable = first + pairCount * KERN_PAIR_SIZE;

            if ((coverage & KERN_HORIZONTAL) === 0) {
                continue;
            }

            for (let pair = 0; pair < pairCount; pair++) {
                const record = first + pair * KERN_PAIR_SIZE;
                const lefts = kernCharacters.get(field("kern", record, `subtable ${index} pair ${pair} left glyph`)) ?? [];
                const rights = kernCharacters.get(field("kern", record + 2, `subtable ${index} pair ${pair} right glyph`)) ?? [];
                // An FWORD: signed 16-bit.
                const value = (field("kern", record + 4, `subtable ${index} pair ${pair} value`) << 16) >> 16;

                for (const left of lefts) {
                    const row = kerning.get(left) ?? new Map<number, number>();

                    kerning.set(left, row);

                    for (const right of rights) {
                        row.set(right, (row.get(right) ?? 0) + value);
                    }
                }
            }
        }
    }

    // A face PowerPoint kerns from GPOS (gposKernLookups: a CFF-flavoured face, or a variable one whose pair values vary,
    // without a `kern` table) is kerned from its GPOS `kern` feature instead (target/powerpoint.ts): each pair
    // adjustment's XAdvance on the first glyph (the default instance's), the first subtable of a lookup covering the pair
    // taking it and the lookups adding up, keyed by character as the `kern` table's pairs are.
    const kernLookups = gposKernLookups(tables, field, field32);

    if (kernLookups.kind === "gpos") {
        const lookupList = field("GPOS", GPOS_LOOKUP_LIST, "lookupListOffset");

        // The glyphs `coverage` covers, each with its coverage index (format 1: a glyph array; format 2: ranges).
        const covered = (coverage: number): Map<number, number> => {
            const glyphs = new Map<number, number>();
            const count = field("GPOS", coverage + 2, "coverage count");
            const format = field("GPOS", coverage, "coverage format");

            for (let index = 0; index < count; index++) {
                if (format === 1) {
                    glyphs.set(field("GPOS", coverage + 4 + 2 * index, "coverage glyph"), index);
                    continue;
                }

                const range = coverage + 4 + 6 * index;
                const start = field("GPOS", range, "coverage range start");
                const startIndex = field("GPOS", range + 4, "coverage range index");

                for (let glyph = start; glyph <= field("GPOS", range + 2, "coverage range end"); glyph++) {
                    glyphs.set(glyph, startIndex + glyph - start);
                }
            }

            return glyphs;
        };
        // The class `classDef` gives each glyph of `characters`, 0 for one it leaves out (format 1: an array from a start
        // glyph; format 2: ranges).
        const classes = (classDef: number): Map<number, number> => {
            const byGlyph = new Map<number, number>();
            const format = field("GPOS", classDef, "classDef format");

            for (const glyph of characters.keys()) {
                let value = 0;

                if (format === 1) {
                    const index = glyph - field("GPOS", classDef + 2, "classDef startGlyph");

                    if (index >= 0 && index < field("GPOS", classDef + 4, "classDef glyphCount")) {
                        value = field("GPOS", classDef + 6 + 2 * index, "classDef class");
                    }
                } else {
                    for (let range = 0; range < field("GPOS", classDef + 2, "classDef rangeCount"); range++) {
                        const record = classDef + 4 + 6 * range;

                        if (glyph >= field("GPOS", record, "classDef range start") && glyph <= field("GPOS", record + 2, "classDef range end")) {
                            value = field("GPOS", record + 4, "classDef range class");
                            break;
                        }
                    }
                }

                byGlyph.set(glyph, value);
            }

            return byGlyph;
        };
        const byGlyph = new Map<number, Map<number, number>>();

        for (const index of kernLookups.lookups) {
            const lookup = lookupList + field("GPOS", lookupList + 2 + 2 * index, `lookup ${index} offset`);
            const lookupType = field("GPOS", lookup, `lookup ${index} type`);
            // The pairs this lookup already gave a value, and the first glyphs a class-based subtable settled for all.
            const settled = new Map<number, Map<number, number>>();
            const settledAll = new Set<number>();

            for (let sub = 0; sub < field("GPOS", lookup + 4, `lookup ${index} subTableCount`); sub++) {
                let subtable = lookup + field("GPOS", lookup + 6 + 2 * sub, `lookup ${index} subtable ${sub}`);

                if (lookupType === GPOS_EXTENSION) {
                    if (field("GPOS", subtable + 2, "extensionLookupType") !== GPOS_PAIR_ADJUSTMENT) {
                        continue;
                    }

                    subtable += field32("GPOS", subtable + 4, "extensionOffset");
                } else if (lookupType !== GPOS_PAIR_ADJUSTMENT) {
                    continue;
                }

                const format = field("GPOS", subtable, "pair adjustment format");
                const valueFormat1 = field("GPOS", subtable + 4, "valueFormat1");
                const valueFormat2 = field("GPOS", subtable + 6, "valueFormat2");
                // A value record holds one int16 per set bit of its format; XAdvance follows XPlacement and YPlacement.
                const size1 = 2 * popCount(valueFormat1 & 0xff);
                const recordSize = size1 + 2 * popCount(valueFormat2 & 0xff);
                const xAdvance = (valueFormat1 & GPOS_X_ADVANCE) === 0 ? undefined : 2 * popCount(valueFormat1 & (GPOS_X_ADVANCE - 1));
                const firsts = covered(subtable + field("GPOS", subtable + 2, "pair adjustment coverage"));
                const class1s = format === 2 ? classes(subtable + field("GPOS", subtable + 8, "classDef1 offset")) : undefined;
                const class2s = format === 2 ? classes(subtable + field("GPOS", subtable + 10, "classDef2 offset")) : undefined;

                for (const [first, coverageIndex] of firsts) {
                    if (!characters.has(first) || settledAll.has(first)) {
                        continue;
                    }

                    const row = settled.get(first) ?? new Map<number, number>();

                    settled.set(first, row);

                    if (format === 1) {
                        const pairSet = subtable + field("GPOS", subtable + 10 + 2 * coverageIndex, "pairSet offset");

                        for (let pair = 0; pair < field("GPOS", pairSet, "pairValueCount"); pair++) {
                            const record = pairSet + 2 + pair * (2 + recordSize);
                            const second = field("GPOS", record, "secondGlyph");

                            if (!row.has(second)) {
                                row.set(second, xAdvance === undefined ? 0 : int16(field("GPOS", record + 2 + xAdvance, "XAdvance")));
                            }
                        }

                        continue;
                    }

                    const class1 = class1s?.get(first) ?? 0;
                    const class2Count = field("GPOS", subtable + 14, "class2Count");

                    for (const [second, class2] of class2s ?? []) {
                        if (!row.has(second)) {
                            const record = subtable + 16 + (class1 * class2Count + class2) * recordSize;

                            row.set(second, xAdvance === undefined ? 0 : int16(field("GPOS", record + xAdvance, "XAdvance")));
                        }
                    }

                    settledAll.add(first);
                }
            }

            for (const [first, row] of settled) {
                const sums = byGlyph.get(first) ?? new Map<number, number>();

                byGlyph.set(first, sums);

                for (const [second, value] of row) {
                    sums.set(second, (sums.get(second) ?? 0) + value);
                }
            }
        }

        for (const [first, row] of byGlyph) {
            for (const left of kernCharacters.get(first) ?? []) {
                for (const [second, value] of row) {
                    for (const right of value === 0 ? [] : (kernCharacters.get(second) ?? [])) {
                        const sums = kerning.get(left) ?? new Map<number, number>();

                        kerning.set(left, sums);
                        sums.set(right, (sums.get(right) ?? 0) + value);
                    }
                }
            }
        }
    }

    // Each hdmx device width that differs from its glyph's advance scaled to the record's ppem and rounded, by ppem then
    // character: the widths the PowerPoint target draws glyphs inside a word at (`inWordDeviceAdvances`), the rounded
    // advance standing for any width left out.
    const deviceWidths = new Map<number, Map<number, number>>();

    if (tables.has("hdmx")) {
        const records = int16(field("hdmx", HDMX_RECORD_COUNT, "numRecords"));
        const glyphCount = field("maxp", MAXP_NUM_GLYPHS, "numGlyphs");
        const recordSize = field32("hdmx", HDMX_RECORD_SIZE, "sizeDeviceRecord");

        if (records > 0 && recordSize < HDMX_WIDTHS + glyphCount) {
            throw new FontFileError(`hdmx records are ${recordSize} bytes, too short for ${glyphCount} glyphs`, "readGlyphAdvances");
        }

        for (let index = 0; index < records; index++) {
            const record = HDMX_RECORDS + index * recordSize;
            const ppem = field8("hdmx", record, `record ${index} pixelSize`);
            const widths = new Map<number, number>();

            for (const [glyph, codePoints] of characters) {
                const width = field8("hdmx", record + HDMX_WIDTHS + glyph, `record ${index} glyph ${glyph}'s width`);
                const advance = field("hmtx", HMTX_RECORD_SIZE * Math.min(glyph, longMetrics - 1), `glyph ${glyph}'s advanceWidth`);

                if (width !== Math.round((advance * ppem) / unitsPerEm)) {
                    for (const codePoint of codePoints) {
                        widths.set(codePoint, width);
                    }
                }
            }

            if (widths.size) {
                deviceWidths.set(ppem, widths);
            }
        }
    }

    // The face's own underline and strikeout bands, each kept only with a positive thickness.
    const underline = tables.has("post") ? { position: int16(field("post", POST_UNDERLINE_POSITION, "underlinePosition")), thickness: int16(field("post", POST_UNDERLINE_THICKNESS, "underlineThickness")) } : undefined;
    const strikeout = tables.has("OS/2") ? { position: int16(field("OS/2", OS2_STRIKEOUT_POSITION, "yStrikeoutPosition")), thickness: int16(field("OS/2", OS2_STRIKEOUT_SIZE, "yStrikeoutSize")) } : undefined;
    // The weight's own vertical metrics, as readFontWinMetrics reads the face's (its descender written with either sign).
    const vertical = tables.has("vhea") ? { ascent: int16(field("vhea", VHEA_ASCENDER, "vertTypoAscender")), descent: Math.abs(int16(field("vhea", VHEA_DESCENDER, "vertTypoDescender"))) } : undefined;

    return Object.freeze({
        unitsPerEm,
        advances,
        ...(kerning.size ? { kerning } : {}),
        ...(deviceWidths.size ? { deviceWidths } : {}),
        ...(underline && underline.thickness > 0 ? { underline } : {}),
        ...(strikeout && strikeout.thickness > 0 ? { strikeout } : {}),
        ...(ink ? { ink } : {}),
        ...(vertical && vertical.ascent >= 0 ? { vertical } : {}),
    });
}

/**
 * The [code point, glyph id] pairs of the first Unicode cmap subtable in UNICODE_CMAPS order that is format 12 or 4
 * (none without one), leaving out code points mapped to .notdef or past maxp.numGlyphs; errors name `reader`.
 */
export function unicodeGlyphs(field: TableField, field32: TableField, reader: FontReader): Map<number, number> {
    const glyphCount = field("maxp", MAXP_NUM_GLYPHS, "numGlyphs");
    const glyphs = new Map<number, number>();
    const subtables = new Map<number, number>();
    const count = field("cmap", CMAP_TABLES, "numTables");

    for (let index = 0; index < count; index++) {
        const record = CMAP_RECORDS + index * CMAP_RECORD_SIZE;
        const encoding = (field("cmap", record, `record ${index} platformID`) << 16) | field("cmap", record + 2, `record ${index} encodingID`);

        if (!subtables.has(encoding)) {
            subtables.set(encoding, field32("cmap", record + 4, `record ${index} offset`));
        }
    }

    let mapped = 0;
    const addGlyph = (codePoint: number, glyph: number): void => {
        if (++mapped > UNICODE_CODE_POINTS) {
            throw new FontFileError(`the cmap maps more than ${UNICODE_CODE_POINTS} code points`, reader);
        }

        // Glyph 0 is .notdef: the character is missing, as is one mapped past the font's glyphs.
        if (glyph !== 0 && glyph < glyphCount) {
            glyphs.set(codePoint, glyph);
        }
    };

    for (const encoding of UNICODE_CMAPS) {
        const offset = subtables.get(encoding);

        if (offset === undefined) {
            continue;
        }

        const format = field("cmap", offset, "subtable format");

        if (format === 12) {
            const groups = field32("cmap", offset + CMAP12_GROUP_COUNT, "format 12 numGroups");

            for (let index = 0; index < groups; index++) {
                const group = offset + CMAP12_GROUPS + index * CMAP12_GROUP_SIZE;
                const start = field32("cmap", group, `format 12 group ${index} startCharCode`);
                const end = Math.min(field32("cmap", group + 4, `format 12 group ${index} endCharCode`), UNICODE_CODE_POINTS - 1);
                const glyph = field32("cmap", group + 8, `format 12 group ${index} startGlyphID`);

                for (let codePoint = start; codePoint <= end; codePoint++) {
                    addGlyph(codePoint, glyph + codePoint - start);
                }
            }

            break;
        }

        if (format === 4) {
            const segments = field("cmap", offset + CMAP4_SEG_COUNT_X2, "format 4 segCountX2") / 2;
            const ends = offset + CMAP4_END_CODES;
            const starts = ends + 2 * segments + 2; // past the uint16 reservedPad
            const deltas = starts + 2 * segments;
            const rangeOffsets = deltas + 2 * segments;

            for (let index = 0; index < segments; index++) {
                const start = field("cmap", starts + 2 * index, `format 4 segment ${index} startCode`);
                const end = field("cmap", ends + 2 * index, `format 4 segment ${index} endCode`);
                const delta = field("cmap", deltas + 2 * index, `format 4 segment ${index} idDelta`);
                const rangeOffset = field("cmap", rangeOffsets + 2 * index, `format 4 segment ${index} idRangeOffset`);

                for (let codePoint = start; codePoint <= end; codePoint++) {
                    // idRangeOffset counts bytes from its own position into glyphIdArray, where 0 is .notdef; idDelta adds modulo 65536.
                    const indexed = rangeOffset === 0 ? codePoint : field("cmap", rangeOffsets + 2 * index + rangeOffset + 2 * (codePoint - start), `format 4 segment ${index} glyphIdArray entry`);

                    addGlyph(codePoint, rangeOffset !== 0 && indexed === 0 ? 0 : (indexed + delta) & 0xffff);
                }
            }

            break;
        }
    }

    return glyphs;
}

/** A variable font's location in user coordinates, by axis tag: `{ opsz: 36, wght: 400 }`. An axis left out is at its default. */
export type FontVariation = Readonly<Record<string, number>>;

/**
 * A variable font's named instance under the family Windows, so PowerPoint, lists it by: the font's typographic family
 * followed by the STAT names of its location in STAT's axis order, but for an elidable one (Regular) and Bold, which
 * is the bold of the family without it. `weight` is its `wght` (400 without the axis), `variation` its fvar location.
 */
export type VariableInstance = { readonly family: string; readonly weight: number; readonly variation: FontVariation };

// fvar: axesArrayOffset at 4, axisCount at 8, axisSize at 10, instanceCount at 12, instanceSize at 14; an axis record is
// a tag and Fixed min, default and max; an instance record a subfamilyNameID, flags and a Fixed per axis.
const FVAR_AXES_OFFSET = 4;
const FVAR_AXIS_COUNT = 8;
const FVAR_AXIS_SIZE = 10;
const FVAR_INSTANCE_COUNT = 12;
const FVAR_INSTANCE_SIZE = 14;
// STAT: designAxisSize at 4, designAxisCount at 6, Offset32 designAxesOffset at 8, axisValueCount at 12 and Offset32
// offsetToAxisValueOffsets at 14; a design axis record is a tag, a nameID and an axisOrdering; an axis value's flag
// 0x0002 is ELIDABLE_AXIS_VALUE_NAME.
const STAT_ELIDABLE = 0x0002;
// name: count at 2, storage offset at 4, 12-byte records from 6 (platformID, encodingID, languageID, nameID, length, offset).
const NAME_RECORD_SIZE = 12;
const NAME_TYPOGRAPHIC_FAMILY = 16;
const NAME_FAMILY = 1;
const WINDOWS_PLATFORM = 3;
const WINDOWS_ENGLISH = 0x409;
const REGULAR_WEIGHT = 400;
const BOLD_WEIGHT = 700;
const F2DOT14 = 16384;
const FIXED = 65536;

const tagName = (value: number): string => String.fromCharCode(value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
const fixed = (value: number): number => (value | 0) / FIXED;
const f2dot14 = (value: number): number => int16(value) / F2DOT14;

/** fvar's axes in order: tag, min, default and max in user coordinates. */
function fvarAxes(field: TableField, field32: TableField): { tag: string; min: number; default: number; max: number }[] {
    const offset = field("fvar", FVAR_AXES_OFFSET, "axesArrayOffset");
    const size = field("fvar", FVAR_AXIS_SIZE, "axisSize");
    const axes = [];

    for (let index = 0; index < field("fvar", FVAR_AXIS_COUNT, "axisCount"); index++) {
        const record = offset + index * size;

        axes.push({
            tag: tagName(field32("fvar", record, `axis ${index} tag`)),
            min: fixed(field32("fvar", record + 4, `axis ${index} minValue`)),
            default: fixed(field32("fvar", record + 8, `axis ${index} defaultValue`)),
            max: fixed(field32("fvar", record + 12, `axis ${index} maxValue`)),
        });
    }

    return axes;
}

/** A name table string, Windows English first, then any Windows one; "" without either. */
function nameString(field: TableField, nameId: number): string {
    const count = field("name", 2, "count");
    const storage = field("name", 4, "storage offset");
    let found = -1;

    for (let index = 0; index < count; index++) {
        const record = 6 + index * NAME_RECORD_SIZE;

        if (field("name", record, "platformID") !== WINDOWS_PLATFORM || field("name", record + 6, "nameID") !== nameId) {
            continue;
        }

        if (found < 0 || field("name", record + 4, "languageID") === WINDOWS_ENGLISH) {
            found = record;
        }
    }

    if (found < 0) {
        return "";
    }

    const start = storage + field("name", found + 10, "string offset");
    const units: number[] = [];

    for (let at = 0; at + 1 < field("name", found + 8, "string length"); at += 2) {
        units.push(field("name", start + at, "string"));
    }

    return String.fromCharCode(...units);
}

/**
 * The named instances of the variable font at `faceIndex` (fvar), each under the family Windows lists it by
 * (VariableInstance), one per family and weight; empty for a static font or one without STAT or name. Segoe UI
 * Variable's 15 are "Segoe UI Variable Small", "... Text" and "... Display" at 400 and 700, and "... Display Light",
 * "... Display Semibold" and so on at their own weights. Browser-safe: bytes in.
 */
export function readVariableInstances(bytes: Uint8Array, faceIndex = 0): VariableInstance[] {
    const { tables, field, field32 } = sfntTables(bytes, faceIndex, "readVariableInstances");

    if (!tables.has("fvar") || !tables.has("STAT") || !tables.has("name")) {
        return [];
    }

    const axes = fvarAxes(field, field32);
    const base = nameString(field, NAME_TYPOGRAPHIC_FAMILY) || nameString(field, NAME_FAMILY);
    // STAT's axis values of formats 1 to 3: the axis, its order in names, the nominal value and the range it covers.
    const designAxes = field32("STAT", 8, "designAxesOffset");
    const designAxisSize = field("STAT", 4, "designAxisSize");
    const valueOffsets = field32("STAT", 14, "offsetToAxisValueOffsets");
    const values: { tag: string; order: number; name: string; at: number; min: number; max: number }[] = [];

    for (let index = 0; index < field("STAT", 12, "axisValueCount"); index++) {
        const value = valueOffsets + field("STAT", valueOffsets + 2 * index, `axis value ${index} offset`);
        const format = field("STAT", value, `axis value ${index} format`);

        if (format < 1 || format > 3) {
            continue;
        }

        const axis = designAxes + field("STAT", value + 2, `axis value ${index} axisIndex`) * designAxisSize;
        const at = fixed(field32("STAT", value + 8, `axis value ${index} value`));
        // Format 2 covers a range (nominal, min, max); formats 1 and 3 one value.
        const [min, max] = format === 2 ? [fixed(field32("STAT", value + 12, `axis value ${index} rangeMinValue`)), fixed(field32("STAT", value + 16, `axis value ${index} rangeMaxValue`))] : [at, at];
        const elided = (field("STAT", value + 4, `axis value ${index} flags`) & STAT_ELIDABLE) !== 0;

        values.push({
            tag: tagName(field32("STAT", axis, `axis value ${index} axis tag`)),
            order: field("STAT", axis + 6, `axis value ${index} axisOrdering`),
            name: elided ? "" : nameString(field, field("STAT", value + 6, `axis value ${index} valueNameID`)),
            at,
            min,
            max,
        });
    }

    values.sort((left, right) => left.order - right.order);

    const instances: VariableInstance[] = [];
    const offset = field("fvar", FVAR_AXES_OFFSET, "axesArrayOffset") + axes.length * field("fvar", FVAR_AXIS_SIZE, "axisSize");
    const size = field("fvar", FVAR_INSTANCE_SIZE, "instanceSize");

    for (let index = 0; index < field("fvar", FVAR_INSTANCE_COUNT, "instanceCount"); index++) {
        const variation: Record<string, number> = {};

        for (const [axis, { tag }] of axes.entries()) {
            variation[tag] = fixed(field32("fvar", offset + index * size + 4 + 4 * axis, `instance ${index} coordinate ${axis}`));
        }

        const weight = variation.wght ?? REGULAR_WEIGHT;
        const parts = [base];
        // Per axis the value whose range holds the instance with the nearest nominal value.
        const named = new Map<string, { name: string; distance: number }>();

        for (const { tag, name, at, min, max } of values) {
            const where = variation[tag];
            const seen = named.get(tag);

            if (where !== undefined && where >= min && where <= max && (seen === undefined || Math.abs(where - at) < seen.distance)) {
                named.set(tag, { name: tag === "wght" && weight === BOLD_WEIGHT ? "" : name, distance: Math.abs(where - at) });
            }
        }

        for (const { name } of named.values()) {
            if (name) {
                parts.push(name);
            }
        }

        const family = parts.join(" ");

        if (parts.length > 1 && !instances.some(seen => seen.family === family && seen.weight === weight)) {
            instances.push({ family, weight, variation });
        }
    }

    return instances;
}

/**
 * `variation` normalized against `axes` (fvar) and mapped through avar: one F2Dot14-scaled value per axis, in fvar order.
 */
function normalizedLocation(field: TableField, axes: readonly { tag: string; min: number; default: number; max: number }[], variation: FontVariation, hasAvar: boolean): number[] {
    const location: number[] = [];
    let segments = 8;

    for (const [index, axis] of axes.entries()) {
        const at = Math.min(axis.max, Math.max(axis.min, variation[axis.tag] ?? axis.default));
        let normalized = 0;

        if (at < axis.default) {
            normalized = (at - axis.default) / (axis.default - axis.min);
        } else if (at > axis.default) {
            normalized = (at - axis.default) / (axis.max - axis.default);
        }

        if (hasAvar && index < field("avar", 6, "axisCount")) {
            const count = field("avar", segments, `axis ${index} positionMapCount`);
            let previous: [number, number] | undefined;

            for (let map = 0; map < count; map++) {
                const from = f2dot14(field("avar", segments + 2 + 4 * map, "fromCoordinate"));
                const to = f2dot14(field("avar", segments + 4 + 4 * map, "toCoordinate"));

                if (normalized <= from) {
                    normalized = previous === undefined || from === previous[0] ? to : previous[1] + ((normalized - previous[0]) * (to - previous[1])) / (from - previous[0]);
                    break;
                }

                previous = [from, to];
            }

            segments += 2 + 4 * count;
        }

        location.push(normalized);
    }

    return location;
}

/**
 * The HVAR advance delta of `glyph` at `location` (normalizedLocation): its delta set (through the advance width map,
 * else the glyph id) in the item variation store, each region's delta scaled by how far `location` is inside it.
 */
function advanceDelta(field: TableField, field32: TableField, field8: TableField, location: readonly number[], glyph: number): number {
    const store = field32("HVAR", 4, "itemVariationStoreOffset");
    const mapOffset = field32("HVAR", 8, "advanceWidthMappingOffset");
    let outer = 0;
    let inner = glyph;

    if (mapOffset !== 0) {
        const format = field8("HVAR", mapOffset, "map format");
        const entryFormat = field8("HVAR", mapOffset + 1, "map entryFormat");
        const count = format === 0 ? field("HVAR", mapOffset + 2, "mapCount") : field32("HVAR", mapOffset + 2, "mapCount");
        const entrySize = ((entryFormat >> 4) & 3) + 1;
        const innerBits = (entryFormat & 0xf) + 1;
        const at = mapOffset + (format === 0 ? 4 : 6) + Math.min(glyph, count - 1) * entrySize;
        let entry = 0;

        for (let byte = 0; byte < entrySize; byte++) {
            entry = entry * 256 + field8("HVAR", at + byte, "map entry");
        }

        outer = Math.floor(entry / 2 ** innerBits);
        inner = entry % 2 ** innerBits;
    }

    if (outer >= field("HVAR", store + 6, "itemVariationDataCount")) {
        return 0;
    }

    const regions = store + field32("HVAR", store + 2, "variationRegionListOffset");
    const regionAxes = field("HVAR", regions, "region axisCount");
    const data = store + field32("HVAR", store + 8 + 4 * outer, `item variation data ${outer} offset`);

    if (inner >= field("HVAR", data, "itemCount")) {
        return 0;
    }

    const wordDeltaCount = field("HVAR", data + 2, "wordDeltaCount");
    const longWords = (wordDeltaCount & 0x8000) !== 0;
    const words = wordDeltaCount & 0x7fff;
    const regionCount = field("HVAR", data + 4, "regionIndexCount");
    const [wide, narrow] = longWords ? [4, 2] : [2, 1];
    let at = data + 6 + 2 * regionCount + inner * (words * wide + (regionCount - words) * narrow);
    let delta = 0;

    for (let index = 0; index < regionCount; index++) {
        const size = index < words ? wide : narrow;
        let value = size === 4 ? field32("HVAR", at, "delta") | 0 : size === 2 ? int16(field("HVAR", at, "delta")) : (field8("HVAR", at, "delta") << 24) >> 24;
        const region = regions + 4 + field("HVAR", data + 6 + 2 * index, "regionIndex") * regionAxes * 6;

        at += size;

        for (let axis = 0; axis < regionAxes && value !== 0; axis++) {
            const start = f2dot14(field("HVAR", region + axis * 6, "startCoord"));
            const peak = f2dot14(field("HVAR", region + axis * 6 + 2, "peakCoord"));
            const end = f2dot14(field("HVAR", region + axis * 6 + 4, "endCoord"));
            const coordinate = location[axis] ?? 0;

            // An axis the region does not peak on, or a malformed one, leaves the scale as it is.
            if (peak === 0 || start > peak || peak > end || (start < 0 && end > 0) || coordinate === peak) {
                continue;
            }

            if (coordinate <= start || coordinate >= end) {
                value = 0;
            } else {
                value *= coordinate < peak ? (coordinate - start) / (peak - start) : (end - coordinate) / (end - peak);
            }
        }

        delta += value;
    }

    return delta;
}
