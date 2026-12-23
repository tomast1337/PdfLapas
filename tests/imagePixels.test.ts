import { afterAll, describe, expect, test } from "vitest";
import { checkImagePixels, IMAGE_PIXEL_LIMITS, imagePixelLimits, rasterImageSize } from "../packages/model/src/index";
import { createPdfkitRenderer, loadSystemFonts } from "../packages/pdfkit/src/node";
import { PuppeteerGen } from "../packages/pptxgenjs/src/html";
import { PAGE_SIZES } from "../packages/pptxgenjs/src/pageLayouts";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { PuppeteerPdfRenderer } from "../packages/puppeteer/src/puppeteerPdf";

afterAll(closeBrowser);

const PAGE = PAGE_SIZES.SCREEN_16X9.landscape;

const be32 = (value: number) => [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const le16 = (value: number) => [value & 0xff, value >>> 8];

/** A PNG that is only its signature and an RGBA IHDR declaring `width` x `height`: no pixel data at all. */
function headerOnlyPng(width: number, height: number): number[] {
    return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...be32(13), 0x49, 0x48, 0x44, 0x52, ...be32(width), ...be32(height), 8, 6, 0, 0, 0, 0, 0, 0, 0];
}
const png = (width: number, height: number) => `data:image/png;base64,${Buffer.from(headerOnlyPng(width, height)).toString("base64")}`;

