import { checkPowerPointFonts, closeBrowser, closeDefaultRenderer, modelToHtml, modelToPdf, PuppeteerGen, PuppeteerGenLibreOffice, PuppeteerGenPowerPoint } from "./node";

// The Node entry is the browser-safe core plus Node defaults; the local PuppeteerGen, modelToHtml and modelToPdf shadow the core ones.
export * from "./html";
export { checkPowerPointFonts, closeBrowser, closeDefaultRenderer, modelToHtml, modelToPdf, PuppeteerGen, PuppeteerGenLibreOffice, PuppeteerGenPowerPoint };
export type { ModelToPdfOptions, PowerPointFontCheck, PuppeteerGenOptions } from "./node";
// The default stays the LibreOffice target, so existing decks render as before.
export default PuppeteerGen;
