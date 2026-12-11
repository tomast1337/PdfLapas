// A font subset for toHtml()'s `embedFonts: "subset"` (#688): the face's own tables with every glyph the deck's
// characters need kept and every other glyph's outline emptied. Glyph ids are kept (no renumbering), so the face's GSUB,
// GPOS, kern, hmtx and vmtx stay valid as they are and shape the same text exactly as the installed face does; only the
// outlines, the cmap and the glyph names shrink. The `subsetter` crate krilla embeds PDF fonts with cannot do this: it
// drops the cmap and the layout tables, which a browser needs (its README: "unusable in any other contexts than PDF").
import { FontFileError, type SfntTable, sfntTables, unicodeGlyphs } from "#src/fontMetrics";

/** The subset's sfnt bytes, or why the face could not be read. */
export type FontSubsetResult = { kind: "font"; bytes: Uint8Array } | { kind: "invalid"; reason: string };

// sfnt: uint32 version, uint16 numTables, searchRange, entrySelector, rangeShift, then 16-byte records (tag, checksum, offset, length).
const SFNT_HEADER_SIZE = 12;
const SFNT_RECORD_SIZE = 16;
const SFNT_TRUETYPE = 0x00010000;
const SFNT_CFF = 0x4f54544f; // OTTO
// head uint32 checkSumAdjustment at 8, which makes the whole file sum to 0xB1B0AFBA; int16 indexToLocFormat at 50.
const HEAD_CHECKSUM_ADJUSTMENT = 8;
const HEAD_INDEX_TO_LOC_FORMAT = 50;
const CHECKSUM_MAGIC = 0xb1b0afba;
const MAXP_NUM_GLYPHS = 4;
// hhea and vhea: uint16 numberOfHMetrics / numOfLongVerMetrics at 34; hmtx and vmtx hold that many 4-byte (advance,
// side bearing) pairs, then a 2-byte side bearing for each glyph after them.
const METRICS_HEADER_LONG_COUNT = 34;
// hdmx: version, int16 numRecords, int32 sizeDeviceRecord, then records of uint8 pixelSize, maxWidth and a width per
// glyph; LTSH: version, numGlyphs, then a uint8 yPel per glyph.
const HDMX_HEADER_SIZE = 8;
const HDMX_RECORD_HEADER_SIZE = 2;
const LTSH_HEADER_SIZE = 4;
// post: a 32-byte header whose version 3.0 says the font has no glyph names.
const POST_HEADER_SIZE = 32;
const POST_VERSION_3 = 0x00030000;
// cmap: version, numTables, one encoding record (Windows, Unicode full repertoire) at 12, then a format 12 subtable of
// 12-byte groups after its 16-byte header.
const CMAP_HEADER_SIZE = 12;
const CMAP12_HEADER_SIZE = 16;
const CMAP12_GROUP_SIZE = 12;
// glyf: int16 numberOfContours (negative for a composite glyph) and the bounding box, then a composite's components:
// uint16 flags and glyphIndex, two arguments and an optional transform each.
const GLYF_HEADER_SIZE = 10;
const ARG_1_AND_2_ARE_WORDS = 0x0001;
const WE_HAVE_A_SCALE = 0x0008;
const MORE_COMPONENTS = 0x0020;
const WE_HAVE_AN_X_AND_Y_SCALE = 0x0040;
const WE_HAVE_A_TWO_BY_TWO = 0x0080;
// A short loca holds offset / 2 in a uint16.
const SHORT_LOCA_LIMIT = 0x1ffff;
// GSUB: uint16 lookupListOffset at 8; a lookup's uint16 lookupType, lookupFlag, subTableCount and the offsets from 6.
const GSUB_LOOKUP_LIST = 8;
const LOOKUP_SUBTABLES = 6;
const EXTENSION_LOOKUP = 7;
// How many times the GSUB closure goes over every lookup: hb-subset's closure stops after a bounded number of stages too,
// and a deck's text never chains substitutions this deep.
const MAX_CLOSURE_PASSES = 16;
// Tables a subset leaves out: a signature no longer matches the bytes.
const DROPPED_TABLES: ReadonlySet<string> = new Set(["DSIG"]);
// CFF (Adobe TN 5176): DICT operators, a 12 escape adding 1200, and the charstring operators (TN 5177) the subroutine
// walk reads.
const CFF_CHARSET = 15;
const CFF_ENCODING = 16;
const CFF_CHARSTRINGS = 17;
const CFF_PRIVATE = 18;
const CFF_SUBRS = 19;
const CFF_FD_ARRAY = 1236;
const CFF_FD_SELECT = 1237;
const CFF_ESCAPE = 12;
const CS_HSTEM = 1;
const CS_VSTEM = 3;
const CS_CALLSUBR = 10;
const CS_RETURN = 11;
const CS_ENDCHAR = 14;
const CS_HSTEMHM = 18;
const CS_HINTMASK = 19;
const CS_CNTRMASK = 20;
const CS_VSTEMHM = 23;
const CS_SHORTINT = 28;
const CS_CALLGSUBR = 29;
const CS_FIXED = 255;
// Type 2 charstrings nest subroutine calls at most 10 deep (TN 5177, Appendix B).
const MAX_SUBR_DEPTH = 10;
// A charstring that runs more operators than this is not a font's: the walk stops, and every subroutine is kept.
const MAX_CHARSTRING_OPERATORS = 65_536;

