// A font subset for toHtml()'s `embedFonts: "subset"` (#688, #845): the face's own tables cut down to the glyphs the
// deck's characters reach, renumbered from 0, with GSUB, GPOS, GDEF and kern rebuilt for the new ids (fontSubsetLayout.ts)
// so the subset shapes the same text exactly as the installed face does. A face whose tables the renumbering does not
// know keeps its glyph ids instead, every other glyph's outline and metrics emptied. The `subsetter` crate krilla embeds
// PDF fonts with cannot do this: it drops the cmap and the layout tables, which a browser needs (its README: "unusable in
// any other contexts than PDF").
import { FontFileError, type SfntTable, sfntTables, unicodeGlyphs } from "#src/fontMetrics";
import { coverageGlyphs, type GlyphMap, remapGdef, remapKern, remapLayout } from "#src/fontSubsetLayout";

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
// cmap: version, numTables, then 8-byte encoding records (platformID, encodingID, Offset32) from 4; a format 12 subtable
// has 12-byte groups after its 16-byte header; variation sequences are format 14 under Unicode encoding 5.
const CMAP_RECORDS = 4;
const CMAP_RECORD_SIZE = 8;
const CMAP_VARIATION_ENCODING = 5;
const CMAP_VARIATION_FORMAT = 14;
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
// VORG: uint16 major, minor, int16 defaultVertOriginY, uint16 numVertOriginYMetrics, then 4-byte records.
const VORG_COUNT = 6;
const VORG_HEADER_SIZE = 8;
// The tables a renumbered subset rebuilds or copies: none of the others names glyph ids. BASE is copied for CFF faces,
// which cannot use its glyph-point coordinates. A face with any other table (bitmaps, color glyphs, variations, MATH,
// AAT) keeps its glyph ids.
const RENUMBERED_TABLES: ReadonlySet<string> = new Set([
    "head",
    "hhea",
    "maxp",
    "OS/2",
    "name",
    "cmap",
    "post",
    "hmtx",
    "hdmx",
    "LTSH",
    "vhea",
    "vmtx",
    "VORG",
    "glyf",
    "loca",
    "cvt ",
    "fpgm",
    "prep",
    "gasp",
    "CFF ",
    "GSUB",
    "GPOS",
    "GDEF",
    "kern",
    "VDMX",
    "meta",
    "STAT",
    "PCLT",
    "FFTM",
]);
// CFF StandardEncoding (Appendix B) past ASCII: the codes of SIDs 96 to 149 in turn, which seac names its glyphs by.
const STANDARD_ENCODING_FIRST_HIGH_SID = 96;
const STANDARD_ENCODING_HIGH: readonly number[] = [
    161, 162, 163, 164, 165, 166, 167, 168, 169, 170, 171, 172, 173, 174, 175, 177, 178, 179, 180, 182, 183, 184, 185, 186, 187, 188, 189, 191, 193, 194, 195, 196, 197, 198, 199, 200, 202, 203, 205, 206, 207, 208, 225, 227, 232, 233, 234, 235, 241, 245,
    248, 249, 250, 251,
];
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

export type TableReader = ReturnType<typeof tableReader>;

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

/** How a charstring walk ended: every call followed, a seac accented character naming its base and accent glyphs by StandardEncoding code, or a call it could not follow. */
type CharstringWalk = { kind: "ok" } | { kind: "seac"; base: number; accent: number } | { kind: "unknown" };

/**
 * The subroutine calls a walk saw, for renumbering subroutines: each call's operand (its byte range in the table and the
 * unbiased subroutine number), by the start of the charstring or subroutine holding it. `rewritable` turns false when a
 * call's number was not the literal just before it, and `localFromGlobal` when a global subroutine calls a local one,
 * whose numbering then depends on the calling glyph's Font DICT.
 */
type SubrCalls = { calls: Map<number, SubrCall[]>; rewritable: boolean; localFromGlobal: boolean };
type SubrCall = { start: number; end: number; global: boolean; number: number };

/**
 * Marks the subroutines the charstring `[start, end)` calls, directly or through others, in `usedGlobal` and
 * `usedLocal`; "unknown" when a subroutine number cannot be followed (computed by arithmetic operators, out of range,
 * or nested past the limit), and the caller keeps them all. An endchar with four operands more is a seac (TN 5177,
 * Appendix C): the glyph draws two others, which the caller keeps too.
 */
