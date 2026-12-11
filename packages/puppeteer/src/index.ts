// Node-only renderer: prints the HTML document in Chromium through puppeteer.
import { closeBrowser as closeSharedBrowser } from "./browser";

// Explicit type keeps puppeteer types (and their Node typings) out of the public declarations.
/**
 * Closes the shared Chromium now instead of after the idle delay.
 * @deprecated Still supported, but prefer the default WASM renderer (`@pdflapas/wasm`), which starts no browser; free
 * its memory with `closeDefaultRenderer()` from `@pdflapas/pptxgenjs`, or `close()` on your own `WasmRenderer`. Needed
 * only while you print with `PuppeteerPdfRenderer`. See docs/MIGRATION.md.
 */
const closeBrowser: () => Promise<void> = closeSharedBrowser;

export { closeBrowser };
export type { PuppeteerLaunchOptions } from "./launchOptions";
export { printHtml } from "./printWorkarounds";
export { PuppeteerPdfRenderer, type PuppeteerPdfRendererOptions } from "./puppeteerPdf";
