import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { create, type Font, type FontCollection } from "fontkit";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { subsetFont } from "../packages/pptxgenjs/src/fontSubset";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import type { FontFileResult } from "../packages/pptxgenjs/src/defaults";
import type { PresentationRenderer } from "../packages/model/src/renderer";
import { createPdfkitRenderer } from "../packages/pdfkit/src/node";
import { createWasmRenderer } from "../packages/wasm/src/node";

// Installed where the tests run (CI installs both); fc-match finds each distribution's path.
const liberation = new Uint8Array(readFileSync(Bun.spawnSync(["fc-match", "-f", "%{file}", "Liberation Sans:style=Regular"]).stdout.toString()));
const cjk = new Uint8Array(readFileSync(Bun.spawnSync(["fc-match", "-f", "%{file}", "Noto Sans CJK JP:style=Regular"]).stdout.toString()));
// A face name no machine has, so the text can only be drawn in it from the HTML.
const FACE = "Embedded Sans Placeholder";
const LATIN = "Lorem ipsum office ffi Ä";
const CJK_TEXT = "日本語の文章を狭い箱で折り返す。";
const OS2_FS_TYPE = 8;
const wasmBuilt = await Bun.file(resolve(import.meta.dir, "../packages/wasm/src/pdf_wasm_bg.wasm")).exists();

/** `bytes` with OS/2 fsType set to `fsType`, as a font whose licence restricts embedding has it. */
function withFsType(bytes: Uint8Array, fsType: number): Uint8Array {
    const copy = bytes.slice();
    const view = new DataView(copy.buffer);
    const tables = view.getUint16(4);

    for (let i = 0; i < tables; i++) {
        const record = 12 + i * 16;

        if (String.fromCharCode(...copy.subarray(record, record + 4)) === "OS/2") {
            view.setUint16(view.getUint32(record + 8) + OS2_FS_TYPE, fsType);
        }
    }

    return copy;
}

function deck(options: { embed?: boolean; font?: Uint8Array; renderer?: PresentationRenderer }) {
    const font = options.font ?? liberation;
    const resolveFontFile = (face: string): FontFileResult => (face === FACE ? { kind: "font", bytes: font, index: 0 } : { kind: "unknown" });
    const pres = new PuppeteerGen(undefined, { ...(options.embed === false ? {} : { embedFonts: "subset" as const }), resolveFontMetrics: null, resolveGlyphAdvances: null, resolveFontFile, ...(options.renderer ? { renderer: options.renderer } : {}) });

    pres.addSlide().addText(LATIN, { x: 1, y: 1, w: 8, h: 1, fontFace: FACE, fontSize: 28 });

    return pres;
}

describe("subsetFont", () => {
    test("keeps the glyph ids, advances and outlines of the characters it keeps, byte for byte the same each time", () => {
        for (const [bytes, text] of [
            [liberation, LATIN],
            [cjk, `${CJK_TEXT}Lorem`],
        ] as const) {
            const codePoints = Array.from(text, character => character.codePointAt(0) ?? 0);
            const subset = subsetFont(bytes, 0, codePoints);

            expect(subset.kind).toBe("font");

            if (subset.kind !== "font") {
                return;
            }

            expect(subsetFont(bytes, 0, codePoints)).toEqual(subset);
            expect(subset.bytes.length).toBeLessThan(bytes.length);
            const original = create(Buffer.from(bytes)) as Font | FontCollection;
            const face = "fonts" in original ? original.fonts[0] : original;
            const want = face?.layout(text);
            const got = (create(Buffer.from(subset.bytes)) as Font).layout(text);

            expect(got.glyphs.map(glyph => glyph.id)).toEqual(want?.glyphs.map(glyph => glyph.id) ?? []);
            expect(got.positions.map(position => position.xAdvance)).toEqual(want?.positions.map(position => position.xAdvance) ?? []);
            expect(got.glyphs.map(glyph => glyph.path.toSVG())).toEqual(want?.glyphs.map(glyph => glyph.path.toSVG()) ?? []);
        }
    });

    test("reports bytes that are not a font as a value", () => {
        expect(subsetFont(new Uint8Array([1, 2, 3]), 0, [65]).kind).toBe("invalid");
        expect(subsetFont(liberation.subarray(0, 400), 0, [65]).kind).toBe("invalid");
    });
});

