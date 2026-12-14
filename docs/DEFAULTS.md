# PptxGenJS Defaults Map

This project targets the behavior of PptxGenJS, PowerPoint, and its emitted
OOXML rather than browser defaults. The contract is pinned to
`pptxgenjs@4.0.1`.

Values are confirmed from the installed PptxGenJS source, generated OOXML, and
the visual parity fixture. Runtime constants live in `packages/pptxgenjs/src/defaults.ts`. That
module also contains defaults for renderers that have not been implemented yet.
What depends on the rendering target (LibreOffice or PowerPoint, `RENDERING_TARGETS`
below) lives in that target's file, `packages/pptxgenjs/src/target/<target>.ts`.

When PptxGenJS deliberately omits an OOXML attribute, the relevant Office/theme
default is recorded. Options with no PptxGenJS or Office default remain absent
instead of receiving an invented value.

## Presentation and theme

| Property                     |                       Default |
| ---------------------------- | ----------------------------: |
| Layout                       | `LAYOUT_16x9`, 10in × 5.625in |
| Other layouts                |              4:3, 16:10, Wide |
| RTL mode                     |                         False |
| Document properties          |                          None |
| Heading font                 |                 Calibri Light |
| Body font                    |                       Calibri |
| Language                     |                       `en-US` |
| Slide background             |                         White |
| Slide text color             |                         Black |
| Slide hidden                 |                         False |
| Slide/table-auto-page margin |                         0.5in |

The complete Office theme palette, built-in layout dimensions and units are
available in the machine-readable contract.

Document properties (`title`, `author`, `subject`, `company`, `revision`) have
no default: PptxGenJS writes `PptxGenJS Presentation`, `PptxGenJS` and revision
`1` when they are unset, which brands the file rather than describes it, so
PdfLapas writes only the values a deck sets and an unset one reads `""`.

`pres.layout` selects LAYOUT_4x3 (10in × 7.5in), LAYOUT_16x9, LAYOUT_16x10 (10in × 6.25in),
LAYOUT_WIDE (13⅓in × 7.5in) or a `defineLayout()` name, and an unknown name throws `UNKNOWN-LAYOUT`
as in PptxGenJS. The page size is the one set last; a slide's percentage positions use the size it
was added under, as PptxGenJS resolves them against that slide's layout.

The PowerPoint target prints on the page PowerPoint's PDF export has: each side's EMU rounded to the
nearest 1/576 in, then to the nearest 1/600 in, half up (`RENDERING_TARGETS.powerpoint.pageGrid`). A4
(8.27in × 11.69in) prints on 595.56 × 841.68pt rather than 595.44 × 841.68, 5in × 2.8125in on 360 ×
202.56pt rather than 202.5; whole and half inches stay as they are. The slide is still laid out on its
own size, measured from the page's top left corner. WASM and PDFKit print that page exactly; Chromium
rounds a page side to whole points and then to 1/300 in, so its side can be off by up to about 0.6pt
(595.92pt for 595.56, 203.04 for 202.56, 404.88 for 405). The LibreOffice target prints on the slide's
size.

A length number below 100 is inches and any other number is EMU (914400 per inch), as PptxGenJS 4.0.1
reads it, so `x: 914400` is one inch. Positions and sizes (`x`, `y`, `w`, `h`, image `sizing`, custGeom
points, `slideNumber`) go through its getSmartParseNumber, which reads 100 itself as EMU, a numeric string
as its number, `"50%"` as a share of the slide and any other string as 0. Table `colW` and `rowH`, tab stop
positions, the deprecated `inset` and inch cell margins go through its inch2Emu, which reads 100 as inches
and only a number above it as EMU. Two table quirks follow: `h: 100` is a 100 EMU frame whose rows share
100 inches, and a scalar `colW` whose floored total reaches 20 is EMU (`colW: 7` over 3 columns is three
7 EMU columns). Points options (text `margin`, line widths, shadows, borders) have no such rule.

`pres.theme.bodyFontFace` replaces Calibri as the font of text boxes, shape text, table cells and
chart legends that set no `fontFace`: PptxGenJS writes it as the theme's minor font, which their
runs inherit. `headFontFace` only reaches text that fills a title placeholder (`addText(text, { placeholder })`).

Where the Microsoft Office fonts are not installed, install their metric-compatible equivalents so
text wraps as in PowerPoint: Carlito for Calibri, Caladea for Cambria, and Liberation Sans, Serif
and Mono for Arial, Times New Roman and Courier New (Debian and Ubuntu: `fonts-crosextra-carlito`,
`fonts-crosextra-caladea`, `fonts-liberation`). Puppeteer reaches them through fontconfig and the
print step's fallback list, the WASM renderer through its alias table.
Without Carlito, Calibri falls back to Noto Sans, whose glyphs are about 16% wider, so lines break
in other places.
`pres.rtlMode` writes `rtl="1"` on `<p:presentation>`, which orients PowerPoint's editing views;
LibreOffice renders the same slides with or without it, so it changes nothing in the PDF.

