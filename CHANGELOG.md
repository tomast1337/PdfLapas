# Changelog

Every `@pdflapas/*` package carries the same version and ships in the same release zip
(CONTRIBUTING.md, "Releases"). Numbers link the pull request that made the change.

## 1.0.0

The first release. It replaces `puppeteer-pptxgenjs` (0.1.1 on npm, one package that printed with Chromium) and
the unpublished 0.x builds of this repository (`@pdfdeck/*`, then `@pdflapas/*` 0.2.0).

### Packages

| Package                       | What it is                                                                                           |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| `@pdflapas/pptxgenjs`         | The PptxGenJS 4.0.1-compatible API (`PdfLapas`), option normalization, `toHtml()` and `toPdf()`      |
| `@pdflapas/model`             | The normalized presentation model (plain JSON data) and the renderer interface                       |
| `@pdflapas/wasm`              | The default renderer: Rust compiled to WebAssembly, for Node, Bun and browsers                       |
| `@pdflapas/puppeteer`         | The Chromium renderer, an optional peer, supported but discouraged                                   |
| `@pdflapas/native`            | A prototype: the same Rust renderer as a native library, for Bun (`bun:ffi`) and Node (koffi)        |
| `@pdflapas/native-<os>-<cpu>` | The native library for one platform (7 packages); npm installs only the one for the user's machine   |
| `@pdflapas/pdfkit`            | An experimental pure-JavaScript renderer on PDFKit                                                   |
| `@pdflapas/react`             | `registerReactComponent`, for React components on slides                                             |
| `@pdflapas/diff`              | `diffDecks` and `diffHtml` between two versions of a deck, `blacklineModel`, and their command lines |

### Breaking changes

#### Installing