/** A bounds-checked big-endian reader over one table; reading past it throws FontFileError naming the table. */
function tableReader(data: Uint8Array, tag: string) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const check = (at: number, size: number) => {
        if (!Number.isInteger(at) || at < 0 || at + size > data.byteLength) {
            throw new FontFileError(`the ${tag} table is ${data.byteLength} bytes, too short to read ${size} bytes at ${at}`, "subsetFont");
        }
    };

    return {
        u8: (at: number) => {
            check(at, 1);

            return view.getUint8(at);
        },
        u16: (at: number) => {
            check(at, 2);

            return view.getUint16(at);
        },
        i16: (at: number) => {
            check(at, 2);

            return view.getInt16(at);
        },
        u32: (at: number) => {
            check(at, 4);

            return view.getUint32(at);
        },
        i32: (at: number) => {
            check(at, 4);

            return view.getInt32(at);
        },
        slice: (start: number, end: number) => {
            check(start, end - start);

            return data.subarray(start, end);
        },
        length: data.byteLength,
    };
}

type TableReader = ReturnType<typeof tableReader>;

/** The glyphs of an OpenType Coverage table at `at`, in coverage index order. */
function coverageGlyphs(table: TableReader, at: number): number[] {
    const glyphs: number[] = [];
    const format = table.u16(at);
    const count = table.u16(at + 2);

    if (format === 1) {
        for (let index = 0; index < count; index++) {
            glyphs.push(table.u16(at + 4 + 2 * index));
        }
    } else if (format === 2) {
        for (let index = 0; index < count; index++) {
            const range = at + 4 + 6 * index;
            const end = table.u16(range + 2);

            for (let glyph = table.u16(range); glyph <= end; glyph++) {
                glyphs.push(glyph);
            }
        }
    } else {
        throw new FontFileError(`the GSUB table has a coverage of unknown format ${format}`, "subsetFont");
    }

    return glyphs;
}

/**
 * Adds to `glyphs` every glyph a GSUB lookup can turn them into, until no lookup adds one: single, multiple, alternate,
 * ligature and reverse chaining substitutions, each applied as if its context matched, so the set holds every glyph the
 * shaper can reach from the deck's characters (a superset where contexts would not match). Contextual lookups only call
 * others, which the pass applies anyway.
 */
function gsubClosure(gsub: TableReader, glyphs: Set<number>): void {
    const lookupList = gsub.u16(GSUB_LOOKUP_LIST);
    const lookupCount = gsub.u16(lookupList);
    const subtables: { type: number; at: number }[] = [];

    for (let lookup = 0; lookup < lookupCount; lookup++) {
        const at = lookupList + gsub.u16(lookupList + 2 + 2 * lookup);
        const type = gsub.u16(at);
        const count = gsub.u16(at + 4);

        for (let index = 0; index < count; index++) {
            const subtable = at + gsub.u16(at + LOOKUP_SUBTABLES + 2 * index);

            // An extension subtable holds the real type and a 32-bit offset from itself.
            subtables.push(type === EXTENSION_LOOKUP ? { type: gsub.u16(subtable + 2), at: subtable + gsub.u32(subtable + 4) } : { type, at: subtable });
        }
    }

    for (let pass = 0; pass < MAX_CLOSURE_PASSES; pass++) {
        const before = glyphs.size;

        for (const { type, at } of subtables) {
            // Contextual lookups (5, 6) only call other lookups.
            if (type < 1 || (type > 4 && type !== 8)) {
                continue;
            }

            const format = gsub.u16(at);
            const covered = coverageGlyphs(gsub, at + gsub.u16(at + 2));

            for (const [index, glyph] of covered.entries()) {
                if (!glyphs.has(glyph)) {
                    continue;
                }

                if (type === 1 && format === 1) {
                    glyphs.add((glyph + gsub.i16(at + 4)) & 0xffff);
                } else if (type === 1 && format === 2) {
                    glyphs.add(gsub.u16(at + 6 + 2 * index));
                } else if (type === 2 || type === 3) {
                    // A Sequence (multiple) or AlternateSet: uint16 count, then the glyphs.
                    const set = at + gsub.u16(at + 6 + 2 * index);
                    const count = gsub.u16(set);

                    for (let item = 0; item < count; item++) {
                        glyphs.add(gsub.u16(set + 2 + 2 * item));
                    }
                } else if (type === 4) {
                    // A LigatureSet of Ligatures: uint16 ligatureGlyph, componentCount, then the components after the first.
                    const set = at + gsub.u16(at + 6 + 2 * index);
                    const count = gsub.u16(set);

                    for (let item = 0; item < count; item++) {
                        const ligature = set + gsub.u16(set + 2 + 2 * item);
                        const components = gsub.u16(ligature + 2);
                        let all = true;

                        for (let component = 1; component < components; component++) {
                            all &&= glyphs.has(gsub.u16(ligature + 2 + 2 * component));
                        }

                        if (all) {
                            glyphs.add(gsub.u16(ligature));
                        }
                    }
                } else if (type === 8) {
                    // Backtrack and lookahead coverage offsets, then the substitutes by coverage index.
                    const backtrack = gsub.u16(at + 4);
                    const lookahead = gsub.u16(at + 6 + 2 * backtrack);

                    glyphs.add(gsub.u16(at + 10 + 2 * backtrack + 2 * lookahead + 2 * index));
                }
            }
        }

        if (glyphs.size === before) {
            return;
        }
    }
}

