import type { Inches, Pt, Px } from "./units";

declare const color: unique symbol;

/**
 * A color that is safe to write into CSS or SVG as is. Only the PptxGenJS color normalizer (`colorToCSS`) makes one,
 * in exactly these forms: `#RRGGBB` (the caller's six hex digits, case kept), `rgba(r, g, b, a)` (channels 0 to 255,
 * alpha in 0 to 1, below 1) for a color with transparency, or `transparent`. Type-only: the JSON holds a plain string.
 */
export type CssColor = string & { readonly [color]: "css-color" };

declare const dataUri: unique symbol;

/**
 * A resolved image source, `data:image/…;base64,…`: the only image source the HTML profile writes as `src`. Only the
 * PptxGenJS image normalizer (`imageDataUri`, `dataUri`) and its check on what `resolveImage` returns make one.
 * Type-only: the JSON holds a plain string.
 */
export type DataUri = string & { readonly [dataUri]: "data-uri" };

/** A page size as callers write it, in plain inches: what the public API takes. */
export type PageSizeInput = {
    width: number;
    height: number;
    name: string;
};

/** A page size in the model: checked, in branded inches. Assignable to PageSizeInput, so it can be passed back in. */
export type PageSize = {
    width: Inches;
    height: Inches;
    name: string;
};

export type ComponentValue = null | boolean | number | string | ComponentValue[] | { [key: string]: ComponentValue };
export type ComponentProps = { [key: string]: ComponentValue };

/** Names and versions are application-owned contracts, independent of document schema versions. */
export type ComponentInput = {
    type: string;
    version: number;
    props: ComponentProps;
};

export type Coord = number | `${number}%`;

/** The object's frame on the slide, from the slide's top left corner. */
export type NormalizedGeometry = {
    x: Px;
    y: Px;
    width?: Px;
    height?: Px;
};

export type NormalizedFill = {
    visible: boolean;
    color: CssColor;
};

export type NormalizedLine = {
    visible: boolean;
    color: CssColor;
    width: Px;
    style: "solid" | "dashed" | "dotted";
    dashArray?: string;
    beginArrow?: "none" | "arrow" | "diamond" | "oval" | "stealth" | "triangle";
    endArrow?: "none" | "arrow" | "diamond" | "oval" | "stealth" | "triangle";
    /** Resolved head outlines: closed SVG path data (px) with the line end at the origin and +x pointing out of the line, filled in the line color. */
    beginHeadPath?: string;
    endHeadPath?: string;
};

export type NormalizedShadow = {
    visible: boolean;
    color: CssColor;
    blur: Px;
    offsetX: Px;
    offsetY: Px;
    inset: boolean;
};

export type NormalizedTransform = {
    rotation: number;
    flipH: boolean;
    flipV: boolean;
    opacity: number;
};

export type NormalizedObjectStyle = {
    geometry: NormalizedGeometry;
    transform: NormalizedTransform;
    fill?: NormalizedFill;
    line?: NormalizedLine;
    shadow?: NormalizedShadow;
    objectName: string;
    /**
     * Review comments on the object, one line each (no line break), written into the PDF as text annotations (sticky
     * notes) over the object's box: `data-pdf-comment` (docs/HTML_PROFILE.md, Slide objects). The blackline puts each
     * change there.
     */
    comments?: readonly string[];
    /**
     * `true`: the object is meant to overlap others, so layoutWarnings() reports no `overlap` for it (docs/SNAPSHOTS.md).
     * It never reaches the HTML or the PDF. Omitted: checked.
     */
    allowOverlap?: true;
    /** The core spec `id` of the object (`data-spec-id`); absent without one. A paginated table's pages share it. */
    id?: string;
};

/**
 * How a text box's lines run (docs/HTML_PROFILE.md, Text): `vertical` and `vertical270` turn every glyph with the text
 * area; `eastAsianVertical` (`eaVert`) and `mongolianVertical` (`mongolianVert`) turn Latin glyphs a quarter clockwise and
 * keep East Asian ones upright, the first line at the right and at the left; `stacked` puts upright characters one per line;
 * `stackedColumns` and `stackedColumnsRightToLeft` stack upright characters in columns, left to right and right to left.
 */
export type NormalizedTextDirection = "horizontal" | "vertical" | "vertical270" | "eastAsianVertical" | "mongolianVertical" | "stacked" | "stackedColumns" | "stackedColumnsRightToLeft";

/** A decoration band in em of the run's font size. */
export type NormalizedUnderlineBand = {
    /** The band's top above the baseline, negative below (the sign of `post.underlinePosition`). */
    position: number;
    /** Its height, above 0. */
    thickness: number;
};

/**
 * One piece of an underline or strike, in thicknesses T of its band, measured down from the band's top
 * (docs/HTML_PROFILE.md, `data-underline`).
 */
export type NormalizedDecorationPiece =
    /** A straight stripe `height` tall from `top`, cut into `dashes` (on, off, on, ... lengths) from its start when given. */
    | { kind: "line"; top: number; height: number; dashes?: readonly number[] }
    /**
     * A wave stroked `stroke` px wide around the line `centre` down: cubic half-waves `halfPeriod` long, each with its
     * first control point on its start and its second at its middle, `amplitude` off the line, the first toward the baseline.
     */
    | { kind: "wave"; centre: number; amplitude: number; halfPeriod: number; stroke: number }
    /**
     * A zigzag of 45-degree slopes filling the band from `top`, `height` tall, its line `thickness` px tall, or with
     * `thicknessUnit` "band" `thickness` thicknesses T of the band it is drawn around (a line's shared band where the
     * run takes it).
     */
    | { kind: "zigzag"; top: number; height: number; thickness: number; thicknessUnit?: "band" };

/** An underline or strike: its pieces around a band. */
export type NormalizedDecorationShape = {
    /** Omitted: the face's own band, its `post` underline or OS/2 strikeout (the bold face's when bold). */
    band?: NormalizedUnderlineBand;
    pieces: readonly NormalizedDecorationPiece[];
};

