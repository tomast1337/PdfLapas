// The GSUB, GPOS, GDEF and kern tables of a renumbered font subset (#845): each rebuilt with every glyph id mapped to
// its new one and every entry of a dropped glyph left out, the lookups, their order, flags, features and scripts kept,
// so the subset shapes the deck's text exactly as the installed face does. A rule that names a dropped glyph can never
// match the deck's text, so leaving it out changes nothing. A structure the rebuild does not know (a variable font's
// item variation store, device tables in value records, feature variations) makes it give up: the caller then keeps
// glyph ids instead (a FontFileError the caller catches).
import { FontFileError } from "#src/fontMetrics";
import type { TableReader } from "#src/fontSubset";

/** Old glyph id -> new one, -1 for a glyph the subset drops. */
export type GlyphMap = Int32Array;

// A table being written: its bytes, and the offsets in them to fill with where each child lands. Children are placed
// after their parent, in order; an offset counts from the start of the table that holds it.
type Packed = { data: number[]; links: { at: number; child: Packed; wide: boolean }[] };
// A table rebuilt for the subset, or none: no kept glyph reaches it (or its offset was null), so it is left out.
type Rebuilt = { kind: "table"; table: Packed } | { kind: "empty" };

const EMPTY: Rebuilt = { kind: "empty" };

// GSUB and GPOS: uint16 major and minor version, then Offset16 scriptList, featureList, lookupList, and from 1.1 an
// Offset32 featureVariations. A lookup: uint16 lookupType, lookupFlag, subTableCount, the offsets, then a uint16
// markFilteringSet when the flag says so.
const LAYOUT_SCRIPT_LIST = 4;
const LAYOUT_FEATURE_LIST = 6;
const LAYOUT_LOOKUP_LIST = 8;
const LAYOUT_FEATURE_VARIATIONS = 10;
const USE_MARK_FILTERING_SET = 0x0010;
const GSUB_EXTENSION = 7;
const GPOS_EXTENSION = 9;
// GPOS ValueFormat: the low four bits are int16 values, the next four Offset16 device tables.
const VALUE_DEVICE_FLAGS = 0x00f0;
// GDEF 1.0: Offset16 glyphClassDef, attachList, ligCaretList and markAttachClassDef from 4; 1.2 adds markGlyphSetsDef
// at 12, 1.3 an Offset32 itemVarStore at 14.
const GDEF_GLYPH_CLASS_DEF = 4;
const GDEF_ATTACH_LIST = 6;
const GDEF_LIG_CARET_LIST = 8;
const GDEF_MARK_ATTACH_CLASS_DEF = 10;
const GDEF_MARK_GLYPH_SETS = 12;
const GDEF_ITEM_VAR_STORE = 14;
// Features whose FeatureParams the rebuild knows the size of: 'size' (five uint16), 'ssXX' (version, nameID) and 'cvXX'
// (seven uint16, then charCount uint24 characters).
const SIZE_PARAMS = 10;
const STYLISTIC_SET_PARAMS = 4;
const CHARACTER_VARIANT_PARAMS = 14;

function packed(): Packed {
    return { data: [], links: [] };
}

function u16(node: Packed, value: number): void {
    node.data.push((value >> 8) & 0xff, value & 0xff);
}

function offset(node: Packed, child: Packed | Rebuilt, wide = false): void {
    if (!("kind" in child)) {
        node.links.push({ at: node.data.length, child, wide });
    } else if (child.kind === "table") {
        node.links.push({ at: node.data.length, child: child.table, wide });
    }

    node.data.push(...(wide ? [0, 0, 0, 0] : [0, 0]));
}

function raw(node: Packed, bytes: Uint8Array): void {
    for (const byte of bytes) {
        node.data.push(byte);
    }
}

/** `node` and its children laid out one after another, each offset filled in; one past 16 bits gives up. */
function pack(node: Packed, out: number[] = []): number[] {
    const start = out.length;

    for (const byte of node.data) {
        out.push(byte);
    }

    for (const { at, child, wide } of node.links) {
        const distance = out.length - start;

        if (!wide && distance > 0xffff) {
            throw new FontFileError("a rebuilt layout subtable is over 64 KB", "subsetFont");
        }

        pack(child, out);

        for (let byte = 0; byte < (wide ? 4 : 2); byte++) {
            out[start + at + byte] = (distance >>> (8 * ((wide ? 3 : 1) - byte))) & 0xff;
        }
    }

    return out;
}

/** The glyphs of an OpenType Coverage table at `at`, in coverage index order. */
export function coverageGlyphs(table: TableReader, at: number): number[] {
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
        throw new FontFileError(`a layout table has a coverage of unknown format ${format}`, "subsetFont");
    }

    return glyphs;
}

