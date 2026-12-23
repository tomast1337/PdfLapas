// The experimental core document spec (#459): plain, JSON-serializable data and the builders that copy it. Browser-safe.
import type { ComponentInput } from "@pdflapas/model";

/**
 * A node's identity (#1064), on an object, a paragraph, a table row or a cell: a letter, then letters, digits, `_`,
 * `.`, `:`, `/` and `-`, unique across the whole document. It reaches the model (`id`), the HTML (`data-spec-id`) and the
 * regions toPdf() returns, and diffDecks() pairs objects by it. Optional; a node without one draws the same.
 *
 * @experimental The core spec may change in a minor release.
 */
export type SpecId = string;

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
    link?: Link;
};

/**
 * Where a link goes: a `url` (http:, https: or mailto:), or a `page` of the document, from 1, as PptxGenJS
 * `hyperlink: { slide }` counts slides: a paginated table's continuation pages count.
 *
 * @experimental The core spec may change in a minor release.
 */
export type Link = { url: string } | { page: number };

/**
 * A numbered list's style, PptxGenJS `<a:buAutoNum>` type names: `arabicPeriod` is "1.", `alphaLcParenR` "a)",
 * `romanUcParenBoth` "(I)", `arabicPlain` "1".
 *
 * @experimental The core spec may change in a minor release.
 */
export type NumberStyle =
    | "alphaLcParenBoth"
    | "alphaLcParenR"
    | "alphaLcPeriod"
    | "alphaUcParenBoth"
    | "alphaUcParenR"
    | "alphaUcPeriod"
    | "arabicParenBoth"
    | "arabicParenR"
    | "arabicPeriod"
    | "arabicPlain"
    | "romanLcParenBoth"
    | "romanLcParenR"
    | "romanLcPeriod"
    | "romanUcParenBoth"
    | "romanUcParenR"
    | "romanUcPeriod";

/**
 * A paragraph's bullet: a `char` (one character, default "•"), or a number in `style` counting from `start`, as
 * PptxGenJS `bullet` draws them. `indent` is the hanging indent in points, the space from the bullet to the text
 * (default 27); `level` (0 to 8) indents the paragraph by `indent` more per level, and numbered paragraphs count per
 * level, as PptxGenJS `indentLevel` does.
 *
 * @experimental The core spec may change in a minor release.
 */
export type Bullet = { type: "bullet"; char?: string; indent?: number; level?: number } | { type: "number"; style?: NumberStyle; start?: number; indent?: number; level?: number };

/**
 * A tab stop, `position` in inches from the text's left edge, as PptxGenJS `tabStops`.
 *
 * @experimental The core spec may change in a minor release.
 */
export type TabStop = { position: number; align?: "left" | "center" | "right" | "decimal" };

/**
 * How a paragraph is laid out: `exact` line spacing, `spaceBefore` and `spaceAfter` in points; `multiple` of the single
 * line; its `bullet` (`false` for none, over an inherited one) and `tabStops`. Inherited like TextStyle.
 *
 * @experimental The core spec may change in a minor release.
 */
export type ParagraphStyle = {
    align?: "left" | "center" | "right" | "justify";
    lineSpacing?: { multiple: number } | { exact: number };
    spaceBefore?: number;
    spaceAfter?: number;
    bullet?: Bullet | false;
    tabStops?: readonly TabStop[];
};

/**
 * A run of text; a `"\n"` inside it is a line break that stays in the paragraph.
 *
 * @experimental The core spec may change in a minor release.
 */
export type Run = string | ({ text: string } & TextStyle);

/**
 * One paragraph: its runs, and the style its runs inherit. `alignLast: "justify"` justifies a justified paragraph's last
 * line too, and those a line break ends (CSS `text-align-last`): a flow's layout sets it on the first part of a split
 * justified paragraph, whose last line is not the paragraph's.
 *
 * @experimental The core spec may change in a minor release.
 */
export type Paragraph = { runs: readonly Run[]; id?: SpecId; alignLast?: "justify" } & ParagraphStyle & TextStyle;

/**
 * A text box. `content` as a string is one paragraph per `"\n"`. `inset` is in points: one value for every side, or
 * `[top, right, bottom, left]`.
 *
 * @experimental The core spec may change in a minor release.
 */
export type TextSpec = {
    kind: "text";
    id?: SpecId;
    frame: Frame;
    content: string | readonly Paragraph[];
    style?: TextStyle & ParagraphStyle;
    valign?: "top" | "middle" | "bottom";
    inset?: number | readonly [number, number, number, number];
    wrap?: boolean;
    box?: BoxStyle;
    allowOverlap?: boolean;
};