/** Adds the components of the composite glyphs among `glyphs` (and theirs) to it. */
function glyfClosure(glyf: TableReader, loca: (glyph: number) => readonly [number, number], glyphs: Set<number>): void {
    const pending = [...glyphs];

    for (let glyph = pending.pop(); glyph !== undefined; glyph = pending.pop()) {
        const [start, end] = loca(glyph);

        if (end <= start || glyf.i16(start) >= 0) {
            continue;
        }

        let at = start + GLYF_HEADER_SIZE;
        let flags = MORE_COMPONENTS;

        while (flags & MORE_COMPONENTS) {
            flags = glyf.u16(at);
            const component = glyf.u16(at + 2);

            at += 4 + (flags & ARG_1_AND_2_ARE_WORDS ? 4 : 2);
            at += flags & WE_HAVE_A_SCALE ? 2 : flags & WE_HAVE_AN_X_AND_Y_SCALE ? 4 : flags & WE_HAVE_A_TWO_BY_TWO ? 8 : 0;

            if (!glyphs.has(component)) {
                glyphs.add(component);
                pending.push(component);
            }
        }
    }
}

/** A CFF INDEX at `at`: where it ends and the [start, end) of each item. */
function cffIndex(cff: TableReader, at: number): { end: number; items: (readonly [number, number])[] } {
    const count = cff.u16(at);

    if (count === 0) {
        return { end: at + 2, items: [] };
    }

    const offSize = cff.u8(at + 2);

    if (offSize < 1 || offSize > 4) {
        throw new FontFileError(`the CFF table has an INDEX with offSize ${offSize}`, "subsetFont");
    }

    const offset = (index: number) => {
        let value = 0;

        for (let byte = 0; byte < offSize; byte++) {
            value = value * 256 + cff.u8(at + 3 + index * offSize + byte);
        }

        return value;
    };
    // Offsets count from the byte before the data.
    const data = at + 2 + (count + 1) * offSize;
    const items: (readonly [number, number])[] = [];

    for (let index = 0; index < count; index++) {
        const [start, end] = [data + offset(index), data + offset(index + 1)];

        if (end < start) {
            throw new FontFileError(`the CFF table has an INDEX whose item ${index} ends before it starts`, "subsetFont");
        }

        items.push([start, end]);
    }

    const end = data + offset(count);

    cff.slice(data, end);

    return { end, items };
}

/** A CFF INDEX of `items`, with the smallest offSize that holds its offsets. */
function writeCffIndex(items: readonly Uint8Array[]): Uint8Array {
    if (items.length === 0) {
        return new Uint8Array(2);
    }

    let size = 1;

    for (const item of items) {
        size += item.byteLength;
    }

    const offSize = size < 0x100 ? 1 : size < 0x10000 ? 2 : size < 0x1000000 ? 3 : 4;
    const data = 3 + (items.length + 1) * offSize;
    const out = new Uint8Array(data + size - 1);
    const writeOffset = (index: number, value: number) => {
        for (let byte = offSize - 1; byte >= 0; byte--) {
            out[3 + index * offSize + byte] = value & 0xff;
            value = Math.floor(value / 256);
        }
    };
    let offset = 1;

    out[0] = items.length >> 8;
    out[1] = items.length & 0xff;
    out[2] = offSize;

    for (const [index, item] of items.entries()) {
        writeOffset(index, offset);
        out.set(item, data + offset - 1);
        offset += item.byteLength;
    }

    writeOffset(items.length, offset);

    return out;
}

/** A CFF DICT entry: its operator (an escaped one plus 1200), its operands' bytes and their integer values (NaN for a real). */
type CffDictEntry = { op: number; raw: Uint8Array; values: number[] };

/** The entries of the CFF DICT in `[start, end)`. */
function cffDict(cff: TableReader, start: number, end: number): CffDictEntry[] {
    const entries: CffDictEntry[] = [];
    let operands = start;
    let values: number[] = [];
    let at = start;

    while (at < end) {
        const b0 = cff.u8(at);

        if (b0 <= 21) {
            const op = b0 === CFF_ESCAPE ? 1200 + cff.u8(at + 1) : b0;

            entries.push({ op, raw: cff.slice(operands, at), values });
            at += b0 === CFF_ESCAPE ? 2 : 1;
            operands = at;
            values = [];
        } else if (b0 === 28) {
            values.push(cff.i16(at + 1));
            at += 3;
        } else if (b0 === 29) {
            values.push(cff.i32(at + 1));
            at += 5;
        } else if (b0 === 30) {
            // A real: nibbles up to an 0xf one.
            at++;

            while ((cff.u8(at) & 0x0f) !== 0x0f && (cff.u8(at) & 0xf0) !== 0xf0) {
                at++;
            }

            at++;
            values.push(Number.NaN);
        } else if (b0 >= 32 && b0 <= 246) {
            values.push(b0 - 139);
            at++;
        } else if (b0 >= 247 && b0 <= 250) {
            values.push((b0 - 247) * 256 + cff.u8(at + 1) + 108);
            at += 2;
        } else if (b0 >= 251 && b0 <= 254) {
            values.push(-(b0 - 251) * 256 - cff.u8(at + 1) - 108);
            at += 2;
        } else {
            throw new FontFileError(`the CFF table has a DICT with the reserved byte ${b0}`, "subsetFont");
        }
    }

    return entries;
}

