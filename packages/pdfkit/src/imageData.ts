// The bytes of a picture's data: URI and the raster PDFKit embeds for them: PNG and JPEG as they are (checked first),
// the first frame of a GIF or WebP as a PNG. A slide picture (image.ts) and an SVG `<image>` (svgImage.ts) share it.
import { webpSize } from "@pdflapas/model";
import { decodeGif, decodeJpg, decodePng, decodeWebP, encodePng, Format } from "image-in-browser";
import type { Alpha } from "./effect";

/** `data:<mime>[;<parameter>]...,<payload>`. */
export const DATA_URI = /^data:([^;,]*)((?:;[^;,]*)*),(.*)$/s;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47] as const;
const JPEG_SIGNATURE = [0xff, 0xd8] as const;
const GIF_SIGNATURE = [0x47, 0x49, 0x46, 0x38] as const; // "GIF8"
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46] as const; // "RIFF"
const WEBP_FORM = [0x57, 0x45, 0x42, 0x50] as const; // "WEBP", at byte 8 of the RIFF header
/** PNG's 8-byte signature, then chunks: a 4-byte length, a 4-byte type, the data and a 4-byte CRC. */
const PNG_HEADER_BYTES = 8;
const PNG_CHUNK_OVERHEAD = 12;
/** The bit depths each PNG colour type allows (PNG spec 11.2.2, IHDR). */
const PNG_BIT_DEPTHS: Readonly<Record<number, readonly number[]>> = Object.freeze({ 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] });

function startsWith(bytes: Uint8Array, signature: readonly number[], at = 0): boolean {
    return signature.every((byte, index) => bytes[at + index] === byte);
}

/** A data: URI's payload as bytes, or `invalid` when it is not the base64 or percent-encoding it says. */
export function dataUriBytes(dataUri: RegExpExecArray): { readonly kind: "bytes"; readonly bytes: Uint8Array } | { readonly kind: "invalid"; readonly base64: boolean; readonly error: unknown } {
    const payload = dataUri[3] ?? "";
    // Base64 when the last parameter is `base64`, as Chromium and checkImagePixels read it (`;charset=utf-8;base64`).
    const base64 = (dataUri[2] ?? "").split(";").at(-1)?.trim().toLowerCase() === "base64";

    try {
        return { kind: "bytes", bytes: base64 ? Uint8Array.from(atob(payload.replace(/\s+/g, "")), char => char.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(payload)) };
    } catch (error) {
        return { kind: "invalid", base64, error };
    }
}

/** Image data that cannot be decoded: `message` says why, for the renderer's error. */
export type InvalidImage = { readonly kind: "invalid"; readonly message: string; readonly cause?: unknown };

/** The bytes PDFKit embeds for an image file: `raster`, or `other` when it is no PNG, JPEG, GIF or WebP (an SVG, say). */
export type Raster = { readonly kind: "raster"; readonly bytes: Uint8Array } | { readonly kind: "other" } | InvalidImage;