A hidden slide is left out of the PDF, as PowerPoint and LibreOffice export it. The other slides
keep their numbers: a slide link jumps to the page that shows its target, and none is written for
a hidden target. LibreOffice 26.2 sends a link to slide N to page N whatever is hidden before it,
one page late per hidden slide; PdfLapas does not copy that.

A background picture (`slide.background = { path | data }`) is stretched over the whole slide,
under every object, as PptxGenJS's `<a:stretch><a:fillRect/>` asks. PptxGenJS writes the picture
alone, so a transparent part shows white, as in LibreOffice, not the color. As in PptxGenJS
4.0.1, a picture stays when a later `background` has only a color,
`background.src` is ignored, and the deprecated `bkgd = { path | data | src }` adds its picture
only when `background` is set afterwards.

### Slide numbers

`slide.slideNumber` prints the slide's position in the deck, hidden slides counted (LibreOffice
prints the same), in a text box drawn after every other object.

| Property              |                                     Default |
| --------------------- | ------------------------------------------: |
| Size (`w`, `h`)       |     800000 × 300000 EMU (0.875in × 0.328in) |
| Alignment, bold       |             The slide's own; left, not bold |
| Font size             | `fontSize`, 12pt with a font or color, 18pt |
| Color, font           |                  Black, the theme body font |
| Vertical alignment    |                                         Top |
| Insets (`margin`, pt) |         0.1in left/right, 0.05in top/bottom |

PptxGenJS writes the `slideNumber` set last on any slide to the master and default layout, and a
slide's number inherits from it what its own props leave unset: font size (unless its own
`fontFace`, `fontSize` or `color` writes one, `fontSize || 12`), color, font, `valign` and
`margin`. An array `margin` is `[top, right, bottom, left]` here, unlike text boxes. PptxGenJS
reads no other text option of a slide number.

A slide added on a `defineSlideMaster()` master starts with the master's `slideNumber`, and its own
inherits what it leaves unset from the master's, then from the one set last. The first master with
a `slideNumber` also becomes that last one while no slide has set one. A master's `margin`
defaults to 0.5in on each side (`DEF_SLIDE_MARGIN_IN`), and a master's text is black unless it
sets a color, as the layout has no slide `color`.

## Shared styles

| Area                         |                                                            Default |
| ---------------------------- | -----------------------------------------------------------------: |
| Fill options when supplied   |                                            Solid / 0% transparency |
| Border options when supplied |                                               Solid, `666666`, 1pt |
| Shadow when absent           |                                                               None |
| Enabled object shadow        | Outer, black, 75%, 8pt blur, 270°, 4pt offset (0 also takes these) |
| Inner shadow edge            |         Gaussian, sigma blur / 3, on the angle's side (PowerPoint) |
| Enabled text glow            |                                                    White, 75%, 8pt |

## Text boxes

| Property              |                      Observed default | PuppeteerGen behavior          |
| --------------------- | ------------------------------------: | ------------------------------ |
| Color                 |                              `000000` | Implemented                    |
| Theme body font       |                               Calibri | Implemented with CSS fallbacks |
| Freeform text size    | 18pt through the default theme/master | Implemented                    |
| Horizontal alignment  |                                  Left | Implemented                    |
| Vertical alignment    |                                Middle | Implemented                    |
| Wrapping              |                               Enabled | Implemented                    |
| Left/right inset      |                                0.10in | Implemented                    |
| Top/bottom inset      |                                0.05in | Implemented                    |
| Missing `x`, `y`      |                              0in, 0in | Implemented                    |
| Missing `w`           |                    75% of slide width | Implemented                    |
| Missing `h`           |                0in (PptxGenJS cy="0") | Implemented                    |
| Bold/italic/strike    |                                 False | Mapped                         |
| Underline             |                                  None | Mapped                         |
| Language              |                               `en-US` | Mapped                         |
| Direction             |                            Horizontal | Mapped                         |
| Fit                   |                                  None | Mapped                         |
| Rotation/transparency |                                     0 | Mapped                         |
| Outline without width |       Hairline (`<a:ln>` without `w`) | 0.75pt (one CSS px)            |
| Kerning               |    From 12pt, none with `charSpacing` | PowerPoint target (see below)  |
| Kerning font support  |    Version 0 `kern`; GPOS in CFF only | PowerPoint target (see below)  |
| Run `shadow`          |      Not written (only run `glow` is) | Ignored, as PptxGenJS          |

