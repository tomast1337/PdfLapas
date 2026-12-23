# PuppeteerGen Usage Guide

PuppeteerGen is a library that implements the PptxGenJS interface to generate PDFs instead of PowerPoint files, drawn by its WASM renderer by default or by Chromium through Puppeteer. It provides the same familiar API with support for positioning elements in inches, styling, and multiple page layouts.

## Table of Contents

- [Installation](#installation)
- [Quick Start](#quick-start)
- [Page Sizes and Layouts](#page-sizes-and-layouts)
- [Positioning and Sizing](#positioning-and-sizing)
- [Text Styling](#text-styling)
- [Tables](#tables)
- [Flowing text (`addFlow`)](#flowing-text-addflow)
- [Multiple Slides](#multiple-slides)
- [Slide Masters](#slide-masters)
- [Custom Layouts](#custom-layouts)
- [API Reference](#api-reference)
- [Running PdfLapas on a server](#running-pdflapas-on-a-server)
- [Diffing two versions of a deck](#diffing-two-versions-of-a-deck)

## Installation

The packages are not on a registry. Unzip `pdflapas-<version>.zip` from the GitHub release into `vendor/pdflapas`,
copy the `dependencies` and `overrides` snippet from the zip's `INSTALL.md` into `package.json` and run `npm install`.
Keep every entry of `overrides`, and in `dependencies` only the packages you import. The README's
[Install](../README.md#install) section shows the snippet.

## Quick Start

```typescript
import { PAGE_SIZES, PuppeteerGen } from "@pdflapas/pptxgenjs";

// Create a new presentation
const pres = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape);

// Add a slide
const slide = pres.addSlide();

// Add text to the slide
slide.addText("Hello World!", {
    x: 1, // 1 inch from left
    y: 1, // 1 inch from top
    fontSize: 32,
    bold: true,
    color: "#0066CC",
});

// Generate PDF
await pres.writeFile({ fileName: "presentation.pdf" });
```

## Page Sizes and Layouts

PuppeteerGen supports multiple predefined page sizes in both landscape and portrait orientations:

### Available Page Sizes

```typescript
import { PAGE_SIZES } from "@pdflapas/pptxgenjs";

// Presentation formats
PAGE_SIZES.SCREEN_4X3.landscape; // 10" × 7.5"
PAGE_SIZES.SCREEN_4X3.portrait; // 7.5" × 10"
PAGE_SIZES.SCREEN_16X9.landscape; // 10" × 5.625" (default)
PAGE_SIZES.SCREEN_16X9.portrait; // 5.625" × 10"
PAGE_SIZES.SCREEN_16X10.landscape; // 10" × 6.25"
PAGE_SIZES.SCREEN_16X10.portrait; // 6.25" × 10"

// Document formats
PAGE_SIZES.LETTER.landscape; // 11" × 8.5"
PAGE_SIZES.LETTER.portrait; // 8.5" × 11"
PAGE_SIZES.LEGAL.landscape; // 14" × 8.5"
PAGE_SIZES.LEGAL.portrait; // 8.5" × 14"
PAGE_SIZES.A4.landscape; // 11.69" × 8.27"
PAGE_SIZES.A4.portrait; // 8.27" × 11.69"
PAGE_SIZES.A3.landscape; // 16.54" × 11.69"
PAGE_SIZES.A3.portrait; // 11.69" × 16.54"
PAGE_SIZES.TABLOID.landscape; // 17" × 11"
PAGE_SIZES.TABLOID.portrait; // 11" × 17"
```

### Usage Examples

```typescript
// Create 16:9 presentation (widescreen)
const pres1 = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape);

// Create A4 document
const pres2 = new PuppeteerGen(PAGE_SIZES.A4.portrait);

// Create Letter size document
const pres3 = new PuppeteerGen(PAGE_SIZES.LETTER.landscape);

// Use default (16:9 landscape)
const pres4 = new PuppeteerGen();
```

## Positioning and Sizing

All positioning and sizing in PuppeteerGen uses **inches** as the unit of measurement, consistent with PptxGenJS.

### Position Properties

- `x`: Horizontal position from left edge (in inches)
- `y`: Vertical position from top edge (in inches)
- `w`: Width (in inches)
- `h`: Height (in inches)

### Example

```typescript
const slide = pres.addSlide();

// Position text at specific coordinates
slide.addText("Top Left", {
    x: 0.5, // 0.5 inches from left
    y: 0.5, // 0.5 inches from top
    w: 3, // 3 inches wide
    h: 0.5, // 0.5 inches tall
});

// Center text horizontally (assuming 10" wide slide)
slide.addText("Centered", {
    x: 2.5, // (10 - 5) / 2 = 2.5
    y: 2,
    w: 5,
    h: 1,
    align: "center",
});
```

## Text Styling

PuppeteerGen supports rich text formatting options:

### Basic Styling

```typescript
slide.addText("Styled Text", {
    x: 1,
    y: 1,
    fontSize: 24, // Font size in points
    fontFace: "Arial", // Font family
    bold: true, // Bold text
    italic: true, // Italic text
    underline: true, // Underlined text
    color: "FF0000", // Text color: 6-digit hex RGB ("#" optional) or a scheme color such as "accent1"; anything else throws
    fill: { color: "#FFFF00" }, // Background color
});
```

### Text Alignment

```typescript
// Horizontal alignment
slide.addText("Left aligned", { x: 1, y: 1, w: 8, align: "left" });
slide.addText("Center aligned", { x: 1, y: 2, w: 8, align: "center" });
slide.addText("Right aligned", { x: 1, y: 3, w: 8, align: "right" });

// Vertical alignment
slide.addText("Top", { x: 1, y: 1, w: 2, h: 2, valign: "top" });
slide.addText("Middle", { x: 4, y: 1, w: 2, h: 2, valign: "middle" });
slide.addText("Bottom", { x: 7, y: 1, w: 2, h: 2, valign: "bottom" });
```

### Multi-part Text

```typescript
slide.addText(
    [
        { text: "Regular ", options: {} },
        { text: "Bold ", options: { bold: true } },
        { text: "Colored", options: { color: "#FF0000" } },
    ],
    {
        x: 1,
        y: 1,
    },
);
```

## Tables

Create tables with custom styling for cells:

### Basic Table

```typescript
slide.addTable(
    [
        ["Header 1", "Header 2", "Header 3"],
        ["Row 1 Col 1", "Row 1 Col 2", "Row 1 Col 3"],
        ["Row 2 Col 1", "Row 2 Col 2", "Row 2 Col 3"],
    ],
    {
        x: 1,
        y: 1,
        w: 8,
        h: 3,
    },
);
```

### Styled Table

```typescript
slide.addTable(
    [
        [
            { text: "Product", options: { bold: true, fill: "#4472C4", color: "#FFFFFF" } },
            { text: "Price", options: { bold: true, fill: "#4472C4", color: "#FFFFFF" } },
            { text: "Stock", options: { bold: true, fill: "#4472C4", color: "#FFFFFF" } },
        ],
        [{ text: "Widget A" }, { text: "$19.99", options: { align: "right" } }, { text: "150", options: { align: "center", color: "#00AA00" } }],
        [{ text: "Widget B" }, { text: "$29.99", options: { align: "right" } }, { text: "25", options: { align: "center", color: "#FF0000" } }],
        [
            { text: "Total", options: { bold: true, fill: "#D9E2F3" } },
            { text: "$49.98", options: { bold: true, align: "right", fill: "#D9E2F3" } },
            { text: "175", options: { bold: true, align: "center", fill: "#D9E2F3" } },
        ],
    ],
    {
        x: 1,
        y: 2,
        w: 8,
        h: 3,
    },
);
```

### Tables from HTML (`tableToSlides`)

`tableToSlides()` reads an HTML `<table>` (column widths, colors, fonts, padding and borders from its
computed styles) and adds as many slides as its rows need, as PptxGenJS does. Besides PptxGenJS's
element id, PdfLapas takes the `<table>` element or HTML markup holding one:

```typescript
// PptxGenJS form: the id of a table in the global `document` (the page; in Node, a jsdom you install).
pres.tableToSlides("orders", { autoPageRepeatHeader: true });
// The element itself, from any document with a window (the page, jsdom).
pres.tableToSlides(document.querySelector("table#orders") as HTMLTableElement);
// HTML markup: a string starting with `<`, parsed with `createDocument` (jsdom in the Node entry).
pres.tableToSlides(`<table><tr><td style="width:2in">Widget</td><td>$19.99</td></tr></table>`);
```

Table options such as `h`, `rowH`, `fontSize` or `margin` only decide how many rows fit on each slide, as in
PptxGenJS 4.0.1: each slide's table gets just its position and column widths, so its rows size to their content
and its cells keep the styles read from the HTML.

The markup form needs a document with a window to compute styles: the Node entry's jsdom has one, a
browser's default does not, so in a browser insert the table into the page and pass the element or its id.

Parsing markup is synchronous, and its time grows with the markup's size (about a millisecond per cell) and
faster than linearly with its element nesting. So markup over 1 MiB, or nesting elements more than 512 deep
(where Chromium's parser stops nesting), throws before it is parsed (`TABLE_HTML_LIMITS`). Raise either limit
per call: `pres.tableToSlides(html, { htmlLimits: { maxLength: 4 * 1024 * 1024, maxDepth: 1024 } })`. When
the markup holds user data, also cap the row count your service accepts.

**`pres.page` is removed** (#112). `tableToSlides(id)` looks the id up in the global `document` only, as
PptxGenJS does; a table put into `pres.page` before now goes in the global `document`, or pass the element or
its HTML.

## Flowing text (`addFlow`)

`addFlow()` is a PdfLapas extension: text longer than one box fills `columns` of its frame and, with
`continue`, new slides right after the flow's slide, as many as it needs. It takes `addText()`'s runs and
options, so a long text box becomes a flow by changing the call; each column of each slide is one text box
drawn with those options, its lines broken where the renderer breaks them ([`measureText`](#methods)), so it
needs a renderer that measures text (the default WASM renderer). It is asynchronous, as measuring is.

```typescript
const slide = pres.addSlide();
const { slides, overflow } = await pres.addFlow(
    slide,
    [
        { text: "Background", options: { bold: true, breakLine: true, keepWithNext: true } },
        { text: longText, options: { breakLine: true } },
        { text: "First point", options: { bullet: { type: "number" }, breakLine: true } },
        { text: "Second point", options: { bullet: { type: "number" } } },
    ],
    { x: 0.5, y: 1.5, w: 12.3, h: 5.5, columns: 2, gap: 0.3, fontFace: "Arial", fontSize: 11, orphans: 2, continue: { masterName: "MORE", y: 1, h: 6 } },
);
```

- `x`, `y`, `w` and `h` (required, inches or percentages as `addText()` reads them), `columns` (default 1, at
  most 16) and `gap` (inches, default 0) place the columns: each `(w - gap × (columns - 1)) / columns` wide.
- `continue` makes the text that does not fit go on: each new slide is added on `continue.masterName` (its
  objects, background and slide number, as `addSlide({ masterName })`), with its text in `continue`'s `x`, `y`,
  `w`, `h`, `columns` and `gap`, each the flow's own when unset. Without it the text stops at the frame. The new
  slides are inserted in reading order after the flow's slide, so the slides already after it move on and their
  slide numbers count the new ones. A second flow on the same slide goes on after the first flow's new slides.
- Paragraphs are `addText()`'s: a line feed or `breakLine` ends one. On a paragraph's first run,
  `keepWithNext` keeps it in the box where the next starts, `keepTogether` keeps its lines in one box,
  `breakBefore: "column" | "page"` starts it in a new column or on a new slide, and `orphans` and `widows`
  (default 1) are the fewest lines a split leaves in the first box and in the next. `keepTogether`, `orphans`
  and `widows` on the options apply to every paragraph.
- A paragraph split between boxes goes on in the next box from its next line, with a bullet that draws nothing
  where it had one, and a justified one draws the line before the split justified, as one tall box does;
  numbered paragraphs count on from box to box as in one box (each box's list starts at its first number).
- It returns the `slides` it drew on (`slide` first) and the runs that did not fit (`overflow`), which
  `warnings()` also reports. Options that would move the measured lines throw a `TypeError`: `fit`, `autoFit`
  and `shrinkText`, `vert`, `rotate` and a `valign` other than `top`. A column too short for one line, or
  columns and gap wider than `w`, throws a `RangeError`.

The core spec has the same layout as a `flow` object ([CORE.md, "Flowing text"](CORE.md#flowing-text)).

## Multiple Slides

Add multiple slides to create a complete presentation:

```typescript
const pres = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape);

// Title slide
const slide1 = pres.addSlide();
slide1.addText("My Presentation", {
    x: 1,
    y: 2,
    w: 8,
    fontSize: 48,
    bold: true,
    align: "center",
});

// Content slide
const slide2 = pres.addSlide();
slide2.addText("Content", {
    x: 1,
    y: 0.5,
    fontSize: 36,
    bold: true,
});
slide2.addText("• Point 1\n• Point 2\n• Point 3", {
    x: 1.5,
    y: 1.5,
    fontSize: 24,
});

// Generate PDF with all slides
await pres.writeFile({ fileName: "multi-slide.pdf" });
```

## Slide Masters

`defineSlideMaster()` defines what several slides share, as in PptxGenJS 4.0.1; `addSlide({ masterName })`
adds a slide on it:

```typescript
pres.defineSlideMaster({
    title: "REPORT",
    background: { color: "F4F7FB" },
    margin: [1, 0.5, 0.75, 0.5], // inches: where autoPage tables on its slides start and stop
    slideNumber: { x: 9, y: 5.1, fontFace: "Arial", fontSize: 10, color: "1F3A5F" },
    objects: [
        { rect: { x: 0, y: 0, w: "100%", h: 0.7, fill: { color: "1F3A5F" } } },
        { text: { text: "Quarterly report", options: { x: 0.4, y: 0.1, w: 6, h: 0.5, color: "FFFFFF", fontSize: 18 } } },
        { image: { path: "logo.png", x: 8.8, y: 0.1, w: 0.8, h: 0.5 } },
        { line: { x: 0.4, y: 5, w: 9.2, h: 0, line: { color: "7F8FA6", width: 1 } } },
    ],
});

const slide = pres.addSlide({ masterName: "REPORT" });

slide.addText("Drawn on top of the master's objects", { x: 0.5, y: 1.2, w: 9, h: 0.6 });
```

- The master's `objects` (`rect`, `line`, `text`, `image`, `chart`) are drawn in order under each
  slide's own objects. In `toHtml()` they are ordinary elements at the start of each slide.
- A slide shows the master's `background` (or the deprecated `bkgd`) until it sets its own
  `background`, which replaces the master's color and picture.
- Each slide starts with the master's `slideNumber`; setting `slide.slideNumber` replaces it.
- `margin` places autoPage tables on the master's slides (and `tableToSlides({ masterSlideName })`
  pages), whose continuation slides are added on the same master.
- A `placeholder` object draws nothing, as its prompt text is not shown on a slide.
  `addText(text, { placeholder: name })` fills it as PptxGenJS does: the placeholder's options (its
  `x`, `y`, `w`, `h` and text style) win over the text's own, and what neither sets comes from the
  master's text styles: a `title` placeholder is 44pt and centered in `theme.headFontFace`, any other
  type 32pt and left-aligned with 20% space before, of each paragraph's largest run, unless a
  `paraSpaceBefore` above 0 sets it; both are top-anchored and black.
  `addImage({ placeholder: name })` moves the picture to the placeholder's `x` and `y`. A name the
  master does not have draws the object from its own options and adds a `warnings()` line.
- An unknown `masterName` adds a slide without a master, as PptxGenJS does, and logs a warning.
- PptxGenJS's built-in `masterName: "DEFAULT"` is a blank master: its slides start with the `slideNumber`
  a slide set last, and autoPage tables on them keep 0.5in margins whatever their `slideMargin`.

## Custom Layouts

PptxGenJS's layout names work: `pres.layout = "LAYOUT_WIDE"` (13⅓" × 7.5"), `LAYOUT_4x3`,
`LAYOUT_16x10` or `LAYOUT_16x9` (the default). Define custom page dimensions:

```typescript
const pres = new PuppeteerGen();

// Register custom dimensions (12" wide × 6" tall), then select them: as in PptxGenJS, defineLayout() alone
// leaves the page on its current layout
pres.defineLayout({
    name: "Custom Wide",
    width: 12,
    height: 6,
});
pres.layout = "Custom Wide";

const slide = pres.addSlide();
slide.addText("Custom Layout", { x: 1, y: 2, fontSize: 36 });

await pres.writeFile({ fileName: "custom.pdf" });
```

Or set the page size directly:

```typescript
const pres = new PuppeteerGen();

pres.setPageSize({
    width: 8,
    height: 8,
    name: "Square",
});
```

## API Reference

### PuppeteerGen Class

#### Constructor

```typescript
new PuppeteerGen(pageSize?: PageSize, options?: PuppeteerGenOptions)
```

Creates a new PuppeteerGen instance with the specified page size (default: 16:9 landscape).
`options` injects the `renderer`, `resolveImage` and `createDocument`; see [BACKENDS.md](./BACKENDS.md). From
`@pdflapas/pptxgenjs`, `renderer` defaults to one WASM renderer shared by the process, and `renderer: "puppeteer"`
prints with Chromium (install `@pdflapas/puppeteer` and `puppeteer`).
`options.target` picks the rendering target, `"libreoffice"` (the default) or `"powerpoint"`.

**Image paths and URLs from untrusted input.** Like PptxGenJS, the default resolver reads any image path
the process can read and fetches any http(s) URL, following redirects. It stops a fetch after 30 s and
rejects an image (remote body or file) over 50 MiB (`IMAGE_SOURCE_LIMITS`), and `toHtml()` resolves at
most 8 sources at once. A service that renders decks built from user input should confine it with
`options.imageSources`:

```typescript
new PuppeteerGen(undefined, {
    imageSources: {
        baseDir: "/srv/tenants/acme/images", // relative paths resolve here; paths outside it (symlinks followed) throw
        allowRemote: false, // http(s) URLs throw; data URIs still work
        timeoutMs: 10_000,
        maxBytes: 10 * 1024 * 1024,
    },
});
```

| `imageSources` key | Default                   | Effect                                                                                |
| ------------------ | ------------------------- | ------------------------------------------------------------------------------------- |
| `baseDir`          | none (any readable path)  | relative paths resolve here; a path outside it, symlinks followed, throws             |
| `allowLocalPaths`  | `true`                    | `false` rejects file paths and `file:` URLs                                           |
| `allowRemote`      | `true`                    | `false` rejects http(s) URLs                                                          |
| `allowedHosts`     | none (any host)           | fetch only from these host names (exact, case-insensitive), checked on every redirect |
| `maxRedirects`     | 20 (the Fetch standard's) | redirects one image follows; `0` follows none                                         |
| `timeoutMs`        | 30 000                    | per fetch, headers and body                                                           |
| `maxBytes`         | 50 MiB                    | per image, remote body or file                                                        |
| `maxTotalBytes`    | 1 GiB                     | per deck, every path and URL image together                                           |

A file path must name an image (`.png`, `.jpg`, `.jpeg`, `.gif`, `.svg`, `.webp`), and so must the file
it resolves to when it is a symlink. Errors name the path or URL as the deck gave it, not where it
resolved.

`imageSources` configures the default resolver only, so it cannot be combined with `resolveImage`. The
default resolver checks host names, not addresses: `allowedHosts` keeps fetches to hosts you trust, but
without it a URL can name an internal host or a cloud metadata address. To fetch from arbitrary hosts
while blocking internal addresses, pass your own `resolveImage` that resolves and checks the address
before it connects.

`PuppeteerGenLibreOffice` and `PuppeteerGenPowerPoint` are `PuppeteerGen` subclasses with the target set,
taking the same arguments: use them to match LibreOffice or PowerPoint rendering. They can be extended
and wrapped like `PuppeteerGen`. See "Choosing a rendering target" in [MIGRATION.md](./MIGRATION.md).

**Fallback fonts for the PowerPoint target.** PowerPoint draws a character the run's font lacks in the
first of Arial, Cambria Math and Segoe UI Symbol that has it, then of East Asian fonts that depend on the run's
font: MS Gothic, Yu Gothic, Malgun Gothic, Microsoft JhengHei and Microsoft YaHei after Arial, Calibri, MS Gothic
and Yu Gothic (less the run's own font), Yu Gothic, PMingLiU, SimSun, Malgun Gothic and Microsoft YaHei after any other font. An East Asian character keeps the font of the
one before it while that font has it, and an emoji takes Segoe UI Emoji. The PowerPoint target writes that list
after each run's face in the HTML, and cuts a run where a character keeps or changes its font so the renderer
draws each stretch from the same font. These are Microsoft fonts that PdfLapas does not ship: install them
where you render (copy the `.ttf`/`.ttc` files from a licensed Windows or Office installation into a fontconfig
directory such as `~/.local/share/fonts` and run `fc-cache`) to get PowerPoint's glyphs and advances for arrows,
check marks, enclosed numbers, emoji or East Asian text in a Latin run. Where one is missing, both renderers
skip it and fall back as on the LibreOffice target, and the run is not cut for it. To see which of these
faces a machine has, see [Fonts for the PowerPoint target](#fonts-for-the-powerpoint-target). It draws U+2011 (non-breaking
hyphen) with the font's own hyphen, as PowerPoint does.

**Font metrics for the PowerPoint target.** PowerPoint places a single-spaced line's baseline from its
font's `head.unitsPerEm` and `OS/2` `usWinAscent` and `usWinDescent`, read from the installed font the
face name resolves to. The Node entry does the same by default: for each face a deck's text uses, it asks
fontconfig (`fc-match`) for the face's regular font, as Chromium does on Linux, and reads the three values
from that file. A face fontconfig answers with a different family for (a substitute) is not installed and
does not count. PdfLapas also knows the values for Arial, Calibri, Cambria, Courier New and Times New Roman
(`FONT_WIN_METRICS` in `defaults.ts`); text in a face that is neither installed nor listed keeps the
font-independent baseline and sits about 0.03 to 0.05em low against PowerPoint. A face's metrics come from,
in order:

1. `options.fontMetrics`, keyed by face name (case-insensitive);
2. `options.resolveFontMetrics(face)`, by default the installed font on Node;
3. `FONT_WIN_METRICS`;
4. the font-independent baseline, 1em below the line top.

Pass the metrics of faces that are not installed where you render, or to override what is installed, with
`options.fontMetrics`:

```typescript
import { readFileSync } from "node:fs";
import { PuppeteerGenPowerPoint, readFontWinMetrics } from "@pdflapas/pptxgenjs";

const pres = new PuppeteerGenPowerPoint(undefined, {
    fontMetrics: {
        "My Brand Sans": { unitsPerEm: 1000, winAscent: 950, winDescent: 250 },
        // or read them from the font file (TrueType, OpenType or a .ttc's face, the first by default; not WOFF):
        "My Brand Serif": readFontWinMetrics(readFileSync("fonts/MyBrandSerif-Regular.ttf")),
    },
});
```

An entry may also carry `pairKerning: boolean`: whether PowerPoint pair-kerns the face. PowerPoint
kerns a font with a `kern` table from that table alone, so only when it is Microsoft-format (version 0)
with a horizontal format 0 subtable; a face whose only pair kerning is an Apple-format `kern` table plus
GPOS is drawn unkerned at every size, and so is a TrueType font with no `kern` table: PowerPoint kerns
from GPOS only a CFF-flavoured face without a `kern` table. PowerPoint
kerns text from 12pt only in a face it kerns, and the PowerPoint target draws a face with
`pairKerning: false` unkerned at every size. Left out, the face is kerned from 12pt only when its glyph
advances are read (`resolveGlyphAdvances`) with `kern` pairs, and unkerned when they are not read, since
most recent faces kern from GPOS alone. `readFontWinMetrics` (and so the default resolver) reads it from
the font: true only for a version 0 `kern` table as above, or a CFF face with GPOS and no `kern` table. `FONT_WIN_METRICS` sets it for Arial, Calibri,
Times New Roman, Cambria (true) and Courier New (false). A face whose glyph advances are read with no
`kern` pairs is drawn unkerned too.

An entry may also carry `underline: { position, thickness }`: the underline band the PowerPoint target draws
for the face, in place of the one in its `post` table. The PowerPoint target draws an underline from the
face's `post` table (`underlinePosition`, `underlineThickness`), which is what PowerPoint draws for Arial,
Calibri and Times New Roman, but for some faces PowerPoint draws another band by a rule that is not known yet
(#391). Both numbers are in the entry's font units (`unitsPerEm`):

- `position` is the band's **top**, measured from the baseline, with the `post` table's sign: negative is
  below the baseline. It is the top of the band, not its centre, as the PowerPoint target reads
  `post.underlinePosition`, so the face's own `post` values give the same underline as leaving the field out
  (the same band in the WASM and PDFKit renderers; Chromium may round the explicit band to a different pixel).
- `thickness` is the band's height, greater than 0.

```typescript
const pres = new PuppeteerGenPowerPoint(undefined, {
    fontMetrics: {
        // Measured in PowerPoint's PDF export of a deck using the face: at 10pt, the band's top is 0.45pt below
        // the baseline and it is 0.72pt tall, so -45 and 72 of 1000 units.
        "My Brand Sans": { unitsPerEm: 1000, winAscent: 950, winDescent: 250, underline: { position: -45, thickness: 72 } },
    },
});
```

Take the numbers from PowerPoint, not from the font: underline a run in a deck using the face, export it to
PDF from PowerPoint, and measure the band's top below the baseline and its height at a known size; then
`position = -top / size * unitsPerEm` and `thickness = height / size * unitsPerEm`. The band applies to the
face in every weight and style, and PowerPoint's double, wavy and heavy underlines are drawn around it as
around the `post` band. `toHtml()` states it as `text-decoration-thickness` and `text-underline-offset` in em
on the run, as it states every band it knows (docs/HTML_PROFILE.md). `readFontWinMetrics` (and so the default resolver) never sets it.

The constructor checks each entry: `unitsPerEm` a positive integer, `winAscent` and `winDescent`
non-negative integers with a positive sum, `pairKerning` a boolean if present, `underline` if present an
object with a finite `position` and a positive finite `thickness` and nothing else, and no other field. An
invalid entry throws a `TypeError` naming the face and field. `readFontWinMetrics(bytes, faceIndex = 0)` is browser-safe (it takes bytes,
not a path) and throws `FontFileError` on bytes that are not a readable TrueType or OpenType font. The
LibreOffice target's line box ignores `fontMetrics` and `resolveFontMetrics`, as LibreOffice's line box does not
depend on the font; it reads a face's `winDescent` and `unitsPerEm` (an entry's, the resolver's or
`FONT_WIN_METRICS`') only for the underline and strike, which LibreOffice sizes and places from the face's descent,
and never an entry's `underline`.

`resolveFontMetrics` takes a face name and returns `{ kind: "metrics", metrics }`, or `{ kind: "unknown" }` to
fall through to `FONT_WIN_METRICS`, or `{ kind: "unreadable", face, path, reason }` for a font file it found
but could not read: the face falls through as an unknown one and `pres.warnings()` lists a line naming the
face, file and reason. It is called at most once per face per presentation, only for the PowerPoint target and
only for faces `fontMetrics` does not list; a result that is not one of those three, or carries invalid metrics,
throws a `TypeError` naming the face. Pass your own to look fonts up elsewhere, or `null` to turn the lookup off:

```typescript
import { readFileSync } from "node:fs";
import { PuppeteerGenPowerPoint, readFontWinMetrics } from "@pdflapas/pptxgenjs";

const brand = readFontWinMetrics(readFileSync("fonts/MyBrandSans-Regular.ttf"));
const pres = new PuppeteerGenPowerPoint(undefined, {
    resolveFontMetrics: face => (face === "My Brand Sans" ? { kind: "metrics", metrics: brand } : { kind: "unknown" }),
});
```

```typescript
// The same HTML on every machine: no installed font is read.
const pres = new PuppeteerGenPowerPoint(undefined, { resolveFontMetrics: null });
```

The default resolver lists the installed families once per process (`fc-list`), so a face that is not
installed costs a lookup in that list and is not cached; it runs `fc-match` only for an installed face and
caches that face's result for the life of the process (a font installed later is seen by a new process). The
lookups are synchronous; on a server, the first deck after start pays for the list. It needs fontconfig's
`fc-list` and `fc-match` on the `PATH`: Linux has them; on macOS and Windows
without fontconfig every face falls through to `FONT_WIN_METRICS`. A font file it cannot read (truncated,
WOFF) is `unreadable`: the face falls through the same way, and `pres.warnings()` names the face and file,
once per presentation (the file is parsed once per process):

```typescript
const { html } = await pres.toHtml();

for (const warning of pres.warnings()) {
    console.warn(warning); // cannot read the metrics of "My Brand Sans" (…); …
}
```

The `@pdflapas/pptxgenjs/html` entry has no default resolver.

**Glyph advances for the PowerPoint target.** PowerPoint lays text out with each glyph's advance rounded to
0.125pt, so a long line can be up to about 0.5% wider or narrower than the font's natural advances and
break elsewhere. The PowerPoint target adds that rounding to each run's `letter-spacing`, from the advance
widths of the font the run's face, weight and style resolve to. `options.resolveGlyphAdvances(face, bold,
italic)` finds them: by default on Node the installed font fontconfig matches (when its family is the face),
read with `readGlyphAdvances(bytes, faceIndex = 0, variation = {})`, which is browser-safe and throws `FontFileError` on a
font it cannot read. A face that names a variable font's named instance as Windows lists it ("Segoe UI Variable
Display", "Segoe UI Variable Text Semibold") resolves to the variable font, its advances read at the instance's
location (`variation`, which `readVariableInstances(bytes, faceIndex = 0)` lists by family and weight; its Bold for a
bold run). It is called at most once per face, weight and style per presentation, never for the
LibreOffice target. It returns `{ kind: "advances", advances }`, `{ kind: "unknown" }` or `{ kind: "unreadable",
face, path, reason }` (natural advances, and a `warnings()` line, as for `resolveFontMetrics`); anything else, or
advances that are not `{ unitsPerEm, advances: Map<codePoint, fontUnits> }` with an optional
`kerning: Map<leftCodePoint, Map<rightCodePoint, fontUnits>>` (the `kern` table's pairs, which kerned runs add), throws a
`TypeError` naming the face. A face it returns `{ kind: "unknown" }` for, every face with `resolveGlyphAdvances: null`,
and every face in the `@pdflapas/pptxgenjs/html` entry without a resolver keep their natural advances:

```typescript
import { readFileSync } from "node:fs";
import { PuppeteerGenPowerPoint, readGlyphAdvances } from "@pdflapas/pptxgenjs";

const brand = readGlyphAdvances(readFileSync("fonts/MyBrandSans-Regular.ttf"));
const pres = new PuppeteerGenPowerPoint(undefined, {
    // Only the regular face here: bold and italic runs keep their natural advances.
    resolveGlyphAdvances: (face, bold, italic) => (face === "My Brand Sans" && !bold && !italic ? { kind: "advances", advances: brand } : { kind: "unknown" }),
});
```

Like `resolveFontMetrics`, the default makes the PowerPoint target's HTML depend on the installed fonts;
pass `resolveGlyphAdvances: null` too when it must be identical across machines.

**Glyphs inside a word at device widths.** `glyphPositions: "device"` (PowerPoint target only, and its default)
places each glyph inside a word where PowerPoint draws it at 600 dpi, from the font's `hdmx` widths when it has
them: a word is cut into pieces of one `letter-spacing` each, written as one word span with `data-pieces`
(docs/HTML_PROFILE.md). Words still start and end where `"layout"` puts them, so lines break the same. It matches
PowerPoint's PDF export better, at the cost of larger output on text-heavy decks: on the repository's synthetic
text and table decks, the Chromium PDF grows by 8% and 2%, the WASM PDF by 2.5% and 0.7%, the HTML by 9.5% and
5.5%, and a text-heavy deck can grow more (about 25% for the Chromium PDF). `glyphPositions: "layout"` keeps the
smaller output, with each glyph inside a word on the layout's advances. The other targets (`PuppeteerGen`,
`PuppeteerGenLibreOffice`) default to `"layout"`; any other value, or `"device"` on a target without the rule,
throws a `TypeError`.

**Embedding the fonts in the HTML.** `embedFonts: "subset"` writes, for each face, weight and style the deck's
text is drawn in, an `@font-face` rule whose `src` is a `data:` URI of the font subset to the characters drawn in it
(the glyphs those characters, their GSUB substitutions, composites and variation sequences reach, renumbered from 0,
with their advances, kerning and GSUB/GPOS), so the HTML renders in the deck's own faces on a machine
without them: Chromium, the WASM, native and PDFKit renderers draw an embedded face ahead of their own fonts of that
family ([HTML profile, "Embedded fonts"](HTML_PROFILE.md#embedded-fonts)). `options.resolveFontFile(face, bold, italic)`
finds the font files: by default on Node the one fontconfig matches, as for the advances. It returns `{ kind: "font",
bytes, index }`, `{ kind: "unknown" }` (left to the renderer's fonts) or `{ kind: "unreadable", face, path, reason }`
(a `warnings()` line). A face whose OS/2 `fsType` forbids embedding (bit 1, restricted licence, or bit 9, bitmap
only) is left out with a `warnings()` line naming the face and the bit; one that forbids subsetting (bit 8) is
embedded whole. The same deck and fonts give the same bytes. Fonts are written as WOFF2 (the tables in one Brotli stream), and a
fallback face carries only the characters the faces before it lack. Chart text is embedded too, in the faces its SVG
names. A synthetic deck of about 1,650 distinct ideographs in Noto Sans CJK JP is 0.99 MB of HTML with the option
(0.73 MB gzipped); one slide of 17 is 20 KB. A face with a table the subset cannot renumber (a variable font's `gvar`,
for one) keeps its glyph ids instead, the glyphs left out emptied and their advances zeroed.
The `@pdflapas/pptxgenjs/html` entry has no default resolver, so the
option needs one there:

```typescript
import { readFileSync } from "node:fs";
import { PuppeteerGen } from "@pdflapas/pptxgenjs/html";

const brand = new Uint8Array(readFileSync("fonts/MyBrandSans-Regular.ttf"));
const pres = new PuppeteerGen(undefined, {
    embedFonts: "subset",
    resolveFontFile: face => (face === "My Brand Sans" ? { kind: "font", bytes: brand, index: 0 } : { kind: "unknown" }),
});
```

**Determinism.** With the default resolver, the PowerPoint target's `toHtml()` and `getModel()` depend on
the fonts installed where they run, as the PDF already does: the same deck gives the same bytes on machines
with the same fonts. Pass `resolveFontMetrics: null` (with `fontMetrics` for the faces you need) when the
HTML must be identical across machines, for example in snapshot tests. The LibreOffice target does not
read installed fonts.

**PDF document properties.** `pres.title`, `pres.author`, `pres.subject`, `pres.company` and
`pres.revision` work as in PptxGenJS and reach the PDF's Info dictionary. The PDF properties PptxGenJS has
no field for are a PdfLapas option, `options.pdfMetadata`, so the PptxGenJS-compatible surface stays as
upstream:

```typescript
const pres = new PuppeteerGen(undefined, {
    pdfMetadata: {
        creator: "Acme Reports", // PDF /Creator, default "PdfLapas"
        producer: "Acme Reports 4.2", // PDF /Producer, default "PdfLapas"
        keywords: "q3, sales", // PDF /Keywords, written as given
        creationDate: new Date("2026-11-19T12:00:00Z"), // PDF /CreationDate
        modificationDate: new Date(), // PDF /ModDate
    },
});
```

Both backends write the same values. Dates are written in UTC to the second (`D:20261119120000Z`), so the
output does not depend on the machine's time zone; with only one of the two dates, it is used for both, as a
document saved once was created and last modified then. Without dates the PDF has none, so the same deck
gives the same bytes; with them, the same deck and options still do. An empty string leaves a property at
its default. The constructor throws a `TypeError` for a value of the wrong type or an unknown key, and a
`RangeError` for an `Invalid Date` or a year outside 0 to 9999. The values travel through `getModel()`
(dates as ISO strings) and `toHtml()` as meta tags ([HTML profile](./HTML_PROFILE.md#document-properties)).
WASM also writes them to the XMP packet; Puppeteer writes no XMP.

#### Methods

- `addSlide(props?: AddSlideProps): PptxSlide`
    - Adds a new slide to the presentation

- `defineLayout(layout: PresLayout): void`
    - Registers a custom page layout with width and height under its name; `pres.layout = name` applies it

- `addFlow(slide: PuppeteerSlide, text: string | FlowTextProps[], options: FlowProps): Promise<{ slides, overflow }>`
    - Flows `addText()`'s runs through columns of a frame and onto new slides; see
      [Flowing text](#flowing-text-addflow)

- `defineSlideMaster(props: SlideMasterProps): void`
    - Defines a slide master that `addSlide({ masterName })` adds slides on; see [Slide Masters](#slide-masters)

- `measureText(text: TextInput, options?: TextPropsOptions): Promise<TextMeasurement>`
    - Lays out the text box `addText(text, options)` would add, as the renderer draws it, and returns its `height` and
      `lines` (text, `x`, `width`, `baseline`, `top`, `bottom`, in inches from the box's top-left corner) and
      `warnings`, without adding it; vertical text in the box turned so its lines run left to right, stacked text
      throws. Needs the WASM renderer (the default); throws for PDFKit and Chromium, whose layouts differ. See
      [CORE.md, "Measuring text"](CORE.md#measuring-text)

- `setPageSize(pageSize: PageSize): void`
    - Changes the page size of the presentation

- `tableToSlides(source: string | HTMLTableElement, props?: TableToSlidesProps): void`
    - Adds slides holding an HTML table: its id, the element or HTML markup; see
      [Tables from HTML](#tables-from-html-tabletoslides)

- `writeFile(props: WriteFileProps): Promise<string>`
    - Writes the PDF to disk (Node) or downloads it (browser) and returns the file name. A trailing
      `.pptx` becomes `.pdf`, a `.pdf` name is kept and any other name gets `.pdf` appended. `fileName`
      is required: without it `writeFile()` throws a `TypeError` (PptxGenJS would use `Presentation.pptx`)

### Rendering a model (`modelToPdf`, `modelToHtml`)

A model from `getModel()`, `parseModel()` or `@pdflapas/diff` (`blacklineModel`, `blacklineSideBySide`) renders as a
deck does, with no `PuppeteerGen` around it:

```typescript
import { modelToHtml, modelToPdf } from "@pdflapas/pptxgenjs";

const pdf = await modelToPdf(model); // the PDF toPdf() gives for the deck the model came from
const { html } = await modelToHtml(model); // the document toHtml() gives, byte for byte
```

- `modelToPdf(model: unknown, options?: ModelToPdfOptions): Promise<Uint8Array>`
- `modelToHtml(model: unknown, options?: ModelToHtmlOptions): Promise<HtmlPresentationDocument>`

The options are the constructor's that apply to a built model, with the same defaults: `renderer` (`modelToPdf`
only: the shared WASM renderer from `@pdflapas/pptxgenjs`, where `"puppeteer"` picks Chromium, required from
`@pdflapas/pptxgenjs/html`; pass a `WasmRenderer` or a `PdfkitRenderer` as to the constructor), `resolveImage` or `imageSources`, `createDocument`,
`embedFonts` and `resolveFontFile` (a face left out is a `console.warn` line, as there is no `warnings()`), and `components`, the
definitions of the model's `component` objects (`{ get(type, version) }`, such as `sideBySideComponents()`). The
document properties are the model's `metadata`, which `getModel()` fills from the presentation's `title`, `author`
and the other fields and from `pdfMetadata`.

The model is checked first, as untrusted input: an invalid one throws `InvalidModelError` naming each wrong value's
path, before any image is read or the renderer called. It is not modified. From `@pdflapas/pptxgenjs`, image paths
in the model resolve as `addImage({ path })` does, relative to the working directory: for a model from another
producer, pass `imageSources: { baseDir }` to confine them or `{ allowLocalPaths: false }` to refuse them. The
`@pdflapas/pptxgenjs/html` versions are browser-safe and resolve only data URIs and http(s) URLs.

### Documents as data (`@pdflapas/pptxgenjs/core`, experimental)

`toModel`, `toHtml` and `toPdf` from `@pdflapas/pptxgenjs/core` take a whole document as plain JSON-serializable data
(text boxes, preset shapes, images, tables, components and SVG objects for now) and return `{ value, warnings }`, with PptxGenJS's units, explicit paragraphs
and one `CoreValidationError` listing every problem. `measureText(content, { width, style })` returns the lines a
text box of that content breaks into and their positions, as the WASM renderer draws them. See [CORE.md](CORE.md).

### PuppeteerSlide Class

#### Methods

- `addText(text: string | TextProps[], options?: TextPropsOptions): Slide`
    - Adds text to the slide with optional styling

- `addTable(rows: TableRow[], options?: TableProps): Slide`
    - Adds a table to the slide

- `addImage(options: ImageProps): Slide`
    - Adds an image to the slide

- `addShape(shapeName: SHAPE_NAME, options?: ShapeProps): Slide`
    - Adds a shape to the slide

#### Properties

- `background: BackgroundProps`
    - `{ color }`, or a picture `{ path }` / `{ data }` stretched over the whole slide under every object
- `hidden: boolean`
    - `true` leaves the slide out of the PDF; the other slides keep their numbers
- `slideNumber: SlideNumberProps`
    - Prints the slide's number (hidden slides counted) in a text box at `{ x, y, w?, h? }`. As in
      PptxGenJS, size, color, font, `valign` and `margin` (points) left unset come from the
      `slideNumber` set last on any slide; see [DEFAULTS.md](./DEFAULTS.md#slide-numbers)

### Common Options

#### TextPropsOptions

- `x`: number - X position in inches
- `y`: number - Y position in inches
- `w`: number - Width in inches
- `h`: number - Height in inches
- `fontSize`: number - Font size in points
- `fontFace`: string - Font family name
- `bold`: boolean - Bold text
- `italic`: boolean - Italic text
- `underline`: `{ style?, color? }` - Underlined text; `style` is an OOXML underline type (`"sng"`,
  `"dbl"`, `"heavy"`, `"dash"`, ...). The deprecated string form (`underline: "heavy"`) and `true`
  (`"sng"`) work as in PptxGenJS; in a table cell PptxGenJS writes nothing for `true`, so it draws none.
  All 17 OOXML types are drawn, with the rendering target's geometry: `words` is one unbroken line under the
  words and the spaces on the PowerPoint target, as PowerPoint draws it, and nothing on the LibreOffice target, as
  LibreOffice 26.2 does. A style that is not an OOXML type throws a `TypeError` naming it (PptxGenJS 4.0.1's types list
  `"dotDashHeave"`, a misspelling PowerPoint rejects; use `"dotDashHeavy"`).
- `color`: string - Text color
- `fill`: { color: string } - Background color
- `align`: "left" | "center" | "right" | "justify" - Horizontal alignment
- `valign`: "top" | "middle" | "bottom" - Vertical alignment

#### TableProps

- `x`: number - X position in inches
- `y`: number - Y position in inches
- `w`: number - Width in inches
- `h`: number - Height in inches

#### TableCellProps

- `text`: string - Cell text content
- `options`: object - Cell styling options
    - `bold`: boolean
    - `color`: string
    - `fill`: string
    - `fontSize`: number
    - `align`: "left" | "center" | "right"

## CSS and Print Layout

PuppeteerGen automatically generates CSS that:

- Sets the correct page dimensions using `@page` CSS
- Positions elements absolutely using the slide-container class
- Handles page breaks between slides
- Ensures proper print output

The CSS is automatically injected into the document and handles:

- Slide containers with proper dimensions
- Absolute positioning of elements
- Text styling and alignment
- Table formatting
- Print media queries for PDF generation

## Examples

See the `examples/comprehensive-example.ts` file for complete working examples of all features.

Run the examples:

```bash
node examples/comprehensive-example.ts
```

This will generate several PDF files demonstrating different features:

- `example-16x9-landscape.pdf` - 16:9 presentation format
- `example-a4-portrait.pdf` - A4 document format
- `example-letter-landscape.pdf` - Letter document format
- `example-positioning.pdf` - Positioning examples
- `example-text-styling.pdf` - Text styling examples
- `example-tables.pdf` - Table formatting examples
- `example-multiple-slides.pdf` - Multi-slide presentation
- `example-custom-layout.pdf` - Custom page dimensions

## Running PdfLapas on a server

PdfLapas keeps PptxGenJS's defaults, which suit a script that renders its own decks. When the deck's text,
image sources, options or component props come from users, set these at the service's boundary:

- **Image sources.** Confine the default resolver with `imageSources` (above): `baseDir` or
  `allowLocalPaths: false` for files, `allowRemote: false` or `allowedHosts` for URLs, and lower
  `maxBytes` and `timeoutMs` to what your decks need. Or pass a `resolveImage` that only looks images up
  in your own storage.
- **Renderer.** The Puppeteer renderer prints offline with scripts off; run Chromium with its sandbox
  where you can (see the Puppeteer backend section of [BACKENDS.md](./BACKENDS.md)).
- **Components.** Component renderers are trusted code: escape user data in their markup
  ([COMPONENTS.md](./COMPONENTS.md)).
- **Input size.** PdfLapas, like PptxGenJS, has no global limit on slides, objects or text length, and
  rendering time grows with them. Cap the deck size your service accepts before you build the deck.
- **Errors.** Error messages name the input that failed (a path, a URL, an object name). Log them, and
  return a generic message to users who should not see your inputs.

### Load testing

`npm run bench:load` (in a checkout) keeps N renders in flight for a fixed time, each building a deck and calling
`toPdf()`, as a service does. The decks rotate through text, tables with automatic pagination, images, emoji and East
Asian text, and preset shapes, plus one request in six whose PNG is cut after its header, which must fail inside the
renderer without stalling the others. Puppeteer uses the Node entry's `"puppeteer"` renderer (one shared Chromium);
WASM and PDFKit use one long-lived renderer for every request. Every sample interval it prints per-render
latency (p50, p95, p99), throughput, the process's RSS and heap, and the number and total RSS of its child processes
(Chromium, read from `/proc`, so Linux only); after each level it waits for the idle browser to close and prints the
same after a full collection.

| Variable                    | Default          | Meaning                                                                                                                                                                                                                                 |
| --------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BENCH_LOAD_ENGINES`        | `puppeteer,wasm` | renderers to load, from `puppeteer`, `wasm`, `wasm-pool`, `wasm-pool-html` (the pool with `buildHtmlInWorkers`), `pdfkit`, `pdfkit-pool`, and the `native` prototype and its threaded `native-pool` (Bun, `npm run build:native` first) |
| `BENCH_LOAD_CONCURRENCY`    | `1,4,16`         | concurrent requests, one level after another                                                                                                                                                                                            |
| `BENCH_LOAD_SECONDS`        | `60`             | seconds per level                                                                                                                                                                                                                       |
| `BENCH_LOAD_SAMPLE_SECONDS` | `10`             | seconds between samples                                                                                                                                                                                                                 |

```bash
BENCH_LOAD_ENGINES=puppeteer BENCH_LOAD_CONCURRENCY=16 BENCH_LOAD_SECONDS=600 BENCH_LOAD_SAMPLE_SECONDS=60 npm run bench:load
```

It is not part of CI: run it on the machine, fonts and decks your service uses.

Measured on one machine (Linux x64, 32 cores, Bun 1.4.4), 120 s per level, the mixed decks above:

| Renderer  | Concurrency | Renders/s | p50     | p95     | Memory under load                            |
| --------- | ----------- | --------- | ------- | ------- | -------------------------------------------- |
| Puppeteer | 1           | 9.4       | 97 ms   | 153 ms  | process 200-260 MB, Chromium 7 procs 0.5 GB  |
| Puppeteer | 4           | 27.7      | 124 ms  | 201 ms  | process 250-280 MB, Chromium 10 procs 0.8 GB |
| Puppeteer | 16          | 40.4      | 353 ms  | 432 ms  | process 300-370 MB, Chromium 20 procs 2 GB   |
| Puppeteer | 64          | 41.7      | 1358 ms | 1566 ms |                                              |
| WASM      | 1           | 47.6      | 15 ms   | 25 ms   | process 0.7-1.5 GB (system fonts loaded)     |
| WASM      | 16          | 47.2      | 20 ms   | 1690 ms |                                              |
| PDFKit    | 1           | 18.9      | 44 ms   | 69 ms   | process about 0.7 GB                         |

What that means for a service:

- **Puppeteer** scales with cores until about 16 renders in flight on 32 cores; past that requests only queue.
  Cap concurrency near half the core count and budget about 120 MB of Chromium per render in flight. The shared
  browser closes one second after the last render and relaunches on the next; after every level the process was
  back at 170-185 MB with no Chromium left, and 10 minutes at 16 (22,272 renders) showed no growth.
- **WASM and PDFKit** render on the calling thread, so concurrency adds latency, not throughput, and a render
  blocks the event loop for its duration (#578). Use the worker pools below when one core is not enough.
  Memory does not grow with renders: 10 minutes at 16 (27,851 WASM renders) ended at the same 475 MB RSS as two
  minutes.
- A failing render (the broken image) fails alone: no other request failed or slowed in any run.

### Rendering in worker threads (WASM)

`createWasmRendererPool()` (Node and Bun) starts worker threads, each with its own WASM renderer and the fonts
loaded once, and implements `PresentationRenderer` like `createWasmRenderer()`, so it goes in the same `renderer`
option. `render()` posts the HTML document to the first free worker (one document in flight per worker, the rest
wait in one FIFO queue) and resolves with the PDF bytes the worker transfers back. Use it on a server that renders
with WASM under concurrent requests: renders run on several cores and no longer block the event loop. `toPdf()`
builds the HTML on the calling thread and posts it. With `buildHtmlInWorkers: true` it goes one step further: it
posts the deck's model and its resolved images, and the worker builds the HTML (the same document `toHtml()`
returns, the same PDF bytes) before rendering it. A deck with components still builds its HTML on the calling
thread, since component definitions cannot cross into a worker.

```typescript
import PuppeteerGen from "@pdflapas/pptxgenjs";
import { createWasmRendererPool, loadSystemFonts } from "@pdflapas/wasm";

// Once, at startup: the workers load their fonts before this resolves.
const renderer = await createWasmRendererPool({ fonts: await loadSystemFonts(), workers: 4 });

// Per request.
const pres = new PuppeteerGen(undefined, { renderer });
pres.addSlide().addText("Hello", { x: 1, y: 1, w: 4, h: 1 });
const pdf = await pres.toPdf();

// At shutdown (optional: an idle pool does not keep the process alive).
await renderer.close();
```

- **Options.** The same as `createWasmRenderer()` (`fonts`, `onUnsupported`, `onMissingFont`) plus `workers`,
  which defaults to one per core but one, at most 8, `buildHtmlInWorkers` (default `false`, see Limits) and
  `renderTimeoutMs`, the longest one render may take, in ms (default: no limit). A render rejects with the error `WasmRenderer.render()` throws
  for the same document; `onMissingFont` runs on the calling thread, so a function works. `warnings()` and
  `missingFonts()` describe the last render to finish, which with several in flight may not be yours.
- **Memory.** Each worker keeps its own copy of the fonts in WASM memory; the font bytes passed in are shared once.
  With `loadSystemFonts()`'s default set (287 MB of font files on the machine below), 8 workers took the process to
  3.2 GB RSS, about 330 MB per worker; load only the faces your decks use to lower it.
- **Failures.** A worker that dies is replaced; the render it was running rejects and says so, and the others carry
  on. With `renderTimeoutMs`, a render that takes longer ends its worker the same way: it rejects naming the limit,
  and the pool starts another worker. `close()` terminates the workers and rejects what is still queued or in flight.
- **Limits.** Building the deck (the PptxGenJS calls and normalization), resolving its images and building its HTML
  run on the calling thread: about 5.8 ms of CPU per request in the mix below (`bench:load` prints it as "main
  thread ... ms CPU per request"), which caps one process near 140 renders/s; past that, run more processes. The
  default keeps memory low: the workers never load the HTML builder. `buildHtmlInWorkers: true` moves the HTML into
  the workers (#614): building it costs about 2.2 ms per request, copying the model to the worker about 1 ms (#634),
  so the calling thread saves about 1 ms per request (4.8-5.0 ms) and one process reached 160-170 renders/s at 16 in
  flight, for 250-400 MB more RSS (each worker loads the HTML builder, charts included, 30-50 MB). Turn it on when the
  calling thread is the bottleneck and memory is not; keep the default when RSS matters more, or scale with more
  processes instead.

Measured with `BENCH_LOAD_ENGINES=wasm,wasm-pool BENCH_LOAD_CONCURRENCY=1,4,16,64 BENCH_LOAD_SECONDS=30 npm run bench:load`
(Linux x64, 32 cores, Bun 1.4.4, 8 workers, the mixed decks above; the single renderer measured slower here than in
the table above, so the two are side by side from the same run):

| Renderer         | Concurrency | Renders/s | p50    | p95     | p99     |
| ---------------- | ----------- | --------- | ------ | ------- | ------- |
| WASM, one thread | 1           | 43.1      | 16 ms  | 25 ms   | 29 ms   |
| WASM, one thread | 4           | 43.2      | 22 ms  | 377 ms  | 465 ms  |
| WASM, one thread | 16          | 44.0      | 23 ms  | 2005 ms | 2542 ms |
| WASM, one thread | 64          | 45.5      | 23 ms  | 7028 ms | 7535 ms |
| WASM pool        | 1           | 43.3      | 16 ms  | 27 ms   | 29 ms   |
| WASM pool        | 4           | 130.8     | 26 ms  | 34 ms   | 43 ms   |
| WASM pool        | 16          | 143.6     | 68 ms  | 283 ms  | 313 ms  |
| WASM pool        | 64          | 148.6     | 336 ms | 551 ms  | 628 ms  |

### Rendering in worker threads (PDFKit)

`createPdfkitRendererPool()` (Node and Bun) is the same pool for the PDFKit backend: worker threads, each with its
own `PdfkitRenderer` and the fonts parsed once, behind the same `PresentationRenderer` interface, so it goes in the
`renderer` option. `toPdf()` builds the HTML on the calling thread and posts it; the workers never load the HTML
builder. A render gives the same PDF bytes as `createPdfkitRenderer()` with the same options.

```typescript
import PuppeteerGen from "@pdflapas/pptxgenjs";
import { createPdfkitRendererPool, loadSystemFonts } from "@pdflapas/pdfkit";

const renderer = await createPdfkitRendererPool({ fonts: await loadSystemFonts(), workers: 4 });
const pres = new PuppeteerGen(undefined, { renderer });
pres.addSlide().addText("Hello", { x: 1, y: 1, w: 4, h: 1 });
const pdf = await pres.toPdf();
await renderer.close();
```

- **Options.** The same as `createPdfkitRenderer()` (`fonts`, `onUnsupported`, `onMissingFont`, `imageLimits`) plus
  `workers`, which defaults to one per core but one, at most 8, `workerHeapMb` (below) and `renderTimeoutMs`. Errors, `onMissingFont`, `warnings()`,
  `missingFonts()`, failures and `close()` behave as in the WASM pool above.
- **Memory.** Each worker parses the fonts into its own fontkit faces; the font bytes passed in are shared once.
  With `loadSystemFonts()`'s default set, 8 workers took the process from 0.4 GB (one renderer) to 3.3-4.5 GB RSS
  under load; load only the faces your decks use to lower it.
- **Font files are trusted input.** fontkit, which PDFKit lays text out with, can exhaust memory on a damaged
  OpenType layout table (`GSUB`, `GPOS`, `GDEF`) instead of failing. Pass fonts you control. Under Node each pool
  worker has a heap limit, `workerHeapMb` (default 2048), so such a render rejects with an error naming the limit and
  the pool replaces the worker; Bun does not apply worker resource limits, so there the process runs out of memory.

Measured with `BENCH_LOAD_ENGINES=pdfkit,pdfkit-pool,wasm-pool BENCH_LOAD_CONCURRENCY=1,16 BENCH_LOAD_SECONDS=30 npm run bench:load`
(Linux x64, 32 cores, Bun 1.4.4, 8 workers, the mixed decks above):

| Renderer           | Concurrency | Renders/s | p50    | p95     | Main thread CPU per request |
| ------------------ | ----------- | --------- | ------ | ------- | --------------------------- |
| PDFKit, one thread | 1           | 12.8      | 73 ms  | 106 ms  | 64.1 ms                     |
| PDFKit, one thread | 16          | 14.5      | 80 ms  | 5495 ms | 57.0 ms                     |
| PDFKit pool        | 1           | 14.6      | 69 ms  | 90 ms   | 8.0 ms                      |
| PDFKit pool        | 16          | 69.0      | 195 ms | 298 ms  | 10.7 ms                     |
| WASM pool          | 16          | 134.4     | 73 ms  | 312 ms  | 6.1 ms                      |

### Native renderer (Bun and Node)

**Experimental.** `@pdflapas/native` is the WASM renderer's Rust code (`crates/pdf-core`) built as a native
library, loaded with `bun:ffi` under Bun and with [koffi](https://koffi.dev) under Node.js. It renders the same PDF
bytes as `@pdflapas/wasm` (CI compares them on every visual deck), takes the same options and throws the same errors.
`createNativeRendererPool()` renders on threads inside the library that share one copy of the font bytes, so `render()`
does not block the event loop. `@pdflapas/wasm` stays the default and recommended backend.

```typescript
import PuppeteerGen from "@pdflapas/pptxgenjs";
import { createNativeRendererPool } from "@pdflapas/native";
import { loadSystemFonts } from "@pdflapas/wasm";

const renderer = await createNativeRendererPool({ fonts: await loadSystemFonts(), threads: 4 });
const pres = new PuppeteerGen(undefined, { renderer });
pres.addSlide().addText("Hello", { x: 1, y: 1, w: 4, h: 1 });
const pdf = await pres.toPdf();
await renderer.close();
```

- **Platforms.** Linux x64 and arm64, glibc and musl (Alpine), macOS arm64 and x64, and Windows x64: each library is
  its own package (`@pdflapas/native-linux-x64-gnu`, `-linux-arm64-gnu`, `-linux-x64-musl`, `-linux-arm64-musl`,
  `-darwin-arm64`, `-darwin-x64`, `-win32-x64-msvc`), an optional dependency the package manager installs only on its
  platform. Elsewhere, or with optional dependencies omitted, the factories throw an error naming the platform and
  pointing at `@pdflapas/wasm`.
- **Runtime.** Bun, and Node.js through `koffi`, a dependency imported on the first factory call: when it cannot load
  (koffi ships its binaries as optional dependencies too) the Node factories throw `UnsupportedRuntimeError`. Under
  Node the pool polls for finished renders every millisecond while renders are in flight instead of being woken by the
  library, which adds up to that much latency per render. Node's own `node:ffi` replaces koffi once it is stable
  (#612). Elsewhere (Deno, browsers) the factories throw `UnsupportedRuntimeError`; use `createWasmRendererPool()`.
- **Options.** `fonts`, `onUnsupported` and `onMissingFont` as in `createWasmRenderer()`; the pool adds `threads`
  (at most 256), by default one per core but one, at most 8. `createNativeRenderer()` is a single renderer whose renders block the event loop,
  as a `WasmRenderer`'s do. Its `render(document, { baseUrl, loadResource })` paginates any other HTML document as
  the WASM renderer does ([BACKENDS.md](./BACKENDS.md#paginated-html-documents)); the pool paginates without a loader.
- **Memory.** In `bench:load` (the mix above, 8 threads against 8 WASM workers) the native pool idled at about 0.8 GB
  RSS against 3.1 GB for the WASM pool, at the same renders/s once the calling thread is the limit.
- **Install.** Not on npm yet (#458). In this repository, `npm run build:native` builds this host's library
  (`npm run build:native linux-x64-musl` for musl, in Docker; on Windows, run it from Git Bash).

### Fonts for the PowerPoint target

The PowerPoint target matches PowerPoint only with the faces PowerPoint draws with installed: the faces the
deck names, and the faces below, which it uses for text with no `fontFace` and for characters a run's face
lacks. When one is missing, fontconfig substitutes another face without a warning and text moves or wraps
differently. The list is exported as `POWERPOINT_FACES`; this table is the same list
(`tests/powerPointFonts.test.ts` checks it).

| Face               | Role                | Without it                                                                                                                             |
| ------------------ | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Calibri            | theme default       | text and chart text with no fontFace are drawn in a substitute with other advances and line heights, so lines wrap and sit differently |
| Calibri Light      | theme default       | text and chart text with no fontFace are drawn in a substitute with other advances and line heights, so lines wrap and sit differently |
| Arial              | theme default       | text and chart text with no fontFace are drawn in a substitute with other advances and line heights, so lines wrap and sit differently |
| Cambria Math       | symbol fallback     | arrows, check marks, enclosed numbers and math symbols the run's face lacks come from another face, with other widths                  |
| Segoe UI Symbol    | symbol fallback     | arrows, check marks, enclosed numbers and math symbols the run's face lacks come from another face, with other widths                  |
| MS Gothic          | East Asian fallback | Han, kana and Hangul in a Latin run come from another East Asian face, with other widths, so lines break differently                   |
| Yu Gothic          | East Asian fallback | Han, kana and Hangul in a Latin run come from another East Asian face, with other widths, so lines break differently                   |
| Malgun Gothic      | East Asian fallback | Han, kana and Hangul in a Latin run come from another East Asian face, with other widths, so lines break differently                   |
| Microsoft JhengHei | East Asian fallback | Han, kana and Hangul in a Latin run come from another East Asian face, with other widths, so lines break differently                   |
| Microsoft YaHei    | East Asian fallback | Han, kana and Hangul in a Latin run come from another East Asian face, with other widths, so lines break differently                   |
| PMingLiU           | East Asian fallback | Han, kana and Hangul in a Latin run come from another East Asian face, with other widths, so lines break differently                   |
| SimSun             | East Asian fallback | Han, kana and Hangul in a Latin run come from another East Asian face, with other widths, so lines break differently                   |
| Segoe UI Emoji     | emoji               | emoji the run's face lacks come from another face, at another advance                                                                  |

**Where to get them.** All of them are Microsoft fonts, licensed with Windows or Microsoft Office, and none of
them may be redistributed: PdfLapas ships none, and a container image you publish must not either. Copy the
`.ttf`/`.ttc` files from a licensed Windows installation (`C:\Windows\Fonts`; some East Asian faces come with
the "Supplemental Fonts" optional feature of their language) or Office installation into a fontconfig
directory on the server, such as `/usr/local/share/fonts` or `~/.local/share/fonts`, and run `fc-cache -f`.
Check that your license covers the server; Microsoft's [font redistribution FAQ](https://learn.microsoft.com/typography/fonts/font-faq)
explains the terms. Metric-compatible open faces (Carlito for Calibri, Liberation Sans for Arial) keep line
breaks close but are not the same glyphs, and the check below reports them as missing.

**Checking a server.** `checkPowerPointFonts()` (Node entry) lists the faces above, then the deck's own, by
whether fontconfig has a font of that family (compared without case, as the renderers resolve them). It never
throws; decide in your startup code whether a missing face is a warning or an error:

```typescript
import { checkPowerPointFonts } from "@pdflapas/pptxgenjs";

const { present, missing } = checkPowerPointFonts({ faces: ["My Brand Sans"] });
if (missing.length) console.warn(`PowerPoint target: missing fonts ${missing.join(", ")}`);
```

Without fontconfig (macOS or Windows without it) every face reports missing. In a checkout,
`npm run fonts:check "My Brand Sans"` prints the same result, with what goes wrong for each missing face, and
exits with status 1 when one is missing.

**The visual Docker image** (`tests/visual/Dockerfile`) has none of these faces: it installs Carlito, Caladea,
Liberation, DejaVu, Noto Color Emoji and Noto Sans CJK, which serve the LibreOffice references. The tests
that compare against PowerPoint's measured line breaks and need a Microsoft face (Arial, Times New Roman,
Calibri, SimSun or Microsoft JhengHei, in `tests/eastAsianLineBreak.test.ts`, `tests/eastAsianJustify.test.ts`,
`tests/fullWidthFit.test.ts` and `tests/advanceGrid.test.ts`) skip where it is not installed, so they run only
on a machine that has it.

## Diffing two versions of a deck

To find which documents of a batch changed at all, compare their snapshots first ([SNAPSHOTS.md](SNAPSHOTS.md)).

`@pdflapas/diff` lists what changed between two versions of a deck, from their models (`getModel()`), the
first step of a blackline (#729). It depends only on `@pdflapas/model` and runs in a browser as well.
[`examples/diff-blackline.ts`](../examples/diff-blackline.ts) runs the whole workflow below on two versions of a
small deck ([Diffing and blacklining decks](../examples/README.md#diffing-and-blacklining-decks)).

```typescript
import { diffDecks } from "@pdflapas/diff";

for (const change of diffDecks(lastQuarter.getModel(), thisQuarter.getModel())) {
    console.log(change.kind); // "slideAdded", "textChanged", "tableCellChanged", ...
}
```

`{ ignoreWhitespace: true }` (default false; also an option of `diffHtml`, `blacklineModel` and
`blacklineSideBySide`) compares text without its spacing: spaces, tabs and line breaks inside a paragraph all compare
equal, so text reflowed or respaced is unchanged and drawn as the second version has it; a paragraph break still
counts. The `blackline` script has no flag for it yet.

Each change is a tagged union entry that names its slide (`{ a, b }`: 0-based indices in each deck) and object:
slides added (with `copyOf`, the first deck's slide it copies, when it equals one but for its place or style, or shares
at least `COPY_SIMILARITY` (0.6) of its words and objects with it: `slide 3: added (a copy of slide 2 of the first
deck)`; an edited copy's edits against that slide follow, their slide `{ a, b, copy: true }` and their line `slide 3
(copy of 2): text "Body" text -"commodo" +"consequat"`, and are drawn on the copy beside an empty side in the
side-by-side view, its deleted text struck and its removed objects, rows and columns put back faded or struck; a slide
under that share stays plainly added), removed or moved; objects added, removed, moved or resized; `objectMovedToSlide` when an object removed from one slide was added to
another unchanged, or sharing at least `CROSS_SLIDE_SIMILARITY` (0.8) of its words (its own changes follow, naming
both slides: `slide 2 (was 1)`); `objectReordered` when an object's paint
order flipped against an object it overlaps (`shape "Back" brought in front of shape "Front"`; an order change
between objects apart is invisible and not reported); `textChanged` with word-level `insert`,
`delete` and `equal` operations, each text piece keeping its run's formatting; `textMoved` when a deleted piece of
text and an inserted one, in any text box or table cell of the deck (`cell` names a cell end's row and column), share
`MOVED_TEXT_WORDS` (3) words or more, in order and whitespace aside (the text of a whole removed or added text object
counts too: that end has `whole: "removed"` or `"added"` and names the object as `objectRemoved` or `objectAdded` does,
which then carries its text as `ops`, and the line says `moved from removed text "Old"` or `slide 1: added text "New"
text moved from …`), and those make up at least `SIMILARITY_THRESHOLD`
(half) of their words, and they are not one replaced in place by the other (a restyled sentence is no move): it comes
just before the change that inserts it, the operations of the shared words at both places carry its id as `move`, the
words edited inside the moved text carry it as `within`, and the words outside it stay plain `delete` or `insert`
operations; a `textChanged` (or a cell's) whose every edit is part of a move is not listed, its `textMoved` says it all,
and the other lines leave moved words out, so each move is listed once and text moved and edited is one move with the
edit inside it (`slide 1: text "Body" text moved within it and edited: "Alpha bravo charlie delta." -> "Alpha bravo
charlie echo."`, its `before` the old wording), and the part of a deleted sentence that reappears elsewhere is a move
of that part; `styleChanged` with a property path
(`style.fill.color`) and the value before and after; `imageChanged` with a content hash before and after; and
`tableCellChanged` with the row and column in the second table, where it `was` in the first, and the text and style
changes inside the cell; and `rowAdded`, `rowRemoved`, `rowMoved` (and `columnAdded`, `columnRemoved`, `columnMoved`)
for a table's rows and columns, which pair by their cells' text as slides pair by their objects, so a row inserted in
the middle is one change and not every later row's cells. A table with merged cells pairs the same way on its grid: a
merged cell counts in the row and column it starts at, columns are numbered by grid position, and a merge that grows
or shrinks is a `rowspan` or `colspan` change of that cell.

Slides and objects pair by content first (identical, then the same content restyled), which leaves gaps between the
pairs kept in order. Items in different gaps that share at least half of their words pair as moved and edited; the
items left inside a gap then align in order by an integer score: any two of a kind score `PAIR_SCORE`, plus their
share of words times `DICE_SCALE`, plus `FRAME_BONUS` for the same frame, `LOOK_BONUS` for the same value apart from
frame and name, `TITLE_BONUS` for a slide's same title (its first text box) and a small `NAME_BONUS` for the same
`objectName` (named constants in `packages/diff/src/pairing.ts`). So a slide inserted in the middle is one insertion, a slide inserted
before a rewritten one is the added one, and two boxes that swapped places are two moves. A slide is reported moved when it falls outside the longest run of slides
kept in the same order in both decks; of equally long runs, the one whose slides moved least is kept, so swapping
two slides marks those two and not the slide between them. The same decks always give the same list, and identical decks an empty one.
The text diff is Myers' algorithm on words, with whitespace as its own token. A word whose formatting changed is
deleted in its old formatting and inserted in its new one.

Known limits: a heavily rewritten slide or object that moved may pair badly and show as removed and added.

From the command line, on model JSON written with `JSON.stringify(pres.getModel())`: `@pdflapas/diff` installs the
`pdflapas-diff` and `pdflapas-blackline` bins (Node.js 22+ or Bun; `bunx` works as `npx`). They read model JSON and draw
PDFs through `@pdflapas/pptxgenjs`, an optional peer dependency, so install it beside `@pdflapas/diff` (two `.html`
files need only `@pdflapas/diff`). In a checkout of this repository, `npm run diff:decks` and `npm run blackline` run
the same commands from source. Its third bin, `pdflapas-snapshot`, checks a batch of documents against a committed
snapshot ([SNAPSHOTS.md](SNAPSHOTS.md#the-snapshot-command-line)).

```bash
npx pdflapas-diff before.json after.json         # one line per change, slides 1-based
npx pdflapas-diff before.json after.json --json  # the diffDecks() list, indices 0-based
```

Both bins take `--ignore-whitespace`, the `ignoreWhitespace` option above: a change of spaces, tabs or line breaks
alone is not reported or marked. It checks each file with `parseModel()` first and exits 0 when the decks are
identical, 1 when they differ and 2 on a usage error or a file that is not a valid model:

```text
slide 1: text "Body" text -"ipsum" +"magna"
slide 2: added
slide 3 (was 2): shape "Box" moved (96, 96) -> (144, 96) px
slide 3 (was 2): shape "Box": style.fill.color "#FF0000" -> "#00AA00"
slide 3 (was 2): table "Figures" cell (row 2, column 2) text -"amet" +"consectetur"
5 changes
```

### Diffing HTML

`diffHtml(a, b)` diffs two documents in the [HTML profile](HTML_PROFILE.md), from `toHtml()` (its result or its
`html`) or another producer, when the model was not kept:

```typescript
import { diffHtml } from "@pdflapas/diff";

const changes = diffHtml(await lastQuarter.toHtml(), await thisQuarter.toHtml());
```

It reads each document with the profile's scanner (`readHtmlTree` in `@pdflapas/model`) into the slides, objects,
paragraphs, runs and table cells `diffDecks` compares, then pairs and diffs them with the same code, so two `toHtml()`
documents give the list `diffDecks` gives on their models, except where the HTML states a value differently:

- **Model values**, reported as `diffDecks` reports them: the page size, the document properties (`metadata.*`),
  a slide's `background` and `color`, an object's kind, `objectName` and frame (`objectMoved`, `objectResized`),
  text with its paragraph and line breaks, an image's source (`imageChanged`, the same hash for a `data:` source),
  a shape's preset name and table rows (`height`) and cells.
- **Everything else is compared as written**, never dropped: every other attribute, inline CSS declaration,
  element and text is an `attributeChanged` change. Its path is the model path of what holds it, if any, then
  `selector[attribute]`: `[data-text-fit]` on the object itself, `svg.shape-svg > rect.shape-geometry[fill]` where
  `diffDecks` says `style.fill.color`, `text.paragraphs[0] [style.text-align]` where it says
  `text.paragraphs[0].align`, and `[#text]` for an element's text.
- **A run's formatting** (a text operation's `format`) is its element's attributes,
  `{ html: { "[style.font-weight]": "bold", … } }`, so a word whose formatting changed is deleted and inserted as
  with models.

Known gaps against `diffDecks` on the models: a hidden slide is not in the HTML, so slide indices count the shown
slides and hiding one is `slideRemoved`; a chart and a chart extension are both one `.slide-chart` SVG, read as
`chartExtension`, so a changed chart is an `imageChanged` of its SVG (a hash of the SVG as read) and not `chart.*`
changes, and a component's props are only the markup they render; a resized shape's SVG (`viewBox`, path) is reported
as changed, where `diffDecks` compares only the geometry kind; an image's `sizing` is its type, its box the `img`
CSS; an image from a path or URL is hashed as the `data:` URI `toHtml()` inlined. What the HTML derives from the
text stays out of the formatting, as in the model: word spans (`wordCharacterSpacing`), a stacked-column run's cell,
`data-line-start-faces`, the line extents (`data-line-extents`, `data-line-start-extents` and their companions) and `data-empty`; a keycap run's text is its SVG, in its formatting.

An invalid document throws an error that names it (`a` or `b`) and the problem: not profile HTML or another version,
markup a browser would have to repair (`malformed HTML at offset 1234: </div> closes <span>`), elements nested
deeper than `MAX_ELEMENT_DEPTH` (256), or a `.slide-element` without a kind class or a frame not in px. The command
line takes two `.html` files as well, with the same output and exit codes:

```bash
npx pdflapas-diff before.html after.html [--json]
```

### Blackline

`blacklineModel(a, b)` returns deck `b` as a model with the changes from `a` marked, using only what every renderer
already draws, so [`modelToPdf`](#rendering-a-model-modeltopdf-modeltohtml) gives a blackline PDF and `modelToHtml` a
blackline HTML page, with any renderer:

```typescript
import { blacklineModel } from "@pdflapas/diff";
import { modelToPdf } from "@pdflapas/pptxgenjs";

const pdf = await modelToPdf(blacklineModel(lastQuarter.getModel(), thisQuarter.getModel()));
```

- inserted words are underlined and deleted words put back in place, struck through; an inserted paragraph break or
  line break shows its mark (¶, ↵) underlined at the end of the line it ends, a deleted one its mark struck through
  (on the right side of the side-by-side view, the inserted marks);
- added objects are outlined, removed ones drawn faded at their old place and outlined, and moved, resized,
  reordered or restyled objects and changed images outlined at their new place; a moved or resized object also gets a
  dashed outline at its old frame (`BLACKLINE_DEFAULTS.oldFrameDashes`, PowerPoint's `dash`), so both places show;
- an object moved to another slide stays faded on its old slide, outlined and labelled "Moved to slide N", and is
  outlined and labelled "Moved from slide M" on its new one (slides numbered in their own deck);
- a table's inserted rows and columns are underlined, its removed rows and columns put back struck through just
  after the row or column paired with the one before them (the columns narrow in proportion so the table keeps its
  width, and a merged cell's text goes in the position it starts at), and its moved rows and columns drawn in the moved colour; a
  removed row or column that lay inside a merged cell which shrank when it went is put back inside that merge, the
  merge spanning it again as it did in the first table; a removed line that cannot be put back is listed instead, the
  table's outer border drawn in the deleted colour;
- added, moved, restyled and removed slides carry a marker at their top left, and removed slides stay, faded,
  at their old position;
- slides appended at the end list every change the marks do not spell out (style, frame, image, slide changes),
  each with its slide number in the blackline. `{ changeList: false }` leaves them out, and `{ summary: "component" }`
  (or `"text"`) puts the side-by-side view's summary in their place (see [the summary template](#the-summary-template)).

Moved text is drawn as Word draws it: double struck at its old place and double underlined at its new one, in the
`moved` colour (green; purple in the `inline` style, whose inserted text is green), each end listed or commented with
the other's place, in a text box or a table cell, or in a removed box's faded ghost or an added box; words edited with the move are struck or underlined as any deletion
or insertion, inside the moved text. Moved table rows and columns take the `moved` colour as well.

The colours are `BLACKLINE_DEFAULTS.colors` (inserted blue, deleted red, changed orange, moved green); `{ colors: { inserted:
"#00AA00" } }` overrides some of them, as `#RRGGBB`. Neither deck is modified, and the same decks give the same model.

Known limits: deleted words put back widen their lines, so a blackline can wrap differently from both versions; an
object without a frame size gets no outline (its change is still listed); a removed object or slide goes back at its
old index, which approximates its old place among the second deck's; text moved out of a removed slide or a removed
table, or into an added one, is not searched for moves and stays a removal and an insertion.

```bash
npx pdflapas-blackline before.json after.json --out blackline.pdf   # or .html; --no-change-list, or --summary
```

Image paths in the models (`addImage({ path })`) resolve relative to the directory of the JSON file each model was
read from, as `toPdf()` resolved them from the deck's directory, and must stay inside it, so a model from someone else
cannot pull another file of your machine into the output; `--allow-outside-paths` lifts that for a model you trust.
`pdflapas-blackline` exits 0 when it wrote the file and
2 on a usage error, an invalid model, or an image or render error, with a message that names it.

### Side-by-side blackline

`blacklineSideBySide(a, b)` returns both versions as one model: each slide pair on one page, the first version
left and the second right, then summary slides. Each side is its slide's own objects, so the text stays text
(searchable, copyable, diffable in `toHtml()`'s output):

```typescript
import { blacklineSideBySide, sideBySideComponents } from "@pdflapas/diff";

const view = blacklineSideBySide(lastQuarter.getModel(), thisQuarter.getModel(), { layout: "stacked" });
const pdf = await modelToPdf(view, { components: sideBySideComponents() });
```

- slides pair as `diffDecks` pairs them; a removed slide comes after the slide before it in the first version, and
  an added or removed slide's other side is an empty grey frame;
- the left side strikes through deleted words and outlines removed objects, the right side underlines inserted
  words and outlines added objects, and an object moved, resized, reordered, restyled or with a changed image is outlined on
  both sides, each at its own place;
- a table's removed rows and columns are struck through on the left, its added ones underlined on the right, and
  its moved ones drawn in the moved colour on both sides;
- moved text is double struck on the left and double underlined on the right, in the moved colour, in a box or a
  table cell, a removed box or an added one, with the words edited with it struck or underlined inside it;
- each side is labelled with its slide number in its own version, coloured when the slide was added, removed,
  moved or restyled;
- the summary counts each kind of change, then lists every change as `pdflapas-diff` prints it
  (`changeLine(change)`), each row a link to its pair's page.

Options: `layout` (`"sideBySide"`, a page twice the slide's width, or `"stacked"`, twice its height, each side
under a label band), `labels` (`{ before: "Before", after: "After" }`), `colors` as for `blacklineModel`, and
`summary` and `summaryTemplate` (below). Neither deck is modified, and the same decks give the same model.

#### The summary template

Each summary slide holds one [component](./COMPONENTS.md) object, `pdflapas/diff-summary` version 1, whose props are
plain data (`SideBySideSummaryProps`); the template that draws them is code the caller passes to `modelToPdf` or `modelToHtml`,
so the model stays data. `sideBySideComponents()` supplies the default template (`sideBySideSummaryTemplate`: a header, a
coloured tile per kind of change and a change table, Arial, inline styles); without a `components` lookup,
`modelToPdf` and `modelToHtml` throw that the component needs its registry.

```typescript
type SideBySideSummaryProps = {
    title: string; // "Summary"
    page: { index: number; count: number }; // this summary slide among them, from 1
    layout: "sideBySide" | "stacked" | "marked" | "inline"; // the view: side-by-side layout or blacklineModel style
    labels: { before: string; after: string };
    counts: { kind: string; label: string; count: number; color: string }[]; // first summary slide only
    total: number;
    changes: {
        kind: string; // a DeckChange kind
        label: string; // its chip ("Moved"), and its #RRGGBB colour
        color: string;
        before: number | null; // the slide in each version, from 1
        after: number | null;
        text: string; // changeLine(change)
        page: number | null; // the view's page of its pair, and "#slide-N"; null for a deck change
        href: string | null;
    }[];
};
```

To draw them your way, pass your own template, a `SummaryTemplate`: `render(props, { idPrefix, width, height })`
returns HTML, and `props` is typed `SideBySideSummaryProps`, so a template is checked against the fields it reads.
`sideBySideComponents(template)` checks a model's props field by field before `render` gets them (a model may be
stored, or come from another producer) and throws a `TypeError` naming the field that is wrong.

The changes are paged across summary slides when the view is built, by the template's optional `rows({ width, height,
first })`: how many changes fit on a summary slide of that size in px, `first` for the one that also holds the counts
(a positive integer). Without it, or without `summaryTemplate`, the default template's rows apply (`SUMMARY_TEMPLATE`).
Pass the same template to the view and to `sideBySideComponents`:

```typescript
import type { SummaryTemplate } from "@pdflapas/diff";

// A plain template string: 28 px rows under a 64 px title, inside 32 px of padding.
const escape = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const plain: SummaryTemplate = {
    render: summary => {
        let rows = "";

        for (const change of summary.changes) {
            rows += `<li style="height:28px;overflow:hidden;white-space:nowrap"><a href="${change.href ?? ""}">${escape(change.text)}</a></li>`;
        }

        return `<div style="font:16px Arial;padding:32px;box-sizing:border-box;height:100%"><h1 style="height:64px;margin:0">${escape(summary.title)}</h1><ol style="margin:0">${rows}</ol></div>`;
    },
    rows: page => Math.max(1, Math.floor((page.height - 2 * 32 - 64) / 28)),
};
const view = blacklineSideBySide(a, b, { summaryTemplate: plain });
await modelToPdf(view, { components: sideBySideComponents(plain) });

// React: renderToStaticMarkup escapes text and attributes.
import { renderToStaticMarkup } from "react-dom/server";
const react: SummaryTemplate = { render: summary => renderToStaticMarkup(<Summary {...summary} />) };

// Handlebars: {{text}} escapes, {{{text}}} does not, so use the double braces for every string.
import Handlebars from "handlebars";
const handlebars = { render: Handlebars.compile(`<h1>{{title}}</h1>{{#each changes}}<p><a href="{{href}}">{{text}}</a></p>{{/each}}`) };
```

A template is trusted code, as every component renderer is: it must escape every string of its props (change lines
hold the decks' own text) and keep to inline or scoped styles, prefixing ids with `context.idPrefix`. React and
Handlebars are your application's dependencies, not PdfLapas's.

`blacklineModel(a, b, { summary: "component" })` ends the marked deck, in either style, with the same summary
instead of its change list: the same props (`layout` names the style, `labels` are `BLACKLINE_DEFAULTS.versionLabels`
or the `labels` option, `{ before: "Draft", after: "Final" }`, which needs `summary`; the colours are the style's) and
the same templates through `sideBySideComponents()` and `summaryTemplate`, each change linked to the blackline slide it
is on. It is opt-in there, unlike in the side-by-side view, because the component needs `modelToPdf`'s
`components`, which existing blackline callers do not pass, and draws only in Chromium.

The WASM and PDFKit renderers draw no HTML component with text (see [COMPONENTS.md](./COMPONENTS.md#wasm-backend)):
for them, `{ summary: "text" }` writes the summary as plain text boxes, one line per change, each linked to its page,
and `modelToPdf` needs no `components` (in `blacklineModel`, in the change list's text sizes). A change line wider
than the page is broken at spaces (a longer word at the width) into several lines, each with the link; the width
assumes Arial's characters average at most `BLACKLINE_DEFAULTS.wrapCharEm` (0.6 em), so a line of capitals can still
reach past the right margin.

Known limits: the input is two models; a deck stored only as profile HTML needs reading back into a model first,
which `diffHtml` does not do (it reads only what it compares). Objects past their slide's edge are not clipped, a
link inside a slide keeps its deck's slide number, and the page has one inherited text colour (runs state their
own).

```bash
npx pdflapas-blackline before.json after.json --out view.pdf --side-by-side   # or .html; --stacked; default template
```

### Inline blackline with PDF comments

`blacklineModel(a, b, { style: "inline" })` is the same marked deck in the red and green of a redline
(`BLACKLINE_DEFAULTS.inlineColors`: inserted words green and underlined, deleted words red and struck through, in
place), and each change is also a PDF comment: a sticky note over the object it is on, whose text is the change's
line as `pdflapas-diff` prints it (`slide 1: text "Title" text -"ipsum" +"magna"`). A slide's own changes go on
its marker, the deck's on the first slide's marker ("Deck properties changed"). PDF viewers list the comments in their
comments panel, where reviewers can filter and reply to them. The comments are in the model
(`NormalizedObjectStyle.comments`) and in the HTML (`data-pdf-comment`, docs/HTML_PROFILE.md); the Puppeteer and
PDFKit renderers write them, the WASM renderer reports them through `warnings()` (an error by default). So
`modelToPdf()` of an inline blackline needs `renderer: "puppeteer"` (or a PDFKit renderer), and `--inline` prints its
PDF with Chromium: install `@pdflapas/puppeteer` and `puppeteer` beside `@pdflapas/pptxgenjs` for it.

```bash
npx pdflapas-blackline before.json after.json --out blackline.pdf --inline   # --summary: the summary slides
```

Known limits: the comments have no author or date (the same decks give the same PDF bytes); several changes of one
object share its box, so their icons lie on top of each other (the comments panel lists each). `{ summary: "component" }`
ends it with the side-by-side view's summary instead of the change list (see [the summary template](#the-summary-template)).

## Tips and Best Practices

1. **Choose the right page size**: Use presentation formats (SCREEN_*) for slides and document formats (LETTER, A4) for reports.

2. **Use consistent units**: All measurements are in inches for compatibility with PptxGenJS.

3. **Plan your layout**: Know your page dimensions and plan element positions accordingly.

4. **Test positioning**: Start with simple layouts and gradually add complexity.

5. **Use tables for structured data**: Tables automatically handle borders and cell formatting.

6. **Leverage multi-part text**: Use TextProps arrays for inline styling within a single text block.

7. **Check alignment**: Use alignment properties instead of manual positioning when possible.

## Troubleshooting

### Text is cut off

Make sure the `w` and `h` properties are large enough for your content.

### Elements overlap

Check your positioning values - elements use absolute positioning and won't automatically avoid each other.

### PDF looks different than expected

Verify that you're using the correct page size and that your position/size values are appropriate for that page size.

### Puppeteer won't launch

Make sure all dependencies are installed and that you have the necessary system libraries for Puppeteer.
Chromium is launched without its sandbox by default; to change the launch options (for example to keep the sandbox,
or to point `executablePath` at another Chromium), see the Puppeteer backend section of `docs/BACKENDS.md`.