/** A Coverage table of `glyphs` (new ids, ascending), in whichever format is smaller. */
function writeCoverage(glyphs: readonly number[]): Packed {
    const ranges: [number, number, number][] = [];

    for (const [index, glyph] of glyphs.entries()) {
        const last = ranges.at(-1);

        if (last !== undefined && last[1] + 1 === glyph) {
            last[1] = glyph;
        } else {
            ranges.push([glyph, glyph, index]);
        }
    }

    const node = packed();

    if (3 * ranges.length < glyphs.length) {
        u16(node, 2);
        u16(node, ranges.length);

        for (const [start, end, index] of ranges) {
            u16(node, start);
            u16(node, end);
            u16(node, index);
        }
    } else {
        u16(node, 1);
        u16(node, glyphs.length);

        for (const glyph of glyphs) {
            u16(node, glyph);
        }
    }

    return node;
}

/** The coverage at `at` with each glyph's coverage index, kept glyphs only, as [old index, new glyph]. */
function keptCoverage(table: TableReader, at: number, map: GlyphMap): [number, number][] {
    const kept: [number, number][] = [];

    for (const [index, glyph] of coverageGlyphs(table, at).entries()) {
        const mapped = map[glyph] ?? -1;

        if (mapped >= 0) {
            kept.push([index, mapped]);
        }
    }

    return kept;
}

/** The coverage at `at` (an offset from `base`) remapped; empty when no glyph of it is kept, so it cannot match. */
function remappedCoverage(table: TableReader, base: number, at: number, map: GlyphMap): Rebuilt {
    const kept = keptCoverage(table, base + table.u16(at), map);

    return kept.length === 0 ? EMPTY : { kind: "table", table: writeCoverage(kept.map(([, glyph]) => glyph)) };
}

/** The ClassDef at `at` remapped to the kept glyphs, class values unchanged; a null offset stays empty. */
function remappedClassDef(table: TableReader, base: number, at: number, map: GlyphMap): Rebuilt {
    const relative = table.u16(at);

    if (relative === 0) {
        return EMPTY;
    }

    const def = base + relative;
    const format = table.u16(def);
    const classes: [number, number][] = [];

    if (format === 1) {
        const [start, count] = [table.u16(def + 2), table.u16(def + 4)];

        for (let index = 0; index < count; index++) {
            const mapped = map[start + index] ?? -1;
            const value = table.u16(def + 6 + 2 * index);

            if (mapped >= 0 && value !== 0) {
                classes.push([mapped, value]);
            }
        }
    } else if (format === 2) {
        const count = table.u16(def + 2);

        for (let index = 0; index < count; index++) {
            const range = def + 4 + 6 * index;
            const [start, end, value] = [table.u16(range), table.u16(range + 2), table.u16(range + 4)];

            // shortcut: walks every glyph of a range, up to 65,535 per ClassDef; a binary search over the kept glyphs
            // would be faster when a CJK face's ranges are long and its subset small.
            for (let glyph = start; glyph <= end && value !== 0; glyph++) {
                const mapped = map[glyph] ?? -1;

                if (mapped >= 0) {
                    classes.push([mapped, value]);
                }
            }
        }
    } else {
        throw new FontFileError(`a layout table has a class definition of unknown format ${format}`, "subsetFont");
    }

    classes.sort((a, b) => a[0] - b[0]);
    // Format 2 ranges of consecutive glyphs in one class.
    const ranges: [number, number, number][] = [];

    for (const [glyph, value] of classes) {
        const last = ranges.at(-1);

        if (last !== undefined && last[1] + 1 === glyph && last[2] === value) {
            last[1] = glyph;
        } else {
            ranges.push([glyph, glyph, value]);
        }
    }

    const node = packed();

    u16(node, 2);
    u16(node, ranges.length);

    for (const [start, end, value] of ranges) {
        u16(node, start);
        u16(node, end);
        u16(node, value);
    }

    return { kind: "table", table: node };
}

/** `count` uint16 glyph ids at `at` remapped, or "dropped" when one of them is. */
function remappedGlyphs(table: TableReader, at: number, count: number, map: GlyphMap): { kind: "glyphs"; glyphs: number[] } | { kind: "dropped" } {
    const glyphs: number[] = [];

    for (let index = 0; index < count; index++) {
        const mapped = map[table.u16(at + 2 * index)] ?? -1;

        if (mapped < 0) {
            return { kind: "dropped" };
        }

        glyphs.push(mapped);
    }

    return { kind: "glyphs", glyphs };
}

/** A Device or VariationIndex table at `at`, copied (it holds no glyph ids). */
function device(table: TableReader, at: number): Packed {
    const format = table.u16(at + 4);
    // DeltaFormat 1 to 3 pack 2, 4 or 8 bits per size from startSize to endSize; 0x8000 is a 6-byte VariationIndex.
    const bits = format === 1 ? 2 : format === 2 ? 4 : format === 3 ? 8 : 0;
    const sizes = table.u16(at + 2) - table.u16(at) + 1;
    const node = packed();

    if (bits === 0 && format !== 0x8000) {
        throw new FontFileError(`a layout table has a device table of unknown format ${format}`, "subsetFont");
    }

    raw(node, table.slice(at, at + 6 + (bits === 0 ? 0 : 2 * Math.ceil((Math.max(0, sizes) * bits) / 16))));

    return node;
}

