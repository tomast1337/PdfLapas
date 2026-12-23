// Node entry of `@pdflapas/pptxgenjs/core` (#459, experimental): core/browser.ts on the Node entry's PuppeteerGen, whose
// defaults are the shared WASM renderer and the installed fonts' metrics and advances.
import { type HtmlPresentationDocument, layoutWarnings, type NormalizedPresentation } from "@pdflapas/model";
import { compareSnapshots, type DocumentSnapshot, snapshot as deckSnapshot } from "#src/snapshot";
import { LayoutError } from "#src/LayoutError";
// The package's main entry, which the build keeps an import of, so the shared WASM renderer is one per process.
import { PuppeteerGen } from "#src/index";
import { type Built, built, checkedDocument, CORE_DEFAULTS, type CoreOptions, laidOutDeck, laidOutSpec, measureSpecText, type MeasureTextOptions, refuseFlows, specDeck, withFlowWarnings } from "./deck";
import type { FlowLayout } from "./flow";
import { CoreValidationError } from "./schema";
import type { MeasuredLine, TextMeasurement } from "#src/PuppeteerGen";
import type { DocumentInput, DocumentSpec, TextSpec } from "./spec";

/**
 * The normalized model of a document spec, as PuppeteerGen getModel() returns it: modelToHtml() and modelToPdf() take it.
 * Expands the document (expandSpec) first. Throws CoreValidationError for an invalid spec; the spec is copied, never
 * modified.
 *
 * @experimental The core spec may change in a minor release.
 */
export function toModel(input: DocumentInput, options: CoreOptions = {}): Built<NormalizedPresentation> {
    const spec = checkedDocument(input, options);

    refuseFlows(spec);
    const deck = specDeck(spec, options, PuppeteerGen);
    const value = deck.getModel();

    return built(value, deck, spec, options, layoutWarnings(value));
}

/**
 * The HTML document every renderer draws. Throws CoreValidationError for an invalid spec.
 *
 * @experimental The core spec may change in a minor release.
 */
export async function toHtml(input: DocumentInput, options: CoreOptions = {}): Promise<Built<HtmlPresentationDocument>> {
    const { deck, spec, layout } = await laidOutDeck(input, options, PuppeteerGen);
    const value = await deck.toHtml();

    return built(value, deck, spec, options, await deck.measuredLayoutWarnings(value), layout);
}

/**
 * PDF bytes drawn by `options.renderer`, by default the shared WASM renderer, which closeDefaultRenderer() of `@pdflapas/pptxgenjs` frees. Throws CoreValidationError for an invalid spec.
 *
 * @experimental The core spec may change in a minor release.
 */
export async function toPdf(input: DocumentInput, options: CoreOptions = {}): Promise<Built<Uint8Array>> {
    const { deck, spec, layout } = await laidOutDeck(input, options, PuppeteerGen);
    const value = await deck.toPdf();

    return built(value, deck, spec, options, await deck.measuredLayoutWarnings(), layout);
}

/**
 * The snapshot of a document spec for regression checks: its model and HTML hashes, page count, warnings and layout
 * warnings (docs/SNAPSHOTS.md). Throws CoreValidationError for an invalid spec.
 *
 * @experimental The core spec may change in a minor release.
 */
export async function snapshot(input: DocumentInput, options: CoreOptions = {}): Promise<DocumentSnapshot> {
    const { deck, layout } = await laidOutDeck(input, options, PuppeteerGen);
    const recorded = await deckSnapshot(deck);

    return layout ? { ...recorded, layoutWarnings: withFlowWarnings(recorded.layoutWarnings, deck, layout) } : recorded;
}

/**
 * The document expanded, checked and its flows laid out: each flow replaced by one text box per column it fills, its
 * lines broken where the renderer breaks them on the document's target (measureText()), and the pages it continues on
 * inserted after its own (docs/CORE.md, "Flowing text"). `flows` reports each flow's boxes and the text that did not
 * fit. toModel() draws the spec; toHtml(), toPdf() and snapshot() lay a document out themselves. Measures with
 * `options.renderer` when it measures text, else as measureText() does. Throws CoreValidationError for an invalid
 * spec, a column with no width or too short for one line.
 *
 * @experimental The core spec may change in a minor release.
 */
export async function layoutSpec(input: DocumentInput, options: CoreOptions = {}): Promise<{ spec: DocumentSpec; flows: readonly FlowLayout[] }> {
    const { spec, layout } = await laidOutSpec(checkedDocument(input, options), options, PuppeteerGen);

    return { spec, flows: layout?.flows ?? [] };
}

export type { DocumentSnapshot, SnapshotChange, SnapshotComparison, SnapshotField, SnapshotSet } from "#src/snapshot";
export type { LayoutWarning, LayoutWarningCode } from "@pdflapas/model";

/**
 * The lines of `content` in a top-aligned text box `options.width` inches wide, as toPdf() draws a text spec of that
 * content, `style`, `inset` and `wrap`, measured by the layout that draws it (#1063): line breaks and positions are the
 * render's own. Needs a renderer that measures text (the WASM renderer; the Node entry's default); throws for PDFKit
 * and Chromium, whose layouts differ. Throws CoreValidationError for invalid content or options.
 *
 * @experimental The core spec may change in a minor release.
 */
export async function measureText(content: TextSpec["content"], options: MeasureTextOptions): Promise<TextMeasurement> {
    return measureSpecText(content, options, PuppeteerGen);
}

export { compareSnapshots, CORE_DEFAULTS, CoreValidationError, LayoutError };
export { component, flow, image, shape, svg, table, text } from "./spec";
export { expandSpec, type ExpandOptions } from "./expand";
export type { Built, ComponentRegistrar, CoreOptions, MeasureTextOptions } from "./deck";
export type { MeasuredLine, TextMeasurement };
export type { SpecRegion } from "./regions";
export type { FlowBox, FlowLayout } from "./flow";
export type { CoreValidationIssue } from "./schema";
export type {
    BackgroundSpec,
    Bind,
    BlockDefinition,
    BlockLibrary,
    BlockSpec,
    BoxFrame,
    BoxStyle,
    Bullet,
    CellLine,
    CellSpec,
    CellStyle,
    Color,
    ComponentSpec,
    ContinuationObject,
    Coord,
    DocumentInput,
    DocumentSpec,
    FlowContinue,
    FlowControls,
    FlowInput,
    FlowParagraph,
    FlowSpec,
    Frame,
    ImageShadow,
    ImageSpec,
    LineDash,
    Link,
    NumberStyle,
    ObjectInput,
    ObjectSpec,
    PageInput,
    PageNumberSpec,
    PageSizeSpec,
    PageSpec,
    Paragraph,
    Param,
    Repeat,
    ParagraphStyle,
    RowSpec,
    Run,
    ShapeSpec,
    SlotSpec,
    SpecId,
    SvgSpec,
    TableFrame,
    TableSpec,
    TabStop,
    TemplateSpec,
    TextSpec,
    TextStyle,
} from "./spec";
