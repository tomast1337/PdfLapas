# blitz-dom, patched

This directory is `blitz-dom` 0.3.0-beta.6 as published on crates.io
(`blitz-dom-0.3.0-beta.6.crate`, sha256 `ddb8cfa4fe78baf7b3da6376a8b55586181df9ace375e0ca55e49c139bb65c62`;
upstream <https://github.com/DioxusLabs/blitz>, commit `1c447cb07a60249eeed942f080e6985224ed61ac`,
`packages/blitz-dom`), with one change. It is MIT OR Apache-2.0; `LICENSE-MIT` and `LICENSE-APACHE` are upstream's
files from that commit. `crates/Cargo.toml` and `crates/fuzz/Cargo.toml` use it through `[patch.crates-io]`.

## The change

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

One comment in `src/document.rs` (lines 1619-1620) names two example font faces; they are made generic
(`Example Book`, `Example 45 Book`). It changes no code.

## Dropping it

No published blitz-dom exposes the flag: 0.3.0-beta.7 still passes `true` (to `style_run_builder`), and it needs parley
0.14 and stylo 0.25. Drop this directory and the two `[patch.crates-io]` entries once a release that the project's
parley and stylo pins allow either lets the caller choose (a document or layout option) or passes `false`. Then check
the CSS fidelity suite (`bun run test:visual:css:docker`): the line positions of its text fixtures must not move. To
update instead, unpack the new `.crate` here, reapply the diff above and update this file.
