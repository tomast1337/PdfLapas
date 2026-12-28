import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type PptxGenJS from "pptxgenjs";
import { createElement } from "react";
import { z } from "zod";
import { PdfLapas } from "../../packages/pptxgenjs/src/node";
import { inchesToPixels, inches, pixelsToInches, px } from "@pdflapas/model";
import { PPTX_DEFAULTS } from "../../packages/pptxgenjs/src/defaults";
import { registerReactComponent } from "../../packages/react/src/index";
import { CROP_TARGET } from "./thresholds";

type Presentation = PptxGenJS | PdfLapas;

const CURVED_SHAPES = ["curvedRightArrow", "curvedLeftArrow", "curvedUpArrow", "curvedDownArrow"] as const;
const CURVED_CASES = CURVED_SHAPES.flatMap((shape, index) => [
    { page: 17, name: shape, shape, x: 0.6 + index * 1.85, y: 1, w: 1.4, h: 2.1 },
    ...[
        { label: "wide", y: 0.95, w: 2, h: 0.7 },
        { label: "square", y: 2.05, w: 1.2, h: 1.2 },
        { label: "tall", y: 3.8, w: 0.7, h: 1.3 },
    ].map(size => ({ page: 18, name: `${shape}-${size.label}`, shape, x: 0.6 + index * 2.35, ...size })),
]);
const CIRCULAR_CASES: Array<{
    page: number;
    name: string;
    shape: PptxGenJS.SHAPE_NAME;
    x: number;
    y: number;
    w: number;
    h: number;
    options?: Pick<PptxGenJS.ShapeProps, "angleRange" | "arcThicknessRatio">;
}> = [
    ["arc", 0.55, 1],
    ["pie", 3.55, 1],
    ["chord", 6.55, 1],
    ["blockArc", 0.55, 3.15],
    ["donut", 3.55, 3.15],
    ["pieWedge", 6.55, 3.15],
].map(([shape, x, y]) => ({ page: 19, name: String(shape), shape: shape as PptxGenJS.SHAPE_NAME, x: Number(x), y: Number(y), w: 2.2, h: 1.45 }));

CIRCULAR_CASES.push(
    { page: 20, name: "arc-custom", shape: "arc", x: 0.6, y: 1.1, w: 2.2, h: 1.5, options: { angleRange: [30, 250] } },
    { page: 20, name: "pie-custom", shape: "pie", x: 3.9, y: 1.1, w: 2.2, h: 1.5, options: { angleRange: [210, 80] } },
    { page: 20, name: "blockArc-thin", shape: "blockArc", x: 0.6, y: 3.3, w: 2.2, h: 1.5, options: { angleRange: [25, 300], arcThicknessRatio: 0.2 } },
    { page: 20, name: "blockArc-thick", shape: "blockArc", x: 3.9, y: 3.3, w: 2.2, h: 1.5, options: { angleRange: [25, 300], arcThicknessRatio: 0.8 } },
);
const FLOWCHART_NAMES: PptxGenJS.SHAPE_NAME[] = [
    "flowChartAlternateProcess",
    "flowChartCollate",
    "flowChartConnector",
    "flowChartDecision",
    "flowChartDelay",
    "flowChartDisplay",
    "flowChartExtract",
    "flowChartInputOutput",
    "flowChartInternalStorage",
    "flowChartManualInput",
    "flowChartManualOperation",
    "flowChartMerge",
    "flowChartOffpageConnector",
    "flowChartOr",
    "flowChartPredefinedProcess",
    "flowChartPreparation",
    "flowChartProcess",
    "flowChartSort",
    "flowChartSummingJunction",
    "flowChartTerminator",
    "flowChartDocument",
    "flowChartMagneticDisk",
    "flowChartMagneticDrum",
    "flowChartMagneticTape",
    "flowChartMultidocument",
    "flowChartOfflineStorage",
    "flowChartOnlineStorage",
    "flowChartPunchedCard",
    "flowChartPunchedTape",
];
const FLOWCHART_CASES = FLOWCHART_NAMES.map((shape, index) => ({
    page: 21 + Math.floor(index / 10),
    name: shape,
    shape,
    x: 0.35 + (index % 5) * 1.95,
    y: index % 10 < 5 ? 1.05 : 3.15,
    w: 1.45,
    h: 1.25,
}));
const BRACE_BRACKET_NAMES: PptxGenJS.SHAPE_NAME[] = ["leftBrace", "rightBrace", "bracePair", "leftBracket", "rightBracket", "bracketPair"];
const BRACE_BRACKET_CASES = BRACE_BRACKET_NAMES.flatMap((shape, index) => [
    { page: 24, name: shape, shape, x: 0.45 + index * 1.55, y: 1.25, w: 1.05, h: 2.6 },
    { page: 25, name: `${shape}-wide`, shape, x: 0.4 + index * 1.6, y: 1, w: 1.25, h: 0.5 },
    { page: 25, name: `${shape}-square`, shape, x: 0.65 + index * 1.6, y: 2.15, w: 0.75, h: 0.75 },
    { page: 25, name: `${shape}-tall`, shape, x: 0.75 + index * 1.6, y: 3.55, w: 0.55, h: 1.35 },
]);
const RIBBON_SCROLL_NAMES: PptxGenJS.SHAPE_NAME[] = ["ribbon", "ribbon2", "ellipseRibbon", "ellipseRibbon2", "leftRightRibbon", "horizontalScroll", "verticalScroll"];
const RIBBON_SCROLL_CASES = RIBBON_SCROLL_NAMES.flatMap((shape, index) => [
    {
        page: 26,
        name: shape,
        shape,
        x: 0.4 + (index % 4) * 2.4,
        y: 0.95 + Math.floor(index / 4) * 2.1,
        w: 1.9,
        h: 1.25,
    },
    { page: 27 + Math.floor(index / 4), name: `${shape}-wide`, shape, x: 0.25 + (index % 4) * 2.375, y: 0.875, w: 2, h: 0.75 },
    { page: 27 + Math.floor(index / 4), name: `${shape}-square`, shape, x: 0.625 + (index % 4) * 2.375, y: 2, w: 1.125, h: 1.125 },
    { page: 27 + Math.floor(index / 4), name: `${shape}-tall`, shape, x: 0.75 + (index % 4) * 2.375, y: 3.375, w: 0.875, h: 1.5 },
]);
const ACTION_BUTTON_NAMES: PptxGenJS.SHAPE_NAME[] = [
    "actionButtonBackPrevious",
    "actionButtonBeginning",
    "actionButtonBlank",
    "actionButtonDocument",
    "actionButtonEnd",
    "actionButtonForwardNext",
    "actionButtonHelp",
    "actionButtonHome",
    "actionButtonInformation",
    "actionButtonMovie",
    "actionButtonReturn",
    "actionButtonSound",
];
const ACTION_BUTTON_CASES: Array<{
    page: number;
    name: string;
    shape: PptxGenJS.SHAPE_NAME;
    x: number;
    y: number;
    w: number;
    h: number;
}> = ACTION_BUTTON_NAMES.map((shape, index) => ({
    page: 29 + Math.floor(index / 6),
    name: shape,
    shape,
    x: 0.5 + (index % 3) * 3,
    y: index % 6 < 3 ? 1 : 3.25,
    w: 2.25,
    h: 1.5,
}));

for (const [index, shape] of (["actionButtonBackPrevious", "actionButtonHome", "actionButtonInformation", "actionButtonSound"] as PptxGenJS.SHAPE_NAME[]).entries()) {
    ACTION_BUTTON_CASES.push({ page: 31, name: `${shape}-wide`, shape, x: 0.25 + index * 2.375, y: 1, w: 2, h: 0.75 }, { page: 31, name: `${shape}-tall`, shape, x: 0.8125 + index * 2.375, y: 2.75, w: 0.875, h: 1.5 });
}

const SYMBOL_NAMES: PptxGenJS.SHAPE_NAME[] = ["plus", "mathPlus", "mathMinus", "mathEqual", "mathNotEqual", "mathMultiply", "mathDivide", "heart", "lightningBolt", "moon", "sun", "smileyFace", "noSmoking"];
const SYMBOL_CASES: Array<{
    page: number;
    name: string;
    shape: PptxGenJS.SHAPE_NAME;
    x: number;
    y: number;
    w: number;
    h: number;
}> = SYMBOL_NAMES.map((shape, index) => ({
    page: 32 + Math.floor(index / 8),
    name: shape,
    shape,
    x: 0.5 + (index % 4) * 2.375,
    y: index % 8 < 4 ? 1 : 3,
    w: 1.5,
    h: 1.5,
}));

for (const [index, shape] of (["mathPlus", "heart", "moon", "sun", "smileyFace", "noSmoking"] as PptxGenJS.SHAPE_NAME[]).entries()) {
    const page = 34 + Math.floor(index / 3);
    const column = index % 3;

    SYMBOL_CASES.push({ page, name: `${shape}-wide`, shape, x: 0.5 + column * 3.125, y: 1, w: 2.5, h: 0.75 }, { page, name: `${shape}-tall`, shape, x: 1.3125 + column * 3.125, y: 2.75, w: 0.875, h: 1.75 });
}

// The presets that were generated first (#42). Shapes generated later keep their crops on their family slides, so
// this grid, its crop names and the WASM baseline keys stay where they were; leftRightUpArrow and star4 already
// have crops on the arrow and star slides.
const GENERATED_PRESET_GRID_NAMES: PptxGenJS.SHAPE_NAME[] = [
    "accentBorderCallout1",
    "accentBorderCallout2",
    "accentBorderCallout3",
    "accentCallout1",
    "accentCallout2",
    "accentCallout3",
    "bevel",
    "borderCallout1",
    "borderCallout2",
    "borderCallout3",
    "callout1",
    "callout2",
    "callout3",
    "can",
    "chartPlus",
    "chartStar",
    "chartX",
    "chevron",
    "circularArrow",
    "cloud",
    "cloudCallout",
    "corner",
    "cornerTabs",
    "cube",
    "diagStripe",
    "doubleWave",
    "folderCorner",
    "frame",
    "funnel",
    "gear6",
    "gear9",
    "halfFrame",
    "homePlate",
    "irregularSeal1",
    "irregularSeal2",
    "leftCircularArrow",
    "leftRightCircularArrow",
    "plaque",
    "plaqueTabs",
    "round1Rect",
    "round2DiagRect",
    "round2SameRect",
    "snip1Rect",
    "snip2DiagRect",
    "snip2SameRect",
    "snipRoundRect",
    "squareTabs",
    "teardrop",
    "wave",
    "wedgeEllipseCallout",
    "wedgeRectCallout",
    "wedgeRoundRectCallout",
];
const GENERATED_PRESET_CASES = GENERATED_PRESET_GRID_NAMES.map((shape, index) => ({
    page: 36 + Math.floor(index / 8),
    name: shape,
    shape,
    x: 0.5 + (index % 4) * 2.375,
    y: index % 8 < 4 ? 1 : 3,
    w: 1.5,
    h: 1.5,
}));
const GENERATED_ASPECT_NAMES = ["bevel", "can", "circularArrow", "cloud", "doubleWave", "gear6", "gear9", "leftRightCircularArrow", "wedgeEllipseCallout"] as const;
const GENERATED_ASPECT_CASES = GENERATED_ASPECT_NAMES.flatMap((shape, index) => {
    const page = 43 + Math.floor(index / 3);
    const column = index % 3;
    const baseX = 0.4 + column * 3.2;

    return [
        { page, name: `${shape}-wide`, shape, x: baseX, y: 1, w: 2.5, h: 0.75 },
        { page, name: `${shape}-tall`, shape, x: baseX + 0.8, y: 2.75, w: 0.9, h: 1.65 },
    ];
});
const TABLE_CASES = [
    { page: 46, name: "table-sizing-spans", x: 0.5, y: 1, w: 9, h: 2.65 },
    // A merged cell taller than its rows lengthens its last row only (render/table.ts mergedCellEnds).
    { page: 46, name: "table-merged-row-grow", x: 0.4, y: 3.9, w: 4.6, h: 1.65 },
    { page: 47, name: "table-inheritance", x: 0.5, y: 1, w: 4.25, h: 3.15 },
    { page: 47, name: "table-cell-options", x: 5.25, y: 1, w: 4.25, h: 3.15 },
] as const;
const PAGINATION_CASES = [
    { page: 48, name: "table-pagination-first", x: 0.5, y: 1, w: 9, h: 4 },
    { page: 49, name: "table-pagination-second", x: 0.5, y: 0.75, w: 9, h: 4.5 },
    { page: 50, name: "table-pagination-third", x: 0.5, y: 0.75, w: 9, h: 1.5 },
] as const;
const HTML_TABLE_CASES = [
    { page: 51, name: "table-html-first", x: 0.5, y: 0.75, w: 9, h: 4.375 },
    { page: 52, name: "table-html-second", x: 0.5, y: 0.5, w: 9, h: 4.625 },
] as const;
const SHAPED_TEXT_CASES = [
    { page: 53, name: "text-diamond", shape: "diamond", text: "Decision", x: 0.65, y: 1.2, w: 1.8, h: 1.4 },
    { page: 53, name: "text-hexagon", shape: "hexagon", text: "Process", x: 3.0, y: 1.2, w: 1.8, h: 1.4 },
    { page: 53, name: "text-right-arrow", shape: "rightArrow", text: "Next", x: 5.35, y: 1.2, w: 1.8, h: 1.4 },
    { page: 53, name: "text-cloud", shape: "cloud", text: "Idea", x: 7.7, y: 1.2, w: 1.8, h: 1.4 },
] as const;
// Flipped text under the shaped text (#627): PowerPoint and LibreOffice flip the shape and its text area, never the
// glyphs, so flipH text reads as written and flipV text turns 180 degrees, both flips together being a 180-degree turn.
const FLIPPED_TEXT_CASES = [
    { page: 53, name: "flipped-text-box-flip-h", shape: "rect", flip: { flipH: true }, x: 0.65, y: 3.4, w: 1.8, h: 1.2 },
    { page: 53, name: "flipped-text-box-flip-v", shape: "rect", flip: { flipV: true }, x: 3.0, y: 3.4, w: 1.8, h: 1.2 },
    { page: 53, name: "flipped-text-arrow-flip-h", shape: "rightArrow", flip: { flipH: true }, x: 5.35, y: 3.4, w: 1.8, h: 1.2 },
    { page: 53, name: "flipped-text-arrow-flip-v-rotated", shape: "rightArrow", flip: { flipV: true, rotate: 30 }, x: 7.7, y: 3.4, w: 1.8, h: 1.2 },
] as const;
// Baseline placement and line pitch of plain text boxes (#49): the paragraph slide's title and its
// single and exact line spacing paragraphs with paragraph spacing, and two lines at 1.5x spacing
// (LibreOffice puts the extra leading above each baseline).
const TEXT_CASES = [
    { page: 4, name: "text-title", x: 0.5, y: 0.2, w: 9, h: 0.5 },
    { page: 4, name: "text-paragraph-spacing", x: 0.75, y: 1, w: 8.5, h: 2.1 },
    { page: 4, name: "text-line-spacing-multiple", x: 0.75, y: 4.95, w: 8.5, h: 0.6 },
] as const;
// Every line head type at both ends of a 45 degree line, from a 1pt line (below LibreOffice's 0.7 mm sizing
// floor) and a 4.5pt one. The diagonal keeps triangle-like heads inside the box, so the WASM deck's
// per-object crops see them whole; these regions pad the box for the centred oval and diamond.
const ARROW_HEAD_TYPES = ["none", "triangle", "stealth", "diamond", "oval", "arrow"] as const;
const ARROW_HEAD_CASES = [1, 4.5].flatMap((widthPt, row) => ARROW_HEAD_TYPES.map((type, index) => ({ page: 60, name: `arrowhead-${type}-${widthPt}pt`, type, widthPt, x: 1 + index * 1.5, y: 1.5 + row * 2, w: 0.5, h: 0.5 })));
// A vertical line is a zero-width shape: PptxGenJS writes <a:ext cx="0">, PowerPoint and LibreOffice draw the stroke.
const VERTICAL_LINE_CASE = { page: 60, name: "line-zero-width", x: 9.5, y: 1.5, w: 0, h: 2.5 } as const;

// populateTextOptionsFixture(): text options PptxGenJS reads only in some combinations, one slide per
// group. Each case is a text box with a short text and a crop (padded for strokes and arrowheads), on whole
// pixels at 96 dpi so the crop scores the option rather than where each rasterizer snaps a fractional edge; its
// label sits above the crop.
type TextOptionCase = {
    name: string;
    label: string;
    text: string | PptxGenJS.TextProps[];
    options: PptxGenJS.TextPropsOptions & { x: number; y: number; w: number; h?: number };
    /** Crop padding around the box in inches (default 0.15); the label sits 0.3in above the crop. */
    pad?: number;
};
const BULLET_RUNS: PptxGenJS.TextProps[] = [
    { text: " ", options: { bullet: { code: "2022" } } },
    { text: "Item", options: { bullet: true, breakLine: true } },
    { text: "Next", options: {} },
];
/**
 * Kerning-sensitive wrapping: each box is between the kerned and the unkerned width of KERNING_TEXT in Arial
 * (Liberation Sans), margin 0. LibreOffice and Chromium kern every run, so the line fits. PowerPoint kerns only from
 * the inherited `kern="1200"` (12pt), so at 8 and 10pt "Yay" wraps: tests/renderingTarget.test.ts checks the
 * PowerPoint target, which LibreOffice references cannot score.
 */
const KERNING_TEXT = "AVATAR WAVY Tower Toy Yay";

export const KERNING_CASES = [
    { fontSize: 8, w: 1.54 },
    { fontSize: 10, w: 1.92 },
    { fontSize: 14, w: 2.69 },
].map(({ fontSize, w }, index) => ({
    name: `text-kerning-${fontSize}pt`,
    label: `${fontSize}pt: fits kerned, wraps unkerned`,
    text: KERNING_TEXT,
    options: { x: 0.75 + index * 3.125, y: 1.25, w, h: 0.75, fontSize, margin: 0, valign: "top" as const, fill: { color: "F2F2F2" } },
}));
/**
 * A line exactly as wide as its text area: Arial (Liberation Sans) 24pt "mmmm mmmm" is 222.140625px from its
 * advances, inside 0.1in (9.6px) insets whose px carry float noise. Chromium, PowerPoint and LibreOffice keep it on
 * one line; WASM wrapped "mmmm" (#288).
 */
const EXACT_FIT_CASE = {
    name: "text-exact-fit-inset",
    label: "line exactly as wide as the text area, 0.1in insets",
    text: "mmmm mmmm",
    options: { x: 0.75, y: 3, w: pixelsToInches(px(222.140625 + 2 * 9.6)), h: 0.75, fontSize: 24, margin: 7.2, valign: "top" as const, fill: { color: "F2F2F2" } },
};
const TEXT_OPTION_SLIDES: readonly { title: string; cases: readonly TextOptionCase[] }[] = [
    {
        // PptxGenJS 4.0.1 reads a string `line` and lineSize/lineDash/lineHead/lineTail only for shape "line".
        title: "Text outlines: deprecated line options",
        cases: [
            { name: "text-line-deprecated-ignored", label: "line object; lineSize 6 and lineDash ignored", text: "Outline", options: { x: 0.5, y: 1.25, w: 4, h: 0.75, line: { color: "C00000", width: 2 }, lineSize: 6, lineDash: "dash" } },
            { name: "text-line-hairline", label: "line object without width: hairline", text: "Hairline", options: { x: 5.5, y: 1.25, w: 4, h: 0.75, line: { color: "2F5597" } } },
            { name: "text-line-string-ignored", label: "string line on a text box: no outline", text: "None", options: { x: 0.5, y: 2.75, w: 4, h: 0.75, fill: { color: "F2F2F2" }, line: "C00000" as unknown as PptxGenJS.ShapeLineProps, lineSize: 3 } },
            {
                name: "text-line-shape-line-deprecated",
                label: "shape line: lineSize, lineDash, lineHead, lineTail",
                text: "",
                options: { x: 0.5, y: 4.25, w: 4, h: 0.75, shape: "line", line: { color: "2F5597" }, lineSize: 4, lineDash: "dash", lineHead: "triangle", lineTail: "oval" },
            },
            { name: "text-line-shape-line-string", label: "shape line: string line and lineSize", text: "", options: { x: 5.5, y: 4.25, w: 4, h: 0.75, shape: "line", line: "C00000" as unknown as PptxGenJS.ShapeLineProps, lineSize: 3 } },
        ],
    },
    {
        // `inset` is inches on all four sides unless `margin` is given; rectRadius is the roundRect corner in inches, 0 the preset's 1/6.
        title: "Text insets and rounded corners",
        cases: [
            { name: "text-inset", label: "inset 0.5 (inches)", text: "Inset", options: { x: 0.5, y: 1.25, w: 4, h: 1.25, inset: 0.5, valign: "top", fill: { color: "F2F2F2" } } },
            { name: "text-inset-margin", label: "inset 0.5 and margin 0: margin wins", text: "Margin", options: { x: 5.5, y: 1.25, w: 4, h: 1.25, inset: 0.5, margin: 0, valign: "top", fill: { color: "F2F2F2" } } },
            { name: "text-roundrect-corner", label: "roundRect, rectRadius 0.4, margin 0", text: "Corner", options: { x: 0.5, y: 3.5, w: 4, h: 1.25, shape: "roundRect", rectRadius: 0.4, margin: 0, valign: "top", fill: { color: "D9E2F3" } } },
            { name: "text-roundrect-zero", label: "roundRect, rectRadius 0: preset corner", text: "", options: { x: 5.5, y: 3.5, w: 4, h: 1.25, shape: "roundRect", rectRadius: 0, fill: { color: "D9E2F3" } } },
        ],
    },
    {
        // Text in a shape is laid out in the preset's ECMA-376 text rectangle; the outline is centred on the geometry.
        title: "Text in preset shapes",
        cases: [
            { name: "text-shape-ellipse", label: "ellipse, margin 0, top left", text: "Ellipse", options: { x: 0.5, y: 1.25, w: 4, h: 1.25, shape: "ellipse", margin: 0, valign: "top", fill: { color: "D9E2F3" } } },
            { name: "text-shape-can", label: "can, margin 0, top left", text: "Can", options: { x: 5.5, y: 1.25, w: 4, h: 1.25, shape: "can", margin: 0, valign: "top", fill: { color: "D9E2F3" } } },
            { name: "text-shape-stroke", label: "roundRect with a 6pt line", text: "Stroke", options: { x: 0.5, y: 3.5, w: 4, h: 1.25, shape: "roundRect", line: { color: "2F5597", width: 6 }, fill: { color: "D9E2F3" } } },
            { name: "text-shape-line-heads", label: "shape line with oval and triangle heads", text: "", options: { x: 5.5, y: 3.5, w: 4, h: 1.25, shape: "line", line: { color: "C00000", width: 3, beginArrowType: "oval", endArrowType: "triangle" } } },
        ],
    },
    {
        // PptxGenJS 4.0.1 genXmlTextBody: with `align` set only an align change starts a paragraph, so bullet runs join
        // the open one; without it each bullet run starts a paragraph. (A run joining a bullet paragraph without align
        // would make PptxGenJS write a second <a:pPr> in it, which LibreOffice and PowerPoint read differently.)
        title: "Paragraphs from bullet runs",
        cases: [
            { name: "text-bullet-runs-align", label: "bullet runs, align left: two paragraphs", text: BULLET_RUNS, options: { x: 0.5, y: 1.25, w: 4, h: 1.25, align: "left", valign: "top", fill: { color: "F2F2F2" } } },
            { name: "text-bullet-runs", label: "bullet runs, no align: two paragraphs", text: BULLET_RUNS.slice(0, 2), options: { x: 5.5, y: 1.25, w: 4, h: 1.25, valign: "top", fill: { color: "F2F2F2" } } },
        ],
    },
    {
        // PptxGenJS writes no clip: PowerPoint and LibreOffice draw text past a box too small for it, from the anchor.
        title: "Text past its box",
        cases: (["top", "middle", "bottom"] as const).map((valign, index) => ({
            name: `text-overflow-${valign}`,
            label: `three lines in a 0.3in box, valign ${valign}`,
            text: "First line\nSecond line\nThird line",
            options: { x: 0.75 + index * 3.125, y: 2.5, w: 2.25, h: 0.3, valign, fill: { color: "F2F2F2" } },
            pad: 0.6,
        })),
    },
    {
        // PptxGenJS writes cy="0" without `h`. Shorter than its insets, the text area collapses onto the box's
        // midline (PowerPoint; LibreOffice with equal insets) and the text is drawn from there by its anchor.
        title: "Text boxes without a height",
        cases: [
            { name: "text-no-height", label: "no h: middle on y", text: "No height", options: { x: 0.75, y: 2.5, w: 2.25 }, pad: 0.5 },
            { name: "text-zero-height-top", label: "h 0, valign top: below y", text: "Zero, top", options: { x: 3.875, y: 2.5, w: 2.25, h: 0, valign: "top" }, pad: 0.5 },
            { name: "text-thin-bottom", label: "h 0.05, valign bottom: above the midline", text: "Thin, bottom", options: { x: 7, y: 2.5, w: 2.25, h: 0.05, valign: "bottom" }, pad: 0.5 },
        ],
    },
    {
        // PowerPoint and LibreOffice leave the last paragraph's space after out of the text height, so it does not
        // lift bottom- or middle-anchored text; the space after the first of two paragraphs still separates them.
        title: "Space after the last paragraph",
        cases: [
            ...(["top", "middle", "bottom"] as const).map((valign, index) => ({
                name: `text-last-space-after-${valign}`,
                label: `paraSpaceAfter 24, valign ${valign}`,
                text: [{ text: "Last paragraph", options: { paraSpaceAfter: 24 } }],
                options: { x: 0.75 + index * 3.125, y: 1.25, w: 2.25, h: 1.25, valign, fill: { color: "F2F2F2" } },
            })),
            {
                name: "text-last-space-after-two",
                label: "two paragraphs, paraSpaceAfter 12 each, valign bottom",
                text: [
                    { text: "First", options: { paraSpaceAfter: 12, breakLine: true } },
                    { text: "Second", options: { paraSpaceAfter: 12 } },
                ],
                options: { x: 0.75, y: 3.5, w: 2.25, h: 1.25, valign: "bottom", fill: { color: "F2F2F2" } },
            },
        ],
    },
    { title: "Kerning-sensitive wrapping", cases: [...KERNING_CASES, EXACT_FIT_CASE] },
    {
        // PptxGenJS 4.0.1 writes `underline.style` as <a:rPr u="...">; the HTML carries it as text-decoration-style.
        title: "Underline styles",
        cases: (["sng", "dbl", "heavy", "dotted", "dottedHeavy", "dash", "dashLong", "dotDash", "dotDotDash", "wavy", "wavyDbl", "wavyHeavy"] as const).map((style, index) => ({
            name: `text-underline-${style}`,
            label: `underline style ${style}`,
            text: "Underline gjy",
            options: { x: 0.5 + (index % 3) * 3.125, y: 1.25 + Math.floor(index / 3) * 1.05, w: 2.75, h: 0.5, fontSize: 20, margin: 0, valign: "top", underline: { style, color: "2F5597" } },
        })),
    },
    {
        // OOXML gives a strike no colour (<a:uFill> is the underline's): PowerPoint and LibreOffice draw it in the text colour (#470).
        title: "Underline colour with a strike",
        cases: (["sngStrike", "dblStrike"] as const).map((strike, index) => ({
            name: `text-underline-colour-${strike}`,
            label: `red underline, ${strike}, blue text`,
            text: "Lorem ipsum",
            options: { x: 0.5 + index * 5, y: 1.25, w: 4, h: 0.75, fontSize: 32, margin: 0, valign: "top", color: "0000FF", strike, underline: { style: "sng", color: "FF0000" } },
        })),
    },
    {
        // The heavy dash types, `words`, a struck run alone, and underlines that cross runs of another colour or size
        // (#396, #397, #489): LibreOffice 26.2 keeps each run's band and restarts a dash pattern with each run.
        title: "Underline types across runs",
        cases: [
            // `as`: PptxGenJS 4.0.1's types spell dotDashHeavy "dotDashHeave" and leave out words; its runtime writes u="<style>" as given.
            ...(["dashHeavy", "dashLongHeavy", "dotDashHeavy", "dotDotDashHeavy", "words"] as const).map((style, index): TextOptionCase => ({
                name: `text-underline-${style}`,
                label: `underline style ${style}`,
                text: "Lorem ipsum gjy",
                options: { x: 0.5 + (index % 3) * 3.125, y: 1.25 + Math.floor(index / 3) * 1.05, w: 2.75, h: 0.5, fontSize: 20, margin: 0, valign: "top", underline: { style: style as "dashHeavy", color: "2F5597" } },
            })),
            {
                name: "text-underline-dblStrike-alone",
                label: "dblStrike, 24pt",
                text: "Lorem ipsum",
                options: { x: 6.75, y: 2.3, w: 2.75, h: 0.5, fontSize: 24, margin: 0, valign: "top", strike: "dblStrike" },
            },
            {
                name: "text-underline-across-runs",
                label: "dash and wavy across a colour change and a 32pt run",
                text: [
                    { text: "Lorem ", options: { underline: { style: "dash" } } },
                    { text: "ipsum ", options: { color: "C00000", underline: { style: "dash" } } },
                    { text: "dolor ", options: { underline: { style: "wavy" } } },
                    { text: "sit", options: { fontSize: 32, underline: { style: "wavy" } } },
                ],
                options: { x: 0.5, y: 3.5, w: 6, h: 0.75, fontSize: 20, margin: 0, valign: "top" },
            },
            {
                name: "text-underline-strike-48",
                label: "48pt dbl underline and sngStrike",
                text: "Lorem",
                options: { x: 6.75, y: 3.35, w: 3, h: 1, fontSize: 48, margin: 0, valign: "top", strike: "sngStrike", underline: { style: "dbl" } },
            },
        ],
    },
];
const TEXT_OPTION_CASES = TEXT_OPTION_SLIDES.flatMap(({ cases }, index) => cases.map(({ name, options: { x, y, w, h = 0 }, pad = 0.15 }) => ({ page: 63 + index, name, x: x - pad, y: y - pad, w: w + 2 * pad, h: h + 2 * pad })));