A falsy `align`, `valign` or `hyperlink` (`0`, `""`, `false`, `null`, none of them declared types) is
unset, as PptxGenJS 4.0.1 writes nothing for it: a text box is left aligned and middle anchored, a table
cell left aligned and top anchored (its `<a:tcPr>` gets no `anchor`), a slide number left aligned
(`algn="l"`) and top anchored, and no object gets a link.

Text `margin` values are points. A scalar applies to all sides. PptxGenJS
4.0.1 emits a four-value text margin as `[left, right, bottom, top]`, although
its type documentation says `[top, right, bottom, left]`. PuppeteerGen mirrors
the emitted behavior for compatibility. The deprecated `inset` is in inches (EMU above 100)
and sets all four sides; any `margin`, `0` included, replaces it.

PptxGenJS writes `kern="1200"` on the default text style and `kern="0"` on a
run with `charSpacing`. PowerPoint reads both, so the PowerPoint target draws
text under 12pt, and text with `charSpacing`, without the font's pair
kerning; LibreOffice kerns every run, and so does the LibreOffice target.

PowerPoint pair-kerns only a font it reads pair kerning from. Measured
against its PDF export of synthetic decks and real decks: a font with a `kern`
table is kerned from that table alone, so Arial and Calibri (a
Microsoft-format, version 0 `kern` table) are kerned from 12pt, while a font
whose only kerning is an Apple-format `kern` table plus GPOS is not kerned at
any size (its 12 and 18pt lines come out 6 to 7% wider on kerning-heavy text).
A font with no `kern` table is not kerned either: PowerPoint does not kern
from GPOS. Measured against its PDF export of decks in GPOS-only faces: at
12pt and above, 0 of 8,861 GPOS pairs applied. A CFF-flavoured face (OpenType
with PostScript outlines) without a `kern` table is the exception: PowerPoint
kerns it from its GPOS `kern` feature from 12pt, and `readGlyphAdvances` reads
those pairs as its kerning. The PowerPoint target leaves a
face unkerned when its metrics say `pairKerning: false` (the `fontMetrics`
option, else `resolveFontMetrics`, which reads the installed font's `kern`
table on Node, else `FONT_WIN_METRICS`, which says `true` for Arial, Calibri,
Times New Roman and Cambria and `false` for Courier New), or when its glyph
advances are read (`resolveGlyphAdvances`) with no `kern` pairs. A face whose
advances are not read is kerned only when its metrics say `pairKerning: true`:
most recent faces kern from GPOS alone, which PowerPoint ignores.

PowerPoint lays text out with each glyph's advance width (its `hmtx` advance
times the font size over `unitsPerEm`) rounded to the nearest 0.125pt, 1/576
in, spaces included, then puts word starts on a 1/600 in grid. Measured
against its PDF export of synthetic decks (Arial and Calibri, 8 to 12pt,
regular and bold, lines about 700pt long), the rounded advances fit its word
starts with a residual of 0.07 to 0.25pt (sd), the natural ones 0.2 to 1.2pt;
on a long line the difference reaches about 0.5%, which moves line breaks.
From 12pt it adds each pair's `kern` table value to the rounded advances,
unrounded, pairs with a space included: its word starts are that sum within
0.06 to 0.12pt at 12 to 36pt (Arial and Calibri), against up to 0.58pt with
each pair rounded too. Arial kerns the space ("A ", " T", " Y") where Calibri
does not; the browser drops a pair at a word's edge, so the PowerPoint target
gives each pair to the word or the spaces its left character is in. That is
also where a break leaves it: "A " at a line's end counts in the line's width,
" T" leaves with the trailing space (measured on Arial at 12 and 18pt). A line
fits while its rounded advances, trailing spaces left out, are no wider than the
box less its left and right insets floored to 0.125pt: exactly as wide fits,
0.125pt wider wraps. Measured on 47 boxes between 0.1pt under their line and
0.14pt over it (Arial, 12 to 24pt, insets 0, 1.3 and 7.2pt), that floor predicts
every break; the box width floored, a 1/600 in floor or a small tolerance do
not. The PowerPoint target adds the floor's remainder to the right inset (the
left one in right-to-left text, `RENDERING_TARGETS.powerpoint.wrapWidthGridPt`). The PowerPoint target gives each word
of a run the `letter-spacing` that ends it where the run's rounded advances up to
its end do, and each space its rounded width
(`RENDERING_TARGETS.powerpoint.advanceGridPt`, the HTML profile's advance grid),
from the advances of the face, weight and style `resolveGlyphAdvances` finds (on
Node by default the installed font), so a line is never wider than PowerPoint's
and at most 3/64 px narrower. A run in a face it does not find keeps the natural
advances, as does every run of the LibreOffice target. The sums start again at
each run, a word broken after a hyphen spreads its rounding evenly over its
characters, and the 1/600 in word-start grid is not reproduced. Inside a word it
draws each glyph at PowerPoint's 600 dpi hinted width (`glyphPositions: "device"`,
the PowerPoint target's default; `"layout"` keeps the rounded advances there, for
smaller output).

