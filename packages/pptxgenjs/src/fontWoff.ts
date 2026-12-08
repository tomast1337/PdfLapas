// WOFF 1.0 (W3C, 2012) of an sfnt: its tables each zlib-compressed, for embedFonts' data: URIs (#845). A subset keeps
// every glyph id, so a CJK face carries whole-font hmtx, vmtx, GSUB and a CFF index of empty charstrings; deflate
// shrinks those runs to a fraction. Chromium, fontkit (PDFKit) and pdf-core read WOFF; fflate's deflate is pure
// JavaScript, so the same font gives the same bytes on every runtime.
import { zlibSync } from "fflate";

// sfnt: uint32 version, uint16 numTables at 4, then 16-byte records (tag, checksum, offset, length) from byte 12.
const SFNT_HEADER_SIZE = 12;
const SFNT_RECORD_SIZE = 16;
// WOFF: a 44-byte header (signature, flavor, length, numTables, reserved, totalSfntSize, version, metadata and private
// blocks), then 20-byte records (tag, offset, compLength, origLength, origChecksum), then the 4-byte aligned tables.
const WOFF_SIGNATURE = 0x774f4646; // wOFF
const WOFF_HEADER_SIZE = 44;
const WOFF_RECORD_SIZE = 20;
const ZLIB_LEVEL = 9;

/** `sfnt`, a font subsetFont() wrote (its table records sorted by tag, each table 4-byte aligned), as WOFF 1.0. */
export function woffFont(sfnt: Uint8Array): Uint8Array {
    const view = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
    const count = view.getUint16(4);
    const tables: { record: Uint8Array; data: Uint8Array; length: number; checksum: number }[] = [];
    let size = WOFF_HEADER_SIZE + WOFF_RECORD_SIZE * count;

    for (let index = 0; index < count; index++) {
        const record = SFNT_HEADER_SIZE + SFNT_RECORD_SIZE * index;
        const [offset, length] = [view.getUint32(record + 8), view.getUint32(record + 12)];
        const original = sfnt.subarray(offset, offset + length);
        const compressed = zlibSync(original, { level: ZLIB_LEVEL });
        // A table deflate does not shrink is stored as it is (compLength = origLength).
        const data = compressed.byteLength < length ? compressed : original;

        tables.push({ record: sfnt.subarray(record, record + 4), data, length, checksum: view.getUint32(record + 4) });
        size += (data.byteLength + 3) & ~3;
    }

    const out = new Uint8Array(size);
    const woff = new DataView(out.buffer);
    let at = WOFF_HEADER_SIZE + WOFF_RECORD_SIZE * count;

    woff.setUint32(0, WOFF_SIGNATURE);
    woff.setUint32(4, view.getUint32(0));
    woff.setUint32(8, size);
    woff.setUint16(12, count);
    // totalSfntSize: the sfnt as written, which pads each table to 4 bytes.
    woff.setUint32(16, sfnt.byteLength);
    woff.setUint16(20, 1);

    for (const [index, table] of tables.entries()) {
        const record = WOFF_HEADER_SIZE + WOFF_RECORD_SIZE * index;

        out.set(table.record, record);
        woff.setUint32(record + 4, at);
        woff.setUint32(record + 8, table.data.byteLength);
        woff.setUint32(record + 12, table.length);
        woff.setUint32(record + 16, table.checksum);
        out.set(table.data, at);
        at += (table.data.byteLength + 3) & ~3;
    }

    return out;
}