export const TEXT_OPTION_PAGES = TEXT_OPTION_SLIDES.length;

// populateTableOptionsFixture(): one slide of table options, after the text-option slides. Each region is the
// table's area (in inches), tall enough for the rows it grows.
const TABLE_OPTION_CASES = [
    { name: "table-row-grow", x: 0.5, y: 1.25, w: 4, h: 2 },
    { name: "table-height-grow", x: 5.5, y: 1.25, w: 4, h: 2 },
    { name: "table-border-no-type", x: 0.5, y: 3.75, w: 4, h: 0.75 },
    { name: "table-border-sides-no-type", x: 5.5, y: 3.75, w: 4, h: 0.75 },
    { name: "table-thin-border-rows", x: 0.5, y: 4.75, w: 4, h: 0.6 },
    { name: "table-thin-border-grid", x: 5.5, y: 4.75, w: 4, h: 0.6 },
] as const;

// The preset-aspect slides: presets whose OOXML geometry depends on the aspect ratio, drawn wide and tall
// where no other slide does, one slide per entry, after the table-option slide (#153).
// Up to four shapes per slide, each drawn wide and tall: the generated presets derive their guides from the short
// side (ss), so a square crop cannot show a guide taken from the wrong side.
const PRESET_ASPECT_SLIDES: ReadonlyArray<{ readonly title: string; readonly shapes: readonly PptxGenJS.SHAPE_NAME[] }> = [
    { title: "Arrows: aspect ratios", shapes: ["notchedRightArrow"] },
    { title: "Polygons: aspect ratios", shapes: ["parallelogram", "trapezoid", "nonIsoscelesTrapezoid", "octagon"] },
    { title: "Polygons: aspect ratios", shapes: ["heptagon", "decagon", "dodecagon"] },
    { title: "Stars: aspect ratios", shapes: ["star5", "star6", "star7", "star8"] },
    { title: "Stars: aspect ratios", shapes: ["star10", "star12", "star16", "star24"] },
    { title: "Stars: aspect ratios", shapes: ["star32"] },
];
const PRESET_ASPECT_CASES = PRESET_ASPECT_SLIDES.flatMap(({ shapes }, slideIndex) =>
    shapes.flatMap((shape, index) => {
        const page = 64 + TEXT_OPTION_PAGES + slideIndex;
        const x = 0.4 + (index % 2) * 4.7;
        const y = 0.9 + Math.floor(index / 2) * 2;

        return [
            { page, name: `${shape}-wide`, shape, x, y: y + 0.45, w: 2.5, h: 0.75 },
            { page, name: `${shape}-tall`, shape, x: x + 2.7, y, w: 0.9, h: 1.65 },
        ];
    }),
);

// The paragraph slide: paragraphs PptxGenJS groups from runs, the last parity slide. No WASM deck takes it,
// so its cases need no WASM baseline; the WASM renderer reads the same paragraphs from the HTML.
const PARAGRAPH_PAGE = 64 + TEXT_OPTION_PAGES + PRESET_ASPECT_SLIDES.length;
const PARAGRAPH_CASES = [
    { name: "text-cell-paragraph-grouping", x: 0.5, y: 1.25, w: 4, h: 0.5 },
    { name: "text-inner-line-feed", x: 5.5, y: 1.25, w: 4, h: 0.9 },
    { name: "text-bullet-wrap-level-0", x: 0.5, y: 2.75, w: 4, h: 1 },
    { name: "text-bullet-wrap-level-1", x: 5.5, y: 2.75, w: 4, h: 1 },
    { name: "text-number-leading-line-feed", x: 0.5, y: 4.25, w: 4, h: 1 },
    // Not paragraph cases: free spots on the last parity slide, which no WASM deck takes.
    { name: "table-rows-under-frame-height", x: 5.5, y: 4.25, w: 4, h: 1.2 },
    { name: "table-falsy-bold", x: 0.5, y: 2.1, w: 4, h: 0.35 },
    { name: "text-underline-string-forms", x: 5.5, y: 2.3, w: 4, h: 0.3 },
    // Beside the title, clear of the 0.15in crop padding of the cases below.
    { name: "emu-lengths", x: 5.5, y: 0.3, w: 4, h: 0.35 },
] as const;
const WRAPPING_TEXT = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore";
// The line-feed slide: runs ending with line feeds, on the slide after the paragraph slide; no WASM deck takes it.
const LINE_FEED_TAIL_CASE = { page: PARAGRAPH_PAGE + 1, name: "text-line-feed-tail-run", x: 0.5, y: 1, w: 4, h: 2.5 } as const;
// The line-feed slide too: paragraphs written without a run, at the size on their <a:endParaRPr>.
const EMPTY_PARAGRAPH_CASE = { page: PARAGRAPH_PAGE + 1, name: "text-empty-paragraph-mark", x: 5.5, y: 1, w: 4, h: 2.5 } as const;
// The line-feed slide too: run options two text boxes, and two tables, share.
const SHARED_RUN_OPTIONS_CASE = { page: PARAGRAPH_PAGE + 1, name: "text-shared-run-options", x: 0.5, y: 3.9, w: 9, h: 1.2 } as const;
// The custom-baseline slide: runs with a custom `baseline` at two sizes, on the slide after; no WASM deck takes it.
const CUSTOM_BASELINE_CASES = [
    { page: PARAGRAPH_PAGE + 2, name: "text-custom-baseline-20pt", fontSize: 20, x: 0.5, y: 1.25, w: 9, h: 1 },
    { page: PARAGRAPH_PAGE + 2, name: "text-custom-baseline-40pt", fontSize: 40, x: 0.5, y: 3, w: 9, h: 1.6 },
] as const;
// The line-feed slide too, beside the title: a `colW` shorter than the column count (#302).
const COLW_LENGTH_CASE = { page: PARAGRAPH_PAGE + 1, name: "table-colw-shorter-than-columns", x: 5.5, y: 0.3, w: 3, h: 0.3 } as const;

// The numbering slide: a numbered list whose scheme changes, on the slide after; no WASM deck takes it.
// A picture's inner shadow: PptxGenJS writes <a:innerShdw> well-formed, and LibreOffice 26.2 draws the bare picture, as
// the LibreOffice target writes it (drawsPictureInnerShadow); the PowerPoint target draws the shadow over it.
const IMAGE_INNER_SHADOW_CASE = { page: 11, name: "image-inner-shadow", x: 0.75, y: 4.3, w: 2, h: 1.3 } as const;
// A rotated picture and a rotated, flipped shape with an outer shadow, beside it: PptxGenJS writes rotWithShape="0", and
// LibreOffice 26.2 and PowerPoint cast it in slide space, on the left at angle 180 whatever the turn (#624).
const ROTATED_OUTER_SHADOW_CASE = { page: 11, name: "rotated-outer-shadow", x: 6.1, y: 3.75, w: 3.7, h: 1.65 } as const;
const NUMBER_SCHEME_CASE = { page: PARAGRAPH_PAGE + 3, name: "text-number-scheme-restart", x: 0.5, y: 1, w: 4, h: 1.8 } as const;
// The numbering slide: a numbered list over three indent levels, beside the scheme change.
const NUMBER_LEVELS_CASE = { page: PARAGRAPH_PAGE + 3, name: "text-number-nested-levels", x: 5.2, y: 1, w: 4, h: 1.8 } as const;
// The slide master pages (#446): the master's header band, logo, footer and slide number under each slide's own
// objects, its background on the first page and the slide's own on the second.
const MASTER_PAGE = PARAGRAPH_PAGE + 4;
const MASTER_CASES = [
    { page: MASTER_PAGE, name: "master-header-band-logo", x: 0.05, y: 0.05, w: 9.9, h: 0.75 },
    { page: MASTER_PAGE, name: "master-content-over-background", x: 0.5, y: 1.2, w: 9, h: 3.2 },
    { page: MASTER_PAGE, name: "master-footer-slide-number", x: 0.05, y: 4.9, w: 9.9, h: 0.65 },
    { page: MASTER_PAGE + 1, name: "master-own-background-content", x: 0.5, y: 1.2, w: 9, h: 3.2 },
    { page: MASTER_PAGE + 1, name: "master-footer-slide-number-2", x: 0.05, y: 4.9, w: 9.9, h: 0.65 },
    // Text filling the master's placeholders (#465): the title's 44pt centered titleStyle, the body placeholder's own
    // 20pt over the text's 30pt, and the bodyStyle's 32pt with 20% space before; all top-anchored. The next slide's
    // paragraphs of other sizes each take the 20% of their own largest run (#493).
    { page: MASTER_PAGE + 2, name: "master-placeholder-title", x: 0.45, y: 0.25, w: 9.1, h: 1.1 },
    { page: MASTER_PAGE + 2, name: "master-placeholder-body-own-size", x: 0.45, y: 1.45, w: 4.4, h: 3.6 },
    { page: MASTER_PAGE + 2, name: "master-placeholder-body-style", x: 5.15, y: 1.45, w: 4.4, h: 3.6 },
    { page: MASTER_PAGE + 3, name: "master-placeholder-body-mixed-sizes", x: 5.15, y: 1.45, w: 4.4, h: 3.6 },
    // One placeholder filled on both slides: the last fill's `valign` anchors both (#623).
    { page: MASTER_PAGE + 2, name: "master-placeholder-shared-anchor", x: 0.45, y: 5, w: 9.1, h: 0.6 },
    { page: MASTER_PAGE + 3, name: "master-placeholder-shared-anchor-last", x: 0.45, y: 5, w: 9.1, h: 0.6 },
    // The built-in "DEFAULT" master (#475): the slide starts with the slideNumber a slide's setter wrote last.
    { page: MASTER_PAGE + 4, name: "master-default-slide-number", x: 7.4, y: 4.5, w: 2.2, h: 1 },
] as const;

// These tight crops include the stroke but exclude labels and unused slide area.
/**
 * populateVerticalTextFixture()'s boxes, on the last page: a `vert` and a `vert270` box per anchor, two lines each, so
 * the order of the lines and the anchor across them show (#654). Default insets, which LibreOffice turns with the text
 * (#690).
 */
const VERTICAL_TEXT_PAGE = MASTER_PAGE + 47;
const VERTICAL_TEXT_CASES = (["vert", "vert270"] as const).flatMap((vert, turn) =>
    (["top", "middle", "bottom"] as const).map((valign, anchor) => ({ page: VERTICAL_TEXT_PAGE, name: `vertical-text-${vert}-${valign}`, vert, valign, x: 0.2 + (turn * 3 + anchor) * 1.6, y: 0.9, w: 1.4, h: 4.4 })),
);

/**
 * populateTranslucentShadowFixture()'s boxes, on the last page: translucent fills over shadows with a large blur and an
 * opacity below 1 (#639), so the share of the shadow seen through the fill is soft inside the box and the glyphs'
 * share is dimmed by the fill. The crops take the box and its shadow.
 */
const TRANSLUCENT_SHADOW_PAGE = VERTICAL_TEXT_PAGE + 1;
const TRANSLUCENT_SHADOW_CASES = [
    { name: "translucent-shadow-soft", x: 0.6, y: 1, w: 4, h: 1.6, fill: { color: "70AD47", transparency: 50 }, shadow: { type: "outer", color: "000000", opacity: 0.6, blur: 12, offset: 8, angle: 45 } },
    { name: "translucent-shadow-faint", x: 5.4, y: 1, w: 4, h: 1.6, fill: { color: "4472C4", transparency: 30 }, shadow: { type: "outer", color: "1F3864", opacity: 0.4, blur: 20, offset: 10, angle: 90 } },
    { name: "translucent-shadow-thin-fill", x: 0.6, y: 3.3, w: 4, h: 1.6, fill: { color: "ED7D31", transparency: 75 }, shadow: { type: "outer", color: "000000", opacity: 0.8, blur: 8, offset: 6, angle: 135 } },
    { name: "translucent-shadow-opaque-shadow", x: 5.4, y: 3.3, w: 4, h: 1.6, fill: { color: "FFC000", transparency: 50 }, shadow: { type: "outer", color: "000000", opacity: 1, blur: 16, offset: 8, angle: 45 } },
] as const satisfies readonly { name: string; x: number; y: number; w: number; h: number; fill: PptxGenJS.ShapeFillProps; shadow: PptxGenJS.ShadowProps }[];
/**
 * populateTranslucentShadowFixture()'s second slide (#724): glyphs whose shadow falls past the box, where the fill no
 * longer tints it, and text in shapes with translucent fills, whose glyph shadows fall under the shape and past its
 * curved edge. The crops take the box and its shadow.
 */
const TRANSLUCENT_SHADOW_EDGE_PAGE = TRANSLUCENT_SHADOW_PAGE + 1;
const TRANSLUCENT_SHADOW_EDGE_CASES = [
    { name: "translucent-shadow-past-edge", x: 0.6, y: 1, w: 4, h: 0.55, fill: { color: "4472C4", transparency: 30 }, shadow: { type: "outer", color: "000000", opacity: 1, blur: 3, offset: 16, angle: 90 } },
    { name: "translucent-shadow-past-edge-soft", x: 5.4, y: 1, w: 4, h: 0.55, fill: { color: "70AD47", transparency: 50 }, shadow: { type: "outer", color: "000000", opacity: 0.6, blur: 6, offset: 18, angle: 45 } },
    { name: "translucent-shadow-round-rect", x: 0.6, y: 3, w: 4, h: 0.7, shape: "roundRect", fill: { color: "ED7D31", transparency: 50 }, shadow: { type: "outer", color: "000000", opacity: 0.8, blur: 8, offset: 14, angle: 90 } },
    { name: "translucent-shadow-ellipse", x: 5.4, y: 3, w: 3.6, h: 1.3, shape: "ellipse", fill: { color: "FFC000", transparency: 50 }, shadow: { type: "outer", color: "000000", opacity: 1, blur: 6, offset: 16, angle: 90 } },
] as const satisfies readonly { name: string; x: number; y: number; w: number; h: number; shape?: "roundRect" | "ellipse"; fill: PptxGenJS.ShapeFillProps; shadow: PptxGenJS.ShadowProps }[];

export const PARITY_REGIONS = [
    ...CURVED_CASES,
    ...CIRCULAR_CASES,
    ...FLOWCHART_CASES,
    ...BRACE_BRACKET_CASES,
    ...RIBBON_SCROLL_CASES,
    ...ACTION_BUTTON_CASES,
    ...SYMBOL_CASES,
    ...GENERATED_PRESET_CASES,
    ...GENERATED_ASPECT_CASES,
    ...TABLE_CASES,
    ...PAGINATION_CASES,
    ...HTML_TABLE_CASES,
    ...SHAPED_TEXT_CASES,
    // A turned box reaches past its own corners: the crop takes the turned arrow whole.
    ...FLIPPED_TEXT_CASES.map(({ page, name, x, y, w, h }) => ({ page, name, x: x - 0.25, y: y - 0.4, w: w + 0.5, h: h + 0.8 })),
    // A text box without a fill casts its shadow from its glyphs (#626).
    { page: 7, name: "unfilled-text-shadow", x: 0.65, y: 3.05, w: 4.2, h: 1.1 },
    { page: 7, name: "translucent-text-shadow", x: 5.15, y: 3.05, w: 4.2, h: 1.1 },
    { page: 7, name: "shared-text-shadow", x: 0.65, y: 4.25, w: 8.7, h: 1 },
    ...TEXT_CASES,
    { page: 59, name: "html-react-component-bars", x: 1, y: 1, w: 6, h: 2 },
    { page: 12, name: "dashed-arrow-line", x: 6.55, y: 1.6, w: 2.6, h: 0 },
    IMAGE_INNER_SHADOW_CASE,
    ROTATED_OUTER_SHADOW_CASE,
    ...[...ARROW_HEAD_CASES, VERTICAL_LINE_CASE].map(({ page, name, x, y, w, h }) => ({ page, name, x: x - 0.1, y: y - 0.1, w: w + 0.2, h: h + 0.2 })),
    // populateSlidePropertiesFixture(): the slide numbers, own style and inherited one; its hidden slide prints no page.
    { page: 61, name: "slide-number-own-style", x: 7.5, y: 4.6, w: 2, h: 0.8 },
    { page: 62, name: "slide-number-inherited-style", x: 0.5, y: 1.2, w: 2.5, h: 1 },
    ...TEXT_OPTION_CASES,
    ...TABLE_OPTION_CASES.map(({ name, x, y, w, h }) => ({ page: 63 + TEXT_OPTION_PAGES, name, x: x - 0.15, y: y - 0.15, w: w + 0.3, h: h + 0.3 })),
    ...PRESET_ASPECT_CASES,
    ...PARAGRAPH_CASES.map(({ name, x, y, w, h }) => ({ page: PARAGRAPH_PAGE, name, x: x - 0.15, y: y - 0.15, w: w + 0.3, h: h + 0.3 })),
    { ...LINE_FEED_TAIL_CASE, x: LINE_FEED_TAIL_CASE.x - 0.15, y: LINE_FEED_TAIL_CASE.y - 0.15, w: LINE_FEED_TAIL_CASE.w + 0.3, h: LINE_FEED_TAIL_CASE.h + 0.3 },
    { ...EMPTY_PARAGRAPH_CASE, x: EMPTY_PARAGRAPH_CASE.x - 0.15, y: EMPTY_PARAGRAPH_CASE.y - 0.15, w: EMPTY_PARAGRAPH_CASE.w + 0.3, h: EMPTY_PARAGRAPH_CASE.h + 0.3 },
    { ...SHARED_RUN_OPTIONS_CASE, x: SHARED_RUN_OPTIONS_CASE.x - 0.15, y: SHARED_RUN_OPTIONS_CASE.y - 0.15, w: SHARED_RUN_OPTIONS_CASE.w + 0.3, h: SHARED_RUN_OPTIONS_CASE.h + 0.3 },
    ...CUSTOM_BASELINE_CASES.map(({ page, name, x, y, w, h }) => ({ page, name, x: x - 0.15, y: y - 0.15, w: w + 0.3, h: h + 0.3 })),
    ...[NUMBER_SCHEME_CASE, NUMBER_LEVELS_CASE].map(({ page, name, x, y, w, h }) => ({ page, name, x: x - 0.15, y: y - 0.15, w: w + 0.3, h: h + 0.3 })),
    { ...COLW_LENGTH_CASE, x: COLW_LENGTH_CASE.x - 0.15, y: COLW_LENGTH_CASE.y - 0.15, w: COLW_LENGTH_CASE.w + 0.3, h: COLW_LENGTH_CASE.h + 0.3 },
    ...MASTER_CASES,
    ...VERTICAL_TEXT_CASES.map(({ page, name, x, y, w, h }) => ({ page, name, x: x - 0.1, y: y - 0.1, w: w + 0.2, h: h + 0.2 })),
    ...TRANSLUCENT_SHADOW_CASES.map(({ name, x, y, w, h }) => ({ page: TRANSLUCENT_SHADOW_PAGE, name, x: x - 0.3, y: y - 0.3, w: w + 0.7, h: h + 0.7 })),
    ...TRANSLUCENT_SHADOW_EDGE_CASES.map(({ name, x, y, w, h }) => ({ page: TRANSLUCENT_SHADOW_EDGE_PAGE, name, x: x - 0.3, y: y - 0.3, w: w + 0.7, h: h + 0.7 })),
].map(({ page, name, x, y, w, h }) => ({
    page,
    name,
    threshold: CROP_TARGET,
    x: Math.floor(inchesToPixels(inches(x))) - 3,
    y: Math.floor(inchesToPixels(inches(y))) - 3,
    w: Math.ceil(inchesToPixels(inches(w))) + 7,
    h: Math.ceil(inchesToPixels(inches(h))) + 7,
}));

// A PNG as data, so toHtml() needs no file access: PptxGenJS writes a background picture without the
// SVG-to-PNG fallback it gives addImage(). tests/slide.test.ts covers the path form.
const SLIDE_BACKGROUND_DATA = `data:image/png;base64,${readFileSync(join(import.meta.dirname, "wasm", "images", "sample.png")).toString("base64")}`;

const SAMPLE_IMAGE_DATA = `data:image/svg+xml;base64,${Buffer.from(
    `
<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 400 200" preserveAspectRatio="none">
  <rect width="200" height="100" fill="#4472C4"/><rect x="200" width="200" height="100" fill="#ED7D31"/>
  <rect y="100" width="200" height="100" fill="#70AD47"/><rect x="200" y="100" width="200" height="100" fill="#FFC000"/>
  <circle cx="200" cy="100" r="42" fill="#FFFFFF" stroke="#17365D" stroke-width="10"/>
  <path d="M0 0L400 200M400 0L0 200" stroke="#17365D" stroke-width="6" opacity=".65"/>
</svg>`,
).toString("base64")}`;

const TALL_IMAGE_DATA = `data:image/svg+xml;base64,${Buffer.from(
    `
<svg xmlns="http://www.w3.org/2000/svg" width="200" height="400" viewBox="0 0 200 400" preserveAspectRatio="none">
  <rect width="100" height="200" fill="#5B9BD5"/><rect x="100" width="100" height="200" fill="#ED7D31"/>
  <rect y="200" width="100" height="200" fill="#70AD47"/><rect x="100" y="200" width="100" height="200" fill="#FFC000"/>
  <circle cx="100" cy="200" r="38" fill="#FFFFFF" stroke="#17365D" stroke-width="9"/>
</svg>`,
).toString("base64")}`;

/**
 * One shared fixture is rendered by both engines. Keep all options here within
 * the supported PptxGenJS surface so each visual difference is meaningful.
 */