export type NormalizedTextDecoration = {
    underline: boolean;
    /** The CSS `text-decoration-style` closest to the underline's shape, for a browser's own drawing. */
    underlineStyle: "solid" | "double" | "dashed" | "dotted" | "wavy";
    underlineColor?: CssColor;
    /** The underline's geometry; omitted: a solid line on the face's `post` band. */
    underlineShape?: NormalizedDecorationShape;
    /** Its band is its line's: the bands of the line's underlines that have this, averaged by their widths. */
    underlineLineBand?: boolean;
    /**
     * The grid the line's averaged band thickness is rounded to, at least one step, and then each straight piece's height,
     * up (keeping its edge at the band's foot when it reaches it, its top otherwise); omitted: none.
     */
    underlineLineGrid?: Px;
    /**
     * The pieces the underline takes in place of `underlineShape`'s on a line that starts with East Asian text (its first
     * `underlineLineBand` run has `underlineEastAsianStart`), their straight pieces' heights rounded down to
     * `underlineLineGrid` instead, at least one step, keeping their tops; omitted: the same shape on every line.
     */
    underlineEastAsianPieces?: readonly NormalizedDecorationPiece[];
    /** The run's text starts with an East Asian character, spaces aside: a line it starts takes `underlineEastAsianPieces`. */
    underlineEastAsianStart?: true;
    strike: boolean;
    doubleStrike: boolean;
    /** The strike's geometry; omitted: a solid line on the face's OS/2 strikeout band. */
    strikeShape?: NormalizedDecorationShape;
    /** The strike leaves out the spaces that hang past the end of a line the text wraps after; omitted: it crosses them. */
    strikeTrim?: true;
    /** The grid the strike's band top lies on, from the text block's top, its baseline and offset each rounded to it; omitted: none. */
    strikeGrid?: Px;
};

export type NormalizedTextLink = {
    href: string;
    tooltip?: string;
    slide?: number;
};

/**
 * A piece of a word (`NormalizedTextRun.wordCharacterSpacing`): its length in code points and its letter-spacing in px.
 * The length counts no break marker (U+200B, U+2060): a marker goes with the piece before it.
 */
export type NormalizedWordPiece = {
    characters: number;
    spacing: Px;
};

export type NormalizedTextRun = {
    text: string;
    fontFace: string;
    /** Faces a character `fontFace` lacks is drawn in, the first that has it, before the renderer's own fallback; omitted: only the renderer's. */
    fallbackFaces?: readonly string[];
    fontSize: Px;
    /**
     * The size in px its glyphs are drawn at when a target draws them at another size than it lays them out at
     * (PowerPoint: `fontSize` on a 1/600 in grid); `wordCharacterSpacing` and `characterSpacing` already keep the
     * advances at `fontSize`'s. Omitted: `fontSize`.
     */
    drawnFontSize?: Px;
    color: CssColor;
    bold: boolean;
    italic: boolean;
    decoration: NormalizedTextDecoration;
    /** What the run asked for; `fontSize` and `baselineOffset` already hold the resulting size and shift. */
    verticalAlign: "baseline" | "sub" | "super";
    /** Baseline shift in px, positive up. */
    baselineOffset: Px;
    /** Extra advance after each character in px: `charSpacing`, plus on the PowerPoint target its advance grid's rounding. */
    characterSpacing: Px;
    /**
     * The extra advance in px inside each word of `text`, in order, in place of `characterSpacing`, which then spaces
     * only its spaces and tabs: the PowerPoint target's advance grid word by word. A word is a stretch of `text`
     * without a space (U+0020) or tab. A word split at its kern pairs (PowerPoint kerns each pair on its own left
     * glyph), at its glyphs' device positions (`devicePieces`) or after each Han or full-width character has its pieces
     * instead, in order, together covering the word. Omitted: `characterSpacing` spaces every character.
     */
    wordCharacterSpacing?: readonly (Px | readonly NormalizedWordPiece[])[];
    /**
     * `true`: the pieces of its words (`wordCharacterSpacing`) put each glyph at the target's device position
     * (PowerPoint's 600 dpi positions inside a word, `glyphPositions: "device"`), so a word is often several pieces; the
     * HTML writes each word of several pieces as one word span with `data-pieces`. Omitted: a word span per piece.
     */
    devicePieces?: true;
    /**
     * The extra advance in px on each stretch of spaces between words of `text` (a tab ends one), in order, in place
     * of `characterSpacing`: the PowerPoint target's pairs kerned on a space (Arial's " T") and spaces ending off its grid,
     * with `wordCharacterSpacing`.
     * Omitted: `characterSpacing` spaces them.
     */
    spaceCharacterSpacing?: readonly Px[];
    /** `false`: drawn without the font's pair kerning (PowerPoint: below the run's `kern` size, or kerned through its letter-spacing); omitted: kerned. */
    kerning?: false;
    /** On a bold run: the stroke width, as a fraction of `fontSize`, that emboldens a face with no bold; omitted: the renderer's own. */
    syntheticBold?: number;
    /** On an italic run: the shear that slants a face with no italic (x per unit of height); omitted: the renderer's own. */
    syntheticItalic?: number;
    /**
     * On a run whose text has U+2011: "hyphen-minus" draws it with the face's U+002D glyph, "hyphen" as U+2010 (from the
     * first face that has it), both still unbreakable; omitted: as any character.
     */
    nonBreakingHyphen?: "hyphen-minus" | "hyphen";
    /**
     * On a run whose text is one keycap with U+FE0F (`1️⃣`, `#️⃣`, `*️⃣`): drawn as this ring around its base character,
     * in `color`, instead of as text; omitted: as text. Down a column stacked by ink (the PowerPoint target, #740) the
     * keycap is two runs, its base and U+FE0F, then its U+20E3 alone, a square with no base (NormalizedKeycap.base).
     */
    keycap?: NormalizedKeycap;
    /**
     * In stacked columns: the run's cells across a column, in px, `height` wide with its underline baseline `baseline`
     * from the column's right side. A column is as wide as the largest `baseline` plus the largest `height - baseline`
     * of the runs it holds, its trailing spaces' too (and the paragraph's last column the mark's, `lineBox.markHeight`),
     * with that baseline (#740, #746).
     */
    columnCell?: { height: Px; baseline: Px };
    /**
     * In an `eastAsianVertical` or `mongolianVertical` box with East Asian text, on a target that places such glyphs by
     * their faces' win metrics (`RenderingTargetProfile.winVerticalGlyphs`): how far its glyphs move from where the HTML
     * profile's central placement puts them, in px, `x` toward the line's over side (right) and `y` down the line. On a
     * spaced line of an `eastAsianVertical` box without East Asian text, `x` moves them from the alphabetic baseline.
     * `decorationX`, on a run with an underline or strike: where its decorations go in place of `x` and `y`, their
     * baseline moved that far toward the line's over side from the central placement, to its drawing face's own win
     * baseline, and not moved along the line; the renderers move a line's underlines to the lowest of its runs'.
     * With `syntheticItalic`, the run's upright glyphs lean along the line about their advance's left edge, and
     * `italicPivot` says how far, in px toward the over side, the central placement puts their em boxes' centre from
     * that of the run's face's line pair: the drawing face's (ascent - descent) / 2 less the run's face's.
     */
    verticalShift?: { x: Px; y: Px; decorationX?: Px; italicPivot?: Px };
    highlight?: CssColor;
    /**
     * With `highlight`, on a target that draws it as a band (`RenderingTargetProfile.highlightBand`): the band along each
     * of the run's segments, in em of its font size about its decorations' baseline (`verticalShift.decorationX`), its
     * top `position` above it; omitted, the highlight fills the run's line box as its face states it.
     */
    highlightBand?: NormalizedUnderlineBand;
    outline?: { color: CssColor; width: Px };
    glow?: NormalizedShadow;
    shadow?: NormalizedShadow;
    language: string;
    link?: NormalizedTextLink;
    softBreakBefore: boolean;
};