/** The Anchor at `base + table.u16(at)`, copied with its device tables; empty for a null offset. */
function anchor(table: TableReader, base: number, at: number): Rebuilt {
    const relative = table.u16(at);

    if (relative === 0) {
        return EMPTY;
    }

    const start = base + relative;
    const format = table.u16(start);
    const node = packed();

    if (format === 1 || format === 2) {
        raw(node, table.slice(start, start + (format === 1 ? 6 : 8)));
    } else if (format === 3) {
        raw(node, table.slice(start, start + 6));

        for (const field of [6, 8]) {
            const deviceAt = table.u16(start + field);

            offset(node, deviceAt === 0 ? EMPTY : device(table, start + deviceAt));
        }
    } else {
        throw new FontFileError(`a GPOS anchor has unknown format ${format}`, "subsetFont");
    }

    return { kind: "table", table: node };
}

/** The byte size of a GPOS ValueRecord of `format`; device tables in it give up, as their offsets count from the subtable. */
function valueSize(format: number): number {
    let size = 0;

    if (format & VALUE_DEVICE_FLAGS) {
        throw new FontFileError("a GPOS value record has device tables", "subsetFont");
    }

    for (let bit = 0; bit < 4; bit++) {
        size += (format >> bit) & 1 ? 2 : 0;
    }

    return size;
}

/** The byte size of a (chained) context rule at `at` whose sequences are `chained` (backtrack, input, lookahead) or one input. */
function ruleSize(table: TableReader, at: number, chained: boolean): number {
    if (!chained) {
        return 4 + 2 * Math.max(0, table.u16(at) - 1) + 4 * table.u16(at + 2);
    }

    const backtrack = table.u16(at);
    const input = table.u16(at + 2 + 2 * backtrack);
    const lookahead = table.u16(at + 4 + 2 * backtrack + 2 * Math.max(0, input - 1));
    const records = at + 6 + 2 * backtrack + 2 * Math.max(0, input - 1) + 2 * lookahead;

    return records + 2 + 4 * table.u16(records) - at;
}

/** A (chained) context rule at `at`, its glyph sequences remapped when `map` is given (format 1), copied otherwise; empty when a glyph is dropped. */
function rule(table: TableReader, at: number, chained: boolean, map: GlyphMap | null): Rebuilt {
    const node = packed();
    const bytes = table.slice(at, at + ruleSize(table, at, chained));

    if (map === null) {
        raw(node, bytes);

        return { kind: "table", table: node };
    }

    // The positions of the counts and how many glyphs follow each: a context rule's input count comes first and its
    // glyphs after the lookup count; a chained rule has backtrack, input (less the first) and lookahead in turn.
    const sequences: [number, number][] = [];

    if (chained) {
        const backtrack = table.u16(at);
        const input = Math.max(0, table.u16(at + 2 + 2 * backtrack) - 1);

        sequences.push([at + 2, backtrack], [at + 4 + 2 * backtrack, input], [at + 6 + 2 * backtrack + 2 * input, table.u16(at + 4 + 2 * backtrack + 2 * input)]);
    } else {
        sequences.push([at + 4, Math.max(0, table.u16(at) - 1)]);
    }

    raw(node, bytes);

    for (const [start, count] of sequences) {
        const remapped = remappedGlyphs(table, start, count, map);

        if (remapped.kind === "dropped") {
            return EMPTY;
        }

        for (const [index, glyph] of remapped.glyphs.entries()) {
            node.data[start - at + 2 * index] = glyph >> 8;
            node.data[start - at + 2 * index + 1] = glyph & 0xff;
        }
    }

    return { kind: "table", table: node };
}

/** A RuleSet (uint16 count, then Offset16 rules) at `at` rebuilt; empty when no rule is left. */
function ruleSet(table: TableReader, at: number, chained: boolean, map: GlyphMap | null): Rebuilt {
    const rules: Packed[] = [];

    for (let index = 0; index < table.u16(at); index++) {
        const kept = rule(table, at + table.u16(at + 2 + 2 * index), chained, map);

        if (kept.kind === "table") {
            rules.push(kept.table);
        }
    }

    if (rules.length === 0) {
        return EMPTY;
    }

    const node = packed();

    u16(node, rules.length);

    for (const kept of rules) {
        offset(node, kept);
    }

    return { kind: "table", table: node };
}

/**
 * A subtable of the common shape "uint16 format, Offset16 coverage, `fields` uint16s, uint16 count, Offset16 per covered
 * glyph": each kept glyph's item rebuilt by `item` (empty drops the glyph). Empty when nothing is left.
 */
function coveredItems(table: TableReader, at: number, fields: number, map: GlyphMap, item: (itemAt: number) => Rebuilt): Rebuilt {
    const glyphs: number[] = [];
    const items: Packed[] = [];

    for (const [index, glyph] of keptCoverage(table, at + table.u16(at + 2), map)) {
        const relative = table.u16(at + 6 + 2 * fields + 2 * index);
        const kept = relative === 0 ? EMPTY : item(at + relative);

        if (kept.kind === "table") {
            glyphs.push(glyph);
            items.push(kept.table);
        }
    }

    if (glyphs.length === 0) {
        return EMPTY;
    }

    const node = packed();

    u16(node, table.u16(at));
    offset(node, writeCoverage(glyphs));

    for (let field = 0; field < fields; field++) {
        u16(node, table.u16(at + 4 + 2 * field));
    }

    u16(node, items.length);

    for (const kept of items) {
        offset(node, kept);
    }

    return { kind: "table", table: node };
}

