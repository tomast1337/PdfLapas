import { describe, expect, test } from "bun:test";
import { PuppeteerGenLibreOffice, PuppeteerGenPowerPoint } from "../packages/pptxgenjs/src/index";

const OPTIONS = { resolveFontMetrics: null, resolveGlyphAdvances: null } as const;
// Slide size in inches, and the MediaBox in points of PowerPoint's PDF export of a synthetic deck of that size (#849).
const POWERPOINT_PAGES: readonly (readonly [width: number, height: number, mediaBox: readonly [number, number]])[] = [
    [5, 2.8125, [360, 202.56]],
    [7.5, 10, [540, 720]],
    [8.27, 11.69, [595.56, 841.68]],
    [10, 5.625, [720, 405]],
    [10, 7.5, [720, 540]],
    [11.69, 8.27, [841.68, 595.56]],
    [13.333, 7.5, [960, 540]],
    [20, 11.25, [1440, 810]],
];

function deck(target: typeof PuppeteerGenPowerPoint | typeof PuppeteerGenLibreOffice, width: number, height: number) {
    const pres = new target(undefined, OPTIONS);

    pres.defineLayout({ name: "Lorem", width, height });
    pres.layout = "Lorem";
    pres.addSlide().addText("Lorem ipsum", { x: 0.5, y: 0.5, w: 2, h: 0.5, fontFace: "Arial" });

    return pres;
}

describe("PowerPoint's PDF page (#849)", () => {
    for (const [width, height, [mediaWidth, mediaHeight]] of POWERPOINT_PAGES) {
        test(`${width} x ${height} in prints on ${mediaWidth} x ${mediaHeight}pt`, async () => {
            const pres = deck(PuppeteerGenPowerPoint, width, height);
            const { pageSize } = pres.getModel();

            expect(pageSize.width * 72).toBeCloseTo(mediaWidth, 9);
            expect(pageSize.height * 72).toBeCloseTo(mediaHeight, 9);
            expect(pageSize.name).toBe("Lorem");
            expect((await pres.toHtml()).html).toContain(`size: ${pageSize.width}in ${pageSize.height}in;`);
            // The slide keeps its size: PptxGenJS's layout is the slide's, not the page's.
            expect(pres.presLayout).toMatchObject({ width: Math.round(width * 914400), height: Math.round(height * 914400) });
        });
    }

    test("an exact half of a 1/600 in step rounds up, a 1/576 in step to the nearest", () => {
        // 4764 steps of 1/576 in are 4962.5 of 1/600 in; 8.27 in is 4763.52 steps, 11.69 in 6733.44.
        expect(deck(PuppeteerGenPowerPoint, 4764 / 576, 6733 / 576).getModel().pageSize).toMatchObject({ width: 4963 / 600, height: 7014 / 600 });
    });

    test("the LibreOffice target prints on the slide's own size", () => {
        for (const [width, height] of POWERPOINT_PAGES) {
            expect(deck(PuppeteerGenLibreOffice, width, height).getModel().pageSize).toMatchObject({ width, height });
        }
    });
});
