// Node entry of `@pdflapas/pptxgenjs/core` (#459, experimental): core/browser.ts on the Node entry's PuppeteerGen, whose
// defaults are the shared WASM renderer and the installed fonts' metrics and advances.
import type { HtmlPresentationDocument, NormalizedPresentation } from "@pdflapas/model";
// The package's main entry, which the build keeps an import of, so the shared WASM renderer is one per process.
import { PuppeteerGen } from "#src/index";
import { type Built, CORE_DEFAULTS, type CoreOptions, specDeck } from "./deck";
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

    return { value, warnings: deck.warnings() };
}

/**
 * The HTML document every renderer draws. Throws CoreValidationError for an invalid spec.
 *
 * @experimental The core spec may change in a minor release.
 */
export async function toHtml(spec: DocumentSpec, options: CoreOptions = {}): Promise<Built<HtmlPresentationDocument>> {
    const deck = specDeck(spec, options, PuppeteerGen);
    const value = await deck.toHtml();

    return { value, warnings: deck.warnings() };
}

/**
 * PDF bytes drawn by `options.renderer`, by default the shared WASM renderer, which closeDefaultRenderer() of `@pdflapas/pptxgenjs` frees. Throws CoreValidationError for an invalid spec.
 *
 * @experimental The core spec may change in a minor release.
 */
export async function toPdf(spec: DocumentSpec, options: CoreOptions = {}): Promise<Built<Uint8Array>> {
    const deck = specDeck(spec, options, PuppeteerGen);
    const value = await deck.toPdf();

    return { value, warnings: deck.warnings() };
}

export { CORE_DEFAULTS, CoreValidationError };
export { component, image, shape, svg, table, text } from "./spec";
export type { Built, ComponentRegistrar, CoreOptions } from "./deck";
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
    Run,
    ShapeSpec,
    SvgSpec,
    TableFrame,
    TableSpec,
    TextSpec,
    TextStyle,
} from "./spec";
