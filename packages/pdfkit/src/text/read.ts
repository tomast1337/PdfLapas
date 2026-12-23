// Reads a text box of the profile (docs/HTML_PROFILE.md "Text") into the values the layout needs. Every inline
// property and data-* attribute the renderer does not draw is reported through `report`, never dropped silently.
import { MAX_TEXT_FIT_STEPS } from "@pdflapas/model";
import { type Color, color, cssStrings, em, px, readStyle, type Style, sides, take, takePx } from "#src/css";
import { attribute, children, type Element, hasAttribute, hasClass, type Invalid, isElement, type Read, textContent } from "#src/dom";
import { type Effect, glowEffect } from "#src/effect/index";
import type { FaceRequest } from "#src/fonts";

/**
 * A piece of a decoration around its band (docs/HTML_PROFILE.md "Underline and strike geometry"), lengths in band
 * thicknesses T down from the band's top: a stripe (cut into `dashes`, on and off in turn), a stroked wave, a zigzag.
 */
export type DecorationPiece =
    | { readonly kind: "line"; readonly top: number; readonly height: number; readonly dashes: readonly number[] }
    | { readonly kind: "wave"; readonly centre: number; readonly amplitude: number; readonly half: number; readonly stroke: number }
    /** `line` px tall, or `line` thicknesses when `lineInBand`. */
    | { readonly kind: "zigzag"; readonly top: number; readonly height: number; readonly line: number; readonly lineInBand: boolean };

export type Decoration = {
    readonly color: Color;
    readonly pieces: readonly DecorationPiece[];
    /** The band the HTML states, in em: its top `top` below the baseline, `thickness` tall. Without it, the face's (draw.ts). */
    readonly band?: { readonly top: number; readonly thickness: number };
    /**
     * `data-underline-line-band`: the underline takes its line's averaged band, its thickness rounded to `grid` px
     * when above 0 and then each line piece's height, up or `down` (draw.ts `decorate`), and continues the one before
     * it on its line when both have one `look` (their `data-underline` and colour as written). `eastAsian`
     * (`data-underline-east-asian`): the pieces it takes, rounded down, on a line whose first such run has
     * `eastAsianStart` (`data-underline-east-asian-start`).
     */
    readonly lineBand?: { readonly look: string; readonly grid: number; readonly down: boolean; readonly eastAsian?: readonly DecorationPiece[]; readonly eastAsianStart: boolean };
    /** `data-strike-trim`: the strike stops where the spaces hanging past the end of a line the text wraps after start. */
    readonly trim?: true;
    /** `data-strike-grid`: the px grid the strike's band top lies on from the text block's top (draw.ts). */
    readonly grid?: number;
};

export type Run = {
    /** The run's text; U+200B (an empty run) and U+2060 (no break) take part in breaking only. */
    readonly text: string;
    readonly face: FaceRequest;
    readonly size: number;
    readonly color: Color;
    readonly letterSpacing: number;
    readonly kerning: boolean;
    readonly underline?: Decoration;
    readonly strike?: Decoration;
    /** `top` of a raised or lowered run (super/subscript, baseline offset), px down; along the line for an upright run. */
    readonly shift: number;
    /** `left`: an upright run's move across its turned line off the central baseline (eaVert, mongolianVert), px. */
    readonly left?: number;
    /** `data-decoration-left`: where its underline and strike sit across the line, in place of `left`. */
    readonly decorationLeft?: number;
    /** `data-italic-pivot="edge"`: synthetic italic leans an upright glyph about its advance's left edge. */
    readonly italicPivotEdge?: true;
    readonly highlight?: Color;
    /** `data-highlight-band`: the band the highlight fills, in em below the baseline, drawn under every glyph of the box; absent, the line box. */
    readonly highlightBand?: { readonly top: number; readonly thickness: number };
    readonly outline?: { readonly width: number; readonly color: Color };
    readonly link?: { readonly href?: string; readonly slide?: number };
    readonly softBreakBefore: boolean;
    readonly synthesis: Synthesis;
    /** The run's glow: its `text-shadow` entry that `data-text-shadow` names `glow`. */
    readonly glow?: Effect;
    /** Stacked in columns: the run's cell across a column, its `line-height` and `data-line-baseline` given together. */
    readonly cell?: { readonly height: number; readonly baseline: number };
};

/** How a run is drawn when its face has no bold or italic style (`data-synthetic-bold`, `data-synthetic-italic`). */
export type Synthesis = {
    /** The stroke drawn around the filled glyphs, as a fraction of the font size. */
    readonly boldStroke: number;
    /** The shear to the right per unit of height above the baseline. */
    readonly italicShear: number;
};

export type Bullet = {
    readonly text: string;
    readonly face: FaceRequest;
    readonly size: number;
    readonly color: Color;
    /** Stacked in columns: `inline-size`, where the first column's text starts after the marker, and the `letter-spacing` its characters step by. */
    readonly textStart?: number;
    readonly letterSpacing?: number;
};

export type Align = "left" | "center" | "right" | "justify";

export type TabStop = {
    readonly position: number;
    readonly alignment: "left" | "right" | "center" | "decimal";
};

export type Paragraph = {
    readonly runs: readonly Run[];
    readonly align: Align;
    /** `text-align-last: justify`: a justified paragraph's last line, and each a soft break ends, is justified too. */
    readonly justifyLast?: boolean;
    /** `direction: rtl`: the paragraph's base direction for UAX #9, its lines and tab stops running from the right. */
    readonly rtl: boolean;
    readonly lineHeight: number;
    readonly baseline: number;
    readonly markBaseline: number;
    readonly breakBaseline: number;
    /** `data-baseline-grid`: the px grid each line's baseline lies on from the text block's top (layout.ts); absent, none. */
    readonly baselineGrid?: number;
    /** `data-text-fit-line`: how a shrink level moves the line (docs/HTML_PROFILE.md, Text); absent, `top` with a share of 1. */
    readonly shrinkLine?: ShrinkLine;
    readonly spaceBefore: number;
    readonly spaceAfter: number;
    readonly tabSize: number;
    /** `data-tab-stops`, px from the text area's left edge, in order. */
    readonly tabStops: readonly TabStop[];
    /** `padding-left`: every line starts here. */
    readonly indent: number;
    /** `text-indent`: the first line, and its bullet, start this far from `indent`. */
    readonly textIndent: number;
    readonly bullet?: Bullet;
    /**
     * `data-line-start-faces`: for a line that starts at a key (an offset in the runs' text), the faces its first
     * characters are drawn in, each first among its run's fallback faces up to `end`, moved by `shift` (px right and
     * down past the run's place) when given.
     */
    readonly lineStartFaces: ReadonlyMap<number, readonly LineStartFace[]>;
    /**
     * `data-line-extents` and its companions: each stretch of the runs' text (`from` to `to`) with its extent, the mark's
     * and a soft break's, and the baseline for each largest extent a line holds (layout.ts); absent, none.
     */
    readonly lineExtents?: LineExtents;
    /** Stacked in columns: the paragraph's column metrics (docs/HTML_PROFILE.md, Text direction). */
    readonly columns?: ParagraphColumns;
};

/** An extent's ascent and descent in px. */
export type Extent = { readonly ascent: number; readonly descent: number };

export type LineExtents = {
    readonly stretches: readonly (Extent & { readonly from: number; readonly to: number })[];
    readonly mark?: Extent;
    readonly softBreak?: Extent;
    readonly baselines: readonly (Extent & { readonly baseline: number })[];
};

export type ShrinkLine = { readonly kind: "fixed" } | { readonly kind: "bottom" } | { readonly kind: "top"; readonly share: number };

export type ParagraphColumns = {
    /** `data-cell-room`: how far each character's cell starts above its glyph's advance. */
    readonly cellRoom: number;
    /** `data-mark-line-height`: the paragraph mark's cell across the last column (its baseline is `markBaseline`). */
    readonly markHeight: number;
    /** `position: relative; left`: how far right of its column's middle each character goes. */
    readonly shift: number;
    /** `data-wrap-shift`: how much further right the characters of every column but the last go. */
    readonly wrapShift: number;
};