function markSubrs(
    cff: TableReader,
    charstring: readonly [number, number],
    subrs: { global: readonly (readonly [number, number])[]; local: readonly (readonly [number, number])[] },
    used: { global: Set<number>; local: Set<number> },
    seen: SubrCalls,
): CharstringWalk {
    const stack: number[] = [];
    // Where each operand on the stack starts, and the last operand read.
    const starts: number[] = [];
    let last = { start: -1, end: -1 };
    let stems = 0;
    let operators = 0;
    let walk: CharstringWalk = { kind: "ok" };
    // A recursive walk: subroutines call subroutines, and the stem count runs on across them. "return" ends a
    // subroutine, "end" the glyph (endchar).
    const run = ([start, end]: readonly [number, number], depth: number, global: boolean): "return" | "end" | "unknown" => {
        let at = start;
        // Calls are recorded on the first walk of each charstring or subroutine.
        const calls: SubrCall[] | undefined = end > start && !seen.calls.has(start) ? [] : undefined;

        if (calls !== undefined) {
            seen.calls.set(start, calls);
        }

        while (at < end) {
            const b0 = cff.u8(at);
            const operands = stack.length;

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
                const operand = starts.pop();

                if (!Number.isInteger(number) || subr === undefined || depth >= MAX_SUBR_DEPTH) {
                    return "unknown";
                }

                if (operand !== last.start || last.end !== at) {
                    seen.rewritable = false;
                }

                seen.localFromGlobal ||= global && b0 === CS_CALLSUBR;
                calls?.push({ start: last.start, end: at, global: b0 === CS_CALLGSUBR, number });
                (b0 === CS_CALLSUBR ? used.local : used.global).add(number);
                const result = run(subr, depth + 1, b0 === CS_CALLGSUBR);

                if (result !== "return") {
                    return result;
                }

                // What the subroutine left on the stack keeps the places its walk noted.
                at++;
                continue;
            } else if (b0 === CS_RETURN) {
                return "return";
            } else if (b0 === CS_ENDCHAR) {
                const [base, accent] = [stack.at(-2), stack.at(-1)];

                if (stack.length >= 4 && base !== undefined && accent !== undefined) {
                    walk = { kind: "seac", base, accent };
                }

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

            // An operand read: note where it is; an operator cleared the stack.
            if (stack.length > operands) {
                starts.push(at - (b0 === CS_SHORTINT ? 3 : b0 === CS_FIXED ? 5 : b0 >= 247 ? 2 : 1));
                last = { start: starts.at(-1) ?? -1, end: at };
            } else {
                starts.length = stack.length;
            }
        }

        return "return";
    };

    return run(charstring, 0, false) === "unknown" ? { kind: "unknown" } : walk;
}

/** A CFF table's parts, read once for the closure and the writer. */
type CffFont = {
    header: Uint8Array;
    nameIndex: Uint8Array;
    stringIndex: Uint8Array;
    topDict: CffDictEntry[];
    globalSubrs: (readonly [number, number])[];
    charStrings: (readonly [number, number])[];
    // A CID-keyed font's Font DICTs each with its Private DICT and local subroutines; a name-keyed font has the Top DICT's alone.
    fonts: { dict: CffDictEntry[]; private?: { dict: CffDictEntry[]; subrs: (readonly [number, number])[] } }[];
    fdArrayAt?: number;
    fdSelectAt?: number;
    topPrivate: number[];
    charsetAt: number;
    charset: Uint8Array;
    encodingAt: number;
    encoding: Uint8Array;
    fdSelect: Uint8Array;
};

/** The parts of the CFF table `cff`. */
function readCff(cff: TableReader): CffFont {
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
    const privateDict = (size: number, at: number) => {
        const dict = cffDict(cff, at, at + size);
        const [subrsOffset] = dictOperands(dict, CFF_SUBRS, 1);

        return { dict, subrs: subrsOffset === undefined ? [] : cffIndex(cff, at + subrsOffset).items };
    };
    const [fdArrayAt] = dictOperands(topDict, CFF_FD_ARRAY, 1);
    const [fdSelectAt] = dictOperands(topDict, CFF_FD_SELECT, 1);
    const topPrivate = dictOperands(topDict, CFF_PRIVATE, 2);
    const fonts: CffFont["fonts"] = [];

    if (fdArrayAt !== undefined) {
        for (const range of cffIndex(cff, fdArrayAt).items) {
            const dict = cffDict(cff, ...range);
            const own = dictOperands(dict, CFF_PRIVATE, 2);

            fonts.push({ dict, ...(own.length === 0 ? {} : { private: privateDict(own[0] ?? 0, own[1] ?? 0) }) });
        }
    } else {
        fonts.push({ dict: [], ...(topPrivate.length === 0 ? {} : { private: privateDict(topPrivate[0] ?? 0, topPrivate[1] ?? 0) }) });
    }

    // FDSelect: which Font DICT each glyph uses (format 0: a byte per glyph; format 3: ranges and a sentinel).
    let fdSelect: Uint8Array = new Uint8Array(0);

    if (fdSelectAt !== undefined) {
        const format = cff.u8(fdSelectAt);

        if (format !== 0 && format !== 3) {
            throw new FontFileError(`the CFF table has an FDSelect of unknown format ${format}`, "subsetFont");
        }

        fdSelect = cff.slice(fdSelectAt, fdSelectAt + (format === 0 ? 1 + glyphCount : 5 + 3 * cff.u16(fdSelectAt + 1)));
    }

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

    return {
        header: cff.slice(0, headerSize),
        nameIndex: cff.slice(headerSize, names.end),
        stringIndex: cff.slice(topDicts.end, strings.end),
        topDict,
        globalSubrs: globalSubrs.items,
        charStrings,
        fonts,
        ...(fdArrayAt === undefined ? {} : { fdArrayAt }),
        ...(fdSelectAt === undefined ? {} : { fdSelectAt }),
        topPrivate,
        charsetAt,
        charset,
        encodingAt,
        encoding,
        fdSelect,
    };
}

/** The Font DICT `glyph` uses: FDSelect format 0 has a byte per glyph, format 3 ranges. */
function fdOf(font: CffFont, glyph: number): number {
    const select = font.fdSelect;

    if (select.byteLength === 0) {
        return 0;
    }

    if (select[0] === 0) {
        return select[1 + glyph] ?? 0;
    }

    const ranges = ((select[1] ?? 0) << 8) | (select[2] ?? 0);
    let fd = 0;

    for (let range = 0; range < ranges && (((select[3 + 3 * range] ?? 0) << 8) | (select[4 + 3 * range] ?? 0)) <= glyph; range++) {
        fd = select[5 + 3 * range] ?? 0;
    }

    return fd;
}

