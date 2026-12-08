# Third-party notices

PdfLapas is MIT licensed. The Rust renderer (`crates/pdf-core`, compiled into `@pdflapas/wasm` and
`@pdflapas/native`) links the crates below under the Mozilla Public License 2.0
(<https://mozilla.org/MPL/2.0/>). They lay out `.slide-component` markup (#101). They are used unmodified; their
source is published on crates.io at the versions in `crates/Cargo.lock`:

- `stylo`, `stylo_atoms`, `stylo_dom`, `stylo_static_prefs`, `stylo_traits` (Servo's CSS engine,
  <https://github.com/servo/stylo>)
- `selectors`, `cssparser`, `to_shmem` (<https://github.com/servo/stylo>, <https://github.com/servo/rust-cssparser>)
- `app_units`, `dtoa-short`, `uluru`

Every other dependency is under MIT, Apache-2.0, BSD, Zlib, Unicode-3.0 or Unlicense terms, as each crate's
`Cargo.toml` states (`cargo tree -e normal -f "{p} {l}"` in `crates/` lists them).
