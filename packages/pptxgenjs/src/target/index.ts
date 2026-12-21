import type { NormalizedChart, NormalizedChartSideLegendRoom, NormalizedChartStepRoomLength, NormalizedChartTurnedLabelLength, NormalizedDecorationPiece, NormalizedKeycap, NormalizedUnderlineBand, Pt } from "@pdflapas/model";
import { LIBREOFFICE } from "./libreoffice";
import { POWERPOINT } from "./powerpoint";

export { POWERPOINT_FACES, type PowerPointFace, type PowerPointFaceRole } from "./powerpoint";

/** The OOXML underline types (ST_TextUnderlineType) PptxGenJS writes as `<a:rPr u>`, but `none`. */
export const UNDERLINE_TYPES = Object.freeze(["sng", "dbl", "heavy", "dotted", "dottedHeavy", "dash", "dashHeavy", "dashLong", "dashLongHeavy", "dotDash", "dotDashHeavy", "dotDotDash", "dotDotDashHeavy", "wavy", "wavyHeavy", "wavyDbl", "words"] as const);
export type UnderlineType = (typeof UNDERLINE_TYPES)[number];

/** An underline type's shape: its pieces around the band. */
export type UnderlineShape = { readonly pieces: readonly NormalizedDecorationPiece[] };

/**
 * Where a target draws underlines and strikes, and their shapes around the band (docs/HTML_PROFILE.md). `bands`
 * "font": the face's `post` underline and OS/2 strikeout bands, the bold face's when bold, and the underlines of one
 * line share their bands averaged by width. "descent": both from the face's descent d (usWinDescent over unitsPerEm),
 * each `thickness` d tall, the underline's centre `underlineCentre` d below the baseline and the strike's
 * `strikeCentre` (1 - d) above it; each run keeps its own.
 */
export type DecorationRules = {
    readonly bands: { readonly kind: "font" } | { readonly kind: "descent"; readonly thickness: number; readonly underlineCentre: number; readonly strikeCentre: number };
    /** Each type's shape; undefined: the type draws no underline. */
    readonly underlines: Readonly<Record<UnderlineType, UnderlineShape | undefined>>;
    /** A double strike's (`dblStrike`) pieces; a single strike is one line filling the band. */
    readonly doubleStrike: readonly NormalizedDecorationPiece[];
    /**
     * The grid, in steps per inch, each band's thickness T is rounded to at the run's size (at least one step), and each
     * straight piece's height rounded up to, the piece keeping its edge at the band's foot when it reaches it and its
     * top otherwise, and a line-band underline's top floored to, counted from the text block's top along the block axis;
     * undefined: T as the font states it, the pieces as the shape states them, and the band where the font puts it.
     */
    readonly gridPerInch: number | undefined;
    /**
     * A `dbl` underline under a run whose first character but spaces is East Asian; on the grid, each of its pieces'
     * heights is rounded down to it (at least one step), keeping its top. Undefined: `underlines.dbl` for every run.
     */
    readonly eastAsianDoubleUnderline: UnderlineShape | undefined;
    /** A strike leaves out the spaces that hang past the end of a line the text wraps after (`strikeTrim`). */
    readonly strikeTrim: boolean;
    /**
     * The East Asian faces (by lower-case name) whose runs are underlined as East Asian text, whatever their characters
     * (`eastAsianDoubleUnderline` for a line they start), each with its band: `post` the face's own, `band` a fixed band
     * in em, `lineDescent` the face's `post` thickness with its foot `PPTX_DEFAULTS.text.singleLineEm` times the face's
     * winDescent / (winAscent + winDescent) below the baseline (`post` in upright `eaVert` columns). A `fontMetrics`
     * entry's `underline` still wins.
     */
    readonly eastAsianFaceUnderline: Readonly<Record<string, { readonly kind: "post" } | { readonly kind: "band"; readonly band: NormalizedUnderlineBand } | { readonly kind: "lineDescent" }>>;
    /**
     * Where set, the underline of text drawn from a fallback face reaches at most this many em times that face's
     * winDescent / (winAscent + winDescent) below the baseline, the band moving up to it, outside upright `eaVert`
     * columns; undefined: the run's band.
     */
    readonly fallbackUnderlineDescentEm: number | undefined;
};

/** A generic font family, as fontconfig sorts faces. */
export type GenericFamily = "sans-serif" | "serif" | "monospace";

/**
 * Fallback faces chosen by the run face's generic family and the run's language (normalize/fallback.ts
 * `fallbackChain`): the family's `faces`, then its East Asian face with the language's region appended.
 */
export type GenericFallback = {
    /** The lower-case faces of the serif family; a face in neither set is sans-serif. */
    readonly serif: ReadonlySet<string>;
    /** The lower-case faces of the monospace family. */
    readonly monospace: ReadonlySet<string>;
    /**
     * The face listed first for an emoji (Extended_Pictographic) whatever the run's face, which a renderer still takes
     * first where it has the emoji: the run is cut around each one (normalize/fallback.ts `fallbackSegments`).
     */
    readonly emojiFace: string;
    /** Each family's faces, first to last, before its East Asian face. */
    readonly faces: Readonly<Record<GenericFamily, readonly string[]>>;
    /** Each family's East Asian face, without its region ("Noto Sans CJK", to which "SC" is appended). */
    readonly eastAsianFace: Readonly<Record<GenericFamily, string>>;
    /** The region by lower-case language tag, else by its lower-case primary subtag, else `otherRegion`. */
    readonly regionByLanguage: Readonly<Record<string, string>>;
    readonly otherRegion: string;
    /** The regions whose East Asian face is the sans-serif family's whatever the run face's family. */
    readonly sansSerifRegions: ReadonlySet<string>;
};