export function populateParityFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addShape("rect", {
        x: 0,
        y: 0,
        w: 10,
        h: 0.75,
        fill: { color: "17365D" },
        line: { color: "17365D", transparency: 100 },
    });
    // Slide text from before the rename to PdfLapas, kept so the recorded HTML hashes and visual baselines hold.
    slide.addText("PuppeteerGen visual parity", {
        x: 0.5,
        y: 0.15,
        w: 9,
        h: 0.4,
        color: "FFFFFF",
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        margin: 0,
    });
    slide.addText("Same API calls, two renderers", {
        x: 0.75,
        y: 1.15,
        w: 8.5,
        h: 0.6,
        color: "17365D",
        fontFace: "Arial",
        fontSize: 26,
        bold: true,
        align: "center",
        valign: "middle",
        margin: 0,
    });
    slide.addText("Text positioning\nLine breaks and styling", {
        x: 0.75,
        y: 2.1,
        w: 3.8,
        h: 1.25,
        fontFace: "Arial",
        fontSize: 17,
        color: "363636",
        fill: { color: "D9EAF7" },
        margin: 8,
        valign: "middle",
    });
    slide.addShape("rect", {
        x: 5.45,
        y: 2.1,
        w: 3.8,
        h: 1.25,
        fill: { color: "E2F0D9" },
        line: { color: "70AD47", width: 1.5 },
    });
    slide.addText("Shape fill and border", {
        x: 5.45,
        y: 2.1,
        w: 3.8,
        h: 1.25,
        fontFace: "Arial",
        fontSize: 17,
        color: "375623",
        align: "center",
        valign: "middle",
        margin: 0,
    });

    const defaultsSlide = presentation.addSlide();

    defaultsSlide.addText("Mapped PptxGenJS defaults", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.6,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });

    defaultsSlide.addShape("rect", {
        x: 0.75,
        y: 1.15,
        w: 4,
        h: 1.25,
        fill: { color: "F2F2F2" },
        line: { color: "A6A6A6", width: 1 },
    });
    defaultsSlide.addText("Default inset and vertical alignment", {
        x: 0.75,
        y: 1.15,
        w: 4,
        h: 1.25,
    });

    defaultsSlide.addShape("rect", {
        x: 5.25,
        y: 1.15,
        w: 4,
        h: 1.25,
        fill: { color: "F2F2F2" },
        line: { color: "A6A6A6", width: 1 },
    });
    defaultsSlide.addText("Explicit zero margin", {
        x: 5.25,
        y: 1.15,
        w: 4,
        h: 1.25,
        margin: 0,
    });

    defaultsSlide.addTable(
        [
            [
                { text: "Default table inset", options: { fill: { color: "D9EAF7" } } },
                { text: "Default 12pt text", options: { fill: { color: "E2F0D9" } } },
            ],
        ],
        {
            x: 0.75,
            y: 3,
            w: 8.5,
            h: 1.1,
        },
    );

    const primitivesSlide = presentation.addSlide();

    primitivesSlide.background = { color: "F2F2F2" };
    primitivesSlide.color = "17365D";
    primitivesSlide.addText("Shared Phase 1 primitives", {
        x: 0.5,
        y: 0.25,
        w: 9,
        h: 0.6,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        margin: 0,
    });
    primitivesSlide.addText("Inherited slide color", {
        x: 0.75,
        y: 1.1,
        w: 3.5,
        h: 0.6,
        fontFace: "Arial",
        fontSize: 18,
        margin: 0,
    });
    primitivesSlide.addShape("rect", {
        x: 0.75,
        y: 2,
        w: 3.5,
        h: 1.5,
        fill: { color: "accent1", transparency: 15 },
        line: { color: "accent2", width: 2, dashType: "dash" },
        rotate: 5,
    });
    primitivesSlide.addShape("rect", {
        x: 5.5,
        y: 2,
        w: 3.5,
        h: 1.5,
        fill: { color: "E2F0D9" },
        line: { color: "70AD47", width: 1 },
        shadow: { type: "outer", color: "000000", opacity: 0.3, blur: 3, offset: 3, angle: 45 },
    });

    const paragraphsSlide = presentation.addSlide();

    paragraphsSlide.addText("Paragraph structure", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    paragraphsSlide.addText(
        [
            { text: "Left paragraph", options: { breakLine: true, align: "left", paraSpaceAfter: 8 } },
            { text: "Centered with exact spacing", options: { breakLine: true, align: "center", lineSpacing: 24 } },
            { text: "Right paragraph", options: { align: "right", paraSpaceBefore: 8 } },
        ],
        {
            x: 0.75,
            y: 1,
            w: 8.5,
            h: 2.1,
            fontFace: "Arial",
            fontSize: 18,
            color: "363636",
            fill: { color: "F2F2F2" },
            line: { color: "A6A6A6", width: 1 },
            margin: 8,
        },
    );
    paragraphsSlide.addText("Top\n\nEmpty paragraph preserved", {
        x: 1.5,
        y: 3.5,
        w: 7,
        h: 1.4,
        fontFace: "Arial",
        fontSize: 15,
        color: "44546A",
        align: "center",
        valign: "middle",
        margin: 0,
    });
    paragraphsSlide.addText([{ text: "Two lines at 1.5x line spacing:" }, { text: "the extra leading sits above each baseline", options: { softBreakBefore: true } }], {
        x: 0.75,
        y: 4.95,
        w: 8.5,
        h: 0.6,
        fontFace: "Arial",
        fontSize: 12,
        color: "363636",
        lineSpacingMultiple: 1.5,
        margin: 0,
    });

    const runsSlide = presentation.addSlide();

    runsSlide.addText("Mixed run typography", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    runsSlide.addText(
        [
            { text: "Bold ", options: { bold: true, color: "4472C4" } },
            { text: "italic ", options: { italic: true, color: "ED7D31" } },
            { text: "underlined ", options: { underline: { style: "sng", color: "70AD47" } } },
            { text: "highlighted", options: { highlight: "FFF2CC", breakLine: true } },
            { text: "strike ", options: { strike: true } },
            { text: "super", options: { superscript: true, fontSize: 13 } },
            { text: " and ", options: {} },
            { text: "sub", options: { subscript: true, fontSize: 13 } },
        ],
        {
            x: 0.75,
            y: 1.2,
            w: 8.5,
            h: 2.2,
            fontFace: "Arial",
            fontSize: 20,
            color: "363636",
            margin: 6,
            valign: "middle",
        },
    );
    // Slide text from before the rename to PdfLapas, kept so the recorded HTML hashes and visual baselines hold.
    runsSlide.addText([{ text: "PuppeteerGen link", options: { hyperlink: { url: "https://example.com" } } }], {
        x: 3,
        y: 4.1,
        w: 4,
        h: 0.6,
        fontFace: "Arial",
        fontSize: 17,
        align: "center",
        margin: 0,
    });

    const listsSlide = presentation.addSlide();

    listsSlide.addText("Bullets and numbering", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    listsSlide.addText(
        [
            { text: "Default bullet", options: { bullet: true, breakLine: true } },
            { text: "Custom pointer", options: { bullet: { characterCode: "25BA", indent: 24 }, breakLine: true } },
            { text: "Nested bullet", options: { bullet: true, indentLevel: 1 } },
        ],
        {
            x: 0.75,
            y: 1,
            w: 4,
            h: 3.5,
            fontFace: "Arial",
            fontSize: 18,
            color: "363636",
            margin: 6,
        },
    );
    listsSlide.addText(
        [
            { text: "Third", options: { bullet: { type: "number", numberType: "romanLcParenR", numberStartAt: 3 }, breakLine: true } },
            { text: "Fourth", options: { bullet: { type: "number", numberType: "romanLcParenR", numberStartAt: 3 }, breakLine: true } },
            { text: "Fifth", options: { bullet: { type: "number", numberType: "romanLcParenR", numberStartAt: 3 } } },
        ],
        {
            x: 5.25,
            y: 1,
            w: 4,
            h: 3.5,
            fontFace: "Arial",
            fontSize: 18,
            color: "363636",
            margin: 6,
        },
    );

    const effectsSlide = presentation.addSlide();

    effectsSlide.addText("Text and text-box effects", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    effectsSlide.addText("Rounded, filled, bordered, and shadowed", {
        x: 0.75,
        y: 1.15,
        w: 4,
        h: 1.5,
        fontFace: "Arial",
        fontSize: 17,
        color: "FFFFFF",
        bold: true,
        align: "center",
        valign: "middle",
        fill: { color: "4472C4" },
        line: { color: "17365D", width: 2 },
        shape: "roundRect",
        rectRadius: 0.2,
        shadow: { type: "outer", color: "000000", opacity: 0.25, blur: 3, offset: 3, angle: 45 },
        margin: 6,
    });
    effectsSlide.addText(
        [
            { text: "Transparent", options: { transparency: 35 } },
            // PptxGenJS writes no run shadow (#223): neither side draws this one.
            { text: " and outlined", options: { outline: { color: "ED7D31", size: 0.75 }, shadow: { type: "outer", color: "FF0000", blur: 3, offset: 3, angle: 45, opacity: 0.8 } } },
        ],
        {
            x: 5.25,
            y: 1.15,
            w: 4,
            h: 1.5,
            fontFace: "Arial",
            fontSize: 20,
            color: "17365D",
            align: "center",
            valign: "middle",
            margin: 4,
        },
    );
    // No fill: the box's shadow falls from its glyphs, as PowerPoint and LibreOffice draw it (#626).
    effectsSlide.addText("Shadowed glyphs, no fill", {
        x: 0.75,
        y: 3.15,
        w: 4,
        h: 0.9,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        shadow: { type: "outer", color: "000000", opacity: 0.5, blur: 2, offset: 3, angle: 45 },
        margin: 4,
    });
    // A translucent fill shows the glyphs' share of the box's shadow through it, dimmed (#626).
    effectsSlide.addText("Glyph shadow under the fill", {
        x: 5.25,
        y: 3.15,
        w: 4,
        h: 0.9,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        fill: { color: "70AD47", transparency: 50 },
        shadow: { type: "outer", color: "000000", opacity: 1, blur: 1, offset: 4, angle: 90 },
        margin: 4,
    });
    // A copy of one shadow per box: PptxGenJS converts a shadow object in place, so a second box given the same object
    // writes it out of range and LibreOffice draws none, where PdfLapas draws it as given (#633, tests/sharedShadow.test.ts).
    const sharedShadow = { type: "outer", color: "000000", opacity: 0.5, blur: 2, offset: 3, angle: 45 } as const;

    for (const [index, x] of [0.75, 5.25].entries()) {
        effectsSlide.addText(`Shared shadow ${index + 1}`, { x, y: 4.35, w: 4, h: 0.8, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", shadow: { ...sharedShadow }, margin: 4 });
    }

    const directionSlide = presentation.addSlide();

    directionSlide.addText("Rotation, direction, and RTL", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    directionSlide.addText("Rotated text", {
        x: 0.7,
        y: 1.5,
        w: 2.6,
        h: 1,
        rotate: -15,
        fontFace: "Arial",
        fontSize: 18,
        color: "4472C4",
        align: "center",
        margin: 0,
    });
    directionSlide.addText("VERTICAL", {
        x: 4.1,
        y: 1,
        w: 1.2,
        h: 3.5,
        vert: "vert",
        fontFace: "Arial",
        fontSize: 17,
        color: "ED7D31",
        align: "center",
        margin: 0,
    });
    directionSlide.addText("مرحبا بالعالم", {
        x: 6,
        y: 1.5,
        w: 3.2,
        h: 1.2,
        rtlMode: true,
        fontFace: "Arial",
        fontSize: 20,
        color: "375623",
        align: "right",
        margin: 4,
    });

    const overflowSlide = presentation.addSlide();

    overflowSlide.addText("Wrapping and overflow", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    overflowSlide.addText("This sentence wraps naturally inside a constrained text box.", {
        x: 0.75,
        y: 1.1,
        w: 2.5,
        h: 1.5,
        fontFace: "Arial",
        fontSize: 18,
        color: "363636",
        fill: { color: "D9EAF7" },
        margin: 6,
    });
    overflowSlide.addText("This sentence stays on one line and is clipped at the edge.", {
        x: 3.75,
        y: 1.1,
        w: 2.5,
        h: 1.5,
        wrap: false,
        fontFace: "Arial",
        fontSize: 18,
        color: "363636",
        fill: { color: "FCE4D6" },
        margin: 6,
    });
    overflowSlide.addText("Shrink this oversized text until it fits within the fixed box", {
        x: 6.75,
        y: 1.1,
        w: 2.5,
        h: 1.5,
        fit: "shrink",
        fontFace: "Arial",
        fontSize: 24,
        color: "363636",
        fill: { color: "E2F0D9" },
        margin: 6,
    });

    populateImageFixture(presentation);

    const coreShapesSlide = presentation.addSlide();

    coreShapesSlide.addText("Core SVG shape geometry", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    coreShapesSlide.addShape("rect", {
        x: 0.6,
        y: 1.05,
        w: 1.6,
        h: 1.15,
        fill: { color: "4472C4", transparency: 12 },
        line: { color: "17365D", width: 1.5 },
    });
    coreShapesSlide.addShape("roundRect", {
        x: 2.55,
        y: 1.05,
        w: 1.6,
        h: 1.15,
        rectRadius: 0.18,
        fill: { color: "ED7D31" },
        line: { color: "C65911", width: 1.5 },
    });
    coreShapesSlide.addShape("ellipse", {
        x: 4.5,
        y: 1.05,
        w: 1.6,
        h: 1.15,
        fill: { color: "70AD47" },
        line: { color: "375623", width: 1.5 },
    });
    coreShapesSlide.addShape("line", {
        x: 6.55,
        y: 1.6,
        w: 2.6,
        h: 0,
        // Crop "dashed-arrow-line" (issue #42), measured in the pinned image: Puppeteer 0.0571, WASM 0.0916.
        // - Both: LibreOffice stores the width in whole 1/100 mm (2.25pt -> 0.79 mm, 2.986px), so its 7-width
        //   dash period is 20.9px, not 21px: a 1px drift by the line end. Not copied, the OOXML says 28575 EMU.
        //   Emulating the rounding in a scratch build scored Puppeteer 0.0038, WASM 0.0343.
        // - WASM only: poppler's stroke adjustment snaps the dashes of an exactly horizontal stroke to whole
        //   pixels (every dash edge on .0). LibreOffice writes this line from y 289.814pt to 289.786pt, slightly
        //   sloped, which escapes the snap. Sloping the WASM PDF's line by the same 0.037px gives 0.0571, the
        //   Puppeteer score. Gated by tests/visual/wasm/baseline.json.
        line: { color: "4472C4", width: 2.25, dashType: "dash", beginArrowType: "oval", endArrowType: "triangle" },
        hyperlink: { url: "https://example.com", tooltip: "Shape link" },
    });
    coreShapesSlide.addText("Rectangle", { x: 0.6, y: 2.4, w: 1.6, h: 0.35, fontFace: "Arial", fontSize: 13, align: "center", margin: 0 });
    coreShapesSlide.addText("Rounded", { x: 2.55, y: 2.4, w: 1.6, h: 0.35, fontFace: "Arial", fontSize: 13, align: "center", margin: 0 });
    coreShapesSlide.addText("Ellipse", { x: 4.5, y: 2.4, w: 1.6, h: 0.35, fontFace: "Arial", fontSize: 13, align: "center", margin: 0 });
    coreShapesSlide.addText("Dashed arrow line", { x: 6.55, y: 2.4, w: 2.6, h: 0.35, fontFace: "Arial", fontSize: 13, align: "center", margin: 0 });
    coreShapesSlide.addShape("custGeom" as never, {
        x: 0.8,
        y: 3.25,
        w: 2.4,
        h: 1.55,
        points: [{ x: 0, y: 0.75 }, { x: 1.2, y: 0 }, { x: 2.4, y: 0.75 }, { x: 1.2, y: 1.5 }, { close: true }],
        fill: { color: "FFC000", transparency: 10 },
        line: { color: "BF9000", width: 1.5 },
    });
    coreShapesSlide.addShape("custGeom" as never, {
        x: 4,
        y: 3.25,
        w: 4.8,
        h: 1.55,
        points: [
            { x: 0, y: 1.2 },
            { x: 2.4, y: 0.2, curve: { type: "cubic", x1: 0.8, y1: -0.15, x2: 1.6, y2: 1.55 } },
            { x: 4.8, y: 1.2, curve: { type: "quadratic", x1: 3.6, y1: 0.1 } },
        ],
        fill: { type: "none" },
        line: { color: "7030A0", width: 2.25, dashType: "dashDot" },
    });

    const polygonShapesSlide = presentation.addSlide();

    polygonShapesSlide.addText("Polygon and star presets", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    const polygonShapes: Array<[PptxGenJS.SHAPE_NAME, number, number, string]> = [
        ["triangle", 0.55, 1, "4472C4"],
        ["rtTriangle", 2.35, 1, "5B9BD5"],
        ["diamond", 4.15, 1, "ED7D31"],
        ["parallelogram", 5.95, 1, "FFC000"],
        ["trapezoid", 7.75, 1, "70AD47"],
        ["pentagon", 0.55, 3.25, "4472C4"],
        ["hexagon", 2.35, 3.25, "5B9BD5"],
        ["octagon", 4.15, 3.25, "ED7D31"],
        ["star4", 5.95, 3.25, "FFC000"],
        ["star5", 7.75, 3.25, "70AD47"],
    ];

    for (const [shape, x, y, color] of polygonShapes) {
        polygonShapesSlide.addShape(shape, {
            x,
            y,
            w: 1.35,
            h: 1.35,
            fill: { color, transparency: 8 },
            line: { color: "44546A", width: 1.25 },
        });
        polygonShapesSlide.addText(shape, {
            x: x - 0.15,
            y: y + 1.5,
            w: 1.65,
            h: 0.3,
            fontFace: "Arial",
            fontSize: 11,
            color: "363636",
            align: "center",
            margin: 0,
        });
    }

    const arrowShapesSlide = presentation.addSlide();

    arrowShapesSlide.addText("Directional and compound arrows", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    const arrowShapes: Array<[PptxGenJS.SHAPE_NAME, number, number]> = [
        ["rightArrow", 0.55, 1],
        ["leftArrow", 2.35, 1],
        ["upArrow", 4.15, 1],
        ["downArrow", 5.95, 1],
        ["leftRightArrow", 7.75, 1],
        ["upDownArrow", 0.55, 3.25],
        ["quadArrow", 2.35, 3.25],
        ["leftRightUpArrow", 4.15, 3.25],
        ["notchedRightArrow", 5.95, 3.25],
        ["stripedRightArrow", 7.75, 3.25],
    ];

    for (const [index, [shape, x, y]] of arrowShapes.entries()) {
        arrowShapesSlide.addShape(shape, {
            x,
            y,
            w: 1.35,
            h: 1.2,
            fill: { color: index % 2 ? "5B9BD5" : "4472C4", transparency: 5 },
            line: { color: "17365D", width: 1.15 },
        });
        arrowShapesSlide.addText(shape, {
            x: x - 0.18,
            y: y + 1.42,
            w: 1.71,
            h: 0.3,
            fontFace: "Arial",
            fontSize: 9,
            color: "363636",
            align: "center",
            margin: 0,
        });
    }

    const arrowCalloutsSlide = presentation.addSlide();

    arrowCalloutsSlide.addText("Arrow callout presets", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    const arrowCallouts: Array<[PptxGenJS.SHAPE_NAME, number, number]> = [
        ["rightArrowCallout", 0.7, 1.05],
        ["leftArrowCallout", 3.05, 1.05],
        ["upArrowCallout", 5.4, 1.05],
        ["downArrowCallout", 7.75, 1.05],
        ["leftRightArrowCallout", 1.9, 3.35],
        ["upDownArrowCallout", 4.25, 3.35],
        ["quadArrowCallout", 6.6, 3.35],
    ];

    for (const [index, [shape, x, y]] of arrowCallouts.entries()) {
        arrowCalloutsSlide.addShape(shape, {
            x,
            y,
            w: 1.55,
            h: 1.35,
            fill: { color: index % 2 ? "ED7D31" : "FFC000", transparency: 7 },
            line: { color: "843C0C", width: 1.15 },
        });
        arrowCalloutsSlide.addText(shape, {
            x: x - 0.25,
            y: y + 1.55,
            w: 2.05,
            h: 0.3,
            fontFace: "Arial",
            fontSize: 9,
            color: "363636",
            align: "center",
            margin: 0,
        });
    }

    const bentArrowsSlide = presentation.addSlide();

    bentArrowsSlide.addText("Bent and routing arrows", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    const bentArrows: Array<[PptxGenJS.SHAPE_NAME, number]> = [
        ["leftUpArrow", 0.7],
        ["bentUpArrow", 2.95],
        ["bentArrow", 5.2],
        ["uturnArrow", 7.45],
    ];

    for (const [index, [shape, x]] of bentArrows.entries()) {
        bentArrowsSlide.addShape(shape, {
            x,
            y: 1.25,
            w: 1.8,
            h: 2.4,
            fill: { color: index % 2 ? "70AD47" : "4472C4", transparency: 5 },
            line: { color: "17365D", width: 1.15 },
        });
        bentArrowsSlide.addText(shape, {
            x: x - 0.15,
            y: 3.95,
            w: 2.1,
            h: 0.3,
            fontFace: "Arial",
            fontSize: 11,
            color: "363636",
            align: "center",
            margin: 0,
        });
    }

    const curvedArrowsSlide = presentation.addSlide();

    curvedArrowsSlide.addText("Curved and swoosh arrows", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    const curvedArrows = [...CURVED_CASES.filter(sample => sample.page === 17), { shape: "swooshArrow" as const, x: 8, y: 1, w: 1.4, h: 2.1 }];

    for (const [index, { shape, x, y, w, h }] of curvedArrows.entries()) {
        curvedArrowsSlide.addShape(shape, {
            x,
            y,
            w,
            h,
            fill: { color: index % 2 ? "ED7D31" : "5B9BD5", transparency: 5 },
            line: { color: "843C0C", width: 1.15 },
        });
        curvedArrowsSlide.addText(shape, {
            x: x - 0.2,
            y: 3.35,
            w: 1.8,
            h: 0.3,
            fontFace: "Arial",
            fontSize: 9,
            color: "363636",
            align: "center",
            margin: 0,
        });
    }

    const curvedRatiosSlide = presentation.addSlide();

    curvedRatiosSlide.addText("Curved arrows: aspect ratios", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    for (const { shape, x, y, w, h } of CURVED_CASES.filter(sample => sample.page === 18)) {
        curvedRatiosSlide.addShape(shape, {
            x,
            y,
            w,
            h,
            fill: { color: "5B9BD5", transparency: 5 },
            line: { color: "843C0C", width: 1.15 },
        });
    }

    for (const pageNumber of [19, 20]) {
        const circularSlide = presentation.addSlide();

        circularSlide.addText(pageNumber === 19 ? "Circular shape presets" : "Adjusted arcs and thickness", {
            x: 0.5,
            y: 0.2,
            w: 9,
            h: 0.5,
            fontFace: "Arial",
            fontSize: 24,
            bold: true,
            color: "17365D",
            margin: 0,
        });
        for (const { shape, x, y, w, h, options } of CIRCULAR_CASES.filter(sample => sample.page === pageNumber)) {
            circularSlide.addShape(shape, {
                x,
                y,
                w,
                h,
                ...options,
                fill: { color: "5B9BD5", transparency: 5 },
                line: { color: "843C0C", width: 1.15 },
            });
        }
    }

    for (const pageNumber of [21, 22, 23]) {
        const flowchartSlide = presentation.addSlide();

        flowchartSlide.addText(`Flowchart presets ${pageNumber - 20}`, {
            x: 0.5,
            y: 0.2,
            w: 9,
            h: 0.5,
            fontFace: "Arial",
            fontSize: 24,
            bold: true,
            color: "17365D",
            margin: 0,
        });
        for (const { shape, x, y, w, h } of FLOWCHART_CASES.filter(sample => sample.page === pageNumber)) {
            flowchartSlide.addShape(shape, {
                x,
                y,
                w,
                h,
                fill: { color: "5B9BD5", transparency: 5 },
                line: { color: "843C0C", width: 1.15 },
            });
        }
    }

    for (const pageNumber of [24, 25]) {
        const braceSlide = presentation.addSlide();

        braceSlide.addText(pageNumber === 24 ? "Brace and bracket presets" : "Braces and brackets: aspect ratios", {
            x: 0.5,
            y: 0.2,
            w: 9,
            h: 0.5,
            fontFace: "Arial",
            fontSize: 24,
            bold: true,
            color: "17365D",
            margin: 0,
        });
        for (const { shape, x, y, w, h } of BRACE_BRACKET_CASES.filter(sample => sample.page === pageNumber)) {
            braceSlide.addShape(shape, {
                x,
                y,
                w,
                h,
                fill: { color: "5B9BD5", transparency: 5 },
                line: { color: "843C0C", width: 1.15 },
            });
        }
    }

    for (const pageNumber of [26, 27, 28]) {
        const ribbonSlide = presentation.addSlide();

        ribbonSlide.addText(pageNumber === 26 ? "Ribbon and scroll presets" : `Ribbons and scrolls: aspect ratios ${pageNumber - 26}`, {
            x: 0.5,
            y: 0.2,
            w: 9,
            h: 0.5,
            fontFace: "Arial",
            fontSize: 24,
            bold: true,
            color: "17365D",
            margin: 0,
        });
        for (const { shape, x, y, w, h } of RIBBON_SCROLL_CASES.filter(sample => sample.page === pageNumber)) {
            ribbonSlide.addShape(shape, {
                x,
                y,
                w,
                h,
                fill: { color: "5B9BD5", transparency: 5 },
                line: { color: "843C0C", width: 1.15 },
            });
        }
    }

    for (const pageNumber of [29, 30, 31]) {
        const actionSlide = presentation.addSlide();

        actionSlide.addText(pageNumber === 31 ? "Action buttons: aspect ratios" : `Action button presets ${pageNumber - 28}`, {
            x: 0.5,
            y: 0.2,
            w: 9,
            h: 0.5,
            fontFace: "Arial",
            fontSize: 24,
            bold: true,
            color: "17365D",
            margin: 0,
        });
        for (const { shape, x, y, w, h } of ACTION_BUTTON_CASES.filter(sample => sample.page === pageNumber)) {
            actionSlide.addShape(shape, {
                x,
                y,
                w,
                h,
                fill: { color: "5B9BD5", transparency: 5 },
                line: { color: "843C0C", width: 1.15 },
            });
        }
    }

    for (const pageNumber of [32, 33, 34, 35]) {
        const symbolSlide = presentation.addSlide();

        symbolSlide.addText(pageNumber < 34 ? `Common symbol presets ${pageNumber - 31}` : `Common symbols: aspect ratios ${pageNumber - 33}`, {
            x: 0.5,
            y: 0.2,
            w: 9,
            h: 0.5,
            fontFace: "Arial",
            fontSize: 24,
            bold: true,
            color: "17365D",
            margin: 0,
        });
        for (const { shape, x, y, w, h } of SYMBOL_CASES.filter(sample => sample.page === pageNumber)) {
            symbolSlide.addShape(shape, {
                x,
                y,
                w,
                h,
                fill: { color: "5B9BD5", transparency: 5 },
                line: { color: "843C0C", width: 1.15 },
            });
        }
    }

    for (let pageNumber = 36; pageNumber <= 42; pageNumber++) {
        const presetSlide = presentation.addSlide();

        presetSlide.addText(`Remaining shape presets ${pageNumber - 35}`, {
            x: 0.5,
            y: 0.2,
            w: 9,
            h: 0.5,
            fontFace: "Arial",
            fontSize: 24,
            bold: true,
            color: "17365D",
            margin: 0,
        });
        for (const { shape, x, y, w, h } of GENERATED_PRESET_CASES.filter(sample => sample.page === pageNumber)) {
            presetSlide.addShape(shape, {
                x,
                y,
                w,
                h,
                fill: { color: "5B9BD5", transparency: 5 },
                line: { color: "843C0C", width: 1.15 },
            });
        }
    }

    for (let pageNumber = 43; pageNumber <= 45; pageNumber++) {
        const aspectSlide = presentation.addSlide();

        aspectSlide.addText(`Remaining presets: aspect ratios ${pageNumber - 42}`, {
            x: 0.5,
            y: 0.2,
            w: 9,
            h: 0.5,
            fontFace: "Arial",
            fontSize: 24,
            bold: true,
            color: "17365D",
            margin: 0,
        });
        for (const { shape, x, y, w, h } of GENERATED_ASPECT_CASES.filter(sample => sample.page === pageNumber)) {
            aspectSlide.addShape(shape, {
                x,
                y,
                w,
                h,
                fill: { color: "5B9BD5", transparency: 5 },
                line: { color: "843C0C", width: 1.15 },
            });
        }
    }

    const sizingTableSlide = presentation.addSlide();

    sizingTableSlide.addText("Static table sizing, spans, and borders", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    sizingTableSlide.addTable(
        [
            [
                { text: "Region", options: { fill: { color: "4472C4" }, color: "FFFFFF", bold: true, align: "center" } },
                { text: "Product", options: { fill: { color: "4472C4" }, color: "FFFFFF", bold: true, align: "center" } },
                { text: "Status", options: { fill: { color: "4472C4" }, color: "FFFFFF", bold: true, align: "center" } },
                { text: "Notes", options: { fill: { color: "4472C4" }, color: "FFFFFF", bold: true, align: "center" } },
            ],
            [
                { text: "North", options: { rowspan: 2, fill: { color: "D9EAF7" }, bold: true, valign: "middle", align: "center" } },
                {
                    text: [
                        { text: "Merged ", options: { bold: true, color: "C00000" } },
                        { text: "rich text", options: { italic: true, underline: { style: "sng" } } },
                    ],
                    options: { colspan: 2, fill: { color: "FFF2CC" }, valign: "middle" },
                },
                { text: "First row", options: { align: "right" } },
            ],
            [
                { text: "Two columns", options: { colspan: 2, fill: { color: "E2F0D9" }, align: "center" } },
                { text: "Second row", options: { align: "right" } },
            ],
            [{ text: "South" }, { text: "Widget" }, { text: "Ready", options: { bold: true, color: "548235" } }, { text: "Explicit widths and heights" }],
        ],
        {
            x: 0.5,
            y: 1,
            colW: [1.5, 2.5, 2, 3],
            rowH: [0.55, 0.75, 0.65, 0.7],
            fontFace: "Arial",
            fontSize: 13,
            color: "363636",
            margin: 0.08,
            border: { type: "solid", color: "7F8C8D", pt: 1 },
        },
    );

    // Rows sized to their text (19.2pt), the first column merged in pairs holding 3 lines (43.2pt for 38.4): PowerPoint
    // and LibreOffice make each pair 19.2 and 24.0. A header row first: LibreOffice gives a pair that starts the table
    // the merged cell's whole height on its last row (19.2 and 43.2), which PowerPoint does not.
    const mergedMargin: [number, number, number, number] = [3.6, 7.2, 3.6, 7.2];
    const mergedBorder: [PptxGenJS.BorderProps, PptxGenJS.BorderProps, PptxGenJS.BorderProps, PptxGenJS.BorderProps] = [{ type: "none" }, { type: "none" }, { type: "solid", pt: 0.6, color: "FFFFFF" }, { type: "none" }];

    sizingTableSlide.addTable(
        [0, 1, 2, 3, 4].map(row => {
            const options = { fill: { color: ["3B3838", "1F4E79", "C55A11", "548235", "7030A0"][row] ?? "1F4E79" }, color: "FFFFFF", margin: mergedMargin, border: mergedBorder };

            if (row === 0) {
                return ["Head", "Amet", "Tempor"].map(text => ({ text, options: { ...options, bold: true } }));
            }

            return [...(row % 2 === 1 ? [{ text: "Lorem\nIpsum\nDolor", options: { ...options, rowspan: 2 } }] : []), { text: "Amet", options }, { text: "Tempor", options }];
        }),
        { x: 0.5, y: 4, colW: [1.2, 1.6, 1.6], rowH: 0.1, fontFace: "Arial", fontSize: 10, valign: "middle" },
    );

    const cellOptionsSlide = presentation.addSlide();

    cellOptionsSlide.addText("Table inheritance and cell text options", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    cellOptionsSlide.addTable(
        [
            [{ text: "Inherited header", options: { colspan: 2, bold: true, align: "center", fill: { color: "BDD7EE" } } }],
            [
                { text: "Bottom left", options: { valign: "bottom" } },
                { text: "Centered", options: { align: "center", valign: "middle" } },
            ],
            [
                { text: "Small inset", options: { margin: 0.03 } },
                { text: "Large inset", options: { margin: 0.16 } },
            ],
            [
                {
                    text: "Dashed sides",
                    options: {
                        border: [
                            { type: "dash", color: "C00000", pt: 2 },
                            { type: "solid", color: "548235", pt: 2 },
                            { type: "dash", color: "C00000", pt: 2 },
                            { type: "solid", color: "548235", pt: 2 },
                        ],
                    },
                },
                { text: "Inherited fill" },
            ],
        ],
        {
            x: 0.5,
            y: 1,
            w: 4.25,
            h: 3.15,
            fontFace: "Arial",
            fontSize: 13,
            color: "1F4E78",
            fill: { color: "F2F2F2" },
            margin: 0.08,
            border: { type: "solid", color: "5B9BD5", pt: 1 },
        },
    );
    cellOptionsSlide.addTable(
        [
            [{ text: "Rich text", options: { colspan: 2, fill: { color: "F4B183" }, bold: true, align: "center" } }],
            [
                {
                    text: [
                        { text: "Bold", options: { bold: true, color: "C00000" } },
                        { text: " + italic", options: { italic: true, color: "548235", breakLine: true } },
                        { text: "underlined", options: { underline: { style: "dbl", color: "4472C4" } } },
                    ],
                    options: { colspan: 2, valign: "middle" },
                },
            ],
            [
                { text: "Bullet", options: { bullet: true } },
                { text: "Transparent", options: { color: "C00000", transparency: 55 } },
            ],
            [
                // LibreOffice 26.2 puts a vertical cell's lines at its left whatever the anchor; Chromium and pdf-core anchor
                // `top` at the right, as PowerPoint does (#654, #690), which costs this crop 0.034 to 0.048.
                { text: "Vertical", options: { textDirection: "vert", align: "center" } },
                { text: "Bottom", options: { valign: "bottom", align: "right" } },
            ],
        ],
        {
            x: 5.25,
            y: 1,
            w: 4.25,
            h: 3.15,
            fontFace: "Arial",
            fontSize: 13,
            color: "363636",
            margin: 0.08,
            border: { type: "solid", color: "A6A6A6", pt: 1 },
        },
    );

    const paginationSlide = presentation.addSlide();

    paginationSlide.addText("Automatic table pagination", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    const paginatedRows: PptxGenJS.TableRow[] = [
        [
            { text: "ID", options: { bold: true, color: "FFFFFF", fill: { color: "4472C4" }, align: "center" } },
            { text: "Description", options: { bold: true, color: "FFFFFF", fill: { color: "4472C4" }, align: "center" } },
            { text: "State", options: { bold: true, color: "FFFFFF", fill: { color: "4472C4" }, align: "center" } },
        ],
    ];

    for (let index = 1; index <= 29; index++) {
        const fill = index % 2 === 0 ? { color: "EAF2F8" } : undefined;

        paginatedRows.push([
            { text: String(index).padStart(2, "0"), options: { fill, align: "center" } },
            { text: `Paginated record ${index}`, options: { fill } },
            { text: index % 3 === 0 ? "Review" : "Ready", options: { fill, color: index % 3 === 0 ? "C65911" : "548235", bold: true, align: "center" } },
        ]);
    }

    paginationSlide.addTable(paginatedRows, {
        x: 0.5,
        y: 1,
        colW: [1.4, 4.8, 2.8],
        autoPage: true,
        autoPageRepeatHeader: true,
        autoPageHeaderRows: 1,
        autoPageSlideStartY: 0.75,
        fontFace: "Arial",
        fontSize: 12,
        color: "363636",
        margin: 0.05,
        border: { type: "solid", color: "9EADBA", pt: 0.75 },
    });

    // The tableToSlides() source: PptxGenJS takes the id of a table in the global document, so the table goes there;
    // PdfLapas takes the markup, which it parses into a createDocument() document (jsdom in Node).
    const cellStyle = "font-family:Arial;font-size:12px;color:#363636;padding:4px;border:1px solid #9EADBA";
    const html = `
        <table id="visual-html-table" style="width:600px;border-collapse:collapse">
            <thead><tr>
                <th style="width:100px;${cellStyle};padding:6px;background:#4472C4;color:#FFFFFF;text-align:center">ID</th>
                <th style="width:300px;${cellStyle};padding:6px;background:#4472C4;color:#FFFFFF;text-align:center">HTML description</th>
                <th style="width:200px;${cellStyle};padding:6px;background:#4472C4;color:#FFFFFF;text-align:center">State</th>
            </tr></thead>
            <tbody>${Array.from({ length: 22 }, (_, index) => {
                const fill = index % 2 ? "background:#EAF2F8;" : "background:#FFFFFF;";

                return `<tr>
                    <td style="width:100px;${cellStyle};${fill};text-align:center">${String(index + 1).padStart(2, "0")}</td>
                    <td style="width:300px;${cellStyle};${fill}">Imported HTML row ${index + 1}</td>
                    <td style="width:200px;${cellStyle};${fill};text-align:center;color:${index % 3 === 2 ? "#C65911" : "#548235"};font-weight:bold">${index % 3 === 2 ? "Review" : "Ready"}</td>
                </tr>`;
            }).join("")}</tbody>
        </table>`;

    if (!(presentation instanceof PdfLapas)) {
        const host = globalThis.document.createElement("div");

        host.innerHTML = html;
        globalThis.document.body.appendChild(host);
    }

    presentation.tableToSlides(presentation instanceof PdfLapas ? html : "visual-html-table", {
        w: 10,
        // The slide height: the same pages as without `h`, which PptxGenJS uses only to paginate (#224), so the
        // drawn rows still size to their content instead of sharing the 5.625in.
        h: 5.625,
        y: 0.75,
        slideMargin: 0.5,
        autoPageRepeatHeader: true,
        autoPageSlideStartY: 0.5,
        addText: {
            text: [{ text: "HTML table import", options: { bold: true, color: "17365D" } }],
            options: { x: 0.5, y: 0.12, w: 4, h: 0.35, fontFace: "Arial", fontSize: 16, margin: 0 },
        },
        addShape: {
            shapeName: "rect",
            options: { x: 9.1, y: 0.14, w: 0.35, h: 0.2, fill: { color: "4472C4" }, line: { type: "none" } },
        },
    });

    const shapedTextSlide = presentation.addSlide();

    shapedTextSlide.addText("Text in arbitrary preset shapes", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    for (const { shape, text, x, y, w, h } of SHAPED_TEXT_CASES) {
        shapedTextSlide.addText(text, {
            shape,
            x,
            y,
            w,
            h,
            fontFace: "Arial",
            fontSize: 16,
            bold: true,
            color: "FFFFFF",
            align: "center",
            valign: "middle",
            margin: 0.08,
            fill: { color: "5B9BD5", transparency: 5 },
            line: { color: "843C0C", width: 1.15 },
        });
    }

    for (const { shape, flip, x, y, w, h } of FLIPPED_TEXT_CASES) {
        shapedTextSlide.addText("Left top\nsecond line", { shape, x, y, w, h, ...flip, fontFace: "Arial", fontSize: 14, color: "17365D", valign: "top", fill: { color: "A9D18E" }, line: { color: "385723", width: 1 } });
    }

    populateChartFixture(presentation);
    populateComponentFixture(presentation);

    // The line-head slide (ARROW_HEAD_CASES), with the vertical line beside it.
    {
        const slide = presentation.addSlide();

        slide.addText("Line heads (begin and end)", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
        for (const { type, widthPt, x, y, w, h } of ARROW_HEAD_CASES) {
            slide.addShape("line", { x, y, w, h, line: { color: "4472C4", width: widthPt, beginArrowType: type, endArrowType: type } });
            slide.addText(`${type} ${widthPt}pt`, { x: x - 0.25, y: y + h + 0.3, w: w + 0.5, h: 0.3, fontFace: "Arial", fontSize: 12, align: "center", margin: 0 });
        }

        const { x, y, w, h } = VERTICAL_LINE_CASE;

        slide.addShape("line", { x, y, w, h, line: { color: "2CA8E2", width: 1 } });
    }

    populateSlidePropertiesFixture(presentation);
    populateTextOptionsFixture(presentation);
    populateTableOptionsFixture(presentation);

    // The preset-aspect slides (PRESET_ASPECT_SLIDES).
    {
        for (const [slideIndex, { title }] of PRESET_ASPECT_SLIDES.entries()) {
            const slide = presentation.addSlide();

            slide.addText(title, { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
            for (const { shape, x, y, w, h } of PRESET_ASPECT_CASES.filter(sample => sample.page === 64 + TEXT_OPTION_PAGES + slideIndex)) {
                slide.addShape(shape, { x, y, w, h, fill: { color: "5B9BD5", transparency: 5 }, line: { color: "843C0C", width: 1.15 } });
            }
        }
    }

    // The paragraph slide (PARAGRAPH_CASES).
    {
        const slide = presentation.addSlide();

        slide.addText("Paragraphs from runs", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
        const [cell, lineFeed, levelZero, levelOne, leadingLineFeed, frameHeight, falsyBold, underlineForms, emuLengths] = PARAGRAPH_CASES;

        // PptxGenJS 4.0.1 genXmlTextBody STEP 4/5: a cell's runs without options share the cell's options (align
        // included), so one next to a run with its own options starts a paragraph; a run split on an inner "\n" ends a
        // paragraph after every piece, the last one too, whatever its own breakLine.
        slide.addTable([[{ text: [{ text: "Heading:", options: { bold: true } }, { text: " body without options" }] }]], { x: cell.x, y: cell.y, w: cell.w, align: "left", fontFace: "Arial", fontSize: 12, color: "363636" });
        slide.addText([{ text: "Intro", options: { breakLine: true } }, { text: "\nTitle after a blank line", options: { bold: true, breakLine: false } }, { text: "Description on its own line" }], {
            x: lineFeed.x,
            y: lineFeed.y,
            w: lineFeed.w,
            h: lineFeed.h,
            fontFace: "Arial",
            fontSize: 12,
            color: "363636",
            valign: "top",
            margin: 0,
        });
        // PptxGenJS writes a bullet paragraph with marL = 27pt per level and indent = -27pt: wrapped lines hang under the
        // first line's text, not under the marker.
        const wrapBox = { fontFace: "Arial", fontSize: 12, color: "363636", valign: "top", margin: 0 } as const;

        slide.addText([{ text: WRAPPING_TEXT, options: { bullet: true } }], { ...wrapBox, x: levelZero.x, y: levelZero.y, w: levelZero.w, h: levelZero.h });
        slide.addText([{ text: WRAPPING_TEXT, options: { bullet: { type: "number" }, indentLevel: 1 } }], { ...wrapBox, x: levelOne.x, y: levelOne.y, w: levelOne.w, h: levelOne.h });
        // A numbered run starting with "\n" makes PptxGenJS write an empty paragraph without a run before it: no marker in
        // LibreOffice or PowerPoint; LibreOffice restarts the numbering after it (RENDERING_TARGETS).
        const numbered = { bullet: { type: "number", style: "romanUcPeriod" } } as const;

        slide.addText(
            [
                { text: "Intro", options: { breakLine: true } },
                { text: "\nItem one", options: numbered },
                { text: "\nItem two", options: numbered },
            ],
            {
                ...wrapBox,
                x: leadingLineFeed.x,
                y: leadingLineFeed.y,
                w: leadingLineFeed.w,
                h: leadingLineFeed.h,
            },
        );
        // PptxGenJS 4.0.1 writes rowH into `<a:tr h>` and `h` only into the frame's cy, which PowerPoint and LibreOffice
        // ignore: three 0.3 in rows, not 1.2 in shared out (#246). A one-item rowH sizes every row, as Number([0.3]) is 0.3
        // (#304).
        const fills = ["D9EAF7", "FFF2CC", "E2F0D9"];

        slide.addTable(
            fills.map((color, index) => [
                { text: `Label ${index + 1}`, options: { fill: { color } } },
                { text: `Value ${index + 1}`, options: { fill: { color } } },
            ]),
            { x: frameHeight.x, y: frameHeight.y, w: frameHeight.w, h: frameHeight.h, rowH: [0.3], fontFace: "Arial", fontSize: 8, color: "363636", border: { type: "solid", color: "7F8C8D", pt: 1 } },
        );
        // PptxGenJS 4.0.1 fills a falsy cell option from the table (genXmlTable step 2) and a falsy run option from the
        // cell (genXmlTextBody step 6 C), so `bold: false` in a bold table is bold in both cells (#222).
        slide.addTable(
            [
                [
                    { text: [{ text: "Run bold: false", options: { bold: false } }], options: { fill: { color: "D9EAF7" } } },
                    { text: "Cell bold: false", options: { bold: false, fill: { color: "FFF2CC" } } },
                ],
            ],
            { x: falsyBold.x, y: falsyBold.y, w: falsyBold.w, bold: true, fontFace: "Arial", fontSize: 12, color: "363636" },
        );
        // PptxGenJS 4.0.1 writes a string `underline` (deprecated since 3.5.0) as u="heavy" / u="dash", and a text box's
        // `underline: true` as u="sng" (addTextDefinition). `as`: its types declare only the object form.
        const underline = (value: string | boolean) => ({ underline: value }) as unknown as PptxGenJS.TextPropsOptions;

        slide.addText(
            [
                { text: "String heavy, ", options: underline("heavy") },
                { text: "string dash, ", options: underline("dash") },
                { text: "boolean true", options: underline(true) },
            ],
            { x: underlineForms.x, y: underlineForms.y, w: underlineForms.w, h: underlineForms.h, fontFace: "Arial", fontSize: 12, color: "363636", valign: "top", margin: 0 },
        );
        // PptxGenJS 4.0.1 reads a length number of 100 or more as EMU (getSmartParseNumber) and colW and rowH above 100 as
        // EMU (inch2Emu), so this text box and table sit in the crop as if given in inches (#280).
        const emu = (inches: number) => Math.round(inches * PPTX_DEFAULTS.units.emuPerInch);

        slide.addText("Placed in EMU", { x: emu(emuLengths.x), y: emu(emuLengths.y), w: emu(1.9), h: emu(emuLengths.h), fill: { color: "D9EAF7" }, fontFace: "Arial", fontSize: 12, color: "363636", margin: 0 });
        slide.addTable([[{ text: "colW" }, { text: "EMU" }]], {
            x: emu(emuLengths.x + 2),
            y: emu(emuLengths.y),
            colW: [emu(1), emu(1)],
            rowH: emu(emuLengths.h),
            fill: { color: "FFF2CC" },
            fontFace: "Arial",
            fontSize: 12,
            color: "363636",
            border: { type: "solid", color: "7F8C8D", pt: 1 },
        });
    }

    // A run ending with "\n" keeps its line feeds inside its <a:t>. The empty text after the last one takes no room in the
    // next run's paragraph, so each 8pt paragraph keeps an 8pt line pitch under the 16pt head.
    {
        const slide = presentation.addSlide();

        slide.addText("Runs ending with line feeds", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
        const { x, y, w, h } = LINE_FEED_TAIL_CASE;

        slide.addText(
            [
                { text: "Lorem ipsum heading.\n\n", options: { bold: true, fontSize: 16 } },
                { text: `${WRAPPING_TEXT} magna aliqua. ${WRAPPING_TEXT} magna aliqua.\n\n`, options: { fontSize: 8 } },
                { text: `${WRAPPING_TEXT} magna aliqua.\n`, options: { fontSize: 8 } },
            ],
            // shortcut: left, not justify: LibreOffice draws the paragraphs a line feed inside <a:t> starts unjustified, which is
            // the paragraph-properties follow-up (the <a:p>'s first <a:pPr>), not this line pitch; justify them once that lands.
            { x, y, w, h, fontFace: "Arial", color: "363636", align: "left", valign: "bottom", margin: 0 },
        );
        // PptxGenJS writes the empty line between two line feeds, and an empty run, as an <a:p> with only <a:endParaRPr
        // sz="800">, the box's or table's 8pt: each is one 9.6pt line between the 12pt ones (PowerPoint and LibreOffice).
        const empty = EMPTY_PARAGRAPH_CASE;
        const style = { fontFace: "Arial", fontSize: 8, color: "363636" } as const;

        slide.addText([{ text: "Heading in a box\n\nBody after an 8pt empty line", options: { fontSize: 12 } }], { x: empty.x, y: empty.y, w: empty.w, h: 1, valign: "top", margin: 0, ...style });
        slide.addTable(
            [
                [
                    {
                        text: [
                            { text: "Heading in a cell", options: { fontSize: 12, bold: true, breakLine: true } },
                            { text: "", options: { breakLine: true } },
                            { text: "Body after an empty run", options: { fontSize: 12, breakLine: true } },
                            { text: "", options: { breakLine: true, fontSize: 20 } },
                            { text: "Its own 20pt is not written", options: { fontSize: 12 } },
                        ],
                    },
                ],
            ],
            { x: empty.x, y: empty.y + 1.1, w: empty.w, border: { type: "solid", pt: 1, color: "404040" }, ...style },
        );
        // PptxGenJS writes the first box's options onto the run options both boxes share (sharedRunOptions.ts): the
        // second box's runs keep the first one's 12pt and spacing, and the second table's run its 14pt, red and right.
        const shared = SHARED_RUN_OPTIONS_CASE;
        const title = { color: "0077AA", italic: true, breakLine: true, paraSpaceAfter: 5 };
        const item = { breakLine: true, paraSpaceAfter: 3 };
        const column = { y: shared.y, w: 2.1, h: shared.h, fontFace: "Arial", color: "000000", align: "left", valign: "top", margin: 0 } as const;

        slide.addText(
            [
                { text: "Column A", options: title },
                { text: "Alpha", options: item },
                { text: "Beta", options: item },
            ],
            { ...column, x: shared.x, fontSize: 12 },
        );
        slide.addText(
            [
                { text: "Column B", options: title },
                { text: "Gamma", options: item },
                { text: "Delta", options: item },
            ],
            { ...column, x: shared.x + 2.3, fontSize: 10 },
        );
        const cellRun = { breakLine: true };
        const table = { y: shared.y, w: 2.1, fontFace: "Arial", border: { type: "solid", pt: 1, color: "404040" } } as const;

        slide.addTable([[{ text: [{ text: "Cell A", options: cellRun }, { text: "Own tail" }] }]], { ...table, x: shared.x + 4.6, fontSize: 14, color: "AA0000", align: "right" });
        slide.addTable([[{ text: [{ text: "Cell B", options: cellRun }, { text: "Own tail" }] }]], { ...table, x: shared.x + 6.9, fontSize: 8, color: "0000AA", align: "left" });
        // PptxGenJS 4.0.1 addTableDefinition drops a `colW` whose length is not the column count; with no `w`, genXmlTable
        // then writes 1in columns.
        const colWLength = COLW_LENGTH_CASE;

        slide.addTable([[{ text: "1in" }, { text: "1in" }, { text: "1in" }]], {
            x: colWLength.x,
            y: colWLength.y,
            colW: [1, 2],
            rowH: colWLength.h,
            fontFace: "Arial",
            fontSize: 10,
            color: "363636",
            fill: { color: "E2EFDA" },
            border: { type: "solid", pt: 1, color: "404040" },
        });
    }

    // PptxGenJS writes a custom baseline as baseline="Math.round(baseline * 50)", thousandths of a percent of the run's size
    // (#279): 600 moves "up" 30% of it, -600 "down" 30%, 200 "+10%" 10% and -1000 "-50%" 50%, each drawn at a
    // superscript's size. The same runs at 20pt and 40pt show that the shift scales with the size. Top-anchored, with no
    // raise above 42%: LibreOffice grows a line by what an escaped run sticks out of it (#298), which would move the text.
    {
        const slide = presentation.addSlide();

        slide.addText("Custom baselines", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
        for (const { fontSize, x, y, w, h } of CUSTOM_BASELINE_CASES) {
            slide.addText(
                [
                    { text: "Base " },
                    { text: "up", options: { baseline: 600 } },
                    { text: " mid " },
                    { text: "down", options: { baseline: -600 } },
                    { text: " H" },
                    { text: "+10%", options: { baseline: 200 } },
                    { text: " H" },
                    { text: "-50%", options: { baseline: -1000 } },
                ],
                {
                    x,
                    y,
                    w,
                    h,
                    fontFace: "Arial",
                    fontSize,
                    color: "363636",
                    valign: "top",
                    margin: 0,
                    fill: { color: "F2F2F2" },
                },
            );
        }
    }

    // A change of <a:buAutoNum> type or startAt starts a new list at its own startAt: "1. 2. A. B. C. D. 2.", not
    // "1. 2. B. C. D. E. 7." (normalize/text.ts sequenceIndex). The second item holds only a zero-width space. The
    // reference's LibreOffice 26.2 restarts at every startAt (tdf#168406, fixed by tdf#173712 after it) and draws
    // "1. 1. A. A. A. A. 2.": the crop differs in four markers only, 0.0365 against PowerPoint's markers here.
    {
        const slide = presentation.addSlide();

        slide.addText("Numbering schemes", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
        const item = (text: string, style: "arabicPeriod" | "alphaUcPeriod", numberStartAt: number) => ({ text, options: { bullet: { type: "number" as const, style, numberStartAt }, breakLine: true } });
        const { x, y, w, h } = NUMBER_SCHEME_CASE;

        slide.addText([item("Lorem ipsum dolor", "arabicPeriod", 1), item("\u200B", "arabicPeriod", 1), ...["a", "b", "c", "d"].map(letter => item(`Consectetur ${letter}`, "alphaUcPeriod", 1)), item("Sit amet elit", "arabicPeriod", 2)], {
            x,
            y,
            w,
            h,
            fontFace: "Arial",
            fontSize: 12,
            color: "363636",
            valign: "top",
            margin: 0,
        });
        // Each indent level keeps its own list, and a paragraph ends the deeper ones: levels 0 1 2 1 2 0 draw
        // "1. 1. 1. 2. 1. 2." in PowerPoint's PDF export, not one running "1. 2. 3. 4. 5. 6.". The reference's LibreOffice
        // 26.2 restarts each paragraph (tdf#168406) and draws "1." six times: two markers differ.
        const levels = NUMBER_LEVELS_CASE;

        slide.addText(
            [0, 1, 2, 1, 2, 0].map((indentLevel, index) => ({ text: `Adipiscing ${index + 1}`, options: { bullet: { type: "number" as const }, indentLevel, breakLine: true } })),
            { x: levels.x, y: levels.y, w: levels.w, h: levels.h, fontFace: "Arial", fontSize: 12, color: "363636", valign: "top", margin: 0 },
        );
    }

    // The slide master pages (MASTER_CASES): a report master with a header band, a logo, a footer rule and text and a
    // slide number, on two slides whose own objects sit on top; the second sets its own background over the master's.
    {
        presentation.defineSlideMaster({
            title: "PARITY_REPORT",
            background: { color: "F4F7FB" },
            slideNumber: { x: 8.9, y: 5.05, w: 0.8, h: 0.4, fontFace: "Arial", fontSize: 12, color: "1F3A5F", align: "right" },
            objects: [
                { rect: { x: 0, y: 0, w: "100%", h: 0.7, fill: { color: "1F3A5F" } } },
                { text: { text: "Slide master: header band, logo, footer and number", options: { x: 0.4, y: 0.1, w: 7.5, h: 0.5, fontFace: "Arial", fontSize: 18, bold: true, color: "FFFFFF", margin: 0 } } },
                { image: { data: SLIDE_BACKGROUND_DATA, x: 8.6, y: 0.1, w: 1, h: 0.5 } },
                { line: { x: 0.4, y: 5, w: 9.2, h: 0, line: { color: "7F8FA6", width: 1 } } },
                { text: { text: "Footer text drawn by the master", options: { x: 0.4, y: 5.05, w: 5, h: 0.4, fontFace: "Arial", fontSize: 11, color: "595959", margin: 0 } } },
            ],
        });
        const body = { x: 0.5, y: 1.2, w: 9, h: 3.2 } as const;
        const first = presentation.addSlide({ masterName: "PARITY_REPORT" });

        first.addText("Slide content over the master's background", { x: body.x, y: body.y, w: body.w, h: 0.6, fontFace: "Arial", fontSize: 20, color: "17365D", margin: 0 });
        first.addShape("rect", { x: body.x, y: 2.1, w: 4, h: 2.2, fill: { color: "C9D7EA" }, line: { color: "1F3A5F", width: 1 } });
        first.addText("A shape and text drawn on top", { x: 5, y: 2.1, w: 4.5, h: 2.2, fontFace: "Arial", fontSize: 16, color: "363636", valign: "top", margin: 0 });

        const second = presentation.addSlide({ masterName: "PARITY_REPORT" });

        second.background = { color: "FFF4E5" };
        second.addText("The slide's own background replaces the master's", { x: body.x, y: body.y, w: body.w, h: 0.6, fontFace: "Arial", fontSize: 20, color: "7F3F00", margin: 0 });
        second.addShape("ellipse", { x: body.x, y: 2.1, w: 3, h: 2.2, fill: { color: "F4B183" } });

        populatePlaceholderFixture(presentation);
        // PptxGenJS's built-in "DEFAULT" master: a blank layout whose slide number is the one a slide's setter wrote
        // last (populateSlidePropertiesFixture's 28pt red number), which a slide added on it starts with.
        presentation.addSlide({ masterName: "DEFAULT" }).addText("The DEFAULT master starts with the last slide number set", { x: body.x, y: body.y, w: body.w, h: 0.6, fontFace: "Arial", fontSize: 20, color: "363636", margin: 0 });
    }

    populateChartAxisLabelFixture(presentation);
    populateChartDataLabelFixture(presentation);
    populateChartCategoryAxisFixture(presentation);
    populateChartPlotAreaFixture(presentation);
    populateChartMarkerFixture(presentation);
    populateChartScatterFixture(presentation);
    populateChartBarColorFixture(presentation);
    populateChartPieFixture(presentation);
    populateChartBarOrderFixture(presentation);
    populateChartLegendOrderFixture(presentation);
    populateChartStackedFixture(presentation);
    populateBulletTypeFixture(presentation);
    populateChartAreaFixture(presentation);
    populateChartPlotBandFixture(presentation);
    populateChartComboFixture(presentation);
    populateChartAreaOrderFixture(presentation);
    populateChartPointColorFixture(presentation);
    populateChartScatterAxesFixture(presentation);
    populateChartTopRightLegendFixture(presentation);
    populateChartValueAxisFixture(presentation);
    populateChartFixedBoundFixture(presentation);
    populateChartLabelPositionFixture(presentation);
    populateChartBar3DAxisFixture(presentation);
    populateChartOptionLabelFixture(presentation);
    populateChartOptionAxisFixture(presentation);
    populateChartComboAreaPieLabelFixture(presentation);
    populateFallbackFaceFixture(presentation);
    populateChartCategoryOptionFixture(presentation);
    populateChartDataTableFixture(presentation);
    populateChartPieBestFitFixture(presentation);
    populateChartAutomaticScaleFixture(presentation);
    populateChartDateAxisFixture(presentation);
    populateChartTypeOptionFixture(presentation);
    populateChartOptionSourceFixture(presentation);
    populateChartAxisPlacementFixture(presentation);
    populateChartLabelsAtLineFixture(presentation);
    populateChartDateSlotFixture(presentation);
    populateVerticalDecorationFixture(presentation);
    populateChartComboPercentFixture(presentation);
    populateVerticalTextFixture(presentation);
    populateTranslucentShadowFixture(presentation);
    populateVerticalKeycapFixture(presentation);
    populateStackedInkFixture(presentation);
    populateStackedInkCarryFixture(presentation);
    populateStackedSpacingFixture(presentation);
    populateVerticalOverflowFixture(presentation);
    populateEastAsianVerticalMixedFixture(presentation);
}

/**
 * The parity fixture's placeholder slides (MASTER_CASES), also the WASM backend's placeholder deck: the master's prompt
 * text draws nothing, and the text filling a placeholder takes its options and inherits the rest from the master's
 * titleStyle or bodyStyle.
 */
export function populatePlaceholderFixture(presentation: Presentation): void {
    // A placeholder's options reach the text that fills it, objectName included, but PptxGenJS's PlaceholderProps
    // type omits objectName; the names give each placeholder its own WASM crop key.
    const named = (options: PptxGenJS.PlaceholderProps, objectName: string) => ({ ...options, objectName }) as PptxGenJS.PlaceholderProps;

    presentation.defineSlideMaster({
        title: "PARITY_PLACEHOLDERS",
        objects: [
            { placeholder: { options: named({ name: "title", type: "title", x: 0.5, y: 0.3, w: 9, h: 1, fontFace: "Arial" }, "Title Placeholder"), text: "Title prompt" } },
            { placeholder: { options: named({ name: "body", type: "body", x: 0.5, y: 1.5, w: 4.3, h: 3.5, fontFace: "Arial", fontSize: 20 }, "Body Placeholder"), text: "Body prompt" } },
            { placeholder: { options: named({ name: "side", type: "body", x: 5.2, y: 1.5, w: 4.3, h: 3.5 }, "Side Placeholder") } },
            { placeholder: { options: named({ name: "note", type: "body", x: 0.5, y: 5.05, w: 9, h: 0.5, fontFace: "Arial", fontSize: 12 }, "Note Placeholder") } },
        ],
    });
    const filled = presentation.addSlide({ masterName: "PARITY_PLACEHOLDERS" });

    filled.addText("Placeholder title", { placeholder: "title" });
    filled.addText("Body placeholder text at its own 20pt, lorem ipsum dolor sit amet, consectetur adipiscing elit", { placeholder: "body", fontSize: 30 });
    filled.addText("Body style 32pt\nSecond paragraph", { placeholder: "side", fontFace: "Arial" });
    // PptxGenJS shares the placeholder's body properties between its fills, so the next slide's `valign` anchors this one
    // at the bottom too (#623).
    filled.addText("Note anchored by the next slide's fill", { placeholder: "note" });

    // Each paragraph's 20% space before is of its own largest run (#493): 8pt over the mixed one, 2.4pt over the 12pt ones.
    const mixedSizes = presentation.addSlide({ masterName: "PARITY_PLACEHOLDERS" });

    mixedSizes.addText(
        [
            { text: "Body style 32pt", options: { breakLine: true } },
            { text: "12pt then ", options: { fontSize: 12 } },
            { text: "40pt", options: { fontSize: 40, breakLine: true } },
            { text: "A 12pt paragraph", options: { fontSize: 12, breakLine: true } },
            { text: "Another 12pt paragraph", options: { fontSize: 12 } },
        ],
        { placeholder: "side", fontFace: "Arial" },
    );
    mixedSizes.addText("Note at the bottom", { placeholder: "note", valign: "bottom" });
}

/** The parity fixture's image slides (SVG pictures), also the WASM backend's SVG image deck (tests/visual/wasm/decks.ts). */
export function populateImageFixture(presentation: Presentation): void {
    const imageSizingSlide = presentation.addSlide();

    imageSizingSlide.addText("Image sizing and cropping", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    for (const [x, label] of [
        [0.5, "Stretch"],
        [2.9, "Contain"],
        [5.3, "Cover"],
        [7.7, "Crop"],
    ]) {
        imageSizingSlide.addShape("rect", {
            x: x as number,
            y: 1.05,
            w: 1.9,
            h: 2.2,
            fill: { color: "F2F2F2" },
            line: { color: "A6A6A6", width: 1 },
        });
        imageSizingSlide.addText(label as string, {
            x: x as number,
            y: 3.4,
            w: 1.9,
            h: 0.4,
            fontFace: "Arial",
            fontSize: 14,
            color: "363636",
            align: "center",
            margin: 0,
        });
    }

    imageSizingSlide.addImage({ data: SAMPLE_IMAGE_DATA, x: 0.5, y: 1.05, w: 1.9, h: 2.2, altText: "Stretched sample" });
    imageSizingSlide.addImage({
        data: SAMPLE_IMAGE_DATA,
        x: 2.9,
        y: 1.05,
        w: 4,
        h: 2,
        sizing: { type: "contain", w: 1.9, h: 2.2 },
        altText: "Contained sample",
    });
    imageSizingSlide.addImage({
        data: SAMPLE_IMAGE_DATA,
        x: 5.3,
        y: 1.05,
        w: 4,
        h: 2,
        sizing: { type: "cover", w: 1.9, h: 2.2 },
        altText: "Covered sample",
    });
    imageSizingSlide.addImage({
        data: SAMPLE_IMAGE_DATA,
        x: 7.7,
        y: 1.05,
        w: 4,
        h: 2,
        sizing: { type: "crop", x: 1, y: 0.25, w: 1.9, h: 2.2 },
        altText: "Cropped sample",
    });
    imageSizingSlide.addImage({
        data: TALL_IMAGE_DATA,
        x: 2.3,
        y: 4.05,
        w: 2,
        h: 4,
        sizing: { type: "contain", w: 2.2, h: 1.2 },
        altText: "Contained tall sample",
    });
    imageSizingSlide.addImage({
        data: TALL_IMAGE_DATA,
        x: 5.5,
        y: 4.05,
        w: 2,
        h: 4,
        sizing: { type: "cover", w: 2.2, h: 1.2 },
        altText: "Covered tall sample",
    });

    const imageEffectsSlide = presentation.addSlide();

    imageEffectsSlide.addText("Image transforms and effects", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    imageEffectsSlide.addImage({
        data: SAMPLE_IMAGE_DATA,
        x: 0.75,
        y: 1.25,
        w: 1.7,
        h: 1.7,
        rounding: true,
        altText: "Rounded image",
        objectName: "Rounded sample",
    });
    imageEffectsSlide.addImage({
        data: SAMPLE_IMAGE_DATA,
        x: 3.1,
        y: 1.35,
        w: 2.5,
        h: 1.25,
        rotate: -12,
        flipH: true,
        altText: "Rotated and flipped image",
    });
    imageEffectsSlide.addImage({
        data: SAMPLE_IMAGE_DATA,
        x: 6.25,
        y: 1.35,
        w: 2.5,
        h: 1.25,
        transparency: 45,
        shadow: { type: "outer", color: "000000", opacity: 0.35, blur: 4, offset: 4, angle: 45 },
        hyperlink: { url: "https://example.com", tooltip: "Open image link" },
        altText: "Transparent linked image",
    });
    imageEffectsSlide.addText("Rounded", { x: 0.75, y: 3.35, w: 1.7, h: 0.4, fontFace: "Arial", fontSize: 14, align: "center", margin: 0 });
    imageEffectsSlide.addText("Rotate + flip", { x: 3.1, y: 3.35, w: 2.5, h: 0.4, fontFace: "Arial", fontSize: 14, align: "center", margin: 0 });
    imageEffectsSlide.addText("Transparency + shadow + link", { x: 6.1, y: 3.35, w: 2.8, h: 0.4, fontFace: "Arial", fontSize: 14, align: "center", margin: 0 });
    imageEffectsSlide.addImage({
        data: SAMPLE_IMAGE_DATA,
        x: 4,
        y: 4.05,
        w: 4,
        h: 2,
        rotate: 8,
        rounding: true,
        sizing: { type: "crop", x: 0.75, y: 0.25, w: 2, h: 1.1 },
        altText: "Cropped rounded rotated image",
    });
    const { x, y, w, h } = IMAGE_INNER_SHADOW_CASE;

    imageEffectsSlide.addImage({ data: SAMPLE_IMAGE_DATA, x, y, w, h, shadow: { type: "inner", color: "000000", opacity: 0.75, blur: 8, offset: 6, angle: 45 }, altText: "Image with an inner shadow" });
    imageEffectsSlide.addText("Inner shadow", { x, y: y + h + 0.1, w, h: 0.4, fontFace: "Arial", fontSize: 14, align: "center", margin: 0 });

    // Spread per call: PptxGenJS mutates the shadow options it is given.
    const castLeft = { type: "outer", color: "000000", opacity: 0.6, blur: 2, offset: 6, angle: 180 } as const;

    imageEffectsSlide.addImage({ data: SAMPLE_IMAGE_DATA, x: 6.5, y: 4.2, w: 1.4, h: 0.8, rotate: 30, shadow: { ...castLeft }, altText: "Rotated image with an outer shadow" });
    imageEffectsSlide.addShape("rect", { x: 8.3, y: 4.2, w: 1.2, h: 0.7, rotate: 120, flipH: true, fill: { color: "4472C4" }, shadow: { ...castLeft } });
}

/** The parity fixture's chart slides, also the WASM backend's chart deck (tests/visual/wasm/decks.ts). */
export function populateChartFixture(presentation: Presentation): void {
    const chartsSlide = presentation.addSlide();

    chartsSlide.addText("Core chart rendering", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    const chartData: PptxGenJS.OptsChartData[] = [
        { name: "North", labels: ["Q1", "Q2", "Q3", "Q4"], values: [3, 5, 4, 7] },
        { name: "South", labels: ["Q1", "Q2", "Q3", "Q4"], values: [5, 2, 6, 4] },
    ];

    chartsSlide.addChart("bar", chartData, {
        x: 0.4,
        y: 0.9,
        w: 4.4,
        h: 4.1,
        fontSize: 11,
        chartColors: ["4472C4", "ED7D31"],
        showLegend: true,
        legendPos: "b",
    });
    chartsSlide.addChart("line", chartData, {
        x: 5.2,
        y: 0.9,
        w: 4.4,
        h: 4.1,
        fontSize: 11,
        chartColors: ["4472C4", "ED7D31"],
        showLegend: true,
        legendPos: "b",
        lineDataSymbol: "circle",
        lineDataSymbolSize: 6,
        lineSize: 2,
    });

    const bar3DSlide = presentation.addSlide();

    bar3DSlide.addText("Three-dimensional bar charts", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    bar3DSlide.addChart("bar3D", chartData, {
        x: 2,
        y: 1.1,
        w: 6,
        h: 3.3,
        fontSize: 11,
        chartColors: ["4472C4", "ED7D31"],
        bar3DShape: "box",
        showLegend: true,
        legendPos: "b",
    });

    const mixedChartSlide = presentation.addSlide();

    mixedChartSlide.addText("Mixed bar and line chart", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    const mixedChart: PptxGenJS.IChartMulti[] = [
        { type: "bar", data: [chartData[0]!], options: {} },
        { type: "line", data: [chartData[1]!], options: {} },
    ];

    (mixedChartSlide.addChart as Function)(mixedChart, {
        x: 2,
        y: 1.1,
        w: 6,
        h: 3.3,
        fontSize: 11,
        chartColors: ["4472C4", "ED7D31"],
        showLegend: true,
        legendPos: "b",
        lineDataSymbol: "circle",
        lineDataSymbolSize: 6,
        lineSize: 2,
    });

    const secondaryAxisSlide = presentation.addSlide();

    secondaryAxisSlide.addText("Mixed chart with secondary value axis", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    const secondaryChart: PptxGenJS.IChartMulti[] = [
        { type: "bar", data: [chartData[0]!], options: {} },
        {
            type: "line",
            data: [{ name: "Revenue", labels: ["Q1", "Q2", "Q3", "Q4"], values: [100, 250, 400, 300] }],
            options: { secondaryValAxis: true },
        },
    ];

    (secondaryAxisSlide.addChart as Function)(secondaryChart, {
        x: 2,
        y: 1.1,
        w: 6,
        h: 3.3,
        fontSize: 11,
        chartColors: ["4472C4", "ED7D31"],
        showLegend: true,
        legendPos: "b",
        lineDataSymbol: "circle",
        lineDataSymbolSize: 6,
        lineSize: 2,
        valAxes: [
            { valAxisMinVal: 0, valAxisMaxVal: 8, showValAxisTitle: true, valAxisTitle: "Units" },
            { valAxisMinVal: 0, valAxisMaxVal: 500, showValAxisTitle: true, valAxisTitle: "Revenue" },
        ],
    });

    const formattedAxisSlide = presentation.addSlide();

    formattedAxisSlide.addText("Advanced value-axis formatting", {
        x: 0.5,
        y: 0.2,
        w: 9,
        h: 0.5,
        fontFace: "Arial",
        fontSize: 24,
        bold: true,
        color: "17365D",
        margin: 0,
    });
    formattedAxisSlide.addChart("bar", chartData, {
        x: 0.7,
        y: 1.1,
        w: 4.2,
        h: 3.3,
        fontSize: 10,
        chartColors: ["4472C4", "ED7D31"],
        showLegend: true,
        legendPos: "b",
        valAxisMinVal: 0,
        valAxisMaxVal: 8,
        valAxisMajorUnit: 2,
        valAxisLabelFormatCode: "0.0",
        valAxisLabelColor: "C00000",
        valAxisLabelFontBold: true,
        valAxisLabelRotate: 15,
        valAxisLineColor: "548235",
        valAxisLineSize: 1.5,
        valAxisLineStyle: "dash",
        valAxisMajorTickMark: "inside",
        valAxisMinorTickMark: "outside",
        showValAxisTitle: true,
        valAxisTitle: "Units",
        valAxisTitleColor: "17365D",
        valAxisTitleFontFace: "Arial",
        valAxisTitleFontSize: 12,
        valGridLine: { color: "A5A5A5", size: 1, style: "dot" },
    });
    formattedAxisSlide.addChart(
        "line",
        [
            {
                name: "Growth",
                labels: ["Q1", "Q2", "Q3", "Q4"],
                values: [1, 10, 100, 1000],
            },
        ],
        {
            x: 5.1,
            y: 1.1,
            w: 4.2,
            h: 3.3,
            fontSize: 10,
            chartColors: ["70AD47"],
            showLegend: true,
            legendPos: "b",
            lineDataSymbol: "circle",
            lineDataSymbolSize: 6,
            valAxisMinVal: 1,
            valAxisMaxVal: 1000,
            valAxisLogScaleBase: 10,
            valAxisLabelFormatCode: "#,##0",
            valAxisMajorTickMark: "outside",
            showValAxisTitle: true,
            valAxisTitle: "Log scale",
        },
    );
}

/**
 * Axis labels wider than a fixed margin (#443): currency values on a column chart's value axis, long category names
 * on a horizontal bar chart and its last value label centered on the plot's right edge. The last parity slide (after
 * populateParityFixture's own slides, so no page number moves) and the WASM charts deck's last page, which crops each
 * chart. No parity crop: the label columns match LibreOffice's to a pixel, but the plot's top and bottom edges sit a few
 * pixels off (the horizontal bar chart's top band), so a chart or label-band crop scores 0.12-0.14 on rows #443 does
 * not touch; the page score (0.107 locally, 0.239 before) gates the slide.
 */
export function populateChartAxisLabelFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Axis label space", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const regions = ["Lorem ipsum dolor", "Sit amet", "Consectetur elit", "Adipiscing"];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, fontSize: 11, chartColors: ["4472C4", "ED7D31"], showLegend: true, legendPos: "b", valAxisMinVal: 0, valAxisLabelFormatCode: "$#,##0" };

    slide.addChart(
        "bar",
        [
            { name: "Lorem", labels: ["Q1", "Q2", "Q3", "Q4"], values: [82400, 86900, 91200, 100700] },
            { name: "Ipsum", labels: ["Q1", "Q2", "Q3", "Q4"], values: [93100, 99800, 104500, 115200] },
        ],
        { ...shared, x: 0.4, barDir: "col", valAxisMaxVal: 120000, valAxisMajorUnit: 20000 },
    );
    slide.addChart(
        "bar",
        // One series in one color: LibreOffice stacks a horizontal bar chart's series and legend entries in the reverse
        // order (#472), and PptxGenJS gives each bar of a single series its own chartColors entry (#473).
        [{ name: "Lorem", labels: regions, values: [123600, 66100, 77400, 38200] }],
        { ...shared, x: 5.2, chartColors: ["4472C4"], barDir: "bar", valAxisMaxVal: 150000, valAxisMajorUnit: 50000 },
    );
}

/**
 * Data labels (#445): a clustered column chart's values at their default place (outside the bar end) in a currency
 * format, a line chart's above each point in bold. A parity slide after the others (no page number moves) and the WASM
 * chartLabels deck, which crops each chart. No pie: the pie slide (populateChartPieFixture) draws the default, no
 * slice labels; tests/chart.test.ts checks the slice labels.
 */
export function populateChartDataLabelFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Chart data labels", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [
        { name: "Lorem", labels: ["Q1", "Q2", "Q3", "Q4"], values: [3200, 5100, 4400, 7000] },
        { name: "Ipsum", labels: ["Q1", "Q2", "Q3", "Q4"], values: [5000, 2300, 6100, 4200] },
    ];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, chartColors: ["4472C4", "ED7D31"], showLegend: true, legendPos: "b", showValue: true, dataLabelFontSize: 9, dataLabelFontFace: "Arial" };

    slide.addChart("bar", data, { ...shared, x: 0.4, dataLabelFormatCode: "$#,##0", dataLabelColor: "404040" });
    slide.addChart("line", data, { ...shared, x: 5.2, dataLabelPosition: "t", dataLabelFontBold: true });
}

/**
 * Category-axis styling (#445): label size and color, dashed and solid category gridlines (between the categories),
 * a named title and the default "Axis Title" at its own size. A parity slide after the others (no page number moves)
 * and the WASM chartAxis deck, which crops each chart.
 */
export function populateChartCategoryAxisFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Category axis styling", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [
        { name: "Lorem", labels: ["Q1", "Q2", "Q3", "Q4"], values: [3, 5, 4, 7] },
        { name: "Ipsum", labels: ["Q1", "Q2", "Q3", "Q4"], values: [5, 2, 6, 4] },
    ];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, chartColors: ["4472C4", "ED7D31"], showLegend: true, legendPos: "b", showCatAxisTitle: true };

    slide.addChart("bar", data, { ...shared, x: 0.4, catAxisLabelFontSize: 14, catAxisLabelColor: "C00000", catGridLine: { color: "A5A5A5", size: 1, style: "dash" }, catAxisTitle: "Quarter", catAxisTitleColor: "17365D" });
    slide.addChart("line", data, { ...shared, x: 5.2, catAxisLabelFontSize: 9, catAxisLabelColor: "548235", catGridLine: { color: "D9D9D9", size: 1 }, catAxisTitleFontSize: 14 });
}

export function populateComponentFixture(presentation: Presentation): void {
    // HTML extension reference: equivalent PptxGenJS rectangles verify geometry and clipping.
    const componentBoxes = [
        { x: 1, y: 1, w: 4, h: 0.5 },
        { x: 1, y: 2, w: 6, h: 1 },
    ];

    if (presentation instanceof PdfLapas) {
        const schema = z.object({ percent: z.number().min(0).max(100).default(75) });

        presentation.registerComponent("fixture/progress", 1, {
            schema,
            render: props => `<div style="width:100%;height:100%;background:#E0E0E0"><div style="width:${Number(props.percent)}%;height:200%;background:#4472C4"></div></div>`,
        });
        registerReactComponent(
            presentation,
            "fixture/react-progress",
            1,
            ({ percent }: z.output<typeof schema>) => createElement("div", { style: { width: "100%", height: "100%", background: "#E0E0E0" } }, createElement("div", { style: { width: `${percent}%`, height: "200%", background: "#4472C4" } })),
            { schema },
        );
        const componentSlide = presentation.addSlide();

        for (const [index, box] of componentBoxes.entries()) {
            // Both renderers use the same schema default; the reference stays at 75%.
            componentSlide.addComponent({ type: index === 0 ? "fixture/progress" : "fixture/react-progress", version: 1, props: {} }, box);
        }
    } else {
        const componentSlide = presentation.addSlide();

        for (const box of componentBoxes) {
            componentSlide.addShape("rect", { ...box, fill: { color: "E0E0E0" }, line: { transparency: 100 } });
            componentSlide.addShape("rect", { ...box, w: box.w * 0.75, fill: { color: "4472C4" }, line: { transparency: 100 } });
        }
    }
}

/**
 * Slide properties (#102): a background picture, a hidden slide and slide numbers, also the WASM backend's slides deck
 * (tests/visual/wasm/decks.ts). Two printed pages: the hidden slide is in neither PDF, and the slide after it prints
 * its position, which counts the hidden slide (LibreOffice numbers by position too).
 */
export function populateSlidePropertiesFixture(presentation: Presentation): void {
    const title = { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 } as const;
    const pictured = presentation.addSlide();

    // A path picture, stretched from 2:1 over the 16:9 slide; the color under it is not drawn.
    pictured.background = { data: SLIDE_BACKGROUND_DATA, color: "FF0000" };
    pictured.addText("Background picture, numbered slides", { ...title, fill: { color: "FFFFFF" } });

    const hidden = presentation.addSlide();

    hidden.addText("A hidden slide prints no page", title);
    hidden.hidden = true;

    const numbered = presentation.addSlide();

    numbered.addText("The slide number below counts the hidden slide", title);
    // No font, size or color of its own: they, its insets and its anchor come from the slideNumber set last.
    numbered.slideNumber = { x: 0.5, y: 1.2, w: 2.5, h: 1, align: "left" };
    pictured.slideNumber = { x: 7.5, y: 4.6, w: 2, h: 0.8, fontFace: "Arial", fontSize: 28, color: "C00000", bold: true, align: "right", valign: "bottom", margin: [0, 12, 6, 0] };
}

/** The parity fixture's text-option slides (TEXT_OPTION_SLIDES), also the WASM backend's options deck. */
export function populateTextOptionsFixture(presentation: Presentation): void {
    for (const { title, cases } of TEXT_OPTION_SLIDES) {
        const slide = presentation.addSlide();

        slide.addText(title, { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
        for (const { name, label, text, options, pad = 0.15 } of cases) {
            slide.addText(label, { x: options.x, y: options.y - pad - 0.3, w: options.w, h: 0.25, fontFace: "Arial", fontSize: 11, color: "595959", margin: 0 });
            // Fresh objects per call: PptxGenJS mutates the options and runs it is given.
            slide.addText(structuredClone(text), { fontFace: "Arial", fontSize: 14, color: "363636", objectName: name, ...options });
        }
    }
}

/** The parity fixture's table-option slide (TABLE_OPTION_CASES), also the WASM backend's tableOptions deck. */
export function populateTableOptionsFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Table rows and borders", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const [rowGrow, heightGrow, noType, sidesNoType, thinRows, thinGrid] = TABLE_OPTION_CASES;
    const border = { type: "solid", pt: 1, color: "404040" } as const;
    const cell = (text: string) => ({ text, options: { border } });

    // rowH is a minimum: the middle row grows to its three lines and the last row moves down (PowerPoint, LibreOffice).
    slide.addTable([[cell("Row one")], [cell("Row two\nsecond line\nthird line")], [cell("Row three")]], { x: rowGrow.x, y: rowGrow.y, w: rowGrow.w, rowH: 0.25, fontFace: "Arial", fontSize: 12, color: "363636" });
    // A table `h` shared by its rows is a minimum too.
    slide.addTable(
        [
            [cell("A"), cell("B")],
            [cell("Two\nlines"), cell("C")],
        ],
        { x: heightGrow.x, y: heightGrow.y, w: heightGrow.w, h: 0.4, fontFace: "Arial", fontSize: 12, color: "363636", valign: "middle" },
    );
    // A border without `type` is solid (PptxGenJS DEF_CELL_BORDER); a missing side of an array has none.
    const typeless = { color: "C00000", pt: 2 };

    slide.addTable([[{ text: "Border without type" }, { text: "Solid" }]], { x: noType.x, y: noType.y, w: noType.w, rowH: 0.75, border: typeless, fontFace: "Arial", fontSize: 12, color: "363636" });
    const sides = [typeless, null, typeless, null] as unknown as [PptxGenJS.BorderProps, PptxGenJS.BorderProps, PptxGenJS.BorderProps, PptxGenJS.BorderProps];

    slide.addTable([[{ text: "Top and bottom only", options: { border: sides } }]], { x: sidesNoType.x, y: sidesNoType.y, w: sidesNoType.w, rowH: 0.75, fontFace: "Arial", fontSize: 12, color: "363636" });
    // 0.5pt borders (<a:lnT w="6350">) are stroked once per grid line at their width, centred on it, as PowerPoint
    // draws them; a filled CSS border box prints 0.47pt high and anti-aliases to a pale line. LibreOffice strokes table
    // borders narrower than their w (0.5pt as 0.45pt, 0.75pt as 0.65pt, 1pt as 0.85pt, 2pt as 1.75pt), and poppler snaps
    // both strokes to whole SUPERSAMPLE_DPI pixels, so a line scores one such row apart where the rounding differs. Given
    // LibreOffice's widths, the WASM crops of this slide drop from 0.0545, 0.0513, 0.0512, 0.0328 to 0.0158, 0.0215,
    // 0.0390, 0.0272 (Table2 to Table5); WASM keeps the width PowerPoint and Chromium draw (#980).
    const thin = { type: "solid", pt: 0.5, color: "000000" } as const;
    const thinGray = { type: "solid", pt: 0.5, color: "808080" } as const;
    const thinCells = (border: PptxGenJS.BorderProps | [PptxGenJS.BorderProps, PptxGenJS.BorderProps, PptxGenJS.BorderProps, PptxGenJS.BorderProps]) =>
        [
            ["Lorem", "Ipsum", "Dolor"],
            ["Sit", "Amet", "Elit"],
        ].map(row => row.map(text => ({ text, options: { border } })));

    slide.addTable(thinCells([thin, { type: "none" }, thin, { type: "none" }]), { x: thinRows.x, y: thinRows.y, w: thinRows.w, rowH: 0.25, fontFace: "Arial", fontSize: 10, color: "363636" });
    slide.addTable(thinCells(thinGray), { x: thinGrid.x, y: thinGrid.y, w: thinGrid.w, rowH: 0.25, fontFace: "Arial", fontSize: 10, color: "363636" });
}

/**
 * Plot area fill and border (#445) on an automatic layout, and a manual `layout` (layoutTarget inner) with a
 * half-transparent fill. A parity slide after the others (no page number moves) and the WASM chartPlot deck, which
 * crops each chart.
 */
export function populateChartPlotAreaFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Plot area and layout", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [
        { name: "Lorem", labels: ["Q1", "Q2", "Q3", "Q4"], values: [3, 5, 4, 7] },
        { name: "Ipsum", labels: ["Q1", "Q2", "Q3", "Q4"], values: [5, 2, 6, 4] },
    ];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, chartColors: ["4472C4", "ED7D31"], showLegend: true, legendPos: "b" };

    slide.addChart("bar", data, { ...shared, x: 0.4, plotArea: { fill: { color: "F2F2F2" }, border: { pt: 1, color: "7F7F7F" } } });
    slide.addChart("line", data, { ...shared, x: 5.2, layout: { x: 0.15, y: 0.1, w: 0.8, h: 0.6 }, plotArea: { fill: { color: "DEEBF7", transparency: 50 } } });
}

/**
 * Line markers (#484): `dash` and `dot` symbols at 12pt, the first with a black 2pt outline that the LibreOffice target
 * leaves out, as LibreOffice does (drawsChartMarkerOutline). A parity slide after the others (no page number moves)
 * and the WASM chartMarker deck, which crops each chart.
 */
export function populateChartMarkerFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Chart markers", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [
        { name: "Lorem", labels: ["Q1", "Q2", "Q3", "Q4"], values: [3, 5, 4, 7] },
        { name: "Ipsum", labels: ["Q1", "Q2", "Q3", "Q4"], values: [5, 2, 6, 4] },
    ];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, chartColors: ["4472C4", "ED7D31"], showLegend: true, legendPos: "b", lineDataSymbolSize: 12 };

    slide.addChart("line", data, { ...shared, x: 0.4, lineDataSymbol: "dash", lineDataSymbolLineColor: "000000", lineDataSymbolLineSize: 2 });
    slide.addChart("line", data, { ...shared, x: 5.2, lineDataSymbol: "dot" });
}

/**
 * Scatter lines (#485): PptxGenJS's lineMarker style joins each series' points with its line, the default 2pt and a
 * 3pt `lineSize`; without markers (`lineDataSymbol: "none"`) the lines must remain. No markers and no legend, whose
 * keys draw the marker: the line chart slides and tests/chart.test.ts cover them, and #484 changes their outline. A
 * parity slide after the others (no page number moves) and the WASM chartScatter deck, which crops each chart. The
 * data keeps both axes off a tick (x to 7.6, y to 6.4), where LibreOffice and ECharts round them to the same 8 and 7.
 * The gridlines are PptxGenJS's scatter default, D9D9D9 on both axes (#502).
 */
export function populateChartScatterFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Scatter lines", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [
        { name: "X", values: [0, 2, 4, 6, 7.6] },
        { name: "Lorem", values: [3, 5, 4, 6.4, 5.5] },
        { name: "Ipsum", values: [4.5, 1.5, 5.5, 3.5, 0.5] },
    ];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, chartColors: ["4472C4", "ED7D31"], lineDataSymbol: "none" };

    slide.addChart("scatter", data, { ...shared, x: 0.4 });
    slide.addChart("scatter", data, { ...shared, x: 5.2, lineSize: 3, valGridLine: { color: "A5A5A5", size: 1 } });
}

/**
 * Single-series bar colors (#473): with more than one chartColors entry each bar takes its own, a column chart's and a
 * half-transparent horizontal bar chart's, and the legend keys the series in the first. A parity slide after the
 * others (no page number moves) and the WASM chartBarColors deck, which crops each chart.
 */
export function populateChartBarColorFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Single-series bar colors", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [{ name: "Lorem", labels: ["Q1", "Q2", "Q3", "Q4"], values: [4, 2, 3, 1] }];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, showLegend: true, legendPos: "b" };

    slide.addChart("bar", data, { ...shared, x: 0.4, chartColors: ["4472C4", "ED7D31"] });
    slide.addChart("bar", data, { ...shared, x: 5.2, barDir: "bar", chartColors: ["4472C4", "ED7D31", "A5A5A5"], chartColorsOpacity: 50 });
}

/**
 * Pie and doughnut size (#468): the ring fills the plot area the legend leaves, the doughnut's hole is half of it, and
 * neither draws slice labels by default (#469). A parity slide after the others (no page number moves) and the WASM
 * chartPie deck, which crops each chart.
 */
export function populateChartPieFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Pie and doughnut", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [{ name: "Share", labels: ["Lorem", "Ipsum", "Dolor", "Sit"], values: [40, 25, 20, 15] }];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, showLegend: true, legendPos: "b" };

    slide.addChart("pie", data, { ...shared, x: 0.4 });
    slide.addChart("doughnut", data, { ...shared, x: 5.2 });
}

/**
 * Horizontal bar series order (#472): a clustered chart runs its series bottom-up in each band and lists the legend from
 * the last series. A parity slide after the others (no page number moves) and the WASM chartBarOrder deck, which crops
 * the chart. The stacked chart has its own slide (populateChartStackedFixture), added while its plot area's top edge
 * was 8px lower than LibreOffice's (#528); tests/chart.test.ts checks its legend order.
 */
export function populateChartBarOrderFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Horizontal bar series order", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [
        { name: "Lorem", labels: ["Q1", "Q2", "Q3", "Q4"], values: [3, 5, 4, 7] },
        { name: "Ipsum", labels: ["Q1", "Q2", "Q3", "Q4"], values: [5, 2, 6, 4] },
        { name: "Dolor", labels: ["Q1", "Q2", "Q3", "Q4"], values: [2, 3, 1, 5] },
    ];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, barDir: "bar", chartColors: ["4472C4", "ED7D31", "A5A5A5"], showLegend: true, legendPos: "b" };

    slide.addChart("bar", data, { ...shared, x: 0.4 });
}

/**
 * Stacked legend order (#508): a vertical legend lists a stacked column or area chart from the last series, in the
 * stack's order. A parity slide after the others (no page number moves) and the WASM chartLegendOrder deck, which crops
 * the chart. It sets its gap width so that the slide does not depend on the stacked default (#503); the right legend's
 * band beside the plot area (#517) keeps the 4.4 x 4.1in chart under the page limit. The stacked area chart's order is
 * unit-tested (its fill, #520).
 */
export function populateChartLegendOrderFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Stacked legend order", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [
        { name: "Lorem", labels: ["Q1", "Q2", "Q3", "Q4"], values: [3, 5, 4, 7] },
        { name: "Ipsum", labels: ["Q1", "Q2", "Q3", "Q4"], values: [5, 2, 6, 4] },
        { name: "Dolor", labels: ["Q1", "Q2", "Q3", "Q4"], values: [2, 3, 1, 5] },
    ];

    slide.addChart("bar", data, { x: 0.4, y: 0.9, w: 4.4, h: 4.1, barDir: "col", barGrouping: "stacked", barGapWidthPct: 50, chartColors: ["4472C4", "ED7D31", "A5A5A5"], showLegend: true, legendPos: "r" });
}

/**
 * Stacked bar width (#503): PptxGenJS writes a stacked chart's `<c:gapWidth>` as 50 when barGapWidthPct is unset, so
 * each bar is two thirds of its band, a horizontal and a column chart alike. A parity slide after the others (no page
 * number moves) and the WASM chartStacked deck, which crops each chart.
 */
export function populateChartStackedFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Stacked bar width", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [
        { name: "Lorem", labels: ["Q1", "Q2", "Q3", "Q4"], values: [3, 5, 4, 7] },
        { name: "Ipsum", labels: ["Q1", "Q2", "Q3", "Q4"], values: [5, 2, 6, 4] },
        { name: "Dolor", labels: ["Q1", "Q2", "Q3", "Q4"], values: [2, 3, 1, 5] },
    ];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, barGrouping: "stacked", chartColors: ["4472C4", "ED7D31", "A5A5A5"], showLegend: true, legendPos: "b" };

    slide.addChart("bar", data, { ...shared, x: 0.4, barDir: "bar" });
    slide.addChart("bar", data, { ...shared, x: 5.2, barDir: "col" });
}

/**
 * A non-number bullet type (#513): PptxGenJS 4.0.1 writes bullet properties for `bullet: { type }` only when the type is
 * "number", so `type: "bullet"` (even with a characterCode) is a plain paragraph, beside a `bullet: true` one for
 * contrast; at indent levels 1 and 2 it has no marL either and takes its master level's, 0.5in a level (#531). A parity slide after the others (no page number moves).
 */
export function populateBulletTypeFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();
    const box = { y: 1.25, w: 4, h: 1.25, fontFace: "Arial", fontSize: 14, color: "363636", valign: "top", fill: { color: "F2F2F2" } } as const;

    slide.addText("Bullet type other than number", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    slide.addText('type "bullet", characterCode 25BA, levels 0-2: no bullet', { x: 0.5, y: 0.85, w: 4, h: 0.25, fontFace: "Arial", fontSize: 11, color: "595959", margin: 0 });
    slide.addText(
        [0, 1, 2].map(indentLevel => ({ text: indentLevel ? `Level ${indentLevel} paragraph` : "Plain paragraph", options: { bullet: { type: "bullet", characterCode: "25BA" }, indentLevel, breakLine: true } })),
        { ...box, x: 0.5 },
    );
    slide.addText("bullet: true", { x: 5.5, y: 0.85, w: 4, h: 0.25, fontFace: "Arial", fontSize: 11, color: "595959", margin: 0 });
    slide.addText("Bulleted paragraph", { ...box, x: 5.5, bullet: true });
}

/**
 * Area fill (#520): PptxGenJS writes an area series' fill from chartColors at chartColorsOpacity (100% by default) and
 * no edge line, so LibreOffice fills it opaque. A parity slide after the others (no page number moves) and the WASM
 * chartArea deck, which crops each chart: a stacked area chart at the default opacity and one at 50%. Stacked, so no
 * series covers another, and the legend at the bottom, clear of the side legend's overlap (#517).
 */
/**
 * Scatter axis scales (#519): LibreOffice's automatic x scale on x values away from zero (100..160 runs 90..170 by 10)
 * and the y axis set by valAxisMinVal, valAxisMaxVal and valAxisMajorUnit, neither axis with ticks. A parity slide after
 * the others (no page number moves) and the WASM chartScatterAxes deck, which crops each chart.
 */
export function populateChartScatterAxesFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Scatter axes", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, chartColors: ["4472C4", "ED7D31"], lineDataSymbol: "none" };

    // Near the low ends: LibreOffice 26.2.6 draws the labels beside the moved axis lines, PdfLapas at the plot's edge (#584).
    slide.addChart(
        "scatter",
        [
            { name: "X", values: [100, 120, 135, 160] },
            { name: "Lorem", values: [1, 3, 2, 2.6] },
        ],
        { ...shared, x: 0.4 },
    );
    slide.addChart(
        "scatter",
        [
            { name: "X", values: [0.2, 0.5, 0.7, 0.9] },
            { name: "Lorem", values: [3, 5, 4, 6.4] },
            { name: "Ipsum", values: [4.5, 1.5, 5.5, 3.5] },
        ],
        { ...shared, x: 5.2, valAxisMinVal: 0, valAxisMaxVal: 10, valAxisMajorUnit: 2 },
    );
}

export function populateChartAreaFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Area fill", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [
        { name: "Lorem", labels: ["Q1", "Q2", "Q3", "Q4"], values: [3, 5, 4, 7] },
        { name: "Ipsum", labels: ["Q1", "Q2", "Q3", "Q4"], values: [5, 2, 6, 4] },
        { name: "Dolor", labels: ["Q1", "Q2", "Q3", "Q4"], values: [2, 3, 1, 5] },
    ];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, barGrouping: "stacked", chartColors: ["4472C4", "ED7D31", "A5A5A5"], showLegend: true, legendPos: "b" };

    slide.addChart("area", data, { ...shared, x: 0.4 });
    slide.addChart("area", data, { ...shared, x: 5.2, chartColorsOpacity: 50 });
}

/**
 * Plot-area bands (#528): a column chart with a title and a top legend, whose plot area starts below both bands and half
 * a value label, and a horizontal bar chart with a bottom legend, whose plot area starts one gap below the chart's top
 * edge (no value label above it). A parity slide after the others (no page number moves) and the WASM chartPlotBand
 * deck, which crops each chart.
 */
export function populateChartPlotBandFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Plot-area bands", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [
        { name: "Lorem", labels: ["Q1", "Q2", "Q3", "Q4"], values: [3, 5, 4, 7] },
        { name: "Ipsum", labels: ["Q1", "Q2", "Q3", "Q4"], values: [5, 2, 6, 4] },
    ];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, chartColors: ["4472C4", "ED7D31"], showLegend: true };

    slide.addChart("bar", data, { ...shared, x: 0.4, showTitle: true, title: "Lorem ipsum", legendPos: "t" });
    slide.addChart("bar", data, { ...shared, x: 5.2, barDir: "bar", legendPos: "b" });
}

