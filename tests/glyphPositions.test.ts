// The `glyphPositions` option (#773): glyphs inside a word at the PowerPoint target's device widths, its default, and the
// `data-pieces` word span every renderer reads as a span per piece.
import { describe, expect, test } from "vitest";
import { resolve } from "node:path";
import type { NormalizedPresentation } from "@pdflapas/model";
import { printHtml } from "../packages/puppeteer/src/printWorkarounds";
import { modelToHtml, PuppeteerGen, PuppeteerGenLibreOffice, PuppeteerGenPowerPoint } from "../packages/pptxgenjs/src/node";
import type { GlyphAdvances, PuppeteerGenOptions } from "../packages/pptxgenjs/src/index";
import { createPdfkitRenderer, loadSystemFonts as loadPdfkitFonts } from "../packages/pdfkit/src/node";
import { createWasmRenderer, loadSystemFonts as loadWasmFonts } from "../packages/wasm/src/node";
import { existsSync } from "node:fs";

const wasmBuilt = existsSync(resolve(import.meta.dirname, "../packages/wasm/src/pdf_wasm_bg.wasm"));
const codePoint = (character: string) => character.codePointAt(0) ?? 0;
// A synthetic face, so no installed font decides the layout: Arial's unitsPerEm and advances for these characters, and
// "m" and "x" 1px narrower in hdmx at 92 ppem (11pt at 600 dpi) than their advances rounded, as a hinted face has them.
const FACE: GlyphAdvances = {
    unitsPerEm: 2048,
    advances: new Map<number, number>([
        [codePoint(" "), 569],
        [codePoint("m"), 1706],
        [codePoint("x"), 1024],
        [codePoint("i"), 455],
        [codePoint("L"), 1139],
        [codePoint("o"), 1139],
        [codePoint("r"), 682],
        [codePoint("e"), 1139],
    ]),
    deviceWidths: new Map([
        [
            92,
            new Map([
                [codePoint("m"), 76],
                [codePoint("x"), 45],
            ]),
        ],
    ]),
};
const TEXT = "Lorem mmmmmmmmmmmm xxxxxxxxxxxx mix";
const FONT_OPTIONS = { resolveFontMetrics: null, resolveGlyphAdvances: () => ({ kind: "advances", advances: FACE }) } satisfies PuppeteerGenOptions;

/** The deck: TEXT left, right and centred, and in a table cell, at 11pt. */
function deck(options: Omit<PuppeteerGenOptions, "target"> = {}): PuppeteerGenPowerPoint {
    const pres = new PuppeteerGenPowerPoint(undefined, { ...FONT_OPTIONS, ...options });
    const slide = pres.addSlide();

    for (const [index, align] of (["left", "right", "center"] as const).entries()) {
        slide.addText(TEXT, { x: 0.5, y: 0.5 + index * 0.8, w: 6, h: 0.6, fontFace: "Placeholder Sans", fontSize: 11, align });
    }

    slide.addTable([[{ text: "mmmmmmmm" }, { text: "xxxxxxxx", options: { align: "right" } }]], { x: 0.5, y: 3.2, w: 6, fontFace: "Placeholder Sans", fontSize: 11 });

    return pres;
}

/** `model` with every run's `devicePieces` left out: the HTML then has a word span per piece. */
function withoutDevicePieces(model: NormalizedPresentation): NormalizedPresentation {
    // A deep copy, so the caller's model stays as it was.
    const copy = structuredClone(model);
    const strip = (value: unknown): void => {
        if (Array.isArray(value)) {
            for (const item of value) {
                strip(item);
            }
        } else if (typeof value === "object" && value !== null) {
            if ("devicePieces" in value) {
                delete (value as { devicePieces?: true }).devicePieces;
            }

            for (const item of Object.values(value)) {
                strip(item);
            }
        }
    };

    strip(copy);

    return copy;
}