/**
 * A preset shape by its PptxGenJS `ShapeType` name, such as `"rect"` or `"roundRect"`. `link` makes the whole shape a
 * link, as PptxGenJS `hyperlink` on addShape() does.
 *
 * @experimental The core spec may change in a minor release.
 */
export type ShapeSpec = { kind: "shape"; id?: SpecId; frame: Frame; geometry: { preset: string }; style?: BoxStyle; link?: Link; allowOverlap?: boolean };

/**
 * A picture's shadow, as PptxGenJS `shadow` on addImage() draws it: `blur` and `offset` in points, `angle` in degrees
 * clockwise from the right (0 to 360), `opacity` from 0 to 1. Unset, a value is core's default (outer, black, 0.75
 * opaque, 8pt blur, 4pt offset, 270 degrees). PptxGenJS draws a `blur`, `offset` or `opacity` of 0 as its default, so
 * each is above 0.
 *
 * @experimental The core spec may change in a minor release.
 */
export type ImageShadow = { type?: "outer" | "inner"; color?: Color; opacity?: number; blur?: number; offset?: number; angle?: number };

/**
 * A picture. `source` is a `"data:image/<type>;base64,<data>"` URI, or a `path`: a file path (Node entry) or an http(s)
 * URL, read before the PDF is drawn within CoreOptions `imageSources`. The frame is the picture's box on the page;
 * without `sizing` the picture is stretched to it. `sizing.w` and `sizing.h` are the picture's own size in inches:
 * `"contain"` and `"cover"` scale it into the box keeping that aspect ratio, `"crop"` draws it at that size with the
 * frame's top left `x` and `y` inches into it. `transparency` is in percent. `rounding` clips the picture to the
 * ellipse of its box, as PptxGenJS `rounding` does.
 *
 * @experimental The core spec may change in a minor release.
 */
export type ImageSpec = {
    kind: "image";
    id?: SpecId;
    frame: Frame;
    source: { data: string } | { path: string };
    sizing?: { type: "contain" | "cover"; w: number; h: number } | { type: "crop"; w: number; h: number; x: number; y: number };
    transparency?: number;
    rounding?: boolean;
    shadow?: ImageShadow;
    altText?: string;
    link?: Link;
    allowOverlap?: boolean;
};

/**
 * A table cell's border side: `width` in points; `"sysDash"` is the dash PowerPoint draws for a dashed cell border.
 *
 * @experimental The core spec may change in a minor release.
 */
export type CellLine = { color: Color; width: number; dash?: "solid" | "sysDash" };

/**
 * How a table cell is drawn: its text and paragraph style, and `valign`, `fill`, `border` (one line for every side, or
 * per side; a side left out has none) and `inset` (points, one value or `[top, right, bottom, left]`). Unset, a value is
 * inherited: core defaults, then the table's `style`, the cell.
 *
 * @experimental The core spec may change in a minor release.
 */
export type CellStyle = TextStyle &
    ParagraphStyle & {
        valign?: "top" | "middle" | "bottom";
        fill?: Color;
        border?: CellLine | { top?: CellLine; right?: CellLine; bottom?: CellLine; left?: CellLine };
        inset?: number | readonly [number, number, number, number];
    };

/**
 * A table cell: its content as a text box's, the columns and rows it spans, and its style. A string is a cell with that
 * content.
 *
 * @experimental The core spec may change in a minor release.
 */
export type CellSpec = string | ({ content: string | readonly Paragraph[]; colspan?: number; rowspan?: number; id?: SpecId } & CellStyle);

/**
 * A table row: its cells, or `{ cells, id }` to give the row an id.
 *
 * @experimental The core spec may change in a minor release.
 */
export type RowSpec = readonly CellSpec[] | { cells: readonly CellSpec[]; id?: SpecId };

/**
 * Where a table sits: `x` and `y` as in Frame; `w`, shared evenly by the columns, unless the table gives `columns`; `h`,
 * shared evenly by the rows, unless it gives `rowHeights` or neither (rows as tall as their text).
 *
 * @experimental The core spec may change in a minor release.
 */
export type TableFrame = { x: Coord; y: Coord; w?: Coord; h?: Coord };

/**
 * A table: rows of cells that cover the grid exactly once, the first row setting the column count. `columns` and
 * `rowHeights` are in inches; a row is at least its height and grows to fit its text. `paginate` continues the rows that
 * do not fit above the page's bottom 0.5in on new pages after this one, as PptxGenJS `autoPage` splits them, repeating
 * the first `headerRows` rows at `startY` inches from the top of each new page. `lineWeight` and `charWeight` (-1 to 1,
 * default 0) tune that estimate as PptxGenJS `autoPageLineWeight` and `autoPageCharWeight` do: a higher `lineWeight`
 * counts each line taller, a higher `charWeight` fits more characters on a line.
 *
 * @experimental The core spec may change in a minor release.
 */
