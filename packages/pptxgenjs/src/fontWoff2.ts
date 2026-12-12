// WOFF 2.0 (W3C, 2018) of an sfnt: its tables in one Brotli stream, for embedFonts' data: URIs (#845). A subset keeps
// every glyph id, so a CJK face carries whole-font hmtx, vmtx, GSUB and a CFF index of empty charstrings; one Brotli
// stream over all tables shrinks those runs further than WOFF 1.0's per-table zlib. brotliCompress() is plain
// TypeScript, so the browser build needs no Node module and the same font gives the same bytes everywhere. Chromium,
// fontkit (PDFKit) and pdf-core read WOFF2.

import { brotliCompress } from "#src/brotli";

// sfnt: uint32 version, uint16 numTables at 4, then 16-byte records (tag, checksum, offset, length) from byte 12.
const SFNT_HEADER_SIZE = 12;
const SFNT_RECORD_SIZE = 16;
// WOFF2: a 48-byte header (signature, flavor, length, numTables, reserved, totalSfntSize, totalCompressedSize, version,
// then the metadata and private blocks, here empty), then a directory entry per table, then the Brotli stream.
const WOFF2_SIGNATURE = 0x774f4632; // wOF2
const WOFF2_HEADER_SIZE = 48;
// A directory entry's flags: bits 0-5 the tag's index in KNOWN_TAGS (63: the tag follows), bits 6-7 the transform
// version. glyf and loca are written untransformed (version 3, the null transform): the glyf transform saves about 0.1%
// of a subset's WOFF2 and needs an encoder of its own.
const CUSTOM_TAG = 63;
const NULL_GLYF_TRANSFORM = 3 << 6;
// WOFF2 5.1, the tags a flags byte names by index.
const KNOWN_TAGS: readonly string[] = [
    "cmap",
    "head",
    "hhea",
    "hmtx",
    "maxp",
    "name",
    "OS/2",
    "post",
    "cvt ",
    "fpgm",
    "glyf",
    "loca",
    "prep",
    "CFF ",
    "VORG",
    "EBDT",
    "EBLC",
    "gasp",
    "hdmx",
    "kern",
    "LTSH",
    "PCLT",
    "VDMX",
    "vhea",
    "vmtx",
    "BASE",
    "GDEF",
    "GPOS",
    "GSUB",
    "EBSC",
    "JSTF",
    "MATH",
    "CBDT",
    "CBLC",
    "COLR",
    "CPAL",
    "SVG ",
    "sbix",
    "acnt",
    "avar",
    "bdat",
    "bloc",
    "bsln",
    "cvar",
    "fdsc",
    "feat",
    "fmtx",
    "fvar",
    "gvar",
    "hsty",
    "just",
    "lcar",
    "mort",
    "morx",
    "opbd",
    "prop",
    "trak",
    "Zapf",
    "Silf",
    "Glat",
    "Gloc",
    "Feat",
    "Sill",
];

/** `sfnt`, a font subsetFont() wrote (its table records sorted by tag, each table 4-byte aligned), as WOFF 2.0. */
export function woff2Font(sfnt: Uint8Array): Uint8Array {
    const view = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
    const count = view.getUint16(4);
    const tables: { tag: string; data: Uint8Array }[] = [];
    let size = 0;

    for (let index = 0; index < count; index++) {
        const record = SFNT_HEADER_SIZE + SFNT_RECORD_SIZE * index;
        const [offset, length] = [view.getUint32(record + 8), view.getUint32(record + 12)];

        tables.push({ tag: String.fromCharCode(...sfnt.subarray(record, record + 4)), data: sfnt.subarray(offset, offset + length) });
        size += length;
    }

    // loca follows glyf in the directory (WOFF2 5.3); the decoder writes the sfnt's tables back in tag order.
    const loca = tables.findIndex(table => table.tag === "loca");
    const glyf = tables.findIndex(table => table.tag === "glyf");

    if (loca >= 0 && glyf >= 0) {
        tables.splice(glyf + 1, 0, ...tables.splice(loca, 1));
    }

    // The directory, and the tables back to back without padding, which is what the Brotli stream holds.
    const directory: number[] = [];
    const stream = new Uint8Array(size);
    let at = 0;

    for (const table of tables) {
        const known = KNOWN_TAGS.indexOf(table.tag);
        const transform = table.tag === "glyf" || table.tag === "loca" ? NULL_GLYF_TRANSFORM : 0;

        directory.push((known >= 0 ? known : CUSTOM_TAG) | transform);

        if (known < 0) {
            for (let i = 0; i < 4; i++) {
                directory.push(table.tag.charCodeAt(i));
            }
        }

        // origLength as UIntBase128: 7 bits a byte, most significant first, the high bit set on all but the last.
        const length = table.data.byteLength;

        for (let shift = Math.floor((31 - Math.clz32(length | 1)) / 7) * 7; shift > 0; shift -= 7) {
            directory.push(0x80 | ((length >>> shift) & 0x7f));
        }

        directory.push(length & 0x7f);
        stream.set(table.data, at);
        at += length;
    }

    const compressed = brotliCompress(stream);
    const start = WOFF2_HEADER_SIZE + directory.length;
    // The file ends on a 4-byte boundary (WOFF2 5.4, the padding after the stream).
    const out = new Uint8Array((start + compressed.byteLength + 3) & ~3);
    const header = new DataView(out.buffer);

    header.setUint32(0, WOFF2_SIGNATURE);
    header.setUint32(4, view.getUint32(0));
    header.setUint32(8, out.byteLength);
    header.setUint16(12, count);
    // totalSfntSize: the sfnt as written, which pads each table to 4 bytes.
    header.setUint32(16, sfnt.byteLength);
    header.setUint32(20, compressed.byteLength);
    header.setUint16(24, 1);
    out.set(directory, WOFF2_HEADER_SIZE);
    out.set(compressed, start);

    return out;
}
