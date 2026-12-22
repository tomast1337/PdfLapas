import { describe, expect, test } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { diffDecks, diffHtml, type DeckChange } from "../packages/diff/src/index";
import { tableGrid } from "../packages/diff/src/tableGrid";
import { MAX_ELEMENT_DEPTH, MAX_TABLE_SPANS, readHtmlTree, type HtmlElement } from "../packages/model/src/index";
import type { PuppeteerSlide } from "../packages/pptxgenjs/src/html";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { spawnSync } from "node:child_process";
import { SOURCE_HOOKS } from "../scripts/sourcePaths";

const RED = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const GRAY = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

type SlideBuilder = (slide: PuppeteerSlide) => void;

const text =
    (words: string, x = 0.5, w = 9): SlideBuilder =>
    slide => {
        slide.addText(words, { x, y: 0.5, w, h: 1, fontFace: "Arial", fontSize: 28 });
    };

/** A synthetic deck: one slide per builder, Arial text. */
function deck(slides: readonly SlideBuilder[], title?: string): PuppeteerGen {
    const pres = new PuppeteerGen();

    if (title !== undefined) {
        pres.title = title;
    }

    for (const build of slides) {
        build(pres.addSlide());
    }

    return pres;
}

/** A change list without the run formatting of text operations: model fields in one, HTML attributes in the other. */
function withoutFormats(changes: readonly DeckChange<unknown>[]): unknown {
    return JSON.parse(JSON.stringify(changes, (key, value: unknown) => (key === "format" ? undefined : value)));
}

/** diffDecks on the models and diffHtml on the HTML of two decks. */
async function bothDiffs(a: PuppeteerGen, b: PuppeteerGen): Promise<{ model: DeckChange[]; html: ReturnType<typeof diffHtml> }> {
    return { model: diffDecks(a.getModel(), b.getModel()), html: diffHtml(await a.toHtml(), await b.toHtml()) };
}

