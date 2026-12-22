# Contributing to PuppeteerGen

Thank you for helping improve PuppeteerGen. Contributions should preserve the
PptxGenJS-compatible API while keeping HTML and PDF output as visually close to
PowerPoint as practical.

Everyone taking part follows the [code of conduct](.github/CODE_OF_CONDUCT.md).
Report vulnerabilities privately as described in the [security policy](.github/SECURITY.md).

## Development setup

This repository is an npm workspace: each published package lives in
`packages/<name>/` (see the package table in the README). Development needs
Node.js 22.18 or later and the npm it ships, nothing else: npm installs
dependencies, Vitest runs the tests, and esbuild with tsc builds every package.

```bash
npm ci               # the locked dependencies (package-lock.json); npm install after changing a package.json
npm test             # Vitest: every tests/**/*.test.ts on Node
```

The packages pin each other at their shared version (npm has no `workspace:`
protocol); npm links them from `packages/`. The `@pdflapas/native-*` platform
packages are not workspaces (npm would refuse the ones for other platforms):
the root `optionalDependencies` link them, and npm installs only this
platform's. (npm 10 and 11 read an `overrides` path from different
directories, so an `overrides` entry would only work with one of them.)

Scripts, tests and the visual suites import the TypeScript sources directly.
Vitest resolves them through `vitest.config.ts`; a script you run by hand
needs the same resolution, which `scripts/sourceHooks.ts` adds:
`node --import ./scripts/sourceHooks.ts scripts/<name>.ts`. The package
scripts already do this.

Bun stays supported as a runtime for users, and `@pdflapas/native` has a Bun
binding (`bun:ffi`). Its test, `tests/bun/native.test.ts`, is the one test that
needs Bun: run it with `bun test tests/bun` after `npm run build:native`. CI
runs it in the "Native byte identity" jobs, the only steps that install Bun;
`npm test` skips that folder.

## Create a descriptive branch

Open pull requests from a branch that describes the change. Do not develop
directly on `main`, and avoid generic branch names such as `changes`, `update`,
or `fix`.

Examples:

```text
feat/table-pagination
fix/text-wrapping
fix/curved-arrow-geometry
docs/contributing-guide
```

Keep each branch and pull request focused on one feature, fix, or documentation
change.

## Code style

Prettier formats TypeScript, JavaScript, JSON, YAML and Markdown, and rustfmt
formats `crates/`. One command runs both:

```bash
npm run fmt          # format everything
npm run fmt:check    # what CI's "Format" job runs; non-zero when a file needs formatting
npm run lint         # what CI's "Lint" job runs: the AGENTS.md rules Prettier does not apply
```

`eslint.config.ts` enforces the AGENTS.md flow, error and layout rules on every
TypeScript file. Fix layout errors with `npm run lint -- --fix`, then `npm run fmt`.
ESLint runs on Node (22.18 or later), which loads the TypeScript config by
stripping its types (`--flag unstable_native_nodejs_ts_config`).

`fmt:ts`, `fmt:ts:check`, `fmt:rust` and `fmt:rust:check` run one side. The Rust scripts use the toolchain pinned in
`rust-toolchain.toml` and, like `build:wasm`, fall back to the pinned Docker
image when the host has no matching rustc (`WASM_BUILD=docker` forces it).

Configuration, in one place each:

- `.editorconfig`: four-space indentation (two in JSON/YAML), LF endings and
  the 256-column line width, read by both Prettier and WebStorm.
- `.prettierrc.json`: the rest of the style (`x => x` arrows; double quotes,
  semicolons and trailing commas are Prettier's defaults).
- `.prettierignore`: the files never formatted: the wasm-bindgen glue,
  generated preset shapes and `crates/`. `.gitignore`d paths such as `dist/`
  are skipped too.
- `crates/rustfmt.toml`: Rust (`max_width = 160`, stable options only).

Avoid unrelated formatting changes in the same pull request.

### WebStorm

WebStorm's own Reformat Code does not match Prettier (it neither adds trailing
commas nor joins or wraps lines the same way), so let Prettier format files:
Settings | Languages & Frameworks | JavaScript | Prettier, pick "Automatic
Prettier configuration" and tick "Run on save" (it uses the project's
`node_modules/prettier`). For Rust, RustRover
and rust-analyzer run rustfmt with `crates/rustfmt.toml`; enable format on save
there.