export type TableSpec = {
    kind: "table";
    id?: SpecId;
    frame: TableFrame;
    rows: readonly RowSpec[];
    columns?: readonly number[];
    rowHeights?: readonly number[];
    style?: CellStyle;
    paginate?: { headerRows?: number; startY?: number; lineWeight?: number; charWeight?: number };
    allowOverlap?: boolean;
};

/**
 * Where a component or an SVG object sits: as Frame, without rotation or flips.
 *
 * @experimental The core spec may change in a minor release.
 */
export type BoxFrame = { x: Coord; y: Coord; w: Coord; h: Coord };

/**
 * A component, as PuppeteerGen addComponent() takes it: the `type` and `version` of a definition registered through
 * CoreOptions `components`, and `props`, JSON values its definition renders into HTML inside the frame.
 *
 * @experimental The core spec may change in a minor release.
 */
export type ComponentSpec = { kind: "component"; id?: SpecId; frame: BoxFrame; component: ComponentInput; allowOverlap?: boolean };

/**
 * An SVG drawing: `svg` is the markup of one `<svg>` root holding only drawing elements and no external references,
 * scaled to the frame, as PuppeteerGen addChartEx() draws an SVG. `altText` describes it.
 *
 * @experimental The core spec may change in a minor release.
 */
export type SvgSpec = { kind: "svg"; id?: SpecId; frame: BoxFrame; svg: string; altText?: string; allowOverlap?: boolean };

/**
 * How a flow breaks around a paragraph. `keepWithNext` keeps the paragraph in the box where the next one starts;
 * `keepTogether` keeps all of its lines in one box; `breakBefore` starts it in a new column, or on a new page; a
 * paragraph split between boxes leaves at least `orphans` lines (default 1) in the first and `widows` (default 1) in
 * the next. A flow's `style` may set `keepTogether`, `orphans` and `widows` for every paragraph.
 *
 * @experimental The core spec may change in a minor release.
 */
export type FlowControls = { keepWithNext?: boolean; keepTogether?: boolean; breakBefore?: "column" | "page"; orphans?: number; widows?: number };

/**
 * A paragraph of a flow: a text box's paragraph with the flow's break controls.
 *
 * @experimental The core spec may change in a minor release.
 */
export type FlowParagraph = Paragraph & FlowControls;

/**
 * An object of a flow's continuation pages: any object but a flow that continues.
 *
 * @experimental The core spec may change in a minor release.
 */
export type ContinuationObject = Exclude<ObjectSpec, FlowSpec> | Omit<FlowSpec, "continue">;

/**
 * Where a flow goes on when its first page is full: new pages after that one, each with its text in `frame`, `columns`
 * and `gap` (default: the flow's own), drawn over `under` and under `over`, with `background` and `pageNumber`. A
 * document input names a `template` instead of `under` and `over`: its objects before the `slot` named go under the
 * flow, those after it over it, every other slot holds its default objects (docs/CORE.md, "Flowing text"). The ids of
 * `under` and `over` are named `<flow id>/<page>/<id>` on each page. A flow among them, which cannot `continue`, is laid
 * out in its own frame on each page.
 *
 * @experimental The core spec may change in a minor release.
 */
export type FlowContinue = {
    frame?: BoxFrame;
    columns?: number;
    gap?: number;
    under?: readonly ContinuationObject[];
    over?: readonly ContinuationObject[];
    background?: BackgroundSpec;
    pageNumber?: PageNumberSpec;
};

/**
 * Text that flows through `columns` (default 1) of its frame, `gap` inches apart, and, with `continue`, onto new pages.
 * It is laid out into one text box per column with lines broken by the target's own text metrics (layoutSpec()), so
 * each box draws what a text spec of the same text draws. `id` names the boxes `<id>/<page>/<column>`, both from 1.
 * `style`, `inset` and `box` are each box's; the boxes are top-aligned and wrap.
 *
 * @experimental The core spec may change in a minor release.
 */
export type FlowSpec = {
    kind: "flow";
    id: SpecId;
    frame: BoxFrame;
    columns?: number;
    gap?: number;
    content: string | readonly FlowParagraph[];
    style?: TextStyle & ParagraphStyle & Pick<FlowControls, "keepTogether" | "orphans" | "widows">;
    inset?: number | readonly [number, number, number, number];
    box?: BoxStyle;
    allowOverlap?: boolean;
    continue?: FlowContinue;
};

