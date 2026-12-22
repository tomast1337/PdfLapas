import { afterAll, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BLACKLINE_DEFAULTS, blacklineModel, blacklineSideBySide, changeLine, diffDecks, sideBySideComponents, type SideBySideSummaryProps } from "../packages/diff/src/index";
import { inches, inchesToPixels, pointsToPixels, pt } from "../packages/model/src/units";
import type { ComponentProps, NormalizedPresentation, NormalizedSlide, NormalizedSlideObject } from "../packages/model/src/types";
import { createPdfkitRenderer, loadSystemFonts } from "../packages/pdfkit/src/node";
import { modelToHtml, parseModel } from "../packages/pptxgenjs/src/html";
import type { PuppeteerSlide } from "../packages/pptxgenjs/src/html";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { withPdfComments } from "../packages/puppeteer/src/pdfComments";
import { PuppeteerPdfRenderer } from "../packages/puppeteer/src/puppeteerPdf";
import { createWasmRenderer } from "../packages/wasm/src/node";
import { SOURCE_HOOKS } from "../scripts/sourcePaths";
import { onPath } from "./onPath";

const hasQpdf = onPath("qpdf");

afterAll(closeBrowser);

type SlideBuilder = (slide: PuppeteerSlide) => void;

const text =
    (words: string, y: number, name: string): SlideBuilder =>
    slide => {
        slide.addText(words, { x: 0.5, y, w: 9, h: 0.8, fontFace: "Arial", fontSize: 24, objectName: name });
    };

const box =
    (x: number, color: string): SlideBuilder =>
    slide => {
        slide.addShape("rect", { x, y: 3, w: 2, h: 1, fill: { color }, objectName: "Box" });
    };

/** A synthetic deck: one slide per list of builders, Arial text. */
function deck(slides: readonly (readonly SlideBuilder[])[]): NormalizedPresentation {
    const pres = new PuppeteerGen();

    for (const builders of slides) {
        const slide = pres.addSlide();

        for (const build of builders) {
            build(slide);
        }
    }

    return pres.getModel();
}

/** Before: a title, a note that goes, a box that moves and changes colour; three slides, the second removed after. */
const BEFORE = deck([[text("Lorem ipsum dolor sit", 0.5, "Title"), text("Sed do eiusmod", 1.8, "Note"), box(1, "4472C4")], [text("Ut enim ad minim", 0.5, "Title")], [text("Duis aute irure", 0.5, "Title")]]);

/** After: the title edited, the note removed, the box moved and recoloured, a text added; slide 2 removed, a slide added. */
const AFTER = deck([[text("Lorem magna dolor sit", 0.5, "Title"), box(5, "70AD47"), text("Tempor incididunt", 4.5, "Added")], [text("Duis aute irure", 0.5, "Title")], [text("Excepteur sint occaecat", 0.5, "Title")]]);

function named(objects: readonly NormalizedSlideObject[] | undefined, name: string): NormalizedSlideObject {
    const found = objects?.find(object => object.style.objectName === name);

    if (found === undefined) {
        throw new Error(`no object named '${name}'`);
    }

    return found;
}

/** `rect` (a PDF rectangle in pt) is within 0.5 pt of `expected`: Chromium lays out on its own grid. */
function expectRect(rect: readonly number[] | undefined, expected: readonly number[]): void {
    expect(rect?.length).toBe(expected.length);
    for (const [index, value] of expected.entries()) {
        expect(rect?.[index]).toBeCloseTo(value, 0);
    }
}

/** The PDF's text annotations (sticky notes), as qpdf reads them through the incremental updates, in object order. */
async function notes(pdf: Uint8Array, directory: string): Promise<{ contents: string; rect: number[] }[]> {
    const path = join(directory, `${pdf.byteLength}.pdf`);

    await writeFile(path, pdf);
    const json = spawnSync("qpdf", ["--json=2", "--json-key=qpdf", path], { maxBuffer: 1 << 28 });

    if (json.status !== 0) {
        throw new Error(`qpdf failed: ${json.stderr}`);
    }

    // qpdf's JSON v2: [header, objects], each object's value a dictionary whose keys keep their slash, a text string "u:<text>".
    const objects = (JSON.parse(json.stdout.toString()) as { qpdf: [unknown, Record<string, { value?: Record<string, unknown> }>] }).qpdf[1];
    const found: { contents: string; number: number; rect: number[] }[] = [];

    for (const [key, { value }] of Object.entries(objects)) {
        if (value?.["/Subtype"] === "/Text") {
            found.push({ contents: String(value["/Contents"]).replace(/^u:/, ""), number: Number(/obj:(\d+)/.exec(key)?.[1]), rect: value["/Rect"] as number[] });
        }
    }

    found.sort((x, y) => x.number - y.number);

    return found.map(({ contents, rect }) => ({ contents, rect }));
}

