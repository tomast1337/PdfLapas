# Components

`addComponent` places application-defined HTML (or React) content on a slide. It is a PdfLapas
extension: standard PptxGenJS has no such method. Components are drawn by the Puppeteer backend and
the `/html` entry. The WASM backend lays a component's HTML and CSS out with Blitz and throws, by name, on
what it does not draw (see [WASM backend](#wasm-backend)).

## Custom HTML components

Register versioned application components on each presentation, then place them
with the same inch-based coordinates used by the standard drawing methods:

```typescript
import PuppeteerGen from "@pdflapas/pptxgenjs";
import { z } from "zod";

const metricSchema = z.object({ label: z.string().default("Revenue"), value: z.number() });
const pres = new PuppeteerGen();
pres.registerComponent("acme/metric", 1, {
    schema: metricSchema,
    render(props, { document, width, height }) {
        const card = document.createElement("div");
        card.style.cssText = "height:100%;padding:12px;box-sizing:border-box;background:#eef2ff";
        // textContent safely represents data as text. Context dimensions are pixels.
        card.textContent = `${props.label}: ${props.value}`;
        return card;
    },
});
pres.addSlide().addComponent({ type: "acme/metric", version: 1, props: { label: "Revenue", value: 42 } }, { x: 1, y: 1, w: 3, h: 1, objectName: "revenue-card" });
await pres.writeFile({ fileName: "metrics.pdf" });
```

`addComponent` is a PuppeteerGen extension. It returns the slide for chaining.
`x`, `y`, `w`, and `h` are required finite numbers, in inches below 100 and EMU from 100 on as in
`addText`; dimensions must be
positive. Components follow insertion order and clip content to their box.
`objectName` is optional. Other drawing options (rotation, percentage geometry,
fill, etc.) are currently unsupported: style the inner HTML in the renderer.
Component default overflow is tracked in `packages/pptxgenjs/src/defaults.ts`.

A component's type and positive integer version select an exact registration.
Different versions can coexist; duplicate registration and unknown versions
throw. Registries belong to a presentation and are also shared with its existing
and automatically created slides. Register definitions before calling
`addComponent` or replaying a recording. `addComponent` renders the component once
so that validation and render errors throw there, then records only its type,
version and props; `toHtml()` and `toPdf()` render it again from that record, in
a fresh document. Keep renderers pure: the same props must give the same markup.
`context.idPrefix` is unique in the deck and the same on every render of the
object; prefix element ids with it.

Props must be a plain JSON object (no functions, undefined, dates, cycles or DOM
nodes). They are copied before validation/rendering. The optional validator throws
on invalid application data. The renderer returns an HTML string or an HTMLElement
created with the supplied document; elements are cloned, so event listeners and
other runtime state are not part of the output. React/Vue hydration and async
renderers are not supported. Fetch data before generation.

HTML renderers are trusted application code, not a sandbox. Prefer DOM creation
and `textContent` for user data; sanitize any untrusted HTML before returning it.
Use inline styles or explicitly scoped CSS: components share the slide document,
so global selectors can affect other elements. `<img src>` paths and URLs enter
the normal image-resolution pipeline before PDF generation. Use embedded images
for portability. `srcset` is rejected; CSS background URLs, external stylesheets,
SVG external references and web fonts are not bundled by this API and should be
embedded or supplied by the application. The Puppeteer renderer prints with
JavaScript off and fetches no URL from the HTML, so scripts in component markup
do not run and such references stay empty.

The `pptx-serializer` workspace package in `icap-dev-tools` records the same
`addComponent(input, options)` contract. Its document contains only type,
version, props and geometry—not renderer functions. Register definitions inside
the replay factory. Unknown types remain editable in saved data but fail clearly
when rendered without a matching registration. For changed props schemas, add a
new version and migrate documents explicitly. Standard PptxGenJS has no
`addComponent` method; replaying a component document into it requires an adapter.

## React components (optional)

Install matching React 19 packages in the consuming application:

Add `@pdflapas/react` to `dependencies` from the release zip (README, "Install"), then:

```sh
npm install react@19 react-dom@19
# TypeScript applications also need their React types:
npm install --save-dev @types/react@19 @types/react-dom@19
```

The adapter is a separate package, `@pdflapas/react`. Importing
`@pdflapas/pptxgenjs` alone does not load or require React.

```tsx
import PuppeteerGen from "@pdflapas/pptxgenjs";
import { registerReactComponent } from "@pdflapas/react";

import { z } from "zod";

const metricSchema = z.object({ label: z.string().default("Revenue"), value: z.number() });
type MetricProps = z.output<typeof metricSchema>;

function MetricCard({ label, value }: MetricProps) {
    return (
        <div style={{ height: "100%", background: "#eef2ff", padding: 16, boxSizing: "border-box" }}>
            <strong>{label}</strong>
            <div>{value}</div>
        </div>
    );
}

const presentation = new PuppeteerGen();
registerReactComponent(presentation, "acme/metric", 1, MetricCard, {
    schema: metricSchema,
});
presentation.addSlide().addComponent({ type: "acme/metric", version: 1, props: { label: "Revenue", value: 42 } }, { x: 1, y: 1, w: 3, h: 1 });
await presentation.writeFile({ fileName: "react-metrics.pdf" });
```

`registerReactComponent` returns the presentation and uses the existing versioned
component registry. Prefer `schema` with a shared Zod definition: its output type
must match the React props, and its defaults/refinements run before rendering.
The `parseProps` callback remains supported. One of `schema` or `parseProps` is
required: the props come from the model, and a stored or received model can hand the
component any value, such as a `javascript:` URL for an `href`. A component that
only ever renders models you produce can say so with
`parseProps: props => props as MetricProps`.

HTML `registerComponent` also accepts `schema`, inferring `render` and `validate`
props from its output. A legacy `validate` callback can add checks after parsing.
Input and parsed props must remain plain JSON objects. Schemas are synchronous;
async refinements/transforms are unsupported. Saved props are schema inputs and
are never overwritten with parsed outputs, so transforms run once per render.
Keep the same versioned schema in a shared package used by the editor, HTML and
React code; schemas and component functions never enter the serialized document.

The adapter renders function or class components with React's synchronous
`renderToStaticMarkup`. It gives each component's tree its own `useId` prefix
from `context.idPrefix`, so ids are unique in the deck and the same on every
render. React components can be composed normally; wrap
them in another component to supply providers or application themes. Use inline
styles or supply the corresponding scoped CSS; importing a CSS module does not
bundle its stylesheet into the PDF.

Output is static HTML: event handlers, client effects, hydration and browser-only
APIs are not available. Load data before rendering. Suspense emits its fallback
rather than waiting for asynchronous content, so async components that need to
resolve before export are not supported by this adapter. React elements, callbacks
and component functions are not serializable props; keep those in registered code.

The serializer's `addComponent` data is unchanged. Register the React adapter in
the replay factory, then replay the document normally. The same React component
can later be mounted interactively by an editor, with the editor updating the
saved props; this adapter only handles static export.

Run the repository example with `node examples/react-component.ts`.

## WASM backend

The WASM backend (and `@pdflapas/native`) lays a component's markup out with
[Blitz](https://github.com/DioxusLabs/blitz) (html5ever, Stylo and Taffy) under the deck's stylesheet, as
Chromium does, and draws the result itself: text stays real, extractable PDF text. Block, inline,
`inline-block`, flexbox and grid layout, padding, margins, gaps, classes and `<style>`, background colors,
borders, `border-radius`, `overflow` clipping, `opacity`, [box effects](#box-effects), the font properties,
`letter-spacing`, `word-spacing` and `text-align: justify` work, so the metric
cards above draw as they do in Chromium:

```typescript
pres.registerComponent("acme/badge", 1, {
    schema: z.object({ label: z.string() }),
    render: ({ label }) => `<style>.pill{display:inline-block;padding:4px 8px;border-radius:9px;background:#EEF2FF}</style><div class="pill"><b>${label}</b></div>`,
});
```

Tables work too, within [the limits below](#tables), and so do `<img>` and inline `<svg>`
([below](#images-and-svg)), and so do shadows, gradients and transforms ([below](#box-effects)), and text
decoration, list markers and floats ([below](#inline-and-lists)). Form controls, filters and grooved and ridged
borders are not drawn yet, and nothing is fetched
(`@font-face`, `@import` and `url(...)` are errors; fonts come from the renderer's `fonts`): the WASM renderer throws,
naming the slide, the object, the component and the element or property (`onUnsupported: "warn"` does not
skip it). Render such components with Puppeteer. The exact list is in
[HTML_PROFILE.md](./HTML_PROFILE.md#parsing-wasm). How each CSS feature scores against Chromium, per renderer, is
in [CSS_SUPPORT.md](./CSS_SUPPORT.md).

### Tables

`<table>` draws in both renderers as Chromium lays it out: `<thead>`, `<tbody>`, `<tfoot>`, `<tr>`, `<td>`, `<th>`,
`<colgroup>` and `<col>` (or the matching `display: table-*` values); `colspan` and `rowspan`; `table-layout: auto`
(column widths shared out as CSS Tables 3 and Chromium do) and `fixed`; `width` on the table, cells and `<col>` in
lengths or percentages; `border-collapse: separate` with `border-spacing`, and `collapse`, its border conflicts
resolved as CSS 2.1 does (`hidden`, then width, then style, then cell over row over row group over column over
column group over table); backgrounds on the table, row groups, rows, column groups, columns and cells; `padding` on
cells; `vertical-align: top`, `middle` and `bottom` on cells.

These are errors naming the element or property, as above, since Blitz does not lay them out as Chromium does or
pdf-core does not draw them yet:

- `<caption>`, and text or boxes that are not table parts where only table parts go (directly in a `<table>`,
  `<tbody>` or `<tr>`, or a `<td>` outside a row): Chromium wraps those in anonymous table boxes, Blitz builds none;
- `vertical-align` other than `top`, `middle` and `bottom` on a cell (Blitz puts `baseline` text at the top);
- in `border-collapse: collapse`, a border style other than `solid`, `dashed` and `dotted`, a translucent border
  color, `background-image` or `box-shadow` on a cell, `transform` on any table part, and, in a table with
  visible borders, a row with fewer cells than the table has columns (a grid slot no cell covers);
- a `rowspan` reaching past its row group or the table, or `rowspan="0"`;
- `opacity`, `position` other than `static` and `relative`, or `visibility: collapse` on a table part;
  `position: relative` with an offset on a row, row group or column, or on a cell of a `border-collapse: collapse`
  table; `empty-cells: hide`, and `direction: rtl` on the table.

Column widths match Chromium's to a fraction of a pixel; a spanning cell wider than its columns grows them in
proportion to their max-content widths, which can differ from Chromium's when some of those columns have
percentage or length widths.

### Images and SVG

`<img>` and inline `<svg>` draw in both renderers, each as one picture in its content box, as Chromium paints
replaced content:

- **`<img>`** with a `data:` URI source (base64) of a PNG, JPEG, GIF (its first frame), WebP or SVG image. Without a
  `width` or `height`, the box takes the picture's own size, or keeps its ratio when one is set, as in Chromium.
  `object-fit` (`fill`, `contain`, `cover`, `none`, `scale-down`) and `object-position` place the picture in the
  content box, which clips it, with the inner corners of `border-radius`; `padding`, borders, a background and
  `opacity` on the `<img>` draw as on any box. The pictures count against the renderer's image pixel limits
  (`IMAGE_PIXEL_LIMITS`), checked from their headers before decoding.
- **Inline `<svg>`** is drawn as vectors in its laid-out box, read as an SVG image: its markup in the SVG namespace,
  with the `font-family`, `font-size`, `font-weight` and `font-style` it inherits from the component set on its root.
  Its `width` and `height` attributes, or CSS, size the box; its `viewBox` and `preserveAspectRatio` fit the drawing
  into it.

These are errors naming the element, as above:

- an `<img>` whose `src` is a path or URL (`toHtml()` inlines the images it resolves, but a component never loads a
  file or URL itself), or a `data:` URI that is not base64 or does not decode;
- an SVG, inline or as an image, outside the SVG subset the WASM renderer reads (shapes, paths, groups, single-line
  `<text>`, linear gradients and clip paths; no `<use>`, `<style>`, `<foreignObject>`, `<image>` or filters; see
  [HTML_PROFILE.md](./HTML_PROFILE.md#parsing-wasm)).

Where the result still differs from Chromium: an inline `<svg>` that gets no size from its attributes or CSS is
300 x 150 px (Chromium stretches one with a `viewBox` across its container); a `fill` or `stroke` inherited from
the HTML around it is not resolved into the SVG (`currentColor` is: it takes the inherited `color`); inherited text in a generic family
(`sans-serif`) draws in the SVG's default face; `object-fit` does not apply to an inline `<svg>` (its
`preserveAspectRatio` does).

### Inline and lists

These draw in both renderers as Chromium paints them (the display list carries them as fills, clips and text, so
the PDFKit renderer draws them unchanged):

- **`text-decoration`**: `underline`, `overline` and `line-through` with `text-decoration-color`, `-style`
  (`solid`, `double`, `dotted`, `dashed`, `wavy`), `-thickness` (`auto`, `from-font`, a length or percentage)
  and `text-underline-offset`. Each decorating box's lines reach the text inside it, across line breaks and into
  its inline children, but not into an inline-block, a float or a positioned box; their position and thickness
  come from the decorating box's font as Chromium's do (`auto` thickness a tenth of the font size, at least 1 px;
  the underline below the baseline by half of it, the line-through a third of the ascent above it). Underlines
  and overlines skip the glyphs' ink (`text-decoration-skip-ink: auto`), cut out by the thickness each side of
  the ink. The default link underline (`a[href]`, in `#0000EE`) draws. A wavy line is the renderer's own wave,
  not Chromium's.
- **List markers** (`display: list-item`): `disc`, `circle` and `square` bullets as shapes (no bullet text to
  extract, as in Chromium's PDF), `decimal`, `lower-alpha`/`upper-alpha` (and `-latin`), `lower-roman`/`upper-roman`
  and string markers as text (`"3. "`, extracted with the item), and `none`; `list-style-position` `outside` (the
  marker on the item's first line, its first block child's when it has one) and `inside`; `<ol start>`,
  `<li value>` and `<ol reversed>`. The marker takes the item's colour and font.
- **`float: left` and `right`**, boxes and images, with `clear`: the text beside them wraps round them, as Blitz
  lays them out.
- **`<hr>`** with the browser's inset border (grey #9A9A9A top and left, #EEEEEE bottom and right, as Chromium
  paints it whatever its `color`), and `inset` and `outset` borders on any box, shaded per side as Chromium does.

These are errors naming the element and property, as above: `text-underline-position` other than `auto`,
`text-decoration-skip-ink` other than `auto` (Stylo does not read it), `list-style-image`, `::marker` rules, and a
`list-style-type` other than those above.

### Box effects

These draw in both renderers as Chromium paints them, in Chromium's order (outer shadows, background color,
gradients, inset shadows, border, content):

- **Borders** `dashed`, `dotted` and `double`, each side in its own style and clipped to its mitred corner. Dashes
  follow Chromium's lengths for the border width (2 widths long and 1 apart from 3 px, 3 and 2 below), the gap
  stretched so that a dash ends each end of the side; dots are round past 3 px wide, square below; a `double`
  border is two stripes of a third of the width each, solid under 3 px. Collapsed table borders take `dashed` and
  `dotted` too.
- **`box-shadow`**, outer and `inset`, with offset, blur, spread and several shadows: the shape (radii grown or shrunk
  by the spread as CSS says) is blurred by a Gaussian of half the blur radius, an outer shadow clipped to outside the
  border box and an inset one to the padding box. The blur is rasterized once by pdf-core, so both renderers draw
  the same mask: an image XObject with the blur as its soft mask, a few px larger than the shadow. A shadow without
  blur is a vector fill. Blurred shadows count against the render's effect sample budget.
- **`linear-gradient()`** (angles, `to <side>` and `to <corner>`) and **`radial-gradient()`** (`circle` or
  `ellipse`, a length or `closest-side`, `farthest-side`, `closest-corner`, `farthest-corner`, `at <position>`)
  backgrounds, several layers, stops at lengths or percentages, as PDF shadings sized to the padding box and
  painted over the border box. A transparent stop takes its neighbours' colour, as CSS's premultiplied
  interpolation shows it.
- **`transform`** (and `rotate`, `scale`, `translate`), 2D, about `transform-origin`, nested: the box and
  everything in it is drawn through the matrix, and its text stays extractable PDF text. A transform that flattens
  the box (`scale(0)`) draws nothing.

These are errors naming the element and property, as above:

- `repeating-linear-gradient()`, `repeating-radial-gradient()`, `conic-gradient()`, `url()` images, interpolation
  hints (a lone percentage between stops), interpolation in a color space other than sRGB (`in oklab`), a radial
  stop at a negative position, and `background-size`, `background-position`, `background-origin` or
  `background-clip` other than their initial values with a gradient;
- a 3D transform (`rotateX()`, `perspective()`, `matrix3d()`, ...);
- `transform` or `box-shadow` on an inline box, and `background-image` or `box-shadow` on a collapsed table cell;
- `border-radius` with a dashed or dotted border.

Where the result still differs from Chromium: a gradient pads past the padding box into the border area where
Chromium repeats it as a tile, which only a dashed, dotted, double or translucent border shows; a default-method
gradient with a modern color (`oklch()`) interpolates in sRGB.

### MathML

`<math>` draws in the WASM renderer as Chromium's MathML Core layout draws it in a font without an OpenType MATH
table (pdf-core's `mathml.rs` places each element on Blitz's measure of its tokens): `<mi>`, `<mn>`, `<mo>`,
`<mtext>`, `<ms>`, `<mspace>`, `<mrow>`, `<mstyle>`, `<mphantom>`, `<semantics>` (its first child), `<mfrac>` (with
`linethickness`), `<msup>`, `<msub>`, `<msubsup>`, `<msqrt>`, `<mroot>`, `<munder>`, `<mover>`, `<munderover>`
(`accent`, `accentunder`, `movablelimits`), `<mtable>`, `<mtr>` and `<mtd>`; `display="block"`, `displaystyle` and
`scriptlevel`; operator spacing, stretchy and large operators from a subset of MathML Core's operator dictionary
(`form`, `lspace`, `rspace`, `stretchy`, `largeop` override it); `mathvariant="normal"`. Text stays text. The `math`
generic family draws in Times New Roman (Liberation Serif) unless the component names a math font, and `<mi>`'s
mathematical italic letters fall back to DejaVu Serif, as fontconfig gives them to Chromium.

A `<math>` holding anything else is an error naming the element: `<mmultiscripts>`, `<menclose>`, `<merror>`,
`<mpadded>`, `<maction>`, an HTML element outside a token, or an element with the wrong number of children. A font's
MATH table is not read, so stretchy operators keep their glyph's size (centred on the axis) and radical signs do not
grow; Chromium stretches them only with such a font.

KaTeX's HTML output (`output: "html"`) draws as plain HTML and CSS: in a
[paginated HTML document](./BACKENDS.md#paginated-html-documents) its stylesheet's `@font-face` rules load its fonts
through the loader; in a component, give the renderer KaTeX's fonts instead.

### Fonts

A component's text is drawn only in the fonts the renderer was given (`fonts`, for example
`await loadSystemFonts()`): there is no fontconfig and nothing is fetched, so the same fonts give the same PDF on every
machine. Within that set, a `font-family` list resolves as Chromium resolves it on Linux (measured with
chrome-headless-shell in the pinned visual image):

- **Named faces** are tried in list order. A face without a font takes its metric-compatible alias, as fontconfig gives
  it to Chromium: Arial and Helvetica take Liberation Sans, Times New Roman and Times take Liberation Serif, Courier
  New and Courier take Liberation Mono, Calibri takes Carlito, Cambria takes Caladea.
- **Generic families** take the faces Chromium's default font settings name: `serif` is Times New Roman, `sans-serif`
  Arial and `monospace` Courier New, each through its alias. `cursive` (Script) and `fantasy` (Impact) draw in Times
  New Roman unless the renderer has that face, as do `ui-serif`, `ui-sans-serif`, `ui-monospace`, `ui-rounded`,
  `math` and `fangsong`. `system-ui` is the first face of the fallback chain below. A list that names no generic family ends with
  `serif`, Chromium's standard font. A component that sets no `font-family` inherits the deck's default font (the `body`
  rule of the deck stylesheet).
- **Weight and style** pick the nearest face of the family by the CSS font matching algorithm: with regular and bold
  faces only, 100 to 500 draw regular and 600 to 900 bold. `font-style: oblique` takes the family's italic face
  when it has no oblique one, as Chromium does. Only a face the family lacks is synthesized: bold is emboldened and
  italic slanted, as in Chromium.
- **Per character**, a character no face of the list has falls back to the slide text's chain: DejaVu Sans, Liberation
  Sans, then Noto Sans CJK JP. Han text whose `lang` is Japanese, Korean or Chinese takes that language's Noto Sans CJK
  face first, as Chromium does: `zh`, `zh-CN` and `zh-Hans` take SC, `zh-TW` and `zh-Hant` TC, `zh-HK` HK. An emoji no listed face has takes the registered colour emoji font. As in Chromium, a fallback face
  is its family's regular upright face whatever the text's weight and style, emboldened from weight 600 and slanted
  for italic; a bold run's Han under `lang` `ko`, `zh-TW` or `zh-HK` still takes that face's bold font when
  it comes from a font collection file (`.ttc`) such as Noto Sans CJK's.
- **Line positions** are where Chromium's print layout puts them: a line's font ascent, descent and line gap are
  rounded to whole device px at Puppeteer's print zoom (1/8 px) and its half-leading floored to one, while line tops
  and baseline shifts keep their fractions (`crates/vendor/parley/PATCHES.md`). Text starts from its box's unrounded
  position, while box backgrounds and borders keep Blitz's whole-pixel edges.

Where the result still differs from Chromium (see the fonts group of [CSS_SUPPORT.md](./CSS_SUPPORT.md)):

- **PDF font metrics.** The WASM renderer's PDF gives each font the OS/2 typographic ascent and descent, while
  Chromium and PDFKit give the `hhea` ones. The glyphs are drawn in the same place, but the word boxes a PDF reader
  computes differ, by 0.11 em for Liberation Mono's descent (`font-named-families`, `font-generic-families`). PDFKit's
  descent for Noto Sans CJK differs from Chromium's the same way (`font-cjk`).
- **Colour emoji in PDFKit.** PDFKit draws a component's colour emoji from CBDT bitmap fonts such as Noto Color Emoji
  (in its default fonts), as images in a Type 3 font as Chromium does; sbix, COLR and SVG colour fonts are not drawn,
  and slide text (outside components) does not fall back to a colour emoji face.
- **`@font-face`** is not loaded (an error, see above).

## PDFKit backend

`@pdflapas/pdfkit` has no CSS engine. It draws a component made only of nested sized `<div>` boxes (a `width`
and `height` in px or %, a background color, no text) itself. For any other component it loads
`@pdflapas/wasm`, which lays the markup out exactly as the WASM backend does, and draws that layout's display list
in PDFKit: the same boxes, clips, opacity groups and glyphs, with the text real and extractable. What the WASM
backend rejects, PDFKit rejects with the same error.

`@pdflapas/wasm` is an optional peer dependency of `@pdflapas/pdfkit`; add it to `dependencies` from the release
zip (README, "Install") to draw such components.

It is imported on the first render that has such a component, never for a deck without one, and kept with
one WASM renderer holding the PDFKit renderer's fonts; `await renderer.close()` frees it. Without the package,
the component is reported (an error by default, a `warnings()` line under `onUnsupported: "warn"`):

```text
slide 1: object 'Badge': component markup other than nested <div> boxes styled inline (text) is not drawn: install @pdflapas/wasm to draw it, PDFKit lays components out with it
```

### Display list format

`WasmRenderer.componentDisplayList(document)` returns the display list as JSON, and `readComponentDisplayList(json)`
from `@pdflapas/model` checks it (an `invalid` result names what is wrong) into the `ComponentDisplayList` type.
JSON keeps it readable and diffable, needs no parser in either package, and the Rust side writes it without
a serializer dependency. Version 1:

```text
{ version: 1,
  faces: [ { kind: "file", file, index, family }      // face `index` of the renderer's `file`th font
         | { kind: "embedded", font, family } ],      // the deck's `font`th @font-face font
  components: [ { x, y, width, height, ops } ] }      // document order; box in slide px
op = { kind: "fill", path, evenOdd, color }           // SVG path data (M L Q C Z), color [r, g, b, alpha]
   | { kind: "stroke", path, width, color }           // the path stroked, butt caps and mitred joins
   | { kind: "clip", path, ops }                      // ops clipped to the path
   | { kind: "opacity", opacity, ops }                // ops drawn as one group
   | { kind: "text", face, size, x, y, color, text,   // a run: pen at x on the baseline y
       embolden, skew,                                // synthetic bold stroke width, italic shear
       glyphs: [[id, advance, dx, dy, start, end]] }  // glyph id, px; UTF-16 range of `text` it shows
   | { kind: "image", x, y, width, height, src }      // a base64 data: URI picture over the rectangle
   | { kind: "linearGradient", x1, y1, x2, y2,        // the path (nonzero) filled from (x1, y1) at 0
       path, stops: [[offset, r, g, b, alpha]] }      // to (x2, y2) at 1, padded past both ends
   | { kind: "radialGradient", cx, cy, rx, ry,        // from the centre at 0 to the ellipse of radii
       path, stops }                                  // rx, ry at 1, padded past it
   | { kind: "transform", matrix: [a, b, c, d, e, f], ops }  // ops drawn through the matrix
   | { kind: "shadow", x, y, width, height, color,    // color through a width x height px mask at whole
       alpha }                                        // px (x, y); alpha base64, a byte per px, by rows
```

The `stroke`, `image`, `linearGradient`, `radialGradient`, `transform` and `shadow` ops came after the first lists: a list
without them reads the same as before, and an older reader refuses one that has them (an unknown kind), so the
version stays 1.

A glyph's `advance` is the pen step layout gave it, letter spacing, word spacing and justification included, so
a justified or spaced line needs no op of its own: a reader steps each glyph by its `advance`, not by the face's
width.

Lengths are px from the component box's top-left corner; a reader clips the ops to the box. A version other
than the reader's is invalid.

`WasmRenderer.documentDisplayList(document, { baseUrl, loadResource })` lays a paginated document
([BACKENDS.md](./BACKENDS.md#paginated-html-documents)) out into pages, loading its URLs as `render()` does, and
returns the same format with `pages` in place of `components`; `readDocumentDisplayList(json)` checks it into the
`DocumentDisplayList` type. It is what @pdflapas/pdfkit draws paginated documents from.
`documentDisplayListWithReport()` returns `{ json, warnings, missingFonts }`, the report read with the JSON, so
renders overlapping on one renderer cannot swap it.

```text
{ version: 1,
  faces: [ ...                                         // the kinds above, and
         | { kind: "resource", url, index, family } ], // face `index` of the font the loader loaded from `url`
  title: string | null,                                // the document's <title>
  pages: [ { width, height, ops,                       // page size in px; ops as above, px from its top-left
             links: [ { x, y, width, height,           // the link's box on the page
                        uri | page, top,               // a URL, or the page (from 0) and px from its top
                        tooltip? } ] } ] }             // the <a title>, when it has one
```

A reader of component lists refuses a `resource` face and a list with `pages`; the format is a superset, so the
version stays 1. A loaded image is a data: URI in its `image` op, as a component's is.

### Clipped text

Text that `overflow` clipping (or the component box) hides is left out of the PDF, as Chromium leaves it out:
not drawn and not in the text layer, so copy-paste and `pdftotext` do not return it. The rule is Chromium's,
measured with `pdftotext` on its PDFs, and it goes glyph by glyph: a glyph stays when the box of its ink
meets the bounds of every clip around it (a rounded clip counts as its bounding box), and a blank glyph such as
a space stays when its pen is inside them. A glyph the clip cuts through stays whole in the text layer, so a
word cut at the edge reads as far as it shows (`Charlie` cut through its `a` reads `Cha`); a glyph whose
advance reaches into the clip but whose ink does not is left out. Bitmap glyphs (colour emoji) have no outline to
measure and always stay. The display list holds only the glyphs that stay, each span of them a text run of its
own, so WASM and PDFKit extract the same words.
