// The blackline views' own text (slide markers, labels, change list, summary): its colours, runs and text boxes.
import type { CssColor, NormalizedSlideObject, NormalizedTextParagraph, NormalizedTextRun } from "@pdflapas/model";
import { inches, inchesToPixels, pointsToPixels, pt, px } from "@pdflapas/model";
import { BLACKLINE_DEFAULTS } from "./blacklineDefaults";

/** White and black, the blackline's own text and page colours. */
export const WHITE = "#FFFFFF" as CssColor;
export const BLACK = "#000000" as CssColor;

/** A text run in the blackline's own face: slide markers and the change list. */
export function ownRun(text: string, color: CssColor, sizePt: number, bold: boolean): NormalizedTextRun {
    return {
        text,
        fontFace: BLACKLINE_DEFAULTS.fontFace,
        fontSize: pointsToPixels(pt(sizePt)),
        color,
        bold,
        italic: false,
        decoration: { underline: false, underlineStyle: "solid", strike: false, doubleStrike: false },
        verticalAlign: "baseline",
        baselineOffset: px(0),
        characterSpacing: px(0),
        language: "en-US",
        softBreakBefore: false,
    };
}

/** A text box at `x`, `y`, `width` px, one paragraph per run, unwrapped and top-aligned, its frame `fill`ed or not. */
export function ownTextBox(name: string, x: number, y: number, width: number, runs: readonly NormalizedTextRun[], fill?: CssColor): NormalizedSlideObject {
    const paragraphs: NormalizedTextParagraph[] = [];
    let height = 0;

    for (const run of runs) {
        const lineHeight = BLACKLINE_DEFAULTS.lineEm * run.fontSize;

        height += lineHeight;
        paragraphs.push({
            runs: [run],
            align: "left",
            rtl: false,
            lineBox: { height: px(lineHeight), baseline: px(BLACKLINE_DEFAULTS.baselineEm * run.fontSize) },
            spaceBefore: px(0),
            spaceAfter: px(0),
            tabStops: [],
            defaultTabStop: inchesToPixels(inches(1)),
        });
    }

    const margin = pointsToPixels(pt(BLACKLINE_DEFAULTS.textInsetPt));

    return {
        kind: "text",
        style: {
            geometry: { x: px(x), y: px(y), width: px(width), height: px(height + 2 * margin) },
            transform: { rotation: 0, flipH: false, flipV: false, opacity: 1 },
            ...(fill === undefined ? {} : { fill: { visible: true, color: fill } }),
            objectName: name,
        },
        text: { paragraphs, margin: [margin, margin, margin, margin], verticalAlign: "top", wrap: false, fit: "none", direction: "horizontal", rtl: false },
    };
}