### Pre-commit hook (optional)

Nothing installs hooks for you. To format staged files on commit, save this as
`.git/hooks/pre-commit` and make it executable:

```sh
#!/bin/sh
git diff --cached --name-only --diff-filter=ACMR -z | xargs -0 npx prettier --write --ignore-unknown
git diff --cached --name-only --diff-filter=ACMR -z | xargs -0 git add
```

It formats and re-stages only staged files. It stages a whole file, so commit
a file with unstaged changes by hand.

## Build and test

Run the relevant unit tests while developing. Before submitting a pull request,
run the complete validation suite:

```bash
npm run fmt:check
npm run lint
npm run typecheck
npm test
npm run build
npm run test:package
npm run test:visual
git diff --check
```

`npm run test:package` needs the built `.wasm` (`npm run build:wasm`) and fails
without it, because a `@pdflapas/wasm` tarball without the binary is broken.

`npm run build` writes each package's bundled ESM entrypoints, source maps, and
declaration files to `packages/<name>/dist/`. Runtime dependencies, including
the other `@pdflapas` packages, remain external so Puppeteer can locate its
installed browser correctly. The pinned PptxGenJS package is used only while
developing to audit its API types; the build vendors its declaration file and
license into `@pdflapas/pptxgenjs`, so consumers neither install nor execute
PptxGenJS. Package tarballs run this build automatically.
`npm run test:package` verifies the packed packages in clean temporary consumer
projects.

The visual suite requires LibreOffice, Poppler, and ImageMagick. New or changed
rendering behavior should include unit coverage and, where useful, a visual
fixture. Do not increase a visual threshold merely to make a regression pass.
`npm run test:visual:docker` runs it in the pinned image CI uses
(`tests/visual/Dockerfile`), which is the only environment whose scores count.

The visual test creates the same presentation through both APIs, converts the
PptxGenJS `.pptx` to PDF with LibreOffice, rasterizes both PDFs with Poppler
at 385 dpi, area-averages them onto the 96 dpi grid (`tests/visual/raster.ts`),
and uses ImageMagick's normalized RMSE metric. The default maximum difference
is `0.12`; override it with `VISUAL_DIFF_THRESHOLD=0.10` as fidelity improves.
LibreOffice, `pdftoppm`, and ImageMagick must be available on `PATH`.

LibreOffice's reference output depends on installed fonts, so scores vary
between machines. The pinned image fixes the Ubuntu digest, an apt snapshot,
fonts and Node.js. Docker runs write their artifacts to `.visual-parity/`.
CI doesn't rebuild the image on every run. It pulls
`ghcr.io/tomast1337/puppeteer-gen-visual:<hash>`, where the tag hashes the
Dockerfile, the `package.json` files and `package-lock.json`, and only builds and publishes a new
image when one of those changes. To test against a prebuilt image locally, set
`VISUAL_IMAGE=<image>`.

## WASM backend (Rust)

`@pdflapas/wasm` wraps the Rust renderer in `crates/`. Consumers get the
prebuilt `.wasm` in the npm tarball; contributors build it with one command:

```bash
npm run build:wasm          # host toolchain when it matches the pins, else Docker
npm run build:wasm:docker   # always build in the pinned rust image
```

Pins, in one place each:

- `rust-toolchain.toml`: rustc, the `wasm32-unknown-unknown` target, clippy,
  rustfmt. rustup installs it automatically.
- `crates/wasm-toolchain.env`: wasm-pack, wasm-bindgen-cli (must equal the
  `wasm-bindgen` crate in `crates/Cargo.lock`; the build checks it), binaryen's
  wasm-opt, their sha256 sums, and the Docker fallback image. The build
  downloads these into `crates/target/wasm-tools/` and never uses copies on your
  PATH.
- `crates/pdf-wasm/Cargo.toml`: the wasm-opt flags. Rust >= 1.87 emits
  bulk-memory, non-trapping float-to-int, sign-ext and related instructions by
  default, so wasm-opt must be told to accept them.

Without Docker, a host build needs rustup and curl on linux-x86_64. The build
remaps source paths, so host, Docker and CI builds produce the same bytes.