/** A keycap drawn as one glyph: lengths in em of the run's `fontSize`. */
export type NormalizedKeycap = {
    /** Its advance. */
    advance: number;
    /** A square outline, `size` wide and tall outside, `stroke` thick, its left edge `left` after the keycap's start and its bottom `descent` below the baseline. */
    ring: { left: number; descent: number; size: number; stroke: number };
    /**
     * The base character drawn in `fontFace` at `fontWeight` (CSS), `size` em, centred on the ring, its baseline `rise`
     * above the run's; omitted on a run of U+20E3 alone, whose ring is the keycap's square (#740).
     */
    base?: { fontFace: string; fontWeight: number; size: number; rise: number };
};

export type NormalizedTextBullet = {
    kind: "bullet" | "number";
    marker: string;
    indent: Px;
    level: number;
    start: number;
    numberType?: string;
    /**
     * Stacked in columns: `letterSpacing` (px) steps each marker character down its cell as the first run's characters
     * step theirs, and the first column's text starts `textStart` px along the column after the marker's start (marL +
     * indent): the hanging indent, or the marker's cells where they reach further. Absent otherwise.
     */
    column?: { letterSpacing: Px; textStart: Px };
};

export type NormalizedTextParagraph = {
    runs: NormalizedTextRun[];
    align: "left" | "center" | "right" | "justify";
    /** With `align: "justify"`: `"inter-word"` widens only a line's spaces (CSS `text-justify`); absent, the renderer's `auto`. */
    textJustify?: "inter-word";
    /**
     * With `align: "justify"`: `"justify"` justifies the last line too (CSS `text-align-last`), and the lines a soft break
     * ends, as on the first part of a core flow's split paragraph, whose last line is not the paragraph's.
     */
    alignLast?: "justify";
    rtl: boolean;
    /**
     * Each line's height and its baseline's distance below the line top, in px (a font-independent line box, as the
     * target draws it). `markBaseline` replaces `baseline` on the paragraph's last line and `breakBaseline` on a line
     * that ends in a soft break (`softBreakBefore` on the next run); absent, those lines use `baseline` too. In stacked
     * columns each run's `columnCell` sizes the columns that hold it: `height` and `baseline` are the narrowest of those
     * cells, which every column reaches, and `markHeight` and `markBaseline` the paragraph mark's cell, which its last
     * column also holds; absent, they are `height` and `baseline`. `baseline` is the underline baseline from a column's
     * right side, and `cellRoom` how far each character's cell starts above its glyph's advance (the box's top padding
     * holds it). `columnShift` moves the characters of every column and their underline that far right of the column's
     * middle (negative: left) without moving the columns, and `wrapShift` moves those of every column but the
     * paragraph's last that much further. `shrink` says how a shrink level (`NormalizedTextBox.fit`) moves the line
     * (HTML profile, Text): `fixed`, a height that does not follow the font, and `bottom` keep the part below each
     * baseline at the line's bottom; `top` keeps the baseline at most `share` of the new line down; absent, `top` with
     * a share of 1. `baselineGrid`: each line's baseline goes on this grid, its line's top's distance from the text
     * block's top plus its baseline rounded to whole steps (horizontal text); absent, each baseline is where it says.
     */
    lineBox: {
        height: Px;
        baseline: Px;
        markBaseline?: Px;
        breakBaseline?: Px;
        baselineGrid?: Px;
        markHeight?: Px;
        cellRoom?: Px;
        columnShift?: Px;
        wrapShift?: Px;
        shrink?: { kind: "fixed" } | { kind: "bottom" } | { kind: "top"; share: number };
    };
    /**
     * Adjacent spaces collapse to the larger (CSS margins); a producer that wants them added moves the space after here.
     * In stacked columns both lie across the columns, before the paragraph's first column and after its last in the
     * order the columns run.
     */
    spaceBefore: Px;
    /** 0 on a text box's last paragraph: PowerPoint and LibreOffice leave its space after out of the text height. */
    spaceAfter: Px;
    /** Explicit stops, `position` in px from the text area's left edge, in increasing order. */
    tabStops: ReadonlyArray<{ position: Px; alignment: "left" | "right" | "center" | "decimal" }>;
    /** Spacing of the default stops after the last explicit one, in px. */
    defaultTabStop: Px;
    bullet?: NormalizedTextBullet;
    /** Without a bullet: where every line starts, in px from the text area's left edge; absent, 0. */
    marginLeft?: Px;
    /**
     * The faces a line that starts inside a stretch of held fallback faces draws its first characters in, where the
     * target picks a fallback face again at each line start (NormalizedLineStartFaces); absent: none.
     */
    lineStartFaces?: readonly NormalizedLineStartFaces[];
    /**
     * Where the target sets each line's baseline from the faces drawn on that line (NormalizedLineExtents): every line
     * then takes it in place of `lineBox.baseline`, `markBaseline` and `breakBaseline`; absent: those.
     */
    lineExtents?: NormalizedLineExtents;
    /** The core spec `id` of the paragraph (`data-spec-id`); absent without one. */
    id?: string;
};