describe("blacklineModel inline style", () => {
    const inline = blacklineModel(BEFORE, AFTER, { style: "inline" });
    const lines = diffDecks(BEFORE, AFTER).map(change => changeLine(change));

    test("marks inserted words green and underlined, deleted words red and struck through", () => {
        const title = named(inline.slides[0]?.objects, "Title");
        const pieces: string[] = [];

        if (title?.kind !== "text") {
            throw new Error("the title is a text object");
        }

        for (const run of title.text.paragraphs[0]?.runs ?? []) {
            pieces.push(`${run.text}|${run.color}|${run.decoration.underline ? "u" : ""}${run.decoration.strike ? "s" : ""}`);
        }

        expect(BLACKLINE_DEFAULTS.inlineColors).toEqual({ inserted: "#008000", deleted: "#C00000", changed: "#D97000", moved: "#7030A0" });
        expect(pieces).toEqual(["Lorem |#000000|", "ipsum|#C00000|s", "magna|#008000|u", " dolor sit|#000000|"]);
    });

    test("gives each change's line to the object it is on, the removed note, or the slide's marker", () => {
        const [first, removed, , added] = inline.slides;
        const comments: string[] = [];

        for (const slide of inline.slides) {
            for (const object of slide.objects) {
                comments.push(...(object.style.comments ?? []));
            }
        }

        // Every change once, none twice.
        expect(comments.toSorted()).toEqual(lines.toSorted());
        expect(named(first?.objects, "Title").style.comments).toEqual(['slide 1: text "Title" text -"ipsum" +"magna"']);
        expect(named(first?.objects, "Box").style.comments).toEqual(['slide 1: shape "Box" moved (96, 288) -> (480, 288) px', 'slide 1: shape "Box": style.fill.color "#4472C4" -> "#70AD47"']);
        expect(named(first?.objects, "Added").style.comments).toEqual(['slide 1: text "Added" added']);
        // The removed note, faded at its old place.
        expect(named(first?.objects, "Note").style.comments).toEqual(['slide 1: text "Note" removed']);
        expect(named(removed?.objects, "Blackline marker").style.comments).toEqual(["slide 2 of the first deck: removed"]);
        expect(named(added?.objects, "Blackline marker").style.comments).toEqual(["slide 3: added"]);
    });

    test("puts the deck's own changes on the first slide's marker, which says so", () => {
        const taller = { ...AFTER, pageSize: { ...AFTER.pageSize, height: 6 } } as NormalizedPresentation;
        const marker = named(blacklineModel(BEFORE, taller, { style: "inline" }).slides[0]?.objects, "Blackline marker");

        expect(JSON.stringify(marker)).toContain("Deck properties changed");
        expect(marker.style.comments).toEqual(["deck: pageSize.height 5.625 -> 6"]);
    });

    test("the marked style has no comments, and an unknown style is an error that names it", () => {
        expect(JSON.stringify(blacklineModel(BEFORE, AFTER))).not.toContain('"comments"');
        expect(() => blacklineModel(BEFORE, AFTER, { style: "redline" as "inline" })).toThrow('blacklineModel: style must be "marked" or "inline", got "redline"');
    });

    test("is deterministic, leaves its inputs as they were, and round-trips through parseModel", async () => {
        const before = JSON.stringify(BEFORE);
        const after = JSON.stringify(AFTER);
        const first = await modelToHtml(inline);
        const second = await modelToHtml(blacklineModel(parseModel(JSON.parse(before)), parseModel(JSON.parse(after)), { style: "inline" }));

        expect(JSON.stringify(BEFORE)).toBe(before);
        expect(JSON.stringify(AFTER)).toBe(after);
        expect(second.html).toBe(first.html);
        expect(parseModel(JSON.parse(JSON.stringify(inline)))).toEqual(inline);
    });
});

