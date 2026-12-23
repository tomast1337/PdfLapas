# Core spec API (experimental)

`@pdflapas/pptxgenjs/core` describes a document as plain data and turns it into the model, the HTML or the PDF that
`PuppeteerGen` gives for the same deck. It is **experimental**: the spec types may change in a minor release. Design
and plan: [#459](https://github.com/tomast1337/PdfLapas/issues/459), [design/NATIVE_API.md](design/NATIVE_API.md).

It covers **text boxes, preset shapes, images, tables, components and SVG objects**. What it does not cover yet is
listed under [Not yet](#not-yet); use `PuppeteerGen` for it meanwhile. A runnable example with every kind of object:
[`examples/core-api.ts`](../examples/core-api.ts).

```ts
import { shape, text, toPdf } from "@pdflapas/pptxgenjs/core";

const { value: pdf, warnings } = await toPdf({
    version: 1,
    pageSize: "16:9",
    pages: [
        {
            objects: [text({ x: 1, y: 0.5, w: 8, h: 1 }, [{ runs: ["Quarterly ", { text: "results", bold: true }], size: 32, align: "center" }]), shape({ x: 1, y: 2, w: 3, h: 2 }, { preset: "roundRect" }, { fill: "#2E75B6" })],
        },
    ],
});
```

A spec is plain JSON: every builder (`text`, `shape`, `image`, `table`, `component`, `svg`) returns a copy of its
arguments with a `kind`, and an object literal with the same fields is the same spec.

## The spec

- `DocumentSpec`: `{ version: 1, pageSize, pages: [{ id?, objects, background?, pageNumber? }] }`. `pageSize` is `"16:9"`, `"16:10"`, `"4:3"`,
  `"A4"`, `"letter"` (landscape) or `{ width, height }` in inches.
- `text(frame, content, options?)` / `{ kind: "text", ... }`: `content` is a string (one paragraph per `"\n"`) or
  paragraphs `{ runs, ...paragraph style, ...text style }`; a run is a string or `{ text, ...text style }`, and a
  `"\n"` inside a run is a line break within the paragraph. Options: `style` (the box's text and paragraph style),
  `valign`, `inset`, `wrap`, `box: { fill, line }`.
- `shape(frame, { preset }, style?, { id, link }?)` / `{ kind: "shape", ... }`: a PptxGenJS `ShapeType` name,
  `style: { fill, line }`; `link` makes the whole shape a link, as `addShape()`'s `hyperlink` does.
- `image(frame, source, options?)` / `{ kind: "image", ... }`: `source` is `{ data }`, a
  `"data:image/<type>;base64,<data>"` URI, or `{ path }`, a file path (Node and Bun) or an http(s) URL (also the
  browser build). The frame is the picture's box; without `sizing` the picture is stretched to it. Options:
    - `sizing: { type: "contain" | "cover", w, h }`: the picture scaled into the box keeping the aspect ratio of `w` and
      `h`, its own size in inches (nothing reads the image file's size);
    - `sizing: { type: "crop", w, h, x, y }`: the picture drawn `w` by `h` inches, the box showing it from `x`, `y`
      inches in;
    - `transparency` (percent), `altText`, `link`; `rotate`, `flipH` and `flipV` in the frame;
    - `rounding: true`: the picture clipped to the ellipse of its box, as PptxGenJS `rounding` does;
    - `shadow: { type, color, opacity, blur, offset, angle }`, every field optional: `addImage()`'s `shadow`, `"outer"`
      (default) or `"inner"`, `opacity` from 0 to 1, `blur` and `offset` in points, `angle` in degrees clockwise from
      the right. An outer shadow is cast on the page, not turned with a rotated picture; the `"libreoffice"` target
      draws no inner shadow on a picture, as LibreOffice does not.
- `table(frame, rows, options?)` / `{ kind: "table", ... }`: `rows` of cells, or of `{ cells, id }` for a row with an
  [id](#ids); a cell is a string or
  `{ content, colspan, rowspan, ...cell style }`, `content` as a text box's. The cells cover the grid exactly once:
  each takes the first column of its row no rowspan from above holds, and the first row sets the column count.
    - `frame: { x, y, w?, h? }`: the table's width is frame `w` shared evenly, or `columns` (inches each), one of the two.
      Its rows are frame `h` shared evenly, or `rowHeights` (inches each), or, with neither, as tall as their text; a row
      always grows to fit its text.
    - `style`: the cell style every cell inherits. Cell style is the text and paragraph style plus `valign`, `fill`,
      `inset` (points, one value or `[top, right, bottom, left]`) and `border`: one line `{ color, width, dash }` for
      every side or `{ top, right, bottom, left }`, a side left out having none; `dash` is `"solid"` or `"sysDash"`.
    - `paginate: { headerRows, startY, lineWeight, charWeight }`: the rows that do not fit above the page's bottom 0.5in continue on new pages
      right after this one, the first `headerRows` rows (default 0) repeated at the top, the table `startY` inches from
      the top (default 0.5). Rows are split as PptxGenJS `autoPage` estimates them (characters per line from the font
      size), not by measuring the text; the runs keep their spaces and line breaks. `lineWeight` and `charWeight`
      (-1 to 1, default 0) tune that estimate as `autoPageLineWeight` and `autoPageCharWeight` do: a higher `lineWeight`
      counts each line taller, so fewer rows fit on a page; a lower `charWeight` fits fewer characters on a line, so
      text wraps onto more lines. A paginated table takes no frame `h` or `rowHeights`.
- `component(frame, { type, version, props })` / `{ kind: "component", frame, component }`: a component as
  `addComponent()` draws it ([COMPONENTS.md](COMPONENTS.md)). `props` are JSON values; the definition that renders them
  is code, registered for each build through `options.components` (see [Output](#output)). The frame is
  `{ x, y, w, h }`, without rotation or flips.
- `svg(frame, markup, { altText }?)` / `{ kind: "svg", frame, svg, altText }`: an SVG drawing, scaled to the frame
  `{ x, y, w, h }` as `addChartEx({ renderer: "svg" })` draws it. The markup stays SVG in the HTML. It must be one
  `<svg>` root of drawing elements (shapes, paths, text, gradients, clip paths, ...) nesting at most 256 deep, with no
  event handler attributes and no external references; anything else is a `CoreValidationError` at its `svg` path. The
  WASM renderer draws the [SVG subset](HTML_PROFILE.md#parsing-wasm) and names an element outside it.
- `flow(frame, content, { id, ... })` / `{ kind: "flow", ... }`: text that continues over columns and pages,
  laid out into text boxes ([Flowing text](#flowing-text)).
- Text style: `font`, `size`, `color`, `bold`, `italic`, `underline`, `strike` (`"single"`, `"double"`), `baseline`
  (`"super"`, `"sub"`), `letterSpacing`, `highlight`, `link`. Paragraph style: `align`, `lineSpacing`
  (`{ multiple }` or `{ exact }`), `spaceBefore`, `spaceAfter`, `bullet`, `tabStops`.
- `link` (on a run, a shape or an image) is `{ url }`, an http:, https: or mailto: URL, or `{ page }`, a page of the document
  from 1, counted as PptxGenJS `hyperlink: { slide }` counts slides, a paginated table's continuation pages included.
  A link is drawn in the colour and underline it inherits; there is no separate hyperlink style.
- `bullet` is `{ type: "bullet", char? }` (one character from U+0000 to U+FFFF, default `"•"`), `{ type: "number",
style?, start? }` (a PptxGenJS `numberType` name such as `"arabicPeriod"`, `"alphaLcParenR"` or `"romanUcPeriod"`,
  counting from `start`, default 1), or `false` for none over an inherited one. Both take `indent`, the hanging indent
  from the bullet to the text in points (default 27), and `level`, 0 to 8, which indents the paragraph by `indent` more
  per level. Numbered paragraphs count per level and restart as PowerPoint numbers them. A text box's `style.bullet`
  makes a list of all its paragraphs. PptxGenJS has no bullet colour, so the spec has none.
- `tabStops`: `[{ position, align? }]`, `position` in inches from the text's left edge, `align` `"left"` (default),
  `"center"`, `"right"` or `"decimal"`; a `"\t"` in a run moves to the next stop.
- A paragraph's `alignLast: "justify"` justifies a justified paragraph's last line too, and the lines a `"\n"` ends
  (CSS `text-align-last`); PptxGenJS has no such option. A flow sets it on the first part of a split paragraph.
- A page's `background` is `{ color }` or `{ image }`, a picture as an image `source` (read within `imageSources`)
  stretched over the page; without one the page is white.
- A page's `pageNumber` is `{ frame: { x, y, w, h }, style?: { font, size, color, bold }, align?, valign?, inset?, format? }`:
  the page's number, from 1, drawn over everything on the page as PptxGenJS `slide.slideNumber` draws it (font, size,
  colour, bold, align, valign and inset default as for text). It counts pages as links to a page do, continuation pages
  included; a paginated table's continuation pages do not draw one. `format` is the text drawn, with `{page}` for the
  number and `{pages}` for the document's page count (`"Page {page} of {pages}"`; default `"{page}"`); both are filled
  once tables and flows have added their pages. PptxGenJS has no page count, so the compatibility API has none. A page's `id`, unique among all ids, names it in
  the ids of its template's objects ([Templates, blocks and data](#templates-blocks-and-data)).

**Units are PptxGenJS's:** frame `x`, `y`, `w`, `h` are inches, or `"50%"` of the page; image `sizing`, table
`columns`, `rowHeights` and `startY` are inches; `size`, `letterSpacing`, spacing, `inset` and line and border `width`
are points. Colours are `"#RRGGBB"`. `rotate` is in degrees.

**Defaults and inheritance:** `CORE_DEFAULTS` holds every value a spec may leave out: Calibri 18pt black, not bold,
italic, underlined or struck, normal baseline, left-aligned, single spacing with no space before or after, a
top-aligned box with PowerPoint's Normal inset (3.6pt top and bottom, 7.2pt left and right), wrapping, and a paginated
table that repeats no header rows and continues 0.5in from the top; no bullet (a bullet is `"•"`, a number `"1."` from 1,
both with a 27pt indent at level 0) and no tab stops (a stop is left-aligned). A text box inherits `CORE_DEFAULTS`, then its
`style`, the paragraph, the run. A table cell starts from the same defaults (so 18pt, not PptxGenJS's 12pt, and no
border), then the table's `style`, the cell, the paragraph, the run. A shape or text box without `fill` or `line` has
none; an image without `sizing` is stretched to its frame, with square corners and no shadow, and a `shadow` that
leaves a field out is outer, black, 0.75 opaque, with an 8pt blur and a 4pt offset at 270 degrees (straight up); a frame without `rotate`, `flipH` or `flipV` is upright. A
value the spec leaves out is never PptxGenJS's default, and no options object is shared between runs.

**Limits:** page sides from 1 to 56 inches; positions from -1,000 to 1,000 inches and sizes from 0 to 1,000 (or the
same as a percentage); `rotate` from -360 to 360; `size` from 1 to 4,000pt; `letterSpacing` from -4,000 to 4,000pt;
line and border `width` up to 1,584pt; `lineSpacing.multiple` up to 9.99; `exact`, `spaceBefore`, `spaceAfter` and
`inset` and a bullet's `indent` up to 1,584pt; a list's `start` up to 32,767; tab stops and table `columns`, `rowHeights` and `startY` up to 56 inches; `transparency` from 0 to 100; a shadow's `blur` up to 100pt and
`offset` up to 200pt, both above 0, `opacity` above 0 and up to 1 (PptxGenJS draws a 0 for any of the three as its
default), `angle` from 0 to 360; `lineWeight` and `charWeight` from -1 to 1. Images
and image paths have the limits of `imageSources`.

## Templates, blocks and data

A document may be written with templates, blocks and data, which `expandSpec(spec, { data, blocks })` turns into
the plain `DocumentSpec` it stands for; `toModel()`, `toHtml()` and `toPdf()` take the same `data` and `blocks` options
and draw that spec, and `expandSpec()` is exported so a caller or a snapshot can see it. It is pure: the spec, the data
and the blocks are copied, never modified, and the same input gives the same spec. The types are `DocumentInput`,
`PageInput`, `ObjectInput`, `TemplateSpec`, `SlotSpec`, `BlockSpec`, `BlockDefinition`, `BlockLibrary`, `Bind`,
`Param` and `Repeat`.

- **Templates**: `templates: { [name]: { objects, slots?, background?, pageNumber? } }` at the document's top level.
  A page names one with `template: "name"` and fills its slots with `slots: { [slot]: objects }`. A template's
  `objects` may hold `{ kind: "slot", name }` markers; a slot the page does not fill draws the template's default,
  `slots: { [slot]: objects }` in the template, or nothing. A template's objects are drawn under the page's own
  `objects` (a slot's objects where the marker stands), and its `background` and `pageNumber` are the page's unless
  the page sets its own.
- **Blocks**: `{ kind: "block", id?, use: "name@version", params? }` anywhere an object goes, replaced by the objects
  of the block `name@version` of the `blocks` option, `{ "name@version": { params?: { [name]: { type?, default? } },
objects } }`. `type` is `"string"`, `"number"` or `"boolean"`; a parameter without a `default` is required. Inside
  a block's objects, `{ param: "name" }` stands for a parameter's value, anywhere a value goes. A block may use other
  blocks, up to 8 deep. Blocks come in an option, not the document, because a library is code the caller ships and
  versions; the document only names what it uses, and two versions of a block live side by side.
- **Data**: `{ bind: "path" }` anywhere a value goes (a run's text, an image's `source.data` or `path`, a cell's
  `content`, an id, a block's parameter) stands for the value at `path` in the `data` option; `{ repeat: "path",
as?: "item", each }` in a list (pages, objects, paragraphs, runs, rows, cells) stands for one copy of `each` per item
  of the list at `path`, which reads the item as `as` (default `"item"`) inside it; `nodes: [a, b]` in place of `each`
  stamps `a` then `b` per item (a heading and its body, two rows), each node read as `each` is. A path is keys and list indexes,
  `client.name` or `rows[0].total`, and nothing else: no expressions, no `length`, no inherited keys,
  never `__proto__`, `constructor` or `prototype`. It reads the data's own keys of plain objects and the items of
  lists. A repeat's name is read before the data, so a nested repeat reads the outer item. The value replaces the node
  as it is, a JSON value copied, so its type must be what the spec takes there (a string for a run's text, a number
  for a size); a value that is not JSON (a `Date`, a `Map`) is an error. Component `props` are the component's own and
  are never bound: give a component its data in the props.

**Order.** Per page, the page is placed (a repeat of pages stamps one per item), takes its template, then its nodes
are filled: binds and repeats from the data, and blocks expanded where they stand. A block's parameters are bound
before the block expands, so a repeat can stamp a block per item and a parameter's type is checked on the bound
value; a block's own objects read only its parameters, never the data, so a library block means the same in every
document. The expanded spec is then checked as a `DocumentSpec`.

**Ids.** Every id in the expanded spec must still be unique. Expansion composes them with `/`, so a spec that keeps
its own ids free of `/` never clashes with a composed one:

- a template's object or slot default `x` on a page becomes `<page id>/x`, or `page<n>/x` for a page without an id,
  `n` its place in the expanded document from 0; a slot filled by the page keeps the page's ids;
- a block's object `x` becomes `<use id>/x`; a block whose objects have ids needs an `id` on its use. An id given as
  `{ param }` is named where the block is used instead, so a use in a repeat makes it `x/<index>`;
- a node `x` inside a repeat becomes `x/<index>`, the item's place from 0, after the rules above; an id given as
  `{ bind }` is used as it is.

Regions report the expanded ids at their paths in the expanded spec.

**Errors.** Expansion problems and the expanded spec's problems are one `CoreValidationError`, each at the path the
input has it: a template's object at `templates.<name>.objects[i]`, named once however many pages use it; a block's
object at the use and the block, `pages[0].objects[1] > legal@2 > objects[0].frame.w`; a bound value with its data
path, `pages[0].objects[0].content[0].runs[0].text (data "client.name")`. An unknown template, slot, block, version or
parameter, a missing or wrongly typed parameter, a missing binding (`no data at "client.phone": "client" has no key
"phone"`), a path that is not a data path and a repeat of what is not a list are errors at their spec paths.

## Ids

Every object, paragraph, table row and table cell may carry an `id`, a string that names it for code that edits or
inspects the document: a letter, then letters, digits, `_`, `.`, `:`, `/` or `-` (`^[A-Za-z][A-Za-z0-9_.:/-]*$`), such as
`"summary.total"`. `text()`, `image()`, `table()` and `svg()` take it in their options, `shape(frame, preset, style,
{ id })` and `component(frame, input, { id })` in a last argument, a paragraph and an object cell as a field, a row as
`{ cells, id }`. An id is unique in the whole document: a second use is a `CoreValidationError` at its path, naming
the first, as `id "total" is already used at pages[0].objects[2]`. Ids change nothing that is drawn.

They go everywhere the node goes:

- the model, as optional `id` fields on the object's style, the paragraph, the table row and the cell; a paginated
  table's continuation pages share its id, and a row it splits or repeats as a header keeps its id on each page. The
  model stays `version: 1`: a model without ids is unchanged, and an older `parseModel()`, whose schema refuses unknown
  keys, refuses one with ids by name instead of misreading it;
- the HTML, as `data-spec-id` on the object's element, the paragraph, the `<tr>` and the `<td>`; a document without ids
  is byte for byte what it was;
- `diffDecks()`, which pairs objects and table rows with the same id first, so an object that moved and was rewritten
  is one moved object, not a removal and an addition;
- the regions: with `options.regions: true`, `toModel()`, `toHtml()` and `toPdf()` also return
  `regions: { id, path, page, x, y, w, h }[]`, one for each node with an id on each page it is on (`page` from 0, the
  box in inches from the page's top left, `path` as in [Errors](#errors)). Boxes come from the model, not from the
  renderer: an object's is its frame, unrotated; a table's is the sum of its rows; rows, cells and paragraphs are laid
  out from the model's row heights, insets, spacing and vertical anchors, one line per paragraph plus one per line
  break. Text that wraps onto more lines is drawn taller than its region.

Not done: PptxGenJS `objectName` stays the display name it is (not unique, `"Text 0"` by default) and is not an id; the
PDF carries no ids, since only the Chromium renderer tags PDFs and its structure tree has no place for them; nodes
without an id have no region.

## Output

`toModel(spec, options?)`, `toHtml(spec, options?)` and `toPdf(spec, options?)` return `{ value, warnings }`: the
model (with `version: 1`, as `getModel()` writes it), the HTML document, or the PDF bytes, and what was laid out
differently than asked without failing.
`options.regions` adds `regions` ([Ids](#ids)). `options.target` is `"powerpoint"` (default) or `"libreoffice"`. `options.renderer` draws the PDF; under Node and Bun
it defaults to the shared WASM renderer of `@pdflapas/pptxgenjs` (`closeDefaultRenderer()` frees it); the browser
build needs one, such as `createWasmRenderer({ fonts })`. `options.imageSources` confines and limits the image paths and
URLs a spec reads, as the PuppeteerGen option does: a server that builds specs it did not write sets `baseDir` or
`allowLocalPaths: false`, and `allowedHosts`. `options.components` is called once per build with a registrar whose
`registerComponent(type, version, definition)` is PuppeteerGen's, so `registerReactComponent()` of `@pdflapas/react`
takes it as it takes a presentation:

```ts
import { component, toPdf } from "@pdflapas/pptxgenjs/core";
import { registerReactComponent } from "@pdflapas/react";

await toPdf(spec, { components: registrar => registerReactComponent(registrar, "acme/metric", 1, Metric, { schema }) });
```

Every result also has `layoutWarnings`: text that overflows its box, objects that overlap and objects past the page's
edge, as objects. A spec object takes `allowOverlap: true` when it is meant to overlap others, `options.layoutErrors`
makes chosen codes errors (`LayoutError`), and `snapshot(spec, options?)` records a spec for regression checks with
`compareSnapshots()` ([SNAPSHOTS.md](SNAPSHOTS.md)). A document with flows also returns `flows`, and `toModel()` refuses
one ([Flowing text](#flowing-text)).

The model works with `modelToHtml` and `modelToPdf`; a model with components needs their definitions there too
(`components`, a `ComponentRegistry` or any `{ get(type, version) }`).

## Measuring text

`measureText(content, options)` lays out a text box and returns its lines instead of drawing them, so a caller that
splits long text over columns or pages knows where each line goes without counting lines by hand:

```ts
import { measureText } from "@pdflapas/pptxgenjs/core";

const { height, lines, warnings } = await measureText([{ runs: ["Long legal text..."] }], { width: 4.5, style: { font: "Arial", size: 9 } });
// lines: [{ paragraph: 0, text: "Long legal ", x: 0.1, width: 0.62, baseline: 0.18, top: 0.05, bottom: 0.2 }, ...]
```

`content` is a text box's `content` (a string or paragraphs); `options` holds its `width` in inches and its `style`,
`inset` and `wrap`, as a text spec has them, and `target` and `renderer` as `toPdf()` takes them. The box is
top-aligned. The result, in inches from the box's top-left corner (insets included):

- `height`: the box height that holds every line and both insets; a text spec of that height holds the text.
- `lines`: each line's paragraph index, its text (its trailing spaces kept, a line break left out), where its glyphs
  start (`x`) and how wide they are without its trailing spaces, its baseline, and the `top` and `bottom` of the slot it
  takes down its paragraph. The next line of the paragraph starts at `bottom`; the next paragraph after its spacing.
  A bullet's marker is not part of a line: a bulleted or numbered line's `x` is where its text starts, past the
  indent. In a right-to-left paragraph the trailing spaces hang at the line's left, and `x` and `width` leave them out
  there too.
- `warnings`: what the layout could not do as asked, such as a face the renderer does not have (the text is measured,
  and drawn, in its fallback face).

`PuppeteerGen` has the same method for PptxGenJS-style code: `pres.measureText(text, options)` takes `addText()`'s
text and options and measures the box `addText()` would add, as drawn (its `valign`, insets and `fit` included),
without adding it or changing the presentation.

**Which renderers agree.** A measurement is the renderer's own layout run without drawing, so it agrees exactly with
what that renderer draws, line breaks and positions, for both targets:

| Renderer                                                  | Measures | Agreement                                                                                        |
| --------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| `@pdflapas/wasm` (`createWasmRenderer`, the Node default) | yes      | exact: the same `pdf-core` layout as `render()`                                                  |
| `@pdflapas/native` (`createNativeRenderer`)               | yes      | exact: the same `pdf-core` layout as `render()`                                                  |
| `@pdflapas/pdfkit`                                        | no       | its own TypeScript layout: `measureText` throws rather than return the WASM renderer's lines     |
| `@pdflapas/puppeteer` (Chromium)                          | no       | Chromium's layout, which the WASM layout follows but does not always match: `measureText` throws |
| Renderer pools (`createWasmRendererPool`, PDFKit, native) | no       | throws; measure with a `createWasmRenderer()` renderer holding the same fonts                    |

To draw with PDFKit or Chromium and still measure, measure with a WASM renderer holding the same fonts, knowing its
lines can break elsewhere than the renderer that draws them.

**Vertical text.** On `PuppeteerGen`, a box with `vert` is measured as drawn, in the box turned so its lines (columns
on the page) run left to right, with the same fields as horizontal text:

| `vert`                            | Turned                           | `x`, `width`                  | `top`, `baseline`, `bottom`  | `height`                            |
| --------------------------------- | -------------------------------- | ----------------------------- | ---------------------------- | ----------------------------------- |
| `vert`, `eaVert`, `mongolianVert` | a quarter turn counter-clockwise | down from the box's top edge  | leftward from its right edge | the box width that holds every line |
| `vert270`                         | a quarter turn clockwise         | up from the box's bottom edge | rightward from its left edge | the box width that holds every line |

A `mongolianVert` box stacks its lines from the left, so its first line has the largest `top`. `baseline` is the
line's: on the PowerPoint target, `eaVert` and `mongolianVert` move each run's glyphs across the line by their face's
placement there (a fraction of a point), as a raised or lowered run's glyphs are moved off it in any box. Stacked text
(`wordArtVert`, `wordArtVertRtl`), whose characters stand upright one under another, is not measured: `measureText`
throws.

## Flowing text

A flow holds text longer than one box: it fills `columns` of its frame and, with `continue`, new pages after its own,
as many as the text needs. Before drawing, it is laid out into ordinary text boxes, one per column per page, whose
lines break where the renderer breaks them on the document's target (PowerPoint's metrics on the PowerPoint target),
measured as [`measureText`](#measuring-text) measures them. Each box draws what a text spec of its text draws, so the
HTML, the PDF and the model take no new machinery, and a paragraph split between two boxes keeps the line breaks it
has in one tall box of the same width.

```ts
import { layoutSpec, toPdf } from "@pdflapas/pptxgenjs/core";

const spec = {
    version: 1,
    pageSize: "16:9",
    templates: { more: { objects: [header, { kind: "slot", name: "body" }], pageNumber: { frame: { x: 12, y: 7, w: 1, h: 0.4 } } } },
    pages: [
        {
            objects: [
                {
                    kind: "flow",
                    id: "story",
                    frame: { x: 0.5, y: 1.5, w: 12.3, h: 5.5 },
                    columns: 2,
                    gap: 0.3,
                    content: [
                        { runs: ["Background"], bold: true, keepWithNext: true },
                        { runs: [longText], id: "terms" },
                    ],
                    style: { font: "Arial", size: 11, orphans: 2, widows: 2 },
                    continue: { template: "more", slot: "body", frame: { x: 0.5, y: 1, w: 12.3, h: 6 } },
                },
            ],
        },
    ],
};

const { value: pdf, flows, layoutWarnings } = await toPdf(spec);
// flows: [{ id: "story", path: "pages[0].objects[0]", boxes: [{ id: "story/1/1", page: 0, column: 0 }, ...], overflow: [] }]
```

- `frame` (`{ x, y, w, h }`), `columns` (default 1, at most 16) and `gap` (inches, default 0) place the columns of the
  first page, each `(w - gap × (columns - 1)) / columns` wide. `content` is a string (one paragraph per `"\n"`) or
  paragraphs as a text box has them, ids included; `style`, `inset`, `box` and `allowOverlap` are each box's. The
  boxes are top-aligned and wrap. A flow needs an `id`.
- `continue` makes the text that does not fit go on: each new page has its text in `continue.frame`, `columns` and
  `gap` (each the flow's own when unset), over `under` and under `over` objects, with `background` and `pageNumber`.
  In a document input, `continue: { template, slot }` takes them from a page template instead: its objects before
  `{ kind: "slot", name: slot }` go under the flow, those after it over it, other slots hold their default objects,
  and the template's background and page number apply unless `continue` sets its own. Bindings in the template read
  the data, as on any page. The new pages follow the flow's page (after a paginated table's continuation pages, if
  the page has one); one flow per page may continue. Page numbers and links to a page count them, as they count every
  page. A flow among the continuation's objects (a sidebar, say) cannot `continue` itself: it fills its own frame
  on each new page, named like the other objects (`story/2/side`), and reports its own layout and overflow.
- Paragraph controls, on a paragraph, and `keepTogether`, `orphans` and `widows` also on the flow's `style` for every
  paragraph: `keepWithNext` keeps the paragraph in the box where the next starts; `keepTogether` keeps its lines in one
  box; `breakBefore: "column" | "page"` starts it in a new column or on a new page; `orphans` and `widows` (default 1)
  are the fewest lines a split leaves in the first box and in the next. A column that the controls would leave empty
  breaks where its lines end instead.
- A paragraph split between boxes goes on in the next box from its next line, with the same paragraph style: its rest
  has the same bullet indent, with a bullet that draws nothing (U+00A0), and the spaces its first part ends in are
  left out (they hang past the line, as they do in one tall box). The line before the split is the first part's last
  line but not the paragraph's, so a justified paragraph's first part takes `alignLast: "justify"` and draws it
  justified, as one tall box does. As `alignLast` also justifies the lines a break ends, a part holding a line break
  is two paragraphs: its lines up to its last break, and its last line with `alignLast`, `spaceBefore: 0` and the
  rest's bullet (the first with `spaceAfter: 0`), so its lines stay where they were.
- Numbered paragraphs count on from box to box as they count in one tall box, by the target's rules (a list goes on
  at its level while its style and start stay; a paragraph ends the lists at its level and deeper; PowerPoint skips
  an empty numbered paragraph, LibreOffice restarts after it): each box's lists start at the number their first
  paragraph in the box has in the flow, so the laid-out spec's paragraphs carry that `start`. As a box runs two lists
  of one level and style together where the second's start is the first's number in it, the second starts the next
  column then, so its numbers stay those of one tall box.

**Where it is laid out.** Measuring is asynchronous, so the layout is a step of its own: `toHtml()`, `toPdf()` and
`snapshot()` lay a document out before drawing it, and `layoutSpec(spec, options?)` returns
`{ spec, flows }`, the laid-out `DocumentSpec` (no flows left) and each flow's layout. `toModel()` stays synchronous
and refuses a flow with a `CoreValidationError` naming `layoutSpec()`: pass it the laid-out spec, which it draws to the
model `toHtml()` draws. The layout measures with `options.renderer` when it measures text, else with the default WASM
renderer under Node and Bun (the browser build needs a WASM renderer); a PDF drawn by PDFKit or Chromium has its lines
broken where the WASM layout breaks them, which those renderers may not follow.

**What it reports.** Each result of a document with flows has `flows`: per flow its `id`, its `path`, its `boxes`
(`{ id, page, column }`, `column` from 0) and `overflow`, the paragraphs that did not fit (the first possibly the rest
of a split one), empty when all did. `page` counts from 0: in the results of `toHtml()` and `toPdf()` it is the PDF
page, which a paginated table's continuation pages push on, and in `layoutSpec()`'s it is the index in the laid-out
spec's pages, as nothing is drawn. Text that did not fit is also a `textOverflow` layout warning on the flow's last
box, so `layoutErrors: ["textOverflow"]` fails on it. A column too short for one line of the text, or columns and gap
wider than the frame, is a `CoreValidationError` at the frame's `h` or `w`.

**Ids and regions.** The boxes are named `<flow id>/<page>/<column>`, both from 1 (`story/2/1` is the first column of
the flow's second page), and the ids of a continuation's `under` and `over` objects (a template's objects) are named
`<flow id>/<page>/<id>` on each page. A paragraph keeps its id in the box it starts in; the rest of a split paragraph
carries none in the laid-out spec, so each id is there once, and its region still names it: with `regions: true` a
paragraph id has one region in each box it lands in, `path` its place in the laid-out spec. Region paths name the
laid-out spec, which is the expanded spec when there is no flow.

`PuppeteerGen` has the same layout as `addFlow()`, in `addText()`'s terms ([USAGE.md, "Flowing
text"](USAGE.md#flowing-text-addflow)).

Not done: text that runs right to left, and vertical text (`measureText` measures it; a flow lays its lines across the
box). Each column measures a window of paragraphs, doubled until it overflows, so a long document measures its text a
few times over.

## Errors

The spec is checked whole before anything is laid out. Unknown keys, wrong types, values out of range, unknown
presets, image data that is not a data URI, unknown sizing types, table cells outside or short of the grid, column
widths or row heights of another count, component props that are not JSON, components that `options.components` did
not register, and other spec versions throw one `CoreValidationError` whose `issues` list
every problem as `{ path, message }`, with paths such as `pages[1].objects[0].frame.w` or
`pages[0].objects[2].rows[1][0].colspan` (for `measureText`, paths in its arguments: `width`, `content[0].runs[1].size`,
`style.font`). A paginated table whose first row does not fit below its `y`, and SVG markup
that is not one drawable `<svg>` root, throw one too, when the object is laid out. Errors reading an image
(`UnresolvedImageError`, a missing file, a refused URL), a component's own validation and rendering errors, a
registration that fails (a type registered twice), and the renderer's errors (`UnsupportedFeatureError`,
`MissingFontError`) come through as they do for PuppeteerGen. The spec is copied, never modified.

## Not yet

Use `PuppeteerGen` for these meanwhile:

- Text direction, autofit, shadows of text boxes and shapes, glow, gradient fills, transparency of fills and lines,
  line heads, link tooltips, a bullet colour or picture.
- Table: a paginated table's bottom margin (fixed at 0.5in), a check that no rowspan of a paginated table crosses a
  page break, cell text direction.
- Charts (`addChart()`, `addChartEx()` with ECharts options): they wait for an agreed chart spec.
- Slide masters, placeholders, notes.
- Rotation and flips of components and SVG objects: `addComponent()` refuses `rotate`, `flipH` and `flipV`, and
  `addChartEx()` takes none, so the compatibility layer has nothing for the spec to map them onto.
- A total-pages field: the page count is known only once paginated tables are laid out, after expansion. Template
  objects on a paginated table's continuation pages.
- Units other than inches, points and page percentages: they come later as separate methods, not in this spec.

`tableToSlides()` is not planned for the spec. It reads an HTML `<table>` (by element id from a document, as an
element, or as markup parsed into one) and turns its styles into `addTable()` rows on new slides. A spec is plain JSON,
with no document to read and no styles to compute, and what the call produces is already a `table` with `paginate`:
write the table's rows into the spec instead.
