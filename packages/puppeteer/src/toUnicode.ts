import { deflateSync, inflateSync } from "node:zlib";
import { appendObjects, object, objectOffsets, type PdfObject, pdfText, type PdfUpdate, type PdfUpdateFailure, readTrailer } from "./pdfUpdate";

/**
 * Skia builds a font's ToUnicode CMap from the face's cmap read backwards, one code point per glyph, and keeps the
 * lowest (SkPDFMakeToUnicodeCmap over SkTypeface::getGlyphToUnicodeMap). A CJK face that maps a Kangxi radical and its
 * unified ideograph to one glyph (Yu Gothic: U+2F47 and U+65E5 to one glyph, U+2F42 and U+6587 to another) gets the
 * radical in its CMap. Skia wraps each such glyph drawn for the ideograph in an /ActualText span, which pdftotext reads,
 * but an extractor that reads only the CMap (pdfminer, and search or copy in viewers that ignore /ActualText) gives the
 * radical. `withUnifiedIdeographs` rewrites each CMap entry naming a radical or compatibility ideograph as the unified
 * ideograph it decomposes to (NFKC) when `drawnText`, the printed page's text, contains that ideograph and never the
 * character itself: then no glyph was drawn for the character, and the entry comes only from the shared glyph. A character the deck does contain keeps its
 * entry, and the ideograph its /ActualText span.
 */
export function withUnifiedIdeographs(pdf: Uint8Array, drawnText: string): PdfUpdate {
    // Most decks have no ideograph: their PDF is not read again.
    if (!UNIFIED_IDEOGRAPH.test(drawnText)) {
        return { kind: "pdf", pdf };
    }

    const text = pdfText(pdf);
    const offsetsRead = objectOffsets(text);

    if (offsetsRead.kind === "unexpected-shape") {
        return cmapError(offsetsRead.problem);
    }

    const offsets = offsetsRead.offsets;
    const numbers = new Set<number>();

    for (const match of text.matchAll(TO_UNICODE_ALL)) {
        numbers.add(Number(match[1]));
    }

    const objects: PdfObject[] = [];

    for (const number of numbers) {
        const cmapObject = object(text, offsets, number);

        if (cmapObject.kind === "unexpected-shape") {
            return cmapError(cmapObject.problem);
        }

        const { dictionary, data } = cmapObject;

        // A CMap that is not a stream, or is filtered otherwise than Skia does, is not one Skia wrote: it stays.
        if (data === undefined || (ANY_FILTER.test(dictionary) && (!FLATE.test(dictionary) || dictionary.includes("/DecodeParms")))) {
            continue;
        }

        const cmap = ANY_FILTER.test(dictionary) ? inflateSync(Buffer.from(data, "latin1")).toString("latin1") : data;
        const rewritten = unifiedIdeographCmap(cmap, drawnText);

        if (rewritten.kind === "changed") {
            const stream = deflateSync(Buffer.from(rewritten.cmap, "latin1"));

            objects.push({ number, generation: 0, body: `<</Filter /FlateDecode\n/Length ${stream.length}>> stream\n${stream.toString("latin1")}\nendstream` });
        }
    }

    if (!objects.length) {
        return { kind: "pdf", pdf };
    }

    const read = readTrailer(text);

    if (read.kind === "unexpected-shape") {
        return cmapError(read.problem);
    }

    return { kind: "pdf", pdf: appendObjects(pdf, read.trailer, objects) };
}

/**
 * `cmap`, a ToUnicode CMap, with its entries for a radical or compatibility ideograph absent from `drawnText` mapped to
 * the unified ideograph instead when `drawnText` has that ideograph. A changed CMap lists every entry as bfchar, ranges expanded; one it cannot read
 * (no entries, or an entry that is not a single hex code) is unchanged.
 */