/** A context (GSUB 5, GPOS 7) or chained context (GSUB 6, GPOS 8) subtable at `at` rebuilt; empty when it can no longer match. */
function contextSubtable(table: TableReader, at: number, chained: boolean, map: GlyphMap): Rebuilt {
    const format = table.u16(at);

    if (format === 1) {
        return coveredItems(table, at, 0, map, setAt => ruleSet(table, setAt, chained, map));
    }

    if (format === 2) {
        // Class sets are indexed by class, not by coverage index, and hold no glyph ids: copied with the class
        // definitions remapped.
        const coverage = remappedCoverage(table, at, at + 2, map);
        const defs = chained ? [4, 6, 8] : [4];
        const sets = at + 4 + 2 * defs.length;

        if (coverage.kind === "empty") {
            return EMPTY;
        }

        const node = packed();

        u16(node, 2);
        offset(node, coverage);

        for (const def of defs) {
            offset(node, remappedClassDef(table, at, at + def, map));
        }

        u16(node, table.u16(sets));

        for (let index = 0; index < table.u16(sets); index++) {
            const relative = table.u16(sets + 2 + 2 * index);

            offset(node, relative === 0 ? EMPTY : ruleSet(table, at + relative, chained, null));
        }

        return { kind: "table", table: node };
    }

    if (format === 3) {
        // Context: uint16 glyphCount, seqLookupCount, the glyphCount coverages, then the records. Chained: backtrack,
        // input and lookahead coverage arrays each after its count, then seqLookupCount and the records.
        const node = packed();
        const coverages = (start: number, count: number): boolean => {
            for (let index = 0; index < count; index++) {
                const coverage = remappedCoverage(table, at, start + 2 * index, map);

                if (coverage.kind === "empty") {
                    return false;
                }

                offset(node, coverage);
            }

            return true;
        };
        let cursor = at + 2;

        u16(node, 3);

        if (!chained) {
            const glyphCount = table.u16(at + 2);

            raw(node, table.slice(at + 2, at + 6));

            if (!coverages(at + 6, glyphCount)) {
                return EMPTY;
            }

            cursor = at + 6 + 2 * glyphCount;
            raw(node, table.slice(cursor, cursor + 4 * table.u16(at + 4)));

            return { kind: "table", table: node };
        }

        for (let sequence = 0; sequence < 3; sequence++) {
            const count = table.u16(cursor);

            u16(node, count);

            if (!coverages(cursor + 2, count)) {
                return EMPTY;
            }

            cursor += 2 + 2 * count;
        }

        raw(node, table.slice(cursor, cursor + 2 + 4 * table.u16(cursor)));

        return { kind: "table", table: node };
    }

    throw new FontFileError(`a ${chained ? "chained " : ""}context subtable has unknown format ${format}`, "subsetFont");
}