PowerPoint puts each baseline on a 1/600 in (0.12pt) grid. Measured against its
PDF export of synthetic decks (one line of Arial, 6 to 18pt, in text boxes and
one-cell tables, top anchored), the first baseline below the top inset is the
line box's rounded to the nearest 0.12pt, all 20 sizes and places within
0.012pt: 12pt in a text box 11.325pt becomes 11.28, 18pt 16.988 becomes 17.04.
The PowerPoint target rounds every baseline it writes (`data-line-baseline`,
`data-mark-baseline`, `data-break-baseline`) the same way
(`RENDERING_TARGETS.powerpoint.baselineGridPerInch`); the LibreOffice target
does not. The grid is the page's, and the target rounds the baseline below its
line's top, so the two agree while the line top is on the grid: a box `y` and
inset in whole hundredths of an inch, sizes in whole tenths of a point, and
paragraph spacing in multiples of 0.72pt keep it there.

Two paragraphs are `paraSpaceAfter` of the first plus `paraSpaceBefore` of the
second apart in PowerPoint, and the PowerPoint target adds them the same way.
The LibreOffice target keeps only the larger of the two, as CSS margins collapse.
PowerPoint and LibreOffice both leave out the first paragraph's
`paraSpaceBefore`, and so do both targets, at every anchor, in shapes and in
table cells (LibreOffice measured at every anchor, in a shape and a cell,
PowerPoint on top-anchored text boxes and placeholders).

PptxGenJS writes `paraSpaceBefore`, `paraSpaceAfter` and `lineSpacing` as
`<a:spcPts>` in hundredths of a point. PowerPoint rounds each of them half-up
to whole points, and so does the PowerPoint target, in text boxes, shapes and
table cells: `paraSpaceAfter: 0.49` adds nothing, `0.5` adds 1pt, `2.5` 3pt,
a space after of 0.5 followed by a space before of 0.5 adds 2pt, and
`lineSpacing: 12.5` gives a 13pt line. `lineSpacingMultiple` is not rounded.
The LibreOffice target keeps the values as given.

PptxGenJS writes `superscript` as `baseline="30000"` and `subscript` as
`baseline="-40000"`: the run's baseline moves by 30% or 40% of its font size.
PowerPoint draws the run at 2/3 of that size (24pt at 15.96pt) and counts it
in its line at the reduced size, and so does the PowerPoint target;
LibreOffice draws it at 58%, and so does the LibreOffice target. On the
PowerPoint target the paragraph mark keeps the last run's full size: a
paragraph whose only run is a 24pt superscript is a 28.8pt line, and the empty
paragraph after a superscript run ending in "\n" a full line of its size.
A custom `baseline` wins over both and is written as
`baseline="Math.round(baseline * 50)"`, in thousandths of a percent of the font
size: `baseline: 600` moves the run 30% of its size, so 6pt at 20pt and 12pt at
40pt. It is drawn as a superscript or subscript, at the same reduced size;
LibreOffice's PDF export shows both at 20pt and 40pt.

A raised or lowered run that sticks out of its line grows the line in
LibreOffice, and so on the LibreOffice target: the line reaches 1em of each
run's drawn size above its baseline and 0.2em below, moved by its shift, so
a 40pt line holding a run lowered 20pt (`baseline: -1000`, drawn at 23.2pt) is
16.64pt taller. PowerPoint keeps the line where it would be without the shift,
and so does the PowerPoint target. A line with an exact `lineSpacing` keeps
its height on both.

A text option set to `null` is unset, as in PptxGenJS, which reads options by
truthiness: a run's `null` takes the box's value, and a box's the default.
PptxGenJS's `addText` itself writes `lineSpacing: null` and
`lineSpacingMultiple: null` into the options object it is given, and copies
them onto each run, so options reused after a PptxGenJS pass keep single
spacing.

With explicit line spacing (`lineSpacing`, or a `lineSpacingMultiple` other
than 1), PowerPoint puts each line's baseline at 0.75 of the line height,
whatever the font and size, and so does the PowerPoint target. The text ends
at the last baseline plus the single-spaced descent of its runs and paragraph
mark (the cell's face in a table, the theme's Calibri in a text box), not at the
last line's bottom, so a table row sized to its text is that much shorter: 8pt
Arial in 12pt lines makes a 10.82pt row. Middle- and bottom-anchored text is
placed by that end too: 14pt Arial at 1.3x in a text box ends 0.256em below its
last baseline. A `lineSpacing` exactly as tall as the
single line (12pt at 10pt) is single spacing. The LibreOffice target keeps
LibreOffice's baseline, 0.2em above the line's bottom, and ends at the line's
bottom.

