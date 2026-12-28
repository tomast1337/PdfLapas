# Migrating from PptxGenJS

**Change the import.** Slide code stays as it is: the methods, options, defaults and chaining are
those of PptxGenJS 4.0.1.

```diff
-import pptxgen from "pptxgenjs";
+import pptxgen from "@pdflapas/pptxgenjs";
```

The default export is the class `PdfLapas`; any local name works. Its names before 1.0.0, `PuppeteerGen`,
`PuppeteerGenPowerPoint`, `PuppeteerGenLibreOffice`, `PuppeteerGenOptions` and `PuppeteerSlide`, are still
exported as deprecated aliases of `PdfLapas`, `PdfLapasPowerPoint`, `PdfLapasLibreOffice`, `PdfLapasOptions` and
`PdfLapasSlide`. In a web
page, import `@pdflapas/pptxgenjs/html` instead and pass a renderer (see [Choosing a backend](../README.md#choosing-a-backend)).

**What you get.** The output methods keep PptxGenJS's call shapes and return a PDF where PptxGenJS
returns a `.pptx`:

- `writeFile({ fileName })` writes the file under Node, downloads it in a browser, and returns the
  name it used. A trailing `.pptx` becomes `.pdf`, so `"report.pptx"` writes `report.pdf` and the
  call needs no change; `"report.pdf"` is kept and `"report"` gives `report.pdf`. Unlike PptxGenJS,
  which falls back to `Presentation.pptx`, a file name is required: `writeFile()` without one throws
  a `TypeError`.
- `write({ outputType })` returns a `blob` by default, or `arraybuffer`, `base64`, `binarystring`,
  `nodebuffer`, `uint8array` or `STREAM` (a Node Buffer). `stream()` returns a Node Buffer.
- `compression` is accepted and ignored: it only chooses how the `.pptx` zip is packed.
- `toPdf()` (the bytes) and `toHtml()` (the HTML document the PDF is drawn from) are additions. See
  [docs/BACKENDS.md](./BACKENDS.md).
- `tableToSlides(id)` finds the table in the global `document`, as PptxGenJS does (in Node, install a
  jsdom one); it also takes the `<table>` element or its HTML markup. See
  [docs/USAGE.md](./USAGE.md#tables-from-html-tabletoslides).

**What differs.**

- **Rendering:** the PDF is drawn by the WASM renderer (the default) or Chromium, not PowerPoint, and charts by
  ECharts. Layout is close, not pixel-identical; [Fidelity](../README.md#fidelity) has the measured scores.
- **Page size:** `pres.layout = "LAYOUT_WIDE"` (or `LAYOUT_4x3`, `LAYOUT_16x10`, a
  `defineLayout()` name) works as in PptxGenJS: `pres.defineLayout({ name, width, height })` only
  registers the size, and `pres.layout = name` applies it. The constructor also takes a size,
  `new pptxgen(PAGE_SIZES.A4.portrait)`;
  the sizes in `PAGE_SIZES` are listed in [docs/USAGE.md](./USAGE.md#page-sizes-and-layouts).
- **Theme:** `pres.theme.bodyFontFace` is the font of text, table cells and chart legends that set
  none, as in PowerPoint. Set it before adding objects; changing it afterwards throws.
- **Fonts:** the PDF uses the fonts the WASM renderer is given (the default renderer reads the installed
  ones with `loadSystemFonts()`) or, with Puppeteer, those installed on the machine that renders it. A `fontFace` neither available nor stood in for by a metric-compatible
  face is drawn in a fallback and wraps differently; `toPdf()` warns with the face and the objects
  using it, and `onMissingFont: "throw"` makes it an error
  ([docs/BACKENDS.md](./BACKENDS.md#missing-fonts-onmissingfont)).
- **Document properties:** `pres.title`, `author`, `subject`, `company` and `revision` become the
  PDF's Title, Author, Subject and the custom Company and Revision entries. Only what you set is
  written: PptxGenJS's defaults (`PptxGenJS Presentation`, `PptxGenJS`, revision `1`) are not, and
  an unset property reads `""`.
- **Hidden slides:** `slide.hidden = true` leaves the slide out of the PDF, as PowerPoint and
  LibreOffice export it. The other slides keep their numbers, so `slide.slideNumber` prints the
  same number as with the slide shown, and a link to slide 3 jumps to the page that shows slide 3;
  a link to the hidden slide jumps nowhere.
- **Number type of a numbered list:** set it with `bullet.style`, as in
  `{ type: "number", style: "romanUcPeriod" }`. PptxGenJS 4.0.1 declares `bullet.numberType` but never
  reads it: `genXmlTextBody` writes `<a:buAutoNum type="${bullet.style || 'arabicPeriod'}" …>`
  (`dist/pptxgen.cjs.js` line 5859), so `{ type: "number", numberType: "romanUcPeriod" }` comes out of
  PowerPoint as `1.`, `2.`, … PdfLapas does the same: `numberType` is accepted and ignored, and the list
  is numbered `arabicPeriod`. `style` is marked deprecated in PptxGenJS's types, but it is the only option
  that works.
- **Shown nowhere, as in PowerPoint's slide show:** `addNotes()`, `addSection()` and `pres.rtlMode`
  (which orients PowerPoint's editing views) are accepted and change nothing on the page.
- **Bullet indent:** set it with `bullet.indent`. PptxGenJS 4.0.1 declares the deprecated
  `bullet.marginPt` but never reads it, so `{ marginPt: 10 }` keeps the 27pt default indent, in
  PowerPoint and in PdfLapas.
- **Ignored, as PptxGenJS ignores them:** text `bullet.numberType` and `bullet.marginPt` (see above),
  `textDirection` (a table cell option), `isTextBox`, `data` and `path`, shape `align` and table `verbose` are accepted and draw
  nothing different. A string `line` and `lineSize`, `lineDash`, `lineHead`, `lineTail` apply to
  `addText` only with `shape: "line"`, as in PptxGenJS. Inside a `line` object, the deprecated `pt`,
  `size`, `lineDash`, `lineHead` and `lineTail` are ignored: use `width`, `dashType`, `beginArrowType`
  and `endArrowType`. A `shadow` on a text run (a run's `options`, in a text box or a table cell) draws
  nothing: PptxGenJS writes only a run's `glow`, so PowerPoint shows no run shadow. Put `shadow` on the
  text box instead (`COMPATIBILITY.text.options.runShadow` is `"ignored"`).
- **Run options shared between boxes:** PptxGenJS writes a box's options onto the `options` object of
  each of its runs (every option the run leaves falsy, and the box's color), so a run options object
  passed to a second `addText()` or `addTable()` keeps the first box's size, color, alignment and
  spacing there. PdfLapas draws the same, without changing your objects. Pass a fresh object per box
  (`{ ...item }`) to give each box its own options. Boxes are read in call order, PptxGenJS's write
  order unless you add to a slide after a later one with an object both use. This is the one place
  PdfLapas replays a PptxGenJS write, kept on purpose because PowerPoint shows it (#645).
- **Chart tick marks:** PptxGenJS types `"inside"` and `"outside"` for the `*TickMark` options, but
  OOXML only knows `in` and `out`: those draw no tick (as in LibreOffice) and may keep PowerPoint
  from opening the PPTX. Use `"in"` and `"out"` for the same ticks in every application (docs/DEFAULTS.md).
- **Chart options shared between charts (intentional difference):** PptxGenJS 4.0.1 keeps the
  options object of each `addChart()`, writes its defaults onto it in place, and writes every chart
  from it only when it writes the file. So all charts given one object take its final state: a pie
  then a bar on one object are both written as bar charts with the pie's colors and `0%` labels, a
  bar then a doughnut as two doughnuts, a clustered bar becomes stacked when you set `barGrouping`
  before the next call, and a line chart's `lineDataSymbolLineSize` is multiplied by 12700 per call,
  past the largest OOXML line width from the second call on (LibreOffice 26.2.6 draws those markers
  as usual; PowerPoint's PDF export of that reused-options deck failed, so its behaviour is
  unmeasured). PdfLapas draws each chart from its options as they are at its own call and lists one
  line in `warnings()` when an options object reaches a second `addChart()`. Pass each chart its own
  copy (`{ ...options }`) to get the same charts from both.
- **Caller data is never modified:** PdfLapas never writes onto, sorts or keeps a live reference to
  the objects and arrays you pass, so one options object given to several calls draws as copies of it
  would, and changing it after a call does not change the object that call added. PptxGenJS 4.0.1
  writes onto some of them, so its output differs for a reused object: a `shadow` object is converted
  to OOXML units in place on each object it is written for, so from the second object on it is out of
  range and draws no shadow (#633); chart options are read when the file is written, after each
  `addChart()` wrote its defaults onto them, so every chart on one object takes its final state (#638);
  a table options object with a number `colW` carries the first table's width to the next (#642); table
  cells take the table's `fontSize` and other text options onto their own `options`, so cells reused in a
  second table keep the first table's (#964); and
  text box, shape and table positions and `objectName` are read or written on the object too.
  `warnings()` notes a reused `shadow` or chart options object. Pass each call its own copy (`{ ...options }`) to get
  the same output from both.
- **Text fit and tab stops:** `fit: "shrink"` (`shrinkText`) takes LibreOffice's autofit levels on the
  LibreOffice target: the first of 12 pairs of a font scale and a line and paragraph spacing scale that fits,
  starting with the font kept on 0.9 of the line; the HTML states the levels on the box (`data-text-fit-scales`).
  Fixed and multiple line spacing are scaled as single spacing is, where LibreOffice keeps a fixed line's height
  apart from the font and trims the space above the text.
  On the PowerPoint target the text keeps its size and may overflow the box, as in PowerPoint: the
  bare `<a:normAutofit/>` PptxGenJS writes is only scaled once the text is edited there.
  `fit: "resize"` (`autoFit`) keeps the box at its stored size, the text overflowing it, as PowerPoint
  and LibreOffice draw the `<a:spAutoFit/>` PptxGenJS writes until the text is edited. Explicit `tabStops` are drawn by the WASM renderer; the Puppeteer renderer
  uses the 1in default stops.

**What throws.** PdfLapas fails instead of writing a PDF that silently lacks something:
`addMedia()` throws `UnsupportedFeatureError` with a suggested alternative. A `placeholder` the slide's
master does not have is drawn from the object's own options, as PptxGenJS does, and listed in
`warnings()`. An inner shadow on a shape or text box (`addShape` or `addText`) throws `UnsupportedFeatureError`
where it is added (PptxGenJS writes it as malformed XML, and LibreOffice then draws none of the slide);
an image's inner shadow and a chart marker's outline are drawn for the PowerPoint target and left out for the LibreOffice one, as each draws them; a chart type or option it cannot draw throws `UnsupportedChartError`. An unknown `outputType`
throws before rendering. A size in points that PptxGenJS writes unchecked throws a `RangeError` naming the option where
it is added when it is negative, not finite, or past its OOXML or PowerPoint maximum: `fontSize` (and a chart's
`titleFontSize` and `legendFontSize`) up to 4000, `outline.size`, `line.width`, `lineSize`, `lineDataSymbolLineSize` and a border's `pt` up to
1584, `glow.size` up to 150, `shadow.blur` up to 100, `shadow.offset` up to 200 and `lineDataSymbolSize` up to 72; `charSpacing`, which may be
negative, from -4000 to 4000 (OOXML's `ST_TextPoint`). A dashed straight line with an arrow head whose shaft would
need more than 200,000 dash and gap entries (a hair-thin width, or a line far longer than any slide) throws a
`RangeError` too: its dashes are written out one by one between the heads. An option of a type PptxGenJS does not
declare for it, such as a number for `fontFace` or a string for `tabStops`, throws a `TypeError` naming the option where
it is added; `null` is read as the option left out, as PptxGenJS's truthiness checks read it. A
`resolveImage` option must return the image as a
`data:image/<type>;base64,<data>` URI: `toHtml()` throws `UnresolvedImageError` for anything else, such
as a URL or a file path, since the PDF must not depend on the network or the filesystem (an `https:`
URL used to be passed through to Chromium, which fetched it). `API_COMPATIBILITY`, exported by `@pdflapas/pptxgenjs`, lists what PdfLapas
does with each PptxGenJS presentation and slide member; `COMPATIBILITY` does the same per option.

**Choosing a rendering target.** PowerPoint and LibreOffice draw the same `.pptx` differently. Pick
the one whose output your PDFs should match; the target is set once, on the constructor:

```typescript
import { PdfLapasPowerPoint } from "@pdflapas/pptxgenjs";

const pres = new PdfLapasPowerPoint(); // or new pptxgen(undefined, { target: "powerpoint" })
```

- `PdfLapasLibreOffice`, the default export and `PdfLapas` match LibreOffice rendering, the
  reference the fidelity scores are measured against. Existing code keeps this behaviour.
- `PdfLapasPowerPoint` matches PowerPoint rendering. PptxGenJS writes `kern="1200"` in its default
  text style and `kern="0"` on a run with `charSpacing`; PowerPoint reads them, so text under 12pt and
  text with `charSpacing` is drawn without the font's pair kerning, and a line that just fits kerned
  may wrap. It kerns a font with a `kern` table only when that table is Microsoft-format (version 0), so text
  in a font whose kerning is an Apple-format `kern` table plus GPOS is never kerned, and neither is a font
  with no `kern` table, unless it is a CFF-flavoured face, which PowerPoint kerns from GPOS (`pairKerning`
  in USAGE.md). LibreOffice kerns every run. A single-spaced line's baseline follows its fonts' ascent and
  descent, read on Node from the installed font as PowerPoint does, else from the `fontMetrics` option or
  `FONT_WIN_METRICS` in `defaults.ts` (Arial, Calibri, Cambria, Courier New, Times New Roman); see
  [USAGE.md](./USAGE.md), which also shows how to keep the HTML independent of the installed fonts.
  LibreOffice puts it 1em below the line top whatever the font. PowerPoint lays text out with each glyph's
  advance rounded to 0.125pt; the PowerPoint target does too, from the advances of the installed font on
  Node (`resolveGlyphAdvances` in USAGE.md), as a run's `letter-spacing`. Inside a word it places each glyph
  at PowerPoint's 600 dpi device width by default (`glyphPositions` in USAGE.md), which makes the output of
  text-heavy decks larger; `glyphPositions: "layout"` keeps it smaller.

Both targets leave a text box's last paragraph's space after out of the height that middle and
bottom anchoring centre, as PowerPoint and LibreOffice do. The target is written into the HTML
(`font-kerning: none` on each unkerned run), so both backends follow it.

**The WASM backend is the default.** `toPdf()`, `writeFile()` and `modelToPdf()` draw with one WASM renderer
per process, created on the first render with the fonts `loadSystemFonts()` finds. It draws text, shapes,
images, tables, charts and components without a browser and throws, naming the slide and object, on what it
cannot draw; [Choosing a backend](../README.md#choosing-a-backend) says when Chromium is the better pick. Pass
your own renderer to choose the fonts or to warn instead of throwing:

```typescript
import { createWasmRenderer, loadSystemFonts } from "@pdflapas/wasm";

const pres = new pptxgen(undefined, { renderer: await createWasmRenderer({ fonts: await loadSystemFonts(), onUnsupported: "warn" }) });
```

## Puppeteer is supported but discouraged

The Chromium path (`renderer: "puppeteer"`, `closeBrowser()`, and `PuppeteerPdfRenderer`, `printHtml` and
`PuppeteerLaunchOptions` from `@pdflapas/puppeteer`) is marked `@deprecated` in its JSDoc: prefer the default WASM
renderer, or your own `createWasmRenderer({ fonts })`. The tag is soft. Nothing warns at runtime, nothing behaves
differently, Puppeteer stays a tested optional peer, and no removal is planned. Keep Chromium for what the WASM
renderer refuses: HTML outside its profile and pagination subset, component CSS it names as unsupported (such as
`filter`), `@font-face` fonts in a component or in WOFF/WOFF2, PDF comments (`data-pdf-comment`), and tagged PDFs
(`PuppeteerPdfRenderer({ tagged: true })`).

## Upgrading from 0.x: keeping Puppeteer

Before 1.0, the Node entry printed with Puppeteer by default and installed it. From 1.0 the default is the WASM
renderer, and `@pdflapas/puppeteer` and `puppeteer` are optional peer dependencies. To keep printing with Chromium:

1. Install them beside `@pdflapas/pptxgenjs`: add `@pdflapas/puppeteer` to `dependencies` from the release zip
   (README, "Install"), then `npm install puppeteer`.
2. Pass `renderer: "puppeteer"` where the default was used, or a `PuppeteerPdfRenderer` when you set options:

    ```diff
    -const pres = new pptxgen();
    +const pres = new pptxgen(undefined, { renderer: "puppeteer" });
    -const pdf = await modelToPdf(model);
    +const pdf = await modelToPdf(model, { renderer: "puppeteer" });
    ```

3. Import `PuppeteerPdfRenderer` and `printHtml` from `@pdflapas/puppeteer`: `@pdflapas/pptxgenjs` no longer
   re-exports them.

    ```diff
    -import { pptxHtmlDocument, PuppeteerPdfRenderer } from "@pdflapas/pptxgenjs";
    +import { pptxHtmlDocument } from "@pdflapas/pptxgenjs";
    +import { PuppeteerPdfRenderer } from "@pdflapas/puppeteer";
    ```

`closeBrowser()` is still exported by `@pdflapas/pptxgenjs` and does nothing when `@pdflapas/puppeteer` is not
installed. Without the packages, `renderer: "puppeteer"` throws on the first render:
`renderer "puppeteer" needs the optional packages @pdflapas/puppeteer and puppeteer: add @pdflapas/puppeteer from the
release zip (its INSTALL.md) and puppeteer to your dependencies, or leave renderer out for the default WASM renderer`.

If you move to the default instead, check:

- **What it refuses.** The default renderer throws for what it does not draw (for example a component's CSS
  `filter`, an `@font-face` in a component, or `data-pdf-comment` from an inline blackline) instead of returning a
  PDF without it. Render those decks with `renderer: "puppeteer"`, or pass your own `createWasmRenderer({ fonts,
onUnsupported: "warn" })` to get the PDF and `renderer.warnings()`.
- **Fonts.** It reads fonts from the system font directories once, on the first render. In a container, install
  the faces your decks use (or their metric-compatible substitutes: Carlito, Caladea, Liberation) before it starts,
  or pass `createWasmRenderer({ fonts })` with your own font files.
- **Memory.** It stays loaded for the process's life; `closeDefaultRenderer()` frees it, and the next render
  creates it again.
- **Output.** The PDF is drawn by another engine: positions, kerning and font subsets differ from Chromium's, so
  stored reference PDFs change. [Fidelity](../README.md#fidelity) has both backends' scores; `compare:pdfs` below
  reports what moved.

**Checking the switch.** Run both pipelines side by side for a while and compare each deck's two PDFs
with the repository's migration check, instead of looking at pages:

```sh
npm run compare:pdfs -- old-pipeline.pdf pdflapas.pdf                   # text summary
npm run compare:pdfs -- old-pipeline.pdf pdflapas.pdf --json            # the same report as JSON
npm run compare:pdfs -- old-pipeline.pdf pdflapas.pdf --diff-dir=diffs  # and a diff image per page that differs
```

It needs poppler (`pdftotext`, `pdftocairo`, `pdftoppm`) and ImageMagick (`magick`) on `PATH`. Per
page it reports a page size that differs, words only one PDF has (in reading order), a line that
breaks after a word in one PDF only, words whose position moved more than `--move-tolerance` (1pt by
default), shapes and images that moved, are missing or are extra beyond `--shape-tolerance` (2pt), and
the pixel score (normalized RMSE at 96 dpi) against `--pixel-threshold` (0.12, the limit of the visual
tests). Words and their positions come from the glyphs each PDF draws: a letter-spaced word stays one
word however wide its spacing, and a word's position is its first glyph's origin on the baseline. It
exits `1` when anything differs beyond those tolerances, so it can gate a CI or shadow-mode job, and
`2` on a usage error. With `--diff-dir=<dir>`, each page that differs gets
`<dir>/page-<n>-diff.png`, ImageMagick's diff of the two pages at 96 dpi with the changed pixels in
red; the same two PDFs give byte-identical images, and the report names each image. An example
report:

```text
Pages: reference 1, actual 1
Page 1: differs, pixel RMSE 0.0745
  text only in reference: eiusmod
  text only in actual: tempor
  2 words moved more than 1pt: "sed" (-164.19, 16.78), "do" (26.46, 0)
  line break after "elit" only in actual
  line break after "sed" only in reference
  shape [360.0, 72.0, 504.0, 144.0] moved by (14.39, 0)
  diff image: diffs/page-1-diff.png
FAIL
```

Positions are in pt from the page's top left. A word's position is its first glyph's origin, on the
baseline, so a substituted font with another descent does not read as moved vertically. Fragments of
a letter-spaced word are joined into the word, and a word that the two PDFs read in a different order
is matched and reported as moved. A shape's box is the outline of each subpath without the stroke
width, so gridlines drawn as one path or as one path each compare equal. The text summary lists up to
8 items of a kind per page; the JSON lists all.