/** A GSUB subtable of `type` at `at` rebuilt; empty when it can no longer apply. */
function gsubSubtable(table: TableReader, type: number, at: number, map: GlyphMap): Rebuilt {
    const format = table.u16(at);

    if (type === 1) {
        // Format 1 adds a delta, which renumbering does not keep: always written as format 2.
        const covered = coverageGlyphs(table, at + table.u16(at + 2));
        const pairs: [number, number][] = [];

        if (format !== 1 && format !== 2) {
            throw new FontFileError(`a GSUB single substitution has unknown format ${format}`, "subsetFont");
        }

        for (const [index, source] of covered.entries()) {
            const glyph = map[source] ?? -1;
            const mapped = map[format === 1 ? (source + table.i16(at + 4)) & 0xffff : table.u16(at + 6 + 2 * index)] ?? -1;

            if (glyph >= 0 && mapped >= 0) {
                pairs.push([glyph, mapped]);
            }
        }

        if (pairs.length === 0) {
            return EMPTY;
        }

        const node = packed();

        u16(node, 2);
        offset(node, writeCoverage(pairs.map(([glyph]) => glyph)));
        u16(node, pairs.length);

        for (const [, substitute] of pairs) {
            u16(node, substitute);
        }

        return { kind: "table", table: node };
    }

    if (type === 2 || type === 3) {
        // A Sequence or AlternateSet: uint16 count, then the glyphs.
        return coveredItems(table, at, 0, map, setAt => {
            const remapped = remappedGlyphs(table, setAt + 2, table.u16(setAt), map);

            if (remapped.kind === "dropped") {
                return EMPTY;
            }

            const node = packed();

            u16(node, remapped.glyphs.length);

            for (const glyph of remapped.glyphs) {
                u16(node, glyph);
            }

            return { kind: "table", table: node };
        });
    }

    if (type === 4) {
        // A LigatureSet of Ligatures: uint16 ligatureGlyph, componentCount, then the components after the first.
        return coveredItems(table, at, 0, map, setAt => {
            const node = packed();
            const ligatures: Packed[] = [];

            for (let index = 0; index < table.u16(setAt); index++) {
                const ligatureAt = setAt + table.u16(setAt + 2 + 2 * index);
                const glyph = map[table.u16(ligatureAt)] ?? -1;
                const components = remappedGlyphs(table, ligatureAt + 4, Math.max(0, table.u16(ligatureAt + 2) - 1), map);

                if (glyph >= 0 && components.kind === "glyphs") {
                    const ligature = packed();

                    u16(ligature, glyph);
                    u16(ligature, components.glyphs.length + 1);

                    for (const component of components.glyphs) {
                        u16(ligature, component);
                    }

                    ligatures.push(ligature);
                }
            }

            if (ligatures.length === 0) {
                return EMPTY;
            }

            u16(node, ligatures.length);

            for (const ligature of ligatures) {
                offset(node, ligature);
            }

            return { kind: "table", table: node };
        });
    }

    if (type === 5 || type === 6) {
        return contextSubtable(table, at, type === 6, map);
    }

    if (type === 8) {
        // uint16 format, Offset16 coverage, backtrack count and coverages, lookahead count and coverages, then
        // glyphCount and a substitute per coverage index.
        const backtrack = table.u16(at + 4);
        const lookahead = table.u16(at + 6 + 2 * backtrack);
        const substitutes = at + 8 + 2 * backtrack + 2 * lookahead;
        const pairs: [number, number][] = [];

        for (const [index, glyph] of keptCoverage(table, at + table.u16(at + 2), map)) {
            const mapped = map[table.u16(substitutes + 2 + 2 * index)] ?? -1;

            if (mapped >= 0) {
                pairs.push([glyph, mapped]);
            }
        }

        const node = packed();

        if (pairs.length === 0) {
            return EMPTY;
        }

        u16(node, 1);
        offset(node, writeCoverage(pairs.map(([glyph]) => glyph)));

        for (const [count, start] of [
            [backtrack, at + 6],
            [lookahead, at + 8 + 2 * backtrack],
        ] as const) {
            u16(node, count);

            for (let index = 0; index < count; index++) {
                const coverage = remappedCoverage(table, at, start + 2 * index, map);

                if (coverage.kind === "empty") {
                    return EMPTY;
                }

                offset(node, coverage);
            }
        }

        u16(node, pairs.length);

        for (const [, substitute] of pairs) {
            u16(node, substitute);
        }

        return { kind: "table", table: node };
    }

    throw new FontFileError(`GSUB lookup type ${type} is unknown`, "subsetFont");
}

/** A MarkArray (uint16 count, then uint16 class and Offset16 anchor per mark) at `at`, the marks of `kept` coverage indices. */
function markArray(table: TableReader, at: number, kept: readonly [number, number][]): Packed {
    const node = packed();

    u16(node, kept.length);

    for (const [index] of kept) {
        u16(node, table.u16(at + 2 + 4 * index));
        offset(node, anchor(table, at, at + 4 + 4 * index));
    }

    return node;
}

