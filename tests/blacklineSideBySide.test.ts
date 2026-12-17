import { describe, expect, test } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
    BLACKLINE_DEFAULTS,
    blacklineSideBySide,
    CHANGE_KINDS,
    changeLine,
    diffDecks,
    SIDE_BY_SIDE_DEFAULTS,
    SIDE_BY_SIDE_SUMMARY_COMPONENT,
    sideBySideComponents,
    sideBySideSummaryTemplate,
    type SideBySideSummaryProps,
    type SummaryTemplate,
} from "../packages/diff/src/index";
import { summaryRows } from "../packages/diff/src/summary";
import { inches, inchesToPixels, pointsToPixels, pt } from "../packages/model/src/units";
import type { ComponentProps, NormalizedPresentation, NormalizedSlide, NormalizedSlideObject, NormalizedTextRun } from "../packages/model/src/types";
import { modelToHtml, parseModel } from "../packages/pptxgenjs/src/html";
import type { PuppeteerSlide } from "../packages/pptxgenjs/src/html";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { closeBrowser, PuppeteerPdfRenderer } from "../packages/puppeteer/src/index";
import { spawnSync } from "node:child_process";
import { SOURCE_HOOKS } from "../scripts/sourcePaths";

type SlideBuilder = (slide: PuppeteerSlide) => void;

const text =
    (words: string, y = 0.5, name?: string): SlideBuilder =>
    slide => {
        slide.addText(words, { x: 0.5, y, w: 9, h: 0.8, fontFace: "Arial", fontSize: 24, ...(name === undefined ? {} : { objectName: name }) });
    };

const box =
    (x: number, color: string): SlideBuilder =>
    slide => {
        slide.addShape("rect", { x, y: 3, w: 2, h: 1, fill: { color }, objectName: "Box" });
    };