describe("the glyphPositions option", () => {
    test("is checked: a value other than layout or device is a TypeError naming the option", () => {
        for (const value of ["Device", "hdmx", 1, null]) {
            expect(() => new PuppeteerGenPowerPoint(undefined, { glyphPositions: value as never })).toThrow(TypeError);
            expect(() => new PuppeteerGenPowerPoint(undefined, { glyphPositions: value as never })).toThrow("`glyphPositions` must be");
        }
    });

    test('is "device" only on a target with the device rule: a TypeError on LibreOffice\'s, which has none', () => {
        expect(() => new PuppeteerGen(undefined, { glyphPositions: "device" })).toThrow(TypeError);
        expect(() => new PuppeteerGenLibreOffice(undefined, { glyphPositions: "device" })).toThrow('target "libreoffice" does not');
        expect(() => new PuppeteerGenLibreOffice(undefined, { glyphPositions: "layout" })).not.toThrow();
        expect(() => new PuppeteerGenPowerPoint(undefined, { glyphPositions: "device" })).not.toThrow();
    });

    test('is "device" by default on the PowerPoint target, and "layout" leaves no data-pieces, a word span per kern piece', async () => {
        const unset = (await deck().toHtml()).html;
        const layout = (await deck({ glyphPositions: "layout" }).toHtml()).html;

        expect((await deck({ glyphPositions: "device" }).toHtml()).html).toBe(unset);
        expect(unset).toContain("data-pieces");
        expect(layout).not.toContain("data-pieces");
        expect(JSON.stringify(deck({ glyphPositions: "layout" }).getModel())).not.toContain("devicePieces");
    });

    test('with "device", cuts words whose hdmx widths differ into pieces, each word one span with data-pieces', async () => {
        const pres = deck({ glyphPositions: "device" });
        const { html } = await pres.toHtml();
        const runs = pres.getModel().slides[0]?.objects.flatMap(object => (object.kind === "text" ? object.text.paragraphs.flatMap(paragraph => paragraph.runs) : []));

        expect(runs?.every(run => run.devicePieces === true)).toBe(true);
        // "m" steps 76 px at 600 dpi, 1px under its 77 on the layout: the word is cut where the pen is pulled back.
        expect(html).toMatch(/<span style="letter-spacing: [-\d.]+px;" data-pieces="(\d+:[-\d.]+ )+\d+:[-\d.]+">mmmmmmmmmmmm<\/span>/);
        expect(html).toMatch(/<span style="letter-spacing: [-\d.]+px;" data-pieces="(\d+:[-\d.]+ )+\d+:[-\d.]+">xxxxxxxxxxxx<\/span>/);

        // Each word's pieces cover it, and its style is their mean.
        for (const match of html.matchAll(/<span style="letter-spacing: ([-\d.]+)px;" data-pieces="([^"]+)">([^<]+)<\/span>/g)) {
            const [, mean = "", pieces = "", word = ""] = match;
            let count = 0;
            let spread = 0;

            for (const piece of pieces.split(" ")) {
                const [characters = "", spacing = ""] = piece.split(":");

                count += Number(characters);
                spread += Number(characters) * Number(spacing);
            }

            expect(count).toBe([...word].length);
            expect(Math.abs(Number(mean) - spread / count)).toBeLessThan(1e-6);
        }

        // The text is the same, each word whole in the document.
        const text = (document: string) => document.replace(/<[^>]+>/g, "");

        expect(text(html)).toBe(text((await deck({ glyphPositions: "layout" }).toHtml()).html));
    });

    test('with "device", cuts a word of glyphs narrower on the device than on the layout into pieces covering it', async () => {
        const pres = deck({ glyphPositions: "device" });
        const box = pres.getModel().slides[0]?.objects[0];
        const run = box?.kind === "text" ? box.text.paragraphs[0]?.runs[0] : undefined;
        // TEXT's third word, "xxxxxxxxxxxx": its pieces.
        const pieces = run?.wordCharacterSpacing?.[2];

        if (pieces === undefined || typeof pieces === "number") {
            throw new Error(`the word is not cut: ${JSON.stringify(run?.wordCharacterSpacing)}`);
        }

        // 11pt "x" at 92 ppem: 45 px a glyph on the device, 46 on the layout (1024 / 2048 em rounded to 1/8pt, 5.5pt), so
        // the rule pulls a px forward every 5.5 px it lags (DeviceAdvanceRule.catchUpPx) and every glyph is off its rounded
        // advance: several pieces, which add up to the word's layout width.
        let characters = 0;

        for (const piece of pieces) {
            characters += piece.characters;
        }

        expect(pieces.length).toBeGreaterThan(1);
        expect(characters).toBe(12);
    });
});

describe("data-pieces in every renderer, byte for byte a word span per piece", () => {
    const model = deck({ glyphPositions: "device" }).getModel();
    const compact = modelToHtml(model);
    const perPiece = modelToHtml(withoutDevicePieces(model));

    test("the HTML differs only where a word is one span", async () => {
        const [one, many] = [(await compact).html, (await perPiece).html];

        expect(one).toContain("data-pieces");
        expect(many).not.toContain("data-pieces");
        expect(one.length).toBeLessThan(many.length);
    });

    // The Puppeteer renderer gives Chromium printHtml(html) and nothing else of the HTML, so the same print step output is
    // the same PDF.
    test("Chromium's print step writes each data-pieces span as its span per piece", async () => {
        expect(printHtml((await compact).html)).toBe(printHtml((await perPiece).html));
    });

    test("the print step refuses data-pieces that do not cover the word", () => {
        const page = (pieces: string) => `<html><body><span class="text-run"><span style="letter-spacing: 0px;" data-pieces="${pieces}">Lorem</span></span></body></html>`;

        expect(printHtml(page("2:0.1 3:-0.2"))).toContain('<span style="letter-spacing: 0.1px;">Lo</span><span style="letter-spacing: -0.2px;">rem</span>');
        expect(() => printHtml(page("2:0.1 2:-0.2"))).toThrow("covers 4 of its word's 5 code points");
        expect(() => printHtml(page("2:0.1 4:-0.2"))).toThrow("not a list of <code points>:<letter-spacing>");
        expect(() => printHtml(page("0:0.1 5:-0.2"))).toThrow("not a list of <code points>:<letter-spacing>");
    });

    test("PDFKit draws the same PDF from either", async () => {
        const renderer = await createPdfkitRenderer({ fonts: await loadPdfkitFonts() });

        expect(Buffer.from(await renderer.render(await compact)).equals(Buffer.from(await renderer.render(await perPiece)))).toBe(true);
    });

    test.skipIf(!wasmBuilt)("the WASM renderer draws the same PDF from either", async () => {
        const renderer = await createWasmRenderer({ fonts: await loadWasmFonts() });

        expect(Buffer.from(await renderer.render(await compact)).equals(Buffer.from(await renderer.render(await perPiece)))).toBe(true);
    });
});
