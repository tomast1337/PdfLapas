# Snapshots and layout warnings

Documents built in code change silently: a shared helper, a font or a dependency moves something, and nobody reads
every page of a large batch. Two tools answer "which of my documents changed after this commit, and is any of them
clearly broken": snapshots, compared before and after, and layout warnings, which name text that overflows its box,
objects that overlap and objects past the page's edge ([#1062](https://github.com/tomast1337/PdfLapas/issues/1062)).

## Snapshots

```ts
import { compareSnapshots, snapshot } from "@pdflapas/pptxgenjs";
import { snapshot as specSnapshot } from "@pdflapas/pptxgenjs/core";

const before = { report: await snapshot(deck), cover: await specSnapshot(coverSpec) };
// ... change the code, build the documents again ...
const { changes, summary } = compareSnapshots(before, after);
```

- `snapshot(deck: PuppeteerGen): Promise<DocumentSnapshot>` (main and `/html` entries), and
  `snapshot(spec: DocumentSpec, options?: CoreOptions): Promise<DocumentSnapshot>` (`/core`).
- `DocumentSnapshot` is `{ modelHash, htmlHash, pages, warnings, layoutWarnings }`: SHA-256 hashes (hex) of the model
  (`getModel()`, as JSON with its keys sorted, so the order code writes keys in does not count) and of the HTML
  (`toHtml()`, which is deterministic), the number of pages of the PDF (hidden slides left out), the `warnings()` lines
  and the [layout warnings](#layout-warnings). The same document gives the same snapshot in any process.
- `compareSnapshots(before: SnapshotSet, after: SnapshotSet): SnapshotComparison` takes snapshots by document name and
  returns `{ changes, summary }`: `changes` in name order, each `{ name, kind: "added" | "removed" }` or
  `{ name, kind: "changed", fields }` with the fields that differ (`"model"`, `"html"`, `"pages"`, `"warnings"`,
  `"layoutWarnings"`), and `summary` counting `unchanged`, `changed`, `added` and `removed` documents.

A change of `model` without `html` is a change the renderers do not draw (an alt text, a comment, `allowOverlap`); a
change of `html` is drawn. A hash says that something changed, not what: the
[diff and blackline](USAGE.md#diffing-two-versions-of-a-deck) say what.

### Storing snapshots yourself

A snapshot is plain JSON, and nothing above needs files or a command line: keep snapshots in a database, an object
store or a test fixture, and compare them in your own job. For a report of what changed, store each document's model
JSON with its snapshot and draw the [side-by-side blackline](USAGE.md#side-by-side-blackline) of the stored model and the
new one:

```ts
import { compareSnapshots, modelToHtml, parseModel, snapshot } from "@pdflapas/pptxgenjs";
import { blacklineSideBySide, sideBySideComponents } from "@pdflapas/diff";

// Baseline: any store that keeps strings by key.
await store.set(name, JSON.stringify({ snapshot: await snapshot(deck), model: deck.getModel() }));

// Later: build the document again and compare.
const stored = JSON.parse(await store.get(name));
const { changes } = compareSnapshots({ [name]: stored.snapshot }, { [name]: await snapshot(deck) });

if (changes.length) {
    const sideBySide = blacklineSideBySide(parseModel(stored.model), deck.getModel());
    const { html } = await modelToHtml(sideBySide, { components: sideBySideComponents() });
}
```

The command line below does the same with a folder of files.

### The snapshot command line

`@pdflapas/diff`'s `pdflapas-snapshot` bin (Node.js 22+ or Bun; it needs `@pdflapas/pptxgenjs`) checks a batch of documents against a committed snapshot:

```sh
npx pdflapas-snapshot write documents.ts snapshots/ --models
npx pdflapas-snapshot check documents.ts snapshots/ --report report/
```

`documents.ts`, any module Node imports, exports the documents by name as `default` or `documents`: an object, or a
function returning one. A document is a `PuppeteerGen` deck, a core `DocumentSpec`, `{ spec, options }` with
`CoreOptions`, or a function returning one of those, called only when its turn comes so a large batch is not held in
memory at once:

```ts
import { buildQuarterlyReport } from "./reports";

export default {
    "quarterly-report": () => buildQuarterlyReport(fixedInputs),
    cover: { spec: coverSpec, options: { components: registerComponents } },
};
```

- `write` writes `snapshots/snapshot.json`: `{ "version": 1, "documents": { ... } }`, documents in name order, two-space
  indented, so a change to it reads as a diff in review. With `--models` it also writes each document's model JSON to
  `snapshots/models/<name>.json` (the name URL-encoded), which `--report` needs; without, it removes that folder, which
  would no longer match. A write that fails leaves the previous snapshot as it was.
- `check` builds every document, compares it with `snapshot.json` and prints one line per added, removed or changed
  document (`changed quarterly-report: model, html`) and a summary line; `--json` prints the `compareSnapshots()`
  result instead. `--report report/` writes, for each changed document with a stored model, the side-by-side blackline
  of the stored model and the new one ([`blacklineSideBySide`](USAGE.md#side-by-side-blackline): before | after on each
  page, then the change summary) as `report/<name>.html`. A changed document without a stored model gets a line on
  standard error and no report; the check result is the same.
- Exit codes: 0 written or unchanged, 1 when `check` found a change, 2 on a usage error, a module or snapshot file that
  cannot be read, or a document that fails to build (its name on standard error).

Fix the inputs a document reads, such as today's date or live data, so that the same commit builds the same
document. Model files hold image data as the deck has it; a deck that uses large inlined pictures makes large model files.
The report is HTML in the PdfLapas profile ([HTML_PROFILE.md](HTML_PROFILE.md)): open it in a browser, or draw it with
`modelToPdf`. Components draw only with their definitions, which the report does not have, and a path image resolves
against the working directory, as it did when the document was built.

## Layout warnings

```ts
deck.layoutWarnings(); // [{ code: "overlap", page: 2, object: 3, by: 1 }, ...]
const { value, warnings, layoutWarnings } = await toPdf(spec); // the core spec
```

A layout warning is `{ code, page, object, id?, by? }`:

- `code`: `"textOverflow"`, `"overlap"` or `"offPage"` (`LAYOUT_WARNING_CODES`).
- `page`: the slide's number, 1-based, hidden slides counted as slide numbers count them.
- `object`: the object's index in that slide's objects, 0-based in paint order: `getModel().slides[page - 1].objects[object]`.
- `by`: for `overlap`, the index of the other object, painted before it.
- `id`: the object's core spec id ([CORE.md, "Ids"](CORE.md#ids)), so a warning names the spec node to fix; absent
  when the object has none.

**Where they come from.** `layoutWarnings(model)` of `@pdflapas/model` finds them on the normalized model, the data
every renderer draws, so they are the same for the WASM, Chromium and PDFKit backends and for any producer of a model.
`PuppeteerGen.layoutWarnings()` runs it on the deck's model, the core results (`toModel`, `toHtml`, `toPdf`) carry it
as `layoutWarnings`, and `snapshot()` records it. They are separate from `warnings()`, whose lines do not change.
Nothing is measured: a warning uses only lengths the model holds, so every warning is certain, and what needs the
renderer's line breaking is not found (see `textOverflow`). Hidden slides are not checked. An edge counts only when it
reaches more than 1pt past the other, so rounding never reports.

- **`textOverflow`**: a horizontal text box whose own lines are taller than its text area (its height less its top and
  bottom insets): one line per paragraph and per soft break, each as tall as the paragraph's line height, with the larger
  of the space after one paragraph and before the next between them, counted down to the last line holding text. Lines
  the renderer wraps are not counted, so a box that overflows only once its text wraps is not reported, and neither is
  a `wrap: false` line wider than its box; `measureText` ([#1063](https://github.com/tomast1337/PdfLapas/issues/1063))
  will let them be counted. A box that shrinks its text (`fit: "shrink"` on a target that shrinks), vertical text and
  stacked text are not checked; table cells grow their rows, so they never overflow.
- **`overlap`**: two objects on one slide whose frames share more than 1pt each way, reported on the one painted later,
  `by` the one under it. Objects meant to overlap are left out:
    - an object with `allowOverlap: true`;
    - a background: an object whose frame covers the whole page, such as the background picture or a full-slide shape;
    - an object placed on a backdrop: wholly inside a shape, a picture, or a text box drawn as a shape or filled,
      painted before it, such as a label or an icon on a panel (an object that reaches out of it, or a shape painted
      over text, is reported);
    - a line or connector, whose frame is not what it draws;
    - a text box with no text, fill or line, which draws nothing;
    - a frame turned by other than a quarter turn, whose bounding box is larger than what it draws.
- **`offPage`**: an object whose frame, or a turned frame's bounding box, reaches past an edge of the page. A table's
  frame is its columns and its rows' set heights, which rows grown to fit their text only make taller.

**Intended overlap.** `allowOverlap: true` in an object's options (`addText`, `addShape`, `addImage`, `addTable`,
`addChart`, `addChartEx`, `addComponent`), or on a core spec object, marks it as meant to overlap others. It is kept in
the model (`style.allowOverlap`), so a stored model gives the same warnings, and it never reaches the HTML or the PDF.

**Warnings as errors.** `layoutErrors`, an option of the `PuppeteerGen` constructor and of `CoreOptions`, lists the codes
that fail the build: `toHtml()` and `toPdf()` (and so `write()`, `writeFile()`, `stream()` and `snapshot()`) throw a
`LayoutError` whose `warnings` are the layout warnings of those codes, and whose message names each one.

```ts
const pres = new PuppeteerGen(undefined, { layoutErrors: ["textOverflow", "offPage"] });
```