/**
 * Combo chart grouping (#529): PptxGenJS writes one chart element per type with its own `<c:grouping>`, so with
 * `barGrouping: "stacked"` the columns stack and the line does not. A parity slide after the others (no page number
 * moves) and the WASM chartCombo deck, which crops the chart. Values that keep the automatic axis at 8, where
 * LibreOffice and we pick the same major unit. No area group, which LibreOffice draws first, behind the others, with
 * its categories on the tick marks (#538), and not percentStacked, which it draws stacked by value in a combo (#537).
 */
export function populateChartComboFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    const columns: PptxGenJS.IChartMulti = {
        type: "bar",
        data: [
            { name: "Lorem", labels, values: [2, 3, 2, 4] },
            { name: "Ipsum", labels, values: [3, 1, 3, 2] },
        ],
        options: {},
    };
    const line: PptxGenJS.IChartMulti = { type: "line", data: [{ name: "Sit", labels, values: [4, 6, 5, 7] }], options: {} };

    slide.addText("Combo chart grouping", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    (slide.addChart as Function)([columns, line], { x: 0.4, y: 0.9, w: 4.4, h: 4.1, barGrouping: "stacked", chartColors: ["4472C4", "ED7D31", "A5A5A5"], showLegend: true, legendPos: "b" });
}

