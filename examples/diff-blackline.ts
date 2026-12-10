// Diffing and blacklining two versions of a deck with @pdflapas/diff: the change list, from the models or from the
// HTML, then the blackline as a marked deck, side by side, and inline with PDF comments.
// Run: bun run examples/diff-blackline.ts after `bun run build:wasm` and `bun run build` (writes diff-* and blackline-*
// files to the working directory; diff-before.json and diff-after.json are the input of `bun run diff:decks` and
// `bun run blackline`, see examples/README.md).
import { readFile, writeFile } from "node:fs/promises";
import { blacklineModel, blacklineSideBySide, changeLine, diffDecks, diffHtml, sideBySideComponents, type SummaryTemplate } from "@pdflapas/diff";
import pptxgen, { closeBrowser, modelToHtml, modelToPdf } from "@pdflapas/pptxgenjs";
import { createWasmRenderer, loadSystemFonts } from "@pdflapas/wasm";

// Two versions of one deck: the second rewords the body, moves and recolours the box, changes a table cell and adds a slide.
function buildDeck(version: 1 | 2): pptxgen {
    const pres = new pptxgen();
    const text = { fontFace: "Arial", color: "333333" };
    const first = pres.addSlide();

    first.addText("Quarterly review", { ...text, x: 0.5, y: 0.4, w: 9, h: 0.8, fontSize: 30, bold: true, objectName: "Title" });
    first.addText(version === 1 ? "Lorem ipsum dolor sit amet, consectetur adipiscing elit." : "Lorem magna dolor sit amet, consectetur adipiscing elit.", { ...text, x: 0.5, y: 1.3, w: 9, h: 0.6, fontSize: 18, objectName: "Body" });
    first.addShape("rect", { x: version === 1 ? 0.5 : 1, y: 2.2, w: 2, h: 1.2, fill: { color: version === 1 ? "FF0000" : "00AA00" }, objectName: "Box" });
    first.addTable(
        [
            [{ text: "Item" }, { text: "Value" }],
            [{ text: "Lorem" }, { text: version === 1 ? "amet" : "consectetur" }],
        ],
        { ...text, x: 4, y: 2.2, w: 5, fontSize: 14, border: { type: "solid", pt: 1, color: "999999" }, objectName: "Figures" },
    );

    if (version === 2) {
        pres.addSlide().addText("Sed do eiusmod tempor", { ...text, x: 0.5, y: 0.4, w: 9, h: 0.8, fontSize: 28, bold: true, objectName: "Added" });
    }

    pres.addSlide().addText("Next steps", { ...text, x: 0.5, y: 0.4, w: 9, h: 0.8, fontSize: 28, bold: true, objectName: "Next" });

    return pres;
}

const before = buildDeck(1);
const after = buildDeck(2);
const a = before.getModel();
const b = after.getModel();

// 1. diffDecks(): the change list from the two models, one tagged entry per change; changeLine() prints it as
//    `bun run diff:decks` does. The models as JSON are what the command line reads.
const changes = diffDecks(a, b);

for (const change of changes) {
    console.log(changeLine(change));
}

console.log(`${changes.length} changes`);
await writeFile("diff-before.json", JSON.stringify(a));
await writeFile("diff-after.json", JSON.stringify(b));

// 2. diffHtml(): the same comparison from toHtml() documents, live or stored, when the model was not kept.
const live = diffHtml(await before.toHtml(), await after.toHtml());

await writeFile("diff-before.html", (await before.toHtml()).html);
await writeFile("diff-after.html", (await after.toHtml()).html);
const stored = diffHtml(await readFile("diff-before.html", "utf8"), await readFile("diff-after.html", "utf8"));

console.log(`diffHtml: ${live.length} changes live, ${stored.length} from the files on disk`);

// 3. blacklineModel(): deck b with the changes from a marked, as a model. modelToPdf() draws it as toPdf() draws a
//    deck (the default WASM renderer unless you pass one), and modelToHtml() gives the HTML it draws, a page to read
//    and diff. The "-chromium" files print the same models with Puppeteer (renderer: "puppeteer").
// Set up once and reuse: one WASM renderer, with your own options, draws the "-wasm" blacklines below.
const wasm = await createWasmRenderer({ fonts: await loadSystemFonts() });
const blackline = blacklineModel(a, b);

await writeFile("blackline.html", (await modelToHtml(blackline)).html);
await writeFile("blackline.pdf", await modelToPdf(blackline));
await writeFile("blackline-wasm.pdf", await modelToPdf(blackline, { renderer: wasm }));
await writeFile("blackline-chromium.pdf", await modelToPdf(blackline, { renderer: "puppeteer" }));
// Without the change-list slides, and in your own colours (#RRGGBB; the others keep BLACKLINE_DEFAULTS.colors).
await writeFile("blackline-no-change-list.pdf", await modelToPdf(blacklineModel(a, b, { changeList: false })));
await writeFile("blackline-colors.pdf", await modelToPdf(blacklineModel(a, b, { colors: { inserted: "#00AA00", changed: "#7030A0" } })));

// 4. blacklineSideBySide(): each slide pair old | new on one page, then summary slides. The summary is a component, so
//    modelToPdf() needs sideBySideComponents(): the default template, or your own.
const sideBySide = blacklineSideBySide(a, b);

await writeFile("blackline-side-by-side.pdf", await modelToPdf(sideBySide, { components: sideBySideComponents() }));

// A custom summary template: it gets the props as checked SideBySideSummaryProps and must escape every string (change
// lines hold the decks' text). Its rows say how many changes go on each summary slide; pass it to blacklineSideBySide for that.
const escapeHtml = (value: string): string => value.replace(/[&<>"']/gu, character => `&#${character.charCodeAt(0)};`);
// The template's sizes in px, named once: its styles and its rows read them.
const plain = { padding: 32, title: 64, row: 28 } as const;
const plainSummary: SummaryTemplate = {
    render(summary) {
        let rows = "";

        for (const change of summary.changes) {
            rows += `<li style="height:${plain.row}px;overflow:hidden;white-space:nowrap;color:${change.color}"><a href="${change.href ?? ""}">${escapeHtml(change.text)}</a></li>`;
        }

        return `<div style="font:16px Arial;padding:${plain.padding}px;box-sizing:border-box;height:100%"><h1 style="height:${plain.title}px;margin:0">${escapeHtml(summary.title)}: ${summary.total} changes</h1><ol style="margin:0">${rows}</ol></div>`;
    },
    rows: page => Math.max(1, Math.floor((page.height - 2 * plain.padding - plain.title) / plain.row)),
};
const stacked = blacklineSideBySide(a, b, { layout: "stacked", labels: { before: "Draft", after: "Final" }, summaryTemplate: plainSummary });

await writeFile("blackline-stacked-custom.pdf", await modelToPdf(stacked, { components: sideBySideComponents(plainSummary) }));
// summary: "text" writes the summary as plain text boxes instead of a component, for a renderer without components.
await writeFile("blackline-side-by-side-wasm.pdf", await modelToPdf(blacklineSideBySide(a, b, { summary: "text" }), { renderer: wasm }));

// 5. The inline view: inserted words green, deleted red, and each change a PDF comment on its object, listed in a
//    viewer's comments panel. Chromium writes the comments; the WASM renderer does not (it throws, naming them), so
//    this one needs renderer: "puppeteer".
await writeFile("blackline-inline.pdf", await modelToPdf(blacklineModel(a, b, { style: "inline" }), { renderer: "puppeteer" }));

console.log("Wrote diff-*.json, diff-*.html, blackline.html and blackline-*.pdf");
await closeBrowser();