const table =
    (cell: string): SlideBuilder =>
    slide => {
        slide.addTable([[{ text: "Lorem" }, { text: cell }]], { x: 0.5, y: 4.5, w: 4, fontFace: "Arial", fontSize: 14, objectName: "Figures" });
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

/** Before: a title, a note, a box and a table; a slide removed in the second version; one kept. */
const BEFORE = deck([[text("Lorem ipsum dolor sit"), text("Sed do eiusmod", 1.8, "Note"), box(1, "4472C4"), table("amet")], [text("Ut enim ad minim")], [text("Duis aute irure")]]);

/** After: the title edited, the note removed, the box moved and recoloured, a cell edited, a text box added; a slide added at the end. */
const AFTER = deck([[text("Lorem magna dolor sit"), box(5, "70AD47"), table("magna"), text("Tempor incididunt", 5.5, "Added")], [text("Duis aute irure")], [text("Excepteur sint occaecat")]]);

const WIDTH = inchesToPixels(BEFORE.pageSize.width);
const HEIGHT = inchesToPixels(BEFORE.pageSize.height);

function runsOf(object: NormalizedSlideObject | undefined): NormalizedTextRun[] {
    const runs: NormalizedTextRun[] = [];

    if (object?.kind === "text") {
        for (const paragraph of object.text.paragraphs) {
            runs.push(...paragraph.runs);
        }
    } else if (object?.kind === "table") {
        for (const row of object.table.rows) {
            for (const cell of row.cells) {
                for (const paragraph of cell.text.paragraphs) {
                    runs.push(...paragraph.runs);
                }
            }
        }
    }

    return runs;
}

function named(slide: NormalizedSlide | undefined, name: string): NormalizedSlideObject[] {
    const found: NormalizedSlideObject[] = [];

    for (const object of slide?.objects ?? []) {
        if (object.style.objectName.startsWith(name)) {
            found.push(object);
        }
    }

    return found;
}

/** Each run of the slide's text and tables as `text` plus `~` when struck and `_` when underlined. */
function marked(slide: NormalizedSlide | undefined): string[] {
    const pieces: string[] = [];

    for (const object of slide?.objects ?? []) {
        for (const run of runsOf(object)) {
            pieces.push(`${run.text}${run.decoration.strike ? "~" : ""}${run.decoration.underline ? "_" : ""}`);
        }
    }

    return pieces;
}

/** The props of a summary slide's component. */
function summaryOf(slide: NormalizedSlide | undefined): SideBySideSummaryProps {
    const object = slide?.objects[0];

    if (object?.kind !== "component") {
        throw new Error(`expected a summary component, got ${object?.kind}`);
    }

    // blacklineSideBySide writes SideBySideSummaryProps as the component's props.
    return object.component.props as unknown as SideBySideSummaryProps;
}

function label(slide: NormalizedSlide | undefined, side: "Before" | "After"): { text: string; color: string } {
    const run = runsOf(named(slide, `Side by side ${side} label`)[0])[0];

    return { text: run?.text ?? "", color: run?.color ?? "" };
}

describe("blacklineSideBySide", () => {
    const view = blacklineSideBySide(BEFORE, AFTER);
    const { inserted, deleted, changed } = BLACKLINE_DEFAULTS.colors;

    test("pairs the slides as diffDecks does, a removed slide after its predecessor and an added one at its place, each with an empty side", () => {
        const labels: string[] = [];

        for (const slide of view.slides.slice(0, 4)) {
            labels.push(`${label(slide, "Before").text} | ${label(slide, "After").text}`);
        }

        expect(labels).toEqual(["Before: slide 1 | After: slide 1", "Before: slide 2 (removed) | After: no slide", "Before: slide 3 | After: slide 2", "Before: no slide | After: slide 3 (added)"]);
        expect(label(view.slides[1], "Before").color).toBe(deleted);
        expect(label(view.slides[3], "After").color).toBe(inserted);
        expect(named(view.slides[1], "Side by side After empty").length).toBe(1);
        expect(named(view.slides[3], "Side by side Before empty").length).toBe(1);
        expect(marked(view.slides[1])).toContain("Ut enim ad minim");
        expect(marked(view.slides[2])).toEqual(["Before: slide 3", "Duis aute irure", "After: slide 2", "Duis aute irure"]);
    });

    test("pairs a moved slide with its old self and the unchanged slides in order", () => {
        const slides = [[text("Lorem ipsum")], [text("Dolor sit amet")], [text("Consectetur adipiscing")]];
        const moved = blacklineSideBySide(deck(slides), deck([slides[2] ?? [], slides[0] ?? [], slides[1] ?? []]));
        const labels: string[] = [];

        for (const slide of moved.slides.slice(0, 3)) {
            labels.push(`${label(slide, "Before").text} | ${label(slide, "After").text}`);
        }

        expect(labels).toEqual(["Before: slide 3 | After: slide 1 (moved)", "Before: slide 1 | After: slide 2", "Before: slide 2 | After: slide 3"]);
        expect(label(moved.slides[0], "Before").color).toBe(changed);
    });

    test("marks deleted text and removed objects on the left, inserted text and added objects on the right, changes on both", () => {
        const slide = view.slides[0];

        expect(marked(slide)).toEqual(["Before: slide 1", "Lorem ", "ipsum~", " dolor sit", "Sed do eiusmod", "Lorem", "amet~", "After: slide 1", "Lorem ", "magna_", " dolor sit", "Lorem", "magna_", "Tempor incididunt"]);
        const outlines: string[] = [];

        for (const object of named(slide, "Side by side") ?? []) {
            if (object.style.objectName.includes("outline")) {
                outlines.push(`${object.style.objectName} ${object.kind === "shape" ? object.style.line?.color : ""} ${object.style.geometry.x}`);
            }
        }

        // The removed note, the box moved from 1 in to 5 in (outlined at each place), the added text; a cell edit marks only its text.
        expect(outlines).toEqual([`Side by side Before outline 1 ${deleted} 48`, `Side by side Before outline 2 ${changed} 96`, `Side by side After outline 1 ${changed} ${WIDTH + 480}`, `Side by side After outline 3 ${inserted} ${WIDTH + 48}`]);
        // Each side is its own deck's slide, translated: the box at its old place on the left and its new place on the right.
        const boxes = named(slide, "Box");

        expect(boxes.map(object => Number(object.style.geometry.x))).toEqual([96, WIDTH + 480]);
        const band = inchesToPixels(view.pageSize.height) - HEIGHT;

        expect(boxes.map(object => Number(object.style.geometry.y))).toEqual([inchesToPixels(inches(3)) + band, inchesToPixels(inches(3)) + band]);
    });

    test("the summary slide is one component whose props count each kind and list diffDecks' changes, each with its pair's page", () => {
        const props = summaryOf(view.slides[4]);
        const changes = diffDecks(BEFORE, AFTER);

        expect(view.slides.length).toBe(5);
        expect(view.slides[4]?.objects.length).toBe(1);
        expect(view.slides[4]?.objects[0]?.kind).toBe("component");
        expect(props.title).toBe(SIDE_BY_SIDE_DEFAULTS.summaryTitle);
        expect(props.page).toEqual({ index: 1, count: 1 });
        expect(props.labels).toEqual({ before: "Before", after: "After" });
        expect(props.total).toBe(changes.length);
        expect(props.counts).toContainEqual({ kind: "slideAdded", label: "Slides added", count: 1, color: inserted });
        expect(props.counts).toContainEqual({ kind: "objectMoved", label: "Objects moved", count: 1, color: changed });
        const expected: SideBySideSummaryProps["changes"] = [];

        for (const change of changes) {
            const page = change.kind === "slideRemoved" ? 2 : change.kind === "slideAdded" ? 4 : 1;
            const before = change.kind === "slideRemoved" ? 2 : change.kind === "slideAdded" ? null : 1;
            const after = change.kind === "slideRemoved" ? null : change.kind === "slideAdded" ? 3 : 1;
            const kind = CHANGE_KINDS[change.kind];

            expected.push({ kind: change.kind, label: kind.chip, color: BLACKLINE_DEFAULTS.colors[kind.tone], before, after, text: changeLine(change), page, href: `#slide-${page}` });
        }

        expect(props.changes).toEqual(expected);
    });

    test("the default template draws a header, count tiles and a change table linked to each pair's page, escaping every string", () => {
        const props = { ...summaryOf(view.slides[4]), title: "<b>Q&A</b>" };
        const first = props.changes[0];

        if (first === undefined) {
            throw new Error("the summary lists changes");
        }

        const html = sideBySideSummaryTemplate.render({ ...props, changes: [{ ...first, text: `text "<script>alert(1)</script>"` }] }, { idPrefix: "s5-o0", width: 1920, height: 570 });

        expect(html.startsWith('<div id="s5-o0-summary"')).toBe(true);
        expect(html).toContain("&lt;b&gt;Q&amp;A&lt;/b&gt;");
        expect(html).toContain("text &quot;&lt;script&gt;alert(1)&lt;/script&gt;&quot;");
        expect(html).not.toContain("<script>");
        expect(html).toContain(`<a href="${first.href}"`);
        expect(html).toContain(`background:${first.color}`);
        expect(html).toContain("Slides added");
        expect(html).toContain("font-family:Arial");
        expect(sideBySideSummaryTemplate.render({ ...props }, { idPrefix: "s5-o0", width: 1920, height: 570 })).toBe(sideBySideSummaryTemplate.render({ ...props }, { idPrefix: "s5-o0", width: 1920, height: 570 }));
    });

    test("the components lookup checks a model's props before the template gets them", () => {
        const props = summaryOf(view.slides[4]);
        const first = props.changes[0];
        const component = sideBySideComponents().get(SIDE_BY_SIDE_SUMMARY_COMPONENT.type, SIDE_BY_SIDE_SUMMARY_COMPONENT.version);
        const context = { idPrefix: "p", width: 1, height: 1 };

        if (first === undefined) {
            throw new Error("the summary lists changes");
        }

        expect(component.render(props, context)).toBe(sideBySideSummaryTemplate.render(props, context));
        expect(() => component.render({ ...props, changes: [{ ...first, color: "red;background:url(x)" }] }, context)).toThrow("#RRGGBB color");
        expect(() => component.render({ ...props, changes: [{ ...first, href: "javascript:alert(1)" }] }, context)).toThrow("#slide-N");
        expect(() => component.render({ ...props, changes: [{ ...first, kind: "lorem" }] }, context)).toThrow("change kind");
        expect(() => component.render({ ...props, changes: [{ ...first, page: "1" }] }, context)).toThrow("page numbers or null");
        expect(() => component.render({ ...props, layout: "grid" }, context)).toThrow("pdflapas/diff-summary@1: layout must be");
    });

    test("a deck's own change has no page or link, and a long summary pages its changes, the counts on the first page only", () => {
        const many: (readonly SlideBuilder[])[] = [];

        for (let index = 0; index < 40; index++) {
            many.push([text(`Lorem ipsum ${index}`)]);
        }

        const before = deck(many);
        const after: NormalizedPresentation = { ...deck(many.map(slide => [...slide, box(1, "4472C4")])), metadata: { title: "Lorem" } };
        const long = blacklineSideBySide(before, after);
        const pages = long.slides.slice(40).map(summaryOf);
        const listed: SideBySideSummaryProps["changes"] = [];

        for (const page of pages) {
            listed.push(...page.changes);
        }

        expect(pages.length).toBeGreaterThan(1);
        expect(pages.map(page => page.page)).toEqual(pages.map((_, index) => ({ index: index + 1, count: pages.length })));
        expect(pages[1]?.counts).toEqual([]);
        expect(listed.length).toBe(diffDecks(before, after).length);
        expect(listed[0]).toMatchObject({ kind: "styleChanged", before: null, after: null, page: null, href: null });
        expect(listed.at(-1)).toMatchObject({ before: 40, after: 40, page: 40, href: "#slide-40" });
    });

    test('summary: "text" draws the summary as text boxes, for renderers without HTML components, each line linked to its page', () => {
        const textual = blacklineSideBySide(BEFORE, AFTER, { summary: "text" });
        const runs = runsOf(textual.slides[4]?.objects[0]);
        const changes = diffDecks(BEFORE, AFTER);

        expect(runs[0]?.text).toBe(SIDE_BY_SIDE_DEFAULTS.summaryTitle);
        expect(runs[0]?.fontSize).toBe(pointsToPixels(pt(SIDE_BY_SIDE_DEFAULTS.summaryTitlePt)));
        expect(runs.map(run => run.text)).toContain("Slides added: 1");
        expect(runs.map(run => run.text)).toContain(`${changes.length} changes`);
        expect(runs.at(-1)).toMatchObject({ text: changeLine(changes.at(-1) ?? { kind: "slideAdded", slide: 0 }), link: { href: "#slide-4", slide: 4 } });
        expect(runsOf(blacklineSideBySide(BEFORE, BEFORE, { summary: "text" }).slides[3]?.objects[0]).map(run => run.text)).toEqual(["Summary", "The decks are identical."]);
    });

    test("lays the pair out side by side on a page twice as wide, or stacked on one twice as tall", () => {
        const stacked = blacklineSideBySide(BEFORE, AFTER, { layout: "stacked" });
        const band = inchesToPixels(view.pageSize.height) - HEIGHT;

        expect(inchesToPixels(view.pageSize.width)).toBeCloseTo(2 * WIDTH, 6);
        expect(inchesToPixels(stacked.pageSize.width)).toBeCloseTo(WIDTH, 6);
        expect(inchesToPixels(stacked.pageSize.height)).toBeCloseTo(2 * (HEIGHT + band), 6);
        const slides = named(stacked.slides[0], "Side by side After slide");

        expect(Number(slides[0]?.style.geometry.x)).toBe(0);
        expect(Number(slides[0]?.style.geometry.y)).toBeCloseTo(2 * band + HEIGHT, 6);
        expect(named(stacked.slides[0], "Box").map(object => Number(object.style.geometry.x))).toEqual([96, 480]);
    });

    test("labels and colours can be set; an invalid option is an error that names it", () => {
        const custom = blacklineSideBySide(BEFORE, AFTER, { labels: { before: "Q1", after: "Q2" }, colors: { inserted: "#00AA00" } });

        expect(label(custom.slides[0], "Before").text).toBe("Q1: slide 1");
        expect(label(custom.slides[3], "After")).toEqual({ text: "Q2: slide 3 (added)", color: "#00AA00" });
        expect(() => blacklineSideBySide(BEFORE, AFTER, { colors: { deleted: "red" } })).toThrow("colors.deleted must be a #RRGGBB colour");
        // @ts-expect-error: an invalid layout from untrusted input.
        expect(() => blacklineSideBySide(BEFORE, AFTER, { layout: "grid" })).toThrow('layout must be "sideBySide" or "stacked", got "grid"');
        // @ts-expect-error: an invalid label from untrusted input.
        expect(() => blacklineSideBySide(BEFORE, AFTER, { labels: { after: 2 } })).toThrow("labels.after must be a string");
    });

    test("identical decks give pairs without marks and a summary that says so", async () => {
        const same = blacklineSideBySide(BEFORE, BEFORE);

        expect(same.slides.length).toBe(4);
        expect(summaryOf(same.slides[3])).toMatchObject({ total: 0, counts: [], changes: [] });
        expect((await modelToHtml(same, { components: sideBySideComponents() })).html).toContain("The decks are identical.");
        for (const slide of same.slides.slice(0, 3)) {
            expect(named(slide, "Side by side").filter(object => object.style.objectName.includes("outline"))).toEqual([]);
        }
    });

    test("a custom template replaces the default one; the summary needs a template to render", async () => {
        // Typed: the template reads SideBySideSummaryProps with no cast, and a field the props lack does not compile (#790).
        const typed: SummaryTemplate = { render: props => `<p>${props.total} Lorem changes, ${props.changes.length} here</p>` };
        // @ts-expect-error: the props have no such field.
        const misspelt: SummaryTemplate = { render: props => `<p>${props.totals}</p>` };
        // A template written against the component contract's ComponentProps still fits.
        const untyped: SummaryTemplate = { render: (props: ComponentProps) => `<p>${String(props.total)} Lorem changes</p>` };
        const html = (await modelToHtml(view, { components: sideBySideComponents(typed) })).html;
        const count = diffDecks(BEFORE, AFTER).length;

        expect(html).toContain(`<p>${count} Lorem changes, ${count} here</p>`);
        expect((await modelToHtml(view, { components: sideBySideComponents(untyped) })).html).toContain(`<p>${count} Lorem changes</p>`);
        expect(typeof misspelt.render).toBe("function");
        expect(html).toContain('data-component-type="pdflapas/diff-summary"');
        await expect(modelToHtml(view)).rejects.toThrow("requires its component registry");
        // @ts-expect-error: a template without render.
        expect(() => sideBySideComponents({})).toThrow("render(props, context)");
        // @ts-expect-error: rows that is not a function.
        expect(() => sideBySideComponents({ render: () => "", rows: 3 })).toThrow("rows must be a function");
        expect(() => sideBySideComponents().get("acme/metric", 1)).toThrow("Unknown component: acme/metric@1");
    });

    test("a custom template says how many changes fit on each summary slide", () => {
        const many: (readonly SlideBuilder[])[] = [];

        for (let index = 0; index < 12; index++) {
            many.push([text(`Lorem ipsum ${index}`)]);
        }

        const before = deck(many);
        const after = deck(many.map(slide => [...slide, box(1, "4472C4")]));
        const seen: { width: number; height: number; first: boolean }[] = [];
        const template: SummaryTemplate = {
            render: props => `<p>${props.page.index}</p>`,
            rows: page => {
                seen.push({ ...page });

                return page.first ? 2 : 4;
            },
        };
        const pages = blacklineSideBySide(before, after, { summaryTemplate: template }).slides.slice(12).map(summaryOf);
        const size = { width: 2 * WIDTH, height: inchesToPixels(blacklineSideBySide(before, after).pageSize.height) };

        // 12 changes: 2 on the first summary slide, then 4, 4 and 2.
        expect(pages.map(page => page.changes.length)).toEqual([2, 4, 4, 2]);
        expect(seen).toEqual([
            { ...size, first: true },
            { ...size, first: false },
        ]);
        // The default template's paging without one, and a template without rows gets it too.
        const byDefault = blacklineSideBySide(before, after).slides.slice(12).map(summaryOf);

        expect(sideBySideSummaryTemplate.rows?.({ ...size, first: true })).toBe(summaryRows(size.height, true));
        expect(byDefault[0]?.changes.length).toBe(Math.min(12, summaryRows(size.height, true)));
        expect(
            blacklineSideBySide(before, after, { summaryTemplate: { render: () => "" } })
                .slides.slice(12)
                .map(summaryOf),
        ).toEqual(byDefault);
        expect(() => blacklineSideBySide(before, after, { summaryTemplate: { ...template, rows: () => 0 } })).toThrow("blacklineSideBySide: the summary template's rows must be a positive integer, got 0");
        expect(() => blacklineSideBySide(before, after, { summaryTemplate: { ...template, rows: () => 1.5 } })).toThrow("positive integer");
        expect(() => blacklineSideBySide(before, after, { summary: "text", summaryTemplate: template })).toThrow('summaryTemplate pages the summary component; it needs summary: "component"');
        // @ts-expect-error: a template without render.
        expect(() => blacklineSideBySide(before, after, { summaryTemplate: {} })).toThrow("blacklineSideBySide: summaryTemplate: the template must have a render(props, context) function");
    });

    test('summary: "text" breaks a long change line into lines that fit the page, each linked to its page', () => {
        const long = "Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua";
        const before = deck([[text("Lorem")], [text(long)]]);
        const after = deck([[text("Lorem")], [text(`${long} ${long.toUpperCase()} ${long.toLowerCase()}`)]]);
        const change = diffDecks(before, after)[0];
        const runs = runsOf(blacklineSideBySide(before, after, { summary: "text" }).slides.at(-1)?.objects[0]);
        const lineChars = Math.floor(
            (2 * WIDTH - 2 * inchesToPixels(inches(BLACKLINE_DEFAULTS.listMarginIn)) - 2 * pointsToPixels(pt(BLACKLINE_DEFAULTS.textInsetPt))) / (BLACKLINE_DEFAULTS.wrapCharEm * pointsToPixels(pt(SIDE_BY_SIDE_DEFAULTS.summaryLinePt))),
        );
        const lines = runs.filter(run => run.link !== undefined);

        if (change === undefined) {
            throw new Error("the decks differ");
        }

        expect(changeLine(change).length).toBeGreaterThan(lineChars);
        expect(lines.length).toBeGreaterThan(1);
        expect(lines.map(run => run.text).join(" ")).toBe(changeLine(change));
        for (const run of lines) {
            expect(run.text.length).toBeLessThanOrEqual(lineChars);
            expect(run.link).toEqual({ href: "#slide-2", slide: 2 });
        }
    });

    test("is deterministic, leaves its inputs as they were, and gives valid profile HTML and a PDF with its links", async () => {
        const before = JSON.stringify(BEFORE);
        const after = JSON.stringify(AFTER);
        const components = sideBySideComponents();
        const first = await modelToHtml(view, { components });
        const second = await modelToHtml(blacklineSideBySide(parseModel(JSON.parse(before)), parseModel(JSON.parse(after))), { components });

        expect(JSON.stringify(BEFORE)).toBe(before);
        expect(JSON.stringify(AFTER)).toBe(after);
        expect(second.html).toBe(first.html);
        expect(parseModel(JSON.parse(JSON.stringify(view)))).toEqual(view);
        expect(first.html).toContain('href="#slide-4"');
        expect(first.html).toContain("Before: slide 2 (removed)");

        try {
            const pdf = Buffer.from(await new PuppeteerPdfRenderer().render(first)).toString("latin1");
            const changes = diffDecks(BEFORE, AFTER).length;

            expect(pdf.startsWith("%PDF")).toBe(true);
            expect(pdf).toContain("/Dest /slide-4");
            // Two links a row: its slides and its description.
            expect(pdf.split("/Subtype /Link").length - 1).toBe(2 * changes);
        } finally {
            await closeBrowser();
        }
    }, 60_000);
});

describe("blacklineSideBySide moves", () => {
    const { changed } = BLACKLINE_DEFAULTS.colors;
    const rect =
        (name: string, x: number, y: number, color: string): SlideBuilder =>
        slide => {
            slide.addShape("rect", { x, y, w: 3, h: 2, fill: { color }, objectName: name });
        };
    const outlines = (slide: NormalizedSlide | undefined): string[] => {
        const found: string[] = [];

        for (const object of named(slide, "Side by side")) {
            if (object.style.objectName.includes("outline") && object.kind === "shape") {
                found.push(`${object.style.objectName} ${object.style.line?.color} ${object.style.line?.style}`);
            }
        }

        return found;
    };

    test("a removed row is struck on the left, an added one underlined on the right, both counted in the summary (#801)", () => {
        const grid =
            (rows: readonly (readonly string[])[]): SlideBuilder =>
            slide => {
                slide.addTable(
                    rows.map(row => row.map(cell => ({ text: cell }))),
                    { x: 0.5, y: 1.3, w: 9, fontFace: "Arial", fontSize: 14, objectName: "Figures" },
                );
            };
        const view = blacklineSideBySide(
            deck([
                [
                    grid([
                        ["Item", "Value"],
                        ["Alpha", "10"],
                        ["Bravo", "20"],
                    ]),
                ],
            ]),
            deck([
                [
                    grid([
                        ["Item", "Value"],
                        ["Bravo", "25"],
                        ["Echo", "50"],
                    ]),
                ],
            ]),
        );

        expect(marked(view.slides[0])).toEqual(["Before: slide 1", "Item", "Value", "Alpha~", "10~", "Bravo", "20~", "After: slide 1", "Item", "Value", "Bravo", "25_", "Echo_", "50_"]);
        expect(summaryOf(view.slides[1]).counts.map(count => `${count.label} ${count.count}`)).toEqual(["Table cell changes 1", "Table rows added 1", "Table rows removed 1"]);
    });

    test("a removed column of a table with a merged cell is struck on the left by its grid column, an edited cell marked where it starts (#815)", () => {
        const mergedTable =
            (rows: readonly (readonly { text: string; rowspan?: number }[])[]): SlideBuilder =>
            slide => {
                slide.addTable(
                    rows.map(row => row.map(cell => ({ text: cell.text, options: cell.rowspan === undefined ? {} : { rowspan: cell.rowspan } }))),
                    { x: 0.5, y: 1.3, w: 9, fontFace: "Arial", fontSize: 14, objectName: "Figures" },
                );
            };
        const view = blacklineSideBySide(
            deck([
                [
                    mergedTable([
                        [{ text: "Name" }, { text: "Item" }, { text: "Value" }],
                        [{ text: "Alpha", rowspan: 2 }, { text: "Bravo" }, { text: "1" }],
                        [{ text: "Charlie" }, { text: "2" }],
                    ]),
                ],
            ]),
            deck([[mergedTable([[{ text: "Name" }, { text: "Item" }], [{ text: "Alpha", rowspan: 2 }, { text: "Bravo" }], [{ text: "Delta" }]])]]),
        );

        expect(marked(view.slides[0])).toEqual(["Before: slide 1", "Name", "Item", "Value~", "Alpha", "Bravo", "1~", "Charlie~", "2~", "After: slide 1", "Name", "Item", "Alpha", "Bravo", "Delta_"]);
    });

    test("an added slide that copies one says which in its label and summary row (#810)", () => {
        const view = blacklineSideBySide(deck([[text("Lorem ipsum")], [text("Dolor sit")]]), deck([[text("Lorem ipsum")], [text("Dolor sit")], [text("Lorem ipsum")]]));

        expect(label(view.slides[2], "After").text).toBe("After: slide 3 (added, copy of slide 1)");
        expect(summaryOf(view.slides[3]).changes).toMatchObject([{ kind: "slideAdded", after: 3, text: "slide 3: added (a copy of slide 1 of the first deck)" }]);
    });

    test("an added slide copied and edited shows its edits on its own side, its original still paired with its partner (#817)", () => {
        const view = blacklineSideBySide(deck([[text("Lorem ipsum dolor sit", 0.5, "Body")]]), deck([[text("Lorem ipsum dolor sit", 0.5, "Body")], [text("Lorem ipsum dolor amet", 0.5, "Body")]]));
        const runs: string[] = [];

        for (const object of named(view.slides[1], "Body")) {
            for (const run of object.kind === "text" ? (object.text.paragraphs[0]?.runs ?? []) : []) {
                runs.push(`${run.text.trim()}|${run.decoration.strike ? "s" : ""}${run.decoration.underline ? "u" : ""}`);
            }
        }

        expect(label(view.slides[0], "Before").text).toBe("Before: slide 1");
        expect(label(view.slides[1], "Before").text).toBe("Before: no slide");
        expect(label(view.slides[1], "After").text).toBe("After: slide 2 (added, copy of slide 1)");
        expect(runs).toEqual(["Lorem ipsum dolor|", "sit|s", "amet|u"]);
    });

    test("an inserted paragraph break shows its mark, underlined, on the right only (#808)", () => {
        const view = blacklineSideBySide(
            deck([[text("Alpha bravo charlie delta", 0.5, "Body")]]),
            deck([
                [
                    (slide): void => {
                        slide.addText(
                            [
                                { text: "Alpha bravo", options: { breakLine: true, fontFace: "Arial" } },
                                { text: "charlie delta", options: { fontFace: "Arial" } },
                            ],
                            { x: 0.5, y: 0.5, w: 9, h: 2, objectName: "Body" },
                        );
                    },
                ],
            ]),
        );
        const marks: string[] = [];

        for (const object of named(view.slides[0], "Body")) {
            for (const paragraph of object.kind === "text" ? object.text.paragraphs : []) {
                for (const run of paragraph.runs) {
                    if (run.text === "¶") {
                        marks.push(`${object.style.geometry.x < WIDTH ? "left" : "right"} ${run.decoration.underline ? "underlined" : ""}`);
                    }
                }
            }
        }

        expect(marks).toEqual(["right underlined"]);
    });

    test("moved text is double struck on the left, double underlined on the right, with a summary row (#804)", () => {
        const view = blacklineSideBySide(deck([[text("Alpha bravo charlie delta. Echo foxtrot golf hotel.", 0.5, "Body")]]), deck([[text("Echo foxtrot golf hotel. Alpha bravo charlie delta.", 0.5, "Body")]]));
        const moved: string[] = [];

        for (const object of named(view.slides[0], "Body")) {
            for (const run of object.kind === "text" ? (object.text.paragraphs[0]?.runs ?? []) : []) {
                if (run.color === BLACKLINE_DEFAULTS.colors.moved) {
                    moved.push(`${run.text.trim()}|${run.decoration.doubleStrike ? "ss" : ""}${run.decoration.underline ? run.decoration.underlineStyle : ""}`);
                }
            }
        }

        expect(moved).toEqual(["Alpha bravo charlie delta.|ss", "Alpha bravo charlie delta.|double"]);
        expect(summaryOf(view.slides[1]).changes).toMatchObject([{ kind: "textMoved", label: "Text moved", color: BLACKLINE_DEFAULTS.colors.moved }]);
    });

    test("text moved out of a table cell is double struck in the cell on the left, double underlined in the box on the right (#816)", () => {
        const note =
            (words: string): SlideBuilder =>
            slide => {
                slide.addTable([[{ text: "Item" }, { text: words }]], { x: 0.5, y: 3, w: 9, fontFace: "Arial", fontSize: 14, objectName: "Figures" });
            };
        const view = blacklineSideBySide(deck([[text("Alpha bravo.", 0.5, "Body"), note("Oscar Kilo lima mike november.")]]), deck([[text("Alpha bravo. Kilo lima mike november.", 0.5, "Body"), note("Oscar")]]));
        const moved: string[] = [];

        for (const object of view.slides[0]?.objects ?? []) {
            const paragraphs = object.kind === "text" ? object.text.paragraphs : object.kind === "table" ? (object.table.rows[0]?.cells[1]?.text.paragraphs ?? []) : [];

            for (const paragraph of paragraphs) {
                for (const run of paragraph.runs) {
                    if (run.color === BLACKLINE_DEFAULTS.colors.moved) {
                        moved.push(`${object.style.objectName} ${run.text.trim()}|${run.decoration.doubleStrike ? "ss" : ""}${run.decoration.underline ? run.decoration.underlineStyle : ""}`);
                    }
                }
            }
        }

        expect(moved).toEqual(["Figures Kilo lima mike november.|ss", "Body Kilo lima mike november.|double"]);
        expect(summaryOf(view.slides[1]).changes[0]).toMatchObject({ kind: "textMoved", text: 'slide 1: text "Body" text moved from table "Figures" cell (row 1, column 2): "Kilo lima mike november."' });
    });

    test("an object moved to another slide is outlined on each side's own page; the slides still pair; one summary row (#805)", () => {
        const callout = text("Callout excepteur sint occaecat", 4, "Callout");
        const view = blacklineSideBySide(deck([[text("Lorem ipsum"), callout], [text("Dolor sit")]]), deck([[text("Lorem ipsum")], [text("Dolor sit"), callout]]));

        expect([label(view.slides[0], "Before").text, label(view.slides[0], "After").text, label(view.slides[1], "Before").text, label(view.slides[1], "After").text]).toEqual(["Before: slide 1", "After: slide 1", "Before: slide 2", "After: slide 2"]);
        expect(outlines(view.slides[0])).toEqual([`Side by side Before outline 1 ${changed} solid`]);
        expect(outlines(view.slides[1])).toEqual([`Side by side After outline 1 ${changed} solid`]);
        expect(summaryOf(view.slides[2]).changes).toMatchObject([{ kind: "objectMovedToSlide", before: 1, after: 2, page: 2, text: 'slide 2: text "Callout" moved from slide 1' }]);
    });

    test("a reordered object is outlined on both sides and counted in the summary (#802)", () => {
        const back = rect("Back", 2, 2, "4472C4");
        const front = rect("Front", 3, 2.5, "ED7D31");
        const view = blacklineSideBySide(deck([[back, front]]), deck([[front, back]]));

        expect(outlines(view.slides[0])).toEqual([`Side by side Before outline 0 ${changed} solid`, `Side by side After outline 1 ${changed} solid`]);
        expect(summaryOf(view.slides[1]).counts).toEqual([{ kind: "objectReordered", label: "Objects reordered", count: 1, color: changed }]);
        expect(marked(blacklineSideBySide(deck([[back, front]]), deck([[front, back]]), { summary: "text" }).slides[1])).toContain("Objects reordered: 1");
    });
});

describe("npm run blackline --side-by-side", () => {
    test("writes the side-by-side HTML, stacked on request, and exits 2 on a usage error", async () => {
        const directory = await mkdtemp(join(tmpdir(), "blackline-side-by-side-"));
        const script = resolve(import.meta.dirname, "../packages/diff/src/cli/blackline.ts");

        try {
            const before = join(directory, "before.json");
            const after = join(directory, "after.json");
            const out = join(directory, "view.html");
            const run = (...args: string[]) => spawnSync(process.execPath, ["--import", SOURCE_HOOKS, script, ...args]).status;

            await writeFile(before, JSON.stringify(BEFORE));
            await writeFile(after, JSON.stringify(AFTER));
            expect(run(before, after, "--out", out, "--side-by-side")).toBe(0);
            expect(await readFile(out, "utf8")).toBe((await modelToHtml(blacklineSideBySide(BEFORE, AFTER), { components: sideBySideComponents() })).html);
            expect(run(before, after, "--out", out, "--side-by-side", "--stacked")).toBe(0);
            expect(await readFile(out, "utf8")).toBe((await modelToHtml(blacklineSideBySide(BEFORE, AFTER, { layout: "stacked" }), { components: sideBySideComponents() })).html);
            expect(run(before, after, "--out", out, "--stacked")).toBe(2);
            expect(run(before, after, "--out", out, "--side-by-side", "--no-change-list")).toBe(2);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }, 30_000);
});

describe("each move, merged-table edit and copy listed once: change list, summary total and counts (#815, #816, #817)", () => {
    const box =
        (words: string, name: string, y = 0.3): SlideBuilder =>
        slide => {
            slide.addText(words, { x: 0.5, y, w: 9, h: 0.8, fontFace: "Arial", fontSize: 18, objectName: name });
        };
    const grid =
        (rows: readonly (readonly (readonly [string, number?])[])[]): SlideBuilder =>
        slide => {
            slide.addTable(
                rows.map(row => row.map(([words, rowspan]) => ({ text: words, ...(rowspan === undefined ? {} : { options: { rowspan } }) }))),
                { x: 0.5, y: 2.2, w: 9, fontFace: "Arial", fontSize: 16, objectName: "Figures" },
            );
        };
    const listed = (a: NormalizedPresentation, b: NormalizedPresentation): { lines: string[]; total: number; counts: string[]; rows: number } => {
        const summary = summaryOf(blacklineSideBySide(a, b).slides.at(-1));
        const counts: string[] = [];

        for (const count of summary.counts) {
            counts.push(`${count.kind} ${count.count}`);
        }

        return { lines: diffDecks(a, b).map(changeLine), total: summary.total, counts, rows: summary.changes.length };
    };

    test("a merged table with a row inserted and a column removed", () => {
        const before = deck([
            [
                grid([
                    [["Name"], ["Item"], ["Value"]],
                    [["Alpha", 2], ["Bravo"], ["1"]],
                    [["Charlie"], ["2"]],
                    [["Delta"], ["Echo"], ["3"]],
                ]),
            ],
        ]);
        const after = deck([[grid([[["Name"], ["Item"]], [["Foxtrot"], ["Golf"]], [["Alpha", 2], ["Bravo"]], [["Charlie"]], [["Delta"], ["Echo"]]])]]);

        // The columns left widen to keep the table's width: a real change of their widths, listed as such.
        expect(listed(before, after)).toEqual({
            lines: ['slide 1: table "Figures" row 2 added', 'slide 1: table "Figures" column 3 of the first table removed', 'slide 1: table "Figures": table.columns[0] 288 -> 432', 'slide 1: table "Figures": table.columns[1] 288 -> 432'],
            total: 4,
            counts: ["styleChanged 2", "rowAdded 1", "columnRemoved 1"],
            rows: 4,
        });
    });

    test("a sentence moved and edited in its box, and one moved from a box into a table cell", () => {
        const before = deck([
            [
                box("Alpha bravo charlie delta. Echo foxtrot golf hotel.", "Body"),
                box("India juliet. Kilo lima mike.", "Second", 1.2),
                grid([
                    [["Cell"], ["Note"]],
                    [["One"], ["November"]],
                ]),
            ],
        ]);
        const after = deck([
            [
                box("Echo foxtrot golf hotel. Alpha bravo charlie echo.", "Body"),
                box("India juliet.", "Second", 1.2),
                grid([
                    [["Cell"], ["Note"]],
                    [["One"], ["November Kilo lima mike."]],
                ]),
            ],
        ]);

        expect(listed(before, after)).toEqual({
            lines: ['slide 1: text "Body" text moved within it and edited: "Alpha bravo charlie delta." -> "Alpha bravo charlie echo."', 'slide 1: table "Figures" cell (row 2, column 2) text moved from text "Second": "Kilo lima mike."'],
            total: 2,
            counts: ["textMoved 2"],
            rows: 2,
        });
    });

    test("a slide copied and edited", () => {
        const first = [box("Lorem ipsum dolor", "Title"), box("Minim veniam quis nostrud exercitation ullamco", "Body", 1.5)];
        const second = [box("Sit amet consectetur", "Title"), box("Ullamco laboris nisi aliquip ex ea commodo", "Body", 1.5)];
        const before = deck([first, second]);
        const after = deck([first, second, [box("Sit amet consectetur", "Title"), box("Ullamco laboris nisi aliquip ex ea consequat", "Body", 1.5)]]);

        expect(listed(before, after)).toEqual({ lines: ["slide 3: added (a copy of slide 2 of the first deck)", 'slide 3 (copy of 2): text "Body" text -"commodo" +"consequat"'], total: 2, counts: ["slideAdded 1", "textChanged 1"], rows: 2 });
    });
});