With single spacing, PowerPoint makes each line 1.2x its largest run's size
and splits each run's 1.2x between ascent and descent in its font's OS/2
`usWinAscent` : `usWinDescent`, read from the installed font the face resolves
to. The PowerPoint target takes a face's values from the `fontMetrics`
constructor option, else from `resolveFontMetrics` (on Node by default the
installed font fontconfig resolves the face to, when its family is the face),
else from `FONT_WIN_METRICS` (Arial, Calibri, Cambria, Courier New, Times New
Roman). A face in none keeps the font-independent baseline, 1em below the line
top, which the LibreOffice target uses for every face.

A run that starts with "\n" makes PptxGenJS write an empty paragraph without
a run before it. PowerPoint and LibreOffice draw no bullet or number on such a
paragraph, and neither target does. PowerPoint numbers only paragraphs with
text: an empty numbered paragraph keeps the current number without advancing
it, and so does the PowerPoint target. LibreOffice restarts the numbering
after a numbered paragraph without a run, and so does the LibreOffice target.

Text is never clipped to its box: what does not fit is drawn past it from the
anchor, as in PowerPoint and LibreOffice. A box shorter than its top and bottom
insets, such as one without `h`, has its text area collapsed onto the box's
vertical midline, so middle text is centred on it, top text hangs below it and
bottom text sits above it.

A text box's `rectRadius` is the `roundRect` corner in inches, capped at half
the shorter side. PptxGenJS writes the corner only for a truthy value, so `0`
keeps the preset's corner of 1/6 of the shorter side. The text box itself
stays square: the radius never clips the text.

A text outline comes from the `line` object only. PptxGenJS 4.0.1 reads a
string `line` and the deprecated `lineSize`, `lineDash`, `lineHead` and
`lineTail` only for `shape: "line"`, so on any other text they draw nothing.

## Tables

| Property                  |                     Observed default | PuppeteerGen behavior |
| ------------------------- | -----------------------------------: | --------------------- |
| Position                  |                     x=0.5in, y=0.5in | Implemented           |
| Width                     | Slide width minus 0.5in on each side | Implemented           |
| Font size                 |                                 12pt | Implemented           |
| Color                     |                             `000000` | Implemented           |
| Cell inset                |    `[0.05, 0.10, 0.05, 0.10]in` TRBL | Implemented           |
| Cell borders              |                                 None | Implemented           |
| Cell vertical alignment   |                                  Top | Implemented           |
| Unspecified column widths |                   Evenly distributed | Implemented           |
| Auto paging               |                             Disabled | Not implemented       |
| Auto-page weights         |                                    0 | Mapped                |
| Repeat header             |   False; one header row when enabled | Mapped                |
| `tableToSlides` auto-page |                                 True | Mapped                |

Table margins retain a historical dual-unit rule: values below 1 are inches;
values of 1 or greater are points.

A table is as tall as its rows. PptxGenJS 4.0.1 writes each `<a:tr h>` from
`rowH`, or from `h` divided by the row count when `rowH` is missing; with `rowH`,
`h` only becomes the frame's `cy`, which PowerPoint and LibreOffice ignore, so
`rowH: 0.3, h: 2` on three rows draws a 0.9in table. A `rowH` array gives row
`i` its item `i`; past its end, PptxGenJS reads the array through `Number()`, so a
one-item array such as `[0.3]` sizes every row, `[]` or `[0]` leaves every row to
its content, and a longer array leaves its missing rows to `h`. Every row height
is a minimum that grows to the row's text.

A row without a height (PptxGenJS writes `<a:tr h="0">`, as on autoPage and
`tableToSlides` pages) sizes to its tallest cell. LibreOffice makes it 1/100 mm
taller than that cell's text and margins (svx `Cell::getMinimumHeight` returns
`GetTextHeight()+1` in its 1/100 mm model units), so a 4.8 + 19.2 + 4.8 px row is
28.838 px, not 28.8; the LibreOffice target does the same, and the cell's anchor
places the text in that extra space. The PowerPoint target adds nothing.

The column count is the first row's cells, each counted by its `colspan`, whatever `colW` or `w`
say. A later row with more cells than that is cut: PptxGenJS 4.0.1 writes every cell, but PowerPoint
draws only the cells that start inside the grid, and the rest take no text, border or height. PdfLapas
drops them when it normalizes the table, so neither the HTML nor a renderer sees them, and does not
warn, since PptxGenJS and PowerPoint accept such rows. A cell starts in the first column of its row
not taken by a `rowspan` above, and a `colspan` that crosses the last column is cut at it (not
checked against PowerPoint). A row with fewer cells than columns is drawn as it is.

