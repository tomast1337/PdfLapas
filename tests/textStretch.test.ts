import { describe, expect, test } from "bun:test";
import { inchesToPixels, inches, type NormalizedSlideObject, type NormalizedTextBox } from "@pdflapas/model";
import { PuppeteerGenLibreOffice, PuppeteerGenPowerPoint } from "../packages/pptxgenjs/src/index";
import { RENDERING_TARGETS } from "../packages/pptxgenjs/src/target";

// Metrics stated, not read from installed fonts. Insets of 9pt (1/8 in) and whole-inch widths sit on the wrap width grid,
// so the PowerPoint target keeps the LibreOffice insets but for the move.
const OPTIONS = { resolveFontMetrics: null, resolveGlyphAdvances: null } as const;
// LAYOUT_16x9: 10 in wide. The share of a line's anchor its text moves right by on the PowerPoint target.
const SHARE = (RENDERING_TARGETS.powerpoint.textStretchInches ?? 0) / 10;

type Deck = PuppeteerGenPowerPoint | PuppeteerGenLibreOffice;

function objects(build: (deck: Deck) => void): { powerpoint: NormalizedSlideObject[]; libreoffice: NormalizedSlideObject[] } {
    const powerpoint = new PuppeteerGenPowerPoint(undefined, OPTIONS);
    const libreoffice = new PuppeteerGenLibreOffice(undefined, OPTIONS);

    build(powerpoint);
    build(libreoffice);

    return { powerpoint: powerpoint.getModel().slides[0]?.objects ?? [], libreoffice: libreoffice.getModel().slides[0]?.objects ?? [] };
}

function textOf(object: NormalizedSlideObject | undefined): NormalizedTextBox {
    if (object?.kind !== "text") {
        throw new Error("expected a text box");
    }

    return object.text;
}

describe("text drawn wider than the slide (textStretchInches)", () => {
    test("moves a left-aligned box's text right by its share of the line start, keeping its wrap width", () => {
        const { powerpoint, libreoffice } = objects(deck => {
            deck.addSlide().addText("Lorem ipsum", { x: 5, y: 1, w: 2, h: 0.5, margin: 9, fontFace: "Arial", fontSize: 12 });
        });
        const [top, right, bottom, left] = textOf(libreoffice[0]).margin;
        const moved = textOf(powerpoint[0]).margin;
        const shift = (inchesToPixels(inches(5)) + left) * SHARE;

        expect(RENDERING_TARGETS.libreoffice.textStretchInches).toBeUndefined();
        expect(moved[0]).toBe(top);
        expect(moved[2]).toBe(bottom);
        expect(moved[3]).toBeCloseTo(left + shift, 9);
        expect(moved[1]).toBeCloseTo(right - shift, 9);
        expect(JSON.stringify(powerpoint[0]?.style.geometry)).toBe(JSON.stringify(libreoffice[0]?.style.geometry));
    });

    test("moves justified lines and leaves right-aligned, centred, RTL and mixed boxes where the layout puts them", () => {
        const { powerpoint, libreoffice } = objects(deck => {
            const slide = deck.addSlide();
            const at = (y: number) => ({ x: 1, y, w: 3, h: 0.5, margin: 9, fontFace: "Arial", fontSize: 12 });

            slide.addText("Dolor", { ...at(0.5), align: "justify" });
            slide.addText("Dolor", { ...at(1), align: "right" });
            slide.addText("Dolor", { ...at(1.5), align: "center" });
            slide.addText("Dolor", { ...at(2), rtlMode: true });
            slide.addText(
                [
                    { text: "Dolor", options: { align: "left", breakLine: true } },
                    { text: "Sit", options: { align: "right" } },
                ],
                at(2.5),
            );
        });
        const [, right, , left] = textOf(libreoffice[0]).margin;

        expect(textOf(powerpoint[0]).margin[3]).toBeCloseTo(left + (inchesToPixels(inches(1)) + left) * SHARE, 9);
        expect(textOf(powerpoint[0]).margin[1]).toBeCloseTo(right - (inchesToPixels(inches(1)) + left) * SHARE, 9);

        for (let index = 1; index < 5; index++) {
            expect(textOf(powerpoint[index]).margin).toEqual(textOf(libreoffice[index]).margin);
        }
    });

    test("grows a box with no right inset by the move, so its lines wrap as before", () => {
        const { powerpoint, libreoffice } = objects(deck => {
            deck.addSlide().addText("Lorem ipsum", { x: 6, y: 1, w: 2, h: 0.5, margin: 0, fontFace: "Arial", fontSize: 12 });
        });
        const shift = inchesToPixels(inches(6)) * SHARE;
        const width = libreoffice[0]?.style.geometry.width ?? 0;

        expect(textOf(powerpoint[0]).margin).toEqual([0, 0, 0, expect.closeTo(shift, 9)] as never);
        expect(powerpoint[0]?.style.geometry.width).toBeCloseTo(width + shift, 9);
        expect(JSON.stringify(powerpoint[0]?.style.geometry.x)).toBe(JSON.stringify(libreoffice[0]?.style.geometry.x));
    });

    test("leaves rotated boxes and vertical text where the layout puts them", () => {
        const { powerpoint, libreoffice } = objects(deck => {
            const slide = deck.addSlide();

            slide.addText("Lorem", { x: 5, y: 1, w: 2, h: 0.5, rotate: 30, margin: 9, fontFace: "Arial", fontSize: 12 });
            slide.addText("Lorem", { x: 5, y: 2, w: 2, h: 2, vert: "vert", margin: 9, fontFace: "Arial", fontSize: 12 });
        });

        expect(textOf(powerpoint[0]).margin).toEqual(textOf(libreoffice[0]).margin);
        expect(textOf(powerpoint[1]).margin).toEqual(textOf(libreoffice[1]).margin);
    });

    test("moves each table cell's text by its own column's start, at most by its right inset", () => {
        const { powerpoint } = objects(deck => {
            const slide = deck.addSlide();

            slide.addTable([[{ text: "A", options: { rowspan: 2 } }, { text: "B" }], [{ text: "C" }]], { x: 4, y: 1, colW: [1, 1.5], fontFace: "Arial", fontSize: 10, margin: 0.05 });
            slide.addTable([[{ text: "D" }]], { x: 4, y: 3, colW: [1], fontFace: "Arial", fontSize: 10, margin: 0 });
        });
        const [table, bare] = powerpoint;

        if (table?.kind !== "table" || bare?.kind !== "table") {
            throw new Error("expected two tables");
        }

        const inset = inchesToPixels(inches(0.05));
        const at = (x: number) => inset + (inchesToPixels(inches(x)) + inset) * SHARE;

        expect(table.table.rows[0]?.cells[0]?.text.margin[3]).toBeCloseTo(at(4), 9);
        expect(table.table.rows[0]?.cells[1]?.text.margin[3]).toBeCloseTo(at(5), 9);
        // "C" starts in the second column: the first is taken by "A"'s rowspan.
        expect(table.table.rows[1]?.cells[0]?.text.margin[3]).toBeCloseTo(at(5), 9);
        // No right inset to take the move from: the cell's text stays.
        expect(bare.table.rows[0]?.cells[0]?.text.margin).toEqual([0, 0, 0, 0] as never);
    });
});