/**
 * Standard area order (#533): an unstacked area chart's series overlap, and LibreOffice draws the first in front
 * (`firstAreaSeriesInFront`). A parity slide after the others (no page number moves) and the WASM chartAreaOrder deck,
 * which crops each chart: two series and three.
 */
export function populateChartAreaOrderFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Standard area order", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [
        { name: "Lorem", labels: ["Q1", "Q2", "Q3", "Q4"], values: [3, 5, 4, 7] },
        { name: "Ipsum", labels: ["Q1", "Q2", "Q3", "Q4"], values: [5, 2, 6, 4] },
        { name: "Dolor", labels: ["Q1", "Q2", "Q3", "Q4"], values: [4, 4, 4, 4] },
    ];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, chartColors: ["4472C4", "ED7D31", "A5A5A5"], showLegend: true, legendPos: "b" };

    slide.addChart("area", data.slice(0, 2), { ...shared, x: 0.4 });
    slide.addChart("area", data, { ...shared, x: 5.2 });
}

/**
 * Per-point styles without a fill (#507): PptxGenJS writes each point of a single-series bar3D chart with several
 * chartColors an outline in its color and no fill, and each point of such a bar chart with `lineSize: 0` neither;
 * LibreOffice outlines each box and fills every point in the automatic accent1 (`chartPointKeepsSeriesFill`), and
 * keys the legend in the series color. A parity slide after the others (no page number moves) and the WASM
 * chartPointColors deck, which crops each chart.
 */