/** A line's reach above and below its baseline, in px. */
export type NormalizedExtent = { readonly ascent: Px; readonly descent: Px };

/**
 * A line's baseline from what it holds: `stretches` cover the paragraph's text in order (its runs' text, a keycap run's
 * counting none), `length` code points each, with the extent of the face that draws them; `mark` is the paragraph
 * mark's, which its last line also holds, and `softBreak` a soft break's, which the line it ends holds. A line whose
 * largest ascent and largest descent are a `baselines` entry's has that entry's `baseline` px below its top.
 */
export type NormalizedLineExtents = {
    readonly stretches: readonly (NormalizedExtent & { readonly length: number })[];
    readonly mark?: NormalizedExtent;
    readonly softBreak?: NormalizedExtent;
    readonly baselines: readonly (NormalizedExtent & { readonly baseline: Px })[];
};

/**
 * A line that starts at code point `start` of the paragraph's text (its runs' text in order, a keycap run's counting
 * none) draws its characters from there in `faces`, in order: each face, put first in its characters' runs' fallback
 * faces, for its `length` code points, moved by its `shift` (px right and down, past its run's own place) where the
 * target places an upright glyph by its drawing face's metrics (`RenderingTargetProfile.winVerticalGlyphs`), and
 * reaching `extent` on that line in place of their `lineExtents` stretches' (every pair has one or none does). The
 * characters after them keep their runs' faces.
 */
export type NormalizedLineStartFaces = {
    readonly start: number;
    readonly faces: readonly { readonly face: string; readonly length: number; readonly shift?: { readonly x: Px; readonly y: Px }; readonly extent?: NormalizedExtent }[];
};

export type NormalizedTextBox = {
    paragraphs: NormalizedTextParagraph[];
    /** Top, right, bottom and left insets; stacked in columns, the bottom one goes below 0 where the columns run past it. */
    margin: [Px, Px, Px, Px];
    verticalAlign: "top" | "middle" | "bottom";
    wrap: boolean;
    fit: "none" | "shrink" | "resize";
    direction: NormalizedTextDirection;
    rtl: boolean;
    /**
     * Right and down, px, the text's underlines and strikes lie from where its glyphs put them: the target draws the
     * glyphs moved by a stretch that leaves the decorations where they were (textStretchInches). Omitted: 0 0.
     */
    decorationShift?: [Px, Px];
};

export type NormalizedTableBorder = {
    visible: boolean;
    color: CssColor;
    width: Px;
    style: "solid" | "dashed";
    /** SVG stroke-dasharray in px for a dashed border, resolved from the DrawingML preset dash. */
    dashArray?: string;
};

export type NormalizedTableCell = {
    text: NormalizedTextBox;
    colspan: number;
    rowspan: number;
    fill?: NormalizedFill;
    borders: [NormalizedTableBorder, NormalizedTableBorder, NormalizedTableBorder, NormalizedTableBorder];
    /** The core spec `id` of the cell (`data-spec-id`); absent without one. */
    id?: string;
};

export type NormalizedTableRow = {
    height?: Px;
    cells: NormalizedTableCell[];
    /**
     * The core spec `id` of the row (`data-spec-id`); absent without one. A row a paginated table splits across pages,
     * or repeats as a header, keeps it on each.
     */
    id?: string;
};

export type NormalizedTable = {
    width: Px;
    height?: Px;
    columns: Px[];
    rows: NormalizedTableRow[];
    /**
     * Px a row without a height (when the table has none either) is taller than its tallest cell's text and
     * margins, as free space of each cell's text area, where the cell's vertical anchor places the text.
     */
    contentRowSlack?: Px;
};

/** `contain`/`cover`: the image's box inside the object's frame; `crop`: the whole image's size and the offset of the part the frame shows. */
export type NormalizedImageSizing = { type: "stretch" } | { type: "contain" | "cover"; x: Px; y: Px; width: Px; height: Px } | { type: "crop"; offsetX: Px; offsetY: Px; width: Px; height: Px };

export type NormalizedImageLink = {
    href: string;
    tooltip?: string;
    slide?: number;
};

/** A `data` image is inlined at normalization; a `path` or `remote` one keeps the caller's string until `toHtml()` resolves it. */
export type NormalizedImageSource = { source: DataUri; sourceKind: "data" } | { source: string; sourceKind: "path" | "remote" };

export type NormalizedImage = NormalizedImageSource & {
    sizing: NormalizedImageSizing;
    rounding: boolean;
    opacity: number;
    altText: string;
    link?: NormalizedImageLink;
};

export type NormalizedShapeLink = {
    href: string;
    tooltip?: string;
    slide?: number;
};

export type NormalizedShapeGeometry =
    | { kind: "rect"; radius: Px }
    | { kind: "ellipse" }
    | { kind: "line"; inverse: boolean }
    | {
          kind: "path";
          data: string;
          transform?: string;
          faces?: ReadonlyArray<{ data: string; fillModifier?: "darken" | "darkenLess" | "lighten" | "lightenLess" }>;
          outlineData?: string;
      };

export type NormalizedShape = {
    name: string;
    width: Px;
    height: Px;
    geometry: NormalizedShapeGeometry;
    textInsets?: [Px, Px, Px, Px];
    link?: NormalizedShapeLink;
};

export type NormalizedChartType = "area" | "bar" | "bar3D" | "bubble" | "doughnut" | "line" | "mixed" | "pie" | "radar" | "scatter";

export type NormalizedChartSeries = {
    type: NormalizedChartType;
    name: string;
    labels: string[];
    values: number[];
    sizes?: number[];
    colorIndex: number;
    varyColors: boolean;
    valueAxisIndex: 0 | 1;
    /** Whether the series runs along the secondary category axis (its orientation, `secondaryCatAxis`); absent: the primary. */
    onSecondaryCategoryAxis?: boolean;
    /**
     * How the series stacks with the other series of its type on its value axis (its chart element's `<c:grouping>`);
     * `shareStacked`: each value as its share of the category's total, a fraction of 1 on the axis's own scale.
     * Absent: it is drawn on its own.
     */
    stack?: "stacked" | "percentStacked" | "shareStacked";
    /** Each point's fill in place of the series color (a `<c:dPt>` without a fill); absent: the series color. */
    automaticPointFill?: CssColor;
    /** Each point's outline color, by point index (a `<c:dPt>` `<a:ln>`); absent: no outline. */
    pointLineColors?: CssColor[];
    /** The series' own data labels (a combo chart's chart type options); absent: the chart's. */
    dataLabels?: NormalizedChartDataLabels;
    /** Each point's own fill, by point index (a filled `<c:dPt>`), when `varyColors` is set; absent: the chart's colors. */
    pointFills?: CssColor[];
    /** The series' own fill opacity, outline, line and markers (a combo chart type's own options); absent: the chart's. */
    style?: NormalizedChartSeriesStyle;
    /** Its markers' fill, where it is not the line's color (a combo chart's line type); absent: the series color. */
    markerFill?: CssColor;
};

