import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { create, type Font, type FontCollection } from "fontkit";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { unzlibSync } from "fflate";
import { subsetFont } from "../packages/pptxgenjs/src/fontSubset";
import { woffFont } from "../packages/pptxgenjs/src/fontWoff";
import { modelToHtml as coreModelToHtml } from "../packages/pptxgenjs/src/html";
import { modelToHtml, PuppeteerGen } from "../packages/pptxgenjs/src/node";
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

function deck(options: { embed?: boolean; font?: Uint8Array; renderer?: PresentationRenderer | "puppeteer" }) {
    const font = options.font ?? liberation;
    const resolveFontFile = (face: string): FontFileResult => (face === FACE ? { kind: "font", bytes: font, index: 0 } : { kind: "unknown" });
    const pres = new PuppeteerGen(undefined, { ...(options.embed === false ? {} : { embedFonts: "subset" as const }), resolveFontMetrics: null, resolveGlyphAdvances: null, resolveFontFile, ...(options.renderer ? { renderer: options.renderer } : {}) });

    pres.addSlide().addText(LATIN, { x: 1, y: 1, w: 8, h: 1, fontFace: FACE, fontSize: 28 });

    return pres;
}

/** A deck of one chart whose text is all in FACE. */
function chartDeck(embed: boolean, renderer?: PresentationRenderer) {
    const resolveFontFile = (face: string): FontFileResult => (face === FACE ? { kind: "font", bytes: liberation, index: 0 } : { kind: "unknown" });
    const pres = new PuppeteerGen(undefined, { ...(embed ? { embedFonts: "subset" as const } : {}), resolveFontMetrics: null, resolveGlyphAdvances: null, resolveFontFile, ...(renderer ? { renderer } : {}) });
    const faces = { fontFace: FACE, titleFontFace: FACE, legendFontFace: FACE, catAxisLabelFontFace: FACE, valAxisLabelFontFace: FACE };

    pres.addSlide().addChart("bar", [{ name: "Qx", labels: ["Jw"], values: [7] }], { x: 1, y: 1, w: 6, h: 4, showTitle: true, title: "Vz", titleBold: false, showLegend: true, ...faces });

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

    test("zeroes the advances of the glyphs it drops, so the WOFF holds runs of zeros (#845)", () => {
        for (const bytes of [liberation, cjk]) {
            const original = create(Buffer.from(bytes)) as Font | FontCollection;
            const face = "fonts" in original ? original.fonts[0] : original;
            const subset = subsetFont(
                bytes,
                0,
                Array.from("Lorem", character => character.codePointAt(0) ?? 0),
            );

            if (face === undefined || subset.kind !== "font") {
                throw new Error("the subset of the face is not a font");
            }

            const font = create(Buffer.from(subset.bytes)) as Font;
            const [kept, dropped] = [face.glyphForCodePoint(0x4c).id, face.glyphForCodePoint(0x5a).id];

            expect(font.getGlyph(kept).advanceWidth).toBe(face.getGlyph(kept).advanceWidth);
            expect(face.getGlyph(dropped).advanceWidth).toBeGreaterThan(0);
            expect(font.getGlyph(dropped).advanceWidth).toBe(0);
        }
    });

    test("reports bytes that are not a font as a value", () => {
        expect(subsetFont(new Uint8Array([1, 2, 3]), 0, [65]).kind).toBe("invalid");
        expect(subsetFont(liberation.subarray(0, 400), 0, [65]).kind).toBe("invalid");
    });
});

