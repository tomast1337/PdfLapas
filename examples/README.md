# Examples

Short, runnable scripts that use PdfLapas the way an application does. This folder is a private workspace
package: it imports `@pdflapas/*` by package name only (its `tsconfig.json` has no `paths`), so the
examples run against the built packages, not the sources.

## Running

Build first, then run any example. Each one writes its output to the working directory, so run them from
a scratch directory, as CI does:

```bash
npm install
npm run build:wasm   # the default renderer: every example that writes a PDF
npm run build

mkdir -p /tmp/pdflapas-examples && cd /tmp/pdflapas-examples
node /path/to/pdflapas/examples/migration.ts
```

CI's "Run examples" step runs every `examples/*.ts` this way after `npm run build`. The examples need no
network access and no files outside this folder.

## Index

| Example                                                  | Shows                                                                                               | Writes                                                                  |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [`migration.ts`](./migration.ts)                         | Unchanged PptxGenJS code with only the import changed; a `.pptx` file name writes a `.pdf`          | `migration.pdf`                                                         |
| [`text.ts`](./text.ts)                                   | Rich-text runs, bullets, alignment, margins, line spacing and `fit: "shrink"`                       | `text.pdf`                                                              |
| [`tables.ts`](./tables.ts)                               | Cell styling and `colspan`, `autoPage` across slides, `tableToSlides()` from HTML markup            | `tables.pdf`                                                            |
| [`shapes.ts`](./shapes.ts)                               | Preset shapes, transparency, an outer shadow, text in a shape, lines with dashes and arrowheads     | `shapes.pdf`                                                            |
| [`images.ts`](./images.ts)                               | Images from data URIs and a path, sizing, and the `imageSources` limits (`allowRemote: false`, ...) | `images.pdf`                                                            |
| [`wasm-backend.ts`](./wasm-backend.ts)                   | The same deck rendered with your own `@pdflapas/wasm` renderer and with Puppeteer                   | `wasm-backend-puppeteer.pdf`, `wasm-backend-wasm.pdf`                   |
| [`html-output.ts`](./html-output.ts)                     | `toHtml()` to read and diff a deck (deterministic output), `getModel()` as JSON                     | `html-output.html`, `html-output.model.json`                            |
| [`html-input.ts`](./html-input.ts)                       | Rendering stored, edited or hand-written HTML on both backends                                      | `html-*.pdf`, `html-edited-preview.html`                                |
| [`markdown-math.ts`](./markdown-math.ts)                 | Markdown with LaTeX math to HTML (marked, MathJax SVG), then paginated PDFs on every renderer       | `markdown-math.html`, `markdown-math-*.pdf`                             |
| [`diff-blackline.ts`](./diff-blackline.ts)               | `diffDecks`, `diffHtml`, blacklines marked, side by side and inline with PDF comments; the CLI      | `diff-*.json`, `diff-*.html`, `blackline.html`, `blackline-*.pdf`       |
| [`rendering-targets.ts`](./rendering-targets.ts)         | Matching PowerPoint rendering or LibreOffice rendering (`target`, `PuppeteerGenPowerPoint`)         | `rendering-targets-libreoffice.pdf`, `rendering-targets-powerpoint.pdf` |
| [`launch-options.ts`](./launch-options.ts)               | Puppeteer `launchOptions` on the renderer (sandbox, timeouts, executable)                           | `launch-options.pdf`                                                    |
| [`core-api.ts`](./core-api.ts)                           | One JSON spec with every kind of object, drawn by the experimental `@pdflapas/pptxgenjs/core`       | `core-api.pdf`, `core-api.json`                                         |
| [`react-component.ts`](./react-component.ts)             | A React component on a slide through `@pdflapas/react`                                              | `react-component.pdf`                                                   |
| [`medical-report.ts`](./medical-report.ts)               | A 9-page A4 report: `autoPage` lab tables with repeated headers, flagged values, rich text, a chart | `medical-report.pdf`, `medical-report.html`                             |
| [`company-report.ts`](./company-report.ts)               | A 14-slide annual report: KPI cards, five chart types, a financial table, a roadmap, SVG images     | `company-report.pdf`, `company-report.html`                             |
| [`comprehensive-example.ts`](./comprehensive-example.ts) | Page sizes, positioning, text, tables and layouts, written as both PDF and PPTX for comparison      | `example-*.pdf`, `example-*.pptx`                                       |
| [`test.ts`](./test.ts)                                   | One deck function run through PptxGenJS and PdfLapas side by side                                   | `Hello-World-PdfLapas.pdf`, `Hello-World-PptxGenJS.pptx`                |

## Compared with PowerPoint and LibreOffice

[COMPARISON.md](./COMPARISON.md) shows every page of `migration.ts`, `text.ts`, `tables.ts`, `shapes.ts`, `images.ts`,
`company-report.ts`, `medical-report.ts` and `comprehensive-example.ts` four ways: PowerPoint's PDF export and
LibreOffice of the `.pptx` pptxgenjs 4.0.1 writes, and PdfLapas on its PowerPoint and LibreOffice targets, with the
RMSE of each PdfLapas page against its reference. These examples export the function that builds their deck, which
takes a pptxgenjs or a PdfLapas presentation, so [`comparison/build.ts`](./comparison/build.ts) runs the same code on
both; its header lists the steps that regenerate the page.