/** A GPOS subtable of `type` at `at` rebuilt; empty when it can no longer apply. */
function gposSubtable(table: TableReader, type: number, at: number, map: GlyphMap): Rebuilt {
    const format = table.u16(at);

    if (type === 1) {
        const valueFormat = table.u16(at + 4);
        const kept = keptCoverage(table, at + table.u16(at + 2), map);
        const node = packed();

        if (kept.length === 0) {
            return EMPTY;
        }

        u16(node, format);
        offset(node, writeCoverage(kept.map(([, glyph]) => glyph)));
        u16(node, valueFormat);

        if (format === 1) {
            raw(node, table.slice(at + 6, at + 6 + valueSize(valueFormat)));

            return { kind: "table", table: node };
        }

        if (format !== 2) {
            throw new FontFileError(`a GPOS single adjustment has unknown format ${format}`, "subsetFont");
        }

        const size = valueSize(valueFormat);

        u16(node, kept.length);

        for (const [index] of kept) {
            raw(node, table.slice(at + 8 + size * index, at + 8 + size * (index + 1)));
        }

        return { kind: "table", table: node };
    }

    if (type === 2) {
        const [format1, format2] = [table.u16(at + 4), table.u16(at + 6)];

        if (format === 1) {
            // A PairSet: uint16 count, then the second glyph and two value records per pair.
            return coveredItems(table, at, 2, map, setAt => {
                const count = table.u16(setAt);
                const size = 2 + valueSize(format1) + valueSize(format2);
                const node = packed();
                let kept = 0;

                u16(node, 0);

                for (let index = 0; index < count; index++) {
                    const record = setAt + 2 + size * index;
                    const second = map[table.u16(record)] ?? -1;

                    if (second >= 0) {
                        u16(node, second);
                        raw(node, table.slice(record + 2, record + size));
                        kept++;
                    }
                }

                node.data[0] = kept >> 8;
                node.data[1] = kept & 0xff;

                return kept === 0 ? EMPTY : { kind: "table", table: node };
            });
        }

        if (format === 2) {
            const coverage = remappedCoverage(table, at, at + 2, map);
            const [class1, class2] = [table.u16(at + 12), table.u16(at + 14)];
            const size = valueSize(format1) + valueSize(format2);
            const node = packed();

            if (coverage.kind === "empty") {
                return EMPTY;
            }

            u16(node, 2);
            offset(node, coverage);
            u16(node, format1);
            u16(node, format2);
            offset(node, remappedClassDef(table, at, at + 8, map));
            offset(node, remappedClassDef(table, at, at + 10, map));
            u16(node, class1);
            u16(node, class2);
            raw(node, table.slice(at + 16, at + 16 + class1 * class2 * size));

            return { kind: "table", table: node };
        }

        throw new FontFileError(`a GPOS pair adjustment has unknown format ${format}`, "subsetFont");
    }

    if (type === 3) {
        const kept = keptCoverage(table, at + table.u16(at + 2), map);
        const node = packed();

        if (kept.length === 0) {
            return EMPTY;
        }

        u16(node, 1);
        offset(node, writeCoverage(kept.map(([, glyph]) => glyph)));
        u16(node, kept.length);

        for (const [index] of kept) {
            offset(node, anchor(table, at, at + 6 + 4 * index));
            offset(node, anchor(table, at, at + 8 + 4 * index));
        }

        return { kind: "table", table: node };
    }

    if (type === 4 || type === 5 || type === 6) {
        // uint16 format, Offset16 mark coverage, base (ligature, mark2) coverage, uint16 markClassCount, Offset16
        // markArray, base (ligature, mark2) array.
        const marks = keptCoverage(table, at + table.u16(at + 2), map);
        const bases = keptCoverage(table, at + table.u16(at + 4), map);
        const classCount = table.u16(at + 6);
        const [marksAt, basesAt] = [at + table.u16(at + 8), at + table.u16(at + 10)];
        const node = packed();
        const baseArray = packed();

        if (marks.length === 0 || bases.length === 0) {
            return EMPTY;
        }

        u16(node, format);
        offset(node, writeCoverage(marks.map(([, glyph]) => glyph)));
        offset(node, writeCoverage(bases.map(([, glyph]) => glyph)));
        u16(node, classCount);
        offset(node, markArray(table, marksAt, marks));
        u16(baseArray, bases.length);

        for (const [index] of bases) {
            if (type === 5) {
                // A LigatureAttach: uint16 componentCount, then markClassCount anchors per component.
                const attachAt = basesAt + table.u16(basesAt + 2 + 2 * index);
                const attach = packed();

                u16(attach, table.u16(attachAt));

                for (let slot = 0; slot < table.u16(attachAt) * classCount; slot++) {
                    offset(attach, anchor(table, attachAt, attachAt + 2 + 2 * slot));
                }

                offset(baseArray, attach);
            } else {
                for (let slot = 0; slot < classCount; slot++) {
                    offset(baseArray, anchor(table, basesAt, basesAt + 2 + 2 * (index * classCount + slot)));
                }
            }
        }

        offset(node, baseArray);

        return { kind: "table", table: node };
    }

    if (type === 7 || type === 8) {
        return contextSubtable(table, at, type === 8, map);
    }

    throw new FontFileError(`GPOS lookup type ${type} is unknown`, "subsetFont");
}

/** A ScriptList or FeatureList at `at` copied; neither holds glyph ids. */
function copyList(table: TableReader, at: number, features: boolean): Packed {
    const node = packed();
    const count = table.u16(at);

    u16(node, count);

    for (let index = 0; index < count; index++) {
        const record = at + 2 + 6 * index;
        const tag = String.fromCharCode(table.u8(record), table.u8(record + 1), table.u8(record + 2), table.u8(record + 3));
        const itemAt = at + table.u16(record + 4);
        const item = packed();

        raw(node, table.slice(record, record + 4));
        offset(node, item);

        if (features) {
            // A Feature: Offset16 featureParams, uint16 lookupIndexCount, the indices.
            const paramsAt = table.u16(itemAt);

            if (paramsAt === 0) {
                u16(item, 0);
            } else {
                const params = packed();
                const size = tag === "size" ? SIZE_PARAMS : tag.startsWith("ss") ? STYLISTIC_SET_PARAMS : tag.startsWith("cv") ? CHARACTER_VARIANT_PARAMS + 3 * table.u16(itemAt + paramsAt + 12) : -1;

                if (size < 0) {
                    throw new FontFileError(`the feature ${tag} has parameters of unknown size`, "subsetFont");
                }

                raw(params, table.slice(itemAt + paramsAt, itemAt + paramsAt + size));
                offset(item, params);
            }

            raw(item, table.slice(itemAt + 2, itemAt + 4 + 2 * table.u16(itemAt + 2)));
        } else {
            // A Script: Offset16 defaultLangSys, uint16 langSysCount, then (tag, Offset16 LangSys) records; a LangSys
            // is uint16 lookupOrder, requiredFeatureIndex, featureIndexCount and the indices.
            const langSys = (langAt: number) => {
                const lang = packed();

                raw(lang, table.slice(langAt, langAt + 6 + 2 * table.u16(langAt + 4)));

                return lang;
            };
            const defaultAt = table.u16(itemAt);
            const langCount = table.u16(itemAt + 2);

            offset(item, defaultAt === 0 ? EMPTY : langSys(itemAt + defaultAt));
            u16(item, langCount);

            for (let lang = 0; lang < langCount; lang++) {
                const langRecord = itemAt + 4 + 6 * lang;

                raw(item, table.slice(langRecord, langRecord + 4));
                offset(item, langSys(itemAt + table.u16(langRecord + 4)));
            }
        }
    }

    return node;
}