/** Each glyph's SID (a CID in a CID-keyed font) from the charset; "predefined" for the Expert charsets, which this does not hold. */
function charsetIds(font: CffFont, glyphCount: number): { kind: "ids"; ids: number[] } | { kind: "predefined" } {
    const ids = [0];

    if (font.charsetAt === 0) {
        // ISOAdobe: glyph i is SID i.
        for (let glyph = 1; glyph < glyphCount; glyph++) {
            ids.push(glyph);
        }

        return { kind: "ids", ids };
    }

    if (font.charsetAt < 3) {
        return { kind: "predefined" };
    }

    const charset = tableReader(font.charset, "CFF ");
    const format = charset.u8(0);

    for (let at = 1; ids.length < glyphCount;) {
        if (format === 0) {
            ids.push(charset.u16(at));
            at += 2;
        } else {
            const [first, left] = [charset.u16(at), format === 1 ? charset.u8(at + 2) : charset.u16(at + 2)];

            for (let id = first; id <= first + left && ids.length < glyphCount; id++) {
                ids.push(id);
            }

            at += format === 1 ? 3 : 4;
        }
    }

    return { kind: "ids", ids };
}

/** The SID of the glyph name StandardEncoding gives `code` (CFF, Appendix B): space to tilde are SIDs 1 to 95, then a table. */
function standardEncodingSid(code: number): number {
    if (code >= 32 && code <= 126) {
        return code - 31;
    }

    const index = STANDARD_ENCODING_HIGH.indexOf(code);

    return index < 0 ? 0 : STANDARD_ENCODING_FIRST_HIGH_SID + index;
}

/**
 * The subroutines the glyphs in `glyphs` call, after adding the base and accent glyphs their seac operators draw (and
 * those glyphs' own). `keepAll` when a call cannot be followed: every subroutine is kept.
 */
function cffClosure(cff: TableReader, font: CffFont, glyphs: Set<number>): { usedGlobal: Set<number>; usedLocal: Set<number>[]; keepAll: boolean; seen: SubrCalls } {
    const seen: SubrCalls = { calls: new Map(), rewritable: true, localFromGlobal: false };
    const usedGlobal = new Set<number>();
    const usedLocal = font.fonts.map(() => new Set<number>());
    const pending = [...glyphs];
    let keepAll = false;
    let ids: ReturnType<typeof charsetIds> | undefined;

    for (let glyph = pending.pop(); glyph !== undefined; glyph = pending.pop()) {
        const charstring = font.charStrings[glyph];
        const fd = fdOf(font, glyph);
        const local = usedLocal[fd];

        if (charstring === undefined || local === undefined) {
            continue;
        }

        const walk = markSubrs(cff, charstring, { global: font.globalSubrs, local: font.fonts[fd]?.private?.subrs ?? [] }, { global: usedGlobal, local }, seen);

        if (walk.kind === "unknown") {
            // shortcut: a glyph whose subroutine calls cannot be followed is not checked for seac either; such a
            // charstring would compute its subroutine numbers, which no font tool writes.
            keepAll = true;
        } else if (walk.kind === "seac") {
            ids ??= charsetIds(font, font.charStrings.length);

            for (const code of [walk.base, walk.accent]) {
                const component = ids.kind === "ids" ? ids.ids.indexOf(standardEncodingSid(code)) : -1;

                if (component > 0 && !glyphs.has(component)) {
                    glyphs.add(component);
                    pending.push(component);
                }
            }
        }
    }

    return { usedGlobal, usedLocal, keepAll, seen };
}

/**
 * The CFF table with the subroutines only dropped glyphs called emptied, and either (`map` "keep") every glyph id kept,
 * the outlines of the dropped glyphs emptied, or the kept glyphs renumbered by `map`: their charstrings alone, and the
 * charset and FDSelect rewritten for the new ids. The charset keeps each glyph's name (SID) or CID, so seac still finds
 * its components by name.
 */