/** How a series is filled, outlined and lined, with the same meaning as the chart's fields of the same names. */
export type NormalizedChartSeriesStyle = {
    colorOpacity: number;
    dataBorder?: { color: CssColor; width: Pt };
    lineSmooth: boolean;
    lineSymbol: "circle" | "dash" | "diamond" | "dot" | "none" | "square" | "triangle";
    lineSymbolSize: Pt;
    lineSymbolLineColor?: CssColor;
    lineSymbolLineSize: Pt;
    lineSize: Pt;
};

/**
 * PowerPoint's padded automatic scale of an axis (`paddedAxisScale` in `@pdflapas/pptxgenjs`): `ratio` of the data's
 * range pads each automatic bound that is not 0, the padded range takes at most `maxSteps` steps, a value axis far from
 * 0 drops its minimum half the range toward it (`dropsHalfRange`), a bubble chart's data widens by `bubbleRoom` of its
 * range on each side, and the steps the labels have room for count between the rounded bounds or over the padded range.
 */
export type NormalizedChartAxisPadding = { ratio: number; maxSteps: number; dropsHalfRange: boolean; bubbleRoom: number; count: "bounds" | "range" };

export type NormalizedChartValueAxis = {
    minimum: number;
    maximum: number;
    hidden: boolean;
    showTitle: boolean;
    title: string;
    titleColor: CssColor;
    titleFontFace: string;
    titleFontSize: Pt;
    titleRotate?: number;
    labelColor: CssColor;
    labelFontFace: string;
    labelFontSize: Pt;
    labelBold: boolean;
    labelItalic: boolean;
    labelRotate: number;
    labelPosition: "none" | "low" | "high" | "nextTo";
    labelFormatCode: string;
    lineColor: CssColor;
    lineWidth: Pt;
    lineStyle: "solid" | "dash" | "dot";
    lineVisible: boolean;
    majorTickMark: "none" | "inside" | "outside" | "cross";
    minorTickMark: "none" | "inside" | "outside" | "cross";
    majorUnit?: number;
    /** Whether the axis runs from its maximum to its minimum (`valAxisOrientation: "maxMin"`); absent: minimum first. */
    reversed?: boolean;
    /**
     * On an axis without `majorUnit` or a log scale, whose step Office picks from the drawn length of the axis: the data's
     * low and high ends (on a bar3D chart, 0 included) and whether the caller set the minimum and the maximum; absent:
     * `minimum` to `maximum` as they are. `minimum` and `maximum` then hold the scale before that choice. On a bar3D
     * chart `labelHeightsPerStep` is how many label heights of drawn axis each step needs; absent: one. On a 2D chart
     * `stepRoom` sets the most steps, `floor(length / (perStep × label) + rounding)` between 2 and `maxIncrements`, where
     * `label` is the labels' height or the widest label's width, and `length` the plot's before its labels are laid out,
     * or the one `length` names (`NormalizedChartStepRoomLength`). Absent: the scale before that choice. `padding`: the
     * scale is PowerPoint's padded one over `low` to `high` (then the data's own ends, 0 not included), in the steps the
     * room fits, `length / (perStep × label) + rounding` or `length / (labelHeightsPerStep × label)`; absent: LibreOffice's.
     */
    automaticScale?: {
        low: number;
        high: number;
        fixedMinimum: boolean;
        fixedMaximum: boolean;
        labelHeightsPerStep?: number;
        /** On a bar3D chart, added to the steps the label heights fit (-1: the labels, one more than the steps, must fit); absent: 0. */
        labelHeightsRounding?: number;
        stepRoom?: { label: "height" | "width"; perStep: number; rounding: number; maxIncrements: number; length?: NormalizedChartStepRoomLength };
        padding?: NormalizedChartAxisPadding;
    };
    logScaleBase?: number;
    /**
     * Where the category axis crosses this axis, which is also where its unstacked bars and its areas start (the
     * category axis's `<c:crosses>` or `<c:crossesAt>`): at its minimum, its maximum or a value; absent: at 0, or the
     * bound nearer it.
     */
    categoryAxisCrossing?: { kind: "min" } | { kind: "max" } | { kind: "value"; value: number };
    /** What each label is divided by, and the unit's name printed by the axis when set (`<c:dispUnits>`); absent: none. */
    displayUnit?: { divisor: number; label?: string };
    gridLineColor: CssColor;
    gridLineWidth: Pt;
    gridLineStyle: "solid" | "dash" | "dot" | "none";
    gridLineCap: "flat" | "round" | "square";
};

/** The data labels of a chart or a series: what each label shows, where and in which text style. */
export type NormalizedChartDataLabels = {
    showValue: boolean;
    /** The category name, on pie and doughnut slices; a scatter point's own label (its series' `labels`). */
    showCategory: boolean;
    /** The series name; absent: not shown. */
    showSeriesName?: boolean;
    /** What joins the series name and the value (the rendering target's; a slice's fields each take a line); absent: ", ". */
    fieldSeparator?: string;
    /** Whether a bubble's value label prints its size in place of its y value; absent: the y value. */
    valueIsBubbleSize?: boolean;
    /** The share of the total, on pie and doughnut slices. */
    showPercent: boolean;
    position: "b" | "bestFit" | "ctr" | "inBase" | "inEnd" | "l" | "outEnd" | "r" | "t";
    valueFormat: string;
    percentFormat: string;
    color: CssColor;
    fontFace: string;
    fontSize: Pt;
    bold: boolean;
    italic: boolean;
    /** Whether each label is drawn on its series' color (`<c:dLbls><c:spPr>`); absent: on nothing. */
    seriesColorBackground?: boolean;
};

/** The category axis of a bar, line or area chart: its labels, title and gridlines. */
/**
 * A secondary category axis's labels and title, in its own row beside the primary labels (`row`) or over them
 * (`overlay`), as the target draws them.
 */
