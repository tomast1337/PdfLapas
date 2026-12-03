// Diffs two versions of a deck over the normalized model: slides, objects, word-level text, styles, images and table
// cells (#729). Depends only on @pdflapas/model and runs in a browser as in Node or Bun.
export type * from "./change";
export { changeLine } from "./changeLine";
export { diffDecks } from "./deck";
export { diffHtml } from "./html";
export { myersDiff, pairInOrder, type EditStep } from "./myers";
export { contentHash, type ModelValue, type PropertyChange } from "./value";
export { BLACKLINE_DEFAULTS } from "./blacklineDefaults";
export { blacklineModel, type BlacklineColors, type BlacklineOptions, type BlacklineStyle } from "./blackline";
export { blacklineSideBySide, SIDE_BY_SIDE_DEFAULTS, type SideBySideLayout, type SideBySideOptions } from "./sideBySide";
export type { SummaryKind } from "./summarySlides";
export {
    CHANGE_KINDS,
    SIDE_BY_SIDE_SUMMARY_COMPONENT,
    SUMMARY_TEMPLATE,
    sideBySideComponents,
    sideBySideSummaryTemplate,
    type ChangeTone,
    type SideBySideSummaryProps,
    type SummaryComponent,
    type SummaryPage,
    type SummaryTemplate,
    type SummaryTemplateContext,
} from "./summary";