`autoPage` splits rows as PptxGenJS 4.0.1 does, which reads margins differently from the drawn
cell: the unit comes from the cell's own `margin` array only, so a table-level `margin` on a cell
without one counts as inches whatever its size (`margin: 1` is drawn as 1pt but paginated as 1in).
When the first row's margins and one line do not fit below the table `y`, PptxGenJS throws
`addTable: Array expected!`; PuppeteerGen throws too, with an error that names the cause. Give
point margins per cell (`options.margin: [6, 4, 6, 4]`) or a table-level margin below 1.

It also counts lines as PptxGenJS does: each rich-text run starts a line, a run without a line
feed is trimmed first, a run whose `text` is not a string counts no line, and a first word longer
than the line adds an empty line before it. Column widths are read at the cell's index, not its
column, and a cell with any `colspan` gets every width from there to the table's right edge.

Every autoPage and `tableToSlides` row, split or not, is drawn from those parsed words, as PptxGenJS
writes them: single-line runs trimmed and run together (`"Hello " + "world"` reads `Helloworld`),
non-string runs dropped, and a cell's wrapped lines kept in one paragraph. A later row that is not an
array throws an error naming the row; PptxGenJS logs it and writes a row without cells, which fails
only when the file is opened or converted.

`tableToSlides` takes each cell's computed font size. Under jsdom a cell has none: PptxGenJS 4.0.1
writes its run without `sz`, so PowerPoint draws the deck default, 18pt (`<a:defRPr sz="1800">` on
`lvl1pPr` of `p:defaultTextStyle` in presentation.xml and of the master's `p:otherStyle`; the table
style sets no size). PuppeteerGen draws 18pt too; pagination still counts such a cell at 12pt, as
PptxGenJS does.

Cells and runs inherit as in PptxGenJS: any falsy option (`false`, `""`, `null`, but not `0`) is
filled from the table or the cell, so `bold: false` in a bold table is bold. A cell's text is kept
only when truthy: `{ text: 0 }`, `{ text: false }` and `{ text: true }` are empty cells (a plain
`0` cell still shows `0`).

## Shapes

| Property                        |                                             Observed default | PuppeteerGen behavior |
| ------------------------------- | -----------------------------------------------------------: | --------------------- |
| Position and size               |                                   x=1in, y=1in, w=1in, h=1in | Implemented           |
| Line when omitted               |                                                         None | Implemented           |
| Supplied line color             |                                                     `333333` | Implemented           |
| Supplied line width             |                                                          1pt | Implemented           |
| Supplied line dash              |                                                        Solid | Implemented           |
| Line head size (no `w`/`len`)   | Medium: 3 line widths (3.5 for `arrow`), from at least 0.7mm | Implemented           |
| Supplied fill type/transparency |                                                   Solid / 0% | Mapped                |
| Alignment                       |                                                         Left | Mapped                |
| Rotation/flips                  |                                                    0 / false | Mapped                |
| Arc angle/thickness             |                                             `[270, 0]` / 0.5 | Mapped                |

## Images and media

| Area                          |                          Default |
| ----------------------------- | -------------------------------: |
| Image position                |                     x=0in, y=0in |
| Image size                    |                        1in × 1in |
| Image transform               | Rotation 0; flips/rounding false |
| Image transparency            |                               0% |
| Image sizing without `sizing` |                   Stretch to box |
| Media position                |                     x=0in, y=0in |
| Media size                    |                        2in × 2in |
| Media type                    |                            Audio |
| Media fallback extension      |                              MP3 |
| Media cover                   |   PptxGenJS built-in play button |

These values are mapped now and will be consumed as image/media compatibility
is expanded.

## Charts

Chart defaults are fully mapped even though chart rendering is pending. The
contract includes:

- Position `x=1`, `y=1`, size `50% × 50%`.
- Automatic plot area (PptxGenJS writes `<c:layout/>`): 2% of the chart height between the edge, the
  legend and the axis labels, plus a 1.2em line per legend and label row, as LibreOffice lays it out.
  A left, right or top-right legend gets a band beside the plot area on every chart type: its widest
  entry (key, 5px gap and text) and a 9.75pt inset on each side; the axis labels stay an inset clear
  of a left legend.
- 12pt axis labels, 18pt titles, and 10pt value-axis titles and legend, which PptxGenJS writes without
  a size, so Office draws its 10pt chart text default.
- Arial for the title, axis titles, axis labels and data labels, which PptxGenJS writes as
  `<a:latin typeface="Arial">` when no font option is set; the legend, which PptxGenJS writes
  without a font, uses the theme body font (Calibri), as LibreOffice draws it. Without Microsoft
  fonts, Arial resolves to the metric-compatible Liberation Sans: through fontconfig in Chromium
  and LibreOffice, and through the WASM renderer's alias table.