export function populateChartPointColorFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Point outlines without a fill", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [{ name: "Lorem", labels: ["Q1", "Q2", "Q3", "Q4"], values: [3, 5, 4, 7] }];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, chartColors: ["C00000", "00B050", "7030A0"], showLegend: true, legendPos: "b" };

    // The bar3D chart is the smaller one: its projection and axis steps differ from LibreOffice's apart from #507.
    slide.addChart("bar3D", data, { ...shared, x: 0.4, w: 3.4, h: 2.8 });
    slide.addChart("bar", data, { ...shared, x: 4.2, w: 5.4, h: 4.1, lineSize: 0 });
}

/**
 * Top-right legends (#536): a stacked column chart and a line chart with legendPos "tr", which LibreOffice draws in the
 * chart's top corner beside the plot area, one entry every 1.43 legend font sizes, and PowerPoint in a band above it.
 * The values stay under 7, where LibreOffice and the renderer both step the value axis by 1. A parity slide after the
 * others (no page number moves) and the WASM chartTopRightLegend deck, which crops each chart.
 */
export function populateChartTopRightLegendFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Top-right legend", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    const data = [
        { name: "Lorem", labels, values: [3, 2, 1, 2] },
        { name: "Ipsum", labels, values: [2, 1, 3, 2] },
        { name: "Dolor", labels, values: [1, 3, 2, 2] },
    ];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, chartColors: ["4472C4", "ED7D31", "A5A5A5"], showLegend: true, legendPos: "tr" };

    slide.addChart("bar", data, { ...shared, x: 0.4, barGrouping: "stacked" });
    slide.addChart("line", data.slice(0, 2), { ...shared, x: 5.2, lineDataSymbol: "none" });
}

/**
 * Value axis steps over 10 (#547): LibreOffice steps a bar, line or area value axis by the smallest 1, 2 or 5 x 10^k
 * that gives at most 10 steps, so a stacked column chart with totals up to 12 runs 0..14 by 2 and a line chart up to
 * 48 runs 0..60 by 10. A parity slide after the others (no page number moves) and the WASM chartValueAxis deck, which
 * crops each chart.
 */
export function populateChartValueAxisFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Value axis steps", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, chartColors: ["4472C4", "ED7D31"], showLegend: true, legendPos: "b" };

    slide.addChart(
        "bar",
        [
            { name: "Lorem", labels, values: [5, 4, 7, 3] },
            { name: "Ipsum", labels, values: [7, 3, 4, 6] },
        ],
        { ...shared, x: 0.4, barGrouping: "stacked" },
    );
    slide.addChart(
        "line",
        [
            { name: "Lorem", labels, values: [12, 30, 48, 25] },
            { name: "Ipsum", labels, values: [20, 15, 35, 40] },
        ],
        { ...shared, x: 5.2, lineDataSymbol: "none" },
    );
}

/**
 * One fixed value-axis bound (#556): LibreOffice scales the automatic bound and the step from the fixed one and counts
 * the steps from it, so a column chart with valAxisMinVal 7 and data up to 48 runs 7..52 by 5 (7, 12, 17) and a line
 * chart with valAxisMaxVal 45 and data down to -20 runs -25..45 by 10. A parity slide after the others (no page number
 * moves) and the WASM chartFixedBound deck, which crops each chart.
 */
export function populateChartFixedBoundFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Fixed value-axis bound", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, chartColors: ["4472C4", "ED7D31"], showLegend: true, legendPos: "b" };

    slide.addChart(
        "bar",
        [
            { name: "Lorem", labels, values: [10, 48, 30, 22] },
            { name: "Ipsum", labels, values: [18, 25, 41, 12] },
        ],
        { ...shared, x: 0.4, valAxisMinVal: 7 },
    );
    slide.addChart(
        "line",
        [
            { name: "Lorem", labels, values: [-20, 12, 40, 25] },
            { name: "Ipsum", labels, values: [5, -8, 18, 30] },
        ],
        { ...shared, x: 5.2, lineDataSymbol: "none", valAxisMaxVal: 45 },
    );
}