function writeCff(font: CffFont, cff: TableReader, usage: ReturnType<typeof cffClosure>, glyphs: ReadonlySet<number>, map: GlyphMap | "keep"): Uint8Array {
    const { topDict, fonts, fdArrayAt, fdSelectAt, topPrivate } = font;
    const renumber = map !== "keep";
    // The kept glyphs in id order: their new ids.
    const kept = [...glyphs].sort((a, b) => a - b);
    // An unused subroutine becomes a bare return and an unused glyph a bare endchar, keeping every number in place.
    const RETURN = Uint8Array.of(CS_RETURN);
    const ENDCHAR = Uint8Array.of(CS_ENDCHAR);
    const keptItems = (items: readonly (readonly [number, number])[], used: ReadonlySet<number>, empty: Uint8Array) => items.map(([start, end], index) => (usage.keepAll || used.has(index) ? cff.slice(start, end) : empty));
    // Renumbered, the used subroutines are numbered from 0 too when every call's number is a literal the walk saw
    // (local ones only when no global subroutine calls one), and each call's operand is written again.
    const globalCompact = renumber && usage.seen.rewritable && !usage.keepAll;
    const localCompact = globalCompact && !usage.seen.localFromGlobal;
    const order = (used: ReadonlySet<number>) => [...used].sort((a, b) => a - b);
    const numbering = (used: ReadonlySet<number>) => new Map(order(used).map((old, index) => [old, index - subrBias(used.size)]));
    const globalNumbers = numbering(usage.usedGlobal);
    const localNumbers = usage.usedLocal.map(numbering);
    // A charstring or subroutine with its calls' operands renumbered; `fd` picks the local numbering.
    const rewritten = ([start, end]: readonly [number, number], fd: number): Uint8Array => {
        const parts: number[] = [];
        let at = start;

        for (const call of usage.seen.calls.get(start) ?? []) {
            const number = call.global ? globalNumbers.get(call.number) : localCompact ? localNumbers[fd]?.get(call.number) : undefined;

            if (number === undefined) {
                continue;
            }

            for (; at < call.start; at++) {
                parts.push(cff.u8(at));
            }

            // Type 2 integers (TN 5177, 3.2): one byte to ±107, two to ±1131, else 28 and an int16.
            if (number >= -107 && number <= 107) {
                parts.push(number + 139);
            } else if (number >= 108 && number <= 1131) {
                parts.push(((number - 108) >> 8) + 247, (number - 108) & 0xff);
            } else if (number <= -108 && number >= -1131) {
                parts.push(((-number - 108) >> 8) + 251, (-number - 108) & 0xff);
            } else {
                parts.push(CS_SHORTINT, (number >> 8) & 0xff, number & 0xff);
            }

            at = call.end;
        }

        for (; at < end; at++) {
            parts.push(cff.u8(at));
        }

        return Uint8Array.from(parts);
    };
    let charset = font.charset;
    let fdSelect = font.fdSelect;
    let charStringsOut: Uint8Array;

    if (renumber) {
        const ids = charsetIds(font, font.charStrings.length);
        const items: Uint8Array[] = [];

        if (ids.kind !== "ids") {
            throw new FontFileError("the CFF table has a predefined Expert charset", "subsetFont");
        }

        // Charset format 0: a uint16 SID or CID for each glyph after .notdef. FDSelect format 3: (first glyph, Font
        // DICT) ranges and a sentinel.
        const charsetOut = [0];
        const ranges: [number, number][] = [];

        for (const [glyph, old] of kept.entries()) {
            const range = font.charStrings[old];
            const fd = fdOf(font, old);

            items.push(range === undefined ? ENDCHAR : globalCompact ? rewritten(range, fd) : cff.slice(...range));

            if (glyph > 0) {
                charsetOut.push((ids.ids[old] ?? 0) >> 8, (ids.ids[old] ?? 0) & 0xff);
            }

            if (ranges.at(-1)?.[1] !== fd) {
                ranges.push([glyph, fd]);
            }
        }

        const fdSelectOut = [3, ranges.length >> 8, ranges.length & 0xff];

        for (const [first, fd] of ranges) {
            fdSelectOut.push(first >> 8, first & 0xff, fd);
        }

        fdSelectOut.push(kept.length >> 8, kept.length & 0xff);
        charset = Uint8Array.from(charsetOut);
        fdSelect = fdSelectAt === undefined ? fdSelect : Uint8Array.from(fdSelectOut);
        charStringsOut = writeCffIndex(items);
    } else {
        charStringsOut = writeCffIndex(keptItems(font.charStrings, glyphs, ENDCHAR));
    }

    // A renumbered font always has a charset of its own, and no custom encoding (OpenType reads the cmap): its codes
    // named the old glyph ids.
    const writesCharset = renumber || font.charsetAt > 2;
    const encoding = renumber ? new Uint8Array(0) : font.encoding;
    const writesEncoding = !renumber && font.encodingAt > 1;
    const topEntries = renumber && !topDict.some(entry => entry.op === CFF_CHARSET) ? [...topDict, { op: CFF_CHARSET, raw: new Uint8Array(0), values: [] }] : topDict;
    const subrsOut = (items: readonly (readonly [number, number])[], used: ReadonlySet<number>, compact: boolean, fd: number) => {
        if (!compact) {
            return writeCffIndex(keptItems(items, used, RETURN));
        }

        const out: Uint8Array[] = [];

        for (const index of order(used)) {
            const range = items[index];

            out.push(range === undefined ? RETURN : rewritten(range, fd));
        }

        return writeCffIndex(out);
    };
    const globalSubrsOut = subrsOut(font.globalSubrs, usage.usedGlobal, globalCompact, -1);
    // Each Private DICT followed by its subroutines, which its Subrs operand points just past it at; `dictSizes` are
    // the DICTs' own sizes, which the Private operands give.
    const privates: Uint8Array[] = [];
    const dictSizes: number[] = [];

    for (const [fd, own] of fonts.entries()) {
        if (own.private === undefined) {
            privates.push(new Uint8Array(0));
            dictSizes.push(0);
            continue;
        }

        const hasSubrs = own.private.dict.some(entry => entry.op === CFF_SUBRS);
        const size = writeCffDict(own.private.dict, new Map([[CFF_SUBRS, [0]]])).byteLength;
        const dict = writeCffDict(own.private.dict, new Map([[CFF_SUBRS, [size]]]));
        const subrs = hasSubrs ? subrsOut(own.private.subrs, usage.usedLocal[fd] ?? new Set(), localCompact, fd) : new Uint8Array(0);

        privates.push(concat([dict, subrs]));
        dictSizes.push(size);
    }

    // The Top DICT's offsets are 5-byte integers, so its size is known before them; then each part's place follows.
    const topReplaced = (at: { charset: number; encoding: number; charStrings: number; fdSelect: number; fdArray: number; private: number }) =>
        new Map<number, readonly number[]>([
            ...(writesCharset ? [[CFF_CHARSET, [at.charset]] as const] : []),
            ...(writesEncoding ? [[CFF_ENCODING, [at.encoding]] as const] : renumber ? [[CFF_ENCODING, [0]] as const] : []),
            [CFF_CHARSTRINGS, [at.charStrings]],
            ...(fdSelectAt !== undefined ? [[CFF_FD_SELECT, [at.fdSelect]] as const] : []),
            ...(fdArrayAt !== undefined ? [[CFF_FD_ARRAY, [at.fdArray]] as const] : []),
            ...(fdArrayAt === undefined && topPrivate.length > 0 ? [[CFF_PRIVATE, [dictSizes[0] ?? 0, at.private]] as const] : []),
        ]);
    const topDictSize = writeCffIndex([writeCffDict(topEntries, topReplaced({ charset: 0, encoding: 0, charStrings: 0, fdSelect: 0, fdArray: 0, private: 0 }))]).byteLength;
    const charsetAtOut = font.header.byteLength + font.nameIndex.byteLength + topDictSize + font.stringIndex.byteLength + globalSubrsOut.byteLength;
    const encodingAtOut = charsetAtOut + (writesCharset ? charset.byteLength : 0);
    const fdSelectAtOut = encodingAtOut + encoding.byteLength;
    const charStringsAtOut = fdSelectAtOut + fdSelect.byteLength;
    const fdArrayAtOut = charStringsAtOut + charStringsOut.byteLength;
    // The Font DICTs point at the Private DICTs after them; with 5-byte operands their size is known first.
    const fontDicts = (privateAt: number) => {
        const dicts: Uint8Array[] = [];
        let at = privateAt;

        for (const [fd, own] of fonts.entries()) {
            dicts.push(writeCffDict(own.dict, own.private === undefined ? new Map() : new Map([[CFF_PRIVATE, [dictSizes[fd] ?? 0, at]]])));
            at += privates[fd]?.byteLength ?? 0;
        }

        return writeCffIndex(dicts);
    };
    const fdArrayOut = fdArrayAt === undefined ? new Uint8Array(0) : fontDicts(0);
    const privatesAt = fdArrayAtOut + fdArrayOut.byteLength;
    const topDictOut = writeCffIndex([writeCffDict(topEntries, topReplaced({ charset: charsetAtOut, encoding: encodingAtOut, charStrings: charStringsAtOut, fdSelect: fdSelectAtOut, fdArray: fdArrayAtOut, private: privatesAt }))]);

    return concat([
        font.header,
        font.nameIndex,
        topDictOut,
        font.stringIndex,
        globalSubrsOut,
        writesCharset ? charset : new Uint8Array(0),
        encoding,
        fdSelect,
        charStringsOut,
        fdArrayAt === undefined ? new Uint8Array(0) : fontDicts(privatesAt),
        ...privates,
    ]);
}

