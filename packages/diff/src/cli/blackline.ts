#!/usr/bin/env node
// Blackline (#731), the package's pdflapas-blackline bin (#789): the second version of a deck with the changes from the
// first marked, from their model JSON (`getModel()` written with JSON.stringify), as profile HTML or a PDF drawn by
// the default WASM renderer (--inline: by Chromium, for its PDF comments). In the repository, `bun run blackline` runs this file.
//
//   pdflapas-blackline before.json after.json --out blackline.pdf|blackline.html [--no-change-list | --summary] [--inline] [--ignore-whitespace]
//   pdflapas-blackline before.json after.json --out blackline.pdf|blackline.html --side-by-side [--stacked] [--ignore-whitespace]
//
// --inline marks inserted text green and deleted text red, and puts each change on its object as a PDF comment (#776);
// the WASM renderer writes no PDF comments, so an --inline PDF needs @pdflapas/puppeteer and puppeteer installed.
// --summary ends the marked deck with the side-by-side view's summary (default template) instead of the change list.
// --side-by-side draws each slide pair old | new on one page (--stacked: old above new), then summary slides (#775).
// --ignore-whitespace compares text without its spacing, so a change of spaces, tabs or line breaks alone is not marked.
// Image paths in a model (addImage({ path })) resolve relative to the directory of the model JSON file they came from.
//
// Exits 0 when written, 2 on a usage error, a file that is not a valid model, an image or render error, or
// @pdflapas/pptxgenjs (an optional peer dependency: it checks the models, builds the HTML and draws the PDF) not
// installed.
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { blacklineModel, blacklineSideBySide, sideBySideComponents } from "#src/index";

const USAGE = "usage: pdflapas-blackline before.json after.json --out blackline.pdf|blackline.html [--no-change-list | --summary] [--inline] | --side-by-side [--stacked]; both take --ignore-whitespace";

let options: { values: { out?: string; "no-change-list"?: boolean; inline?: boolean; summary?: boolean; "side-by-side"?: boolean; stacked?: boolean; "ignore-whitespace"?: boolean }; positionals: string[] };

try {
    options = parseArgs({
        options: { out: { type: "string" }, "no-change-list": { type: "boolean" }, inline: { type: "boolean" }, summary: { type: "boolean" }, "side-by-side": { type: "boolean" }, stacked: { type: "boolean" }, "ignore-whitespace": { type: "boolean" } },
        allowPositionals: true,
    });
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

const { closeBrowser, closeDefaultRenderer, modelToHtml, modelToPdf, parseModel } = pptxgenjs;

const decks = [];

for (const file of options.positionals) {
    try {
        const deck = parseModel(JSON.parse(await readFile(file, "utf8")));
        const base = dirname(resolve(file));

        // A path image keeps the string addImage() was given; it resolves against the model file's directory, not the
        // working directory, so the blackline finds the images that toPdf() found beside the deck.
        decks.push({
            ...deck,
            slides: deck.slides.map(slide => ({
                ...slide,
                objects: slide.objects.map(object =>
                    object.kind === "image" && object.image.sourceKind === "path" && !object.image.source.startsWith("file:") ? { ...object, image: { ...object.image, source: resolve(base, object.image.source) } } : object,
                ),
            })),
        });
    } catch (error) {
        console.error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(2);
    }
}

const [before, after] = decks;

if (before === undefined || after === undefined) {
    throw new Error("pdflapas-blackline read two decks above");
}

const ignoreWhitespace = options.values["ignore-whitespace"] === true;

try {
    // The summary is a component drawn by the default template (sideBySideSummaryTemplate).
    const model = sideBySide
        ? blacklineSideBySide(before, after, { layout: options.values.stacked ? "stacked" : "sideBySide", ignoreWhitespace })
        : blacklineModel(before, after, { changeList: !options.values["no-change-list"], style: options.values.inline ? "inline" : "marked", ignoreWhitespace, ...(summary ? { summary: "component" } : {}) });
    const render = sideBySide || summary ? { components: sideBySideComponents() } : {};

    await writeFile(out, out.endsWith(".html") ? (await modelToHtml(model, render)).html : await modelToPdf(model, options.values.inline ? { ...render, renderer: "puppeteer" } : render));
} catch (error) {
    // A missing or unreadable image, or a render failure: the message names it, without a stack trace.
    console.error(`pdflapas-blackline ${options.positionals.join(" ")}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
} finally {
    await closeBrowser();
    await closeDefaultRenderer();
}