/**
 * Data labels at a pie's rim and past a negative bar's end (#478): a pie's outEnd values outside the ring, which
 * LibreOffice shrinks to make room for them, and a column chart's default outEnd values below its negative columns.
 * A parity slide after the others (no page number moves) and the WASM chartLabelPositions deck, which crops each chart.
 */
export function populateChartLabelPositionFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Pie rim and negative bar labels", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, showValue: true, dataLabelFontFace: "Arial" };

    slide.addChart("pie", [{ name: "Share", labels: ["Lorem", "Ipsum", "Dolor", "Sit"], values: [40, 25, 20, 15] }], { ...shared, x: 0.4, dataLabelPosition: "outEnd" });
    slide.addChart("bar", [{ name: "Lorem", labels: ["Q1", "Q2", "Q3", "Q4"], values: [5, -3, 7, -6] }], { ...shared, x: 5.2, chartColors: ["4472C4"] });
}

/**
 * 3D value axis steps (#541): LibreOffice scales a bar3D value axis without the extra step a 2D axis takes near its
 * data, so 3, 5, 4, 7 runs 0..7 by 1, and steps by valAxisMajorUnit, rounding the automatic maximum up to a whole step
 * (12..48 by 20 runs 0..60). A parity slide after the others (no page number moves) and the WASM chartBar3DAxis deck,
 * which crops each chart. The boxes are light and the charts small: the projection still differs from LibreOffice's
 * (#541), and in the default accent its boxes alone take the slide to 0.15.
 */
export function populateChartBar3DAxisFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Three-dimensional value axis", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    const shared: PptxGenJS.IChartOpts = { y: 1.3, w: 3.2, h: 3, chartColors: ["BDD7EE"], showLegend: true, legendPos: "b" };

    slide.addChart("bar3D", [{ name: "Lorem", labels, values: [3, 5, 4, 7] }], { ...shared, x: 1 });
    slide.addChart("bar3D", [{ name: "Lorem", labels, values: [12, 30, 48, 25] }], { ...shared, x: 5.8, valAxisMajorUnit: 20 });
}

/**
 * Data labels on every chart type (#477): an area chart's value and series name (LibreOffice centers them and joins
 * them with "; "), a radar chart's values beside its points, a scatter chart's own point labels for showLabel and a
 * bar3D chart's values above its bars. A parity slide after the others (no page number moves) and the WASM
 * chartOptionLabels deck, which crops each chart.
 */
export function populateChartOptionLabelFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Data labels on every chart type", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    const shared: PptxGenJS.IChartOpts = { w: 4.4, h: 2.3, dataLabelFontSize: 10 };

    slide.addChart("area", [{ name: "Lorem", labels, values: [3, 5, 4, 7] }], { ...shared, x: 0.4, y: 0.8, showValue: true, showSerName: true });
    slide.addChart("radar", [{ name: "Lorem", labels, values: [3, 5, 4, 7] }], { ...shared, x: 5.2, y: 0.8, showValue: true });
    slide.addChart(
        "scatter",
        [
            { name: "X", values: [1, 2, 3, 4] },
            { name: "Lorem", labels: ["Alpha", "Beta", "Gamma", "Delta"], values: [3, 5, 4, 7] },
        ],
        { ...shared, x: 0.4, y: 3.2, showLabel: true },
    );
    slide.addChart("bar3D", [{ name: "Lorem", labels, values: [3, 5, 4, 7] }], { ...shared, x: 5.2, y: 3.2, chartColors: ["BDD7EE"], showValue: true });
}

/**
 * Axis options on radar, bar3D and line charts (#561, #479): a radar chart numbers its first spoke 0..10 by 5 and runs
 * its categories clockwise; a bar3D chart draws its value and category titles, its category labels in their color and
 * its value gridlines in theirs; a maxMin line chart draws its value axis downwards with the category labels at the
 * top. A parity slide after the others (no page number moves) and the WASM chartOptionAxes deck, which crops each chart.
 */
export function populateChartOptionAxisFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Axis options on every chart type", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const labels = ["Q1", "Q2", "Q3", "Q4", "Q5"];
    const data = [{ name: "Lorem", labels, values: [3, 5, 4, 7, 2] }];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 3, h: 2.6 };

    slide.addChart("radar", data, { ...shared, x: 0.2, valGridLine: { color: "A5A5A5" } });
    slide.addChart("bar3D", data, {
        ...shared,
        x: 3.4,
        chartColors: ["BDD7EE"],
        showValAxisTitle: true,
        valAxisTitle: "Units",
        showCatAxisTitle: true,
        catAxisTitle: "Quarter",
        catAxisLabelColor: "C00000",
        valGridLine: { color: "00B050" },
    });
    slide.addChart("line", data, { ...shared, x: 6.6, valAxisOrientation: "maxMin" } as unknown as PptxGenJS.IChartOpts);
}

/**
 * Combo areas and pie labels (#538, #558): a combo of stacked bars then areas, whose areas LibreOffice draws behind the
 * bars and lists first, keeping the categories between the ticks; a line then areas, on the ticks
 * (`<c:crossBetween val="midCat"/>`); a pie with explicit bestFit labels near the rim; and an outEnd pie whose long
 * label on the right LibreOffice wraps. Two parity slides after the others (no page number moves) and the WASM
 * chartComboAreaPieLabels deck, which crops each chart.
 */
export function populateChartComboAreaPieLabelFixture(presentation: Presentation): void {
    const combo = presentation.addSlide();
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, chartColors: ["4472C4", "ED7D31"], showLegend: true, legendPos: "b", legendFontFace: "Arial" };
    const areas: PptxGenJS.IChartMulti = {
        type: "area",
        data: [
            { name: "Sit", labels, values: [2, 3, 2, 3] },
            { name: "Amet", labels, values: [1, 2, 1, 2] },
        ],
        options: {},
    };
    const bars: PptxGenJS.IChartMulti = {
        type: "bar",
        data: [
            { name: "Lorem", labels, values: [3, 5, 4, 7] },
            { name: "Ipsum", labels, values: [5, 2, 6, 4] },
        ],
        options: {},
    };
    const line: PptxGenJS.IChartMulti = { type: "line", data: [{ name: "Dolor", labels, values: [4, 6, 5, 7] }], options: {} };

    combo.addText("Combo bars and areas", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    (combo.addChart as Function)([bars, areas], { ...shared, x: 0.4, barGrouping: "stacked" });
    (combo.addChart as Function)([line, areas], { ...shared, x: 5.2 });

    const pie = presentation.addSlide();
    const data = [{ name: "Share", labels: ["Lorem", "Ipsum", "Dolor", "Sit"], values: [40, 25, 20, 15] }];
    const pieShared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, dataLabelFontFace: "Arial" };

    pie.addText("Pie bestFit and wrapped outEnd labels", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    pie.addChart("pie", data, { ...pieShared, x: 0.4, showValue: true, dataLabelPosition: "bestFit" });
    pie.addChart("pie", data, { ...pieShared, x: 5.2, showLabel: true, showPercent: true, showValue: false, dataLabelPosition: "outEnd" });
}

/**
 * Fallback faces by family and language (#289): characters Arial, Times New Roman, Courier New and Georgia lack, which
 * LibreOffice draws from DejaVu Sans, DejaVu Serif or DejaVu Sans Mono, Noto Color Emoji and the regional Noto CJK face
 * of the run's family, and U+2011, which it draws with the face's U+2010. A parity slide after the others (no page
 * number moves) and the WASM fallbackFaces deck, which crops each box: a face of each generic family under en-US, then
 * Han, kana and Hangul alone under three regions (LibreOffice widens a space between Latin and Han under one; HK takes
 * its kana and Hangul from the JP and KR faces, a shortcut in target/libreoffice.ts); a second slide holds the #403
 * cases (normalize/fallback.ts).
 */
export function populateFallbackFaceFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();
    // Symbols and emoji only under en-US, though the lang is not what moves them (#575): LibreOffice 26.2 can draw
    // ⇒ ① ✓ over each other in an Arial box under en-US, no lang or zh-HK alike when emoji follow them in the paragraph
    // (one emoji overlaps ⇒ ①, three ⇒ ① ✓; without the emoji it does not), and whether it does depends on the
    // document's earlier slides. Measured on synthetic decks; no rule the profile could state yet.
    const cases = [
        ["Arial", "en-US", "Lorem ⇒ ① ✓ ★ ↉ ₹ ⠁ non‑breaking ❤ ✔ ⚠ 这是 骨 あ 한"],
        ["Times New Roman", "en-US", "Lorem ⇒ ① ✓ ★ ↉ ₹ ⠁ non‑breaking ❤ ✔ ⚠ 这是 骨 あ 한"],
        ["Courier New", "en-US", "Lorem ⇒ ① ✓ ★ ↉ ₹ ⠁ non‑breaking ❤ ✔ ⚠ 这是 骨 あ 한"],
        ["Georgia", "zh-TW", "这是骨直次化角今令あア한글"],
        ["Times New Roman", "zh-HK", "这是骨直次化角今令"],
        ["Courier New", "ja-JP", "这是骨直次化角今令あア한글"],
    ] as const;

    slide.addText("Fallback faces by family and language", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    for (const [index, [fontFace, lang, text]] of cases.entries()) {
        const box = { x: 0.4 + (index % 2) * 4.7, y: 0.9 + Math.floor(index / 2) * 1.5, w: 4.4, h: 1.3 };

        slide.addText(text, { ...box, fontFace, lang, fontSize: 20, color: "363636", fill: { color: "F2F2F2" }, margin: 6, valign: "middle" });
    }

    // The #403 decks, in Arial: Han split into runs of identical options, another colour and weight (PowerPoint carries
    // the held East Asian face into the first only), a wrapped Han line, Emoji characters Arial has and keycaps.
    const runs = presentation.addSlide();
    const box = { fontFace: "Arial", fontSize: 20, color: "363636", fill: { color: "F2F2F2" }, margin: 6, valign: "middle" } as const;

    runs.addText("Fallback faces across runs, emoji and keycaps", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    runs.addText([{ text: "这" }, { text: "是" }, { text: " 这" }, { text: "是", options: { color: "C00000" } }, { text: " 这" }, { text: "是", options: { bold: true } }], { ...box, x: 0.4, y: 0.9, w: 4.4, h: 1.3 });
    runs.addText("这是这是这是这是这是这是", { ...box, x: 5.1, y: 0.9, w: 2.2, h: 1.3 });
    runs.addText("x☺x ©®™ ↔ ♥ ♠ ‼ ☼ ▲", { ...box, x: 0.4, y: 2.4, w: 4.4, h: 1.3 });
    runs.addText("x1️⃣x x#️⃣x x*️⃣x x2⃣x", { ...box, x: 5.1, y: 2.4, w: 4.4, h: 1.3 });
}

/**
 * Category-axis and point options (#566): turned labels on a red dashed axis line, the value axis at the last category,
 * a reversed category axis with inverted colors (whose points drop the data border), a line crossed at 4 with its
 * labels at the top, and overlapping outlined bars with series-colored label boxes. A parity slide after the others (no
 * page number moves) and the WASM chartCategoryOptions deck, which crops each chart.
 */
export function populateChartCategoryOptionFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Category axis and point options", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    const lorem = { name: "Lorem", labels, values: [3, -2, 4, 7] };
    const pair = [
        { name: "Lorem", labels, values: [3, 5, 4, 7] },
        { name: "Ipsum", labels, values: [5, 2, 6, 4] },
    ];
    // No gridlines and a fixed unit: the page scores the options, not gridline offsets or LibreOffice's label thinning.
    const shared: PptxGenJS.IChartOpts = { w: 4.4, h: 2.3, valGridLine: { style: "none" }, valAxisMajorUnit: 2 };

    slide.addChart("bar", [lorem], { ...shared, x: 0.4, y: 0.8, catAxisLabelRotate: 45, catAxisLineColor: "FF0000", catAxisLineSize: 2, catAxisLineStyle: "dash", catAxisCrossesAt: "max" } as unknown as PptxGenJS.IChartOpts);
    slide.addChart("bar", [lorem], { ...shared, x: 5.2, y: 0.8, catAxisOrientation: "maxMin", invertedColors: ["FFC000"], dataBorder: { pt: 2, color: "000000" } } as unknown as PptxGenJS.IChartOpts);
    slide.addChart("line", pair, { ...shared, x: 0.4, y: 3.2, valAxisCrossesAt: 4, catAxisLabelPos: "high" } as PptxGenJS.IChartOpts);
    slide.addChart("bar", pair, { ...shared, x: 5.2, y: 3.2, barOverlapPct: 50, showValue: true, dataLabelBkgrdColors: true, dataLabelColor: "FFFFFF", dataBorder: { pt: 1, color: "404040" } });
}

/**
 * Data tables, title placement and the depth axis (#567, #566): a column and a line chart with data tables (LibreOffice
 * 26.2 draws their text without borders or keys), a turned title, and a bar3D chart with a placed title, a series-axis
 * title and colored series names. A parity slide after the others (no page number moves) and the WASM chartDataTable
 * deck, which crops each chart.
 */
export function populateChartDataTableFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Data tables, titles and the depth axis", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    const pair = [
        { name: "Lorem", labels, values: [3, 5, 4, 7] },
        { name: "Ipsum", labels, values: [5, 2, 6, 4] },
    ];
    // As on the category options slide: no gridlines and a fixed unit.
    const shared: PptxGenJS.IChartOpts = { w: 4.4, h: 2.3, valGridLine: { style: "none" }, valAxisMajorUnit: 2 };

    slide.addChart("bar", pair, { ...shared, x: 0.4, y: 0.8, showDataTable: true, dataTableFontSize: 9 });
    slide.addChart("line", pair, { ...shared, x: 5.2, y: 0.8, showDataTable: true, dataTableFontSize: 10 });
    slide.addChart("bar", pair, { ...shared, x: 0.4, y: 3.2, showTitle: true, title: "Lorem", titleRotate: 20 });
    slide.addChart("bar3D", pair, {
        ...shared,
        // Light boxes, as on the bar3D axis slide: the projection still differs from LibreOffice's (#541).
        x: 5.6,
        y: 3.2,
        w: 3.45,
        valAxisMajorUnit: 5,
        chartColors: ["BDD7EE", "F8CBAD"],
        barGrouping: "standard",
        showTitle: true,
        title: "Lorem",
        titlePos: { x: 0.2, y: 0.1 },
        showSerAxisTitle: true,
        serAxisTitle: "Series",
        serAxisLabelColor: "C00000",
    });
}

/**
 * A bestFit pie's ring (#572): narrow 70/15/8/4/3 slices whose percentages all fit inside but not in LibreOffice's small
 * first ring, which shrinks the final one, and the same pie with category names, whose last label goes outside. A parity
 * slide after the others (no page number moves) and the WASM chartPieBestFit deck, which crops each chart.
 */
export function populateChartPieBestFitFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Pie bestFit rings", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const data = [{ name: "Lorem", labels: ["Lorem", "Ipsum", "Dolor", "Sit", "Amet"], values: [70, 15, 8, 4, 3] }];
    const shared: PptxGenJS.IChartOpts = { y: 0.9, w: 4.4, h: 4.1, dataLabelPosition: "bestFit", dataLabelFontFace: "Arial", showPercent: true, showValue: false };

    slide.addChart("pie", data, { ...shared, x: 0.4 });
    slide.addChart("pie", data, { ...shared, x: 5.2, showLabel: true });
}

/**
 * Automatic value-axis scales (#585, #548): LibreOffice limits a value axis's steps to about as many as its labels fit
 * along it, so 3, 5, 4, 7 keeps 0..8 by 1, 14pt labels on 3..16 take 0..20 by 5, and stacked
 * horizontal bars with totals up to 16 keep 0..18 by 2 along their width (PowerPoint 0..20 by 5); a bubble chart's x
 * axis takes the scatter scale (1..4 gives 0.5..4.5 by 0.5) whatever the bubble sizes. A parity slide after the others (no page number moves)
 * and the WASM chartAutomaticScale deck, which crops each chart.
 */
export function populateChartAutomaticScaleFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Automatic value-axis scales", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    // Light fills, as on the bar3D axis slide: the page scores the axes, not the bubble sizes or bar offsets.
    const shared: PptxGenJS.IChartOpts = { w: 4.4, h: 2.3, valAxisLabelFontFace: "Arial", catAxisLabelFontFace: "Arial", chartColors: ["BDD7EE", "F8CBAD"] };

    slide.addChart("bar", [{ name: "Lorem", labels, values: [3, 5, 4, 7] }], { ...shared, x: 0.4, y: 0.8 });
    slide.addChart("bar", [{ name: "Lorem", labels, values: [3, 9, 16, 12] }], { ...shared, x: 5.2, y: 0.8, valAxisLabelFontSize: 14 });
    slide.addChart(
        "bar",
        [
            { name: "Lorem", labels, values: [3, 5, 9, 7] },
            { name: "Ipsum", labels, values: [4, 6, 7, 5] },
        ],
        { ...shared, x: 0.4, y: 3.2, barDir: "bar", barGrouping: "stacked" },
    );
    slide.addChart(
        "bubble",
        [
            { name: "X", values: [1, 2, 3, 4] },
            { name: "Lorem", values: [3, 5, 4, 7], sizes: [4, 9, 2, 6] },
        ],
        { ...shared, x: 5.2, y: 3.2 },
    );
}

/**
 * Date category axes (#580): monthly serials labelled every two months with a minor tick each month, daily serials
 * with empty days between them, a time line trimmed by catAxisMinVal and catAxisMaxVal whose lines run on toward the
 * points outside it (#593), and a scatter x axis with its own bounds and step. The minor tick mark is spelled "out":
 * LibreOffice 26.2.6 draws no tick for PptxGenJS's typed "outside" (#630); the cast is for that untyped OOXML name. A parity slide after the others (no page number moves) and the
 * WASM chartDateAxis deck, which crops each chart.
 */
export function populateChartDateAxisFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Date category axes", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    // Excel serials: 45292 is 1 January 2024, 45323 1 February.
    const months = ["45292", "45323", "45352", "45383", "45413", "45444"];
    const days = ["45292", "45295", "45297", "45301"];
    const series = (labels: string[]) => [
        { name: "Lorem", labels, values: [3, 5, 4, 7, 6, 5].slice(0, labels.length) },
        { name: "Ipsum", labels, values: [5, 2, 6, 4, 3, 5].slice(0, labels.length) },
    ];
    // As on the category options slide: no gridlines and a fixed unit.
    const shared: PptxGenJS.IChartOpts = { w: 4.4, h: 2.3, valGridLine: { style: "none" }, valAxisMajorUnit: 2 };

    slide.addChart("line", series(months), {
        ...shared,
        x: 0.4,
        y: 0.8,
        catLabelFormatCode: "mmm-yy",
        catAxisMajorUnit: 2,
        catAxisMajorTimeUnit: "months",
        catAxisMinorTickMark: "out" as PptxGenJS.ChartAxisTickMark,
        catAxisMinorUnit: 1,
        catAxisMinorTimeUnit: "months",
    });
    slide.addChart("bar", series(days), { ...shared, x: 5.2, y: 0.8, catLabelFormatCode: "d-mmm" });
    slide.addChart("line", series(months), { ...shared, x: 0.4, y: 3.2, catLabelFormatCode: "yyyy-mm", catAxisMinVal: 45323, catAxisMaxVal: 45413 });
    slide.addChart(
        "scatter",
        [
            { name: "X", values: [1, 2, 3, 4, 5] },
            { name: "Lorem", values: [3, 5, 4, 7, 6] },
        ],
        { ...shared, x: 5.2, y: 3.2, catAxisMinVal: 0, catAxisMaxVal: 8, catAxisMajorUnit: 2, catGridLine: { style: "none" } },
    );
}

/**
 * Per-type and per-chart-type axis options (#590, #581, #582, #583): a combo whose bar type stacks in its own colors
 * under a thick square-marked line type, a combo with a secondary axis and its category axis crossed at 3, a
 * radar chart running counterclockwise with its values on the second spoke, a horizontal bar chart with a data table
 * and cross ticks, and a bar3D chart with series gridlines. A parity slide after the others (no page number moves) and
 * the WASM chartTypeOptions deck, which crops each chart.
 */
export function populateChartTypeOptionFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Combo types, secondary axes, radar, tables and depth gridlines", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 20, bold: true, color: "17365D", margin: 0 });
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    const pair = [
        { name: "Lorem", labels, values: [3, 5, 4, 7] },
        { name: "Ipsum", labels, values: [5, 2, 6, 4] },
    ];
    const line = [{ name: "Dolor", labels, values: [9, 12, 11, 14] }];
    // Light colors, as on the bar3D axis slide: a pixel of offset on a dark line or bar costs more than the option it scores.
    const shared: PptxGenJS.IChartOpts = { w: 2.95, h: 2.3, valGridLine: { style: "none" }, chartColors: ["9DC3E6", "F4B183", "A9D18E"] };

    (slide.addChart as Function)(
        [
            { type: "bar", data: pair, options: { barGrouping: "stacked", chartColors: ["F4B183", "A9D18E"] } },
            { type: "line", data: line, options: { chartColors: ["9DC3E6"], lineSize: 4, lineDataSymbol: "square" } },
        ],
        { ...shared, x: 0.3, y: 0.8, valAxisMajorUnit: 4 },
    );
    (slide.addChart as Function)(
        [
            { type: "bar", data: pair, options: {} },
            { type: "line", data: [{ name: "Dolor", labels, values: [100, 300, 200, 400] }], options: { secondaryValAxis: true, secondaryCatAxis: false } },
        ],
        { ...shared, x: 3.5, y: 0.8, valAxisCrossesAt: 3, valAxes: [{ valGridLine: { style: "none" } }, { valGridLine: { style: "none" } }] },
    );
    slide.addChart("radar", pair, { ...shared, x: 6.7, y: 0.8, catAxisOrientation: "maxMin", catAxisCrossesAt: 2 } as unknown as PptxGenJS.IChartOpts);
    slide.addChart("bar", pair, { ...shared, x: 0.3, y: 3.2, w: 4.4, barDir: "bar", valAxisMajorUnit: 2, showDataTable: true, catAxisMajorTickMark: "cross", valAxisMajorTickMark: "cross" });
    slide.addChart("bar3D", pair, {
        ...shared,
        // Light boxes, as on the bar3D axis slide: the projection still differs from LibreOffice's (#541).
        x: 5.6,
        y: 3.2,
        w: 3.45,
        valAxisMajorUnit: 5,
        chartColors: ["BDD7EE", "F8CBAD"],
        barGrouping: "standard",
        serGridLine: { color: "C00000", size: 1 },
    });
}

/**
 * Chart options read from where PptxGenJS writes them (#595, #596, #594, #591, #593): a fixed major unit with automatic
 * bounds, a combo whose bar type has its own opacity and border beside two line types of their own width and marker
 * under chart-level value axis options and valAxes, a secondary axis with its own fixed step, a scatter chart whose
 * axes cross inside the plot, and a data table under a date axis. A parity slide after the others (no page
 * number moves) and the WASM chartOptionSources deck, which crops each chart.
 */
export function populateChartOptionSourceFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Steps, combo styles, crossings and date tables", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 20, bold: true, color: "17365D", margin: 0 });
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    const pair = [
        { name: "Lorem", labels, values: [3, 5, 4, 7] },
        { name: "Ipsum", labels, values: [5, 2, 6, 4] },
    ];
    // Light colors, as on the combo types slide: a pixel of offset on a dark line or bar costs more than the option it scores.
    const shared: PptxGenJS.IChartOpts = { w: 2.95, h: 2.3, valGridLine: { style: "none" }, chartColors: ["9DC3E6", "F4B183", "A9D18E"] };

    // 2..7 by 2: LibreOffice 26.2.6 widens the automatic bounds to 2..8, a whole step (#595).
    slide.addChart("line", pair, { ...shared, x: 0.3, y: 0.8, valAxisMajorUnit: 2 });
    (slide.addChart as Function)(
        [
            { type: "bar", data: pair, options: { chartColorsOpacity: 60, dataBorder: { pt: 1, color: "7F7F7F" } } },
            { type: "line", data: [{ name: "Dolor", labels, values: [2, 6, 3, 5] }], options: { chartColors: ["A9D18E"], lineSize: 1, lineDataSymbol: "circle" } },
            { type: "line", data: [{ name: "Amet", labels, values: [6, 3, 7, 2] }], options: { chartColors: ["C9C9C9"], lineSize: 4, lineDataSymbol: "square" } },
        ],
        { ...shared, x: 3.5, y: 0.8, valAxisLabelColor: "7030A0", valAxisMaxVal: 8, valAxes: [{ valAxisMajorUnit: 2 }] },
    );
    (slide.addChart as Function)(
        [
            { type: "bar", data: pair, options: {} },
            { type: "line", data: [{ name: "Dolor", labels, values: [100, 300, 200, 400] }], options: { chartColors: ["A9D18E"], secondaryValAxis: true } },
        ],
        { ...shared, x: 6.7, y: 0.8, valAxes: [{}, { valAxisMajorUnit: 100 }] },
    );
    slide.addChart(
        "scatter",
        [
            { name: "X", values: [1, 2, 3, 4, 5, 6] },
            { name: "Lorem", values: [10, 22, 15, 30, 25, 18] },
        ],
        { ...shared, x: 0.3, y: 3.2, w: 4.4, catAxisCrossesAt: 1, valAxisCrossesAt: 5, catGridLine: { style: "none" } } as PptxGenJS.IChartOpts,
    );
    // Excel serials: 45292 is 1 January 2024.
    const months = ["45292", "45323", "45352", "45383"];

    slide.addChart("line", [{ name: "Lorem", labels: months, values: [3, 5, 4, 7] }], { ...shared, x: 5.2, y: 3.2, w: 4.4, valAxisMajorUnit: 2, catLabelFormatCode: "mmm-yy", showDataTable: true });
}

/**
 * bar3D crossings, high category labels and a data table, and a secondary category axis (#591, #592, #603): LibreOffice
 * 26.2.6 grows the bars from valAxisCrossesAt, stands the value labels at catAxisCrossesAt, moves `high` labels to the
 * back wall's top, draws a bar3D table with its borders and keys, and draws catAxes[1]'s labels over the primary ones
 * with its title above the plot. A parity slide after the others (no page number moves).
 */