describe("diffHtml", () => {
    test("gives diffDecks' change list for every kind of change the HTML states as model values", async () => {
        const before = deck(
            [
                text("Lorem ipsum dolor"),
                text("Sit amet consectetur"),
                slide => {
                    slide.addText(
                        [
                            { text: "Adipiscing elit sed do", options: { breakLine: true } },
                            { text: "eiusmod tempor", options: {} },
                        ],
                        { x: 0.5, y: 0.5, w: 6, h: 1.5, fontFace: "Arial", fontSize: 20 },
                    );
                    slide.addImage({ data: RED, x: 7, y: 0.5, w: 1, h: 1 });
                    slide.addText("Incididunt", { x: 0.5, y: 3, w: 3, h: 0.5, fontFace: "Arial" });
                    slide.addTable(
                        [
                            [{ text: "Ut labore" }, { text: "et dolore" }],
                            [{ text: "magna" }, { text: "aliqua" }],
                        ],
                        { x: 0.5, y: 4, w: 6, fontFace: "Arial" },
                    );
                },
                text("Ut enim ad minim"),
                text("Quis nostrud exercitation"),
            ],
            "Lorem",
        );
        const after = deck(
            [
                text("Sit amet consectetur"),
                text("Lorem ipsum dolor"),
                slide => {
                    slide.addText(
                        [
                            { text: "Adipiscing elit sed do", options: {} },
                            { text: "magna eiusmod tempor", options: { softBreakBefore: true } },
                        ],
                        { x: 1, y: 0.5, w: 6, h: 2, fontFace: "Arial", fontSize: 20 },
                    );
                    slide.addImage({ data: GRAY, x: 7, y: 0.5, w: 1, h: 1 });
                    slide.addTable(
                        [
                            [{ text: "Ut labore" }, { text: "et dolore" }],
                            [{ text: "magna" }, { text: "aliqua enim" }],
                        ],
                        { x: 0.5, y: 4, w: 6, fontFace: "Arial" },
                    );
                    slide.addText("Veniam", { x: 4, y: 3, w: 3, h: 0.5, fontFace: "Arial" });
                },
                text("Quis nostrud exercitation"),
                text("Laboris nisi"),
            ],
            "Ipsum",
        );
        const { model, html } = await bothDiffs(before, after);
        const kinds = new Set<string>();

        for (const change of model) {
            kinds.add(change.kind);
        }

        expect([...kinds].sort()).toEqual(["imageChanged", "objectAdded", "objectMoved", "objectRemoved", "objectResized", "slideAdded", "slideMoved", "slideRemoved", "styleChanged", "tableCellChanged", "textChanged"]);
        expect(withoutFormats(html)).toEqual(withoutFormats(model));
    });

    test("pairs the rows of a table with a merged cell through its grid, from the HTML's rowspan, as diffDecks does (#815)", async () => {
        const table =
            (rows: readonly (readonly { text: string; options?: { rowspan: number } }[])[]): SlideBuilder =>
            slide => {
                slide.addTable(
                    rows.map(row => [...row]),
                    { x: 0.5, y: 1, w: 6, fontFace: "Arial", objectName: "Figures" },
                );
            };
        const header = [{ text: "Name" }, { text: "Item" }];
        const merge = [[{ text: "Alpha", options: { rowspan: 2 } }, { text: "Bravo" }], [{ text: "Charlie" }]];
        const { model, html } = await bothDiffs(deck([table([header, ...merge])]), deck([table([header, [{ text: "Delta" }, { text: "Echo" }], ...merge])]));

        expect(model).toMatchObject([{ kind: "rowAdded", index: 1 }]);
        expect(withoutFormats(html)).toEqual(withoutFormats(model));
    });

    test("caps a cell's spans as HTML does, so a huge colspan does not allocate a slot per column (#1109)", () => {
        const grid = tableGrid([{ cells: [{ html: { "[colspan]": "100000000" } }, { colspan: 5000 }] }, { cells: [] }]);

        expect(grid.columns).toBe(2 * MAX_TABLE_SPANS.colspan);
        expect(grid.starts).toEqual([[0, MAX_TABLE_SPANS.colspan], []]);
    });

    test("identical documents give no changes, and the same documents always the same list", async () => {
        const one = deck([text("Lorem ipsum"), text("Dolor sit amet")]);
        const other = deck([text("Lorem ipsum dolor"), text("Dolor sit")]);
        const first = diffHtml(await one.toHtml(), await other.toHtml());

        expect(diffHtml(await one.toHtml(), await deck([text("Lorem ipsum"), text("Dolor sit amet")]).toHtml())).toEqual([]);
        expect(first.length).toBeGreaterThan(0);
        expect(JSON.stringify(diffHtml((await one.toHtml()).html, (await other.toHtml()).html))).toBe(JSON.stringify(first));
    });

    test("page size, document properties, slide colors and object names are model values", async () => {
        const named =
            (objectName: string, background?: string): SlideBuilder =>
            slide => {
                slide.addText("Lorem ipsum", { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial" });
                slide.addText("Sit", { x: 1, y: 2, w: 2, h: 1, fontFace: "Arial", objectName });
                if (background !== undefined) {
                    slide.background = { color: background };
                }
            };
        const before = deck([named("Sit")], "Lorem");
        const after = deck([named("Amet", "EEEEEE")], "Lorem ipsum");

        after.layout = "LAYOUT_4x3";
        after.company = "Dolor";
        const { model, html } = await bothDiffs(before, after);
        const paths: string[] = [];

        for (const change of html) {
            if (change.kind === "styleChanged") {
                paths.push(change.path);
            }
        }

        expect(paths.sort()).toEqual(["background", "metadata.company", "metadata.title", "pageSize.height", "pageSize.name", "style.objectName"]);
        for (const change of html) {
            if (change.kind === "styleChanged") {
                expect(model).toContainEqual(change);
            }
        }

        // The shared stylesheet holds the page size again: changed as written.
        expect(html).toContainEqual(expect.objectContaining({ kind: "attributeChanged", path: "head > style#puppeteer-gen-styles[#text]" }));
    });

    test("other style changes are attribute changes with the HTML's values, where diffDecks names model fields", async () => {
        const build =
            (color: string, align: "left" | "right", cellFill: string): SlideBuilder =>
            slide => {
                slide.addShape("rect", { x: 1, y: 1, w: 2, h: 1, fill: { color } });
                slide.addText("Lorem ipsum", { x: 4, y: 1, w: 4, h: 1, fontFace: "Arial", align });
                slide.addTable([[{ text: "Dolor", options: { fill: { color: cellFill } } }]], { x: 1, y: 3, w: 3, fontFace: "Arial" });
            };
        const { model, html } = await bothDiffs(deck([build("00FF00", "left", "FFFFFF")]), deck([build("0000FF", "right", "FFFF00")]));
        const shape = { a: 0, b: 0, kind: "shape", name: "Shape 0" } as const;
        const textBox = { a: 1, b: 1, kind: "text", name: "Text 0" } as const;
        const slide = { a: 0, b: 0 };

        expect(model).toContainEqual({ kind: "styleChanged", slide, object: shape, path: "style.fill.color", before: "#00FF00", after: "#0000FF" });
        expect(html).toEqual([
            { kind: "attributeChanged", slide, object: shape, path: "svg.shape-svg > rect.shape-geometry[fill]", before: "#00FF00", after: "#0000FF" },
            { kind: "attributeChanged", slide, object: textBox, path: "text.paragraphs[0] [style.text-align]", before: "left", after: "right" },
            {
                kind: "tableCellChanged",
                slide,
                object: { a: 2, b: 2, kind: "table" as const, name: "Table 0" },
                row: 0,
                column: 0,
                was: { row: 0, column: 0 },
                changes: [{ kind: "attributeChanged", path: "[style.background-color]", before: "#FFFFFF", after: "#FFFF00" }],
            },
        ]);
    });

    test("a word whose formatting changed is deleted and inserted, its formatting the run's attributes", async () => {
        const build =
            (bold: boolean): SlideBuilder =>
            slide => {
                slide.addText(
                    [
                        { text: "Lorem ", options: {} },
                        { text: "ipsum", options: { bold } },
                    ],
                    { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial" },
                );
            };
        const { model, html } = await bothDiffs(deck([build(false)]), deck([build(true)]));
        const change = html[0];

        expect(withoutFormats(html)).toEqual(withoutFormats(model));
        if (change?.kind !== "textChanged") {
            throw new Error(`expected a text change, got ${JSON.stringify(change)}`);
        }

        const deleted = change.ops.find(op => op.op === "delete");
        const inserted = change.ops.find(op => op.op === "insert");

        expect(deleted?.kind === "text" ? deleted.format.html["[style.font-weight]"] : undefined).toBe("normal");
        expect(inserted?.kind === "text" ? inserted.format.html["[style.font-weight]"] : undefined).toBe("bold");
    });

    test("attributes and elements the diff does not read are compared as written, never dropped", async () => {
        const { html } = await deck([text("Lorem ipsum")]).toHtml();
        const marked = (review: string, note: string): string => html.replace('data-object-name="Text 0"', `data-object-name="Text 0" data-review="${review}"`).replace("</body>", `<aside class="note">${note}</aside></body>`);
        const slide = { a: 0, b: 0 };
        const object = { a: 0, b: 0, kind: "text", name: "Text 0" } as const;

        expect(diffHtml(marked("pending", "Lorem"), marked("approved", "Ipsum"))).toEqual([
            { kind: "attributeChanged", path: "body > aside.note[#text]", before: "Lorem", after: "Ipsum" },
            { kind: "attributeChanged", slide, object, path: "[data-review]", before: "pending", after: "approved" },
        ]);
        expect(diffHtml(html, marked("pending", "Lorem"))).toEqual([
            { kind: "attributeChanged", path: "body > aside.note[#text]", after: "Lorem" },
            { kind: "attributeChanged", path: "body > aside.note[class]", after: "note" },
            { kind: "attributeChanged", slide, object, path: "[data-review]", after: "pending" },
        ]);
    });

    test("invalid documents throw an error naming the document and the problem", async () => {
        const { html } = await deck([text("Lorem ipsum")]).toHtml();
        const deep = `${"<div>".repeat(MAX_ELEMENT_DEPTH + 1)}${"</div>".repeat(MAX_ELEMENT_DEPTH + 1)}`;

        expect(() => diffHtml(html, "<p>Lorem</p>")).toThrow("diffHtml: document b: invalid PdfLapas HTML: not a PdfLapas profile document");
        expect(() => diffHtml(html.replace('content="2"', 'content="3"'), html)).toThrow("diffHtml: document a: invalid PdfLapas HTML: profile version '3'");
        expect(() => diffHtml(html, html.replace("</body>", `${deep}</body>`))).toThrow(`diffHtml: document b: invalid PdfLapas HTML: elements nest deeper than ${MAX_ELEMENT_DEPTH} levels`);
        expect(() => diffHtml(html, html.replace("</span>", "</div>"))).toThrow(/diffHtml: document b: invalid PdfLapas HTML: malformed HTML at offset \d+: <\/div> closes <span>/);
        expect(() => diffHtml(html, html.replace("slide-element slide-text", "slide-element"))).toThrow("diffHtml: document b: invalid PdfLapas HTML: slide 1: object 'Text 0': a .slide-element needs one of the classes slide-text,");
        expect(() => diffHtml(html, html.replace("left: 48px", "left: 0.5in"))).toThrow("diffHtml: document b: invalid PdfLapas HTML: slide 1: object 'Text 0': CSS property 'left' is '0.5in'; write it in px");
        expect(() => diffHtml(html, null as unknown as string)).toThrow("diffHtml: document b: invalid PdfLapas HTML: expected a non-empty HTML string, got object");
    });

    test("does not modify its inputs", async () => {
        const a = await deck([text("Lorem ipsum")]).toHtml();
        const b = await deck([text("Lorem dolor")]).toHtml();
        const snapshot = JSON.stringify([a, b]);

        diffHtml(Object.freeze(a), Object.freeze(b));
        expect(JSON.stringify([a, b])).toBe(snapshot);
    });
});

describe("npm run diff:decks on HTML", () => {
    const script = resolve(import.meta.dirname, "../packages/diff/src/cli/diffDecks.ts");

    test("diffs two profile documents as two models: same lines and exit codes", async () => {
        const directory = await mkdtemp(join(tmpdir(), "diff-html-"));

        try {
            const files: Record<string, string> = {};
            const before = deck([text("Lorem ipsum")]);
            const after = deck([text("Lorem ipsum dolor"), text("Sit amet")]);

            for (const [name, content] of [
                ["before.html", (await before.toHtml()).html],
                ["after.html", (await after.toHtml()).html],
                ["before.json", JSON.stringify(before.getModel())],
                ["after.json", JSON.stringify(after.getModel())],
                ["invalid.html", "<p>Lorem</p>"],
            ] as const) {
                files[name] = join(directory, name);
                await writeFile(join(directory, name), content);
            }

            const run = (...names: string[]) => {
                const child = spawnSync(process.execPath, ["--import", SOURCE_HOOKS, script, ...names.map(name => files[name] ?? name)]);

                return { exitCode: child.status, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
            };
            const changed = run("before.html", "after.html");

            expect(run("before.html", "before.html")).toEqual({ exitCode: 0, stdout: "The decks are identical.\n", stderr: "" });
            expect(changed).toEqual({ exitCode: 1, stdout: 'slide 1: text "Text 0" text +" dolor"\nslide 2: added\n2 changes\n', stderr: "" });
            expect(changed.stdout).toBe(run("before.json", "after.json").stdout);
            expect(run("before.html", "after.html", "--ignore-whitespace")).toEqual(changed);
            expect(run("before.html", "invalid.html").exitCode).toBe(2);
            expect(run("before.html", "invalid.html").stderr).toContain("diffHtml: document b: invalid PdfLapas HTML");
            expect(run("before.html", "after.json").exitCode).toBe(2);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }, 30_000);
});

describe("readHtmlTree", () => {
    test("reads elements, attributes, decoded text, void and raw-text elements, skipping comments and the doctype", () => {
        const tree = readHtmlTree('<!DOCTYPE html><html><head><title>A &amp; B</title><style>p > b { }</style></head><body><!-- x --><p class="a" title="&quot;q&quot;">x&nbsp;<br>y<svg><rect/></svg></p></body></html>');

        expect(tree.kind).toBe("tree");
        const html = tree.kind === "tree" ? tree.children[0] : undefined;
        const [head, body] = html?.kind === "element" ? html.children : [];
        const paragraph = body?.kind === "element" ? body.children[0] : undefined;

        expect(head?.kind === "element" ? head.children : []).toEqual([
            { kind: "element", name: "title", attributes: new Map(), children: [{ kind: "text", text: "A & B" }] },
            { kind: "element", name: "style", attributes: new Map(), children: [{ kind: "text", text: "p > b { }" }] },
        ]);
        expect(paragraph).toEqual({
            kind: "element",
            name: "p",
            attributes: new Map([
                ["class", "a"],
                ["title", '"q"'],
            ]),
            children: [
                { kind: "text", text: "x " },
                { kind: "element", name: "br", attributes: new Map(), children: [] },
                { kind: "text", text: "y" },
                { kind: "element", name: "svg", attributes: new Map(), children: [{ kind: "element", name: "rect", attributes: new Map(), children: [] }] },
            ],
        } satisfies HtmlElement);
    });

    test("refuses markup a browser would repair, and nesting deeper than MAX_ELEMENT_DEPTH", () => {
        expect(readHtmlTree("<div><span></div>")).toEqual({ kind: "invalid", problem: "malformed HTML at offset 11: </div> closes <span>" });
        expect(readHtmlTree("<div>")).toEqual({ kind: "invalid", problem: "malformed HTML at offset 5: <div> is not closed" });
        expect(readHtmlTree("</p>")).toEqual({ kind: "invalid", problem: "malformed HTML at offset 0: </p> closes nothing" });
        expect(readHtmlTree("<div/>")).toEqual({ kind: "invalid", problem: "malformed HTML at offset 0: <div/>: only void and SVG elements may close themselves" });
        expect(readHtmlTree(`${"<i>".repeat(MAX_ELEMENT_DEPTH)}${"</i>".repeat(MAX_ELEMENT_DEPTH)}`).kind).toBe("tree");
        expect(readHtmlTree(`${"<i>".repeat(MAX_ELEMENT_DEPTH + 1)}${"</i>".repeat(MAX_ELEMENT_DEPTH + 1)}`)).toEqual({ kind: "invalid", problem: `elements nest deeper than ${MAX_ELEMENT_DEPTH} levels (toHtml() nests about a dozen)` });
    });
});
