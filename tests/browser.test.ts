import { afterAll, expect, test } from "bun:test";
import { MAX_TEXT_FIT_STEPS } from "@pdflapas/model";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { PAGE_SIZES } from "../packages/pptxgenjs/src/pageLayouts";
import { closeBrowser, withBrowser } from "../packages/puppeteer/src/browser";
import { DEFAULT_LAUNCH_OPTIONS } from "../packages/puppeteer/src/launchOptions";
import { PuppeteerPdfRenderer } from "../packages/puppeteer/src/puppeteerPdf";

afterAll(closeBrowser);

test("concurrent and back-to-back writes share one browser", async () => {
    const [first, second] = await Promise.all([withBrowser(async browser => browser), withBrowser(async browser => browser)]);

    expect(second).toBe(first);
    expect(await withBrowser(async browser => browser)).toBe(first);
});

test("closeBrowser closes the shared browser and the next write relaunches", async () => {
    const before = await withBrowser(async browser => browser);

    await closeBrowser();
    expect(before.connected).toBe(false);
    const after = await withBrowser(async browser => browser);

    expect(after).not.toBe(before);
    expect(after.connected).toBe(true);
});

test("a failed task does not poison the shared browser", async () => {
    await expect(withBrowser(async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(await withBrowser(async browser => browser.connected)).toBe(true);
});

test("each distinct set of launch options gets its own shared browser", async () => {
    const options = { ...DEFAULT_LAUNCH_OPTIONS, args: [...(DEFAULT_LAUNCH_OPTIONS.args ?? []), "--mute-audio"] };
    const defaultBrowser = await withBrowser(async browser => browser);
    const custom = await withBrowser(async browser => browser, options);

    expect(custom).not.toBe(defaultBrowser);
    expect(await withBrowser(async browser => browser, { ...options })).toBe(custom);
    await closeBrowser();
    expect(defaultBrowser.connected).toBe(false);
    expect(custom.connected).toBe(false);
});

test("Chromium draws unhinted glyphs whatever args the caller passes (#684)", async () => {
    // The caller's own args, without the flag; the sandbox stays off because CI runners cannot start it.
    const args = ["--no-sandbox", "--disable-setuid-sandbox", "--mute-audio"];
    const spawnArgs = await withBrowser(async browser => browser.process()?.spawnargs ?? [], { ...DEFAULT_LAUNCH_OPTIONS, args });

    expect(spawnArgs).toContain("--font-render-hinting=none");
    await closeBrowser();
});

test("PuppeteerPdfRenderer launches Chromium with its launch options", async () => {
    // A missing executable proves the options reached puppeteer.launch.
    const renderer = new PuppeteerPdfRenderer({ launchOptions: { executablePath: "/nonexistent/chromium" } });
    const document = { html: "<!DOCTYPE html><html></html>", pageSize: { ...PAGE_SIZES.SCREEN_16X9.landscape, name: "Custom" } };

    await expect(renderer.render(document)).rejects.toThrow("/nonexistent/chromium");
});

test("PuppeteerPdfRenderer shrinks by the rule the box states, and names a shrink box without one or past toHtml()'s steps (#671)", async () => {
    const presentation = new PuppeteerGen();

    presentation.addSlide().addText("Shrink this oversized text until it fits", { x: 1, y: 1, w: 1, h: 0.5, fit: "shrink", fontSize: 24, objectName: "Fit" });
    const document = await presentation.toHtml();
    const renderer = new PuppeteerPdfRenderer();

    expect(new TextDecoder("latin1").decode((await renderer.render(document)).subarray(0, 5))).toBe("%PDF-");
    const html = document.html.replace(/ data-text-fit-scales="[^"]*"/, "");

    expect(html).not.toBe(document.html);
    await expect(renderer.render({ ...document, html })).rejects.toThrow(`Cannot print 'Fit': a shrink box needs data-text-fit-scales, 1 to ${MAX_TEXT_FIT_STEPS} comma-separated pairs`);
    // A million steps of a step that never fits took Chromium 7.7 s; past MAX_TEXT_FIT_STEPS levels the rule is refused first.
    const levels = document.html.replace(/data-text-fit-scales="[^"]*"/, `data-text-fit-scales="${Array<string>(1_000_000).fill("0.999999 1").join(", ")}"`);

    expect(levels).not.toBe(document.html);
    await expect(renderer.render({ ...document, html: levels })).rejects.toThrow(
        `Cannot print 'Fit': a shrink box needs data-text-fit-scales, 1 to ${MAX_TEXT_FIT_STEPS} comma-separated pairs of a font and a spacing scale above 0 and at most 1, and data-text-fit-tolerance not negative, got "0.999999 1, `,
    );
});
