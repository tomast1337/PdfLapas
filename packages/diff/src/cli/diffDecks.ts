#!/usr/bin/env node
// Blackline check (#730, #732), the package's pdflapas-diff bin (#789): what changed between two versions of a deck,
// from their model JSON (`getModel()` written with JSON.stringify) or their HTML in the PdfLapas profile (`toHtml()`'s
// `html`). In the repository, `npm run diff:decks` runs this file.
//
//   pdflapas-diff before.json after.json [--json] [--ignore-whitespace]
//   pdflapas-diff before.html after.html [--json] [--ignore-whitespace]
//
// Prints one line per change (slides 1-based), or with --json the diffDecks() or diffHtml() change list (indices
// 0-based). --ignore-whitespace compares text without its spacing, so a change of spaces, tabs or line breaks alone
// is not a change. Exits 0 when the decks are identical, 1 when they differ, 2 on a usage error or a file that is not a valid
// model or profile document. Model JSON is checked with parseModel() of @pdflapas/pptxgenjs, an optional peer dependency
// that two HTML files do not need.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { changeLine, diffDecks, diffHtml, type DeckChange } from "#src/index";

const USAGE = "usage: pdflapas-diff before.json after.json [--json] [--ignore-whitespace], or two .html files in the PdfLapas profile";
const HTML_FILE = /\.html?$/i;

let options: { values: { json?: boolean; "ignore-whitespace"?: boolean }; positionals: string[] };

try {
    options = parseArgs({ options: { json: { type: "boolean" }, "ignore-whitespace": { type: "boolean" } }, allowPositionals: true });
} catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    process.exit(2);
}

if (options.positionals.length !== 2) {
    console.error(USAGE);
    process.exit(2);
}

const html = options.positionals.filter(file => HTML_FILE.test(file)).length;

if (html === 1) {
    console.error(`pdflapas-diff compares two model JSON files or two HTML files, not one of each\n${USAGE}`);
    process.exit(2);
}

const texts: string[] = [];

for (const file of options.positionals) {
    try {
        texts.push(await readFile(file, "utf8"));
    } catch (error) {
        console.error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(2);
    }
}

const [beforeText, afterText] = texts;

if (beforeText === undefined || afterText === undefined) {
    throw new Error("pdflapas-diff read two files above");
}

const diffOptions = { ignoreWhitespace: options.values["ignore-whitespace"] === true };
let changes: DeckChange<unknown>[];

if (html === 2) {
    try {
        changes = diffHtml(beforeText, afterText, diffOptions);
    } catch (error) {
        console.error(`${error instanceof Error ? error.message : String(error)} (document a is ${options.positionals[0]}, b is ${options.positionals[1]})`);
        process.exit(2);
    }
} else {
    let parseModel: (typeof import("@pdflapas/pptxgenjs/html"))["parseModel"];

    try {
        ({ parseModel } = await import("@pdflapas/pptxgenjs/html"));
    } catch (error) {
        console.error(`pdflapas-diff checks model JSON with @pdflapas/pptxgenjs: install it, or compare two .html files (${error instanceof Error ? error.message : String(error)})`);
        process.exit(2);
    }

    const decks = [];

    for (const [index, text] of texts.entries()) {
        try {
            decks.push(parseModel(JSON.parse(text)));
        } catch (error) {
            console.error(`${options.positionals[index]}: ${error instanceof Error ? error.message : String(error)}`);
            process.exit(2);
        }
    }

    const [before, after] = decks;

    if (before === undefined || after === undefined) {
        throw new Error("pdflapas-diff read two decks above");
    }

    changes = diffDecks(before, after, diffOptions);
}

if (options.values.json) {
    console.log(JSON.stringify(changes, null, 2));
} else if (changes.length === 0) {
    console.log("The decks are identical.");
} else {
    for (const change of changes) {
        console.log(changeLine(change));
    }

    console.log(`${changes.length} change${changes.length === 1 ? "" : "s"}`);
}

// Exits once stdout has taken every line: process.exit() drops what a pipe has not read yet (#1090).
process.stdout.write("", () => process.exit(changes.length === 0 ? 0 : 1));