export type Fit = { readonly kind: "none" | "resize" } | { readonly kind: "shrink"; readonly levels: readonly { readonly font: number; readonly spacing: number }[]; readonly tolerance: number };

export type TextBox = {
    readonly paragraphs: readonly Paragraph[];
    readonly padding: readonly [number, number, number, number];
    readonly anchor: "flex-start" | "center" | "flex-end";
    readonly wrap: boolean;
    readonly fit: Fit;
    /** `.text-content` `transform: scaleX(-1)`: the text mirrors back inside a box flipped one way. */
    readonly mirrored: boolean;
    /**
     * `data-text-direction`, of the directions drawn: horizontal, lines turned a quarter, or characters stacked in
     * columns (draw.ts turnBox). LibreOffice's `stacked` is horizontal with `stacked` set.
     */
    readonly direction: TurnedDirection;
    /** `stacked` (`wordArtVert` on the LibreOffice target): every character on a line of its own, as pdf-core's stack_lines. */
    readonly stacked?: true;
    /** `data-decoration-shift`: along and across its lines, px, its underlines and strikes lie from where its glyphs put them; omitted: 0 0. */
    readonly decorationShift?: readonly [number, number];
};

export type TurnedDirection = "horizontal" | "vertical" | "vertical270" | "eastAsianVertical" | "mongolianVertical" | "stackedColumns" | "stackedColumnsRightToLeft";

export type Report = (what: string) => void;

/** A text box read, one whose direction the renderer does not draw (already reported), or an invalid document. */
export type ReadTextBox = { readonly kind: "text"; readonly box: TextBox } | { readonly kind: "vertical" } | Invalid;

const ALIGNS: ReadonlySet<string> = new Set(["left", "center", "right", "justify"]);
const TAB_ALIGNS: ReadonlySet<string> = new Set(["left", "right", "center", "decimal"]);
const DIRECTIONS: ReadonlySet<string> = new Set(["ltr", "rtl"]);
const ANCHORS: ReadonlySet<string> = new Set(["flex-start", "center", "flex-end"]);
/** The directions drawn as turned lines; stacked text is reported. */
const TURNED: ReadonlySet<string> = new Set(["horizontal", "vertical", "vertical270", "eastAsianVertical", "mongolianVertical", "stacked", "stackedColumns", "stackedColumnsRightToLeft"]);
/** `.text-content`'s anchor across turned lines, which pdf-core reads as `align-items` says (docs/HTML_PROFILE.md). */
/** A turned `.text-content`'s `height` past its box: `calc(100% + <n>px)`. */
const OVERRUN = /^calc\(100% \+ (.+)\)$/;
const ALIGN_CONTENTS: ReadonlySet<string> = new Set(["start", "center", "end", "unsafe center", "unsafe end"]);
/** A decoration without `data-underline` or `data-strike`: one stripe filling its band. */
const BAND_PIECES: readonly DecorationPiece[] = Object.freeze([{ kind: "line", top: 0, height: 1, dashes: [] }]);
/** The pieces of a `data-underline` or `data-strike` value, a closing parenthesis then spaces apart. */
const PIECE_SEPARATOR = /(?<=\))\s+/;
const PIECE = /^(line|wave|zigzag)\(([^()]*)\)$/;
const PX_ARGUMENT = /^(.*)px$/;
/** The smallest decoration length the profile accepts (docs/HTML_PROFILE.md): below it a segment would take more pieces than are worth drawing. */
const MIN_DECORATION_LENGTH = 0.01;

/**
 * Chromium's synthetic styles, the default for HTML that does not state them: pdf-core's
 * CHROMIUM_SYNTHETIC_BOLD_STROKE_EM and CHROMIUM_SYNTHETIC_ITALIC_SHEAR, measured in Chromium's PDF output.
 */
export const BROWSER_SYNTHESIS: Synthesis = Object.freeze({ boldStroke: 1 / 32, italicShear: 0.25 });

/**
 * What a U+2011 in a run with each `data-non-breaking-hyphen` value is drawn as: U+002D or U+2010, then U+2060 WORD
 * JOINER, which keeps it unbreakable.
 */
const NON_BREAKING_HYPHEN_DRAWN: ReadonlyMap<string, string> = new Map([
    ["hyphen-minus", "-\u2060"],
    ["hyphen", "\u2010\u2060"],
]);
const NON_BREAKING_HYPHEN = /\u2011/g;

/**
 * A line start's face up to `end` in the runs' text, its shift (px right and down past its run's place) and how far it
 * reaches on its line (`data-line-start-extents`).
 */
export type LineStartFace = { readonly end: number; readonly face: string; readonly shift?: { readonly x: number; readonly y: number }; readonly extent?: Extent };
/** One `data-line-start-faces` entry, `<code point>` then ` <length> "<face>"` pairs, each with an optional ` <left>px <top>px` shift, and the pairs in it. */
const LINE_START_ENTRY = /(0|[1-9]\d*)((?: [1-9]\d* "(?:[^"\\]|\\.)*"(?: -?\d+(?:\.\d+)?(?:e[+-]?\d+)?px -?\d+(?:\.\d+)?(?:e[+-]?\d+)?px)?)+)(?:, |$)/y;
const LINE_START_FACE = / ([1-9]\d*) ("(?:[^"\\]|\\.)*")(?: (-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)px (-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)px)?/g;
/** The value of each underline geometry property that the renderer draws (or the em band, read before these). */
const UNDERLINE_FROM_FONT = Object.freeze([
    ["text-decoration-thickness", "from-font"],
    ["text-underline-position", "from-font"],
    ["text-decoration-skip-ink", "none"],
] as const);
/** Layout CSS that `toHtml()` writes for Chromium and that states no drawn value of its own. */
const LAYOUT_ONLY: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
    content: new Set(["width"]),
    bullet: new Set(["display", "width"]),
});

/** Reports the properties left in `style` and the data-* attributes not in `read`. */
export function reportUnread(element: Element, style: Style, read: readonly string[], report: Report, ignored: ReadonlySet<string> = new Set()): void {
    for (const [property, value] of style) {
        if (!ignored.has(property)) {
            report(`CSS property '${property}: ${value}' on <${element.tagName}> is not drawn`);
        }
    }

    for (const { name } of element.attrs) {
        // `data-spec-id` names the core object for its readers; it states nothing to draw.
        if (name.startsWith("data-") && name !== "data-spec-id" && !read.includes(name)) {
            report(`attribute '${name}' on <${element.tagName}> is not drawn`);
        }
    }
}

/** `value`, which a missing or unreadable input gives as NaN. */
/** A `<n>px` property the profile requires: missing or unreadable is an invalid document. */
function requiredPx(style: Style, property: string, what: string): Read<number> {
    const length = px(take(style, property, ""));

    if (length.kind === "invalid" || !Number.isFinite(length.value)) {
        return { kind: "invalid", message: `invalid PdfLapas HTML: ${what} is missing or not a number` };
    }

    return { kind: "read", value: length.value };
}

/** A numeric attribute the profile requires: missing or unreadable is an invalid document. */
function requiredNumber(element: Element, name: string, what: string): Read<number> {
    if (!hasAttribute(element, name)) {
        return { kind: "invalid", message: `invalid PdfLapas HTML: ${what} is missing or not a number` };
    }

    const value = Number(attribute(element, name, ""));

    if (!Number.isFinite(value)) {
        return { kind: "invalid", message: `invalid PdfLapas HTML: ${what} is missing or not a number` };
    }

    return { kind: "read", value };
}

function requiredColor(value: string, what: string): Read<Color> {
    const parsed = color(value);

    if (parsed.kind === "invalid") {
        return { kind: "invalid", message: `invalid PdfLapas HTML: ${what} '${value}' is missing or not a color the renderer reads (#rgb, #rrggbb, rgb(), rgba())` };
    }

    return { kind: "read", value: parsed.value };
}