/** The raster of `bytes` (sniffed by their magic bytes; `mime` names them in errors); `invalid` when they are corrupt. */
export function rasterOf(bytes: Uint8Array, mime: string): Raster {
    // By magic bytes, as browsers sniff: a mislabelled PNG still draws.

    if (startsWith(bytes, PNG_SIGNATURE) && (bytes[25] === 3 || bytes[25] === 4 || bytes[25] === 6 || bytes[28] === 1)) {
        // PDFKit decodes the pixels of a PNG with a palette (for its tRNS), an alpha channel or interlacing itself, in
        // zlib's asynchronous callback, where a corrupt stream throws past every handler and ends the process. Such a
        // PNG is decoded here first (IHDR colour type at byte 25, interlace method at byte 28), so a corrupt one fails
        // this render, and PDFKit gets it re-encoded.
        let image: ReturnType<typeof decodePng>;

        try {
            image = decodePng({ data: bytes });
        } catch (error) {
            return { kind: "invalid", message: `cannot decode ${mime} data: ${error instanceof Error ? error.message : String(error)}`, cause: error };
        }

        if (!image) {
            return { kind: "invalid", message: `cannot decode ${mime} data: its PNG data is corrupt` };
        }

        return { kind: "raster", bytes: encodePng({ image, singleFrame: true }) };
    } else if (startsWith(bytes, PNG_SIGNATURE)) {
        // PDFKit's PNG reader (png-js) trusts each chunk's length: one past the end of the file makes it copy that many
        // bytes one at a time, minutes of CPU and gigabytes of memory for a few kilobytes. The chunks must fit up to
        // IEND, and IHDR must name a colour type and bit depth PNG has, or PDFKit writes an image no viewer can read.
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        let at = PNG_HEADER_BYTES;
        let ended = false;

        while (!ended && at + PNG_CHUNK_OVERHEAD <= bytes.length) {
            const size = view.getUint32(at);

            if (size > bytes.length - at - PNG_CHUNK_OVERHEAD) {
                return { kind: "invalid", message: `cannot decode ${mime} data: a chunk at byte ${at} is ${size} bytes long, past the end of the ${bytes.length}-byte file` };
            }

            ended = String.fromCharCode(bytes[at + 4] ?? 0, bytes[at + 5] ?? 0, bytes[at + 6] ?? 0, bytes[at + 7] ?? 0) === "IEND";
            at += PNG_CHUNK_OVERHEAD + size;
        }

        // IHDR is the first chunk: its colour type at byte 25 and bit depth at byte 24.
        const depths = PNG_BIT_DEPTHS[bytes[25] ?? -1];

        if (!ended || depths === undefined || !depths.includes(bytes[24] ?? 0)) {
            return { kind: "invalid", message: `cannot decode ${mime} data: ${ended ? `its header names colour type ${bytes[25]} at bit depth ${bytes[24]}, which PNG does not have` : "it ends before its IEND chunk"}` };
        }

        return { kind: "raster", bytes };
    } else if (startsWith(bytes, JPEG_SIGNATURE)) {
        return { kind: "raster", bytes };
    } else if (startsWith(bytes, GIF_SIGNATURE) || (startsWith(bytes, RIFF_SIGNATURE) && startsWith(bytes, WEBP_FORM, 8))) {
        // The first frame of a GIF or WebP as a PNG file, for PDFKit, which embeds only PNG and JPEG. Its pixels are
        // within the renderer's imageLimits: render() checks every image's header first.
        const gif = startsWith(bytes, GIF_SIGNATURE);

        if (gif) {
            // The GIF's logical screen size, once its first frame is known to fill it (pdf-core's
            // `gif_first_frame_fills_screen`): a smaller first frame would need the later frames drawn over it, which a
            // still picture does not have.
            const word = (at: number) => {
                if (at + 2 > bytes.length) {
                    return undefined;
                }

                let value = 0;

                for (let index = 1; index >= 0; index--) {
                    value = value * 256 + (bytes[at + index] ?? 0);
                }

                return value;
            };
            // GIF89a: the logical screen descriptor (width, height, packed flags) follows the 6-byte signature.
            const [sw, sh] = [word(6), word(8)];
            const packed = bytes[10] ?? 0;
            // The packed field: bit 7 flags a global colour table, bits 0-2 give its size.
            let at = 13 + (packed & 0x80 ? 3 << ((packed & 7) + 1) : 0);

            // Extensions (0x21, a label and data sub-blocks up to an empty one) come before the first image descriptor (0x2C).
            while (bytes[at] === 0x21) {
                at += 2;
                for (let size = bytes[at]; size !== undefined; size = bytes[at]) {
                    at += 1 + size;
                    if (size === 0) {
                        break;
                    }
                }
            }

            const [frameX, frameY, frameW, frameH] = [word(at + 1), word(at + 3), word(at + 5), word(at + 7)];

            if (bytes[at] !== 0x2c || [frameX, frameY, frameW, frameH, sw, sh].includes(undefined)) {
                return { kind: "invalid", message: "cannot decode image/gif data: no image descriptor" };
            }

            if (frameX !== 0 || frameY !== 0 || frameW !== sw || frameH !== sh) {
                return { kind: "invalid", message: `the GIF's first frame (${frameW}x${frameH} at ${frameX},${frameY}) does not fill its ${sw}x${sh} screen; save it with a full first frame` };
            }
        } else if (webpSize(bytes).kind !== "size") {
            return { kind: "invalid", message: `cannot decode ${mime} data: no image size in its header` };
        }

        const image = gif ? decodeGif({ data: bytes, frameIndex: 0 }) : decodeWebP({ data: bytes, frameIndex: 0 });

        if (!image) {
            return { kind: "invalid", message: `cannot decode ${mime} data` };
        }

        return { kind: "raster", bytes: encodePng({ image, singleFrame: true }) };
    }

    return { kind: "other" };
}

/**
 * The alpha channel of a `rasterOf` raster, for the shadow a picture casts from it; `opaque` when it has none (JPEG,
 * or a PNG without transparency). Its pixels were checked against the renderer's imageLimits before render() began.
 */
export function alphaOf(raster: Uint8Array, mime: string): { readonly kind: "alpha"; readonly alpha: Alpha } | { readonly kind: "opaque" } | InvalidImage {
    if (!startsWith(raster, PNG_SIGNATURE)) {
        return { kind: "opaque" };
    }

    let image: ReturnType<typeof decodePng>;

    try {
        image = decodePng({ data: raster });
    } catch (error) {
        return { kind: "invalid", message: `cannot decode ${mime} data: ${error instanceof Error ? error.message : String(error)}`, cause: error };
    }

    if (!image?.hasAlpha) {
        return { kind: "opaque" };
    }

    const rgba = image.convert({ format: Format.uint8, numChannels: 4 }).getBytes();
    const data = new Uint8Array(image.width * image.height);

    for (let index = 0; index < data.length; index++) {
        data[index] = rgba[index * 4 + 3] ?? 0;
    }

    return { kind: "alpha", alpha: { width: image.width, height: image.height, data } };
}

/** The colours (three sRGB bytes a pixel) and alpha of a `rasterOf` raster, for an SVG filter that reads them. */
export function colorsOf(raster: Uint8Array, mime: string): { readonly kind: "colors"; readonly alpha: Alpha; readonly rgb: Uint8Array } | InvalidImage {
    let image: ReturnType<typeof decodePng>;

    try {
        image = startsWith(raster, PNG_SIGNATURE) ? decodePng({ data: raster }) : decodeJpg({ data: raster });
    } catch (error) {
        return { kind: "invalid", message: `cannot decode ${mime} data: ${error instanceof Error ? error.message : String(error)}`, cause: error };
    }

    if (!image) {
        return { kind: "invalid", message: `cannot decode ${mime} data` };
    }

    const rgba = image.convert({ format: Format.uint8, numChannels: 4 }).getBytes();
    const [data, rgb] = [new Uint8Array(image.width * image.height), new Uint8Array(image.width * image.height * 3)];

    for (let index = 0; index < data.length; index++) {
        data[index] = rgba[index * 4 + 3] ?? 0;
        rgb[index * 3] = rgba[index * 4] ?? 0;
        rgb[index * 3 + 1] = rgba[index * 4 + 1] ?? 0;
        rgb[index * 3 + 2] = rgba[index * 4 + 2] ?? 0;
    }

    return { kind: "colors", alpha: { width: image.width, height: image.height, data }, rgb };
}
