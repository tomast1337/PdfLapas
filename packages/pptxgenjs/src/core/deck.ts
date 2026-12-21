// The core spec drawn through the compatibility layer (#459, phase 1): each spec value resolved through core's
// inheritance chain and handed to PuppeteerGen as an explicit PptxGenJS option, so no PptxGenJS default or quirk decides it.
import type PptxGenJS from "pptxgenjs";
import { POINTS_PER_INCH, type PresentationRenderer } from "@pdflapas/model";
import { PPTX_DEFAULTS } from "#src/defaults";
import { PAGE_SIZES, type PageSizeInput } from "#src/pageLayouts";
import type { PuppeteerGen } from "#src/PuppeteerGen";
import { CORE_RENDERING_TARGET, type RenderingTarget } from "#src/target/index";
import { checkedSpec, CoreValidationError } from "./schema";
import type { BoxStyle, DocumentSpec, Frame, Paragraph } from "./spec";

/**
 * The values a spec leaves unset, before a text box's `style`, the paragraph and the run override them. A text box is
 * top-aligned with PowerPoint's Normal inset (top, right, bottom, left, in points), wraps, and has no fill or line.
 *
 * @experimental The core spec may change in a minor release.
 */
export const CORE_DEFAULTS = Object.freeze({
    font: PPTX_DEFAULTS.theme.bodyFontFace,
    size: PPTX_DEFAULTS.text.fontSizePt,
    color: "#000000",
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    baseline: "normal",
    align: "left",
    lineSpacing: Object.freeze({ multiple: 1 }),
    spaceBefore: 0,
    spaceAfter: 0,
    valign: "top",
    inset: Object.freeze(PPTX_DEFAULTS.text.marginIn.map(side => side * POINTS_PER_INCH)) as readonly [number, number, number, number],
    wrap: true,
} as const);

/**
 * Options of toModel(), toHtml() and toPdf().
 *
 * @experimental The core spec may change in a minor release.
 */
export type CoreOptions = {
    /** Whose rendering the layout matches: "powerpoint" (the default) or "libreoffice". */
    target?: RenderingTarget;
    /** Draws the HTML in toPdf(). Default under Node: the shared WASM renderer; the browser build needs one. */
    renderer?: PresentationRenderer;
};

/**
 * A result and what was laid out differently than asked without failing (PuppeteerGen `warnings()`).
 *
 * @experimental The core spec may change in a minor release.
 */
export type Built<T> = { value: T; warnings: readonly string[] };

const PAGE_SIZE_NAMES = {
    "16:9": PAGE_SIZES.SCREEN_16X9.landscape,
    "16:10": PAGE_SIZES.SCREEN_16X10.landscape,
    "4:3": PAGE_SIZES.SCREEN_4X3.landscape,
    A4: PAGE_SIZES.A4.landscape,
    letter: PAGE_SIZES.LETTER.landscape,
} as const;

const LINE_FEED = /\r\n?|\n/;
const STRIKES = { single: "sngStrike", double: "dblStrike" } as const;

/** A frame and box style as PptxGenJS options; a fill and line only when the spec has them. */
function placed(frame: Frame, box: BoxStyle | undefined): PptxGenJS.ShapeProps {
    const line = box?.line;

    return {
        x: frame.x,
        y: frame.y,
        w: frame.w,
        h: frame.h,
        rotate: frame.rotate ?? 0,
        flipH: frame.flipH ?? false,
        flipV: frame.flipV ?? false,
        ...(box?.fill ? { fill: { type: "solid", color: box.fill.slice(1), transparency: 0 } } : {}),
        ...(line ? { line: { type: "solid", color: line.color.slice(1), width: line.width, dashType: line.dash ?? "solid" } } : {}),
    };
}

/** `style` without its undefined fields, so spreading it over an inherited style keeps the inherited values. */
function setFields<T extends object>(style: T): Partial<T> {
    const set: Partial<T> = {};

    // `as`: Object.keys lists the own keys of `style`, a T.
    for (const key of Object.keys(style) as (keyof T)[]) {
        if (style[key] !== undefined) {
            set[key] = style[key];
        }
    }

    return set;
}

/**
 * The spec checked and drawn into a new `Deck` (the core or the Node PuppeteerGen), for toModel(), toHtml() and toPdf(),
 * which let its CoreValidationError, listing every problem, through to the caller.
 */