/** `value` as a color, or reported as one the renderer does not read. */
function readColor(value: string, what: string, report: Report): { kind: "color"; color: Color } | { kind: "invalid" } {
    const parsed = color(value);

    if (parsed.kind === "invalid") {
        report(`${what} '${value}' is not a color the renderer reads`);

        return { kind: "invalid" };
    }

    return { kind: "color", color: parsed.value };
}

/** A `data-underline` or `data-strike` value as its pieces, or what is wrong with it. */
function readPieces(value: string): { kind: "pieces"; pieces: DecorationPiece[] } | { kind: "invalid"; reason: string } {
    const pieces: DecorationPiece[] = [];

    for (const written of value.trim().split(PIECE_SEPARATOR)) {
        const match = PIECE.exec(written);
        const [kind, list] = [match?.[1], match?.[2]];

        if (kind === undefined || list === undefined) {
            return { kind: "invalid", reason: `'${written}' is not line(...), wave(...) or zigzag(...)` };
        }

        // The arguments as numbers; the last of a wave is a px length, of a zigzag a px length or a plain number.
        const words = list.trim().split(/\s+/);
        const numbers: number[] = [];
        const lineInBand = kind === "zigzag" && !PX_ARGUMENT.test(words.at(-1) ?? "");

        for (const [index, word] of words.entries()) {
            const pxLength = kind !== "line" && !lineInBand && index === words.length - 1;
            const digits = pxLength ? PX_ARGUMENT.exec(word)?.[1] : word;
            const number = digits === undefined || digits === "" ? Number.NaN : Number(digits);

            if (!Number.isFinite(number)) {
                return { kind: "invalid", reason: `'${written}' has '${word}' where a ${pxLength ? "px length" : "number"} goes` };
            }

            numbers.push(number);
        }

        const [first = 0, second = 0, third = 0, fourth = 0] = numbers;

        if (kind === "line") {
            const dashes = numbers.slice(2);

            if (numbers.length < 2 || dashes.length % 2 !== 0 || second < MIN_DECORATION_LENGTH || dashes.some(length => length < MIN_DECORATION_LENGTH)) {
                return { kind: "invalid", reason: `'${written}' is not line(<top> <height>) with a height and an even count of dash lengths of at least ${MIN_DECORATION_LENGTH}` };
            }

            pieces.push({ kind: "line", top: first, height: second, dashes });
        } else if (kind === "wave") {
            if (numbers.length !== 4 || second < 0 || third < MIN_DECORATION_LENGTH || fourth < MIN_DECORATION_LENGTH) {
                return { kind: "invalid", reason: `'${written}' is not wave(<centre> <amplitude> <half> <w>px) with an amplitude of at least 0, and a half and width of at least ${MIN_DECORATION_LENGTH}` };
            }

            pieces.push({ kind: "wave", centre: first, amplitude: second, half: third, stroke: fourth });
        } else {
            if (numbers.length !== 3 || second < MIN_DECORATION_LENGTH || third < MIN_DECORATION_LENGTH) {
                return { kind: "invalid", reason: `'${written}' is not zigzag(<top> <height> <w>px|<w>) with a height and width of at least ${MIN_DECORATION_LENGTH}` };
            }

            pieces.push({ kind: "zigzag", top: first, height: second, line: third, lineInBand });
        }
    }

    return { kind: "pieces", pieces };
}

/** The pieces of decoration attribute `name`: one stripe filling the band when it is omitted, or malformed (reported). */
function decorationPieces(element: Element, name: string, report: Report): readonly DecorationPiece[] {
    if (!hasAttribute(element, name)) {
        return BAND_PIECES;
    }

    const value = attribute(element, name, "");
    const read = readPieces(value);

    if (read.kind === "invalid") {
        report(`attribute '${name}' '${value}' is not drawn: ${read.reason} (drawn as line(0 1))`);

        return BAND_PIECES;
    }

    return read.pieces;
}

function readFace(element: Element, style: Style): Read<FaceRequest> {
    const value = take(style, "font-family", "");
    const families = cssStrings(value);
    const [family, ...fallbacks] = families.kind === "parsed" ? families.value : [];

    if (family === undefined) {
        return { kind: "invalid", message: `invalid PdfLapas HTML: font-family '${value}' on <${element.tagName}> is not one or more quoted families separated by ', '` };
    }

    const lang = attribute(element, "lang", "");

    return { kind: "read", value: { family, fallbacks, ...(lang ? { lang } : {}), bold: take(style, "font-weight", "") === "bold", italic: take(style, "font-style", "") === "italic" } };
}

