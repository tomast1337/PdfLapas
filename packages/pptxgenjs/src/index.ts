import type { PdfLapasOptions } from "./node";
import { checkPowerPointFonts, closeBrowser, closeDefaultRenderer, modelToHtml, modelToPdf, PdfLapas, PdfLapasLibreOffice, PdfLapasPowerPoint } from "./node";

// The Node entry is the browser-safe core plus Node defaults; the local PdfLapas, modelToHtml and modelToPdf shadow the core ones.
export * from "./html";
export { checkPowerPointFonts, closeBrowser, closeDefaultRenderer, modelToHtml, modelToPdf, PdfLapas, PdfLapasLibreOffice, PdfLapasPowerPoint };
export type { ModelToPdfOptions, PowerPointFontCheck, PdfLapasOptions } from "./node";
// The default stays the LibreOffice target, so existing decks render as before.
export default PdfLapas;
// The names before the rename to PdfLapas; these shadow the core aliases from ./html like the classes above.
/** @deprecated Use PdfLapas. */
export const PuppeteerGen = PdfLapas;
/** @deprecated Use PdfLapas. */
export type PuppeteerGen = PdfLapas;
/** @deprecated Use PdfLapasLibreOffice. */
export const PuppeteerGenLibreOffice = PdfLapasLibreOffice;
/** @deprecated Use PdfLapasLibreOffice. */
export type PuppeteerGenLibreOffice = PdfLapasLibreOffice;
/** @deprecated Use PdfLapasPowerPoint. */
export const PuppeteerGenPowerPoint = PdfLapasPowerPoint;
/** @deprecated Use PdfLapasPowerPoint. */
export type PuppeteerGenPowerPoint = PdfLapasPowerPoint;
/** @deprecated Use PdfLapasOptions. */
export type PuppeteerGenOptions = PdfLapasOptions;
