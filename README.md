# PdfLapas

PdfLapas: PDF + Lithuanian _lapas_, "sheet, page".

Turn existing PptxGenJS code into PDF. PdfLapas is for codebases that use
[PptxGenJS](https://gitbrent.github.io/PptxGenJS/) only to end up with a PDF: it implements the
PptxGenJS 4.0.1 API (`addSlide`, `addText`, `addImage`, `addShape`, `addTable`, `addChart`,
`writeFile`, ...) and writes the PDF directly, with no `.pptx` and no LibreOffice step. Migrating means
changing the import, not rewriting slide code, so a large codebase can move with a small diff.

Every deck goes through standard HTML and CSS, the most widely known layout system: `toHtml()`
returns it, you can read, diff or edit it, and you can write your own slide content in it
([components](./docs/COMPONENTS.md)). Two backends turn that HTML into PDF:

- **WASM** (default): a Rust renderer with no browser, for servers first (Node, Bun) and also web
  pages. Draws text, shapes, images, tables, charts and components laid out from their HTML and CSS,
  and throws, naming the object, for what it does not draw.
- **Puppeteer** (opt-in): headless Chromium. Prints any HTML and CSS. An optional peer dependency:
  install `@pdflapas/puppeteer` and `puppeteer`, then pass `{ renderer: "puppeteer" }`.

## Packages

| Package               | What it is                                                                                    | Entries                                |
| --------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------- |
| `@pdflapas/pptxgenjs` | The PptxGenJS-compatible API (class `PuppeteerGen`), defaults, normalization, HTML renderers  | `.` (Node), `./html` (browser-safe)    |
| `@pdflapas/model`     | The normalized presentation model and the renderer interface (`PresentationRenderer`)         | `.` (types only)                       |
| `@pdflapas/puppeteer` | `PuppeteerPdfRenderer`, the opt-in Chromium backend, and the shared Chromium (`closeBrowser`) | `.` (Node)                             |
| `@pdflapas/wasm`      | `createWasmRenderer`, the default WebAssembly backend                                         | `.` (browser, Node and Bun conditions) |
| `@pdflapas/react`     | `registerReactComponent`, for React components on slides                                      | `.`                                    |
| `@pdflapas/diff`      | `diffDecks`, `diffHtml`: changes between two versions of a deck; `blacklineModel` draws them  | `.` (browser-safe)                     |

Every package in this repository is at 1.0.0 and unpublished. `@pdflapas/pptxgenjs` depends on
`@pdflapas/model` and, for its Node entry's default renderer, `@pdflapas/wasm`; `@pdflapas/puppeteer` and
`puppeteer` are optional peers, loaded only for `renderer: "puppeteer"`. The renderers depend only on
`@pdflapas/model`, and so does `@pdflapas/diff` ([usage](docs/USAGE.md#diffing-two-versions-of-a-deck));
`@pdflapas/react` takes `react` and `react-dom` 19 as peers. Node.js 22 or newer and
Bun 1.2 or newer are supported.

## How they fit

```text
your PptxGenJS code
  -> @pdflapas/pptxgenjs   PptxGenJS-compatible API and option normalization
  -> @pdflapas/model       normalized slide model (plain, serializable data)
  -> renderer             HTML + @pdflapas/wasm (Rust, no browser), or @pdflapas/puppeteer (Chromium)
  -> PDF bytes
```

PptxGenJS defaults, inheritance and quirks are resolved once, in the compatibility layer, so both
backends draw the same model. `getModel()` returns it as JSON-serializable data.

## Quick start

```typescript
import pptxgen from "@pdflapas/pptxgenjs";

const pres = new pptxgen(); // 10 x 5.625 in, the same size as PptxGenJS's default LAYOUT_16x9

const slide = pres.addSlide();
slide.background = { color: "F1F1F1" };
slide
    .addText("Hello from PdfLapas", { x: 0.5, y: 0.5, w: 9, h: 1, fontSize: 32, bold: true, color: "363636" })
    .addShape("roundRect", { x: 0.5, y: 2, w: 4, h: 2, fill: { color: "0088CC" }, rectRadius: 0.2 })
    .addTable(
        [
            [
                { text: "Plan", options: { bold: true } },
                { text: "Price", options: { bold: true } },
            ],
            [{ text: "Basic" }, { text: "$9" }],
        ],
        { x: 5, y: 2, w: 4.5, border: { type: "solid", pt: 1, color: "999999" } },
    );

await pres.writeFile({ fileName: "hello.pdf" }); // a PDF, not a .pptx, drawn by the WASM renderer
```

The Node entry draws with one WASM renderer per process, created on the first `toPdf()` with the fonts
`loadSystemFonts()` finds; `closeDefaultRenderer()` frees it. Pass `{ renderer }` to draw with your own.

Moving existing PptxGenJS code over: [docs/MIGRATION.md](./docs/MIGRATION.md).

New code that builds documents as data can use the experimental `@pdflapas/pptxgenjs/core`: a whole document as one
JSON spec with PptxGenJS's units, checked at once ([docs/CORE.md](./docs/CORE.md), `examples/core-api.ts`).

### Install

The packages are not on a registry. Each GitHub release carries `pdflapas-<version>.zip`, which holds every
`@pdflapas/*` package as an npm tarball, their `SHA256SUMS` and an `INSTALL.md` with the exact snippet for that version.
Unzip it into your repository and commit the folder:

```bash
unzip pdflapas-1.0.0.zip -d vendor/pdflapas
```

Then point `package.json` at the tarballs and run `npm install`. In `dependencies` keep only the packages you import
(add `puppeteer` from npm beside `@pdflapas/puppeteer` for the Chromium renderer), but keep every entry of
`overrides`: the packages depend on each other by version, and without the overrides npm looks those versions up on
the registry and fails.

```json
{
    "dependencies": {
        "@pdflapas/pptxgenjs": "file:vendor/pdflapas/pdflapas-pptxgenjs-1.0.0.tgz"
    },
    "overrides": {
        "@pdflapas/model": "file:vendor/pdflapas/pdflapas-model-1.0.0.tgz",
        "@pdflapas/native-darwin-arm64": "file:vendor/pdflapas/pdflapas-native-darwin-arm64-1.0.0.tgz",
        "@pdflapas/native-darwin-x64": "file:vendor/pdflapas/pdflapas-native-darwin-x64-1.0.0.tgz",
        "@pdflapas/native-linux-arm64-gnu": "file:vendor/pdflapas/pdflapas-native-linux-arm64-gnu-1.0.0.tgz",
        "@pdflapas/native-linux-arm64-musl": "file:vendor/pdflapas/pdflapas-native-linux-arm64-musl-1.0.0.tgz",
        "@pdflapas/native-linux-x64-gnu": "file:vendor/pdflapas/pdflapas-native-linux-x64-gnu-1.0.0.tgz",
        "@pdflapas/native-linux-x64-musl": "file:vendor/pdflapas/pdflapas-native-linux-x64-musl-1.0.0.tgz",
        "@pdflapas/native-win32-x64-msvc": "file:vendor/pdflapas/pdflapas-native-win32-x64-msvc-1.0.0.tgz",
        "@pdflapas/native": "file:vendor/pdflapas/pdflapas-native-1.0.0.tgz",
        "@pdflapas/puppeteer": "file:vendor/pdflapas/pdflapas-puppeteer-1.0.0.tgz",
        "@pdflapas/wasm": "file:vendor/pdflapas/pdflapas-wasm-1.0.0.tgz",
        "@pdflapas/pdfkit": "file:vendor/pdflapas/pdflapas-pdfkit-1.0.0.tgz",
        "@pdflapas/pptxgenjs": "file:vendor/pdflapas/pdflapas-pptxgenjs-1.0.0.tgz",
        "@pdflapas/diff": "file:vendor/pdflapas/pdflapas-diff-1.0.0.tgz",
        "@pdflapas/react": "file:vendor/pdflapas/pdflapas-react-1.0.0.tgz"
    }
}
```

Also add `@pdflapas:registry=http://127.0.0.1:9/` to the `.npmrc` next to your package.json, so npm never looks up a
`@pdflapas/*` package on a registry, where anyone could publish one under that name: a missing or mistyped override
then fails the install instead.

To update, replace `vendor/pdflapas` with the next release's zip and change the version in every path. To build the
same zip from a checkout, run `npm run build:wasm` (pinned Rust toolchain, or Docker when it is missing) and then
`npm run release:zip`: it writes `release/pdflapas-<version>.zip`.

Inside this repository the workspace already resolves `@pdflapas/*`: after `npm install` and
`npm run build`, `node examples/test.ts` uses the built packages as your application would.

## Choosing a backend

WASM is the default: no browser to install, start or keep alive, and the same bytes for the same deck
and fonts. Opt into Puppeteer when a deck needs what only Chromium prints (component CSS the WASM
renderer names as unsupported, PDF comments, fonts from `@font-face` in a component) or when you print
HTML that is not a deck.

| Family                | Puppeteer (opt-in)                                                                        | WASM (default)                                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Text and rich text    | 69 tracked options: 59 done, 4 partial, 6 ignored as in PptxGenJS                         | Drawn: runs, paragraphs, bullets, tab stops, insets, rotation, fit, hyperlinks, shadows, glow      |
| Shapes                | All 179 presets and custom geometry; 38 of 39 options done                                | All presets and custom geometry, hyperlinks, outer shadows                                         |
| Images                | Partial: 28 of 29 options done                                                            | PNG, JPEG, GIF and WebP (first frame), SVG (as vectors), in every sizing mode, hyperlinks, shadows |
| Tables and pagination | Partial: 46 of 48 options done, including `autoPage` and `tableToSlides`                  | Drawn: merges, fills, borders, rows sized to cell text, hyperlinks, underline styles               |
| Charts                | ECharts: 9 of 11 chart types, `mixed` partial, `bubble3D` unsupported                     | Drawn from the chart SVG: every type Puppeteer draws, `addChartExtension()`, text as text          |
| Components            | Implemented ([HTML and React](./docs/COMPONENTS.md))                                      | HTML and CSS laid out by Blitz; images, SVG, shadows, transforms and the like throw by name        |
| Slide masters         | Background, objects, slide number, margin and placeholders filled by `addText`/`addImage` | Same (master objects are ordinary slide elements in the HTML)                                      |
| Media                 | Throws `UnsupportedFeatureError`                                                          | Same                                                                                               |

The counts come from `COMPATIBILITY`, `CHART_TYPE_COMPATIBILITY` and
`SHAPE_GEOMETRY_COMPATIBILITY`, exported by `@pdflapas/pptxgenjs` (source:
[`compatibility.ts`](./packages/pptxgenjs/src/compatibility.ts)), which track every option as
unsupported, partial, implemented, visually verified, or ignored (accepted without effect, as in
PptxGenJS, like the chart `fontFace` and `fontSize`). WASM support for components that need CSS
layout is tracked in
[#17](https://github.com/tomast1337/Puppeter-PptxGenJS/issues/17) and
[#69](https://github.com/tomast1337/Puppeter-PptxGenJS/issues/69) (phase 8).

The WASM backend never drops content silently: by default `toPdf()` throws and lists what it could
not draw; with your own renderer and `onUnsupported: "warn"` it returns the PDF and
`renderer.warnings()` lists the skipped objects. It needs font files (it cannot see system fonts); the
default renderer reads them with `loadSystemFonts()`, the metric-compatible Office substitutes
(Carlito, Liberation, DejaVu) under Node and Bun. Create your own renderer to choose the fonts or the
policy, or opt into Puppeteer:

```typescript
import pptxgen from "@pdflapas/pptxgenjs";
import { createWasmRenderer, loadSystemFonts } from "@pdflapas/wasm";

const renderer = await createWasmRenderer({ fonts: await loadSystemFonts({ dirs: ["/app/fonts"] }), onUnsupported: "warn" });
const pres = new pptxgen(undefined, { renderer });

pres.addSlide()
    .addText("Drawn without Chromium", { x: 0.5, y: 0.5, w: 9, h: 1, fontSize: 32 })
    .addShape("rightArrow", { x: 0.5, y: 2, w: 4, h: 1.5, fill: { color: "0088CC" } });

await pres.writeFile({ fileName: "hello-wasm.pdf" });

// Chromium instead (@pdflapas/puppeteer from the release zip, and puppeteer):
const printed = new pptxgen(undefined, { renderer: "puppeteer" });

printed.addSlide().addText("Printed by Chromium", { x: 1, y: 1, w: 4, h: 1 });
await printed.writeFile({ fileName: "hello-chromium.pdf" });
```

In a web page, import the browser-safe entry, which loads no Puppeteer, jsdom or `node:*` module,
and pass font bytes yourself:

```typescript
import pptxgen from "@pdflapas/pptxgenjs/html";
import { createWasmRenderer } from "@pdflapas/wasm";

const font = new Uint8Array(await (await fetch("/fonts/Carlito-Regular.ttf")).arrayBuffer());
const renderer = await createWasmRenderer({ fonts: [font] });
const pres = new pptxgen(undefined, { renderer });
pres.addSlide().addText("Hello", { x: 1, y: 1, w: 4, h: 1, fontFace: "Calibri" });
const pdf = await pres.write({ outputType: "blob" });
```

Without a renderer, the `/html` entry still produces the HTML document (`toHtml()`) for client-side
printing, and any object implementing `PresentationRenderer` can turn that HTML into a PDF. Details,
constructor options, fonts and bundling: [docs/BACKENDS.md](./docs/BACKENDS.md).

### Matching PowerPoint or LibreOffice

The default matches LibreOffice rendering, the reference PdfLapas is scored against. To match
PowerPoint rendering instead (it does not kern text under 12pt or with `charSpacing`, so some lines
wrap earlier), construct `PuppeteerGenPowerPoint`; `PuppeteerGenLibreOffice` names the default. Both
work with either backend. See [docs/MIGRATION.md](./docs/MIGRATION.md).

## Rendering your own HTML

`toHtml()` is the exact document both backends draw ([docs/HTML_PROFILE.md](./docs/HTML_PROFILE.md)),
so you can store it, edit it or write one by hand, and render it later. `pptxHtmlDocument(html)` checks
the document, fills the values PptxGenJS would default (text insets, line box, font, colors) and reads
its page size. `htmlDocument(html)` from `@pdflapas/model` does the same without filling anything, for a
document that already states every value. Either result goes to either renderer. To edit the HTML and
print it with Chromium, install `@pdflapas/puppeteer` and `puppeteer` and render with
`PuppeteerPdfRenderer`, which also prints any other HTML through `render({ html, pageSize })`. WASM, native and PDFKit split such a document into pages
too, for a subset of HTML and CSS
([docs/BACKENDS.md](./docs/BACKENDS.md#paginated-html-documents)), and names the element and the
property it rejects. It fetches nothing: pass `render(document, { baseUrl, loadResource })` to hand it the
images, stylesheets and fonts the document links to.

```typescript
import { pptxHtmlDocument } from "@pdflapas/pptxgenjs";
import { PuppeteerPdfRenderer } from "@pdflapas/puppeteer";

const edited = (await pres.toHtml()).html.replace(">Draft</span>", ">Final</span>");
const pdf = await new PuppeteerPdfRenderer().render(pptxHtmlDocument(edited)); // or a WasmRenderer
```

Details and a hand-written example: [docs/BACKENDS.md](./docs/BACKENDS.md#rendering-stored-edited-or-hand-written-html)
and `examples/html-input.ts`.

## Fidelity

Compatible does not mean pixel-identical: PowerPoint, LibreOffice and Chromium lay out and rasterize
text differently, and output depends on the fonts installed where it renders. Parity is measured, not
assumed: CI builds the same fixture deck through PptxGenJS and through PdfLapas, converts the `.pptx`
to PDF with LibreOffice in a pinned Docker image, rasterizes both PDFs and compares them with
normalized RMSE. Every page must score at or below **0.12**; per-feature crops target **0.08**. The
WASM backend is scored against the same references and gated by a no-regression baseline per crop.

Scores on `main` (CI run [43343617209](https://github.com/tomast1337/Puppeter-PptxGenJS/actions/runs/43343617209), commit `0bd5442`, lower is better):

| Deck                            | Pages: median (max)         | Crops: median, at or below 0.08 |
| ------------------------------- | --------------------------- | ------------------------------- |
| Full fixture, Puppeteer         | 0.054 (max 0.120), 60 pages | 0.023, 237 of 247               |
| Shapes deck, Puppeteer / WASM   | 0.050 / 0.031               | 0.023 / 0.011                   |
| Text deck, Puppeteer / WASM     | 0.076 / 0.056               | 0.123 / 0.082                   |
| Emoji and CJK, Puppeteer / WASM | 0.144 / 0.107               | 0.137 / 0.120                   |

`npm run test:visual` also draws the full fixture with the default WASM renderer and reports its page and
crop scores beside Puppeteer's; they are reported, not gated, and no CI run on `main` has recorded them yet.

Text crops are the weakest area on both backends: in the Puppeteer renderer glyphs sit 1 to 4 px
higher than in LibreOffice ([#49](https://github.com/tomast1337/Puppeter-PptxGenJS/issues/49)). Charts are drawn with ECharts and SVG, not Office's chart engine:
data, series and options carry over, but they look different by design. Chart slides count toward
the page limit but have no per-feature crops. [docs/DEFAULTS.md](./docs/DEFAULTS.md) lists the PptxGenJS and PowerPoint defaults
PdfLapas reproduces.

## Documentation

- [docs/MIGRATION.md](./docs/MIGRATION.md): moving PptxGenJS code over: the import, output methods, what differs and what throws
- [docs/USAGE.md](./docs/USAGE.md): page sizes, positioning, text, tables, slides, custom layouts, API
  reference
- [docs/QUICK_REFERENCE.md](./docs/QUICK_REFERENCE.md): one-page cheat sheet and common layouts
- [docs/BACKENDS.md](./docs/BACKENDS.md): `toHtml()`/`toPdf()`, `write()`/`stream()` output types,
  the shared browser, custom renderers, the `/html` entry, the WASM backend
- [docs/HTML_PROFILE.md](./docs/HTML_PROFILE.md): the HTML that `toHtml()` emits, field by field from the
  model, with the values it loses today
- [docs/COMPONENTS.md](./docs/COMPONENTS.md): custom HTML components and the React adapter
- [docs/SNAPSHOTS.md](./docs/SNAPSHOTS.md): snapshots of a batch of documents and layout warnings, for regression checks
- [docs/DEFAULTS.md](./docs/DEFAULTS.md): measured PptxGenJS and PowerPoint defaults
- [docs/IMPLEMENTATION_SUMMARY.md](./docs/IMPLEMENTATION_SUMMARY.md): implementation notes and
  project structure

Runnable examples live in [`examples/`](./examples), a private workspace package that imports
`@pdflapas/*` by name and runs against the built packages (`npm run build` first): `node examples/test.ts`,
`node examples/comprehensive-example.ts`, `node examples/react-component.ts` and
`node examples/html-input.ts`. [examples/COMPARISON.md](./examples/COMPARISON.md) shows every page of the
examples that use only the PptxGenJS API as PowerPoint, LibreOffice and PdfLapas (on both rendering targets) draw it,
with the RMSE of each PdfLapas page against its reference.

## Contributing

Read [CONTRIBUTING.md](./CONTRIBUTING.md) for setup, the build, the test and visual-parity suites and
the WASM toolchain, and [AGENTS.md](./AGENTS.md) for the engineering rules every change is reviewed
against (sources of truth, architecture, testing and PR requirements).

## License

[MIT](./LICENSE). The vendored PptxGenJS type declarations keep their own MIT license.