describe('embedFonts: "subset"', () => {
    test("leaves the HTML without the option as it was", async () => {
        const html = (await deck({ embed: false }).toHtml()).html;

        expect(html).not.toContain("pdflapas-fonts");
        expect(html).not.toContain("@font-face");
    });

    test("writes one @font-face rule per face, the same bytes each time", async () => {
        const html = (await deck({}).toHtml()).html;
        const rules = html.match(/<style id="pdflapas-fonts">([^<]*)<\/style>/)?.[1]?.split("\n") ?? [];

        expect(rules).toHaveLength(1);
        expect(rules[0]).toStartWith(`@font-face { font-family: "${FACE}"; font-style: normal; font-weight: 400; src: url(data:font/ttf;base64,`);
        expect(html).toBe((await deck({}).toHtml()).html);
    });

    test("leaves out a face whose licence forbids embedding, naming it and the bit", async () => {
        for (const [fsType, bit] of [
            [0x0002, "1 (restricted licence embedding)"],
            [0x0200, "9 (bitmap embedding only)"],
        ] as const) {
            const pres = deck({ font: withFsType(liberation, fsType) });
            const html = (await pres.toHtml()).html;

            expect(html).not.toContain("@font-face");
            expect(pres.warnings()).toEqual([`embedFonts: the regular font of "${FACE}" is not embedded: its licence forbids it (OS/2 fsType bit ${bit}); the renderer draws the face from its own fonts`]);
        }
    });

    test("embeds a face whose licence forbids subsetting whole", async () => {
        const html = (await deck({ font: withFsType(liberation, 0x0100) }).toHtml()).html;
        const data = html.match(/base64,([^)]*)\)/)?.[1] ?? "";

        expect(Buffer.from(data, "base64").length).toBe(liberation.length);
    });

    test("checks the option and the resolver's result", async () => {
        expect(() => new PuppeteerGen(undefined, { embedFonts: "all" as "subset" })).toThrow("embedFonts");
        expect(() => new PuppeteerGen(undefined, { embedFonts: "subset", resolveFontFile: null })).toThrow("resolveFontFile");
        const pres = new PuppeteerGen(undefined, { embedFonts: "subset", resolveFontMetrics: null, resolveGlyphAdvances: null, resolveFontFile: () => ({ kind: "font", bytes: [1] as unknown as Uint8Array, index: 0 }) });

        pres.addSlide().addText("x", { fontFace: FACE });
        await expect(pres.toHtml()).rejects.toThrow("resolveFontFile");
    });

    test("Chromium draws the embedded subset of a face the machine lacks", async () => {
        const pdf = Buffer.from(await deck({}).toPdf());

        expect(pdf.includes("LiberationSans")).toBe(true);
        expect(Buffer.from(await deck({ embed: false }).toPdf()).includes("LiberationSans")).toBe(false);
    });

    test.skipIf(!wasmBuilt)("the WASM renderer draws the embedded subset of a face it was not given", async () => {
        const renderer = await createWasmRenderer({ fonts: [cjk], onMissingFont: "throw" });
        const pdf = Buffer.from(await deck({ renderer }).toPdf());

        expect(pdf.includes("LiberationSans")).toBe(true);
        await expect(deck({ embed: false, renderer }).toPdf()).rejects.toThrow(`"${FACE}"`);
    });

    test("the PDFKit renderer draws the embedded subset of a face it was not given", async () => {
        const renderer = await createPdfkitRenderer({ fonts: [cjk], onMissingFont: "throw" });
        const pdf = Buffer.from(await deck({ renderer }).toPdf());

        expect(pdf.includes("LiberationSans")).toBe(true);
        await expect(deck({ embed: false, renderer }).toPdf()).rejects.toThrow(`"${FACE}"`);
        const document = await deck({}).toHtml();

        await expect(renderer.render({ ...document, html: document.html.replace("font-weight: 400", "font-weight: 0") })).rejects.toThrow("pdflapas-fonts");
        await expect(renderer.render({ ...document, html: document.html.replace(/base64,[^)]*/, "base64,AAAA") })).rejects.toThrow(`"${FACE}"`);
    });
});

afterAll(closeBrowser);
