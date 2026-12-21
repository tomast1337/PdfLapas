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

- `DocumentSpec`: `{ version: 1, pageSize, pages: [{ objects }] }`. `pageSize` is `"16:9"`, `"16:10"`, `"4:3"`,
  `"A4"`, `"letter"` (landscape) or `{ width, height }` in inches.
- `text(frame, content, options?)` / `{ kind: "text", ... }`: `content` is a string (one paragraph per `"\n"`) or
  paragraphs `{ runs, ...paragraph style, ...text style }`; a run is a string or `{ text, ...text style }`, and a
  `"\n"` inside a run is a line break within the paragraph. Options: `style` (the box's text and paragraph style),
  `valign`, `inset`, `wrap`, `box: { fill, line }`.
- `shape(frame, { preset }, style?)` / `{ kind: "shape", ... }`: a PptxGenJS `ShapeType` name, `style: { fill, line }`.
- `image(frame, source, options?)` / `{ kind: "image", ... }`: `source` is `{ data }`, a
  `"data:image/<type>;base64,<data>"` URI, or `{ path }`, a file path (Node and Bun) or an http(s) URL (also the
  browser build). The frame is the picture's box; without `sizing` the picture is stretched to it. Options:
    - `sizing: { type: "contain" | "cover", w, h }`: the picture scaled into the box keeping the aspect ratio of `w` and
      `h`, its own size in inches (nothing reads the image file's size);
    - `sizing: { type: "crop", w, h, x, y }`: the picture drawn `w` by `h` inches, the box showing it from `x`, `y`
      inches in;
    - `transparency` (percent), `altText`, `link: { url }`; `rotate`, `flipH` and `flipV` in the frame.
- `table(frame, rows, options?)` / `{ kind: "table", ... }`: `rows` of cells; a cell is a string or
  `{ content, colspan, rowspan, ...cell style }`, `content` as a text box's. The cells cover the grid exactly once:
  each takes the first column of its row no rowspan from above holds, and the first row sets the column count.
    - `frame: { x, y, w?, h? }`: the table's width is frame `w` shared evenly, or `columns` (inches each), one of the two.
      Its rows are frame `h` shared evenly, or `rowHeights` (inches each), or, with neither, as tall as their text; a row
      always grows to fit its text.
    - `style`: the cell style every cell inherits. Cell style is the text and paragraph style plus `valign`, `fill`,
      `inset` (points, one value or `[top, right, bottom, left]`) and `border`: one line `{ color, width, dash }` for
      every side or `{ top, right, bottom, left }`, a side left out having none; `dash` is `"solid"` or `"sysDash"`.
    - `paginate: { headerRows, startY }`: the rows that do not fit above the page's bottom 0.5in continue on new pages
      right after this one, the first `headerRows` rows (default 0) repeated at the top, the table `startY` inches from
      the top (default 0.5). Rows are split as PptxGenJS `autoPage` estimates them (characters per line from the font
      size), not by measuring the text; the runs keep their spaces and line breaks. A paginated table takes no frame
      `h` or `rowHeights`.
- `component(frame, { type, version, props })` / `{ kind: "component", frame, component }`: a component as
  `addComponent()` draws it ([COMPONENTS.md](COMPONENTS.md)). `props` are JSON values; the definition that renders them
  is code, registered for each build through `options.components` (see [Output](#output)). The frame is
  `{ x, y, w, h }`, without rotation or flips.
- `svg(frame, markup, { altText }?)` / `{ kind: "svg", frame, svg, altText }`: an SVG drawing, scaled to the frame
  `{ x, y, w, h }` as `addChartEx({ renderer: "svg" })` draws it. The markup stays SVG in the HTML. It must be one
  `<svg>` root of drawing elements (shapes, paths, text, gradients, clip paths, ...) nesting at most 256 deep, with no
  event handler attributes and no external references; anything else is a `CoreValidationError` at its `svg` path. The
  WASM renderer draws the [SVG subset](HTML_PROFILE.md#parsing-wasm) and names an element outside it.
- Text style: `font`, `size`, `color`, `bold`, `italic`, `underline`, `strike` (`"single"`, `"double"`), `baseline`
  (`"super"`, `"sub"`), `letterSpacing`, `highlight`, `link: { url }`. Paragraph style: `align`, `lineSpacing`
  (`{ multiple }` or `{ exact }`), `spaceBefore`, `spaceAfter`.
- A link is drawn in the colour and underline it inherits; there is no separate hyperlink style.

**Units are PptxGenJS's:** frame `x`, `y`, `w`, `h` are inches, or `"50%"` of the page; image `sizing`, table
`columns`, `rowHeights` and `startY` are inches; `size`, `letterSpacing`, spacing, `inset` and line and border `width`
are points. Colours are `"#RRGGBB"`. `rotate` is in degrees.

**Defaults and inheritance:** `CORE_DEFAULTS` holds every value a spec may leave out: Calibri 18pt black, not bold,
italic, underlined or struck, normal baseline, left-aligned, single spacing with no space before or after, a
top-aligned box with PowerPoint's Normal inset (3.6pt top and bottom, 7.2pt left and right), wrapping, and a paginated
table that repeats no header rows and continues 0.5in from the top. A text box inherits `CORE_DEFAULTS`, then its
`style`, the paragraph, the run. A table cell starts from the same defaults (so 18pt, not PptxGenJS's 12pt, and no
border), then the table's `style`, the cell, the paragraph, the run. A shape or text box without `fill` or `line` has
none; an image without `sizing` is stretched to its frame; a frame without `rotate`, `flipH` or `flipV` is upright. A
value the spec leaves out is never PptxGenJS's default, and no options object is shared between runs.

**Limits:** page sides from 1 to 56 inches; positions from -1,000 to 1,000 inches and sizes from 0 to 1,000 (or the
same as a percentage); `rotate` from -360 to 360; `size` from 1 to 4,000pt; `letterSpacing` from -4,000 to 4,000pt;
line and border `width` up to 1,584pt; `lineSpacing.multiple` up to 9.99; `exact`, `spaceBefore`, `spaceAfter` and
`inset` up to 1,584pt; table `columns`, `rowHeights` and `startY` up to 56 inches; `transparency` from 0 to 100. Images
and image paths have the limits of `imageSources`.

## Output

`toModel(spec, options?)`, `toHtml(spec, options?)` and `toPdf(spec, options?)` return `{ value, warnings }`: the
model (with `version: 1`, as `getModel()` writes it), the HTML document, or the PDF bytes, and what was laid out
differently than asked without failing.
`options.target` is `"powerpoint"` (default) or `"libreoffice"`. `options.renderer` draws the PDF; under Node and Bun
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
`compareSnapshots()` ([SNAPSHOTS.md](SNAPSHOTS.md)).

The model works with `modelToHtml` and `modelToPdf`; a model with components needs their definitions there too
(`components`, a `ComponentRegistry` or any `{ get(type, version) }`).

## Errors

The spec is checked whole before anything is laid out. Unknown keys, wrong types, values out of range, unknown
presets, image data that is not a data URI, unknown sizing types, table cells outside or short of the grid, column
widths or row heights of another count, component props that are not JSON, components that `options.components` did
not register, and other spec versions throw one `CoreValidationError` whose `issues` list
every problem as `{ path, message }`, with paths such as `pages[1].objects[0].frame.w` or
`pages[0].objects[2].rows[1][0].colspan`. A paginated table whose first row does not fit below its `y`, and SVG markup
that is not one drawable `<svg>` root, throw one too, when the object is laid out. Errors reading an image
(`UnresolvedImageError`, a missing file, a refused URL), a component's own validation and rendering errors, a
registration that fails (a type registered twice), and the renderer's errors (`UnsupportedFeatureError`,
`MissingFontError`) come through as they do for PuppeteerGen. The spec is copied, never modified.

## Not yet

Use `PuppeteerGen` for these meanwhile:

- Bullets and numbering, tab stops, text direction, autofit, shadows, glow, gradient fills, transparency of fills and
  lines, line heads, rounded image corners (`rounding`), image shadows, links to a page, link tooltips.
- Table: `autoPageLineWeight` and `autoPageCharWeight`, a paginated table's bottom margin (fixed at 0.5in), a check
  that no rowspan of a paginated table crosses a page break, cell text direction, `tableToSlides()`.
- Charts (`addChart()`, `addChartEx()` with ECharts options): they wait for an agreed chart spec.
- Slide masters, placeholders, backgrounds, slide numbers, notes, rotation and flips of components and SVG objects.
- Units other than inches, points and page percentages: they come later as separate methods, not in this spec.
