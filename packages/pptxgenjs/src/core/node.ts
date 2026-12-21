// Node entry of `@pdflapas/pptxgenjs/core` (#459, experimental): core/browser.ts on the Node entry's PuppeteerGen, whose
// defaults are the shared WASM renderer and the installed fonts' metrics and advances.
import { type HtmlPresentationDocument, layoutWarnings, type NormalizedPresentation } from "@pdflapas/model";
import { compareSnapshots, type DocumentSnapshot, snapshot as deckSnapshot } from "#src/snapshot";
import { LayoutError } from "#src/LayoutError";
// The package's main entry, which the build keeps an import of, so the shared WASM renderer is one per process.
import { PuppeteerGen } from "#src/index";
import { type Built, built, CORE_DEFAULTS, type CoreOptions, specDeck } from "./deck";
import { CoreValidationError } from "./schema";
import type { DocumentSpec } from "./spec";

/**
 * The normalized model of a document spec, as PuppeteerGen getModel() returns it: modelToHtml() and modelToPdf() take it.
 * Throws CoreValidationError for an invalid spec; the spec is copied, never modified.
 *
 * @experimental The core spec may change in a minor release.
 */
export function toModel(spec: DocumentSpec, options: CoreOptions = {}): Built<NormalizedPresentation> {
    const deck = specDeck(spec, options, PuppeteerGen);
    const value = deck.getModel();

    return built(value, deck, spec, options, layoutWarnings(value));
}

/**
 * The HTML document every renderer draws. Throws CoreValidationError for an invalid spec.
 *
 * @experimental The core spec may change in a minor release.
 */
export async function toHtml(spec: DocumentSpec, options: CoreOptions = {}): Promise<Built<HtmlPresentationDocument>> {
    const deck = specDeck(spec, options, PuppeteerGen);
    const value = await deck.toHtml();

    return built(value, deck, spec, options, deck.layoutWarnings());
}

/**
 * PDF bytes drawn by `options.renderer`, by default the shared WASM renderer, which closeDefaultRenderer() of `@pdflapas/pptxgenjs` frees. Throws CoreValidationError for an invalid spec.
 *
 * @experimental The core spec may change in a minor release.
 */
export async function toPdf(spec: DocumentSpec, options: CoreOptions = {}): Promise<Built<Uint8Array>> {
    const deck = specDeck(spec, options, PuppeteerGen);
    const value = await deck.toPdf();

    return built(value, deck, spec, options, deck.layoutWarnings());
}

/**
 * The snapshot of a document spec for regression checks: its model and HTML hashes, page count, warnings and layout
 * warnings (docs/SNAPSHOTS.md). Throws CoreValidationError for an invalid spec.
 *
 * @experimental The core spec may change in a minor release.
 */
export async function snapshot(spec: DocumentSpec, options: CoreOptions = {}): Promise<DocumentSnapshot> {
    return deckSnapshot(specDeck(spec, options, PuppeteerGen));
}

export { compareSnapshots, CORE_DEFAULTS, CoreValidationError, LayoutError };
export type { DocumentSnapshot, SnapshotChange, SnapshotComparison, SnapshotField, SnapshotSet } from "#src/snapshot";
export type { LayoutWarning, LayoutWarningCode } from "@pdflapas/model";
export { component, image, shape, svg, table, text } from "./spec";
export type { Built, ComponentRegistrar, CoreOptions } from "./deck";
export type { SpecRegion } from "./regions";
export type { CoreValidationIssue } from "./schema";
export type {
    BoxFrame,
    BoxStyle,
    CellLine,
    CellSpec,
    CellStyle,
    Color,
    ComponentSpec,
    Coord,
    DocumentSpec,
    Frame,
    ImageSpec,
    LineDash,
    ObjectSpec,
    PageSizeSpec,
    PageSpec,
    Paragraph,
    ParagraphStyle,
    RowSpec,
    Run,
    ShapeSpec,
    SpecId,
    SvgSpec,
    TableFrame,
    TableSpec,
    TextSpec,
    TextStyle,
} from "./spec";
