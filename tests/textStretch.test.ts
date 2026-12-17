import { describe, expect, test } from "bun:test";
import { inchesToPixels, inches, type NormalizedSlideObject, type NormalizedTextBox } from "@pdflapas/model";
import { PuppeteerGenLibreOffice, PuppeteerGenPowerPoint } from "../packages/pptxgenjs/src/index";
import { RENDERING_TARGETS } from "../packages/pptxgenjs/src/target";

// Metrics stated, not read from installed fonts. Insets of 9pt (1/8 in) and whole-inch widths sit on the wrap width grid,
// so the PowerPoint target keeps the LibreOffice insets but for the move. Glyphs inside a word on the layout's advances,
// but where a test asks for "device".
const OPTIONS = { resolveFontMetrics: null, resolveGlyphAdvances: null, glyphPositions: "layout" } as const;
// LAYOUT_16x9: 10 x 5.625 in. The shares of a line's anchor its text moves right and down by on the PowerPoint target.
const SHARE = (RENDERING_TARGETS.powerpoint.textStretchInches ?? 0) / 10;
const SHARE_Y = (RENDERING_TARGETS.powerpoint.textStretchInches ?? 0) / 5.625;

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
            deck.addSlide().addText("Lorem ipsum", { x: 5, y: 1, w: 2, h: 0.5, margin: 9, valign: "top", fontFace: "Arial", fontSize: 12 });
        });
        const [top, right, bottom, left] = textOf(libreoffice[0]).margin;
        const moved = textOf(powerpoint[0]).margin;
        const shift = (inchesToPixels(inches(5)) + left) * SHARE;
        const down = (inchesToPixels(inches(1)) + top) * SHARE_Y;

        expect(RENDERING_TARGETS.libreoffice.textStretchInches).toBeUndefined();
        expect(moved[0]).toBeCloseTo(top + down, 9);
        expect(moved[2]).toBeCloseTo(bottom - down, 9);
        expect(moved[3]).toBeCloseTo(left + shift, 9);
        expect(moved[1]).toBeCloseTo(right - shift, 9);
        expect(JSON.stringify(powerpoint[0]?.style.geometry)).toBe(JSON.stringify(libreoffice[0]?.style.geometry));
    });

    test("moves justified lines across and leaves right-aligned, centred, RTL and mixed lines where the layout puts them across", () => {
        const { powerpoint, libreoffice } = objects(deck => {
            const slide = deck.addSlide();
            const at = (y: number) => ({ x: 1, y, w: 3, h: 0.5, margin: 9, valign: "top" as const, fontFace: "Arial", fontSize: 12 });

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
            const [top, right, bottom, left] = textOf(libreoffice[index]).margin;
            const moved = textOf(powerpoint[index]).margin;

            expect([moved[1], moved[3]]).toEqual([right, left]);
            // Down, whatever the alignment.
            expect(moved[0]).toBeCloseTo(top + (inchesToPixels(inches(0.5 + index * 0.5)) + top) * SHARE_Y, 9);
            expect(moved[2]).toBeCloseTo(bottom - (inchesToPixels(inches(0.5 + index * 0.5)) + top) * SHARE_Y, 9);
        }
    });

    test('with glyphPositions: "device", moves right-aligned lines by their end and centred ones by their middle (#837)', () => {
        // The same slide on the layout's widths, which leaves those lines where the layout puts them across.
        const [objects, layout] = [{ glyphPositions: "device" as const }, {}].map(option => {
            const deck = new PuppeteerGenPowerPoint(undefined, { ...OPTIONS, ...option });
            const slide = deck.addSlide();
            const at = (y: number) => ({ x: 1, y, w: 3, h: 0.5, margin: 9, valign: "top" as const, fontFace: "Arial", fontSize: 12 });

            slide.addText("Dolor", { ...at(0.5), align: "right" });
            slide.addText("Dolor", { ...at(1), align: "center" });
            slide.addText("Dolor", { ...at(1.5), align: "right", rtlMode: true });
            slide.addText(
                [
                    { text: "Dolor", options: { align: "center", breakLine: true } },
                    { text: "Sit", options: { align: "right" } },
                ],
                at(2),
            );
            slide.addTable([[{ text: "A", options: { align: "right" } }]], { x: 4, y: 3, colW: [1.5], fontFace: "Arial", fontSize: 10, margin: 0.05 });

            return deck.getModel().slides[0]?.objects ?? [];
        }) as [NormalizedSlideObject[], NormalizedSlideObject[]];
        const inset = inchesToPixels(inches(0.125));
        const box = (index: number) => textOf(objects[index]).margin;
        const end = (inchesToPixels(inches(4)) - inset) * SHARE;
        const middle = inchesToPixels(inches(2.5)) * SHARE;

        expect(box(0)[3]).toBeCloseTo(inset + end, 9);
        expect(box(0)[1]).toBeCloseTo(inset - end, 9);
        expect(box(1)[3]).toBeCloseTo(inset + middle, 9);
        expect(box(1)[1]).toBeCloseTo(inset - middle, 9);
        // RTL and mixed lines stay where the layout puts them across.
        expect([box(2)[1], box(2)[3]]).toEqual([inset, inset] as never);
        expect([box(3)[1], box(3)[3]]).toEqual([inset, inset] as never);

        const [table, unmoved] = [objects[4], layout[4]];

        if (table?.kind !== "table" || unmoved?.kind !== "table") {
            throw new Error("expected a table");
        }

        // A cell's by its column's end, at most by its right inset.
        const [, right, , left] = unmoved.table.rows[0]?.cells[0]?.text.margin ?? [0, 0, 0, 0];

        expect(table.table.rows[0]?.cells[0]?.text.margin[3]).toBeCloseTo(left + Math.min(right, (inchesToPixels(inches(5.5)) - right) * SHARE), 9);
    });

    test("grows a box with no right or bottom inset by the move, so its lines wrap as before", () => {
        const { powerpoint, libreoffice } = objects(deck => {
            deck.addSlide().addText("Lorem ipsum", { x: 6, y: 1, w: 2, h: 0.5, margin: 0, valign: "top", fontFace: "Arial", fontSize: 12 });
        });
        const shift = inchesToPixels(inches(6)) * SHARE;
        const down = inchesToPixels(inches(1)) * SHARE_Y;
        const width = libreoffice[0]?.style.geometry.width ?? 0;
        const height = libreoffice[0]?.style.geometry.height ?? 0;

        expect(textOf(powerpoint[0]).margin).toEqual([expect.closeTo(down, 9), 0, 0, expect.closeTo(shift, 9)] as never);
        expect(powerpoint[0]?.style.geometry.width).toBeCloseTo(width + shift, 9);
        expect(powerpoint[0]?.style.geometry.height).toBeCloseTo(height + down, 9);
        expect(JSON.stringify(powerpoint[0]?.style.geometry.y)).toBe(JSON.stringify(libreoffice[0]?.style.geometry.y));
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

    // #942: measured against PowerPoint's PDF export of synthetic decks (Arial, Calibri, Times New Roman and MS Gothic
    // columns at 10 to 60pt across a 13.333 x 7.5 in slide), stacked columns move 1/8000 per pt of x and 1/4500 per pt of
    // y, whatever their anchors: 330 columns sat 0.13pt left of PowerPoint's on average, 0.08pt with the move.
    test("moves stacked columns down and right by the shares of their text area's top left corner", () => {
        const { powerpoint, libreoffice } = objects(deck => {
            const slide = deck.addSlide();
            const at = (y: number) => ({ x: 5, y, w: 2, h: 1.5, vert: "wordArtVert" as const, margin: 9, align: "right" as const, valign: "bottom" as const, fontFace: "Arial", fontSize: 12 });

            slide.addText("Lorem", at(1));
            slide.addText("Lorem", at(3));
        });
        const [, right, , left] = textOf(libreoffice[0]).margin;
        const [top, , bottom] = textOf(powerpoint[0]).margin;
        const lower = textOf(powerpoint[1]).margin;
        const shift = (inchesToPixels(inches(5)) + left) * SHARE;

        expect(textOf(powerpoint[0]).margin[3]).toBeCloseTo(left + shift, 9);
        expect(textOf(powerpoint[0]).margin[1]).toBeCloseTo(right - shift, 9);
        // The target's stacked cells set the top inset before the move; 2 in lower, the bottom-anchored text moves
        // 2 in's share further down, not its bottom edge's.
        expect(lower[0] - top).toBeCloseTo(inchesToPixels(inches(2)) * SHARE_Y, 9);
        expect(lower[2] - bottom).toBeCloseTo(-inchesToPixels(inches(2)) * SHARE_Y, 9);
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
        // No right or bottom inset to take the move from: the cell's text stays.
        expect(bare.table.rows[0]?.cells[0]?.text.margin).toEqual([0, 0, 0, 0] as never);
    });

    test("moves each table cell's text down by its row's top, its anchor edge's share, at most by its bottom inset", () => {
        const { powerpoint } = objects(deck => {
            const slide = deck.addSlide();

            slide.addTable([[{ text: "A", options: { rowspan: 2, valign: "bottom" } }, { text: "B" }], [{ text: "C", options: { valign: "middle" } }]], {
                x: 4,
                y: 1,
                colW: [1, 1.5],
                rowH: [0.5, 0.75],
                fontFace: "Arial",
                fontSize: 10,
                margin: 0.05,
                align: "right",
            });
        });
        const [table] = powerpoint;

        if (table?.kind !== "table") {
            throw new Error("expected a table");
        }

        const inset = inchesToPixels(inches(0.05));
        const down = (y: number) => inset + inchesToPixels(inches(y)) * SHARE_Y;

        // "A" spans both rows, anchored at its bottom: 1 + 0.5 + 0.75 in less the inset.
        expect(table.table.rows[0]?.cells[0]?.text.margin[0]).toBeCloseTo(down(2.25) - inset * SHARE_Y, 9);
        expect(table.table.rows[0]?.cells[1]?.text.margin[0]).toBeCloseTo(down(1) + inset * SHARE_Y, 9);
        // "C" in the second row, anchored in its middle.
        expect(table.table.rows[1]?.cells[0]?.text.margin[0]).toBeCloseTo(down(1.5 + 0.375), 9);
    });

    test("leaves a box's underlines and strikes where the unstretched text puts them, in its HTML too (#942)", async () => {
        const { powerpoint, libreoffice } = objects(deck => {
            const slide = deck.addSlide();

            slide.addText("Lorem", { x: 5, y: 1, w: 2, h: 0.5, margin: 9, valign: "top", fontFace: "Arial", fontSize: 12, underline: { style: "sng" } });
            slide.addText("Lorem", { x: 5, y: 2, w: 2, h: 0.5, margin: 9, valign: "top", fontFace: "Arial", fontSize: 12, strike: "sngStrike" });
            slide.addText("Lorem", { x: 5, y: 3, w: 2, h: 0.5, margin: 9, valign: "top", fontFace: "Arial", fontSize: 12 });
        });
        const [top, right, bottom, left] = textOf(libreoffice[0]).margin;
        const moved = textOf(powerpoint[0]).margin;

        const [shiftX = 0, shiftY = 0] = textOf(powerpoint[0]).decorationShift ?? [];

        expect(shiftX).toBeLessThan(0);
        expect(shiftX).toBeCloseTo(left - moved[3], 9);
        expect(shiftY).toBeCloseTo(top - moved[0], 9);
        expect(right - moved[1]).toBeCloseTo(moved[3] - left, 9);
        expect(bottom - moved[2]).toBeCloseTo(moved[0] - top, 9);
        expect(textOf(powerpoint[1]).decorationShift?.[1]).toBeCloseTo(-(inchesToPixels(inches(2)) + top) * SHARE_Y, 9);
        // Without a bar, nothing to keep.
        expect(textOf(powerpoint[2]).decorationShift).toBeUndefined();
        expect(textOf(libreoffice[0]).decorationShift).toBeUndefined();

        const deck = new PuppeteerGenPowerPoint(undefined, OPTIONS);

        deck.addSlide().addText("Lorem", { x: 5, y: 1, w: 2, h: 0.5, margin: 9, valign: "top", fontFace: "Arial", fontSize: 12, underline: { style: "sng" } });
        const [x, y] = textOf(deck.getModel().slides[0]?.objects[0]).decorationShift ?? [0, 0];

        expect((await deck.toHtml()).html).toContain(`data-decoration-shift="${x}px ${y}px"`);
    });
});