/**
 * A GSUB or GPOS table renumbered by `map`. Every lookup is kept, in place, so the features' lookup indices hold; its
 * subtables are written behind Extension subtables (32-bit offsets), so no 16-bit offset overflows however large the
 * subset; a subtable no kept glyph reaches is left out.
 */
export function remapLayout(table: TableReader, map: GlyphMap, gpos: boolean): Uint8Array {
    const [major, minor] = [table.u16(0), table.u16(2)];

    if (major !== 1 || minor > 1) {
        throw new FontFileError(`${gpos ? "GPOS" : "GSUB"} version ${major}.${minor} is unknown`, "subsetFont");
    }

    if (minor === 1 && table.u32(LAYOUT_FEATURE_VARIATIONS) !== 0) {
        throw new FontFileError(`${gpos ? "GPOS" : "GSUB"} has feature variations`, "subsetFont");
    }

    const extension = gpos ? GPOS_EXTENSION : GSUB_EXTENSION;
    const lookupList = table.u16(LAYOUT_LOOKUP_LIST);
    const lookupCount = table.u16(lookupList);
    const header = packed();

    u16(header, 1);
    u16(header, 0);
    offset(header, copyList(table, table.u16(LAYOUT_SCRIPT_LIST), false));
    offset(header, copyList(table, table.u16(LAYOUT_FEATURE_LIST), true));
    u16(header, 0);
    const out = pack(header);
    const lookupListAt = out.length;

    if (lookupListAt > 0xffff) {
        throw new FontFileError("the rebuilt script and feature lists are over 64 KB", "subsetFont");
    }

    out[LAYOUT_LOOKUP_LIST] = lookupListAt >> 8;
    out[LAYOUT_LOOKUP_LIST + 1] = lookupListAt & 0xff;
    // The LookupList, then each lookup with its Extension subtables (uint16 format 1, extensionLookupType, Offset32 to
    // the subtable) right after it, then every subtable; `pending` holds each Extension's place and its subtable.
    const heads: number[] = [];
    const pending: { extensionAt: number; bytes: number[] }[] = [];
    const lookupsAt = lookupListAt + 2 + 2 * lookupCount;
    const push16 = (bytes: number[], value: number) => bytes.push((value >> 8) & 0xff, value & 0xff);

    push16(out, lookupCount);

    for (let index = 0; index < lookupCount; index++) {
        const at = lookupList + table.u16(lookupList + 2 + 2 * index);
        const [lookupType, flag, count] = [table.u16(at), table.u16(at + 2), table.u16(at + 4)];
        const subtables: number[][] = [];
        let type = lookupType;

        for (let sub = 0; sub < count; sub++) {
            const subAt = at + table.u16(at + 6 + 2 * sub);
            const real = lookupType === extension ? subAt + table.u32(subAt + 4) : subAt;

            type = lookupType === extension ? table.u16(subAt + 2) : lookupType;
            const rebuilt = gpos ? gposSubtable(table, type, real, map) : gsubSubtable(table, type, real, map);

            if (rebuilt.kind === "table") {
                subtables.push(pack(rebuilt.table));
            }
        }

        const headAt = lookupsAt + heads.length;

        if (headAt - lookupListAt > 0xffff) {
            throw new FontFileError("the rebuilt lookups are over 64 KB", "subsetFont");
        }

        push16(out, headAt - lookupListAt);
        // A lookup left with no subtables keeps its place.
        push16(heads, subtables.length === 0 ? lookupType : extension);
        push16(heads, flag);
        push16(heads, subtables.length);
        const extensionsAt = 6 + 2 * subtables.length + (flag & USE_MARK_FILTERING_SET ? 2 : 0);

        for (let sub = 0; sub < subtables.length; sub++) {
            push16(heads, extensionsAt + 8 * sub);
        }

        if (flag & USE_MARK_FILTERING_SET) {
            push16(heads, table.u16(at + 6 + 2 * count));
        }

        for (const bytes of subtables) {
            pending.push({ extensionAt: lookupsAt + heads.length, bytes });
            push16(heads, 1);
            push16(heads, type);
            heads.push(0, 0, 0, 0);
        }
    }

    for (const byte of heads) {
        out.push(byte);
    }

    for (const { extensionAt, bytes } of pending) {
        const distance = out.length - extensionAt;

        for (let byte = 0; byte < 4; byte++) {
            out[extensionAt + 4 + byte] = (distance >>> (8 * (3 - byte))) & 0xff;
        }

        for (const byte of bytes) {
            out.push(byte);
        }
    }

    return Uint8Array.from(out);
}