describe("decoded-pixel limits (#360)", () => {
    test("reads the size from PNG, JPEG, GIF and WebP headers", () => {
        expect(rasterImageSize(new Uint8Array(headerOnlyPng(20000, 300)))).toEqual({ kind: "size", width: 20000, height: 300 });
        // SOI, an APP0 segment to skip, then SOF0: length, precision, height, width.
        const jpeg = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x4e, 0x20];

        expect(rasterImageSize(new Uint8Array(jpeg))).toEqual({ kind: "size", width: 20000, height: 300 });
        // GIF89a: a 20000x300 screen, no colour table, then a full first frame.
        expect(rasterImageSize(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x20, 0x4e, 0x2c, 0x01, 0, 0, 0, 0x2c, 0, 0, 0, 0, 0x20, 0x4e, 0x2c, 0x01]))).toEqual({ kind: "size", width: 20000, height: 300 });
        const vp8x = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58, 0, 0, 0, 0, 0, 0, 0, 0, 0x1f, 0x4e, 0x00, 0x2b, 0x01, 0x00];

        expect(rasterImageSize(new Uint8Array(vp8x))).toEqual({ kind: "size", width: 20000, height: 300 });
        expect(rasterImageSize(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toEqual({ kind: "unknown-format" });
        expect(rasterImageSize(new Uint8Array(headerOnlyPng(1, 1).slice(0, 20)))).toEqual({ kind: "truncated" });
        // A JPEG whose scan starts before any frame header.
        expect(rasterImageSize(new Uint8Array([0xff, 0xd8, 0xff, 0xda]))).toEqual({ kind: "malformed" });
    });

    // #1023: Chromium widens a GIF's logical screen to fit its first frame; the screen alone let a 1x1 GIF through.
    test("sizes a GIF by its logical screen widened to its first frame, past extensions and a colour table", () => {
        // GIF89a: a 2x1 screen with a two-colour table, a graphic control extension, then the first frame.
        const gif = (x: number, y: number, w: number, h: number) =>
            new Uint8Array([...Buffer.from("GIF89a\x02\x00\x01\x00\x80\x00\x00\xff\x00\x00\x00\x00\xff\x21\xf9\x04\x00\x00\x00\x00\x00", "latin1"), 0x2c, x, 0, y, 0, ...le16(w), ...le16(h), 0, 2, 2, 0x44, 0x0a, 0, 0x3b]);
        const uri = (bytes: Uint8Array) => `<img src="data:image/gif;base64,${Buffer.from(bytes).toString("base64")}">`;

        expect(rasterImageSize(gif(0, 0, 2, 1))).toEqual({ kind: "size", width: 2, height: 1 });
        expect(rasterImageSize(gif(1, 0, 1, 1))).toEqual({ kind: "size", width: 2, height: 1 });
        expect(rasterImageSize(gif(0, 0, 65535, 65535))).toEqual({ kind: "size", width: 65535, height: 65535 });
        expect(rasterImageSize(gif(0, 0, 2, 1).slice(0, 30))).toEqual({ kind: "truncated" });
        expect(() => checkImagePixels(uri(gif(0, 0, 65535, 65535)), imagePixelLimits())).toThrow("An image of 65535x65535 pixels is over the limit of 67108864 pixels per image");
        // A comment extension pushing the frame past the first 48 KiB the check decodes is read from the whole image.
        const padded = gif(0, 0, 65535, 65535);
        const comment = [0x21, 0xfe];

        for (let block = 0; block < 300; block++) {
            comment.push(255, ...new Array<number>(255).fill(0x61));
        }

        comment.push(0);
        const late = new Uint8Array([...padded.subarray(0, 19), ...comment, ...padded.subarray(19)]);

        expect(() => checkImagePixels(uri(late), imagePixelLimits())).toThrow("An image of 65535x65535 pixels is over the limit");
    });

    test("refuses an image over the per-image limit and a deck over the total, counting each distinct image once", () => {
        const limits = imagePixelLimits();

        expect(limits).toEqual(IMAGE_PIXEL_LIMITS);
        expect(() => checkImagePixels(`<img src="${png(8192, 8192)}">`, limits)).not.toThrow();
        expect(() => checkImagePixels(`<img src="${png(8193, 8192)}">`, limits)).toThrow("An image of 8193x8192 pixels is over the limit of 67108864 pixels per image; downscale it, or raise the renderer option imageLimits.maxImagePixels");
        const same = `<img src="${png(8192, 8192)}">`.repeat(5);

        expect(() => checkImagePixels(same, limits)).not.toThrow();
        const distinct = [8192, 8191, 8190, 8189, 8188].map(height => `<img src="${png(8192, height)}">`).join("");

        expect(() => checkImagePixels(distinct, limits)).toThrow("takes the presentation's images over the limit of 268435456 pixels in total");
        expect(() => checkImagePixels(`<div style="background: url(${png(9000, 9000)})"></div>`, limits)).toThrow("is over the limit");
    });

    test("counts every data URI, whatever its media type or encoding, and the images an SVG image holds (GHSA-mc68-2mrj-jwhm)", () => {
        const limits = imagePixelLimits();
        const bytes = Buffer.from(headerOnlyPng(20000, 20000));
        const base64 = bytes.toString("base64");
        const percent = [...bytes].map(byte => `%${byte.toString(16).padStart(2, "0")}`).join("");
        const svg = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><image href="${inner}" width="10" height="10"/></svg>`;
        const svgUri = (inner: string) => `data:image/svg+xml;base64,${Buffer.from(svg(inner)).toString("base64")}`;
        const over = "is over the limit of 67108864 pixels per image";

        expect(() => checkImagePixels(`<img src="data:application/octet-stream;base64,${base64}">`, limits)).toThrow(over);
        expect(() => checkImagePixels(`<img src="data:image/png,${percent}">`, limits)).toThrow(over);
        expect(() => checkImagePixels(`<img src="data&colon;image/png;base64&comma;${base64}">`, limits)).toThrow(over);
        expect(() => checkImagePixels(`<div style="background: url(data\\3a image/png;base64,${base64})"></div>`, limits)).toThrow(over);
        // The URL parser drops every tab, CR and LF, in the scheme, the parameters and an unencoded payload (#1107).
        expect(() => checkImagePixels(`<img src="da\nta:image/png;base64,${base64}">`, limits)).toThrow(over);
        expect(() => checkImagePixels(`<img src="dat&#9;a:image/png;base64,${base64}">`, limits)).toThrow(over);
        expect(() => checkImagePixels(`<img src="data\t:image/png;ba\r\nse64,${base64}">`, limits)).toThrow(over);
        expect(() => checkImagePixels(`<img src="data:image/png,${percent.slice(0, 51)}\t${percent.slice(51)}">`, limits)).toThrow(over);
        expect(() => checkImagePixels(`<img src="${svgUri(`data:image/png;base64,${base64}`)}">`, limits)).toThrow(over);
        // An earlier `data:` with no comma stops at a split one too, so its media type does not swallow it (#1130).
        expect(() => checkImagePixels(`<p>data: see below</p><img src="d&#10;${svgUri(`data:image/png;base64,${base64}`).slice(1)}">`, limits)).toThrow(over);
        // Nested two deep, in a percent-encoded SVG whose encoding hides the inner `data:`, and in a UTF-16 document.
        expect(() => checkImagePixels(`<img src="${svgUri(svgUri(`data:image/png;base64,${base64}`))}">`, limits)).toThrow(over);
        expect(() => checkImagePixels(`<img src="${svgUri(`data:image/svg+xml,${encodeURIComponent(svg(`data:image/png;base64,${base64}`))}`)}">`, limits)).toThrow(over);
        expect(() => checkImagePixels(`<img src="data:image/svg+xml,${encodeURIComponent(svg(`data:image/png,${percent}`))}">`, limits)).toThrow(over);
        const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(svg(`data:image/png;base64,${base64}`), "utf16le")]).toString("base64");

        expect(() => checkImagePixels(`<img src="data:image/svg+xml;base64,${utf16}">`, limits)).toThrow(over);
        // Inside an SVG image, the images count toward the deck total too, and a plain SVG passes.
        expect(() => checkImagePixels(`<img src="${svgUri(png(8192, 8192))}">${`<img src="${png(8192, 8191)}">`.repeat(1)}`, limits)).not.toThrow();
        expect(() => checkImagePixels(`<img src="${svgUri(png(8192, 8192))}"><img src="${svgUri(png(8192, 8190))}"><img src="${png(8192, 8189)}"><img src="${png(8192, 8188)}"><img src="${png(8192, 8187)}">`, limits)).toThrow("in total");
        expect(() => checkImagePixels(`<img src="data:image/svg+xml;base64,${Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString("base64")}">`, limits)).not.toThrow();
    });

    test("refuses an image whose size it cannot read, and reads a BMP's", () => {
        const limits = imagePixelLimits();
        const uri = (bytes: number[]) => `<img src="data:image/png;base64,${Buffer.from(bytes).toString("base64")}">`;
        const bmp = [0x42, 0x4d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 40, 0, 0, 0, 0x20, 0x4e, 0, 0, 0xe0, 0xb1, 0xff, 0xff];

        expect(rasterImageSize(new Uint8Array(bmp))).toEqual({ kind: "size", width: 20000, height: 20000 });
        expect(() => checkImagePixels(uri(bmp), limits)).toThrow("An image of 20000x20000 pixels is over the limit");
        // A short base64 header draws nothing; an unencoded one may have been cut by a `data:` its bytes spell.
        expect(() => checkImagePixels(uri(headerOnlyPng(1, 1).slice(0, 20)), limits)).not.toThrow();
        expect(() => checkImagePixels(`<img src="data:image/png,%89PNG%0D%0A%1A%0A%00%00%00%0D%49%48%44%52%00%00data:x,">`, limits)).toThrow("An image's header is truncated");
        expect(() => checkImagePixels(uri([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]), limits)).toThrow("An image in AVIF format cannot be checked");
        expect(() => checkImagePixels(uri([0, 0, 1, 0, 1, 0]), limits)).toThrow("An image in ICO format cannot be checked");
    });

    test("refuses SVG images nested deeper than it checks", () => {
        let uri = png(1, 1);

        for (let level = 0; level < 10; level++) {
            uri = `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><image href="${uri}"/></svg>`).toString("base64")}`;
        }

        expect(() => checkImagePixels(`<img src="${uri}">`, imagePixelLimits())).toThrow("nested more than 8 levels deep");
    });

    test("the limits can be raised or lowered, and are checked", () => {
        expect(() => checkImagePixels(`<img src="${png(9000, 9000)}">`, imagePixelLimits({ maxImagePixels: 9000 * 9000 }))).not.toThrow();
        expect(() => checkImagePixels(`<img src="${png(20, 20)}">`, imagePixelLimits({ maxImagePixels: 100 }))).toThrow("over the limit of 100 pixels per image");
        expect(() => imagePixelLimits({ maxDeckImagePixels: -1 })).toThrow("imageLimits.maxDeckImagePixels must be a positive integer, got -1");
    });

    /** A deck with a 33-byte PNG that declares 20000 x 20000 RGBA pixels (1.49 GiB decoded). */
    async function hugeImageDeck() {
        const presentation = new PuppeteerGen(PAGE);

        presentation.addSlide().addImage({ data: png(20000, 20000), x: 1, y: 1, w: 2, h: 2 });

        return presentation.toHtml();
    }

    test("Puppeteer refuses the image before printing", async () => {
        await expect(new PuppeteerPdfRenderer().render(await hugeImageDeck())).rejects.toThrow("An image of 20000x20000 pixels is over the limit of 67108864 pixels per image");
        expect(() => new PuppeteerPdfRenderer({ imageLimits: { maxImagePixels: 0 } })).toThrow("imageLimits.maxImagePixels must be a positive integer");
    });

    test("PDFKit refuses the image before decoding it", async () => {
        const renderer = await createPdfkitRenderer({ fonts: await loadSystemFonts() });

        await expect(renderer.render(await hugeImageDeck())).rejects.toThrow("An image of 20000x20000 pixels is over the limit of 67108864 pixels per image");
    });
});