export type NormalizedChartSecondaryCatAxis = {
    showTitle: boolean;
    title: string;
    titleColor: CssColor;
    titleFontFace: string;
    titleFontSize: Pt;
    titleRotate?: number;
    labelColor: CssColor;
    labelFontFace: string;
    labelFontSize: Pt;
    labelBold: boolean;
    labelItalic: boolean;
    /** Whether the axis is deleted (`<c:delete>`): no labels or title. */
    hidden: boolean;
    labelPosition: "none" | "low" | "high" | "nextTo";
    /** `catAxisOrientation: "maxMin"`: the labels right to left. */
    reversed?: boolean;
    placement: "row" | "overlay";
};

export type NormalizedChartCatAxis = {
    showTitle: boolean;
    title: string;
    titleColor: CssColor;
    titleFontFace: string;
    titleFontSize: Pt;
    titleRotate?: number;
    labelColor: CssColor;
    labelFontFace: string;
    labelFontSize: Pt;
    labelBold: boolean;
    labelItalic: boolean;
    /** Whether the axis is deleted (`<c:delete>`): no line, ticks, labels or title; its gridlines stay. */
    hidden: boolean;
    /** Where the labels sit (`<c:tickLblPos>`): by the value axis's low or high end, next to the axis line, or nowhere. */
    labelPosition: "none" | "low" | "high" | "nextTo";
    /** Degrees clockwise. */
    labelRotate: number;
    /** Every how many categories a label is printed (`<c:tickLblSkip>`, where the target reads it); absent: each. */
    labelSkip?: number;
    /**
     * Text categories whose target fits their labels to the plot, which is `plotBand.pt` points and `plotBand.em` label
     * font sizes narrower than the chart: level where each label's widest word fits a category's width (wrapped at
     * spaces), else every kth label for the least k whose k categories are `turn45Em` label sizes wide (at 45°) or
     * `turn90Em` (at 90°), 45° taken first, and cut as `turnedLength` says. A left or right legend narrows that plot by
     * its widest name and `sideLegend.keyPt` points, `lineKeyPt` where it shows a line's key. Absent: each label level,
     * as drawn.
     */
    automaticLabels?: { plotBand: { pt: Pt; em: number }; sideLegend: NormalizedChartSideLegendRoom; turn45Em: number; turn90Em: number; turnedLength: NormalizedChartTurnedLabelLength };
    /** The number format of numeric categories (`catLabelFormatCode`); absent: the labels as text. */
    labelFormatCode?: string;
    /**
     * A date axis's time line (`catLabelFormatCode` on date serials): each slot's formatted label, empty between two
     * major units, and each category's slot, several categories sharing one where their dates do, before the first or
     * past the last outside `catAxisMinVal`..`catAxisMaxVal` (a line runs toward it, cut at the plot's edge). With a data
     * table, `categoryLabels` names each category by its date. `minorTicks`: each minor tick, in slots from the time
     * line's start. Absent: a slot per category.
     */
    dateSlots?: { labels: string[]; categorySlots: number[]; categoryLabels?: string[]; minorTicks?: number[]; automaticLabels?: NormalizedChartAutomaticDateLabels };
    /**
     * A scatter or bubble chart's x-axis bounds, step and minor step (`catAxisMinVal`, `catAxisMaxVal`, `catAxisMajorUnit`,
     * `catAxisMinorUnit`).
     * `stepRoom`: the axis scales as a value axis, 0 included, in the steps that fit along it (as
     * `NormalizedChartValueAxis.automaticScale.stepRoom`); absent: to its x values, not toward 0. `padding`: by PowerPoint's
     * padded scale, as `NormalizedChartValueAxis.automaticScale.padding`.
     */
    xScale?: { minimum?: number; maximum?: number; majorUnit?: number; minorUnit?: number; stepRoom?: { label: "height" | "width"; perStep: number; rounding: number; maxIncrements: number }; padding?: NormalizedChartAxisPadding };
    /** Whether the categories run from the last (`<c:orientation val="maxMin"/>`); absent: from the first. */
    reversed?: boolean;
    lineColor: CssColor;
    lineWidth: Pt;
    lineStyle: "solid" | "dash" | "dot";
    minorTickMark: "none" | "inside" | "outside" | "cross";
    /**
     * Where the value axis crosses this axis (the value axis's `<c:crosses>` or `<c:crossesAt>`): after the last
     * category, before the one at this 0-based index, or on a scatter or bubble chart's x axis at this x value; absent:
     * before the first (on an x axis, at 0 or the end nearer it).
     */
    valueAxisCrossing?: { kind: "max" } | { kind: "category"; index: number } | { kind: "value"; value: number };
    gridLineColor: CssColor;
    gridLineWidth: Pt;
    gridLineStyle: "solid" | "dash" | "dot" | "none";
    gridLineCap: "flat" | "round" | "square";
};

/** A bar3D chart's depth (series) axis: whether and how it names the series slots, and its title. */
export type NormalizedChartSeriesAxis = {
    hidden: boolean;
    /** Whether the first series is at the back (`<c:orientation val="maxMin"/>`). */
    reversed: boolean;
    /** Name every nth series only (`serAxisLabelFrequency`); absent: every series. */
    labelSkip?: number;
    /** The gridlines at the series slots' edges across the floor and up the side wall (`serGridLine`). */
    gridLineColor: CssColor;
    gridLineWidth: Pt;
    gridLineStyle: "solid" | "dash" | "dot" | "none";
    gridLineCap: "flat" | "round" | "square";
    /**
     * The outside tick marks at each series slot's edge beside the names (`<c:majorTickMark val="out"/>`, which PptxGenJS
     * always writes), in the axis line's color and width; absent where none are drawn.
     */
    ticks?: { color: CssColor; width: Pt };
    labelColor: CssColor;
    labelFontFace: string;
    labelFontSize: Pt;
    labelBold: boolean;
    labelItalic: boolean;
    showTitle: boolean;
    title: string;
    titleColor: CssColor;
    titleFontFace: string;
    titleFontSize: Pt;
    titleRotate?: number;
};

/**
 * How a value axis's step room measures the axis's length (`automaticScale.stepRoom.length`). "laidOut": a horizontal
 * axis's width less `edgePt` points and half its first label at the left and half its last at the right, or at the left
 * the category names plus `namesPt` points when they are wider. "band": a vertical axis's frame less its other bands and
 * less `pt` points and `em` category label font sizes.
 */
