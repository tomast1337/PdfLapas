import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BLACKLINE_DEFAULTS, blacklineSideBySide, changeLine, diffDecks, SIDE_BY_SIDE_DEFAULTS } from "../packages/diff/src/index";
import { inches, inchesToPixels, pointsToPixels, pt } from "../packages/model/src/units";
import type { NormalizedPresentation, NormalizedSlide, NormalizedSlideObject, NormalizedTextRun } from "../packages/model/src/types";
import { modelToHtml, parseModel } from "../packages/pptxgenjs/src/html";
import type { PuppeteerSlide } from "../packages/pptxgenjs/src/html";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { closeBrowser, PuppeteerPdfRenderer } from "../packages/puppeteer/src/index";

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

    test("the summary counts each kind and lists diffDecks' changes as changeLine writes them, each linked to its pair's page", () => {
        const summary = view.slides[4];
        const runs = runsOf(summary?.objects[0]);
        const changes = diffDecks(BEFORE, AFTER);

        expect(view.slides.length).toBe(5);
        expect(runs[0]?.text).toBe(SIDE_BY_SIDE_DEFAULTS.summaryTitle);
        expect(runs.map(run => run.text)).toContain("Slides added: 1");
        expect(runs.map(run => run.text)).toContain("Objects moved: 1");
        expect(runs.map(run => run.text)).toContain(`${changes.length} changes`);
        const lines: string[] = [];

        for (const run of runs.slice(-changes.length)) {
            lines.push(`${run.link?.href ?? ""} ${run.text}`);
        }

        const expected: string[] = [];

        for (const change of changes) {
            const page = change.kind === "slideRemoved" ? 2 : change.kind === "slideAdded" ? 4 : 1;

            expected.push(`#slide-${page} ${changeLine(change)}`);
        }

        expect(lines).toEqual(expected);
        expect(runs.at(-1)?.link).toEqual({ href: "#slide-4", slide: 4 });
    });

    test("the summary's text is SIDE_BY_SIDE_DEFAULTS' size", () => {
        const runs = runsOf(view.slides[4]?.objects[0]);

        expect(runs[0]?.fontSize).toBe(pointsToPixels(pt(SIDE_BY_SIDE_DEFAULTS.summaryTitlePt)));
        expect(runs[1]?.fontSize).toBe(pointsToPixels(pt(SIDE_BY_SIDE_DEFAULTS.summaryLinePt)));
    });

    test("a deck's own change is listed without a link, and a long summary continues on more slides", () => {
        const many: (readonly SlideBuilder[])[] = [];

        for (let index = 0; index < 40; index++) {
            many.push([text(`Lorem ipsum ${index}`)]);
        }

        const before = deck(many);
        const after: NormalizedPresentation = { ...deck(many.map(slide => [...slide, box(1, "4472C4")])), metadata: { title: "Lorem" } };
        const long = blacklineSideBySide(before, after);
        const titles: string[] = [];

        for (const slide of long.slides.slice(40)) {
            titles.push(runsOf(slide.objects[0])[0]?.text ?? "");
        }

        expect(titles.length).toBeGreaterThan(1);
        expect(titles[0]).toBe(`Summary (1 of ${titles.length})`);
        const deckLine = runsOf(long.slides[40]?.objects[0]).find(run => run.text.startsWith("deck: metadata"));

        expect(deckLine?.link).toBeUndefined();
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

    test("identical decks give pairs without marks and a summary that says so", () => {
        const same = blacklineSideBySide(BEFORE, BEFORE);

        expect(same.slides.length).toBe(4);
        expect(runsOf(same.slides[3]?.objects[0]).map(run => run.text)).toEqual(["Summary", "The decks are identical."]);
        for (const slide of same.slides.slice(0, 3)) {
            expect(named(slide, "Side by side").filter(object => object.style.objectName.includes("outline"))).toEqual([]);
        }
    });

    test("is deterministic, leaves its inputs as they were, and gives valid profile HTML and a PDF", async () => {
        const before = JSON.stringify(BEFORE);
        const after = JSON.stringify(AFTER);
        const first = await modelToHtml(view);
        const second = await modelToHtml(blacklineSideBySide(parseModel(JSON.parse(before)), parseModel(JSON.parse(after))));

        expect(JSON.stringify(BEFORE)).toBe(before);
        expect(JSON.stringify(AFTER)).toBe(after);
        expect(second.html).toBe(first.html);
        expect(parseModel(JSON.parse(JSON.stringify(view)))).toEqual(view);
        expect(first.html).toContain('href="#slide-4"');
        expect(first.html).toContain("Before: slide 2 (removed)");

        try {
            const pdf = Buffer.from(await new PuppeteerPdfRenderer().render(first)).toString("latin1");

            expect(pdf.startsWith("%PDF")).toBe(true);
            expect(pdf).toContain("/Dest /slide-4");
        } finally {
            await closeBrowser();
        }
    }, 60_000);
});

describe("bun run blackline --side-by-side", () => {
    test("writes the side-by-side HTML, stacked on request, and exits 2 on a usage error", async () => {
        const directory = await mkdtemp(join(tmpdir(), "blackline-side-by-side-"));
        const script = resolve(import.meta.dir, "../scripts/blackline.ts");

        try {
            const before = join(directory, "before.json");
            const after = join(directory, "after.json");
            const out = join(directory, "view.html");
            const run = (...args: string[]) => Bun.spawnSync([process.execPath, script, ...args], { stdout: "pipe", stderr: "pipe" }).exitCode;

            await writeFile(before, JSON.stringify(BEFORE));
            await writeFile(after, JSON.stringify(AFTER));
            expect(run(before, after, "--out", out, "--side-by-side")).toBe(0);
            expect(await readFile(out, "utf8")).toBe((await modelToHtml(blacklineSideBySide(BEFORE, AFTER))).html);
            expect(run(before, after, "--out", out, "--side-by-side", "--stacked")).toBe(0);
            expect(await readFile(out, "utf8")).toBe((await modelToHtml(blacklineSideBySide(BEFORE, AFTER, { layout: "stacked" }))).html);
            expect(run(before, after, "--out", out, "--stacked")).toBe(2);
            expect(run(before, after, "--out", out, "--side-by-side", "--no-change-list")).toBe(2);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }, 30_000);
});
