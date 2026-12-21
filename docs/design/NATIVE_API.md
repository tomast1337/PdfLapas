# Native `@pdflapas/core` API (design)

Status: #459, from #22. Phases 1 to 4 are done: the experimental `@pdflapas/pptxgenjs/core` subpath draws text boxes,
preset shapes, images, tables, components and SVG objects, documented in [CORE.md](../CORE.md) with
`examples/core-api.ts`. Phase 5, the `Resolved*` seam and the `@pdflapas/core` package split below, is deferred until
the subpath has users. Phase 6, charts, waits for an agreed chart spec. The rest of this page is the design as
proposed; the decisions below override it where they differ.

**Order changed (#459 decisions).** The spec ships first, as the experimental subpath `@pdflapas/pptxgenjs/core`
([CORE.md](../CORE.md)), drawn through an internal `PuppeteerGen` with every option explicit; the `Resolved*` seam and
the package split below come after it has users. Its units are PptxGenJS's (a number is inches for positions and
points for sizes, `"50%"` of the page); other units come later through separate methods. It defaults to the PowerPoint
target and the shared WASM renderer. The model JSON carries `version: 1`, and so does the spec.

The priority order stays as AGENTS.md states it: API compatibility, then HTML fidelity, then backends, then this API.
No step below may change a PDF or HTML byte that `@pdflapas/pptxgenjs` writes today.

## Goals

- **Build the model directly.** A typed API that describes a document as plain data and turns it into the
  normalized model (`packages/model/src/types.ts`), with PdfLapas's own option names, units and defaults instead of
  PptxGenJS's.
- **Reuse, not fork.** Core and the compatibility layer share one layout step (target profiles, text layout, tables,
  shapes) and one `modelToHtml`. A fix to PowerPoint's line breaking lands once and reaches both.
- **Same contracts below the model.** Core produces the same `NormalizedPresentation`, the same HTML profile
  (docs/HTML_PROFILE.md) and drives the same `PresentationRenderer`s. HTML stays a first-class, deterministic output.