/**
 * A date axis without `catAxisMajorUnit` whose target picks its major unit and its labels' angle
 * (`dateSlots.automaticLabels`). The plot is `plotBand.pt` points and `plotBand.em` label font sizes narrower than the
 * chart, and a label `labelHeightEm` font sizes tall. With D = slots × label height / plot width, the axis takes the
 * first step whose `upTo` is at least D (the last past them all), labelling `slots` (indices into `dateSlots.labels`).
 * Its labels are level where the closest two are as far apart as the widest one wrapped at spaces into at most
 * `levelLines` lines, at 45° where that spacing is at least `turn45Heights` label heights, else at 90°. A step with `crowded`
 * gives way to the next where its labels would turn, are closer than `spacingPt` and wider on one line than `labelPt`,
 * and the next step's labels are level. A turned label is cut as `turnedLength` says, and a side legend narrows the plot
 * as `sideLegend` says (`NormalizedChartCatAxis.automaticLabels`). A second value axis narrows it by its widest label
 * and `secondaryAxisPt` points. A horizontal bar chart's axis (`along` "height") divides the drawn plot's height by
 * the slots instead, its labels level. A bar3D chart's axis (`along` "floor") divides the floor's front edge by the
 * slots, its labels level where the closest two are as far apart as the widest one is wide, else turned as above.
 */
export type NormalizedChartAutomaticDateLabels = {
    plotBand: { pt: Pt; em: number };
    sideLegend: NormalizedChartSideLegendRoom;
    secondaryAxisPt: Pt;
    along: "width" | "height" | "floor";
    labelHeightEm: number;
    turn45Heights: number;
    turnedLength: NormalizedChartTurnedLabelLength;
    levelLines: number;
    steps: { upTo: number; slots: number[]; crowded?: { spacingPt: Pt; labelPt: Pt } }[];
};

/**
 * How far an automatic category label turned θ (45° or 90°) may reach down: its length × sin θ plus `lineEm` label
 * sizes × cos θ at most `height` of the chart's height less `em` label sizes. A longer label keeps the words that fit,
 * else the first word's letters that fit, and an ellipsis.
 */
export type NormalizedChartTurnedLabelLength = { height: number; em: number; lineEm: number };

/** The room a left or right legend takes beside its names: `keyPt` points, `lineKeyPt` with a line's key. */
export type NormalizedChartSideLegendRoom = { keyPt: Pt; lineKeyPt: Pt };

export type NormalizedChartStepRoomLength = { kind: "laidOut"; edgePt: Pt; namesPt: Pt } | { kind: "band"; pt: Pt; em: number };

/**
 * The data table under a chart's plot area (`<c:dTable>`): a row of category names, then one row per series with its
 * name and its values in its data labels' format.
 */
export type NormalizedChartDataTable = {
    /** The values' number format (`dataTableFormatCode`); absent: each series' data-label format. */
    valueFormatCode?: string;
    /**
     * On a date axis (`categoryAxis.dateSlots`), a column per category: "slots" a time-line slot wide from the plot's
     * left, without the axis labels; "categories" sharing the plot's width, under the axis labels. Absent: no date axis.
     */
    dateColumns?: "slots" | "categories";
    horizontalBorder: boolean;
    verticalBorder: boolean;
    outline: boolean;
    /** Whether each series name has its legend key. */
    keys: boolean;
    fontFace: string;
    fontSize: Pt;
    color: CssColor;
    borderColor: CssColor;
    borderWidth: Pt;
};

