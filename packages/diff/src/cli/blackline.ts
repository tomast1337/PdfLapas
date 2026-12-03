#!/usr/bin/env node
// Blackline (#731), the package's pdflapas-blackline bin (#789): the second version of a deck with the changes from the
// first marked, from their model JSON (`getModel()` written with JSON.stringify), as profile HTML or a PDF drawn by
// Chromium. In the repository, `bun run blackline` runs this file.
//
//   pdflapas-blackline before.json after.json --out blackline.pdf|blackline.html [--no-change-list | --summary] [--inline]
//   pdflapas-blackline before.json after.json --out blackline.pdf|blackline.html --side-by-side [--stacked]
//
// --inline marks inserted text green and deleted text red, and puts each change on its object as a PDF comment (#776).
// --summary ends the marked deck with the side-by-side view's summary (default template) instead of the change list.
// --side-by-side draws each slide pair old | new on one page (--stacked: old above new), then summary slides (#775).
//
// Exits 0 when written, 2 on a usage error, a file that is not a valid model, or @pdflapas/pptxgenjs (an optional peer
// dependency: it checks the models, builds the HTML and draws the PDF with Chromium) not installed.
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { blacklineModel, blacklineSideBySide, sideBySideComponents } from "#src/index";

const USAGE = "usage: pdflapas-blackline before.json after.json --out blackline.pdf|blackline.html [--no-change-list | --summary] [--inline] | --side-by-side [--stacked]";

let options: { values: { out?: string; "no-change-list"?: boolean; inline?: boolean; summary?: boolean; "side-by-side"?: boolean; stacked?: boolean }; positionals: string[] };

try {
    options = parseArgs({ options: { out: { type: "string" }, "no-change-list": { type: "boolean" }, inline: { type: "boolean" }, summary: { type: "boolean" }, "side-by-side": { type: "boolean" }, stacked: { type: "boolean" } }, allowPositionals: true });
} catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    process.exit(2);
}

const out = options.values.out;

const sideBySide = options.values["side-by-side"] === true;

const summary = options.values.summary === true;

// --no-change-list, --summary and --inline are the marked deck's (the side-by-side view always has its summary);
// --stacked lays out the side-by-side view.
if (
    options.positionals.length !== 2 ||
    out === undefined ||
    !/\.(pdf|html)$/u.test(out) ||
    (sideBySide && (options.values["no-change-list"] || options.values.inline || summary)) ||
    (!sideBySide && options.values.stacked) ||
    (summary && options.values["no-change-list"])
) {
    console.error(USAGE);
    process.exit(2);
}

let pptxgenjs: typeof import("@pdflapas/pptxgenjs");

try {
    pptxgenjs = await import("@pdflapas/pptxgenjs");
} catch (error) {
    console.error(`pdflapas-blackline needs @pdflapas/pptxgenjs: install it (${error instanceof Error ? error.message : String(error)})`);
    process.exit(2);
}

const { closeBrowser, modelToHtml, parseModel, PuppeteerPdfRenderer } = pptxgenjs;

const decks = [];

for (const file of options.positionals) {
    try {
        decks.push(parseModel(JSON.parse(await readFile(file, "utf8"))));
    } catch (error) {
        console.error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(2);
    }
}

const [before, after] = decks;

if (before === undefined || after === undefined) {
    throw new Error("pdflapas-blackline read two decks above");
}

// The summary is a component drawn by the default template (sideBySideSummaryTemplate).
const document = sideBySide
    ? await modelToHtml(blacklineSideBySide(before, after, { layout: options.values.stacked ? "stacked" : "sideBySide" }), { components: sideBySideComponents() })
    : await modelToHtml(
          blacklineModel(before, after, { changeList: !options.values["no-change-list"], style: options.values.inline ? "inline" : "marked", ...(summary ? { summary: "component" } : {}) }),
          summary ? { components: sideBySideComponents() } : {},
      );

if (out.endsWith(".html")) {
    await writeFile(out, document.html);
} else {
    try {
        await writeFile(out, await new PuppeteerPdfRenderer().render(document));
    } finally {
        await closeBrowser();
    }
}
