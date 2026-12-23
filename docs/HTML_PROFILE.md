# PdfLapas HTML profile, version 2

This document specifies the HTML that `toHtml()` emits as the mapping from each field of the JSON model
(`packages/model/src/types.ts`) to the element, class, CSS property or attribute that holds it. Version 2
describes that output exactly, including the values it loses.

**Versions are frozen** (#69 phase 7). Any change to the markup a reader accepts or to what a value means
(a new element, attribute, CSS property or enumerated value, a changed unit or default) is a new version:
`toHtml()` then writes the next number, this document describes it, and the WASM reader parses every
version before a release writes the new one. Fixes that only change error messages stay within a version,
as do changes to the Puppeteer print step and to the shared stylesheet outside its `@page` size, since a
reader never sees them.

**Version 2** is the only version readers accept; a document that declares another one is an error. It is
not released yet (no `@pdflapas/*` package has been published), so its description was corrected in place
rather than as a version 3: the [document properties](#document-properties) (#102), `<title>` and the
`author`, `description`, `pdflapas-company` and `pdflapas-revision` meta tags, are written only when the
deck sets them (PptxGenJS's defaults are not written)
and both renderers put `company` and `revision` in the PDF. For the same reason, hidden slides were also
corrected in place: `toHtml()` leaves a hidden slide out instead of marking it `data-hidden`, so a slide
container's `#slide-N` is the slide's number in the deck and can skip one, and a slide link jumps to the
container with that number ([Slide](#slide)). Readers accept `data-hidden` and give it no meaning.
Likewise, a `data-text-fit="shrink"` box now states its shrink rule in `data-text-fit-scales` and
`data-text-fit-tolerance` ([Text](#text)) instead of each renderer keeping its own copy (#154; the
levels replaced a single 0.95 step in place, #970); the WASM reader requires them, and
[completion](#completion) fills them in a hand-written document. The PowerPoint target's
rounding of glyph advances to the 0.125pt grid moved in place from one `letter-spacing` per run to one per
word: a run's words are each in a [word span](#text) of their own `letter-spacing`, so a line breaks where
PowerPoint's does, and a kerned word is cut into word spans side by side at its kern pairs (#577). An underlined or struck run gained, in place, its decoration geometry ([Text](#text)):
the underline's band in em (or `from-font`) with `text-decoration-skip-ink: none`, and `data-underline`,
`data-underline-line-band`, `data-strike` and `data-strike-band`, so every renderer
draws the same underline and strike (#396, #397, #489); `data-underline-heavy` went with them. Also in place, a
zigzag's line may be in thicknesses (`zigzag(<top> <height> <w>)`, without `px`), and the `data-underline-line-band`
underlines of one line that look alike join into one segment (#397). A run may also hold, in place, a
[keycap](#text) (`<svg class="keycap">`), which the PowerPoint target writes for each keycap emoji (#606). A
highlighted run may also carry, in place, the band its highlight fills ([Text](#text), `data-highlight-band`), which the
PowerPoint target writes (#819). A struck run may also carry, in place, `data-strike-trim` ([Text](#text)), which
the PowerPoint target writes (#948); a reader that predates it strikes the spaces at a wrap, as before. A struck run
may also carry, in place, `data-strike-grid` ([Text](#text), #942), a text box `data-decoration-shift` ([Text](#text),
#942; a reader that predates it draws the bars on the glyphs, within 1/600 in), and a `data-underline-line-band` band's top now
rounds its baseline and its offset to the grid separately rather than flooring their sum; a reader that predates them
draws the strike off the grid and floors the underline, within a step of the band. [Embedded fonts](#embedded-fonts) were added in place (#688): an optional
`<style id="pdflapas-fonts">` of `@font-face` rules, written only with `embedFonts: "subset"`, so a document without
them is unchanged; a reader that predates them draws the text in its own fonts, as every reader did before.
A horizontal paragraph may also carry, in place, `data-baseline-grid` ([Text](#text), #826), which the PowerPoint
target writes with its baselines unrounded; a reader that predates it draws every line at the exact pitch from an
unrounded first baseline, within a grid step of PowerPoint's.

## Pipeline

The target pipeline (#69) has two intermediate representations in a line:

```text
PptxGenJS API -> JSON model (IR 1, getModel()) -> HTML (IR 2, this profile) -> Puppeteer -> PDF
                                                                            \-> WASM      -> PDF
```

The model is the public schema; the HTML is derived from it by one pure, deterministic function, and
both backends read only the HTML.

- **The model is the only source of truth.** Each `add*` call writes only the model. `toHtml()` is
  `modelToHtml(getModel())` (`render/document.ts`), exported from `@pdflapas/pptxgenjs/html` for producers
  that build the model themselves. Their JSON is untrusted, so `modelToHtml` checks it with `parseModel`
  (`modelSchema.ts`, also exported) and throws `InvalidModelError` with each wrong value's JSON path;
  `toHtml()` skips the check. It writes the whole document at once as strings, without a DOM,
  inlines images through `resolveImage`, and renders components with the caller's registry. Only a
  component that reads `context.document` gets a document, from the caller's `createDocument`.
- **HTML is also an input.** A stored, edited or hand-written document enters at the HTML stage:
  `pptxHtmlDocument(html)` (`render/completion.ts`, exported from `@pdflapas/pptxgenjs` and `/html`) fills
  the [defaulted values](#completion), then `htmlDocument(html)` (`@pdflapas/model`) checks the version and
  reads the page size, and its result goes to either renderer. Puppeteer also prints HTML outside the
  profile through `render({ html, pageSize })`; WASM reads only the profile.
- **Every renderer reads the HTML.** `toPdf()` hands `toHtml()` to the renderer, whichever it is.
  `WasmRenderer.render(document)` parses this profile in Rust (`crates/pdf-core/src/profile/`,
  [Parsing (WASM)](#parsing-wasm)). The renderers have no model input: the model reaches them only
  through `modelToHtml`.

## Decisions

From the maintainer's decisions on #69:

- **Numbers keep full float precision** (`110.39999999999999px`) during the migration, so PDFs from the
  HTML path could be compared byte for byte with the model path (phases 3 and 4; the model input is gone
  since phase 5). Rounding for readable diffs is revisited next.
- **Missing values are completed in TypeScript.** HTML written by hand may omit LibreOffice-specific
  values such as the line box. A browser-safe completion step fills them from
  `packages/pptxgenjs/src/defaults.ts` before either backend renders; Rust gets no PptxGenJS rules.
- **The WASM parser is small and strict.** Malformed or out-of-profile input is an error, never a guess.
- **CSS or `data-*`** (still open, question 2): the default is a CSS property where one states the value
  exactly, a `data-*` attribute otherwise. A value has one spelling, never both. The profile does not yet
  follow this everywhere; the [field mapping](#field-mapping) says what each value uses today.

## Conventions

- **Lengths** are CSS px at 96 px per inch (`PPTX_DEFAULTS.units`), the model's unit, written with a `px`
  suffix in CSS and without a unit in SVG attributes. Only `@page` uses inches. Angles are `deg`.
- **Values are written verbatim, never through the CSSOM.** Each inline `style` attribute is a string
  the renderer formats itself (`render/css.ts`): `property: value;` pairs joined by one space, in
  first-write order. Numbers keep full float precision and colors keep the model's spelling (`#17365D`,
  `rgba(…)`). The CSSOM would let the DOM decide: Chromium rounds lengths to 6 significant digits,
  collapses `padding` and drops font-family quotes, and jsdom turns hex colors into `rgb()` (#69
  finding 4). So jsdom (Node entry) and Chromium (`/html` entry in a browser) give the same bytes;
  `tests/htmlBrowser.test.ts` checks it. Markup a component returns, and chart SVG, are parsed and
  serialized with parse5 (`render/fragment.ts`), as an `innerHTML` round trip in jsdom does; every
  other element is written as a string, escaped as the HTML serializer escapes (`render/markup.ts`).
- **A property at its default may be omitted**: `opacity` when 1, `letter-spacing` when 0,
  `font-kerning` when the run is kerned, `text-decoration-line` when there is none, `transform` when there is no rotation or flip.

## Document

```html
<!DOCTYPE html>
<html>
    <head>
        <meta name="pdflapas-profile" content="2" />
        <meta name="pdflapas-page-size" content="Screen 16:9 Landscape" />
        <!-- the document properties the deck sets, here pres.title and pres.company -->
        <title>Q3 review</title>
        <meta name="pdflapas-company" content="Acme" />
        <style id="puppeteer-gen-styles">
            /* presentationCSS(pageSize), render/slide.ts:103 */
        </style>
    </head>
    <body>
        <div class="slide-container" id="slide-1" style="background-color: …; --slide-text-color: …">
            <!-- slide objects in insertion (paint) order -->
        </div>
        <!-- one .slide-container per slide -->
    </body>
</html>
```

- The doctype is required: quirks mode drops the line-box strut that text layout relies on
  (`render/document.ts:8`).
- The shared stylesheet holds `@page { size: <width>in <height>in; margin: 0 }`, the slide size as
  `.slide-container { width; height }` in px, the defaults for each class (font, color, padding, table
  insets, from `defaults.ts`), the line-box strut and the print rules. It is generated from the page size
  only, so it is the same for every deck of one size.
- `<meta name="pdflapas-profile" content="2">` names the profile version this document follows
  (`HTML_PROFILE_VERSION`, `@pdflapas/model`), the only version readers accept.
- `<style id="pdflapas-fonts">`, after the shared stylesheet, holds the [embedded fonts](#embedded-fonts) when the
  deck was written with `embedFonts: "subset"`, and is absent otherwise.
- `<meta name="pdflapas-page-size">` holds the page size's name (`PageSize.name`, `Custom` when it is
  missing); the size itself is in the stylesheet.
- The [document properties](#document-properties) follow the page size. There is no `<script>` or
  external resource. Every image is a `data:` URI by the time `toHtml()` returns (`modelToHtml`,
  `render/document.ts`); a `resolveImage` result that is not `data:image/…;base64,…` throws
  `UnresolvedImageError`.

### Embedded fonts

Version 2, added in place (#688), written only when `PuppeteerGenOptions.embedFonts` (or `modelToHtml()`'s) is `"subset"`. The HTML names
faces by `font-family` alone, and each renderer draws them with the fonts of the machine it runs on; a face missing
there falls back to another whose advances differ, so the lines `toHtml()` laid out no longer hold. With the option,
the head carries the deck's own faces:

```html
<style id="pdflapas-fonts">
    @font-face {
        font-family: "Liberation Sans";
        font-style: normal;
        font-weight: 400;
        src: url(data:font/woff2;base64,…);
    }
    @font-face {
        font-family: "Liberation Sans";
        font-style: normal;
        font-weight: 700;
        src: url(data:font/woff2;base64,…);
    }
</style>
```

- **One rule per line, per font.** For each face, weight and style the deck's text runs, bullets, line starts and
  chart SVG text (`<text>` and `<tspan>`, in the `font-family`, `font-weight` and `font-style` their attributes, style
  or `font` shorthand give, generic families left out) ask for (a run's fallback faces included), the font `resolveFontFile` finds (by default the one fontconfig resolves, as
  for the advances), once per face name and the font's own OS/2 `usWeightClass` and italic bit, which are the rule's
  `font-weight` (1 to 1000) and `font-style` (`normal` or `italic`). A bold request that resolves to the regular file
  shares its rule, so a renderer emboldens it as it would the installed face. Rules are in order of face name, then
  weight and style; the same deck gives the same bytes.
- **The properties, in this order:** `font-family` (one quoted family, escaped as in a run's `font-family`, with `<`
  written `\3c ` so it cannot end the element), `font-style`, `font-weight`, `src`. `src` is `url(data:font/woff2;base64,…)`,
  the font as WOFF 2.0 (all tables in one Brotli stream, glyf and loca untransformed, #845), with no quotes or
  `format()`: only `data:`, so the document never depends on a base URL or the network. Readers also take
  `data:font/woff` (WOFF 1.0), an uncompressed `data:font/ttf` (TrueType outlines) or `data:font/otf` (CFF), as
  `toHtml()` wrote before, and a WOFF2 with transformed glyf, loca or hmtx tables. Anything else in the element is an error for the WASM reader.
- **A subset, glyph ids unchanged.** The font holds the face's tables with the outlines of every glyph the deck's
  characters reach (through the cmap, GSUB substitutions and composite glyphs) and every other glyph's outline empty;
  its cmap maps only those characters, and its `post` has no glyph names. GSUB, GPOS and `kern` are the face's own,
  and so are the `hmtx`, `vmtx`, `hdmx` and `LTSH` entries of the glyphs kept (the others are zeroed, `LTSH` set to 1),
  so text shapes and advances exactly as with the installed face. A face whose OS/2 `fsType` sets bit 8
  (no subsetting) is embedded whole. Characters the subset lacks fall through to the run's next family, as they would
  in the installed face. A run's fallback face gets only the characters (grapheme clusters) that the faces before it
  in the run's `font-family` do not map, since a browser never draws the others in it; the run's own face always gets
  a rule, as its metrics set the line's height.
- **Licences.** A face whose `fsType` sets bit 1 (restricted licence embedding) or bit 9 (bitmap embedding only) is
  not embedded: `warnings()` names it and the bit, and the renderers draw it from their own fonts. So is a font file
  that cannot be read.
- **Renderers load them first.** Chromium reads the rules natively. The WASM and native renderers register each font
  under its rule's family, weight and style for that render only, in place of every installed font of that family
  (as a browser's `@font-face` family hides the local one), after the same checks as `createWasmRenderer`'s fonts.
- **Text stays text.** Runs are unchanged: a rule's family is the run's face name, so the run's `font-family` selects
  it.

### Document properties

Version 2. The presentation's `title`, `author`, `subject`, `company` and `revision`
(`PresentationMetadata`), which PptxGenJS writes to `docProps/core.xml` and `docProps/app.xml`, and the PDF
properties PptxGenJS has no field for, set through `PuppeteerGenOptions.pdfMetadata` (`keywords`,
`creator`, `producer`, `creationDate`, `modificationDate`). Standard HTML holds a value where it has a name
for it, a `pdflapas-*` meta tag otherwise; each element is left out when its value is empty or absent, and
appears at most once. The `pdfMetadata` tags were added to version 2 in place, still unreleased: a reader
that does not know them ignores them, as it ignores any other meta name.

| Property   | PptxGenJS (its default, not written by PdfLapas)   | HTML                              | PDF Info dictionary (both renderers) | WASM also writes XMP |
| ---------- | -------------------------------------------------- | --------------------------------- | ------------------------------------ | -------------------- |
| `title`    | `dc:title` (`PptxGenJS Presentation`)              | `<title>`                         | `/Title`                             | `dc:title`           |
| `author`   | `dc:creator` and `cp:lastModifiedBy` (`PptxGenJS`) | `<meta name="author">`            | `/Author`                            | `dc:creator`         |
| `subject`  | `dc:subject` (`PptxGenJS Presentation`)            | `<meta name="description">`       | `/Subject`                           | `dc:description`     |
| `company`  | app.xml `Company` (`PptxGenJS`)                    | `<meta name="pdflapas-company">`  | `/Company` (custom key)              | none                 |
| `revision` | `cp:revision` (`1`)                                | `<meta name="pdflapas-revision">` | `/Revision` (custom key)             | none                 |

| `pdfMetadata` property | HTML                                       | PDF Info dictionary (both renderers)  | WASM also writes XMP |
| ---------------------- | ------------------------------------------ | ------------------------------------- | -------------------- |
| `keywords`             | `<meta name="keywords">`                   | `/Keywords`                           | `pdf:Keywords`       |
| `creator`              | `<meta name="pdflapas-creator">`           | `/Creator` (`PdfLapas` without it)    | `xmp:CreatorTool`    |
| `producer`             | `<meta name="pdflapas-producer">`          | `/Producer` (`PdfLapas` without it)   | `pdf:Producer`       |
| `creationDate`         | `<meta name="pdflapas-creation-date">`     | `/CreationDate` (`D:YYYYMMDDHHmmSSZ`) | `xmp:CreateDate`     |
| `modificationDate`     | `<meta name="pdflapas-modification-date">` | `/ModDate` (`D:YYYYMMDDHHmmSSZ`)      | `xmp:ModifyDate`     |

- **Only what the deck sets.** PptxGenJS fills every property with its own name when the caller sets
  none; those values brand the file rather than describe it, so `toHtml()` writes no element for a property
  the deck leaves unset, and the PDF has no entry for it.
- **Subject is `description`.** HTML has no subject meta name; `description` is its free-form summary of
  the page, which is what a PDF Subject holds, and krilla writes the same value to both Subject and
  `dc:description`.
- **Company and revision are custom Info keys.** A PDF has no standard field for either; ISO 32000-1
  14.3.3 allows other keys in the Info dictionary, and `/Company` and `/Revision` are the names
  `pdfinfo -custom` lists them under. XMP has no standard property for them and krilla (0.8) writes no
  custom XMP, so neither renderer writes them to XMP. LibreOffice's PDF export of the PptxGenJS `.pptx`
  writes neither, so the visual reference has none.
- **The title is read as `document.title`:** ASCII whitespace stripped and collapsed.
- **Creator and Producer are `PdfLapas` by default.** PowerPoint's Save as PDF names itself in both (`Microsoft®
PowerPoint® for Microsoft 365`), so both renderers write `PDF_PRODUCER` (`@pdflapas/model`; the Rust
  `PRODUCER` in `crates/pdf-core/src/document_info.rs` is checked against it) as `/Creator` and `/Producer`
  of every PDF that sets no `pdflapas-creator` or `pdflapas-producer`. It carries no version, so a release
  does not change every PDF's bytes.
- **Dates only when the deck sets them.** PowerPoint writes `/CreationDate` and `/ModDate`; neither
  renderer does unless the document has `pdflapas-creation-date` or `pdflapas-modification-date`, so the same
  deck gives the same Info dictionary on every run, and the same bytes from either renderer. Their content is UTC as
  `Date.prototype.toISOString()` writes it, `YYYY-MM-DDTHH:mm:ss.sssZ` (the milliseconds optional); any
  other form, an offset included, is an error in both renderers. The PDF dates are UTC to the second,
  `D:YYYYMMDDHHmmSSZ`, so they do not depend on the time zone of the machine that renders. With one date,
  both renderers write it as both `/CreationDate` and `/ModDate` (krilla has a single date for both).
  Chromium's own dates are in the superseded dictionary only.
- **Each renderer writes the same Info dictionary.** WASM sets krilla's metadata (Info dictionary and XMP
  packet) from a version 2 document; when it has a company, a revision or two different dates,
  `crates/pdf-core/src/document_info.rs` appends an incremental update (ISO 32000-1 7.5.6) whose Info
  dictionary holds every entry, and replaces krilla's `xmp:ModifyDate` in place with the modification date.
  Chromium writes `/Title` from `<title>` and its own Creator, Producer and dates; the Puppeteer renderer
  appends an incremental update (`packages/puppeteer/src/pdfInfo.ts`) whose Info dictionary replaces
  Chromium's with the title, the meta tags of any HTML it prints and the Creator and Producer. It writes no
  XMP packet, as Chromium writes none.
- **Completion adds none of them**: a hand-written document without them gives a PDF whose Info holds
  only the Creator and Producer.

## Slide

`div.slide-container#slide-N` is one page: `position: relative`, `overflow: hidden`, the page size from
the stylesheet. Children are the slide's objects in model order, which is also paint order.

N is the slide's number in the deck, from 1. A hidden slide is not written, so the numbers can skip one:
a deck whose second slide is hidden has `#slide-1` and `#slide-3`. A slide link (`href="#slide-N"` and
`data-slide="N"` on the linked element) jumps to the page of the container `#slide-N`. With no such
container (the target is hidden) the PDF gets no link there: Chromium writes none for the dangling
anchor, and the WASM reader reports it through `warnings()`. A container without an `id` takes its
position as its number; any other `id` than `slide-<n>` is an error. `data-hidden` (written before
hidden slides were left out) is accepted and ignored.

## Slide objects

Every object is one absolutely positioned element with class `slide-element` plus a kind class, and
`data-object-name`. The common box comes from `applyObjectStyle` (`render/style.ts:55`):

| CSS / attribute    | Value                                                                      |
| ------------------ | -------------------------------------------------------------------------- |
| `left`, `top`      | object x, y in px                                                          |
| `width`, `height`  | object size in px; omitted when the model has none                         |
| `transform`        | `rotate(<deg>deg) scaleX(-1) scaleY(-1)`, the parts that apply, in order   |
| `transform-origin` | always `center`                                                            |
| `opacity`          | object opacity, omitted at 1                                               |
| `background-color` | fill color, `transparent` when the fill is hidden; omitted with no fill    |
| `border-*`         | the line, for objects without SVG geometry (`border-style: none` if none)  |
| `box-shadow`       | `[inset ]<x>px <y>px <blur>px <color>`, for objects without SVG geometry   |
| `filter`           | `drop-shadow(<x>px <y>px <deviation>px <color>)`, a picture's outer shadow |

A shadow's `<x>`, `<y>` (`box-shadow`, `drop-shadow()` on `svg.shape-svg` or `.slide-image`, a run's `text-shadow`) are in the
box's own space, under its `transform`, as CSS reads them; every renderer turns and flips them with the box.
A `drop-shadow()`'s length is the Gaussian's standard deviation, as CSS reads it: half the `<blur>` a `box-shadow`
or `text-shadow` states for the same shadow (#840). `normalizeShadow` sets the blur from the target's measured
Gaussian (`outerShadowSigmaPerBlur`: blurRad / 3 in PowerPoint, blurRad / 2 in LibreOffice).
PptxGenJS writes an outer shadow with `rotWithShape="0"`, cast in slide space, so `normalizeShadow` writes its
offset turned back by the object's rotation and flips (#624).

| Model kind       | Element                                                                      |
| ---------------- | ---------------------------------------------------------------------------- |
| `text`           | `div.slide-element.slide-text`, with `data-shape` and an SVG when it has one |
| `shape`          | `div.slide-element.slide-shape` (`a` when linked)                            |
| `image`          | `div.slide-element.slide-image` (`a` when linked)                            |
| `table`          | `div.slide-element.slide-table-container`                                    |
| `chart`          | `div.slide-element.slide-chart`                                              |
| `chartExtension` | `div.slide-element.slide-chart`                                              |
| `component`      | `div.slide-element.slide-component`                                          |

There is no media, notes or master element: the model has no such kinds.

### PDF comments

`data-pdf-comment` on a `.slide-element` holds its review comments (`NormalizedObjectStyle.comments`), one
per line, the lines separated by a line feed (`&#10;` or a literal one); a line is never empty. Each line is
one PDF text annotation (a sticky note, `/Subtype /Text`, `/Name /Comment`) whose `/Contents` is the line
and whose `/Rect` is the object's box on its page. It draws nothing on the page: viewers show an icon at
the box's top left corner and list the comments in their comments panel. The blackline's `inline` style
puts each change there (`@pdflapas/diff`, `docs/USAGE.md`).

```html
<div class="slide-element slide-shape" data-object-name="Box" data-pdf-comment='slide 1: shape "Box" moved (96, 288) -> (480, 288) px&#10;slide 1: shape "Box": style.fill.color "#4472C4" -> "#70AD47"' …>…</div>
```

- **Chromium** writes no annotation from HTML, so the Puppeteer renderer reads each commented object's
  laid-out bounds on its slide container (a turned object: the bounds of its turned box) and appends the
  annotations to the PDF in an incremental update (`packages/puppeteer/src/pdfComments.ts`), last, after
  the other updates. The update is deterministic: coordinates rounded to 1/100 pt, `/Contents` a UTF-16BE
  hex string, no date and no author.
- **PDFKit** writes each line with `doc.note()` over the object's box before its turn.
- **WASM (pdf-core)** reads the attribute and reports `PDF comments (data-pdf-comment) not written`
  through `warnings()` (an error under the default `onUnsupported: "error"`): its PDF writer has no text
  annotations yet.

### Spec ids

`data-spec-id` holds the core spec `id` (`docs/CORE.md`, Ids) of a `.slide-element`
(`NormalizedObjectStyle.id`), a `.text-paragraph` (`NormalizedTextParagraph.id`), a table `tr`
(`NormalizedTableRow.id`) or a `td` (`NormalizedTableCell.id`): a letter, then letters, digits, `_`, `.`, `:`,
`/` and `-`. It is written only when the node has one, so a deck without ids writes the same bytes, and no renderer
draws it; it lets a page's elements be found by their spec node.

### Text

```html
<div class="slide-element slide-text" style="…box…; padding; align-items; white-space; overflow-wrap; direction" data-object-name="Text 1" data-text-fit="none" data-text-direction="horizontal">
    <div class="text-content" style="width: 100%">
        <div
            class="text-paragraph"
            style="text-align; text-align-last; text-justify; direction; margin-top; margin-bottom; position; left; line-height; tab-size; padding-left; text-indent"
            data-line-baseline="14.4"
            data-tab-stops="96:left,192:right"
            data-bullet-level="0"
            data-bullet-type="bullet"
            data-bullet-indent="27"
            data-bullet-start="1"
        >
            <span class="text-bullet" style="display: inline-block; width; font-family; font-size; color">•&nbsp;</span>
            <span class="text-run" lang="en-US" style="font-family; font-size; color; font-weight; font-style; text-decoration-*; …">text</span>
            <br /><a class="text-run" href="…" title="…" data-slide="2" data-soft-break-before="" style="…">linked text</a>
            <span class="text-run" lang="en-US" data-vertical-align="super" data-text-shadow="glow shadow" style="…">x</span>
        </div>
    </div>
</div>
```

`render/text.ts`. The box is a flex container: `align-items` is the vertical anchor (`flex-start`,
`center`, `flex-end`). Vertical text sets `writing-mode` on `.text-content`: `sideways-rl` for `vertical`
(every glyph turned a quarter clockwise, the first line at the right), `sideways-lr` for `vertical270` (a quarter
counter-clockwise, read bottom to top, the first line at the left), each with `align-content` (`start`, `unsafe
center`, `unsafe end`) anchoring the lines across the box from the first line's side: lines wider than the box overflow
it from the anchor, half each side when centred and past the first line's side at the bottom, as PowerPoint and
LibreOffice draw them, where a block container's `align-content` without `unsafe` keeps them at the start.
`eastAsianVertical` (`eaVert`) is `vertical-rl` and `mongolianVertical` (`mongolianVert`) `vertical-lr`, the first line
at the right and at the left, both with the same `align-content` from that side: Latin glyphs lie a quarter clockwise and East Asian ones stand upright
(`text-orientation: mixed`, which centres every glyph's em box on the line, or `sideways` when the box holds no East
Asian text, which keeps the alphabetic baseline). With East Asian text a line's runs sit on Chromium's central baseline:
each run's baseline (ascent - descent) / 2 of its first installed face's line metrics (`hhea`, else `OS/2` typo) before
the line's middle, an upright glyph centred across (ascent - descent) / 2 of the face that draws it past that baseline and
its own baseline that face's `vhea` ascender below its pen. On a target that places such glyphs by their faces' win
metrics (the PowerPoint target), a run carries `position: relative; left: <x>px; top: <y>px`
(`NormalizedTextRun.verticalShift`): `left` moves its glyphs across the line to the page's right and `top` down the
line, from that central placement. A spaced line without East Asian text there carries `position: relative; left:
<x>px` too, from the alphabetic baseline (#867). Such a run's underline and strike lie on its faces' win baselines, not where `left`
and `top` take its glyphs: `data-decoration-left="<n>px"` (`verticalShift.decorationX`) moves its decorations across the
line from the central placement in place of `left`, and not down it, to the run's face's own win baseline. The renderer
moves the `data-underline-line-band` underlines of each laid-out line to the lowest of those runs' baselines, the one
furthest toward the under side, so they draw one band per line (#797); a struck upright run's `data-strike-band` is the
band of the face that draws it, about its own baseline. An italic run with `data-synthetic-italic` there also carries `data-italic-pivot="edge"`: each upright
glyph leans along the line, about its advance's left edge, not across it. An upright run's
`data-italic-pivot-offset="<n>px"` (`verticalShift.italicPivot`) is how far toward the over side the central placement
puts its glyphs' em boxes from the centre of its face's line pair: the drawing face's (ascent - descent) / 2 less the
run's face's (#797); omitted, none. Chromium's print step pivots there; pdf-core places the glyph by its faces' metrics
and only checks the length. `vertical-lr` with `text-orientation:
upright` is for `stacked` (one character per line in LibreOffice and pdf-core). Stacked text in columns, PowerPoint's
`wordArtVert`, is `stackedColumns` (`vertical-lr`, the first column at the left) or `stackedColumnsRightToLeft`
(`vertical-rl`, for `wordArtVertRtl`), both `text-orientation: upright` with `align-content` anchoring the columns
across the box (`start`, `unsafe center`, `unsafe end`: columns wider than the box overflow it from the anchor, as
PowerPoint draws them, where a block container's `align-content` keeps them at the start): a paragraph's `text-align` places each column's characters along it (`left` at the top), words wrap
whole to the next column and a word longer than a column is cut. Each character steps its face's line height (the
upright advance without vertical metrics: hhea ascender minus descender, or the OS/2 typo ones with USE_TYPO_METRICS)
plus its run's `letter-spacing` down the column, its baseline the line ascender below the advance's start. A run's
`line-height` is its cell across a column, `data-line-baseline` its part right of the baseline, and a column is as
wide as the largest of those parts plus the largest part left of it among the runs it holds, a hanging space's too, the
paragraph's last one also `data-mark-line-height` and `data-mark-baseline` when present (it holds the paragraph mark),
its characters centred across it; the paragraph's `line-height` is the narrowest run's, which every column
reaches. Normalization writes the target's cell into those values (`RenderingTargetProfile.stackedText`): in PowerPoint
a character's cell is 1.166 times its face's `winAscent + winDescent` at its size (times the line spacing multiple, or
the exact spacing), and the mark's is the mark face's at the last run's size; the
letter-spacing gains the cell less the line height, and the top `padding` gains the first run's room between the cell
less winDescent and the line ascender, which the bottom gives back, as PowerPoint puts the room above each glyph (where
the bottom inset is smaller than that room, the box has no bottom `padding` and `.text-content` is
`height: calc(100% + <n>px)`, the columns running n px past the padding edge);
each paragraph states it as `data-cell-room` (px a cell starts above its character's advance). A box whose text
holds U+FE0F or U+20E3, and a box that takes its slot later (8 slots, which the deck's text boxes take in turn),
PowerPoint stacks by glyph ink instead (#740), which normalization writes as runs of one character (with the variation
selector after it, if any): each one's `letter-spacing` makes its advance its face's room above (0.166 times its win
height), its glyph's ink (glyf yMax to yMin; none for a space) and the room below, and its `position: relative; top`
moves the glyph down the advance so its ink starts below the room above; a keycap is two runs, its emoji's `<svg>` and
its U+20E3's, a square without a base (Keycaps). A character its face lacks takes the room above, ink and room below
of the face it is drawn from; an emoji with U+FE0F the target measured (#745) takes the measured ink of PowerPoint's
image instead, its glyph centred on it, and its run's `font-family` lists the target's emoji face right after the run's
face, which Chromium and the WASM renderer take before their own emoji fallback (Noto Color Emoji) so they advance by
that face's metrics. Such a box has no `data-cell-room`, and a keycap's cell is its emoji's.
In columns the underline baseline is the left side of the horizontal advance of the column's widest underlined
character, which lies centred on the column (#769): a run's underline runs down each column from the cell top of its first character there to the cell foot of its
last one that is not a space, its band below that baseline (toward the column's left), and its strike goes across each
character's horizontal advance at that character's own baseline, spaces included, as PowerPoint draws them. A run's
`position: relative; top` moves its glyphs down their cells, not the cells: normalization writes a run of another size
or face than the box's first one down by its own room past the first run's (`data-cell-room`), and the underline keeps
to the cells. A paragraph's spaces lie across the columns: `margin-block-start` (in place of `margin-top`) before its
first column and `margin-block-end` (in place of `margin-bottom`) after its last, in the order the columns run. A
paragraph's `position: relative; left` moves its characters and their underline that far right across their columns
(negative: left), the columns staying where they are; with exact spacing PowerPoint centres a column's characters on
its natural width from where its step starts (#762). `data-wrap-shift` (px) moves the characters of every column of
the paragraph but its last that much further, as only its last column holds the mark (#779). A bulleted
paragraph in columns indents along them: `padding-inline-start` (in place of `padding-left`) is marL and `text-indent`
the hanging indent, so the marker starts marL + indent down the first column and the other columns at marL; the marker
is `inline-size` long (in place of `width`), where the first column's text starts after it (the hanging indent, or the
marker's cells where they reach further), its characters stepping the first run's cells with their `letter-spacing`,
on one line (`white-space: nowrap`), as PowerPoint draws them. The marker adds no column break: a first word longer
than the room left after it is cut where it reaches the first column's end, as any word longer than its column. Renderers read the direction from `data-text-direction`; the CSS is Chromium's layout of it. A box flipped one way only
(`flipH` or `flipV`, not both) sets `transform: scaleX(-1)` on `.text-content`, which mirrors the text back
about the middle of its text area: PowerPoint and LibreOffice flip the shape and the text area but never
mirror glyphs, so `flipH` text reads as unflipped and `flipV` text is turned 180 degrees. With `fit: resize` the
height becomes `min-height` and `height: auto`; only a model can state it, as the PptxGenJS API's `fit: "resize"`
and `autoFit` keep the stored size, like PowerPoint and LibreOffice (#971). With `fit: shrink` the box also states the shrink rule
(`PPTX_DEFAULTS.text.shrink`), LibreOffice's autofit levels (#970):
`data-text-fit-scales="1 0.9, 0.925 0.9, 0.85 0.9, 0.85 0.8, 0.775 0.8, 0.7 0.8, 0.625 0.8, 0.55 0.8, 0.475 0.8, 0.4 0.8, 0.325 0.8, 0.25 0.8"`
and `data-text-fit-tolerance="0.5"`. Each comma-separated level is a font scale and a spacing scale. While the
text overflows the box's inner size (its size less the `padding`) by more than the tolerance in px, a renderer
lays it out again at each level in turn, from the unscaled text, until one fits; the last level stays when none
does. At a level, a run or bullet `font-size` with a font scale below 1 becomes its size rounded to a whole pt,
times the font scale, rounded to a whole pt (at least 1pt). A paragraph's ratio is its largest run's new size
over its old one (the font scale without runs); its px `line-height` is multiplied by the ratio and the spacing
scale, its baseline shifts (`data-line-baseline`, `data-mark-baseline` and `data-break-baseline`) by the ratio,
at most the new line height, and its `margin-top` and `margin-bottom` by the spacing scale. A paragraph's
`data-text-fit-line` changes how its lines shrink, as LibreOffice shortens a spaced line (ImpEditEngine::CreateLines):
`fixed` (exact `lineSpacing`) multiplies the `line-height` by the spacing scale alone, and `fixed` and `bottom` (a
`lineSpacingMultiple` above 1) keep the part of the line below each baseline, times the ratio, at the new line's
bottom; `top <share>` (a `lineSpacingMultiple` below 1, `top 0.8`) keeps each baseline at most that share of the new
line height down. Absent, it is `top 1`, the rule above; toHtml() writes it only in a shrink box. Each scale is above 0
and at most 1 and the tolerance not negative; a reader rejects a shrink box without both. Each level lays the
text out again, so every renderer also rejects more than 20 levels (`MAX_TEXT_FIT_STEPS`). On the PowerPoint target a `fit: shrink`
box is written as `data-text-fit="none"`, as PowerPoint draws it at full size (#963). A soft break is a `<br>` before the run and
`data-soft-break-before` on it. A run is an `a` when it has a link, a `span` otherwise. Model values that
CSS cannot state exactly are `data-*` on the run: `data-vertical-align` (`sub`, `super`),
`data-text-shadow` (which `text-shadow` entry is the `glow` and which the `shadow`), `data-double-strike`
with `data-underline-style`, the decoration geometry (below), and `data-empty` on an empty run (its text is U+200B).
`text-decoration-color` is the underline's colour only: a strike (`line-through`, or `data-double-strike`) is
drawn solid (or double) in the run's `color`, as PowerPoint and LibreOffice draw it (OOXML's `<a:uFill>` is the
underline's alone). pdf-core and the PDFKit renderer read it so; Chromium, which gives every line of a box its one
`text-decoration-color` and style, gets the strike on a span of its own from the print step (Renderer workarounds).

**Underline and strike geometry.** Every renderer draws an underline and a strike from what the run states, never
its own pattern (#396, #397, #489). An underlined run (`underline` in `text-decoration-line`) states its band, top O
below the baseline and T tall, in em of its font size: `text-decoration-thickness: <T>em; text-underline-offset: <O>em;
text-decoration-skip-ink: none` (O is the model's `position` negated, so a band above the baseline has a negative O),
or, for a face whose font normalization did not read, `text-decoration-thickness: from-font; text-underline-position:
from-font; text-decoration-skip-ink: none`: the face's `post` band (underlineThickness tall, its top
underlinePosition below the baseline, the bold face's when bold). Without any of the three a renderer takes the `post`
band too. A struck run (`line-through`, or `data-double-strike`) states its band in `data-strike-band="<O>em <T>em"`,
the same two values in the same order; omitted, the face's OS/2 strikeout band (yStrikeoutSize tall, its top
yStrikeoutPosition above the baseline). A band thinner than 0.5px is drawn 0.5px thick. pdf-core rejects another
value or form of these properties and attributes, and the PDFKit renderer reports it.

The decoration around its band is `data-underline` (the underline) or `data-strike` (the strike): pieces separated by
spaces, each a length in thicknesses T measured down from the band's top P, so `line(0 1)`, the value when the
attribute is omitted, fills the band. `line(<top> <height>)` is a stripe from P + top·T, height·T tall;
`line(<top> <height> <on> <off> ...)` cuts it into dashes, on·T long and off·T apart in turn from the start of each
segment, the last one cut at the segment's end (an even count of lengths). `wave(<centre> <amplitude> <half> <w>px)`
is a wave stroked w px wide about the line P + centre·T: from the segment's start, cubic half-waves half·T long, each
with its first control point on its own start and its second at its middle, amplitude·T off the line, the first
toward the baseline (up) and the next ones alternating, as many as cover the segment (it runs past the end to finish
the last). `zigzag(<top> <height> <w>px)` is a zigzag of 45-degree slopes filling height·T from P + top·T, whose line
is w px tall (vertically), or w·T tall when w is written without `px`: with reach = height·T - w (at least w), whole half-waves of reach covering the segment,
from the top down first. A piece's numbers are plain CSS numbers, its `px` written with no space before it; a
height, dash, half-wave, stroke or zigzag line is at least 0.01 and an amplitude at least 0, so a segment never takes
more pieces than are worth drawing. The underline is drawn in `text-decoration-color` (the run's `color` without one), the strike
in the run's `color`.

A segment is a run's part on one line: from its first glyph's start to its last glyph's end there. With `data-strike-trim` (no value) on a struck run, its strike's segment on a
line the text wraps after (a soft wrap, not a line feed or the paragraph's end) ends before the spaces that hang past the line's end, at the line's last
other glyph; stacked in columns, each character keeps its strike. The PowerPoint target writes it on every struck run
(`RenderingTargetProfile.decoration.strikeTrim`, measured in target/powerpoint.ts). A dash pattern starts again with each segment. With `data-underline-line-band` the
underline's band is its line's: the bands of the line's runs that carry it, averaged by their segments' widths, so a
line mixing sizes or weights gets one band, its thickness rounded to the nearest multiple of the grid the attribute
states (`data-underline-line-band="0.16px"`, at least one step; empty, unrounded), and then each `line` piece's height
at that thickness rounded up to the grid, the piece keeping its edge at the band's foot when it reaches it (its top
plus its height at least 1) and its top otherwise, and the band's top on the grid, counted from the text
block's top (`.text-content`'s top, its right edge in a clockwise box, its left edge in a `vertical270` one) across the
line: the baseline's distance from the block's top and the band's offset below the baseline each rounded to whole
steps (#942); stacked in columns, off the grid. With `data-strike-grid="<grid>px"` on a struck run, its strike's band
top lies on that grid the same way (the PowerPoint target writes it on every struck run, its band's thickness rounded
about its centre); stacked in columns, off the grid. A run with `data-underline-east-asian="<pieces>"` (same syntax as
`data-underline`) draws those pieces instead on a line whose first run carrying `data-underline-line-band` has
`data-underline-east-asian-start` (its text starts with an East Asian character, spaces aside), their heights rounded
down, at least one step, keeping their tops; stacked in columns, on its own when it has that flag. pdf-core rejects
another value, and the PDFKit renderer reports it; stacked in columns (`stackedColumns`, `stackedColumnsRightToLeft`), its
column's: the band of the run with the column's widest underlined character among those that carry it, the first on
a tie. Then such an underline segment continues the one before it on its line, as
one segment, when both runs carry `data-underline-line-band`, the same `data-underline` and the same
`text-decoration-color`, sit on one baseline and touch, so a dash pattern or zigzag runs on across them.
A text box (`.slide-text`, `.table-cell-text`) with `data-decoration-shift="<x>px <y>px"`
(`NormalizedTextBox.decorationShift`) draws every underline and strike of its text x px along and y px across its
lines (right and down in a horizontal box) from where its glyphs put them, after their bands are on their grids. The
PowerPoint target writes it on a box whose text it moves by its stretch and that has underlined or struck text: minus
that move, as PowerPoint draws the bars where the unstretched text puts them (#942). pdf-core and the PDFKit renderer
read it; the Puppeteer renderer leaves the bars on the glyphs, within the stretch (1/600 in at most).

**Highlight band.** A highlighted run (`background-color`) may state the band its highlight fills in
`data-highlight-band="<O>em <T>em"` (`NormalizedTextRun.highlightBand`): the same two values as `data-strike-band`, its
top O below the baseline (above when negative) and T tall, in em of the run's font size, along each of its segments,
about the baseline its decorations take (`data-decoration-left` on an upright run). Every band of a box is drawn
before any of its glyphs, as PowerPoint draws them. Omitted, the highlight fills the run's line box as its face states it,
under the run's own glyphs. The PowerPoint target writes it on a `horizontal`, `eaVert` or `mongolianVert` line
(`RenderingTargetProfile.highlightBand`, measured in target/powerpoint.ts). On a horizontal line it writes each
highlighted run of a paragraph the same band, the furthest-reaching of theirs, in the run's own em and, on a raised or
lowered run, less its shift, so they draw one band about the line's baseline. A `stacked*` box takes none, which
pdf-core and Chromium's print step reject. pdf-core rejects the attribute on a run without `background-color` or in another
form, and the PDFKit renderer reports another form and draws the line box.

The rules behind these values are the target's (`RenderingTargetProfile.decoration`, target/libreoffice.ts and
target/powerpoint.ts): the LibreOffice target's bands come from the face's descent and each run keeps its own; the
PowerPoint target's are the face's `post` band and the OS/2 band of the face that draws the run (a fallback face's for
a stretch the run's face lacks, #798), read from the installed font per weight (or a `fontMetrics`
entry's `underline`, #391), with `data-underline-line-band="0.16px"`, each band's thickness rounded to its 1/600 in grid at the
run's size, and the line's averaged one again (a 10pt then a 30pt Arial run: 1.68pt, where the runs' 0.72 and 2.16
average 1.63), its pieces as written and rounded by the renderer at the line's thickness (a double underline's pieces
T/2 rounded up, its gap the rest of 2T, 0.72 + 1.20 + 0.72pt on a 12 then a 24pt run's line, or on a line starting
with East Asian text, `data-underline-east-asian`, 1.5T from the band's top, its pieces T/2 rounded down and the second
T down;
`heavy`'s 1.5T rounded up, #794). Chromium draws a run's decorations itself, in the page
(Renderer workarounds), when each of them states its band in em; a run with a `from-font` band keeps Chromium's own
drawing (its explicit thickness at least 1px, its double gap 1px, its wave at least 5px tall).

A run holds text, or text and **word spans**: `<span style="letter-spacing: 1.35293px;">Lorem</span>`, a
`span` with no class, no other attribute than `data-pieces` (below) and no other CSS, whose only child is text with
no space or tab.
The spaces and tabs between words stay bare text in the run, so the run's text content is the run's text,
in reading order, except a stretch of spaces with a `letter-spacing` of its own (`spaceCharacterSpacing`:
on the PowerPoint target, the spaces a kern pair such as Arial's " T" starts on, or that end off its grid), which is a span of the
same form whose text is those spaces. A span's `letter-spacing` replaces the run's for its characters; the
run's applies to its bare text. A run with word spans has one per word (`wordCharacterSpacing`, the run's
text split at spaces and tabs) and is never `data-empty`; a reader rejects any other element in a run. A word
may be several word spans side by side, one per piece (on the PowerPoint target, each kern pair's left
character is a piece of its own, so the pair moves only the glyphs after it): nothing separates them, so they
add no line break opportunity, and a reader lays them out as one word.

A word of several pieces may instead be **one word span with `data-pieces`** (`NormalizedTextRun.devicePieces`: on
the PowerPoint target with `glyphPositions: "device"`, its default, where each glyph inside a word steps its 600 dpi device width,
#699, and a word is often a piece per glyph or two):
`<span style="letter-spacing: 0.051658px;" data-pieces="1:0.038722 3:-0.00002 6:0.093012">adipiscing</span>`. Each
space-separated `<code points>:<letter-spacing>` is a piece: that many code points of the span's text (a character
reference counts as the one it stands for, a break marker as one), at that `letter-spacing` in px, a CSS number
without its unit. The pieces cover the text exactly, in order, each of at least one code point. The span's own
`letter-spacing` is the pieces' mean (weighted by code points, to 1e-6 px), which a reader of the attribute ignores
and a browser draws, so the word keeps its width there. A reader draws the span exactly as the word spans it stands
for, side by side, one per piece with the piece's text and `letter-spacing`; the Puppeteer print step writes them so
(Renderer workarounds). The text stays one word in the document, to read and diff, and the HTML a quarter of the size of
a span per piece. The WASM renderer and PDFKit draw a line's pieces in one PDF text object (WASM: one `TJ` with the
pieces' offsets), so text extraction sees whole words; Chromium prints each piece as a text object of its own, since CSS
has no per-glyph offset, and `pdftotext` may split or reorder words drawn twice (under a `text-shadow`), right to left or
beside a raised or lowered run (#773).

**Keycaps** (`NormalizedTextRun.keycap`, measured against PowerPoint's PDF export of synthetic decks). PowerPoint
draws a keycap emoji with U+FE0F (`1️⃣`, `#️⃣`, `*️⃣`: 0-9, `#` or `*`, U+FE0F, U+20E3) as one outline glyph in
the text colour, whatever the run's face: a square ring around the base character in a semibold face. The
PowerPoint target cuts each one into a run of its own whose only child is this element (lengths in em of the
run's `font-size`; `top` = `size` − `descent`):

```html
<svg class="keycap" viewBox="0 <-top> <advance> <size>" style="width: <advance>em; height: <size>em; margin: <-top>em 0 <-descent>em;">
    <rect x="<left + stroke/2>" y="<stroke/2 - top>" width="<size - stroke>" height="<size - stroke>" fill="none" stroke="currentColor" stroke-width="<stroke>"></rect>
    <text x="<left + size/2>" y="<-rise>" font-family='"Segoe UI"' font-weight="600" font-size="0.702" text-anchor="middle" fill="currentColor">1</text>
</svg>
```

The viewBox's y = 0 is the run's baseline. The keycap is `advance` wide (on the PowerPoint target its emoji
font's 2812/2048 em, rounded to the [advance grid](#text)); its ring's outer square is `size` on a side,
`stroke` thick, starts `left` after the keycap and ends `descent` below the baseline; the base character, the
`<text>`'s only content, is centred on the ring with its baseline `rise` above the run's, in one
`font-family`, a numeric `font-weight` and a `font-size` in em. The margins leave the element no height, so
the line box is the text's, as PowerPoint's is. In vertical text the `<svg>` also gets `writing-mode: horizontal-tb`
(its `<text>` would otherwise run down the line) and other margins (#741):

- On a turned line (`vertical`, `vertical270`, `eastAsianVertical` and `mongolianVertical`), where PowerPoint keeps the
  keycap whole, `transform: rotate(90deg)` (`rotate(-90deg)` in `vertical270`) turns it with the Latin glyphs. Its margins
  are `<a>em <right>em <a>em <left>em`: `a` = (`advance` − `size`) / 2 on each side along the line, so it advances
  `advance`, and across it `under` = `size`/2 − `descent` − `advance`/2 on the side under the glyphs (left when turned
  clockwise) and −`advance` − `under` over them, so the ring's middle lies as far over the baseline as on a horizontal
  line and the element adds no width. With East Asian text, where Chromium centres each glyph's em box on the line,
  `under` is −`advance`/2, which centres the `<svg>`.
- Upright in a stacked column (`stacked`, `stackedColumns`, `stackedColumnsRightToLeft`), its margins are
  `0 <-advance/2>em <letter-spacing>px <-advance/2>em` and it has `letter-spacing: 0`: the ring's `size` down the column
  then the run's `letter-spacing` (the cell's room), as a character steps its cell, centred across the column. In a box
  stacked by glyph ink (#740) PowerPoint draws the emoji and then its U+20E3, a square, as two glyphs down the column,
  which a column's end may part: the emoji's run (its text the base and U+FE0F) and then a run of U+20E3 alone, whose
  `<svg>` holds the square as its ring and no `<text>` (`NormalizedKeycap.base` omitted: `size` on a side, `stroke`
  thick, `descent` 0, centred on `advance`); each run's `letter-spacing` and `top` put the room above its ring and below
  it. A keycap breaks a column as a letter of its word does: no break before or after it, and a word longer than its
  column is cut where it reaches the end, between the emoji and its square too:

```html
<svg class="keycap" viewBox="0 <-size> <advance> <size>" style="width: <advance>em; height: <size>em; margin: 0 <-advance/2>em <letter-spacing>px <-advance/2>em; writing-mode: horizontal-tb; letter-spacing: 0;">
    <rect x="<(advance - size + stroke)/2>" y="<stroke/2 - size>" width="<size - stroke>" height="<size - stroke>" fill="none" stroke="currentColor" stroke-width="<stroke>"></rect>
</svg>
```

The run's text content is the base character; the class
means the base, U+FE0F and U+20E3 (U+20E3 alone without a `<text>`). A reader requires the run's only child to be this
element, exactly these attributes and CSS properties, and every length the element states twice (the viewBox and the
CSS size, the ring's corner and size, the `<text>`'s x, the margins and a stacked keycap's run `letter-spacing`) to
agree, and a keycap without a base only in a stacked column. Chromium draws the SVG; the WASM renderer draws the ring
and the base at the same places; PDFKit draws only the base character in the run's face and reports it.
The LibreOffice target writes no keycap: its run keeps the sequence as text.

The rendering target (`PuppeteerGenPowerPoint`, `PuppeteerGenLibreOffice`, or the `target` option) is not
written as a document-level value: each difference is on the element it changes, so a reader of the HTML
and the WASM renderer follow it without knowing the target. Today that is `font-kerning: none` on a run
the PowerPoint target draws unkerned (under 12pt, with `charSpacing`, or kerned from the face's `kern` table
through its `letter-spacing` instead of the renderer's GPOS), a paragraph's
`data-line-baseline`, which the PowerPoint target sets from its fonts' ascent and descent, and a run's
`letter-spacing`, which on the PowerPoint target also carries the rounding of its glyph advances to
PowerPoint's 0.125pt grid, so its lines break where PowerPoint's do, and
U+2060 WORD JOINER in run text between `)`, `]`, `}`, `%`, `.`, `,`, `;`, `:`, `!` or `?` and a following `(`, `[` or `{`, where
PowerPoint has no line break and UAX #14 has one. Renderers draw it as nothing, give it no
`letter-spacing`, and still break there when the word alone overflows its line (`overflow-wrap`). The print
step wraps each joiner, this one and the non-breaking hyphen's below, in a `visibility: hidden` span, so
Chromium keeps it out of the PDF's text.
Around Han text the PowerPoint target writes more, by the run's `lang`
(`RENDERING_TARGETS.powerpoint.hangingMarks` and `breaksAroundHanPunctuation`). In every run it writes
U+200B ZERO WIDTH SPACE between a Han character and an ASCII `"` on either side, where PowerPoint breaks and
UAX #14 does not. In a Chinese or Japanese run (`zh`, `ja`) it also writes U+200B before a `“` or `‘` after a Han
character and between two `—`, and U+2060 WORD JOINER before a `—` after any other character. A closing mark
that PowerPoint hangs past the line's end (in `zh` `）》」”，、。：？！；』】〕),.;:!?]}`, in `ja` `，。`,
unless another one or a dash follows) becomes a run of its own whose `letter-spacing` cancels its advance,
followed by a run of one U+3000 IDEOGRAPHIC SPACE whose `letter-spacing` makes it as wide as the mark was.
Mid-line the pair is as wide as the mark; at a line's end the U+3000 hangs as preserved white space does
under `white-space: pre-wrap`, so the mark is drawn past the edge, as in PowerPoint. In any other run
(`en-US`, PptxGenJS's default, `ko`) it writes U+200B on either side of full-width punctuation next to a Han
character, and on either side of CJK punctuation next to anything but white space (digits, Latin letters, ASCII
punctuation), where PowerPoint breaks and UAX #14 does not. U+200B and U+3000 are in the text
a PDF reader extracts.

**Justification.** A justified paragraph (`text-align: justify`) on the PowerPoint target also states
`text-justify: inter-word`: each line but the last and those ending in a soft break reaches the right edge by
widening its spaces (U+0020 and U+00A0, CSS's word separators) by the same amount, every other character keeps
its advance, and a line without a space stays at its start, as PowerPoint justifies. The spaces a paragraph starts
with are not widened: they keep their advance, and the first line's other spaces take its slack. Without it the renderer's
`auto` applies, which in Chromium (and in LibreOffice) also widens each Han character. `text-align-last: justify`
(the only value, on a justified paragraph only) widens the last line and those ending in a soft break too: the core
spec's `alignLast`, which a flow sets on the first part of a split justified paragraph, whose last line is not the
paragraph's. The WASM renderer justifies at spaces either way; Chromium has no `text-justify`, so the print step does
it (see [Renderer workarounds](#renderer-workarounds)).

**Fallback faces.** On the PowerPoint target a run's (and its bullet's) `font-family` lists, after the face,
the faces PowerPoint draws a character in when the face lacks it, the first that has it:
`"Calibri", "Arial", "Cambria Math", "Segoe UI Symbol", "MS Gothic", "Yu Gothic", "Microsoft JhengHei",
"Microsoft YaHei", "Malgun Gothic"` for Calibri, without the face itself (`RENDERING_TARGETS.powerpoint`
`fallbackFaces` and `eastAsianFallback`, measured against PowerPoint's PDF export of a synthetic deck). Where
PowerPoint keeps an East Asian character in the face of the one before it, or draws an emoji from Segoe UI Emoji,
the run is cut and that stretch lists its face first (normalize/fallback.ts), so a renderer that takes the first
face with the character draws what PowerPoint does. A face that maps a cluster as written comes before an earlier
one that maps only a canonically equivalent form (CSS Fonts 4 cluster matching): ≮ in an Arial run is Cambria Math's
≮, not Arial's < and U+0338, as PowerPoint draws it (#947); the WASM and PDFKit renderers follow it, Chromium draws
the decomposition in the earlier face. Both renderers try them in order, then their own fallbacks: Chromium the print step's list and
fontconfig, the WASM renderer `family_stack`'s (the face of the run's `lang`, DejaVu Sans, Liberation Sans,
Noto Sans CJK JP). These are Microsoft fonts PdfLapas cannot ship: where one is not installed (the visual
image has none), it is skipped, and a character falls to the next face or to the renderer's own fallback.
Arial's metric alias, Liberation Sans, stands in for it in both renderers. PowerPoint draws a character followed by U+FE0F
from the run's face when the face has it (a keycap's "1", "☺️" in Arial), in the run's colour, so on this target that
U+FE0F is written as U+FE0E (text presentation, `selectsFaceText`), and both renderers draw the text glyph.

**Line start faces.** PowerPoint keeps an East Asian character in the face of the one before it across a
wrap, but at the start of each wrapped line it picks again, as after a space: the first linked East Asian face
with the character, which it then keeps while that face has the next ones (#721). Which characters start a
line is known only after layout, so on the PowerPoint target (`picksFallbackAtLineStart`) a paragraph has
`data-line-start-faces` listing, for each character a line could start at, the faces PowerPoint would draw from
there where they differ from the runs' own: `data-line-start-faces='5 3 "MS Gothic", 12 1 "MS Gothic" 2 "Yu Gothic"'`.
Each entry, separated by `, `, is a code point offset into the paragraph's run text (a keycap or empty run counts
none, the U+200B and U+2060 the target writes count one each), then one or more `<length> "<face>"` pairs, the
CSS family name quoted as in `font-family`, covering that many code points from it. A pair may end in a shift,
` <left>px <top>px`: in a turned box placed by its faces' win metrics, an upright glyph of that face lies where its
own metrics put it, not where those of the face its run draws do (#825), so its characters move that far right
and down past their run's place (`5 1 "MS Gothic" 6.92px -6.2px`). A renderer draws a line that
starts at an entry's offset with each pair's face first among its run's fallback faces, moved by its shift, for
no further than that line, and lays the paragraph out again when that moves a break (both renderers stop after 4 layouts, in
the last one's breaks). It reads the line starts after placing the tab stops, which can move a break. The
attribute is omitted when no line start would change a face, and on LibreOffice. Stacked text has none: there
PowerPoint draws each character in the first linked face that has it (#756), so normalization does already.

On the LibreOffice target the list is the faces LibreOffice draws such a character in, in the visual image, by the
run face's generic family (fontconfig's serif and monospace lists, every other face sans-serif) and the run's
`lang` (`RENDERING_TARGETS.libreoffice.genericFallback`, #289): `"Arial", "DejaVu Sans", "Noto Sans CJK SC"` for
Arial, `"Times New Roman", "DejaVu Serif", "DejaVu Sans", "Noto Serif CJK SC"` for Times New Roman, `"Courier New",
"DejaVu Sans Mono", "DejaVu Sans", "Noto Sans Mono CJK SC"` for Courier New, with the region TC, HK, JP or KR for a
Chinese, Japanese or Korean `lang` (HK is always `Noto Sans CJK HK`). LibreOffice draws an emoji the face lacks
from Noto Color Emoji even where DejaVu Sans has it (❤ ✔ ⚠), so the run is cut around each emoji and that stretch
lists `"Noto Color Emoji"` first after the face. Since the list names every face, Chromium, the WASM renderer and
PDFKit draw the same face LibreOffice does (PDFKit draws no color emoji); a face missing on the machine falls to the
renderer's own fallback. A run face with no font at all is drawn in the family's DejaVu face, as LibreOffice
substitutes it.

**Non-breaking hyphen.** PowerPoint draws U+2011 with the face's U+002D glyph, even in a face with a U+2011
glyph of its own. On the PowerPoint target a run whose text holds U+2011 has
`data-non-breaking-hyphen="hyphen-minus"`; the text keeps U+2011. LibreOffice draws it with the face's U+2010
glyph where the face lacks U+2011, as HarfBuzz does, and from the next face that has U+2010 where it lacks that
too; on the LibreOffice target the value is `hyphen`. Every renderer draws it as U+002D (`hyphen-minus`) or U+2010
(`hyphen`) followed by U+2060 WORD JOINER, so it takes the hyphen the HTML says and still allows no line break: the
print step rewrites the run's text (word spans included), since Chromium picks a face per character before
shaping, and the WASM renderer and PDFKit do the same when they read the run. Its `letter-spacing` (the advance
grid) is computed with U+002D's advance.

A bold or italic run whose face has no bold or italic style is drawn with a synthetic one. The LibreOffice
target writes how on the run: `data-synthetic-bold` (on a bold run) is the width of the stroke drawn
around the filled glyphs as a fraction of the font size, `0.03333333333333333` (1/30), and `data-synthetic-italic` (on an
italic run) is the shear to the right per unit of height above the baseline, `0.3462535606`; the PowerPoint target
writes `0.0286` (its stroke, measured in its PDF export) and `0.3333333333333333` (1/3, from the `1 0 0.3333 1` text
matrices of its PDF export). Omitted,
the renderer uses the browser's: Chromium strokes with 1/32 of the font size and shears by 0.25 (14
degrees), measured in its PDF output, and the WASM renderer draws the same. Chromium ignores `data-synthetic-bold`, so
only the WASM renderer follows the targets' stroke. It follows `data-synthetic-italic` for East Asian characters only
(Renderer workarounds): in a horizontal box each is sheared by it about the baseline, and an upright glyph of a
`data-italic-pivot="edge"` run (the PowerPoint target's shear, 1/3, in an `eastAsianVertical` or `mongolianVertical` box,
[Text](#text)) is leaned along the line by it about the glyph's advance's left edge, in both renderers; other characters
keep its own 0.25.
Both are numbers; the bold width is not negative, and `data-italic-pivot` takes only `edge`.

**The advance grid** (`RENDERING_TARGETS.powerpoint.advanceGridPt`, measured against PowerPoint's PDF export of
synthetic decks). PowerPoint lays an unkerned run out at each glyph's hmtx advance at the font size rounded to
0.125pt, and keeps a word on a line while the rounded widths up to its end are no wider than the line (the box
less its insets, floored to 0.125pt; the PowerPoint target writes the floor's remainder into the end inset,
`wrapWidthGridPt`): exactly as wide fits, 0.125pt wider wraps, and trailing spaces do not count. A kerned run
adds each `kern` table pair rounded to 0.005pt (`kernGridPt`), so a line PowerPoint wraps is at least 0.005pt
wider than its line, whether it starts on the 0.125pt grid or off it. When the face's advances are known, the
PowerPoint target therefore puts each word of a run in a word span whose `letter-spacing` makes the word end where
PowerPoint's does, and gives the run the `letter-spacing` of its spaces. Chromium (at the print step's `zoom` of 8) rounds each inline item's width up to a break unit, 1/512 px (Blink's
LayoutUnit, 1/64 px, at that zoom), and Chromium, the WASM renderer and PDFKit keep a line while its width is at most
the available width floored to a break unit plus one, so:

- each word ends at the rounded width of the run up to its end, in px, floored to a break unit (the run's sums
  start again after a tab), less 1/32 unit and 1/1024 unit per character per px of font size, so that the width
  rounded up is that unit through Chromium's shaped advances (up to 0.00087 unit per character per px of size wider
  than the font's);
- each stretch of spaces is its rounded width rounded up to a break unit, less the same.

A line then starts within a break unit of PowerPoint's start and ends at most a unit before PowerPoint's end, so
the fit test keeps every line PowerPoint keeps and wraps every line PowerPoint wraps (0.005pt is 3.4 units).
`letter-spacing` values are rounded to 10⁻⁶ px. A run of one word and
no space carries the word's value on the run and has no word span.

Every line of a paragraph is `line-height` tall with its baseline `data-line-baseline` px below its top,
except two lines whose baseline may sit elsewhere in the same height: the paragraph's last line, at
`data-mark-baseline` px, and a line that ends in a soft break (the line before a `<br>`), at
`data-break-baseline` px. A line that wraps keeps `data-line-baseline`. Each attribute is omitted when it
equals `data-line-baseline`; the LibreOffice target never writes them. The PowerPoint target writes them
when the paragraph mark or a soft break, which PowerPoint sets in the theme font (the mark in a table
cell: the cell's font, which PptxGenJS writes on it) at the size of the last run and of the run before
the break, changes the line's largest ascent or descent: 18pt Arial with the
default theme (Calibri) has `data-line-baseline="23.337"` and `data-mark-baseline="22.650"`, so a
one-line paragraph sits 0.5pt higher and a wrapped one keeps its first lines in place. A renderer moves
only the glyphs of those lines (and the bullet, on a paragraph's first line); line breaks and the
paragraph's height do not change. Vertical text keeps `data-line-baseline` on every line.

A horizontal paragraph may carry `data-baseline-grid="<n>px"`, a step above 0 (the PowerPoint target writes
`0.16px`, 1/600 in): each line's baseline goes on that grid counted from the text block's top (the `.text-content`
top), at its line top's distance from the block's top plus its own baseline (`data-line-baseline`,
`data-mark-baseline` or `data-break-baseline`) rounded to the nearest step, a half step to the lower one. The
baselines are then unrounded: 12pt at 1.15 lines (16.56px, 103.5 steps) puts the first baseline at 16.64px below
the block's top and the line 22.08px below it at 38.72px (242 steps from 241.5). Lines, breaks and the paragraph's
height do not change; a renderer moves only each line's glyphs (and the bullet, on a first line), as PowerPoint
rounds each line on its own (#826). Without it each baseline is where its attribute puts it.

**Line extents.** PowerPoint sets each line's baseline from the faces drawn on that line, not the paragraph's
(#754): a wrapped Arial line holding MS Gothic fallback characters sits 0.24pt lower at 14pt, and only that line. On
the PowerPoint target a horizontal single- or closer-spaced paragraph whose characters reach different heights
carries `data-line-extents`: stretches of its code points (counted as for `data-line-start-faces`), each
`<length> <ascent> <descent>`, how far that many characters reach above and below the baseline in px (their drawing
face's single-spaced extents), separated by `, `. `data-mark-extent` and `data-break-extent`, each `<ascent>
<descent>`, are the paragraph mark's, which the last line also holds, and a soft break's, which the line it ends
holds; `data-line-baselines` lists `<ascent> <descent> <baseline>` entries separated by `, `. A face picked again at a line
start reaches as far as that face on its line (an Arial line of 这 starting with MS Gothic's 是 sits 0.24pt lower at
14pt): where one would reach elsewhere than the stretches of the characters it covers, the paragraph also carries
`data-line-start-extents`, `<ascent> <descent>` for each `<length> "<face>"` pair of `data-line-start-faces` in
order, separated by `, `. A renderer gives each
line the `<baseline>` of the entry whose ascent and descent are the largest of the stretches the line holds (and of
the mark and break extents where it holds them; on a line that starts at a `data-line-start-faces` entry, the pairs'
extents over the characters they draw and the stretches over the rest), in place of `data-line-baseline`,
`data-mark-baseline` or `data-break-baseline`, then puts it on `data-baseline-grid` as those, and keeps those where no
entry matches.
`data-line-extents='12 18.11 4.25, 3 19.21 3.14' data-mark-extent="18.29 4.36" data-line-baselines='18.11 4.25
18.11, …'`. A shrink level moves each `<baseline>` as it moves `data-mark-baseline`.

### Shape

```html
<div class="slide-element slide-shape" style="…box without fill, line or shadow…" data-object-name="Shape 0" data-shape="rect">
    <svg class="shape-svg" viewBox="0 0 W H" width="100%" height="100%" preserveAspectRatio="none" style="overflow: visible; filter: drop-shadow(…)" data-line-begin-arrow="oval" data-line-end-arrow="triangle">
        <defs>
            <marker id="line-head-…" markerUnits="userSpaceOnUse" orient="auto-start-reverse" overflow="visible"><path d="…" fill="…" /></marker>
        </defs>
        <rect|ellipse|path|g class="shape-geometry" fill="…" stroke="…" stroke-width="…" vector-effect="non-scaling-stroke" stroke-dasharray="…" marker-start="url(#…)" marker-end="url(#…)" />
    </svg>
</div>
```

`render/shape.ts`. Fill, line and shadow live on the SVG, not in CSS. Geometry: `rect` with `rx`/`ry`,
`ellipse`, a `path` for lines (`M 0 0 L W H`, or `M 0 H L W 0` when inverse) and preset or custom paths
(`d`, optional `transform`). A multi-face preset is a `g` with one `path.shape-face` per face and a
`path.shape-outline` that carries the stroke. A face's `fill` is final: `toHtml()` shades it with
`PPTX_DEFAULTS.shape.faceShading`, and `data-fill-modifier` only names the shading, which renderers do not
apply again (#43).
Arrow heads are markers whose id spells out the color and path, so equal heads share one id.

A text object with a shape is a `.slide-text` with `data-shape` whose first child is the same
`svg.shape-svg`, drawn behind `.text-content`; the box itself then has no fill, border or shadow. The
stylesheet gives every `.slide-text` `overflow: visible`: PptxGenJS writes no clip, so text that does not fit
is drawn past the box from its anchor, and a shape's outline and line heads reach past it, as in PowerPoint.

### Image

```html
<div class="slide-element slide-image" role="img" aria-label="alt" style="…box…; border-radius: 50%?" data-object-name="Image 0">
    <div class="slide-image-frame" style="width: 100%; height: 100%; overflow: hidden; position: relative; border-radius: 50%?">
        <img class="slide-image-content" data-image-sizing="stretch|contain|cover|crop" alt="alt" src="data:…" style="display: block; opacity; position; left; top; width; height; object-fit: fill" />
    </div>
</div>
```

`render/image.ts`. `stretch` fills the frame (`width: 100%; height: 100%`). `contain`/`cover` place the
image at the model's box (`left`, `top`, `width`, `height`); `crop` places it at `-offsetX`, `-offsetY`
with the full scaled size, and the frame clips.

A picture's outer shadow is `filter: drop-shadow(<x>px <y>px <deviation>px <color>)` on the `.slide-image`:
cast by what the box draws, the picture's alpha within its frame, as PowerPoint casts it (measured against
PowerPoint's PDF export of synthetic decks: a cut-out PNG casts its outline, a 50% alpha one a shadow of half the
strength, an opaque one its box). `<deviation>` is the Gaussian's standard deviation, as CSS reads
`drop-shadow()`: half the `<blur>` a `box-shadow` would state. The renderers cast a raster picture's shadow from
its alpha channel (PNG, GIF, WebP; JPEG is opaque) and an SVG picture's from its box. A `box-shadow` on a
`.slide-image` (hand-written HTML) casts the box, as CSS draws it; a box with both is invalid.

A picture's inner shadow (`addImage` with `shadow: { type: "inner" }`, the one inner shadow PptxGenJS 4.0.1
writes well-formed, as `<a:innerShdw>`) is `box-shadow: inset <x>px <y>px <blur>px <color>` on the
`.slide-image`, and only the PowerPoint target writes it (LibreOffice draws none). It is drawn over the
picture, inside the box and its `border-radius`: the outside of the box, moved by `<x>`, `<y>`, blurred by a
Gaussian of standard deviation `<blur> / 2` (CSS), in `<color>`. So `<x>`, `<y>` point away from the
DrawingML `dir`, as PowerPoint darkens the inside edges `dir` points to, and `<blur>` is 2/3 of `blurRad`, as
PowerPoint's edge is a Gaussian of `blurRad / 3` (`normalizeShadow`). `<x>`, `<y>` are in the picture's own
space, as CSS's are: the shadow turns and flips with the picture's `transform`, as PowerPoint's does. That is not CSS's order, which paints an
inset shadow under the content; the print step moves it over the picture (Renderer workarounds). An inset
`box-shadow` on any other object, and `data-shadow-inset` on `svg.shape-svg` or a `.text-run`, is an inner
shadow no renderer draws: `addShape` and `addText` reject one (PptxGenJS writes it as malformed XML,
`<a:innerShdw>` closed by `</a:outerShdw>`, and LibreOffice then draws none of the slide), the print step
throws on hand-written HTML with one, and the WASM renderer reports `inner shadow not rendered`.

### Table

```html
<div class="slide-element slide-table-container" style="…box…" data-object-name="Table 0">
    <table class="slide-table" style="width; height; table-layout: fixed; border-collapse: collapse; border-spacing: 0px">
        <colgroup>
            <col style="width: 408px" />
        </colgroup>
        <tr style="height">
            <td colspan="1" rowspan="1" style="padding: 0px; overflow: hidden; position: relative; vertical-align; background-color; border-top; border-right; border-bottom; border-left">
                <div class="table-cell-text" style="display: flex; box-sizing: border-box; position: absolute; inset: 0px | width: 100%; overflow: hidden; …text box…">
                    <!-- .text-content as for text -->
                </div>
            </td>
        </tr>
    </table>
</div>
```

`render/table.ts`. A cell's text box is the text renderer's output on `.table-cell-text`, in flow
(`width: 100%`), so a row's `height` is a minimum and the row grows to its text as in PowerPoint and
LibreOffice; only vertical text in a row with a height fills the cell (`position: absolute; inset: 0px`). Its
`data-text-fit` is always `none`: PptxGenJS writes a bare `<a:bodyPr/>` in a cell, whatever `fit`, `shrinkText` or
`autoFit` say, and both renderers refuse another value. The `td` itself has `padding: 0px`, since the
margins are the `.table-cell-text` padding; the WASM renderer refuses another value. In a row sized to its content (no row or table
height), the cell's `padding` also holds the table's `contentRowSlack`: on the bottom for top text, half on
each side for middle, on the top for bottom, so the row is that much taller than its text and margins and the
text sits where the anchor puts it. A row a merged cell (`rowspan`) ends in has no `height` on its `tr`: each of its
cells' `.table-cell-text` carries it as `min-height`, so Chromium gives that row, and not the others the cell
spans, what the merged cell lacks, as PowerPoint does. The WASM renderer reads the row's height back as the
largest `min-height`. Borders are
`<width>px <solid|dashed> <color>` per side, `transparent` when hidden. A renderer strokes them as PowerPoint
and LibreOffice do: each grid edge once, however many cells share it (the wider side wins, as in CSS's collapsing
border model, and on a tie the first cell in document order), and each run of edges along a grid line with the
same width, color and dash array as one line of exactly that width, centred on the grid line, with square caps
when solid and butt caps when dashed. A row never has more cells than the `colgroup` has columns:
normalization drops the cells beyond the grid, as PowerPoint does (docs/DEFAULTS.md). Pagination happens in
normalization (`normalize/table/pagination.ts`), so a paginated table is already several slides.

### Charts

```html
<div class="slide-element slide-chart" role="img" aria-label="alt" style="…box…; overflow: hidden" data-object-name="Chart 0">
    <svg width="100%" height="100%" viewBox="0 0 W H" …>…</svg>
</div>
```

`render/chart.ts:373-387`. The SVG is an opaque subtree (ECharts output, the 3D bar renderer, or a
`chartExtension`'s caller SVG). Its ids are prefixed with the object name; it may not reference external
resources. Its class names are deterministic after #66. The chart options are not in the HTML.

### Components

```html
<div class="slide-element slide-component" data-component-type="fixture/progress" data-component-version="1" style="…box…; position: absolute; overflow: hidden" data-object-name="Component 0">…the component's markup…</div>
```

`render/component.ts`. The content is whatever the registered definition rendered; its `props` are not
in the HTML. Component images are resolved to `data:` URIs like slide images. The WASM reader lays the
content out with Blitz and draws [a subset](#parsing-wasm) of it; Puppeteer prints any content.

## Renderer workarounds

Chromium needs declarations that LibreOffice does not to print what LibreOffice draws. They are not deck
content: each is derived from a value the profile states once, so it lives outside the markup, either in
the shared stylesheet (driven by profile classes and attributes) or in the Puppeteer print step,
`printHtml(html)` (`packages/puppeteer/src/printWorkarounds.ts`). The print step reads only attributes and
raw `style` text, never layout, so it is a pure string transform: the Puppeteer renderer passes its output
to `setContent`, before fonts are awaited, shrink-to-fit and `page.pdf()`. It adds declarations and
attributes inside start tags, an empty box for a picture's inner shadow and a span for the strike of an underlined run, writes a word span with `data-pieces` as a span per piece, and leaves every other byte as it was; the same input gives the same output,
and HTML outside the profile gets only the print zoom, on its `<body>` when it writes that out (else on
`<html>`, so it must write out one of them): on `<html>` the zoom would reach the `@page` box, which
inherits from the root, and Chromium would multiply the page margins and margin boxes by it.
Opening the HTML in a browser shows the stylesheet rules but not the print step; open `printHtml(html)`
(`@pdflapas/puppeteer`, re-exported by `@pdflapas/pptxgenjs`) to see what Chromium prints, at 12.5% page
zoom to undo the print zoom. Its additions are outside the profile, so it is for Chromium only. A parser
of this profile never sees either.

| Workaround               | Derived from                                                                                                                                                                                               | Where it lives                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Monolithic slide         | `div.slide-container`                                                                                                                                                                                      | Print step: `contain: size`, which its set size leaves as it is, so Chromium does not move a line whose box crosses the page's end onto the next slide's page, where the slide's clip hides it (#966)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Line-box strut           | `line-height` on `.text-paragraph`                                                                                                                                                                         | Stylesheet: `.text-paragraph { font-size: 0 }` and `.text-run, .text-bullet { line-height: 0 }`, so each line is exactly `line-height` tall, baseline centred                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Baseline shift           | `line-height` and `data-line-baseline` on a horizontal paragraph                                                                                                                                           | Print step: `position: relative; top: <baseline - strut baseline>px`, the baseline rounded to `data-baseline-grid` when present, read from the raw `style` attribute at full precision; the strut baseline is half the `line-height` floored to a whole px of the PRINT_ZOOM layout, where Chromium puts it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Run box seat             | `line-height` on a horizontal paragraph shorter than its runs' ascent less descent                                                                                                                         | In the page, before and at each shrink-to-fit level: Chromium puts a run's or bullet's 0-height box (line-height 0) at its glyphs' middle, (ascent - descent) / 2 above the baseline, out of a shorter line, which it grows (#977); a probe measures that middle per font, and the paragraph's runs and bullets take `vertical-align: -<x>px` and the paragraph's `top` moves up by x, x the middle of their boxes' span on the 1/64 px layout grid, so the boxes sit inside the strut and the glyphs stay                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Line raise               | `data-mark-baseline`, `data-break-baseline`, `data-baseline-grid`, `data-line-extents`                                                                                                                     | In the page, after shrink-to-fit, as only layout tells which characters are on the line: the line's glyphs (and the bullet, on a first line) in `span`s with `position: relative; top: <that baseline - data-line-baseline>px` (with `data-baseline-grid`: each line whose grid-rounded baseline is not where the print step put it, by the difference), a keycap's `<svg>` given that `position` and `top` itself                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Mark column              | `data-mark-line-height`                                                                                                                                                                                    | In the page: an empty `span` with that `line-height` at the paragraph's end, which widens its last column about the central baseline                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Wrap shift               | `data-wrap-shift`                                                                                                                                                                                          | In the page, after shrink-to-fit, as only layout tells which characters are in the paragraph's last column: the glyphs of its other columns in `span`s with `position: relative; left: <data-wrap-shift>px`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Stacked keycap           | an `svg.keycap` in a `stackedColumns` or `stackedColumnsRightToLeft` box                                                                                                                                   | Print step: the `<svg>` absolutely positioned where it lay, its run padded at its inline end by the `<svg>`'s `height` and `margin-bottom` around a hidden U+2060, since Chromium starts a column before or after an atomic inline even beside a U+2060; the keycap then breaks a column as a letter of its word does (#744)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Stacked marker           | a `.text-bullet` in a `stackedColumns` or `stackedColumnsRightToLeft` box                                                                                                                                  | Print step: `display: inline` with a `margin-inline-end` that keeps its `inline-size` down the column, since Chromium starts a column after an inline-block; the first word then breaks in the first column where it reaches its end (#749)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Stacked step             | a `.text-run` in a `stackedColumns` or `stackedColumnsRightToLeft` box                                                                                                                                     | Print step: Chromium steps an upright character by its face's ascent and descent each rounded to a print device pixel; the run and its word spans take the difference from the face's line height (canvas metrics at 2048px) in their `letter-spacing`, so a column ends where the line heights add up (#759)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Line start faces         | `data-line-start-faces` on a horizontal or turned paragraph                                                                                                                                                | In the page, after shrink-to-fit, as only layout tells which character starts a line: the characters each listed line start's faces cover, to that line's end, in `span`s with `font-family: <face>, <the run's list>`, read again until the line starts stop moving (at most 4 times)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Inter-word               | `text-justify: inter-word` on a horizontal LTR paragraph                                                                                                                                                   | In the page, after the line raise, as only layout tells which characters are on a line: the paragraph laid out `text-align: left`, which moves no break, and each line CSS justifies that has a space wrapped in `span`s with the `word-spacing` that takes its last character to the right edge (less one LayoutUnit per space and one more, as the line breaker rounds each piece up), the paragraph's leading spaces outside them, since Chromium has no `text-justify` and its `auto` widens Han characters                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Word pieces              | `data-pieces` on a word span                                                                                                                                                                               | Print step: the span replaced by a word span per piece, side by side, each with the piece's `letter-spacing` and its source text, since CSS has one `letter-spacing` per element; the result is byte for byte the HTML with a span per piece                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Print zoom               | `PRINT_ZOOM` (8) in `printWorkarounds.ts`, not a profile value                                                                                                                                             | Print step: `zoom: 8` on `<html>`, and `page.pdf({ scale: 1 / 8 })` scales it back, since Chromium paints text baselines and SVG roots on whole device px: 1/8 CSS px instead of 1 px (issue #49). Every layout read in the page (shrink-to-fit, image sizes) is in CSS px either way                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Paper size               | the `@page` `size`                                                                                                                                                                                         | Print step: `page.pdf({ preferCSSPageSize: true })` prints on the `@page` size; with only `width`/`height` Chromium rounds the paper up and centres the page on it at a whole CSS px, moving everything up to 0.75pt (an 8.2646 x 11.695in page)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Print snap               | `left`, `top` and `transform` of the object around `svg.shape-svg`                                                                                                                                         | Print step: `transform: translate(…)` on the svg, undoing Chromium's snap of SVG roots to a whole device px (1/8 CSS px under the print zoom) in print (issue #42), in the object's pre-transform space                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Dash rewrite             | `stroke-dasharray` that starts with a zero-length dash                                                                                                                                                     | Print step: the same pattern shifted by `stroke-dashoffset`, since Chromium's PDF keeps the zero-length dash and poppler paints it as a hairline                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Text outline             | `border-color`, `border-width`, `border-style` on `.slide-text`                                                                                                                                            | Print step: `border-style: none; outline: <width>px <style> <color>; outline-offset: -<width / 2>px`, since DrawingML centres a text box's line on its edge and measures the inset from the edge, while a CSS border lies inside the box and moves the text                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Glyph shadow             | an outer `box-shadow` on a `.slide-text` with no fill and no line                                                                                                                                          | Print step: `box-shadow: none`, since the profile casts a text box's shadow from what it draws, here its glyphs alone, which its runs' `text-shadow` draws, and Chromium would cast the whole box (#626)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Fill shadow              | an outer `box-shadow` on a `.slide-text` whose `background-color` is `rgba()`                                                                                                                              | Print step: the shadow's color at the fill's alpha times its own, and a layer behind the runs, clipped to the box, that casts that shadow inside the box at its offset and blur, under the fill: the profile casts a text box's shadow from what it draws, under it, and Chromium casts the whole box at full strength, under the box only (#626, #639)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Translucent glyph shadow | an outer `box-shadow` on a `.slide-text` whose `background-color` is `rgba()`, or a `drop-shadow()` on its `svg.shape-svg` whose first filled geometry is `rgba()`                                         | Print step: an empty `.print-glyph-shadow` behind the fill, laid out as the box lays out its text, moved by the shadow's offset, blurred and filtered to the shadow's color; once the text has settled, Chromium's print stage copies the box's `.text-content` (and its decoration lines) into it. The filter weighs each glyph by `1 - a` under the fill and `1` past it, and divides the blurred result by `1 - F`, the fill's share `s` times the fill blurred, so that under the fill's share it adds up to the profile's shadow, tinted by the fill under it and plain past it; the fill is a flood of a plain box, or a shape's svg geometry drawn by an `feImage`; a filtered layer prints as an image, so the copy writes no text (#724, #839)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Font fallback            | the faces in `font-family` on `.text-run` and `.text-bullet`                                                                                                                                               | Print step: appends, after the last face, `"Carlito", "Noto Sans", Arial, "Liberation Sans", sans-serif` to a Calibri face, `"Caladea", Arial, "Liberation Sans", sans-serif` to a Cambria face, `Arial, "Liberation Sans", sans-serif` to any other, since Chromium does not apply LibreOffice's Microsoft-font substitutions; before fonts are awaited                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Table offset             | the first row's top and first column's left `border-*` widths                                                                                                                                              | Print step: `position: relative; left/top: -<widest / 2>px` on `table.slide-table`, since DrawingML centres borders on the grid and Chromium collapses the outer half of those borders inside the table                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Border stroke            | the `border-*` and `data-border-*-dash-array` of each `td`                                                                                                                                                 | In the page, after shrink-to-fit, as only layout tells where the rows end: `border-color: transparent` on each `td`, so the layout keeps the border widths, and an `svg` after the table with one stroked `path` per run of edges on the cells' edges, measured from the first grid line, which is drawn on the object's corner (the table offset centres only the widest border there), each dash its own subpath. Chromium fills a CSS border as a box floored to whole device px (a 0.5pt border prints 0.47pt high), which viewers anti-alias to a pale line, and prints a dashed SVG stroke as filled outlines                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Inner shadow             | `box-shadow: inset …` on `.slide-image`                                                                                                                                                                    | Print step: `box-shadow: none` on the `.slide-image` and, as its last child, an empty `div` with `position: absolute; inset: 0; border-radius: inherit; box-shadow: inset …`, since Chromium paints an inset shadow under the box's content, where the picture hides it. On any other object, or `data-shadow-inset` on a shape or run, the print step throws                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Strike colour            | `text-decoration-line: underline line-through` on a `.text-run` whose underline or strike band is the font's                                                                                               | Print step: the run keeps `underline` (in `text-decoration-color`, its style back from `data-underline-style` under `data-double-strike`) and its content goes in a `span` with `text-decoration-line: line-through; text-decoration-style: solid` (`double` under `data-double-strike`) and the run's `text-decoration-thickness`, so the strike takes the text colour, since CSS gives every line of one box the same colour and style (#470)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Decoration               | the em bands (`text-underline-offset` and `text-decoration-thickness` in em, `data-strike-band`), `data-underline`, `data-strike`, `data-underline-line-band` and `text-decoration-color` of a `.text-run` | Print step: on a run each of whose decorations states its band in em, `text-decoration-line: none` and `data-print-decoration="<the lines>"`, so Chromium draws none (its double, wavy and thick underlines are its own, one band per run, #396). In the page, last, as only layout tells where a run's lines and baseline are: each segment's band from its baseline (a probe in the run's font gives the baseline's place in the text's client rect), the bands of a line averaged under `data-underline-line-band`, and the pieces drawn as filled and stroked paths into one `svg` (`position: absolute; overflow: visible`) appended to the text box, measured in its CSS px with transforms set aside, so it turns with the box. In a `vertical` or `vertical270` box, whose glyphs lie turned a quarter clockwise, a segment runs down its text's rects and its band lies left of the baseline, on the glyphs' under side, drawn in a group turned a quarter clockwise (#570). A stacked box (any `stacked*` direction) gets its `text-decoration-line` back (shortcut: a line down each column, where PowerPoint strikes each character across and draws the underline left of the column, and LibreOffice draws one character per line) |
| Upright decorations      | `data-decoration-left` on a `.text-run`                                                                                                                                                                    | Print step, in the Decoration workaround: moves the run's segments across the line from where its `left` put them, and back up the line by its `top` (#714)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Highlight band           | `data-highlight-band` and `background-color` on a `.text-run`                                                                                                                                              | Print step, in the Decoration workaround: `background-color: transparent` on the run, and its band drawn per segment, about its decorations' baseline, into a second `svg` inserted before the box's `.text-content`, so every band of the box lies under its glyphs, as PowerPoint draws them, not over the glyphs of the line before (#819)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Upright italic           | `data-italic-pivot="edge"` and `data-synthetic-italic` on a `.text-run`                                                                                                                                    | Print step: Chromium leans an upright glyph across the line, so each upright East Asian character of such a run goes in an inline-block, `font-synthesis-style: none`, sheared along the line by `data-synthetic-italic` about the left edge of its em box, which lies `data-italic-pivot-offset` toward the over side of the inline-block's centre less half an em (#714, #797). Shortcut: the inline-block is a break opportunity before and after the character, also where line breaking forbids one (a closing mark)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Horizontal italic        | `data-synthetic-italic` on a `.text-run` in a `horizontal` box                                                                                                                                             | Print step, once the text has settled and before the decorations: Chromium shears a synthetic italic by its own 0.25, so each East Asian character of such a run goes in an inline-block, `font-synthesis-style: none`, sheared by `data-synthetic-italic` about its baseline, found by a zero-size mark on it (#798). Shortcut: Latin characters in a face without an italic and table cells keep Chromium's 0.25, and the inline-block is a break opportunity before and after the character                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Cell inset               | each `td` side's collapsed width: its or the facing `border-*`                                                                                                                                             | Print step: on its `.table-cell-text`, `inset: -<top / 2>px …` (absolute) or `margin: -<top / 2>px …; width: calc(100% + <(left + right) / 2>px)` (in flow), since DrawingML measures cell margins from the grid line and Chromium from the inner half of the collapsed border, the wider of the two, which else grows a full row                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

Other Chromium-specific details that stay in the markup or stylesheet: `z-index: 0` stacking contexts
(stylesheet), the clamped `viewBox` with `height="1"` for zero-height lines and `width="1"` for zero-width ones (`render/shape.ts`), U+200B for
empty runs (`render/text.ts`), hidden by the stylesheet so no renderer prints a glyph that PDF text extraction
would read as a word. Each also states a profile value or is plain CSS layout, so none is a
second spelling.

## Parsing (WASM)

`Renderer::render_html` (`renderHtml` in `crates/pdf-wasm`, `WasmRenderer.render(document)` in
`@pdflapas/wasm`) reads versions 1 and 2 with a hand-written tokenizer, not a general HTML parser
(`crates/pdf-core/src/profile/`: `dom.rs` tokenizes, `style.rs` reads inline CSS, one file per object kind
maps the elements onto the `model.rs` structs the drawing code reads). It is the only input of the WASM
backend.

- **Version.** `<meta name="pdflapas-profile" content="2">` is required; a missing tag or another version
  is an error.
- **Markup is what the serializer writes.** Every element is closed by its own end tag, `/>` only ends void
  and SVG elements, attributes are not repeated, character references are `&amp; &lt; &gt; &quot; &apos;
&nbsp;` and numeric ones. HTML a browser would repair (a stray end tag, `<td>` outside `<tr>`, text
  between objects) is an error. Nesting depth does not recurse, so deep input cannot overflow the stack.
- **Only the profile.** Each element accepts the attributes and inline CSS properties this document lists
  for it and reads each value from its one place. The [renderer workarounds](#renderer-workarounds) are
  not in the profile, so they are errors too. Any other attribute, property, element, enumerated value or a
  repeated property is an error. Numbers are JSON numbers with their unit (`px`, `deg`, `in`); `NaN`,
  infinities and values outside `f32` are errors. `font-family` is one or more quoted families
  separated by `, ` (`"Calibri"`, or `"Calibri", "Arial"` with the target's fallback faces), as `toHtml()`
  writes it: a bare name such as `Arial` or `sans-serif` is an error, since those are the print step's. A run's `font-kerning` is `none`, `normal` or `auto`; `none` turns the font's `kern` feature off
  in the layout.
- **Embedded fonts are `data:` URIs.** `<style id="pdflapas-fonts">` holds only [`@font-face` rules](#embedded-fonts)
  in the form `toHtml()` writes; another property, a `src` that is not a base64 `data:font/woff2`, `data:font/woff`,
  `data:font/ttf` or `data:font/otf` URI, or a font the renderer cannot read is an error naming the family.
- **Images are `data:` URIs.** The parser fetches nothing; a path or URL in `src` is an error (`toHtml()`
  always inlines images). PNG, JPEG, GIF and WebP are recognized by their bytes, whatever the media type
  says, as browsers sniff them; an animated GIF or WebP draws its first frame, and a GIF whose first frame
  does not fill its logical screen is an error. `image/svg+xml` is read as the SVG subset below. Anything
  else is an error.
- **Chart SVG and SVG images are one strict subset.** A `.slide-chart` (from `addChart()` or
  `addChartEx()`) is drawn from its one `<svg>`, and an `image/svg+xml` picture from its decoded
  document, both read once as the subset ECharts, the 3D bar renderer, caller SVGs and common SVG files
  use: `g` (`opacity`, `clip-path`, `transform`, inherited paint and font), `defs` with `clipPath`
  (`path`, `rect`) and `linearGradient` (bounding-box `x1 y1 x2 y2`, `stop` with `offset`/`stop-color`),
  `path` (all SVG path commands), `rect` (`rx`/`ry`), `circle`, `ellipse`, `polygon`, `polyline`, `line`,
  and single-line `text` (`x`, `y`, `text-anchor`, `dominant-baseline` `auto`/`central`, `xml:space`,
  `paint-order: stroke` halos, one font family, `font-size` in px, `font-weight` normal/bold,
  `font-style` normal/italic), each shape and `text` taking `clip-path` and `transform` as a `g`
  around it would. Paints are `none`, `#rgb`, `#rrggbb`, `rgb()`/`rgba()`, the CSS named
  colors and `transparent`, or `url(#id)` (fill only), with `fill-opacity`, `fill-rule`,
  `stroke-opacity`, `stroke-width`, `stroke-linecap`, `stroke-linejoin`, `stroke-miterlimit`,
  `stroke-dasharray` and `opacity`, as attributes or in `style`; `currentColor` in `fill` or `stroke` is the
  element's `color` (black unless set; an inline `<svg>` inherits it from the HTML around it); transforms are lists of `matrix()`,
  `translate()`, `scale()`, `rotate()` (with an optional centre), `skewX()` and `skewY()`. `title`,
  `desc`, `metadata` and `id` draw nothing. A chart's `viewBox` maps `xMidYMid meet` into the box. An SVG
  image's document may start with a byte order mark, an XML declaration, comments and a
  `<!DOCTYPE svg …>` without an internal subset; its `<svg>` needs `xmlns="http://www.w3.org/2000/svg"`
  and is sized into the picture's rectangle as Chromium sizes an `<img>`: a `viewBox` maps by
  `preserveAspectRatio` (any alignment, `meet` or `slice`, or `none`) and ignores `width`/`height`;
  without one, px `width` and `height` stretch to the rectangle like a raster image, and without those
  its user units are px from the top-left. The drawing is clipped to the rectangle. zrender's
  `pointer-events` and `ecmeta_*`, `role`, `focusable`, `aria-*` and `data-*` (the 3D renderer's and
  MathJax's among them), and `vertical-align` in the root's `style` are accepted and have no effect. An inline
  `<svg>`'s `width` and `height` size its box, in any CSS unit (`ex` is the inherited font's x-height), and
  its `vertical-align` places it in the line. Any other element, attribute or value is an error naming the slide, the object and the
  element, never skipped: `<tspan>`, `<use>`, `<image>`, `<style>`, `href`, `url()` to anything but a
  local `#id`, filters, masks, patterns, radial gradients, units other than px and editor namespaces
  (`inkscape:*`, `sodipodi:*`) among them. An SVG image is never fetched from: an external reference is
  an error.
- **Components are laid out by Blitz** (the PDFKit renderer draws the same layout, from `@pdflapas/wasm`'s display
  list, [COMPONENTS.md](./COMPONENTS.md#pdfkit-backend)). A `div.slide-component` (the common box with
  `position: absolute`, `overflow: hidden`, `data-component-type` and `data-component-version`) keeps its
  markup verbatim; every component of the deck is laid out in one [Blitz](https://github.com/DioxusLabs/blitz)
  document (html5ever, Stylo, Taffy and parley) under the deck's `<style>`s, each in a `.slide-container` of its
  own, as Chromium cascades the deck. A component's own `<style>` therefore reaches the others too, as it does
  in Chromium. Blitz's boxes are drawn by pdf-core: a background color fills the border box (rounded by
  `border-radius`, elliptical corners included); a solid border is a ring, or a trapezoid per side when the
  side colors differ, and dashed, dotted and double borders, `box-shadow`, `linear-gradient()` and
  `radial-gradient()` backgrounds and 2D `transform`s are drawn as [COMPONENTS.md](./COMPONENTS.md#box-effects)
  describes; `overflow` other than `visible` clips to the padding box; `opacity` groups the box.
  Text is drawn in the face Blitz picked, at its pen position, through pdf-core's own text drawing, so it is
  real, extractable PDF text. What works: block, inline, `inline-block`, flexbox and grid layout; `padding`,
  `margin`, `gap`, `box-sizing`, `width`/`height` in any CSS unit; classes, ids, selectors and `<style>`;
  `font-family`, `font-size`, `font-weight`, `font-style`, `line-height`, `color`, `text-align` (`justify`
  widens the spaces of every line but the last and those a forced break ends, as Chromium does; `text-align-last`),
  `letter-spacing` (after every character, the last on a line too) and `word-spacing` (on every space), in any
  unit and negative, `white-space`, inline backgrounds; `display: none`, `visibility: hidden`. Font names resolve
  in the render's fonts with the metric aliases profile text uses (Calibri to Carlito, Arial to Liberation
  Sans, Times New Roman to Liberation Serif, Courier New to Liberation Mono, when the named face is not
  loaded), and `sans-serif` to the fallback chain. What is not drawn is an error naming the slide, the
  object, the component's type and version and the element or property, never skipped, even with
  `onUnsupported: "warn"`: an `<img>` whose `src` is not a base64 `data:` URI, an SVG (inline `<svg>` or an
  `<img>`'s) outside the SVG subset above ([COMPONENTS.md](./COMPONENTS.md#images-and-svg)); the elements `<canvas>`, `<video>`, `<audio>`, `<iframe>`,
  `<object>`, `<embed>`, `<picture>`, `<input>`, `<button>`, `<select>`, `<textarea>`, `<meter>`,
  `<progress>`, `<script>` and `<link>` (hidden or not); a `<math>` outside the MathML subset
  [COMPONENTS.md](./COMPONENTS.md#mathml) lists; the table features listed in
  [COMPONENTS.md](./COMPONENTS.md#tables); the box effects [COMPONENTS.md](./COMPONENTS.md#box-effects) lists as
  not drawn (`background-image` other than those gradients, 3D transforms, `box-shadow` and `transform` on an
  inline box); the properties `filter`, `backdrop-filter`, `mix-blend-mode`, `clip-path`, `mask-image`, `outline` and `text-shadow`;
  the text decoration and list features [COMPONENTS.md](./COMPONENTS.md#inline-and-lists) lists as not drawn
  (`text-underline-position`, `text-decoration-skip-ink` other than `auto`, `list-style-image`, `::marker`, other
  `list-style-type`s); CSS that would fetch, which the WASM renderer never does: `@font-face`, `@import` or `url(...)` in a component's `<style>`, in a `style` attribute or in the deck stylesheet; border styles other
  than `solid`, `dashed`, `dotted`, `double`, `inset` and `outset`; `border-radius` with border colors that differ per side, or
  with a dashed or dotted border; a border or `opacity` on an inline
  box; right-to-left text. Weights pick the regular or the bold face (600 and up), as SVG text does. For
  example:

    ```text
    invalid PdfLapas HTML: slide 1: object 'Badge': component 'test/filter' v1: CSS property 'filter' on <div> is not drawn by the WASM renderer: render this component with Puppeteer
    ```

- **Errors name the place.** Every error is prefixed `invalid PdfLapas HTML:` and names the slide, the object
  (its `data-object-name`, else `#<index>` on the slide) and the attribute or property; malformed markup
  names its byte offset. For example:

    ```text
    invalid PdfLapas HTML: slide 1: object 'Title': CSS property 'filter' on <div> is not in profile v2
    invalid PdfLapas HTML: profile version '3' in <meta name="pdflapas-profile"> is not supported (this renderer reads <meta name="pdflapas-profile" content="2">)
    invalid PdfLapas HTML: slide 2: object 'Table 0': row 1: cell 1: attribute 'rowspan' is missing
    invalid PdfLapas HTML: malformed HTML at byte 6488: </body> closes <p>
    ```

- **No PptxGenJS rules.** A value missing from the HTML is an error, never a default: the defaults are the
  [completion step](#completion)'s, in TypeScript. Multi-face presets keep the base fill only on their
  unshaded face; a hand-written preset whose every face is shaded has no base fill and is rejected (#43).

## Completion

`completeProfileHtml(html)` (`render/completion.ts`, exported from `@pdflapas/pptxgenjs/html`) fills the
values a hand-written or edited document may leave out, with the value PptxGenJS gives the same object
when its option is not set (`packages/pptxgenjs/src/defaults.ts`). It is pure, deterministic and
browser-safe (parse5, no DOM): it splices each missing value into the original string, so a document that
states everything, such as any `toHtml()` result, comes back byte for byte (`tests/htmlBytes.test.ts`
checks every pinned deck), and completing twice changes nothing. Values already in the document are kept;
`.slide-chart` and `.slide-component` subtrees are not touched. When it adds the stylesheet for the default
size, it also adds `<meta name="pdflapas-page-size" content="Screen 16:9 Landscape">`, so the completed
document states its whole page size.

It throws when the input is not a profile document: a non-string or empty input, no
`<meta name="pdflapas-profile">`, another version, an unknown page-size name without an `@page` rule,
or a `font-size` or `line-height` it needs for a line box that is not in px.

| Element                   | Value                                                | Default                                                                                               | From `PPTX_DEFAULTS`                                  |
| ------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| document                  | doctype                                              | `<!DOCTYPE html>` first                                                                               | (standards mode, [Document](#document))               |
| `<head>`                  | the shared stylesheet, when no `<style>` has `@page` | the stylesheet `toHtml()` writes, for the size `pdflapas-page-size` names, else Screen 16:9 Landscape | `presentation.layout` (`LAYOUT_16x9`)                 |
| `div.slide-container`     | `background-color`                                   | `#FFFFFF`                                                                                             | `slide.backgroundColor`                               |
| `.slide-text`             | `padding`                                            | `4.8…px 9.6…px 4.8…px 9.6…px` (0.05in 0.1in)                                                          | `text.marginIn`                                       |
|                           | `align-items`                                        | `center`                                                                                              | `text.valign` (`middle`)                              |
|                           | `white-space`, `overflow-wrap`                       | `pre-wrap`, `break-word`                                                                              | `text.wrap`                                           |
|                           | `data-text-fit`, `data-text-direction`               | `none`, `horizontal`                                                                                  | `text.fit`, `text.textDirection`                      |
|                           | `data-text-fit-*` on a `shrink` box                  | `scales` LibreOffice's 12 autofit levels, `tolerance` `0.5`                                           | `text.shrink`                                         |
| `.table-cell-text`        | as `.slide-text`, except `padding`                   | `4.8…px 9.6…px 4.8…px 9.6…px`                                                                         | `table.marginIn`                                      |
|                           | `align-items`                                        | `flex-start`                                                                                          | `table.valign` (`top`)                                |
| `.text-paragraph`         | `text-align`, `direction`                            | `left`, `ltr`                                                                                         | `text.align`, `text.rtlMode`                          |
|                           | `margin-top`, `margin-bottom`                        | `0px`                                                                                                 | (no `paraSpaceBefore`/`paraSpaceAfter`)               |
|                           | `tab-size`                                           | `96px`                                                                                                | `text.defaultTabStopIn`                               |
|                           | `line-height`                                        | 1.2 × the largest run `font-size` (after its own default)                                             | `text.singleLineEm`                                   |
|                           | `data-line-baseline`                                 | `line-height` − 0.2 × the largest run `font-size`                                                     | `text.lineDescentEm`                                  |
| `.text-run`               | `font-family`                                        | `"Calibri"`                                                                                           | `text.fontFace`                                       |
|                           | `font-size`                                          | `24px` (18pt); `16px` (12pt) in a table cell                                                          | `text.fontSizePt`, `table.fontSizePt`                 |
|                           | `color`                                              | `#000000`; `#0563C1` on `a.text-run`                                                                  | `text.color`, `table.color`, `theme.colors.hyperlink` |
|                           | `font-weight`, `font-style`                          | `normal`                                                                                              | `text.bold`, `text.italic`                            |
| `img.slide-image-content` | `data-image-sizing`                                  | `stretch`                                                                                             | (no `sizing` option)                                  |
|                           | `opacity`                                            | `1`                                                                                                   | `image.transparency`                                  |
| `td`                      | `padding`                                            | `0px` (the cell margin is the `.table-cell-text` padding)                                             | `table.marginIn` (on `.table-cell-text`)              |
|                           | `colspan`, `rowspan`                                 | `1`                                                                                                   | (no `colspan`/`rowspan`)                              |
|                           | `border-top`, `-right`, `-bottom`, `-left`           | `0px none transparent`                                                                                | `table.border.type` (`none`)                          |

**Required**: everything else the reader requires stays required, because it is the deck's content
rather than a default: `<meta name="pdflapas-profile" content="2">`; the element structure (`.text-content`,
`.slide-image-frame`, `<colgroup>`, `svg.shape-svg` with `<defs>` and `.shape-geometry`); each object's
`left` and `top`; a shape's `data-shape`, `viewBox` and geometry attributes (`fill`, `stroke`,
`stroke-width`, `rx`, `d`, …); an image's `src` as a `data:` URI and its box for `contain`, `cover` and
`crop`; column widths; bullets (`data-bullet-*` and the marker); and every optional value the profile
already omits at its default (`opacity` 1, no `transform`, …). The completion step adds only profile
values: layout CSS that `toHtml()` writes for Chromium (`.text-content { width: 100% }`, the image's
`width`/`height`) is not filled, so a document that leaves it out can look different in Puppeteer, which
prints what the HTML says. The cell's `padding: 0px` is filled: without it Chromium pads the cell with the
shared stylesheet's `.slide-table td` rule (the table margin, 4.8px 9.6px) on top of the `.table-cell-text`
padding, a row 9.6px taller than the table's own (#291), and the WASM renderer rejects a `td` whose `padding` is
not zero.

## Field mapping

Every model field has one row; `tests/htmlProfile.test.ts` reads this table and fails when a field of
`packages/model/src/types.ts` has no row, when a row names a field that no longer exists, or when a
status is not one of:

- **profile**: the value is recoverable from the HTML, where the row says.
- **gap**: lossy today; the row says why, with the code. After phase 2 only chart options and component
  props remain gaps: they stay an opaque subtree until phase 8.
- **not drawable**: the value does not change the drawing (already folded into another field, or
  provenance only).

Keys are `Type.field`. An anonymous object is named by its path (`NormalizedTextParagraph.lineBox`), a
union variant by its discriminant (`NormalizedSlideObject<text>`), an array element by `[]`. A row for an
object-valued field covers the field's presence; its own fields have their own rows.

### Presentation and slides

| Field                                   | Status       | HTML                                                                         |
| --------------------------------------- | ------------ | ---------------------------------------------------------------------------- |
| `NormalizedPresentation.version`        | not drawable | The model JSON's version (`MODEL_VERSION`); the profile has its own.         |
| `NormalizedPresentation.pageSize`       | profile      | Stylesheet `@page` and `.slide-container` size.                              |
| `PageSize.width`                        | profile      | `@page { size: <width>in … }`; `.slide-container { width: <width × 96>px }`. |
| `PageSize.height`                       | profile      | `@page { size: … <height>in }`; `.slide-container { height }`.               |
| `PageSize.name`                         | profile      | `<meta name="pdflapas-page-size" content="<name>">` in the head.             |
| `NormalizedPresentation.slides`         | profile      | One `div.slide-container#slide-N` per slide that is not hidden, in order.    |
| `NormalizedPresentation.metadata`       | profile      | The [document properties](#document-properties) in the head (version 2).     |
| `PresentationMetadata.title`            | profile      | `<title>`.                                                                   |
| `PresentationMetadata.author`           | profile      | `<meta name="author" content>`.                                              |
| `PresentationMetadata.subject`          | profile      | `<meta name="description" content>`.                                         |
| `PresentationMetadata.company`          | profile      | `<meta name="pdflapas-company" content>`.                                    |
| `PresentationMetadata.revision`         | profile      | `<meta name="pdflapas-revision" content>`.                                   |
| `PresentationMetadata.keywords`         | profile      | `<meta name="keywords" content>`.                                            |
| `PresentationMetadata.creator`          | profile      | `<meta name="pdflapas-creator" content>`.                                    |
| `PresentationMetadata.producer`         | profile      | `<meta name="pdflapas-producer" content>`.                                   |
| `PresentationMetadata.creationDate`     | profile      | `<meta name="pdflapas-creation-date" content>` (UTC ISO).                    |
| `PresentationMetadata.modificationDate` | profile      | `<meta name="pdflapas-modification-date" content>` (UTC ISO).                |
| `NormalizedSlide.background`            | profile      | `.slide-container` `background-color`.                                       |
| `NormalizedSlide.color`                 | profile      | `.slide-container` custom property `--slide-text-color` (verbatim).          |
| `NormalizedSlide.hidden`                | profile      | A hidden slide has no `.slide-container`; the others keep their number N.    |
| `NormalizedSlide.objects`               | profile      | The container's `.slide-element` children, in paint order.                   |

### Slide object variants

| Field                                           | Status  | HTML                                                                                     |
| ----------------------------------------------- | ------- | ---------------------------------------------------------------------------------------- |
| `NormalizedSlideObject<text>.kind`              | profile | Class `slide-text`.                                                                      |
| `NormalizedSlideObject<text>.style`             | profile | Common box on `.slide-text`; with a shape, fill, line and shadow move to the SVG.        |
| `NormalizedSlideObject<text>.text`              | profile | `.text-content` child.                                                                   |
| `NormalizedSlideObject<text>.shape`             | profile | `data-shape` on `.slide-text` and an `svg.shape-svg` first child.                        |
| `NormalizedSlideObject<shape>.kind`             | profile | Class `slide-shape`.                                                                     |
| `NormalizedSlideObject<shape>.style`            | profile | Box on `.slide-shape`; fill, line and shadow on the SVG.                                 |
| `NormalizedSlideObject<shape>.shape`            | profile | `data-shape` and the `svg.shape-svg` child.                                              |
| `NormalizedSlideObject<image>.kind`             | profile | Class `slide-image`.                                                                     |
| `NormalizedSlideObject<image>.style`            | profile | Common box on `.slide-image`.                                                            |
| `NormalizedSlideObject<image>.image`            | profile | `.slide-image-frame > img.slide-image-content`.                                          |
| `NormalizedSlideObject<table>.kind`             | profile | Class `slide-table-container`.                                                           |
| `NormalizedSlideObject<table>.style`            | profile | Common box on `.slide-table-container`.                                                  |
| `NormalizedSlideObject<table>.table`            | profile | `table.slide-table` child.                                                               |
| `NormalizedSlideObject<chart>.kind`             | profile | Class `slide-chart` (shared with `chartExtension`: both are an SVG subtree in the HTML). |
| `NormalizedSlideObject<chart>.style`            | profile | Common box on `.slide-chart`.                                                            |
| `NormalizedSlideObject<chart>.chart`            | gap     | Only the drawn SVG; see the `NormalizedChart` rows (`render/chart.ts:398-402`).          |
| `NormalizedSlideObject<chartExtension>.kind`    | profile | Class `slide-chart` (same as `chart`).                                                   |
| `NormalizedSlideObject<chartExtension>.style`   | profile | Common box on `.slide-chart`.                                                            |
| `NormalizedSlideObject<chartExtension>.svg`     | profile | The `svg` child (ids prefixed with the object name, `width`/`height` set to 100%).       |
| `NormalizedSlideObject<chartExtension>.altText` | profile | `aria-label` on `.slide-chart`, omitted when empty.                                      |
| `NormalizedSlideObject<component>.kind`         | profile | Class `slide-component`.                                                                 |
| `NormalizedSlideObject<component>.style`        | profile | Common box on `.slide-component`.                                                        |
| `NormalizedSlideObject<component>.component`    | profile | `data-component-*` and the rendered markup.                                              |
| `ComponentInput.type`                           | profile | `data-component-type`.                                                                   |
| `ComponentInput.version`                        | profile | `data-component-version`.                                                                |
| `ComponentInput.props`                          | gap     | Only the markup the definition rendered from them (`render/component.ts:11-21`).         |

### Object style

| Field                                | Status       | HTML                                                                                                                                                                        |
| ------------------------------------ | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NormalizedObjectStyle.geometry`     | profile      | `left`, `top`, `width`, `height` on the `.slide-element`.                                                                                                                   |
| `NormalizedGeometry.x`               | profile      | `left: <x>px`.                                                                                                                                                              |
| `NormalizedGeometry.y`               | profile      | `top: <y>px`.                                                                                                                                                               |
| `NormalizedGeometry.width`           | profile      | `width: <w>px`; omitted when undefined.                                                                                                                                     |
| `NormalizedGeometry.height`          | profile      | `height: <h>px`; `min-height` with `height: auto` for text with `fit: resize`.                                                                                              |
| `NormalizedObjectStyle.transform`    | profile      | `transform`, `opacity` (`transform-origin: center` always).                                                                                                                 |
| `NormalizedTransform.rotation`       | profile      | `transform: rotate(<deg>deg)`, omitted at 0.                                                                                                                                |
| `NormalizedTransform.flipH`          | profile      | `scaleX(-1)` in `transform`.                                                                                                                                                |
| `NormalizedTransform.flipV`          | profile      | `scaleY(-1)` in `transform`.                                                                                                                                                |
| `NormalizedTransform.opacity`        | profile      | `opacity`, omitted at 1.                                                                                                                                                    |
| `NormalizedObjectStyle.fill`         | profile      | `background-color` on the box; SVG `fill` on the geometry for shapes and text with a shape.                                                                                 |
| `NormalizedFill.visible`             | profile      | `background-color: transparent` or SVG `fill="none"` when false.                                                                                                            |
| `NormalizedFill.color`               | profile      | `background-color`, SVG `fill`; a table cell's `td` `background-color`.                                                                                                     |
| `NormalizedObjectStyle.line`         | profile      | SVG `stroke*` for shapes; `border-color`, `border-width`, `border-style` on other boxes.                                                                                    |
| `NormalizedLine.visible`             | profile      | SVG `stroke="none"`, `stroke-width="0"`; `border-style: none`.                                                                                                              |
| `NormalizedLine.color`               | profile      | SVG `stroke`; `border-color`; arrow marker `fill`.                                                                                                                          |
| `NormalizedLine.width`               | profile      | SVG `stroke-width` (px, `vector-effect="non-scaling-stroke"`); `border-width`.                                                                                              |
| `NormalizedLine.style`               | profile      | `border-style` on boxes; on SVG implied by `stroke-dasharray`.                                                                                                              |
| `NormalizedLine.dashArray`           | profile      | SVG `stroke-dasharray` on the element that draws the outline, verbatim (the print step [rewrites](#renderer-workarounds) a gap-first one); `data-line-dash-array` on a box. |
| `NormalizedLine.beginArrow`          | profile      | `data-line-begin-arrow` on the element that carries the line.                                                                                                               |
| `NormalizedLine.endArrow`            | profile      | `data-line-end-arrow` on the element that carries the line.                                                                                                                 |
| `NormalizedLine.beginHeadPath`       | profile      | `marker-start="url(#line-head-…)"`; the marker's `path d`.                                                                                                                  |
| `NormalizedLine.endHeadPath`         | profile      | `marker-end="url(#line-head-…)"`; the marker's `path d`.                                                                                                                    |
| `NormalizedObjectStyle.shadow`       | profile      | `box-shadow` on boxes; `filter: drop-shadow(…)` on `svg.shape-svg` and on `.slide-image` (blur doubled from its deviation).                                                 |
| `NormalizedShadow.visible`           | profile      | Presence of the `box-shadow`, `drop-shadow` or `text-shadow` entry.                                                                                                         |
| `NormalizedShadow.color`             | profile      | Last part of the shadow value (`rgba()`, as in the model).                                                                                                                  |
| `NormalizedShadow.blur`              | profile      | Third length of the shadow value, px.                                                                                                                                       |
| `NormalizedShadow.offsetX`           | profile      | First length of the shadow value, px.                                                                                                                                       |
| `NormalizedShadow.offsetY`           | profile      | Second length of the shadow value, px.                                                                                                                                      |
| `NormalizedShadow.inset`             | profile      | `inset` in a `.slide-image` `box-shadow` (Image); `data-shadow-inset` on a run or shape SVG, never drawn.                                                                   |
| `NormalizedObjectStyle.objectName`   | profile      | `data-object-name`.                                                                                                                                                         |
| `NormalizedObjectStyle.comments`     | profile      | `data-pdf-comment`, the lines joined by line feeds ([PDF comments](#pdf-comments)).                                                                                         |
| `NormalizedObjectStyle.allowOverlap` | not drawable | Read only by `layoutWarnings()` ([SNAPSHOTS.md](SNAPSHOTS.md#layout-warnings)): no `overlap` for the object.                                                                |
| `NormalizedObjectStyle.id`           | profile      | `data-spec-id` ([Spec ids](#spec-ids)); omitted when absent.                                                                                                                |

### Text

| Field                                                 | Status  | HTML                                                                                                                                       |
| ----------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `NormalizedTextBox.paragraphs`                        | profile | `div.text-paragraph` children of `.text-content`.                                                                                          |
| `NormalizedTextBox.margin`                            | profile | `padding: <top>px <right>px <bottom>px <left>px` on the box; a bottom below 0 as Text describes (stacked columns).                         |
| `NormalizedTextBox.verticalAlign`                     | profile | `align-items: flex-start\|center\|flex-end`; also `vertical-align` on a table cell's `td`.                                                 |
| `NormalizedTextBox.wrap`                              | profile | `white-space: pre-wrap\|pre` (and `overflow-wrap`).                                                                                        |
| `NormalizedTextBox.fit`                               | profile | `data-text-fit`; a `shrink` box adds its rule, `data-text-fit-scales` and `-tolerance`.                                                    |
| `NormalizedTextBox.direction`                         | profile | `data-text-direction` (plus `writing-mode`/`text-orientation` on `.text-content`).                                                         |
| `NormalizedTextBox.rtl`                               | profile | `direction: rtl\|ltr` on the box.                                                                                                          |
| `NormalizedTextBox.decorationShift`                   | profile | `data-decoration-shift` on the box.                                                                                                        |
| `NormalizedTextParagraph.runs`                        | profile | `.text-run` children (`span`, or `a` when linked).                                                                                         |
| `NormalizedTextParagraph.align`                       | profile | `text-align`.                                                                                                                              |
| `NormalizedTextParagraph.textJustify`                 | profile | `text-justify: inter-word` on the paragraph.                                                                                               |
| `NormalizedTextParagraph.alignLast`                   | profile | `text-align-last: justify` on the paragraph.                                                                                               |
| `NormalizedTextParagraph.rtl`                         | profile | `direction: rtl\|ltr` on the paragraph.                                                                                                    |
| `NormalizedTextParagraph.lineBox`                     | profile | `line-height` and `data-line-baseline` on the paragraph; the strut and the shift are [workarounds](#renderer-workarounds).                 |
| `NormalizedTextParagraph.lineBox.height`              | profile | `line-height: <height>px` on the paragraph.                                                                                                |
| `NormalizedTextParagraph.lineBox.baseline`            | profile | `data-line-baseline` on the paragraph (px from the line top), verbatim; the target decides it (`spacedLineBaseline`).                      |
| `NormalizedTextParagraph.lineBox.markBaseline`        | profile | `data-mark-baseline` on the paragraph (px from the last line's top), verbatim; omitted when absent.                                        |
| `NormalizedTextParagraph.lineBox.breakBaseline`       | profile | `data-break-baseline` on the paragraph (px from the top of a line ending in a soft break), verbatim; omitted when absent.                  |
| `NormalizedTextParagraph.lineBox.baselineGrid`        | profile | `data-baseline-grid` on the paragraph (px), verbatim; omitted when absent.                                                                 |
| `NormalizedTextParagraph.lineBox.markHeight`          | profile | `data-mark-line-height` on the paragraph (px, the mark's cell across its last stacked column), verbatim; omitted when absent.              |
| `NormalizedTextParagraph.lineBox.cellRoom`            | profile | `data-cell-room` on the paragraph (px a stacked cell starts above its character's advance), verbatim; omitted when absent.                 |
| `NormalizedTextParagraph.lineBox.columnShift`         | profile | `position: relative; left: <columnShift>px` on the paragraph (stacked columns); omitted when absent.                                       |
| `NormalizedTextParagraph.lineBox.wrapShift`           | profile | `data-wrap-shift` on the paragraph (px more on every stacked column but its last), verbatim; omitted when absent.                          |
| `NormalizedTextParagraph.lineBox.shrink`              | profile | `data-text-fit-line` on a shrink box's paragraph, how a shrink level moves its lines; omitted elsewhere and when absent.                   |
| `NormalizedTextParagraph.lineBox.shrink<fixed>.kind`  | profile | `data-text-fit-line="fixed"` on a shrink box's paragraph (exact `lineSpacing`); omitted elsewhere.                                         |
| `NormalizedTextParagraph.lineBox.shrink<bottom>.kind` | profile | `data-text-fit-line="bottom"` on a shrink box's paragraph (a `lineSpacingMultiple` above 1); omitted elsewhere.                            |
| `NormalizedTextParagraph.lineBox.shrink<top>.kind`    | profile | `data-text-fit-line="top <share>"` on a shrink box's paragraph (a `lineSpacingMultiple` below 1); omitted elsewhere.                       |
| `NormalizedTextParagraph.lineBox.shrink<top>.share`   | profile | The `<share>` of `data-text-fit-line="top <share>"`, verbatim.                                                                             |
| `NormalizedTextParagraph.spaceBefore`                 | profile | `margin-top` (stacked columns: `margin-block-start`); PowerPoint adds the previous paragraph's space after, `0px` on the first.            |
| `NormalizedTextParagraph.spaceAfter`                  | profile | `margin-bottom` (stacked: `margin-block-end`); `0px` on a box's last paragraph (PowerPoint: on all, below 0 where spaced text ends early). |
| `NormalizedTextParagraph.tabStops`                    | profile | `data-tab-stops="<position>:<alignment>,…"`, omitted when empty.                                                                           |
| `NormalizedTextParagraph.tabStops[].position`         | profile | `<position>` in `data-tab-stops`, px.                                                                                                      |
| `NormalizedTextParagraph.tabStops[].alignment`        | profile | `<alignment>` in `data-tab-stops`.                                                                                                         |
| `NormalizedTextParagraph.defaultTabStop`              | profile | `tab-size: <n>px`.                                                                                                                         |
| `NormalizedTextParagraph.lineStartFaces`              | profile | `data-line-start-faces` on the paragraph: each entry's `start` (code points), then its `faces`; omitted when empty.                        |
| `NormalizedLineStartFaces.start`                      | profile | Each `data-line-start-faces` entry's first number: the code point a line would start at, in the paragraph's run text.                      |
| `NormalizedLineStartFaces.faces`                      | profile | The entry's `<length> "<face>"` pairs, in order.                                                                                           |
| `NormalizedLineStartFaces.faces[].face`               | profile | The pair's quoted face, escaped as in `font-family`.                                                                                       |
| `NormalizedLineStartFaces.faces[].length`             | profile | The pair's number: how many code points from the last pair's end it covers.                                                                |
| `NormalizedLineStartFaces.faces[].shift`              | profile | The pair's ` <x>px <y>px` after its face, omitted when unshifted.                                                                          |
| `NormalizedLineStartFaces.faces[].shift.x`            | profile | `<x>px`: px right past its run's place, verbatim.                                                                                          |
| `NormalizedLineStartFaces.faces[].shift.y`            | profile | `<y>px`: px down past its run's place, verbatim.                                                                                           |
| `NormalizedLineStartFaces.faces[].extent`             | profile | The pair's `data-line-start-extents` entry, `<ascent> <descent>` in px, verbatim; omitted when the paragraph has none.                     |
| `NormalizedTextParagraph.lineExtents`                 | profile | `data-line-extents`, `data-mark-extent`, `data-break-extent` and `data-line-baselines` on the paragraph; omitted when absent.              |
| `NormalizedTextParagraph.id`                          | profile | `data-spec-id` on the paragraph ([Spec ids](#spec-ids)); omitted when absent.                                                              |
| `NormalizedLineExtents.stretches`                     | profile | `data-line-extents`' `<length> <ascent> <descent>` entries, in order: code points, then px, verbatim.                                      |
| `NormalizedLineExtents.mark`                          | profile | `data-mark-extent="<ascent> <descent>"`, px, verbatim; omitted when absent.                                                                |
| `NormalizedLineExtents.softBreak`                     | profile | `data-break-extent="<ascent> <descent>"`, px, verbatim; omitted when absent.                                                               |
| `NormalizedLineExtents.baselines`                     | profile | `data-line-baselines`' `<ascent> <descent> <baseline>` entries, px, verbatim.                                                              |
| `NormalizedExtent.ascent`                             | profile | An extent's `<ascent>` in px, verbatim.                                                                                                    |
| `NormalizedExtent.descent`                            | profile | An extent's `<descent>` in px, verbatim.                                                                                                   |
| `NormalizedTextParagraph.marginLeft`                  | profile | `padding-left` on a paragraph without a bullet (px), omitted when absent.                                                                  |
| `NormalizedTextParagraph.bullet`                      | profile | `span.text-bullet` first child and `data-bullet-*`.                                                                                        |
| `NormalizedTextBullet.kind`                           | profile | `data-bullet-type="bullet\|number"`.                                                                                                       |
| `NormalizedTextBullet.marker`                         | profile | `.text-bullet` text, minus the trailing U+00A0.                                                                                            |
| `NormalizedTextBullet.indent`                         | profile | `data-bullet-indent` (px); `padding-left` is it, the marker `width` and minus `text-indent` are `indent / (level + 1)`.                    |
| `NormalizedTextBullet.level`                          | profile | `data-bullet-level`.                                                                                                                       |
| `NormalizedTextBullet.start`                          | profile | `data-bullet-start`; the marker text is already numbered from it.                                                                          |
| `NormalizedTextBullet.numberType`                     | profile | `data-bullet-number-type`, the PptxGenJS name (`arabicPeriod`, `romanLcParenR`, …), omitted when unset.                                    |
| `NormalizedTextBullet.column`                         | profile | Stacked in columns: the two values below; omitted otherwise.                                                                               |
| `NormalizedTextBullet.column.letterSpacing`           | profile | `letter-spacing` on a stacked marker (px), omitted when absent.                                                                            |
| `NormalizedTextBullet.column.textStart`               | profile | `inline-size` on a stacked marker (px), with `padding-inline-start` on the paragraph.                                                      |
| `NormalizedTextRun.text`                              | profile | Run text content. An empty run holds U+200B and has `data-empty`; the PowerPoint target's U+2060 is in the model text.                     |
| `NormalizedTextRun.fontFace`                          | profile | `font-family`: its first CSS string (unescape `\\` and `\"`); bare names are a [workaround](#renderer-workarounds).                        |
| `NormalizedTextRun.fallbackFaces`                     | profile | The CSS strings after the face in `font-family` (each target's chain), omitted when none.                                                  |
| `NormalizedTextRun.fontSize`                          | profile | `font-size: <n>px` (already the sub/superscript size), unless `drawnFontSize`.                                                             |
| `NormalizedTextRun.drawnFontSize`                     | profile | `font-size: <n>px` in place of `fontSize`; the run's letter-spacing already keeps its advances at `fontSize`'s.                            |
| `NormalizedTextRun.color`                             | profile | `color`.                                                                                                                                   |
| `NormalizedTextRun.bold`                              | profile | `font-weight: bold\|normal`.                                                                                                               |
| `NormalizedTextRun.italic`                            | profile | `font-style: italic\|normal`.                                                                                                              |
| `NormalizedTextRun.decoration`                        | profile | `text-decoration-*`.                                                                                                                       |
| `NormalizedTextDecoration.underline`                  | profile | `underline` in `text-decoration-line`.                                                                                                     |
| `NormalizedTextDecoration.underlineStyle`             | profile | `text-decoration-style`; `data-underline-style` when `data-double-strike` replaced it with `double`.                                       |
| `NormalizedTextDecoration.underlineColor`             | profile | `text-decoration-color`.                                                                                                                   |
| `NormalizedTextDecoration.underlineShape`             | profile | The underline's band and `data-underline` (below), on an underlined run.                                                                   |
| `NormalizedDecorationShape.band`                      | profile | Its band in em; omitted, `from-font` (underline) or no `data-strike-band` (strike).                                                        |
| `NormalizedUnderlineBand.position`                    | profile | `text-underline-offset: <-position>em`; the first value of `data-strike-band`, negated.                                                    |
| `NormalizedUnderlineBand.thickness`                   | profile | `text-decoration-thickness: <thickness>em`; the second value of `data-strike-band`.                                                        |
| `NormalizedDecorationShape.pieces`                    | profile | `data-underline` or `data-strike`: `line(...)`, `wave(...)`, `zigzag(...)`.                                                                |
| `NormalizedDecorationPiece<line>.kind`                | profile | `line(...)`.                                                                                                                               |
| `NormalizedDecorationPiece<line>.top`                 | profile | Its first number.                                                                                                                          |
| `NormalizedDecorationPiece<line>.height`              | profile | Its second number.                                                                                                                         |
| `NormalizedDecorationPiece<line>.dashes`              | profile | Its numbers after the second.                                                                                                              |
| `NormalizedDecorationPiece<wave>.kind`                | profile | `wave(...)`.                                                                                                                               |
| `NormalizedDecorationPiece<wave>.centre`              | profile | Its first number.                                                                                                                          |
| `NormalizedDecorationPiece<wave>.amplitude`           | profile | Its second number.                                                                                                                         |
| `NormalizedDecorationPiece<wave>.halfPeriod`          | profile | Its third number.                                                                                                                          |
| `NormalizedDecorationPiece<wave>.stroke`              | profile | Its last, `<stroke>px`.                                                                                                                    |
| `NormalizedDecorationPiece<zigzag>.kind`              | profile | `zigzag(...)`.                                                                                                                             |
| `NormalizedDecorationPiece<zigzag>.top`               | profile | Its first number.                                                                                                                          |
| `NormalizedDecorationPiece<zigzag>.height`            | profile | Its second number.                                                                                                                         |
| `NormalizedDecorationPiece<zigzag>.thickness`         | profile | Its last, `<thickness>px`, or `<thickness>` in thicknesses.                                                                                |
| `NormalizedDecorationPiece<zigzag>.thicknessUnit`     | profile | `band`: its last number written without `px`.                                                                                              |
| `NormalizedTextDecoration.underlineLineBand`          | profile | `data-underline-line-band` on the run.                                                                                                     |
| `NormalizedTextDecoration.underlineLineGrid`          | profile | `data-underline-line-band`'s value, `<grid>px`.                                                                                            |
| `NormalizedTextDecoration.underlineEastAsianPieces`   | profile | `data-underline-east-asian` on an underlined run, written as `data-underline`.                                                             |
| `NormalizedTextDecoration.underlineEastAsianStart`    | profile | `data-underline-east-asian-start` on an underlined run.                                                                                    |
| `NormalizedTextDecoration.strikeShape`                | profile | The strike's `data-strike-band` and `data-strike`, on a struck run.                                                                        |
| `NormalizedTextDecoration.strikeTrim`                 | profile | `data-strike-trim` on a struck run.                                                                                                        |
| `NormalizedTextDecoration.strikeGrid`                 | profile | `data-strike-grid` on a struck run.                                                                                                        |
| `NormalizedTextDecoration.strike`                     | profile | `line-through` in `text-decoration-line`.                                                                                                  |
| `NormalizedTextDecoration.doubleStrike`               | profile | `data-double-strike` on the run (`text-decoration-style: double` draws it).                                                                |
| `NormalizedTextRun.verticalAlign`                     | profile | `data-vertical-align="sub                                                                                                                  | super"`, omitted at `baseline`. |
| `NormalizedTextRun.baselineOffset`                    | profile | `position: relative; top: <-offset>px`, omitted at 0; it moves the glyphs only, the line box is the paragraph's.                           |
| `NormalizedTextRun.characterSpacing`                  | profile | `letter-spacing`, omitted at 0.                                                                                                            |
| `NormalizedTextRun.wordCharacterSpacing`              | profile | Each word, or each piece of one cut at its kern pairs, in a word span of its own `letter-spacing` (PowerPoint target).                     |
| `NormalizedTextRun.devicePieces`                      | profile | Each word of several pieces in one word span, its pieces in `data-pieces`.                                                                 |
| `NormalizedWordPiece.characters`                      | profile | The text in one word span: a piece of a word, so a word may be several word spans side by side.                                            |
| `NormalizedWordPiece.spacing`                         | profile | That word span's `letter-spacing`.                                                                                                         |
| `NormalizedTextRun.spaceCharacterSpacing`             | profile | A stretch of spaces in a span of its own `letter-spacing` where it differs from the run's, omitted when none does.                         |
| `NormalizedTextRun.kerning`                           | profile | `font-kerning: none` when `false` (PowerPoint target), omitted when kerned.                                                                |
| `NormalizedTextRun.syntheticBold`                     | profile | `data-synthetic-bold` on a bold run (LibreOffice target), omitted for the renderer's own synthetic bold.                                   |
| `NormalizedTextRun.syntheticItalic`                   | profile | `data-synthetic-italic` on an italic run (LibreOffice and PowerPoint targets), omitted for the renderer's own synthetic italic.            |
| `NormalizedTextRun.nonBreakingHyphen`                 | profile | `data-non-breaking-hyphen="hyphen-minus"` (PowerPoint) or `"hyphen"` (LibreOffice) on a run with U+2011, omitted otherwise.                |
| `NormalizedTextRun.highlight`                         | profile | `background-color` on the run.                                                                                                             |
| `NormalizedTextRun.highlightBand`                     | profile | `data-highlight-band="<-position>em <thickness>em"` on a highlighted run.                                                                  |
| `NormalizedTextRun.outline`                           | profile | `-webkit-text-stroke: <width>px <color>`.                                                                                                  |
| `NormalizedTextRun.outline.color`                     | profile | Color of `-webkit-text-stroke`.                                                                                                            |
| `NormalizedTextRun.outline.width`                     | profile | Width of `-webkit-text-stroke`, px.                                                                                                        |
| `NormalizedTextRun.glow`                              | profile | The `text-shadow` entry that `data-text-shadow` names `glow`.                                                                              |
| `NormalizedTextRun.shadow`                            | profile | The `text-shadow` entry that `data-text-shadow` names `shadow`: the box's where the box has no fill; never a run's.                        |
| `NormalizedTextRun.language`                          | profile | `lang`.                                                                                                                                    |
| `NormalizedTextRun.link`                              | profile | The run is an `a`.                                                                                                                         |
| `NormalizedTextLink.href`                             | profile | `href`.                                                                                                                                    |
| `NormalizedTextLink.tooltip`                          | profile | `title`.                                                                                                                                   |
| `NormalizedTextLink.slide`                            | profile | `data-slide`.                                                                                                                              |
| `NormalizedTextRun.softBreakBefore`                   | profile | `data-soft-break-before` on the run; a `<br>` before it unless it is the first run.                                                        |
| `NormalizedTextRun.keycap`                            | profile | The run's only child, an `<svg class="keycap">` whose geometry is the keycap's ([Text](#text)), omitted for text.                          |
| `NormalizedTextRun.verticalShift`                     | profile | `position: relative; left: <x>px; top: <y>px` on an eaVert or mongolianVert run with East Asian text.                                      |
| `NormalizedTextRun.verticalShift.x`                   | profile | `left: <x>px` on the run (px, across the line to the right), verbatim.                                                                     |
| `NormalizedTextRun.verticalShift.y`                   | profile | `top: <y>px` on the run (px, down the line), verbatim.                                                                                     |
| `NormalizedTextRun.verticalShift.decorationX`         | profile | `data-decoration-left="<n>px"` on an underlined or struck run, verbatim; with `syntheticItalic`, `data-italic-pivot="edge"`.               |
| `NormalizedTextRun.verticalShift.italicPivot`         | profile | `data-italic-pivot-offset="<n>px"` on an upright run with `syntheticItalic`, verbatim.                                                     |
| `NormalizedTextRun.columnCell`                        | profile | `line-height: <height>px` and `data-line-baseline` on a run in stacked columns, verbatim; omitted when absent.                             |
| `NormalizedTextRun.columnCell.height`                 | profile | `line-height: <height>px` on the run (px, its cell across a stacked column), verbatim.                                                     |
| `NormalizedTextRun.columnCell.baseline`               | profile | `data-line-baseline` on the run (px from the right side of its cell), verbatim.                                                            |
| `NormalizedKeycap.advance`                            | profile | The viewBox's width, and the `<svg>`'s `width` in em.                                                                                      |
| `NormalizedKeycap.ring`                               | profile | The `<rect>`.                                                                                                                              |
| `NormalizedKeycap.ring.left`                          | profile | The `<rect>`'s `x` less half its `stroke-width`.                                                                                           |
| `NormalizedKeycap.ring.descent`                       | profile | The ring's `size` plus the viewBox's y, and the `<svg>`'s bottom margin negated on a horizontal line.                                      |
| `NormalizedKeycap.ring.size`                          | profile | The `<rect>`'s size plus its `stroke-width`, the viewBox's height and the `<svg>`'s `height` in em.                                        |
| `NormalizedKeycap.ring.stroke`                        | profile | The `<rect>`'s `stroke-width`.                                                                                                             |
| `NormalizedKeycap.base`                               | profile | The `<text>`, whose only content is the run's base character; omitted without one (U+20E3 alone).                                          |
| `NormalizedKeycap.base.fontFace`                      | profile | The `<text>`'s `font-family`, one quoted family.                                                                                           |
| `NormalizedKeycap.base.fontWeight`                    | profile | The `<text>`'s numeric `font-weight`.                                                                                                      |
| `NormalizedKeycap.base.size`                          | profile | The `<text>`'s `font-size`, in em of the run's.                                                                                            |
| `NormalizedKeycap.base.rise`                          | profile | The `<text>`'s `y` negated.                                                                                                                |

### Shapes

| Field                                                | Status       | HTML                                                                                          |
| ---------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------- |
| `NormalizedShape.name`                               | profile      | `data-shape`.                                                                                 |
| `NormalizedShape.width`                              | profile      | SVG `viewBox` width; `data-shape-width` on the `svg` when it is below 0.001 (viewBox uses 1). |
| `NormalizedShape.height`                             | profile      | SVG `viewBox` height; `data-shape-height` on the `svg` when it is 0 (the viewBox uses 1).     |
| `NormalizedShape.geometry`                           | profile      | `.shape-geometry` element.                                                                    |
| `NormalizedShapeGeometry<rect>.kind`                 | profile      | `rect.shape-geometry`.                                                                        |
| `NormalizedShapeGeometry<rect>.radius`               | profile      | `rx` and `ry`.                                                                                |
| `NormalizedShapeGeometry<ellipse>.kind`              | profile      | `ellipse.shape-geometry` (`cx`, `cy`, `rx`, `ry` from the size).                              |
| `NormalizedShapeGeometry<line>.kind`                 | profile      | `path.shape-geometry` with a single `M … L …` segment and `fill="none"`.                      |
| `NormalizedShapeGeometry<line>.inverse`              | profile      | `d="M 0 H L W 0"` instead of `M 0 0 L W H`.                                                   |
| `NormalizedShapeGeometry<path>.kind`                 | profile      | `path.shape-geometry`, or `g.shape-geometry` with faces.                                      |
| `NormalizedShapeGeometry<path>.data`                 | profile      | `d` of `path.shape-geometry`.                                                                 |
| `NormalizedShapeGeometry<path>.transform`            | profile      | `transform` attribute of the path or group.                                                   |
| `NormalizedShapeGeometry<path>.faces`                | profile      | `path.shape-face` children of `g.shape-geometry`.                                             |
| `NormalizedShapeGeometry<path>.faces[].data`         | profile      | `d` of the face.                                                                              |
| `NormalizedShapeGeometry<path>.faces[].fillModifier` | profile      | `data-fill-modifier`; the face `fill` already applies it (#43).                               |
| `NormalizedShapeGeometry<path>.outlineData`          | profile      | `d` of `path.shape-outline`, which carries the stroke.                                        |
| `NormalizedShape.textInsets`                         | not drawable | The preset's ECMA-376 text rectangle (`presetTextInsets`), folded into the text box `margin`. |
| `NormalizedShape.link`                               | profile      | The `.slide-shape` is an `a`.                                                                 |
| `NormalizedShapeLink.href`                           | profile      | `href`.                                                                                       |
| `NormalizedShapeLink.tooltip`                        | profile      | `title`.                                                                                      |
| `NormalizedShapeLink.slide`                          | profile      | `data-slide`.                                                                                 |

### Images

| Field                                          | Status       | HTML                                                                          |
| ---------------------------------------------- | ------------ | ----------------------------------------------------------------------------- |
| `NormalizedImage.source`                       | profile      | `img` `src`, always a `data:` URI once `toHtml()` resolved it.                |
| `NormalizedImage.sourceKind`                   | not drawable | Provenance only: `toHtml()` inlines every image (`render/document.ts:37-45`). |
| `NormalizedImage.sizing`                       | profile      | `data-image-sizing` and the `img` box.                                        |
| `NormalizedImageSizing<stretch>.type`          | profile      | `data-image-sizing="stretch"`; `img` `width: 100%; height: 100%`.             |
| `NormalizedImageSizing<contain\|cover>.type`   | profile      | `data-image-sizing="contain\|cover"`.                                         |
| `NormalizedImageSizing<contain\|cover>.x`      | profile      | `img` `left`.                                                                 |
| `NormalizedImageSizing<contain\|cover>.y`      | profile      | `img` `top`.                                                                  |
| `NormalizedImageSizing<contain\|cover>.width`  | profile      | `img` `width`.                                                                |
| `NormalizedImageSizing<contain\|cover>.height` | profile      | `img` `height`.                                                               |
| `NormalizedImageSizing<crop>.type`             | profile      | `data-image-sizing="crop"`.                                                   |
| `NormalizedImageSizing<crop>.offsetX`          | profile      | `img` `left: <-offsetX>px`.                                                   |
| `NormalizedImageSizing<crop>.offsetY`          | profile      | `img` `top: <-offsetY>px`.                                                    |
| `NormalizedImageSizing<crop>.width`            | profile      | `img` `width`.                                                                |
| `NormalizedImageSizing<crop>.height`           | profile      | `img` `height`.                                                               |
| `NormalizedImage.rounding`                     | profile      | `border-radius: 50%` on the object and the frame.                             |
| `NormalizedImage.opacity`                      | profile      | `img` `opacity` (always written).                                             |
| `NormalizedImage.altText`                      | profile      | `img` `alt` and the object's `aria-label`.                                    |
| `NormalizedImage.link`                         | profile      | The `.slide-image` is an `a`.                                                 |
| `NormalizedImageLink.href`                     | profile      | `href`.                                                                       |
| `NormalizedImageLink.tooltip`                  | profile      | `title`.                                                                      |
| `NormalizedImageLink.slide`                    | profile      | `data-slide`.                                                                 |

### Tables

| Field                             | Status  | HTML                                                                                           |
| --------------------------------- | ------- | ---------------------------------------------------------------------------------------------- |
| `NormalizedTable.width`           | profile | `table.slide-table` `width`.                                                                   |
| `NormalizedTable.height`          | profile | `table.slide-table` `height`, the sum of the row heights; omitted when a row has none.         |
| `NormalizedTable.columns`         | profile | One `col` per column with `width: <n>px`.                                                      |
| `NormalizedTable.rows`            | profile | One `tr` per row.                                                                              |
| `NormalizedTable.contentRowSlack` | profile | Added to the `.table-cell-text` `padding` of rows without a height, by vertical anchor.        |
| `NormalizedTableRow.height`       | profile | `tr` `height`; where a merged cell ends, `.table-cell-text` `min-height`.                      |
| `NormalizedTableRow.cells`        | profile | `td` children.                                                                                 |
| `NormalizedTableRow.id`           | profile | `tr` `data-spec-id` ([Spec ids](#spec-ids)); omitted when absent.                              |
| `NormalizedTableCell.text`        | profile | `div.table-cell-text`, a text box as for text objects.                                         |
| `NormalizedTableCell.colspan`     | profile | `colspan`.                                                                                     |
| `NormalizedTableCell.rowspan`     | profile | `rowspan`.                                                                                     |
| `NormalizedTableCell.fill`        | profile | `td` `background-color`, omitted when hidden.                                                  |
| `NormalizedTableCell.borders`     | profile | `border-top`, `border-right`, `border-bottom`, `border-left` on the `td`, in that order.       |
| `NormalizedTableCell.id`          | profile | `td` `data-spec-id` ([Spec ids](#spec-ids)); omitted when absent.                              |
| `NormalizedTableBorder.visible`   | profile | `<width>px <style> <color>` when true, `transparent` (from `0px none transparent`) when false. |
| `NormalizedTableBorder.color`     | profile | Color of the side's `border-*`.                                                                |
| `NormalizedTableBorder.width`     | profile | Width of the side's `border-*`, px.                                                            |
| `NormalizedTableBorder.style`     | profile | `solid\|dashed` in the side's `border-*`.                                                      |
| `NormalizedTableBorder.dashArray` | profile | `data-border-<side>-dash-array` on the `td`, verbatim (the CSS border is only `dashed`).       |

### Charts

The chart's options drive ECharts or the 3D bar renderer; the HTML keeps only the SVG they produce
(`render/chart.ts:398-402`). WASM draws that SVG ([Parsing (WASM)](#parsing-wasm)), not the options.

| Field                                                            | Status  | HTML                                                         |
| ---------------------------------------------------------------- | ------- | ------------------------------------------------------------ |
| `NormalizedChart.altText`                                        | profile | `aria-label` on `.slide-chart`, omitted when empty.          |
| `NormalizedChart.type`                                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.series`                                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.type`                                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.name`                                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.labels`                                   | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.values`                                   | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.sizes`                                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.colorIndex`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.varyColors`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.valueAxisIndex`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.onSecondaryCategoryAxis`                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.stack`                                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.automaticPointFill`                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.pointLineColors`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.dataLabels`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.style`                                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.markerFill`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesStyle.colorOpacity`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesStyle.dataBorder`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesStyle.dataBorder.color`                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesStyle.dataBorder.width`                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesStyle.lineSmooth`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesStyle.lineSymbol`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesStyle.lineSymbolSize`                      | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesStyle.lineSymbolLineColor`                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesStyle.lineSymbolLineSize`                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesStyle.lineSize`                            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.colors`                                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.colorOpacity`                                   | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.showLegend`                                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.legendPosition`                                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.showTitle`                                      | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.title`                                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.fontFace`                                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.fontSize`                                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.titleFontFace`                                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.titleFontSize`                                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.titleBold`                                      | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.titleColor`                                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.legendFontFace`                                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.legendFontSize`                                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.legendColor`                                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.topRightLegend`                                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.topRightLegend<beside>.kind`                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.topRightLegend<above>.kind`                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.topRightLegend<above>.firstKeyCenterEm`         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.topRightLegend<above>.pitchEm`                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.topRightLegend<above>.bandBelowEm`              | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.barDirection`                                   | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.grouping`                                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.barGapWidthPercent`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.barGapDepthPercent`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.bar3DShape`                                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.perspective3D`                                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.rightAngleAxes3D`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.rotationX3D`                                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.rotationY3D`                                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.gridLineColor`                                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.gridLineWidth`                                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.axisLineVisible`                                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.categoryMajorTickMark`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.valueAxisMinimum`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.valueAxisMaximum`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.valueAxes`                                      | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.minimum`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.maximum`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.hidden`                                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.showTitle`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.title`                                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.titleColor`                            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.titleFontFace`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.titleFontSize`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.titleRotate`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.labelColor`                            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.labelFontFace`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.labelFontSize`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.labelBold`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.labelItalic`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.labelRotate`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.labelPosition`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.labelFormatCode`                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.lineColor`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.lineWidth`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.lineStyle`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.lineVisible`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.majorTickMark`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.minorTickMark`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.majorUnit`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.automaticScale`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.automaticScale.low`                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.automaticScale.high`                   | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.automaticScale.fixedMinimum`           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.automaticScale.fixedMaximum`           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.automaticScale.labelHeightsPerStep`    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.automaticScale.labelHeightsRounding`   | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.automaticScale.stepRoom`               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.automaticScale.stepRoom.label`         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.automaticScale.stepRoom.perStep`       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.automaticScale.stepRoom.rounding`      | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.automaticScale.stepRoom.maxIncrements` | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.automaticScale.stepRoom.length`        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartStepRoomLength<laidOut>.kind`                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartStepRoomLength<laidOut>.edgePt`                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartStepRoomLength<laidOut>.namesPt`                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartStepRoomLength<band>.kind`                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartStepRoomLength<band>.pt`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartStepRoomLength<band>.em`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.automaticScale.padding`                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAxisPadding.ratio`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAxisPadding.maxSteps`                            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAxisPadding.dropsHalfRange`                      | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAxisPadding.bubbleRoom`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAxisPadding.count`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.logScaleBase`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.gridLineColor`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.gridLineWidth`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.gridLineStyle`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.gridLineCap`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.reversed`                              | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.doughnutHoleSize`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.firstSliceAngle`                                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.radarStyle`                                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.lineSmooth`                                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.lineSymbol`                                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.lineSymbolSize`                                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.lineSymbolLineColor`                            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.firstSeriesInFront`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.legendListsPoints`                              | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.namesSingleDepthSlot`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.bar3DClusteredSideBySide`                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.bar3DBox`                                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.bar3DBox.standardHeightRatio`                   | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.bar3DBox.singleSeriesHeightRatio`               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.bar3DBox.left`                                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.bar3DBox.leftEm`                                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.bar3DBox.right`                                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.bar3DBox.vertical`                              | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.bar3DBox.verticalEm`                            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.categoriesOnTicks`                              | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.legendListsAreasFirst`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.linesAcrossHorizontalBars`                      | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.outsidePieLabelWidth`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.outsidePieLabelWidth.room`                      | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.outsidePieLabelWidth.plotWidth`                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.bestFitLabelsShrinkPie`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.lineSymbolLineSize`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.lineSize`                                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.dataLabels`                                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.showValue`                            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.showCategory`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.showSeriesName`                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.fieldSeparator`                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.showPercent`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.valueIsBubbleSize`                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.position`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.valueFormat`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.percentFormat`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.color`                                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.fontFace`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.fontSize`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.bold`                                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.italic`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.categoryAxis`                                   | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.secondaryCategoryAxis`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.showTitle`                      | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.title`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.titleColor`                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.titleFontFace`                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.titleFontSize`                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.titleRotate`                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.labelColor`                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.labelFontFace`                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.labelFontSize`                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.labelBold`                      | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.labelItalic`                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.hidden`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.labelPosition`                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.reversed`                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSecondaryCatAxis.placement`                      | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.showTitle`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.title`                                   | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.titleColor`                              | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.titleFontFace`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.titleFontSize`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.titleRotate`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.labelColor`                              | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.labelFontFace`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.labelFontSize`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.labelBold`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.labelItalic`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.gridLineColor`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.gridLineWidth`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.gridLineStyle`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.gridLineCap`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.plotArea`                                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.plotLayout`                                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartPlotArea.fill`                                   | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartPlotArea.borderVisible`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartPlotArea.borderColor`                            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartPlotArea.borderWidth`                            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartLayout.x`                                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartLayout.y`                                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartLayout.w`                                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartLayout.h`                                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataLabels.seriesColorBackground`                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeries.pointFills`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.titlePosition`                                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.titlePosition.x`                                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.titlePosition.y`                                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.titleRotate`                                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.barOverlapPercent`                              | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.categoryAxisCrossing`                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.categoryAxisCrossing<min>.kind`        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.categoryAxisCrossing<max>.kind`        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.categoryAxisCrossing<value>.kind`      | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.categoryAxisCrossing<value>.value`     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.displayUnit`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.displayUnit.divisor`                   | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartValueAxis.displayUnit.label`                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.hidden`                                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.labelPosition`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.labelRotate`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.labelSkip`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.automaticLabels`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.automaticLabels.plotBand`                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.automaticLabels.plotBand.pt`             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.automaticLabels.plotBand.em`             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.automaticLabels.sideLegend`              | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSideLegendRoom.keyPt`                            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSideLegendRoom.lineKeyPt`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.automaticLabels.turn45Em`                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.automaticLabels.turn90Em`                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.automaticLabels.turnedLength`            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartTurnedLabelLength.height`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartTurnedLabelLength.em`                            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartTurnedLabelLength.lineEm`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.dateSlots`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.dateSlots.labels`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.dateSlots.categorySlots`                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.dateSlots.categoryLabels`                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.dateSlots.minorTicks`                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.dateSlots.automaticLabels`               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.plotBand`                    | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.plotBand.pt`                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.plotBand.em`                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.sideLegend`                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.secondaryAxisPt`             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.along`                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.labelHeightEm`               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.turn45Heights`               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.turnedLength`                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.levelLines`                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.steps`                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.steps[].upTo`                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.steps[].slots`               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.steps[].crowded`             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.steps[].crowded.spacingPt`   | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartAutomaticDateLabels.steps[].crowded.labelPt`     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.xScale`                                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.xScale.minimum`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.xScale.maximum`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.xScale.majorUnit`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.xScale.minorUnit`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.xScale.stepRoom`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.xScale.stepRoom.label`                   | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.xScale.stepRoom.perStep`                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.xScale.stepRoom.rounding`                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.xScale.stepRoom.maxIncrements`           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.xScale.padding`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.labelFormatCode`                         | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.reversed`                                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.lineColor`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.lineWidth`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.lineStyle`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.minorTickMark`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.valueAxisCrossing`                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.valueAxisCrossing<max>.kind`             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.valueAxisCrossing<category>.kind`        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.valueAxisCrossing<category>.index`       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.valueAxisCrossing<value>.kind`           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartCatAxis.valueAxisCrossing<value>.value`          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.seriesAxis`                                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.hidden`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.reversed`                             | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.labelSkip`                            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.gridLineColor`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.gridLineWidth`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.gridLineStyle`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.gridLineCap`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.ticks`                                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.ticks.color`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.ticks.width`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.labelColor`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.labelFontFace`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.labelFontSize`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.labelBold`                            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.labelItalic`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.showTitle`                            | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.title`                                | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.titleColor`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.titleFontFace`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.titleFontSize`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartSeriesAxis.titleRotate`                          | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.dataTable`                                      | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataTable.valueFormatCode`                       | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataTable.horizontalBorder`                      | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataTable.verticalBorder`                        | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataTable.dateColumns`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataTable.outline`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataTable.keys`                                  | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataTable.fontFace`                              | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataTable.fontSize`                              | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataTable.color`                                 | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataTable.borderColor`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChartDataTable.borderWidth`                           | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.dataBorder`                                     | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.dataBorder.color`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
| `NormalizedChart.dataBorder.width`                               | gap     | Not in the HTML: only the drawn SVG (see [Charts](#charts)). |
