#!/usr/bin/env sh
# Build the WASM text renderer (crates/pdf-wasm) and copy it next to its TS loader in packages/wasm/src/.
#
# Committed outputs: the wasm-bindgen glue (.js/.d.ts), so the TS side typechecks without Rust, and
# pdf_wasm_bg.wasm.sha256. CI rebuilds and fails on any diff, so a stale glue or a
# non-reproducible .wasm cannot merge. The .wasm itself is gitignored; CI ships it in @pdflapas/wasm.
#
# Toolchain: rustc from rust-toolchain.toml; wasm-pack, wasm-bindgen and wasm-opt from
# crates/wasm-toolchain.env, downloaded and checksum-verified into crates/target/wasm-tools/.
# Without rustc 1.96.0 on a linux-x86_64 host, the build reruns itself in the pinned Rust image.
#   WASM_BUILD=docker  always build in Docker (npm run build:wasm:docker)
#   WASM_BUILD=host    never fall back to Docker (also implied by CI=true)
# wasm-opt flags (bulk-memory, nontrapping-fptoint, ... that Rust >= 1.87 emits) live in
# crates/pdf-wasm/Cargo.toml.
set -eu
cd "$(dirname "$0")/../.."
root=$PWD
. crates/wasm-toolchain.env

# Spike measured 850 KB; 0.2.0 built 912,028 B. ~5% headroom: growth past it needs a deliberate bump.
# +4,404 B: tab stops (parley inline boxes), measured on top of the line-box fix (958,384 B).
# +6,510 B: table drawing (#57), 962,788 -> 970,914 B measured on top of tab stops; budget = that size.
# +38 B: Liberation Sans before the CJK fallback face, measured on top of tables and synthetic styles.
# +1,120 B: PDF link annotations (krilla's annotation, URI action and page destination writers), 970,586 -> 972,072 B measured; budget = that size.
# +12,462 B: shadows and text glow (capture, flattening, stroker, coverage raster, EDT dilation, box blur, soft-masked image), 972,072 -> 984,534 B measured; budget = that size.
# +30,024 B: the HTML profile reader (#69: strict tokenizer, profile-to-model mapping, renderHtml binding), 984,534 -> 1,014,558 B measured; budget = that size.
# -56,463 B: the JSON model reader and serde/serde_json removed (#69 phase 5: renderHtml is the only input), 1,014,558 -> 958,095 B measured; budget = that size.
# -40 B: the line-box strut leaves the text allow-lists (#69 phase 6), 958,095 -> 958,055 B measured; budget = that size.
# -95 B: the print snap and dash rewrite leave the shape allow-lists; the dash pattern is read from stroke-dasharray (#69 phase 6), 958,055 -> 957,960 B measured; budget = that size.
# +93 B: the table offset leaves the table allow-list (#69 phase 6); raw -26 B, gzip packs it worse, 957,960 -> 958,053 B measured; budget = that size.
# -112 B: font-family is exactly one quoted family; the bullet copy is checked too (#69 phase 7), 958,053 -> 957,941 B measured; budget = that size.
# +17,807 B: chart SVG (#69 phase 8a: strict SVG subset reader, gradients, clip paths, SVG text), 957,941 -> 975,748 B measured; budget = that size.
# +7 B: the SVG reader and drawing renamed from chart to svg (#69 phase 8b, shared with SVG images); only embedded source paths change, 975,748 -> 975,755 B measured; budget = that size.
# +6,425 B: SVG images (#69 phase 8b: data URI reading, viewBox/preserveAspectRatio fit, +2,136 B; the subset's named colors +1,755 B; rotate/skew +47 B; style, circle, rx/ry, opacity, fill-rule, transform lists and the XML prolog +2,487 B), 975,755 -> 982,180 B measured; budget = that size.
# +16,569 B: GIF images (krilla's GIF decoder, first frame; #17), 982,180 -> 998,749 B measured; budget = that size.
# +44,714 B: WebP images (krilla's image-webp decoder, lossy and lossless, first frame; #17; the skip warning path goes), 998,749 -> 1,043,463 B measured; budget = that size.
# +1,135 B: components made of sized boxes (#69 phase 8c: box reader lowered to the SVG display list; the component warning path goes), 1,043,463 -> 1,044,598 B measured; budget = that size.
# +1,133 B: document properties (#102: profile v2 <title>, author and description read into krilla's Info dictionary and XMP writer), 1,044,598 -> 1,045,731 B measured; budget = that size.
# +1,594 B: company and revision as custom Info keys (#102: an incremental update after krilla's output, which has no field for them), 1,045,731 -> 1,047,325 B measured; budget = that size.
# +318 B: slide links by the slide number in id="slide-N" (#102: hidden slides are not in the document, so a link to slide N jumps to the page that shows it), 1,047,325 -> 1,047,643 B measured; budget = that size.
# -561 B: face fills read from the HTML, the Rust copy of the shading factors removed (#43), 1,047,643 -> 1,047,082 B measured; budget = that size.
# -13 B: the project renamed to PdfLapas (error messages, the v2 profile meta names beside the frozen v1 ones, the /pdflapas source path remap), 1,047,082 -> 1,047,069 B measured; budget = that size.
# +186 B: font-kerning: none on a run (the PowerPoint rendering target) turns parley's kern feature off, 1,047,069 -> 1,047,255 B measured; budget = that size.
# +1,279 B: resource limits (#160: image header sizes for the pixel limits, effect flattening tolerance from the path extent, glow count per text box), 1,047,255 -> 1,048,534 B measured; budget = that size.
# +94 B: profile colors and keywords parsed once into typed model values, every color strictly (#152: error messages naming the property, the keyword tables), 1,048,534 -> 1,048,628 B measured; budget = that size.
# +9 B: a tab within 0.01px before a stop counts as on it, so float rounding cannot send the next tab back to that stop (#161), 1,048,628 -> 1,048,637 B measured; budget = that size.
# +1,408 B: tab layout measures each line once and re-breaks only when a widened tab moves text to another line, within a re-break budget (#161: per-line cluster table sorted by byte offset), 1,048,637 -> 1,050,045 B measured; budget = that size.
# -67 B: flag parameters and tuple results replaced by named enums and structs, draw_layout split (#158), 1,050,045 -> 1,049,978 B measured; budget = that size.
# +306 B: the shrink-to-fit rule read from data-text-fit-step, -max-steps and -tolerance instead of renderer constants (#154: three attributes and their errors), 1,049,978 -> 1,050,284 B measured; budget = that size.
# +60 B: a table cell's data-text-fit other than none is a profile error instead of a "shrink-to-fit not applied" warning (#197: the longer error message), 1,050,284 -> 1,050,344 B measured; budget = that size.
# +821 B: every underline style drawn (#205: double, dotted and dashed bands, the wavy band, the text-decoration-style and data-underline-style keywords), 1,050,344 -> 1,051,165 B measured; budget = that size.
# +181 B: the last line and a line ending in a soft break take their own baselines (#234: data-mark-baseline and data-break-baseline read, parley break reasons), 1,051,165 -> 1,051,346 B measured; budget = that size.
# +1,063 B: each table grid edge drawn once and each run of edges with the same border stroked as one line (shared edges resolved per grid line), 1,051,346 -> 1,052,409 B measured; budget = that size.
# +4 B: an empty paragraph keeps a raised or lowered empty run's offset out of its line box, as Chromium does, 1,052,409 -> 1,052,413 B measured; budget = that size.
# +369 B: line breaks where Chromium has them (parley's Chromium break override: Blink's ASCII pair table, a break after every space run), 1,052,413 -> 1,052,782 B measured; budget = that size.
# +1,580 B: run faces no registered font provides are reported with the objects asking for them and the fallback drawn instead (#287: the family check per run, the read-only MissingFont class across the wasm boundary), 1,052,782 -> 1,054,362 B measured; budget = that size.
# +211 B: every PDF names PdfLapas as its /Creator and /Producer (#292: the Info entries and their XMP counterparts), 1,054,362 -> 1,054,573 B measured; budget = that size.
# +235 B: synthetic bold and italic follow the run's data-synthetic-bold and data-synthetic-italic, Chromium's 1/32 em stroke and 0.25 shear when omitted (#290: the two attributes and their errors), 1,054,573 -> 1,054,808 B measured; budget = that size.
# +69 B: a td must have padding 0px, the cell margin being its text's padding (#291: the check and its error message), 1,054,808 -> 1,054,877 B measured; budget = that size.
# +2,288 B: the caller's Creator, Producer, Keywords and dates (pdfMetadata: the profile's ISO date reader and krilla's date and keyword writers, Info and XMP, now reachable), 1,054,877 -> 1,057,165 B measured; budget = that size.
# +411 B: a line as wide as its box stays on it, by Blink's LayoutUnit fit test (#288: the line breaking loop with its own fit and alignment widths), 1,057,165 -> 1,057,576 B measured; budget = that size.
# +351 B: a character the run's face lacks takes the Noto Sans CJK face of the run's lang, as Chromium's fontconfig fallback does (#289: the lang read from the run and the lang-to-face table), 1,057,576 -> 1,057,927 B measured; budget = that size.
# -427 B: a raised or lowered run no longer grows its line in pdf-core; the line box comes grown or not from the HTML, per target (#298: stack_lines loses the per-run loop), 1,057,927 -> 1,057,500 B measured; budget = that size.
# +1,363 B: each word of a run takes its own letter-spacing from a span inside the run (wordCharacterSpacing: the word span reader and the per-word letter spacing), 1,057,500 -> 1,058,863 B measured; budget = that size.
# -35 B: a character reference is found by byte, so one before a multibyte character no longer fails (the window no longer slices a str), 1,058,863 -> 1,058,828 B measured; budget = that size.
# +778 B: the PowerPoint target's fallback faces and non-breaking hyphen (#289: the font-family list reader, the chain and the registered-face check in family_stack, the U+2011 rewrite of a run's text), 1,058,828 -> 1,059,606 B measured; budget = that size.
# +143 B: a picture's inner shadow is drawn over it (#205: the blurred outside of the moved silhouette, kept inside it), 1,059,606 -> 1,059,749 B measured; budget = that size.
# -243 B: a row a merged cell ends in reads its height from its cells' text min-height (the CSS property and the fold into the row height), 1,059,749 -> 1,059,506 B measured; budget = that size.
# +167 B: an underlined run states its geometry for Chromium, and the reader accepts only the band it draws (#378: text-decoration-thickness and text-underline-position from-font, text-decoration-skip-ink none, and their errors), 1,059,506 -> 1,059,673 B measured; budget = that size.
# +30 B: a paragraph's text-justify is read, inter-word or an error (the allow-list entry, the check and its error message), 1,059,673 -> 1,059,703 B measured; budget = that size.
# +433 B: PowerPoint's double, wavy and heavy underline shapes around the post band and one band per line, averaged by width (#379: the shapes, the zigzag, the line's band, data-underline-heavy and its error), 1,059,703 -> 1,060,136 B measured; budget = that size.
# +202 B: a fontMetrics underline band in place of the post band (#391: the em offset and thickness reader, its error and the band per run), 1,060,136 -> 1,060,338 B measured; budget = that size.
# +1,894 B: malformed or hostile HTML no longer aborts the instance or burns seconds (GHSA-fmx3-qwqc-h37c: the negative size and stroke width checks, the SVG number range and path data scan, the placed-path check and its warning, the effect sample budget), 1,060,338 -> 1,062,232 B measured; budget = that size.
# +195 B: glyph runs, clip paths, SVG opacity layers and images krilla cannot place are skipped and reported, not unwrapped (GHSA-fmx3-qwqc-h37c: the box checks and the skipped SVG group), 1,062,232 -> 1,062,427 B measured; budget = that size.
# +210 B: a font whose head.unitsPerEm OpenType forbids is not registered (GHSA-fmx3-qwqc-h37c, found by fuzzing add_font: the head table read per face and the range check), 1,062,427 -> 1,062,637 B measured; budget = that size.
# +2,561 B: underlines and strikes drawn from the pieces and bands the HTML states (#396, #397, #489: the data-underline and data-strike parser, per-line segments joined across glyph runs, stroked waves, the line band), 1,062,637 -> 1,065,198 B measured; budget = that size.
# +45 B: U+2011 drawn as U+2010 where the HTML says so (#289: data-non-breaking-hyphen "hyphen", the LibreOffice target's), 1,065,198 -> 1,065,243 B measured; budget = that size.
# +750 B: line-band underlines of one look run on across runs and a zigzag line in band thicknesses, as PowerPoint draws them (#397: join_line_band and the unitless zigzag line), 1,065,243 -> 1,065,993 B measured; budget = that size.
# +89 B: a picture's inner shadow turns and flips with it, as in PowerPoint and Chromium (#345: the offset rotated into the box's space), 1,065,993 -> 1,066,082 B measured; budget = that size.
# +194 B: text mirrored back inside a box flipped one way, as PowerPoint and LibreOffice draw it (#627: .text-content transform: scaleX(-1)), 1,066,082 -> 1,066,276 B measured; budget = that size.
# +99 B: HTML nested deeper than MAX_ELEMENT_DEPTH refused and too-deep SVG images reported, as the other backends do (#667: the depth check in profile/dom.rs), 1,066,276 -> 1,066,375 B measured; budget = that size.
# +182 B: pdf-core shares one font collection across renderers for the native pool (#612: add_shared_font), 1,066,267 -> 1,066,449 B measured; budget = that size.
# +603 B: underlines and strikes past MAX_RENDER_DECORATION_PIECES per render reported, as the PDFKit renderer does (#671: piece_count and the per-render budget), 1,066,449 -> 1,067,052 B measured; budget = that size.
# +127 B: a shrink rule past MAX_TEXT_FIT_STEPS refused with the PDFKit renderer's message (#671: the bound in profile/text.rs), 1,067,052 -> 1,067,179 B measured; budget = that size.
# +126 B: a table past MAX_TABLE_GRID_CELLS reported and not drawn, as the PDFKit renderer does (#671: the grid check in draw_object), 1,067,179 -> 1,067,305 B measured; budget = that size.
# +6,073 B: keycaps drawn as PowerPoint draws them (#606: the <svg class="keycap"> reader, its inline box and its ring and base drawing), 1,067,305 -> 1,073,378 B measured; budget = that size.
# +596 B: PowerPoint's stacked text in columns (#654: text::layout::Columns and the column offsets in draw_layout), 1,073,378 -> 1,073,974 B measured; budget = that size.
# +366 B: eaVert and mongolianVert text drawn vertically, its East Asian characters reported (#654: TextDirection::EastAsianVertical and MongolianVertical), 1,073,974 -> 1,074,340 B measured; budget = that size.
# +248 B: eaVert and mongolianVert East Asian glyphs drawn upright, their em box centred on the line, as PowerPoint draws them (#714: RunPaint::upright_east_asian and the turned glyph transform in draw_glyphs), 1,074,340 -> 1,074,588 B measured; budget = that size.
# +1,207 B: stacked columns sized, widened for the paragraph mark and decorated as PowerPoint draws them (#712, #713: data-mark-line-height and data-cell-room, Columns::place's last column and ColumnCell, draw_column_underlines), 1,074,588 -> 1,075,795 B measured; budget = that size.
# +529 B: bullets in stacked columns laid out as PowerPoint draws them (#715: the marker's cells down the first column, Bullet::text_start and letter_spacing, Columns::starts), 1,075,795 -> 1,076,324 B measured; budget = that size.
# +243 B: a stacked bullet's marker moved with its centred or right-aligned first column, as PowerPoint draws it (#715: Columns::place returns the first column's shift), 1,076,324 -> 1,076,567 B measured; budget = that size.
# +998 B: keycaps in vertical text, turned with a vertical line's glyphs or stepping their ring down a stacked column (#741: the keycap reader's turned and stacked forms, Columns::place's keycap pitch), 1,076,567 -> 1,077,565 B measured; budget = that size.
# +1,132 B: keycaps stacked by glyph ink with their U+20E3 square below the ring, as PowerPoint draws a stacked box with a keycap (#740: KeycapMark, the keycap reader's mark <rect>, its pitch in Columns::place and its square in draw_keycap), 1,077,565 -> 1,078,697 B measured; budget = that size.
# +41 B: stacked columns anchored `unsafe center` / `unsafe end`, overflowing the box from the anchor as PowerPoint draws them (#715: the align-content values the profile reader accepts), 1,078,803 -> 1,078,844 B measured; budget = that size.
# +13 B: the line breaker's fit tested on 1/512 px, the print zoom's LayoutUnit, so a kerned line PowerPoint wraps 0.005pt past its box wraps here too (#395: `BREAK_UNIT` in break_lines; gzip noise of one constant), 1,078,844 -> 1,078,857 B measured; budget = that size.
# +1,802 B: each line start's East Asian faces drawn as PowerPoint picks them again at a wrap (#721: data-line-start-faces, its reader and the relayout in layout_text), 1,078,857 -> 1,080,659 B measured; budget = that size.
# +298 B: a stacked column as wide as its cells' largest parts above and below the baseline added, and a stacked character stepping its word's letter-spacing (#746, #712: `ColumnExtent.descent`, the word spacing in `Columns::place`), 1,080,659 -> 1,080,957 B measured; budget = that size.
# +130 B: an upright stacked glyph's advance and baseline from the face's vhea ascent and descent, as Chromium steps it (#756: `vertical_metrics` in Columns::place), 1,080,957 -> 1,081,087 B measured; budget = that size.
# +467 B: a stacked column's underlines in its largest run's band and columns that run past a bottom inset smaller than
# their cell room (#761, #765: `draw_column_bands` and the `.text-content` height read in `text_box`), 1,081,087 -> 1,081,554 B measured; budget = that size.
# +945 B: an `eaVert` or `mongolianVert` line with East Asian text on Chromium's central baseline, each run moved by its
# `left` and `top` (#714: the primary face probe in layout_text, `RunPaint.along`), 1,081,288 -> 1,082,233 B measured; budget = that size.
# +47 B: a wrapped stacked paragraph's columns before its last moved by its `data-wrap-shift` (#779: the column-shift loop in
# layout_text), 1,082,233 -> 1,082,280 B measured; budget = that size.
# -17 B: a stacked column's underline on the advance of its widest underlined character, in that run's band (#769: the
# widest-glyph tracking in draw_column_underlines, `ColumnCell.under` gone), 1,082,280 -> 1,082,263 B measured; budget = that size.
# +368 B: an upright run's decorations on their own baseline (`data-decoration-left`) and its italic leaning about the glyph's
# edge (`data-italic-pivot`, #714: line_segments, draw_glyphs), 1,082,263 -> 1,082,631 B measured; budget = that size.
# +103 B: an emoji with U+FE0F drawn in its run's own emoji faces before Noto Color Emoji (#745: the emoji family stacks
# in layout_text), 1,082,631 -> 1,082,734 B measured; budget = that size.
# +483 B: an upright italic run's `data-italic-pivot-offset` accepted and checked as a length (#797: the run attribute list and
# its check in the profile reader), 1,082,734 -> 1,083,217 B measured; budget = that size.
# +401 B: `data-underline-line-band="<grid>px"` read and a line's averaged band rounded to it (#794: the profile reader's
# check and line_band), 1,083,217 -> 1,083,618 B measured; budget = that size.
# +920 B: a highlight drawn as a band under its box's glyphs, about its decorations' baseline (#819: `data-highlight-band`,
# its reader and checks, the band pass in draw_text), 1,083,618 -> 1,084,538 B measured; budget = that size.
# +61 B: a line-band underline's straight pieces rounded to its grid at the line's thickness, up or `down` (#794:
# grid_piece and the reader's ` down`), 1,084,538 -> 1,084,599 B measured; budget = that size.
# +165 B: a line's upright underlines moved to the lowest of their runs' win baselines (#797: lower_upright_underlines),
# 1,084,599 -> 1,084,764 B measured; budget = that size.
# +320 B: a line's double underlines in the East Asian shape when its first run starts with East Asian text (#794:
# `data-underline-east-asian` and its start flag read, the line's pick in draw_layout), 1,084,764 -> 1,085,084 B
# measured; budget = that size.
# +36 B: a line-band underline's top floored to the 1/600 in grid from the text block's top (#794), 1,085,084 ->
# 1,085,120 B measured; budget = that size.
# -347 B: right-to-left tab stops counted from the line's right edge, the warning for them gone (#205), 1,085,120 ->
# 1,084,773 B measured.
# +18,025 B: a picture's shadow cast by its alpha, read with the png, gif and image-webp decoders krilla already
# depends on (#205), 1,084,773 -> 1,102,798 B measured.
# -1,368 B: a line's adjacent glyph runs of one paint, face, size and baseline drawn as one text object (#836),
# 1,102,798 -> 1,101,430 B measured.
# -7 B: a shape's drop-shadow() blur doubled back from its deviation, as a picture's (#840), 1,101,430 -> 1,101,423 B
# measured.
# +5,034 B: embedded @font-face fonts read from the head and registered for their render (#688), 1,101,423 ->
# 1,106,457 B measured; budget = that size.
# +401 B: a word span's `data-pieces` read as a word span per piece (#773), 1,106,457 -> 1,106,858 B measured; budget =
# that size.
# +904 B: an embedded font's WOFF tables inflated with fdeflate (#845), 1,106,858 -> 1,107,762 B measured; budget =
# that size.
# +780 B: a line start face's shift read from data-line-start-faces and drawn with a moved copy of its run's paint
# (#825), 1,107,762 -> 1,108,542 B measured; budget = that size.
# +1,336,866 B: component markup is laid out by Blitz (html5ever, Stylo, Taffy) so a component's HTML and CSS draw
# as in Chromium (#101); the accepted ceiling for it is about 3 MB. 1,108,542 -> 2,445,408 B measured; budget = that
# size.
# +1,811 B: CSS in component markup that would fetch (@font-face, @import, url()) is an error by name (#101),
# 2,445,408 -> 2,447,219 B measured; budget = that size.
# +5,699 B: the component display list (#871: glyph runs shaped by Blitz drawn as given, nested opacity and clip
# groups, the JSON writer and the componentDisplayList binding PDFKit draws components from), 2,447,219 -> 2,452,918 B
# measured; budget = that size.
# +753 B: each component glyph run maps its glyphs to its own clusters' text, not its shaped run's, so a line of
# styled spans in one face reads once (#878), 2,452,918 -> 2,453,671 B measured; budget = that size.
# +274 B: slide text and components share one glyph run cluster walk, so a returning style's glyphs map to their own
# text (#883), 2,453,671 -> 2,453,945 B measured; budget = that size.
# +3,173 B: component fonts resolved as in Chromium (#880): generic families as its default font settings name them,
# oblique taking a family's italic face, and per-script fallback along the slide text's chain, keyed by the ICU script
# names parley already links, 2,453,945 -> 2,457,118 B measured; budget = that size.
# +692 B: component glyphs whose ink misses their clips are left out, as Chromium leaves them out of its PDF (#879: the
# clip bounds on the walk, each glyph's outline box, a run split at the glyphs it drops), 2,457,118 -> 2,457,810 B
# measured; budget = that size.
# +281 B: blitz-dom vendored unchanged (#880), so its panic locations name vendor/blitz-dom/src/... instead of the
# registry path and compress differently, 2,457,810 -> 2,458,091 B measured; budget = that size.
# -319 B: component lines laid out unquantized and set from the unrounded box (#880), 2,458,091 -> 2,457,772 B measured;
# budget = that size.
# +13,457 B: component tables (#888): collapsed border resolution and the auto layout column widths in blitz-dom, and
# the table walk in pdf-core, 2,457,772 -> 2,471,229 B measured; budget = that size.
# +5,957 B: component <img> and inline <svg> (#890): the replaced-element walk and object-fit placement in pdf-core and
# the display list image op, 2,471,229 -> 2,477,186 B measured; budget = that size.
# +8,526 B: component box effects (#892): dashed, dotted and double borders, box-shadow masks, linear and radial
# gradients and transforms in pdf-core's component walk, and their display list ops, 2,477,186 -> 2,485,712 B
# measured; budget = that size.
# -659 B: component letter-spacing, word-spacing and text-align: justify (#894): Parley already spaces and justifies
# the glyphs, so pdf-core only drops three refusals, 2,485,712 -> 2,485,053 B measured; budget = that size.
# +21,467 B: paginated HTML documents (#873): the @page reader, the fragmentation pass over the Blitz tree, the page
# split and the renderDocument binding, 2,485,053 -> 2,506,520 B measured; budget = that size.
# +13,727 B: paginated HTML page furniture (#873): @page :first, :left and :right, the 16 margin boxes with their
# page counters, and per-page sizes, 2,506,520 -> 2,520,247 B measured; budget = that size.
# +21,157 B: text decoration, list markers, floats and inset borders (#873): the decoration and marker drawing and
# glyph intercepts in pdf-core, Blitz's list numbering, and Taffy's float layout (the blitz-dom `floats` feature),
# 2,520,247 -> 2,541,404 B measured; budget = that size.
# +8,686 B: breaking inside flex lines, grid rows and table rows, and box-decoration-break (#873): the per-item page
# split, the stitching of the display list across breaks and the cloned fragment decorations in pdf-core,
# 2,541,404 -> 2,550,090 B measured; budget = that size.
# +18,511 B: loading a paginated document's URLs through the caller's loader (#873): the resource listing, the
# loaded-stylesheet, @import and @font-face checks, the url() background tiling in pdf-core and Blitz's net and
# @font-face paths it now reaches, 2,550,090 -> 2,568,601 B measured; budget = that size.
# +8,950 B: fixed and sticky boxes, named pages and the paginated document's display list for PDFKit (#873): the
# repeated fixed layer, the sticky offsets, the per-name runs and @page name cascade, and the pages JSON writer in
# pdf-core, 2,568,601 -> 2,577,551 B measured; budget = that size.
# +493 B: paginated HTML follow-ups (#902-#905): replaced elements kept whole and trailing margins left out of the
# document's length, line link boxes moved with their baselines, each fixed box painted at its place in the stacking
# order, and page names taken per table row and once per flex row or grid, 2,577,551 -> 2,578,044 B measured;
# budget = that size.
# +175 B: a border on only some sides drawn as those sides' bands in one path, not as an even-odd ring whose missing
# sides leave a hairline, 2,578,044 -> 2,578,219 B measured; budget = that size.
# -609 B: component fonts written with Chromium's ascent and descent (#880): the adjusted font copy for component
# text, 2,578,219 -> 2,577,610 B measured; budget = that size.
# +932 B: inline SVG as MathJax writes it (#918): metadata attributes, the root's vertical-align, currentColor and
# ex sizes, 2,577,610 -> 2,578,542 B measured; budget = that size.
# -266 B: right-to-left marks around tab placeholders in right-to-left paragraphs (#205), measured on top of #918,
# 2,578,542 -> 2,578,276 B; budget = that size.
# +74 B: slide text drawn in the font copy with Chromium's ascent and descent that only components took (#922), one
# font path instead of two, 2,578,276 -> 2,578,350 B measured; budget = that size.
# -345 B: chart SVG text faces in the missing-font check (#926), through the per-face lookup runs already used,
# 2,578,350 -> 2,578,005 B measured; budget = that size.
# +423 B: link line boxes without the space at a soft wrap (#915) and a layout size apart from the viewport for later
# named runs (#914), 2,578,005 -> 2,578,428 B measured; budget = that size.
# +134 B: images drawn from their unrounded layout position with edges on the 1/8 px print grid, and raster images
# written without /Interpolate (#923), 2,578,428 -> 2,578,562 B measured; budget = that size.
# +1,002 B: component fallback faces registered regular upright for synthesis, system-ui as the first fallback face, and Simplified Chinese keyed for fontique (#880),
# 2,578,562 -> 2,579,564 B measured; budget = that size.
# +14,776 B: MathML Core layout for fonts without a MATH table (#919) and KaTeX's table-based vertical lists (#920),
# 2,579,564 -> 2,594,340 B measured; budget = that size.
# +97,587 B: WOFF2 embedded fonts decoded with wuff and brotli-decompressor, mostly Brotli's static dictionary (#845),
# 2,594,340 -> 2,691,927 B measured; budget = that size.
# +8,648 B: synthetic bold glyphs embedded as an emboldened TrueType font (#936) and a blank last-resort font so images lay out without fonts (#933),
# 2,691,927 -> 2,700,575 B measured; budget = that size.
# -4 B: a sideways eaVert line moved across by its run's `left` (#867),
# 2,700,575 -> 2,700,571 B measured; budget = that size.
# +7,069 B: run faces matched to a face's legacy family and full name from its name table (#946), and a strike cut
# before the spaces hanging at a soft wrap (#948), 2,700,571 -> 2,707,640 B measured; budget = that size.
# +150 B: parley vendored with its quantization on Chromium's 1/8 px print grid, and Blitz's inline layout quantized
# again (#932), 2,707,640 -> 2,707,790 B measured; budget = that size.
# -144 B: Blitz's box edges snapped to the print zoom with its own copy of taffy's rounding, and parley's grid set per
# layout (#952), 2,707,790 -> 2,707,646 B measured; budget = that size.
# -457 B: a box's solid square border stroked or filled a rectangle per side as Chromium paints it, its sides no
# longer one trapezoid path (#954), 2,707,646 -> 2,707,189 B measured; budget = that size.
# +396 B: the viewport-unit search skips data: URLs' base64 payloads, so an inline font no longer leaves a document
# unzoomed (#958), 2,707,189 -> 2,707,585 B measured; budget = that size.
# +225 B: a cluster's face that maps it as written comes before one that maps only its decomposition, as PowerPoint
# draws U+226E (#947), 2,707,585 -> 2,707,810 B measured; budget = that size.
# +2,345 B: a shrunk spaced line moves its baseline by its data-text-fit-line rule (fixed, bottom or top share), as
# LibreOffice shortens it (#970), 2,707,810 -> 2,710,155 B measured; budget = that size.
# +464 B: krilla vendored with its Type 3 descriptors' Ascent and Descent left out (#880), so its panic locations name
# vendor/krilla/src/... instead of the registry path, 2,710,155 -> 2,710,619 B measured; budget = that size.
# -236 B: a strike's band top and a grid underline's lie on the 1/600 in grid, baseline and offset rounded apart (#942),
# 2,710,619 -> 2,710,383 B measured; budget = that size.
# -263 B: each line's baseline rounds onto a paragraph's data-baseline-grid from the block's top, not one shift for the
# first line (#826), 2,710,383 -> 2,710,120 B measured; budget = that size.
# +1,193 B: a vertical line's underline takes the band of the runs on its lowest upright baseline, not of every run (#942),
# 2,710,120 -> 2,711,313 B measured; budget = that size.
# +5,792 B: a variable font's named instances register as the families Windows lists (STAT names) and are shaped and
# drawn at their location (#861), 2,711,313 -> 2,717,105 B measured; budget = that size.
# +397 B: a text box's underlines and strikes move by its data-decoration-shift, PowerPoint's unstretched place (#942),
# on top of #754's per-line baselines, 2,717,588 -> 2,717,985 B measured; budget = that size.
# +2,456 B: budgets on untrusted input: a paginated document's depth measured on its DOM after a stray end tag, its
# decorations' pieces, its fonts' unpacked total and its URLs' schemes (#1023), 2,717,985 -> 2,720,441 B; budget = that size.
# -1,566 B: a component transform past f32 draws nothing (#1018), and paged/mod.rs's iterator chains are for loops
# (#1021), 2,720,441 -> 2,718,875 B measured; budget = that size.
# +886 B: the display-list writers refuse a number that is not finite instead of writing inf or NaN (#1018),
# 2,718,875 -> 2,719,761 B measured; budget = that size.
# -2,172 B: base64 0.23 and image-webp 0.2.5 (Dependabot #1033, #1036), 2,719,761 -> 2,717,589 B measured;
# budget = that size.
# +5,142 B: a paginated document's depth counted as html5ever builds it before it is parsed, a <base href> kept to the
# base URL's origin and overlapping WOFF tables refused (#1030), 2,717,589 -> 2,722,731 B measured; budget = that size.
# +7,648 B: kurbo 0.13.2, arrayvec 0.7.9 and smallvec 1.16.7 (Dependabot #1050), 2,722,731 -> 2,730,379 B measured;
# budget = that size.
# +49 B: data-spec-id allowed on objects, paragraphs, table rows and cells (#1064), 2,730,379 -> 2,730,428 B measured;
# budget = that size.
# +697 B: data-line-start-extents, the extents of a face picked again at a line start (#754), 2,730,428 -> 2,731,125 B
# measured; budget = that size.
# -216 B: nesting depth measured on the DOM html5ever builds for every document and component (#1110), and the Blitz
# font collection built once per renderer (#1098), 2,731,125 -> 2,730,909 B measured; budget = that size.
# +188 B: text-align-last: justify on a paragraph, for a flow's split justified paragraph (#1078), 2,730,909 ->
# 2,731,097 B measured; budget = that size.
# +621 B: clip-path on SVG shapes and text, drawn as a <g> around them would (#1080), 2,731,097 -> 2,731,718 B
# measured; budget = that size.
# +650 B: measured line extents placed cluster by cluster, a right-to-left line's hanging spaces left out (#1078),
# 2,731,718 -> 2,732,368 B measured; budget = that size.
# -70 B: vertical text measured in the box turned so its lines run left to right, stacked text not (#1078),
# 2,732,368 -> 2,732,298 B measured; budget = that size.
# -18 B: <noscript> content counted as elements before html5ever builds it (#1134), text-align-last refused off a
# justified paragraph (#1135), 2,732,298 -> 2,732,280 B measured; budget = that size.
# +18,786 B: Stylo 0.26 with stylo_taffy 0.3.0-beta.8, taffy 0.17 and rustc 1.96.0, stylo vendored (#1128),
# 2,732,280 -> 2,751,066 B measured; budget = that size.
# -95 B: a document without a root element refused, stale layout children cleared in inline layout (#1154),
# 2,751,066 -> 2,750,971 B measured; budget = that size.
# +2,195 B: upright East Asian glyphs step the vhea pair's sum, collection faces found by their legacy family (#942),
# 2,750,971 -> 2,753,166 B measured; budget = that size.
# -73 B: chart text of a legacy family laid out at that face's weight (#942), 2,753,166 -> 2,753,093 B measured; budget
# = that size.
GZIP_BUDGET=2753093

