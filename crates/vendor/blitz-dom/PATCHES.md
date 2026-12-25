# blitz-dom, patched

This directory is `blitz-dom` 0.3.0-beta.6 as published on crates.io
(`blitz-dom-0.3.0-beta.6.crate`, sha256 `ddb8cfa4fe78baf7b3da6376a8b55586181df9ace375e0ca55e49c139bb65c62`;
upstream <https://github.com/DioxusLabs/blitz>, commit `1c447cb07a60249eeed942f080e6985224ed61ac`,
`packages/blitz-dom`), with the changes below. It is MIT OR Apache-2.0; `LICENSE-MIT` and `LICENSE-APACHE` are upstream's
files from that commit. `crates/Cargo.toml` and `crates/fuzz/Cargo.toml` use it through `[patch.crates-io]`.

## Tables (#888)

`src/layout/table.rs`, `src/layout/mod.rs` and `src/lib.rs`, so that the WASM renderer draws components' `<table>`s
where Chromium does. `git diff` of `crates/vendor/blitz-dom` against the commit that vendored it shows them in full.

- **Collapsed borders.** Upstream gave a collapsed table one gutter, the first cell's widest border, between all cells.
  Now `collapse_borders` resolves every edge of the grid as CSS 2.1 §17.6.2.1 does (`hidden` wins, then the wider
  border, then the style order, then cell, row, row group, column, column group, table), sets the table's border to
  half the widest edge along each side and drops its padding, and gives each cell margins that put its content half of
  each of its edges inside its grid slots, as Chromium lays them out. The edges are public
  (`TableContext::collapsed_borders`, `CollapsedBorders`, `CollapsedEdge`, re-exported from `lib.rs`) for the caller
  to paint; blitz-dom's own painter is not changed.
- **Auto layout column widths.** Upstream left the columns to Taffy's grid, which shares free space out equally.
  `auto_layout_style` sizes them as Chromium does (CSS Tables 3 width distribution): each column's min-content and
  max-content widths from its cells and `<col>`, the table's width between its min and max, then the min-content,
  percentage, specified and max-content guesses, interpolated, with any excess to auto columns in proportion to their
  max-content widths. `TableTreeWrapper::style` carries the result to the grid; `TableContext::is_fixed` skips it for
  `table-layout: fixed`.
- **Spans.** `TableCell` keeps its `colspan` and `rowspan`. `colspan` is clamped to 1..1000 as HTML does, so `0` is 1.
  The column cursor kept a rowspan's columns one row too few, so a cell in the row after a `rowspan="2"` cell landed
  under it; it now counts the cell's own row.