- **The packages are not on a registry.** Each GitHub release carries `pdflapas-<version>.zip`: every package as an
  npm tarball, their `SHA256SUMS` and an `INSTALL.md` with the `dependencies` and `overrides` to add to your
  `package.json`. Unzip it into `vendor/pdflapas` and run `npm install` (README, "Install").
  [#1001](https://github.com/tomast1337/PdfLapas/pull/1001)
- Keep every entry of `overrides` from `INSTALL.md`: the packages depend on each other by exact version, which npm
  would otherwise look up on the registry.
- Add `@pdflapas:registry=http://127.0.0.1:9/` to your `.npmrc`, as `INSTALL.md` says: npm then never resolves a
  `@pdflapas/*` package from a registry, where anyone could publish one under that name.
  [#1020](https://github.com/tomast1337/PdfLapas/issues/1020)
- Every package's `publishConfig` names that same unreachable registry, so a stray `npm publish` in a package
  directory fails instead of putting the code on the public registry.
  [#1020](https://github.com/tomast1337/PdfLapas/issues/1020)
- `@pdflapas/native` and its seven platform packages are in the zip.
  [#1001](https://github.com/tomast1337/PdfLapas/pull/1001)
- **Bun 1.3 or newer** (`engines.bun >=1.3.0`). Under Bun 1.2.23, about one in 300 renders through a WASM pool that
  builds the HTML in its workers trapped, aborted Bun or gave other bytes; Bun 1.3.0 and later did not.
  [#1147](https://github.com/tomast1337/PdfLapas/issues/1147)

#### Package names and imports

- **`puppeteer-pptxgenjs` is now `@pdflapas/pptxgenjs`.** The single package was split into workspace packages
  [#23](https://github.com/tomast1337/PdfLapas/pull/23), first under `@pdfdeck/*`, then renamed to `@pdflapas/*`
  [#118](https://github.com/tomast1337/PdfLapas/pull/118). Change the imports:

    | Before                                                | Now                        |
    | ----------------------------------------------------- | -------------------------- |
    | `puppeteer-pptxgenjs` (0.1.1)                         | `@pdflapas/pptxgenjs`      |
    | `puppeteer-pptxgenjs/html` (unpublished, before #23)  | `@pdflapas/pptxgenjs/html` |
    | `puppeteer-pptxgenjs/react` (unpublished, before #23) | `@pdflapas/react`          |
    | `puppeteer-pptxgenjs/wasm` (unpublished, before #23)  | `@pdflapas/wasm`           |
    | `@pdfdeck/<name>` (unpublished, between #23 and #118) | `@pdflapas/<name>`         |

- The re-exporting `puppeteer-pptxgenjs` shim was removed from the repository; 0.1.1 stays on npm and is not
  updated. [#320](https://github.com/tomast1337/PdfLapas/pull/320)
- **The class `PuppeteerGen` is now `PdfLapas`**, so the name no longer ties the API to Chromium, which is an
  opt-in renderer. `PuppeteerGenPowerPoint`, `PuppeteerGenLibreOffice`, `PuppeteerGenOptions` and `PuppeteerSlide`
  are now `PdfLapasPowerPoint`, `PdfLapasLibreOffice`, `PdfLapasOptions` and `PdfLapasSlide`. The old names are
  still exported as `@deprecated` aliases of the same classes and types, so no import breaks. The default export is
  `PdfLapas`; `PdfLapasPowerPoint` and `PdfLapasLibreOffice` are new subclasses (below).
- The README presents the default WASM renderer only: its support table lists what WASM (and native) draws, counted
  from `WASM_COMPATIBILITY`, and Chromium (`@pdflapas/puppeteer`) is a short note on when to opt in.

#### Rendering

- **WASM is the default renderer.** The Node entry draws with one shared `@pdflapas/wasm` renderer per process,
  created on the first `toPdf()`, `writeFile()` or `modelToPdf()` with the fonts `loadSystemFonts()` finds;
  `closeDefaultRenderer()` frees it. It throws for content it does not draw (for example a component's CSS
  `filter`), naming the slide and object, where Chromium printed it. Stored reference PDFs change: positions,
  kerning and font subsets differ from Chromium's. [#908](https://github.com/tomast1337/PdfLapas/pull/908)
- **Puppeteer is an optional peer.** `@pdflapas/puppeteer` and `puppeteer` are no longer installed with
  `@pdflapas/pptxgenjs`. To keep Chromium, add both and pass `{ renderer: "puppeteer" }` or a
  `PuppeteerPdfRenderer`; without them `renderer: "puppeteer"` throws, naming the packages.
  Puppeteer 25 (from 25.18.1) and 26 (from 26.3.0) are both accepted.
  `PuppeteerPdfRenderer` and `printHtml` are imported from `@pdflapas/puppeteer`, no longer from
  `@pdflapas/pptxgenjs` (`closeBrowser()` stays). docs/MIGRATION.md, "Upgrading from 0.x: keeping Puppeteer".
  [#908](https://github.com/tomast1337/PdfLapas/pull/908)
- **The Chromium path is soft-deprecated**: `renderer: "puppeteer"`, `closeBrowser()`, `PuppeteerPdfRenderer`,
  `printHtml` and `PuppeteerLaunchOptions` carry `@deprecated` in their JSDoc. Nothing warns at runtime and no
  removal is planned. [#917](https://github.com/tomast1337/PdfLapas/pull/917)
- Chromium prints untagged PDFs by default, a quarter of the size or less for tables; pass
  `new PuppeteerPdfRenderer({ tagged: true })` to keep the structure tree.
  [#842](https://github.com/tomast1337/PdfLapas/pull/842)
- Both renderers write `PdfLapas` as the PDF's Creator and Producer, and Chromium's creation and modification
  dates are gone, so the same deck gives the same Info dictionary.
  [#313](https://github.com/tomast1337/PdfLapas/pull/313)
- `@pdflapas/wasm` reads only the HTML that `toHtml()` writes; its JSON model input was removed.
  [#82](https://github.com/tomast1337/PdfLapas/pull/82)
- `toHtml()` writes the `pdflapas-profile` and `pdflapas-page-size` meta names; HTML of profile version 1 keeps
  the `pdfdeck-` spelling, and each version accepts only its own. [#118](https://github.com/tomast1337/PdfLapas/pull/118)

#### Rendering targets

- **`PdfLapasPowerPoint`** (or `new pptxgen(undefined, { target: "powerpoint" })`) lays text out as PowerPoint
  draws the same PptxGenJS deck: its kerning, advance and baseline grids, line breaking, underlines and East Asian
  fallback, measured against PowerPoint's PDF export of synthetic decks. The default export and
  `PdfLapasLibreOffice` keep the LibreOffice target, so default output is unchanged by it. An unknown `target`
  throws a `TypeError`. [#147](https://github.com/tomast1337/PdfLapas/pull/147)

#### Removed or now refused

- Model JSON carries `version: 1` (`MODEL_VERSION`): `getModel()` writes it, and `parseModel()` and `modelToHtml()`
  refuse a model without it or with another version. Add `"version": 1` to model JSON stored by a release
  candidate. [#459](https://github.com/tomast1337/PdfLapas/issues/459)
- `registerReactComponent()` requires `schema` or `parseProps`, since the props come from the model; a component
  that trusts its model passes `parseProps: props => props as Props`.
  [#1031](https://github.com/tomast1337/PdfLapas/pull/1031)
- `pres.page` is removed. `tableToSlides(id)` looks the id up only in the global `document`, as PptxGenJS does,
  and also takes the `<table>` element or its HTML. [#113](https://github.com/tomast1337/PdfLapas/pull/113),
  [#135](https://github.com/tomast1337/PdfLapas/pull/135)
- `addText({ placeholder })`, `addImage({ placeholder })`, `tableToSlides({ masterSlideName })` and
  `addSlide({ masterName })` (or `addSlide("name")`) throw `UnsupportedFeatureError`, since they need
  `defineSlideMaster()`, which throws; the name `"DEFAULT"` and a falsy name are accepted as in PptxGenJS.
  [#126](https://github.com/tomast1337/PdfLapas/pull/126), [#136](https://github.com/tomast1337/PdfLapas/pull/136)
- An option of a type PptxGenJS does not declare for it (`fontFace: 5`) throws a `TypeError` naming the method
  and option, instead of an engine error from inside rendering.
  [#677](https://github.com/tomast1337/PdfLapas/pull/677)
- `addChartEx({ renderer: "svg" })` and a model's `chartExtension` take drawing elements only: an SVG holding
  `<script>`, `<style>`, `<image>`, `<a>`, `<foreignObject>`, animation, an `on*` attribute, an `href` that is not
  `#id` or a CSS `url()` that is not `url(#id)` throws a `TypeError`, since `toHtml()` writes the SVG as it is.
  [#1022](https://github.com/tomast1337/PdfLapas/issues/1022)
- A line `dashType` PptxGenJS does not define throws naming the valid ones, as an unknown arrow type does,
  instead of drawing a dashed line without its pattern. Image fetch errors name the URL without its query,
  fragment or credentials. [#1013](https://github.com/tomast1337/PdfLapas/issues/1013)
- Font warnings in `warnings()` name the face and why its file could not be read, not the file's path.
  [#1014](https://github.com/tomast1337/PdfLapas/issues/1014)
- Untrusted input has budgets it did not have, each refused with an error or a warning naming the limit
  [#1023](https://github.com/tomast1337/PdfLapas/issues/1023): a paginated document's resource URL that is not
  http: or https: nor of `baseUrl`'s scheme; a paginated document nesting more than 256 elements deep after a
  stray end tag; `@font-face` fonts unpacking to more than 256 MiB together; a render's text decorations past
  1,000,000 waves and dashes in paginated documents and components; a deck's path and URL images past 1 GiB
  together (`imageSources.maxTotalBytes`); PDFKit SVG images past 100,000 drawn elements, each `<use>` copy
  counted; and, in the Puppeteer and PDFKit pixel check, a GIF whose first frame is larger than its screen is
  sized as Chromium sizes it.
- `createNativeRendererPool({ threads })` takes at most 256 threads: a larger count would wrap in the library's
  32-bit argument or start threads until memory runs out. [#1019](https://github.com/tomast1337/PdfLapas/issues/1019)
- A paginated document's `<base href>` on another origin than `baseUrl` (or, without `baseUrl`, not http: or https:)
  is not applied, with a warning. A paginated document nesting too deep is refused before it is parsed, not after
  a minute of parsing, and one with hundreds of unclosed `<li>` or `<p>` renders instead of being refused as too
  deep. A WOFF font whose tables overlap is refused as malformed. [#1030](https://github.com/tomast1337/PdfLapas/issues/1030)
- An `addChart` `layout` value outside 0 to 1 is listed by `warnings()` instead of a `console.warn`.
  [#1021](https://github.com/tomast1337/PdfLapas/issues/1021)

#### Types and exports

- **Font resolvers return tagged results.** `PdfLapasOptions.resolveFontMetrics` and `resolveGlyphAdvances`
  (and `GlyphAdvanceLookup`) return `FontMetricsResult` and `GlyphAdvancesResult` (`{ kind: ... }`) instead of
  a value or `undefined`. [#455](https://github.com/tomast1337/PdfLapas/pull/455)
- `resolveInstalledFontMetrics` and `resolveInstalledGlyphAdvances` may also return `UnreadableFont`
  (`{ kind: "unreadable", face, path, reason }`) for an installed font file they cannot parse, which is now listed
  by the new `PdfLapas.warnings()` instead of a `console.warn`.
  [#461](https://github.com/tomast1337/PdfLapas/pull/461)
- `@pdflapas/model`: `webpSize` and `rasterImageSize` return `ImageHeaderSize` (`{ kind: "size", width, height }`
  or why there is none) instead of a tuple or `undefined`; `profileMetaPrefix` is removed, use
  `checkProfileVersion` and `PROFILE_META_PREFIX`. [#453](https://github.com/tomast1337/PdfLapas/pull/453)
- `@pdflapas/model`: `assertLinkUrl` is replaced by `linkUrlCheck`, which returns `{ kind: "ok" }` or
  `{ kind: "invalid", message }` instead of throwing. [#1021](https://github.com/tomast1337/PdfLapas/issues/1021)

### Added

Not breaking, listed so a user of 0.1.1 knows they exist.

- Experimental `@pdflapas/pptxgenjs/core`: a document as plain data (text boxes, preset shapes, images, tables, components and SVG objects) to `toModel()`,
  `toHtml()` and `toPdf()`, checked whole with one `CoreValidationError` (docs/CORE.md).
  [#459](https://github.com/tomast1337/PdfLapas/issues/459)
- Core spec ids: an optional unique `id` on objects, paragraphs, table rows and cells, carried to the model and the
  HTML (`data-spec-id`), paired first by `diffDecks()`, and mapped to page boxes with `regions: true` (docs/CORE.md,
  "Ids"). [#1064](https://github.com/tomast1337/PdfLapas/issues/1064)
- `measureText()` in `@pdflapas/pptxgenjs/core` and on `PdfLapas` (with `addText()`'s text and options): a text
  box's lines and height, laid out by the WASM renderer's own text layout, so they are the lines it draws (docs/CORE.md,
  "Measuring text"). Vertical text (`vert`, `eaVert`, `vert270`, `mongolianVert`) is measured in the box turned so its
  lines run left to right; stacked text throws. [#1063](https://github.com/tomast1337/PdfLapas/issues/1063)
- Core spec bullets, numbered lists, indent levels, tab stops, page backgrounds, page numbers (with a page count) and
  links to a page; templates with slots, versioned blocks with parameters, and data binding (`bind`, `repeat` of one
  node or several), expanded by the new `expandSpec()` and the `data` and `blocks` options (docs/CORE.md, "Templates,
  blocks and data"). [#1066](https://github.com/tomast1337/PdfLapas/issues/1066)
- Core spec flows: text that continues over columns and pages on a continuation template, with `keepWithNext`,
  `keepTogether`, `breakBefore`, `orphans` and `widows`, its lines broken by the target's own text metrics; laid out
  by `toHtml()`, `toPdf()`, `snapshot()` and the new `layoutSpec()`, which report each flow's boxes and the text that
  did not fit (docs/CORE.md, "Flowing text"). [#1065](https://github.com/tomast1337/PdfLapas/issues/1065)
- `PdfLapas.addFlow()`: `addText()`'s runs and options flowed through columns and onto new slides on a master,
  with the same layout as a core flow (docs/USAGE.md, "Flowing text"). [#1078](https://github.com/tomast1337/PdfLapas/issues/1078)
- A paragraph's `alignLast: "justify"` in the core spec (`text-align-last: justify` in the HTML profile) justifies a
  justified paragraph's last line too; a flow sets it where it splits one, so the line before the split is drawn
  justified, as in one tall box. [#1078](https://github.com/tomast1337/PdfLapas/issues/1078)
- Core spec image `rounding` and `shadow`, `link` on shapes (to a URL or a page), and a paginated table's `lineWeight`
  and `charWeight` (`autoPageLineWeight`, `autoPageCharWeight`). [#459](https://github.com/tomast1337/PdfLapas/issues/459)
- `toHtml()`, the self-contained HTML every renderer draws (docs/HTML_PROFILE.md), and `getModel()` /
  `parseModel()` for the JSON model (none of them in 0.1.1); `modelToPdf()` renders a model. [#813](https://github.com/tomast1337/PdfLapas/pull/813)
- Worker pools: `createWasmRendererPool()` [#610](https://github.com/tomast1337/PdfLapas/pull/610) and
  `createPdfkitRendererPool()` [#656](https://github.com/tomast1337/PdfLapas/pull/656), with an optional
  `renderTimeoutMs` that ends and replaces a worker whose render takes longer.
  [#1088](https://github.com/tomast1337/PdfLapas/issues/1088)
- `@pdflapas/native`, with a threaded pool, under Bun and, through koffi, Node: a prototype; `@pdflapas/wasm`
  stays the recommended backend. [#613](https://github.com/tomast1337/PdfLapas/pull/613),
  [#1000](https://github.com/tomast1337/PdfLapas/pull/1000)
- A native renderer has `measureText()`, `componentDisplayList()` and `documentDisplayList()`, as a WASM one does, so
  `PdfLapas.measureText()` and the wrapped-line `textOverflow` count work with it.
  [#1097](https://github.com/tomast1337/PdfLapas/issues/1097)
- `@pdflapas/pdfkit`, an experimental pure-JavaScript renderer. [#316](https://github.com/tomast1337/PdfLapas/pull/316)
- `@pdflapas/diff` with the `diff:decks` and `blackline` command lines.
  [#764](https://github.com/tomast1337/PdfLapas/pull/764), [#812](https://github.com/tomast1337/PdfLapas/pull/812)
- Snapshots for regression checks: `snapshot()` and `compareSnapshots()`, and a `pdflapas-snapshot` command line (`write` / `check`) that
  writes a side-by-side report for each changed document; layout warnings as objects (`textOverflow`, `overlap`,
  `offPage`) from `layoutWarnings()`, `allowOverlap: true` for intended overlap, and the `layoutErrors` option that makes
  chosen codes errors (docs/SNAPSHOTS.md); with the WASM renderer, `textOverflow` counts the lines it wraps in
  `measuredLayoutWarnings()`, `toHtml()`, `toPdf()` and `snapshot()`. `warnings()` is unchanged.
  [#1062](https://github.com/tomast1337/PdfLapas/issues/1062), [#1078](https://github.com/tomast1337/PdfLapas/issues/1078)
- Image loading limits: `allowLocalPaths`, `allowedHosts` and `maxRedirects`.
  [#381](https://github.com/tomast1337/PdfLapas/pull/381)
- The WASM renderer draws `clip-path` on SVG shapes and `text`, as a `<g>` around them would, so a core `svg()` that
  clips a shape renders with `toPdf()`. [#1080](https://github.com/tomast1337/PdfLapas/issues/1080)