- Bar direction/grouping, 3D shape, gaps, overlap, and rotations. A stacked or percent-stacked chart's
  gap width is 50% when `barGapWidthPct` is unset or 0, as PptxGenJS writes it (150% otherwise).
  `barGrouping` applies as PptxGenJS writes `<c:grouping>`: a bar chart is clustered, stacked or
  percent-stacked (clustered by default and for `standard`), a bar3D chart any of the four (standard by
  default), an area chart stacked only for `stacked`, and a line or any other chart always standard.
- Legend, data-label, axis visibility, and data-table flags.
- Data labels: 12pt black Arial, `#,##0` (a pie or doughnut: `0%` with `showPercent`, else `General`),
  outside a clustered bar's end, in a stacked bar's or a doughnut ring's center, right of a line point
  and inside a pie slice when PptxGenJS writes no `c:dLblPos`; a pie label puts its series name, category,
  value and percentage on separate lines, as LibreOffice and PowerPoint draw them. PptxGenJS deletes every `dataLabelPosition`
  on area, radar, bar3D and doughnut charts: LibreOffice centers an area label, puts a radar or scatter
  label right of its point and a bar3D label above its bar. `showSerName` joins the series name and the
  value with `; ` on the LibreOffice target and `, ` on the PowerPoint one; a scatter chart's `showLabel` draws each point's own label (its series' `labels`),
  and a bubble chart's `showValue` prints the bubble size on the LibreOffice target (its y value on the
  PowerPoint one, measured). A combo chart's chart type takes its own label options.
- Legend keys: a bar, area or pie entry is a filled square at 0.6 of the legend font size (8px at
  10pt), as Office and LibreOffice draw it; a line entry shows its line and marker.
