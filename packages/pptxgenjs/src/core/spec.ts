// The experimental core document spec (#459): plain, JSON-serializable data and the builders that copy it. Browser-safe.

/**
 * A position or size on the page: a number is inches, as PptxGenJS `x`, `y`, `w` and `h` are; `"50%"` is that share of
 * the page width (`x`, `w`) or height (`y`, `h`).
 *
 * @experimental The core spec may change in a minor release.
 */
export type Coord = number | `${number}%`;

/**
 * A colour as `"#RRGGBB"`.
 *
 * @experimental The core spec may change in a minor release.
 */
export type Color = `#${string}`;

/**
 * Where an object sits: `rotate` in degrees, clockwise.
 *
 * @experimental The core spec may change in a minor release.
 */
export type Frame = { x: Coord; y: Coord; w: Coord; h: Coord; rotate?: number; flipH?: boolean; flipV?: boolean };

/**
 * The dash of a line, PptxGenJS `dashType` names.
 *
 * @experimental The core spec may change in a minor release.
 */
export type LineDash = "solid" | "dash" | "dashDot" | "lgDash" | "lgDashDot" | "lgDashDotDot" | "sysDash" | "sysDot";

/**
 * The fill and outline of a shape or of a text box. Absent, there is none. `width` is in points.
 *
 * @experimental The core spec may change in a minor release.
 */
export type BoxStyle = { fill?: Color; line?: { color: Color; width: number; dash?: LineDash } };

/**
 * How a run is drawn. `size` and `letterSpacing` are in points, as PptxGenJS `fontSize` and `charSpacing`. Unset, a value
 * is inherited: core defaults, then the text box `style`, the paragraph, the run. A `link` run is drawn in the colour and
 * underline it inherits, with no separate hyperlink style.
 *
 * @experimental The core spec may change in a minor release.
 */
export type TextStyle = {
    font?: string;
    size?: number;
    color?: Color;
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    strike?: "single" | "double" | false;
    baseline?: "normal" | "super" | "sub";
    letterSpacing?: number;
    highlight?: Color;
    link?: { url: string };
};

/**
 * How a paragraph is laid out: `exact` line spacing, `spaceBefore` and `spaceAfter` in points; `multiple` of the single
 * line. Inherited like TextStyle.
 *
 * @experimental The core spec may change in a minor release.
 */
export type ParagraphStyle = {
    align?: "left" | "center" | "right" | "justify";
    lineSpacing?: { multiple: number } | { exact: number };
    spaceBefore?: number;
    spaceAfter?: number;
};

/**
 * A run of text; a `"\n"` inside it is a line break that stays in the paragraph.
 *
 * @experimental The core spec may change in a minor release.
 */
export type Run = string | ({ text: string } & TextStyle);

/**
 * One paragraph: its runs, and the style its runs inherit.
 *
 * @experimental The core spec may change in a minor release.
 */
export type Paragraph = { runs: readonly Run[] } & ParagraphStyle & TextStyle;

/**
 * A text box. `content` as a string is one paragraph per `"\n"`. `inset` is in points: one value for every side, or
 * `[top, right, bottom, left]`.
 *
 * @experimental The core spec may change in a minor release.
 */
export type TextSpec = {
    kind: "text";
    frame: Frame;
    content: string | readonly Paragraph[];
    style?: TextStyle & ParagraphStyle;
    valign?: "top" | "middle" | "bottom";
    inset?: number | readonly [number, number, number, number];
    wrap?: boolean;
    box?: BoxStyle;
};

/**
 * A preset shape by its PptxGenJS `ShapeType` name, such as `"rect"` or `"roundRect"`.
 *
 * @experimental The core spec may change in a minor release.
 */
export type ShapeSpec = { kind: "shape"; frame: Frame; geometry: { preset: string }; style?: BoxStyle };

/**
 * What a page holds, drawn in order.
 *
 * @experimental The core spec may change in a minor release.
 */
export type ObjectSpec = TextSpec | ShapeSpec;

/**
 * One page.
 *
 * @experimental The core spec may change in a minor release.
 */
export type PageSpec = { objects: readonly ObjectSpec[] };

/**
 * A named page size (landscape), or one in inches.
 *
 * @experimental The core spec may change in a minor release.
 */
export type PageSizeSpec = "16:9" | "16:10" | "4:3" | "A4" | "letter" | { width: number; height: number };

/**
 * A whole document. `version` is the spec version; a stored document of another version is refused, not drawn
 * differently.
 *
 * @experimental The core spec may change in a minor release.
 */
export type DocumentSpec = { version: 1; pageSize: PageSizeSpec; pages: readonly PageSpec[] };

/**
 * A text box spec: a copy of its arguments with `kind: "text"`.
 *
 * @experimental The core spec may change in a minor release.
 */
export function text(frame: Frame, content: TextSpec["content"], options: Omit<TextSpec, "kind" | "frame" | "content"> = {}): TextSpec {
    return structuredClone({ ...options, kind: "text", frame, content });
}

/**
 * A preset shape spec: a copy of its arguments with `kind: "shape"`.
 *
 * @experimental The core spec may change in a minor release.
 */
export function shape(frame: Frame, geometry: ShapeSpec["geometry"], style?: BoxStyle): ShapeSpec {
    return structuredClone({ kind: "shape", frame, geometry, ...(style ? { style } : {}) });
}
