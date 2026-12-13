# parley, patched

This directory is `parley` 0.13.0 as published on crates.io (`parley-0.13.0.crate`, sha256
`f00d9e3b12cd601fbd38535b7a8dbc1f761bcc842c4be4803f7ac2d89bb78e01`; upstream <https://github.com/linebender/parley>,
commit `32a137efbb228ad0b1c6a46b979dfb55d4584eae`, `parley`), with the changes below. It is Apache-2.0 OR MIT;
`LICENSE-APACHE` and `LICENSE-MIT` are the crate's files. `crates/Cargo.toml` and `crates/fuzz/Cargo.toml` use it
through `[patch.crates-io]`.

## `quantize` on Chromium's print grid (#932)

Upstream's `quantize` rounds a line's font metrics, baseline shifts, inline box heights and line tops to whole layout
units. Here it does what Chromium's print layout does at Puppeteer's print zoom of 8 device px a CSS px (layouts are
built at scale 1, so a layout unit is a CSS px):

- a font's ascent, descent and line gap are rounded to whole device px (1/8 px): blink's
  `FontMetrics::AscentDescentWithHacks` rounds them with `SkScalarRoundToScalar` at the zoomed font size, and
  `line-height: normal` is their sum (`FixedLineSpacing`);
- the half-leading above the baseline is floored to a whole device px, the rest goes below: blink's
  `CalculateLeadingSpace` (`core/layout/inline/inline_box_state.cc`) floors it as a LayoutUnit;
- baseline shifts, inline box heights, aligned subtree offsets, line tops and bottoms and the x-height are left as
  they are: blink keeps them as LayoutUnits (1/64 device px) or floats.

`util::PRINT_ZOOM` and `util::round_device` hold the grid; `layout/style_metrics.rs` (`BoxMetrics::from_font`,
`StyleMetrics::from_font`, the baseline offsets of `resolve_style_metrics` and `inline_box_placement`),
`style/mod.rs` (`LineHeight::resolve`) and `layout/line_break.rs` (`add_line_relative_inline_box` and the line's
offsets, top and bottom) apply it. `git diff` of `crates/vendor/parley` against the commit that vendored it shows the
change in full. Blitz turns `quantize` on for inline layout (`crates/vendor/blitz-dom/PATCHES.md`); pdf-core's slide
text keeps it off and is unchanged. The crate's own tests of whole-unit quantization (`src/tests`) no longer hold and
are not run.

Not followed: blink's Linux rule that moves a device px from the ascent to the descent when the descent rounds down
applies only with subpixel positioning on in the font render style. The print suites' line positions match Chromium's
without it, so it is not observed there.

## Quantization zoom per layout (#952)

Puppeteer leaves @page margin boxes and documents that name a viewport unit unzoomed, so Chromium rounds their font
metrics to whole px. `TreeBuilder::set_quantize_zoom` (`builder.rs`) sets the device px per layout unit a quantized
layout rounds to (8 by default, as above; 1 is upstream's whole units); the internal `quantize` flag is that zoom, or
none when off (`BuilderOptions`, `LayoutData`, and the functions that took the flag). Blitz passes its document's print
zoom (`crates/vendor/blitz-dom/PATCHES.md`).

## A cluster's face as written first (#947)

Upstream's `FontSelector::select_font` (`shape/mod.rs`) stops at the first face of the family list that covers a
cluster in any canonically equivalent form, so a face without ≮ (U+226E) but with < and U+0338 draws it decomposed
although a later face of the list has ≮. Here a face that covers the cluster only through its composed or decomposed
form is kept and the search goes on; a later face that maps the cluster as written is taken, else the kept one, as
CSS Fonts 4 cluster matching asks. PowerPoint does the same: measured against its PDF export of synthetic decks, ≮ in
an Arial run is Cambria Math's glyph.

## Dropping it

Drop this directory and the two `[patch.crates-io]` entries once a parley release that the project's pins allow lets
the caller set the quantization grid, then pass it from blitz-dom. Check the paged and CSS fidelity suites
(`sh scripts/test-visual-docker.sh tests/visual/paged/compare.ts`, `bun run test:visual:css:docker`): their line
positions must not move. To update instead, unpack the new `.crate` here, reapply the change and update this file.
