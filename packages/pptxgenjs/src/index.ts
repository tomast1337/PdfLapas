import { closeBrowser, PuppeteerPdfRenderer, printHtml } from "@pdflapas/puppeteer";
import { checkPowerPointFonts, modelToHtml, modelToPdf, PuppeteerGen, PuppeteerGenLibreOffice, PuppeteerGenPowerPoint } from "./node";

// The Node entry is the browser-safe core plus Node defaults; the local PuppeteerGen, modelToHtml and modelToPdf shadow the core ones.
export * from "./html";
export { checkPowerPointFonts, closeBrowser, modelToHtml, modelToPdf, PuppeteerGen, PuppeteerGenLibreOffice, PuppeteerGenPowerPoint, PuppeteerPdfRenderer, printHtml };
export type { PowerPointFontCheck } from "./node";
// The default stays the LibreOffice target, so existing decks render as before.
export default PuppeteerGen;
