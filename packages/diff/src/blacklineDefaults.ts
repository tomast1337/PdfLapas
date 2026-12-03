// The blackline's own values, named once; shared by blacklineModel, blacklineSideBySide and their summary.
import { LISTED_VALUE_LENGTH } from "./changeLine";

/** The blackline's own values, named once. */
export const BLACKLINE_DEFAULTS = Object.freeze({
    /** `moved`: Word's green for moved text ("Moved from", "Moved to"), double struck at its old place, double underlined at its new one. */
    colors: Object.freeze({ inserted: "#0050C8", deleted: "#C00000", changed: "#D97000", moved: "#008000" }),
    /** The `inline` style's: the red and green of a redline, so moved text there is purple. */
    inlineColors: Object.freeze({ inserted: "#008000", deleted: "#C00000", changed: "#D97000", moved: "#7030A0" }),
    changeList: true,
    /** The summary's title, and its names for the two versions. */
    summaryTitle: "Summary",
    versionLabels: Object.freeze({ before: "Before", after: "After" }),
    /** Opacity of what the first deck had and the second has not: removed objects and slides, multiplied in. */
    fadedOpacity: 0.35,
    /** Width of an object's outline, in pt. */
    outlinePt: 1.5,
    /** The dashes of a moved or resized object's outline at its old frame, in outline widths: PowerPoint's `dash` preset. */
    oldFrameDashes: Object.freeze([4, 3]),
    /** The blackline's own text (slide markers, change list): face, size in pt, and the line box. */
    fontFace: "Arial",
    markerPt: 12,
    listPt: 10,
    listTitlePt: 14,
    /** The inset of its text boxes, in pt. */
    textInsetPt: 3,
    // A single line 1.2 em tall, its baseline 1 em below its top: PPTX_DEFAULTS.text.singleLineEm and lineDescentEm in
    // @pdflapas/pptxgenjs, which this package cannot import (AGENTS.md, packages depend in one direction).
    lineEm: 1.2,
    baselineEm: 1,
    /**
     * The text summary's assumed character width, in em of its line size, where it breaks a long change line: Arial's
     * lowercase letters, digits and punctuation are at most 0.556 em but for m and w, so 0.6 keeps a line of them inside.
     */
    // shortcut: a line of capitals, m or w (up to 0.944 em) can still pass the right margin; measure with the face's widths when the package has them.
    wrapCharEm: 0.6,
    /** The change list's margin around the page, in inches. */
    listMarginIn: 0.5,
    /** A listed value longer than this many characters is cut. */
    listedValueLength: LISTED_VALUE_LENGTH,
});
