// Colour bitmap glyphs (the CBLC and CBDT tables of a face such as Noto Color Emoji): the PNG of a glyph and where it
// sits, read here because fontkit gives such a face no glyphs. component.ts draws them as a Type 3 font, as Chromium does.

/** A glyph's PNG and its box in px of the strike's `ppem`: `bearingX` right of the pen, `bearingY` up from the baseline to its top. */
export type BitmapGlyph = { readonly kind: "png"; readonly png: Uint8Array; readonly ppem: number; readonly width: number; readonly height: number; readonly bearingX: number; readonly bearingY: number } | { readonly kind: "none" };

/** The CBLC strike's records: 48 bytes each, after the 8-byte header. */
const STRIKE_RECORD = 48;
/** CBDT image formats with PNG data: 17 (small metrics), 18 (big metrics), 19 (metrics in CBLC). */
const SMALL_METRICS_PNG = 17;
const BIG_METRICS_PNG = 18;
const INDEX_METRICS_PNG = 19;

/**
 * Glyph `id`'s PNG in the strike Chromium (FreeType) picks for `size` px: the smallest at or above it, else the largest.
 * None for a glyph without one, an image format other than PNG, or tables that do not read.
 */
export function bitmapGlyph(cblc: Uint8Array, cbdt: Uint8Array, id: number, size: number): BitmapGlyph {
    const lc = new DataView(cblc.buffer, cblc.byteOffset, cblc.byteLength);
    const dt = new DataView(cbdt.buffer, cbdt.byteOffset, cbdt.byteLength);

    try {
        let strike = -1;

        for (let index = 0, count = lc.getUint32(4); index < count; index++) {
            const ppem = lc.getUint8(8 + index * STRIKE_RECORD + 45);
            const best = strike < 0 ? -1 : lc.getUint8(strike + 45);

            if (strike < 0 || (ppem >= size ? best < size || ppem < best : best < size && ppem > best)) {
                strike = 8 + index * STRIKE_RECORD;
            }
        }

        if (strike < 0) {
            return { kind: "none" };
        }

        const arrayOffset = lc.getUint32(strike);
        const ppem = lc.getUint8(strike + 45);

        for (let index = 0, count = lc.getUint32(strike + 8); index < count; index++) {
            const entry = arrayOffset + index * 8;
            const first = lc.getUint16(entry);

            if (id < first || id > lc.getUint16(entry + 2)) {
                continue;
            }

            // The index subtable: its format, the image format and where its images start in CBDT.
            const sub = arrayOffset + lc.getUint32(entry + 4);
            const indexFormat = lc.getUint16(sub);
            const imageFormat = lc.getUint16(sub + 2);
            const imageData = lc.getUint32(sub + 4);
            // Format 2 and 5 hold one size and big metrics for all their glyphs; the others hold offsets.
            let at = -1;
            let metrics = -1;

            if (indexFormat === 1) {
                at = imageData + lc.getUint32(sub + 8 + (id - first) * 4);
            } else if (indexFormat === 3) {
                at = imageData + lc.getUint16(sub + 8 + (id - first) * 2);
            } else if (indexFormat === 2) {
                at = imageData + lc.getUint32(sub + 8) * (id - first);
                metrics = sub + 12;
            } else if (indexFormat === 4) {
                for (let glyph = 0, glyphs = lc.getUint32(sub + 8); glyph < glyphs; glyph++) {
                    if (lc.getUint16(sub + 12 + glyph * 4) === id) {
                        at = imageData + lc.getUint16(sub + 14 + glyph * 4);
                    }
                }
            } else if (indexFormat === 5) {
                for (let glyph = 0, glyphs = lc.getUint32(sub + 20); glyph < glyphs; glyph++) {
                    if (lc.getUint16(sub + 24 + glyph * 2) === id) {
                        at = imageData + lc.getUint32(sub + 8) * glyph;
                    }
                }

                metrics = sub + 12;
            }

            if (at < 0) {
                return { kind: "none" };
            }

            // Small and big metrics both start height, width, bearingX, bearingY.
            const box = (view: DataView, offset: number) => ({ height: view.getUint8(offset), width: view.getUint8(offset + 1), bearingX: view.getInt8(offset + 2), bearingY: view.getInt8(offset + 3) });
            let read: { readonly box: ReturnType<typeof box>; readonly data: number } | undefined;

            if (imageFormat === SMALL_METRICS_PNG) {
                read = { box: box(dt, at), data: at + 5 };
            } else if (imageFormat === BIG_METRICS_PNG) {
                read = { box: box(dt, at), data: at + 8 };
            } else if (imageFormat === INDEX_METRICS_PNG && metrics >= 0) {
                read = { box: box(lc, metrics), data: at };
            }

            if (read === undefined) {
                return { kind: "none" };
            }

            const length = dt.getUint32(read.data);

            if (read.data + 4 + length > cbdt.byteLength) {
                return { kind: "none" };
            }

            return { kind: "png", png: cbdt.subarray(read.data + 4, read.data + 4 + length), ppem, ...read.box };
        }
    } catch {
        // A table cut short: DataView reads past its end throw.
    }

    return { kind: "none" };
}