/** The props of a summary slide's component. */
function summaryOf(slide: NormalizedSlide | undefined): SideBySideSummaryProps {
    const object = slide?.objects[0];

    if (object?.kind !== "component") {
        throw new Error(`expected a summary component, got ${object?.kind}`);
    }

    // blacklineModel writes SideBySideSummaryProps as the component's props.
    return object.component.props as unknown as SideBySideSummaryProps;
}

describe("blacklineModel inline style, moves", () => {
    const rect =
        (name: string, x: number, y: number, color: string): SlideBuilder =>
        slide => {
            slide.addShape("rect", { x, y, w: 3, h: 2, fill: { color }, objectName: name });
        };

    test("a table's added, removed and moved rows are comments on the table (#801)", () => {
        const grid =
            (rows: readonly (readonly string[])[]): SlideBuilder =>
            slide => {
                slide.addTable(
                    rows.map(row => row.map(cell => ({ text: cell }))),
                    { x: 0.5, y: 1.3, w: 9, fontFace: "Arial", fontSize: 14, objectName: "Figures" },
                );
            };
        const inline = blacklineModel(deck([[grid([["Item"], ["Alpha"], ["Bravo"], ["Charlie"]])]]), deck([[grid([["Item"], ["Charlie"], ["Bravo"], ["Echo"]])]]), { style: "inline" });

        expect(named(inline.slides[0]?.objects, "Figures").style.comments).toEqual(['slide 1: table "Figures" row 2 of the first table removed', 'slide 1: table "Figures" row 4 added', 'slide 1: table "Figures" row 2 (was 4) moved']);
    });

    test("text moved between boxes is purple and carries its change at both ends (#804)", () => {
        const sentence = "Echo foxtrot golf hotel.";
        const inline = blacklineModel(
            deck([[text(`Alpha bravo charlie delta. ${sentence}`, 0.5, "Left"), text("India juliet kilo lima.", 3, "Right")]]),
            deck([[text("Alpha bravo charlie delta.", 0.5, "Left"), text(`India juliet kilo lima. ${sentence}`, 3, "Right")]]),
            { style: "inline" },
        );
        const line = `slide 1: text "Right" text moved from text "Left": "${sentence}"`;
        const purple: string[] = [];

        for (const name of ["Left", "Right"]) {
            const object = named(inline.slides[0]?.objects, name);

            expect(object.style.comments).toContain(line);
            for (const run of object.kind === "text" ? (object.text.paragraphs[0]?.runs ?? []) : []) {
                if (run.color === BLACKLINE_DEFAULTS.inlineColors.moved) {
                    purple.push(`${name}:${run.text.trim()}`);
                }
            }
        }

        expect(purple).toEqual([`Left:${sentence}`, `Right:${sentence}`]);
    });

    test("text moved and edited into a table cell carries one move line at both ends, its edit green inside it (#816)", () => {
        const note =
            (words: string): SlideBuilder =>
            slide => {
                slide.addTable([[{ text: "Item" }, { text: words }]], { x: 0.5, y: 3, w: 9, fontFace: "Arial", fontSize: 14, objectName: "Figures" });
            };
        const inline = blacklineModel(deck([[text("Alpha bravo. Kilo lima mike november.", 0.5, "Body"), note("Oscar")]]), deck([[text("Alpha bravo.", 0.5, "Body"), note("Oscar Kilo lima mike papa.")]]), { style: "inline" });
        const line = 'slide 1: table "Figures" cell (row 1, column 2) text moved from text "Body" and edited: "Kilo lima mike november." -> "Kilo lima mike papa."';
        const table = named(inline.slides[0]?.objects, "Figures");
        const runs: string[] = [];

        expect(named(inline.slides[0]?.objects, "Body").style.comments).toContain(line);
        expect(table.style.comments).toContain(line);
        for (const paragraph of table.kind === "table" ? (table.table.rows[0]?.cells[1]?.text.paragraphs ?? []) : []) {
            for (const run of paragraph.runs) {
                runs.push(`${run.text.trim()}|${run.color === BLACKLINE_DEFAULTS.inlineColors.moved ? "moved" : run.color === BLACKLINE_DEFAULTS.inlineColors.inserted ? "inserted" : ""}`);
            }
        }

        expect(runs).toEqual(["Oscar|", "Kilo lima mike|moved", "papa.|inserted"]);
    });

    test("an object moved to another slide carries its change at both ends (#805)", () => {
        const callout = text("Callout excepteur sint occaecat", 4, "Callout");
        const inline = blacklineModel(deck([[text("Lorem ipsum", 0.5, "Title"), callout], [text("Dolor sit", 0.5, "Title")]]), deck([[text("Lorem ipsum", 0.5, "Title")], [text("Dolor sit", 0.5, "Title"), callout]]), { style: "inline" });
        const line = 'slide 2: text "Callout" moved from slide 1';

        expect(named(inline.slides[0]?.objects, "Callout").style.comments).toEqual([line]);
        expect(named(inline.slides[1]?.objects, "Callout").style.comments).toEqual([line]);
    });

    test("a reordered object carries its change as a comment (#802)", () => {
        const back = rect("Back", 2, 2, "4472C4");
        const front = rect("Front", 3, 2.5, "ED7D31");
        const inline = blacklineModel(deck([[back, front]]), deck([[front, back]]), { style: "inline" });

        expect(named(inline.slides[0]?.objects, "Back").style.comments).toEqual(['slide 1: shape "Back" brought in front of shape "Front"']);
    });
});