locked=$(sed -n '/^name = "wasm-bindgen"$/{n;s/^version = "\(.*\)"$/\1/p;}' crates/Cargo.lock)
if [ "$locked" != "$WASM_BINDGEN_VERSION" ]; then
    echo "crates/Cargo.lock has wasm-bindgen $locked, crates/wasm-toolchain.env pins wasm-bindgen-cli $WASM_BINDGEN_VERSION: they must match" >&2
    exit 1
fi

WITH_RUST_SOURCED=1
. scripts/with-rust.sh
if [ "$(uname -sm)" != "Linux x86_64" ]; then
    # shortcut: prebuilt tools are pinned for linux-x86_64 only; add per-platform sums if contributors need native builds.
    problem="host is $(uname -sm), the pinned tools are linux-x86_64"
fi
if [ "$mode" = docker ] || { [ -n "$problem" ] && [ "$mode" = auto ]; }; then
    [ -n "$problem" ] && echo "$problem; building in $RUST_IMAGE"
    in_rust_image sh packages/wasm/build-wasm.sh
fi
if [ -n "$problem" ]; then
    echo "$problem (WASM_BUILD=$mode forbids the Docker fallback)" >&2
    exit 1
fi

tools=crates/target/wasm-tools
pins="$WASM_PACK_VERSION $WASM_BINDGEN_VERSION $BINARYEN_VERSION"
fetch() { # url sha256 strip-components member
    curl -fsSL --retry 3 -o "$tools/download.tar.gz" "$1"
    echo "$2  $tools/download.tar.gz" | sha256sum -c --quiet -
    tar -xzf "$tools/download.tar.gz" -C "$tools/bin" --strip-components="$3" "$4"
    rm "$tools/download.tar.gz"
}
if [ "$(cat "$tools/pins" 2>/dev/null)" != "$pins" ]; then
    rm -rf "$tools"
    mkdir -p "$tools/bin"
    gh=https://github.com
    fetch "$gh/rustwasm/wasm-pack/releases/download/v$WASM_PACK_VERSION/wasm-pack-v$WASM_PACK_VERSION-x86_64-unknown-linux-musl.tar.gz" \
        "$WASM_PACK_SHA256" 1 "wasm-pack-v$WASM_PACK_VERSION-x86_64-unknown-linux-musl/wasm-pack"
    fetch "$gh/wasm-bindgen/wasm-bindgen/releases/download/$WASM_BINDGEN_VERSION/wasm-bindgen-$WASM_BINDGEN_VERSION-x86_64-unknown-linux-musl.tar.gz" \
        "$WASM_BINDGEN_SHA256" 1 "wasm-bindgen-$WASM_BINDGEN_VERSION-x86_64-unknown-linux-musl/wasm-bindgen"
    fetch "$gh/WebAssembly/binaryen/releases/download/version_$BINARYEN_VERSION/binaryen-version_$BINARYEN_VERSION-x86_64-linux.tar.gz" \
        "$BINARYEN_SHA256" 2 "binaryen-version_$BINARYEN_VERSION/bin/wasm-opt"
    echo "$pins" > "$tools/pins"