export function unifiedIdeographCmap(cmap: string, drawnText: string): { kind: "changed"; cmap: string } | { kind: "unchanged" } {
    const entries: [string, string][] = [];

    for (const [, body = ""] of cmap.matchAll(BFCHAR_BLOCK)) {
        for (const [, code = "", unicode = ""] of body.matchAll(BFCHAR_ENTRY)) {
            entries.push([code, unicode]);
        }
    }

    for (const [, body = ""] of cmap.matchAll(BFRANGE_BLOCK)) {
        for (const [, low = "", high = "", start = "", list] of body.matchAll(BFRANGE_ENTRY)) {
            const first = Number.parseInt(low, 16);
            const count = Number.parseInt(high, 16) - first + 1;
            const destinations = list === undefined ? [] : [...list.matchAll(HEX_STRING)];

            // ISO 32000-1 9.10.3: a range's destination string is incremented in its last byte; an array lists each one.
            if (!(count > 0 && count <= RANGE_MAX) || (list !== undefined && destinations.length !== count)) {
                return { kind: "unchanged" };
            }

            for (let index = 0; index < count; index++) {
                const code = (first + index).toString(16).toUpperCase().padStart(low.length, "0");
                const unicode = list === undefined ? `${start.slice(0, -2)}${((Number.parseInt(start.slice(-2), 16) + index) & 0xff).toString(16).toUpperCase().padStart(2, "0")}` : (destinations[index]?.[1] ?? "");

                entries.push([code, unicode]);
            }
        }
    }

    let changed = false;

    for (const entry of entries) {
        const [, unicode] = entry;

        if (unicode.length % 4 !== 0) {
            continue;
        }

        const units: number[] = [];

        for (let index = 0; index < unicode.length; index += 4) {
            units.push(Number.parseInt(unicode.slice(index, index + 4), 16));
        }

        const character = String.fromCharCode(...units);
        const point = character.codePointAt(0) ?? 0;

        if ([...character].length !== 1 || !REPLACEABLE.some(([low, high]) => point >= low && point <= high)) {
            continue;
        }

        const unified = character.normalize("NFKC");

        if ([...unified].length !== 1 || unified === character || drawnText.includes(character) || !drawnText.includes(unified)) {
            continue;
        }

        let hex = "";

        for (let index = 0; index < unified.length; index++) {
            hex += unified.charCodeAt(index).toString(16).toUpperCase().padStart(4, "0");
        }

        entry[1] = hex;
        changed = true;
    }

    const head = cmap.search(FIRST_BLOCK);
    const tail = cmap.lastIndexOf("endcmap");

    if (!changed || head < 0 || tail < head) {
        return { kind: "unchanged" };
    }

    let blocks = "";

    for (let index = 0; index < entries.length; index += BLOCK_MAX) {
        const block = entries.slice(index, index + BLOCK_MAX);

        blocks += `${block.length} beginbfchar\n`;
        for (const [code, unicode] of block) {
            blocks += `<${code}> <${unicode}>\n`;
        }

        blocks += "endbfchar\n";
    }

    return { kind: "changed", cmap: `${cmap.slice(0, head)}${blocks}${cmap.slice(tail)}` };
}

// CJK Unified Ideographs, Extension A and the supplementary-plane extensions: every character NFKC maps a replaceable one to.
const UNIFIED_IDEOGRAPH = /[\u3400-\u4dbf\u4e00-\u9fff\u{20000}-\u{3134f}]/u;
const TO_UNICODE_ALL = /\/ToUnicode\s+(\d+)\s+\d+\s+R/g;
const FLATE = /\/Filter\s*\/FlateDecode\b/;
const ANY_FILTER = /\/Filter\b/;
const FIRST_BLOCK = /\d+\s+beginbf(?:char|range)/;
const BFCHAR_BLOCK = /beginbfchar([\s\S]*?)endbfchar/g;
const BFRANGE_BLOCK = /beginbfrange([\s\S]*?)endbfrange/g;
const BFCHAR_ENTRY = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g;
const BFRANGE_ENTRY = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g;
const HEX_STRING = /<([0-9A-Fa-f]*)>/g;
// ISO 32000-1 9.10.3 and Adobe Technical Note 5014: at most 100 entries a block, a range within one last byte.
const BLOCK_MAX = 100;
const RANGE_MAX = 256;
// Code points a face may share a glyph with a unified ideograph, which NFKC maps them to: Kangxi Radicals, CJK
// Radicals Supplement (U+2E9F, U+2EF3), CJK Compatibility Ideographs and their supplement.
const REPLACEABLE: readonly (readonly [number, number])[] = [
    [0x2e80, 0x2fdf],
    [0xf900, 0xfaff],
    [0x2f800, 0x2fa1f],
];

function cmapError(problem: string): PdfUpdateFailure {
    return { kind: "failed", message: `Cannot rewrite the PDF's ToUnicode maps: Chromium's PDF is not in the shape expected (${problem}). Report it with the Chromium version.` };
}