export type NormalizedChart = {
    type: NormalizedChartType;
    series: NormalizedChartSeries[];
    colors: CssColor[];
    colorOpacity: number;
    showLegend: boolean;
    legendPosition: "b" | "l" | "r" | "t" | "tr";
    /**
     * Where a top-right legend goes: in its band beside the plot area, or in a band above it that leaves the plot its
     * full width, its first key centered firstKeyCenterEm legend font sizes below the chart's top edge, one entry every
     * pitchEm, and the band ending bandBelowEm below the last key's center.
     */
    topRightLegend: { kind: "beside" } | { kind: "above"; firstKeyCenterEm: number; pitchEm: number; bandBelowEm: number };
    showTitle: boolean;
    title: string;
    fontFace: string;
    fontSize: Pt;
    titleFontFace: string;
    titleFontSize: Pt;
    titleBold: boolean;
    titleColor: CssColor;
    /** The title's top left corner as fractions of the chart frame (a manual layout); absent: centered at the top. */
    titlePosition?: { x: number; y: number };
    /** Degrees clockwise; absent: horizontal. */
    titleRotate?: number;
    legendFontFace: string;
    legendFontSize: Pt;
    legendColor: CssColor;
    barDirection: "bar" | "col";
    grouping: "clustered" | "stacked" | "percentStacked" | "standard";
    barGapWidthPercent: number;
    /** How much of its width each bar of a category overlaps the next (`<c:overlap>`), negative for a gap; absent: 0. */
    barOverlapPercent?: number;
    barGapDepthPercent: number;
    bar3DShape: "box" | "cylinder" | "cone" | "coneToMax" | "pyramid" | "pyramidToMax";
    perspective3D: number;
    rightAngleAxes3D: boolean;
    rotationX3D: number;
    rotationY3D: number;
    gridLineColor: CssColor;
    gridLineWidth: Pt;
    axisLineVisible: boolean;
    categoryMajorTickMark: "none" | "inside" | "outside" | "cross";
    valueAxisMinimum: number;
    valueAxisMaximum: number;
    valueAxes: NormalizedChartValueAxis[];
    categoryAxis: NormalizedChartCatAxis;
    /** A combo chart's secondary category axis (`catAxes[1]`, written for a type with `secondaryCatAxis`); absent: none. */
    secondaryCategoryAxis?: NormalizedChartSecondaryCatAxis;
    /** A bar3D chart's depth axis; absent on every other chart. */
    seriesAxis?: NormalizedChartSeriesAxis;
    /** Absent: no data table. */
    dataTable?: NormalizedChartDataTable;
    /** The outline of each bar, area, slice or bubble (`dataBorder`), its width in points; absent: none. */
    dataBorder?: { color: CssColor; width: Pt };
    doughnutHoleSize: number;
    firstSliceAngle: number;
    radarStyle: "standard" | "marker" | "filled";
    lineSmooth: boolean;
    lineSymbol: "circle" | "dash" | "diamond" | "dot" | "none" | "square" | "triangle";
    lineSymbolSize: Pt;
    /** The marker outline's color; absent: the series color. */
    lineSymbolLineColor?: CssColor;
    /** The marker outline's width in points; 0 draws none. */
    lineSymbolLineSize: Pt;
    lineSize: Pt;
    dataLabels: NormalizedChartDataLabels;
    plotArea: NormalizedChartPlotArea;
    /** The inner plot rectangle as fractions of the chart frame; absent for the automatic layout. */
    plotLayout?: NormalizedChartLayout;
    /**
     * Whether the series are drawn from the last to the first, so the first is in front (on a combo chart, its area
     * series among themselves); absent: in series order.
     */
    firstSeriesInFront?: boolean;
    /**
     * Whether the legend lists the only series' points, each by its category label and keyed in its point's color,
     * in place of the series; absent: the series.
     */
    legendListsPoints?: boolean;
    /** Whether a bar3D chart with one unstacked series names it at the depth axis; absent: no depth label for it. */
    namesSingleDepthSlot?: boolean;
    /** Whether a clustered bar3D chart stands its series side by side in each category, in one depth row; absent: one row per series. */
    bar3DClusteredSideBySide?: boolean;
    /**
     * A bar3D box shaped like its plot area: as tall over its category axis as the plot area over its width (times
     * `standardHeightRatio` on a standard chart, `singleSeriesHeightRatio` on a standard chart of one series over text
     * categories), the plot area the frame less `left` points plus `leftEm` value-label sizes, `right` points, and
     * `vertical` points plus `verticalEm` category-label sizes above and below the text bands, half each side; absent:
     * the box's height fills the plot area.
     */
    bar3DBox?: { standardHeightRatio: number; singleSeriesHeightRatio: number; left: Pt; leftEm: number; right: Pt; vertical: Pt; verticalEm: number };
    /** Whether the categories sit on the tick marks, the first at the axis's start; absent: between them. */
    categoriesOnTicks?: boolean;
    /** Whether the legend lists a combo chart's area series before the others; absent: in series order. */
    legendListsAreasFirst?: boolean;
    /**
     * Whether a horizontal combo chart draws its lines as on a column chart: each point at its category's middle across
     * the plot, at its value on the primary value axis's scale up it; absent: along the bars, the values across.
     */
    linesAcrossHorizontalBars?: boolean;
    /**
     * The widest a pie's outside label may be, as a fraction of the room beside its slice's rim point (on the right the
     * plot area's width less the point's x, on the left its x, both from the chart's left edge) and of the plot area's
     * width, whichever is narrower; a longer line wraps, between words or else between characters. Absent: one line
     * per field.
     */
    outsidePieLabelWidth?: { room: number; plotWidth: number };
    /** Whether a bestFit pie label that does not fit in its slice of a small first ring shrinks the ring; absent: no. */
    bestFitLabelsShrinkPie?: boolean;
    altText: string;
};

export type NormalizedChartPlotArea = {
    fill: NormalizedFill;
    borderVisible: boolean;
    borderColor: CssColor;
    borderWidth: Pt;
};

export type NormalizedChartLayout = { x: number; y: number; w: number; h: number };

/**
 * One slide object as recorded by the PptxGenJS-compatible API, after option
 * normalization. Every variant is plain JSON data. `component` keeps only the
 * registry key, version and JSON props; rendering it needs the application's
 * registered definition. `chartExtension` keeps the SVG produced from the
 * caller's renderer input, because ECharts options may contain functions.
 */
export type NormalizedSlideObject =
    | { kind: "text"; style: NormalizedObjectStyle; text: NormalizedTextBox; shape?: NormalizedShape }
    | { kind: "shape"; style: NormalizedObjectStyle; shape: NormalizedShape }
    | { kind: "image"; style: NormalizedObjectStyle; image: NormalizedImage }
    | { kind: "table"; style: NormalizedObjectStyle; table: NormalizedTable }
    | { kind: "chart"; style: NormalizedObjectStyle; chart: NormalizedChart }
    | { kind: "chartExtension"; style: NormalizedObjectStyle; svg: string; altText: string }
    | { kind: "component"; style: NormalizedObjectStyle; component: ComponentInput };

export type NormalizedSlide = {
    /** CSS colors, as applied to the slide container. */
    background: CssColor;
    color: CssColor;
    /** Left out of the HTML and the PDF; the other slides keep their number. */
    hidden: boolean;
    /**
     * In paint order. PptxGenJS's background picture is the first object (an image named "Background" over the whole
     * slide) and its slide number the last (a text box named "Slide Number").
     */
    objects: NormalizedSlideObject[];
};

/**
 * Document properties, as PptxGenJS writes them to docProps/core.xml (title, subject, author as dc:creator, revision)
 * and docProps/app.xml (company), plus the PDF-only ones PptxGenJS has no field for (`PuppeteerGenOptions.pdfMetadata`).
 * An absent or empty one is not written: no element in the HTML, no entry in the PDF.
 */
export type PresentationMetadata = {
    title?: string;
    author?: string;
    subject?: string;
    company?: string;
    revision?: string;
    keywords?: string;
    /** The PDF /Creator; renderers write `PDF_PRODUCER` without one. */
    creator?: string;
    /** The PDF /Producer; renderers write `PDF_PRODUCER` without one. */
    producer?: string;
    /** UTC, as `Date.prototype.toISOString()` writes it (`2026-11-19T12:34:56.000Z`). */
    creationDate?: string;
    /** UTC, as `creationDate`. */
    modificationDate?: string;
};

/**
 * The version of the model's JSON form. getModel() writes it and parseModel() accepts only it, so model JSON stored by
 * one release is refused by name, not misread, by a release whose model changed. It never reaches the HTML or the PDF.
 */
export const MODEL_VERSION = 1;

/** The largest table cell spans, as HTML caps `colspan` and `rowspan` (its table processing model). */
export const MAX_TABLE_SPANS = Object.freeze({ colspan: 1000, rowspan: 65_534 } as const);

export type NormalizedPresentation = {
    version: typeof MODEL_VERSION;
    pageSize: PageSize;
    metadata?: PresentationMetadata;
    slides: NormalizedSlide[];
};