/**
 * What a page holds, drawn in order. Every object takes `allowOverlap: true` when it is meant to overlap others, so the
 * layout warnings report no `overlap` for it (docs/SNAPSHOTS.md); it changes nothing drawn.
 *
 * @experimental The core spec may change in a minor release.
 */
export type ObjectSpec = TextSpec | ShapeSpec | ImageSpec | TableSpec | ComponentSpec | SvgSpec | FlowSpec;

/**
 * A page's background: a colour, or a picture (as ImageSpec `source`) stretched over the whole page.
 *
 * @experimental The core spec may change in a minor release.
 */
export type BackgroundSpec = { color: Color } | { image: { data: string } | { path: string } };

/**
 * A page's number, drawn as PptxGenJS `slide.slideNumber` draws it: the page's position from 1, counting a paginated
 * table's continuation pages, in a box over every other object of the page. `format` is the text drawn, `{page}` the
 * number and `{pages}` the document's page count, both counted after pagination ("Page {page} of {pages}"; default
 * `"{page}"`). Unset, a value is core's default (Calibri 18pt black, not bold, left, top, PowerPoint's Normal inset), not
 * PptxGenJS's.
 *
 * @experimental The core spec may change in a minor release.
 */
export type PageNumberSpec = {
    frame: BoxFrame;
    style?: { font?: string; size?: number; color?: Color; bold?: boolean };
    align?: "left" | "center" | "right";
    valign?: "top" | "middle" | "bottom";
    inset?: number | readonly [number, number, number, number];
    format?: string;
};

/**
 * One page: its objects, drawn in order over its `background` (white by default), and its `pageNumber`. `id` names the
 * page: the ids of its template's nodes start with it (docs/CORE.md, "Templates"); it is not drawn.
 *
 * @experimental The core spec may change in a minor release.
 */
export type PageSpec = { id?: SpecId; objects: readonly ObjectSpec[]; background?: BackgroundSpec; pageNumber?: PageNumberSpec };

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
 * A value read from CoreOptions `data` by a path such as `"client.name"` or `"rows[0].total"`: keys and list indexes,
 * no expressions. Inside a `repeat`, a path may start with the repeat's `as` name, the item.
 *
 * @experimental The core spec may change in a minor release.
 */
export type Bind = { bind: string };

/**
 * A block parameter's value, inside a block's objects (BlockDefinition).
 *
 * @experimental The core spec may change in a minor release.
 */
export type Param = { param: string };

/**
 * In a list (pages, objects, paragraphs, runs, rows, cells), `each` once per item of the data list at `repeat`, or the
 * `nodes` in order once per item, the item named `as` (default `"item"`) for the paths inside it.
 *
 * @experimental The core spec may change in a minor release.
 */
export type Repeat<T> = { repeat: string; as?: string } & ({ each: T } | { nodes: readonly T[] });

/** `T` with `Leaf` allowed for any value and Repeat for any list item; `kind` and component props stay as they are. */
type Expandable<T, Leaf> = T extends string | number | boolean
    ? T | Leaf
    : T extends ComponentInput
      ? T
      : T extends readonly (infer Item)[]
        ? readonly (Expandable<Item, Leaf> | Repeat<Expandable<Item, Leaf>>)[]
        : T extends object
          ? { [Key in keyof T]: Key extends "kind" ? T[Key] : Expandable<T[Key], Leaf> }
          : T;

/**
 * A use of a block from CoreOptions `blocks`: `use` is `"name@version"`, `params` its parameters' values. It expands
 * into the block's objects, where it stands. Their ids start with the use's `id` (docs/CORE.md, "Blocks").
 *
 * @experimental The core spec may change in a minor release.
 */
export type BlockSpec = { kind: "block"; id?: SpecId | Bind; use: string; params?: Readonly<Record<string, unknown>> };

/**
 * Where a template's slot is drawn: the objects the page fills it with, else the template's default for it.
 *
 * @experimental The core spec may change in a minor release.
 */
export type SlotSpec = { kind: "slot"; name: string };

/**
 * An object as a document spec may write it: with Bind and Repeat nodes, or a block.
 *
 * @experimental The core spec may change in a minor release.
 */
export type ObjectInput = Expandable<Exclude<ObjectSpec, FlowSpec>, Bind> | FlowInput | BlockSpec;

/**
 * A flow as a document spec may write it: its `continue` may name a page `template` and the `slot` the flow fills.
 *
 * @experimental The core spec may change in a minor release.
 */
export type FlowInput = Expandable<Omit<FlowSpec, "continue">, Bind> & { continue?: Expandable<FlowContinue, Bind> & { template?: string; slot?: string } };

