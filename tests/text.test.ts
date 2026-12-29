import { describe, expect, test } from "vitest";
import JSZip from "jszip";
import type PptxGenJS from "pptxgenjs";
import PptxGenJSRuntime from "pptxgenjs";
import type { NormalizedTextRun } from "@pdflapas/model";
import { renderedPage } from "./renderedPage";
import { PPTX_DEFAULTS } from "../packages/pptxgenjs/src/defaults";
import { gridDecoration, paragraphLineBox } from "../packages/pptxgenjs/src/normalize/text";
import { normalizeTable, normalizeText } from "./normalizers";
import { PdfLapas, PdfLapasPowerPoint } from "../packages/pptxgenjs/src/node";
import { presentationCSS } from "../packages/pptxgenjs/src/render/slide";
import type { InlineStyle } from "../packages/pptxgenjs/src/render/css";
import { renderText } from "../packages/pptxgenjs/src/render/text";
import { PAGE_SIZES } from "../packages/pptxgenjs/src/pageLayouts";
import { RENDERING_TARGETS } from "../packages/pptxgenjs/src/target/index";
import { pixelsToPoints, pointsToPixels, px, pt } from "@pdflapas/model";
import type { FontMetricsLookup, FontWinMetrics } from "../packages/pptxgenjs/src/defaults";