It writes the wasm-bindgen glue (`pdf_wasm.js`/`.d.ts`) and
`pdf_wasm_bg.wasm.sha256` into `packages/wasm/src/`; commit both whenever
they change. The "WASM build" CI job rebuilds from scratch and fails when either
differs, so a stale glue file or a non-reproducible binary cannot merge. The
build also fails when the binary's gzip size exceeds `GZIP_BUDGET` in
`packages/wasm/build-wasm.sh`; raising it is a deliberate, reviewed change.

Rust checks, as CI runs them:

```bash
npm run fmt:rust:check   # cargo fmt --all --check with the pinned toolchain
cd crates
cargo clippy --all-targets -- -D warnings
cargo clippy -p pdf-wasm --target wasm32-unknown-unknown -- -D warnings
cargo test
```

### WASM visual baseline

```bash
npm run build:wasm
npm run test:visual:wasm:docker          # text and emoji decks; or append `text`
```

This scores the WASM backend against the same LibreOffice references as the
Puppeteer suite, in the same pinned image. Every page of the text and emoji/CJK
decks must stay at or below 0.12. Most per-object crops are still above the 0.08 target, so instead of
a fixed limit each crop must not score worse than its entry in
`tests/visual/wasm/baseline.json` (plus 0.002 for rounding). The baseline is a
ratchet: lower it when a change improves a crop, never raise it to hide a
regression. Each deck's WASM PDF must also match its sha256 in
`tests/visual/wasm/pdf-sha256.json`, so a refactor that should not change the
output is checked byte for byte; a change that draws differently updates the
hash in the same PR. To update both deliberately:

```bash
WASM_BASELINE_UPDATE=1 npm run test:visual:wasm:docker
cp .visual-parity/wasm-parity/baseline.json .visual-parity/wasm-parity/pdf-sha256.json tests/visual/wasm/
git diff tests/visual/wasm/   # explain every baseline increase and every changed hash in the PR
```

Side-by-side crops (`montage-*.png`) land in `.visual-parity/wasm-parity/<deck>/`.

### CSS fidelity suite

```bash
npm run test:visual:css:docker           # or append fixture or group names
```

This draws each fixture of `tests/visual/css/fixtures.ts` as one component with
Chromium, WASM and PDFKit and scores WASM and PDFKit against Chromium. Each
result (pass, fail or unsupported) must equal its entry in
`tests/visual/css/baseline.json`, which `docs/CSS_SUPPORT.md` is generated from.
When a change moves a result (a fixture now passes, or a new fixture), record it:

```bash
WASM_BASELINE_UPDATE=1 npm run test:visual:css:docker
cp .visual-parity/css-fidelity/baseline.json tests/visual/css/
node --import ./scripts/sourceHooks.ts tests/visual/css/doc.ts   # rewrites docs/CSS_SUPPORT.md from the baseline
git diff tests/visual/css/ docs/CSS_SUPPORT.md   # explain every result that is no longer a pass
```

The crops (`chromium.png`, `wasm.png`, `pdfkit.png`) land in `.visual-parity/css-fidelity/<fixture>/`.

## Releases

Releases are not published to a registry. A release is `pdflapas-<version>.zip` on the tag's GitHub release: every
public `@pdflapas/*` package as an npm tarball, a `SHA256SUMS` of them and an `INSTALL.md` with the exact
`dependencies` and `overrides` snippet for that version. Users unzip it into `vendor/pdflapas` in their repository
and `npm install` the tarballs by `file:` path (README, "Install").

`npm run release:zip` (`scripts/release.ts`, on Node.js 22.18 or later, with `zip` and `unzip` on the path) builds
the packages, packs every public one into `release/pdflapas-<version>/` and verifies each tarball (no `workspace:`
specifiers, `@pdflapas/*` dependencies pinned to the release version, every `main`/`types`/`exports` file present,
the `.wasm` hash), writes `SHA256SUMS`, `INSTALL.md` and `release/pdflapas-<version>.zip`, then installs the zip in an
empty npm project exactly as `INSTALL.md` says, with `@pdflapas/*` registry lookups pointed at an unreachable
address, and renders a slide with `toPdf()`. That is a dry run: nothing is uploaded. CI's "Build and test package"
job runs it on every push and pull request, so a change that breaks installing from the zip fails there.
`--upload` also attaches the zip to the `v<version>` GitHub release (`gh release upload`, creating the release when
the tag has none); only the Release workflow passes it.