/**
 * A page as a document spec may write it: on a `template`, filling its `slots` by name.
 *
 * @experimental The core spec may change in a minor release.
 */
export type PageInput = Omit<Expandable<PageSpec, Bind>, "objects"> & {
    objects?: readonly (ObjectInput | Repeat<ObjectInput>)[];
    template?: string;
    slots?: Readonly<Record<string, readonly (ObjectInput | Repeat<ObjectInput>)[]>>;
};

/**
 * A page template: `objects` drawn under the objects of each page on it, with `{ kind: "slot", name }` where a slot's
 * objects go, `slots` the default objects of each slot, and the `background` and `pageNumber` of a page that sets none.
 *
 * @experimental The core spec may change in a minor release.
 */
export type TemplateSpec = {
    objects: readonly (ObjectInput | SlotSpec | Repeat<ObjectInput>)[];
    slots?: Readonly<Record<string, readonly (ObjectInput | Repeat<ObjectInput>)[]>>;
    background?: Expandable<BackgroundSpec, Bind>;
    pageNumber?: Expandable<PageNumberSpec, Bind>;
};

/**
 * A document as toModel(), toHtml(), toPdf() and expandSpec() take it: a DocumentSpec with `templates`, pages on them,
 * Bind and Repeat nodes and blocks. expandSpec() gives the DocumentSpec it stands for.
 *
 * @experimental The core spec may change in a minor release.
 */
export type DocumentInput = Omit<Expandable<DocumentSpec, Bind>, "pages"> & { pages: readonly (PageInput | Repeat<PageInput>)[]; templates?: Readonly<Record<string, TemplateSpec>> };

/**
 * A block of CoreOptions `blocks`: its `objects`, where Param nodes stand for the use's parameters, and the parameters it
 * takes, each of a `type` (any JSON value when unset) and with a `default` (required when unset). A block reads only its
 * parameters, not CoreOptions `data`.
 *
 * @experimental The core spec may change in a minor release.
 */
export type BlockDefinition = {
    params?: Readonly<Record<string, { type?: "string" | "number" | "boolean"; default?: unknown }>>;
    objects: readonly (Expandable<ObjectSpec, Param> | BlockSpec)[];
};

/**
 * Blocks by `"name@version"`, such as `"disclaimer@2"`.
 *
 * @experimental The core spec may change in a minor release.
 */
export type BlockLibrary = Readonly<Record<string, BlockDefinition>>;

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
export function shape(frame: Frame, geometry: ShapeSpec["geometry"], style?: BoxStyle, options: Pick<ShapeSpec, "id" | "link" | "allowOverlap"> = {}): ShapeSpec {
    return structuredClone({ ...options, kind: "shape", frame, geometry, ...(style ? { style } : {}) });
}

/**
 * A picture spec: a copy of its arguments with `kind: "image"`.
 *
 * @experimental The core spec may change in a minor release.
 */
export function image(frame: Frame, source: ImageSpec["source"], options: Omit<ImageSpec, "kind" | "frame" | "source"> = {}): ImageSpec {
    return structuredClone({ ...options, kind: "image", frame, source });
}

/**
 * A table spec: a copy of its arguments with `kind: "table"`.
 *
 * @experimental The core spec may change in a minor release.
 */
export function table(frame: TableFrame, rows: TableSpec["rows"], options: Omit<TableSpec, "kind" | "frame" | "rows"> = {}): TableSpec {
    return structuredClone({ ...options, kind: "table", frame, rows });
}

/**
 * A component spec: a copy of its arguments with `kind: "component"`.
 *
 * @experimental The core spec may change in a minor release.
 */
export function component(frame: BoxFrame, input: ComponentInput, options: Pick<ComponentSpec, "id" | "allowOverlap"> = {}): ComponentSpec {
    return structuredClone({ ...options, kind: "component", frame, component: input });
}

/**
 * An SVG object spec: a copy of its arguments with `kind: "svg"`.
 *
 * @experimental The core spec may change in a minor release.
 */
export function svg(frame: BoxFrame, markup: string, options: Omit<SvgSpec, "kind" | "frame" | "svg"> = {}): SvgSpec {
    return structuredClone({ ...options, kind: "svg", frame, svg: markup });
}

/**
 * A flow spec: a copy of its arguments with `kind: "flow"`. `options` holds its `id`.
 *
 * @experimental The core spec may change in a minor release.
 */
export function flow(frame: BoxFrame, content: FlowSpec["content"], options: Omit<FlowSpec, "kind" | "frame" | "content">): FlowSpec {
    return structuredClone({ ...options, kind: "flow", frame, content });
}
