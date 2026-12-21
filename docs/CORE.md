# Core spec API (experimental)

`@pdflapas/pptxgenjs/core` describes a document as plain data and turns it into the model, the HTML or the PDF that
`PuppeteerGen` gives for the same deck. It is **experimental**: the spec types may change in a minor release. Design
and plan: [#459](https://github.com/tomast1337/PdfLapas/issues/459), [design/NATIVE_API.md](design/NATIVE_API.md).

Phase 1 covers **text boxes and preset shapes**. Images, tables, components, bullets and charts come later; use
`PuppeteerGen` for them meanwhile.

```ts
import { shape, text, toPdf } from "@pdflapas/pptxgenjs/core";

const { value: pdf, warnings } = await toPdf({
    version: 1,
    pageSize: "16:9",
    pages: [
        {
            objects: [text({ x: 1, y: 0.5, w: 8, h: 1 }, [{ runs: ["Quarterly ", { text: "results", bold: true }], size: 32, align: "center" }]), shape({ x: 1, y: 2, w: 3, h: 2 }, { preset: "roundRect" }, { fill: "#2E75B6" })],
        },
    ],
});
```

## The spec

- `DocumentSpec`: `{ version: 1, pageSize, pages: [{ objects }] }`. `pageSize` is `"16:9"`, `"16:10"`, `"4:3"`,
  `"A4"`, `"letter"` (landscape) or `{ width, height }` in inches.
- `text(frame, content, options?)` / `{ kind: "text", ... }`: `content` is a string (one paragraph per `"\n"`) or
  paragraphs `{ runs, ...paragraph style, ...text style }`; a run is a string or `{ text, ...text style }`, and a
  `"\n"` inside a run is a line break within the paragraph. Options: `style` (the box's text and paragraph style),
  `valign`, `inset`, `wrap`, `box: { fill, line }`.
- `shape(frame, { preset }, style?)` / `{ kind: "shape", ... }`: a PptxGenJS `ShapeType` name, `style: { fill, line }`.
- Text style: `font`, `size`, `color`, `bold`, `italic`, `underline`, `strike` (`"single"`, `"double"`), `baseline`
  (`"super"`, `"sub"`), `letterSpacing`, `highlight`, `link: { url }`. Paragraph style: `align`, `lineSpacing`
  (`{ multiple }` or `{ exact }`), `spaceBefore`, `spaceAfter`.
- A link is drawn in the colour and underline it inherits; there is no separate hyperlink style.

**Units are PptxGenJS's:** frame `x`, `y`, `w`, `h` are inches, or `"50%"` of the page; `size`, `letterSpacing`,
spacing, `inset` and line `width` are points. Colours are `"#RRGGBB"`. `rotate` is in degrees.

**Inheritance:** `CORE_DEFAULTS` (Calibri 18pt black, left-aligned, single spacing, top-aligned box with PowerPoint's
Normal inset, wrapping), then the box's `style`, the paragraph, the run. A value the spec leaves out is never
PptxGenJS's default, and no options object is shared between runs.

## Output

`toModel(spec, options?)`, `toHtml(spec, options?)` and `toPdf(spec, options?)` return `{ value, warnings }`.
`options.target` is `"powerpoint"` (default) or `"libreoffice"`. `options.renderer` draws the PDF; under Node and Bun
it defaults to the shared WASM renderer of `@pdflapas/pptxgenjs` (`closeDefaultRenderer()` frees it); the browser
build needs one, such as `createWasmRenderer({ fonts })`. The model works with `modelToHtml` and `modelToPdf`.

## Errors

The spec is checked whole before anything is laid out. Unknown keys, wrong types, values out of range, unknown
presets and other spec versions throw one `CoreValidationError` whose `issues` list every problem as
`{ path, message }`, with paths such as `pages[1].objects[0].frame.w`. The spec is copied, never modified.