describe("blacklineModel summary", () => {
    const changes = diffDecks(BEFORE, AFTER);
    // The marked slides: slide 1, the removed slide (was 2), then slides 2 and 3 of the second deck.
    const summarized = blacklineModel(BEFORE, AFTER, { style: "inline", summary: "component" });

    test("is opt-in: without it the deck ends with the change list, as before", () => {
        const plain = blacklineModel(BEFORE, AFTER, { style: "inline" });

        expect(plain.slides[4]?.objects[0]?.style.objectName).toBe("Blackline change list");
        expect(JSON.stringify(plain)).not.toContain("pdflapas/diff-summary");
    });

    test("replaces the change list with the side-by-side view's summary, in the inline colours, each change linked to its slide", () => {
        const props = summaryOf(summarized.slides[4]);
        const view = blacklineSideBySide(BEFORE, AFTER);

        expect(summarized.slides.length).toBe(5);
        expect(props.layout).toBe("inline");
        expect(props.title).toBe(BLACKLINE_DEFAULTS.summaryTitle);
        expect(props.labels).toEqual(BLACKLINE_DEFAULTS.versionLabels);
        expect(props.total).toBe(changes.length);
        expect(props.changes.map(change => change.text)).toEqual(changes.map(change => changeLine(change)));
        // The same rows as the side-by-side view's summary but for the page each change is on.
        expect(props.counts.map(count => count.kind)).toEqual(summaryOf(view.slides.at(-1)).counts.map(count => count.kind));
        expect(props.counts.find(count => count.kind === "objectAdded")?.color).toBe(BLACKLINE_DEFAULTS.inlineColors.inserted);
        expect(props.changes.find(change => change.kind === "slideRemoved")).toMatchObject({ before: 2, after: null, page: 2, href: "#slide-2" });
        expect(props.changes.find(change => change.kind === "slideAdded")).toMatchObject({ before: null, after: 3, page: 4, href: "#slide-4" });
        expect(props.changes.find(change => change.kind === "textChanged")).toMatchObject({ before: 1, after: 1, page: 1, href: "#slide-1" });
    });

    test("the marked style takes it too, in its own colours; changeList: false still leaves it out; an unknown kind is an error", () => {
        const marked = summaryOf(blacklineModel(BEFORE, AFTER, { summary: "component" }).slides[4]);

        expect(marked.layout).toBe("marked");
        expect(marked.counts.find(count => count.kind === "objectAdded")?.color).toBe(BLACKLINE_DEFAULTS.colors.inserted);
        expect(blacklineModel(BEFORE, AFTER, { summary: "component", changeList: false }).slides.length).toBe(4);
        expect(() => blacklineModel(BEFORE, AFTER, { summary: "table" as "text" })).toThrow('blacklineModel: summary must be "component" or "text", got "table"');
    });

    test("identical decks get a summary that says so, where the change list had nothing to list", () => {
        expect(summaryOf(blacklineModel(BEFORE, BEFORE, { summary: "component" }).slides[3])).toMatchObject({ total: 0, counts: [], changes: [] });
        expect(blacklineModel(BEFORE, BEFORE).slides.length).toBe(3);
    });

    test('summary: "text" draws it as text boxes in the change list\'s sizes, each line linked to its slide', () => {
        const object = blacklineModel(BEFORE, AFTER, { style: "inline", summary: "text" }).slides[4]?.objects[0];

        if (object?.kind !== "text") {
            throw new Error("the text summary is a text box");
        }

        const runs = [];

        for (const paragraph of object.text.paragraphs) {
            runs.push(...paragraph.runs);
        }

        const removed = runs.find(run => run.text === "slide 2 of the first deck: removed");

        expect(runs[0]?.text).toBe(BLACKLINE_DEFAULTS.summaryTitle);
        expect(runs[0]?.fontSize).toBe(pointsToPixels(pt(BLACKLINE_DEFAULTS.listTitlePt)));
        expect(runs).toContainEqual(expect.objectContaining({ text: `${changes.length} changes`, bold: true }));
        expect(removed?.link).toEqual({ href: "#slide-2", slide: 2 });
    });

    test("labels name the two versions in its header; they need a summary and must be strings", async () => {
        const labelled = blacklineModel(BEFORE, AFTER, { summary: "component", labels: { before: "Draft" } });

        expect(summaryOf(labelled.slides[4]).labels).toEqual({ before: "Draft", after: BLACKLINE_DEFAULTS.versionLabels.after });
        expect((await modelToHtml(labelled, { components: sideBySideComponents() })).html).toContain("Draft → After");
        expect(() => blacklineModel(BEFORE, AFTER, { labels: { before: "Draft" } })).toThrow('blacklineModel: labels name the versions in the summary; pass summary: "component" or "text" too');
        // @ts-expect-error: an invalid label from untrusted input.
        expect(() => blacklineModel(BEFORE, AFTER, { summary: "text", labels: { after: 2 } })).toThrow('blacklineModel: labels.after must be a string such as "Before", got 2');
    });

    test("a custom template says how many changes fit on each summary slide", () => {
        const paged = blacklineModel(BEFORE, AFTER, { summary: "component", summaryTemplate: { render: () => "", rows: page => (page.first ? 1 : 2) } });
        const counts: number[] = [];

        for (const slide of paged.slides.slice(4)) {
            counts.push(summaryOf(slide).changes.length);
        }

        // One change on the first summary slide, then two a slide, the last holding what is left.
        const expected = [1];

        for (let left = changes.length - 1; left > 0; left -= 2) {
            expected.push(Math.min(2, left));
        }

        expect(counts).toEqual(expected);
        expect(() => blacklineModel(BEFORE, AFTER, { summary: "text", summaryTemplate: { render: () => "" } })).toThrow('blacklineModel: summaryTemplate pages the summary component; it needs summary: "component"');
        expect(() => blacklineModel(BEFORE, AFTER, { summary: "component", summaryTemplate: { render: () => "", rows: () => -1 } })).toThrow("blacklineModel: the summary template's rows must be a positive integer");
    });

    test('summary: "text" breaks a long change line at spaces, and a word longer than a line at the line\'s width', () => {
        const word = "Lorem".repeat(50);
        const after = deck([[text(`Lorem ipsum ${word} dolor sit amet`, 0.5, "Title")]]);
        const before = deck([[text("Lorem ipsum", 0.5, "Title")]]);
        const change = diffDecks(before, after)[0];
        const object = blacklineModel(before, after, { summary: "text", labels: { before: "Draft" } }).slides[1]?.objects[0];
        const lineChars = Math.floor(
            (inchesToPixels(after.pageSize.width) - 2 * inchesToPixels(inches(BLACKLINE_DEFAULTS.listMarginIn)) - 2 * pointsToPixels(pt(BLACKLINE_DEFAULTS.textInsetPt))) / (BLACKLINE_DEFAULTS.wrapCharEm * pointsToPixels(pt(BLACKLINE_DEFAULTS.listPt))),
        );

        if (object?.kind !== "text" || change === undefined) {
            throw new Error("the text summary is a text box, and the decks differ");
        }

        const lines: string[] = [];

        for (const paragraph of object.text.paragraphs) {
            for (const run of paragraph.runs) {
                if (run.link !== undefined) {
                    lines.push(run.text);
                    expect(run.link).toEqual({ href: "#slide-1", slide: 1 });
                }
            }
        }

        expect(word.length).toBeGreaterThan(lineChars);
        expect(lines.length).toBeGreaterThan(2);
        expect(lines.join("").replaceAll(" ", "")).toBe(changeLine(change).replaceAll(" ", ""));
        for (const line of lines) {
            expect(line.length).toBeLessThanOrEqual(lineChars);
        }
    });

    test("is drawn by the default template or a custom one, and its HTML is deterministic", async () => {
        const components = sideBySideComponents();
        const first = await modelToHtml(summarized, { components });
        const second = await modelToHtml(blacklineModel(parseModel(JSON.parse(JSON.stringify(BEFORE))), parseModel(JSON.parse(JSON.stringify(AFTER))), { style: "inline", summary: "component" }), { components });
        const template = { render: (props: ComponentProps) => `<p>${String(props.total)} Lorem changes</p>` };

        expect(second.html).toBe(first.html);
        expect(first.html).toContain('data-component-type="pdflapas/diff-summary"');
        expect(first.html).toContain('href="#slide-4"');
        expect((await modelToHtml(summarized, { components: sideBySideComponents(template) })).html).toContain(`<p>${changes.length} Lorem changes</p>`);
        expect(parseModel(JSON.parse(JSON.stringify(summarized)))).toEqual(summarized);
        await expect(modelToHtml(summarized)).rejects.toThrow("requires its component registry");
    });
});