/**
 * Stacked columns by glyph ink, in em of each glyph's size: every character is a box of its face's room above
 * (`fontHeightScale` - 1 times its winAscent + winDescent), its glyph's ink (glyf yMax down to yMin; none for a space)
 * and the room below, `faceBelow` for its face (by lower-case name) and weight, else `textBelow`, and the boxes follow
 * each other down the column from the top inset; a column holds a box while its foot is inside the box. A keycap is two
 * such boxes, which a column may part: its emoji, the ring, in a face of `emoji`'s win metrics (which also widen its
 * column) with `emojiBelow` under it, and its U+20E3, a square outline `mark` wide and tall, with the same room above
 * and below. `charSpacing` follows each box. A box is stacked so when its text holds U+FE0F or U+20E3, or when one did
 * in an earlier box that took its slot: the deck's shapes with text take `carrySlots` slots in turn, in file order
 * (InkCarry, PuppeteerSlide.toModel). A character
 * the run's face lacks is the box of the face it is drawn from, whose `faceBelow` must be known, save an emoji with
 * U+FE0F in `emojiInk` (keyed by the emoji and its U+FE0F): `emoji`'s room above, that ink height and `emojiBelow`.
 * Any other keeps the box in cells.
 */
export type StackedInk = {
    readonly textBelow: number;
    readonly faceBelow: Readonly<Record<string, { readonly regular: number; readonly bold: number }>>;
    readonly emoji: { readonly winAscent: number; readonly winDescent: number };
    readonly emojiBelow: number;
    readonly emojiInk: Readonly<Record<string, number>>;
    readonly mark: { readonly size: number; readonly stroke: number };
    readonly carrySlots: number;
};

/**
 * How glyphs inside a word are drawn off the layout's advances, in device pixels at `dotsPerInch`: from the word's start
 * each glyph steps its device width (the face's hdmx width at the drawn size's ppem, else its advance scaled to the ppem
 * and rounded) and is pulled toward the layout's position `ideal` (the advances on the grid, kerned) a pixel at a time
 * (normalize/advanceGrid.ts `deviceAdvances`): a pixel more when the next glyph's end would fall `catchUpPx` or more
 * behind the layout's, then while its start is more than `catchUpLimitPx` behind; a pixel less when the next glyph's end
 * would run `holdBackPx` or more ahead; then a pixel less while its start is more than `leadLimitPx` ahead. A position
 * exactly on a threshold counts as just below it before `tiePx` from the run's start and just above it from there on.
 * `gapLeadPx`: how far left of its device position, in device px, a word after spaces starts in a line, for each
 * stretch of spaces before it in the line after the first (GridCursor.gaps).
 */
export type DeviceAdvanceRule = {
    readonly dotsPerInch: number;
    readonly catchUpPx: number;
    readonly catchUpLimitPx: number;
    readonly holdBackPx: number;
    readonly leadLimitPx: number;
    readonly tiePx: number;
    readonly gapLeadPx: number;
};

/**
 * A rendering target: the application whose drawing of the PptxGenJS file the PDF matches, where applications differ.
 * Each quirk is a flag here; normalization reads the flags and never a target's name. Each target's values, and the
 * measurements behind them, live in its own file beside this one.
 */