## Diffing and blacklining decks

[`diff-blackline.ts`](./diff-blackline.ts) builds two versions of a small deck and runs the whole `@pdflapas/diff`
workflow on them:

- `diffDecks(a, b)` on the two `getModel()` results, each change printed with `changeLine()`;
- `diffHtml(a, b)` on two `toHtml()` documents, live and read back from disk;
- `blacklineModel(a, b)`: deck `b` with the changes marked, written as HTML by `modelToHtml()` and drawn by
  `modelToPdf()` with the default WASM renderer, your own WASM renderer and Chromium, then without the change-list slides (`changeList: false`) and in custom `colors`;
- `blacklineSideBySide(a, b)`: each slide pair on one page, with the default summary template, a stacked layout with
  a custom template (`sideBySideComponents(template)`), and the plain-text summary WASM draws (`summary: "text"`);
- `blacklineModel(a, b, { style: "inline" })`: inserted words green, deleted red, each change a PDF comment that a
  viewer lists in its comments panel (Chromium writes them, so it is drawn with `renderer: "puppeteer"`; the WASM
  renderer throws for them).

A blackline is a model, not a `PuppeteerGen`, so `modelToPdf()` draws it with `toPdf()`'s defaults and options. The
example also writes `diff-before.json` and `diff-after.json`, the models as JSON, which the command line reads. An
application runs it as the bins of `@pdflapas/diff`, `npx pdflapas-diff` and `npx pdflapas-blackline`, with
`@pdflapas/pptxgenjs` installed beside it; in this checkout the root scripts run the same commands from source:

```bash
npm run diff:decks -- diff-before.json diff-after.json          # one line per change; --json for the list, --ignore-whitespace
npm run diff:decks -- diff-before.html diff-after.html          # the same from stored HTML
npm run blackline -- diff-before.json diff-after.json --out blackline.pdf                 # or .html; --no-change-list, --ignore-whitespace
npm run blackline -- diff-before.json diff-after.json --out blackline.pdf --inline        # PDF comments, printed by Chromium
npm run blackline -- diff-before.json diff-after.json --out view.pdf --side-by-side       # --stacked
```

`diff:decks` (`pdflapas-diff`) exits 0 when the decks are identical, 1 when they differ and 2 on a usage error or an invalid file, so a
CI job can fail when a deck changed and keep the blackline for review:

```bash
if ! npm run diff:decks -- expected.json actual.json; then
  npm run blackline -- expected.json actual.json --out blackline.pdf
  exit 1
fi
```

`npm run blackline` (`pdflapas-blackline`) exits 0 when it wrote the file and 2 on a usage error, an invalid model or an image it cannot read
(image paths resolve relative to the model file). See
[docs/USAGE.md](../docs/USAGE.md#diffing-two-versions-of-a-deck) for the change kinds, the options and the known limits.

## Markdown and LaTeX math

[`markdown-math.ts`](./markdown-math.ts) turns a Markdown document with LaTeX math into HTML and prints it: any HTML
document, not only a deck, paginates on every renderer ([docs/BACKENDS.md](../docs/BACKENDS.md#paginated-html-documents)).

- [marked](https://marked.js.org) converts the Markdown (headings, lists, a table, code, a blockquote). A small marked
  extension takes `$...$` (inline) and `$$...$$` (display) out of the text, so a `$` in code stays text.
- [MathJax](https://www.mathjax.org) (`@mathjax/src`, version 4) typesets each formula as SVG with every glyph a path,
  so there is no math font to load. KaTeX's HTML output needs its own fonts and positioned table-like boxes that the
  WASM renderer does not lay out, so it renders only on Chromium.
- MathJax's SVG goes into the HTML unchanged: its `ex` sizes (the surrounding font's x-height), `vertical-align`,
  `currentColor` (the text colour) and its `role`, `focusable` and `data-*` attributes are read by every renderer.
- The math is paths, so it is not searchable or selectable in the PDF on any renderer; the prose, the table and
  the code are text. MathML (`<math>`) is text in Chromium's PDF, but the WASM renderer refuses it.

These libraries are dependencies of the examples only, not of any `@pdflapas` package.

## Backends

The WASM renderer is the default: every example uses it unless it says otherwise, with the fonts
`loadSystemFonts()` finds. Puppeteer (Chromium) is opt-in with `renderer: "puppeteer"` or a
`PuppeteerPdfRenderer` from `@pdflapas/puppeteer`; this workspace installs it. Both read only the document
`toHtml()` returns.

## Read more

- [docs/MIGRATION.md](../docs/MIGRATION.md): moving PptxGenJS code over, what differs and what throws
- [docs/USAGE.md](../docs/USAGE.md): page sizes, text, tables and the API reference
- [docs/BACKENDS.md](../docs/BACKENDS.md): output methods, Puppeteer options, the WASM backend, custom renderers
- [docs/HTML_PROFILE.md](../docs/HTML_PROFILE.md): the HTML document every renderer draws
- [docs/COMPONENTS.md](../docs/COMPONENTS.md): components and the React adapter