fi
# wasm-pack uses the wasm-bindgen and wasm-opt it finds on PATH when their versions fit.
PATH="$root/$tools/bin:$PATH"
# Panic locations embed source paths: remap them so host, Docker and CI builds hash the same.
RUSTFLAGS="--remap-path-prefix=$root=/pdflapas --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
export PATH RUSTFLAGS
echo "$(rustc --version), wasm-pack $WASM_PACK_VERSION, wasm-bindgen $WASM_BINDGEN_VERSION, wasm-opt $BINARYEN_VERSION"
wasm-pack build crates/pdf-wasm --release --target web --no-pack --out-dir pkg
for f in pdf_wasm.js pdf_wasm.d.ts pdf_wasm_bg.wasm; do
    cp "crates/pdf-wasm/pkg/$f" "packages/wasm/src/$f"
done

f=packages/wasm/src/pdf_wasm_bg.wasm
(cd packages/wasm/src && sha256sum pdf_wasm_bg.wasm > pdf_wasm_bg.wasm.sha256)
raw=$(wc -c < "$f" | tr -d ' ')
gzip=$(gzip -9cn "$f" | wc -c | tr -d ' ')
echo "$f sha256=$(cut -d' ' -f1 "$f.sha256") raw=$raw gzip=$gzip gzip-budget=$GZIP_BUDGET"
if [ "$gzip" -gt "$GZIP_BUDGET" ]; then
    echo "$f is $gzip B gzipped, over the $GZIP_BUDGET B budget (GZIP_BUDGET in $0)" >&2
    exit 1
fi