/** A GDEF table renumbered by `map`. */
export function remapGdef(table: TableReader, map: GlyphMap): Uint8Array {
    const [major, minor] = [table.u16(0), table.u16(2)];

    if (major !== 1 || minor > 3 || (minor === 3 && table.u32(GDEF_ITEM_VAR_STORE) !== 0)) {
        throw new FontFileError(`GDEF version ${major}.${minor} or its item variation store is not supported`, "subsetFont");
    }

    const node = packed();
    // AttachList and LigCaretList: Offset16 coverage, uint16 count, then an Offset16 per covered glyph to an AttachPoint
    // (uint16 count, point indices) or LigGlyph (uint16 caretCount, Offset16 CaretValues of 4 bytes, format 3 with a
    // device table after its coordinate).
    const perGlyph = (field: number, item: (itemAt: number) => Packed): Rebuilt => {
        const relative = table.u16(field);

        if (relative === 0) {
            return EMPTY;
        }

        const listAt = relative;
        const kept = keptCoverage(table, listAt + table.u16(listAt), map);
        const list = packed();

        offset(list, writeCoverage(kept.map(([, glyph]) => glyph)));
        u16(list, kept.length);

        for (const [index] of kept) {
            offset(list, item(listAt + table.u16(listAt + 4 + 2 * index)));
        }

        return { kind: "table", table: list };
    };

    u16(node, major);
    u16(node, minor === 3 ? 2 : minor);
    offset(node, remappedClassDef(table, 0, GDEF_GLYPH_CLASS_DEF, map));
    offset(
        node,
        perGlyph(GDEF_ATTACH_LIST, itemAt => {
            const item = packed();

            raw(item, table.slice(itemAt, itemAt + 2 + 2 * table.u16(itemAt)));

            return item;
        }),
    );
    offset(
        node,
        perGlyph(GDEF_LIG_CARET_LIST, itemAt => {
            const item = packed();

            u16(item, table.u16(itemAt));

            for (let caret = 0; caret < table.u16(itemAt); caret++) {
                const caretAt = itemAt + table.u16(itemAt + 2 + 2 * caret);
                const value = packed();

                raw(value, table.slice(caretAt, caretAt + 4));

                if (table.u16(caretAt) === 3) {
                    offset(value, device(table, caretAt + table.u16(caretAt + 4)));
                }

                offset(item, value);
            }

            return item;
        }),
    );
    offset(node, remappedClassDef(table, 0, GDEF_MARK_ATTACH_CLASS_DEF, map));

    if (minor >= 2) {
        // MarkGlyphSetsDef: uint16 format 1, count, then Offset32 coverages. An empty set keeps its index.
        const setsAt = table.u16(GDEF_MARK_GLYPH_SETS);
        const sets = packed();

        if (setsAt !== 0) {
            u16(sets, 1);
            u16(sets, table.u16(setsAt + 2));

            for (let index = 0; index < table.u16(setsAt + 2); index++) {
                const kept = keptCoverage(table, setsAt + table.u32(setsAt + 4 + 4 * index), map);

                offset(sets, writeCoverage(kept.map(([, glyph]) => glyph)), true);
            }
        }

        offset(node, setsAt === 0 ? EMPTY : sets);
    }

    return Uint8Array.from(pack(node));
}

/** A kern table (OpenType version 0, format 0 subtables) renumbered by `map`, pairs of dropped glyphs left out. */
export function remapKern(table: TableReader, map: GlyphMap): Uint8Array {
    if (table.u16(0) !== 0) {
        throw new FontFileError("an Apple kern table is not supported", "subsetFont");
    }

    const out: number[] = [];
    const push16 = (value: number) => out.push((value >> 8) & 0xff, value & 0xff);
    let at = 4;

    push16(0);
    push16(table.u16(2));

    for (let index = 0; index < table.u16(2); index++) {
        // uint16 version, length, coverage (format in the high byte), then nPairs, searchRange, entrySelector,
        // rangeShift and 6-byte (left, right, value) pairs.
        const [length, coverage] = [table.u16(at + 2), table.u16(at + 4)];

        if (coverage >> 8 !== 0) {
            throw new FontFileError(`a kern subtable has format ${coverage >> 8}`, "subsetFont");
        }

        const pairs: number[][] = [];

        for (let pair = 0; pair < table.u16(at + 6); pair++) {
            const record = at + 14 + 6 * pair;
            const [left, right] = [map[table.u16(record)] ?? -1, map[table.u16(record + 2)] ?? -1];

            if (left >= 0 && right >= 0) {
                pairs.push([left, right, table.u16(record + 4)]);
            }
        }

        // searchRange is 6 times the largest power of two not above nPairs; entrySelector its log2.
        const selector = Math.floor(Math.log2(Math.max(1, pairs.length)));

        push16(0);
        push16(Math.min(0xffff, 14 + 6 * pairs.length));
        push16(coverage);
        push16(pairs.length);
        push16(6 << selector);
        push16(selector);
        push16(Math.max(0, 6 * pairs.length - (6 << selector)));

        for (const [left = 0, right = 0, value = 0] of pairs) {
            push16(left);
            push16(right);
            push16(value);
        }

        // A format 0 subtable's length field overflows past 10,920 pairs; its pair count does not.
        at += Math.max(length, 14 + 6 * table.u16(at + 6));
    }

    return Uint8Array.from(out);
}