- **Table baseline.** Taffy's grid gave a table the first line of its first cell as its baseline. `layout/mod.rs` now
  follows CSS 2.1 §17.5.3: when no cell of the first row is aligned to its baseline, the row's (and so the table's)
  baseline is the bottom content edge of its lowest cell. KaTeX's vertical lists are inline tables of
  `vertical-align: bottom` cells and sat a line too low without it (#920).
- **Cell min-content width.** The content-size probe left out a cell's own length `width` and `min-width`, which
  CSS Tables 3 §3.9.2 counts in its min-content contribution, so a strut column (`width: 2px`, a zero-width space)
  collapsed to nothing inside a `min-content` box. `auto_layout_style` now takes the larger, with padding and border
  for `content-box` (#920).

- **List numbering.** Upstream numbered an `<ol>` from `start - 1` (a `usize`, so `start="0"` underflowed), read
  `reversed` only as `reversed="true"`, ignored `<li value>` and had no roman numerals. `layout/construct.rs` and
  `layout/list.rs` now count with an `i64` ordinal: `start` as given (any integer), `reversed` as a boolean attribute
  counting down from `start` or the item count, `<li value>` resetting the count, each item taking the next. Markers
  for `lower-roman` and `upper-roman` (1 to 3999), and the decimal fallback outside a style's range (an alphabetic
  marker for 0 or less), follow CSS Counter Styles 3.
- **Marker font and inside spacing.** Upstream drew bullets in a bullet font family and an inside marker as a bullet
  character. The marker now takes its list item's own font, as Chromium's does, with `tnum` on (the UA `::marker` rule's
  `font-variant-numeric: tabular-nums`; kerning stays on, so "11. " is kerned in Liberation Sans, which has no
  `tnum`, and not in Arial, whose `tnum` "1" has no kerning pair); the caller draws
  bullets as shapes from that font's ascent. An inside bullet is a no-break space in the item's first line,
  letter-spaced to the width Chromium gives the bullet and its gap (`ListItemLayout::inside_marker_spacing`: the
  bullet's size plus 1 device px, at Puppeteer's print zoom of 8 device px a px, plus the font size), so the text
  after it starts where Chromium's does.
- **Request destination and font context.** Upstream sends the net provider a bare request for each stylesheet, font,
  image and iframe, so a provider cannot tell what a URL is for. `net.rs` (`stamped_request`), `document.rs`,
  `mutator.rs`, `iframe.rs` and `layout/damage.rs` now set the Fetch `sec-fetch-dest` header on each (`style`, `font`,
  `image`, `iframe`), and `BaseDocument::font_ctx` exposes the document's font context. pdf-core's paginated documents
  serve the caller's loaded stylesheets and fonts by it, refuse every image request (it decodes loaded images itself,
  within its pixel limits), and read the `@font-face` fonts Blitz registered (`pdf-core/src/paged/resources.rs`).

## Layout size apart from the viewport (#914)

Upstream lays the root out in the stylist device's viewport, the size that also resolves `vw`, `vh` and media queries.
`BaseDocument::set_layout_size` (`src/document.rs`) sets the initial containing block apart from it, and
`initial_containing_block` gives that size (else the viewport's) to `resolve_layout` (`src/resolve.rs`) and to the three
places of `src/layout/writing_mode.rs` that read the viewport as the initial containing block. pdf-core lays a run of
wider or narrower named pages out at its own width while `vw` keeps the first page's, as Chromium prints it.

The pdf-core crate also turns on this crate's `floats` feature (Taffy's float layout and Blitz's inline float
placement): upstream code, no patch.

One comment in `src/document.rs` (lines 1619-1620) names two example font faces; they are made generic
(`Example Book`, `Example 45 Book`). It changes no code.

## Print zoom (#952)

Chromium prints at Puppeteer's zoom of 8 device px a CSS px, except @page margin boxes and documents that name a viewport
unit, which Puppeteer leaves unzoomed. `BaseDocument::set_print_zoom` (`src/document.rs`, default `PRINT_ZOOM`, 8) sets
that zoom for a document, and `print_zoom` reads it:

- inline layout (`src/layout/inline/build.rs`, called from `src/resolve.rs`) and list markers (`src/layout/list.rs`)
  pass it to parley's `TreeBuilder::set_quantize_zoom` (`../parley/PATCHES.md`), and markers size their bullets in it;
- `resolve_layout` (`src/resolve.rs`) rounds the laid out boxes with its own copy of `taffy::round_layout` on a grid of
  that many steps a px instead of whole px, as blink paints box edges snapped to device px (`ToPixelSnappedRect`). The
  `writing-mode` feature's `physicalise_and_round_layout` still rounds to whole px; pdf-core does not turn it on.

pdf-core sets 1 for margin boxes and documents naming a viewport unit, and reads it for its own device px rounding.

## Simplified Chinese fallback key (#880)

```diff
--- a/src/stylo_to_parley.rs
+++ b/src/stylo_to_parley.rs
-        locale: parley::Language::parse(&font_styles._x_lang.0).ok(),
+        locale: parley::Language::parse(&font_styles._x_lang.0).ok().map(|lang| { /* zh, zh-CN, zh-Hans -> zh-SG */ }),
```

