import type PptxGenJS from "pptxgenjs";
import { type FontBand, type FontMetricsLookup, type FontMetricsResult, type FontWinMetrics, type GlyphAdvances, type GlyphAdvancesResult, PPTX_DEFAULTS } from "#src/defaults";
import { DEFAULT_RENDERING_TARGET, RENDERING_TARGETS, type RenderingTarget, type StackedInk, UNDERLINE_TYPES, type UnderlineType } from "#src/target/index";
import { builtInFontMetrics } from "#src/fontMetrics";
import type { NormalizedDecorationPiece, NormalizedDecorationShape, NormalizedLineStartFaces, NormalizedTextBox, NormalizedTextBullet, NormalizedTextParagraph, NormalizedTextRun, NormalizedUnderlineBand, NormalizedWordPiece } from "@pdflapas/model";
import { CSS_PX_PER_INCH, inches, inchesToPixels, LAYOUT_UNITS_PER_PX, pixelsToPoints, pointsToPixels, pt, type Px, px } from "@pdflapas/model";
import { inch2EmuToPixels } from "#src/units";
import {
    advanceGridWordSpacing,
    BREAK_MARKER,
    SPACING_DIGITS,
    breaksWithoutSpaces,
    type DeviceTextArea,
    fallsBackFullWidth,
    fullWidthStretches,
    type GridCursor,
    type GridSpacing,
    type InWordAdvances,
    type PairKerning,
    runPieces,
    wordAfter,
} from "./advanceGrid";
import { breakAroundHanPunctuation, hangingMarkRuns, hangingSegments, languageHangingMarks } from "./eastAsianLineBreak";
import { fallbackChain, type FallbackHold, type FallbackSegment, fallbackSegments, isEastAsian, lineStartFaces } from "./fallback";
import { normalizeTransform } from "./geometry";
import { paragraphAlign, verticalAlign } from "./alignment";
import { normalizeHyperlink } from "./link";
import { textMarginPixels } from "./margin";
import { recordSharedRun, type SharedRunOptions, sharedRunOptions } from "./sharedRunOptions";
import { checkedSize } from "./size";
import { normalizeColor, normalizeShadow } from "./style";
import { OOXML_PERCENT } from "./shape/path";
import { ALIGN_LAST, PARAGRAPH_ID, specId } from "./specId";

export type TextInput = string | number | PptxGenJS.TextProps[];

/** U+2060 WORD JOINER: no line break on either side, and drawn as nothing by Chromium and pdf-core. */
const WORD_JOINER = "⁠";
/**
 * The point between a closing bracket, "%" or one of ".,;:!?" and an opening bracket (RENDERING_TARGETS.joinsOpeningBracket).
 */