/** `text-shadow` entries: commas inside `rgba(...)` do not separate them. */
const SHADOW_ENTRY = /[^,(]+(?:\([^()]*\)[^,(]*)*/g;

/** A paragraph's column metrics, stacked in columns, taken out of its element and `style`. */
function readColumns(paragraph: Element, style: Style, lineHeight: number): Read<ParagraphColumns> {
    const number = (name: string, absent: number): Read<number> => (hasAttribute(paragraph, name) ? requiredNumber(paragraph, name, `a paragraph's ${name}`) : { kind: "read", value: absent });
    const position = take(style, "position", "");
    const markRead = number("data-mark-line-height", lineHeight);

    if (markRead.kind === "invalid") {
        return markRead;
    }

    const markHeight = markRead.value;

    if (position && position !== "relative") {
        return { kind: "invalid", message: `invalid PdfLapas HTML: a paragraph's position is '${position}', expected relative` };
    }

    if (markHeight < 0) {
        return { kind: "invalid", message: `invalid PdfLapas HTML: a paragraph's data-mark-line-height ${markHeight} is negative` };
    }

    const cellRoom = number("data-cell-room", 0);

    if (cellRoom.kind === "invalid") {
        return cellRoom;
    }

    const shift = position ? requiredPx(style, "left", "a paragraph's left") : { kind: "read" as const, value: 0 };

    if (shift.kind === "invalid") {
        return shift;
    }

    const wrapShift = number("data-wrap-shift", 0);

    if (wrapShift.kind === "invalid") {
        return wrapShift;
    }

    return { kind: "read", value: { cellRoom: cellRoom.value, markHeight, shift: shift.value, wrapShift: wrapShift.value } };
}

/**
 * The text box of `box` (`.slide-text` or `.table-cell-text`), whose style map the caller already read; the text
 * properties are taken out of it. Vertical, after a report, for a direction the renderer does not know.
 */
export function readTextBox(box: Element, style: Style, report: Report): ReadTextBox {
    const direction = attribute(box, "data-text-direction", "horizontal");
    const shiftValue = attribute(box, "data-decoration-shift", "0px 0px");
    const shiftParts = shiftValue.trim().split(/\s+/).map(px);
    const [shiftX, shiftY] = shiftParts;

    if (shiftParts.length !== 2 || shiftX?.kind !== "parsed" || shiftY?.kind !== "parsed") {
        return { kind: "invalid", message: `invalid PdfLapas HTML: a text box's data-decoration-shift '${shiftValue}' is not two finite px lengths` };
    }

    const anchor = take(style, "align-items", "center");
    const whiteSpace = take(style, "white-space", "pre-wrap");

    style.delete("overflow-wrap");
    style.delete("direction"); // each paragraph repeats it, and pdf-core reads it there only
    const paddingValue = take(style, "padding", "");
    const paddingSides = sides(paddingValue);

    if (paddingValue && paddingSides.kind === "invalid") {
        return { kind: "invalid", message: `invalid PdfLapas HTML: a text box's padding '${paddingValue}' is not four finite px lengths` };
    }

    let padding: TextBox["padding"] = paddingSides.kind === "parsed" ? paddingSides.value : [0, 0, 0, 0];

    if (!TURNED.has(direction)) {
        report(`${direction} text is not drawn`);

        return { kind: "vertical" };
    }

    if (!ANCHORS.has(anchor)) {
        report(`align-items '${anchor}' is not drawn`);
    }

    const content = children(box).find(child => hasClass(child, "text-content"));
    const columns = direction === "stackedColumns" || direction === "stackedColumnsRightToLeft";

    if (!content) {
        return { kind: "invalid", message: "invalid PdfLapas HTML: a text box has no .text-content" };
    }

    const contentStyle = readStyle(content);
    const transform = take(contentStyle, "transform", "none");

    // A turned box's writing mode is its data-text-direction's (pdf-core reads the direction alone), its lines as tall
    // as the box, and its anchor across them `align-items`'s.
    if (direction !== "horizontal") {
        // `text-orientation` is Chromium's: East Asian characters stand upright in eaVert and mongolianVert whatever it says,
        // as pdf-core reads the direction alone.
        contentStyle.delete("text-orientation");
        const [height, alignContent] = [take(contentStyle, "height", "100%"), take(contentStyle, "align-content", "start")];
        // Stacked columns that run past the bottom padding: `calc(100% + <n>px)`, a bottom inset n px below 0, as pdf-core reads it.
        const overrun = OVERRUN.exec(height);
        const by = overrun?.[1] === undefined ? { kind: "invalid" as const } : px(overrun[1]);

        contentStyle.delete("writing-mode");
        if ((height !== "100%" && (by.kind === "invalid" || by.value < 0)) || !ALIGN_CONTENTS.has(alignContent)) {
            return { kind: "invalid", message: `invalid PdfLapas HTML: a ${direction} .text-content's height is '${height}' and align-content '${alignContent}', expected 100% or calc(100% + <n>px) and start, center or end` };
        }

        if (by.kind === "parsed") {
            padding = [padding[0], padding[1], padding[2] - by.value, padding[3]];
        }
    }

    if (transform !== "none" && transform !== "scaleX(-1)") {
        return { kind: "invalid", message: `invalid PdfLapas HTML: a .text-content's transform is '${transform}', expected scaleX(-1)` };
    }

    reportUnread(content, contentStyle, [], report, LAYOUT_ONLY.content);
    const paragraphs: Paragraph[] = [];

    for (const paragraphElement of children(content)) {
        const paragraphStyle = readStyle(paragraphElement);
        const align = take(paragraphStyle, "text-align", "left");

        if (!ALIGNS.has(align)) {
            report(`text-align '${align}' is not drawn`);
        }

        const alignLast = take(paragraphStyle, "text-align-last", "auto");

        if (alignLast !== "auto" && alignLast !== "justify") {
            report(`text-align-last '${alignLast}' is not drawn`);
        } else if (alignLast === "justify" && align !== "justify") {
            // The layout justifies the last line of a justified paragraph only; Chromium would justify this one (#1135).
            report(`text-align-last 'justify' is not drawn with text-align '${align}'`);
        }

        // PDFKit justifies at spaces, which is `inter-word`.
        const justify = take(paragraphStyle, "text-justify", "inter-word");

        if (justify !== "inter-word") {
            report(`text-justify '${justify}' is not drawn`);
        }

        const paragraphDirection = take(paragraphStyle, "direction", "ltr");

        if (!DIRECTIONS.has(paragraphDirection)) {
            return { kind: "invalid", message: `invalid PdfLapas HTML: a paragraph's direction is '${paragraphDirection}', expected ltr or rtl` };
        }

        const rtl = paragraphDirection === "rtl";
        const lineHeightRead = requiredPx(paragraphStyle, "line-height", "a paragraph's line-height");

        if (lineHeightRead.kind === "invalid") {
            return lineHeightRead;
        }

        const lineHeight = lineHeightRead.value;
        const baselineRead = requiredNumber(paragraphElement, "data-line-baseline", "a paragraph's data-line-baseline");

        if (baselineRead.kind === "invalid") {
            return baselineRead;
        }

        const baseline = baselineRead.value;
        const optionalBaseline = (name: string): Read<number> => (hasAttribute(paragraphElement, name) ? requiredNumber(paragraphElement, name, `a paragraph's ${name}`) : { kind: "read", value: baseline });
        const fitLine = attribute(paragraphElement, "data-text-fit-line", "top 1").trim();
        const [fitKind, fitShare, ...fitRest] = fitLine.split(/\s+/);
        let shrinkLine: ShrinkLine;

        if (fitLine === "fixed" || fitLine === "bottom") {
            shrinkLine = { kind: fitLine };
        } else if (fitKind === "top" && Number(fitShare) > 0 && Number(fitShare) <= 1 && fitRest.length === 0) {
            shrinkLine = { kind: "top", share: Number(fitShare) };
        } else {
            return { kind: "invalid", message: `invalid PdfLapas HTML: a paragraph's data-text-fit-line is "fixed", "bottom" or "top" and a share above 0 and at most 1, got ${JSON.stringify(fitLine)}` };
        }

        const parts = children(paragraphElement);
        const bulletElement = parts.find(child => hasClass(child, "text-bullet"));
        const runs: Run[] = [];
        // Where each code point data-line-start-faces counts sits in the runs' text: a keycap or empty run counts none,
        // and a U+2011 is the hyphen and joiner it is drawn as.
        const points: { at: number; end: number }[] = [];
        let textLength = 0;

        for (const child of parts) {
            if (!hasClass(child, "text-run")) {
                continue;
            }

            const runStyle = readStyle(child);
            const runColorRead = requiredColor(take(runStyle, "color", ""), "a run's color");

            if (runColorRead.kind === "invalid") {
                return runColorRead;
            }

            const runColor = runColorRead.value;
            const [hasHref, hasSlide] = [hasAttribute(child, "href"), hasAttribute(child, "data-slide")];
            const position = take(runStyle, "position", "relative");
            const shiftRead = takePx(runStyle, "top", 0);

            if (shiftRead.kind === "invalid") {
                return shiftRead;
            }

            const leftRead = takePx(runStyle, "left", 0);

            if (leftRead.kind === "invalid") {
                return leftRead;
            }

            const [shift, left] = [shiftRead.value, leftRead.value];
            // Stacked in columns: the run's cell across a column, its line height and baseline given together.
            const cellHeightRead = columns ? takePx(runStyle, "line-height", Number.NaN) : { kind: "read" as const, value: Number.NaN };

            if (cellHeightRead.kind === "invalid") {
                return cellHeightRead;
            }

            const cellHeight = cellHeightRead.value;
            const hasCellBaseline = columns && hasAttribute(child, "data-line-baseline");

            if (Number.isNaN(cellHeight) !== !hasCellBaseline || cellHeight < 0) {
                return { kind: "invalid", message: "invalid PdfLapas HTML: a run's line-height must be a non-negative px value given with data-line-baseline, its cell across a stacked column" };
            }

            let cell: Run["cell"];

            if (hasCellBaseline) {
                const cellBaseline = requiredNumber(child, "data-line-baseline", "a run's data-line-baseline");

                if (cellBaseline.kind === "invalid") {
                    return cellBaseline;
                }

                cell = { height: cellHeight, baseline: cellBaseline.value };
            }

            const decorationLeft = hasAttribute(child, "data-decoration-left") ? px(attribute(child, "data-decoration-left", "")) : undefined;
            const pivot = attribute(child, "data-italic-pivot", "");

            if (decorationLeft?.kind === "invalid") {
                return { kind: "invalid", message: `invalid PdfLapas HTML: attribute 'data-decoration-left' '${attribute(child, "data-decoration-left", "")}' is not a px length` };
            }

            if (hasAttribute(child, "data-italic-pivot") && pivot !== "edge") {
                return { kind: "invalid", message: `invalid PdfLapas HTML: attribute 'data-italic-pivot' is '${pivot}', expected edge` };
            }

            // Chromium's offset of the glyph in its inline-block (#797): the glyph is placed by its faces' metrics, as
            // pdf-core places it, so the offset is only checked.
            if (pivot === "edge" && hasAttribute(child, "data-italic-pivot-offset") && px(attribute(child, "data-italic-pivot-offset", "")).kind === "invalid") {
                return { kind: "invalid", message: `invalid PdfLapas HTML: attribute 'data-italic-pivot-offset' '${attribute(child, "data-italic-pivot-offset", "")}' is not a px length` };
            }

            if (position !== "relative") {
                report(`position '${position}' on a run is not drawn`);
            }

            const hasHighlight = runStyle.has("background-color");
            const highlightValue = take(runStyle, "background-color", "");
            const highlight = hasHighlight ? readColor(highlightValue, "background-color", report) : { kind: "none" as const };
            const letterSpacingRead = takePx(runStyle, "letter-spacing", 0);

            if (letterSpacingRead.kind === "invalid") {
                return letterSpacingRead;
            }

            const letterSpacing = letterSpacingRead.value;
            // The run's glow from `text-shadow`, whose entries `data-text-shadow` names in order. The `shadow` entry is the
            // object's shadow, which slide.ts draws from the box's `box-shadow` (pdf-core skips it the same way).
            const hasShadow = runStyle.has("text-shadow");
            const shadow = take(runStyle, "text-shadow", "");
            let glow: Effect | undefined;

            if (hasAttribute(child, "data-shadow-inset")) {
                report("inner shadow not rendered");
            }

            if (hasShadow) {
                const names = attribute(child, "data-text-shadow", "").split(/\s+/).filter(Boolean);
                const entries: string[] = [];

                for (const entry of shadow.match(SHADOW_ENTRY) ?? []) {
                    const trimmed = entry.trim();

                    if (trimmed) {
                        entries.push(trimmed);
                    }
                }

                if (names.length !== entries.length) {
                    report(`text-shadow '${shadow}' has ${entries.length} entries but data-text-shadow names ${names.length}; not drawn`);
                } else {
                    for (const [index, name] of names.entries()) {
                        const entry = entries[index] ?? "";

                        if (name === "shadow") {
                            continue;
                        }

                        if (name !== "glow") {
                            report(`text-shadow entry '${entry}' named '${name}' (not glow or shadow) is not drawn`);
                            continue;
                        }

                        const effect = glowEffect(entry);

                        if (effect.kind === "invalid") {
                            report(effect.report);
                        } else {
                            glow = effect.kind === "effect" ? effect.effect : undefined;
                        }
                    }
                }
            }

            const faceRead = readFace(child, runStyle);

            if (faceRead.kind === "invalid") {
                return faceRead;
            }

            const face = faceRead.value;
            const sizeRead = requiredPx(runStyle, "font-size", "a run's font-size");

            if (sizeRead.kind === "invalid") {
                return sizeRead;
            }

            const size = sizeRead.value;
            const kerning = take(runStyle, "font-kerning", "") !== "none";
            // The run's underline and strikethrough.
            const decorationLines = take(runStyle, "text-decoration-line", "").split(/\s+/);
            const cssStyle = take(runStyle, "text-decoration-style", "solid");
            const hasDecorationColor = runStyle.has("text-decoration-color");
            const decorationColorValue = take(runStyle, "text-decoration-color", "");
            const decorationColorRead = hasDecorationColor ? readColor(decorationColorValue, "text-decoration-color", report) : { kind: "none" as const };
            const decorationColor = decorationColorRead.kind === "color" ? decorationColorRead.color : runColor;
            // The underline's band in em: `text-underline-offset` and `text-decoration-thickness`, without
            // `text-underline-position`; both taken from the style. None without an offset; any other form is reported.
            const hasOffset = runStyle.has("text-underline-offset");
            const offset = take(runStyle, "text-underline-offset", "");
            let band: Decoration["band"];

            if (hasOffset) {
                // Read, not taken: the thickness stays for the from-font check below unless it belongs to the band.
                const [offsetEm, thicknessEm] = [em(offset), em(runStyle.get("text-decoration-thickness") ?? "")];

                if (offsetEm.kind === "invalid" || thicknessEm.kind === "invalid" || thicknessEm.value <= 0 || runStyle.has("text-underline-position")) {
                    report(`CSS property 'text-underline-offset: ${offset}' is not drawn: an underline band is '<n>em' with 'text-decoration-thickness' a positive '<n>em' and no 'text-underline-position'`);
                } else {
                    runStyle.delete("text-decoration-thickness");
                    band = { top: offsetEm.value, thickness: thicknessEm.value };
                }
            }

            // Without an em band the underline takes the face's post band (draw.ts); any other value is reported.
            for (const [property, drawn] of UNDERLINE_FROM_FONT) {
                const declared = runStyle.has(property);
                const value = take(runStyle, property, "");

                if (declared && value !== drawn) {
                    report(`CSS property '${property}: ${value}' is not drawn (drawn as ${drawn})`);
                }
            }

            const doubleStrike = hasAttribute(child, "data-double-strike");
            const underlined = decorationLines.includes("underline");
            // The underline's CSS style is Chromium's fallback: data-underline states what is drawn. A double strike
            // takes text-decoration-style, the underline's own style then being in data-underline-style.
            const underlineStyle = doubleStrike ? attribute(child, "data-underline-style", "solid") : cssStyle;

            if (underlined && underlineStyle !== "solid" && !hasAttribute(child, "data-underline")) {
                report(`underline style '${underlineStyle}' without 'data-underline' is not drawn (drawn as line(0 1))`);
            }

            // The strike's band in em: data-strike-band="<top below the baseline>em <thickness>em".
            const strikeBandValue = attribute(child, "data-strike-band", "");
            const [strikeTop = "", strikeThickness = "", ...strikeRest] = strikeBandValue.trim().split(/\s+/);
            const [strikeTopEm, strikeThicknessEm] = [em(strikeTop), em(strikeThickness)];
            let strikeBand: Decoration["band"];

            if (hasAttribute(child, "data-strike-band")) {
                if (strikeTopEm.kind === "invalid" || strikeThicknessEm.kind === "invalid" || strikeThicknessEm.value <= 0 || strikeRest.length > 0) {
                    report(`attribute 'data-strike-band' '${strikeBandValue}' is not drawn: it is '<top>em <thickness>em' with a positive thickness (drawn with the face's strikeout band)`);
                } else {
                    strikeBand = { top: strikeTopEm.value, thickness: strikeThicknessEm.value };
                }
            }

            // The highlight's band in em: data-highlight-band="<top below the baseline>em <thickness>em".
            const highlightBandValue = attribute(child, "data-highlight-band", "");
            const [highlightTop = "", highlightThickness = "", ...highlightRest] = highlightBandValue.trim().split(/\s+/);
            const [highlightTopEm, highlightThicknessEm] = [em(highlightTop), em(highlightThickness)];
            let highlightBand: Run["highlightBand"];

            if (hasAttribute(child, "data-highlight-band")) {
                if (highlightTopEm.kind === "invalid" || highlightThicknessEm.kind === "invalid" || highlightThicknessEm.value <= 0 || highlightRest.length > 0) {
                    report(`attribute 'data-highlight-band' '${highlightBandValue}' is not drawn: it is '<top>em <thickness>em' with a positive thickness (drawn on the face's line box)`);
                } else if (!hasHighlight) {
                    return { kind: "invalid", message: "invalid PdfLapas HTML: attribute 'data-highlight-band' bands no highlight: the run has no background-color" };
                } else {
                    highlightBand = { top: highlightTopEm.value, thickness: highlightThicknessEm.value };
                }
            }

            // data-underline-line-band="<grid>px": the grid the line's averaged band thickness rounds to, then the line
            // pieces' heights; empty, none.
            const lineBandValue = attribute(child, "data-underline-line-band", "");
            const lineGrid = lineBandValue === "" ? { kind: "parsed" as const, value: 0 } : px(lineBandValue);
            let grid = 0;

            if (lineGrid.kind === "invalid" || lineGrid.value < 0 || (lineBandValue !== "" && lineGrid.value === 0)) {
                report(`attribute 'data-underline-line-band' '${lineBandValue}' is neither empty nor a px length above 0 (the line's band drawn unrounded)`);
            } else {
                grid = lineGrid.value;
            }

            // text-decoration-color is the underline's (docs/HTML_PROFILE.md): the strike is in the text colour, as
            // PowerPoint and pdf-core draw it (OOXML gives a strike no colour of its own).
            const underline: Decoration = {
                color: decorationColor,
                pieces: decorationPieces(child, "data-underline", report),
                ...(band ? { band } : {}),
                ...(hasAttribute(child, "data-underline-line-band")
                    ? {
                          lineBand: {
                              look: `${attribute(child, "data-underline", "")}|${decorationColor.rgb.join(",")},${decorationColor.alpha}`,
                              grid,
                              down: false,
                              ...(hasAttribute(child, "data-underline-east-asian") ? { eastAsian: decorationPieces(child, "data-underline-east-asian", report) } : {}),
                              eastAsianStart: hasAttribute(child, "data-underline-east-asian-start"),
                          },
                      }
                    : {}),
            };
            // data-strike-grid="<grid>px": the grid the strike's band top lies on; omitted, none.
            const strikeGridValue = attribute(child, "data-strike-grid", "");
            const strikeGrid = strikeGridValue === "" ? undefined : px(strikeGridValue);

            if (strikeGrid && (strikeGrid.kind === "invalid" || !(strikeGrid.value > 0))) {
                report(`attribute 'data-strike-grid' '${strikeGridValue}' is not a px length above 0 (the strike drawn off the grid)`);
            }

            const strike: Decoration = {
                color: runColor,
                pieces: decorationPieces(child, "data-strike", report),
                ...(strikeBand ? { band: strikeBand } : {}),
                ...(hasAttribute(child, "data-strike-trim") ? { trim: true as const } : {}),
                ...(strikeGrid?.kind === "parsed" && strikeGrid.value > 0 ? { grid: strikeGrid.value } : {}),
            };
            const decorations: Pick<Run, "underline" | "strike"> = {
                ...(underlined ? { underline } : {}),
                ...(decorationLines.includes("line-through") || doubleStrike ? { strike } : {}),
            };
            // `-webkit-text-stroke: <width>px <color>`; any other value is reported.
            const hasOutline = runStyle.has("-webkit-text-stroke");
            const stroke = take(runStyle, "-webkit-text-stroke", "");
            let outline: Run["outline"];

            if (hasOutline) {
                // A value without a space (a width or a colour alone) is not the profile's form, as pdf-core refuses it.
                const space = stroke.indexOf(" ");
                const width = px(space === -1 ? "" : stroke.slice(0, space));
                const outlineColor = color(space === -1 ? "" : stroke.slice(space + 1));

                if (width.kind === "invalid" || outlineColor.kind === "invalid") {
                    report(`-webkit-text-stroke '${stroke}' is not drawn`);
                } else {
                    outline = { width: width.value, color: outlineColor.value };
                }
            }

            // How the run is drawn when its face has no bold or italic style (`data-synthetic-bold`, `data-synthetic-italic`).
            const syntheticNumber = (name: string, fallback: number): Read<number> => {
                if (!hasAttribute(child, name)) {
                    return { kind: "read", value: fallback };
                }

                const value = attribute(child, name, "");
                const parsed = Number(value);

                if (value.trim() === "" || !Number.isFinite(parsed)) {
                    return { kind: "invalid", message: `invalid PdfLapas HTML: attribute '${name}' '${value}' is not a number` };
                }

                return { kind: "read", value: parsed };
            };
            const boldRead = syntheticNumber("data-synthetic-bold", BROWSER_SYNTHESIS.boldStroke);

            if (boldRead.kind === "invalid") {
                return boldRead;
            }

            const boldStroke = boldRead.value;

            if (boldStroke < 0) {
                return { kind: "invalid", message: `invalid PdfLapas HTML: attribute 'data-synthetic-bold' ${boldStroke} is negative` };
            }

            const italicShear = syntheticNumber("data-synthetic-italic", BROWSER_SYNTHESIS.italicShear);

            if (italicShear.kind === "invalid") {
                return italicShear;
            }

            const run: Run = {
                text: textContent(child),
                face,
                size,
                color: runColor,
                letterSpacing,
                kerning,
                ...decorations,
                shift,
                ...(left ? { left } : {}),
                ...(decorationLeft?.kind === "parsed" ? { decorationLeft: decorationLeft.value } : {}),
                ...(pivot === "edge" ? { italicPivotEdge: true as const } : {}),
                ...(highlight.kind === "color" && highlight.color.alpha > 0 ? { highlight: highlight.color, ...(highlightBand ? { highlightBand } : {}) } : {}),
                ...(hasOutline ? { outline } : {}),
                ...(hasHref || hasSlide ? { link: { ...(hasHref ? { href: attribute(child, "href", "") } : {}), ...(hasSlide ? { slide: Number(attribute(child, "data-slide", "")) } : {}) } } : {}),
                softBreakBefore: hasAttribute(child, "data-soft-break-before"),
                synthesis: { boldStroke, italicShear: italicShear.value },
                ...(glow ? { glow } : {}),
                ...(cell ? { cell } : {}),
            };
            const read = [
                "data-double-strike",
                "data-underline-style",
                "data-underline",
                "data-underline-line-band",
                "data-underline-east-asian",
                "data-underline-east-asian-start",
                "data-strike",
                "data-strike-band",
                "data-strike-trim",
                "data-strike-grid",
                "data-highlight-band",
                "data-vertical-align",
                "data-empty",
                "data-soft-break-before",
                "data-slide",
                "data-text-shadow",
                "data-shadow-inset",
                "data-decoration-left",
                "data-italic-pivot",
                "data-italic-pivot-offset",
                ...(columns ? ["data-line-baseline"] : []),
            ];

            reportUnread(child, runStyle, [...read, "data-synthetic-bold", "data-synthetic-italic", "data-non-breaking-hyphen"], report);
            // The run's text in pieces of one `letter-spacing` each: its bare text at the run's, each word span
            // (`<span style="letter-spacing: ...">`, text only) at its own. U+2011 becomes U+002D or U+2010, then U+2060,
            // under `data-non-breaking-hyphen`.
            const hasHyphen = hasAttribute(child, "data-non-breaking-hyphen");
            const hyphenValue = attribute(child, "data-non-breaking-hyphen", "");
            const hyphen = NON_BREAKING_HYPHEN_DRAWN.get(hyphenValue);

            if (hasHyphen && hyphen === undefined) {
                return { kind: "invalid", message: `invalid PdfLapas HTML: attribute 'data-non-breaking-hyphen' '${hyphenValue}' is not hyphen-minus or hyphen` };
            }

            const hyphenated = (value: string) => (hyphen === undefined ? value : value.replace(NON_BREAKING_HYPHEN, hyphen));
            const pieces: { text: string; letterSpacing: number; word: boolean }[] = [];

            for (const node of child.childNodes) {
                if (!isElement(node)) {
                    const value = "value" in node ? node.value : "";
                    const last = pieces.at(-1);

                    // Bare text pieces next to each other share the run's spacing.
                    if (last && !last.word) {
                        last.text += hyphenated(value);
                    } else {
                        pieces.push({ text: hyphenated(value), letterSpacing, word: false });
                    }

                    continue;
                }

                // shortcut: a keycap (<svg class="keycap">, the run's only child) draws its base character in the run's face,
                // without its ring; draw the ring and the base's face when a PDFKit deck needs keycaps.
                if (node.tagName === "svg" && hasClass(node, "keycap") && child.childNodes.length === 1) {
                    report("a keycap is drawn as its base character, without its ring");
                    pieces.push({ text: textContent(node), letterSpacing, word: false });
                    continue;
                }

                const spanStyle = readStyle(node);
                const spacing = px(take(spanStyle, "letter-spacing", ""));
                const wordPieces = attribute(node, "data-pieces", "");
                const ownAttributes = hasAttribute(node, "data-pieces") ? 2 : 1;

                if (node.tagName !== "span" || node.attrs.length !== ownAttributes || spacing.kind === "invalid" || spanStyle.size || node.childNodes.some(isElement)) {
                    return { kind: "invalid", message: `invalid PdfLapas HTML: <${node.tagName}> inside a run; a run holds text and word spans, <span style="letter-spacing: <n>px;"> with text only` };
                }

                if (ownAttributes === 1) {
                    pieces.push({ text: hyphenated(textContent(node)), letterSpacing: spacing.value, word: true });
                    continue;
                }

                // A word of several pieces in one span: a piece of its own letter-spacing per `<code points>:<letter-spacing>`.
                const characters = Array.from(textContent(node));
                let at = 0;

                for (const piece of wordPieces.split(" ")) {
                    const [count = "", value = ""] = piece.split(":");
                    const characterCount = Number(count);
                    const pieceSpacing = px(`${value}px`);

                    if (!/^[1-9]\d*$/.test(count) || pieceSpacing.kind === "invalid" || at + characterCount > characters.length) {
                        return { kind: "invalid", message: `invalid PdfLapas HTML: a word span's data-pieces "${wordPieces}" is not a list of <code points>:<letter-spacing> covering its ${characters.length} code points` };
                    }

                    pieces.push({ text: hyphenated(characters.slice(at, at + characterCount).join("")), letterSpacing: pieceSpacing.value, word: true });
                    at += characterCount;
                }

                if (at !== characters.length) {
                    return { kind: "invalid", message: `invalid PdfLapas HTML: a word span's data-pieces "${wordPieces}" covers ${at} of its ${characters.length} code points` };
                }
            }

            const runsBefore = runs.length;
            // One run per piece of one letter-spacing; only the first starts after a soft break.
            const drawnPieces = pieces.filter(piece => piece.text);

            if (!drawnPieces.length) {
                runs.push(run);
            } else {
                for (const [index, piece] of drawnPieces.entries()) {
                    runs.push({ ...run, text: piece.text, letterSpacing: piece.letterSpacing, softBreakBefore: run.softBreakBefore && index === 0 });
                }
            }

            if (!hasAttribute(child, "data-empty") && !child.childNodes.some(node => isElement(node) && hasClass(node, "keycap"))) {
                for (const character of textContent(child)) {
                    const end = textLength + (character === "\u2011" && hyphen !== undefined ? hyphen.length : character.length);

                    points.push({ at: textLength, end });
                    textLength = end;
                }
            } else {
                for (const added of runs.slice(runsBefore)) {
                    textLength += added.text.length;
                }
            }
        }

        // `data-line-start-faces="<code point> <length> \"<face>\"…, …"`, keyed by where its line would start in the runs' text.
        const lineStartFaces = new Map<number, LineStartFace[]>();
        const startFacesValue = attribute(paragraphElement, "data-line-start-faces", "");
        // `data-line-start-extents="<ascent> <descent>, …"`, one for each pair in order.
        const startExtentsValue = attribute(paragraphElement, "data-line-start-extents", "");
        const startExtents = startExtentsValue === "" ? undefined : startExtentsValue.split(", ");
        let pairs = 0;

        LINE_START_ENTRY.lastIndex = 0;

        while (LINE_START_ENTRY.lastIndex < startFacesValue.length) {
            const entry = LINE_START_ENTRY.exec(startFacesValue);
            const start = Number(entry?.[1]);
            const at = points[start]?.at;
            const faces: LineStartFace[] = [];
            let next = start;

            for (const pair of entry && at !== undefined ? (entry[2] ?? "").matchAll(LINE_START_FACE) : []) {
                const face = cssStrings(pair[2] ?? "");

                next += Number(pair[1]);
                const last = points[next - 1];

                if (face.kind !== "parsed" || face.value.length !== 1 || !last) {
                    faces.length = 0;
                    break;
                }

                const extent = startExtents?.[pairs++]?.split(" ").map(Number);

                if (startExtents && (extent?.length !== 2 || extent.some(value => !Number.isFinite(value) || value < 0))) {
                    return { kind: "invalid", message: `invalid PdfLapas HTML: attribute 'data-line-start-extents' '${startExtentsValue}' must list '<ascent> <descent>' entries at least 0, one for each face of data-line-start-faces` };
                }

                faces.push({
                    end: last.end,
                    face: face.value[0] ?? "",
                    ...(pair[3] === undefined ? {} : { shift: { x: Number(pair[3]), y: Number(pair[4]) } }),
                    ...(extent ? { extent: { ascent: extent[0] ?? 0, descent: extent[1] ?? 0 } } : {}),
                });
            }

            // The sticky entry matches where the last one ended or not at all, and holds at least one pair.
            if (at === undefined || !faces.length) {
                return {
                    kind: "invalid",
                    message: `invalid PdfLapas HTML: attribute 'data-line-start-faces' '${startFacesValue}' must list '<code point> <length> "<face>"[ <left>px <top>px]…' entries separated by ', ', each within the paragraph's ${points.length} code points`,
                };
            }

            lineStartFaces.set(at, faces);
        }

        if (startExtents && pairs !== startExtents.length) {
            return { kind: "invalid", message: `invalid PdfLapas HTML: attribute 'data-line-start-extents' '${startExtentsValue}' must list one entry for each of the ${pairs} faces of data-line-start-faces` };
        }

        for (const child of parts) {
            if (!hasClass(child, "text-run") && !hasClass(child, "text-bullet") && child.tagName !== "br") {
                report(`<${child.tagName}> in a paragraph is not drawn`);
            }
        }

        // `data-line-extents="<length> <ascent> <descent>, …"` over the code points, with `data-line-baselines="<ascent>
        // <descent> <baseline>, …"` and the optional `data-mark-extent` and `data-break-extent`, `<ascent> <descent>`.
        let lineExtents: LineExtents | undefined;
        const extentsValue = attribute(paragraphElement, "data-line-extents", "");

        if (extentsValue !== "") {
            const numbers = (name: string, entry: string, count: number): Read<number[]> => {
                const values = entry.split(" ").map(Number);

                if (values.length !== count || values.some(value => !Number.isFinite(value) || value < 0)) {
                    return { kind: "invalid", message: `invalid PdfLapas HTML: attribute '${name}': '${entry}' is not ${count} numbers at least 0 separated by spaces` };
                }

                return { kind: "read", value: values };
            };
            const stretches: (Extent & { from: number; to: number })[] = [];
            let next = 0;

            for (const entry of extentsValue.split(", ")) {
                const read = numbers("data-line-extents", entry, 3);

                if (read.kind === "invalid") {
                    return read;
                }

                const [length = 0, ascent = 0, descent = 0] = read.value;
                const [first, last] = [points[next], points[next + length - 1]];

                if (!Number.isInteger(length) || length < 1 || !first || !last) {
                    return { kind: "invalid", message: `invalid PdfLapas HTML: attribute 'data-line-extents': '${entry}' is not a length of 1 or more within the paragraph's ${points.length} code points` };
                }

                stretches.push({ from: first.at, to: last.end, ascent, descent });
                next += length;
            }

            const baselines: (Extent & { baseline: number })[] = [];

            for (const entry of attribute(paragraphElement, "data-line-baselines", "").split(", ")) {
                const read = numbers("data-line-baselines", entry, 3);

                if (read.kind === "invalid") {
                    return read;
                }

                const [ascent = 0, descent = 0, baseline = 0] = read.value;

                baselines.push({ ascent, descent, baseline });
            }

            const companions: { mark?: Extent; softBreak?: Extent } = {};

            for (const [key, name] of [
                ["mark", "data-mark-extent"],
                ["softBreak", "data-break-extent"],
            ] as const) {
                if (hasAttribute(paragraphElement, name)) {
                    const read = numbers(name, attribute(paragraphElement, name, ""), 2);

                    if (read.kind === "invalid") {
                        return read;
                    }

                    const [ascent = 0, descent = 0] = read.value;

                    companions[key] = { ascent, descent };
                }
            }

            lineExtents = { stretches, ...companions, baselines };
        }

        const markBaseline = optionalBaseline("data-mark-baseline");

        if (markBaseline.kind === "invalid") {
            return markBaseline;
        }

        const breakBaseline = optionalBaseline("data-break-baseline");

        if (breakBaseline.kind === "invalid") {
            return breakBaseline;
        }

        // data-baseline-grid="<grid>px": the grid each line's baseline lies on; omitted, none.
        const baselineGridValue = attribute(paragraphElement, "data-baseline-grid", "");
        const baselineGrid = baselineGridValue === "" ? undefined : px(baselineGridValue);

        if (baselineGrid && (baselineGrid.kind === "invalid" || !(baselineGrid.value > 0))) {
            report(`attribute 'data-baseline-grid' '${baselineGridValue}' is not a px length above 0 (the baselines drawn off the grid)`);
        }

        // `data-tab-stops="<position>:<left|right|center|decimal>,…"`.
        const tabStops: TabStop[] = [];

        if (hasAttribute(paragraphElement, "data-tab-stops")) {
            for (const stop of attribute(paragraphElement, "data-tab-stops", "").split(",")) {
                const [stopPosition, alignment = ""] = stop.split(":");
                const parsed = Number(stopPosition);

                if (!stopPosition?.trim() || !Number.isFinite(parsed) || !TAB_ALIGNS.has(alignment)) {
                    return { kind: "invalid", message: `invalid PdfLapas HTML: attribute 'data-tab-stops': '${stop}' is not '<position>:<left|right|center|decimal>'` };
                }

                tabStops.push({ position: parsed, alignment: alignment as TabStop["alignment"] }); // `as`: checked against TAB_ALIGNS
            }
        }

        let bullet: Bullet | undefined;

        if (bulletElement) {
            const bulletStyle = readStyle(bulletElement);
            const bulletFace = readFace(bulletElement, bulletStyle);

            if (bulletFace.kind === "invalid") {
                return bulletFace;
            }

            const bulletSize = requiredPx(bulletStyle, "font-size", "a bullet's font-size");

            if (bulletSize.kind === "invalid") {
                return bulletSize;
            }

            const bulletColor = requiredColor(take(bulletStyle, "color", ""), "a bullet's color");

            if (bulletColor.kind === "invalid") {
                return bulletColor;
            }

            bullet = { text: textContent(bulletElement), face: bulletFace.value, size: bulletSize.value, color: bulletColor.value };

            // Stacked in columns the marker steps its characters down the first column (`white-space: nowrap` keeps them on one line).
            if (columns) {
                const textStart = takePx(bulletStyle, "inline-size", Number.NaN);

                if (textStart.kind === "invalid") {
                    return textStart;
                }

                bulletStyle.delete("white-space");
                const bulletSpacing = takePx(bulletStyle, "letter-spacing", 0);

                if (bulletSpacing.kind === "invalid") {
                    return bulletSpacing;
                }

                bullet = { ...bullet, ...(Number.isNaN(textStart.value) ? {} : { textStart: textStart.value }), letterSpacing: bulletSpacing.value };
            }

            reportUnread(bulletElement, bulletStyle, [], report, LAYOUT_ONLY.bullet);
        }

        // Each logical length falls back to its physical one: NaN, which no px length reads as, stands for absent.
        const lengths: number[] = [];

        for (const [property, otherwise] of [
            ["margin-top", 0],
            ["margin-block-start", Number.NaN],
            ["margin-bottom", 0],
            ["margin-block-end", Number.NaN],
            ["tab-size", 0],
            ["padding-left", 0],
            ["padding-inline-start", Number.NaN],
            ["text-indent", 0],
        ] as const) {
            const length = takePx(paragraphStyle, property, otherwise);

            if (length.kind === "invalid") {
                return length;
            }

            lengths.push(length.value);
        }

        const [marginTop = 0, marginStart = Number.NaN, marginBottom = 0, marginEnd = Number.NaN, tabSize = 0, paddingLeft = 0, paddingStart = Number.NaN, textIndent = 0] = lengths;
        const paragraphColumns = columns ? readColumns(paragraphElement, paragraphStyle, lineHeight) : undefined;

        if (paragraphColumns?.kind === "invalid") {
            return paragraphColumns;
        }

        const paragraph: Paragraph = {
            runs,
            align: ALIGNS.has(align) ? (align as Align) : "left", // `as`: checked against ALIGNS
            ...(alignLast === "justify" ? { justifyLast: true } : {}),
            rtl,
            lineHeight,
            baseline,
            markBaseline: markBaseline.value,
            breakBaseline: breakBaseline.value,
            ...(baselineGrid?.kind === "parsed" && baselineGrid.value > 0 ? { baselineGrid: baselineGrid.value } : {}),
            shrinkLine,
            // Stacked in columns the spaces are logical, before the first column and after the last, and so is the indent.
            spaceBefore: Number.isNaN(marginStart) ? marginTop : marginStart,
            spaceAfter: Number.isNaN(marginEnd) ? marginBottom : marginEnd,
            tabSize,
            tabStops,
            indent: Number.isNaN(paddingStart) ? paddingLeft : paddingStart,
            textIndent,
            ...(bullet ? { bullet } : {}),
            lineStartFaces,
            ...(lineExtents ? { lineExtents } : {}),
            ...(paragraphColumns ? { columns: paragraphColumns.value } : {}),
        };
        const bulletAttributes = ["data-bullet-level", "data-bullet-type", "data-bullet-indent", "data-bullet-start", "data-bullet-number-type"];

        const columnAttributes = columns ? ["data-cell-room", "data-mark-line-height", "data-wrap-shift"] : [];

        reportUnread(
            paragraphElement,
            paragraphStyle,
            [
                "data-line-baseline",
                "data-mark-baseline",
                "data-break-baseline",
                "data-baseline-grid",
                "data-text-fit-line",
                "data-tab-stops",
                "data-line-start-faces",
                "data-line-start-extents",
                "data-line-extents",
                "data-mark-extent",
                "data-break-extent",
                "data-line-baselines",
                ...bulletAttributes,
                ...columnAttributes,
            ],
            report,
        );
        paragraphs.push(paragraph);
    }

    const fitValue = attribute(box, "data-text-fit", "none");
    let fit: Fit;

    if (fitValue !== "shrink") {
        fit = { kind: fitValue === "resize" ? "resize" : "none" };
    } else {
        const scales = attribute(box, "data-text-fit-scales", "");
        const toleranceRead = requiredNumber(box, "data-text-fit-tolerance", "a shrink box's data-text-fit-tolerance");

        if (toleranceRead.kind === "invalid") {
            return toleranceRead;
        }

        const tolerance = toleranceRead.value;
        const levels: { font: number; spacing: number }[] = [];
        let valid = tolerance >= 0;

        for (const level of scales.split(",")) {
            const [font = NaN, spacing = NaN, ...rest] = level.trim().split(/\s+/).map(Number);

            valid &&= rest.length === 0 && font > 0 && font <= 1 && spacing > 0 && spacing <= 1;
            levels.push({ font, spacing });
        }

        // Each level lays the whole box out again: 100 000 steps of 20 KB of text took minutes (#448). The bound is
        // pdf-core's, the most levels toHtml() may write.
        if (!valid || levels.length > MAX_TEXT_FIT_STEPS) {
            return {
                kind: "invalid",
                message: `invalid PdfLapas HTML: a shrink box needs data-text-fit-scales, 1 to ${MAX_TEXT_FIT_STEPS} comma-separated pairs of a font and a spacing scale above 0 and at most 1, and data-text-fit-tolerance not negative, got ${JSON.stringify(scales)} and ${tolerance}; toHtml() writes LibreOffice's 12 levels and 0.5`,
            };
        }

        fit = { kind: "shrink", levels, tolerance };
    }

    return {
        kind: "text",
        box: {
            paragraphs,
            padding,
            anchor: ANCHORS.has(anchor) ? (anchor as TextBox["anchor"]) : "center", // `as`: checked against ANCHORS
            wrap: whiteSpace !== "pre",
            fit,
            mirrored: transform === "scaleX(-1)",
            direction: direction === "stacked" ? "horizontal" : (direction as TurnedDirection), // `as`: checked against TURNED
            ...(direction === "stacked" ? { stacked: true as const } : {}),
            ...(shiftX.value !== 0 || shiftY.value !== 0 ? { decorationShift: [shiftX.value, shiftY.value] as const } : {}),
        },
    };
}
