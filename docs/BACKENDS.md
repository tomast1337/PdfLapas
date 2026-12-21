# Output and backends

How a presentation becomes HTML or PDF: the output methods, the default WASM backend, the opt-in Puppeteer
backend, custom renderers, the browser-safe `/html` entry and the PDFKit backend. The main class is still named
`PuppeteerGen` (the default export of `@pdflapas/pptxgenjs`); the samples below import it under that
name.

## HTML only

`toHtml()` returns the complete, self-contained HTML document (page CSS
included, every image inlined as a data URI) and its page size. It never
launches Chromium. `toPdf()` returns the PDF bytes from the configured renderer
without touching the filesystem; `writeFile()` is `toPdf()` plus a file write.

[HTML_PROFILE.md](./HTML_PROFILE.md) specifies that document: where each model field lives in it, and
which values it loses today.

The HTML is derived from the model alone: `toHtml()` is `modelToHtml(pres.getModel(), ...)`, and
`modelToHtml` is exported for producers that build the model JSON themselves. That JSON is untrusted
input, so `modelToHtml` first checks it with `parseModel`, which accepts plain JSON and throws an
`InvalidModelError` naming each wrong value's path (`model.slides[0].background: is not a CssColor ...`).
`modelToPdf` renders such a model with an injected renderer, through the same pipeline as `toPdf()`
([USAGE.md](./USAGE.md#rendering-a-model-modeltopdf-modeltohtml)).
Colors must be in the forms `colorToCSS` writes, page sizes finite and positive, links http(s), mailto or
`#slide-<n>`, data images `data:image/...;base64,` URIs, and objects carry no unknown keys. The model JSON
carries `version: 1` (`MODEL_VERSION`, from `@pdflapas/model`): `getModel()` writes it, and `parseModel`
refuses a model without it or with another version, so JSON stored by one release is never misread by a release
whose model changed. The version stays in the JSON; the HTML profile has its own and the PDF carries neither.
`toHtml()` skips the check: its model comes from the normalizer.

```typescript
import { modelToHtml, parseModel } from "@pdflapas/pptxgenjs/html";

// Optional dependencies: { components, resolveImage, createDocument }, with the /html defaults below.
const { html } = await modelToHtml(JSON.parse(stored));
// Or check without rendering: the typed model, or InvalidModelError.
const model = parseModel(JSON.parse(stored));
```

```typescript
import PuppeteerGen from "@pdflapas/pptxgenjs";

const pres = new PuppeteerGen();
pres.addSlide().addText("Hello", { x: 1, y: 1, w: 4, h: 1 });

const { html, pageSize } = await pres.toHtml(); // no browser launched
const pdf = await pres.toPdf(); // Uint8Array from the default WASM renderer
```

## Rendering stored, edited or hand-written HTML

Every renderer reads only `{ html, pageSize }`, so HTML that did not come from `toHtml()` in this process
renders too: a stored document, an edited one, or one written by hand.

| Input                                                                           | Puppeteer | WASM                                                                                   |
| ------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------- |
| `toHtml()` output, stored or edited, through `pptxHtmlDocument()`               | Yes       | Yes                                                                                    |
| Hand-written [profile v1 or v2](./HTML_PROFILE.md) through `pptxHtmlDocument()` | Yes       | Yes                                                                                    |
| Any other HTML, through `render({ html, pageSize })`                            | Yes       | Paginated, [a subset](#paginated-html-documents): an error names what it does not draw |

`pptxHtmlDocument(html)` (from `@pdflapas/pptxgenjs` or the browser-safe `/html` entry) checks that `html`
is a profile document (`<meta name="pdflapas-profile" content="2">`) and fills the values PptxGenJS
defaults (insets, line box, font, colors, the stylesheet; the list is in
[HTML_PROFILE.md](./HTML_PROFILE.md#completion)). It also reads the page size from the document. A
`toHtml()` result passes through byte for byte. `completeProfileHtml(html)` is the same completion step,
returning only the string. `htmlDocument(html)` from `@pdflapas/model` is the step after it, with no
PptxGenJS rules: it checks the version and reads the page size from the `@page` rule, and throws when
the document has none instead of filling it.

Edit the HTML and print it with Puppeteer: install `@pdflapas/puppeteer` and `puppeteer` (optional peers of
`@pdflapas/pptxgenjs`), keep `toHtml()` as it is, and hand the edited document to `PuppeteerPdfRenderer`.

```typescript
import { pptxHtmlDocument } from "@pdflapas/pptxgenjs";
import { PuppeteerPdfRenderer, printHtml } from "@pdflapas/puppeteer";
import { createWasmRenderer, loadSystemFonts } from "@pdflapas/wasm";

const document = pptxHtmlDocument(storedHtml.replace(">Draft</span>", ">Final</span>"));
const viaChromium = await new PuppeteerPdfRenderer().render(document);
const viaWasm = await (await createWasmRenderer({ fonts: await loadSystemFonts() })).render(document);

// Puppeteer prints any HTML: the escape hatch for fully custom HTML and CSS. WASM paginates a subset of it.
const custom = await new PuppeteerPdfRenderer().render({ html: myHtml, pageSize: { width: 10, height: 5.625, name: "Custom" } });

// The document as Puppeteer prints it, print workarounds written in, to open in a browser (Chromium only, not for WASM).
const printed = printHtml(document.html);
```

### Paginated HTML documents

`WasmRenderer.render({ html, pageSize })` lays out HTML that is not a profile document (no
`pdflapas-profile` in it) with the same engine it draws components with ([COMPONENTS.md](./COMPONENTS.md)),
and splits it into pages, as Chromium prints it. Puppeteer stays the reference. The other renderers paginate the
same subset, with the same `render(document, { baseUrl, loadResource })` options and errors:

- **Native** (`@pdflapas/native`) runs the same Rust code, the loader's rounds in JavaScript as WASM runs them,
  and writes the same bytes.
- **PDFKit** (`@pdflapas/pdfkit`) has @pdflapas/wasm (its optional peer dependency, as for components) lay the
  document out into one display list per page (`documentDisplayList()`, [COMPONENTS.md](./COMPONENTS.md#display-list-format))
  and draws each page from it: its size, its content, its links (a URL as a URI annotation with the `title` as its
  tooltip, `#id` as a named destination) and the `<title>`. A font the loader loads is parsed with fontkit and
  embedded as a subset, as PDFKit embeds any face; a CBDT colour bitmap face's glyphs are drawn as images (a Type 3
  font), and a face it cannot draw (an sbix, COLR or SVG colour font) is reported in `warnings()`.

The pools (`createWasmRendererPool()`, `createNativeRendererPool()`, `createPdfkitRendererPool()`) paginate too,
without a loader: their documents cross into threads.

- **Page box.** `@page { size; margin }`: the size keywords (`A5`, `A4`, `A3`, `B5`, `B4`, `JIS-B5`,
  `JIS-B4`, `letter`, `legal`, `ledger`), with `portrait` or `landscape`, or one or two absolute lengths.
  `pageSize` is the size when no `@page` rule sets one; margins default to 0, as the Puppeteer renderer
  prints. Chromium puts the page area at whole px (a 28.8px margin starts the content at 29px), and so does
  the renderer.
- **Page selectors.** `@page :first`, `:left` and `:right`, each with its own size and margins, cascade by
  specificity, then source order, over the plain rule. Pages are right-first, as Chromium prints them: page 1
  is a right page. `:blank` is read and matches no page, as in Chromium, which adds no blank page for a
  left or right break. The pages of one page name are laid out at one width, so their widths less their left
  and right margins must be the same; a `:first` page of another size or margins of another width throws
  (Chromium lays each page out at its own width).
- **Named pages.** `page: <name>` puts an element on pages of that name (`auto`, the initial value, takes its
  parent's). A change of name between siblings forces a break, even under `break-before: avoid` and with no
  `@page <name>` rule; a box starts and ends with the names of its first and last children, as Chromium
  propagates them, flex and grid containers included. `@page <name>` rules, alone or with the selectors
  (`@page chapter:first`), set those pages' size, margins and margin boxes, and cascade by specificity (the
  name, then `:first`, then `:left` or `:right`), then source order; `:first` is the document's first page only.
  Each run of pages of one name is laid out at its own width, so named pages of other sizes and orientations
  lay their content out as Chromium does.
- **Fixed and sticky boxes.** A `position: fixed` box is laid out once against the first page's area and drawn
  on every page at that place, over the page's content, with its links, as Chromium prints it. A
  `position: sticky` box is placed as if the document were scrolled to its top, the first page's area being the
  scrollport, and held inside its containing block.
- **Margin boxes.** All 16 (`@top-left-corner` to `@left-top`) with `content` strings, `counter(page)` and
  `counter(pages)`, drawn on every page whose rule has them. The three boxes of each side are sized from
  their contents' min- and max-content widths as CSS Paged Media 3 §5.3.2 says, with its default
  alignments. A box inherits from the `@page` context, which inherits from the root element (so set the
  font on `<html>`, not `<body>`), and takes `color`, `font` and its longhands and `line-height` from the
  `@page` rule; in the box: those, `background` and `background-color`, `border*`, `padding*`,
  `text-align` and `vertical-align` (`top`, `middle`, `bottom`). Other box properties and counters other
  than `page` throw.
- **Page counter.** `counter-reset: page N` and `counter-increment: page N` on an `@page` rule, as Chromium
  counts: a page that resets shows N and leaves the count of the next pages as it was; every other page
  adds its increment (1 by default, also for `none`). `counter(pages)` is the number of pages.
- **Header and footer templates.** Not offered: the Puppeteer renderer's document is `{ html, pageSize }`,
  with no `headerTemplate` or `footerTemplate`; margin boxes are the way to header and footer text.
- **Breaks.** Between blocks (the margins at an unforced break are dropped, a forced break keeps the next
  box's top margin), between the lines of a block (`orphans` and `widows`, 2 by default), between table
  rows (the `<thead>` and `<tfoot>` rows repeat on every page while together they take at most half of it)
  and in the empty end of a box taller than its content. `break-before`, `break-after` (`page`, `avoid`;
  `left`, `right`, `recto` and `verso` break the page as Chromium prints them, adding no blank page) and
  `break-inside: avoid` are honoured, as are their `page-break-*` aliases (`always`). A box that fits no page, or has no break that does, is cut where the page ends.
- **Breaking inside flex, grid and table rows.** A column flex container breaks between and inside its items
  as blocks do. In a row flex line, a grid row or a table row that a page end crosses, each item or cell breaks
  at its own lines (with `orphans` and `widows`) and continues at the top of the next page, as Chromium does
  even when the row would fit the next page; what follows the row starts below its longest item. An item with
  `break-inside: avoid` that fits a page pushes its whole row. A table row broken inside repeats the
  `<thead>` and `<tfoot>` rows on each page.
- **Box decorations at a break.** `box-decoration-break: slice` (the default): a box broken across pages
  reaches the end of each page, its background, gradient, borders and shadow stretched over the whole box, and
  each page shows its slice of them. `clone`: each fragment is a box of its own, with its own borders,
  padding, radius, shadow and background or gradient; the box's bottom border and padding end each page and its
  top ones start the next, so less of its content fits each page.
- **Links.** `<a href>` (http, https, mailto) is a link annotation on each page it shows on; `href="#id"`
  goes to the page and place of the element with that id. Links are underlined by default, as in Chromium.
- **Text decoration, lists and floats** draw as [COMPONENTS.md](./COMPONENTS.md#inline-and-lists) lists. A
  decoration breaks with its lines, each page drawing its own; a list marker goes with its item's first line. A
  float is not split: the breaks beside it count against it, as `break-inside: avoid` does, unless it is taller
  than a page, when it is cut.
- **Title.** `<title>` is the PDF's title.
- **Resources.** Without a loader, images are data URIs and the renderer loads no file or URL: an `<img>`,
  `<link>`, `@import`, `@font-face` or `url()` naming one throws. With one, see Loading resources below.

#### Loading resources

`render(document, { baseUrl, loadResource })` draws the URLs a document names from bytes the caller loads; the
renderer never fetches anything itself, and without `loadResource` nothing changes from the above.

```typescript
const pdf = await renderer.render(
    { html, pageSize },
    {
        baseUrl: "https://example.com/report/",
        loadResource: async (url, kind) => {
            // The document chooses the URLs: fetch only from origins you trust.
            if (new URL(url).origin !== "https://example.com") {
                throw new Error(`not loading ${url}`);
            }

            return new Uint8Array(await (await fetch(url, { redirect: "error" })).arrayBuffer());
        },
    },
);
```

- **Who is asked.** The URLs are the document's, so a document from user input can name an internal host or a
  cloud metadata address: the loader must check each URL against the origins it trusts, as above. Only http: and
  https: URLs, and those of `baseUrl`'s own scheme (a `file:` base loads `file:` URLs), reach the loader; any
  other, from a `<base href>` or not, throws naming it.

- **What is loaded.** `<img src>`, `url()` in `background-image` (and `background`), `<link rel="stylesheet" href>`,
  `@import` in a `<style>` or a loaded stylesheet, and `url()` sources of `@font-face`. `kind` is `"image"`,
  `"stylesheet"` or `"font"`; `url` is absolute. data: URLs are not passed to the loader: an image's is
  decoded as it is, a stylesheet or font in one throws.
- **Base URL.** Relative URLs resolve as a browser resolves them: against the document's first `<base href>`
  (itself resolved against `baseUrl`), else `baseUrl`, which must be absolute; a stylesheet's against its own
  URL. A relative URL with neither does not resolve, and its element throws. A `<base href>` whose origin is not
  `baseUrl`'s, or without `baseUrl` one that is not http: or https:, is not applied, with a warning in
  `warnings()`: relative URLs keep to the caller's origin. Absolute URLs in the document can still name any
  origin, so the loader's own check stands.
- **Order.** The renderer parses the document and lists its URLs, the loader is called for all of them at once,
  then for the stylesheets and fonts the loaded stylesheets name, and so on; then the document is laid out with
  every byte in hand. The bytes are applied in the order the URLs were listed, so the PDF does not depend on which
  load finishes first.
- **Checks.** A loaded image goes through the same checks as a data URI: its format is read from its bytes (PNG,
  JPEG, GIF, WebP or SVG, never the URL or a declared type) and its pixel count is capped (`IMAGE_PIXEL_LIMITS`).
  A font must be a TrueType or OpenType file, as `fonts` must; WOFF, WOFF2 and `local()` sources are skipped, and
  an `@font-face` with no other source throws. Each `@font-face` font draws its rule's family and is embedded in
  that document's PDF only.
- **Limits** (`DOCUMENT_RESOURCE_LIMITS`): at most 256 URLs, 50 MiB a resource, 128 MiB in all, and 8 rounds of
  loading (the document's own URLs, then each level of imports). Past one, `render()` throws naming the limit and
  the URL, before anything is drawn.
- **Failures.** A loader that throws, or returns nothing, fails the render with an error naming the kind and URL
  (and the loader's error as its `cause`), as an image that does not decode does: nothing is drawn without it.
- **Drawn.** A background image is drawn at its natural size (an SVG without one fills the padding box) from
  the padding box's top-left corner, with `background-repeat` `repeat`, `repeat-x`, `repeat-y` or `no-repeat`,
  clipped to the border box. `background-size`, `background-position`, `background-origin`, `background-clip`,
  `space` and `round`, `list-style-image`, `border-image`, other `<link>` relations and `@page` rules in an
  imported stylesheet throw.

Not drawn yet, each refused with an error naming it: a `background-image` on the root or
`<body>` (the page background), and what [COMPONENTS.md](./COMPONENTS.md) lists for components. A row nested in an item of a row breaking inside, a table row a `rowspan` cell
crosses, and a transformed box do not break inside: one taller than the page is cut. A forced break inside an
item of a row is taken as an unforced one, and a middle or bottom aligned cell's content stays where it is laid
out. A table row broken inside does not repeat the `<thead>`'s bottom border on the next page. An `@page` rule
inside `@media` applies whatever the media. A change of page name inside a table, or between the items of a
flex or grid row, does not break. Later runs of named pages keep the first page's height as the viewport height
(`vh`).
Margin boxes at fractional margins may sit up to 1px from where Chromium draws them: it rounds their edges
by a rule the renderer does not follow (whole-px margins match).
Missing fonts are not reported for documents.

WASM errors name the place, as in `invalid PdfLapas HTML: slide 1: object 'Title': paragraph 1: run 1: CSS
property 'font-variant' on <span> is not in profile v2`. `examples/html-input.ts` renders an edited and
a hand-written document on both backends.

## `write()` and `stream()`

Both follow PptxGenJS 4.0.1 semantics, but return PDF bytes instead of a PPTX
zip. `write()` accepts `{ outputType }` or, as PptxGenJS does at runtime, a bare
outputType string.

| Call                                                                                   | Result                             |
| -------------------------------------------------------------------------------------- | ---------------------------------- |
| `write()` / `write({})`                                                                | `Blob` (`application/pdf`)         |
| `write({ outputType: "blob" })`                                                        | `Blob` (`application/pdf`)         |
| `write({ outputType: "uint8array" })`                                                  | `Uint8Array`                       |
| `write({ outputType: "arraybuffer" })`                                                 | `ArrayBuffer`                      |
| `write({ outputType: "base64" })`                                                      | base64 `string`                    |
| `write({ outputType: "binarystring" })`                                                | latin1 `string`, one char per byte |
| `write({ outputType: "nodebuffer" })` / `write({ outputType: "STREAM" })` / `stream()` | Node `Buffer`                      |

`compression` is accepted and ignored: in PptxGenJS it only selects zip
DEFLATE vs STORE. Unknown output types throw before rendering. `nodebuffer`
and `STREAM` throw in runtimes without a global `Buffer` (for example a browser
using `/html`); use another output type there.

## Default renderer (WASM)

Without a `renderer` option, `toPdf()`, `write()`, `stream()`, `writeFile()` and `modelToPdf()` in the Node entry of
`@pdflapas/pptxgenjs` draw with one `WasmRenderer` per process ([WASM backend](#wasm-backend-pdflapaswasm-the-default)).
It is created on the first such render, with the fonts `loadSystemFonts()` finds, and shared by every deck after
it, so the module and the fonts load once. It keeps the default `onUnsupported: "error"`: a deck with content it
does not draw throws, naming the slide and object, instead of a PDF with something missing. `closeDefaultRenderer()`
frees it (fonts included); the next render creates it again. A deck given its own `renderer` never starts it.

It is one renderer on the calling thread, not a worker pool: each pool worker holds its own copy of the module and
the fonts (about 330 MB of RSS each with the system fonts). A server that renders decks in parallel passes its own
`createWasmRendererPool()` ([Rendering in worker threads](./USAGE.md#rendering-in-worker-threads-wasm)).

```typescript
import PuppeteerGen, { closeDefaultRenderer } from "@pdflapas/pptxgenjs";

const pres = new PuppeteerGen();
pres.addSlide().addText("Hello", { x: 1, y: 1, w: 4, h: 1 });
await pres.writeFile({ fileName: "hello.pdf" }); // the shared WASM renderer, started here
await closeDefaultRenderer(); // optional: a long-running process frees its memory
```

The `/html` entry has no default renderer: a browser has no system fonts to load, so pass a
`createWasmRenderer({ fonts })` there.

## Puppeteer backend (opt-in)

Supported but discouraged: its exports are marked `@deprecated` (no runtime warning, no removal planned) in favour
of the WASM backend. Use it for what WASM refuses; [MIGRATION.md](./MIGRATION.md#puppeteer-is-supported-but-discouraged)
lists those cases.

`@pdflapas/puppeteer` and `puppeteer` are optional peer dependencies of `@pdflapas/pptxgenjs`: install them to
print with Chromium, then pass `renderer: "puppeteer"` (the Node entry loads `@pdflapas/puppeteer` on the first
render) or a `PuppeteerPdfRenderer` instance:

```typescript
import PuppeteerGen, { modelToPdf } from "@pdflapas/pptxgenjs";
import { PuppeteerPdfRenderer } from "@pdflapas/puppeteer";

const pres = new PuppeteerGen(undefined, { renderer: "puppeteer" });
const pdf = await modelToPdf(model, { renderer: "puppeteer" });
// Or with options: new PuppeteerGen(undefined, { renderer: new PuppeteerPdfRenderer({ tagged: true }) })
```

Without them, `renderer: "puppeteer"` throws on the first render: `renderer "puppeteer" needs the optional packages
@pdflapas/puppeteer and puppeteer: add @pdflapas/puppeteer from the release zip (its INSTALL.md) and puppeteer to your
dependencies, or leave renderer out for the default WASM renderer`, followed by the module error.

`PuppeteerPdfRenderer`:

1. Builds HTML document with styled elements
2. Injects CSS for layout and styling
3. Reuses a shared `chrome-headless-shell` browser (launched on demand)
4. Renders HTML to PDF with correct page size
5. Outputs PDF file

**Deterministic bytes.** Both PDF backends are byte-deterministic: the same HTML and options give the same PDF
bytes, given the same fonts and, for this backend, the same Chromium version. Chromium dates its own Info
dictionary with the time of the run; the Info update PdfLapas appends replaces it, blanks the old one in place
and writes a trailer `/ID` computed from the file's content (ISO 32000-1, 14.4), so no run-specific byte remains.

Concurrent and back-to-back `writeFile()` calls share one browser, which
skips Chromium startup. The browser closes after 1 second idle, so scripts
exit on their own. Call `closeBrowser()` to shut it down immediately:

```typescript
import { closeBrowser } from "@pdflapas/pptxgenjs";

await closeBrowser();
```

Each document prints in its own browser context (no cache, cookies or storage
shared with another render) on a page that has JavaScript turned off and no
network: every request other than a `data:` URI is aborted. Images are inlined
before the page loads, so the HTML needs nothing else. A URL left in the HTML
(a CSS `url()`, an `<iframe>`, a `<link>`, an `<img>` that a component wrote
after image resolution) is therefore never fetched from the server; an `<img>`
that names one fails with "Image failed to decode".

Chromium launches with Puppeteer's `{ headless: "shell", args: ["--no-sandbox", "--disable-setuid-sandbox"] }`:
its sandbox refuses to start as root, the usual user in a container. Without
the sandbox, a bug in Chromium's renderer that the printed HTML triggers runs
with the server process's rights. When the decks hold content from untrusted
users, run Chromium sandboxed: run the service as a non-root user (in Docker,
add a `USER` and keep the default seccomp profile, or use Puppeteer's
[sandbox guide](https://pptr.dev/troubleshooting#setting-up-chrome-linux-sandbox)),
pass `launchOptions: { args: [] }` as below, and keep Puppeteer up to date for
Chromium's security fixes. Pass your own
[Puppeteer launch options](https://pptr.dev/api/puppeteer.launchoptions)
(`executablePath`, `args`, `headless`, `timeout`, `protocolTimeout`,
`userDataDir`, `env`; the `PuppeteerLaunchOptions` type) to the renderer; they
are merged over the defaults, so `args` replaces the default args. Renderers
with the same options share one browser:

```typescript
import PuppeteerGen from "@pdflapas/pptxgenjs";
import { PuppeteerPdfRenderer } from "@pdflapas/puppeteer";

// Keep Chromium's sandbox (needs a non-root user or a configured sandbox).
const renderer = new PuppeteerPdfRenderer({ launchOptions: { args: [] } });
const pres = new PuppeteerGen(undefined, { renderer });
```

### Missing fonts (`onMissingFont`)

A `fontFace` the renderer has no font for is drawn in a fallback face, whose
widths differ, so lines wrap differently from PowerPoint. Both renderers check
every text run's face (text boxes, shapes, table cells) and apply
`onMissingFont`:

| Value              | Effect                                                                  |
| ------------------ | ----------------------------------------------------------------------- |
| `"warn"` (default) | `console.warn` lists each face, the face drawn instead and the objects  |
| `"throw"`          | `toPdf()` rejects with `MissingFontError`; its `missing` holds the list |
| `"ignore"`         | renders without reporting                                               |
| a function         | called with the list (`MissingFont[]`: `face`, `objects`, `usedFace`)   |

Objects are named `slide <n> '<object name>'` (`#<index>` when unnamed). A
metric-compatible substitute counts as the face: Arial and Helvetica drawn in
Liberation Sans, Times New Roman in Liberation Serif, Courier New in Liberation
Mono, any Calibri face (the default text font and the theme's Calibri Light) in
Carlito, Cambria in Caladea. Segoe UI drawn in Liberation Sans is reported: its
widths differ. Chart text is not checked.

```typescript
import PuppeteerGen, { MissingFontError } from "@pdflapas/pptxgenjs";
import { PuppeteerPdfRenderer } from "@pdflapas/puppeteer";

const pres = new PuppeteerGen(undefined, { renderer: new PuppeteerPdfRenderer({ onMissingFont: "throw" }) });
pres.addSlide().addText("Q3", { x: 1, y: 1, w: 4, h: 1, fontFace: "Corporate Sans" });
try {
    await pres.writeFile({ fileName: "q3.pdf" });
} catch (error) {
    if (error instanceof MissingFontError)
        console.error(error.missing); // [{ face: "Corporate Sans", objects: ["slide 1 'Text 0'"], usedFace: "Arial" }]
    else throw error;
}
```

The WASM renderer takes the same option: `createWasmRenderer({ fonts, onMissingFont })`.
Puppeteer checks the faces in the page before printing: one canvas width
comparison per distinct `font-family` list, not per run.

Chromium writes a face with CFF outlines (an OpenType `OTTO` font) as a Type 3
font of glyph drawings; the renderer rewrites it as an embedded Type 1C font, as
PowerPoint's export embeds it. A face whose licence forbids embedding (OS/2
`fsType` restricted) stays Type 3, as Chromium wrote it: the renderer finds the
font file by the face's PostScript name through fontconfig (`fc-match`).
Without fontconfig the face cannot be identified and is rewritten.

### Image size limits (`imageLimits`)

A few KB of PNG can declare billions of pixels, and decoding them exhausts
memory or time. Every renderer reads each raster image's size from its header
(PNG, JPEG, GIF, WebP) and refuses, before decoding anything, an image over
8192 x 8192 pixels or a presentation whose distinct images exceed four times
that together (`IMAGE_PIXEL_LIMITS` in `@pdflapas/model`). SVG pictures are
vector data and are not counted. The Puppeteer and PDFKit renderers take other
limits:

```typescript
new PuppeteerPdfRenderer({ imageLimits: { maxImagePixels: 12_000 * 12_000, maxDeckImagePixels: 2 ** 29 } });
await createPdfkitRenderer({ fonts, imageLimits: { maxImagePixels: 4096 * 4096 } });
```

The WASM renderer keeps the defaults: a wasm32 instance has 4 GiB of memory.

### Tagged PDF (`tagged`)

The Puppeteer renderer prints an untagged PDF, as the WASM and PDFKit renderers do. Chromium's tagged
output writes one uncompressed, untyped (`NonStruct`) structure element for every text span, which is
often most of the file: `examples/tables.ts` prints 173 KB tagged and 40 KB untagged,
`examples/medical-report.ts` 732 KB and 158 KB. Links, the document info and the text are the same
either way. What the tags add is a table's rows and cells (`Table`, `TR`, `TD`), which a screen
reader uses to read a table cell by cell; the text boxes carry no reading structure in either mode.
Pass `tagged: true` to keep Chromium's tree:

```typescript
new PuppeteerPdfRenderer({ tagged: true });
```

`@pdflapas/pptxgenjs` does not install `@pdflapas/puppeteer`; its `closeBrowser()` does nothing when it is
missing. `PuppeteerPdfRenderer` and `printHtml` are imported from `@pdflapas/puppeteer` itself.

## Custom renderer

Any object implementing `PresentationRenderer` can turn the HTML into a PDF
(Playwright, a remote rendering service, ...). A deck given one never starts the
default WASM renderer.

```typescript
import PuppeteerGen, { PAGE_SIZES, type HtmlPresentationDocument, type PresentationRenderer } from "@pdflapas/pptxgenjs";

const remoteRenderer: PresentationRenderer = {
    async render({ html, pageSize }: HtmlPresentationDocument): Promise<Uint8Array> {
        const response = await fetch("https://renderer.example.com/pdf", {
            method: "POST",
            body: JSON.stringify({ html, width: `${pageSize.width}in`, height: `${pageSize.height}in` }),
        });
        return new Uint8Array(await response.arrayBuffer());
    },
};

const pres = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { renderer: remoteRenderer });
```

A renderer that runs in other threads may also implement the optional `renderModelHtml({ model, images, htmlModule })`:
under the Node entry, `toPdf()` then hands it the model and the images it resolved, and the renderer builds the HTML
with `modelHtml(model, images)` from `htmlModule` (the package's `dist/modelHtml.js`) before rendering it. The HTML is
the same document `toHtml()` returns. A deck with components (`registerComponent`) always goes through `render()`,
since component definitions cannot leave the caller's thread. `createWasmRendererPool({ buildHtmlInWorkers: true })`
implements it; the default pool does not, so its workers never load the HTML builder: about 1 ms less CPU per request
on the caller's thread, for 250-400 MB more RSS across the workers.

`PuppeteerPdfRenderer` from `@pdflapas/puppeteer` works on any
`HtmlPresentationDocument`, for example one produced by the `/html` entry:

```typescript
import { closeBrowser, PuppeteerPdfRenderer } from "@pdflapas/puppeteer";

const pdf = await new PuppeteerPdfRenderer().render(await pres.toHtml());
await closeBrowser();
```

## Browser and other runtimes (`@pdflapas/pptxgenjs/html`)

The `/html` entry exposes the same API without loading Puppeteer, jsdom, or any
`node:*` module. It uses `document.implementation.createHTMLDocument()` from
the global DOM, resolves data URIs and http(s) images with `fetch`, and has no
default PDF renderer. `tests/htmlBrowser.test.ts` runs the browser bundle of
this entry in headless Chromium on every CI run (text, shapes, images, tables,
charts, components, `toHtml()`, and `toPdf()` with an injected renderer).

```typescript
import PuppeteerGen from "@pdflapas/pptxgenjs/html";

const pres = new PuppeteerGen();
pres.addSlide().addText("Hello", { x: 1, y: 1, w: 4, h: 1 });
const { html } = await pres.toHtml();

// Print client-side, or pass { renderer } to the constructor and call toPdf().
const frame = document.body.appendChild(document.createElement("iframe"));
frame.srcdoc = html;
frame.onload = () => frame.contentWindow?.print();
```

Constructor options (both entries): `new PuppeteerGen(pageSize?, options?)`

| Option                                               | Node entry default                                                                                                       | `/html` default                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| `renderer?: PresentationRenderer`                    | the shared WASM renderer; `"puppeteer"` for Chromium (Node entry only)                                                   | none: `toPdf()` throws                                               |
| `resolveImage?: (source: string) => Promise<string>` | data URIs, http(s), file paths relative to `process.cwd()`                                                               | data URIs and http(s); file paths throw                              |
| `imageSources?: ImageSourceOptions`                  | 30 s fetch timeout, 50 MiB per image; opt-in `baseDir`, `allowLocalPaths`, `allowRemote`, `allowedHosts`, `maxRedirects` | same limits, `allowRemote`, `allowedHosts`, `maxRedirects`; no paths |
| `createDocument?: () => Document`                    | jsdom                                                                                                                    | global `document`; throws without a DOM                              |

In `/html`, `writeFile()` downloads the PDF in a browser, as PptxGenJS downloads its `.pptx`; without a
global `document` it throws, so use `toPdf()`.
Without a global DOM (for example a worker or a server runtime without
jsdom), pass `createDocument`: `tableToSlides(html)` parses
the markup into one (it needs a window for computed styles). `toHtml()` and `modelToHtml()`
build the HTML as strings and call `createDocument` only for a component that reads `context.document`;
so does `addComponent()`, which renders a component once to check it and creates at most one document per deck.

## WASM backend (`@pdflapas/wasm`, the default)

A renderer that parses the `toHtml()` document and draws it to PDF in
WebAssembly (Rust, `crates/`), without Chromium. It is the Node entry's
[default renderer](#default-renderer-wasm) and a dependency of `@pdflapas/pptxgenjs`; the
`.wasm` binary (~2.5 MB, ~1.0 MB gzip) is only loaded by `createWasmRenderer()`, which the default
renderer calls on the first render without a `renderer`.
The prebuilt binary ships in the `@pdflapas/wasm` tarball, so installing it
needs no Rust toolchain.
Create your own to choose its fonts or `onUnsupported`.
It implements `PresentationRenderer` like the Puppeteer renderer (it has no model input), so `toPdf()`, `write()`,
`stream()` and `writeFile()` hand it `toHtml()`, and `renderer.render(await pres.toHtml())` does the
same directly. It parses the [HTML profile](HTML_PROFILE.md#parsing-wasm) strictly:
HTML outside the profile throws, naming the slide, object and property, and
images must already be `data:` URIs (`toHtml()` inlines them). HTML with no profile `<meta>` at all is
[paginated](#paginated-html-documents) instead.

**Status:** text boxes (runs, paragraphs, bullets, tab stops, insets, rotation, fit) and
every preset and custom shape (fills, transparency, multi-face shading, lines,
dashes, arrowheads, rotation, flips, text in shapes), PNG, JPEG, GIF, WebP and SVG images
(every sizing mode, rounding, transparency, rotation, flips, alpha channels;
paths and URLs are resolved to data URIs by `toHtml()` before the renderer sees
the document; an SVG is drawn as vectors, sized by its `viewBox`,
`preserveAspectRatio`, `width` and `height` as Chromium sizes an `<img>`, and one
outside the [SVG subset](HTML_PROFILE.md#parsing-wasm) throws naming the slide,
picture and element; an animated GIF or WebP draws its first frame, as Chromium
prints it, and a GIF whose first frame does not fill its logical screen throws)
and tables (merged cells, fills, per-side solid and dashed borders,
cell insets and alignment, vertical text, rows grown to fit their text) and charts (every `addChart()` type and
`addChartExtension()`, drawn from the chart's SVG in the HTML: paths, gradients,
clip paths, opacity and text as text; an SVG outside the
[subset](HTML_PROFILE.md#parsing-wasm) throws, naming the element) and
components, whose HTML and CSS are laid out by Blitz (block, inline, flexbox and
grid layout, classes and `<style>`, backgrounds, solid borders, radii, clipping
and text as text). What a component uses that is not drawn (images, SVG, shadows,
gradients, transforms, ...) throws, naming the slide, object, component and
element or property; render it with Puppeteer
([subset](HTML_PROFILE.md#parsing-wasm), #101).

**Shadows and glow:** outer shadows of shapes, text boxes and images and the
glow of text runs are drawn as blurred rasters (a soft-masked image under the
object), calibrated against the LibreOffice rendering rather than CSS: a
shadow's Gaussian has sigma = 0.46 x blur, a glow spreads 0.45 x its size with
sigma = 0.18 x size. A shape or text box casts the silhouette of what it draws
(fill, stroke, glyphs); a raster image casts its alpha (PNG, GIF, WebP) within
its frame, as PowerPoint does, and an SVG image its box. A picture's
inner shadow is drawn over it the same way, from the outside of its box moved by
the offset, with the CSS blur (sigma = blur / 2) that Chromium uses; the HTML
already holds the blur and offset measured against PowerPoint's PDF export, as
LibreOffice draws none. An inner shadow anywhere else, which
only hand-written HTML can carry, is reported through `warnings()`.

**Hyperlinks:** linked text runs (also in table cells), shapes and images
become PDF link annotations, like the `<a>` elements Chromium turns into links.
A `url` opens through a URI action; a `slide` jumps to the top of that page.
Two differences from the Puppeteer output: a rotated or flipped object gets
its exact outline (`/QuadPoints`, with the bounding box as `/Rect` for viewers
that ignore them) where Chromium only writes the bounding box, and the
`tooltip` is the annotation's `/Contents`, which Chromium leaves out. Chromium
also jumps to slides through named destinations. Both write the `url` as the
deck gives it: Chromium would canonicalize it (`https://example.com` becomes
`https://example.com/`), so the Puppeteer renderer prints each link with a
placeholder and an incremental update (`packages/puppeteer/src/pdfLinks.ts`)
writes the URL back into the annotation. Every backend accepts only
`http:`, `https:` and `mailto:` URLs: normalization rejects any other scheme
(PptxGenJS writes any string), and each renderer checks the HTML again, so a
`javascript:` or `file:` link in component output or hand-written HTML fails
the render instead of reaching the PDF (`LINK_URL_SCHEME` in `@pdflapas/model`).

**Unsupported content:** by default `toPdf()` throws an error listing
everything the backend could not draw. Pass `onUnsupported: "warn"` to get the
PDF anyway; the skipped items are then in `renderer.warnings()`. HTML outside
the profile, including what a component uses that is not drawn, is an error either way.

**Fonts:** WASM cannot see system fonts, so you pass font files (TTF/OTF/TTC
bytes); at least one is required. Office faces fall back to their
metric-compatible equivalents when the originals are not supplied: Calibri ->
Carlito, Cambria -> Caladea, Arial/Helvetica -> Liberation Sans, Times New
Roman -> Liberation Serif, Courier New -> Liberation Mono, then DejaVu Sans,
Liberation Sans and Noto Sans CJK JP, so Latin text tries a Latin face before
the CJK one. A face neither supplied nor aliased is reported through
`onMissingFont` (see [Missing fonts](#missing-fonts-onmissingfont)); it is not
one of the `onUnsupported` warnings, since its text is drawn.
Under Node/Bun, `loadSystemFonts()` reads those faces (and the Office
originals, Noto Color Emoji and Noto Sans CJK when installed) from the system
font directories; pass `{ dirs, match }` to choose others. Emoji and CJK fonts
are ~50 MB together, so in a browser supply your own (ideally subsetted) fonts.

```typescript
// Node / Bun
import PuppeteerGen from "@pdflapas/pptxgenjs";
import { createWasmRenderer, loadSystemFonts } from "@pdflapas/wasm";

const renderer = await createWasmRenderer({ fonts: await loadSystemFonts() });
const pres = new PuppeteerGen(undefined, { renderer });
pres.addSlide().addText("Hello", { x: 1, y: 1, w: 4, h: 1, fontFace: "Calibri" });
await pres.writeFile({ fileName: "hello.pdf" });
```

A renderer draws on the thread that calls it. On a server, `createWasmRendererPool()` takes the same options plus
`workers` and renders in worker threads instead; see
[Rendering in worker threads](./USAGE.md#rendering-in-worker-threads-wasm).

```typescript
// Browser
import PuppeteerGen from "@pdflapas/pptxgenjs/html";
import { createWasmRenderer } from "@pdflapas/wasm";

const font = new Uint8Array(await (await fetch("/fonts/Carlito-Regular.ttf")).arrayBuffer());
// `wasm` defaults to pdf_wasm_bg.wasm next to the module; pass a URL or bytes if your bundler moves it.
const renderer = await createWasmRenderer({ fonts: [font], onUnsupported: "warn" });
const pres = new PuppeteerGen(undefined, { renderer });
pres.addSlide().addText("Hello", { x: 1, y: 1, w: 4, h: 1 });
const pdf = await pres.write({ outputType: "blob" });
```

The `browser` export condition resolves to a build without `node:*` modules;
`node`/`bun` resolve to one that reads the `.wasm` from disk. To build the
binary from this repository, `npm run build:wasm` (pinned Rust toolchain, or
Docker when it is missing; see [CONTRIBUTING.md](../CONTRIBUTING.md)) copies it to
`packages/wasm/src/`, and `npm run build` ships it in `packages/wasm/dist/`.
Tests that need it skip with a message when it is not built, except in CI.

## PDFKit backend (`@pdflapas/pdfkit`, experimental, text, images, simple shapes, tables and effects)

A third renderer in pure JavaScript on [PDFKit](https://pdfkit.org): no Chromium and no WebAssembly, so it runs
wherever JavaScript does. It is a first version (#310); the WASM backend covers far more. Like the others it
implements `PresentationRenderer` and reads only the `toHtml()` document: it parses the HTML once per render with
parse5 and draws the [profile](HTML_PROFILE.md) with PDFKit, so HTML outside the profile throws and images must be
`data:` URIs (`toHtml()` inlines them). HTML with no profile `<meta>` at all is
[paginated](#paginated-html-documents) through @pdflapas/wasm instead, with `render(document, { baseUrl, loadResource })`.

**Drawn:**

- Text boxes: runs with their face and its fallback families, size, bold, italic (synthesized when the face has
  none, with the profile's stroke and shear), color, letter spacing (per-word spans included), kerning
  (`font-kerning: none`, and pairs across a break opportunity shaped as one run, as `crates/pdf-core` does),
  underline (every OOXML type, from the pieces around the band the HTML states), strike and double strike,
  superscript and subscript (the profile's baseline offset and size), highlight, outline, hyperlinks and slide
  links; paragraph alignment (left, center, right, justify), line spacing, space before and after, indents,
  bullets and numbers, default and explicit tab stops (left, right, center, decimal; text that wraps on a right,
  center or decimal stop is aligned by its part on the stop's line, as `crates/pdf-core` does), right-to-left and
  mixed-direction paragraphs (UAX #9 from `bidi-js`: embedding levels, line reordering, mirrored brackets; a
  right-to-left paragraph's tab stops count from its right edge); vertical text in boxes and table cells (`vert`,
  `vert270`, `eaVert` and `mongolianVert`: the lines turned a quarter in the frame `crates/pdf-core` turns them in, a
  cell's lines wrapping against its row; East Asian characters stand upright on the central baseline, placed by the
  face's `vhea` metrics as `crates/pdf-core` places them); insets, vertical anchor, `fit: shrink` and `fit: resize` (a turned box
  grows down by its lines' extent across it, as `crates/pdf-core` grows it); stacked text (`wordArtVert`,
  `wordArtVertRtl`): one character a line on the LibreOffice target, and upright characters in columns on the
  PowerPoint target, wrapped, aligned, mirrored right to left and underlined down each column as `crates/pdf-core`
  stacks them; rotation and flips. Lines break where Chromium breaks them: UAX #14 opportunities from `linebreak`, with the same overrides as
  `crates/pdf-core` (after a run of spaces, a minus before a digit, Blink's ASCII pair table), and words wider than
  the box break between characters. Every line sits on the profile's line box and baseline
  (`data-line-baseline`, `data-mark-baseline`, `data-break-baseline`), so only the breaks and x positions are
  measured, with fontkit, shaping each piece exactly as PDFKit draws it.
- Images: PNG, JPEG, GIF and WebP (the first frame, decoded with `image-in-browser` and embedded as PNG; a GIF
  whose first frame does not fill its screen throws, as in WASM) and SVG (drawn as vectors: `g`, `path`, `rect`,
  `circle`, `ellipse`, `line`, `polyline`, `polygon`, `image` from a data: URI, `use` (of any element or a
  `symbol` without a `viewBox`)
  and `text` with `tspan` chunks and per-character x, y, dx and dy, with inherited paint and font; linear and radial
  gradients from `<defs>` on fills, strokes and text (with `gradientTransform`, `spreadMethod` and `href`
  inheritance, as Chromium paints them), `clip-path` on any element (clip paths of shapes and text, with their
  transforms), `mask` (luminance or alpha, as a soft mask), transforms, `viewBox` and `preserveAspectRatio`, a
  translucent element faded as one group; filters and any other element are reported), every sizing
  mode (stretch, contain, cover, crop), rounding, transparency, rotation and flips.
- Shapes whose geometry is a `rect`, `ellipse` or untransformed `path`, and multi-face presets (their faces and
  outline): fill, stroke, transparency, dashes and line heads (the profile's markers, sized and turned as
  `crates/pdf-core` draws them), and the fill and line of text boxes.
- Shadows and glow: outer shadows of shapes, text boxes and images, the inner shadow of a picture, and the glow of
  text runs, drawn as `crates/pdf-core` draws them: the object's silhouette blurred with the same box-blur
  approximation, as a soft-masked image under the object (over it, for an inner shadow).
- Tables: the HTML's column widths and row heights, merged cells, each row grown until its cells' text fits,
  cell fills, margins and anchor, cell text through the text box layout, and solid and dashed borders, each grid
  edge drawn once (the steps of `crates/pdf-core`'s `table.rs`).
- Charts: the chart's SVG in the HTML, drawn with the SVG picture subset in its box and clipped to it, as
  `crates/pdf-core` draws it.
- Components: nested sized `<div>` boxes, each at its parent's top-left and filled, clipped to the component box,
  are drawn by PDFKit itself. Any other markup is laid out by `@pdflapas/wasm` (an optional peer dependency, loaded
  only for a deck that has such a component) and drawn from its display list, so it draws as the WASM backend
  draws it, rejections included ([COMPONENTS.md](./COMPONENTS.md#pdfkit-backend)). Without `@pdflapas/wasm`
  installed, such a component is reported, naming the package.

**Reported** (an error by default, a `warnings()` line under `onUnsupported: "warn"`): SVG elements outside that
subset; an inner shadow on anything but a picture (as WASM reports it); a keycap's ring (its base character is
drawn); and any CSS property or `data-*` attribute of the profile
it does not read, so nothing is dropped silently.

**Fonts:** as with WASM, you pass font files (TTF/OTF/TTC bytes), parsed once when the renderer is created; at
least one is required. Office faces fall back to the same metric-compatible faces as the WASM backend (Calibri ->
Carlito, Arial -> Liberation Sans, ..., then DejaVu Sans, Liberation Sans and Noto Sans CJK JP), each character
in the first face that has its glyph. A face neither supplied nor aliased goes to `onMissingFont`. Under Node/Bun,
`loadSystemFonts()` reads the same faces as the WASM one. A colour bitmap (CBDT) emoji font such as Noto Color Emoji
draws only the emoji a component's layout puts in it, as images; slide text is shaped in outline faces only.

```typescript
import PuppeteerGen from "@pdflapas/pptxgenjs";
import { createPdfkitRenderer, loadSystemFonts } from "@pdflapas/pdfkit";

const renderer = await createPdfkitRenderer({ fonts: await loadSystemFonts(), onUnsupported: "warn" });
const pres = new PuppeteerGen(undefined, { renderer });
pres.addSlide().addText("Hello", { x: 1, y: 1, w: 4, h: 1, fontFace: "Calibri" });
await pres.writeFile({ fileName: "hello.pdf" });
```

As with WASM, a renderer draws on the thread that calls it; on a server, `createPdfkitRendererPool()` takes the same
options plus `workers` and renders in worker threads instead, with the same bytes; see
[Rendering in worker threads](./USAGE.md#rendering-in-worker-threads-pdfkit).

The `browser` export condition resolves to a build without `node:*` modules (`loadSystemFonts()` throws there;
pass font bytes). The same HTML gives the same PDF bytes: the creation date is fixed at the Unix epoch, since
PDFKit always writes one and derives the file ID from it. `npm run test:visual:pdfkit:docker` scores it against
the LibreOffice references next to the Puppeteer and WASM backends; it has no baseline and gates nothing.
