# blitz-dom, patched

This directory is `blitz-dom` 0.3.0-beta.6 as published on crates.io
(`blitz-dom-0.3.0-beta.6.crate`, sha256 `ddb8cfa4fe78baf7b3da6376a8b55586181df9ace375e0ca55e49c139bb65c62`;
upstream <https://github.com/DioxusLabs/blitz>, commit `1c447cb07a60249eeed942f080e6985224ed61ac`,
`packages/blitz-dom`), with the changes below. It is MIT OR Apache-2.0; `LICENSE-MIT` and `LICENSE-APACHE` are upstream's
files from that commit. `crates/Cargo.toml` and `crates/fuzz/Cargo.toml` use it through `[patch.crates-io]`.

## Unquantized lines

```diff
--- a/src/layout/inline/build.rs
+++ b/src/layout/inline/build.rs
@@ -49 +49 @@ pub(crate) fn build_inline_layout_into(
-    let mut builder = layout_ctx.tree_builder(font_ctx, scale, true, &parley_style);
+    let mut builder = layout_ctx.tree_builder(font_ctx, scale, false, &parley_style);
```

The third argument is parley's `quantize`. On, parley rounds each line's ascent, descent and top to whole pixels, which
suits a screen but not a PDF: Chromium's print layout keeps line positions fractional, so with it on a component's
lines after the first sat up to about 1 px off Chromium's (#880). Off, they keep their fractions as Chromium's do.
List markers (`src/layout/list.rs`) keep it on: a marker is one line.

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

One comment in `src/document.rs` (lines 1619-1620) names two example font faces; they are made generic
(`Example Book`, `Example 45 Book`). It changes no code.

## Dropping it

No published blitz-dom exposes the flag: 0.3.0-beta.7 still passes `true` (to `style_run_builder`), and it needs parley
0.14 and stylo 0.25. Drop this directory and the two `[patch.crates-io]` entries once a release that the project's
parley and stylo pins allow either lets the caller choose (a document or layout option) or passes `false`. Then check
the CSS fidelity suite (`bun run test:visual:css:docker`): the line positions of its text fixtures must not move. The table
changes stay until upstream resolves collapsed borders and distributes auto widths itself: then check the `tables`
group of the same suite. To update instead, unpack the new `.crate` here, reapply these changes and update this file.
