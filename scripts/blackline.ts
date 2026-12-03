// Blackline (#731): the second version of a deck with the changes from the first marked, from their model JSON
// (`getModel()` written with JSON.stringify), as profile HTML or a PDF drawn by Chromium.
//
//   bun run blackline before.json after.json --out blackline.pdf|blackline.html [--no-change-list] [--inline]
//   bun run blackline before.json after.json --out blackline.pdf|blackline.html --side-by-side [--stacked]
//
// --inline marks inserted text green and deleted text red, and puts each change on its object as a PDF comment (#776).
// --side-by-side draws each slide pair old | new on one page (--stacked: old above new), then summary slides (#775).
//
// Exits 0 when written, 2 on a usage error or a file that is not a valid model.
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { blacklineModel, blacklineSideBySide, sideBySideComponents } from "@pdflapas/diff";
import { modelToHtml, parseModel } from "@pdflapas/pptxgenjs/html";
import { closeBrowser, PuppeteerPdfRenderer } from "@pdflapas/puppeteer";

const USAGE = "usage: bun run blackline before.json after.json --out blackline.pdf|blackline.html [--no-change-list] [--inline] | --side-by-side [--stacked]";

let options: { values: { out?: string; "no-change-list"?: boolean; inline?: boolean; "side-by-side"?: boolean; stacked?: boolean }; positionals: string[] };

try {
    options = parseArgs({ options: { out: { type: "string" }, "no-change-list": { type: "boolean" }, inline: { type: "boolean" }, "side-by-side": { type: "boolean" }, stacked: { type: "boolean" } }, allowPositionals: true });
} catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    process.exit(2);
}

const out = options.values.out;

const sideBySide = options.values["side-by-side"] === true;

// --no-change-list and --inline are the marked deck's; --stacked lays out the side-by-side view.
if (options.positionals.length !== 2 || out === undefined || !/\.(pdf|html)$/u.test(out) || (sideBySide && (options.values["no-change-list"] || options.values.inline)) || (!sideBySide && options.values.stacked)) {
    console.error(USAGE);
    process.exit(2);
}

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
    throw new Error("blackline read two decks above");
}

// The side-by-side summary is a component drawn by the default template (sideBySideSummaryTemplate).
const document = sideBySide
    ? await modelToHtml(blacklineSideBySide(before, after, { layout: options.values.stacked ? "stacked" : "sideBySide" }), { components: sideBySideComponents() })
    : await modelToHtml(blacklineModel(before, after, { changeList: !options.values["no-change-list"], style: options.values.inline ? "inline" : "marked" }));

if (out.endsWith(".html")) {
    await writeFile(out, document.html);
} else {
    try {
        await writeFile(out, await new PuppeteerPdfRenderer().render(document));
    } finally {
        await closeBrowser();
    }
}