describe("data-pdf-comment", () => {
    test("holds an object's comments, one per line, and parseModel rejects an empty or multi-line one", async () => {
        const model = deck([[box(1, "4472C4")]]);
        const shape = model.slides[0]?.objects[0];

        if (shape === undefined) {
            throw new Error("the deck has a shape");
        }

        const commented = { ...model, slides: [{ ...model.slides[0], objects: [{ ...shape, style: { ...shape.style, comments: ["first & <one>", 'second "two"'] } }] }] } as NormalizedPresentation;
        const { html } = await modelToHtml(commented);

        expect(html).toContain('data-pdf-comment="first &amp; <one>\nsecond &quot;two&quot;"');
        expect((await modelToHtml(model)).html).not.toContain("data-pdf-comment");

        for (const comments of [[""], ["a\nb"]]) {
            const bad = JSON.parse(JSON.stringify(commented)) as { slides: { objects: { style: { comments: string[] } }[] }[] };
            const style = bad.slides[0]?.objects[0]?.style;

            if (style !== undefined) {
                style.comments = comments;
            }

            expect(() => parseModel(bad)).toThrow("holds a line break or is empty");
        }
    });
});

describe.skipIf(!hasQpdf)("PDF comments", () => {
    test("Chromium's PDF has one sticky note per line over its object's box, and the same decks give the same bytes", async () => {
        const directory = await mkdtemp(join(tmpdir(), "pdflapas-comments-"));

        try {
            const document = await modelToHtml(blacklineModel(BEFORE, AFTER, { style: "inline" }));
            const renderer = new PuppeteerPdfRenderer();
            const pdf = await renderer.render(document);
            const found = await notes(pdf, directory);
            const lines = diffDecks(BEFORE, AFTER).map(change => changeLine(change));

            expect(found.length).toBe(lines.length);
            expect(found.map(note => note.contents).toSorted()).toEqual(lines.toSorted());
            // The box: x 5in, y 3in, 2 x 1in on a 10 x 5.625in page, in pt from the bottom left.
            const boxNote = found.find(note => note.contents.includes('"Box" moved'));

            expectRect(boxNote?.rect, [360, 117, 504, 189]);
            expect(await renderer.render(document)).toEqual(pdf);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }, 60_000);

    test("a page's link annotations keep their place in its /Annots, and no comments leave the PDF as it is", async () => {
        const directory = await mkdtemp(join(tmpdir(), "pdflapas-comments-"));

        try {
            const pres = new PuppeteerGen();

            pres.addSlide().addShape("rect", { x: 1, y: 1, w: 2, h: 1, fill: { color: "4472C4" }, hyperlink: { url: "https://example.com/" }, objectName: "Linked" });
            const model = pres.getModel();
            const shape = model.slides[0]?.objects[0];

            if (shape === undefined) {
                throw new Error("the deck has a shape");
            }

            const commented = { ...model, slides: [{ ...model.slides[0], objects: [{ ...shape, style: { ...shape.style, comments: ["Lorem ipsum ¶ “dolor”"] } }] }] } as NormalizedPresentation;
            const pdf = await new PuppeteerPdfRenderer().render(await modelToHtml(commented));
            const annots = spawnSync("sh", ["-c", 'cat > "$0" && qpdf --qdf --object-streams=disable "$0" - | grep -ac "/Subtype /Link"', join(directory, "linked.pdf")], { input: pdf });

            const found = await notes(pdf, directory);

            expect(found.map(note => note.contents)).toEqual(["Lorem ipsum ¶ “dolor”"]);
            expectRect(found[0]?.rect, [72, 261, 216, 333]);
            expect(annots.stdout.toString().trim()).toBe("1");
            expect(withPdfComments(pdf, [])).toEqual({ kind: "pdf", pdf });
            expect(withPdfComments(pdf, [{ page: 1, text: "x", left: 0, top: 0, right: 1, bottom: 1 }])).toEqual({ kind: "failed", message: expect.stringContaining("it has 1 pages, fewer than the document's slides with comments") });
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }, 60_000);

    test("the PDFKit renderer writes them too", async () => {
        const directory = await mkdtemp(join(tmpdir(), "pdflapas-comments-"));

        try {
            const renderer = await createPdfkitRenderer({ fonts: await loadSystemFonts() });
            const pdf = await renderer.render(await modelToHtml(blacklineModel(BEFORE, AFTER, { style: "inline" })));
            const found = await notes(pdf, directory);

            expect(found.map(note => note.contents).toSorted()).toEqual(
                diffDecks(BEFORE, AFTER)
                    .map(change => changeLine(change))
                    .toSorted(),
            );
            expect(found.find(note => note.contents.includes('"Box" moved'))?.rect).toEqual([360, 117, 504, 189]);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }, 60_000);
});

describe("the WASM renderer", () => {
    test("reports PDF comments it does not write, an error unless onUnsupported is warn", async () => {
        const document = await modelToHtml(blacklineModel(BEFORE, AFTER, { style: "inline" }));
        const fonts = await loadSystemFonts();
        const warned = await createWasmRenderer({ fonts, onUnsupported: "warn" });

        await expect((await createWasmRenderer({ fonts })).render(document)).rejects.toThrow("PDF comments (data-pdf-comment) not written");
        expect((await warned.render(document)).byteLength).toBeGreaterThan(0);
        expect(warned.warnings()).toContain("PDF comments (data-pdf-comment) not written");
    }, 60_000);
});

describe("npm run blackline --inline", () => {
    test("writes the inline blackline HTML, with the summary on request, and --inline with --side-by-side is a usage error", async () => {
        const directory = await mkdtemp(join(tmpdir(), "blackline-"));
        const script = resolve(import.meta.dirname, "../packages/diff/src/cli/blackline.ts");

        try {
            const before = join(directory, "before.json");
            const after = join(directory, "after.json");
            const out = join(directory, "blackline.html");

            await writeFile(before, JSON.stringify(BEFORE));
            await writeFile(after, JSON.stringify(AFTER));
            expect(spawnSync(process.execPath, ["--import", SOURCE_HOOKS, script, before, after, "--out", out, "--inline"]).status).toBe(0);
            expect(await readFile(out, "utf8")).toBe((await modelToHtml(blacklineModel(BEFORE, AFTER, { style: "inline" }))).html);
            expect(spawnSync(process.execPath, ["--import", SOURCE_HOOKS, script, before, after, "--out", out, "--inline", "--summary"]).status).toBe(0);
            expect(await readFile(out, "utf8")).toBe((await modelToHtml(blacklineModel(BEFORE, AFTER, { style: "inline", summary: "component" }), { components: sideBySideComponents() })).html);
            // The summary takes the change list's place, and the side-by-side view always has it.
            expect(spawnSync(process.execPath, ["--import", SOURCE_HOOKS, script, before, after, "--out", out, "--summary", "--no-change-list"]).status).toBe(2);
            expect(spawnSync(process.execPath, ["--import", SOURCE_HOOKS, script, before, after, "--out", out, "--summary", "--side-by-side"]).status).toBe(2);
            // The inline style is the marked deck's, not the side-by-side view's.
            expect(spawnSync(process.execPath, ["--import", SOURCE_HOOKS, script, before, after, "--out", out, "--inline", "--side-by-side"]).status).toBe(2);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }, 30_000);
});