/** A variation selector's sequences the subset keeps (cmap format 14): base characters drawn with their default glyph, and (character, glyph) pairs drawn with another. */
type VariationSelector = { selector: number; defaults: number[]; glyphs: [number, number][] };

/** The cmap's format 14 sequences (Unicode platform, encoding 5) whose selector and base character are both in `wanted`, their glyphs added to `glyphs`. */
function variationSequences(cmap: TableReader, wanted: ReadonlySet<number>, glyphs: Set<number>): VariationSelector[] {
    const selectors: VariationSelector[] = [];
    const u24 = (at: number) => (cmap.u16(at) << 8) | cmap.u8(at + 2);

    for (let record = 0; record < cmap.u16(2); record++) {
        const recordAt = CMAP_RECORDS + CMAP_RECORD_SIZE * record;

        if (cmap.u16(recordAt) !== 0 || cmap.u16(recordAt + 2) !== CMAP_VARIATION_ENCODING) {
            continue;
        }

        // Format 14: uint16 format, uint32 length, numVarSelectorRecords, then 11-byte records (uint24 varSelector,
        // Offset32 defaultUVS, nonDefaultUVS). A DefaultUVS is uint32 count, then (uint24 start, uint8 additionalCount)
        // ranges; a NonDefaultUVS uint32 count, then (uint24 character, uint16 glyph) mappings.
        const table = cmap.u32(recordAt + 4);

        if (cmap.u16(table) !== CMAP_VARIATION_FORMAT) {
            continue;
        }

        for (let index = 0; index < cmap.u32(table + 6); index++) {
            const at = table + 10 + 11 * index;
            const selector = u24(at);
            const [defaultAt, mappingsAt] = [cmap.u32(at + 3), cmap.u32(at + 7)];
            const kept: VariationSelector = { selector, defaults: [], glyphs: [] };

            if (!wanted.has(selector)) {
                continue;
            }

            for (let range = 0; defaultAt !== 0 && range < cmap.u32(table + defaultAt); range++) {
                const start = u24(table + defaultAt + 4 + 4 * range);

                for (let character = start; character <= start + cmap.u8(table + defaultAt + 7 + 4 * range); character++) {
                    if (wanted.has(character)) {
                        kept.defaults.push(character);
                    }
                }
            }

            for (let mapping = 0; mappingsAt !== 0 && mapping < cmap.u32(table + mappingsAt); mapping++) {
                const at = table + mappingsAt + 4 + 5 * mapping;

                if (wanted.has(u24(at))) {
                    kept.glyphs.push([u24(at), cmap.u16(at + 3)]);
                    glyphs.add(cmap.u16(at + 3));
                }
            }

            if (kept.defaults.length > 0 || kept.glyphs.length > 0) {
                selectors.push(kept);
            }
        }

        break;
    }

    return selectors;
}

