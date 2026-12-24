# stylo, with its generated property code

This directory is `stylo` 0.26.0 as published on crates.io (`stylo-0.26.0.crate`, sha256
`202a9a53d71ee689f532dc79e7ebc969a0f33c22718943166c4b552597ba5c78`; upstream <https://github.com/servo/stylo>, commit
`f8f9c17694db43ca9fa87c167ff2b0e482ddc846`, `style`), with the changes below. It is MPL-2.0: every source file carries
the licence notice, and upstream ships no separate licence file. `crates/Cargo.toml` and `crates/fuzz/Cargo.toml` use
it through `[patch.crates-io]` (#1128).

## No Python in the build

Upstream's `build.rs` runs `properties/build.py` (Python, with vendored Mako and toml) to render
`properties/properties.mako.rs` from `properties/data.py` and the property TOML files into `OUT_DIR/properties.rs`,
which `properties/mod.rs` pulls in with `include!`, and `OUT_DIR/css-properties.html`, which `lib.rs` uses for rustdoc.
The output depends only on the engine (the `servo` or `gecko` feature), never on the target or the host, so it is
generated once and committed:

- `generated/properties.rs` and `generated/css-properties.html` are that output for the servo engine, the one Blitz
  uses.
- `build.rs` copies them into `OUT_DIR` and refuses the `gecko` feature.
- The codegen inputs are left out: `properties/build.py`, `data.py` and the other `.py` files, the `.mako` and
  `.mako.rs` templates, the property and pseudo-element `.toml` files and `properties/vendored_python/`. Nothing in the
  build reads them; `regenerate.sh` takes them from the published crate.

## Regenerating

`./regenerate.sh` downloads the crate, checks its sha256, runs upstream's `properties/build.py servo` in a pinned
Python image (offline) and writes `generated/`. It needs Docker, and is the only step that needs Python. Run on
0.26.0, it reproduces the committed files byte for byte, as does upstream's own `build.rs` with a host Python.

## Updating or dropping it

On a Stylo bump, unpack the new `.crate` here, delete the codegen inputs listed above, restore this `build.rs` and
this file, set `VERSION` and `SHA256` in `regenerate.sh` (the checksum is the crate's in `crates/Cargo.lock` before the
patch applies) and run it. Drop this directory and the two `[patch.crates-io]` entries once upstream builds without
Python (servo/stylo#240 and #241).