- **Browser-safe core**, like `model` and `pptxgenjs/html`: no `node:*`, puppeteer or jsdom outside a `node.ts` entry.
- **The compatibility layer can later sit on top of core** (#22: "PptxGenJS API -> `@pdflapas/core` -> JSON model").

## Non-goals

- Replacing or deprecating `@pdflapas/pptxgenjs`. It stays the migration path and the first priority.
- Reading or writing `.pptx` files, slide masters, notes or media.
- A new layout engine: core lays out with the existing normalize code and target profiles.
- New renderer features. Anything core draws is a model value every renderer already reads.
- PptxGenJS quirks: shared run option writes (#645), placeholder `_bodyProp` sharing, chart option mutation,
  `breakLine` runs. Core has none of them; the compatibility layer keeps them.

## Who uses which

| User                                                                  | Package                          |
| --------------------------------------------------------------------- | -------------------------------- |
| Existing PptxGenJS code moving to PDF by changing the import          | `@pdflapas/pptxgenjs`            |
| New code that generates decks or reports and never had PptxGenJS      | `@pdflapas/core`                 |
| Templating services that store a document as JSON and render it later | `@pdflapas/core` (spec is data)  |
| Producers that emit the model themselves (`@pdflapas/diff`)           | `@pdflapas/model` + `modelToPdf` |

A core user gets explicit paragraphs, typed units, one inheritance chain and errors at the call that caused them;
a compat user gets PptxGenJS's behavior, including what it does wrong.

## How the code is split today

```text
PuppeteerGen / PuppeteerSlide   packages/pptxgenjs/src/PuppeteerGen.ts, PuppeteerSlide.ts
  addText(input, PptxGenJS.TextPropsOptions)
    -> normalizeText(input, options, target, fontMetrics, ...)   src/normalize/text.ts
       (PptxGenJS options in, NormalizedTextBox out, target-aware)
  sharedModel(): slides.map(slide => slide.toModel(pageSize, masterSlideNumber, writtenMargins, inkCarry))
-> NormalizedPresentation        packages/model/src/types.ts
-> modelToHtml / modelToPdf      src/render/document.ts, src/render/pdf.ts
-> PresentationRenderer.render   packages/{wasm,pdfkit,native,puppeteer}
```

Every normalize function takes PptxGenJS option types (`grep -c PptxGenJS src/normalize`: 59 uses in `text.ts`, 83 in
`chart.ts`, 38 in `table/index.ts`), and each mixes two kinds of work:

- **Compatibility:** PptxGenJS option names and units (inches, percent strings, `fontSize` in pt, `inset`), its
  defaults (`src/defaults.ts`), its quirks (`normalize/sharedRunOptions.ts`, placeholders in `slideContext.ts`,
  `normalize/optionTypes.ts`).
- **Layout for a target:** `target/` profiles, `normalize/advanceGrid.ts`, `fallback.ts`, `eastAsianLineBreak.ts`,
  `textStretch.ts`, `paragraphLineBox`, `table/pagination.ts`, `inkCarry.ts`, the shape geometry in `shape/` and
  `generatedPreset.ts`. These describe how PowerPoint or LibreOffice draw, not how PptxGenJS is called.

The model itself is already laid out for a target (`NormalizedTextRun.wordCharacterSpacing`, `columnCell`,
`verticalShift`), so core cannot skip the layout step and emit the model by hand. It has to go through the second
half of normalize. That seam is the whole design.

## Architecture

```text
@pdflapas/pptxgenjs   PptxGenJS options -> resolve quirks and PptxGenJS defaults -> core spec ┐
@pdflapas/core        core spec (caller) -> validate -> core defaults, inheritance ───────────┤
                                          layout for the target (moved from pptxgenjs) <─────┘
                                          -> NormalizedPresentation -> modelToHtml
@pdflapas/model       types, units, PresentationRenderer (unchanged)
renderers             read only the HTML (unchanged)
```

- **Resolved input.** Inside normalize, each family gets an internal type of fully resolved values: every option
  present, in px, with no PptxGenJS name (`ResolvedTextBox`, `ResolvedParagraph`, `ResolvedRun`, `ResolvedTable`,
  `ResolvedShape`, `ResolvedImage`). The layout half (`ResolvedX -> NormalizedX`, target-aware) moves to core. The
  compatibility half (`PptxGenJS options -> ResolvedX`) stays in pptxgenjs. Core's public spec resolves to the same
  types through core's defaults.
- **Deck-level passes belong to core** when they model the target, not PptxGenJS: the ink slots (`inkCarry.ts`,
  PowerPoint's stacking by glyph ink, #747) and the page grid (`gridPageSize`). Passes that model PptxGenJS stay in
  pptxgenjs: placeholder margins written across slides (`writtenMargins`), the master slide number.
- **Dependency direction** (`tests/packages.test.ts` `ALLOWED`): `core: ["@pdflapas/model"]`,
  `pptxgenjs: ["@pdflapas/model", "@pdflapas/core", "@pdflapas/puppeteer", "@pdflapas/wasm"]`. Nothing in core imports
  `pptxgenjs` types or `PPTX_DEFAULTS`. Core has no renderer dependency (#22); the caller injects one.
- **`modelToHtml` moves with it.** #22 notes it must leave `@pdflapas/pptxgenjs/html` once core exists. It moves to
  core (`@pdflapas/core/html`), or to its own `@pdflapas/html` ([open question](#open-questions) 2), and
  `@pdflapas/pptxgenjs` re-exports it so its public API does not change.

## API surface (sketch)

Data first (AGENTS.md "Design"): a document is a plain, JSON-serializable value built with small functions, and
three free functions turn it into model, HTML or PDF. No presentation class, so nothing to mutate and no hidden state.
The builders only fill a `kind` field and copy; a caller may write the object literal instead.

```ts
// Units: a number is points; a string carries its unit. Percent is of the page (frame) or of the parent box.
type Length = number | `${number}pt` | `${number}in` | `${number}mm` | `${number}px`;
type Coord = Length | `${number}%`;
type Color = `#${string}` | { color: `#${string}`; alpha: number };
type Frame = { x: Coord; y: Coord; w: Coord; h: Coord; rotate?: number; flipH?: boolean; flipV?: boolean };

type DocumentSpec = {
    pageSize: { width: Length; height: Length } | "16:9" | "16:10" | "4:3" | "A4" | "letter";
    metadata?: PresentationMetadata; // @pdflapas/model, as is
    theme?: { bodyFont?: string; headingFont?: string; textColor?: Color; background?: Color };
    pages: readonly PageSpec[];
};

type PageSpec = { background?: Color | ImageSource; hidden?: boolean; objects: readonly ObjectSpec[] };

type ObjectSpec = TextSpec | ShapeSpec | ImageSpec | TableSpec | ComponentSpec | SvgSpec;

type TextStyle = {
    font?: string;
    size?: Length;
    color?: Color;
    bold?: boolean;
    italic?: boolean;
    underline?: UnderlineType | false; // the OOXML names in target/index.ts UNDERLINE_TYPES
    strike?: "single" | "double" | false;
    letterSpacing?: Length;
    baseline?: "baseline" | "super" | "sub";
    highlight?: Color;
    language?: string;
    link?: { url: string } | { page: number };
};
type Run = string | ({ text: string } & TextStyle);
type Paragraph = {
    runs: readonly Run[];
    align?: "left" | "center" | "right" | "justify";
    bullet?: { kind: "bullet"; marker?: string } | { kind: "number"; style?: string; start?: number };
    level?: number;
    lineSpacing?: { multiple: number } | { exact: Length };
    spaceBefore?: Length;
    spaceAfter?: Length;
} & TextStyle; // paragraph-level defaults for its runs

type TextSpec = {
    kind: "text";
    frame: Frame;
    content: string | readonly Paragraph[]; // a string is one paragraph per "\n"
    style?: TextStyle; // box-level defaults
    valign?: "top" | "middle" | "bottom";
    inset?: Length | [Length, Length, Length, Length];
    wrap?: boolean;
    fit?: "none" | "shrink" | "resize";
    direction?: NormalizedTextDirection; // @pdflapas/model
    box?: BoxStyle; // fill, line and shadow behind the text
    geometry?: ShapeGeometry; // text inside a preset shape
    name?: string;
    altText?: string;
};

type BoxStyle = { fill?: Color; line?: { color: Color; width: Length; dash?: string }; shadow?: Shadow };
type ShapeGeometry = { preset: PresetName; adjust?: Readonly<Record<string, number>> } | { path: readonly PathCommand[] };
type ShapeSpec = { kind: "shape"; frame: Frame; geometry: ShapeGeometry; style?: BoxStyle; link?: TextStyle["link"] };

type ImageSource = { bytes: Uint8Array; mime: string } | { dataUri: string } | { url: string } | { path: string };
type ImageSpec = {
    kind: "image";
    frame: Frame;
    source: ImageSource;
    sizing?: "stretch" | "contain" | "cover" | { crop: Frame };
    altText?: string;
    link?: TextStyle["link"];
};

type Cell = string | { content: string | readonly Paragraph[]; colSpan?: number; rowSpan?: number; style?: CellStyle };
type TableSpec = {
    kind: "table";
    frame: Frame; // h: the height pagination fills before it starts a new page
    columns: readonly Length[];
    rows: readonly (readonly Cell[])[];
    style?: CellStyle; // table-level defaults: font, fill, borders, inset, valign
    headerRows?: number; // repeated on each page when it paginates
    paginate?: boolean;
};

type ComponentSpec = { kind: "component"; frame: Frame; type: string; version: number; props: ComponentProps };
type SvgSpec = { kind: "svg"; frame: Frame; svg: string; altText: string }; // the model's chartExtension

// Builders: copy their input and add `kind`.
declare function text(frame: Frame, content: TextSpec["content"], options?: Omit<TextSpec, "kind" | "frame" | "content">): TextSpec;
declare function shape(frame: Frame, geometry: ShapeGeometry, style?: BoxStyle): ShapeSpec;
declare function image(frame: Frame, source: ImageSource, options?: Omit<ImageSpec, "kind" | "frame" | "source">): ImageSpec;
declare function table(frame: Frame, rows: TableSpec["rows"], options: Omit<TableSpec, "kind" | "frame" | "rows">): TableSpec;
declare function component(frame: Frame, input: ComponentInput): ComponentSpec;

// Output. Each checks the whole spec first and throws one CoreValidationError listing every invalid path.
type BuildOptions = {
    target?: RenderingTarget; // "powerpoint" | "libreoffice"
    fonts?: FontOptions;
    resolveImage?: (source: string) => Promise<string>;
    components?: ComponentDefinitions; // { get(type, version) }, as modelToHtml takes
};
type FontOptions = {
    metrics?: Readonly<Record<string, FontWinMetrics>>;
    resolveMetrics?: PuppeteerGenOptions["resolveFontMetrics"];
    resolveAdvances?: PuppeteerGenOptions["resolveGlyphAdvances"];
    glyphPositions?: "layout" | "device";
    embed?: { kind: "subset"; resolveFile: NonNullable<PuppeteerGenOptions["resolveFontFile"]> };
};
type Built<T> = { value: T; warnings: readonly string[] };

declare function toModel(doc: DocumentSpec, options?: BuildOptions): Built<NormalizedPresentation>;
declare function toHtml(doc: DocumentSpec, options?: BuildOptions): Promise<Built<HtmlPresentationDocument>>;
declare function toPdf(doc: DocumentSpec, options: BuildOptions & { renderer: PresentationRenderer }): Promise<Built<Uint8Array>>;
```

Notes on the surface:

- **Pages, not slides.** The model's `slides` are pages; core says `pages` and keeps slide wording out of its own
  names, since #873 brings paginated documents. `toModel` still writes `slides`.
- **Paragraphs are explicit.** PptxGenJS's `breakLine` and `softBreakBefore` runs become `Paragraph[]` and a `"\n"`
  inside a run (soft break), so there is no "which run ends the paragraph" rule to learn.
- **One inheritance chain:** core defaults, `theme`, then `TextSpec.style`, `Paragraph`, `Run`. Table text adds
  `TableSpec.style` and `Cell.style` between theme and paragraph. The chain is resolved in core before layout, so the
  layout code receives `Resolved*` values only.
- **Fonts and targets are options, not document data.** The same spec renders for PowerPoint or LibreOffice;
  `FontOptions` are `PuppeteerGenOptions`' font fields grouped, with the same result types (`FontMetricsResult`,
  `GlyphAdvancesResult`, `UnreadableFont`), moved to core with the code that reads them.
- **Warnings are returned**, not read from a later `warnings()` call: there is no object to hold them.
- **Charts are not in the first version.** `normalize/chart.ts` takes `PptxGenJS.IChartOpts` throughout and charts
  are the lowest rendering priority (AGENTS.md). Core users draw charts as `svg` objects or components until a chart
  spec is designed ([open question](#open-questions) 6). The compat layer keeps `addChart` as it is.
- **HTML blocks are components.** `ComponentSpec` is `ComponentInput` with a frame; definitions are injected at
  build time as `modelToHtml` takes them. Free-form paginated HTML stays `render({ html, pageSize })` (#873).

## Render targets and renderers

- `target` picks a `RenderingTargetProfile` from `RENDERING_TARGETS` (`src/target/index.ts`), which moves to core
  unchanged with `powerpoint.ts` and `libreoffice.ts`. Normalization still branches on profile flags, never on a
  target name, and a new target is still one file plus its `RENDERING_TARGETS` entry
  (`tests/renderingTargetFiles.test.ts`).
- The renderer is injected: `createWasmRenderer`, `createWasmRendererPool`, `createPdfkitRenderer`,
  `createNativeRenderer` or `PuppeteerPdfRenderer` (`packages/puppeteer/src/puppeteerPdf.ts`), each a
  `PresentationRenderer` from `@pdflapas/model`. `toPdf` uses `renderModelHtml` when the renderer has it, as
  `trustedModelToPdf` (`src/render/pdf.ts`) does today, so a pooled renderer builds the HTML off the caller's thread.
- Core's Node entry (`@pdflapas/core` under the `node`/`bun` conditions) supplies the fontconfig resolvers and the
  filesystem image resolver that `packages/pptxgenjs/src/node.ts` supplies today, moved rather than copied. Whether it
  also supplies a default renderer is [open question](#open-questions) 3.

## Immutability, errors and validation

- **Caller data is never modified** (AGENTS.md). `toModel` reads the spec once and every builder copies its input;
  nothing keeps a live reference, so editing a spec after a call does not change that call's result, and one spec can
  be built many times, for several targets, in parallel. The test deep-freezes every spec it builds.
- **Validation at the boundary.** The spec is untrusted input, often JSON from a store. One zod schema
  (`packages/core/src/spec/schema.ts`, as `modelSchema.ts` and `components/schema.ts` do) checks it whole before any
  layout or image read: types, finite numbers, known presets and underline names, spans inside the table, page indexes
  of links. Inside core only checked values travel.
- **Only the public API throws** (`toModel`, `toHtml`, `toPdf`, the builders). Inside, layout returns tagged unions
  as today. Typed errors, each naming the input path, what is wrong and how to fix it:
  `CoreValidationError` (`issues: { path; message }[]`), `UnsupportedFeatureError` (moved from pptxgenjs, e.g. a
  shape preset with no geometry), `UnresolvedImageError`, `FontFileError`. A value core ignores is an error, never a
  silent drop; a soft issue the target draws differently (a font licence that forbids embedding) is a warning.

## Package layout and versioning

```text
packages/core/
  package.json          @pdflapas/core; exports ".", "./html"; deps: @pdflapas/model, zod, parse5
  src/index.ts          browser-safe entry: builders, toModel/toHtml/toPdf, errors, types
  src/node.ts           fontconfig font resolvers, file image resolver (moved from pptxgenjs/src/node.ts)
  src/spec/             public spec types, schema, builders, core defaults (spec/defaults.ts)
  src/resolve/          spec -> Resolved* (defaults, inheritance, units)
  src/layout/           Resolved* -> model, moved from pptxgenjs/src/normalize (text/, table/, shape/, image.ts ...)
  src/target/           moved from pptxgenjs/src/target
  src/html/             moved from pptxgenjs/src/render (modelToHtml, completion, font subsetting)
```

- **Core's defaults are its own** (`spec/defaults.ts`, `CORE_DEFAULTS`). Values that are Office's (the text box
  inset, 0.1in left and right and 0.05in top and bottom; the single line height; the theme fonts per target) are the
  target's: they move from `PPTX_DEFAULTS` (`pptxgenjs/src/defaults.ts`) to `target/`, where core and pptxgenjs both
  read them. PptxGenJS's own choices stay in `defaults.ts`.
- **Versions.** Core is semver on its spec types and builders. The HTML profile keeps its own frozen version.
  The model JSON has none yet (#22); core makes it a published contract for more than one producer, so
  [open question](#open-questions) 4 asks whether to add one now.
- Browser safety is enforced the way it is for `model` and `pptxgenjs/html` (`scripts/build.ts`,
  `tests/packages.test.ts`), with core added to `ALLOWED` and to the browser bundle check.

## The compatibility layer on core

Once the layout half lives in core, each `PuppeteerSlide.add*` becomes: check PptxGenJS options
(`optionTypes.ts`), resolve the PptxGenJS quirks against the deck's state, apply `PPTX_DEFAULTS`, and produce the
same `Resolved*` value core's spec resolves to; then call core's layout. `PuppeteerGen.sharedModel()` calls core's
deck-level passes in file order as `toModel` does. `getModel()`, `toHtml()` and `toPdf()` keep their signatures.

It maps onto core's internal `Resolved*` types, not onto `DocumentSpec`: the spec cannot say "this run shares an
options object with a run in another box", and it should not learn to. Whether pptxgenjs ever emits a public
`DocumentSpec` (to export a PptxGenJS deck as a core document) is [open question](#open-questions) 7.

## Migration steps

Each step is one PR, ships no behavior change, and is gated by `tests/visual/wasm/pdf-sha256.json`,
`tests/htmlDeterminism.test.ts` and the visual suites; in priority order text, images, shapes, tables:

1. **Seam inside pptxgenjs.** Split each normalize family into `options -> Resolved*` and `Resolved* -> model` in
   place, one family per PR. No package moves; `getModel()` output byte-identical.
2. **Create `packages/core`** and move `target/`, the layout half, the deck-level target passes and `render/`
   (`modelToHtml`) into it. `pptxgenjs` depends on core and re-exports what it exported before (`modelToHtml`,
   `modelToPdf`, `parseModel`, `POWERPOINT_FACES`, `readFontWinMetrics` ...). `tests/packages.test.ts` `ALLOWED`
   changes, with this reason.
3. **Public spec** for text, images, shapes and tables: types, schema, builders, `CORE_DEFAULTS`, `toModel`,
   `toHtml`, `toPdf`, typed errors. Then components and `svg`.
4. **Docs and examples:** `docs/CORE.md` (usage), a section in docs/BACKENDS.md, an `examples/` deck built with core.
5. **Charts**, after a chart spec is agreed.

## Testing

- **Equivalence, the main test.** For each deck in `tests/visual/wasm/decks.ts` and the shared visual fixture
  (`tests/visual/fixture.ts`) whose features core covers, a core spec that describes the same deck gives a model
  `toEqual` to `PuppeteerGen.getModel()`, HTML byte-identical to `toHtml()`, and, through the WASM renderer, the PDF
  hash already in `pdf-sha256.json`. Both targets. The core spec sets every value the PptxGenJS deck leaves to
  PptxGenJS's defaults, so the test does not depend on the two default sets being equal.
- **Refactor steps 1 and 2** add no tests of their own: every existing test, `pdf-sha256.json` and the visual
  baselines must pass unchanged.
- **Unit tests** for resolution: defaults, the inheritance chain, unit parsing (`"1in"`, `"25.4mm"`, `"50%"`),
  paragraph splitting.
- **Validation tests**, one per error: the path and the fix appear in the message; a fuzz test in the style of
  `tests/parseModel.fuzz.test.ts` feeds random JSON to `toModel` and expects either a model that passes `parseModel`
  or a `CoreValidationError`, never another exception.
- **Caller input:** specs are deep-frozen; one spec built twice, and for both targets in parallel, gives identical
  results (`tests/callerInput.test.ts` for core).
- **Determinism:** `toHtml` of the same spec is byte-identical across runs (`tests/htmlDeterminism.test.ts`).
- **Packages:** browser bundle of core imports no `node:*`; `npm run test:package` installs core alone and with a
  renderer.

## Open questions

1. **Units.** Points as the bare number (PDF and font sizes are pt, PowerPoint's grids are in pt) with unit strings,
   as above; or inches as PptxGenJS, so code moves between the two APIs without converting?
2. **Where `modelToHtml` goes.** Inside core (`@pdflapas/core/html`), or its own `@pdflapas/html` as #22 proposed, so a
   producer that emits the model needs no core?
3. **Default renderer.** #22 says core has no renderer. Should core's Node entry still default to the shared WASM
   renderer as `@pdflapas/pptxgenjs` does, or should that wait for the batteries-included `pdflapas` package (#22)?
4. **Model version.** Add `version` to `NormalizedPresentation` (and `parseModel`) before core makes the model a
   contract for two producers, or keep the HTML profile version as the only one?
5. **Default target.** pptxgenjs defaults to `"libreoffice"`; the active work targets PowerPoint. Should core default
   to `"powerpoint"`, or require `target` so the choice is always visible?
6. **Charts.** A core chart spec of its own, core accepting PptxGenJS chart options as they are for now, or charts
   left to `svg` and components until rendering priorities 1 to 4 are done?
7. **Spec export from pptxgenjs.** Should `PuppeteerGen` gain a way to emit a `DocumentSpec` (a migration path from
   compat to core), given that PptxGenJS quirks such as shared run options cannot be expressed in the spec?
8. **Layout-time behavior (#22).** Table pagination creates pages and shrink-to-fit changes sizes. Core proposes both
   as layout options on the object (`paginate`, `fit: "shrink"`); is a table that adds pages acceptable in a spec of
   pages, or should pagination be a separate step that returns a new spec the caller can inspect?
9. **Builder style.** Plain functions over data, as above, or also a chained builder (`doc.page().text(...)`) for
   callers who expect one? A builder would be a thin layer that produces the same spec.
10. **Package name of the class.** The main class is still `PuppeteerGen` (#22, separate decision). Core has no
    class; does that decision wait for core, or is it independent?