export function populateChartAxisPlacementFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("bar3D crossings, tables and a secondary category axis", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    const pair = [
        { name: "Lorem", labels, values: [3, 5, 4, 7] },
        { name: "Ipsum", labels, values: [5, 2, 6, 4] },
    ];
    // Light boxes and no gridlines, as on the bar3D axis and data table slides: the projection still differs from
    // LibreOffice's (#541).
    const bar3D: PptxGenJS.IChartOpts = { w: 4.4, h: 2.3, valGridLine: { style: "none" }, chartColors: ["DEEBF7", "FBE5D6"], barGrouping: "standard", catAxisLabelFontFace: "Arial", valAxisLabelFontFace: "Arial" };

    slide.addChart("bar3D", pair, { ...bar3D, x: 0.4, y: 0.8, catAxisCrossesAt: 2, valAxisCrossesAt: 4 } as PptxGenJS.IChartOpts);
    slide.addChart("bar3D", pair, { ...bar3D, x: 5.2, y: 0.8, showDataTable: true, showDataTableHorzBorder: true, showDataTableVertBorder: true, showDataTableOutline: true, showDataTableKeys: true, dataTableFontSize: 9 });
    slide.addChart("bar3D", pair, { ...bar3D, x: 0.4, y: 3.2, catAxisLabelPos: "high" });
    const combo: PptxGenJS.IChartMulti[] = [
        { type: "bar", data: pair, options: { barGrouping: "clustered" } },
        { type: "line", data: [{ name: "Dolor", labels, values: [6, 9, 7, 10] }], options: { secondaryValAxis: true, secondaryCatAxis: true } },
    ];

    // PptxGenJS takes a combo chart's options second, where its declarations type the data.
    (slide.addChart as Function)(combo, {
        x: 5.2,
        y: 3.2,
        w: 4.4,
        h: 2.3,
        catAxisLabelFontFace: "Arial",
        valAxisLabelFontFace: "Arial",
        // Light columns: a pixel's shift of a saturated column outweighs the labels this slide is for.
        chartColors: ["DEEBF7", "FBE5D6", "F4B183"],
        valAxes: [{}, {}],
        catAxes: [{}, { catAxisLabelColor: "C00000", showCatAxisTitle: true, catAxisTitle: "Secondary" }],
    });
}

/**
 * `nextTo` axis labels beside an axis line inside the plot (#584): LibreOffice 26.2.6 draws a column chart's category
 * labels under the line at 0, a horizontal bar chart's names (nextTo by default) left of it, both over the bars, and
 * labels that follow valAxisCrossesAt and catAxisCrossesAt. Two parity slides after the others (no page number moves),
 * two charts each: four on one page put it over the 0.12 page limit on plot-area spacing alone, each chart's crop within
 * 0.08.
 */
export function populateChartLabelsAtLineFixture(presentation: Presentation): void {
    const atZero = presentation.addSlide();
    const atCrossing = presentation.addSlide();

    atZero.addText("Axis labels beside a moved axis line", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    atCrossing.addText("Axis labels beside a crossing axis line", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    const negative = [{ name: "Lorem", labels, values: [5, -3, 7, -6] }];
    const rising = [{ name: "Lorem", labels, values: [2, 5, 8, 4] }];
    // Light bars, as on the other chart slides: a pixel's shift of a saturated bar outweighs the labels this slide is for.
    const shared: PptxGenJS.IChartOpts = { w: 4.4, h: 2.3, chartColors: ["BDD7EE"], catAxisLabelFontFace: "Arial", valAxisLabelFontFace: "Arial" };

    atZero.addChart("bar", negative, { ...shared, x: 0.4, y: 0.8, catAxisLabelPos: "nextTo" });
    atZero.addChart("bar", negative, { ...shared, x: 5.2, y: 0.8, barDir: "bar" });
    atCrossing.addChart("bar", rising, { ...shared, x: 0.4, y: 0.8, catAxisLabelPos: "nextTo", valAxisCrossesAt: 3, catAxisCrossesAt: 2 } as PptxGenJS.IChartOpts);
    atCrossing.addChart("bar", rising, { ...shared, x: 5.2, y: 0.8, barDir: "bar", valAxisLabelPos: "nextTo", catAxisCrossesAt: 2 } as PptxGenJS.IChartOpts);
}

/**
 * Date axis cases left after #593 (#631): a combo chart's stacked columns with several dates in one month's slot, each
 * series' point stacked on the same point of the series before it, and its line; a bar3D chart's data table on a time line with an empty
 * slot, a column a slot wide per category; a bar3D time line with minor ticks, which LibreOffice 26.2.6 draws
 * without category tick marks (PowerPoint draws them); and a stacked area over the same shared slots, traced through
 * each slot's points in order. A parity slide after the others (no page number moves).
 */
export function populateChartDateSlotFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Stacked date slots and bar3D time lines", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    // Excel serials: 45294 is 3 January 2024; three dates in January, two in February, three in March.
    const shared = ["45294", "45303", "45316", "45327", "45342", "45353", "45365", "45379"];
    const months = ["45292", "45323", "45413", "45444"];
    // Light bars and no gridlines, as on the other chart slides.
    const options: PptxGenJS.IChartOpts = { w: 4.4, h: 2.3, valGridLine: { style: "none" }, chartColors: ["BDD7EE", "F8CBAD"], catAxisLabelFontFace: "Arial", valAxisLabelFontFace: "Arial" };

    // The stacked columns are a combo chart's bar type in PptxGenJS's documented form (its own barDir and barGrouping,
    // #696), with a line through its points in order, a vertical jump between the dates of a slot.
    const columns: PptxGenJS.IChartMulti[] = [
        {
            type: "bar",
            data: [
                { name: "Lorem", labels: shared, values: [3, 5, 4, 7, 6, 8, 5, 9] },
                { name: "Ipsum", labels: shared, values: [3, 6, 5, 7, 4, 8, 6, 5] },
            ],
            options: { barDir: "col", barGrouping: "stacked" },
        },
        { type: "line", data: [{ name: "Dolor", labels: shared, values: [2, 4, 3, 6, 5, 7, 4, 8] }], options: { chartColors: ["7F7F7F"] } },
    ];

    (slide.addChart as Function)(columns, { ...options, x: 0.4, y: 0.8, catLabelFormatCode: "mmm-yy", catAxisBaseTimeUnit: "months" });
    // One color: with two, PptxGenJS writes each point of a single series an outline-only <c:dPt>, which LibreOffice
    // and PowerPoint fill with accent1 4472C4 (#507), and the projection still differs from LibreOffice's (#541), so a
    // dark box costs more than the ticks and table it scores. One entry gets no <c:dPt> and keeps its light fill.
    const light3D: PptxGenJS.IChartOpts = { chartColors: ["BDD7EE"] };

    slide.addChart("bar3D", [{ name: "Lorem", labels: months, values: [3, 5, 4, 7] }], { ...options, ...light3D, x: 5.2, y: 0.8, catLabelFormatCode: "mmm-yy", showDataTable: true, dataTableFontSize: 9 });
    slide.addChart("bar3D", [{ name: "Lorem", labels: ["45292", "45323", "45352", "45383", "45413", "45444"], values: [3, 5, 4, 7, 6, 5] }], {
        ...options,
        ...light3D,
        x: 0.4,
        y: 3.2,
        catLabelFormatCode: "mmm-yy",
        catAxisMajorUnit: 2,
        catAxisMajorTimeUnit: "months",
        catAxisMinorTickMark: "out" as PptxGenJS.ChartAxisTickMark,
        catAxisMinorUnit: 1,
        catAxisMinorTimeUnit: "months",
    });
    slide.addChart(
        "area",
        [
            { name: "Lorem", labels: shared, values: [3, 5, 4, 7, 6, 8, 5, 9] },
            { name: "Ipsum", labels: shared, values: [3, 6, 5, 7, 4, 8, 6, 5] },
        ],
        { ...options, x: 5.2, y: 3.2, barGrouping: "stacked", catLabelFormatCode: "mmm-yy", catAxisBaseTimeUnit: "months" },
    );
}

/**
 * Underline and strike in vertical text (#570): the Puppeteer print step draws a `vert` box's pieces as it draws a
 * horizontal one's, along its lines and left of the baseline, on the glyphs' under side. One line per box, in a box as
 * wide as the line (1.2 x 20pt, 32px), so the anchor across the line has no room to act; populateVerticalTextFixture()
 * covers the anchor and the order of the lines (#654). Page score only. A parity slide after the others (no page
 * number moves).
 */
export function populateVerticalDecorationFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();
    const boxes: { x: number; runs: PptxGenJS.TextProps[] }[] = [
        {
            x: 1.5,
            runs: [
                { text: "Lorem ipsum ", options: { underline: { style: "sng" } } },
                { text: "dolor", options: { strike: "sngStrike" } },
            ],
        },
        {
            x: 3.5,
            runs: [
                { text: "Sit amet ", options: { underline: { style: "dbl", color: "C00000" } } },
                { text: "elit", options: { strike: "dblStrike" } },
            ],
        },
        {
            x: 5.5,
            runs: [
                { text: "Consectetur ", options: { underline: { style: "dash" } } },
                { text: "adipiscing", options: { underline: { style: "wavy" } } },
            ],
        },
    ];

    slide.addText("Underline and strike in vertical text", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    for (const { x, runs } of boxes) {
        slide.addText(runs, { x, y: 1, w: 1 / 3, h: 4.2, vert: "vert", fontFace: "Arial", fontSize: 20, color: "363636", align: "center", valign: "middle", margin: 0 });
    }
}

/**
 * Vertical text's line order and anchor (#654): PowerPoint and LibreOffice turn a `vert` box's text area a quarter
 * clockwise, its first line at the right and `top` anchoring there, and a `vert270` box's a quarter counter-clockwise,
 * read bottom to top, its first line at the left. Underline and strike sit on the glyphs' under side. A parity slide
 * after the others (no page number moves).
 */
export function populateVerticalTextFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();
    const runs: PptxGenJS.TextProps[] = [{ text: "Lorem ipsum dolor ", options: { underline: { style: "sng" } } }, { text: "sit amet", options: { strike: "sngStrike", breakLine: true } }, { text: "Second line" }];

    slide.addText("Vertical text order and anchor", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    for (const { vert, valign, x, y, w, h } of VERTICAL_TEXT_CASES) {
        slide.addText(runs, { x, y, w, h, vert, valign, fontFace: "Arial", fontSize: 16, color: "363636", line: { color: "A6A6A6", width: 0.5 } });
    }
}

/**
 * A combo chart's percentStacked bars (#537): PptxGenJS writes `<c:grouping val="percentStacked"/>` on the bar element
 * only, and LibreOffice 26.2 stacks those bars by value, as "stacked" (`comboPercentBarStack`), on the axis it shares
 * with the line; PowerPoint draws each as its share of 1. Beside it a horizontal combo chart (#696). A parity slide after
 * the others (no page number moves).
 */
export function populateChartComboPercentFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();
    const labels = ["Q1", "Q2", "Q3", "Q4"];
    const columns: PptxGenJS.IChartMulti = {
        type: "bar",
        data: [
            { name: "Lorem", labels, values: [3, 5, 4, 7] },
            { name: "Ipsum", labels, values: [5, 2, 6, 4] },
        ],
        options: {},
    };
    const line: PptxGenJS.IChartMulti = { type: "line", data: [{ name: "Sit", labels, values: [6, 9, 7, 10] }], options: {} };

    slide.addText("Combo chart percentStacked and horizontal bars", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    (slide.addChart as Function)([columns, line], {
        x: 0.4,
        y: 0.9,
        w: 6,
        h: 4.4,
        barGrouping: "percentStacked",
        catAxisLabelFontFace: "Arial",
        valAxisLabelFontFace: "Arial",
        legendFontFace: "Arial",
        chartColors: ["BDD7EE", "F8CBAD", "A5A5A5"],
        showLegend: true,
        legendPos: "b",
    });
    // A bar type's own barDir `bar` turns the combo horizontal whatever the chart's (#696): PowerPoint draws the line as
    // on a column chart over the same plot, LibreOffice along the bars.
    (slide.addChart as Function)([{ ...columns, options: { barDir: "bar" } }, line], {
        x: 6.6,
        y: 0.9,
        w: 3,
        h: 4.4,
        catAxisLabelFontFace: "Arial",
        valAxisLabelFontFace: "Arial",
        legendFontFace: "Arial",
        chartColors: ["BDD7EE", "F8CBAD", "A5A5A5"],
        showLegend: true,
        legendPos: "b",
    });
}

/**
 * A text box's shadow under a translucent fill (#639): PowerPoint casts it from everything the box draws, so the fill's
 * share shows through the fill, soft at the shadow's blur, and the glyphs' share shows dimmed by the fill, and plain
 * past it (#724). Two parity slides after the others (no page number moves).
 */
export function populateTranslucentShadowFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();

    slide.addText("Shadows under translucent fills", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    for (const { x, y, w, h, fill, shadow } of TRANSLUCENT_SHADOW_CASES) {
        slide.addText("Lorem ipsum dolor", { x, y, w, h, fill: { ...fill }, shadow: { ...shadow }, fontFace: "Arial", fontSize: 28, bold: true, color: "17365D", align: "center", valign: "middle", margin: 4 });
    }

    const edges = presentation.addSlide();

    edges.addText("Glyph shadows past translucent fills", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    for (const { x, y, w, h, fill, shadow, ...rest } of TRANSLUCENT_SHADOW_EDGE_CASES) {
        const shape = "shape" in rest ? { shape: rest.shape, ...(rest.shape === "roundRect" ? { rectRadius: 0.3 } : {}) } : {};

        edges.addText("Lorem ipsum dolor", { x, y, w, h, ...shape, fill: { ...fill }, shadow: { ...shadow }, fontFace: "Arial", fontSize: 28, bold: true, color: "17365D", align: "center", valign: "middle", margin: 4 });
    }
}

/**
 * Keycaps in vertical text (#741): PowerPoint keeps a keycap whole on a `vert` or `vert270` line, turned with its glyphs
 * and 2812/2048 em along it; in a stacked (`wordArtVert`) column each takes a cell of its own. Keycaps at a line's start,
 * in its middle and in a row. The PowerPoint target draws them as rings (tests/wasm.test.ts compares both renderers);
 * this parity slide, on the LibreOffice target, keeps them as text. Page score only. A parity slide after the others (no
 * page number moves).
 */
export function populateVerticalKeycapFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();
    const text = "1\uFE0F\u20E3Lorem 2\uFE0F\u20E3 ipsum #\uFE0F\u20E3*\uFE0F\u20E3";

    slide.addText("Keycaps in vertical text", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    for (const [index, vert] of (["vert", "vert270", "eaVert", "wordArtVert", "wordArtVertRtl"] as const).entries()) {
        slide.addText(text, { x: 0.4 + index * 1.9, y: 0.9, w: 1.2, h: 4.4, vert, valign: "top", fontFace: "Arial", fontSize: 18, color: "363636", line: { color: "A6A6A6", width: 0.5 } });
    }
}

/**
 * Stacked boxes with a keycap (#740): PowerPoint stacks a `wordArtVert` box whose text holds a keycap by glyph ink, each
 * character its face's room above, its ink and a room below, the keycap's emoji and its U+20E3 square one after the
 * other (tests/stackedInk.test.ts compares both renderers). Arial and Calibri, wrapped at 12pt, right to left, and runs of
 * other sizes. This parity slide, on the LibreOffice target, keeps one character per line and the keycaps as text. Page
 * score only. A parity slide after the others (no page number moves).
 */
export function populateStackedInkFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();
    const keycap = "1\uFE0F\u20E3";
    const box = { y: 0.9, w: 1.2, h: 4.4, vert: "wordArtVert", valign: "top", fontFace: "Arial", fontSize: 18, color: "363636", line: { color: "A6A6A6", width: 0.5 } } as const;

    slide.addText("Keycaps in stacked columns", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });
    slide.addText(`${keycap}Lorem ipsum`, { ...box, x: 0.4 });
    slide.addText(`${keycap}Lorem ipsum`, { ...box, x: 2.3, fontFace: "Calibri" });
    slide.addText(`${keycap}Lorem ipsum dolor sit amet`, { ...box, x: 4.2, fontSize: 12, h: 1.6 });
    slide.addText(`${keycap}Lorem ipsum dolor`, { ...box, x: 6.1, vert: "wordArtVertRtl", h: 1.8 });
    slide.addText([{ text: keycap }, { text: "Lorem", options: { fontSize: 28 } }, { text: "ipsum", options: { fontSize: 12 } }], { ...box, x: 8.0 });
}

/**
 * More stacked boxes by glyph ink (#740): bold Arial and Times New Roman with their own room below, `charSpacing` after
 * a keycap's emoji and square, an emoji its face maps (☺️ in Arial) stepped as the face's glyph, a keycap whose square
 * starts the next column, and a plain box 8 boxes after a keycap's, which takes its slot and stacks by ink too
 * (tests/stackedInk.test.ts compares both renderers). This parity slide, on the LibreOffice target, keeps one character
 * per line and the keycaps as text. Page score only. A parity slide after the others (no page number moves).
 */
export function populateStackedInkCarryFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();
    const keycap = "1\uFE0F\u20E3";
    const box = { y: 0.9, w: 0.9, h: 4.4, vert: "wordArtVert", valign: "top", fontFace: "Arial", fontSize: 18, color: "363636", line: { color: "A6A6A6", width: 0.5 } } as const;
    const texts = [`${keycap}Lorem ipsum`, `${keycap}Lorem ipsum`, `A${keycap}B`, "A☺️B", `ABCD${keycap}`, "Lorem", "Lorem", "Lorem", "Lorem"];
    const own = [{ bold: true }, { fontFace: "Times New Roman" }, { charSpacing: 5 }, {}, { h: 1.85 }];

    slide.addText("Stacked by ink, carried on", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });

    // The last box is the 9th after the title, 8 after the bold keycap box: it takes that box's slot.
    for (const [index, text] of texts.entries()) {
        slide.addText(text, { ...box, x: 0.3 + index * 1.05, ...own[index] });
    }
}

/**
 * Stacked columns with paragraph spaces and exact spacing (#762, #770): a paragraph's space after lies on its columns'
 * left and its space before on their right, left to right or not, and exact spacing steps each column by it with its
 * characters centred on the column's natural width from where its step starts (a quarter of the overflow left of it
 * where the natural width is wider). Three 18pt Arial paragraphs with 12pt after, the same right to left, exact 20 and
 * 40pt spacing anchored at the top, in the middle and right to left. This parity slide, on the LibreOffice target, keeps
 * one character per line. Page score only. A parity slide after the others (no page number moves).
 */
export function populateStackedSpacingFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();
    const box = { y: 0.9, w: 1.2, h: 4.4, vert: "wordArtVert", valign: "top", fontFace: "Arial", fontSize: 18, color: "363636", line: { color: "A6A6A6", width: 0.5 } } as const;
    const text = [
        { text: "Lorem", options: { breakLine: true } },
        { text: "Ipsum", options: { breakLine: true } },
        { text: "Dolor", options: {} },
    ];
    const own = [{ paraSpaceAfter: 12 }, { paraSpaceAfter: 12, vert: "wordArtVertRtl" }, { lineSpacing: 20 }, { lineSpacing: 40 }, { lineSpacing: 20, valign: "middle" }, { lineSpacing: 40, vert: "wordArtVertRtl" }] as const;

    slide.addText("Stacked spaces and exact spacing", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });

    for (const [index, options] of own.entries()) {
        slide.addText(text, { ...box, x: 0.3 + index * 1.6, ...options });
    }
}

/**
 * Vertical text wider than its box (#750): PowerPoint and LibreOffice overflow a `vert`, `vert270` or `eaVert` box's
 * lines from the anchor, half each side when centred and past the first line's side when anchored at the bottom. Three
 * 16pt Arial paragraphs in boxes 0.6in wide, centred and at the bottom. Page score only. A parity slide after the others
 * (no page number moves).
 */
export function populateVerticalOverflowFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();
    const cases = [
        ["vert", "middle"],
        ["vert", "bottom"],
        ["vert270", "middle"],
        ["vert270", "bottom"],
        ["eaVert", "middle"],
        ["eaVert", "bottom"],
    ] as const;

    slide.addText("Vertical text past its box", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });

    for (const [index, [vert, valign]] of cases.entries()) {
        const text = vert === "eaVert" ? "Lorem ipsum 日本語\nDolor sit\nAmet elit" : "Lorem ipsum\nDolor sit\nAmet elit";

        slide.addText(text, { x: 0.7 + index * 1.55, y: 0.9, w: 0.6, h: 4.4, vert, valign, fontFace: "Arial", fontSize: 16, color: "363636", line: { color: "A6A6A6", width: 0.5 } });
    }
}

/**
 * Mixed Latin and East Asian eaVert and mongolianVert boxes (#714): 18, 28 and 40pt Calibri and Arial with Han in the
 * Traditional Chinese and Japanese faces, the lines PowerPoint places by each face's win metrics. This parity slide, on
 * the LibreOffice target, keeps Chromium's central placement (`winVerticalGlyphs` off); the PowerPoint target moves each
 * run by its `verticalShift` (tests/text.test.ts). Page score only. A parity slide after the others (no page number moves).
 */
export function populateEastAsianVerticalMixedFixture(presentation: Presentation): void {
    const slide = presentation.addSlide();
    const text = [
        { text: "Lorem ", options: {} },
        { text: "这是", options: { lang: "zh-TW" } },
        { text: " ipsum ", options: {} },
        { text: "日本語", options: { lang: "ja-JP" } },
    ];
    const box = { y: 0.9, w: 1.4, h: 4.4, vert: "eaVert", valign: "top", color: "363636", line: { color: "A6A6A6", width: 0.5 } } as const;
    const own = [
        { fontFace: "Calibri", fontSize: 18 },
        { fontFace: "Calibri", fontSize: 28 },
        { fontFace: "Calibri", fontSize: 40 },
        { fontFace: "Arial", fontSize: 28 },
        { fontFace: "Calibri", fontSize: 28, vert: "mongolianVert" },
        { fontFace: "Calibri", fontSize: 28, valign: "middle" },
    ] as const;

    slide.addText("East Asian vertical, mixed faces", { x: 0.5, y: 0.2, w: 9, h: 0.5, fontFace: "Arial", fontSize: 24, bold: true, color: "17365D", margin: 0 });

    for (const [index, options] of own.entries()) {
        slide.addText(text, { ...box, x: 0.3 + index * 1.6, ...options });
    }
}

/** The HTML component slide (#101): a React metric card, a text badge and a flexbox card styled by classes. */
export const HTML_COMPONENT_BOXES = {
    metric: { x: 0.5, y: 0.5, w: 3, h: 1.25 },
    badge: { x: 4, y: 0.5, w: 2, h: 0.5 },
    card: { x: 0.5, y: 2.5, w: 6, h: 1.5 },
};

export function populateHtmlComponentFixture(presentation: Presentation): void {
    const { metric, badge, card } = HTML_COMPONENT_BOXES;

    if (presentation instanceof PdfLapas) {
        registerReactComponent(
            presentation,
            "acme/metric",
            1,
            ({ label, value }: { label: string; value: number }) =>
                createElement("div", { style: { height: "100%", padding: 16, boxSizing: "border-box", background: "#eef2ff", fontFamily: "Arial" } }, createElement("strong", null, label), createElement("div", { style: { fontSize: 32 } }, value)),
            { schema: z.object({ label: z.string(), value: z.number() }) },
        );
        presentation.registerComponent("test/badge", 1, {
            schema: z.object({ label: z.string() }),
            render: props => `<strong style="color: #17365D">${String(props.label)}</strong>`,
        });
        presentation.registerComponent("fixture/card", 1, {
            schema: z.object({ title: z.string(), items: z.array(z.string()) }),
            render: props =>
                `<style>.fx-card{display:flex;flex-direction:column;gap:8px;height:100%;box-sizing:border-box;padding:12px 16px;border:2px solid #4472C4;border-radius:10px;background:#F2F2F2;font-family:Arial;font-size:14px;color:#333333}.fx-card h3{margin:0;font-size:20px;color:#17365D}.fx-row{display:flex;gap:12px}.fx-pill{flex:1;padding:4px 8px;border-radius:6px;background:#DDEBF7;text-align:center}</style>` +
                `<div class="fx-card"><h3>${String(props.title)}</h3><div class="fx-row">${(props.items as string[]).map(item => `<span class="fx-pill">${item}</span>`).join("")}</div></div>`,
        });
        const slide = presentation.addSlide();

        slide.addComponent({ type: "acme/metric", version: 1, props: { label: "Lorem", value: 42 } }, metric);
        slide.addComponent({ type: "test/badge", version: 1, props: { label: "Ipsum" } }, badge);
        slide.addComponent({ type: "fixture/card", version: 1, props: { title: "Lorem ipsum", items: ["Dolor", "Sit amet", "Consectetur"] } }, card);
    } else {
        // Reference: the same boxes and text as PptxGenJS shapes (LibreOffice cannot lay out HTML). LibreOffice puts the
        // badge's baseline 0.7 px lower than the CSS line box does in WASM and Chromium (WASM vs Chromium 0.0062): moved up
        // by 0.7 px, the reference matches WASM's ink (mean difference 1.59 -> 0.016 of 255), so the badge crop's 0.0439
        // is this approximation, not the component (#980).
        const slide = presentation.addSlide();

        slide.addText(
            [
                { text: "Lorem", options: { bold: true, fontSize: 12, breakLine: true } },
                { text: "42", options: { fontSize: 24 } },
            ],
            {
                ...metric,
                fontFace: "Arial",
                fill: { color: "EEF2FF" },
                margin: 12,
                valign: "top",
            },
        );
        slide.addText("Ipsum", { ...badge, bold: true, color: "17365D", fontFace: "Calibri", fontSize: 12, margin: 0, valign: "top" });
        slide.addShape("roundRect", { ...card, fill: { color: "F2F2F2" }, line: { color: "4472C4", width: 1.5 }, rectRadius: 0.1 });
        slide.addText("Lorem ipsum", { x: card.x, y: card.y, w: card.w, h: 0.5, bold: true, color: "17365D", fontFace: "Arial", fontSize: 15, margin: [12, 16, 0, 16], valign: "top" });
    }
}