/** The `count` integer operands of `op` in `dict`, which must be integers; empty when `op` is absent. */
function dictOperands(dict: readonly CffDictEntry[], op: number, count: number): number[] {
    const entry = dict.find(candidate => candidate.op === op);

    if (entry === undefined) {
        return [];
    }

    if (entry.values.length !== count || entry.values.some(value => !Number.isInteger(value) || value < 0)) {
        throw new FontFileError(`the CFF table's DICT operator ${op} does not have ${count} offsets`, "subsetFont");
    }

    return entry.values;
}

/** `dict` written again with the operands of the operators in `replaced`, each as a 5-byte integer so its size does not depend on them. */
function writeCffDict(dict: readonly CffDictEntry[], replaced: ReadonlyMap<number, readonly number[]>): Uint8Array {
    const parts: number[] = [];

    for (const entry of dict) {
        const values = replaced.get(entry.op);

        if (values === undefined) {
            parts.push(...entry.raw);
        } else {
            for (const value of values) {
                parts.push(29, (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
            }
        }

        parts.push(...(entry.op >= 1200 ? [CFF_ESCAPE, entry.op - 1200] : [entry.op]));
    }

    return Uint8Array.from(parts);
}

/** The bias a Type 2 charstring adds to a subroutine number (TN 5177, 4.7). */
function subrBias(count: number): number {
    return count < 1240 ? 107 : count < 33900 ? 1131 : 32768;
}

/**
 * Marks the subroutines the charstring `[start, end)` calls, directly or through others, in `usedGlobal` and
 * `usedLocal`; "unknown" when a subroutine number cannot be followed (computed by arithmetic operators, out of range,
 * or nested past the limit), and the caller keeps them all.
 */
function markSubrs(cff: TableReader, charstring: readonly [number, number], subrs: { global: readonly (readonly [number, number])[]; local: readonly (readonly [number, number])[] }, used: { global: Set<number>; local: Set<number> }): "ok" | "unknown" {
    const stack: number[] = [];
    let stems = 0;
    let operators = 0;
    // A recursive walk: subroutines call subroutines, and the stem count runs on across them. "return" ends a
    // subroutine, "end" the glyph (endchar).
    const run = ([start, end]: readonly [number, number], depth: number): "return" | "end" | "unknown" => {
        let at = start;

        while (at < end) {
            const b0 = cff.u8(at);

            if (++operators > MAX_CHARSTRING_OPERATORS) {
                return "unknown";
            }

            if (b0 === CS_SHORTINT) {
                stack.push(cff.i16(at + 1));
                at += 3;
            } else if (b0 >= 32 && b0 <= 246) {
                stack.push(b0 - 139);
                at++;
            } else if (b0 >= 247 && b0 <= 250) {
                stack.push((b0 - 247) * 256 + cff.u8(at + 1) + 108);
                at += 2;
            } else if (b0 >= 251 && b0 <= 254) {
                stack.push(-(b0 - 251) * 256 - cff.u8(at + 1) - 108);
                at += 2;
            } else if (b0 === CS_FIXED) {
                stack.push(cff.i32(at + 1) / 65536);
                at += 5;
            } else if (b0 === CS_CALLSUBR || b0 === CS_CALLGSUBR) {
                const list = b0 === CS_CALLSUBR ? subrs.local : subrs.global;
                const number = (stack.pop() ?? Number.NaN) + subrBias(list.length);
                const subr = list[number];

                if (!Number.isInteger(number) || subr === undefined || depth >= MAX_SUBR_DEPTH) {
                    return "unknown";
                }

                (b0 === CS_CALLSUBR ? used.local : used.global).add(number);
                const result = run(subr, depth + 1);

                if (result !== "return") {
                    return result;
                }

                at++;
            } else if (b0 === CS_RETURN) {
                return "return";
            } else if (b0 === CS_ENDCHAR) {
                return "end";
            } else if (b0 === CS_HSTEM || b0 === CS_VSTEM || b0 === CS_HSTEMHM || b0 === CS_VSTEMHM) {
                stems += stack.length >> 1;
                stack.length = 0;
                at++;
            } else if (b0 === CS_HINTMASK || b0 === CS_CNTRMASK) {
                // Operands before the first mask are an implied vstemhm; the mask has a bit per stem.
                stems += stack.length >> 1;
                stack.length = 0;
                at += 1 + ((stems + 7) >> 3);
            } else if (b0 === CFF_ESCAPE) {
                // flex and hflex draw; the arithmetic operators compute values the walk does not follow.
                if (cff.u8(at + 1) < 34) {
                    return "unknown";
                }

                stack.length = 0;
                at += 2;
            } else {
                stack.length = 0;
                at++;
            }
        }

        return "return";
    };

    return run(charstring, 0) === "unknown" ? "unknown" : "ok";
}

/** The CFF table with the outlines of the glyphs not in `glyphs` emptied, and the subroutines only they called. */
function subsetCff(cff: TableReader, glyphs: ReadonlySet<number>): Uint8Array {
    const headerSize = cff.u8(2);
    const names = cffIndex(cff, headerSize);
    const topDicts = cffIndex(cff, names.end);
    const strings = cffIndex(cff, topDicts.end);
    const globalSubrs = cffIndex(cff, strings.end);
    const [topDictRange] = topDicts.items;

    if (topDictRange === undefined || topDicts.items.length !== 1) {
        throw new FontFileError(`the CFF table holds ${topDicts.items.length} fonts, not one`, "subsetFont");
    }

    const topDict = cffDict(cff, ...topDictRange);
    const [charStringsAt] = dictOperands(topDict, CFF_CHARSTRINGS, 1);

    if (charStringsAt === undefined) {
        throw new FontFileError("the CFF table has no CharStrings", "subsetFont");
    }

    const charStrings = cffIndex(cff, charStringsAt).items;
    const glyphCount = charStrings.length;
    // A Private DICT and its local subroutines, as [dict entries, its subroutines' ranges].
    const privateDict = (size: number, at: number) => {
        const dict = cffDict(cff, at, at + size);
        const [subrsOffset] = dictOperands(dict, CFF_SUBRS, 1);

        return { dict, subrs: subrsOffset === undefined ? [] : cffIndex(cff, at + subrsOffset).items };
    };
    const [fdArrayAt] = dictOperands(topDict, CFF_FD_ARRAY, 1);
    const [fdSelectAt] = dictOperands(topDict, CFF_FD_SELECT, 1);
    const topPrivate = dictOperands(topDict, CFF_PRIVATE, 2);
    // A CID-keyed font's Font DICTs each with its Private DICT; a name-keyed font has the Top DICT's alone.
    const fonts: { dict: CffDictEntry[]; private: ReturnType<typeof privateDict> | undefined }[] = [];

    if (fdArrayAt !== undefined) {
        for (const range of cffIndex(cff, fdArrayAt).items) {
            const dict = cffDict(cff, ...range);
            const own = dictOperands(dict, CFF_PRIVATE, 2);

            fonts.push({ dict, private: own.length === 0 ? undefined : privateDict(own[0] ?? 0, own[1] ?? 0) });
        }
    } else {
        fonts.push({ dict: [], private: topPrivate.length === 0 ? undefined : privateDict(topPrivate[0] ?? 0, topPrivate[1] ?? 0) });
    }

    // FDSelect: which Font DICT each glyph uses (format 0: a byte per glyph; format 3: ranges and a sentinel).
    let fdSelect: Uint8Array = new Uint8Array(0);
    const fdOf = (glyph: number): number => {
        if (fdSelectAt === undefined) {
            return 0;
        }

        const format = cff.u8(fdSelectAt);

        if (format === 0) {
            return cff.u8(fdSelectAt + 1 + glyph);
        }

        const ranges = cff.u16(fdSelectAt + 1);
        let fd = 0;

        for (let range = 0; range < ranges && cff.u16(fdSelectAt + 3 + 3 * range) <= glyph; range++) {
            fd = cff.u8(fdSelectAt + 5 + 3 * range);
        }

        return fd;
    };

    if (fdSelectAt !== undefined) {
        const format = cff.u8(fdSelectAt);

        if (format !== 0 && format !== 3) {
            throw new FontFileError(`the CFF table has an FDSelect of unknown format ${format}`, "subsetFont");
        }

        fdSelect = cff.slice(fdSelectAt, fdSelectAt + (format === 0 ? 1 + glyphCount : 5 + 3 * cff.u16(fdSelectAt + 1)));
    }

    // The subroutines the kept glyphs call; all of them when one call cannot be followed.
    const usedGlobal = new Set<number>();
    const usedLocal = fonts.map(() => new Set<number>());
    let keepAll = false;

    for (const glyph of glyphs) {
        const charstring = charStrings[glyph];
        const fd = fdOf(glyph);
        const local = usedLocal[fd];

        if (charstring === undefined || local === undefined) {
            continue;
        }

        if (markSubrs(cff, charstring, { global: globalSubrs.items, local: fonts[fd]?.private?.subrs ?? [] }, { global: usedGlobal, local }) === "unknown") {
            keepAll = true;
            break;
        }
    }

    // An unused subroutine becomes a bare return and an unused glyph a bare endchar, keeping every number in place.
    const RETURN = Uint8Array.of(CS_RETURN);
    const ENDCHAR = Uint8Array.of(CS_ENDCHAR);
    const kept = (items: readonly (readonly [number, number])[], used: ReadonlySet<number>, empty: Uint8Array) => items.map(([start, end], index) => (keepAll || used.has(index) ? cff.slice(start, end) : empty));
    // Predefined charsets (0 to 2) and encodings (0, 1) have no data; the others are copied whole.
    const [charsetAt = 0] = dictOperands(topDict, CFF_CHARSET, 1);
    const [encodingAt = 0] = dictOperands(topDict, CFF_ENCODING, 1);
    let charset: Uint8Array = new Uint8Array(0);
    let encoding: Uint8Array = new Uint8Array(0);

    if (charsetAt > 2) {
        const format = cff.u8(charsetAt);
        let end = charsetAt + 1;

        if (format === 0) {
            end += 2 * (glyphCount - 1);
        } else if (format === 1 || format === 2) {
            for (let covered = 1; covered < glyphCount;) {
                covered += 1 + (format === 1 ? cff.u8(end + 2) : cff.u16(end + 2));
                end += format === 1 ? 3 : 4;
            }
        } else {
            throw new FontFileError(`the CFF table has a charset of unknown format ${format}`, "subsetFont");
        }

        charset = cff.slice(charsetAt, end);
    }

    if (encodingAt > 1) {
        const format = cff.u8(encodingAt);
        let end = encodingAt + 2 + ((format & 0x7f) === 0 ? cff.u8(encodingAt + 1) : 2 * cff.u8(encodingAt + 1));

        if (format & 0x80) {
            end += 1 + 3 * cff.u8(end);
        }

        encoding = cff.slice(encodingAt, end);
    }

    const globalSubrsOut = writeCffIndex(kept(globalSubrs.items, usedGlobal, RETURN));
    const charStringsOut = writeCffIndex(kept(charStrings, glyphs, ENDCHAR));
    // Each Private DICT followed by its subroutines, which its Subrs operand points just past it at; `dictSizes` are
    // the DICTs' own sizes, which the Private operands give.
    const privates: Uint8Array[] = [];
    const dictSizes: number[] = [];

    for (const [fd, font] of fonts.entries()) {
        if (font.private === undefined) {
            privates.push(new Uint8Array(0));
            dictSizes.push(0);
            continue;
        }

        const hasSubrs = font.private.dict.some(entry => entry.op === CFF_SUBRS);
        const size = writeCffDict(font.private.dict, new Map([[CFF_SUBRS, [0]]])).byteLength;
        const dict = writeCffDict(font.private.dict, new Map([[CFF_SUBRS, [size]]]));
        const subrs = hasSubrs ? writeCffIndex(kept(font.private.subrs, usedLocal[fd] ?? new Set(), RETURN)) : new Uint8Array(0);

        privates.push(concat([dict, subrs]));
        dictSizes.push(size);
    }

    // The Top DICT's offsets are 5-byte integers, so its size is known before them; then each part's place follows.
    const topReplaced = (at: { charset: number; encoding: number; charStrings: number; fdSelect: number; fdArray: number; private: number }) =>
        new Map<number, readonly number[]>([
            ...(charsetAt > 2 ? [[CFF_CHARSET, [at.charset]] as const] : []),
            ...(encodingAt > 1 ? [[CFF_ENCODING, [at.encoding]] as const] : []),
            [CFF_CHARSTRINGS, [at.charStrings]],
            ...(fdSelectAt !== undefined ? [[CFF_FD_SELECT, [at.fdSelect]] as const] : []),
            ...(fdArrayAt !== undefined ? [[CFF_FD_ARRAY, [at.fdArray]] as const] : []),
            ...(fdArrayAt === undefined && topPrivate.length > 0 ? [[CFF_PRIVATE, [dictSizes[0] ?? 0, at.private]] as const] : []),
        ]);
    const topDictSize = writeCffIndex([writeCffDict(topDict, topReplaced({ charset: 0, encoding: 0, charStrings: 0, fdSelect: 0, fdArray: 0, private: 0 }))]).byteLength;
    const header = cff.slice(0, headerSize);
    const nameIndex = cff.slice(headerSize, names.end);
    const stringIndex = cff.slice(topDicts.end, strings.end);
    const charsetAtOut = headerSize + nameIndex.byteLength + topDictSize + stringIndex.byteLength + globalSubrsOut.byteLength;
    const encodingAtOut = charsetAtOut + charset.byteLength;
    const fdSelectAtOut = encodingAtOut + encoding.byteLength;
    const charStringsAtOut = fdSelectAtOut + fdSelect.byteLength;
    const fdArrayAtOut = charStringsAtOut + charStringsOut.byteLength;
    // The Font DICTs point at the Private DICTs after them; with 5-byte operands their size is known first.
    const fontDicts = (privateAt: number) => {
        const dicts: Uint8Array[] = [];
        let at = privateAt;

        for (const [fd, font] of fonts.entries()) {
            const size = privates[fd]?.byteLength ?? 0;

            dicts.push(writeCffDict(font.dict, font.private === undefined ? new Map() : new Map([[CFF_PRIVATE, [dictSizes[fd] ?? 0, at]]])));
            at += size;
        }

        return writeCffIndex(dicts);
    };
    const fdArrayOut = fdArrayAt === undefined ? new Uint8Array(0) : fontDicts(0);
    const privatesAt = fdArrayAtOut + fdArrayOut.byteLength;
    const topDictOut = writeCffIndex([writeCffDict(topDict, topReplaced({ charset: charsetAtOut, encoding: encodingAtOut, charStrings: charStringsAtOut, fdSelect: fdSelectAtOut, fdArray: fdArrayAtOut, private: privatesAt }))]);
    const parts = [header, nameIndex, topDictOut, stringIndex, globalSubrsOut, charset, encoding, fdSelect, charStringsOut, fdArrayAt === undefined ? new Uint8Array(0) : fontDicts(privatesAt), ...privates];

    return concat(parts);
}

/** The byte arrays one after another. */
function concat(parts: readonly Uint8Array[]): Uint8Array {
    let size = 0;

    for (const part of parts) {
        size += part.byteLength;
    }

    const out = new Uint8Array(size);
    let at = 0;

    for (const part of parts) {
        out.set(part, at);
        at += part.byteLength;
    }

    return out;
}

/** A cmap of one format 12 subtable (Windows, Unicode full repertoire) mapping `characters`, sorted by code point. */
function writeCmap(characters: readonly (readonly [number, number])[]): Uint8Array {
    // Consecutive code points on consecutive glyphs share a group.
    const groups: [number, number, number][] = [];

    for (const [codePoint, glyph] of characters) {
        const last = groups.at(-1);

        if (last !== undefined && last[1] + 1 === codePoint && last[2] + codePoint - last[0] === glyph) {
            last[1] = codePoint;
        } else {
            groups.push([codePoint, codePoint, glyph]);
        }
    }

    const length = CMAP12_HEADER_SIZE + CMAP12_GROUP_SIZE * groups.length;
    const out = new Uint8Array(CMAP_HEADER_SIZE + length);
    const view = new DataView(out.buffer);

    view.setUint16(2, 1); // numTables
    view.setUint16(4, 3); // platformID: Windows
    view.setUint16(6, 10); // encodingID: Unicode full repertoire
    view.setUint32(8, CMAP_HEADER_SIZE);
    view.setUint16(CMAP_HEADER_SIZE, 12); // format
    view.setUint32(CMAP_HEADER_SIZE + 4, length);
    view.setUint32(CMAP_HEADER_SIZE + 12, groups.length);

    for (const [index, [start, end, glyph]] of groups.entries()) {
        const at = CMAP_HEADER_SIZE + CMAP12_HEADER_SIZE + CMAP12_GROUP_SIZE * index;

        view.setUint32(at, start);
        view.setUint32(at + 4, end);
        view.setUint32(at + 8, glyph);
    }

    return out;
}

/** An sfnt file of `tables` (sorted by tag, each padded to 4 bytes), its checksums and head.checkSumAdjustment set. */
function writeSfnt(version: number, tables: ReadonlyMap<string, Uint8Array>): Uint8Array {
    const tags = [...tables.keys()].sort();
    const checksum = (data: Uint8Array) => {
        let sum = 0;

        for (let at = 0; at < data.byteLength; at += 4) {
            sum = (sum + (((data[at] ?? 0) << 24) | ((data[at + 1] ?? 0) << 16) | ((data[at + 2] ?? 0) << 8) | (data[at + 3] ?? 0))) >>> 0;
        }

        return sum;
    };
    let size = SFNT_HEADER_SIZE + SFNT_RECORD_SIZE * tags.length;

    for (const tag of tags) {
        size += ((tables.get(tag)?.byteLength ?? 0) + 3) & ~3;
    }

    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    // searchRange is 16 times the largest power of two not above numTables; entrySelector its log2.
    const selector = Math.floor(Math.log2(Math.max(1, tags.length)));
    let at = SFNT_HEADER_SIZE + SFNT_RECORD_SIZE * tags.length;
    let headAt = -1;

    view.setUint32(0, version);
    view.setUint16(4, tags.length);
    view.setUint16(6, 16 << selector);
    view.setUint16(8, selector);
    view.setUint16(10, tags.length * 16 - (16 << selector));

    for (const [index, tag] of tags.entries()) {
        const data = tables.get(tag) ?? new Uint8Array(0);
        const record = SFNT_HEADER_SIZE + SFNT_RECORD_SIZE * index;

        for (let char = 0; char < 4; char++) {
            view.setUint8(record + char, tag.charCodeAt(char));
        }

        out.set(data, at);

        if (tag === "head") {
            headAt = at;
            view.setUint32(at + HEAD_CHECKSUM_ADJUSTMENT, 0);
        }

        view.setUint32(record + 4, checksum(out.subarray(at, at + ((data.byteLength + 3) & ~3))));
        view.setUint32(record + 8, at);
        view.setUint32(record + 12, data.byteLength);
        at += (data.byteLength + 3) & ~3;
    }

    if (headAt >= 0) {
        view.setUint32(headAt + HEAD_CHECKSUM_ADJUSTMENT, (CHECKSUM_MAGIC - checksum(out)) >>> 0);
    }

    return out;
}

/**
 * The face at `faceIndex` of `bytes` (a font or a collection) as a standalone font: with `codePoints`, a subset that
 * keeps every glyph those characters reach through the cmap, GSUB and composite glyphs, glyph ids unchanged; with
 * "whole", every glyph (a face whose licence forbids subsetting). The same input gives the same bytes. The bytes are
 * untrusted: every read is bounds-checked, and a face that cannot be read is "invalid", naming what is wrong.
 */
export function subsetFont(bytes: Uint8Array, faceIndex: number, codePoints: Iterable<number> | "whole"): FontSubsetResult {
    try {
        const { tables, field, field32 } = sfntTables(bytes, faceIndex, "subsetFont");
        const read = (tag: string, entry: SfntTable) => {
            if (entry.offset + entry.length > bytes.byteLength) {
                throw new FontFileError(`the ${tag} table runs past the end of the ${bytes.byteLength}-byte file; the font is truncated`, "subsetFont");
            }

            return tableReader(bytes.subarray(entry.offset, entry.offset + entry.length), tag);
        };
        const readers = new Map<string, TableReader>();

        for (const [tag, entry] of tables) {
            if (!DROPPED_TABLES.has(tag)) {
                readers.set(tag, read(tag, entry));
            }
        }

        const glyf = readers.get("glyf");
        const cff = readers.get("CFF ");

        if (glyf === undefined && cff === undefined) {
            throw new FontFileError("the font has neither TrueType (glyf) nor CFF outlines", "subsetFont");
        }

        const out = new Map<string, Uint8Array>();

        for (const [tag, reader] of readers) {
            out.set(tag, reader.slice(0, reader.length));
        }

        if (codePoints === "whole") {
            return { kind: "font", bytes: writeSfnt(glyf !== undefined ? SFNT_TRUETYPE : SFNT_CFF, out) };
        }

        const glyphCount = field("maxp", MAXP_NUM_GLYPHS, "numGlyphs");
        const wanted = new Set(codePoints);
        const characters: [number, number][] = [];
        const glyphs = new Set<number>([0]);

        for (const [codePoint, glyph] of unicodeGlyphs(field, field32, "subsetFont")) {
            if (wanted.has(codePoint)) {
                characters.push([codePoint, glyph]);
                glyphs.add(glyph);
            }
        }

        characters.sort((a, b) => a[0] - b[0]);
        const gsub = readers.get("GSUB");

        if (gsub !== undefined) {
            gsubClosure(gsub, glyphs);
        }

        out.set("cmap", writeCmap(characters));
        const post = readers.get("post");

        if (post !== undefined && post.length >= POST_HEADER_SIZE) {
            const header = Uint8Array.from(post.slice(0, POST_HEADER_SIZE));

            new DataView(header.buffer).setUint32(0, POST_VERSION_3);
            out.set("post", header);
        }

        if (glyf !== undefined) {
            const loca = readers.get("loca");
            const head = readers.get("head");

            if (loca === undefined || head === undefined) {
                throw new FontFileError("the font has a glyf table but no loca or head table", "subsetFont");
            }

            const longOffsets = head.i16(HEAD_INDEX_TO_LOC_FORMAT) !== 0;
            const glyphRange = (glyph: number): readonly [number, number] => (longOffsets ? [loca.u32(4 * glyph), loca.u32(4 * glyph + 4)] : [2 * loca.u16(2 * glyph), 2 * loca.u16(2 * glyph + 2)]);

            glyfClosure(glyf, glyphRange, glyphs);
            // Each kept glyph padded to 4 bytes, the others empty; loca short when the offsets fit.
            const outlines: Uint8Array[] = [];
            const offsets: number[] = [0];
            let size = 0;

            for (let glyph = 0; glyph < glyphCount; glyph++) {
                if (glyphs.has(glyph)) {
                    const [start, end] = glyphRange(glyph);
                    const outline = end > start ? glyf.slice(start, end) : new Uint8Array(0);
                    const padded = new Uint8Array((outline.byteLength + 3) & ~3);

                    padded.set(outline);
                    outlines.push(padded);
                    size += padded.byteLength;
                }

                offsets.push(size);
            }

            const short = size <= SHORT_LOCA_LIMIT;
            const locaOut = new Uint8Array(offsets.length * (short ? 2 : 4));
            const locaView = new DataView(locaOut.buffer);

            for (const [index, offset] of offsets.entries()) {
                if (short) {
                    locaView.setUint16(2 * index, offset / 2);
                } else {
                    locaView.setUint32(4 * index, offset);
                }
            }

            const headOut = Uint8Array.from(head.slice(0, head.length));

            new DataView(headOut.buffer).setInt16(HEAD_INDEX_TO_LOC_FORMAT, short ? 0 : 1);
            out.set("glyf", concat(outlines));
            out.set("loca", locaOut);
            out.set("head", headOut);
        } else if (cff !== undefined) {
            out.set("CFF ", subsetCff(cff, glyphs));
        }

        // The per-glyph metrics of the glyphs not kept, zeroed: no text reaches them, and runs of zeros deflate to
        // almost nothing in the WOFF (a CJK face's hmtx and vmtx were a fifth of its subset). Glyph ids stay. The last
        // long metric stays too, as the glyphs after it take its advance.
        for (const [tag, metricsHeader] of [
            ["hmtx", "hhea"],
            ["vmtx", "vhea"],
        ] as const) {
            const metrics = readers.get(tag);
            const header = readers.get(metricsHeader);

            if (metrics === undefined || header === undefined) {
                continue;
            }

            const longMetrics = header.u16(METRICS_HEADER_LONG_COUNT);
            const trimmed = Uint8Array.from(metrics.slice(0, metrics.length));

            for (let glyph = 0; glyph < glyphCount; glyph++) {
                const [at, size] = glyph < longMetrics ? [4 * glyph, 4] : [4 * longMetrics + 2 * (glyph - longMetrics), 2];

                if (!glyphs.has(glyph) && glyph !== longMetrics - 1 && at + size <= trimmed.length) {
                    trimmed.fill(0, at, at + size);
                }
            }

            out.set(tag, trimmed);
        }

        // hdmx's device widths (a byte per glyph in each record after its pixel size and maximum width) zeroed the
        // same way, and LTSH's linear thresholds set to 1, "linear at every size".
        const hdmx = readers.get("hdmx");

        if (hdmx !== undefined) {
            const trimmed = Uint8Array.from(hdmx.slice(0, hdmx.length));
            const [records, recordSize] = [hdmx.i16(2), hdmx.i32(4)];

            for (let record = 0; record < records; record++) {
                const widths = HDMX_HEADER_SIZE + record * recordSize + HDMX_RECORD_HEADER_SIZE;

                for (let glyph = 0; glyph < glyphCount && glyph < recordSize - HDMX_RECORD_HEADER_SIZE && widths + glyph < trimmed.length; glyph++) {
                    if (!glyphs.has(glyph)) {
                        trimmed[widths + glyph] = 0;
                    }
                }
            }

            out.set("hdmx", trimmed);
        }

        const ltsh = readers.get("LTSH");

        if (ltsh !== undefined) {
            const trimmed = Uint8Array.from(ltsh.slice(0, ltsh.length));

            for (let glyph = 0; glyph < glyphCount && LTSH_HEADER_SIZE + glyph < trimmed.length; glyph++) {
                if (!glyphs.has(glyph)) {
                    trimmed[LTSH_HEADER_SIZE + glyph] = 1;
                }
            }

            out.set("LTSH", trimmed);
        }

        return { kind: "font", bytes: writeSfnt(glyf !== undefined ? SFNT_TRUETYPE : SFNT_CFF, out) };
    } catch (error) {
        if (error instanceof FontFileError) {
            return { kind: "invalid", reason: error.message };
        }

        throw error;
    }
}
