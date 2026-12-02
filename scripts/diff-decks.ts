// Blackline check (#730, #732): what changed between two versions of a deck, from their model JSON (`getModel()` written
// with JSON.stringify) or their HTML in the PdfLapas profile (`toHtml()`'s `html`).
//
//   bun run diff:decks before.json after.json [--json]
//   bun run diff:decks before.html after.html [--json]
//
// Prints one line per change (slides 1-based), or with --json the diffDecks() or diffHtml() change list (indices
// 0-based). Exits 0 when the decks are identical, 1 when they differ, 2 on a usage error or a file that is not a valid
// model or profile document.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { diffDecks, diffHtml, type DeckChange, type ModelValue, type ObjectRef, type SlideRef, type TextOp } from "@pdflapas/diff";
import { parseModel } from "@pdflapas/pptxgenjs/html";

/** A value longer than this is cut in the text report; --json has it whole. */
const LISTED_VALUE_LENGTH = 60;

const USAGE = "usage: bun run diff:decks before.json after.json [--json], or two .html files in the PdfLapas profile";
const HTML_FILE = /\.html?$/i;

function value(input: ModelValue | undefined): string {
    const text = input === undefined ? "(none)" : JSON.stringify(input);

    return text.length > LISTED_VALUE_LENGTH ? `${text.slice(0, LISTED_VALUE_LENGTH - 1)}…` : text;
}

function slideName(slide: SlideRef): string {
    return slide.a === slide.b ? `slide ${slide.b + 1}` : `slide ${slide.b + 1} (was ${slide.a + 1})`;
}

function objectName(object: ObjectRef): string {
    return `${object.kind} "${object.name}"`;
}

/** The inserted and deleted text of a text diff, `-"old" +"new"`, breaks as ¶ (paragraph) and ↵ (line). */
function textEdits(ops: readonly TextOp<unknown>[]): string {
    const edits: string[] = [];

    for (const op of ops) {
        if (op.op !== "equal") {
            const sign = op.op === "insert" ? "+" : "-";

            edits.push(op.kind === "text" ? `${sign}${JSON.stringify(op.text)}` : `${sign}${op.kind === "paragraphBreak" ? "¶" : "↵"}`);
        }
    }

    return edits.join(" ");
}

let options: { values: { json?: boolean }; positionals: string[] };

try {
    options = parseArgs({ options: { json: { type: "boolean" } }, allowPositionals: true });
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
    console.error(`diff:decks compares two model JSON files or two HTML files, not one of each\n${USAGE}`);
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
    throw new Error("diff:decks read two files above");
}

let changes: DeckChange<unknown>[];

if (html === 2) {
    try {
        changes = diffHtml(beforeText, afterText);
    } catch (error) {
        console.error(`${error instanceof Error ? error.message : String(error)} (document a is ${options.positionals[0]}, b is ${options.positionals[1]})`);
        process.exit(2);
    }
} else {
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
        throw new Error("diff:decks read two decks above");
    }

    changes = diffDecks(before, after);
}

if (options.values.json) {
    console.log(JSON.stringify(changes, null, 2));
} else if (changes.length === 0) {
    console.log("The decks are identical.");
} else {
    for (const change of changes) {
        let line = "";

        switch (change.kind) {
            case "slideAdded": {
                line = `slide ${change.slide + 1}: added`;
                break;
            }

            case "slideRemoved": {
                line = `slide ${change.slide + 1} of the first deck: removed`;
                break;
            }

            case "slideMoved": {
                line = `${slideName(change.slide)}: moved`;
                break;
            }

            case "objectAdded": {
                line = `${slideName(change.slide)}: ${change.objectKind} "${change.name}" added`;
                break;
            }

            case "objectRemoved": {
                line = `${slideName(change.slide)}: ${change.objectKind} "${change.name}" removed`;
                break;
            }

            case "objectMoved": {
                line = `${slideName(change.slide)}: ${objectName(change.object)} moved (${change.before.x}, ${change.before.y}) -> (${change.after.x}, ${change.after.y}) px`;
                break;
            }

            case "objectResized": {
                line = `${slideName(change.slide)}: ${objectName(change.object)} resized ${change.before.width ?? "auto"} x ${change.before.height ?? "auto"} -> ${change.after.width ?? "auto"} x ${change.after.height ?? "auto"} px`;
                break;
            }

            case "textChanged": {
                line = `${slideName(change.slide)}: ${objectName(change.object)} text ${textEdits(change.ops)}`;
                break;
            }

            case "styleChanged":
            case "attributeChanged": {
                const where = change.slide === undefined ? "deck" : change.object === undefined ? slideName(change.slide) : `${slideName(change.slide)}: ${objectName(change.object)}`;

                line = `${where}: ${change.path} ${value(change.before)} -> ${value(change.after)}`;

                break;
            }

            case "imageChanged": {
                line = `${slideName(change.slide)}: ${objectName(change.object)} image ${change.before} -> ${change.after}`;
                break;
            }

            case "tableCellChanged": {
                const inside: string[] = [];

                for (const cellChange of change.changes) {
                    inside.push(cellChange.kind === "textChanged" ? `text ${textEdits(cellChange.ops)}` : `${cellChange.path} ${value(cellChange.before)} -> ${value(cellChange.after)}`);
                }

                line = `${slideName(change.slide)}: ${objectName(change.object)} cell (row ${change.row + 1}, column ${change.column + 1}) ${inside.join("; ")}`;

                break;
            }
        }

        console.log(line);
    }

    console.log(`${changes.length} change${changes.length === 1 ? "" : "s"}`);
}

process.exit(changes.length === 0 ? 0 : 1);