- Line cap/dash/width, marker shape/size/border, and smoothing.
- Outside major tick marks on the category axis, which PptxGenJS writes on every chart but scatter.
- Tick mark names: PptxGenJS 4.0.1 types `catAxisMajorTickMark`, `catAxisMinorTickMark`,
  `valAxisMajorTickMark` and `valAxisMinorTickMark` as `"none" | "inside" | "outside" | "cross"` and
  writes the value as given, but OOXML's `ST_TickMark` allows only `none`, `in`, `out` and `cross`.
  LibreOffice 26.2.6 draws no tick for `"inside"` or `"outside"`, and PdfLapas follows it; PowerPoint
  likely cannot open such a file (#630). The untyped `"in"` and `"out"` draw inner and outer ticks and
  write valid OOXML.
- Category axis: 12pt black Arial labels, no gridlines (`catGridLine` unset writes `style: none`; a
  set one is 1pt solid 888888 with flat caps unless given), and a hidden title "Axis Title" at
  Office's 10pt. A bottom title lowers the plot by two plot-area gaps and 1.71 title font sizes, as
  LibreOffice lays it out.
- Axis label positions: category labels `low` on column, line and area charts and `nextTo` on
  horizontal bar charts; value labels `nextTo`, but `low` on horizontal bar charts; both `nextTo` on
  scatter charts whatever is set, as PptxGenJS writes `tickLblPos`. `nextTo` labels sit beside the
  axis line wherever it crosses the plot (at 0 with negative values, or at `valAxisCrossesAt` and
  `catAxisCrossesAt`), over the series, while the axis title stays at the plot's edge, as LibreOffice
  draws them.
- Scatter gridlines: 1pt solid D9D9D9 on both axes when `catGridLine` or `valGridLine` is unset, as
  PptxGenJS writes them; a set `valGridLine` replaces the default whole (a missing color is 888888).
  A bubble chart keeps the other charts' defaults: no x gridlines and 888888 y gridlines.
- Plot area: no fill and no border; a `plotArea.border` without `pt` or `color` is 1pt 363636, and a
  `plotArea.fill` without a color is no fill. `layout` places the inner plot rectangle with `x || 0`,
  `y || 0`, `w || 1`, `h || 1` of the chart frame (a pie, doughnut or radar chart's box, a bar3D
  chart's plot area); a value outside 0..1 is dropped with a warning. The deprecated top-level `fill`
  sets the plot area's fill color and `border` replaces its border, as PptxGenJS 4.0.1 reads them.
  LibreOffice draws no plot-area fill or border on pie, doughnut, radar or bar3D charts, so those
  options throw there; PowerPoint draws them, around a pie, doughnut or radar chart's square box and a
  bar3D chart's plot area.
- Radar value axis: at most two steps on the LibreOffice target, as LibreOffice scales it (0..10 by 5
  for a maximum of 7, 0..40 by 20 for 23), and the 2D value-axis scale in at most seven steps on the
  PowerPoint one (0..8 by 2 for 7, 0..25 by 5 for 23, 0..140 by 20 for 130), numbered on the first spoke; its gridlines are the rings, its axis line every
  spoke, and the categories run clockwise from the top.
- Pie angle, doughnut hole size, radar style, and blank-value behavior.
- bar3D view: `rotX` 30, `rotY` 30 and perspective 30 (a 15° field of view) project the box, with one
  slot per category and per series, centered with 12.5% of the chart width on each side.
- A single-series bar3D chart with more than one `chartColors` entry outlines each box in
  `chartColors[index]` (a 0.4pt hairline, as LibreOffice draws an `<a:ln>` without a width). PptxGenJS
  writes that point (and each point of a single-series bar chart with `lineSize: 0`) without a fill, so
  LibreOffice fills it in the theme's accent1, 4472C4, and keys the legend in the series color.
  PowerPoint lists each point of a single-series bar or bar3D chart with `<c:dPt>` in the legend, keyed
  as drawn; a combo chart's bar type keeps the series entry.
- bar3D value axis: PowerPoint draws its line and tick marks on the wall's edge; LibreOffice draws
  neither, so the line and tick options draw nothing there.
- Combo charts: each chart type styles its own series (`chartColorsOpacity`, `dataBorder`, line and
  marker options, `invertedColors`, `dataLabelBkgrdColors`). The bar type's `barDir` (its own, else the chart's)
  turns the whole combo: PowerPoint draws the bars in it whatever the chart's `barDir` says. On a horizontal combo
  PowerPoint draws a line as on a column chart over the same plot (categories across, the value axis's scale up);
  LibreOffice draws it along the bars. On PowerPoint a line on both secondary axes (`secondaryValAxis` and
  `secondaryCatAxis`) runs across its categories, drawn in a row under the plot over the primary value labels, and up the
  secondary value axis at the plot's right edge, numbered right of it (`nextTo`) or left of the category names (`low`,
  PptxGenJS's default when the chart's `barDir` is `bar`). Areas, a secondary value axis alone or under bars, reversed or
  logarithmic axes and date axes on a horizontal combo with a line throw until measured. An option PptxGenJS ignores in a type's options throws, naming it and saying to
  set it in the chart options. A line type's markers are filled in `chartColors[i]`, `i` the series'
  index in the whole chart, on the PowerPoint target, as PptxGenJS writes them; LibreOffice fills them in
  the line color. Smoothing follows the first line type's `lineSmooth` on the
  LibreOffice target and each type's own on the PowerPoint one. A fixed `valAxisMajorUnit` widens the
  automatic bounds to whole steps (3..8 by 2 is 0..10). `valAxes` entries take the chart-level
  `valAxis*` options under their own, as PptxGenJS writes them.
- Secondary axes: a type with `secondaryValAxis` gets a value axis on the right. A type with
  `secondaryCatAxis` (with `catAxes[1]`, which takes the chart-level `catAxis*` options under its own)
  draws its category labels and title: on the PowerPoint target in a second row under the primary
  labels, its title under the primary title, and `maxMin` reverses the type's series with the labels;
  on the LibreOffice target over the primary labels, its title above the plot area, and `maxMin`
  reverses the labels only. `high` puts the labels above the plot on both. PowerPoint cannot open PptxGenJS 4.0.1's XML for a
  secondary value axis without a secondary category axis (its `<c:crossAx>` names an axis it never
  writes), so such charts follow LibreOffice on both targets.
- Data tables: PowerPoint draws none on a scatter or bubble chart, so `showDataTable` draws nothing
  there; LibreOffice draws a malformed one, so those throw. A bar3D chart's table stands under the
  box, with its borders and keys on both targets.
- Chart/plot borders, gridline defaults, format codes, and both complete color
  palettes used by PptxGenJS.

These values deliberately follow runtime normalization where it differs from
the type comments.

## Export

PptxGenJS defaults are recorded as compression disabled, `blob` output, and
`Presentation.pptx`. PuppeteerGen's `write()` defaults to a `blob` of the PDF,
`stream()` returns a Node `Buffer`, and `compression` is accepted but ignored
because it only selects zip DEFLATE vs STORE. `writeFile()` has no default file
name: it requires `fileName`, replaces a trailing `.pptx` with `.pdf` and
appends `.pdf` to any other name that does not end in it.

## Other mapped defaults

| Area                         |            Default | Status                      |
| ---------------------------- | -----------------: | --------------------------- |
| Bullet indentation           |               27pt | Mapped; rendering pending   |
| Default bullet character     |                `•` | Mapped; rendering pending   |
| Table/auto-page slide margin |              0.5in | Mapped; auto paging pending |
| Numbered bullet style/start  | `arabicPeriod` / 1 | Mapped; rendering pending   |

## Verification

Run fast behavioral checks with `bun test`. Run the renderer comparison with
`bun run test:visual`. The visual test renders a shared fixture through both
PptxGenJS and PuppeteerGen and fails when normalized RMSE exceeds the configured
threshold.
