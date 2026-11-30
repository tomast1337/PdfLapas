import { describe, expect, test } from "bun:test";
import type { NormalizedGeometry, NormalizedTextBox, NormalizedTextParagraph, NormalizedTextRun, PageSize } from "@pdflapas/model";
import { cssPx, degreesToRadians, inches, inchesToPixels, inchesToPoints, millimetersToPixels, type Px, pixelsToInches, pixelsToPoints, pointsToInches, pointsToPixels, pt, px } from "@pdflapas/model";

describe("model unit helpers", () => {
    test("convert between inches, points, millimetres and CSS pixels at 96 px and 72 pt per inch", () => {
        expect(inchesToPixels(1.5)).toBe(px(144));
        expect(pointsToPixels(18)).toBe(px(24));
        expect(millimetersToPixels(25.4)).toBe(px(96));
        expect(pixelsToPoints(24)).toBe(pt(18));
        expect(pixelsToInches(48)).toBe(inches(0.5));
        expect(pointsToInches(36)).toBe(inches(0.5));
        expect(inchesToPoints(2)).toBe(pt(144));
        expect(degreesToRadians(180)).toBe(Math.PI);
    });

    test("cssPx writes a pixel length as a CSS value", () => {
        expect(cssPx(px(12.5))).toBe("12.5px");
        expect(cssPx(pointsToPixels(9))).toBe("12px");
    });

    test("a Pt or a plain number is not a Px (checked by typecheck)", () => {
        const takesPx = (value: Px) => value;

        // @ts-expect-error a Pt is not a Px
        takesPx(pt(12));
        // @ts-expect-error a plain number is not a Px
        takesPx(12);
        // @ts-expect-error an Inches value is not a Px
        cssPx(pixelsToInches(96));
        expect(takesPx(px(12))).toBe(px(12));
    });

    test("model geometry takes Px and page sizes Inches, not a Pt or a plain number (checked by typecheck)", () => {
        // @ts-expect-error a Pt is not a Px
        const fromPoints: NormalizedGeometry = { x: pt(12), y: px(0) };
        // @ts-expect-error a plain number is not a Px
        const fromNumber: NormalizedGeometry = { x: 12, y: px(0) };
        // @ts-expect-error pixels are not inches
        const pageInPixels: PageSize = { width: px(960), height: inches(5.625), name: "Custom" };
        // @ts-expect-error a plain number is not Inches
        const pageInNumbers: PageSize = { width: 10, height: inches(5.625), name: "Custom" };
        const geometry: NormalizedGeometry = { x: inchesToPixels(1), y: px(0), width: px(96) };

        expect<number[]>([fromPoints.x, fromNumber.x, pageInPixels.width, pageInNumbers.width, geometry.x]).toEqual([12, 12, 960, 10, 96]);
    });

    test("text sizes, spacing and insets take Px, not a Pt or a plain number (checked by typecheck)", () => {
        // @ts-expect-error a font size in points is not a Px
        const fontSize: NormalizedTextRun["fontSize"] = pt(12);
        // @ts-expect-error a plain number is not a Px
        const characterSpacing: NormalizedTextRun["characterSpacing"] = 1.5;
        // @ts-expect-error a Pt is not a Px
        const spaceBefore: NormalizedTextParagraph["spaceBefore"] = pt(6);
        // @ts-expect-error plain numbers are not Px
        const margin: NormalizedTextBox["margin"] = [4.8, 9.6, 4.8, 9.6];
        const lineBox: NormalizedTextParagraph["lineBox"] = { height: pointsToPixels(14.4), baseline: px(15) };

        expect<number[]>([fontSize, characterSpacing, spaceBefore, ...margin, lineBox.height]).toEqual([12, 1.5, 6, 4.8, 9.6, 4.8, 9.6, 19.2]);
    });
});