fontique gives Han in Simplified Chinese (`zh`, `zh-CN`, `zh-Hans`) the same fallback key as Han without a language, so
both took Noto Sans CJK JP, where Chromium draws the first in Noto Sans CJK SC. A Simplified Chinese locale reaches parley
as `zh-SG`, which fontique keys apart (pdf-core sets that key to Noto Sans CJK SC) and which shapes and breaks lines as
`zh-CN` does.

## Stylo 0.26 (#1128)

`Cargo.toml` takes stylo 0.26, selectors 0.44, stylo_taffy 0.3.0-beta.8 and taffy 0.17 in place of 0.24, 0.43,
beta.6 and 0.16, so the whole tree has one Stylo. The source follows Stylo's API the
way upstream blitz-dom 0.3.0-beta.8 does, without beta.8's other changes:

- `src/document.rs`: `ServoElementSnapshot`'s changed-attribute booleans are now `SnapshotFlags`.
- `src/stylo/device.rs`: `Device::new` takes a key for CSS `random()`; it is `(0, 0)`, not upstream's random key, so
  output stays the same from render to render. `MediaData` gains the `prefers-contrast`, `prefers-reduced-motion` and
  `prefers-reduced-transparency` fields, all `no-preference`.
- `src/stylo/dom.rs`: `synthesize_presentational_hints_for_legacy_attributes` lost its visited-handling argument, and
  `:-servo-nonzero-border` is `NonTSPseudoClass::MozTableBorderNonzero`.
- `src/stylo/traversal.rs`: `maybe_gc` is `unsafe` and runs on the rule tree's root.
- New enum variants: `DisplayOutside::InternalRuby` counts as inline (`src/layout/construct.rs`); the ruby,
  `-webkit-box` and `math` `DisplayInside` values in a table are ignored like `flow` (`src/layout/table.rs`); Taffy's
  `Display::GridLanes` lays out as a grid (`src/layout/mod.rs`, never reached: stylo_taffy's `grid-lanes` feature is
  off); the new `alignment-baseline` keywords map to Parley's nearest, as upstream (`src/stylo_to_parley.rs`).

## Stale layout children in an inline layout (#1154)

A box whose display changes so that it becomes part of an inline layout (an inline `display: inline` or
`display: contents` element its inline root walks through) kept the `layout_children` it had as a box, while the
walk re-parented those children to the inline root. `resolve`'s debug check of `layout_parent` then failed: the
fuzzer's `<math><mi>x<div>…` turned `<math>` from a box (around a block in `<mi>`) into inline content once
pdf-core's MathML rules made `<mi>` an inline-block. `find_inline_layout_embedded_boxes_recursive`
(`src/layout/construct.rs`) now clears them, as a fresh construction leaves them.

## Dropping it

Drop this directory and the two `[patch.crates-io]` entries once a release that the project's parley and stylo pins
allow carries the changes above. Inline layout passes parley's `quantize` on, as upstream does: the vendored parley
(`../parley/PATCHES.md`) puts it on Chromium's print grid (#932). The table changes stay until upstream resolves collapsed borders and distributes auto widths itself: then check the `tables`
group of the same suite. The print zoom stays until upstream lets the caller set parley's quantization grid and round box edges to it: then check
the paged and CSS fidelity suites. The list changes stay until upstream numbers lists and places markers as above: then check
the `list-markers` and `list-numbering` fixtures. The request destination stays until upstream's requests say what they
fetch: then check the `resources/` fixtures of the paged suite. The layout size stays until upstream lets the initial containing block
differ from the viewport: then check the `named/` fixtures of the paged suite. The Simplified Chinese key stays until fontique keys `zh-CN`
apart from no language. The stale layout children fix stays until upstream's inline layout clears them. To update instead, unpack the new `.crate` here, reapply these changes and update this file.