`.github/workflows/release.yml` (manual, or on a `v*` tag) runs every CI job, rebuilds the `.wasm` in Docker and
checks it matches CI's build and the committed hash, then runs `scripts/release.ts`. On a tag it first checks every
package version matches the tag, passes `--upload --tag <tag>` with the workflow's own `GITHUB_TOKEN` (no other
secret), and attests the zip and its tarballs. A manual run, from any branch, only dry-runs and keeps the zip as a workflow artifact, unattested.

**Versions are lockstep.** Every package under `packages/` carries the same version, and
the release has that version: the packages pin each other exactly and ship together in one zip, so one number says
which set a user has. `scripts/release.ts` refuses packages with different versions, and `tests/release.test.ts`
checks the workspace. Bump the major version for any breaking change in any package, and list it in `CHANGELOG.md`.

Each release:

1. On a branch, bump every package and add the version's section to `CHANGELOG.md` (breaking changes first, each
   with its PR), then open a PR:

    ```bash
    # Every package's version and the exact pins between them, then the lockfile (GNU sed; on macOS, sed -i '').
    sed -i -E 's/"(version|@pdflapas\/[a-z0-9-]+)": "1\.0\.0"/"\1": "1.1.0"/' packages/*/package.json
    sed -i -E 's/"(@pdflapas\/[a-z0-9-]+)": "1\.0\.0"/"\1": "1.1.0"/' examples/package.json
    npm install --package-lock-only
    ```

2. Merge it, then tag the merge commit on `main` and push the tag. The Release workflow builds the zip and
   attaches it to the tag's GitHub release:

    ```bash
    git switch main && git pull --ff-only
    git tag -a v1.1.0 -m v1.1.0 && git push origin v1.1.0
    ```

**Release candidates.** To try the workflow, the upload and the full zip (with every native library CI builds)
before a release, tag the same commit `v<version>-rc.<n>` instead, with no version bump: the workflow names the zip
`pdflapas-<version>-rc.<n>.zip`, marks the GitHub release as a prerelease, and the tarballs inside keep `<version>`.
Tag `v<version>` once a candidate is good. A candidate is for checking the release, not for users: its tarballs
have the same names and version as the final release's, with other bytes once anything merged in between.

`@pdflapas/native` and its platform packages (`@pdflapas/native-linux-x64-gnu`, `-linux-arm64-gnu`,
`-linux-x64-musl`, `-linux-arm64-musl`, `-darwin-arm64`, `-darwin-x64`, `-win32-x64-msvc`) are in the zip; npm
installs only the platform package of the user's OS and CPU. Each platform package holds a library that only CI builds,
on a runner of its OS and CPU ("Native build" jobs). The Release workflow checks each library against its build's
checksum and puts it in its package before `scripts/release.ts` runs; `--upload` refuses a platform tarball without
its library, while a local dry run packs this host's library only.

On a pull request, "Native build" and "Native byte identity" run for linux-x64-gnu only, unless it changes `crates/`,
`packages/native*`, `rust-toolchain.toml` or `.github/workflows/ci.yml`; main, tags and manual runs build all seven.

## Compatibility changes

PptxGenJS 4.0.1 is the compatibility baseline. When behavior is unclear,
prefer observed PptxGenJS runtime behavior and generated OOXML over browser
defaults.

- Keep compatibility defaults in `packages/pptxgenjs/src/defaults.ts`.
- Preserve chainable slide methods and PptxGenJS method signatures.
- Make unsupported behavior explicit instead of silently ignoring it.
- Add regression tests for compatibility quirks.
- Do not upgrade PptxGenJS without re-auditing defaults and visual fixtures.

## Pull requests

In the pull request description, explain:

- What changed and why.
- Which PptxGenJS behavior or output was used as the reference.
- Which tests were added or updated.
- Any known visual differences or unsupported behavior that remains.

Confirm that the branch has a descriptive name and that the validation commands
above pass before requesting review.