describe("text normalization", () => {
    test("accepts numbers and preserves empty hard-line paragraphs", () => {
        expect(normalizeText(42).paragraphs[0]?.runs[0]?.text).toBe("42");

        const text = normalizeText("first\n\nthird");

        expect(text.paragraphs).toHaveLength(3);
        expect(text.paragraphs.map(paragraph => paragraph.runs[0]?.text)).toEqual(["first", "", "third"]);
    });

    // LibreOffice's PPTX line box is font-independent: 1.2em per line, baseline 0.2em above the line
    // bottom, measured for Arial, Carlito and Liberation Serif at 10/18/40pt (defaults.ts).
    test("places lines and baselines on LibreOffice's font-independent line box", () => {
        const box = (options: Parameters<typeof normalizeText>[1], input: Parameters<typeof normalizeText>[0] = "Text") => normalizeText(input, options).paragraphs[0]!.lineBox;
        const close = (actual: { height: number; baseline: number }, height: number, baseline: number) => {
            expect(actual.height).toBeCloseTo(height);
            expect(actual.baseline).toBeCloseTo(baseline);
        };

        // 18pt default = 24px: 28.8px line, baseline 1.0em below its top.
        close(box({}), 28.8, 24);
        // lineSpacingMultiple scales the 1.2em line; the extra height goes above the baseline.
        close(box({ lineSpacingMultiple: 1.5 }), 1.8 * 24, 1.8 * 24 - 4.8);
        close(box({ fontSize: 30, lineSpacingMultiple: 1.5 }), 72, 64);
        // The box without its paragraph: the runs and the spacing, a multiple of the largest font size.
        close(paragraphLineBox({ runs: normalizeText("Text", { fontSize: 30 }).paragraphs[0]!.runs, spacing: { em: 1.8 } }), 72, 64);
        close(box({ fontSize: 30, lineSpacingMultiple: 0.8 }), 38.4, 30.4);
        // lineSpacing is the exact line height (36pt = 48px); the baseline stays 0.2em above its bottom.
        close(box({ fontSize: 30, lineSpacing: 36 }), 48, 40);
        // Mixed sizes: the largest run sets the line box.
        close(box({ fontSize: 12 }, [{ text: "small" }, { text: "LARGE", options: { fontSize: 24 } }]), 38.4, 32);
    });

    // #278: lineSpacing and lineSpacingMultiple once shared one number, read as a multiple below 10 and px above, so
    // small exact spacings and large multiples swapped units. The oracle is the <a:lnSpc> PptxGenJS 4.0.1 writes:
    // <a:spcPts> in hundredths of a point, or <a:spcPct> in thousandths of a percent of the single line (1.2em).
    test("keeps lineSpacing in points and lineSpacingMultiple a multiple, whatever their size", async () => {
        const written = async (options: PptxGenJS.TextPropsOptions): Promise<string> => {
            const pptx = new PptxGenJSRuntime();

            pptx.addSlide().addText("Text", { x: 1, y: 1, w: 4, h: 2, ...options });
            // `as`: write() returns a Buffer for the nodebuffer output type.
            const zip = await JSZip.loadAsync((await pptx.write({ outputType: "nodebuffer" })) as Buffer);

            return (await zip.file("ppt/slides/slide1.xml")?.async("string"))?.match(/<a:lnSpc>(.*?)<\/a:lnSpc>/)?.[1] ?? "";
        };
        // The line height in points, as LibreOffice and PowerPoint (which rounds spcPts to whole points) read it.
        const single = 18 * PPTX_DEFAULTS.text.singleLineEm;
        const cases: ReadonlyArray<[PptxGenJS.TextPropsOptions, string, { libreoffice: number; powerpoint: number }]> = [
            [{ lineSpacing: 6 }, '<a:spcPts val="600"/>', { libreoffice: 6, powerpoint: 6 }],
            [{ lineSpacing: 0.9 }, '<a:spcPts val="90"/>', { libreoffice: 0.9, powerpoint: 1 }],
            [{ lineSpacing: 36 }, '<a:spcPts val="3600"/>', { libreoffice: 36, powerpoint: 36 }],
            [{ lineSpacingMultiple: 9 }, '<a:spcPct val="900000"/>', { libreoffice: 9 * single, powerpoint: 9 * single }],
            [{ lineSpacingMultiple: 8.34 }, '<a:spcPct val="834000"/>', { libreoffice: 8.34 * single, powerpoint: 8.34 * single }],
            [{ lineSpacingMultiple: 1.5 }, '<a:spcPct val="150000"/>', { libreoffice: 1.5 * single, powerpoint: 1.5 * single }],
        ];

        for (const [options, xml, heights] of cases) {
            expect({ options, xml: await written({ fontSize: 18, ...options }) }).toEqual({ options, xml });
            for (const target of ["libreoffice", "powerpoint"] as const) {
                const lineBox = normalizeText("Text", { fontSize: 18, ...options }, target).paragraphs[0]?.lineBox;

                expect({ options, target, height: lineBox?.height }).toEqual({ options, target, height: expect.closeTo(pointsToPixels(pt(heights[target])), 9) });
                // Explicit spacing puts the baseline 0.2em above the line bottom (or the target's spacedLineBaseline).
                expect(lineBox?.markBaseline).toBeUndefined();
            }
        }

        // A 0 writes no <a:lnSpc>: single spacing.
        expect(await written({ fontSize: 18, lineSpacing: 0, lineSpacingMultiple: 0 })).toBe("");
        expect(normalizeText("Text", { fontSize: 18, lineSpacing: 0, lineSpacingMultiple: 0 }).paragraphs[0]?.lineBox).toEqual(normalizeText("Text", { fontSize: 18 }).paragraphs[0]!.lineBox);
    });

    // A run ending with line feeds keeps them inside its <a:t>; measured against PowerPoint's PDF export of synthetic decks
    // (and LibreOffice), the empty text after the last one adds nothing to the next run's paragraph: its lines keep the
    // next run's pitch. Alone (end of text, or before an align change) it stays an empty paragraph in the run's font.
    test("drops the empty text after a run's last line feed from a paragraph that has other runs", () => {
        const runs: Parameters<typeof normalizeText>[0] = [
            { text: "Head line.\n\n", options: { bold: true, fontSize: 16 } },
            { text: "Body text that wraps.\n\n", options: { fontSize: 8 } },
            { text: "More body.\n", options: { fontSize: 8 } },
        ];

        for (const target of ["libreoffice", "powerpoint"] as const) {
            const { paragraphs } = normalizeText(runs, { align: "justify", fontFace: "Arial" }, target);

            expect(paragraphs.map(paragraph => paragraph.runs.map((run): (string | number | boolean)[] => [run.text, run.fontSize, run.bold]))).toEqual([
                [["Head line.", 64 / 3, true]],
                [["", 64 / 3, true]],
                [["Body text that wraps.", 32 / 3, false]],
                [["", 32 / 3, false]],
                [["More body.", 32 / 3, false]],
                [["", 32 / 3, false]],
            ]);
            // 1.2 x 8pt lines on every body paragraph, 1.2 x 16pt on the head and its empty paragraph.
            expect(paragraphs.map((paragraph): number => paragraph.lineBox.height)).toEqual([25.6, 25.6, 12.8, 12.8, 12.8, 12.8].map(height => expect.closeTo(height) as unknown as number));
        }

        // A lone tail before an align change keeps the run's font and its line box.
        const lone = normalizeText(
            [
                { text: "Left head.\n", options: { align: "left", fontSize: 16 } },
                { text: "Right body.", options: { align: "right", fontSize: 8 } },
            ],
            { fontFace: "Arial" },
        ).paragraphs;

        expect(lone.map(paragraph => [paragraph.runs.map(run => [run.text, run.fontSize]), paragraph.align, paragraph.lineBox.height])).toEqual([
            [[["Left head.", 64 / 3]], "left", expect.closeTo(25.6)],
            [[["", 64 / 3]], "left", expect.closeTo(25.6)],
            [[["Right body.", 32 / 3]], "right", expect.closeTo(12.8)],
        ]);
    });

    // PptxGenJS writes baseline="30000"/"-40000"; LibreOffice draws such runs at 58% of their size.
    test("resolves super- and subscript into LibreOffice's escapement size and shift", () => {
        const [sup, sub, custom] = normalizeText([
            { text: "sup", options: { superscript: true, fontSize: 30 } },
            { text: "sub", options: { subscript: true, fontSize: 30 } },
            { text: "custom", options: { subscript: true, baseline: 20, fontSize: 30 } },
        ]).paragraphs[0]!.runs;

        expect(sup!.fontSize).toBeCloseTo(40 * 0.58);
        expect(sup!.baselineOffset).toBeCloseTo(12);
        expect(sub!.fontSize).toBeCloseTo(40 * 0.58);
        expect(sub!.baselineOffset).toBeCloseTo(-16);
        // A custom baseline wins: baseline="1000", 1% of 40px, at the escapement size.
        expect(custom!.fontSize).toBeCloseTo(40 * 0.58);
        expect(custom!.baselineOffset).toBeCloseTo(0.4);
    });

    // #279: PptxGenJS 4.0.1 writes a custom baseline as baseline="Math.round(baseline * 50)", thousandths of a percent of
    // the run's font size. LibreOffice's PDF export (26.2, the visual image) of "HH" runs at 20pt and 40pt moves them
    // 30%, -30%, 10% and -50% of the full size for 600, -600, 200 and -1000 (6.01, 6.00, 2.01, 10.01pt at 20pt; 12.01,
    // 12.01, 4.01, 20.00pt at 40pt) and draws them at 58% (11.61pt, 23.2pt), as superscript (6.00, 12.00pt).
    test("moves a custom baseline by a percent of the run's font size, as PptxGenJS writes it", async () => {
        // The slide XML PptxGenJS writes for an "HH" run at `baseline`.
        const slideXml = async (baseline: number): Promise<string> => {
            const pptx = new PptxGenJSRuntime();

            pptx.addSlide().addText([{ text: "HH", options: { baseline } }], { x: 1, y: 1, w: 4, h: 1 });
            // `as`: write() returns a Buffer for the nodebuffer output type.
            const zip = await JSZip.loadAsync((await pptx.write({ outputType: "nodebuffer" })) as Buffer);

            return (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
        };
        const written = /<a:rPr[^>]* baseline="(-?\d+)"/;

        for (const [baseline, xml, fraction] of [
            [600, "30000", 0.3],
            [-600, "-30000", -0.3],
            [200, "10000", 0.1],
            [-1000, "-50000", -0.5],
        ] as const) {
            expect((await slideXml(baseline)).match(written)?.[1]).toBe(xml);
            for (const fontSize of [20, 40]) {
                for (const target of ["libreoffice", "powerpoint"] as const) {
                    const run = normalizeText([{ text: "HH", options: { baseline } }], { fontSize }, target).paragraphs[0]!.runs[0]!;

                    expect({ baseline, fontSize, target, offset: run.baselineOffset }).toEqual({ baseline, fontSize, target, offset: expect.closeTo(fraction * pointsToPixels(pt(fontSize)), 9) });
                    // The same size a superscript has on the target.
                    expect(run.fontSize).toBe(normalizeText([{ text: "HH", options: { superscript: true } }], { fontSize }, target).paragraphs[0]!.runs[0]!.fontSize);
                }
            }
        }

        // baseline="0" moves nothing and keeps the full size.
        expect((await slideXml(0.004)).match(written)?.[1]).toBe("0");
        const zero = normalizeText([{ text: "HH", options: { baseline: 0.004 } }], { fontSize: 20 }).paragraphs[0]!.runs[0]!;

        expect([zero.baselineOffset, zero.fontSize]).toEqual([px(0), pointsToPixels(pt(20))]);
    });

    // PptxGenJS writes <a:tab pos="inch2Emu(position || 1)" algn="alignment || l"/>; its master sets defTabSz 1in.
    test("normalizes tab stops in position order with PptxGenJS's fallbacks and the 1in default spacing", () => {
        const paragraph = normalizeText("a\tb", {
            tabStops: [{ position: 3, alignment: "dec" }, { position: 0 }, { position: 2, alignment: "ctr" }],
        }).paragraphs[0]!;

        expect(paragraph.tabStops).toEqual([
            { position: px(96), alignment: "left" },
            { position: px(192), alignment: "center" },
            { position: px(288), alignment: "decimal" },
        ]);
        expect(paragraph.defaultTabStop).toBe(px(96));
    });

    // #1013: an Object.prototype name is an unknown alignment, not a function in the model.
    test("reads an inherited name as an unknown tab alignment", () => {
        const paragraph = normalizeText("a\tb", { tabStops: [{ position: 1, alignment: "constructor" as never }] }).paragraphs[0]!;

        expect(paragraph.tabStops).toEqual([{ position: px(96), alignment: "left" }]);
    });

    // PptxGenJS 4.0.1 writes [[" ", "Item"], ["Next"]] with a box align and [[" "], ["Item", "Next"]] without.
    test("groups bullet runs as PptxGenJS does with and without align", () => {
        const runs = [
            { text: " ", options: { bullet: { code: "2022" } } },
            { text: "Item", options: { bullet: true, breakLine: true } },
            { text: "Next", options: {} },
        ];
        const texts = (align?: "center") => normalizeText(runs, align ? { align } : {}).paragraphs.map(paragraph => paragraph.runs.map(run => run.text));

        expect(texts("center")).toEqual([[" ", "Item"], ["Next"]]);
        expect(texts()).toEqual([[" "], ["Item", "Next"]]);
    });

    test("groups rich runs using PptxGenJS break and alignment behavior", () => {
        const text = normalizeText(
            [
                { text: "one", options: { bold: true } },
                { text: "two", options: { breakLine: true } },
                { text: "three", options: { align: "right", softBreakBefore: true } },
            ],
            { fontFace: "Arial", color: "112233" },
        );

        expect(text.paragraphs).toHaveLength(2);
        expect(text.paragraphs[0]?.runs).toHaveLength(2);
        expect(text.paragraphs[1]?.align).toBe("right");
        expect(text.paragraphs[1]?.runs[0]?.softBreakBefore).toBe(true);
        expect(text.paragraphs[0]?.runs[0]).toMatchObject({
            bold: true,
            fontFace: "Arial",
            color: "#112233",
        });
    });

    test("keeps the space after of every paragraph but the last, which anchoring leaves out", () => {
        const text = normalizeText([
            { text: "First", options: { paraSpaceAfter: 9, breakLine: true } },
            { text: "Last", options: { paraSpaceAfter: 9 } },
        ]);

        expect(text.paragraphs.map(paragraph => paragraph.spaceAfter)).toEqual([px(12), px(0)]);
    });

    test("normalizes typography, spacing, directions, and the margin-order quirk", () => {
        const text = normalizeText("styled", {
            margin: [1, 2, 3, 4],
            fontSize: 18,
            transparency: 25,
            underline: { style: "dbl", color: "FF0000" },
            strike: "dblStrike",
            superscript: true,
            baseline: 20,
            charSpacing: 1.5,
            lineSpacing: 24,
            paraSpaceBefore: 6,
            paraSpaceAfter: 9,
            vert: "wordArtVert",
            rtlMode: true,
        });

        expect(text.margin).toEqual([pointsToPixels(pt(4)), pointsToPixels(pt(2)), pointsToPixels(pt(3)), pointsToPixels(pt(1))]);
        expect(text.direction).toBe("stacked");
        expect(text.rtl).toBe(true);
        expect(text.paragraphs[0]?.lineBox.height).toBe(px(32));
        // The first paragraph's space before and the last one's space after are left out (PowerPoint, LibreOffice, #975).
        expect(text.paragraphs[0]?.spaceBefore).toBe(px(0));
        expect(text.paragraphs[0]?.spaceAfter).toBe(px(0));
        expect(text.paragraphs[0]?.runs[0]).toMatchObject({
            // baseline 20 (baseline="1000") wins over superscript: 1% of 24px, drawn at LibreOffice's 58%.
            fontSize: 24 * 0.58,
            baselineOffset: 0.24,
            color: "rgba(0, 0, 0, 0.75)",
            verticalAlign: "super",
            characterSpacing: 2,
        });
        expect(text.paragraphs[0]?.runs[0]?.decoration).toMatchObject({
            underline: true,
            underlineStyle: "double",
            strike: true,
            doubleStrike: true,
        });
    });

    test("normalizes custom and numbered bullets", () => {
        const custom = normalizeText("custom", { bullet: { characterCode: "25BA", indent: 18 }, indentLevel: 1 });

        expect(custom.paragraphs[0]?.bullet).toMatchObject({ marker: "►", indent: 48, level: 1 });

        const numbered = normalizeText([
            { text: "first", options: { bullet: { type: "number", numberType: "romanLcParenR", numberStartAt: 3 }, breakLine: true } },
            { text: "second", options: { bullet: { type: "number", numberType: "romanLcParenR", numberStartAt: 3 } } },
        ]);

        // PptxGenJS 4.0.1 ignores the documented numberType field.
        expect(numbered.paragraphs.map(paragraph => paragraph.bullet?.marker)).toEqual(["3.", "4."]);

        const legacyStyle = normalizeText("Roman", {
            bullet: { type: "number", style: "romanLcParenR", numberStartAt: 3 },
        });

        expect(legacyStyle.paragraphs[0]?.bullet?.marker).toBe("iii)");
    });

    // #491: PptxGenJS 4.0.1 writes `numberStartAt || startAt || '1'`, `style || 'arabicPeriod'`, takes `indent` only
    // when truthy and `code` when `characterCode` is falsy, so a falsy value falls through.
    test("lets a falsy bullet option fall through as PptxGenJS's || does", () => {
        const bullet = (config: PptxGenJS.TextPropsOptions["bullet"]) => normalizeText("item", { bullet: config }).paragraphs[0]?.bullet;

        expect(bullet({ type: "number", numberStartAt: 0 })).toMatchObject({ marker: "1.", start: 1 });
        expect(bullet({ type: "number", numberStartAt: 0, startAt: 3 })).toMatchObject({ marker: "3.", start: 3 });
        expect(bullet({ type: "number", startAt: 0 })).toMatchObject({ marker: "1.", start: 1 });
        expect(bullet({ type: "number", style: "" })).toMatchObject({ marker: "1.", numberType: "arabicPeriod" });
        expect(bullet({ characterCode: "", code: "25BA" })).toMatchObject({ marker: "►" });
        expect(bullet({ indent: 0 })?.indent).toBe(pointsToPixels(pt(PPTX_DEFAULTS.bullet.indentPt)));
    });

    // PptxGenJS 4.0.1 writes `<a:buAutoNum>` when `bullet.type.toString().toLowerCase() === 'number'` (#501) and never
    // reads the deprecated `bullet.marginPt` (#498), so the indent keeps its 27pt default (marL="342900").
    test("matches bullet.type case-insensitively and ignores bullet.marginPt, as PptxGenJS does", async () => {
        const cases = [
            { config: { type: "NUMBER" }, kind: "number", ooxml: '<a:buFont typeface="+mj-lt"/><a:buAutoNum' },
            { config: { type: "Number" }, kind: "number", ooxml: '<a:buFont typeface="+mj-lt"/><a:buAutoNum' },
            { config: { marginPt: 10 }, kind: "bullet", ooxml: "<a:buChar" },
        ] as const;

        for (const { config, kind, ooxml } of cases) {
            const pptx = new PptxGenJSRuntime();

            // `as`: the PptxGenJS types allow only lowercase `type`, which the runtime does not require.
            pptx.addSlide().addText("item", { x: 1, y: 1, w: 2, h: 1, bullet: config as PptxGenJS.TextPropsOptions["bullet"] });
            // `as`: write() returns a Buffer for the nodebuffer output type.
            const zip = await JSZip.loadAsync((await pptx.write({ outputType: "nodebuffer" })) as Buffer);
            const xml = (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
            const bullet = normalizeText("item", { bullet: config as PptxGenJS.TextPropsOptions["bullet"] }).paragraphs[0]?.bullet;

            expect(xml).toContain(`<a:pPr marL="342900" indent="-342900"><a:buSzPct val="100000"/>${ooxml}`);
            expect(bullet).toMatchObject({ kind, indent: pointsToPixels(pt(PPTX_DEFAULTS.bullet.indentPt)) });
        }
    });

    // #513: PptxGenJS 4.0.1 tests `bullet.type` first and writes a marker only for "number", so any other truthy type
    // writes no <a:pPr> (characterCode, code and indent are never read); a falsy type falls through as before.
    test("draws no bullet for a truthy bullet.type other than number, as PptxGenJS writes none", async () => {
        const cases = [
            { config: { type: "bullet" }, ooxml: "<a:p><a:r>", marker: "none" },
            { config: { type: "BULLET" }, ooxml: "<a:p><a:r>", marker: "none" },
            { config: { type: 1 }, ooxml: "<a:p><a:r>", marker: "none" },
            { config: { type: "bullet", characterCode: "25BA", indent: 10 }, ooxml: "<a:p><a:r>", marker: "none" },
            { config: { type: "bullet", code: "25BA" }, ooxml: "<a:p><a:r>", marker: "none" },
            { config: { type: false, characterCode: "25BA" }, ooxml: '<a:buChar char="&#x25BA;"/>', marker: "►" },
            { config: { type: 0 }, ooxml: '<a:buChar char="&#x2022;"/>', marker: "•" },
            { config: { type: "" }, ooxml: '<a:buChar char="&#x2022;"/>', marker: "•" },
        ] as const;

        for (const { config, ooxml, marker } of cases) {
            const pptx = new PptxGenJSRuntime();

            // `as`: the PptxGenJS types allow only "bullet" | "number" for `type`, which the runtime does not check.
            pptx.addSlide().addText("item", { x: 1, y: 1, w: 2, h: 1, bullet: config as PptxGenJS.TextPropsOptions["bullet"] });
            // `as`: write() returns a Buffer for the nodebuffer output type.
            const zip = await JSZip.loadAsync((await pptx.write({ outputType: "nodebuffer" })) as Buffer);
            const xml = (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
            const bullet = normalizeText("item", { bullet: config as PptxGenJS.TextPropsOptions["bullet"] }).paragraphs[0]?.bullet;

            expect(xml).toContain(ooxml);
            expect(bullet?.marker ?? "none").toBe(marker);
        }
    });

    // #531: that paragraph is the only one PptxGenJS writes without a marL, so it takes its level's from the master's
    // otherStyle (N x 0.5in), as PowerPoint and LibreOffice draw it; every other one writes its own marL.
    test("indents a paragraph whose dropped bullet writes no marL by its master level", async () => {
        const cases = [
            { options: { bullet: { type: "bullet" } }, ooxml: "<a:p><a:r>", marginLeft: undefined },
            { options: { bullet: { type: "bullet" }, indentLevel: 1 }, ooxml: '<a:pPr lvl="1"></a:pPr>', marginLeft: 48 },
            { options: { bullet: { type: "bullet" }, indentLevel: 2 }, ooxml: '<a:pPr lvl="2"></a:pPr>', marginLeft: 96 },
            { options: { bullet: { type: 1 }, indentLevel: 1 }, ooxml: '<a:pPr lvl="1"></a:pPr>', marginLeft: 48 },
            { options: { bullet: { type: "number" }, indentLevel: 1 }, ooxml: '<a:pPr lvl="1" marL="685800" indent="-342900">', marginLeft: undefined },
            { options: { bullet: true, indentLevel: 1 }, ooxml: '<a:pPr lvl="1" marL="685800" indent="-342900">', marginLeft: undefined },
            { options: { indentLevel: 1 }, ooxml: '<a:pPr lvl="1" indent="0" marL="0">', marginLeft: undefined },
        ] as const;

        for (const { options, ooxml, marginLeft } of cases) {
            const pptx = new PptxGenJSRuntime();
            // `as`: the PptxGenJS types allow only "bullet" | "number" for `type`, which the runtime does not check.
            const textOptions = options as PptxGenJS.TextPropsOptions;

            pptx.addSlide().addText("item", { x: 1, y: 1, w: 2, h: 1, ...textOptions });
            // `as`: write() returns a Buffer for the nodebuffer output type.
            const zip = await JSZip.loadAsync((await pptx.write({ outputType: "nodebuffer" })) as Buffer);
            const xml = (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
            const paragraph = normalizeText("item", textOptions).paragraphs[0];

            expect(xml).toContain(ooxml);
            expect<number | string>(paragraph?.marginLeft ?? "none").toBe(marginLeft ?? "none");
        }

        // A run's own options decide, as they write its paragraph's <a:pPr>; a placeholder keeps no margin (shortcut).
        const runs = normalizeText([{ text: "a", options: { bullet: { type: "bullet" }, indentLevel: 1, breakLine: true } }, { text: "b" }]).paragraphs;
        const placeholder = normalizeText("item", { bullet: { type: "bullet" }, indentLevel: 1 }, undefined, undefined, undefined, undefined, { placeholderSpaceBeforeRatio: 0.2 }).paragraphs[0];

        expect(runs.map(paragraph => paragraph.marginLeft)).toEqual([px(48), undefined]);
        expect(placeholder?.marginLeft).toBeUndefined();
    });

    // PowerPoint starts a new list at its own startAt when <a:buAutoNum>'s type or startAt changes (sequenceIndex).
    describe("restarts the numbering when the scheme changes", () => {
        const item = (text: string, style: "arabicPeriod" | "alphaUcPeriod" | "alphaLcPeriod" | "romanUcPeriod", numberStartAt: number) => ({ text, options: { bullet: { type: "number" as const, style, numberStartAt }, breakLine: true } });
        const markers = (input: ReturnType<typeof item>[], target?: "powerpoint" | "libreoffice") => normalizeText(input, {}, target).paragraphs.map(paragraph => paragraph.bullet?.marker);

        test.each(["powerpoint", "libreoffice"] as const)("an arabic, alpha, arabic startAt 2 list (%s)", target => {
            const input = [item("Lorem ipsum", "arabicPeriod", 1), item("​", "arabicPeriod", 1), ...["a", "b", "c", "d"].map(text => item(`Dolor ${text}`, "alphaUcPeriod", 1)), item("Sit amet", "arabicPeriod", 2)];

            expect(markers(input, target)).toEqual(["1.", "2.", "A.", "B.", "C.", "D.", "2."]);
        });

        test("an alpha to arabic switch", () => {
            expect(markers([item("Lorem", "alphaLcPeriod", 1), item("Ipsum", "alphaLcPeriod", 1), item("Dolor", "arabicPeriod", 1)])).toEqual(["a.", "b.", "1."]);
        });

        test("a startAt change mid-list", () => {
            expect(markers([item("Lorem", "arabicPeriod", 1), item("Ipsum", "arabicPeriod", 1), item("Dolor", "arabicPeriod", 5), item("Sit", "arabicPeriod", 5)])).toEqual(["1.", "2.", "5.", "6."]);
        });

        test("continues a list whose scheme stays the same", () => {
            expect(markers([item("Lorem", "romanUcPeriod", 3), item("Ipsum", "romanUcPeriod", 3), item("Dolor", "romanUcPeriod", 3)])).toEqual(["III.", "IV.", "V."]);
        });
    });

    // Each indent level keeps its own list; a paragraph ends the deeper ones, and a bullet or unnumbered one its own
    // level's too (sequenceIndex). Markers from PowerPoint's PDF export of a synthetic deck, one text box per sequence.
    describe("numbers each indent level on its own", () => {
        type Kind = "num" | "alpha" | "bullet" | "none";
        const paragraph = ([indentLevel, kind]: readonly [number, Kind]): PptxGenJS.TextProps => ({
            text: `Lorem ${indentLevel} ${kind}`,
            options: { breakLine: true, indentLevel, bullet: kind === "num" ? { type: "number" } : kind === "alpha" ? { type: "number", style: "alphaLcParenR" } : kind === "bullet" },
        });
        const CASES: ReadonlyArray<[string, ReadonlyArray<readonly [number, Kind]>, ReadonlyArray<string | undefined>]> = [
            [
                "levels 0 0 1 1 0 1",
                [
                    [0, "num"],
                    [0, "num"],
                    [1, "num"],
                    [1, "num"],
                    [0, "num"],
                    [1, "num"],
                ],
                ["1.", "2.", "1.", "2.", "3.", "1."],
            ],
            [
                "arabic at 0, alpha at 1",
                [
                    [0, "num"],
                    [1, "alpha"],
                    [1, "alpha"],
                    [0, "num"],
                    [1, "alpha"],
                ],
                ["1.", "a)", "b)", "2.", "a)"],
            ],
            [
                "three levels down and back up",
                [
                    [0, "num"],
                    [1, "num"],
                    [2, "num"],
                    [1, "num"],
                    [2, "num"],
                    [0, "num"],
                ],
                ["1.", "1.", "1.", "2.", "1.", "2."],
            ],
            [
                "a bullet at the same level and deeper",
                [
                    [0, "num"],
                    [0, "bullet"],
                    [0, "num"],
                    [1, "bullet"],
                    [0, "num"],
                ],
                ["1.", PPTX_DEFAULTS.bullet.character, "1.", PPTX_DEFAULTS.bullet.character, "2."],
            ],
            [
                "an unnumbered paragraph at the same level and deeper",
                [
                    [0, "num"],
                    [0, "none"],
                    [0, "num"],
                    [1, "none"],
                    [0, "num"],
                ],
                ["1.", undefined, "1.", undefined, "2."],
            ],
            [
                "a list that starts deeper",
                [
                    [1, "num"],
                    [1, "num"],
                    [0, "num"],
                    [1, "num"],
                ],
                ["1.", "2.", "1.", "1."],
            ],
        ];

        test.each(CASES)("%s", (_name, sequence, expected) => {
            expect(normalizeText(sequence.map(paragraph), {}, "powerpoint").paragraphs.map(({ bullet }) => bullet?.marker)).toEqual([...expected]);
        });
    });

    // #344: the per-level rule holds for every number type and for startAt on a level a shallower paragraph ended,
    // which starts again at its startAt. Each step is [level, `bullet.style` (PptxGenJS 4.0.1 reads no `numberType`)
    // or a bullet or no marker, numberStartAt]. Markers from PowerPoint's PDF export of a synthetic deck, one text box
    // per sequence, all 12 as predicted.
    describe("numbers each level on its own whatever its number type and startAt", () => {
        type Step = readonly [level: number, style: string, startAt?: number];
        const paragraph = ([indentLevel, style, numberStartAt]: Step): PptxGenJS.TextProps => ({
            text: `Lorem ${indentLevel} ${style}`,
            options: { breakLine: true, indentLevel, bullet: style === "bullet" ? true : style === "none" ? false : { type: "number", style, ...(numberStartAt === undefined ? {} : { numberStartAt }) } },
        });
        const B = PPTX_DEFAULTS.bullet.character;
        const CASES: ReadonlyArray<[string, readonly Step[], ReadonlyArray<string | undefined>]> = [
            [
                "romanUcPeriod at 0, alphaUcParenBoth at 1",
                [
                    [0, "romanUcPeriod"],
                    [0, "romanUcPeriod"],
                    [1, "alphaUcParenBoth"],
                    [1, "alphaUcParenBoth"],
                    [0, "romanUcPeriod"],
                    [1, "alphaUcParenBoth"],
                ],
                ["I.", "II.", "(A)", "(B)", "III.", "(A)"],
            ],
            [
                "three types on three levels",
                [
                    [0, "arabicParenR"],
                    [1, "romanLcPeriod"],
                    [2, "alphaLcPeriod"],
                    [1, "romanLcPeriod"],
                    [2, "alphaLcPeriod"],
                    [0, "arabicParenR"],
                ],
                ["1)", "i.", "a.", "ii.", "a.", "2)"],
            ],
            [
                "startAt 5 at level 1, ended by level 0",
                [
                    [0, "arabicPeriod"],
                    [1, "arabicPeriod", 5],
                    [1, "arabicPeriod", 5],
                    [0, "arabicPeriod"],
                    [1, "arabicPeriod", 5],
                    [1, "arabicPeriod", 5],
                ],
                ["1.", "5.", "6.", "2.", "5.", "6."],
            ],
            [
                "startAt 3, then none, then 3 at level 1",
                [
                    [0, "romanUcPeriod"],
                    [1, "alphaLcParenR", 3],
                    [0, "romanUcPeriod"],
                    [1, "alphaLcParenR"],
                    [1, "alphaLcParenR", 3],
                ],
                ["I.", "c)", "II.", "a)", "c)"],
            ],
            [
                "startAt 4 at level 0 across a deeper paragraph, then 7",
                [
                    [0, "arabicPeriod", 4],
                    [1, "romanLcParenBoth"],
                    [0, "arabicPeriod", 4],
                    [0, "arabicPeriod", 7],
                    [0, "arabicPeriod", 7],
                ],
                ["4.", "(i)", "5.", "7.", "8."],
            ],
            [
                "a type change at level 1",
                [
                    [0, "arabicPeriod"],
                    [1, "alphaLcParenR"],
                    [1, "romanLcPeriod"],
                    [1, "romanLcPeriod"],
                    [0, "arabicPeriod"],
                    [1, "romanLcPeriod"],
                ],
                ["1.", "a)", "i.", "ii.", "2.", "i."],
            ],
            [
                "a skipped level",
                [
                    [0, "alphaUcPeriod"],
                    [2, "arabicPlain"],
                    [1, "romanUcParenR"],
                    [2, "arabicPlain"],
                    [2, "arabicPlain"],
                    [0, "alphaUcPeriod"],
                ],
                ["A.", "1", "I)", "1", "2", "B."],
            ],
            [
                "a type change at level 0 after a deeper list",
                [
                    [0, "arabicPeriod"],
                    [1, "arabicPeriod"],
                    [0, "alphaUcPeriod"],
                    [1, "arabicPeriod"],
                    [0, "arabicPeriod"],
                ],
                ["1.", "1.", "A.", "1.", "1."],
            ],
            [
                "a bullet and an unnumbered paragraph inside a level-1 list",
                [
                    [0, "romanUcParenR"],
                    [1, "arabicParenBoth"],
                    [1, "bullet"],
                    [1, "arabicParenBoth"],
                    [1, "none"],
                    [1, "arabicParenBoth"],
                    [0, "romanUcParenR"],
                ],
                ["I)", "(1)", B, "(1)", undefined, "(1)", "II)"],
            ],
            [
                "startAt 2 then 9 on a reopened level 1",
                [
                    [0, "alphaUcParenR"],
                    [1, "romanLcParenR", 2],
                    [1, "romanLcParenR", 2],
                    [0, "alphaUcParenR"],
                    [1, "romanLcParenR", 9],
                    [1, "romanLcParenR", 9],
                ],
                ["A)", "ii)", "iii)", "B)", "ix)", "x)"],
            ],
            [
                "romanUcParenBoth, alphaLcParenBoth and romanUcParenR",
                [
                    [0, "romanUcParenBoth"],
                    [1, "alphaLcParenBoth"],
                    [1, "alphaLcParenBoth"],
                    [0, "romanUcParenBoth"],
                    [1, "romanUcParenR"],
                    [1, "romanUcParenR"],
                    [0, "romanUcParenBoth"],
                ],
                ["(I)", "(a)", "(b)", "(II)", "I)", "II)", "(III)"],
            ],
            [
                "a deeper list with startAt first",
                [
                    [1, "alphaUcPeriod", 4],
                    [1, "alphaUcPeriod", 4],
                    [0, "romanLcPeriod", 3],
                    [1, "alphaUcPeriod", 4],
                    [0, "romanLcPeriod", 3],
                ],
                ["D.", "E.", "iii.", "D.", "iv."],
            ],
        ];

        test.each(CASES)("%s", (_name, sequence, expected) => {
            expect(normalizeText(sequence.map(paragraph), {}, "powerpoint").paragraphs.map(({ bullet }) => bullet?.marker)).toEqual([...expected]);
        });
    });
});

describe("text DOM rendering", () => {
    test("renders semantic rich runs, bullets, soft breaks, and links", () => {
        const presentation = new PdfLapas();
        const slide = presentation.addSlide();

        slide.addText(
            [
                { text: "Lead", options: { bold: true, highlight: "FFFF00" } },
                { text: "link", options: { softBreakBefore: true, hyperlink: { url: "https://example.com", tooltip: "Example" } } },
            ],
            { x: 1, y: 1, w: 4, h: 1, bullet: { characterCode: "25CF" } },
        );

        const box = renderedPage(presentation).querySelector<HTMLElement>(".slide-text");
        const paragraph = box?.querySelector<HTMLElement>(".text-paragraph");
        const runs = box?.querySelectorAll<HTMLElement>(".text-run");
        const link = box?.querySelector<HTMLAnchorElement>("a.text-run");

        expect(paragraph?.dataset.bulletType).toBe("bullet");
        // 18pt (24px) default: a 28.8px line box with its baseline at 24px. The strut and the shift that
        // draw it are not in the markup (stylesheet and Puppeteer print step).
        expect(parseFloat(paragraph?.style.lineHeight ?? "")).toBeCloseTo(28.8);
        expect(Number(paragraph?.dataset.lineBaseline)).toBeCloseTo(24);
        expect(paragraph?.style.getPropertyValue("tab-size")).toBe("96px");
        expect([paragraph?.style.fontSize, paragraph?.style.top, runs?.[0]?.style.lineHeight]).toEqual(["", "", ""]);
        expect(paragraph?.querySelector<HTMLElement>(".text-bullet")?.style.lineHeight).toBe("");
        expect(paragraph?.querySelector(".text-bullet")?.textContent).toContain("●");
        expect(paragraph?.querySelectorAll("br")).toHaveLength(1);
        expect(runs?.[0]?.style.fontWeight).toBe("bold");
        // The face and its fallback faces: the Puppeteer print step appends Chromium's fallback list.
        expect(runs?.[0]?.style.fontFamily).toBe('"Calibri", "DejaVu Sans", "Noto Sans CJK SC"');
        expect(runs?.[0]?.style.backgroundColor).toBe("rgb(255, 255, 0)");
        expect(link?.href).toBe("https://example.com/");
        expect(link?.title).toBe("Example");
    });

    // #819: measured against PowerPoint's PDF export of synthetic decks, PowerPoint's highlight over Latin text is a band
    // 1.222 em tall from 0.957 em above the baseline, whatever the face's line box; LibreOffice's fills the line box.
    test("writes the PowerPoint target's highlight band on the run, beside its background", () => {
        const run = (presentation: PdfLapas, options: PptxGenJS.TextPropsOptions) => {
            presentation.addSlide().addText([{ text: "Lorem", options }], { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial", fontSize: 24 });

            return renderedPage(presentation).querySelector<HTMLElement>(".text-run");
        };
        const powerPoint = run(new PdfLapasPowerPoint(), { highlight: "FFFF00" });

        expect([powerPoint?.dataset.highlightBand, powerPoint?.style.backgroundColor]).toEqual(["-0.957em 1.222em", "rgb(255, 255, 0)"]);
        expect(run(new PdfLapasPowerPoint(), {})?.dataset.highlightBand).toBeUndefined();
        expect(run(new PdfLapas(), { highlight: "FFFF00" })?.dataset.highlightBand).toBeUndefined();
    });

    test("writes one paragraph element per paragraph PptxGenJS groups (genXmlTextBody STEP 4/5)", () => {
        const presentation = new PdfLapas();
        const slide = presentation.addSlide();

        slide.addText([{ text: "Intro", options: { breakLine: true } }, { text: "\nTITLE", options: { bold: true, breakLine: false } }, { text: "Description", options: { breakLine: true } }, { text: "Tail" }], {
            x: 1,
            y: 1,
            w: 4,
            h: 2,
            fontFace: "Arial",
            fontSize: 12,
        });
        slide.addTable([[{ text: [{ text: "Heading", options: { bold: true } }, { text: "Body" }] }]], { x: 1, y: 3.5, w: 4, align: "left", fontFace: "Arial", fontSize: 12 });

        const [box, cell] = Array.from(renderedPage(presentation).querySelectorAll<HTMLElement>(".slide-text, td"), element => Array.from(element.querySelectorAll(".text-paragraph"), paragraph => paragraph.textContent?.replace("\u200b", "")));

        expect(box).toEqual(["Intro", "", "TITLE", "Description", "Tail"]);
        expect(cell).toEqual(["Heading", "Body"]);
    });

    test("writes no run for the empty text after a run's last line feed in the next run's paragraph", () => {
        const presentation = new PdfLapas();
        const slide = presentation.addSlide();

        slide.addText(
            [
                { text: "Head line.\n\n", options: { bold: true, fontSize: 16 } },
                { text: "Body text.\n", options: { fontSize: 8 } },
            ],
            { x: 1, y: 1, w: 4, h: 2, align: "justify", fontFace: "Arial" },
        );

        const paragraphs = Array.from(renderedPage(presentation).querySelectorAll<HTMLElement>(".text-paragraph"));
        const body = paragraphs[2];

        expect(body?.querySelectorAll(".text-run")).toHaveLength(1);
        expect(body?.querySelector<HTMLElement>(".text-run")?.style.fontWeight).not.toBe("bold");
        // 8pt: a 12.8px line, not the 16pt head's 25.6px.
        expect(parseFloat(body?.style.lineHeight ?? "")).toBeCloseTo(12.8);
    });

    test("writes the bullet indent, start and number type that the marker only shows as a result", () => {
        const presentation = new PdfLapas();
        const slide = presentation.addSlide();

        slide.addText("Roman", { x: 1, y: 1, w: 4, h: 1, bullet: { type: "number", style: "romanLcParenR", numberStartAt: 3 } });
        slide.addText("custom", { x: 1, y: 2, w: 4, h: 1, bullet: { characterCode: "25BA", indent: 18 }, indentLevel: 1 });

        const [numbered, custom] = Array.from(renderedPage(presentation).querySelectorAll<HTMLElement>(".text-paragraph"), paragraph => paragraph.dataset);

        expect(numbered).toMatchObject({ bulletType: "number", bulletStart: "3", bulletNumberType: "romanLcParenR" });
        // 18pt indent per level at level 1: 48px in the model, 24px marker width.
        expect(custom).toMatchObject({ bulletType: "bullet", bulletIndent: "48", bulletLevel: "1", bulletStart: "1", bulletNumberType: "arabicPeriod" });
    });

    test("hangs a bullet paragraph's wrapped lines under its first line's text, as PptxGenJS's marL and indent", () => {
        const presentation = new PdfLapas();
        const slide = presentation.addSlide();

        slide.addText("Level zero", { x: 1, y: 1, w: 4, h: 1, bullet: true });
        slide.addText("Level one", { x: 1, y: 2, w: 4, h: 1, bullet: { type: "number" }, indentLevel: 1 });

        const page = renderedPage(presentation);
        const [zero, one] = Array.from(page.querySelectorAll<HTMLElement>(".text-paragraph"), paragraph => paragraph.style);

        // 27pt (36px) per level: marL 36px / 72px, indent -36px at both levels.
        expect([zero?.paddingLeft, zero?.textIndent]).toEqual(["36px", "-36px"]);
        expect([one?.paddingLeft, one?.textIndent]).toEqual(["72px", "-36px"]);
        expect(page.querySelector<HTMLElement>(".text-bullet")?.style.width).toBe("36px");
        expect(presentationCSS(PAGE_SIZES.SCREEN_16X9.landscape)).toMatch(/\.text-bullet \{\s*text-indent: 0;/);
    });

    test("writes the run and line-box values CSS cannot state exactly as data attributes", () => {
        const presentation = new PdfLapas();

        presentation.addSlide().addText(
            [
                { text: "glow", options: { glow: { size: 4, opacity: 0.5, color: "FF0000" }, breakLine: true } },
                { text: "", options: { breakLine: true } },
                { text: "a", options: { strike: "dblStrike", underline: { style: "wavy" } } },
                { text: "b", options: { superscript: true, softBreakBefore: true, shadow: { type: "outer", color: "000000" } } },
            ],
            { x: 1, y: 1, w: 4, h: 2 },
        );

        const paragraphs = renderedPage(presentation).querySelectorAll<HTMLElement>(".text-paragraph");
        const run = (paragraph: number, index = 0) => paragraphs[paragraph]?.querySelectorAll<HTMLElement>(".text-run")[index]?.dataset;

        // 18pt default: the baseline sits 0.2em above the bottom of a 1.2em line box, 24px from its top.
        expect(Number(paragraphs[0]?.dataset.lineBaseline)).toBeCloseTo(24);
        expect(run(0)?.textShadow).toBe("glow");
        expect(run(1)?.empty).toBe("");
        expect(run(0)?.empty).toBeUndefined();
        expect(run(2)).toMatchObject({ doubleStrike: "", underlineStyle: "wavy" });
        expect(run(2, 1)).toMatchObject({ verticalAlign: "super", softBreakBefore: "" });
        // PptxGenJS writes no run shadow (see below), so the run has no text-shadow entry to name.
        expect(run(2, 1)?.textShadow).toBeUndefined();
        expect(run(2)?.verticalAlign).toBeUndefined();
    });

    test("states each underline's band and pieces, drawn over descenders, on both targets, and which strike stops at a wrap (#378, #396, #489, #948)", () => {
        const decorations = (target: "powerpoint" | "libreoffice") => {
            const presentation = new PdfLapas(undefined, { target });

            presentation.addSlide().addText(
                [
                    { text: "gjpqy ", options: { fontFace: "Arial", underline: { style: "sng", color: "FF0000" } } },
                    { text: "plain ", options: { fontFace: "Arial", strike: "sngStrike" } },
                    { text: "heavy", options: { fontFace: "Arial", underline: { style: "heavy" } } },
                ],
                { x: 1, y: 1, w: 4, h: 1 },
            );
            const runs = [...renderedPage(presentation).querySelectorAll<HTMLElement>(".text-run")];

            return runs.map(run => ({
                skipInk: run.style.getPropertyValue("text-decoration-skip-ink"),
                underline: run.dataset.underline,
                lineBand: run.dataset.underlineLineBand,
                strike: run.dataset.strike,
                strikeTrim: run.dataset.strikeTrim,
            }));
        };

        // The PowerPoint target's measured shapes around the post band, one band per line, rounded to its 1/600 in grid
        // (#794); the LibreOffice target's around the band from the descent, one per run.
        expect(decorations("powerpoint")).toEqual([
            { skipInk: "none", underline: "line(0 1)", lineBand: "0.16px", strike: undefined, strikeTrim: undefined },
            // Its strike leaves out the spaces hanging at a wrap (#948).
            { skipInk: "", underline: undefined, lineBand: undefined, strike: "line(0 1)", strikeTrim: "" },
            // 1.5T, which the renderers round up to the 1/600 in grid at the line's band (#794).
            { skipInk: "none", underline: "line(-1 1.5)", lineBand: "0.16px", strike: undefined, strikeTrim: undefined },
        ]);
        expect(decorations("libreoffice")).toEqual([
            { skipInk: "none", underline: "line(0 1)", lineBand: undefined, strike: undefined, strikeTrim: undefined },
            { skipInk: "", underline: undefined, lineBand: undefined, strike: "line(0 1)", strikeTrim: undefined },
            { skipInk: "none", underline: "line(-0.5 2)", lineBand: undefined, strike: undefined, strikeTrim: undefined },
        ]);
    });

    test("states the LibreOffice target's bands from the face's descent, in em (#489)", () => {
        const presentation = new PdfLapas(undefined, { target: "libreoffice" });

        presentation.addSlide().addText([{ text: "Lorem", options: { fontFace: "Arial", fontSize: 48, underline: { style: "sng" }, strike: "sngStrike" } }], { x: 1, y: 1, w: 6, h: 1 });
        const run = renderedPage(presentation).querySelector<HTMLElement>(".text-run");
        // Arial's winDescent is 434 / 2048: the underline d/4 tall centred d/2 below the baseline, the strike d/4 tall
        // centred (1 - d)/3 above it (LibreOffice 26.2, target/libreoffice.ts).
        const descent = 434 / 2048;
        const thickness = Number((descent / 4).toFixed(6));

        expect(run?.style.getPropertyValue("text-decoration-thickness")).toBe(`${thickness}em`);
        expect(run?.style.getPropertyValue("text-underline-offset")).toBe(`${Number((descent / 2 - descent / 8).toFixed(6))}em`);
        expect(run?.dataset.strikeBand).toBe(`${Number((-(1 - descent) / 3 - descent / 8).toFixed(6))}em ${thickness}em`);
    });

    test("writes every OOXML underline type and the double strike as pieces, with the target's geometry (#397, #569)", () => {
        const pieces = (target: "powerpoint" | "libreoffice") => {
            const presentation = new PdfLapas(undefined, { target });
            // `as`: PptxGenJS 4.0.1's types leave out words, which its runtime writes as u="words".
            const styles = ["dotted", "dashHeavy", "dashLongHeavy", "dotDotDash", "wavy", "wavyHeavy", "wavyDbl", "words" as "sng"] as const;

            presentation
                .addSlide()
                .addText([...styles.map(style => ({ text: `${style} `, options: { fontFace: "Arial", underline: { style } } })), { text: "dblStrike", options: { fontFace: "Arial", strike: "dblStrike" as const } }], { x: 1, y: 1, w: 8, h: 1 });

            return [...renderedPage(presentation).querySelectorAll<HTMLElement>(".text-run")].map(run => run.dataset.underline ?? run.dataset.strike);
        };

        expect(pieces("libreoffice")).toEqual([
            "line(0 1 1 1)",
            "line(-0.5 2 8 4)",
            // LibreOffice 26.2 draws dashLongHeavy light.
            "line(0 1 8 2)",
            "line(0 1 4 2 1 2 1 2)",
            "wave(0.5 2 4 0.037795px)",
            "wave(0.5 2 4 0.113386px)",
            "wave(0.833333 1.333333 2.666667 0.037795px) wave(1.5 1.333333 2.666667 0.037795px)",
            // LibreOffice draws no underline for `words`.
            undefined,
            "line(-0.46 0.64) line(1.46 0.64)",
        ]);
        // As PowerPoint's PDF export draws them (target/powerpoint.ts): one dash pattern in T for the light and the heavy
        // line, `wavyHeavy`'s zigzag line T/2 of the band it is drawn around, `words` unbroken under the spaces, the
        // double strike two lines of the strike's thickness around its band; each heavy line 1.5T, which the renderers round
        // up to the grid at the line's band (18pt Arial: 2.04pt of T 1.32).
        expect(pieces("powerpoint")).toEqual(["line(0 1 1 1)", "line(-1 1.5 3 2)", "line(-1 1.5 7 4)", "line(0 1 3 2 1 2 1 2)", "zigzag(-0.5 2 0.16px)", "zigzag(-0.5 2 0.5)", "zigzag(-1 1 0.16px) zigzag(0 1 0.16px)", "line(0 1)", "line(-1 1) line(1 1)"]);
    });

    test("rounds the PowerPoint target's bands to its 1/600 in grid, each double piece up (#794)", () => {
        // Arial's post band (150 of 2048 thick), as PowerPoint's PDF export of a synthetic deck draws it at each size:
        // T rounded to the nearest 0.12pt, a double's pieces T/2 rounded up and its gap the rest of 2T.
        const band = { position: -217 / 2048, thickness: 150 / 2048 };
        const { gridPerInch, underlines } = RENDERING_TARGETS.powerpoint.decoration;
        const drawn = (sizePt: number, style: "sng" | "dbl") => {
            const shape = gridDecoration(band, underlines[style]?.pieces ?? [], sizePt, gridPerInch);
            const thicknessPt = shape.band.thickness * sizePt;

            return shape.pieces.map(piece => (piece.kind === "line" ? [Number((piece.top * thicknessPt).toFixed(4)), Number((piece.height * thicknessPt).toFixed(4))] : []));
        };

        expect([10, 14, 24, 32, 60].map(size => drawn(size, "sng")[0]?.[1])).toEqual([0.72, 1.08, 1.8, 2.4, 4.44]);
        // [top, height] from the band's top: the first piece from -T, the second ending at T.
        expect(drawn(14, "dbl")).toEqual([
            [-1.08, 0.6],
            [0.48, 0.6],
        ]);
        expect(drawn(24, "dbl")).toEqual([
            [-1.8, 0.96],
            [0.84, 0.96],
        ]);
        expect(drawn(44, "dbl")).toEqual([
            [-3.24, 1.68],
            [1.56, 1.68],
        ]);
        expect(drawn(60, "dbl")).toEqual([
            [-4.44, 2.28],
            [2.16, 2.28],
        ]);
        // The LibreOffice target keeps the band and the pieces.
        expect(gridDecoration(band, underlines.dbl?.pieces ?? [], 24, RENDERING_TARGETS.libreoffice.decoration.gridPerInch)).toEqual({ band, pieces: underlines.dbl?.pieces ?? [] });
    });

    test("draws a double underline under East Asian text 1.5T from the band's top, each piece T/2 rounded down (#794)", () => {
        // As PowerPoint's PDF export of a synthetic deck draws it under Chinese in Arial: [top, height] from the band's
        // top, the second piece T down.
        const band = { position: -217 / 2048, thickness: 150 / 2048 };
        const { gridPerInch, eastAsianDoubleUnderline } = RENDERING_TARGETS.powerpoint.decoration;
        const drawn = (sizePt: number) => {
            const shape = gridDecoration(band, eastAsianDoubleUnderline?.pieces ?? [], sizePt, gridPerInch, "down");
            const thicknessPt = shape.band.thickness * sizePt;

            return shape.pieces.map(piece => (piece.kind === "line" ? [Number((piece.top * thicknessPt).toFixed(4)), Number((piece.height * thicknessPt).toFixed(4))] : []));
        };

        expect(drawn(12)).toEqual([
            [0, 0.36],
            [0.84, 0.36],
        ]);
        expect(drawn(24)).toEqual([
            [0, 0.84],
            [1.8, 0.84],
        ]);
        expect(drawn(32)).toEqual([
            [0, 1.2],
            [2.4, 1.2],
        ]);
        expect(drawn(60)).toEqual([
            [0, 2.16],
            [4.44, 2.16],
        ]);
        expect(RENDERING_TARGETS.libreoffice.decoration.eastAsianDoubleUnderline).toBeUndefined();

        // Every double underline carries `dbl` and the East Asian pieces, which a line takes when its first run starts with
        // East Asian text, spaces before it aside; the renderers pick per line (measured: target/powerpoint.ts).
        const decoration = (text: string) => normalizeText([{ text, options: { underline: { style: "dbl" } } }], { fontFace: "Arial", fontSize: 24 }, "powerpoint").paragraphs[0]!.runs[0]?.decoration;

        for (const text of [" 这是 Lorem", "Lorem 这是"]) {
            expect(decoration(text)?.underlineShape?.pieces).toEqual(RENDERING_TARGETS.powerpoint.decoration.underlines.dbl?.pieces ?? []);
            expect(decoration(text)?.underlineEastAsianPieces).toEqual(eastAsianDoubleUnderline?.pieces ?? []);
        }

        expect(decoration(" 这是 Lorem")?.underlineEastAsianStart).toBe(true);
        expect(decoration("Lorem 这是")?.underlineEastAsianStart).toBeUndefined();
        expect(normalizeText([{ text: "这是", options: { underline: { style: "sng" } } }], { fontFace: "Arial", fontSize: 24 }, "powerpoint").paragraphs[0]!.runs[0]?.decoration.underlineEastAsianPieces).toBeUndefined();
        expect(normalizeText([{ text: "这是", options: { underline: { style: "dbl" } } }], { fontFace: "Arial", fontSize: 24 }, "libreoffice").paragraphs[0]!.runs[0]?.decoration.underlineEastAsianStart).toBeUndefined();
    });

    test("draws wavyHeavy's zigzag line T/2 of the band it is drawn around, the line's shared one (#569, #397)", () => {
        const UNKNOWN = { kind: "unknown" } as const;
        // A face whose post underline is 100 of 1000 units per em thick, and one not known.
        const known: FontMetricsLookup = Object.assign(() => UNKNOWN, {
            glyphAdvances: () => ({ kind: "advances", advances: { unitsPerEm: 1000, advances: new Map([[120, 500]]), underline: { position: -200, thickness: 100 } } }) as const,
        });
        const unknown: FontMetricsLookup = Object.assign(() => UNKNOWN, { glyphAdvances: () => UNKNOWN });
        const line = (fonts: FontMetricsLookup) => normalizeText([{ text: "x", options: { underline: { style: "wavyHeavy" } } }], { fontFace: "Lorem", fontSize: 18 }, "powerpoint", fonts).paragraphs[0]?.runs[0]?.decoration.underlineShape?.pieces[0];

        // In thicknesses, so a renderer takes it from the line's band (12pt and 24pt Arial on one line: 0.72pt, T/2 of
        // their shared 1.44pt, in PowerPoint's PDF export of a synthetic deck), whatever the face.
        expect(line(known)).toEqual({ kind: "zigzag", top: -0.5, height: 2, thickness: 0.5, thicknessUnit: "band" });
        expect(line(unknown)).toEqual({ kind: "zigzag", top: -0.5, height: 2, thickness: 0.5, thicknessUnit: "band" });
    });

    // #985, #942: measured against PowerPoint's PDF export of synthetic decks (target/powerpoint.ts `faceUnderline`).
    test("underlines named East Asian faces and fallback East Asian text in PowerPoint's bands", () => {
        // The faces' win metrics and post bands (font units); coverage stated.
        const faces: Readonly<Record<string, { unitsPerEm: number; winAscent: number; winDescent: number; underline: { position: number; thickness: number }; text: string }>> = {
            Arial: { unitsPerEm: 2048, winAscent: 1854, winDescent: 434, underline: { position: -217, thickness: 150 }, text: "Lorem " },
            "Courier New": { unitsPerEm: 2048, winAscent: 1705, winDescent: 615, underline: { position: -477, thickness: 84 }, text: "Lorem " },
            "Segoe UI": { unitsPerEm: 2048, winAscent: 2210, winDescent: 514, underline: { position: -178, thickness: 119 }, text: "Lorem " },
            "MS Gothic": { unitsPerEm: 256, winAscent: 220, winDescent: 36, underline: { position: -17, thickness: 19 }, text: "あいう" },
            "Malgun Gothic": { unitsPerEm: 2048, winAscent: 2229, winDescent: 495, underline: { position: -400, thickness: 119 }, text: "한글" },
            "Microsoft JhengHei": { unitsPerEm: 2048, winAscent: 2203, winDescent: 521, underline: { position: -178, thickness: 119 }, text: "中文" },
            SimSun: { unitsPerEm: 256, winAscent: 220, winDescent: 36, underline: { position: -22, thickness: 12 }, text: "中文" },
        };
        const fonts: FontMetricsLookup = Object.assign(
            (face: string) => {
                const found = faces[face];

                return found ? ({ kind: "metrics", metrics: { unitsPerEm: found.unitsPerEm, winAscent: found.winAscent, winDescent: found.winDescent, pairKerning: false } } as const) : ({ kind: "unknown" } as const);
            },
            {
                glyphAdvances: (face: string) => {
                    const found = faces[face];

                    return found
                        ? ({ kind: "advances", advances: { unitsPerEm: found.unitsPerEm, advances: new Map([...found.text].map(character => [character.codePointAt(0) ?? 0, found.unitsPerEm])), underline: found.underline } } as const)
                        : ({ kind: "unknown" } as const);
                },
            },
        );
        // Each run's band at 60pt in pt: [top below the baseline, thickness], rounded to 0.01pt.
        const bands = (runs: PptxGenJS.TextProps[], fontFace: string) =>
            normalizeText(runs, { fontFace, fontSize: 60, underline: { style: "sng" } }, "powerpoint", fonts).paragraphs[0]!.runs.map(run => {
                const band = run.decoration.underlineShape?.band;

                return band ? [Number((-band.position * 60).toFixed(2)), Number((band.thickness * 60).toFixed(2))] : [];
            });

        // Named: MS Gothic and Malgun Gothic 3.00pt from 6pt (post: 4.45 from 3.98, 3.49 from 11.72); Microsoft JhengHei
        // its post 3.48pt with its foot at 1.2em x 521/2724 (13.77pt; PowerPoint 10.27 to 13.75); SimSun its post.
        expect(bands([{ text: "あいう", options: { fontFace: "MS Gothic" } }], "Arial")).toEqual([[6, 3]]);
        expect(bands([{ text: "Lorem", options: { fontFace: "MS Gothic" } }], "Arial")).toEqual([[6, 3]]);
        expect(bands([{ text: "한글", options: { fontFace: "Malgun Gothic" } }], "Arial")).toEqual([[6, 3]]);
        expect(bands([{ text: "中文", options: { fontFace: "Microsoft JhengHei" } }], "Arial")).toEqual([[10.28, 3.48]]);
        expect(bands([{ text: "中文", options: { fontFace: "SimSun" } }], "Arial")).toEqual([[5.16, 2.76]]);
        // Fallback: Arial over MS Gothic moves up to MS Gothic's 10.13pt foot (PowerPoint 0.64 to 0.74pt up at 60pt),
        // Courier New over Microsoft JhengHei to its 13.77pt (2.62 to 2.76pt up); Segoe UI's band ends above MS Gothic's foot and
        // stays; the Latin stretch keeps the run's band.
        expect(bands([{ text: "Lorem あいう" }], "Arial")).toEqual([
            [6.36, 4.44],
            [5.68, 4.44],
        ]);
        expect(bands([{ text: "中文" }], "Courier New")).toEqual([[11.25, 2.52]]);
        expect(bands([{ text: "あいう" }], "Segoe UI")).toEqual([[5.21, 3.48]]);
        // A caller's fontMetrics underline still wins over the target's band.
        const own: FontMetricsLookup = Object.assign(() => ({ kind: "metrics", metrics: { unitsPerEm: 256, winAscent: 220, winDescent: 36, underline: { position: -32, thickness: 16 } } }) as const, { glyphAdvances: fonts.glyphAdvances });

        expect(normalizeText([{ text: "あ", options: { fontFace: "MS Gothic", underline: { style: "sng" } } }], { fontFace: "Arial", fontSize: 60 }, "powerpoint", own).paragraphs[0]!.runs[0]?.decoration.underlineShape?.band?.position).toBe(-0.125);
    });

    // #754: measured against PowerPoint's PDF export of synthetic decks, a line's baseline comes from the faces drawn on it.
    test("gives a horizontal paragraph the extents of the faces that draw its characters, on the PowerPoint target", () => {
        // The faces' win metrics (font units); coverage stated, Arial's with the break markers as the real one.
        const faces: Readonly<Record<string, { unitsPerEm: number; winAscent: number; winDescent: number; text: string }>> = {
            Arial: { unitsPerEm: 2048, winAscent: 1854, winDescent: 434, text: "Lorem \u200B\u2060" },
            Calibri: { unitsPerEm: 2048, winAscent: 1950, winDescent: 550, text: "Lorem " },
            "MS Gothic": { unitsPerEm: 256, winAscent: 220, winDescent: 36, text: "是、" },
        };
        const fonts: FontMetricsLookup = Object.assign(
            (face: string) => {
                const found = faces[face];

                return found ? ({ kind: "metrics", metrics: { unitsPerEm: found.unitsPerEm, winAscent: found.winAscent, winDescent: found.winDescent, pairKerning: false } } as const) : ({ kind: "unknown" } as const);
            },
            {
                glyphAdvances: (face: string) => {
                    const found = faces[face];

                    return found ? ({ kind: "advances", advances: { unitsPerEm: found.unitsPerEm, advances: new Map([...found.text].map(character => [character.codePointAt(0) ?? 0, found.unitsPerEm])) } } as const) : ({ kind: "unknown" } as const);
                },
            },
        );
        const paragraph = (text: string, options: PptxGenJS.TextPropsOptions = {}) => normalizeText([{ text }], { fontFace: "Arial", fontSize: 14, ...options }, "powerpoint", fonts).paragraphs[0]!;
        // 14pt: each face reaches 1.2em (22.4px) split by its win ascent and descent.
        const reach = (face: string) => {
            const { winAscent, winDescent } = faces[face]!;

            // To 10⁻⁶ px, as written.
            return { ascent: px(Number(((22.4 * winAscent) / (winAscent + winDescent)).toFixed(6))), descent: px(Number(((22.4 * winDescent) / (winAscent + winDescent)).toFixed(6))) };
        };
        const [arial, gothic, calibri] = [reach("Arial"), reach("MS Gothic"), reach("Calibri")];
        const extents = paragraph("Lorem 是是 Lorem").lineExtents;

        // The fallback characters inside the Arial run are a stretch of their own; the mark is in the theme's Calibri.
        expect(extents?.stretches).toEqual([
            { length: 6, ...arial },
            { length: 2, ...gothic },
            { length: 6, ...arial },
        ]);
        expect(extents?.mark).toEqual(calibri);
        expect(extents?.softBreak).toBeUndefined();
        // Every largest ascent with every largest descent: MS Gothic's ascent and Arial's descent overflow the line and are scaled into it.
        expect(extents?.baselines).toHaveLength(9);
        expect(extents?.baselines.find(entry => entry.ascent === gothic.ascent && entry.descent === arial.descent)?.baseline).toBeCloseTo((gothic.ascent * 22.4) / (gothic.ascent + arial.descent), 5);
        expect(extents?.baselines.find(entry => entry.ascent === arial.ascent && entry.descent === arial.descent)?.baseline).toBe(arial.ascent);
        // A soft break's extent is the theme font's at the size of the run before it.
        expect(normalizeText([{ text: "Lorem" }, { text: "是", options: { softBreakBefore: true } }], { fontFace: "Arial", fontSize: 14 }, "powerpoint", fonts).paragraphs[0]!.lineExtents?.softBreak).toEqual(calibri);
        // None where every character reaches as far, in vertical text, on exactly spaced lines or on LibreOffice.
        expect(paragraph("Lorem Lorem").lineExtents).toBeUndefined();
        expect(paragraph("Lorem 是", { vert: "vert" }).lineExtents).toBeUndefined();
        expect(paragraph("Lorem 是", { lineSpacing: 30 }).lineExtents).toBeUndefined();
        expect(normalizeText("Lorem 是", { fontFace: "Arial", fontSize: 14 }, "libreoffice", fonts).paragraphs[0]!.lineExtents).toBeUndefined();
        // Closer spacing keeps them, each baseline at least the target's share of the line down.
        expect(paragraph("Lorem 是", { lineSpacingMultiple: 0.8 }).lineExtents?.baselines.length).toBeGreaterThan(0);

        // The HTML gives them on the paragraph (docs/HTML_PROFILE.md, Line extents).
        const box = normalizeText("Lorem 是", { fontFace: "Arial", fontSize: 14 }, "powerpoint", fonts);
        const html = renderText(new Map(), box, false).content;
        const written = box.paragraphs[0]!.lineExtents!;

        expect(html).toContain(`data-line-extents="6 ${arial.ascent} ${arial.descent}, 1 ${gothic.ascent} ${gothic.descent}"`);
        expect(html).toContain(`data-mark-extent="${calibri.ascent} ${calibri.descent}"`);
        expect(html).toContain(`data-line-baselines="${written.baselines.map(entry => `${entry.ascent} ${entry.descent} ${entry.baseline}`).join(", ")}"`);
        expect(html).not.toContain("data-break-extent");

        // A break marker around East Asian punctuation is not in PowerPoint's text: it reaches as far as the character
        // before it, and a run starting with one is in the face of its first drawn character.
        const marked = (runs: string[]) =>
            normalizeText(
                runs.map(text => ({ text })),
                { fontFace: "Arial", fontSize: 14 },
                "powerpoint",
                fonts,
            ).paragraphs[0]!.lineExtents?.stretches;

        expect(marked(["Lorem 是、是"])).toEqual([
            { length: 6, ...arial },
            { length: 5, ...gothic },
        ]);
        expect(marked(["Lorem 是", "、是"])).toEqual([
            { length: 6, ...arial },
            { length: 6, ...gothic },
        ]);
    });

    test("rejects an underline style that is not an OOXML one", () => {
        const presentation = new PdfLapas();

        expect(() => {
            presentation.addSlide().addText("Lorem", { x: 1, y: 1, w: 4, h: 1, underline: { style: "squiggly" as "sng" } });
            renderedPage(presentation);
        }).toThrow(/squiggly/);
    });

    test("keeps text transparency off the box and exposes direction and fit", () => {
        const presentation = new PdfLapas();
        const slide = presentation.addSlide();

        slide.addText("Vertical", {
            x: 1,
            y: 1,
            w: 2,
            h: 2,
            transparency: 40,
            vert: "vert270",
            fit: "shrink",
            rectRadius: 0.4,
            shape: "roundRect",
        });

        const box = renderedPage(presentation).querySelector<HTMLElement>(".slide-text");
        const content = box?.querySelector<HTMLElement>(".text-content");
        const run = box?.querySelector<HTMLElement>(".text-run");

        expect(box?.style.opacity).toBe("");
        expect(box?.dataset.textDirection).toBe("vertical270");
        expect(box?.dataset.textFit).toBe("shrink");
        // The shrink rule is on the box, so every renderer applies PPTX_DEFAULTS.text.shrink and none decides its own:
        // LibreOffice's autofit levels, a font and a spacing scale each (#970).
        expect({ scales: box?.dataset.textFitScales, tolerance: box?.dataset.textFitTolerance }).toEqual({
            scales: "1 0.9, 0.925 0.9, 0.85 0.9, 0.85 0.8, 0.775 0.8, 0.7 0.8, 0.625 0.8, 0.55 0.8, 0.475 0.8, 0.4 0.8, 0.325 0.8, 0.25 0.8",
            tolerance: String(PPTX_DEFAULTS.text.shrink.tolerancePx),
        });
        expect(content?.style.writingMode).toBe("sideways-lr");
        expect(run?.style.color).toBe("rgba(0, 0, 0, 0.6)");
    });

    test("keeps a resize box at its stored size on both targets, as PowerPoint and LibreOffice draw <a:spAutoFit/> (#971)", () => {
        const options = { x: 1, y: 1, w: 2.5, h: 0.5, fontSize: 24 } as const;

        for (const target of ["powerpoint", "libreoffice"] as const) {
            expect(normalizeText("Overflowing text", { ...options, fit: "resize" }, target).fit).toBe("none");
            expect(normalizeText("Overflowing text", { ...options, autoFit: true }, target).fit).toBe("none");
            expect(normalizeText("Overflowing text", { ...options, vert: "vert270", fit: "resize" }, target).fit).toBe("none");
        }
    });

    test("leaves a shrink box at full size on the PowerPoint target, which draws the bare normAutofit unscaled (#963)", () => {
        const options = { x: 1, y: 1, w: 2.5, h: 1.5, fontSize: 24 } as const;

        expect(normalizeText("Overflowing text", { ...options, fit: "shrink" }, "powerpoint").fit).toBe("none");
        expect(normalizeText("Overflowing text", { ...options, shrinkText: true }, "powerpoint").fit).toBe("none");

        expect(normalizeText("Overflowing text", { ...options, fit: "shrink" }, "libreoffice").fit).toBe("shrink");
    });

    // #654: PowerPoint and LibreOffice turn a `vert` box's whole text area, East Asian glyphs too, and anchor across its
    // lines. #750: lines wider than the box overflow it from the anchor in both, half each side when centred and past
    // the first line's side at the bottom (PowerPoint's PDF export of synthetic decks, `vert`, `vert270` and `eaVert`
    // boxes 1in wide with 14pt Arial up to 1.3in past them), so the anchor is `unsafe`.
    test("turns vertical text sideways and anchors it across the lines, stacked text upright", () => {
        const presentation = new PdfLapas();
        const slide = presentation.addSlide();

        slide.addText("Down 中文", { x: 1, y: 1, w: 1, h: 3, vert: "vert", valign: "middle" });
        slide.addText("Up", { x: 3, y: 1, w: 1, h: 3, vert: "vert270", valign: "bottom" });
        slide.addText("Stacked", { x: 5, y: 1, w: 1, h: 3, vert: "wordArtVert", valign: "bottom" });
        slide.addText("East 中文", { x: 7, y: 1, w: 1, h: 3, vert: "eaVert", valign: "middle" });
        slide.addText("East 中文", { x: 8, y: 1, w: 1, h: 3, vert: "eaVert", valign: "bottom" });
        slide.addText("Top", { x: 9, y: 1, w: 1, h: 3, vert: "vert", valign: "top" });
        const styles = [...renderedPage(presentation).querySelectorAll<HTMLElement>(".text-content")].map(content => [content.style.writingMode, content.style.textOrientation, content.style.alignContent]);

        expect(styles).toEqual([
            ["sideways-rl", "", "unsafe center"],
            ["sideways-lr", "", "unsafe end"],
            ["vertical-lr", "upright", ""],
            ["vertical-rl", "", "unsafe center"],
            ["vertical-rl", "", "unsafe end"],
            ["sideways-rl", "", "start"],
        ]);
    });

    // #654, #712: PowerPoint stacks `wordArtVert` text in columns, each character in a cell 1.166 times its face's win
    // height with its glyph's baseline the winDescent part above the cell's foot, and widens a paragraph's last column to
    // hold the mark in the theme face (measured against its PDF export of synthetic decks: 23.50pt steps at 18pt Arial,
    // 25.6pt in Calibri, columns 23.5pt apart and 24.55pt into the last one).
    test("stacks wordArtVert text in columns on the PowerPoint target, one character per line on LibreOffice", () => {
        const options = { fontFace: "Arial", fontSize: 18, vert: "wordArtVert", valign: "middle" } as const;
        const powerPoint = normalizeText("Stacked", options, "powerpoint");
        const run = powerPoint.paragraphs[0]?.runs[0];
        // Arial's cell (winAscent + winDescent 2288 of 2048 units, which is also its line height) and Calibri's (2500),
        // in px at 18pt; Arial's room above its glyph is what its cell adds.
        const cell = (1.166 * 2288 * 24) / 2048;
        const calibriCell = (1.166 * 2500 * 24) / 2048;
        const room = cell - (2288 * 24) / 2048;

        expect(powerPoint.direction).toBe("stackedColumns");
        // The column's baseline is where its cells' ascent parts end, from its right: 1854 of Arial's 2288 units. The
        // mark's cell, Calibri's, is centred on the last run's, Arial's (#785), so its baseline lies half their
        // difference further in.
        const arialAscent = (cell * 1854) / 2288;
        const arialDescent = cell - arialAscent;

        expect(powerPoint.paragraphs[0]?.lineBox).toEqual({
            height: expect.closeTo(cell, 6),
            baseline: expect.closeTo(arialAscent, 6),
            markHeight: expect.closeTo(calibriCell, 6),
            markBaseline: expect.closeTo(arialAscent + (calibriCell - cell) / 2, 6),
            cellRoom: expect.closeTo(room, 6),
        });
        expect(run?.characterSpacing).toBeCloseTo(room, 6);
        expect(powerPoint.margin[0]).toBeCloseTo(4.8 + room, 6);
        expect(powerPoint.margin[2]).toBeCloseTo(4.8 - room, 6);
        expect(normalizeText("Stacked", { ...options, lineSpacingMultiple: 1.5, charSpacing: 4 }, "powerpoint").paragraphs[0]).toMatchObject({
            lineBox: { height: expect.closeTo(cell * 1.5, 6), markHeight: expect.closeTo(calibriCell * 1.5, 6) },
            runs: [{ characterSpacing: expect.closeTo(pointsToPixels(pt(4)) + room, 6) }],
        });
        // Exact spacing steps the columns by it and centres the natural column (the mark's cell centred on Arial's, the
        // larger) on it: the baseline lies half the step plus half the difference of Arial's parts from the right (#762).
        expect(normalizeText("Stacked", { ...options, lineSpacing: 30 }, "powerpoint").paragraphs[0]?.lineBox).toEqual({
            height: px(40),
            baseline: expect.closeTo(20 + (arialAscent - arialDescent) / 2, 6),
            columnShift: expect.closeTo((calibriCell - 40) / 2, 6),
            wrapShift: expect.closeTo((cell - calibriCell) / 2, 6),
            cellRoom: expect.closeTo(room, 6),
        });
        // #715: PowerPoint neither shrinks stacked columns nor grows their box to them.
        expect(normalizeText("Stacked", { ...options, fit: "shrink" }, "powerpoint").fit).toBe("none");
        expect(normalizeText("Stacked", { ...options, fit: "resize" }, "powerpoint").fit).toBe("none");
        expect(normalizeText("Stacked", { ...options, autoFit: true }, "powerpoint").fit).toBe("none");
        expect(normalizeText("Stacked", { ...options, fit: "shrink" }, "libreoffice").fit).toBe("shrink");
        expect(normalizeText("Stacked", { ...options, fit: "resize" }, "libreoffice").fit).toBe("none");

        // Calibri's line height (hhea, 2048 units) is shorter than its win height: the letter-spacing makes up the cell,
        // and the top inset the room between the line ascent (1536) and the cell less winDescent (550). The mark is in
        // the run's face, so the last column is as wide as the others.
        const calibri = normalizeText("Stacked", { ...options, fontFace: "Calibri" }, "powerpoint");

        const calibriRoom = calibriCell - (2086 * 24) / 2048;

        expect(calibri.paragraphs[0]?.lineBox).toEqual({ height: expect.closeTo(calibriCell, 6), baseline: expect.closeTo((calibriCell * 1950) / 2500, 6), cellRoom: expect.closeTo(calibriRoom, 6) });
        expect(calibri.paragraphs[0]?.runs[0]?.characterSpacing).toBeCloseTo(calibriCell - 24, 6);
        expect(calibri.margin[0]).toBeCloseTo(4.8 + calibriRoom, 6);
        expect(normalizeText("Stacked", { ...options, vert: "wordArtVertRtl" }, "powerpoint").direction).toBe("stackedColumnsRightToLeft");

        const libreOffice = normalizeText("Stacked", options, "libreoffice");

        expect(libreOffice.direction).toBe("stacked");
        expect(libreOffice.paragraphs[0]?.runs[0]?.characterSpacing).toBe(px(0));
        expect(libreOffice.margin.map(side => Number(side.toFixed(3)))).toEqual([4.8, 9.6, 4.8, 9.6]);

        const presentation = new PdfLapasPowerPoint();

        presentation.addSlide().addText("Stacked", { ...options, x: 1, y: 1, w: 1, h: 3, vert: "wordArtVertRtl" });
        const box = renderedPage(presentation).querySelector<HTMLElement>(".slide-text");
        const content = box?.querySelector<HTMLElement>(".text-content");

        expect(box?.dataset.textDirection).toBe("stackedColumnsRightToLeft");
        expect([content?.style.writingMode, content?.style.textOrientation, content?.style.alignContent]).toEqual(["vertical-rl", "upright", "unsafe center"]);
    });

    // #715: PowerPoint draws a `fit: "resize"` (<a:spAutoFit/>) stacked box at its stored size, its columns wrapping at
    // its height and overflowing it across from the anchor (its PDF export of a synthetic deck: the same glyph positions
    // as without fit, within 0.01pt).
    test("keeps a resize stacked box at its size and lets its columns overflow from the anchor on the PowerPoint target", () => {
        const presentation = new PdfLapasPowerPoint();
        const slide = presentation.addSlide();

        slide.addText("Lorem ipsum dolor", { fontFace: "Arial", fontSize: 18, vert: "wordArtVert", x: 1, y: 1, w: 1, h: 2, fit: "resize", valign: "top" });
        slide.addText("Lorem ipsum dolor", { fontFace: "Arial", fontSize: 18, vert: "wordArtVert", x: 3, y: 1, w: 1, h: 2, fit: "resize", valign: "bottom" });
        const page = renderedPage(presentation);
        const boxes = [...page.querySelectorAll<HTMLElement>(".slide-text")];

        expect(boxes.map(box => [box.dataset.textFit, box.style.height, box.style.minHeight])).toEqual([
            ["none", "192px", ""],
            ["none", "192px", ""],
        ]);
        expect(boxes.map(box => box.querySelector<HTMLElement>(".text-content")?.style.alignContent)).toEqual(["start", "unsafe end"]);
    });

    // #715: PowerPoint steps a stacked bullet's marker down the column from marL + indent, in the first run's cells, and
    // starts the text at marL or right after the marker, whichever is further (measured against its PDF export of a
    // synthetic deck, 18pt Arial: "•" and a level 1 "–" from 0 and 27pt, their text at 27 and 54pt; "1." in two 23.5pt
    // cells, its text at 46.9pt).
    test("indents a stacked bullet along its column and steps its marker in cells", () => {
        const options = { fontFace: "Arial", fontSize: 18, vert: "wordArtVert" } as const;
        const cell = (1.166 * 2288 * 24) / 2048;
        const room = cell - (2288 * 24) / 2048;
        const bullet = (text: string, more: PptxGenJS.TextPropsOptions, target: "powerpoint" | "libreoffice" = "powerpoint") => normalizeText(text, { ...options, ...more }, target).paragraphs[0]?.bullet;

        expect(bullet("Lorem", { bullet: true })).toMatchObject({ indent: 36, level: 0, column: { letterSpacing: expect.closeTo(room, 6), textStart: 36 } });
        expect(bullet("Lorem", { bullet: { type: "number" } })?.column?.textStart).toBeCloseTo(2 * cell, 6);
        expect(bullet("Lorem", { bullet: { code: "2013" }, indentLevel: 1 })).toMatchObject({ indent: 72, level: 1, column: { textStart: 36 } });
        expect(bullet("Lorem", { bullet: true }, "libreoffice")?.column).toBeUndefined();
        expect(normalizeText("Lorem", { ...options, bullet: true, vert: "horz" }, "powerpoint").paragraphs[0]?.bullet?.column).toBeUndefined();

        const presentation = new PdfLapasPowerPoint();

        presentation.addSlide().addText("Lorem", { ...options, x: 1, y: 1, w: 1, h: 3, bullet: { type: "number" } });
        const paragraph = renderedPage(presentation).querySelector<HTMLElement>(".text-paragraph");
        const marker = paragraph?.querySelector<HTMLElement>(".text-bullet");

        expect([paragraph?.style.paddingLeft, paragraph?.style.paddingInlineStart, paragraph?.style.textIndent]).toEqual(["", "36px", "-36px"]);
        expect(parseFloat(marker?.style.inlineSize ?? "")).toBeCloseTo(2 * cell, 4);
        expect(parseFloat(marker?.style.letterSpacing ?? "")).toBeCloseTo(room, 4);
        expect([marker?.style.width, marker?.style.whiteSpace]).toEqual(["", "nowrap"]);
    });

    // #770: measured against PowerPoint's PDF export of synthetic decks (three 18pt Arial paragraphs), a space after moves
    // the first column right by it and the next ones by twice it, left to right, and a space before only the third;
    // right to left a space after moves only the second, and the last paragraph's space after and the line end of exact
    // spacing count for nothing.
    test("lays stacked paragraph spaces across the columns, a space after on their left", () => {
        const text = [
            { text: "Lorem", options: { breakLine: true } },
            { text: "Ipsum", options: { breakLine: true } },
            { text: "Dolor", options: {} },
        ];
        const spaces = (vert: "wordArtVert" | "wordArtVertRtl", more: PptxGenJS.TextPropsOptions) =>
            normalizeText(text, { fontFace: "Arial", fontSize: 18, vert, ...more }, "powerpoint").paragraphs.map(paragraph => [Number(paragraph.spaceBefore), Number(paragraph.spaceAfter)]);
        const a = pointsToPixels(pt(12));

        expect(spaces("wordArtVert", { paraSpaceAfter: 12 })).toEqual([
            [a, 0],
            [a, 0],
            [0, 0],
        ]);
        expect(spaces("wordArtVert", { paraSpaceBefore: 12 })).toEqual([
            [0, 0],
            [0, 0],
            [a, a],
        ]);
        expect(spaces("wordArtVertRtl", { paraSpaceAfter: 12, lineSpacing: 30 })).toEqual([
            [0, 0],
            [a, 0],
            [a, 0],
        ]);

        const presentation = new PdfLapasPowerPoint();

        presentation.addSlide().addText(text, { fontFace: "Arial", fontSize: 18, vert: "wordArtVert", paraSpaceAfter: 12, x: 1, y: 1, w: 1, h: 3 });
        const paragraph = renderedPage(presentation).querySelector<HTMLElement>(".text-paragraph");

        expect([paragraph?.style.marginBlockStart, paragraph?.style.marginBlockEnd, paragraph?.style.marginTop]).toEqual([`${a}px`, "0px", ""]);
    });

    // #762: measured against PowerPoint's PDF export of synthetic decks (18pt Arial, its mark in Calibri, two paragraphs),
    // exact spacing steps the columns by it and centres each column's characters on its natural width from where its
    // step starts; a natural width past the step reaches a quarter of the difference left of it, except the last column
    // left to right, and the columns take that quarter more on their left.
    test("centres stacked columns with exact spacing on their natural width", () => {
        const text = [
            { text: "Lorem", options: { breakLine: true } },
            { text: "Ipsum", options: {} },
        ];
        const box = (vert: "wordArtVert" | "wordArtVertRtl", lineSpacing: number) => normalizeText(text, { fontFace: "Arial", fontSize: 18, vert, lineSpacing }, "powerpoint").paragraphs;
        const wide = box("wordArtVert", 40);
        const natural = (wide[0]?.lineBox.height ?? 0) + 2 * (wide[0]?.lineBox.columnShift ?? 0);

        // Natural width: the 18pt Arial column with its mark, 25.6pt as PowerPoint draws the single-spaced one.
        expect(natural).toBeCloseTo(pointsToPixels(pt(25.62)), 1);
        expect(wide.map(paragraph => [paragraph.lineBox.height, paragraph.runs[0]?.columnCell?.height])).toEqual([
            [pointsToPixels(pt(40)), pointsToPixels(pt(40))],
            [pointsToPixels(pt(40)), pointsToPixels(pt(40))],
        ]);
        expect(wide[0]?.lineBox.markBaseline).toBeUndefined();

        const over = (natural - pointsToPixels(pt(20))) / 4;
        const narrow = box("wordArtVert", 20);
        const narrowRtl = box("wordArtVertRtl", 20);

        expect(narrow.map(paragraph => paragraph.lineBox.columnShift ?? 0)).toEqual([0, expect.closeTo(over, 3)]);
        expect(narrow.map(paragraph => [paragraph.spaceBefore, paragraph.spaceAfter])).toEqual([
            [expect.closeTo(over, 3), 0],
            [0, 0],
        ]);
        expect(narrowRtl.map(paragraph => paragraph.lineBox.columnShift)).toEqual([expect.closeTo(over, 3), expect.closeTo(over, 3)]);
        expect(narrowRtl.map(paragraph => [paragraph.spaceBefore, paragraph.spaceAfter])).toEqual([
            [0, 0],
            [0, expect.closeTo(over, 3)],
        ]);

        const presentation = new PdfLapasPowerPoint();

        presentation.addSlide().addText(text, { fontFace: "Arial", fontSize: 18, vert: "wordArtVert", lineSpacing: 40, x: 1, y: 1, w: 1, h: 3 });
        const paragraph = renderedPage(presentation).querySelector<HTMLElement>(".text-paragraph");

        expect([paragraph?.style.position, parseFloat(paragraph?.style.left ?? "")]).toEqual(["relative", expect.closeTo((natural - pointsToPixels(pt(40))) / 2, 3)]);
    });

    // #779: measured against PowerPoint's PDF export of synthetic decks (wrapped 12, 18 and 28pt Arial paragraphs, exact
    // spacing 12 to 50pt, both directions), the columns a paragraph wraps into before its last hold no mark, so each is
    // centred on its runs' natural width alone: 18pt Arial at 40pt sits 1.1pt left of the last column, the Calibri
    // mark's (25.6pt against 23.4pt).
    test("centres the columns a stacked paragraph with exact spacing wraps into on their runs' natural width", () => {
        const box = (vert: "wordArtVert" | "wordArtVertRtl", lineSpacing: number) => normalizeText("Lorem ipsum dolor", { fontFace: "Arial", fontSize: 18, vert, lineSpacing }, "powerpoint").paragraphs[0]?.lineBox;
        const arial = (1.166 * pointsToPixels(pt(18)) * (1854 + 434)) / 2048;
        const wide = box("wordArtVert", 40);
        const step = pointsToPixels(pt(40));
        const natural = step + 2 * (wide?.columnShift ?? 0);

        expect(natural).toBeCloseTo(pointsToPixels(pt(25.62)), 1);
        expect(wide?.wrapShift).toBeCloseTo((arial - natural) / 2, 6);

        // Past the step each column reaches a quarter of its excess left of it; the last left-to-right one does not.
        const narrowStep = pointsToPixels(pt(20));
        const [over, ownOver] = [(natural - narrowStep) / 4, (arial - narrowStep) / 4];

        expect(box("wordArtVert", 20)).toMatchObject({ columnShift: expect.closeTo(over, 6), wrapShift: expect.closeTo(ownOver - 2 * over, 6) });
        expect(box("wordArtVertRtl", 20)).toMatchObject({ columnShift: expect.closeTo(over, 6), wrapShift: expect.closeTo(ownOver - over, 6) });
        // LibreOffice stacks one character per line, so it has no columns to shift.
        expect(normalizeText("Lorem ipsum dolor", { fontFace: "Arial", fontSize: 18, vert: "wordArtVert", lineSpacing: 40 }).paragraphs[0]?.lineBox.wrapShift).toBeUndefined();
        const presentation = new PdfLapasPowerPoint();

        presentation.addSlide().addText("Lorem ipsum dolor", { fontFace: "Arial", fontSize: 18, vert: "wordArtVert", lineSpacing: 40, x: 1, y: 1, w: 1, h: 1.6 });
        const paragraph = renderedPage(presentation).querySelector<HTMLElement>(".text-paragraph");

        expect(parseFloat(paragraph?.dataset.wrapShift ?? "")).toBeCloseTo((arial - natural) / 2, 3);
    });

    // #785: measured against PowerPoint's PDF export of synthetic decks, a paragraph's last stacked column is as wide as
    // the larger of its last run's cell and the Calibri mark's (Verdana at 28pt 40.07pt, the mark's), not their largest
    // parts above and below the baseline added (41.64pt): the mark's cell is centred on the run's.
    test("centres the mark's cell on the last run's in a PowerPoint stacked column", () => {
        // Synthetic faces: "Lorem Wide" a cell a little smaller than Calibri's but with a larger part above the
        // baseline, "Lorem Tall" a cell larger than Calibri's.
        const metrics: Readonly<Record<string, { unitsPerEm: number; winAscent: number; winDescent: number }>> = {
            "Lorem Wide": { unitsPerEm: 2048, winAscent: 2059, winDescent: 430 },
            "Lorem Tall": { unitsPerEm: 2048, winAscent: 2210, winDescent: 514 },
            Calibri: { unitsPerEm: 2048, winAscent: 1950, winDescent: 550 },
        };
        const fonts: FontMetricsLookup = Object.assign(
            (face: string) => {
                const found = metrics[face];

                return found ? ({ kind: "metrics", metrics: { ...found, pairKerning: false } } as const) : ({ kind: "unknown" } as const);
            },
            { glyphAdvances: () => ({ kind: "unknown" }) as const },
        );
        const lineBox = (fontFace: string) => normalizeText("Lorem", { fontFace, fontSize: 28, vert: "wordArtVert" }, "powerpoint", fonts).paragraphs[0]?.lineBox;
        const em = (28 * 4) / 3;
        const cell = (face: string) => {
            const { unitsPerEm, winAscent, winDescent } = metrics[face] ?? { unitsPerEm: 1, winAscent: 0, winDescent: 0 };

            return { height: (1.166 * (winAscent + winDescent) * em) / unitsPerEm, ascent: (1.166 * winAscent * em) / unitsPerEm };
        };
        const wide = cell("Lorem Wide");
        const tall = cell("Lorem Tall");
        const calibri = cell("Calibri");

        // The mark's cell, the larger, half the difference further in than the run's baseline on each side: the column
        // is the mark's cell wide (its baseline part plus the run's part below, grown alike).
        expect(lineBox("Lorem Wide")).toMatchObject({
            height: expect.closeTo(wide.height, 6),
            baseline: expect.closeTo(wide.ascent, 6),
            markHeight: expect.closeTo(calibri.height, 6),
            markBaseline: expect.closeTo(wide.ascent + (calibri.height - wide.height) / 2, 6),
        });
        // The run's cell the larger: the mark takes the run's parts, so the column is the run's cell wide and the line
        // box states no mark of its own.
        expect(lineBox("Lorem Tall")).toEqual({
            height: expect.closeTo(tall.height, 6),
            baseline: expect.closeTo(tall.ascent, 6),
            cellRoom: expect.any(Number),
        });
    });

    // #942: measured against PowerPoint's PDF export of synthetic decks, one 60pt Arial line puts its baseline 56.66pt
    // below the top inset with Latin, 57.41pt with kana it draws in MS Gothic and 57.43pt with both, the Calibri
    // mark counting: MS Gothic's ascent share, not Arial's, where the run's own face put kana 0.74pt high.
    test("counts an East Asian run its face lacks in the face that draws it on the PowerPoint line box", () => {
        // The faces' win metrics; coverage stated.
        const metrics: Readonly<Record<string, { unitsPerEm: number; winAscent: number; winDescent: number; pairKerning: boolean }>> = {
            Arial: { unitsPerEm: 2048, winAscent: 1854, winDescent: 434, pairKerning: false },
            Calibri: { unitsPerEm: 2048, winAscent: 1950, winDescent: 550, pairKerning: false },
            "MS Gothic": { unitsPerEm: 256, winAscent: 220, winDescent: 36, pairKerning: false },
        };
        const coverage: Readonly<Record<string, string>> = { Arial: "Lorem ", "MS Gothic": "あいう" };
        const fonts: FontMetricsLookup = Object.assign(
            (face: string) => {
                const found = metrics[face];

                return found ? ({ kind: "metrics", metrics: found } as const) : ({ kind: "unknown" } as const);
            },
            {
                glyphAdvances: (face: string) =>
                    Object.hasOwn(coverage, face) ? ({ kind: "advances", advances: { unitsPerEm: 1000, advances: new Map([...(coverage[face] ?? "")].map(character => [character.codePointAt(0) ?? 0, 1000])) } } as const) : ({ kind: "unknown" } as const),
            },
        );
        const lineBox = (text: string) => normalizeText(text, { fontFace: "Arial", fontSize: 60 }, "powerpoint", fonts).paragraphs[0]!.lineBox;
        // Where the renderers draw a first line, on its 1/600 in grid (data-baseline-grid, #826).
        const points = (value: number | undefined) => pixelsToPoints(px(Math.round((value ?? 0) / 0.16 + 1e-3) * 0.16));

        // 72pt lines: Arial's ascent 58.34pt with the mark's 15.84pt descent, scaled into the line (56.63), on the grid.
        expect(points(lineBox("Lorem").markBaseline)).toBeCloseTo(56.64, 6);
        // MS Gothic's 61.88pt ascent, alone 61.92 on the grid; with the mark 57.33 -> 57.36, kana with Latin the same.
        expect(points(lineBox("あいう").baseline)).toBeCloseTo(61.92, 6);
        expect(points(lineBox("あいう").markBaseline)).toBeCloseTo(57.36, 6);
        expect(points(lineBox("Lorem あ").markBaseline)).toBeCloseTo(57.36, 6);
    });

    // #756: measured against PowerPoint's PDF export of synthetic stacked boxes, "这是中文" in 18pt Arial draws 这 in
    // Microsoft JhengHei and each 是中文 in MS Gothic, stepping that face's cell (23.04pt after 这, 21.0pt after 是), and
    // Japanese in Times New Roman steps Yu Gothic's 1.758em cell (31.64pt at 18pt), not 1.166 times its win height.
    test("steps each stacked East Asian character in the cell of the fallback face it is drawn in", () => {
        // Synthetic metrics; the advance (vhea) height is 2048 units for both East Asian faces.
        const metrics: Readonly<Record<string, { unitsPerEm: number; winAscent: number; winDescent: number; pairKerning: boolean; line?: { ascent: number; descent: number } }>> = {
            Arial: { unitsPerEm: 2048, winAscent: 1854, winDescent: 434, pairKerning: false },
            "Times New Roman": { unitsPerEm: 2048, winAscent: 1825, winDescent: 443, pairKerning: false },
            "Microsoft JhengHei": { unitsPerEm: 2048, winAscent: 2200, winDescent: 500, pairKerning: false, line: { ascent: 1806, descent: 242 } },
            "MS Gothic": { unitsPerEm: 256, winAscent: 220, winDescent: 36, pairKerning: false },
            "Yu Gothic": { unitsPerEm: 2048, winAscent: 2100, winDescent: 535, pairKerning: false, line: { ascent: 1802, descent: 246 } },
        };
        const coverage: Readonly<Record<string, string>> = { Arial: "a", "Times New Roman": "a", "Microsoft JhengHei": "这是", "MS Gothic": "是日", "Yu Gothic": "是日", PMingLiU: "这是" };
        const fonts: FontMetricsLookup = Object.assign(
            (face: string) => {
                const found = metrics[face];

                return found ? ({ kind: "metrics", metrics: found } as const) : ({ kind: "unknown" } as const);
            },
            {
                glyphAdvances: (face: string) =>
                    Object.hasOwn(coverage, face) ? ({ kind: "advances", advances: { unitsPerEm: 1000, advances: new Map([...(coverage[face] ?? "")].map(character => [character.codePointAt(0) ?? 0, 1000])) } } as const) : ({ kind: "unknown" } as const),
            },
        );
        const stacked = (text: string, fontFace: string) => normalizeText(text, { fontFace, fontSize: 18, vert: "wordArtVert" }, "powerpoint", fonts).paragraphs[0]?.runs ?? [];
        const cell = (face: string) => {
            const { unitsPerEm, winAscent, winDescent } = metrics[face] ?? { unitsPerEm: 1, winAscent: 0, winDescent: 0 };

            return (1.166 * (winAscent + winDescent) * 24) / unitsPerEm;
        };
        const chinese = stacked("这是这是", "Arial");

        expect(chinese.map(run => [run.text, run.fallbackFaces?.[0]])).toEqual([
            ["这", "Microsoft JhengHei"],
            ["是", "MS Gothic"],
            ["这", "Microsoft JhengHei"],
            ["是", "MS Gothic"],
        ]);
        expect(chinese[0]?.columnCell?.height).toBeCloseTo(cell("Microsoft JhengHei"), 6);
        expect(chinese[1]?.columnCell?.height).toBeCloseTo(cell("MS Gothic"), 6);
        // MS Gothic advances its win height; JhengHei its vhea height, 2048 units.
        expect(chinese[1]?.characterSpacing).toBeCloseTo(cell("MS Gothic") - 24, 6);
        expect(chinese[0]?.characterSpacing).toBeCloseTo(cell("Microsoft JhengHei") - 24, 6);

        const japanese = stacked("日日", "Times New Roman")[0];

        expect(japanese?.fallbackFaces?.[0]).toBe("Yu Gothic");
        expect(japanese?.columnCell?.height).toBeCloseTo(1.758 * 24, 6);
        expect(japanese?.characterSpacing).toBeCloseTo(1.758 * 24 - 24, 6);
        // Its baseline is the cell less the scaled winDescent below the cell's top.
        expect(japanese?.columnCell?.baseline).toBeCloseTo(1.758 * 24 - (1.166 * 535 * 24) / 2048, 6);

        // #765: a room past the bottom inset takes the bottom inset below 0, so the column keeps its whole length (PowerPoint
        // fits ten 28pt Yu Gothic cells in a 7in box), written as no bottom padding and a taller content.
        const box = normalizeText("日日", { fontFace: "Times New Roman", fontSize: 28, vert: "wordArtVert" }, "powerpoint", fonts);
        const room = box.paragraphs[0]?.lineBox.cellRoom ?? 0;
        const [top, , bottom] = box.margin;

        expect(room).toBeGreaterThan(4.8);
        expect(top).toBeCloseTo(4.8 + room, 9);
        expect(bottom).toBeCloseTo(4.8 - room, 9);

        const css: InlineStyle = new Map();
        const html = renderText(css, box, false).content;

        expect(css.get("padding")).toBe(`${top}px ${box.margin[1]}px 0px ${box.margin[3]}px`);
        expect(html).toContain(`height: calc(100% + ${-bottom}px);`);
    });

    // #654: PowerPoint turns `eaVert` and `mongolianVert` Latin glyphs a quarter clockwise and keeps East Asian ones upright,
    // the first line at the right and at the left (measured against its PDF export of synthetic decks, 18pt Arial).
    test("lays eaVert and mongolianVert text out vertically, East Asian glyphs upright", () => {
        expect(normalizeText("Text", { vert: "eaVert" }).direction).toBe("eastAsianVertical");
        expect(normalizeText("Text", { vert: "mongolianVert" }, "powerpoint").direction).toBe("mongolianVertical");

        const presentation = new PdfLapasPowerPoint();
        const slide = presentation.addSlide();

        slide.addText("Latin", { x: 1, y: 1, w: 1, h: 3, vert: "eaVert", valign: "middle" });
        slide.addText("Latin 中文", { x: 3, y: 1, w: 1, h: 3, vert: "eaVert" });
        slide.addText("Latin", { x: 5, y: 1, w: 1, h: 3, vert: "mongolianVert", valign: "bottom" });
        const page = renderedPage(presentation);
        const styles = [...page.querySelectorAll<HTMLElement>(".text-content")].map(content => [content.style.writingMode, content.style.textOrientation, content.style.alignContent]);

        expect([...page.querySelectorAll<HTMLElement>(".slide-text")].map(box => box.dataset.textDirection)).toEqual(["eastAsianVertical", "eastAsianVertical", "mongolianVertical"]);
        expect(styles).toEqual([
            ["vertical-rl", "sideways", "unsafe center"],
            ["vertical-rl", "", "unsafe center"],
            ["vertical-lr", "sideways", "unsafe end"],
        ]);
    });

    // #942: PowerPoint steps an upright East Asian glyph by its vertical advance (Malgun Gothic's 2176/2048em), and so
    // do the renderers; the advance grid rounds that step. A face with vhea 600 and 500 of 1000 units steps 14.3pt at
    // 13pt, on the 0.125pt grid 14.25pt, so the letter-spacing takes 0.05pt off it; turned, 13pt is already on the grid.
    test("rounds an upright East Asian glyph's vertical advance on the PowerPoint target's advance grid", () => {
        const fonts: FontMetricsLookup = Object.assign(() => ({ kind: "unknown" }) as const, {
            glyphAdvances: () =>
                ({
                    kind: "advances",
                    advances: {
                        unitsPerEm: 1000,
                        advances: new Map([
                            [0x20, 250],
                            [0x4e2d, 1000],
                        ]),
                        vertical: { ascent: 600, descent: 500 },
                    },
                }) as const,
        });
        const spacing = (vert: "eaVert" | "vert") => normalizeText("中中中", { fontFace: "Lorem", fontSize: 13, vert }, "powerpoint", fonts).paragraphs[0]!.runs[0]!.characterSpacing;

        expect(spacing("eaVert")).toBeCloseTo(pointsToPixels(pt(14.25 - 14.3)), 3);
        expect(spacing("vert")).toBeCloseTo(0, 3);
    });

    // #714: PowerPoint places an eaVert line's glyphs by their faces' win metrics, Chromium centres them by hhea; measured
    // against its PDF export of synthetic decks, a 28pt Calibri Latin run's baseline sits (winAscent - winDescent) / 2 before
    // the line's middle (26.26pt from the box's right against 26.38 modelled).
    test("moves eaVert runs with East Asian text from Chromium's central placement to PowerPoint's", () => {
        const runs = (target: "libreoffice" | "powerpoint", input: Parameters<typeof normalizeText>[0]) => normalizeText(input, { fontFace: "Calibri", fontSize: 28, vert: "eaVert" }, target).paragraphs[0]!.runs;
        const mixed = [{ text: "Latin " }, { text: "中文" }];
        const [latin, upright] = runs("powerpoint", mixed);
        const size = pointsToPixels(pt(28));

        // Calibri: hhea 1536/512, win 1950/550 of 2048 units.
        expect(latin?.verticalShift?.x).toBeCloseTo((size * (1536 - 512)) / 2 / 2048 - (size * (1950 - 550)) / 2 / 2048, 6);
        expect(latin?.verticalShift?.y).toBe(px(0));
        expect(upright?.verticalShift?.y).toBeGreaterThan(0);
        expect(runs("libreoffice", mixed).map(run => run.verticalShift)).toEqual([undefined, undefined]);

        const presentation = new PdfLapasPowerPoint();

        presentation.addSlide().addText(mixed, { x: 1, y: 1, w: 1, h: 3, fontFace: "Calibri", fontSize: 28, vert: "eaVert" });
        const run = renderedPage(presentation).querySelector<HTMLElement>(".text-run");

        expect([run?.style.position, run?.style.left, run?.style.top]).toEqual(["relative", `${latin?.verticalShift?.x}px`, "0px"]);
    });

    // #822: measured against PowerPoint's PDF export of synthetic decks (Arial at 12, 24 and 40pt, exact 12 to 72pt and 80
    // to 200%), a spaced eaVert line puts its single line's box three quarters of the added room past the over edge, but
    // against the under edge while the line is taller than single and at most twice it (24pt at exact 48pt: 9.5pt left;
    // at exact 58pt three quarters: 44.55pt from the box's right, 44.62 modelled).
    test("places a spaced eaVert line's glyphs across it as PowerPoint does", () => {
        const shift = (target: "libreoffice" | "powerpoint", spacing: { lineSpacing?: number; lineSpacingMultiple?: number }) =>
            normalizeText([{ text: "Latin " }, { text: "中文" }], { fontFace: "Arial", fontSize: 24, vert: "eaVert", ...spacing }, target).paragraphs[0]!.runs.map(run => run.verticalShift?.x ?? 0);
        const single = shift("powerpoint", {});
        const em = pointsToPixels(pt(24));
        const moved = (spacing: { lineSpacing?: number; lineSpacingMultiple?: number }) => shift("powerpoint", spacing).map((x, index) => x - (single[index] ?? 0));

        // Up to twice the single line (2.4em, 200% too): the single line's 1.2em box against the under edge, its middle
        // 0.6em above it.
        for (const spacing of [{ lineSpacing: 48 }, { lineSpacingMultiple: 2 }]) {
            const height = spacing.lineSpacing === undefined ? 2.4 * em : pointsToPixels(pt(spacing.lineSpacing));

            for (const x of moved(spacing)) {
                expect(x).toBeCloseTo(-(height - 0.6 * em - height / 2), 6);
            }
        }

        // Past twice the single line, and below it: three quarters of the room past the over edge.
        for (const lead of [58, 72, 12]) {
            for (const x of moved({ lineSpacing: lead })) {
                expect(x).toBeCloseTo(-(0.75 * (pointsToPixels(pt(lead)) - 1.2 * em) + 0.6 * em - pointsToPixels(pt(lead)) / 2), 6);
            }
        }

        expect(moved({ lineSpacingMultiple: 1 })).toEqual([0, 0]);
        expect(shift("libreoffice", { lineSpacing: 48 })).toEqual([0, 0]);
    });

    // #867: measured against PowerPoint's PDF export of synthetic decks, an eaVert or mongolianVert line of Latin alone
    // puts its baseline where an East Asian line puts its Latin runs' (24pt Arial at exact 48pt: 41.76pt from the box's
    // right, 41.92 modelled, where the line box's baseline is 36pt; single: 22.66, 22.72 modelled), and a mongolianVert
    // box steps its lines on by the single line plus the over room (exact 96pt: 79.20pt, 79.20 modelled).
    test("moves a spaced eaVert line of Latin alone off the line box's baseline as PowerPoint does", () => {
        const box = (target: "libreoffice" | "powerpoint", vert: "eaVert" | "mongolianVert", spacing: { lineSpacing?: number }) =>
            normalizeText([{ text: "Lorem ipsum" }], { fontFace: "Arial", fontSize: 24, vert, margin: 0, ...spacing }, target).paragraphs[0]!;
        const spaced = box("powerpoint", "eaVert", { lineSpacing: 48 });
        const x = spaced.runs[0]?.verticalShift?.x ?? 0;

        expect(pixelsToPoints(spaced.lineBox.baseline)).toBeCloseTo(36, 6);
        // Arial's win pair: (1854 - 434) / 2 / 2048 em below the line's middle, then 9.6pt toward its under side.
        expect(pixelsToPoints(px(spaced.lineBox.baseline - x))).toBeCloseTo(24 + (24 * 710) / 2048 + 9.6, 6);
        const single = box("powerpoint", "eaVert", {});

        expect(pixelsToPoints(px(single.lineBox.baseline - (single.runs[0]?.verticalShift?.x ?? 0)))).toBeCloseTo(pixelsToPoints(single.lineBox.height) / 2 + (24 * 710) / 2048, 6);

        const mongolian = normalizeText([{ text: "Lorem", options: { breakLine: true } }, { text: "ipsum" }], { fontFace: "Arial", fontSize: 24, vert: "mongolianVert", margin: 0, lineSpacing: 96 }, "powerpoint").paragraphs;
        const [first, second] = mongolian.map(paragraph => paragraph.runs[0]?.verticalShift?.x ?? 0);

        expect(mongolian).toHaveLength(2);
        // 96 - 28.8 - 0.75 * (96 - 28.8): the room past the over edge the first line leaves out.
        expect(pixelsToPoints(px((first ?? 0) - (second ?? 0)))).toBeCloseTo(16.8, 6);
        expect(box("libreoffice", "eaVert", { lineSpacing: 48 }).runs[0]?.verticalShift).toBeUndefined();
    });

    // #714: PowerPoint underlines an eaVert line once, on the lowest win baseline of its underlined runs, strikes each run
    // on its drawing face's own, and leans upright glyphs along the line about their advance's left edge by 1/3; measured
    // against its PDF export of synthetic decks (24pt Calibri over Han, kana and Latin, `1 -0.3333 0 1` text matrices).
    test("puts eaVert decorations and highlights on their faces' win baselines and leans upright italics about their edge", () => {
        // Calibri's win and hhea pairs, and an East Asian face that draws 中文 with its own win pair and strikeout band.
        const metrics: Readonly<Record<string, FontWinMetrics>> = {
            Calibri: { unitsPerEm: 2048, winAscent: 1950, winDescent: 550, pairKerning: false, line: { ascent: 1536, descent: 512 } },
            "Microsoft JhengHei": { unitsPerEm: 2048, winAscent: 2203, winDescent: 521, pairKerning: false },
        };
        const fonts: FontMetricsLookup = Object.assign(
            (face: string) => {
                const found = metrics[face];

                return found ? ({ kind: "metrics", metrics: found } as const) : ({ kind: "unknown" } as const);
            },
            {
                glyphAdvances: (face: string) => {
                    const covered = face === "Calibri" ? "Latin" : face === "Microsoft JhengHei" ? "中文" : "";

                    return covered
                        ? ({
                              kind: "advances",
                              advances: { unitsPerEm: 2048, advances: new Map([...covered].map(character => [character.codePointAt(0) ?? 0, 1024])), ...(face === "Calibri" ? {} : { strikeout: { position: 512, thickness: 102 } }) },
                          } as const)
                        : ({ kind: "unknown" } as const);
                },
            },
        );
        const runs = (target: "libreoffice" | "powerpoint", options: PptxGenJS.TextPropsOptions) =>
            normalizeText(
                [
                    { text: "Latin ", options },
                    { text: "中文", options },
                ],
                { fontFace: "Calibri", fontSize: 24, vert: "eaVert" },
                target,
                fonts,
            ).paragraphs[0]!.runs;
        const size = pointsToPixels(pt(24));
        const central = ((1536 - 512) / 2 / 2048) * size;
        const [underlinedLatin, underlinedHan] = runs("powerpoint", { underline: { style: "sng" } });
        const [struckLatin, struckHan] = runs("powerpoint", { strike: "sngStrike" });

        // Each run's decorations on its drawing face's own win baseline, which the renderers move a line's underlines
        // from to the lowest of its underlined runs' (#797), a strike in that face's band; none on a run without either.
        expect(underlinedLatin?.verticalShift?.decorationX).toBeCloseTo(central - ((1950 - 550) / 2 / 2048) * size, 9);
        expect(underlinedHan?.verticalShift?.decorationX).toBeCloseTo(central - ((2203 - 521) / 2 / 2048) * size, 9);
        expect(struckLatin?.verticalShift?.decorationX).toBe(underlinedLatin?.verticalShift?.decorationX ?? px(0));
        expect(struckHan?.verticalShift?.decorationX).toBe(underlinedHan?.verticalShift?.decorationX ?? px(0));
        // Its thickness on PowerPoint's 1/600 in grid: 1.195pt at 24pt drawn 1.20pt (#794), about the band's centre (#942).
        expect(struckHan?.decoration.strikeShape?.band?.position).toBeCloseTo(512 / 2048 + (1.2 / 24 - 102 / 2048) / 2, 12);
        expect(struckHan?.decoration.strikeShape?.band?.thickness).toBeCloseTo(1.2 / 24, 12);
        expect(runs("powerpoint", {})[0]?.verticalShift?.decorationX).toBeUndefined();
        expect(runs("libreoffice", { underline: { style: "sng" } }).map(run => run.verticalShift)).toEqual([undefined, undefined]);
        expect(runs("powerpoint", { italic: true }).map(run => run.syntheticItalic)).toEqual([1 / 3, 1 / 3]);
        // An upright italic run's pivot (#797): Chromium centres Microsoft JhengHei's glyph its (ascent - descent) / 2
        // less Calibri's toward the over side, 0.16em; none on the turned Latin run, nor without italic.
        const [italicLatin, italicHan] = runs("powerpoint", { italic: true });

        expect(italicLatin?.verticalShift?.italicPivot).toBeUndefined();
        expect(italicHan?.verticalShift?.italicPivot).toBeCloseTo(((2203 - 521 - (1536 - 512)) / 2 / 2048) * size, 9);
        expect(underlinedHan?.verticalShift?.italicPivot).toBeUndefined();
        // A highlight (#819) is a band about each run's decorations' baseline, 1.137 em above it and 1.4 em thick: about
        // its drawing face's own win baseline, underlined or not.
        const [highlightedLatin, highlightedHan] = runs("powerpoint", { highlight: "FFFF00" });
        const [bothLatin, bothHan] = runs("powerpoint", { highlight: "FFFF00", underline: { style: "sng" } });
        const half = (winAscent: number, winDescent: number) => ((winAscent - winDescent) / 2 / 2048) * size;

        expect(highlightedLatin?.verticalShift?.decorationX).toBeCloseTo(central - half(1950, 550), 9);
        expect(highlightedLatin?.highlightBand).toEqual({ position: 1.137, thickness: 1.4 });
        expect(highlightedHan?.verticalShift?.decorationX).toBeCloseTo(central - half(2203, 521), 9);
        expect(highlightedHan?.highlightBand).toEqual({ position: 1.137, thickness: 1.4 });
        expect(bothLatin?.verticalShift?.decorationX).toBe(underlinedLatin?.verticalShift?.decorationX ?? px(0));
        expect(bothLatin?.highlightBand).toEqual({ position: 1.137, thickness: 1.4 });
        expect(bothHan?.highlightBand).toEqual({ position: 1.137, thickness: 1.4 });
        expect(runs("libreoffice", { highlight: "FFFF00" }).map(run => run.highlightBand)).toEqual([undefined, undefined]);
        expect(runs("powerpoint", {}).map(run => run.highlightBand)).toEqual([undefined, undefined]);

        const presentation = new PdfLapasPowerPoint();

        presentation.addSlide().addText(
            [
                { text: "Latin ", options: { underline: { style: "sng" }, italic: true } },
                { text: "中文", options: { underline: { style: "sng" }, italic: true } },
            ],
            { x: 1, y: 1, w: 1, h: 3, fontFace: "Calibri", fontSize: 24, vert: "eaVert" },
        );
        presentation.addSlide().addText("中文", { x: 1, y: 1, w: 3, h: 1, italic: true });
        const [latin, han, horizontal] = [...renderedPage(presentation).querySelectorAll<HTMLElement>(".text-run")];

        expect([latin?.dataset.italicPivot, han?.dataset.italicPivot, horizontal?.dataset.italicPivot]).toEqual(["edge", "edge", undefined]);
        expect(han?.dataset.italicPivotOffset).toMatch(/^[\d.]+px$/);
        expect([latin?.dataset.italicPivotOffset, horizontal?.dataset.italicPivotOffset]).toEqual([undefined, undefined]);
        expect(latin?.dataset.decorationLeft).toMatch(/^-?[\d.]+px$/);
        expect(han?.dataset.decorationLeft).toMatch(/^-?[\d.]+px$/);
    });

    // #942: measured against PowerPoint's PDF export of synthetic decks (16 East Asian faces in eaVert at 12 to 48pt), an
    // upright glyph's win pair is centred on the line whatever the face's vhea pair (Malgun Gothic's, centred on its
    // baseline, put it 0.43em off), and a line-descent face's underline foot is 0.6em past the line's middle.
    test("centres an eaVert face's own upright glyphs by their win pair and ends a line-descent band at its line's edge", () => {
        const metrics: Readonly<Record<string, FontWinMetrics>> = {
            "Malgun Gothic": { unitsPerEm: 2048, winAscent: 2229, winDescent: 495, pairKerning: false, line: { ascent: 1088, descent: 1088 } },
            "Microsoft JhengHei": { unitsPerEm: 2048, winAscent: 2203, winDescent: 521, pairKerning: false, line: { ascent: 1806, descent: 242 } },
        };
        const fonts: FontMetricsLookup = Object.assign(
            (face: string) => {
                const found = metrics[face];

                return found ? ({ kind: "metrics", metrics: found } as const) : ({ kind: "unknown" } as const);
            },
            {
                glyphAdvances: (face: string) =>
                    metrics[face]
                        ? ({ kind: "advances", advances: { unitsPerEm: 2048, advances: new Map([..."한국中文"].map(character => [character.codePointAt(0) ?? 0, 2048])), underline: { position: -178, thickness: 119 } } } as const)
                        : ({ kind: "unknown" } as const),
            },
        );
        const run = (fontFace: string, text: string) => normalizeText([{ text, options: { underline: { style: "sng" } } }], { fontFace, fontSize: 24, vert: "eaVert" }, "powerpoint", fonts).paragraphs[0]!.runs[0];
        const size = pointsToPixels(pt(24));
        const malgun = run("Malgun Gothic", "한국");

        expect(malgun?.verticalShift?.x).toBeCloseTo(size / 2 - (2229 / 2048) * size + ((2229 - 495) / 2 / 2048) * size, 9);
        expect(malgun?.verticalShift?.decorationX).toBeCloseTo(0, 9);
        // Microsoft JhengHei: `post` 119 units thick, its foot 0.6em less half its win pair past its baseline.
        expect(run("Microsoft JhengHei", "中文")?.decoration.underlineShape?.band?.position).toBeCloseTo(119 / 2048 - (0.6 - (2203 - 521) / 2 / 2048), 2);
    });

    // #942: measured against PowerPoint's PDF export of a synthetic deck (12 to 60pt "永あ漢字Lo" in Yu Gothic, "한글한글Lo"
    // in Malgun Gothic), the Latin of an East Asian face's own run lies turned, centred from the face's hhea pair.
    test("turns the Latin of an eaVert East Asian face's run, centred from its hhea pair", () => {
        const metrics: Readonly<Record<string, FontWinMetrics>> = {
            "Malgun Gothic": { unitsPerEm: 2048, winAscent: 2229, winDescent: 495, pairKerning: false, line: { ascent: 1088, descent: 1088 }, horizontalLine: { ascent: 2229, descent: 495 } },
            "Yu Gothic": { unitsPerEm: 2048, winAscent: 2017, winDescent: 619, pairKerning: false, line: { ascent: 1802, descent: 246 }, horizontalLine: { ascent: 1802, descent: 455 } },
        };
        const fonts: FontMetricsLookup = Object.assign(
            (face: string) => {
                const found = metrics[face];

                return found ? ({ kind: "metrics", metrics: found } as const) : ({ kind: "unknown" } as const);
            },
            {
                glyphAdvances: (face: string) =>
                    metrics[face] ? ({ kind: "advances", advances: { unitsPerEm: 2048, advances: new Map([..."한글永あLo "].map(character => [character.codePointAt(0) ?? 0, 1024])) } } as const) : ({ kind: "unknown" } as const),
            },
        );
        const runs = (fontFace: string, text: string, vert: PptxGenJS.TextPropsOptions["vert"] = "eaVert") => normalizeText(text, { fontFace, fontSize: 24, vert }, "powerpoint", fonts).paragraphs[0]?.runs ?? [];
        const size = pointsToPixels(pt(24));
        const [hangul, latin] = runs("Malgun Gothic", "한글 Lo");
        const [, yuLatin] = runs("Yu Gothic", "永あLo");

        // A space stays with the stretch before it; the Latin is turned, its win pair centred on the line as hhea's is.
        expect([hangul?.text, latin?.text]).toEqual(["한글 ", "Lo"]);
        expect(hangul?.verticalShift?.y).toBeGreaterThan(0);
        expect(latin?.verticalShift).toEqual({ x: 0, y: 0 });
        expect(yuLatin?.verticalShift?.x).toBeCloseTo(((1802 - 455) / 2 / 2048 - (2017 - 619) / 2 / 2048) * size, 9);
        expect(yuLatin?.verticalShift?.y).toBe(0);
        // Horizontal text keeps the run whole.
        expect(runs("Malgun Gothic", "한글 Lo", "horz")).toHaveLength(1);
    });

    // #819: PowerPoint gives a highlighted line one band, the furthest-reaching of its runs', about the line's baseline:
    // 0.957 em above it and 0.265 em below, but over East Asian text 0.025 em above the drawing face's win ascent when that
    // is higher; measured against its PDF export of synthetic decks (Microsoft JhengHei's 1.076 em: 1.1 em at 12 to 60pt).
    test("gives a horizontal line's highlights the band of its furthest-reaching run, about the line's baseline", () => {
        const metrics: Readonly<Record<string, FontWinMetrics>> = {
            Arial: { unitsPerEm: 2048, winAscent: 1854, winDescent: 434, pairKerning: false },
            "Microsoft JhengHei": { unitsPerEm: 2048, winAscent: 2203, winDescent: 521, pairKerning: false },
            "MS Gothic": { unitsPerEm: 256, winAscent: 220, winDescent: 36, pairKerning: false },
        };
        const fonts: FontMetricsLookup = Object.assign(
            (face: string) => {
                const found = metrics[face];

                return found ? ({ kind: "metrics", metrics: found } as const) : ({ kind: "unknown" } as const);
            },
            {
                glyphAdvances: (face: string) => {
                    const covered = face === "Arial" ? "Lorem ipsu" : face === "Microsoft JhengHei" ? "中文" : "";

                    return covered ? ({ kind: "advances", advances: { unitsPerEm: 2048, advances: new Map([...covered].map(character => [character.codePointAt(0) ?? 0, 1024])) } } as const) : ({ kind: "unknown" } as const);
                },
            },
        );
        const bands = (runs: PptxGenJS.TextProps[], target: "libreoffice" | "powerpoint" = "powerpoint") =>
            (normalizeText(runs, { fontFace: "Arial" }, target, fonts).paragraphs[0]?.runs ?? []).map(run => ({ size: run.fontSize, shift: run.baselineOffset, band: run.highlightBand }));
        const hl = (fontSize: number, extra: PptxGenJS.TextPropsOptions = {}) => ({ highlight: "FFFF00", fontSize, ...extra });
        const pt12 = pointsToPixels(pt(12));
        const pt32 = pointsToPixels(pt(32));

        // A 12pt run beside a 32pt one takes the 32pt band, in its own em.
        const [small, large] = bands([
            { text: "Lorem ", options: hl(12) },
            { text: "ipsum", options: hl(32) },
        ]);

        expect(large?.band?.position).toBeCloseTo(0.957, 9);
        expect(large?.band?.thickness).toBeCloseTo(1.222, 9);
        expect((small?.band?.position ?? 0) * pt12).toBeCloseTo(0.957 * pt32, 9);
        expect((small?.band?.thickness ?? 0) * pt12).toBeCloseTo(1.222 * pt32, 9);
        // A raised run's band is its line's: its top that much less above the run's own baseline.
        const [plain, raised] = bands([
            { text: "Lorem ", options: hl(24) },
            { text: "ipsum", options: hl(24, { superscript: true }) },
        ]);
        const line = 0.957 * (plain?.size ?? 0);

        expect(raised?.shift).toBeGreaterThan(0);
        expect((raised?.band?.position ?? 0) * (raised?.size ?? 0)).toBeCloseTo(line - (raised?.shift ?? 0), 9);
        expect((raised?.band?.thickness ?? 0) * (raised?.size ?? 0)).toBeCloseTo(1.222 * (plain?.size ?? 0), 9);
        // Chinese drawn in Microsoft JhengHei raises the whole line's band; a face with a lower win ascent does not.
        const tall = 2203 / 2048 + 0.025;

        for (const { band } of bands([
            { text: "Lorem ", options: hl(24) },
            { text: "中文", options: hl(24) },
        ])) {
            expect(band?.position).toBeCloseTo(tall, 9);
            expect(band?.thickness).toBeCloseTo(tall + 0.265, 9);
        }

        expect(bands([{ text: "Lorem", options: hl(24, { fontFace: "MS Gothic" }) }])[0]?.band?.position).toBeCloseTo(0.957, 9);
        expect(bands([{ text: "Lorem ", options: hl(24) }], "libreoffice")[0]?.band).toBeUndefined();
    });

    // #798: PowerPoint strikes each face's part of a horizontal run in that face's OS/2 band, measured against its PDF
    // export of a synthetic deck (32pt Arial over Chinese: the Microsoft JhengHei part 1.56pt from 8.06pt above the
    // baseline, the Arial part 1.56pt from 8.30pt).
    test("strikes a fallback face's stretch of a horizontal run in that face's band", () => {
        // A face with Latin and its strikeout band, and one with 中文 and its own.
        const fonts: FontMetricsLookup = Object.assign(
            (face: string) => (face === "Calibri" || face === "Microsoft JhengHei" ? ({ kind: "metrics", metrics: { unitsPerEm: 2048, winAscent: 1950, winDescent: 550, pairKerning: false } } as const) : ({ kind: "unknown" } as const)),
            {
                glyphAdvances: (face: string) => {
                    const own = face === "Calibri";
                    const covered = own ? "Latin " : face === "Microsoft JhengHei" ? "中文" : "";

                    return covered
                        ? ({
                              kind: "advances",
                              advances: { unitsPerEm: 2048, advances: new Map([...covered].map(character => [character.codePointAt(0) ?? 0, 1024])), strikeout: own ? { position: 530, thickness: 102 } : { position: 512, thickness: 150 } },
                          } as const)
                        : ({ kind: "unknown" } as const);
                },
            },
        );
        // Each run's text, band position in em, thickness in 1/600 in steps at 24pt, and pieces.
        const step = 0.12 / 24;
        const bands = (target: "libreoffice" | "powerpoint", strike: "sngStrike" | "dblStrike") =>
            normalizeText([{ text: "Latin 中文", options: { strike } }], { fontFace: "Calibri", fontSize: 24 }, target, fonts).paragraphs[0]!.runs.map(({ text, decoration: { strikeShape } }) => [
                text,
                strikeShape?.band?.position,
                Number(((strikeShape?.band?.thickness ?? 0) / step).toFixed(9)),
                strikeShape?.pieces,
            ]);

        // Each band's thickness rounded about its centre (#942): 1.195pt drawn 1.20pt, 1.758pt drawn 1.80pt.
        expect(bands("powerpoint", "sngStrike")).toEqual([
            ["Latin ", 530 / 2048 + (10 * step - 102 / 2048) / 2, 10, [{ kind: "line", top: 0, height: 1 }]],
            ["中文", 512 / 2048 + (15 * step - 150 / 2048) / 2, 15, [{ kind: "line", top: 0, height: 1 }]],
        ]);
        expect(bands("powerpoint", "dblStrike")[1]?.[3]).toEqual(RENDERING_TARGETS.powerpoint.decoration.doubleStrike);
        // LibreOffice's bands come from the run's face's descent, one for the whole run.
        expect(new Set(bands("libreoffice", "sngStrike").map(([, position, thickness]) => `${position} ${thickness}`)).size).toBe(1);
    });

    // PptxGenJS 4.0.1 writes cy="0" without `h`; a box shorter than its insets centres the text area on its midline.
    test("defaults a text box to zero height and collapses its insets onto the midline", () => {
        const presentation = new PdfLapas();
        const slide = presentation.addSlide();

        slide.addText("No height", { x: 1, y: 1, w: 2 });
        slide.addText("Thin", { x: 1, y: 2, w: 2, h: 0.05, margin: [7, 2, 20, 7] });
        slide.addText("Tall", { x: 1, y: 3, w: 2, h: 1 });
        const [none, thin, tall] = presentation
            .getModel()
            .slides[0]!.objects.map(object => (object.kind === "text" ? { height: Number(object.style.geometry.height?.toFixed(3)), margin: object.text.margin.map(value => Number(value.toFixed(3))) } : undefined));

        expect(none).toEqual({ height: 0, margin: [0, 9.6, 0, 9.6] });
        expect(thin).toEqual({ height: 4.8, margin: [2.4, 2.667, 2.4, 9.333] });
        expect(tall?.margin).toEqual([4.8, 9.6, 4.8, 9.6]);
    });

    // #690: PptxGenJS writes no insets for a box without margin or inset; LibreOffice turns the defaults with the text,
    // PowerPoint keeps them on the shape's sides, as both do written ones.
    test("turns a vertical text box's default insets on the LibreOffice target only", () => {
        const margins = (presentation: PdfLapas) => {
            const slide = presentation.addSlide();

            slide.addText("Down", { x: 1, y: 1, w: 1, h: 3, vert: "vert" });
            slide.addText("Up", { x: 2, y: 1, w: 1, h: 3, vert: "vert270" });
            slide.addText("Written", { x: 3, y: 1, w: 1, h: 3, vert: "vert", margin: [4, 10, 16, 24] });
            slide.addText("Inset", { x: 4, y: 1, w: 1, h: 3, vert: "vert270", inset: 0.2 });
            slide.addText("Stacked", { x: 5, y: 1, w: 1, h: 3, vert: "wordArtVert" });
            slide.addText("Across", { x: 6, y: 1, w: 2, h: 1 });
            slide.addTable([[{ text: "Cell", options: { textDirection: "vert" } }]], { x: 1, y: 4.5, w: 1, h: 1 });

            const result: number[][] = [];

            for (const object of presentation.getModel().slides[0]?.objects ?? []) {
                if (object.kind === "text") {
                    result.push(object.text.margin.map(value => Number(value.toFixed(3))));
                } else if (object.kind === "table") {
                    result.push((object.table.rows[0]?.cells[0]?.text.margin ?? []).map(value => Number(value.toFixed(3))));
                }
            }

            return result;
        };
        const physical = [4.8, 9.6, 4.8, 9.6];
        const turned = [9.6, 4.8, 9.6, 4.8];
        const written = [32, 13.333, 21.333, 5.333];
        const inset = [19.2, 19.2, 19.2, 19.2];
        const cell = margins(new PdfLapasPowerPoint())[6];

        expect(margins(new PdfLapas())).toEqual([turned, turned, written, inset, physical, physical, cell ?? []]);
        expect(margins(new PdfLapasPowerPoint()).slice(0, 4)).toEqual([physical, physical, written, inset]);
    });

    // PptxGenJS writes no clip on a text body; PowerPoint and LibreOffice draw text past the box from its anchor.
    test("does not clip text boxes", () => {
        const rule = presentationCSS(PAGE_SIZES.SCREEN_16X9.landscape).match(/\n\.slide-text \{[^}]*\}/)?.[0];

        expect(rule).toContain("overflow: visible;");
        expect(rule).not.toContain("overflow: hidden");
    });

    test("allows unwrapped text to overflow its box like DrawingML wrap none", () => {
        const presentation = new PdfLapas();

        presentation.addSlide().addText("This line is wider than its box", { x: 1, y: 1, w: 1, h: 1, wrap: false });

        const box = renderedPage(presentation).querySelector<HTMLElement>(".slide-text");

        expect(box?.style.whiteSpace).toBe("pre");
        expect(box?.style.overflowWrap).toBe("normal");
        expect(box?.style.overflow).toBe("visible");
    });

    test("renders arbitrary preset geometry behind text without duplicating object transforms", () => {
        const presentation = new PdfLapas();
        const slide = presentation.addSlide();

        slide.addText("Decision", {
            x: 1,
            y: 1,
            w: 2,
            h: 1.5,
            shape: "diamond",
            fill: { color: "4472C4", transparency: 10 },
            line: { color: "17365D", width: 2 },
            shadow: { type: "outer", color: "000000", opacity: 0.25, blur: 2, angle: 45, offset: 2 },
            rotate: 15,
            align: "center",
        });

        const box = renderedPage(presentation).querySelector<HTMLElement>(".slide-text");
        const svg = box?.querySelector<SVGSVGElement>(":scope > .shape-svg");
        const geometry = svg?.querySelector<SVGGElement>(".shape-geometry");
        const face = geometry?.querySelector<SVGPathElement>(".shape-face");

        expect(renderedPage(presentation).querySelectorAll(".slide-element")).toHaveLength(1);
        expect(box?.dataset.shape).toBe("diamond");
        expect(box?.style.width).toBe("192px");
        expect(box?.style.height).toBe("144px");
        expect(box?.style.transform).toBe("rotate(15deg)");
        expect(box?.style.backgroundColor).toBe("");
        expect(box?.style.boxShadow).toBe("");
        expect(svg?.getAttribute("viewBox")).toBe("0 0 192 144");
        expect(svg?.style.transform).toBe("");
        expect(svg?.style.filter).toContain("drop-shadow");
        expect(face?.getAttribute("d")).toBe("M 0 72 L 96 0 L 192 72 L 96 144 Z");
        expect(face?.getAttribute("fill")).toBe("rgba(68, 114, 196, 0.9)");
        expect(geometry?.querySelector(".shape-outline")?.getAttribute("stroke")).toBe("#17365D");
        expect(box?.lastElementChild?.classList.contains("text-content")).toBe(true);
        expect(box?.querySelector(".text-run")?.textContent).toBe("Decision");
    });

    test("flips a text box's shape and text area but never mirrors its glyphs, as PowerPoint and LibreOffice draw it (#627)", () => {
        const presentation = new PdfLapas();
        const flips = [
            { flipH: false, flipV: false },
            { flipH: true, flipV: false },
            { flipH: false, flipV: true },
            { flipH: true, flipV: true },
        ];

        for (const flip of flips) {
            presentation.addSlide().addText("Flip", { x: 1, y: 1, w: 3, h: 1, shape: "rightArrow", rotate: 30, ...flip });
        }

        const transforms: string[][] = [];

        for (const box of renderedPage(presentation).querySelectorAll<HTMLElement>(".slide-text")) {
            transforms.push([box.style.transform, box.querySelector<HTMLElement>(":scope > .text-content")?.style.transform ?? "missing"]);
        }

        // One flip mirrors the content back about its own middle; flipV then reads as a 180-degree turn, flipH as none.
        expect(transforms).toEqual([
            ["rotate(30deg)", ""],
            ["rotate(30deg) scaleX(-1)", "scaleX(-1)"],
            ["rotate(30deg) scaleY(-1)", "scaleX(-1)"],
            ["rotate(30deg) scaleX(-1) scaleY(-1)", ""],
        ]);
    });

    test("preserves the pinned textDirection quirk", () => {
        expect(normalizeText("ignored", { textDirection: "vert" }).direction).toBe("horizontal");
    });

    // PptxGenJS 4.0.1 addTextDefinition: a numeric `inset` sets lIns/rIns/tIns/bIns in inches; the writer
    // then replaces all four with `margin` (points) when one is given, a zero margin included.
    test("reads the deprecated inset in inches unless a margin overrides it", () => {
        expect(normalizeText("inset", { inset: 0.5 }).margin).toEqual([px(48), px(48), px(48), px(48)]);
        expect(normalizeText("zero", { inset: 0 }).margin).toEqual([px(0), px(0), px(0), px(0)]);
        expect(normalizeText("margin wins", { inset: 0.5, margin: 0 }).margin).toEqual([px(0), px(0), px(0), px(0)]);
        expect(normalizeText("margin wins", { inset: 0.5, margin: [3, 6, 9, 12] }).margin).toEqual([px(16), px(8), px(12), px(4)]);
        expect(normalizeText("default", {}).margin).toEqual(normalizeText("not a number", { inset: Number.NaN }).margin);
    });

    // The roundRect outline is the shape's SVG path; the box itself stays square, so a radius never clips the text.
    test("keeps a rounded text box square", () => {
        const presentation = new PdfLapas();

        presentation.addSlide().addText("Rounded", { x: 1, y: 1, w: 3, h: 1, shape: "roundRect", rectRadius: 0.4, fill: { color: "D9E2F3" } });
        const box = renderedPage(presentation).querySelector<HTMLElement>(".slide-text");

        expect(box?.getAttribute("style")).not.toContain("border-radius");
        expect(Number(box?.querySelector(".shape-geometry")?.getAttribute("rx"))).toBeCloseTo(38.4);
    });

    // PptxGenJS 4.0.1 declares these but draws nothing different for them: `isTextBox` only adds txBox="1"
    // (LibreOffice draws the box pixel-identical), and no text or shape writer reads the others.
    test("accepts the options PptxGenJS ignores and draws the same deck", () => {
        const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        const deck = (extra: { text?: object; shape?: object }) => {
            const presentation = new PdfLapas();

            presentation
                .addSlide()
                .addText([{ text: "one", options: { bullet: { type: "number", numberType: "romanUcPeriod" } } }], { x: 1, y: 1, w: 3, h: 1, ...extra.text })
                .addShape("rect", { x: 1, y: 3, w: 2, h: 1, ...extra.shape });

            return presentation.getModel();
        };
        const ignored = deck({ text: { isTextBox: true, textDirection: "vert", data: PNG, path: "logo.png" }, shape: { align: "center" } });

        expect(ignored).toEqual(deck({}));
    });

    // PptxGenJS 4.0.1 genXmlTextRunProperties writes only `glow` into a run's <a:effectLst>: a run's shadow (outer or
    // inner) is in no OOXML, so PowerPoint and LibreOffice draw none. The text box's own shadow is written and drawn.
    test("draws no run's own shadow, as PptxGenJS writes none, and casts the text box's from every run's glyphs (#626)", () => {
        const runShadow = { type: "outer", color: "0000FF", blur: 3, offset: 3, angle: 45, opacity: 0.8 } as const;
        const deck = (runOptions: object) => {
            const presentation = new PdfLapas();

            presentation.addSlide().addText(
                [
                    { text: "A", options: { ...runOptions } },
                    { text: "B", options: { glow: { size: 4, opacity: 0.5, color: "FF0000" }, ...runOptions } },
                ],
                { x: 1, y: 1, w: 4, h: 1, shadow: { type: "outer", color: "000000", blur: 3, offset: 3, angle: 45, opacity: 0.4 } },
            );

            return presentation;
        };
        const shadowed = deck({ shadow: runShadow });

        expect(shadowed.getModel()).toEqual(deck({}).getModel());
        expect(deck({ shadow: { ...runShadow, type: "inner" } }).getModel()).toEqual(deck({}).getModel());

        const [object] = shadowed.getModel().slides[0]?.objects ?? [];

        expect(object?.style.shadow?.visible).toBe(true);
        expect(object?.kind === "text" && object.text.paragraphs[0]?.runs.map(run => run.shadow)).toEqual([object?.style.shadow, object?.style.shadow]);

        const page = renderedPage(shadowed);
        const runs = [...page.querySelectorAll<HTMLElement>(".text-run")];

        expect(runs.map(run => run.dataset.textShadow)).toEqual(["shadow", "glow shadow"]);
        expect(runs.some(run => run.hasAttribute("data-shadow-inset"))).toBe(false);
        expect(page.querySelector<HTMLElement>(".slide-text")?.style.boxShadow).not.toBe("");
    });

    test("creates internal slide links and rejects empty hyperlink objects", () => {
        const presentation = new PdfLapas();
        const first = presentation.addSlide();

        presentation.addSlide();
        first.addText([{ text: "Next", options: { hyperlink: { slide: 2 } } }]);

        expect(renderedPage(presentation).querySelectorAll(".slide-container")[1]?.id).toBe("slide-2");
        expect(renderedPage(presentation).querySelector<HTMLAnchorElement>("a")?.getAttribute("href")).toBe("#slide-2");
        expect(() => normalizeText([{ text: "bad", options: { hyperlink: {} } }])).toThrow("hyperlink requires either url or slide");
    });
});

/** The underline forms PptxGenJS 4.0.1 accepts at runtime: the declared object, and the deprecated string and boolean. */
const UNDERLINE_FORMS: [string, unknown][] = [
    ["string heavy", "heavy"],
    ["string sng", "sng"],
    ["string dash", "dash"],
    ["string dbl", "dbl"],
    ["string none", "none"],
    ["empty string", ""],
    ["object sng", { style: "sng" }],
    ["object without style", { color: "FF0000" }],
    ["object none", { style: "none" }],
    ["true", true],
    ["false", false],
];

type UnderlinePlace = (slide: PptxGenJS.Slide, underline: unknown) => void;

// `as`: the string and boolean forms are runtime-only; PptxGenJS's types declare only the object form.
const UNDERLINE_PLACES: Record<string, UnderlinePlace> = {
    box: (slide, underline) => slide.addText("Sample", { x: 1, y: 1, w: 3, h: 1, ...({ underline } as PptxGenJS.TextPropsOptions) }),
    run: (slide, underline) => slide.addText([{ text: "Sample", options: { underline } as PptxGenJS.TextPropsOptions }], { x: 1, y: 1, w: 3, h: 1 }),
    "run in an underlined box": (slide, underline) => slide.addText([{ text: "Sample" }], { x: 1, y: 1, w: 3, h: 1, ...({ underline } as PptxGenJS.TextPropsOptions) }),
    shape: (slide, underline) => slide.addText("Sample", { shape: "rect", x: 1, y: 1, w: 3, h: 1, ...({ underline } as PptxGenJS.TextPropsOptions) }),
    link: (slide, underline) => slide.addText([{ text: "Sample", options: { underline, hyperlink: { url: "https://example.com" } } as PptxGenJS.TextPropsOptions }], { x: 1, y: 1, w: 3, h: 1 }),
    cell: (slide, underline) => slide.addTable([[{ text: "Sample", options: { underline } as PptxGenJS.TableCellProps }]], {}),
    "cell in an underlined table": (slide, underline) => slide.addTable([[{ text: "Sample" }]], { underline } as PptxGenJS.TableProps),
};

const UNDERLINE_STYLES: Record<string, NormalizedTextRun["decoration"]["underlineStyle"]> = { sng: "solid", heavy: "solid", dash: "dashed", dbl: "double" };

describe("underline forms (the `u` PptxGenJS 4.0.1 genXmlTextRunProperties writes)", () => {
    const cases = UNDERLINE_FORMS.flatMap(([form, underline]) => Object.keys(UNDERLINE_PLACES).map(place => [form, place, underline] as const));

    test.each(cases)("%s on a %s draws what PptxGenJS writes", async (_form, place, underline) => {
        const build = UNDERLINE_PLACES[place];

        if (!build) {
            throw new Error(`no underline place ${place}`);
        }

        // The `u` attribute of the first run PptxGenJS 4.0.1 writes, or undefined when it writes none.
        const pptx = new PptxGenJSRuntime();

        build(pptx.addSlide(), structuredClone(underline));
        // `as`: write() returns a Buffer for the nodebuffer output type.
        const zip = await JSZip.loadAsync((await pptx.write({ outputType: "nodebuffer" })) as Buffer);
        const xml = (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
        const u = xml.match(/<a:r><a:rPr[^>]*? u="([^"]*)"/)?.[1];
        // Ours: the first run's decoration.
        const presentation = new PdfLapas();

        build(presentation.addSlide(), structuredClone(underline));
        const object = presentation.getModel().slides[0]?.objects[0];
        const text = object?.kind === "table" ? object.table.rows[0]?.cells[0]?.text : object?.kind === "text" ? object.text : undefined;
        const decoration = text?.paragraphs[0]?.runs[0]?.decoration;

        expect(decoration?.underline).toBe(Boolean(u) && u !== "none");
        if (u && UNDERLINE_STYLES[u]) {
            expect(decoration?.underlineStyle).toBe(UNDERLINE_STYLES[u]);
        }
    });

    test("the HTML underlines a deprecated string underline in its style", () => {
        const presentation = new PdfLapas();
        // `as`: PptxGenJS's types declare only the object form; the deprecated string form is still written.
        const run = (text: string, underline: string): PptxGenJS.TextProps => ({ text, options: { underline } as unknown as PptxGenJS.TextPropsOptions });

        presentation.addSlide().addText([run("heavy", "heavy"), run("dash", "dash"), run("none", "none")], { x: 1, y: 1, w: 4, h: 1 });
        const runs = [...renderedPage(presentation).querySelectorAll<HTMLElement>(".text-run")];

        expect(runs.map(element => [element.textContent, element.style.textDecorationLine.includes("underline"), element.style.textDecorationStyle])).toEqual([
            ["heavy", true, "solid"],
            ["dash", true, "dashed"],
            ["none", false, "solid"],
        ]);
    });
});

type TextPlace = (slide: PptxGenJS.Slide) => void;
// Each builds its options afresh, so the PptxGenJS pass and the fresh pass never share an object.
const NULLED_TEXT_PLACES: Record<string, () => TextPlace> = {
    runs: () => {
        const runs: PptxGenJS.TextProps[] = [{ text: "One", options: { breakLine: true } }, { text: "Two\n" }, { text: "Three" }];
        const options: PptxGenJS.TextPropsOptions = { x: 1, y: 1, w: 4, h: 2, fontSize: 12 };

        return slide => slide.addText(runs, options);
    },
    "runs in a spaced box": () => {
        const runs: PptxGenJS.TextProps[] = [{ text: "One", options: { breakLine: true, lineSpacingMultiple: 1.5 } }, { text: "Two" }];
        const options: PptxGenJS.TextPropsOptions = { x: 1, y: 1, w: 4, h: 2, fontSize: 12, lineSpacing: 20 };

        return slide => slide.addText(runs, options);
    },
    string: () => {
        const options: PptxGenJS.TextPropsOptions = { x: 1, y: 1, w: 4, h: 2, fontSize: 12 };

        return slide => slide.addText("One\nTwo", options);
    },
    shape: () => {
        const options: PptxGenJS.TextPropsOptions = { shape: "rect", x: 1, y: 1, w: 4, h: 2, fontSize: 12 };

        return slide => slide.addText("One\nTwo", options);
    },
};

describe("options PptxGenJS 4.0.1 has written once", () => {
    test.each(Object.keys(NULLED_TEXT_PLACES))("%s: its null lineSpacing and lineSpacingMultiple leave the text as fresh options do", async place => {
        const build = NULLED_TEXT_PLACES[place];

        if (!build) {
            throw new Error(`no text place ${place}`);
        }

        // The text only: PptxGenJS also writes `line: {}` into the box, which draws an outline here (a separate gap).
        const text = (add: TextPlace) => {
            const presentation = new PdfLapas();

            add(presentation.addSlide());
            const object = presentation.getModel().slides[0]?.objects[0];

            return object?.kind === "text" ? object.text : undefined;
        };
        const written = build();
        const pptx = new PptxGenJSRuntime();

        written(pptx.addSlide());
        await pptx.write({ outputType: "nodebuffer" });
        const fresh = text(build());

        if (!fresh) {
            throw new Error(`${place} made no text`);
        }

        expect(text(written)).toEqual(fresh);
    });

    test("PptxGenJS writes null line spacing into the options it is given", () => {
        const options: PptxGenJS.TextPropsOptions = { x: 1, y: 1, w: 4, h: 2 };

        new PptxGenJSRuntime().addSlide().addText("Text", options);
        expect(options).toMatchObject({ lineSpacing: null, lineSpacingMultiple: null });
    });

    test("a null run or box lineSpacing is unset, so the line keeps its single height", () => {
        // `as`: PptxGenJS's types leave out the null it writes itself.
        const unset = { lineSpacing: null, lineSpacingMultiple: null } as unknown as PptxGenJS.TextPropsOptions;
        const single = normalizeText("Text", { fontSize: 12 }).paragraphs[0];

        expect(normalizeText("Text", { fontSize: 12, ...unset }).paragraphs[0]).toEqual(single!);
        expect(normalizeText([{ text: "Text", options: unset }], { fontSize: 12 }).paragraphs[0]).toEqual(single!);
        // A null run value inherits the box's, as PptxGenJS's `run.lineSpacing || box.lineSpacing` does.
        expect(normalizeText([{ text: "Text", options: unset }], { fontSize: 12, lineSpacing: 20 }).paragraphs[0]?.lineBox.height).toBeCloseTo(pointsToPixels(pt(20)));
        for (const target of ["libreoffice", "powerpoint"] as const) {
            expect(normalizeText("Text", { fontSize: 12, ...unset }, target).paragraphs[0]?.lineBox).toEqual(normalizeText("Text", { fontSize: 12 }, target).paragraphs[0]!.lineBox);
        }
    });
});

// PptxGenJS 4.0.1 writes an empty run, or the empty line between two line feeds, as an <a:p> with only <a:endParaRPr>;
// PowerPoint and LibreOffice draw it one line at the size written there.
describe("paragraphs without a run", () => {
    const heading = { text: "Heading", options: { fontSize: 12, bold: true, breakLine: true } };
    const body = { text: "Body", options: { fontSize: 12 } };
    const CASES: ReadonlyArray<{ name: string; runs: PptxGenJS.TextProps[]; options: PptxGenJS.TextPropsOptions; size: number }> = [
        // The box's or cell's fontSize, not the 12pt runs around it.
        { name: "line feeds, 8pt parent", runs: [{ text: "Heading\n\nBody", options: { fontSize: 12 } }], options: { fontSize: 8 }, size: 8 },
        { name: "empty run, 8pt parent", runs: [heading, { text: "", options: { breakLine: true } }, body], options: { fontSize: 8 }, size: 8 },
        // The empty run's own size is never written: the parent's comes first.
        { name: "empty run of its own 20pt, 8pt parent", runs: [heading, { text: "", options: { breakLine: true, fontSize: 20 } }, body], options: { fontSize: 8 }, size: 8 },
        // Without one, the first run size PptxGenJS met so far, set on the shared options (genXmlTextBody step 6 E).
        { name: "empty run of its own 20pt, no parent size", runs: [heading, { text: "", options: { breakLine: true, fontSize: 20 } }, body], options: {}, size: 12 },
        { name: "leading empty run of its own 20pt", runs: [{ text: "", options: { breakLine: true, fontSize: 20 } }, body], options: {}, size: 20 },
        // Nothing written: the default size.
        { name: "leading empty run, no size", runs: [{ text: "", options: { breakLine: true } }, body], options: {}, size: PPTX_DEFAULTS.text.fontSizePt },
    ];

    test("take the size PptxGenJS writes on the paragraph mark, in a text box", async () => {
        for (const { name, runs, options, size } of CASES) {
            // The `sz` PptxGenJS writes on the `<a:endParaRPr>` of the first run-less `<a:p>` of a text box, in points.
            const pptx = new PptxGenJSRuntime();

            pptx.addSlide().addText(structuredClone(runs), { x: 1, y: 1, w: 4, h: 2, ...options });
            const zip = await JSZip.loadAsync((await pptx.write({ outputType: "nodebuffer" })) as Buffer);
            const xml = (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
            const runless = xml.split("<a:p>").find(paragraph => paragraph.includes("<a:endParaRPr") && !paragraph.includes("<a:r>"));
            const written = runless?.match(/<a:endParaRPr[^>]* sz="(\d+)"/)?.[1];

            expect({ name, size: written === undefined ? PPTX_DEFAULTS.text.fontSizePt : Number(written) / 100 }).toEqual({ name, size });
            for (const target of ["libreoffice", "powerpoint"] as const) {
                const empty = normalizeText(structuredClone(runs), options, target).paragraphs.find(paragraph => paragraph.runs.every(run => !run.text));

                expect({ name, target, size: empty?.runs[0]?.fontSize }).toEqual({ name, target, size: pointsToPixels(pt(size)) });
                // One single line of that size: 1.2x, the line box the HTML writes as line-height.
                expect(empty?.lineBox.height).toBeCloseTo(pointsToPixels(pt(1.2 * size)), 9);
            }
        }
    });

    test("take the size PptxGenJS writes on the paragraph mark, in a table cell", () => {
        const cell = (runs: PptxGenJS.TextProps[], table: PptxGenJS.TableProps) => {
            const text = normalizeTable([[{ text: structuredClone(runs) as PptxGenJS.TableCell[] }]], { x: 1, y: 1, w: 4, ...table }, PAGE_SIZES.SCREEN_16X9.landscape).rows[0]?.cells[0]?.text;

            return text?.paragraphs.map(paragraph => paragraph.lineBox.height);
        };
        const lines = (...points: number[]) => points.map(size => expect.closeTo(pointsToPixels(pt(1.2 * size)), 9));

        // A table fontSize reaches the cell's <a:endParaRPr>; autoPage rebuilds the runs and keeps it.
        expect(cell([{ text: "Heading\n\nBody", options: { fontSize: 12 } }], { fontSize: 8 })).toEqual(lines(12, 8, 12));
        expect(cell([{ text: "Heading\n\nBody", options: { fontSize: 12 } }], { fontSize: 8, autoPage: true })).toEqual(lines(12, 8, 12));
        expect(cell([heading, { text: "", options: { breakLine: true, fontSize: 20 } }, body], { fontSize: 8 })).toEqual(lines(12, 8, 12));
        expect(cell([heading, { text: "", options: { breakLine: true } }, body], {})).toEqual(lines(12, 12, 12));
    });

    test("write the mark's line height into the HTML", () => {
        const presentation = new PdfLapas();

        presentation.addSlide().addText([{ text: "Heading\n\nBody", options: { fontSize: 12 } }], { x: 1, y: 1, w: 4, h: 2, fontSize: 8 });
        const heights = Array.from(renderedPage(presentation).querySelectorAll<HTMLElement>(".text-paragraph"), paragraph => parseFloat(paragraph.style.lineHeight));

        expect(heights.map(height => Number(height.toFixed(6)))).toEqual([19.2, 12.8, 19.2]);
    });
});