export type RenderingTargetProfile = {
    /** Whether it honours `<a:rPr kern>` (PPTX_DEFAULTS.text.kernMinSizePt) or kerns every run. */
    readonly readsKern: boolean;
    /** What a row sized to its content (`<a:tr h="0">`) adds to its tallest cell's text and margins. */
    readonly contentRowSlackMm: number;
    /**
     * Whether a paragraph's space after and the next one's space before add up, or only the larger one counts (CSS
     * margins collapse).
     */
    readonly addsParagraphSpacing: boolean;
    /**
     * Whether a `vert` or `vert270` text box whose insets PptxGenJS leaves out of `<a:bodyPr>` (no `margin` or `inset`)
     * takes the default insets in its turned frame, or on the shape's sides as written ones always are.
     */
    readonly turnsDefaultInsets: boolean;
    /**
     * Whether a `fit: "shrink"` box (the bare `<a:normAutofit/>` PptxGenJS writes, no `fontScale`) is drawn shrunk to
     * fit; without, it is drawn as a box without fit.
     */
    readonly shrinksText: boolean;
    /**
     * How `wordArtVert` text stacks its upright characters: one per line (`characterPerLine`), or in columns
     * (`columns`, the `stackedColumns` directions), each character in a cell `fontHeightScale` times its face's winAscent
     * plus winDescent at its size down the column, its baseline the winDescent part above the cell's foot, and each
     * column as wide as `fontHeightScale` times its runs' largest winAscent and largest winDescent parts, times the line
     * spacing; the paragraph's last column also holds the paragraph mark. `autofits`: whether autofit changes
     * the columns, shrink-to-fit (`<a:normAutofit/>`) shrinking them and resize (`<a:spAutoFit/>`) growing the box to
     * them; without, they keep their size and overflow the box as without fit.
     * `ink`: how it stacks a box whose text holds U+FE0F or U+20E3 instead, and the boxes after it that take its
     * slot (StackedInk); undefined, in cells as any other. `faceCellEm`: the cell in em of the faces whose cell is not
     * `fontHeightScale` times their win height, by lower-case face name; its part below the baseline stays the scaled
     * winDescent. `spaceAfterLeft`: a paragraph's space after lies on its columns' left and its space before on their
     * right, whichever way the columns run (else after them and before them). `exactOverflow`: with exact line spacing
     * every column steps the spacing and its glyphs sit at its natural width's middle from where its step starts; a
     * column wider than the spacing reaches `exactOverflow` of the difference left of its step, except the last column
     * of left-to-right columns, and the columns' extent across the box takes that much more. A paragraph's columns
     * before its last hold no mark, so their natural width is their runs' alone. `centresMark`: stacked in cells, the
     * mark's cell is centred on the paragraph's last run's, so the last column is as wide as the larger of the two
     * (else it adds the mark's parts above and below the baseline as a run's).
     */
    readonly stackedText:
        | { readonly kind: "characterPerLine" }
        | {
              readonly kind: "columns";
              readonly fontHeightScale: number;
              readonly faceCellEm: Readonly<Record<string, number>>;
              readonly autofits: boolean;
              readonly ink: StackedInk | undefined;
              readonly spaceAfterLeft: boolean;
              readonly exactOverflow: number;
              readonly centresMark: boolean;
          };
    /**
     * Whether an `eaVert` or `mongolianVert` box with East Asian text places its glyphs by their faces' winAscent and
     * winDescent: a turned (Latin) glyph's win height centred across its line, and an upright (East Asian) glyph's win
     * height starting at the over edge of the em box centred on the line, centred across that height, its baseline
     * winAscent below its pen along the line (`NormalizedTextRun.verticalShift`). Without, as the HTML profile's central
     * placement: each glyph's em box centred on the line by its face's line ascent and descent.
     */
    readonly winVerticalGlyphs: boolean;
    /**
     * With `winVerticalGlyphs`, where a turned line whose height is not the single line's (`lineSpacing`,
     * `lineSpacingMultiple`) puts the single line's box across it: `share` of the room the spacing adds (or takes)
     * past the line's over edge, but against its under edge when the line is taller than the single line and at most
     * `underUpToEm` em. In a `mongolianVert` box each line also moves by the room its lines before took past their
     * single line's boxes and the over room. Undefined keeps it centred on the line.
     */
    readonly spacedVerticalLine: { readonly share: number; readonly underUpToEm: number } | undefined;
    /**
     * With explicit line spacing (`lineSpacing`, or a `lineSpacingMultiple` other than 1), each line's baseline below its
     * top as a fraction of the line height; undefined keeps `text.lineDescentEm` above its bottom.
     */
    readonly spacedLineBaseline: number | undefined;
    /**
     * Whether a single-spaced line's baseline comes from its fonts' FONT_WIN_METRICS, or sits `text.lineDescentEm` above
     * its bottom whatever the font. With it, spaced text also ends at its last baseline plus the single-spaced descent of its runs and paragraph mark, and a
     * line spacing as tall as the single line is single spacing.
     */
    readonly fontLineBaseline: boolean;
    /**
     * What a numbered paragraph PptxGenJS writes without a run (from a run starting with "\n") does to the numbering:
     * "restarts" it, or "skipped" keeps the current number without advancing it.
     */
    readonly emptyNumberedParagraph: "restarts" | "skipped";
    /**
     * Where each line feed PptxGenJS keeps inside `<a:t>` takes its paragraph properties from: "run", the run that starts
     * its line, or "paragraph", the `<a:p>`'s first `<a:pPr>`.
     */
    readonly lineFeedParagraph: "run" | "paragraph";
    /**
     * Whether `paraSpaceBefore`, `paraSpaceAfter` and point `lineSpacing` (`<a:spcPts>`) are rounded half-up to whole
     * points, each value on its own.
     */
    readonly spacingWholePoints: boolean;
    /**
     * What a percentage space before (`<a:spcPct>`, the master bodyStyle's 20% a filled placeholder inherits) is a
     * percentage of, in sizes of the paragraph's largest run: 1, the font size, or `text.singleLineEm`, its single line.
     * It is never rounded to whole points.
     */
    readonly percentSpacingEm: number;
    /**
     * The fraction of its font size a superscript or subscript run is drawn at; its baseline still moves by
     * `text.superscriptBaseline` or `text.subscriptBaseline` of the full size.
     */
    readonly escapementSizeRatio: number;
    /**
     * Whether a run raised or lowered off the baseline (super/subscript, custom `baseline`) grows its line where it
     * sticks out of it, or only its glyphs move and the line box stays where it would be without it.
     */
    readonly escapementGrowsLine: boolean;
    /**
     * Whether the paragraph mark takes its last run's size before that reduction and counts in its line's height, so a
     * paragraph ending in a large superscript, or the empty one after its last line feed, has a full line.
     */
    readonly fullSizeMark: boolean;
    /**
     * The grid each glyph's advance width (hmtx advance x size / unitsPerEm) is rounded to, to the nearest step, before
     * it lays text out; undefined lays it out with the natural advances.
     */
    readonly advanceGridPt: number | undefined;
    /**
     * The grid each kern pair (`readsKern`) is rounded to, to the nearest step and half away from zero, before it is
     * added to the advances on `advanceGridPt`; undefined adds it unrounded.
     */
    readonly kernGridPt: number | undefined;
    /**
     * The steps per inch of the grid each run's glyphs are drawn at the size of, to the nearest step, while the text is
     * laid out at the run's own size (with `advanceGridPt`); undefined draws them at the run's size.
     */
    readonly glyphSizeGridPerInch: number | undefined;
    /**
     * How it places glyphs inside a word on the advance grid (`advanceGridPt`), without `charSpacing`; undefined: on the
     * layout's advances. Word starts, word ends and line breaks stay the layout's either way.
     */
    readonly inWordDeviceAdvances: DeviceAdvanceRule | undefined;
    /**
     * The rule for the full-width characters a fallback face draws inside a word, by that face in lower case, where it
     * is not `inWordDeviceAdvances`.
     */
    readonly fallbackDeviceAdvances: Readonly<Record<string, DeviceAdvanceRule>>;
    /**
     * The fallback faces, in lower case, whose glyphs step their device width rounded up to an even px where they take
     * `inWordDeviceAdvances` (beside another face's glyphs, or with no rule of their own in `fallbackDeviceAdvances`).
     */
    readonly evenFallbackDeviceWidths: readonly string[];
    /**
     * The steps per inch of the grid each line's baseline is rounded to, to the nearest step; undefined keeps it where
     * the line box puts it.
     */
    readonly baselineGridPerInch: number | undefined;
    /**
     * The grid a text box's width inside its left and right insets is floored to before a line is tested against it;
     * undefined wraps at the width itself.
     */
    readonly wrapWidthGridPt: number | undefined;
    /**
     * Inches the target draws a slide's text wider and taller than the slide: each text box and table cell moves its
     * text right by that share (of the slide's width) of where its lines are anchored (their start, centre or end, from
     * the slide's left edge) and down by that share (of the slide's height) of its text area's anchor edge (top, middle or
     * bottom, from the slide's top edge), while its fill and border stay; undefined leaves text where the layout puts it.
     */
    readonly textStretchInches: number | undefined;
    /**
     * The grids the target rounds the page to, each side to the nearest step: the slide's size in EMU (as PptxGenJS
     * writes it) to `layoutPerInch`, then that to `devicePerInch`, which is the PDF page's size; undefined: the page is
     * the slide's size. Only the page grows or shrinks: what is on it stays measured from its top left corner.
     */
    readonly pageGrid: { readonly layoutPerInch: number; readonly devicePerInch: number } | undefined;
    /**
     * Whether there is no line break before an opening bracket that follows a closing one, "%" or one of ".,;:!?" (a
     * U+2060 WORD JOINER in the run text), where UAX #14 has one.
     */
    readonly joinsOpeningBracket: boolean;
    /**
     * By a run's primary language subtag, the marks that stay on their line past its end where they would start the
     * next one, unless another of them or a dash follows (normalize/eastAsianLineBreak.ts); a language without an
     * entry hangs none.
     */
    readonly hangingMarks: Readonly<Record<string, string>>;
    /**
     * Whether a run has line breaks around punctuation next to Han characters where UAX #14 has none (U+200B in the
     * run text) and none where it has one (U+2060): in a language with `hangingMarks`, before "“" and "‘" after Han,
     * between Han and an ASCII quote, and between two dashes but not before them; in any other, on either side of CJK
     * punctuation next to anything but white space, of full-width punctuation next to Han, and between Han and an
     * ASCII quote.
     */
    readonly breaksAroundHanPunctuation: boolean;
    /**
     * Whether a justified line takes its slack in its spaces only (`text-justify: inter-word`), every other character
     * at its own advance, and a line without a space stays at its start; otherwise the renderer's `auto`, which in
     * Chromium also widens each Han character.
     */
    readonly justifiesAtSpaces: boolean;
    /**
     * How a bold run is drawn in a face that has no bold style: the glyphs filled and stroked with a line this fraction
     * of the font size wide. Undefined leaves the browser's own synthesis (Chromium, measured in its PDF output of a
     * regular-only Liberation Sans at 9 to 72pt: a 1/32 em stroke, its glyph outlines 1/64 em wider on each side, and a
     * 0.25 shear), which the HTML does not write.
     */
    readonly syntheticBoldStrokeEm: number | undefined;
    /**
     * How much wider a bold run lays out each glyph's advance, on the advance grid, in a face of `faces` (lower case)
     * that has no bold, from `fromPt` up: `devicePx` px of a `dotsPerInch` grid, added to its rounded advance and to its
     * device width; in a face of `inWordFaces`, at every size, added to its device width inside a word only
     * (`inWordDeviceAdvances`), the layout unchanged; undefined widens none.
     */
    readonly syntheticBoldAdvance: { readonly faces: ReadonlySet<string>; readonly inWordFaces: ReadonlySet<string>; readonly fromPt: number; readonly devicePx: number; readonly dotsPerInch: number } | undefined;
    /**
     * How an italic run is drawn in a face that has no italic style: the glyphs sheared to the right by this much per
     * unit of height above the baseline. Undefined leaves the browser's own synthesis (see `syntheticBoldStrokeEm`).
     */
    readonly syntheticItalicShear: number | undefined;
    /**
     * The faces a character the run's face lacks is drawn in, the first that has it, before the renderer's own
     * fallback (`NormalizedTextRun.fallbackFaces`); empty leaves it to the renderer.
     */
    readonly fallbackFaces: readonly string[];
    /**
     * The faces an East Asian character (`isEastAsian`) the run's face lacks is drawn in, after `fallbackFaces`: those
     * linked to the run's face (`byFace`, keyed by lower-case face), else `otherFaces`. Each such character keeps the
     * face of the one before it while that face has it, else takes the first of these that has it
     * (normalize/fallback.ts); empty leaves it to `fallbackFaces`.
     */
    readonly eastAsianFallback: { readonly byFace: Readonly<Record<string, readonly string[]>>; readonly otherFaces: readonly string[] };
    /**
     * Whether each line start forgets the East Asian face held from the character before it and picks again, as after
     * a space (`NormalizedTextParagraph.lineStartFaces`); false: the held face goes on across a wrap.
     */
    readonly picksFallbackAtLineStart: boolean;
    /** The face an emoji (Extended_Pictographic) the run's face lacks is drawn in, ahead of `fallbackFaces`; undefined: none. */
    readonly emojiFace: string | undefined;
    /**
     * The face a character of the Miscellaneous Symbols block (U+2600-U+26FF: ☺ ♥ ♀ ♪) the run's face lacks is drawn
     * in, ahead of `fallbackFaces`, where it has it, unless it is an emoji `emojiFace` takes; undefined: the chain's
     * first that has it.
     */
    readonly miscSymbolFace: string | undefined;
    /**
     * Whether a character the run's face maps is drawn from that face even when U+FE0F asks for emoji presentation
     * ("☺️" in Arial, the "1" of a keycap "1️⃣"): that U+FE0F is written as U+FE0E in the run text, so each renderer
     * draws the text glyph in the run's colour, not a colour emoji. A face whose characters are not known keeps
     * U+FE0F, save after a keycap's base.
     */
    readonly selectsFaceText: boolean;
    /** The faces after `fallbackFaces` by the run face's generic family and the run's language; undefined: none. */
    readonly genericFallback: GenericFallback | undefined;
    /**
     * How U+2011 NON-BREAKING HYPHEN is drawn: "hyphen-minus", with the run's face's U+002D glyph, "hyphen" as U+2010
     * from the first face that has it, both still unbreakable (`NormalizedTextRun.nonBreakingHyphen`); undefined, as
     * any other character.
     */
    readonly nonBreakingHyphen: "hyphen-minus" | "hyphen" | undefined;
    /**
     * How a keycap with U+FE0F (`0️⃣`-`9️⃣`, `#️⃣`, `*️⃣`) is drawn: cut into a run of its own, as this ring around its base
     * in the text colour (`NormalizedTextRun.keycap`), its advance rounded to `advanceGridPt`, its base raised by
     * `riseByBase` for the bases listed there and by `base.rise` for the others; undefined, as text.
     */
    readonly keycap: (Required<NormalizedKeycap> & { readonly riseByBase: Readonly<Partial<Record<string, number>>> }) | undefined;
    /**
     * Whether it draws a picture's inner shadow (`<a:innerShdw>` in its `<p:spPr>`, which PptxGenJS writes for
     * `addImage` with `shadow: { type: "inner" }`), or leaves the picture without it.
     */
    readonly drawsPictureInnerShadow: boolean;
    /**
     * The standard deviation of an outer shadow's Gaussian edge per `blurRad` (`<a:outerShdw>` on a shape, text box,
     * picture or run). CSS blurs a `box-shadow` with half its blur, so the model's blur is `2 * this * blurRad`.
     */
    readonly outerShadowSigmaPerBlur: number;
    /**
     * Whether it draws the outline PptxGenJS writes around each line, radar and scatter marker (`<a:ln>` in
     * `<c:marker><c:spPr>`, `lineDataSymbolLineSize` in `lineDataSymbolLineColor`), or the marker without it.
     */
    readonly drawsChartMarkerOutline: boolean;
    /** How it draws underlines and strikes (`NormalizedTextDecoration.underlineShape`, `strikeShape`). */
    readonly decoration: DecorationRules;
    /**
     * Where a highlight (`<a:highlight>`) is drawn (`NormalizedTextRun.highlightBand`): a band along each of the run's
     * segments, in em of its size about its decorations' baseline. `horizontal` on a horizontal line, its top raised over
     * East Asian text to `eastAsianOverAscent` em above the win ascent of the face that draws it when that is higher, one
     * band for the line, the furthest-reaching of its runs'; `eastAsianVertical` on an `eaVert` or `mongolianVert` line
     * (about the win baseline of the face that draws it, with `winVerticalGlyphs`). Undefined, or another direction,
     * fills the run's line box as its face states it.
     */
    readonly highlightBand: { readonly horizontal: NormalizedUnderlineBand; readonly eastAsianOverAscent: number; readonly eastAsianVertical: NormalizedUnderlineBand } | undefined;
    /**
     * Whether a doughnut's hole is `holeSize` percent of its outer diameter (`<c:holeSize>`, which PptxGenJS writes
     * from `holeSize`), or always PPTX_DEFAULTS.chart.doughnutHoleSizePct whatever it says.
     */
    readonly readsDoughnutHoleSize: boolean;
    /**
     * Whether a standard (unstacked) area chart, whose series overlap, draws its first series in front of the later
     * ones, or each series in front of the ones before it, in the order PptxGenJS writes them.
     */
    readonly firstAreaSeriesInFront: boolean;
    /**
     * Whether a chart point whose `<c:dPt>` has no fill (PptxGenJS's per-point outline on a single-series bar3D chart,
     * or `lineSize: 0` on a single-series bar chart with chartColors) keeps its series fill, or takes the automatic one
     * (`NormalizedChartSeries.automaticPointFill`).
     */
    readonly chartPointKeepsSeriesFill: boolean;
    /**
     * Whether the legend of a single-series bar or bar3D chart (not a combo chart's bar type) with a `<c:dPt>` per point
     * (PptxGenJS's per-point fill or outline, or `lineSize: 0`, with several chartColors) lists each point keyed as it
     * is drawn, or the series (`NormalizedChart.legendListsPoints`).
     */
    readonly chartLegendListsPoints: boolean;
    /**
     * Where it draws a top-right legend (`legendPos: "tr"`): in a band beside the plot area at the chart's top corner,
     * as a right legend's, or in a band above the plot area at the right edge (`NormalizedChart.topRightLegend`).
     */
    readonly topRightLegend: NormalizedChart["topRightLegend"];
    /**
     * How many value-label heights of drawn axis a bar3D value axis's automatic step needs: the step is the smallest
     * that leaves the axis at most its length over this many label heights in steps
     * (`NormalizedChartValueAxis.automaticScale.labelHeightsPerStep`).
     */
    readonly bar3DLabelHeightsPerStep: number;
    /**
     * Added to the steps a bar3D axis's label heights fit: 0 fits the steps, -1 the labels, one more than the steps
     * (`NormalizedChartValueAxis.automaticScale.labelHeightsRounding`).
     */
    readonly bar3DStepRounding: number;
    /**
     * How a 2D chart's automatic value axis fits its steps to the drawn axis (#585): at most `floor(length / (perStep ×
     * label) + rounding)` steps, between 2 and `maxIncrements`, where `label` is the labels' height or the widest
     * label's width, on a vertical axis and on a horizontal one (a horizontal bar chart's,
     * `NormalizedChartValueAxis.automaticScale.stepRoom`).
     */
    readonly valueAxisStepRoom: {
        /** `length`: the axis's length the room takes (`NormalizedChartStepRoomLength`); absent: the plot's before its labels. */
        readonly vertical: { readonly label: "height" | "width"; readonly perStep: number; readonly rounding: number; readonly length?: NormalizedChartStepRoomLength };
        readonly horizontal: { readonly label: "height" | "width"; readonly perStep: number; readonly rounding: number; readonly length?: NormalizedChartStepRoomLength };
        readonly maxIncrements: number;
    };
    /**
     * Which automatic scale a value axis (and a scatter or bubble chart's x axis scaled as one) takes: LibreOffice's,
     * whose bounds round out and move a step further near the data (`automaticAxisScale`), or PowerPoint's padded one
     * (`paddedAxisScale`), its bounds padded by `ratio` of the range (a bar3D axis's by `bar3DRatio`) before they round, at most `maxSteps` steps over the
     * padded range, a bubble chart's data widened by `bubbleRoom` of its range, and the room's steps counted between the
     * rounded bounds or over the padded range on a vertical axis, a horizontal bar chart's axis and a scatter or bubble
     * chart's value (y) axis (`NormalizedChartValueAxis.automaticScale.padding`).
     */
    readonly automaticScale:
        | { readonly kind: "borderExpansion" }
        | {
              readonly kind: "padded";
              readonly ratio: number;
              readonly bar3DRatio: number;
              readonly maxSteps: number;
              readonly bubbleRoom: number;
              readonly count: { readonly vertical: "bounds" | "range"; readonly horizontal: "bounds" | "range"; readonly scatterValue: "bounds" | "range" };
          };
    /**
     * Where a bubble chart's y axis crosses its x axis for a numeric catAxisCrossesAt: that x value plus this shift
     * (`NormalizedChartCatAxis.valueAxisCrossing`).
     */
    readonly bubbleCategoryCrossingShift: number;
    /**
     * Whether a bar3D chart with one unstacked series prints its name at the depth axis, or no depth label
     * (`NormalizedChart.namesSingleDepthSlot`).
     */
    readonly bar3DNamesSingleSeries: boolean;
    /**
     * Whether a clustered bar3D chart stands its series side by side in each category, in one depth row with no depth
     * labels, or gives each series its own depth row (`NormalizedChart.bar3DClusteredSideBySide`).
     */
    readonly bar3DClusteredSideBySide: boolean;
    /**
     * How a bar3D box takes its height: free, so that the projected box fills its plot area, or shaped like a plot area
     * inside fixed insets, which then holds it at its scale (`NormalizedChart.bar3DBox`).
     */
    readonly bar3DBox: { readonly kind: "fillsPlot" } | ({ readonly kind: "plotShape" } & Readonly<NonNullable<NormalizedChart["bar3DBox"]>>);
    /**
     * Whether a bubble chart's value label (`showValue`, `<c:showVal>`) prints the bubble's size, or its y value
     * (`NormalizedChartDataLabels.valueIsBubbleSize`).
     */
    readonly bubbleValueLabelShowsSize: boolean;
    /**
     * What joins a data label's series name and value, as PptxGenJS writes no `<c:separator>`
     * (`NormalizedChartDataLabels.fieldSeparator`).
     */
    readonly dataLabelFieldSeparator: string;
    /**
     * How a radar chart's automatic value axis is scaled, with 0 included: in at most `maxIncrements` steps, its bounds
     * rounded out over the data as a bar3D axis's (`bar3D`) or with a 2D axis's room above the data (`linear`).
     */
    readonly radarScale: { readonly kind: "bar3D" | "linear"; readonly maxIncrements: number };
    /**
     * Whether a combo chart's line markers take the fill PptxGenJS writes (`chartColors[index of the series in the
     * chart]`, not the line's color), or the line's color (`NormalizedChartSeries.markerFill`).
     */
    readonly readsComboMarkerFill: boolean;
    /**
     * Whether a pie, doughnut, radar or bar3D chart draws its `plotArea` fill and border (and the deprecated `fill` and
     * `border`), or none, so they are rejected (`NormalizedChart.plotArea`).
     */
    readonly drawsPlotAreaOnEveryType: boolean;
    /**
     * Whether a bar3D chart draws its value axis line and tick marks (`valAxisLine*`, `valAxis*TickMark`), or neither
     * (`NormalizedChartValueAxis.lineVisible`, `majorTickMark`, `minorTickMark`).
     */
    readonly drawsBar3DValueAxisLine: boolean;
    /**
     * Whether a bar3D chart draws its category tick marks (`catAxisMajorTickMark`, `catAxisMinorTickMark`) on the
     * floor's front edge, or none (`NormalizedChart.categoryMajorTickMark`, `NormalizedChartCategoryAxis.minorTickMark`).
     */
    readonly drawsBar3DCategoryTicks: boolean;
    /**
     * Whether a bar3D chart draws its series (depth) axis's tick marks at each series slot's edge, or none
     * (`NormalizedChartSeriesAxis.ticks`).
     */
    readonly drawsBar3DSeriesTicks: boolean;
    /**
     * Whether a scatter or bubble chart draws its data table (`showDataTable`), which the renderers do not draw, so it
     * is rejected, or none (`NormalizedChart.dataTable`).
     */
    readonly drawsScatterDataTable: boolean;
    /**
     * How a scatter or bubble chart's automatic x axis is scaled: to its x values, or as a value axis, 0 included, in
     * the steps `room` fits along the plot's width before its labels, counted as `count` says
     * (`NormalizedChartCatAxis.xScale.stepRoom` and `padding`).
     */
    readonly scatterXAxisScale: { readonly kind: "xValues" } | { readonly kind: "valueAxis"; readonly room: { readonly label: "height" | "width"; readonly perStep: number; readonly rounding: number }; readonly count: "bounds" | "range" };
    /**
     * Where a pie's labels go when PptxGenJS writes no `<c:dLblPos>` (dataLabelPosition unset, or one it drops):
     * "bestFit" near the rim, or "ctr" at mid-radius.
     */
    readonly pieUnsetLabelPosition: "bestFit" | "ctr";
    /** Whether a combo chart's legend lists its area series first, or every series in call order (`NormalizedChart.legendListsAreasFirst`). */
    readonly comboLegendListsAreasFirst: boolean;
    /**
     * Whether a horizontal combo chart (its bar type's barDir `bar`) draws its lines as on a column chart over the same
     * plot, the categories across and the primary value axis's scale up, or along the bars, the values across
     * (`NormalizedChart.linesAcrossHorizontalBars`, #696).
     */
    readonly horizontalComboLinesAcross: boolean;
    /**
     * Whether a combo chart whose first type is bar keeps its categories between the tick marks, though PptxGenJS writes
     * `<c:crossBetween val="midCat"/>` on a combo with an area type, or puts them on the ticks (`NormalizedChart.categoriesOnTicks`).
     */
    readonly barComboKeepsCategoriesBetweenTicks: boolean;
    /** How wide a pie's outEnd label may be before it wraps (`NormalizedChart.outsidePieLabelWidth`); undefined: it never wraps. */
    readonly outsidePieLabelWidth: NormalizedChart["outsidePieLabelWidth"];
    /**
     * Whether a category axis prints a label every `catAxisLabelFrequency` categories (`<c:tickLblSkip>`), or every
     * label (`NormalizedChartCatAxis.labelSkip`).
     */
    readonly readsCategoryLabelSkip: boolean;
    /**
     * Whether a radar chart with date categories labels a spoke every `catAxisMajorUnit` and rejects `catAxisMinVal` and
     * `catAxisMaxVal`, or labels every spoke and ignores the bounds (`NormalizedChartCatAxis.labelSkip`).
     */
    readonly radarReadsDateAxisScale: boolean;
    /**
     * Whether date serials with a number format (`catLabelFormatCode` "0", "General") lie on a time line as with a date
     * format (`dateSlots`), or stay text categories, one a slot, `catAxisMajorUnit` labelling every nth
     * (`NormalizedChartCatAxis.labelSkip`) and the time units and catAxisMinVal and catAxisMaxVal changing nothing.
     */
    readonly numberSerialsOnTimeLine: boolean;
    /** The time unit of a date axis's `catAxisMinorUnit` without `catAxisMinorTimeUnit`: days, or the base unit (`dateSlots.minorTicks`). */
    readonly dateAxisMinorTimeUnit: "days" | "baseUnit";
    /**
     * How text categories without `catAxisLabelFrequency` or `catAxisLabelRotate` label their axis: level, each label,
     * or turned and thinned to fit the plot as the target does (`NormalizedChartCatAxis.automaticLabels`).
     */
    readonly categoryAxisAutomaticLabels:
        | { readonly kind: "asDrawn" }
        | {
              readonly kind: "fitted";
              readonly plotBand: { readonly pt: Pt; readonly em: number };
              readonly sideLegend: NormalizedChartSideLegendRoom;
              readonly turn45Em: number;
              readonly turn90Em: number;
              readonly turnedLength: NormalizedChartTurnedLabelLength;
          };
    /**
     * How a daily date axis without `catAxisMajorUnit` labels its slots: every slot, or the major unit and angle the
     * target fits to the plot (`dateSlots.automaticLabels`): `dayUnits` and `monthUnits` are the steps it may take, each
     * up to its D bound (`monthUnits` up to their days, `daysPerMonth` each), and `crowded` the 7-day step's fallback.
     * A base unit in `slotBaseUnits` takes every k slots for the least k that reaches D; a `catAxisMajorTimeUnit` in
     * `majorTimeUnits` (without `catAxisMajorUnit`) keeps a daily axis's steps in that unit: months, or for days the
     * `dayUnits` and then whole weeks from two, each up to its days. A horizontal bar chart's daily axis takes those day
     * and week steps along the plot's height, its label `horizontalBarLabelHeightEm` font sizes tall. A second value
     * axis narrows the plot by its widest label and `secondaryAxisPt`. A bar3D chart's daily axis takes the day and
     * month steps along the floor's front edge, its label `bar3DLabelHeightEm` font sizes tall. Turned labels stand at
     * 45° from a spacing of `turn45Heights` label heights, a bar3D chart's from `bar3DTurn45Heights`, else at 90°. With
     * `catAxisMajorTimeUnit` "days" on a plot's width, each day or week step of n days takes up to n / `daysUnitRoom`.
     */
    readonly dateAxisAutomaticLabels:
        | { readonly kind: "everySlot" }
        | {
              readonly kind: "fitted";
              readonly plotBand: { readonly pt: Pt; readonly em: number };
              readonly sideLegend: NormalizedChartSideLegendRoom;
              readonly labelHeightEm: number;
              readonly turn45Heights: number;
              readonly turnedLength: NormalizedChartTurnedLabelLength;
              readonly levelLines: number;
              readonly dayUnits: readonly { readonly days: number; readonly upTo: number; readonly crowded?: { readonly spacingPt: Pt; readonly labelPt: Pt } }[];
              readonly monthUnits: readonly number[];
              readonly daysPerMonth: number;
              readonly slotBaseUnits: readonly ("months" | "years")[];
              readonly majorTimeUnits: readonly ("months" | "days")[];
              readonly horizontalBarLabelHeightEm: number;
              readonly bar3DLabelHeightEm: number;
              readonly bar3DTurn45Heights: number;
              readonly daysUnitRoom: number;
              readonly secondaryAxisPt: Pt;
          };
    /**
     * A data table's columns on a date axis: a time-line slot wide from the plot's left, the axis labels dropped, or the
     * plot's width shared by the categories under the axis labels (`NormalizedChartDataTable.dateColumns`).
     */
    readonly dateAxisDataTableColumns: "slots" | "categories";
    /**
     * Whether a bar3D depth axis prints a series name every `serAxisLabelFrequency` series (`<c:tickLblSkip>`), or
     * every name (`NormalizedChartSeriesAxis.labelSkip`).
     */
    readonly readsSeriesLabelSkip: boolean;
    /**
     * Whether a data table prints its values in `dataTableFormatCode` (the values' `<c:numCache>` format), or in its
     * series' data-label format (`NormalizedChartDataTable.valueFormatCode`).
     */
    readonly readsDataTableFormatCode: boolean;
    /**
     * Whether every line series of a combo chart is smoothed as its first line type's `lineSmooth` says (each type's
     * `<c:smooth>`), or each as its own type's (`NormalizedChartSeries.style.lineSmooth`).
     */
    readonly comboLineSmoothFromFirstLineType: boolean;
    /**
     * How a combo chart type with `secondaryCatAxis` draws its category axis (`catAxes[1]`, its own `<c:catAx>`): its
     * labels in a `row` of their own beside the primary ones and its title after the primary title, or `overlay`ing the
     * primary labels with its title above the plot area; and whether the type's series run along that axis
     * (`seriesFollowAxis`: reversed with its `maxMin`), or along the primary one.
     */
    readonly secondaryCategoryAxis: { readonly placement: "row" | "overlay"; readonly seriesFollowAxis: boolean };
    /**
     * Whether a value axis divides its labels by `valAxisDisplayUnit` and prints the unit's name for
     * `valAxisDisplayUnitLabel` (`<c:dispUnits>`), or prints the values as they are (`NormalizedChartValueAxis.displayUnit`).
     */
    readonly readsValueAxisDisplayUnits: boolean;
    /**
     * Whether a chart's data table draws its borders and legend keys as `showDataTableHorzBorder`, `VertBorder`,
     * `Outline` and `Keys` say, or the text alone (`NormalizedChartDataTable`).
     */
    readonly drawsDataTableBorders: boolean;
    /**
     * How a combo chart's percent-stacked bars (`<c:grouping val="percentStacked"/>` on its bar element) stack
     * (`NormalizedChartSeries.stack`): by value, as `stacked` bars, or each as its share of its category, a fraction of
     * 1 on the axis it shares with the other types (`shareStacked`).
     */
    readonly comboPercentBarStack: "stacked" | "shareStacked";
    /**
     * Whether a bestFit pie label that does not fit in its slice of the first, small ring shrinks the ring, as an
     * outside label does (`NormalizedChart.bestFitLabelsShrinkPie`), or the ring keeps its full size.
     */
    readonly bestFitLabelsShrinkPie: boolean;
};

/** Every rendering target by the name the `target` option takes. A new target is one file here and one entry below. */
export const RENDERING_TARGETS = Object.freeze({
    libreoffice: LIBREOFFICE,
    powerpoint: POWERPOINT,
});
export type RenderingTarget = keyof typeof RENDERING_TARGETS;

/** `PuppeteerGen` without a `target`: the LibreOffice rendering that existing decks and the visual reference use. */
export const DEFAULT_RENDERING_TARGET: RenderingTarget = "libreoffice";

/** The core spec API (`@pdflapas/pptxgenjs/core`) without a `target`: PowerPoint's rendering (#459). */
export const CORE_RENDERING_TARGET: RenderingTarget = "powerpoint";