/**
 * A cmap of a format 12 subtable (Windows, Unicode full repertoire) mapping `characters`, sorted by code point, and a
 * format 14 subtable (Unicode, variation sequences) when `variations` has any; glyph ids through `map`.
 */
function writeCmap(characters: readonly (readonly [number, number])[], variations: readonly VariationSelector[], map: (glyph: number) => number): Uint8Array {
    const out: number[] = [];
    const push = (value: number, bytes: number) => {
        for (let byte = bytes - 1; byte >= 0; byte--) {
            out.push(Math.floor(value / 256 ** byte) & 0xff);
        }
    };
    const set32 = (at: number, value: number) => {
        for (let byte = 0; byte < 4; byte++) {
            out[at + byte] = (value >>> (8 * (3 - byte))) & 0xff;
        }
    };
    // Consecutive code points on consecutive glyphs share a group.
    const groups: [number, number, number][] = [];

    for (const [codePoint, glyph] of characters) {
        const last = groups.at(-1);
        const mapped = map(glyph);

        if (last !== undefined && last[1] + 1 === codePoint && last[2] + codePoint - last[0] === mapped) {
            last[1] = codePoint;
        } else {
            groups.push([codePoint, codePoint, mapped]);
        }
    }

    const records = variations.length > 0 ? 2 : 1;

    push(0, 2);
    push(records, 2);

    // Encoding records sorted by platform, then encoding: the variation sequences (0, 5) before (3, 10).
    if (variations.length > 0) {
        push(0, 2);
        push(CMAP_VARIATION_ENCODING, 2);
        push(0, 4);
    }

    push(3, 2);
    push(10, 2);
    push(0, 4);

    if (variations.length > 0) {
        const start = out.length;

        set32(CMAP_RECORDS + 4, start);
        push(CMAP_VARIATION_FORMAT, 2);
        push(0, 4);
        push(variations.length, 4);
        const recordsAt = out.length;

        for (const { selector } of variations) {
            push(selector, 3);
            push(0, 4);
            push(0, 4);
        }

        for (const [index, { defaults, glyphs }] of variations.entries()) {
            if (defaults.length > 0) {
                set32(recordsAt + 11 * index + 3, out.length - start);
                push(defaults.length, 4);

                for (const character of defaults) {
                    push(character, 3);
                    push(0, 1);
                }
            }

            if (glyphs.length > 0) {
                set32(recordsAt + 11 * index + 7, out.length - start);
                push(glyphs.length, 4);

                for (const [character, glyph] of glyphs) {
                    push(character, 3);
                    push(map(glyph), 2);
                }
            }
        }

        set32(start + 2, out.length - start);
    }

    set32(CMAP_RECORDS + CMAP_RECORD_SIZE * (records - 1) + 4, out.length);
    push(12, 2); // format
    push(0, 2);
    push(CMAP12_HEADER_SIZE + CMAP12_GROUP_SIZE * groups.length, 4);
    push(0, 4); // language
    push(groups.length, 4);

    for (const [first, last, glyph] of groups) {
        push(first, 4);
        push(last, 4);
        push(glyph, 4);
    }

    return Uint8Array.from(out);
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
 * The face at `faceIndex` of `bytes` (a font or a collection) as a standalone font: with `codePoints`, a subset of
 * every glyph those characters reach through the cmap (variation sequences included), GSUB, composite glyphs and CFF
 * seac; with "whole", every glyph (a face whose licence forbids subsetting). The kept glyphs are renumbered from 0, and
 * every table that names glyphs is rebuilt for the new ids, so the subset holds only their data and shapes the same
 * text as the installed face does. A face with a table the renumbering does not know (bitmaps, color glyphs, variable
 * fonts) or a layout structure it cannot rebuild keeps its glyph ids instead, its other glyphs' outlines and metrics
 * emptied. The same input gives the same bytes. The bytes are untrusted: every read is bounds-checked, and a face that
 * cannot be read is "invalid", naming what is wrong.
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
        const head = readers.get("head");

        if (glyf === undefined && cff === undefined) {
            throw new FontFileError("the font has neither TrueType (glyf) nor CFF outlines", "subsetFont");
        }

        const version = glyf !== undefined ? SFNT_TRUETYPE : SFNT_CFF;
        const out = new Map<string, Uint8Array>();

        for (const [tag, reader] of readers) {
            out.set(tag, reader.slice(0, reader.length));
        }

        if (codePoints === "whole") {
            return { kind: "font", bytes: writeSfnt(version, out) };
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
        const cmap = readers.get("cmap");
        const variations = cmap === undefined ? [] : variationSequences(cmap, wanted, glyphs);
        const gsub = readers.get("GSUB");

        if (gsub !== undefined) {
            gsubClosure(gsub, glyphs);
        }

        const post = readers.get("post");

        if (post !== undefined && post.length >= POST_HEADER_SIZE) {
            const header = Uint8Array.from(post.slice(0, POST_HEADER_SIZE));

            new DataView(header.buffer).setUint32(0, POST_VERSION_3);
            out.set("post", header);
        }

        const loca = readers.get("loca");

        if (glyf !== undefined && (loca === undefined || head === undefined)) {
            throw new FontFileError("the font has a glyf table but no loca or head table", "subsetFont");
        }

        const longOffsets = head !== undefined && head.i16(HEAD_INDEX_TO_LOC_FORMAT) !== 0;
        const glyphRange = (glyph: number): readonly [number, number] => {
            if (loca === undefined) {
                return [0, 0];
            }

            return longOffsets ? [loca.u32(4 * glyph), loca.u32(4 * glyph + 4)] : [2 * loca.u16(2 * glyph), 2 * loca.u16(2 * glyph + 2)];
        };
        // glyf outlines, each padded to 4 bytes, and their loca, short when the offsets fit; `outline` gives a glyph's bytes.
        const writeGlyf = (count: number, outline: (glyph: number) => Uint8Array) => {
            const outlines: Uint8Array[] = [];
            const offsets: number[] = [0];
            let size = 0;

            for (let glyph = 0; glyph < count; glyph++) {
                const bytes = outline(glyph);
                const padded = new Uint8Array((bytes.byteLength + 3) & ~3);

                padded.set(bytes);
                outlines.push(padded);
                size += padded.byteLength;
                offsets.push(size);
            }

            const short = size <= SHORT_LOCA_LIMIT;
            const locaOut = new Uint8Array(offsets.length * (short ? 2 : 4));
            const locaView = new DataView(locaOut.buffer);
            const headOut = Uint8Array.from(head?.slice(0, head.length) ?? []);

            for (const [index, offset] of offsets.entries()) {
                if (short) {
                    locaView.setUint16(2 * index, offset / 2);
                } else {
                    locaView.setUint32(4 * index, offset);
                }
            }

            new DataView(headOut.buffer).setInt16(HEAD_INDEX_TO_LOC_FORMAT, short ? 0 : 1);

            return { glyf: concat(outlines), loca: locaOut, head: headOut };
        };

        if (glyf !== undefined) {
            glyfClosure(glyf, glyphRange, glyphs);
        }

        const cffFont = glyf === undefined && cff !== undefined ? readCff(cff) : undefined;
        const usage = cffFont !== undefined && cff !== undefined ? cffClosure(cff, cffFont, glyphs) : undefined;
        let renumberable = true;

        for (const tag of readers.keys()) {
            renumberable &&= RENUMBERED_TABLES.has(tag) || (tag === "BASE" && cff !== undefined);
        }

        // Renumbered: the kept glyphs take ids 0, 1, 2... in their old order, so sorted coverage stays sorted.
        if (renumberable) {
            try {
                const kept = [...glyphs].sort((a, b) => a - b);
                const map: GlyphMap = new Int32Array(glyphCount).fill(-1);
                const renumbered = new Map(out);
                const copy = (reader: TableReader) => {
                    const data = Uint8Array.from(reader.slice(0, reader.length));

                    return { data, view: new DataView(data.buffer) };
                };

                for (const [glyph, old] of kept.entries()) {
                    map[old] = glyph;
                }

                const maxp = readers.get("maxp");

                if (maxp !== undefined) {
                    const { data, view } = copy(maxp);

                    view.setUint16(MAXP_NUM_GLYPHS, kept.length);
                    renumbered.set("maxp", data);
                }

                renumbered.set(
                    "cmap",
                    writeCmap(characters, variations, glyph => map[glyph] ?? 0),
                );

                if (glyf !== undefined) {
                    const written = writeGlyf(kept.length, glyph => {
                        const [start, end] = glyphRange(kept[glyph] ?? 0);
                        const outline = end > start ? Uint8Array.from(glyf.slice(start, end)) : new Uint8Array(0);
                        const view = new DataView(outline.buffer);

                        // A composite's component glyph ids, renumbered (the closure kept every component).
                        if (outline.byteLength >= GLYF_HEADER_SIZE && view.getInt16(0) < 0) {
                            const reader = tableReader(outline, "glyf");
                            let at = GLYF_HEADER_SIZE;
                            let flags = MORE_COMPONENTS;

                            while (flags & MORE_COMPONENTS) {
                                flags = reader.u16(at);
                                view.setUint16(at + 2, map[reader.u16(at + 2)] ?? 0);
                                at += 4 + (flags & ARG_1_AND_2_ARE_WORDS ? 4 : 2);
                                at += flags & WE_HAVE_A_SCALE ? 2 : flags & WE_HAVE_AN_X_AND_Y_SCALE ? 4 : flags & WE_HAVE_A_TWO_BY_TWO ? 8 : 0;
                            }
                        }

                        return outline;
                    });

                    renumbered.set("glyf", written.glyf);
                    renumbered.set("loca", written.loca);
                    renumbered.set("head", written.head);
                } else if (cffFont !== undefined && cff !== undefined && usage !== undefined) {
                    renumbered.set("CFF ", writeCff(cffFont, cff, usage, glyphs, map));
                }

                // hmtx and vmtx: a long metric (advance, side bearing) per kept glyph; a glyph past the old
                // numberOfHMetrics took the last long advance and its own side bearing.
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
                    const data = new Uint8Array(4 * kept.length);
                    const view = new DataView(data.buffer);
                    const headerOut = copy(header);

                    if (longMetrics === 0) {
                        throw new FontFileError(`${metricsHeader} has no long metrics`, "subsetFont");
                    }

                    for (const [glyph, old] of kept.entries()) {
                        view.setUint16(4 * glyph, metrics.u16(4 * Math.min(old, longMetrics - 1)));
                        view.setInt16(4 * glyph + 2, old < longMetrics ? metrics.i16(4 * old + 2) : metrics.i16(4 * longMetrics + 2 * (old - longMetrics)));
                    }

                    headerOut.view.setUint16(METRICS_HEADER_LONG_COUNT, kept.length);
                    renumbered.set(tag, data);
                    renumbered.set(metricsHeader, headerOut.data);
                }

                const hdmx = readers.get("hdmx");

                if (hdmx !== undefined) {
                    const [records, recordSize] = [hdmx.i16(2), hdmx.i32(4)];
                    const size = (HDMX_RECORD_HEADER_SIZE + kept.length + 3) & ~3;
                    const data = new Uint8Array(HDMX_HEADER_SIZE + records * size);
                    const view = new DataView(data.buffer);

                    view.setUint16(0, hdmx.u16(0));
                    view.setInt16(2, records);
                    view.setInt32(4, size);

                    for (let record = 0; record < records; record++) {
                        const from = HDMX_HEADER_SIZE + record * recordSize;

                        data.set(hdmx.slice(from, from + HDMX_RECORD_HEADER_SIZE), HDMX_HEADER_SIZE + record * size);

                        for (const [glyph, old] of kept.entries()) {
                            data[HDMX_HEADER_SIZE + record * size + HDMX_RECORD_HEADER_SIZE + glyph] = hdmx.u8(from + HDMX_RECORD_HEADER_SIZE + old);
                        }
                    }

                    renumbered.set("hdmx", data);
                }

                const ltsh = readers.get("LTSH");

                if (ltsh !== undefined) {
                    const data = new Uint8Array(LTSH_HEADER_SIZE + kept.length);
                    const view = new DataView(data.buffer);

                    view.setUint16(0, ltsh.u16(0));
                    view.setUint16(2, kept.length);

                    for (const [glyph, old] of kept.entries()) {
                        data[LTSH_HEADER_SIZE + glyph] = ltsh.u8(LTSH_HEADER_SIZE + old);
                    }

                    renumbered.set("LTSH", data);
                }

                // VORG: uint16 major, minor, int16 defaultVertOriginY, uint16 count, then (glyph, int16 y) records by glyph.
                const vorg = readers.get("VORG");

                if (vorg !== undefined) {
                    const records: number[] = [];

                    for (let record = 0; record < vorg.u16(VORG_COUNT); record++) {
                        const at = VORG_HEADER_SIZE + 4 * record;
                        const glyph = map[vorg.u16(at)] ?? -1;

                        if (glyph >= 0) {
                            records.push(glyph, vorg.i16(at + 2));
                        }
                    }

                    const data = new Uint8Array(VORG_HEADER_SIZE + 2 * records.length);
                    const view = new DataView(data.buffer);

                    data.set(vorg.slice(0, VORG_COUNT));
                    view.setUint16(VORG_COUNT, records.length / 2);

                    for (const [index, value] of records.entries()) {
                        if (index % 2 === 0) {
                            view.setUint16(VORG_HEADER_SIZE + 2 * index, value);
                        } else {
                            view.setInt16(VORG_HEADER_SIZE + 2 * index, value);
                        }
                    }

                    renumbered.set("VORG", data);
                }

                for (const tag of ["GSUB", "GPOS"] as const) {
                    const layout = readers.get(tag);

                    if (layout !== undefined) {
                        renumbered.set(tag, remapLayout(layout, map, tag === "GPOS"));
                    }
                }

                const gdef = readers.get("GDEF");
                const kern = readers.get("kern");

                if (gdef !== undefined) {
                    renumbered.set("GDEF", remapGdef(gdef, map));
                }

                if (kern !== undefined) {
                    renumbered.set("kern", remapKern(kern, map));
                }

                return { kind: "font", bytes: writeSfnt(version, renumbered) };
            } catch (error) {
                if (!(error instanceof FontFileError)) {
                    throw error;
                }

                // A table the renumbering cannot rebuild: the ids are kept below.
            }
        }

        out.set(
            "cmap",
            writeCmap(characters, variations, glyph => glyph),
        );

        if (glyf !== undefined) {
            const written = writeGlyf(glyphCount, glyph => {
                const [start, end] = glyphRange(glyph);

                return glyphs.has(glyph) && end > start ? glyf.slice(start, end) : new Uint8Array(0);
            });

            out.set("glyf", written.glyf);
            out.set("loca", written.loca);
            out.set("head", written.head);
        } else if (cffFont !== undefined && cff !== undefined && usage !== undefined) {
            out.set("CFF ", writeCff(cffFont, cff, usage, glyphs, "keep"));
        }

        // The per-glyph metrics of the glyphs not kept, zeroed: no text reaches them, and runs of zeros compress to
        // almost nothing in the WOFF2 (a CJK face's hmtx and vmtx were a fifth of its subset). Glyph ids stay. The last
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

        return { kind: "font", bytes: writeSfnt(version, out) };
    } catch (error) {
        if (error instanceof FontFileError) {
            return { kind: "invalid", reason: error.message };
        }

        throw error;
    }
}