const BEFORE_OPENING_BRACKET = /(?<=[)\]}%.,;:!?])(?=[([{])/gu;
/** U+FE0F VARIATION SELECTOR-16, emoji presentation, and the character it follows (RENDERING_TARGETS.selectsFaceText). */
const EMOJI_SELECTOR = /(.)\uFE0F/gsu;
/** A keycap's base, before U+FE0F U+20E3: drawn from the run's face even where its characters are not known. */
const KEYCAP_BASE = /^[0-9#*]$/u;

/** A keycap with U+FE0F: its base, U+FE0F, U+20E3 COMBINING ENCLOSING KEYCAP (RENDERING_TARGETS.keycap). */
export const KEYCAP = /[0-9#*]\uFE0F\u20E3/gu;
/** A keycap run's text: a whole keycap, or down a column stacked by ink its base and U+FE0F, its U+20E3 a run of its own. */
export const KEYCAP_RUN = /^[0-9#*]\uFE0F\u20E3?$/u;
/** U+20E3 COMBINING ENCLOSING KEYCAP: a run of its own, a keycap without a base, down a column stacked by ink (#740). */
export const KEYCAP_MARK = "\u20E3";
/** A character and the variation selector (U+FE0E, U+FE0F) after it, if any. */
const SELECTED_CHARACTER = /.[\uFE0E\uFE0F]?/gsu;
/** U+FE0E VARIATION SELECTOR-15: text presentation. */
const TEXT_PRESENTATION = "\uFE0E";
/** A character that is not a space or a break marker (BREAK_MARKER): the one whose face a run's cells are in (stackedFace). */
const NOT_SPACE = /[^\s\u200B\u2060]/u;
/** U+2011 NON-BREAKING HYPHEN (RENDERING_TARGETS.nonBreakingHyphen). */
const NON_BREAKING_HYPHEN = "‑";
const UNDERLINE_TYPE_NAMES: ReadonlySet<string> = new Set(UNDERLINE_TYPES);
/** A single strike: one line filling its band. */
const SINGLE_LINE: readonly NormalizedDecorationPiece[] = Object.freeze([{ kind: "line", top: 0, height: 1 }]);
/** Slack, in grid steps, for a length that floating point puts a hair past a step (gridDecoration). */
const GRID_EPSILON = 1e-9;

type TextPiece = {
    text: string;
    /** The run's options record, shared and mutated as in PptxGenJS (normalizeText). */
    options: PptxGenJS.TextPropsOptions;
    /** PptxGenJS writes no `<a:r>` for this piece: an empty text of its own (genXmlTextRun skips it). */
    noRun?: boolean;
    /** The empty text after a run's last line feed: a paragraph of its own only when nothing else falls into it (normalizeText). */
    tail?: boolean;
};

/** One paragraph of the model: an `<a:p>`'s pieces up to a line feed kept inside `<a:t>`, or to the `<a:p>`'s end. */
type PieceGroup = {
    pieces: TextPiece[];
    /** The options of the `<a:p>`'s first run, whose `<a:pPr>` PowerPoint reads for each of its paragraphs. */
    paragraph: PptxGenJS.TextPropsOptions | undefined;
    /** The group ends its `<a:p>`, so its last line holds the paragraph mark, not a line feed. */
    endsParagraph: boolean;
    /** The size PptxGenJS writes on the `<a:p>`'s `<a:endParaRPr>`, in points (normalizeText); unset is no `sz`. */
    markFontSize: number | undefined;
};

// --- UTILITIES ---

/** `options` without the keys whose value is undefined or null, which PptxGenJS treats as unset. */
function setOptions(options: PptxGenJS.TextPropsOptions): PptxGenJS.TextPropsOptions {
    const set: Record<string, unknown> = {};

    // Own enumerable keys, as Object.entries reads them, without its array of pairs per call (once per run and cell).
    for (const key of Object.keys(options)) {
        // `as`: a key Object.keys just listed.
        const value: unknown = options[key as keyof PptxGenJS.TextPropsOptions];

        if (value != null) {
            set[key] = value;
        }
    }

    return set;
}

function inheritedOptions(parent: PptxGenJS.TextPropsOptions, child: PptxGenJS.TextPropsOptions = {}): PptxGenJS.TextPropsOptions {
    const { x: _x, y: _y, w: _w, h: _h, fill: _fill, line: _line, shadow: _shadow, rotate: _rotate, flipH: _flipH, flipV: _flipV, rectRadius: _rectRadius, objectName: _objectName, ...parentText } = parent;
    // PptxGenJS 4.0.1 genXmlTextBody (step 6 C) fills a run option the run leaves unset from its parent's, so a key
    // present with an undefined value (a table cell's `{ fontSize: undefined }`, copied onto its autoPage word runs)
    // inherits rather than resetting to the default. Null is unset too: addTextDefinition writes `lineSpacing: null` and
    // `lineSpacingMultiple: null` into the options it is given, step 6 B copies them onto each run, and PptxGenJS
    // reads them only by truthiness, so options that went through PptxGenJS once must give the same text again.
    const inherited = { ...setOptions(parentText), ...setOptions(child) };

    if (child.hyperlink && child.color == null) {
        delete inherited.color;
    }

    return inherited;
}

// --- TEXT STYLING ---

/**
 * Whether `target` kerns a run: PptxGenJS writes `kern="0"` with `charSpacing`, and inherits 12pt otherwise. PowerPoint
 * kerns only from a face's `kern` table, and from GPOS only in a CFF face or a variable one whose pairs vary without one (target/powerpoint.ts,
 * readGlyphAdvances): a face whose `pairKerning` is false, or
 * whose advances in the run's weight and style are read with no `kern` pairs, is drawn unkerned. A face whose advances
 * are not read (its font is not found or not readable) is kerned only when its metrics say `pairKerning: true`
 * (FONT_WIN_METRICS for the Office faces with a `kern` table): most recent faces kern from GPOS alone, which
 * PowerPoint does not read, and the renderers would kern them from it (#607).
 */
function kerned(options: PptxGenJS.TextPropsOptions, target: RenderingTarget, fontMetrics: FontMetricsLookup): boolean {
    if (!RENDERING_TARGETS[target].readsKern) {
        return true;
    }

    if (options.charSpacing || (options.fontSize ?? PPTX_DEFAULTS.text.fontSizePt) < PPTX_DEFAULTS.text.kernMinSizePt) {
        return false;
    }

    const fontFace = options.fontFace ?? PPTX_DEFAULTS.text.fontFace;

    const metrics = fontMetrics(fontFace);
    const pairKerning = metrics.kind === "metrics" ? metrics.metrics.pairKerning : undefined;

    if (pairKerning === false) {
        return false;
    }

    const advances = fontMetrics.glyphAdvances?.(fontFace, options.bold ?? PPTX_DEFAULTS.text.bold, options.italic ?? PPTX_DEFAULTS.text.italic);

    if (advances?.kind === "advances") {
        return Boolean(advances.advances.kerning?.size);
    }

    return pairKerning === true;
}

/**
 * A decoration on `band` at `sizePt` with the target's grid (DecorationRules.gridPerInch): the band's thickness rounded
 * to the grid, at least one step, and each straight piece's height rounded up to it, the piece keeping its edge at the
 * band's foot when it reaches it and its top otherwise; `rounding` "down" (an East Asian double underline): each
 * height rounded down instead, at least one step, keeping its top. Without a grid as given.
 */
export function gridDecoration(band: NormalizedUnderlineBand, pieces: readonly NormalizedDecorationPiece[], sizePt: number, gridPerInch: number | undefined, rounding: "up" | "down" = "up"): Required<NormalizedDecorationShape> {
    if (gridPerInch === undefined) {
        return { band, pieces };
    }

    const step = PPTX_DEFAULTS.units.pointsPerInch / gridPerInch;
    const thicknessPt = Math.max(1, Math.round((band.thickness * sizePt) / step)) * step;
    const gridded: NormalizedDecorationPiece[] = [];

    for (const piece of pieces) {
        if (piece.kind !== "line") {
            gridded.push(piece);
            continue;
        }

        // In thicknesses of the rounded band; the epsilon keeps a height already on the grid from rounding up a step.
        const steps = (piece.height * thicknessPt) / step;
        const height = ((rounding === "up" ? Math.ceil(steps - GRID_EPSILON) : Math.max(1, Math.floor(steps + GRID_EPSILON))) * step) / thicknessPt;
        const top = rounding === "up" && piece.top + piece.height >= 1 ? piece.top + piece.height - height : piece.top;

        gridded.push(height === piece.height ? piece : { ...piece, top, height });
    }

    return { band: { ...band, thickness: thicknessPt / sizePt }, pieces: gridded };
}

/**
 * A strike's `band` at `sizePt` on the target's grid (#942): its thickness rounded as `gridDecoration` rounds it, about
 * the band's centre, in em of the size the glyphs are drawn at; the renderers put its top on the grid (`strikeGrid`).
 */
export function gridStrike(band: NormalizedUnderlineBand, pieces: readonly NormalizedDecorationPiece[], sizePt: number, gridPerInch: number | undefined): Required<NormalizedDecorationShape> {
    const gridded = gridDecoration(band, pieces, sizePt, gridPerInch);

    return { ...gridded, band: { ...gridded.band, position: band.position - (band.thickness - gridded.band.thickness) / 2 } };
}

/** A run's font size in px, before any superscript or subscript reduction. */
function runFontSize(options: PptxGenJS.TextPropsOptions): Px {
    return pointsToPixels(pt(checkedSize(options.fontSize ?? PPTX_DEFAULTS.text.fontSizePt, "fontSize", PPTX_DEFAULTS.limits.fontSizePt)));
}

/** A face's advances with each East Asian character stepping its vhea pair's sum, for upright lines (normalizeTextRun). */
const UPRIGHT_ADVANCES = new WeakMap<GlyphAdvances, GlyphAdvances>();

/**
 * `cursor`: where the paragraph's earlier runs end on the advance grid (GridCursor), moved to this run's end; `after`:
 * the text of the next runs PowerPoint kerns with this one (normalizeText).
 */
export function normalizeTextRun(
    text: string,
    options: PptxGenJS.TextPropsOptions,
    target: RenderingTarget = DEFAULT_RENDERING_TARGET,
    fontMetrics: FontMetricsLookup = builtInFontMetrics,
    cursor: GridCursor = { rounded: 0, laidOut: 0 },
    after = "",
    drawingFaces?: readonly string[],
): { kind: "run"; run: NormalizedTextRun } | { kind: "invalid"; error: Error } {
    // The `u` PptxGenJS 4.0.1 genXmlTextRunProperties writes for a run: `underline.style`, a string as given (deprecated
    // since 3.5.0, still written), or `sng` for a hyperlink. addTextDefinition turns `underline: true` on a text box or its
    // runs into `{ style: "sng" }`; a table cell's `true` stays a boolean (normalizeText) and writes no `u`.
    // `unknown`: PptxGenJS's types declare only the object form; the string and boolean forms work at runtime.
    const underlineOption: unknown = options.underline;
    let underline: string | undefined;

    if (typeof underlineOption === "string") {
        underline = underlineOption;
    } else if (underlineOption === true) {
        underline = "sng";
    } else {
        underline = options.underline?.style || (options.hyperlink ? "sng" : undefined);
    }

    const strike = options.strike === true || options.strike === "sngStrike" || options.strike === "dblStrike";
    const fontSize = runFontSize(options);
    // The fraction of the font size the baseline moves, from the <a:rPr baseline> PptxGenJS writes; a custom baseline
    // wins over super/subscript. LibreOffice draws a custom one as a superscript or subscript: measured in its PDF
    // export, baseline 600, -600, 200 and -1000 move the run 30%, -30%, 10% and -50% of its full size at 20pt and 40pt,
    // drawn at 58% of it (escapementSizeRatio); one that rounds to baseline="0" keeps the full size and the baseline.
    const escapement = options.baseline
        ? Math.round(options.baseline * PPTX_DEFAULTS.text.customBaselineScale) / OOXML_PERCENT || undefined
        : options.subscript
          ? PPTX_DEFAULTS.text.subscriptBaseline
          : options.superscript
            ? PPTX_DEFAULTS.text.superscriptBaseline
            : undefined;
    const hyperlink = options.hyperlink ? normalizeHyperlink(options.hyperlink) : undefined;

    if (hyperlink?.kind === "invalid") {
        return { kind: "invalid", error: new Error(hyperlink.message) };
    }

    const link = hyperlink?.link;
    const defaultColor = link && options.color === undefined ? PPTX_DEFAULTS.theme.colors.hyperlink : PPTX_DEFAULTS.text.color;
    const bold = options.bold ?? PPTX_DEFAULTS.text.bold;
    const italic = options.italic ?? PPTX_DEFAULTS.text.italic;
    const { syntheticBoldStrokeEm, syntheticItalicShear, nonBreakingHyphen, decoration: decorationRules } = RENDERING_TARGETS[target];

    // `u=""`, which only the string form writes, is no underline type: it draws none. Any other string PptxGenJS writes
    // as given, an `<a:rPr u>` outside ST_TextUnderlineType that PowerPoint does not open.
    if (underline !== undefined && underline !== "" && underline !== "none" && !UNDERLINE_TYPE_NAMES.has(underline)) {
        return { kind: "invalid", error: new TypeError(`underline style ${JSON.stringify(underline)} is not an OOXML underline type (<a:rPr u>): use one of ${UNDERLINE_TYPES.join(", ")}, or "none".`) };
    }

    // `as`: checked against UNDERLINE_TYPE_NAMES above.
    const underlineShape = underline === undefined || underline === "" || underline === "none" ? undefined : decorationRules.underlines[underline as UnderlineType];
    // A double underline on a line that starts with East Asian text takes the target's East Asian shape, the line's
    // renderer choosing (DecorationRules.eastAsianDoubleUnderline, #794).
    const eastAsianDouble = underline === "dbl" ? decorationRules.eastAsianDoubleUnderline : undefined;
    const underlined = underlineShape !== undefined;
    const fontFace = options.fontFace ?? PPTX_DEFAULTS.text.fontFace;
    const fallbacks = fallbackChain(fontFace, options.lang ?? PPTX_DEFAULTS.theme.language, target);
    const color = normalizeColor({ color: options.color ?? defaultColor, transparency: options.transparency });
    let underlineStyle: NormalizedTextRun["decoration"]["underlineStyle"] = "solid";

    if (underline === "dbl" || underline === "wavyDbl") {
        underlineStyle = "double";
    } else if (underline?.includes("dash") || underline?.includes("Dash")) {
        underlineStyle = "dashed";
    } else if (underline?.includes("dot") || underline?.includes("Dot")) {
        underlineStyle = "dotted";
    } else if (underline?.includes("wavy")) {
        underlineStyle = "wavy";
    }

    const underlineColor = typeof options.underline === "object" && options.underline.color ? normalizeColor(options.underline.color) : undefined;
    const doubleStrike = options.strike === "dblStrike";
    // The underline and strike bands in em (target/index.ts DecorationRules); undefined: the face's own, which only the
    // renderer reads (a face whose font is not known here).
    let underlineBand: NormalizedUnderlineBand | undefined;
    let strikeBand: NormalizedUnderlineBand | undefined;

    if (underlined || strike) {
        const { bands } = decorationRules;
        const faceMetrics: FontMetricsResult = fontMetrics(fontFace);
        const metrics = faceMetrics.kind === "metrics" ? faceMetrics.metrics : undefined;

        if (bands.kind === "descent") {
            const descent = metrics ? metrics.winDescent / metrics.unitsPerEm : PPTX_DEFAULTS.text.lineDescentEm;
            const thickness = bands.thickness * descent;

            underlineBand = { position: thickness / 2 - bands.underlineCentre * descent, thickness };
            strikeBand = { position: bands.strikeCentre * (1 - descent) + thickness / 2, thickness };
        } else {
            // The caller's `fontMetrics` underline for the face (#391) first, then the bold or italic face's own.
            const advances = fontMetrics.glyphAdvances?.(fontFace, bold, italic);
            const face = advances?.kind === "advances" ? advances.advances : undefined;
            const em = (band: FontBand, unitsPerEm: number): NormalizedUnderlineBand => ({ position: band.position / unitsPerEm, thickness: band.thickness / unitsPerEm });

            // Then the target's band for the face (#985); in an upright East Asian column a `lineDescent` face's foot is at its
            // single line's under edge, that line centred across the column (#942).
            // shortcut: `mongolianVert` taken as `eaVert`, not measured; measure it when a deck uses it.
            const upright = options.vert === "eaVert" || options.vert === "mongolianVert";
            const targetBand = decorationRules.eastAsianFaceUnderline[fontFace.toLowerCase()];

            if (metrics?.underline) {
                underlineBand = em(metrics.underline, metrics.unitsPerEm);
            } else if (targetBand?.kind === "band") {
                underlineBand = targetBand.band;
            } else if (targetBand?.kind === "lineDescent" && face?.underline && metrics && metrics.winAscent + metrics.winDescent > 0) {
                const thickness = face.underline.thickness / face.unitsPerEm;
                const { singleLineEm } = PPTX_DEFAULTS.text;
                // An upright column's single line lies centred on the face's win pair, its baseline (winAscent - winDescent) / 2 off the middle.
                const foot = upright ? singleLineEm / 2 - (metrics.winAscent - metrics.winDescent) / 2 / metrics.unitsPerEm : (singleLineEm * metrics.winDescent) / (metrics.winAscent + metrics.winDescent);

                underlineBand = { position: thickness - foot, thickness };
            } else if (face?.underline) {
                underlineBand = em(face.underline, face.unitsPerEm);
            }

            if (face?.strikeout) {
                strikeBand = em(face.strikeout, face.unitsPerEm);
            }
        }
    }

    // The size the run is drawn at, escaped or not, in pt, at which the target's grid rounds its bands.
    const bandSizePt = pixelsToPoints(px(escapement === undefined ? fontSize : fontSize * RENDERING_TARGETS[target].escapementSizeRatio));
    const decoration: NormalizedTextRun["decoration"] = {
        underline: underlined,
        underlineStyle,
        underlineColor,
        ...(underlineShape
            ? {
                  // Taking its line's band on a grid, the renderers round the pieces to the line's thickness (#794).
                  underlineShape: underlineBand ? { band: gridDecoration(underlineBand, [], bandSizePt, decorationRules.gridPerInch).band, pieces: underlineShape.pieces } : { pieces: underlineShape.pieces },
                  ...(decorationRules.bands.kind === "font"
                      ? {
                            underlineLineBand: true,
                            ...(decorationRules.gridPerInch === undefined ? {} : { underlineLineGrid: px(PPTX_DEFAULTS.units.cssDpi / decorationRules.gridPerInch) }),
                            ...(eastAsianDouble ? { underlineEastAsianPieces: eastAsianDouble.pieces } : {}),
                            // A run naming an East Asian face counts as East Asian text, whatever its characters (#985).
                            ...(decorationRules.eastAsianDoubleUnderline && (isEastAsian([...text.trimStart()][0] ?? "") || Object.hasOwn(decorationRules.eastAsianFaceUnderline, fontFace.toLowerCase())) ? { underlineEastAsianStart: true as const } : {}),
                        }
                      : {}),
              }
            : {}),
        strike,
        doubleStrike,
        ...(strike ? { strikeShape: strikeBand ? gridStrike(strikeBand, doubleStrike ? decorationRules.doubleStrike : SINGLE_LINE, bandSizePt, decorationRules.gridPerInch) : { pieces: doubleStrike ? decorationRules.doubleStrike : SINGLE_LINE } } : {}),
        ...(strike && decorationRules.gridPerInch !== undefined ? { strikeGrid: px(PPTX_DEFAULTS.units.cssDpi / decorationRules.gridPerInch) } : {}),
        ...(strike && decorationRules.strikeTrim ? { strikeTrim: true as const } : {}),
    };
    let runVerticalAlign: "sub" | "super" | "baseline" = "baseline";

    if (options.subscript) {
        runVerticalAlign = "sub";
    } else if (options.superscript) {
        runVerticalAlign = "super";
    }

    // The letter-spacing in px of a run's spaces and of each of its words: `charSpacing`, plus on a target with an advance
    // grid the rounding of the run's advances to it, and its pair kerning when `kerned` (advanceGridWordSpacing), at the
    // size it is drawn at, reduced when escaped, carrying the paragraph's rounding in `cursor`, and kerned with the text
    // `after` it. A run of one word takes that word's; without a grid, or advances for the run's face, weight and style,
    // every character takes `charSpacing`.
    const { advanceGridPt, kernGridPt, escapementSizeRatio, glyphSizeGridPerInch, inWordDeviceAdvances, fallbackDeviceAdvances, evenFallbackDeviceWidths, syntheticBoldAdvance } = RENDERING_TARGETS[target];
    const charSpacing = options.charSpacing ?? 0;
    const charSpacingLimit = PPTX_DEFAULTS.limits.charSpacingPt;

    // Not through checkedSize: a negative charSpacing condenses the text. Past ST_TextPoint's range the `.pptx` is
    // schema-invalid, and a dashed underline under it cost the renderers a path per dash, seconds per run (#448).
    if (typeof charSpacing !== "number" || !Number.isFinite(charSpacing) || Math.abs(charSpacing) > charSpacingLimit) {
        return { kind: "invalid", error: new RangeError(`charSpacing must be a number of points from -${charSpacingLimit} to ${charSpacingLimit}, got ${typeof charSpacing === "number" ? charSpacing : JSON.stringify(charSpacing)}`) };
    }

    const sizePt = (options.fontSize ?? PPTX_DEFAULTS.text.fontSizePt) * (escapement === undefined ? 1 : escapementSizeRatio);
    const advances = advanceGridPt === undefined ? undefined : fontMetrics.glyphAdvances?.(fontFace, bold, italic);
    // A U+2011 drawn with the hyphen-minus glyph takes its advance.
    const drawn = nonBreakingHyphen === "hyphen-minus" ? text.replaceAll(NON_BREAKING_HYPHEN, "-") : text;
    // The size the glyphs are drawn at (`glyphSizeGridPerInch`), only on the advance grid, whose letter-spacing keeps the
    // advances at `sizePt`'s, and not in text that breaks without spaces (breaksWithoutSpaces). On whole LayoutUnits,
    // which FreeType's 26.6 sizes hold exactly at any whole print zoom: 9.96pt (13.28px) is drawn at 13.28125px.
    const { pointsPerInch } = PPTX_DEFAULTS.units;
    const gridSizePt = glyphSizeGridPerInch === undefined || cursor.atRunSize === true || breaksWithoutSpaces(drawn) ? sizePt : (Math.round((sizePt * glyphSizeGridPerInch) / pointsPerInch) * pointsPerInch) / glyphSizeGridPerInch;
    const drawnSizePx = px(Math.round(pointsToPixels(pt(gridSizePt)) * LAYOUT_UNITS_PER_PX) / LAYOUT_UNITS_PER_PX);
    const drawnSizePt = gridSizePt === sizePt ? sizePt : pixelsToPoints(drawnSizePx);
    let grid: GridSpacing = { kind: "natural" };
    // The face a fallback draws the run's full-width characters in, for their device widths (advanceGridWordSpacing): the
    // first of its chain (`drawingFaces`, the run's own by default) with the first of them. Only where the paragraph's
    // area is known. In a box that wraps, only in a paragraph all of Han and kana (GridCursor.untracked) and while each
    // run before was all characters a fallback face draws: each line's glyphs end on the layout (advanceGridWordSpacing),
    // which keeps the breaks only where the lines start where those runs predict them.
    // shortcut: punctuation (whose line-break rules move a line's start), other text and the runs after a run in its
    // own face keep the layout in a box that wraps, as they broke boxes that fit the layout exactly
    // (tests/eastAsianLineBreak.test.ts); track the line start across every run to take them too. Measured against
    // PowerPoint's PDF export of synthetic decks (#754: Han with commas or brackets, kana with commas, Han with Latin or
    // Hangul, 8 to 28pt), such lines break where the layout does and step their glyphs at the in-word device widths
    // all the same, so the layout drifts 1/3 px (600 dpi) a glyph from them where the size's ppem is not whole (8, 10
    // and 11pt) and not at all at 9 and 12pt.
    let drawing: GlyphAdvances | undefined;
    let drawingFace = "";
    const wide = advances?.kind === "advances" ? [...drawn].find(character => fallsBackFullWidth(character, advances.advances)) : undefined;
    const tracked = cursor.untracked !== true && advances?.kind === "advances" && [...drawn].every(character => fallsBackFullWidth(character, advances.advances));

    if (!tracked && cursor.area !== undefined && cursor.area.wraps !== false) {
        cursor.untracked = true;
    }

    if (wide !== undefined && inWordDeviceAdvances !== undefined && cursor.area !== undefined && (cursor.area.wraps === false || tracked)) {
        for (const face of drawingFaces ?? fallbacks) {
            const found = fontMetrics.glyphAdvances?.(face, bold, italic);

            if (found?.kind === "advances" && found.advances.advances.has(wide.codePointAt(0) ?? 0)) {
                drawing = found.advances;
                drawingFace = face;
                break;
            }
        }
    }

    // A word that goes on into another fallback face's full-width characters (fallbackRuns) takes the target's rule, not
    // its drawing face's: measured against PowerPoint's PDF export of synthetic decks (あ and 这 alternating), 76 of 135
    // steps within 0.5 px (600 dpi) on it, 40 on MS Gothic's.
    const joinsFallback = advances?.kind === "advances" && [...after].some(character => fallsBackFullWidth(character, advances.advances));
    // Glyphs inside a word at the target's device widths: asked for (`glyphPositions: "device"`), on a target with the
    // rule, outside a paragraph that keeps the layout inside words (GridCursor.layoutInWord). In a paragraph that breaks
    // without spaces (GridCursor.atRunSize), only full-width characters a fallback face draws, by the rule for that face
    // (`fallbackDeviceAdvances`) where the target has one: measured against PowerPoint's PDF export of synthetic decks
    // (Arial runs of 16 of 这, 한, あ or 是 at 8 to 28pt), Microsoft JhengHei's and Malgun Gothic's glyphs step their
    // device widths by the rule, 180 of 180 steps within 0.5 px (600 dpi), the layout 67 (target/powerpoint.ts).
    const ownRule = joinsFallback ? undefined : fallbackDeviceAdvances[drawingFace.toLowerCase()];
    const inWord: InWordAdvances =
        inWordDeviceAdvances === undefined || cursor.layoutInWord === true || (cursor.atRunSize === true && drawing === undefined) || fontMetrics.glyphPositions !== "device"
            ? { kind: "layout" }
            : {
                  kind: "device",
                  rule: ownRule ?? inWordDeviceAdvances,
                  ...(ownRule === undefined && evenFallbackDeviceWidths.includes(drawingFace.toLowerCase()) ? { evenFallbackWidths: true } : {}),
              };

    if (advanceGridPt !== undefined && advances?.kind === "advances") {
        const kerning: PairKerning = kerned(options, target, fontMetrics) ? { kind: "kerned", grid: kernGridPt === undefined ? { kind: "unrounded" } : { kind: "rounded", gridPt: kernGridPt } } : { kind: "none" };

        // A bold run in a face of `syntheticBoldAdvance` lays each glyph out wider from its size up.
        const widens = bold && syntheticBoldAdvance !== undefined && syntheticBoldAdvance.faces.has(fontFace.toLowerCase()) && sizePt >= syntheticBoldAdvance.fromPt;
        const boldWideningPt = widens ? (syntheticBoldAdvance.devicePx * pointsPerInch) / syntheticBoldAdvance.dotsPerInch : 0;
        // A bold run in a face of its `inWordFaces` steps each glyph inside a word wider, its layout unchanged.
        const deviceWideningPx = bold && syntheticBoldAdvance !== undefined && syntheticBoldAdvance.inWordFaces.has(fontFace.toLowerCase()) ? syntheticBoldAdvance.devicePx : 0;

        // On an upright East Asian line each East Asian glyph of a face with vertical metrics steps the vhea pair's sum, as
        // PowerPoint and the renderers step it (Malgun Gothic's 2176/2048em, #942), and so do its rounding and breaks.
        // shortcut: a glyph whose step that changes loses its device widths (hdmx's are horizontal), so it steps the
        // advance rounded; measure upright ones when a deck asks for them.
        let font = advances.advances;
        const vertical = font.vertical;

        if ((options.vert === "eaVert" || options.vert === "mongolianVert") && vertical !== undefined) {
            let upright = UPRIGHT_ADVANCES.get(font);

            if (upright === undefined) {
                const step = vertical.ascent + vertical.descent;
                const stepped = new Map(font.advances);
                const changed = new Set<number>();

                for (const [codePoint, advance] of stepped) {
                    if (advance !== step && isEastAsian(String.fromCodePoint(codePoint))) {
                        stepped.set(codePoint, step);
                        changed.add(codePoint);
                    }
                }

                upright = font;

                if (changed.size > 0) {
                    const deviceWidths = new Map<number, ReadonlyMap<number, number>>();

                    for (const [ppem, widths] of font.deviceWidths ?? []) {
                        const kept = new Map<number, number>();

                        for (const [codePoint, width] of widths) {
                            if (!changed.has(codePoint)) {
                                kept.set(codePoint, width);
                            }
                        }

                        deviceWidths.set(ppem, kept);
                    }

                    upright = { ...font, advances: stepped, ...(font.deviceWidths ? { deviceWidths } : {}) };
                }

                UPRIGHT_ADVANCES.set(font, upright);
            }

            font = upright;
        }

        grid = advanceGridWordSpacing(drawn, sizePt, font, advanceGridPt, charSpacing, kerning, cursor, after, drawnSizePt, inWord, boldWideningPt, deviceWideningPx, drawing);
    } else {
        // Without a grid or the face's advances the paragraph's sums start again, as at a tab.
        Object.assign(cursor, { rounded: 0, laidOut: 0, word: undefined, trim: undefined, gaps: undefined, line: undefined });
    }

    let spacing: Pick<NormalizedTextRun, "characterSpacing" | "wordCharacterSpacing" | "spaceCharacterSpacing" | "devicePieces">;

    if (grid.kind === "natural") {
        spacing = { characterSpacing: pointsToPixels(pt(charSpacing)) };
    } else {
        const gridSpacing = grid.spacing;
        const [word, ...others] = gridSpacing.words;

        if (typeof word === "number" && !others.length && runPieces(text).length === 1) {
            spacing = { characterSpacing: word };
        } else if (!gridSpacing.words.length && !gridSpacing.spaces) {
            spacing = { characterSpacing: gridSpacing.space };
        } else {
            spacing = {
                characterSpacing: gridSpacing.space,
                wordCharacterSpacing: gridSpacing.words,
                ...(gridSpacing.spaces ? { spaceCharacterSpacing: gridSpacing.spaces } : {}),
                ...(inWord.kind === "device" && gridSpacing.words.some(entry => typeof entry !== "number") ? { devicePieces: true as const } : {}),
            };
        }
    }

    return {
        kind: "run",
        run: {
            text,
            fontFace,
            ...(fallbacks.length ? { fallbackFaces: fallbacks } : {}),
            fontSize: px(escapement === undefined ? fontSize : fontSize * RENDERING_TARGETS[target].escapementSizeRatio),
            ...(grid.kind === "grid" && drawnSizePt !== sizePt ? { drawnFontSize: drawnSizePx } : {}),
            color,
            bold,
            italic,
            decoration,
            verticalAlign: runVerticalAlign,
            baselineOffset: px(escapement === undefined ? 0 : escapement * fontSize),
            ...spacing,
            // On the advance grid the letter-spacing carries the pairs PowerPoint kerns (advanceGridWordSpacing), not GPOS.
            ...(grid.kind === "grid" || !kerned(options, target, fontMetrics) ? { kerning: false as const } : {}),
            ...(bold && syntheticBoldStrokeEm !== undefined ? { syntheticBold: syntheticBoldStrokeEm } : {}),
            ...(italic && syntheticItalicShear !== undefined ? { syntheticItalic: syntheticItalicShear } : {}),
            ...(nonBreakingHyphen && text.includes(NON_BREAKING_HYPHEN) ? { nonBreakingHyphen } : {}),
            highlight: options.highlight ? normalizeColor(options.highlight) : undefined,
            outline: options.outline ? { color: normalizeColor(options.outline.color), width: pointsToPixels(pt(checkedSize(options.outline.size || PPTX_DEFAULTS.text.outlineSizePt, "outline.size", PPTX_DEFAULTS.limits.lineWidthPt))) } : undefined,
            glow: options.glow
                ? {
                      visible: true,
                      color: normalizeColor({
                          color: options.glow.color ?? PPTX_DEFAULTS.text.glowWhenEnabled.color,
                          transparency: (1 - Math.min(1, Math.max(0, options.glow.opacity))) * 100,
                      }),
                      blur: pointsToPixels(pt(checkedSize(options.glow.size ?? PPTX_DEFAULTS.text.glowWhenEnabled.sizePt, "glow.size", PPTX_DEFAULTS.limits.glowSizePt))),
                      offsetX: px(0),
                      offsetY: px(0),
                      inset: false,
                  }
                : undefined,
            // The box's glyph shadow (normalizeText), cast in slide space as the box's (normalizeShadow).
            shadow: options.shadow ? normalizeShadow(options.shadow, normalizeTransform(options), target) : undefined,
            language: options.lang ?? PPTX_DEFAULTS.theme.language,
            link,
            softBreakBefore: options.softBreakBefore ?? PPTX_DEFAULTS.text.softBreakBefore,
        },
    };
}

// --- NUMBERING & BULLETS ---

const ROMAN_NUMERALS: Array<[number, string]> = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
];

function generateRoman(value: number, upper: boolean): string {
    let current = Math.max(1, value);
    let result = "";

    for (const [amount, glyph] of ROMAN_NUMERALS) {
        while (current >= amount) {
            result += glyph;
            current -= amount;
        }
    }

    return upper ? result : result.toLowerCase();
}

function generateAlpha(value: number, upper: boolean): string {
    let result = "";
    let current = Math.max(1, value);
    const baseCharCode = upper ? 65 : 97;

    while (current > 0) {
        current--;
        result = String.fromCharCode(baseCharCode + (current % 26)) + result;
        current = Math.floor(current / 26);
    }

    return result;
}

/** A numbered list open at one indent level, and the index the next numbered paragraph in it takes. */
type NumberSequence = {
    readonly level: number;
    readonly numberType: string | undefined;
    readonly start: number;
    readonly next: number;
};

/**
 * The index of a numbered paragraph in the list open at its level; each level keeps its own (`lists`). PowerPoint
 * starts a new list, at the paragraph's own startAt, when the `<a:buAutoNum>` type or startAt changes at the same
 * level: measured against PowerPoint's PDF export of a synthetic deck, arabicPeriod 1, 1, then alphaUcPeriod 1 x4,
 * then arabicPeriod startAt 2 draws "1. 2. A. B. C. D. 2.". A paragraph ends the lists deeper than its level, and a
 * bullet or unnumbered one its own level's too: measured against PowerPoint's PDF export of a synthetic deck (Arial
 * 12pt, one text box per sequence), levels 0 0 1 1 0 1 draw "1 2 1 2 3 1", 0 1 2 1 2 0 "1 1 1 2 1 2", 1 1 0 1
 * "1 2 1 1", and a bullet between level-0 numbered paragraphs restarts them at level 0 ("1 • 1") but not at level 1
 * ("1 • 2"). LibreOffice's PPTX import does the same since tdf#173712 (oox ListNumberingState::markParagraph).
 */
function sequenceIndex(lists: readonly NumberSequence[], { level, numberType, start }: Pick<NormalizedTextBullet, "level" | "numberType" | "start">): number {
    const list = lists.find(open => open.level === level);

    return list && list.numberType === numberType && list.start === start ? list.next : 0;
}

/** A paragraph's indent level, which PptxGenJS writes as `lvl` with or without a bullet. */
function paragraphLevel(options: PptxGenJS.TextPropsOptions): number {
    return Math.max(0, Math.floor(options.indentLevel ?? 0));
}

// --- PARAGRAPHS & GROUPING ---

const TAB_ALIGNMENT_MAP: Record<string, "left" | "right" | "center" | "decimal"> = {
    r: "right",
    ctr: "center",
    dec: "decimal",
    l: "left",
};

/**
 * The runs of `text`, one per stretch drawn from its own fallback face (normalize/fallback.ts). `kernedText` is the
 * text after `text` that PowerPoint kerns with it; only the last stretch takes it, since a face change ends kerning.
 * `byInk`: the box stacks by glyph ink, where `charSpacing` spaces a keycap too (StackedInk). `holds`: an East Asian
 * character keeps the face the one before it was drawn in (fallbackSegments). `uprightCuts`: an upright East Asian
 * column on a target that places its glyphs by their faces' win metrics, where each stretch of East Asian characters
 * is a run of its own, so the Latin characters of an East Asian face's run lie turned, not upright (#942).
 */
function fallbackRuns(
    text: string,
    options: PptxGenJS.TextPropsOptions,
    target: RenderingTarget,
    fontMetrics: FontMetricsLookup,
    cursor: GridCursor,
    kernedText: string,
    hold: FallbackHold,
    byInk: boolean,
    holds: boolean,
    uprightCuts: boolean,
): { kind: "runs"; runs: NormalizedTextRun[] } | { kind: "invalid"; error: Error } {
    const fontFace = options.fontFace ?? PPTX_DEFAULTS.text.fontFace;
    const bold = options.bold ?? PPTX_DEFAULTS.text.bold;
    const italic = options.italic ?? PPTX_DEFAULTS.text.italic;
    const fallback = fallbackSegments(text, fontFace, bold, italic, options.lang ?? PPTX_DEFAULTS.theme.language, target, fontMetrics, hold, holds);
    const font = RENDERING_TARGETS[target].advanceGridPt === undefined ? undefined : fontMetrics.glyphAdvances?.(fontFace, bold, italic);
    let segments: FallbackSegment[] = fallback;

    if (font?.kind === "advances") {
        segments = [];

        for (const segment of fallback) {
            for (const stretch of fullWidthStretches(segment.text, font.advances)) {
                segments.push({ ...segment, text: stretch });
            }
        }
    }

    // Each run is placed upright or turned whole (normalize/text.ts winVerticalGlyphs): measured against PowerPoint's
    // PDF export of a synthetic deck (12 to 60pt "永あ漢字Lo" in Yu Gothic and Yu Gothic UI, "한글한글Lo" in Malgun
    // Gothic), its Latin glyphs lie turned on the line as in a Latin face's run, where upright they were up to 10pt off
    // across the line and 18pt along it at 60pt. A space stays with the stretch before it.
    if (uprightCuts) {
        const cut: FallbackSegment[] = [];

        for (const segment of segments) {
            // Whether the stretch so far is East Asian; undefined before its first character that is not a space.
            let upright: boolean | undefined;
            let at = cut.length;

            for (const character of segment.text) {
                const kind = /\s/u.test(character) ? undefined : isEastAsian(character);

                if (cut.length === at || kind === undefined || upright === undefined || kind === upright) {
                    cut[at] = { ...segment, text: (cut[at]?.text ?? "") + character };
                } else {
                    at += 1;
                    cut[at] = { ...segment, text: character };
                }

                upright = kind ?? upright;
            }

            // An empty segment keeps its run: it is an empty paragraph's line.
            if (!segment.text) {
                cut.push(segment);
            }
        }

        segments = cut;
    }

    // On a target with a keycap glyph, each keycap is a stretch of its own (RENDERING_TARGETS.keycap).
    const { keycap, advanceGridPt } = RENDERING_TARGETS[target];
    const stretches: (FallbackSegment & { keycap: boolean })[] = [];

    for (const segment of segments) {
        let at = 0;

        if (keycap) {
            for (const match of segment.text.matchAll(KEYCAP)) {
                if (match.index > at) {
                    stretches.push({ ...segment, text: segment.text.slice(at, match.index), keycap: false });
                }

                stretches.push({ ...segment, text: match[0], keycap: true });
                at = match.index + match[0].length;
            }
        }

        // The text after the last keycap, or the whole segment (an empty one too: it keeps an empty run's line).
        if (at < segment.text.length || at === 0) {
            stretches.push({ ...segment, text: segment.text.slice(at), keycap: false });
        }
    }

    const runs: NormalizedTextRun[] = [];

    for (const [index, { text: stretch, fallbackFaces, keycap: isKeycap }] of stretches.entries()) {
        // A stretch of full-width characters a fallback face draws goes on into the next stretch's in another face as
        // one word, so PowerPoint's in-word positions run across the faces (advanceGridWordSpacing): measured against its
        // PDF export of synthetic decks (这 and あ alternating in an Arial run), they follow one run of the rule.
        let after = index === stretches.length - 1 ? kernedText : "";

        if (font?.kind === "advances" && fallsBackFullWidth([...stretch].at(-1) ?? "", font.advances)) {
            let following = "";

            for (const { text: next } of stretches.slice(index + 1)) {
                for (const character of next) {
                    if (!fallsBackFullWidth(character, font.advances) && !BREAK_MARKER.test(character)) {
                        break;
                    }

                    following += character;
                }

                if (following.length < next.length) {
                    break;
                }
            }

            after = following || after;
        }

        const result = normalizeTextRun(stretch, options, target, fontMetrics, cursor, after, fallbackFaces);

        if (result.kind === "invalid") {
            return result;
        }

        const normalized = result.run;
        // Only the first stretch starts after the piece's soft break.
        const first = index ? { softBreakBefore: false } : {};
        // A stretch the run's face lacks is struck in the OS/2 band of the face that draws it (#798, target/powerpoint.ts).
        // shortcut: the face picked again at a line start (lineStartFaces) keeps this stretch's band; measure a struck
        // wrapped line before following it.
        const { decoration: decorationRules } = RENDERING_TARGETS[target];
        const codePoint = stretch.codePointAt(0) ?? 0;
        const underlineShape = normalized.decoration.underlineShape;
        // Not in upright East Asian columns: 12pt to 48pt kana in an Arial `eaVert` box keep the run's band in PowerPoint.
        const clampsUnderline = underlineShape?.band !== undefined && decorationRules.fallbackUnderlineDescentEm !== undefined && options.vert !== "eaVert" && options.vert !== "mongolianVert";
        let drawnFont: GlyphAdvances | undefined;
        let drawnFace: string | undefined;

        if ((normalized.decoration.strikeShape || clampsUnderline) && decorationRules.bands.kind === "font" && font?.kind === "advances" && !font.advances.advances.has(codePoint)) {
            // The chain's first face with the character, as the renderers pick it.
            for (const face of fallbackFaces) {
                const found = fontMetrics.glyphAdvances?.(face, normalized.bold, normalized.italic);

                if (found?.kind === "advances" && found.advances.advances.has(codePoint)) {
                    drawnFont = found.advances;
                    drawnFace = face;
                    break;
                }
            }
        }

        // The underline reaches no lower than the drawing face's single-line descent (#942, target/powerpoint.ts).
        let decoration = normalized.decoration;
        const drawnMetrics = drawnFace === undefined ? undefined : fontMetrics(drawnFace);

        if (clampsUnderline && underlineShape?.band && drawnMetrics?.kind === "metrics" && decorationRules.fallbackUnderlineDescentEm !== undefined) {
            const { winAscent, winDescent } = drawnMetrics.metrics;
            const foot = (decorationRules.fallbackUnderlineDescentEm * winDescent) / (winAscent + winDescent);
            const { band } = underlineShape;

            if (band.thickness - band.position > foot) {
                decoration = { ...decoration, underlineShape: { ...underlineShape, band: { ...band, position: band.thickness - foot } } };
            }
        }

        const { strikeout, unitsPerEm } = (normalized.decoration.strikeShape ? drawnFont : undefined) ?? { strikeout: undefined, unitsPerEm: 1 };
        const run: NormalizedTextRun = strikeout
            ? {
                  ...normalized,
                  decoration: {
                      ...decoration,
                      strikeShape: gridStrike(
                          { position: strikeout.position / unitsPerEm, thickness: strikeout.thickness / unitsPerEm },
                          normalized.decoration.doubleStrike ? decorationRules.doubleStrike : SINGLE_LINE,
                          pixelsToPoints(normalized.fontSize),
                          decorationRules.gridPerInch,
                      ),
                  },
              }
            : { ...normalized, decoration };

        if (!(isKeycap && keycap)) {
            runs.push({ ...run, ...(fallbackFaces.length ? { fallbackFaces } : {}), ...first });
            continue;
        }

        // A keycap is one glyph: no letter-spacing, its advance on the grid, but `charSpacing` stacked by ink (StackedInk).
        // The paragraph's sums start again after it.
        // shortcut: on a line `charSpacing` does not space a keycap, unmeasured; measure it when a deck spaces one.
        Object.assign(cursor, { rounded: 0, laidOut: 0, word: undefined, trim: undefined, gaps: undefined, line: undefined });
        const { wordCharacterSpacing: _words, spaceCharacterSpacing: _spaces, ...glyph } = run;
        const sizePt = pixelsToPoints(run.fontSize);
        const { riseByBase, ...geometry } = keycap;
        const advance = advanceGridPt === undefined ? geometry.advance : (Math.round((geometry.advance * sizePt) / advanceGridPt) * advanceGridPt) / sizePt;
        const rise = riseByBase[stretch.charAt(0)] ?? geometry.base.rise;

        runs.push({ ...glyph, characterSpacing: byInk ? pointsToPixels(pt(options.charSpacing ?? 0)) : px(0), keycap: { ...geometry, advance, base: { ...geometry.base, rise } }, ...first });
    }

    return { kind: "runs", runs };
}

/**
 * Whether `spacing` lays the paragraph out as spaced lines: lineSpacingMultiple 1 is the single line (singleLineEm),
 * which PowerPoint lays out as single spacing, and on a target that reads the fonts (RENDERING_TARGETS.fontLineBaseline)
 * so is a lineSpacing exactly as tall: measured against PowerPoint's PDF export of a synthetic deck, 10pt Arial in 12pt
 * lines puts its baseline 9.72pt down, the font's single-spaced one, where 0.75 of the line is 9 (8pt in 12pt lines:
 * 9). `fontSize` is the paragraph's largest, in px.
 */
function isSpaced(spacing: LineSpacing | undefined, fontSize: number, target: RenderingTarget): spacing is LineSpacing {
    if (spacing === undefined) {
        return false;
    }

    const single = PPTX_DEFAULTS.text.singleLineEm;

    if ("em" in spacing) {
        return spacing.em !== single;
    }

    return !(RENDERING_TARGETS[target].fontLineBaseline && Math.abs(spacing.exact - single * fontSize) < SINGLE_LINE_EPSILON);
}

/** Line heights closer than this, in px, are the same: PptxGenJS writes spacing in 1/100 pt, sizes in 1/100 pt. */
const SINGLE_LINE_EPSILON = 1e-6;

/**
 * A spacing of `points` as `target` reads the `<a:spcPts>` PptxGenJS writes (Math.round(points * 100)): PowerPoint
 * rounds it half-up to whole points (RENDERING_TARGETS.spacingWholePoints), so 0.49 is 0 and 0.5 is 1.
 */
function spacingPoints(points: number, target: RenderingTarget): number {
    if (!RENDERING_TARGETS[target].spacingWholePoints) {
        return points;
    }

    const { spacingPointsPerPoint } = PPTX_DEFAULTS.units;

    // Whole hundredths, as written, so the half-up step is exact integer arithmetic.
    return Math.floor((Math.round(points * spacingPointsPerPoint) + spacingPointsPerPoint / 2) / spacingPointsPerPoint);
}

/** How PptxGenJS 4.0.1 writes a box's runs, beyond the options PdfLapas draws the box with. */
export type RunWriting = {
    /**
     * The box's options as PptxGenJS holds them when it writes them onto the runs (STEP 6), without the face or color
     * PdfLapas fills in to draw them; the drawn options when unset.
     */
    readonly box?: PptxGenJS.TextPropsOptions;
    /** What PptxGenJS wrote onto run options objects in earlier boxes; this box's writes are added to it. */
    readonly shared?: SharedRunOptions;
    /** A table cell's text, which no addTextDefinition cleans. */
    readonly cell?: boolean;
    /**
     * Text filling a master placeholder: its titleStyle's or bodyStyle's space before (`<a:spcBef><a:spcPct>`) as a
     * ratio of the size, which a paragraph PptxGenJS writes no `<a:spcBef>` for (no `paraSpaceBefore` above 0) takes.
     */
    readonly placeholderSpaceBeforeRatio?: number;
    /** Stacked in columns, whether the box stacks by glyph ink (takeInkSlot). */
    readonly byInk?: boolean;
    /**
     * The width of the text box, or of a table cell's columns, px, and a cell's margins (a box's are its options'), where
     * right-aligned and centred lines are aligned (GridCursor.area); unset leaves them as they were.
     */
    readonly area?: { readonly width: number; readonly margin?: NormalizedTextBox["margin"] };
};

/** A run options record of one box: the options it started from and the copy this box's writes go to. */
type RunRecord = {
    readonly start: PptxGenJS.TextPropsOptions;
    readonly state: PptxGenJS.TextPropsOptions;
};

/** Box options PptxGenJS 4.0.1 copies onto runs (STEP 6 C) that no run draws. */
const UNWRITTEN_RUN_OPTIONS: ReadonlySet<string> = new Set([
    // Left out by PptxGenJS.
    "bullet",
    // genXmlTextRunProperties never writes a run's shadow (normalizeText).
    "shadow",
    // Written as a link to `rIdundefined`, a relationship PptxGenJS never creates: the box's link stays the shape's.
    "hyperlink",
]);

/**
 * `target` decides what PptxGenJS's file leaves to the application drawing it (RENDERING_TARGETS); `fontMetrics` looks up
 * the metrics of the faces that place a single-spaced baseline where the target reads them (`fontLineBaseline`) and
 * decide whether it kerns them (`readsKern`), and `themeFontFace` is the theme's minor font (`pres.theme.bodyFontFace`),
 * the font of soft breaks and, unless `markFontFace` names the one PptxGenJS writes on `<a:endParaRPr>` (a table cell's
 * fontFace), of the paragraph mark. `writing` says how PptxGenJS writes the box's runs (RunWriting).
 */
export function normalizeText(
    input: TextInput,
    options: PptxGenJS.TextPropsOptions = {},
    target: RenderingTarget = DEFAULT_RENDERING_TARGET,
    fontMetrics: FontMetricsLookup = builtInFontMetrics,
    themeFontFace: string = PPTX_DEFAULTS.theme.bodyFontFace,
    markFontFace: string = themeFontFace,
    writing: RunWriting = {},
): { kind: "text"; text: NormalizedTextBox } | { kind: "invalid"; error: Error } {
    // Refused even when every run sets its own (each paragraph below checks the align it uses).
    paragraphAlign(options.align);
    // `wordArtVert` text the target stacks in columns (RENDERING_TARGETS.stackedText).
    const { stackedText } = RENDERING_TARGETS[target];
    const stackColumns = stackedText.kind === "columns" && (options.vert === "wordArtVert" || options.vert === "wordArtVertRtl") ? stackedText : undefined;
    const columnsRightToLeft = options.vert === "wordArtVertRtl";
    const byInk = stackColumns?.ink !== undefined && writing.byInk === true;
    // Stacked in columns every character starts a line, so a target that picks the East Asian face again at a line
    // start picks it for each character: measured against PowerPoint's PDF export of synthetic decks (18pt Arial,
    // Calibri and Times New Roman, "这是中文这是中文"), 这 is drawn in Microsoft JhengHei (PMingLiU under Times New Roman)
    // and each 是中文 after it in MS Gothic (Yu Gothic), where on one horizontal line all of them keep 这's face (#756).
    const holdsFallback = !(stackColumns && RENDERING_TARGETS[target].picksFallbackAtLineStart);
    const uprightCuts = (options.vert === "eaVert" || options.vert === "mongolianVert") && RENDERING_TARGETS[target].winVerticalGlyphs;
    const records = new Map<object, RunRecord>();
    // PptxGenJS 4.0.1 genXmlTextBody STEP 4 keeps one mutable options record per run: the run's own options object, or
    // for a run without one, the `{}` addTextDefinition stores on it in a text box and the cell's own options in a table
    // cell. Every piece split from a run shares it, and so do the runs that share it, so a write to one is seen by all of
    // them. `records` holds them by that object; each starts as a copy of what earlier boxes left on it (sharedRunOptions).
    const source = Array.isArray(input) ? input.map(item => ({ text: String(item.text ?? ""), key: item.options ?? item, own: item.options ?? {} })) : [{ text: String(input), key: options, own: options }];
    const pieces: TextPiece[] = [];
    // A run's own `shadow` draws nothing: PptxGenJS 4.0.1 genXmlTextRunProperties writes only `glow` into the run's
    // <a:effectLst> (COMPATIBILITY.text runShadow). The box's shadow (the shape's <a:effectLst>) is cast by everything
    // the box draws, its glyphs too, so each run carries it as its glyph shadow; a table cell writes none.
    const glyphShadow = writing.cell ? undefined : options.shadow;

    for (const item of source) {
        const record = records.get(item.key);
        // A copy, so the mutations below never reach the caller's options.
        const runOptions = record?.state ?? sharedRunOptions(Array.isArray(input) ? writing.shared : undefined, item.key, item.own);

        if (!record) {
            delete runOptions.shadow;

            if (glyphShadow) {
                runOptions.shadow = glyphShadow;
            }

            records.set(item.key, { start: { ...runOptions }, state: runOptions });
        }

        const text = item.text.replace(/\r\n?/g, "\n");
        // STEP 4 C splits a text with a line feed that does not end with one, and sets `breakLine` on the shared record,
        // so every piece ends a paragraph, the last one too. A text ending with a line feed is written whole, its line
        // feeds kept inside `<a:t>` (cut into paragraphs below).
        const itemLines = text.endsWith("\n") ? [text] : text.split("\n");

        if (itemLines.length > 1) {
            runOptions.breakLine = true;
        }

        for (const line of itemLines) {
            pieces.push({ text: line, options: runOptions, ...(line ? {} : { noRun: true }) });
        }
    }

    // STEP 4 A gives the first run the box's bullet.
    const firstRun = pieces[0]?.options;
    const box = writing.box ?? options;

    if (firstRun && !firstRun.bullet && box.bullet) {
        firstRun.bullet = box.bullet;
    }

    // PptxGenJS 4.0.1 genXmlTextBody (STEP 5) groups the runs into `<a:p>`s: when the run or the box has `align`, only a
    // change of the run's align starts a paragraph and `bullet` is not checked (the bullet test is an `else if`).
    // Otherwise a bullet run starts a paragraph and its `breakLine` is cleared on the shared record, so it does not also
    // end one.
    const lines: TextPiece[][] = [];
    let current: TextPiece[] = [];

    for (const [index, piece] of pieces.entries()) {
        const runOptions = piece.options;

        if (current.length > 0) {
            const aligned = Boolean(runOptions.align || options.align);
            const startsGroup = aligned ? runOptions.align !== pieces[index - 1]?.options.align : Boolean(runOptions.bullet);

            if (startsGroup) {
                lines.push(current);
                current = [];

                if (!aligned) {
                    runOptions.breakLine = false;
                }
            }
        }

        current.push(piece);

        if (runOptions.breakLine && index + 1 < pieces.length) {
            lines.push(current);
            current = [];
        }
    }

    if (current.length || lines.length === 0) {
        lines.push(current);
    }

    // PptxGenJS 4.0.1 genXmlTextBody STEP 6 writes the box's options onto each run's options, paragraph by paragraph:
    // each one the run leaves falsy (B for the paragraph options, C for the rest but `bullet`, and `color` on a linked
    // run), so `bold: false` or `paraSpaceAfter: 0` in a box that sets them takes the box's; and E gives an unsized box
    // the size of its first sized run, which the runs after it then take.
    // `Record`: options are written by name, which the declared option type does not index.
    const written: Record<string, unknown> = { ...box };

    for (const line of lines) {
        for (const { options: lineOptions } of line) {
            // `as`: the same record, written by name; its pieces read the writes.
            const run = lineOptions as Record<string, unknown>;

            // `for...in`: the record's own keys (a spread copy has no inherited ones), read live, without an array per run.
            for (const name in written) {
                if (!run[name] && !UNWRITTEN_RUN_OPTIONS.has(name) && !(name === "color" && run.hyperlink)) {
                    run[name] = written[name];
                }
            }

            written.fontSize ||= run.fontSize;
        }
    }

    for (const [key, { start, state }] of records) {
        // A string's options and a cell's option-less runs are the box's own, not a run options object.
        if (writing.shared && Array.isArray(input) && key !== options) {
            recordSharedRun(writing.shared, key, start, state);
        }

        // A table cell gets no addTextDefinition, which turns a text box's `underline: true` into `{ style: "sng" }`:
        // in a cell the boolean writes no `u`. Set after STEP 6, which keeps the cell's underline off the run.
        // `unknown`: PptxGenJS's types declare only the object form; the boolean works at runtime.
        const underline: unknown = state.underline;

        if (writing.cell && underline === true) {
            Object.assign(state, { underline: false });
        }
    }

    const groups: PieceGroup[] = [];
    // The size PptxGenJS 4.0.1 genXmlTextBody writes on each `<a:p>`'s `<a:endParaRPr>`: the box's or cell's `fontSize`,
    // else the first truthy run `fontSize` up to the end of that `<a:p>` (step 6 E sets the shared options' `fontSize`
    // from it), else none. So "A" then an empty run with `fontSize: 20` in an 8pt cell writes `sz="800"` on the empty `<a:p>`.
    let markSize = options.fontSize || undefined;

    for (const line of lines) {
        for (const piece of line) {
            markSize ||= piece.options.fontSize || undefined;
        }

        // An `<a:p>`'s pieces cut at each line feed inside a run's `<a:t>`, which PowerPoint draws as a new paragraph.
        let feedPieces: TextPiece[] = [];
        const feedGroups = [feedPieces];

        for (const piece of line) {
            const texts = piece.text.split("\n");

            for (const [index, text] of texts.entries()) {
                if (index > 0) {
                    feedPieces = [];
                    feedGroups.push(feedPieces);
                }

                feedPieces.push(texts.length === 1 ? piece : { ...piece, text, ...(index === texts.length - 1 ? { tail: true } : {}) });
            }
        }

        for (const [index, feedGroup] of feedGroups.entries()) {
            groups.push({ pieces: feedGroup, paragraph: line[0]?.options, endsParagraph: index === feedGroups.length - 1, markFontSize: markSize });
        }
    }

    const { addsParagraphSpacing, emptyNumberedParagraph, inWordDeviceAdvances } = RENDERING_TARGETS[target];
    // Where right-aligned and centred lines go (GridCursor.area), device px: inside the insets, less what the wrap floor
    // takes off (floorTextWrapWidth).
    // shortcut: horizontal text only; a bullet or indent was not measured.
    let area: Omit<DeviceTextArea, "align"> | undefined;

    if (writing.area !== undefined && inWordDeviceAdvances !== undefined && (options.vert ?? PPTX_DEFAULTS.text.textDirection) === "horz") {
        const devicePerPx = inWordDeviceAdvances.dotsPerInch / CSS_PX_PER_INCH;
        const [, right, , left] = writing.area.margin ?? textMarginPixels(options.margin, options.inset);
        const remainder = (options.wrap ?? PPTX_DEFAULTS.text.wrap) ? wrapWidthRemainder(writing.area.width - left - right, target) : 0;

        area = { left: left * devicePerPx, width: (writing.area.width - left - right - remainder) * devicePerPx, remainder: remainder * devicePerPx, ...((options.wrap ?? PPTX_DEFAULTS.text.wrap) ? {} : { wraps: false as const }) };
    }

    let lists: readonly NumberSequence[] = [];
    const paragraphs: NormalizedTextParagraph[] = [];
    // Stacked in columns with exact spacing: how far each paragraph's columns reach left of their steps (exactOverflow).
    const columnOverflow: number[] = [];

    for (const [index, group] of groups.entries()) {
        // PowerPoint and LibreOffice give the empty text after a run's last line feed no size in a paragraph that holds
        // other text (measured against PowerPoint's PDF export); alone, it is an empty paragraph in the run's font. Without
        // it, the paragraph's properties come from its next run.
        const paragraphPieces = group.pieces.some(piece => !piece.tail) ? group.pieces.filter(piece => !piece.tail) : group.pieces;
        // PptxGenJS writes an <a:pPr> before every run of an <a:p>; PowerPoint reads the first for every paragraph its line
        // feeds make, LibreOffice the one of the run starting each line (RENDERING_TARGETS.lineFeedParagraph).
        const first = inheritedOptions(options, RENDERING_TARGETS[target].lineFeedParagraph === "paragraph" ? group.paragraph : paragraphPieces[0]?.options);
        // PptxGenJS writes lineSpacing as <a:spcPts> (exact points) and else lineSpacingMultiple as <a:spcPct> (of the single
        // line, 1.2x the font size); a 0 writes neither.
        const spacing: LineSpacing | undefined = first.lineSpacing ? { exact: pointsToPixels(pt(spacingPoints(first.lineSpacing, target))) } : first.lineSpacingMultiple ? { em: PPTX_DEFAULTS.text.singleLineEm * first.lineSpacingMultiple } : undefined;
        // An <a:p> PptxGenJS writes without a run holds only its <a:endParaRPr>, and PowerPoint and LibreOffice draw it one
        // line at the size written there, not the size of the empty run it came from: measured against PowerPoint's PDF
        // export of synthetic decks and LibreOffice's, "A\n\nZ" at 12pt in an 8pt text box or table cell puts Z 24pt below
        // A (14.4 + 9.6), in a 20pt one 38.4pt (14.4 + 24). Unset (no `sz`) is the default size.
        const runless = paragraphPieces.every(piece => piece.noRun);
        const pieceOptions = (piece: TextPiece) => inheritedOptions(options, runless ? { ...piece.options, fontSize: group.markFontSize ?? PPTX_DEFAULTS.text.fontSizePt } : piece.options);
        // One advance grid sum for the paragraph's runs, in order (GridCursor).
        const atRunSize = paragraphPieces.some(piece => breaksWithoutSpaces(piece.text));
        // Left-aligned, right-aligned and centred lines left to right start their words on device positions, the last
        // two end at their last glyph's device end (GridCursor.endsByDevice).
        const ownAlign = paragraphAlign(first.align);
        const align = ownAlign.kind === "align" ? ownAlign.align : PPTX_DEFAULTS.text.align;
        const lineEnd = !(first.rtlMode ?? PPTX_DEFAULTS.text.rtlMode) && (align === "left" || align === "right" || align === "center") ? align : undefined;
        const cursor: GridCursor = {
            rounded: 0,
            laidOut: 0,
            ...(atRunSize ? { atRunSize } : {}),
            ...(stackColumns ? { layoutInWord: true } : {}),
            ...(lineEnd !== undefined ? { endsByDevice: true } : {}),
            ...(lineEnd !== undefined && area !== undefined ? { area: { align: lineEnd, ...area } } : {}),
            ...(paragraphPieces.every(piece => /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]*$/u.test(piece.text)) ? {} : { untracked: true }),
        };
        const normalizedRuns: NormalizedTextRun[] = [];
        // The East Asian face the last piece ended in, and that piece's options (FallbackHold); for each run, whether it
        // goes on with the face held at the end of the one before (lineStartFaces).
        const hold: FallbackHold = { face: undefined };
        const chained: boolean[] = [];
        let heldOptions: Readonly<Record<string, unknown>> = {};
        let heldCount = 0;

        for (const [pieceIndex, piece] of paragraphPieces.entries()) {
            const runOptions = pieceOptions(piece);
            // `as`: a fresh options object (inheritedOptions), never written after, compared by name with the held piece's.
            const options = runOptions as Readonly<Record<string, unknown>>;
            const keys = Object.keys(options);

            // PowerPoint carries the held face into a run of identical options only: measured against its PDF export of a
            // synthetic deck, "这"|"是" is all Microsoft JhengHei, where a change of colour or weight, or a line break,
            // starts 是 over in MS Gothic.
            let same = keys.length === heldCount && !runOptions.softBreakBefore;

            for (const key of keys) {
                same &&= heldOptions[key] === options[key];
            }

            if (!same) {
                hold.face = undefined;
            }

            heldOptions = options;
            heldCount = keys.length;
            // The text after this piece that PowerPoint kerns with it, up to `wordAfter`: the next pieces while both are
            // kerned in one face, size, weight and style, before a soft break. Measured against PowerPoint's PDF export of
            // a synthetic deck: a pair split by a change of colour, underline or nothing is kerned, by bold or size it is
            // not (#342).
            let kernedText = "";

            if (kerned(runOptions, target, fontMetrics)) {
                const { fontFace, bold, italic, fontSizePt } = PPTX_DEFAULTS.text;
                const font = (run: PptxGenJS.TextPropsOptions) => [run.fontFace ?? fontFace, run.bold ?? bold, run.italic ?? italic, run.fontSize ?? fontSizePt, run.superscript, run.subscript, run.baseline].join("|");
                let after = "";

                for (const next of paragraphPieces.values().drop(pieceIndex + 1)) {
                    const nextOptions = pieceOptions(next);

                    if (nextOptions.softBreakBefore || font(nextOptions) !== font(runOptions) || !kerned(nextOptions, target, fontMetrics)) {
                        break;
                    }

                    after += next.text;

                    if (next.text.includes(" ") || next.text.includes("\t")) {
                        break;
                    }
                }

                kernedText = wordAfter(after);
            }

            // The runs of the piece: one, or in a language with the target's `hangingMarks`, one per stretch around each
            // mark that hangs (normalize/eastAsianLineBreak.ts).
            // A soft break starts a line, so the sums start again with it, exactly where PowerPoint's line does.
            if (runOptions.softBreakBefore) {
                Object.assign(cursor, { rounded: 0, laidOut: 0, word: undefined, trim: undefined, gaps: undefined, line: undefined });
            }

            const marks = languageHangingMarks(runOptions.lang ?? PPTX_DEFAULTS.theme.language, RENDERING_TARGETS[target].hangingMarks);
            const pieceStart = normalizedRuns.length;
            // The next piece on the line (GridCursor.next): its first word, and whether any of its options differs.
            const nextPiece = paragraphPieces[pieceIndex + 1];

            cursor.next = undefined;
            if (nextPiece !== undefined && !nextPiece.options.softBreakBefore) {
                const nextOptions = pieceOptions(nextPiece) as Readonly<Record<string, unknown>>;
                const nextKeys = Object.keys(nextOptions);
                let restarts = nextKeys.length !== keys.length;

                for (const key of nextKeys) {
                    restarts ||= nextOptions[key] !== options[key];
                }

                cursor.next = { word: wordAfter(nextPiece.text).trimEnd(), restarts };
            }

            if (marks.kind === "none") {
                const runs = fallbackRuns(piece.text, runOptions, target, fontMetrics, cursor, kernedText, hold, byInk, holdsFallback, uprightCuts);

                if (runs.kind === "invalid") {
                    return runs;
                }

                normalizedRuns.push(...runs.runs);
            } else {
                const next = paragraphPieces[pieceIndex + 1];
                const after = next && !next.options.softBreakBefore ? [...next.text][0] : undefined;
                const font = fontMetrics.glyphAdvances?.(runOptions.fontFace ?? PPTX_DEFAULTS.text.fontFace, runOptions.bold ?? PPTX_DEFAULTS.text.bold, runOptions.italic ?? PPTX_DEFAULTS.text.italic) ?? { kind: "unknown" };
                const segments = hangingSegments(piece.text, after, marks.marks);

                for (const [segmentIndex, { text, hangs }] of segments.entries()) {
                    const rest = segments.slice(segmentIndex + 1).map(segment => segment.text);
                    // A word does not go on into a mark that hangs: the mark's advance is cancelled and its U+3000 laid out apart.
                    const kernedWith = segments[segmentIndex + 1]?.hangs ? "" : wordAfter(`${rest.join("")}${kernedText}`);

                    const runs = fallbackRuns(text, runOptions, target, fontMetrics, cursor, kernedWith, hold, byInk, holdsFallback, uprightCuts);

                    if (runs.kind === "invalid") {
                        return runs;
                    }

                    for (const run of runs.runs) {
                        // Only the piece's first stretch starts after its soft break.
                        const segment = segmentIndex ? { ...run, softBreakBefore: false } : run;

                        if (hangs) {
                            normalizedRuns.push(...hangingMarkRuns(segment, font));
                        } else {
                            normalizedRuns.push(segment);
                        }
                    }
                }
            }

            // The piece's runs go on with one held face, its first with the last piece's while their options are identical.
            while (chained.length < normalizedRuns.length) {
                chained.push(chained.length > pieceStart || same);
            }
        }

        const { joinsOpeningBracket, breaksAroundHanPunctuation, hangingMarks } = RENDERING_TARGETS[target];
        let joinedRuns = normalizedRuns;

        if (joinsOpeningBracket) {
            // A WORD_JOINER at each BEFORE_OPENING_BRACKET point, also where a run ends with ")" and the next run on the
            // same line starts with "(". Added after normalizeTextRun, so the advance grid's spacing does not count it, as
            // Chromium gives it no letter-spacing.
            joinedRuns = [];

            for (const [runIndex, run] of normalizedRuns.entries()) {
                const previous = run.softBreakBefore ? "" : (normalizedRuns[runIndex - 1]?.text.at(-1) ?? "");
                const text = `${previous}${run.text}`.replace(BEFORE_OPENING_BRACKET, WORD_JOINER).slice(previous.length);

                joinedRuns.push(text === run.text ? run : { ...run, text });
            }
        }

        if (RENDERING_TARGETS[target].selectsFaceText) {
            // U+FE0F after a character the run's face maps, or after a keycap's base, becomes U+FE0E. One character for
            // another, so the advance grid's spacing, counted per character, stays as it is.
            const presented: NormalizedTextRun[] = [];

            for (const run of joinedRuns) {
                // A keycap run keeps U+FE0F: it is drawn as the keycap glyph.
                if (run.keycap) {
                    presented.push(run);
                    continue;
                }

                const face = fontMetrics.glyphAdvances?.(run.fontFace, run.bold, run.italic) ?? { kind: "unknown" };
                const text = run.text.replace(EMOJI_SELECTOR, (selected, base: string) => {
                    const inFace = face.kind === "advances" ? face.advances.advances.has(base.codePointAt(0) ?? 0) : KEYCAP_BASE.test(base);

                    return inFace ? `${base}${TEXT_PRESENTATION}` : selected;
                });

                presented.push(text === run.text ? run : { ...run, text });
            }

            joinedRuns = presented;
        }

        let runs = joinedRuns;

        if (breaksAroundHanPunctuation) {
            // breakAroundHanPunctuation in each run, also at a mark on a run's edge.
            runs = [];

            for (const [runIndex, run] of joinedRuns.entries()) {
                const previous = run.softBreakBefore ? "" : (joinedRuns[runIndex - 1]?.text.at(-1) ?? "");
                const following = joinedRuns[runIndex + 1];
                const next = following && !following.softBreakBefore ? following.text.charAt(0) : "";
                const text = breakAroundHanPunctuation(run.text, previous, next, languageHangingMarks(run.language, hangingMarks).kind === "marks");

                runs.push(text === run.text ? run : { ...run, text });
            }
        }

        // The mark of a paragraph whose <a:p> ends here, at its last run's size before a super/subscript reduction
        // (RENDERING_TARGETS.fullSizeMark); a line feed ends its line in the run's own font.
        const lastPiece = paragraphPieces.at(-1);
        const markFontSize = group.endsParagraph && lastPiece && RENDERING_TARGETS[target].fullSizeMark ? runFontSize(pieceOptions(lastPiece)) : undefined;
        let lineBox: NormalizedTextParagraph["lineBox"];

        if (stackColumns) {
            // A column is as wide as the cells of the runs it holds reach across it, the largest ascent part plus the
            // largest descent part (stackedCellExtents), times the line spacing multiple, or the exact spacing; upright
            // glyphs are centred across it. Each run states its own cell (`columnCell`) in the face it is drawn in
            // (stackedFace); a renderer adds the largest part above the baseline and the largest below of the cells in each
            // column, a trailing space's too, and the paragraph's last column also holds the mark, in `markFontFace` at the
            // last run's size, as PowerPoint widens it (`markHeight`, #712, #746), in cells centred on the last run's
            // (`centresMark`, #785). Stacked by ink
            // (StackedInk), a keycap's cell is its emoji's (27.9pt at 18pt against Arial's 23.5pt). Measured against
            // PowerPoint's PDF export of synthetic decks (#740): a 12pt run's columns before a 28pt run's are 18.6pt (the
            // keycap's) and 36.5pt (its trailing space is the 28pt run's) wide, not 36.5pt each. The baseline is where
            // the cells' ascent parts end, from the column's over side (its right). Where an emoji's cell and the mark's
            // meet, PowerPoint's last column is 28.2pt: the emoji's part above plus the mark's part below, not the wider
            // cell's 27.9pt (#746). The underline does not hang from it: the renderers draw it from the column's widest
            // underlined character (docs/HTML_PROFILE.md, #769).
            const cellFrom = (extents: { ascent: number; descent: number }) => {
                const cells = extents.ascent + extents.descent;
                const height = spacing === undefined ? cells : "exact" in spacing ? spacing.exact : (cells * spacing.em) / PPTX_DEFAULTS.text.singleLineEm;

                return { height: px(height), baseline: px(cells > 0 ? (height * extents.ascent) / cells : height / 2) };
            };
            const extentsOf = (cellRuns: ReadonlyArray<Pick<NormalizedTextRun, "fontFace" | "fontSize" | "keycap">>) => stackedCellExtents(cellRuns, fontMetrics, { ...stackColumns, ink: byInk ? stackColumns.ink : undefined });
            const stackedRuns = runs.map(run => (run.keycap ? run : { ...run, fontFace: stackedFace(run, fontMetrics) }));
            const celled: NormalizedTextRun[] = [];

            for (const [index, run] of runs.entries()) {
                // `stackedRuns` maps `runs` one to one.
                celled.push({ ...run, columnCell: cellFrom(extentsOf([stackedRuns[index] ?? run])) });
            }

            runs = celled;
            const markSize = markFontSize ?? runs.at(-1)?.fontSize ?? pointsToPixels(pt(PPTX_DEFAULTS.text.fontSizePt));
            // The mark's parts across the column. In cells (`centresMark`, #785) PowerPoint widens the last column to the
            // larger of the last run's cell and the mark's, the mark's centred on the run's, so its baseline moves by half
            // the difference; by ink, or on its own, the mark keeps its face's parts (#746).
            let markExtents = extentsOf([{ fontFace: markFontFace, fontSize: markSize }]);
            const lastRun = stackedRuns.at(-1);

            if (stackColumns.centresMark && !byInk && lastRun) {
                const last = extentsOf([lastRun]);
                const grow = (markExtents.ascent + markExtents.descent - last.ascent - last.descent) / 2;

                markExtents = { ascent: last.ascent + Math.max(0, grow), descent: last.descent + Math.max(0, grow) };
            }

            const markCell = cellFrom(markExtents);
            // The narrowest cell, the line height every column reaches; a paragraph without runs, the mark's.
            let own = celled[0]?.columnCell ?? markCell;

            for (const run of celled) {
                if (run.columnCell && run.columnCell.height < own.height) {
                    own = run.columnCell;
                }
            }

            // A line feed ends its line in the run's own font: only the <a:p>'s last line holds the paragraph mark.
            const mark = group.endsParagraph ? markCell : own;

            lineBox = { ...own, ...(mark.height !== own.height ? { markHeight: mark.height } : {}), ...(mark.baseline !== own.baseline ? { markBaseline: mark.baseline } : {}) };

            if (spacing !== undefined && "exact" in spacing && !byInk) {
                // Exact spacing (RenderingTargetProfile.stackedText.exactOverflow): every column steps the spacing and its
                // glyphs sit at the middle of its natural width (its runs' and, in the paragraph's last column, the mark's
                // largest parts above and below the baseline) from where its step starts, with the underline at its natural
                // place beside them; a column wider than the spacing reaches a quarter of the difference left of its step,
                // except the last of left-to-right columns, and the columns' extent takes the first column's quarter on
                // their left (`columnOverflow`), which moves every left-to-right column right by it.
                // Measured against PowerPoint's PDF export of synthetic decks (18pt Arial, two and three paragraphs,
                // exact spacing 20 and 40pt, both directions, three anchors): the first column's glyphs 11.5pt right of
                // the left inset at 20pt (12.8 at 40pt), the next ones 20pt (40pt) apart, the last left-to-right one
                // 12.9pt into its step; anchored in the middle and at the bottom, the columns' extent 41.4pt at 20pt.
                // A paragraph that wraps (#779): its columns before the last hold no mark, so their natural width is its
                // runs' alone (`wrapShift`): the mark is in the theme's face (Calibri), wider than 18pt Arial (25.6 against
                // 23.4pt), and wrapped 12, 18 and 28pt Arial columns at spacings from 12 to 50pt sit 0.7 to 4.8pt left of
                // the last (1.1pt at 18pt and 40pt: 18.90pt from the box's left, 20.09 before), each within 0.1pt of
                // this, in both directions.
                // shortcut: the columns before the last take all the paragraph's runs, and the extent the first column's
                // reach with the mark, so a paragraph whose runs differ in size, or a wrapped first paragraph anchored in
                // the middle or at the bottom, keeps up to the difference of the two (0.3pt at 18pt and 20pt); split them
                // per column when a deck wraps such paragraphs.
                const exact = spacing.exact;
                const own = extentsOf(stackedRuns);
                const natural = group.endsParagraph ? { ascent: Math.max(own.ascent, markExtents.ascent), descent: Math.max(own.descent, markExtents.descent) } : own;
                // How far a column of natural width `width` reaches left of its step, and its glyphs' middle right of the step's.
                const reach = (width: number) => stackColumns.exactOverflow * Math.max(0, width - exact);
                const middle = (width: number) => (width - exact) / 2 - reach(width);
                const width = natural.ascent + natural.descent;
                // Left to right every column moves right by the first column's reach (`columnOverflow`).
                const lead = columnsRightToLeft ? 0 : index === 0 ? reach(width) : (columnOverflow[0] ?? 0);
                const shift = middle(width) + (!columnsRightToLeft && index === groups.length - 1 ? reach(width) : 0) - lead;
                const wrapShift = middle(own.ascent + own.descent) - lead - shift;
                // Every run's cell is the step, its baseline the natural one from the glyphs' middle.
                const cell = { height: exact, baseline: px(exact / 2 + (natural.ascent - natural.descent) / 2) };
                const exactRuns: NormalizedTextRun[] = [];

                for (const run of runs) {
                    exactRuns.push({ ...run, columnCell: cell });
                }

                runs = exactRuns;
                lineBox = { ...cell, ...(shift ? { columnShift: px(shift) } : {}), ...(wrapShift ? { wrapShift: px(wrapShift) } : {}) };
                columnOverflow.push(reach(width));
            } else {
                columnOverflow.push(0);
            }
        } else {
            lineBox = paragraphLineBox({ runs, spacing }, target, fontMetrics, themeFontFace, markFontFace, markFontSize, (options.vert ?? PPTX_DEFAULTS.text.textDirection) === "horz");
        }

        // A line feed ends its line in the run's own font: only the <a:p>'s last line holds the paragraph mark.
        const { markBaseline: _markBaseline, ...feedLineBox } = lineBox;
        // Where a line start changes the faces the runs draw, after every change to their text (lineStartFaces).
        const startFaces = lineStartFaces(runs, chained, target, fontMetrics);
        const lineExtents = stackColumns || (options.vert ?? PPTX_DEFAULTS.text.textDirection) !== "horz" ? {} : paragraphLineExtents({ runs, spacing }, target, fontMetrics, themeFontFace, markFontFace, markFontSize, group.endsParagraph, startFaces);

        const tabStops: { position: Px; alignment: NormalizedTextParagraph["tabStops"][number]["alignment"] }[] = [];

        for (const stop of first.tabStops ?? []) {
            const alignment = stop.alignment ?? "l";

            // PptxGenJS writes `stop.position || 1` and `stop.alignment || "l"`.
            tabStops.push({
                position: inch2EmuToPixels(stop.position || 1),
                alignment: (Object.hasOwn(TAB_ALIGNMENT_MAP, alignment) ? TAB_ALIGNMENT_MAP[alignment] : undefined) ?? "left",
            });
        }

        tabStops.sort((a, b) => a.position - b.position);
        const level = paragraphLevel(first);
        let bullet: NormalizedTextBullet | undefined;

        const config = typeof first.bullet === "object" ? first.bullet : {};
        // PptxGenJS 4.0.1 (genXmlTextBody) matches `type.toString().toLowerCase() === 'number'` (#501) inside
        // `if (bullet.type)`, so any other truthy type ("bullet", 1) writes no marL, indent or marker at all (#513).
        const kind = config.type?.toString().toLowerCase() === "number" ? "number" : "bullet";
        // Every other paragraph has a marL: its bullet's, or the 0 genXmlParagraphProperties writes without a bullet.
        const writesMargin = !(first.bullet && config.type && kind === "bullet");

        if (first.bullet && writesMargin) {
            // PptxGenJS 4.0.1 reads these with `||`: a falsy indent, numberStartAt, startAt, style or characterCode falls
            // through to the next one or the default (numberStartAt 0 writes startAt="1", #491). It never reads the
            // deprecated marginPt (#498).
            const indentPt = config.indent || PPTX_DEFAULTS.bullet.indentPt;
            const start = config.numberStartAt || config.startAt || PPTX_DEFAULTS.bullet.numberStartAt;
            const numberType = config.style || PPTX_DEFAULTS.bullet.numberType;
            const code = config.characterCode || config.code;

            let marker: string = PPTX_DEFAULTS.bullet.character;

            if (kind === "number") {
                // The marker of the paragraph's number in the list open at its level, in `numberType`'s style.
                const value = start + sequenceIndex(lists, { level, numberType, start });
                let core = String(value);

                if (numberType.startsWith("alphaLc")) {
                    core = generateAlpha(value, false);
                } else if (numberType.startsWith("alphaUc")) {
                    core = generateAlpha(value, true);
                } else if (numberType.startsWith("romanLc")) {
                    core = generateRoman(value, false);
                } else if (numberType.startsWith("romanUc")) {
                    core = generateRoman(value, true);
                }

                if (numberType.endsWith("ParenBoth")) {
                    marker = `(${core})`;
                } else if (numberType.endsWith("ParenR")) {
                    marker = `${core})`;
                } else if (numberType.endsWith("Plain")) {
                    marker = core;
                } else {
                    marker = `${core}.`;
                }
            } else if (code && /^[0-9a-f]{4,6}$/i.test(code)) {
                marker = String.fromCodePoint(parseInt(code, 16));
            }

            bullet = { kind, marker, indent: pointsToPixels(pt(indentPt * (level + 1))), level, start, numberType };
        }

        // Where the text ends below its last line's bottom, in px, when this paragraph is the last: 0 except with explicit
        // spacing on a target that reads the fonts (RENDERING_TARGETS.fontLineBaseline), where PowerPoint ends the line at
        // its baseline plus the room below the baseline of the same line single-spaced, paragraph mark included, not at
        // the spaced line's height, above or below it. Measured against its PDF export of a synthetic deck (Arial, one-line
        // cells in rows sized to their text, margins 0 and 3.6pt, the mark in Arial): 8pt in 12pt lines makes a 10.82pt
        // row (9 + 1.82), 10pt at 1.2x lines a 13.08pt one (10.8 + 2.28), and 10pt in 12pt lines 12pt (9.72 + 2.28). In
        // text boxes, whose mark is in the theme's Calibri (#949), Arial ends 0.25em below its last baseline at 0.8x to 2x
        // and at 0.9 to 1.8 sizes exact, Times New Roman 0.255em and Calibri 0.26em, as anchored middle and bottom show.
        const largestSize = px(Math.max(0, ...runs.map(run => run.fontSize)));
        const lastRun = runs.at(-1);
        let lineEndOffset = px(0);

        if (RENDERING_TARGETS[target].fontLineBaseline && isSpaced(spacing, largestSize, target) && lastRun !== undefined) {
            const marked = [...runs, { fontFace: markFontFace, fontSize: markFontSize ?? lastRun.fontSize }];
            const singleHeight = PPTX_DEFAULTS.text.singleLineEm * Math.max(...marked.map(run => run.fontSize));

            // From the last baseline as its line's top puts it on the grid, as on a one-line paragraph.
            lineEndOffset = px(onBaselineGrid(lineBox.markBaseline ?? lineBox.baseline, target) + singleHeight - fontBaseline(marked, singleHeight, fontMetrics) - lineBox.height);
        }

        // A paragraph PptxGenJS writes without a run gets no marker in PowerPoint or LibreOffice.
        const runlessGroup = group.pieces.every(piece => piece.noRun);
        const empty = runs.every(run => !run.text);
        // Shallower levels' lists stay open; a paragraph ends its own level's and deeper ones, and a numbered one
        // reopens its own (sequenceIndex).
        const shallower = lists.filter(open => open.level < level);

        if (bullet?.kind !== "number") {
            lists = shallower;
        } else {
            const numberIndex = sequenceIndex(lists, bullet);
            const next = emptyNumberedParagraph === "skipped" ? numberIndex + (empty ? 0 : 1) : runlessGroup ? 0 : numberIndex + 1;

            lists = [...shallower, { level, numberType: bullet.numberType, start: bullet.start, next }];
        }

        // genXmlParagraphProps writes `<a:spcBef>` only for a paraSpaceBefore above 0; a placeholder's paragraph without one
        // takes the master's percentage, which LibreOffice's oox import (TextParagraph::insertAt) takes of the paragraph's
        // largest run: in a synthetic deck (Arial, a 12pt run then a 40pt one, and the reverse), both 40pt lines start
        // where a paragraph of 40pt alone does, 8pt below the 12pt line above.
        // PowerPoint takes the percentage of the single line instead and does not round it (percentSpacingEm).
        const ownSpaceBefore = first.paraSpaceBefore ?? 0;
        const spaceBeforePoints =
            writing.placeholderSpaceBeforeRatio !== undefined && !(ownSpaceBefore > 0) ? pixelsToPoints(largestSize) * RENDERING_TARGETS[target].percentSpacingEm * writing.placeholderSpaceBeforeRatio : spacingPoints(ownSpaceBefore, target);
        // PowerPoint and LibreOffice leave out the first paragraph's space before (#231, #495, #975): LibreOffice 26.2's
        // PDF export of synthetic decks puts the first baseline where it is without it in top-, middle- and
        // bottom-anchored text boxes (12 and 30pt), a shape's text, a 1.5x-spaced box and a table cell.
        const firstSpace = index === 0 ? { spaceBefore: px(0) } : {};
        // PowerPoint and LibreOffice leave the last paragraph's space after out of the text height, so it does not
        // lift middle- or bottom-anchored text (or grow a table row); the text ends where its last line does.
        const lastSpace = index === groups.length - 1 ? { spaceAfter: lineEndOffset } : {};

        paragraphs.push({
            runs,
            align,
            ...(align === "justify" && RENDERING_TARGETS[target].justifiesAtSpaces ? { textJustify: "inter-word" as const } : {}),
            // A core flow's split paragraph: the last line of its first part is not the paragraph's, so it is justified.
            ...(align === "justify" && group.endsParagraph && (group.paragraph as Record<symbol, unknown> | undefined)?.[ALIGN_LAST] === true ? { alignLast: "justify" as const } : {}),
            rtl: first.rtlMode ?? PPTX_DEFAULTS.text.rtlMode,
            lineBox: group.endsParagraph ? lineBox : feedLineBox,
            spaceBefore: pointsToPixels(pt(spaceBeforePoints)),
            spaceAfter: pointsToPixels(pt(spacingPoints(first.paraSpaceAfter ?? 0, target))),
            tabStops,
            defaultTabStop: inchesToPixels(inches(PPTX_DEFAULTS.text.defaultTabStopIn)),
            ...(bullet && !runlessGroup ? { bullet } : {}),
            // A paragraph without a marL takes its level's from the master's otherStyle (a table cell's from
            // defaultTextStyle, the same values): measured against PowerPoint's PDF export and LibreOffice's of a
            // synthetic deck (Arial 14pt text box, `bullet: { type: "bullet" }`), the text starts 0.5in in at level 1
            // and 1in at level 2 in both (#531).
            // shortcut: a placeholder's paragraph takes its master bodyStyle's or titleStyle's level instead, which was
            // not measured beyond PowerPoint drawing no bullet there; it keeps no margin until a deck needs it.
            ...(!writesMargin && level > 0 && writing.placeholderSpaceBeforeRatio === undefined ? { marginLeft: inchesToPixels(inches(PPTX_DEFAULTS.text.levelMarginIn * level)) } : {}),
            ...firstSpace,
            ...lastSpace,
            // lineExtents gives them their extents where they move a line.
            ...(startFaces.length ? { lineStartFaces: startFaces } : {}),
            ...lineExtents,
            ...specId(group.paragraph, PARAGRAPH_ID),
        });
    }

    // CSS keeps only the larger of two adjacent margins; a target that adds them gets each space after moved onto
    // the next paragraph's space before, so the gap is their sum in every renderer. The last keeps its line end.
    const lastIndex = paragraphs.length - 1;
    let spaced = addsParagraphSpacing
        ? paragraphs.map((paragraph, index) => ({ ...paragraph, spaceBefore: px(paragraph.spaceBefore + (paragraphs[index - 1]?.spaceAfter ?? 0)), spaceAfter: index === lastIndex ? paragraph.spaceAfter : px(0) }))
        : paragraphs;

    if (stackColumns) {
        // Stacked in columns the spaces lie across them, the first paragraph's space before and the last's space after
        // left out, and a target that puts a space after on the columns' left and a space before on their right
        // (`spaceAfterLeft`) swaps them where the columns run left to right; the columns' extent also takes the first
        // column's reach left of its step (columnOverflow) on its left. Measured against PowerPoint's PDF export of
        // synthetic decks (three 18pt Arial paragraphs, single and 30pt spacing): a space after of 6, 12 and 24pt moves
        // the first column right by it and the second and third by twice it, a space before of 6 and 24pt moves only the
        // third, and in `wordArtVertRtl` a space after of 12pt moves only the second; with two paragraphs anchored in the
        // middle or at the bottom the 12pt space after counts once (#770); a 24pt space before of the last of two
        // paragraphs lies after it left to right and counts in their extent, anchored at the top, in the middle and at
        // the bottom, in both directions, within 0.1pt (#779). The line end of horizontal text does not apply.
        const swaps = stackColumns.spaceAfterLeft && !columnsRightToLeft;
        // The columns' left end: the first paragraph's start left to right, the last one's end right to left.
        const overflow = (columnsRightToLeft ? columnOverflow.at(-1) : columnOverflow[0]) ?? 0;
        const before = (at: number) => paragraphs[at]?.spaceBefore ?? 0;
        const after = (at: number) => (at === lastIndex ? 0 : (paragraphs[at]?.spaceAfter ?? 0));
        const across: NormalizedTextParagraph[] = [];

        for (const [index, paragraph] of paragraphs.entries()) {
            const start = (swaps ? before(index - 1) + after(index) : before(index) + after(index - 1)) + (!columnsRightToLeft && index === 0 ? overflow : 0);
            const end = index !== lastIndex ? 0 : (swaps ? before(index) : 0) + (columnsRightToLeft ? overflow : 0);

            across.push({ ...paragraph, spaceBefore: px(start), spaceAfter: px(end) });
        }

        spaced = across;
    }

    // A box the target stacks by glyph ink (StackedInk, takeInkSlot, #740): each character is a run of its own, its
    // letter-spacing making its advance its face's room above, its ink and the room below, and its baseline shifted down
    // the column to put its ink top the room above below where the advance starts; a space steps the two rooms. A
    // character keeps the variation selector after it. A keycap is two runs, its emoji and its U+20E3 (a keycap without
    // a base), each its ring the emoji's room above below its start. Without every character's ink (a face without glyf
    // outlines, a character it lacks) or with a bullet, the box keeps its cells.
    // shortcut: a run's spacing is its spaces' (`characterSpacing`) for every character, without the advance grid's
    // rounding inside words, under 0.125pt; measure it when a deck needs it.
    const ink = stackColumns?.ink;
    let inked: NormalizedTextParagraph[] | undefined;

    if (stackColumns && ink && byInk) {
        const emojiAbove = (stackColumns.fontHeightScale - 1) * (ink.emoji.winAscent + ink.emoji.winDescent);

        inked = [];

        paragraphs: for (const paragraph of spaced) {
            if (paragraph.bullet) {
                inked = undefined;
                break;
            }

            const runs: NormalizedTextRun[] = [];

            for (const run of paragraph.runs) {
                if (run.keycap) {
                    const { advance } = run.keycap;
                    const above = emojiAbove * run.fontSize;
                    const placed = { baselineOffset: px(run.baselineOffset - above), characterSpacing: px(run.characterSpacing + above + ink.emojiBelow * run.fontSize) };
                    const square = { advance, ring: { left: (advance - ink.mark.size) / 2, descent: 0, size: ink.mark.size, stroke: ink.mark.stroke } };

                    runs.push({ ...run, ...placed, text: run.text.slice(0, -KEYCAP_MARK.length) });
                    runs.push({ ...run, ...placed, text: KEYCAP_MARK, softBreakBefore: false, keycap: square });
                    continue;
                }

                if (!run.text) {
                    runs.push(run);
                    continue;
                }

                const { emojiFace } = RENDERING_TARGETS[target];
                const own = { found: fontMetrics(run.fontFace), glyphs: fontMetrics.glyphAdvances?.(run.fontFace, run.bold, run.italic) };
                const { wordCharacterSpacing: _words, spaceCharacterSpacing: _spaces, ...character } = run;
                let first = true;

                for (const [text] of run.text.matchAll(SELECTED_CHARACTER)) {
                    const codePoint = text.codePointAt(0) ?? 0;
                    // A character the run's face lacks is drawn in the fallback face that has it, with that face's room
                    // below (`faceBelow`), save an emoji the target measured (`emojiInk`): its ink, drawn in the target's
                    // emoji face, listed first so a renderer steps that face's advance and not its own emoji fallback's.
                    const lacked = own.glyphs?.kind === "advances" && !own.glyphs.advances.advances.has(codePoint);
                    const emoji = lacked && emojiFace !== undefined ? ink.emojiInk[text] : undefined;
                    const drawn = !lacked ? run.fontFace : emoji !== undefined && emojiFace !== undefined ? emojiFace : stackedFace({ ...run, text }, fontMetrics);
                    const { found, glyphs } = drawn === run.fontFace ? own : { found: fontMetrics(drawn), glyphs: fontMetrics.glyphAdvances?.(drawn, run.bold, run.italic) };
                    const faceBelow = ink.faceBelow[drawn.toLowerCase()];

                    // Without the drawn face's metrics and outlines (not installed), the character or, in a fallback
                    // face, its room below, the box keeps its cells.
                    if (found.kind !== "metrics" || glyphs?.kind !== "advances" || !glyphs.advances.ink || !glyphs.advances.advances.has(codePoint) || (lacked && emoji === undefined && faceBelow === undefined)) {
                        inked = undefined;
                        break paragraphs;
                    }

                    const { unitsPerEm, winAscent, winDescent, line: faceLine = { ascent: winAscent, descent: winDescent } } = found.metrics;
                    // A renderer lays the upright glyph out with the vertical metrics of the weight it draws (bold Malgun
                    // Gothic's 1024 units each way, its regular's 1088), in that font's units.
                    const line = glyphs.advances.vertical ? { ascent: (glyphs.advances.vertical.ascent * unitsPerEm) / glyphs.advances.unitsPerEm, descent: (glyphs.advances.vertical.descent * unitsPerEm) / glyphs.advances.unitsPerEm } : faceLine;
                    const em = run.fontSize / unitsPerEm;
                    const glyphEm = run.fontSize / glyphs.advances.unitsPerEm;
                    // A character the face maps without ink (a space) has none: [0, 0].
                    const [yMin, yMax] = glyphs.advances.ink.get(codePoint) ?? [0, 0];
                    const drawnInk = (yMax - yMin) * glyphEm;
                    // The room above is the face's cell less its win height (`faceCellEm`, Yu Gothic's 1.758em).
                    const faceCell = Object.hasOwn(stackColumns.faceCellEm, drawn.toLowerCase()) ? stackColumns.faceCellEm[drawn.toLowerCase()] : undefined;
                    const above = emoji !== undefined ? emojiAbove * run.fontSize : faceCell === undefined ? (stackColumns.fontHeightScale - 1) * (winAscent + winDescent) * em : faceCell * run.fontSize - (winAscent + winDescent) * em;
                    const height = emoji === undefined ? drawnInk : emoji * run.fontSize;
                    const below = (emoji === undefined ? (faceBelow ? faceBelow[run.bold ? "bold" : "regular"] : ink.textBelow) : ink.emojiBelow) * run.fontSize;

                    // The drawn glyph's ink centred on the step's: its top the room above below the advance's start.
                    runs.push({
                        ...character,
                        ...(drawn === run.fontFace ? {} : { fallbackFaces: [drawn, ...(run.fallbackFaces ?? []).filter(face => face !== drawn)] }),
                        text,
                        softBreakBefore: run.softBreakBefore && first,
                        baselineOffset: px(run.baselineOffset - (above + (height - drawnInk) / 2 + yMax * glyphEm - line.ascent * em)),
                        characterSpacing: px(run.characterSpacing + above + height + below - (line.ascent + line.descent) * em),
                    });
                    first = false;
                }
            }

            inked.push({ ...paragraph, runs });
        }
    }

    // Stacked in columns, a character steps its cell down its column (`fontHeightScale` times its face's winAscent +
    // winDescent at its size), its baseline the winDescent above the cell's foot; a renderer advances an upright glyph by
    // the face's line ascent plus descent (FontWinMetrics.line) with its baseline the line ascent below the advance's
    // start. The cell less that advance is added to its letter-spacing, which follows the glyph, and the first run's room
    // between where the two put the baseline to the top inset (RENDERING_TARGETS.stackedText); a run of another face or
    // size moves its glyphs down by its own room past that one. The bottom inset gives it back, so the column keeps its
    // room. The face is the one the run is drawn in (stackedFace): an East Asian character an Arial run lacks steps MS
    // Gothic's cell. Measured against PowerPoint's PDF export of synthetic decks (#712): a 28pt run after a 12pt one
    // puts its first baseline 55.7pt down the column (52.8pt with the first run's room), and 12 Japanese characters in an
    // 18pt Arial run step MS Gothic's 21.0pt cell (end 277.3pt, 281.3pt in Arial's).
    // shortcut: a face without known metrics keeps its own advance and the first run's room; measure it when a deck needs it.
    const stacked: NormalizedTextParagraph[] = [];
    let roomAbove: number | undefined;

    for (const paragraph of inked ?? spaced) {
        if (!stackColumns || inked) {
            stacked.push(paragraph);
            continue;
        }

        const runs: NormalizedTextRun[] = [];
        let bullet = paragraph.bullet;

        for (const run of paragraph.runs) {
            const face = stackedFace(run, fontMetrics);
            const found = fontMetrics(face);
            let extra = 0;
            let room: number | undefined;
            let cell = 0;

            if (found.kind === "metrics") {
                const { unitsPerEm, winAscent, winDescent, line: faceLine = { ascent: winAscent, descent: winDescent } } = found.metrics;
                // A renderer advances the upright glyph by the vertical metrics of the weight it draws (bold Malgun Gothic's
                // 1024 units each way, its regular's 1088), where PowerPoint steps the bold cell as the regular one (#754).
                const glyphs = fontMetrics.glyphAdvances?.(face, run.bold, run.italic);
                const drawn = glyphs?.kind === "advances" ? glyphs.advances : undefined;
                const line = drawn?.vertical ? { ascent: (drawn.vertical.ascent * unitsPerEm) / drawn.unitsPerEm, descent: (drawn.vertical.descent * unitsPerEm) / drawn.unitsPerEm } : faceLine;
                const faceCell = Object.hasOwn(stackColumns.faceCellEm, face.toLowerCase()) ? stackColumns.faceCellEm[face.toLowerCase()] : undefined;

                cell = faceCell === undefined ? (stackColumns.fontHeightScale * (winAscent + winDescent) * run.fontSize) / unitsPerEm : faceCell * run.fontSize;
                extra = cell - ((line.ascent + line.descent) * run.fontSize) / unitsPerEm;
                room = cell - ((winDescent + line.ascent) * run.fontSize) / unitsPerEm;
            }

            // The marker, in the first run's face and size, steps the same cells from marL + indent along the first column;
            // the text follows at marL, or right after the marker's last cell where that reaches further. Measured against
            // PowerPoint's PDF export of a synthetic deck (18pt Arial, 23.5pt cells, 27pt hanging indent): "•" and a
            // level 1 "–" one cell from 0 and 27pt, their text at 27 and 54pt; "1." two cells, its text right after them
            // at 46.9pt, with no gap or tab stop (#715).
            // shortcut: a face without known metrics keeps the hanging indent, and a run's own character spacing does not
            // reach the marker; measure them when a deck needs it.
            if (bullet && runs.length === 0) {
                const hanging = bullet.indent / (bullet.level + 1);

                bullet = { ...bullet, column: { letterSpacing: px(extra), textStart: px(Math.max(hanging, [...bullet.marker].length * cell)) } };
            }

            const words: (Px | NormalizedWordPiece[])[] = [];

            for (const word of run.wordCharacterSpacing ?? []) {
                if (typeof word === "number") {
                    words.push(px(word + extra));
                } else {
                    const pieces: NormalizedWordPiece[] = [];

                    for (const piece of word) {
                        pieces.push({ ...piece, spacing: px(piece.spacing + extra) });
                    }

                    words.push(pieces);
                }
            }

            roomAbove ??= room ?? 0;
            // The run's own room past the box's first run's, which the top padding holds: its glyphs move down the column by
            // it, so each one's baseline is its cell less winDescent below the cell's top, as PowerPoint puts it (#712).
            const shift = room === undefined ? 0 : room - roomAbove;

            runs.push({
                ...run,
                ...(shift ? { baselineOffset: px(run.baselineOffset - shift) } : {}),
                characterSpacing: px(run.characterSpacing + extra),
                ...(run.wordCharacterSpacing ? { wordCharacterSpacing: words } : {}),
                ...(run.spaceCharacterSpacing ? { spaceCharacterSpacing: run.spaceCharacterSpacing.map(spacing => px(spacing + extra)) } : {}),
            });
        }

        // The room the top padding holds above the first glyph: where each cell starts above its character's advance,
        // which a column's underline starts at (#713).
        stacked.push({ ...paragraph, runs, ...(bullet ? { bullet } : {}), ...(roomAbove ? { lineBox: { ...paragraph.lineBox, cellRoom: px(roomAbove) } } : {}) });
    }

    const vert = options.vert ?? PPTX_DEFAULTS.text.textDirection;
    let direction: NormalizedTextBox["direction"] = "horizontal";

    if (vert === "vert") {
        direction = "vertical";
    } else if (vert === "vert270") {
        direction = "vertical270";
    } else if (vert === "eaVert") {
        direction = "eastAsianVertical";
    } else if (vert === "mongolianVert") {
        direction = "mongolianVertical";
    } else if (stackColumns) {
        direction = vert === "wordArtVertRtl" ? "stackedColumnsRightToLeft" : "stackedColumns";
    } else if (vert?.includes("wordArtVert")) {
        direction = "stacked";
    }

    let fit: NormalizedTextBox["fit"];

    if (options.fit) {
        fit = options.fit;
    } else if (options.shrinkText) {
        fit = "shrink";
    } else if (options.autoFit) {
        fit = "resize";
    } else {
        fit = PPTX_DEFAULTS.text.fit;
    }

    // PptxGenJS writes resize as <a:spAutoFit/> with the box's own size, and PowerPoint and LibreOffice grow the shape
    // to its text only when the text is edited: both draw it at its stored size, as without fit (#971).
    if (fit === "resize") {
        fit = "none";
    }

    // A target that draws the bare <a:normAutofit/> at full size (RENDERING_TARGETS.shrinksText, #963).
    if (fit === "shrink" && !RENDERING_TARGETS[target].shrinksText) {
        fit = "none";
    }

    // A target that lays stacked columns out in the stored box whatever its autofit (RENDERING_TARGETS.stackedText, #715).
    if (stackColumns && !stackColumns.autofits) {
        fit = "none";
    }

    const valign = verticalAlign(options.valign, writing.cell ? "tableCell" : "textBox");
    const margin = textMarginPixels(options.margin, options.inset);
    const [top, right, bottom, left] = margin;
    // Turned default insets (RENDERING_TARGETS.turnsDefaultInsets): the text's top inset lies at the box's right in a
    // `vert` box, turned a quarter clockwise, and at its left in a `vert270` box (#690).
    // shortcut: text boxes in `vert` and `vert270` only; stacked text and table cells were not measured.
    const turnsInsets = options.margin == null && options.inset == null && !writing.cell && RENDERING_TARGETS[target].turnsDefaultInsets;
    let turned: NormalizedTextBox["margin"] = margin;

    if (turnsInsets && direction === "vertical") {
        turned = [left, top, right, bottom];
    } else if (turnsInsets && direction === "vertical270") {
        turned = [right, bottom, left, top];
    } else if (roomAbove !== undefined) {
        // A bottom inset smaller than the room goes below 0: the columns run that far past the box's padding edge, so the
        // last cell still fits where PowerPoint fits it (28pt Japanese in Times New Roman: 10 of Yu Gothic's 49.2pt cells
        // in a 7in box, its 4.7pt room past the 3.6pt bottom inset, #765).
        turned = [px(top + roomAbove), right, px(bottom - roomAbove), left];
    }

    // An `eaVert` or `mongolianVert` box with East Asian text on a target that places its glyphs by their faces' win
    // metrics (RENDERING_TARGETS.winVerticalGlyphs, #714): each run's shift from the HTML profile's central placement,
    // where Chromium puts the run's baseline (ascent - descent) / 2 of its face's line pair left of the line's middle,
    // an upright glyph centred across that baseline plus its own face's (ascent - descent) / 2, and the upright glyph's
    // baseline its face's line ascent below its pen (the vhea ascender, where the face has one).
    // An upright run in its own face centres its decorations from the face's hhea pair (FontWinMetrics.horizontalLine),
    // its glyphs from its win pair: the two are one in Microsoft JhengHei, MS Gothic, Microsoft YaHei, Malgun Gothic and
    // SimSun; in Yu Gothic, 0.0125em apart, they put its `eaVert` underline where PowerPoint's is (#942): measured
    // against its PDF export of a synthetic deck (10 to 60pt), all 26 lone Yu Gothic underlines within 0.12pt, from 3.
    // shortcut: Chromium puts an upright glyph's baseline its vmtx top side bearing plus yMax below its pen, 0.5pt short
    // of its vhea ascender in 28pt Microsoft JhengHei; a run moved by a super- or subscript keeps its central placement.
    let shifted = stacked;
    // A highlight drawn as a band (RENDERING_TARGETS.highlightBand, #819), on the lines whose band is measured.
    const highlightBands = RENDERING_TARGETS[target].highlightBand;
    const highlightBand = highlightBands === undefined ? undefined : direction === "horizontal" ? highlightBands.horizontal : direction === "eastAsianVertical" || direction === "mongolianVertical" ? highlightBands.eastAsianVertical : undefined;

    const eastAsianText = stacked.some(paragraph => paragraph.runs.some(run => isEastAsian(run.text)));
    const spacedLine = RENDERING_TARGETS[target].spacedVerticalLine;

    // A box of Latin alone, whose glyphs lie sideways on the line box's baseline, moves them too (#867).
    if ((direction === "eastAsianVertical" || direction === "mongolianVertical") && RENDERING_TARGETS[target].winVerticalGlyphs && (eastAsianText || spacedLine)) {
        shifted = [];
        // How far a `mongolianVert` box's spaced lines before this one have moved it back toward the box's start.
        let carried = 0;

        for (const paragraph of stacked) {
            // How far a spaced line's glyphs lie toward its under side from its middle (RENDERING_TARGETS.spacedVerticalLine,
            // #822): where the single line's box lies across the line, as a share of the room the spacing adds past the
            // over edge, or against the under edge.
            // shortcut: a raised or lowered run and a keycap keep the line's middle; measure them when a deck spaces one.
            let under = 0;

            if (spacedLine) {
                const fontSize = Math.max(...paragraph.runs.map(run => run.fontSize));
                const single = PPTX_DEFAULTS.text.singleLineEm * fontSize;
                const height = paragraph.lineBox.height;
                // 1e-6: a 200% line is 2.4em up to float rounding.
                const over = height > single && height <= spacedLine.underUpToEm * fontSize + 1e-6 ? height - single : spacedLine.share * (height - single);

                under = over + single / 2 - height / 2;

                if (direction === "mongolianVertical") {
                    under += carried;
                    carried += height - single - over;
                }
            }

            // A line of Latin alone (#867), single-spaced too, puts its baseline where a line with East Asian text puts its
            // Latin runs' (RENDERING_TARGETS.spacedVerticalLine).
            if (!eastAsianText) {
                const runs: NormalizedTextRun[] = [];

                for (const run of paragraph.runs) {
                    const own = fontMetrics(run.fontFace);

                    if (own.kind === "unknown" || run.baselineOffset || run.keycap) {
                        runs.push(run);
                        continue;
                    }

                    const half = ((own.metrics.winAscent - own.metrics.winDescent) / 2 / own.metrics.unitsPerEm) * run.fontSize;

                    runs.push({ ...run, verticalShift: { x: px(paragraph.lineBox.baseline - paragraph.lineBox.height / 2 - half - under), y: px(0) } });
                }

                shifted.push({ ...paragraph, runs });
                continue;
            }

            // Each run's own face and the face that draws it, with the drawing face's half win pair in px: where its
            // baseline lies before the line's middle. Undefined for a run that keeps its central placement.
            const placed: ({ upright: boolean; face: string; own: FontWinMetrics; drawn: FontWinMetrics; half: Px } | undefined)[] = [];

            for (const run of paragraph.runs) {
                const upright = isEastAsian(run.text);
                const face = upright ? stackedFace(run, fontMetrics) : run.fontFace;
                const own = fontMetrics(run.fontFace);
                const drawn = upright ? fontMetrics(face) : own;

                if (own.kind === "unknown" || drawn.kind === "unknown" || run.baselineOffset || run.keycap) {
                    placed.push(undefined);
                    continue;
                }

                const half = px(((drawn.metrics.winAscent - drawn.metrics.winDescent) / 2 / drawn.metrics.unitsPerEm) * run.fontSize);

                placed.push({ upright, face, own: own.metrics, drawn: drawn.metrics, half });
            }

            const runs: NormalizedTextRun[] = [];

            for (const [index, run] of paragraph.runs.entries()) {
                const place = placed[index];

                if (!place) {
                    runs.push(under && !run.baselineOffset && !run.keycap ? { ...run, verticalShift: { x: px(-under), y: px(0) } } : run);
                    continue;
                }

                const { upright, face, own, drawn, half } = place;
                // A turned run in a face with vertical metrics is centred from its hhea pair, not its vhea one: measured
                // against PowerPoint's PDF export of a synthetic deck (12 to 60pt "Lo" after East Asian text in a run of
                // Yu Gothic or Malgun Gothic), its glyphs within 0.2pt across the line, where the vhea pair put them
                // 0.05em (Yu Gothic) and 0.42em (Malgun Gothic) off (#942).
                const ownLine = (upright ? undefined : own.horizontalLine) ?? own.line ?? { ascent: own.winAscent, descent: own.winDescent };
                const central = ((ownLine.ascent - ownLine.descent) / 2 / own.unitsPerEm) * run.fontSize;
                // Where the renderers' central placement puts the line's middle from the run's baseline: its face's
                // (ascent - descent) / 2 by its hhea pair, not the vhea one `line` holds for an East Asian face drawing its own
                // upright glyphs, here its win pair as above (#942: Malgun Gothic's vhea pair, centred on its baseline, put
                // them 0.43em off).
                const middle = upright && face === run.fontFace ? ((own.winAscent - own.winDescent) / 2 / own.unitsPerEm) * run.fontSize : central;
                const { unitsPerEm, winAscent, line } = drawn;
                const x = (upright ? run.fontSize / 2 - (winAscent / unitsPerEm) * run.fontSize + middle : central - half) - under;
                const y = upright ? ((winAscent - (line?.ascent ?? winAscent)) / unitsPerEm) * run.fontSize : 0;
                // Where the central placement centres an upright glyph from the run face's line pair (#797), which an
                // italic run's lean is pivoted from.
                const drawnLine = line ?? { ascent: winAscent, descent: drawn.winDescent };
                const pivot = upright && run.syntheticItalic !== undefined ? { italicPivot: px(((drawnLine.ascent - drawnLine.descent) / 2 / unitsPerEm) * run.fontSize - central) } : {};
                const { underline, strike, strikeShape } = run.decoration;
                const highlighted = run.highlight !== undefined && highlightBand !== undefined;

                if (!underline && !strike && !highlighted) {
                    runs.push({ ...run, verticalShift: { x: px(x), y: px(y), ...pivot } });
                    continue;
                }

                // Decorations (#714): about the drawing face's win baseline, not moved along the line, a strike in the
                // drawing face's OS/2 band; the renderers move a line's underlines to the lowest of its underlined runs'
                // baselines, which lines share being known only after layout (#797).
                const advances = upright ? fontMetrics.glyphAdvances?.(face, run.bold, run.italic) : undefined;
                const drawnFace = advances?.kind === "advances" ? advances.advances : undefined;
                const drawnBand = drawnFace?.strikeout
                    ? gridStrike({ position: drawnFace.strikeout.position / drawnFace.unitsPerEm, thickness: drawnFace.strikeout.thickness / drawnFace.unitsPerEm }, [], pixelsToPoints(run.fontSize), RENDERING_TARGETS[target].decoration.gridPerInch).band
                    : undefined;
                const band = drawnBand ?? strikeShape?.band;
                const decoration = strikeShape && band ? { ...run.decoration, strikeShape: { ...strikeShape, band } } : run.decoration;

                const centre = upright && face === run.fontFace && own.horizontalLine ? ((own.horizontalLine.ascent - own.horizontalLine.descent) / 2 / own.unitsPerEm) * run.fontSize : middle;

                runs.push({ ...run, decoration, ...(highlighted ? { highlightBand } : {}), verticalShift: { x: px(x), y: px(y), decorationX: px(centre - half - under), ...pivot } });
            }

            // A face a line start picks again places its upright glyphs by its own win metrics, not by those of the face
            // its run draws (#825): measured against PowerPoint's PDF export of synthetic decks (Arial over Han at 12, 24
            // and 44pt), a wrapped line's first 是 in MS Gothic, in a run whose Han is Microsoft JhengHei, lies centred
            // on the line, its baseline winAscent below its pen (24pt: 55.20pt from the box's right, 20.62 down).
            // shortcut: a stretch's shift is that of the run its first character is in, and its decorations and italic
            // pivot stay the run's; measure a stretch across runs of other sizes, or a decorated one, when a deck has one.
            let lineStartFaces = paragraph.lineStartFaces;

            if (lineStartFaces) {
                // The run each code point of the paragraph's text is in, a keycap run's counting none.
                const owners: number[] = [];

                for (const [index, run] of paragraph.runs.entries()) {
                    if (run.keycap) {
                        continue;
                    }

                    owners.push(...Array.from(run.text, () => index));
                }

                const entries: NormalizedLineStartFaces[] = [];

                for (const entry of lineStartFaces) {
                    const faces: NormalizedLineStartFaces["faces"][number][] = [];
                    let at = entry.start;

                    for (const startFace of entry.faces) {
                        const index = owners[at] ?? -1;
                        const run = paragraph.runs[index];
                        const place = placed[index];
                        const metrics = fontMetrics(startFace.face);

                        at += startFace.length;

                        if (!run || !place?.upright || place.face === startFace.face || metrics.kind === "unknown") {
                            faces.push(startFace);
                            continue;
                        }

                        const { drawn } = place;
                        const own = metrics.metrics;
                        const x = (drawn.winAscent / drawn.unitsPerEm - own.winAscent / own.unitsPerEm) * run.fontSize;
                        const y = ((own.winAscent - (own.line?.ascent ?? own.winAscent)) / own.unitsPerEm - (drawn.winAscent - (drawn.line?.ascent ?? drawn.winAscent)) / drawn.unitsPerEm) * run.fontSize;

                        faces.push(x || y ? { ...startFace, shift: { x: px(x), y: px(y) } } : startFace);
                    }

                    entries.push({ ...entry, faces });
                }

                lineStartFaces = entries;
            }

            shifted.push({ ...paragraph, runs, ...(lineStartFaces ? { lineStartFaces } : {}) });
        }
    }

    // Every other highlighted run's band lies about its own baseline.
    let banded = shifted;

    if (highlightBands && highlightBand) {
        banded = [];

        for (const paragraph of shifted) {
            // A horizontal line's highlights share one band (#819): the one reaching furthest above and below the line's
            // baseline among its highlighted runs', each from the run's size and, over East Asian text, from the ascent
            // of the face that draws it, so a raised or lowered run's band lies about the line's baseline too.
            // shortcut: the paragraph's band, not each line's, and a line whose last run is smaller than an earlier one
            // gets a thinner band in PowerPoint (target/powerpoint.ts); take it per line in the renderers when a deck
            // wraps such a paragraph or needs that case.
            let above = 0;
            let below = 0;

            if (direction === "horizontal") {
                for (const run of paragraph.runs) {
                    if (run.highlight === undefined) {
                        continue;
                    }

                    let position = highlightBand.position;

                    for (const character of run.text) {
                        if (isEastAsian(character)) {
                            const found = fontMetrics(stackedFace({ ...run, text: character }, fontMetrics));

                            if (found.kind === "metrics") {
                                position = Math.max(position, found.metrics.winAscent / found.metrics.unitsPerEm + highlightBands.eastAsianOverAscent);
                            }

                            break;
                        }
                    }

                    above = Math.max(above, position * run.fontSize);
                    below = Math.max(below, (highlightBand.thickness - highlightBand.position) * run.fontSize);
                }
            }

            const runs: NormalizedTextRun[] = [];

            for (const run of paragraph.runs) {
                const own = direction === "horizontal" ? { position: (above - run.baselineOffset) / run.fontSize, thickness: (above + below) / run.fontSize } : highlightBand;

                runs.push(run.highlight !== undefined && !run.highlightBand ? { ...run, highlightBand: own } : run);
            }

            banded.push({ ...paragraph, runs });
        }
    }

    return {
        kind: "text",
        text: {
            paragraphs: banded,
            margin: turned,
            // Unset: a text box's <a:bodyPr> gets anchor="ctr" from PptxGenJS 4.0.1; a cell's <a:tcPr> gets no anchor, which
            // OOXML reads as top. Only a cell `valign` of 0 reaches here unset (inheritedCellOptions fills the other falsy ones).
            verticalAlign: valign.kind === "align" ? valign.align : writing.cell ? PPTX_DEFAULTS.table.valign : PPTX_DEFAULTS.text.valign,
            wrap: options.wrap ?? PPTX_DEFAULTS.text.wrap,
            fit,
            direction,
            rtl: options.rtlMode ?? PPTX_DEFAULTS.text.rtlMode,
        },
    };
}

/** A paragraph's explicit line spacing: `exact` px (lineSpacing), or `em`, a multiple of its largest font size (lineSpacingMultiple). */
export type LineSpacing = { readonly exact: Px } | { readonly em: number };

/** The runs that set a paragraph's line box, and its explicit spacing, if any. */
type LineBoxInput = Pick<NormalizedTextParagraph, "runs"> & { readonly spacing?: LineSpacing };

/**
 * LibreOffice's font-independent line box for a paragraph (PPTX_DEFAULTS.text.singleLineEm), in px:
 * `height` is each line's height and `baseline` its baseline's distance below the line top, both set
 * by the paragraph's largest run. Chromium's own line box depends on each font's ascent and descent.
 * `target` may place the baseline differently: with explicit spacing (RENDERING_TARGETS.spacedLineBaseline), and with
 * single spacing from the runs' fonts (RENDERING_TARGETS.fontLineBaseline), where the paragraph mark and soft breaks,
 * set in `markFontFace` and `themeFontFace`, may move the last line and the lines ending in a break (`markBaseline`,
 * `breakBaseline`). `markFontSize` is the mark's size when it is not the last run's (RENDERING_TARGETS.fullSizeMark):
 * it counts in the line's height as well. A raised or lowered run grows the line where it sticks out of it
 * (RENDERING_TARGETS.escapementGrowsLine). Each baseline then goes on the target's grid
 * (RENDERING_TARGETS.baselineGridPerInch): with `lineGrid` (horizontal text) the box keeps the baselines unrounded and
 * names the grid (`baselineGrid`), on which the renderers put each line's baseline from the text block's top, as
 * PowerPoint rounds each line on its own (#826); otherwise each baseline is rounded below its line's top.
 */
export function paragraphLineBox(
    paragraph: LineBoxInput,
    target: RenderingTarget = DEFAULT_RENDERING_TARGET,
    fontMetrics: FontMetricsLookup = builtInFontMetrics,
    themeFontFace: string = PPTX_DEFAULTS.theme.bodyFontFace,
    markFontFace: string = themeFontFace,
    markFontSize?: Px,
    lineGrid = false,
): NormalizedTextParagraph["lineBox"] {
    // The line box before the baseline grid.
    // shortcut: one line box per paragraph, so a full-size mark sets the height of every line, not only the last; split
    // it per line when the model gets a line box per line.
    const fontSize = Math.max(...paragraph.runs.map(run => run.fontSize), markFontSize ?? 0) || pointsToPixels(pt(PPTX_DEFAULTS.text.fontSizePt));
    const { spacing } = paragraph;
    const single = lineBoxOf(fontSize, spacing === undefined ? undefined : "exact" in spacing ? spacing.exact : spacing.em * fontSize);
    const { spacedLineBaseline, fontLineBaseline } = RENDERING_TARGETS[target];
    const { runs } = paragraph;
    const last = runs.at(-1);
    const singleHeight = PPTX_DEFAULTS.text.singleLineEm * fontSize;
    const spaced = isSpaced(spacing, fontSize, target);
    // Lines spaced closer than the single line, where the target reads the fonts: each keeps its fonts' single-spaced
    // descent below the baseline, but the baseline stays at least this share of the line down (target/powerpoint.ts).
    const closerShare = spaced && fontLineBaseline && single.height < singleHeight ? spacedLineBaseline : undefined;
    let box: NormalizedTextParagraph["lineBox"];

    if (spaced && closerShare === undefined) {
        box = spacedLineBaseline !== undefined ? { ...single, baseline: px(spacedLineBaseline * single.height) } : single;
    } else if (!fontLineBaseline || !last) {
        box = single;
    } else {
        const place = (lineRuns: ReadonlyArray<Pick<NormalizedTextRun, "fontFace" | "fontSize">>): Px => placeBaseline(singleLineExtents(lineRuns, fontMetrics), single.height, singleHeight, closerShare);

        // PowerPoint counts the paragraph mark on the last line and a soft break on the line it ends, at the size of the
        // last run and of the run before the break; in a paragraph with a run it ignores the size PptxGenJS writes on
        // <a:endParaRPr> (a run-less one takes it, normalizeText) but reads its typeface,
        // written only in table cells (markFontFace), else takes the theme font.
        // shortcut: one line box per paragraph, so every line holds all the paragraph's runs and every break the largest
        // size before one; horizontal text gives each line its own faces' baseline (paragraphLineExtents), and the rest
        // splits it per line when the model gets a line box per line.
        // An East Asian run the face lacks counts in the face that draws it, as a run naming that face does (#942).
        const drawn = runs.map(run => (isEastAsian(NOT_SPACE.exec(run.text)?.[0] ?? "") ? { ...run, fontFace: stackedFace(run, fontMetrics) } : run));
        const baseline = place(drawn);
        const markBaseline = place([...drawn, { fontFace: markFontFace, fontSize: markFontSize ?? last.fontSize }]);
        const breakSize = px(Math.max(0, ...runs.map((run, index) => (index > 0 && run.softBreakBefore ? (runs[index - 1]?.fontSize ?? 0) : 0))));
        const breakBaseline = breakSize ? place([...drawn, { fontFace: themeFontFace, fontSize: breakSize }]) : baseline;

        box = { ...single, baseline, ...(markBaseline !== baseline ? { markBaseline } : {}), ...(breakBaseline !== baseline ? { breakBaseline } : {}) };
    }

    // An exact line height (`<a:spcPts>`) is fixed whatever the line holds.
    const exact = paragraph.spacing !== undefined && "exact" in paragraph.spacing;

    // How a shrink level moves a spaced line (RENDERING_TARGETS.shrinksText, editeng ImpEditEngine::CreateLines): an
    // exact line keeps its height, and an exact or proportionally wider line is cut above the text; a closer one keeps
    // its baseline at most `closerBaselineShare` of the line down.
    if (spaced && RENDERING_TARGETS[target].shrinksText) {
        const shrink: NonNullable<NormalizedTextParagraph["lineBox"]["shrink"]> = exact ? { kind: "fixed" } : single.height > singleHeight ? { kind: "bottom" } : { kind: "top", share: PPTX_DEFAULTS.text.shrink.closerBaselineShare };

        box = { ...box, shrink };
    }

    if (RENDERING_TARGETS[target].escapementGrowsLine && !exact) {
        // The box grown by what the paragraph's raised or lowered runs stick out of it: each reaches the font-independent
        // line box at its drawn size, 1em above and `text.lineDescentEm` below its baseline, moved by its `baselineOffset`
        // (RENDERING_TARGETS.libreoffice). An empty run draws nothing and grows nothing, as in #294.
        // shortcut: one line box per paragraph, so the growth applies to every line of the paragraph, not only the one
        // holding the run; split it per line when the model gets a line box per line.
        // shortcut: with `lineSpacingMultiple` the growth is added to the spaced line unscaled, which LibreOffice's export
        // was not measured for; measure it when a deck combines the two.
        const { singleLineEm, lineDescentEm } = PPTX_DEFAULTS.text;
        const ascentEm = singleLineEm - lineDescentEm;
        const drawn = paragraph.runs.filter(run => run.text !== "");
        const size = Math.max(0, ...drawn.map(run => run.fontSize));
        const above = Math.max(0, ...drawn.map(run => ascentEm * run.fontSize + run.baselineOffset - ascentEm * size));
        const below = Math.max(0, ...drawn.map(run => lineDescentEm * run.fontSize - run.baselineOffset - lineDescentEm * size));

        if (above || below) {
            const { height, baseline, markBaseline, breakBaseline } = box;

            box = {
                ...box,
                height: px(height + above + below),
                baseline: px(baseline + above),
                ...(markBaseline === undefined ? {} : { markBaseline: px(markBaseline + above) }),
                ...(breakBaseline === undefined ? {} : { breakBaseline: px(breakBaseline + above) }),
            };
        }
    }

    // Each baseline on the target's grid, a mark or break baseline kept only where it still differs.
    const { baselineGridPerInch } = RENDERING_TARGETS[target];

    if (baselineGridPerInch === undefined) {
        return box;
    }

    if (lineGrid) {
        return { ...box, baselineGrid: px(PPTX_DEFAULTS.units.cssDpi / baselineGridPerInch) };
    }

    const onGrid = (value: number) => onBaselineGrid(value, target);
    const { height, baseline, markBaseline, breakBaseline, shrink } = box;
    const [line, mark, soft] = [onGrid(baseline), markBaseline === undefined ? undefined : onGrid(markBaseline), breakBaseline === undefined ? undefined : onGrid(breakBaseline)];

    return {
        height,
        baseline: line,
        ...(mark !== undefined && mark !== line ? { markBaseline: mark } : {}),
        ...(soft !== undefined && soft !== line ? { breakBaseline: soft } : {}),
        ...(shrink ? { shrink } : {}),
    };
}

/**
 * The baseline of a `height` px line whose characters reach `extents` single-spaced: their single-spaced one
 * (fontBaseline), or, spaced closer than the `singleHeight` px single line, at least `closerShare` of the line down while
 * keeping the single-spaced descent below it, where a face whose ascent share is under `closerShare` (Courier New)
 * keeps its own share.
 */
function placeBaseline(extents: { ascent: number; descent: number }, height: number, singleHeight: number, closerShare: number | undefined): Px {
    const { ascent, descent } = extents;
    const fit = (room: number) => (ascent + descent > room ? (ascent * room) / (ascent + descent) : ascent);

    if (closerShare === undefined) {
        return px(fit(height));
    }

    const singleBaseline = fit(singleHeight);

    return px(Math.max(Math.min(closerShare, singleBaseline / singleHeight) * height, height - singleHeight + singleBaseline));
}

/**
 * Where the target sets each line's baseline from the faces drawn on it (RENDERING_TARGETS.fontLineBaseline), in
 * horizontal single-spaced or closer-spaced text: the paragraph's `lineExtents`, its text's stretches by the face that
 * draws them (the first of each run's face and fallback faces that has the character), the mark's and a soft break's,
 * and the baseline for each largest ascent and descent a line can hold, unrounded (the renderers put it on the grid as
 * they do `baselineGrid`). Measured against PowerPoint's PDF export of synthetic decks (#754): an Arial paragraph
 * wrapping onto a line with MS Gothic fallback characters moves only that line's baseline down, 0.12pt at 10pt and 0.24pt
 * at 14 to 28pt, and a Yu Gothic run raises only its own line, up to 1.5pt at 36pt. Nothing where every stretch reaches
 * as far, which `lineBox` already says.
 * A face picked again at a line start (`startFaces`) reaches as far as that face on that line, which each of its pairs
 * then says (`extent`): measured in the same export, every wrapped Arial line of 这 and 是, or 这 and 「」, that starts
 * in MS Gothic while Microsoft JhengHei draws the rest sits where the two faces' extents put it, 60 of 60 lines at 8 to
 * 24pt within 0.03pt, where JhengHei's extents put 22 of them there.
 * shortcut: one soft break extent per paragraph, at the runs' size; give each break its own when the model has a line
 * box per line.
 */
function paragraphLineExtents(
    paragraph: LineBoxInput,
    target: RenderingTarget,
    fontMetrics: FontMetricsLookup,
    themeFontFace: string,
    markFontFace: string,
    markFontSize: Px | undefined,
    endsParagraph: boolean,
    startFaces: readonly NormalizedLineStartFaces[],
): Pick<NormalizedTextParagraph, "lineExtents" | "lineStartFaces"> {
    const { runs, spacing } = paragraph;
    const last = runs.at(-1);
    const lookup = fontMetrics.glyphAdvances;
    const fontSize = Math.max(...runs.map(run => run.fontSize), markFontSize ?? 0);
    const singleHeight = PPTX_DEFAULTS.text.singleLineEm * fontSize;
    const single = lineBoxOf(fontSize, spacing === undefined ? undefined : "exact" in spacing ? spacing.exact : spacing.em * fontSize);
    const spaced = isSpaced(spacing, fontSize, target);
    const { fontLineBaseline, spacedLineBaseline } = RENDERING_TARGETS[target];

    // shortcut: a paragraph whose runs differ in size keeps one line box, as PowerPoint sizes each line by its own runs
    // (a 10pt line after a 20pt run's is 11.76pt tall), which the model has no per-line height for; split it when it has.
    if (!fontLineBaseline || !last || lookup === undefined || !fontSize || runs.some(run => run.fontSize !== fontSize) || (spaced && !(spacedLineBaseline !== undefined && single.height < singleHeight))) {
        return {};
    }

    const closerShare = spaced ? spacedLineBaseline : undefined;
    // To 10⁻⁶ px, so the HTML writes 19.25, not 19.249999999999996.
    const rounded = (value: number) => px(Math.round(value * SPACING_DIGITS) / SPACING_DIGITS);
    const extentOf = (fontFace: string, size: Px) => {
        const { ascent, descent } = singleLineExtents([{ fontFace, fontSize: size }], fontMetrics);

        return { ascent: rounded(ascent), descent: rounded(descent) };
    };
    const fonts = new Map<string, GlyphAdvancesResult>();
    const stretches: { length: number; ascent: Px; descent: Px }[] = [];
    // Each code point's extent, counted as startFaces counts them.
    const points: { ascent: Px; descent: Px }[] = [];

    for (const run of runs) {
        if (run.keycap) {
            continue;
        }

        const faces = [run.fontFace, ...(run.fallbackFaces ?? [])];

        for (const character of run.text) {
            const previous = stretches.at(-1);

            // A break marker is not in PowerPoint's text: it reaches as far as the character before it, on whose line it ends.
            if (previous && BREAK_MARKER.test(character)) {
                previous.length++;
                points.push(previous);
                continue;
            }

            const codePoint = character.codePointAt(0) ?? 0;
            let drawn = run.fontFace;

            // As stackedFace: the run's face where its characters are unknown.
            for (const [index, face] of faces.entries()) {
                const key = `${run.bold ? "b" : ""}${run.italic ? "i" : ""}|${face}`;
                const font = fonts.get(key) ?? lookup(face, run.bold, run.italic);

                fonts.set(key, font);
                if (font.kind !== "advances" && index === 0) {
                    break;
                }

                if (font.kind === "advances" && font.advances.advances.has(codePoint)) {
                    drawn = face;
                    break;
                }
            }

            const extent = extentOf(drawn, run.fontSize);

            points.push(extent);
            if (previous && previous.ascent === extent.ascent && previous.descent === extent.descent) {
                previous.length++;
            } else {
                stretches.push({ length: 1, ...extent });
            }
        }
    }

    const reaches = new Set<string>();

    for (const { ascent, descent } of stretches) {
        reaches.add(`${ascent} ${descent}`);
    }

    // The line starts with each pair's face's extent, kept only where one reaches elsewhere than the characters it covers.
    const reachedStarts: NormalizedLineStartFaces[] = [];
    let startsMove = false;

    for (const { start, faces } of startFaces) {
        const reached: NormalizedLineStartFaces["faces"][number][] = [];
        let at = start;

        for (const pair of faces) {
            const extent = extentOf(pair.face, last.fontSize);

            reached.push({ ...pair, extent });
            for (let index = at; index < at + pair.length; index++) {
                const point = points[index];

                startsMove ||= point !== undefined && (point.ascent !== extent.ascent || point.descent !== extent.descent);
            }

            at += pair.length;
        }

        reachedStarts.push({ start, faces: reached });
    }

    if (reaches.size < 2 && !startsMove) {
        return {};
    }

    const mark = endsParagraph ? extentOf(markFontFace, markFontSize ?? last.fontSize) : undefined;
    const breakSize = px(Math.max(0, ...runs.map((run, index) => (index > 0 && run.softBreakBefore ? (runs[index - 1]?.fontSize ?? 0) : 0))));
    const softBreak = breakSize ? extentOf(themeFontFace, breakSize) : undefined;
    const ascents = new Set<Px>();
    const descents = new Set<Px>();

    for (const extent of [...stretches, ...(mark ? [mark] : []), ...(softBreak ? [softBreak] : [])]) {
        ascents.add(extent.ascent);
        descents.add(extent.descent);
    }

    for (const { faces } of startsMove ? reachedStarts : []) {
        for (const { extent } of faces) {
            if (extent) {
                ascents.add(extent.ascent);
                descents.add(extent.descent);
            }
        }
    }

    const baselines: { ascent: Px; descent: Px; baseline: Px }[] = [];

    for (const ascent of ascents) {
        for (const descent of descents) {
            baselines.push({ ascent, descent, baseline: rounded(placeBaseline({ ascent, descent }, single.height, singleHeight, closerShare)) });
        }
    }

    return { lineExtents: { stretches, ...(mark ? { mark } : {}), ...(softBreak ? { softBreak } : {}), baselines }, ...(startsMove ? { lineStartFaces: reachedStarts } : {}) };
}

/**
 * `value` px rounded to the target's baseline grid (RENDERING_TARGETS.baselineGridPerInch), as it is unrounded without
 * one. One division of whole numbers, so the HTML writes 23.36, not 23.359999999999996.
 */
function onBaselineGrid(value: number, target: RenderingTarget): Px {
    const { baselineGridPerInch } = RENDERING_TARGETS[target];
    const { cssDpi } = PPTX_DEFAULTS.units;

    return px(baselineGridPerInch === undefined ? value : (Math.round((value * baselineGridPerInch) / cssDpi) * cssDpi) / baselineGridPerInch);
}

/**
 * The single-spaced baseline below the top of a `height` px line holding `runs`: each reaches 1.2x its size, split by
 * its font's winAscent : winDescent; the largest ascent is the baseline, scaled down with the largest descent when the
 * two overflow the line.
 */
function fontBaseline(runs: ReadonlyArray<Pick<NormalizedTextRun, "fontFace" | "fontSize">>, height: number, fontMetrics: FontMetricsLookup): Px {
    return placeBaseline(singleLineExtents(runs, fontMetrics), height, height, undefined);
}

/**
 * The face a stacked run's cells are in: the first of its face and its fallback faces (already in the order a renderer
 * tries them, fallbackSegments) that has its first character that is not a space, as PowerPoint steps a character in
 * the face it draws it in (#712). Its own face when that face's characters are unknown; a fallback face whose characters
 * are unknown is passed over.
 * shortcut: a run whose characters are drawn in two faces takes its first character's; fallbackSegments cuts a run where
 * the face changes from the chain's first, so only characters of the run's face and of that first face share a run.
 */
function stackedFace(run: Pick<NormalizedTextRun, "text" | "fontFace" | "fallbackFaces" | "bold" | "italic">, fontMetrics: FontMetricsLookup): string {
    const codePoint = NOT_SPACE.exec(run.text)?.[0].codePointAt(0);
    const lookup = fontMetrics.glyphAdvances;

    if (codePoint === undefined || lookup === undefined) {
        return run.fontFace;
    }

    for (const [index, face] of [run.fontFace, ...(run.fallbackFaces ?? [])].entries()) {
        const found = lookup(face, run.bold, run.italic);

        if (found.kind !== "advances") {
            if (index === 0) {
                return run.fontFace;
            }

            continue;
        }

        if (found.advances.advances.has(codePoint)) {
            return face;
        }
    }

    return run.fontFace;
}

/**
 * The largest parts of `runs`' stacked cells above and below their baselines, across a column: `fontHeightScale` times
 * each run's winAscent and winDescent at its size (RenderingTargetProfile.stackedText); a face without known metrics
 * takes the font-independent single line (`text.singleLineEm`, `text.lineDescentEm` of it below).
 */
function stackedCellExtents(
    runs: ReadonlyArray<Pick<NormalizedTextRun, "fontFace" | "fontSize" | "keycap">>,
    fontMetrics: FontMetricsLookup,
    { fontHeightScale, faceCellEm, ink }: { fontHeightScale: number; faceCellEm: Readonly<Record<string, number>>; ink: StackedInk | undefined },
): { ascent: number; descent: number } {
    const { singleLineEm, lineDescentEm } = PPTX_DEFAULTS.text;
    let ascent = 0;
    let descent = 0;

    for (const run of runs) {
        const found = fontMetrics(run.fontFace);
        const faceCell = Object.hasOwn(faceCellEm, run.fontFace.toLowerCase()) ? faceCellEm[run.fontFace.toLowerCase()] : undefined;
        let [above, below]: [number, number] = [singleLineEm - lineDescentEm, lineDescentEm];

        // Stacked by ink, a keycap's cell is its emoji face's.
        if (run.keycap && ink) {
            [above, below] = [ink.emoji.winAscent, ink.emoji.winDescent];
        } else if (found.kind === "metrics") {
            [above, below] = [found.metrics.winAscent / found.metrics.unitsPerEm, found.metrics.winDescent / found.metrics.unitsPerEm];
        }

        // A face with a cell of its own keeps the scaled winDescent below its baseline and the rest above.
        if (faceCell !== undefined && !(run.keycap && ink)) {
            above = faceCell / fontHeightScale - below;
        }

        ascent = Math.max(ascent, fontHeightScale * above * run.fontSize);
        descent = Math.max(descent, fontHeightScale * below * run.fontSize);
    }

    return { ascent, descent };
}

/** The largest single-spaced ascent and descent of `runs`: each reaches 1.2x its size, split by its font's winAscent : winDescent. */
function singleLineExtents(runs: ReadonlyArray<Pick<NormalizedTextRun, "fontFace" | "fontSize">>, fontMetrics: FontMetricsLookup): { ascent: number; descent: number } {
    let ascent = 0;
    let descent = 0;

    for (const run of runs) {
        // The part of a single-spaced line above the baseline in the run's font, else the font-independent 1em of 1.2em.
        const found = fontMetrics(run.fontFace);
        const { singleLineEm, lineDescentEm } = PPTX_DEFAULTS.text;
        const share = found.kind === "metrics" ? found.metrics.winAscent / (found.metrics.winAscent + found.metrics.winDescent) : (singleLineEm - lineDescentEm) / singleLineEm;

        ascent = Math.max(ascent, share * PPTX_DEFAULTS.text.singleLineEm * run.fontSize);
        descent = Math.max(descent, (1 - share) * PPTX_DEFAULTS.text.singleLineEm * run.fontSize);
    }

    return { ascent, descent };
}

/** The line box for a paragraph whose largest run is `fontSize` px: `height` px tall, or a single line. */
export function lineBoxOf(fontSize: number, height = PPTX_DEFAULTS.text.singleLineEm * fontSize): NormalizedTextParagraph["lineBox"] {
    return { height: px(height), baseline: px(height - PPTX_DEFAULTS.text.lineDescentEm * fontSize) };
}

/** Steps closer than this to the grid count as on it: well under the 1e-3pt PptxGenJS's EMU keeps. */
const WRAP_GRID_EPSILON = 1e-6;

/**
 * The target's floor of the width inside the left and right insets (RENDERING_TARGETS.wrapWidthGridPt), moved into the
 * right inset so every renderer wraps at it: `width` is the box's, or a table cell's columns', in px. Right-to-left text
 * too: its left-aligned lines start at the left inset whatever the remainder (target/powerpoint.ts). Text that does not
 * wrap, or runs vertically, keeps its insets.
 */
export function floorTextWrapWidth(text: NormalizedTextBox, width: number, target: RenderingTarget): NormalizedTextBox {
    if (!text.wrap || text.direction !== "horizontal") {
        return text;
    }

    const [top, right, bottom, left] = text.margin;
    const remainder = wrapWidthRemainder(width - left - right, target);

    return remainder === 0 ? text : { ...text, margin: [top, px(right + remainder), bottom, left] };
}

/** What the target's floor of a wrapping width `inner` px (RENDERING_TARGETS.wrapWidthGridPt) takes off it, px. */
function wrapWidthRemainder(inner: number, target: RenderingTarget): number {
    const grid = RENDERING_TARGETS[target].wrapWidthGridPt;

    if (grid === undefined || inner <= 0) {
        return 0;
    }

    const step = pointsToPixels(pt(grid));
    // A width on the grid in inches comes back a hair under it in px; it is on the grid.
    const remainder = inner - Math.floor(inner / step + WRAP_GRID_EPSILON) * step;

    return remainder <= WRAP_GRID_EPSILON * step ? 0 : remainder;
}

/**
 * A box shorter than its top and bottom insets: PowerPoint collapses the text area onto the box's vertical
 * midline, and the text is drawn from there by its anchor. LibreOffice (26.2, the visual image) draws the
 * same with equal insets; with unequal ones it lands between the midline and the inverted inset rectangle.
 */
export function collapseTextMargins(text: NormalizedTextBox, height: number): NormalizedTextBox {
    const [top, right, bottom, left] = text.margin;

    if (top + bottom <= height) {
        return text;
    }

    return { ...text, margin: [px(height / 2), right, px(height / 2), left] };
}