export function specDeck<T extends PuppeteerGen>(input: DocumentSpec, options: CoreOptions, Deck: new (pageSize: PageSizeInput, options: { target: RenderingTarget; renderer?: PresentationRenderer }) => T): T {
    const checked = checkedSpec(input);

    if (checked.kind === "invalid") {
        throw new CoreValidationError(checked.issues);
    }

    const spec = checked.spec;
    const pageSize = typeof spec.pageSize === "string" ? PAGE_SIZE_NAMES[spec.pageSize] : { ...spec.pageSize, name: "Custom" };
    const deck = new Deck(pageSize, { target: options.target ?? CORE_RENDERING_TARGET, ...(options.renderer ? { renderer: options.renderer } : {}) });

    // Every page and object of the spec, each value resolved through core's inheritance chain.
    for (const page of spec.pages) {
        const slide = deck.addSlide();

        for (const object of page.objects) {
            if (object.kind === "text") {
                const { frame, content, style: boxStyle = {}, valign = CORE_DEFAULTS.valign, inset = CORE_DEFAULTS.inset, wrap = CORE_DEFAULTS.wrap, box } = object;
                const base = { ...CORE_DEFAULTS, ...setFields(boxStyle) };
                // A string is one paragraph per line feed.
                const paragraphs: readonly Paragraph[] = typeof content === "string" ? content.split(LINE_FEED).map(line => ({ runs: [line] })) : content;
                // One run per piece of text, each with its own options object holding every inherited value (no #645 sharing).
                const runs: PptxGenJS.TextProps[] = [];

                for (const [paragraphIndex, { runs: paragraphRuns, ...paragraphStyle }] of paragraphs.entries()) {
                    const inherited = { ...base, ...setFields(paragraphStyle) };
                    const lastParagraph = paragraphIndex === paragraphs.length - 1;

                    for (const [runIndex, run] of paragraphRuns.entries()) {
                        const { text, ...runStyle } = typeof run === "string" ? { text: run } : run;
                        const style = { ...inherited, ...setFields(runStyle) };
                        const spacing = style.lineSpacing;
                        // A line feed inside a run is a line break in the paragraph: the next piece starts a new line.
                        const pieces = text.split(LINE_FEED);

                        for (const [pieceIndex, piece] of pieces.entries()) {
                            runs.push({
                                text: piece,
                                options: {
                                    fontFace: style.font,
                                    fontSize: style.size,
                                    color: style.color.slice(1),
                                    bold: style.bold,
                                    italic: style.italic,
                                    underline: { style: style.underline ? "sng" : "none" },
                                    strike: style.strike === false ? false : STRIKES[style.strike],
                                    superscript: style.baseline === "super",
                                    subscript: style.baseline === "sub",
                                    align: style.align,
                                    ...("exact" in spacing ? { lineSpacing: spacing.exact } : { lineSpacingMultiple: spacing.multiple }),
                                    paraSpaceBefore: style.spaceBefore,
                                    paraSpaceAfter: style.spaceAfter,
                                    // The last piece of a paragraph ends it, but in the last paragraph.
                                    breakLine: !lastParagraph && runIndex === paragraphRuns.length - 1 && pieceIndex === pieces.length - 1,
                                    softBreakBefore: pieceIndex > 0,
                                    // Absent means none; PptxGenJS writes kern="0" for any charSpacing, so 0 is not the same as unset.
                                    ...(style.letterSpacing === undefined ? {} : { charSpacing: style.letterSpacing }),
                                    ...(style.highlight === undefined ? {} : { highlight: style.highlight.slice(1) }),
                                    ...(style.link === undefined ? {} : { hyperlink: { url: style.link.url } }),
                                },
                            });
                        }
                    }
                }

                const [top, right, bottom, left] = typeof inset === "number" ? [inset, inset, inset, inset] : inset;

                // The box's size, face and colour mark its empty paragraphs; PptxGenJS writes them onto runs that leave them
                // falsy, which no run does. `margin` is read as [left, right, bottom, top] in points (textMarginPixels).
                slide.addText(runs, { ...placed(frame, box), fontFace: base.font, fontSize: base.size, color: base.color.slice(1), valign, margin: [left, right, bottom, top], wrap, fit: "none" });
            } else {
                // `as`: the schema accepts only names of CORE_SVG_SHAPES, PptxGenJS's own ShapeType values.
                slide.addShape(object.geometry.preset as PptxGenJS.SHAPE_NAME, placed(object.frame, object.style));
            }
        }
    }

    return deck;
}