describe("woffFont", () => {
    test("compresses each table of a subset, which fontkit reads as the sfnt it came from (#845)", () => {
        const codePoints = Array.from(`${CJK_TEXT}Lorem`, character => character.codePointAt(0) ?? 0);
        const subset = subsetFont(cjk, 0, codePoints);

        if (subset.kind !== "font") {
            throw new Error("the subset of the CJK face is not a font");
        }

        const woff = woffFont(subset.bytes);
        const [sfnt, view] = [new DataView(subset.bytes.buffer, subset.bytes.byteOffset), new DataView(woff.buffer)];
        const count = sfnt.getUint16(4);

        // A third of the sfnt or less: the subset's whole-font hmtx, vmtx and CFF index are runs deflate shrinks.
        expect(woff.length).toBeLessThan(subset.bytes.length / 2);
        expect([view.getUint32(0), view.getUint32(4), view.getUint32(8), view.getUint16(12), view.getUint32(16)]).toEqual([0x774f4646, sfnt.getUint32(0), woff.length, count, subset.bytes.length]);
        for (let index = 0; index < count; index++) {
            const [record, sfntRecord] = [44 + index * 20, 12 + index * 16];
            const [offset, compLength, origLength] = [view.getUint32(record + 4), view.getUint32(record + 8), view.getUint32(record + 12)];
            const stored = woff.subarray(offset, offset + compLength);
            const original = subset.bytes.subarray(sfnt.getUint32(sfntRecord + 8), sfnt.getUint32(sfntRecord + 8) + sfnt.getUint32(sfntRecord + 12));

            expect(view.getUint32(record)).toBe(sfnt.getUint32(sfntRecord));
            expect(view.getUint32(record + 16)).toBe(sfnt.getUint32(sfntRecord + 4));
            expect(origLength).toBe(original.length);
            expect(compLength < origLength ? unzlibSync(stored) : stored).toEqual(original);
        }

        expect(woffFont(subset.bytes)).toEqual(woff);
        const font = create(Buffer.from(woff)) as Font;
        const sfntFont = create(Buffer.from(subset.bytes)) as Font;

        expect(font.layout(CJK_TEXT).positions.map(position => position.xAdvance)).toEqual(sfntFont.layout(CJK_TEXT).positions.map(position => position.xAdvance));
        expect(font.layout(CJK_TEXT).glyphs.map(glyph => glyph.path.toSVG())).toEqual(sfntFont.layout(CJK_TEXT).glyphs.map(glyph => glyph.path.toSVG()));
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
        expect(rules[0]).toStartWith(`@font-face { font-family: "${FACE}"; font-style: normal; font-weight: 400; src: url(data:font/woff;base64,`);
        expect(html).toBe((await deck({}).toHtml()).html);
    });

    test("embeds a fallback face only with the characters the faces before it lack (#845)", async () => {
        // Every face the run asks for resolves to the CJK font, which maps every character drawn: its fallback faces
        // are never drawn in, so only the run's own face is embedded.
        const pres = new PuppeteerGen(undefined, { embedFonts: "subset", resolveFontMetrics: null, resolveGlyphAdvances: null, resolveFontFile: () => ({ kind: "font", bytes: cjk, index: 0 }) });

        pres.addSlide().addText(`${CJK_TEXT}Lorem`, { x: 1, y: 1, w: 8, h: 1, fontFace: FACE, fontSize: 28, lang: "ja-JP" });
        const runs = pres.getModel().slides[0]?.objects[0];
        const rules = (await pres.toHtml()).html.match(/<style id="pdflapas-fonts">([^<]*)<\/style>/)?.[1]?.split("\n") ?? [];

        expect(runs?.kind === "text" ? runs.text.paragraphs[0]?.runs[0]?.fallbackFaces?.length : 0).toBeGreaterThan(0);
        expect(rules.map(rule => rule.match(/font-family: "([^"]*)"/)?.[1])).toEqual([FACE]);
    });

    test("embeds the faces of chart text with the characters it draws (#845)", async () => {
        const html = (await chartDeck(true).toHtml()).html;
        const rules = html.match(/<style id="pdflapas-fonts">([^<]*)<\/style>/)?.[1]?.split("\n") ?? [];
        const font = create(Buffer.from(html.match(/base64,([^)]*)\)/)?.[1] ?? "", "base64")) as Font;

        expect(rules).toHaveLength(1);
        expect(html).toBe((await chartDeck(true).toHtml()).html);
        // The chart's title, legend, category and value axis.
        for (const character of "VzQxJw7") {
            expect(font.hasGlyphForCodePoint(character.codePointAt(0) ?? 0)).toBe(true);
        }
    });

    test("reads chart SVG fonts from attributes, style declarations and the font shorthand, inherited by tspans", async () => {
        const asked = new Set<string>();
        const pres = new PuppeteerGen(undefined, {
            embedFonts: "subset",
            resolveFontMetrics: null,
            resolveGlyphAdvances: null,
            resolveFontFile: (face, bold, italic) => {
                asked.add(`${face}/${bold}/${italic}`);

                return { kind: "unknown" };
            },
        });
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g font-family="'Face A', sans-serif" font-weight="700"><text>one<tspan font-style="italic">two</tspan></text></g><text style="font: italic bold 12px/1.2 &quot;Face B&quot;, Face C">x</text><text style="font: normal 400 16px Face D">y</text><text style="font-size:3px;font-family:Face E;font-weight:300">z</text></svg>`;

        pres.addSlide().addChartEx({ renderer: "svg", svg }, { x: 1, y: 1, w: 2, h: 2 });
        await pres.toHtml();
        // Face C after Face B, which maps nothing here; no generic family.
        expect([...asked]).toEqual(["Face A/true/false", "Face A/true/true", "Face B/true/true", "Face C/true/true", "Face D/false/false", "Face E/false/false"]);
    });

    test("modelToHtml() and modelToPdf() take the option, and write what toHtml() writes (#845)", async () => {
        const pres = deck({});
        const resolveFontFile = (face: string): FontFileResult => (face === FACE ? { kind: "font", bytes: liberation, index: 0 } : { kind: "unknown" });
        const html = (await pres.toHtml()).html;

        expect(html).toContain("@font-face");
        expect((await modelToHtml(pres.getModel(), { embedFonts: "subset", resolveFontFile })).html).toBe(html);
        expect((await coreModelToHtml(pres.getModel(), { embedFonts: "subset", resolveFontFile })).html).toBe(html);
        expect((await modelToHtml(pres.getModel())).html).not.toContain("@font-face");
        await expect(coreModelToHtml(pres.getModel(), { embedFonts: "subset" })).rejects.toThrow("resolveFontFile");
        await expect(modelToHtml(pres.getModel(), { embedFonts: "all" as "subset", resolveFontFile })).rejects.toThrow("embedFonts");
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
        const data = Buffer.from(html.match(/base64,([^)]*)\)/)?.[1] ?? "", "base64");

        // WOFF's totalSfntSize: the font it holds.
        expect(data.readUInt32BE(16)).toBe(liberation.length);
    });

    test("checks the option and the resolver's result", async () => {
        expect(() => new PuppeteerGen(undefined, { embedFonts: "all" as "subset" })).toThrow("embedFonts");
        expect(() => new PuppeteerGen(undefined, { embedFonts: "subset", resolveFontFile: null })).toThrow("resolveFontFile");
        const pres = new PuppeteerGen(undefined, { embedFonts: "subset", resolveFontMetrics: null, resolveGlyphAdvances: null, resolveFontFile: () => ({ kind: "font", bytes: [1] as unknown as Uint8Array, index: 0 }) });

        pres.addSlide().addText("x", { fontFace: FACE });
        await expect(pres.toHtml()).rejects.toThrow("resolveFontFile");
    });

    test("Chromium draws the embedded subset of a face the machine lacks", async () => {
        const pdf = Buffer.from(await deck({ renderer: "puppeteer" }).toPdf());

        expect(pdf.includes("LiberationSans")).toBe(true);
        expect(Buffer.from(await deck({ embed: false, renderer: "puppeteer" }).toPdf()).includes("LiberationSans")).toBe(false);
    });

    test.skipIf(!wasmBuilt)("the WASM renderer draws the embedded subset of a face it was not given", async () => {
        const renderer = await createWasmRenderer({ fonts: [cjk], onMissingFont: "throw" });
        const pdf = Buffer.from(await deck({ renderer }).toPdf());

        expect(pdf.includes("LiberationSans")).toBe(true);
        await expect(deck({ embed: false, renderer }).toPdf()).rejects.toThrow(`"${FACE}"`);
        // Chart SVG text is not in the renderer's missing-font check: without the rule it is drawn in a fallback face.
        expect(Buffer.from(await chartDeck(true, renderer).toPdf()).includes("LiberationSans")).toBe(true);
        expect(Buffer.from(await chartDeck(false, renderer).toPdf()).includes("LiberationSans")).toBe(false);
    });

    test("the PDFKit renderer draws the embedded subset of a face it was not given", async () => {
        const renderer = await createPdfkitRenderer({ fonts: [cjk], onMissingFont: "throw" });
        const pdf = Buffer.from(await deck({ renderer }).toPdf());

        expect(pdf.includes("LiberationSans")).toBe(true);
        await expect(deck({ embed: false, renderer }).toPdf()).rejects.toThrow(`"${FACE}"`);
        expect(Buffer.from(await chartDeck(true, renderer).toPdf()).includes("LiberationSans")).toBe(true);
        await expect(chartDeck(false, renderer).toPdf()).rejects.toThrow(`"${FACE}"`);
        const document = await deck({}).toHtml();

        await expect(renderer.render({ ...document, html: document.html.replace("font-weight: 400", "font-weight: 0") })).rejects.toThrow("pdflapas-fonts");
        await expect(renderer.render({ ...document, html: document.html.replace(/base64,[^)]*/, "base64,AAAA") })).rejects.toThrow(`"${FACE}"`);
    });
});

afterAll(closeBrowser);
