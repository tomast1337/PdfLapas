# krilla, patched

This directory is `krilla` 0.8.2 as published on crates.io (`krilla-0.8.2.crate`, sha256
`27da593198b20eeba65caeb73c2bbeec3e53ab08fa549898312ce81c4fce5e33`; upstream <https://github.com/LaurenzV/krilla>,
commit `3ffdf0588cf98050aad6edba51ca70162e1fb5b5`, `crates/krilla`), with the change below. It is MIT OR Apache-2.0;
`LICENSE-MIT` and `LICENSE-APACHE` are upstream's `LICENSE_MIT` and `LICENSE_APACHE` from that commit.
`crates/Cargo.toml` and `crates/fuzz/Cargo.toml` use it through `[patch.crates-io]`.

## No Ascent or Descent in a Type 3 font's descriptor (#880)

Upstream writes the bounding box of a Type 3 font's glyphs (colour emoji: CBDT, sbix, COLR or SVG glyphs) as the font
descriptor's `Ascent` and `Descent`. Chromium writes neither (they are optional for a Type 3 font, ISO 32000-1 table
122), so a PDF reader gives its emoji the reader's default ascent and descent. With upstream's, poppler's word box of
a Noto Color Emoji glyph at 20 px reached 5.9 pt further below the baseline than Chromium's (the CSS fidelity suite's
`font-emoji`, 7.84 px off). `src/text/type3.rs` leaves them out; nothing is drawn differently.

## Dropping it

Drop this directory and the two `[patch.crates-io]` entries once a krilla release leaves the Type 3 descriptor's
`Ascent` and `Descent` out (or the project stops comparing word boxes with Chromium's). `bun run test:visual:css:docker
font-emoji` must still pass. To update instead, unpack the new `.crate` here, reapply the change and update this file.
