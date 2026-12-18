import { describe, expect, test } from "vitest";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BLACKLINE_DEFAULTS, blacklineModel } from "../packages/diff/src/index";
import { outlinedTable } from "../packages/diff/src/tableGhosts";
import { inches, inchesToPixels, px } from "../packages/model/src/units";
import type { CssColor, NormalizedPresentation, NormalizedSlide, NormalizedSlideObject, NormalizedTextRun } from "../packages/model/src/types";
import { modelToHtml, parseModel } from "../packages/pptxgenjs/src/html";
import type { PuppeteerSlide } from "../packages/pptxgenjs/src/html";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { spawnSync } from "node:child_process";
import { SOURCE_HOOKS } from "../scripts/sourcePaths";

type SlideBuilder = (slide: PuppeteerSlide) => void;

const text =
    (words: string, y = 0.5, name?: string): SlideBuilder =>
    slide => {
        slide.addText(words, { x: 0.5, y, w: 9, h: 0.8, fontFace: "Arial", fontSize: 24, ...(name === undefined ? {} : { objectName: name }) });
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

const box =
    (x: number, color: string): SlideBuilder =>
    slide => {
        slide.addShape("rect", { x, y: 3, w: 2, h: 1, fill: { color }, objectName: "Box" });
    };

/** Before: an edited title, a box that moves and changes colour, a text box removed, a slide removed. */
const BEFORE = deck([[text("Lorem ipsum dolor sit"), text("Sed do eiusmod", 1.8, "Note"), box(1, "4472C4")], [text("Ut enim ad minim")], [text("Duis aute irure")]]);

/** After: the title edited, the note removed, the box moved and recoloured, a text box added; slide 2 removed, a slide added at the end. */
const AFTER = deck([[text("Lorem magna dolor sit"), box(5, "70AD47"), text("Tempor incididunt", 4.5, "Added")], [text("Duis aute irure")], [text("Excepteur sint occaecat")]]);

function runsOf(object: NormalizedSlideObject | undefined): NormalizedTextRun[] {
    if (object?.kind !== "text") {
        throw new Error(`expected a text object, got ${object?.kind}`);
    }

    const runs: NormalizedTextRun[] = [];

    for (const paragraph of object.text.paragraphs) {
        runs.push(...paragraph.runs);
    }

    return runs;
}

function named(slide: NormalizedSlide | undefined, prefix: string): NormalizedSlideObject[] {
    const found: NormalizedSlideObject[] = [];

    for (const object of slide?.objects ?? []) {
        if (object.style.objectName.startsWith(prefix)) {
            found.push(object);
        }
    }

    return found;
}

function textOf(slide: NormalizedSlide | undefined): string {
    const texts: string[] = [];

    for (const object of slide?.objects ?? []) {
        if (object.kind === "text") {
            for (const run of runsOf(object)) {
                texts.push(run.text);
            }
        }
    }

    return texts.join("\n");
}

describe("blacklineModel", () => {
    const blackline = blacklineModel(BEFORE, AFTER);
    const { inserted, deleted, changed } = BLACKLINE_DEFAULTS.colors;

    test("inserted words are underlined and deleted words put back struck through, in their colours", () => {
        const pieces: string[] = [];

        for (const run of runsOf(blackline.slides[0]?.objects[0])) {
            pieces.push(`${run.text}|${run.color}|${run.decoration.underline ? "u" : ""}${run.decoration.strike ? "s" : ""}|${run.decoration.underlineColor ?? ""}`);
        }

        expect(pieces).toEqual(["Lorem |#000000||", `ipsum|${deleted}|s|`, `magna|${inserted}|u|${inserted}`, " dolor sit|#000000||"]);
    });

    test("an added object is outlined, a removed one faded at its old place and outlined, a moved and restyled one outlined, dashed at its old frame (#807)", () => {
        const slide = blackline.slides[0];
        const outlines = named(slide, "Blackline");
        const colors: string[] = [];

        for (const outline of outlines) {
            if (outline.kind !== "shape" || outline.style.line === undefined) {
                throw new Error("an outline is a shape with a line");
            }

            expect(outline.style.fill?.visible).toBe(false);
            colors.push(`${outline.style.objectName} ${outline.style.line.color} ${outline.style.geometry.x} ${outline.style.line.dashArray ?? outline.style.line.style}`);
        }

        // The box (object 1) at its old frame (x 1in, dashed 4 and 3 outline widths of 2 px), moved to x 5in; the added
        // text (object 2), the removed note at its old frame.
        expect(colors).toEqual([`Blackline old frame 1 ${changed} 96 8 6`, `Blackline outline 1 ${changed} 480 solid`, `Blackline outline 2 ${inserted} 48 solid`, `Blackline removed outline 1 ${deleted} 48 solid`]);
        const note = named(slide, "Note")[0];

        expect(note?.style.transform.opacity).toBe(BLACKLINE_DEFAULTS.fadedOpacity);
        expect(note?.style.geometry.y).toBe(inchesToPixels(inches(1.8)));
        expect(textOf(slide)).toContain("Sed do eiusmod");
        // A slide with only object changes has no marker.
        expect(named(slide, "Blackline marker")).toEqual([]);
    });

    test("a removed slide is kept, faded and marked, and an added slide is marked", () => {
        expect(blackline.slides.length).toBe(5);
        const removed = blackline.slides[1];

        expect(textOf(removed)).toContain("Ut enim ad minim");
        expect(textOf(removed)).toContain("Slide removed (was 2)");
        for (const object of removed?.objects ?? []) {
            if (!object.style.objectName.startsWith("Blackline")) {
                expect(object.style.transform.opacity).toBe(BLACKLINE_DEFAULTS.fadedOpacity);
            }
        }

        const marker = named(blackline.slides[3], "Blackline marker")[0];

        expect(textOf(blackline.slides[3])).toContain("Slide added");
        expect(marker?.style.fill?.color as string | undefined).toBe(inserted);
        expect(textOf(blackline.slides[2])).toBe("Duis aute irure");
    });

    test("two swapped slides carry the moved marker, the slide between them none (#806)", () => {
        const slides = [[text("Lorem ipsum")], [text("Dolor sit")], [text("Amet consectetur")], [text("Adipiscing elit")]];
        const swapped = blacklineModel(deck(slides), deck([slides[0] ?? [], slides[3] ?? [], slides[2] ?? [], slides[1] ?? []]), { changeList: false });
        const markers: string[] = [];

        for (const slide of swapped.slides) {
            markers.push(textOf({ ...slide, objects: named(slide, "Blackline marker") }));
        }

        expect(markers).toEqual(["", "Slide moved (was 4)", "", "Slide moved (was 2)"]);
    });

    test("the change list slide lists what the marks do not spell out, by blackline slide number, and can be turned off", () => {
        const list = textOf(blackline.slides[4]);

        expect(list).toContain("Changes");
        expect(list).toContain('Slide 1: shape "Box" moved (96, 288) -> (480, 288) px');
        expect(list).toContain('Slide 1: shape "Box" style.fill.color "#4472C4" -> "#70AD47"');
        expect(list).toContain('Slide 1: text "Note" removed');
        expect(list).toContain("Slide 2: removed (slide 2 of the first deck)");
        expect(list).toContain("Slide 4: added");
        expect(list.indexOf("Slide 1:")).toBeLessThan(list.indexOf("Slide 2:"));
        expect(list).not.toContain("magna");
        expect(blacklineModel(BEFORE, AFTER, { changeList: false }).slides.length).toBe(4);
        expect(blacklineModel(BEFORE, BEFORE)).toEqual(BEFORE);
    });

    test("a long change list continues on more slides", () => {
        const many: SlideBuilder[] = [];
        const moved: SlideBuilder[] = [];

        for (let index = 0; index < 40; index++) {
            many.push(text(`Lorem ${index}`, 0.1 * index, `Item ${index}`));
            moved.push(text(`Lorem ${index}`, 0.1 * index + 0.05, `Item ${index}`));
        }

        const result = blacklineModel(deck([many]), deck([moved]));

        expect(result.slides.length).toBe(3);
        expect(textOf(result.slides[1])).toContain("Changes (1 of 2)");
        expect(textOf(result.slides[2])).toContain("Changes (2 of 2)");
    });

    test("colours can be overridden, and an invalid one is an error that names it", () => {
        const custom = blacklineModel(BEFORE, AFTER, { colors: { inserted: "#00AA00" } });
        const colors: string[] = [];

        for (const run of runsOf(custom.slides[0]?.objects[0])) {
            colors.push(run.color);
        }

        expect(colors).toEqual(["#000000", deleted, "#00AA00", "#000000"]);
        expect(() => blacklineModel(BEFORE, AFTER, { colors: { deleted: "red" } })).toThrow('colors.deleted must be a #RRGGBB colour such as "#0050C8", got "red"');
    });

    test("a changed table cell is marked in place", () => {
        const table =
            (word: string): SlideBuilder =>
            slide => {
                slide.addTable(
                    [
                        [{ text: "Lorem" }, { text: `Ipsum ${word}` }],
                        [{ text: "Dolor" }, { text: "Sit" }],
                    ],
                    { x: 0.5, y: 0.5, w: 6, fontFace: "Arial" },
                );
            };
        const result = blacklineModel(deck([[table("amet")]]), deck([[table("magna")]]), { changeList: false });
        const object = result.slides[0]?.objects[0];

        if (object?.kind !== "table") {
            throw new Error("expected the table");
        }

        const pieces: string[] = [];

        for (const run of object.table.rows[0]?.cells[1]?.text.paragraphs[0]?.runs ?? []) {
            pieces.push(`${run.text}${run.decoration.strike ? "~" : ""}${run.decoration.underline ? "_" : ""}`);
        }

        expect(pieces).toEqual(["Ipsum ", "amet~", "magna_"]);
    });

    test("is deterministic, leaves its inputs as they were, and gives valid profile HTML", async () => {
        const before = JSON.stringify(BEFORE);
        const after = JSON.stringify(AFTER);
        const first = await modelToHtml(blacklineModel(BEFORE, AFTER));
        const second = await modelToHtml(blacklineModel(parseModel(JSON.parse(before)), parseModel(JSON.parse(after))));

        expect(JSON.stringify(BEFORE)).toBe(before);
        expect(JSON.stringify(AFTER)).toBe(after);
        expect(second.html).toBe(first.html);
        expect(parseModel(JSON.parse(JSON.stringify(blackline)))).toEqual(blackline);
        expect(first.html).toContain("magna");
        expect(first.html).toContain("Slide removed (was 2)");
    });
});

describe("blacklineModel moves", () => {
    const { inserted, deleted, changed } = BLACKLINE_DEFAULTS.colors;
    const grid =
        (rows: readonly (readonly string[])[]): SlideBuilder =>
        slide => {
            slide.addTable(
                rows.map(row => row.map(cell => ({ text: cell }))),
                { x: 0.5, y: 1.3, w: 9, fontFace: "Arial", fontSize: 14, objectName: "Figures" },
            );
        };
    const FIVE = [
        ["Item", "Value"],
        ["Alpha", "10"],
        ["Bravo", "20"],
        ["Charlie", "30"],
        ["Delta", "40"],
    ];
    /** Each table row as its runs, `text|colour|u` when underlined and `s` when struck. */
    const tableRows = (object: NormalizedSlideObject | undefined): string[] => {
        const rows: string[] = [];

        if (object?.kind === "table") {
            for (const row of object.table.rows) {
                const pieces: string[] = [];

                for (const cell of row.cells) {
                    for (const paragraph of cell.text.paragraphs) {
                        for (const run of paragraph.runs) {
                            pieces.push(`${run.text}|${run.color}|${run.decoration.underline ? "u" : ""}${run.decoration.strike ? "s" : ""}`);
                        }
                    }
                }

                rows.push(pieces.join(" "));
            }
        }

        return rows;
    };

    test("an inserted row is underlined, a removed row put back struck, a moved row in the moved colour (#801, #804)", () => {
        const plain = (cells: readonly string[]): string => cells.map(cell => `${cell}|#000000|`).join(" ");
        const added = tableRows(blacklineModel(deck([[grid(FIVE)]]), deck([[grid([FIVE[0]!, FIVE[1]!, ["Echo", "15"], ...FIVE.slice(2)])]])).slides[0]?.objects[0]);
        const removed = tableRows(blacklineModel(deck([[grid(FIVE)]]), deck([[grid([FIVE[0]!, FIVE[1]!, FIVE[3]!, FIVE[4]!])]])).slides[0]?.objects[0]);
        const moved = blacklineModel(deck([[grid(FIVE)]]), deck([[grid([FIVE[0]!, FIVE[2]!, FIVE[3]!, FIVE[4]!, FIVE[1]!])]]));

        expect(added[2]).toBe(`Echo|${inserted}|u 15|${inserted}|u`);
        expect(added[3]).toBe(plain(FIVE[2]!));
        expect(removed.length).toBe(5);
        expect(removed[2]).toBe(`Bravo|${deleted}|s 20|${deleted}|s`);
        expect(removed[3]).toBe(plain(FIVE[3]!));
        expect(tableRows(moved.slides[0]?.objects[0])[4]).toBe(`Alpha|${BLACKLINE_DEFAULTS.colors.moved}| 10|${BLACKLINE_DEFAULTS.colors.moved}|`);
        expect(textOf(moved.slides[1])).toContain('Slide 1: table "Figures" row 5 (was 2) moved');
    });

    test("a removed column is put back struck where it was, the columns narrowed to keep the table's width; with a merged cell too (#815)", () => {
        const plainCell = (cell: string): string => `${cell}|#000000|`;
        const struck = (cell: string): string => `${cell}|${deleted}|s`;
        const before = deck([[grid(FIVE.map(row => [row[0]!, `${row[0]} note`, row[1]!]))]]);
        const marked = blacklineModel(before, deck([[grid(FIVE)]]));
        const table = marked.slides[0]?.objects[0];

        expect(tableRows(table)).toEqual(FIVE.map(row => [plainCell(row[0]!), struck(`${row[0]} note`), plainCell(row[1]!)].join(" ")));
        expect(table?.kind === "table" ? [table.table.columns.length, table.table.width, table.style.geometry.width] : []).toEqual([3, 864, 864]);
        expect(named(marked.slides[0], "Blackline outline")).toEqual([]);

        // The first column merges rows 2 and 3; the third column goes, and a row is inserted above the merge.
        const mergedTable =
            (rows: readonly (readonly { text: string; rowspan?: number }[])[]): SlideBuilder =>
            slide => {
                slide.addTable(
                    rows.map(row => row.map(cell => ({ text: cell.text, options: cell.rowspan === undefined ? {} : { rowspan: cell.rowspan } }))),
                    { x: 0.5, y: 1.3, w: 9, fontFace: "Arial", fontSize: 14, objectName: "Figures" },
                );
            };
        const mergedMarked = blacklineModel(
            deck([
                [
                    mergedTable([
                        [{ text: "Name" }, { text: "Item" }, { text: "Value" }],
                        [{ text: "Alpha", rowspan: 2 }, { text: "Bravo" }, { text: "1" }],
                        [{ text: "Charlie" }, { text: "2" }],
                    ]),
                ],
            ]),
            deck([[mergedTable([[{ text: "Name" }, { text: "Item" }], [{ text: "Foxtrot" }, { text: "Golf" }], [{ text: "Alpha", rowspan: 2 }, { text: "Bravo" }], [{ text: "Charlie" }]])]]),
        );

        expect(tableRows(mergedMarked.slides[0]?.objects[0])).toEqual([
            `${plainCell("Name")} ${plainCell("Item")} ${struck("Value")}`,
            `Foxtrot|${inserted}|u Golf|${inserted}|u |${inserted}|u`,
            `${plainCell("Alpha")} ${plainCell("Bravo")} ${struck("1")}`,
            `${plainCell("Charlie")} ${struck("2")}`,
        ]);
    });

    test("a removed row goes back after the row paired with the one before it, not at its old index (#815)", () => {
        const after = [FIVE[0]!, ["Echo", "50"], ["Foxtrot", "60"], FIVE[1]!, FIVE[2]!, FIVE[4]!];
        const rows = tableRows(blacklineModel(deck([[grid(FIVE)]]), deck([[grid(after)]])).slides[0]?.objects[0]);

        expect(rows.slice(4)).toEqual([`Bravo|#000000| 20|#000000|`, `Charlie|${deleted}|s 30|${deleted}|s`, `Delta|#000000| 40|#000000|`]);
    });

    test("a row removed inside a merge that shrank goes back struck, the merge spanning it again; a column inside a shrunk colspan too (#815)", () => {
        const spans =
            (rows: readonly (readonly (readonly [string, { rowspan?: number; colspan?: number }?])[])[]): SlideBuilder =>
            slide => {
                slide.addTable(
                    rows.map(row => row.map(([words, options]) => ({ text: words, options: options ?? {} }))),
                    { x: 0.5, y: 1.3, w: 9, fontFace: "Arial", fontSize: 14, objectName: "Figures" },
                );
            };
        const struck = (cell: string): string => `${cell}|${deleted}|s`;
        const merges = (object: NormalizedSlideObject | undefined): string[] => {
            const found: string[] = [];

            for (const row of object?.kind === "table" ? object.table.rows : []) {
                for (const cell of row.cells) {
                    if (cell.rowspan > 1 || cell.colspan > 1) {
                        found.push(`${cell.text.paragraphs[0]?.runs[0]?.text} ${cell.rowspan}x${cell.colspan}`);
                    }
                }
            }

            return found;
        };
        // "Group" spans three rows; the middle one goes and the merge shrinks to two.
        const rows = blacklineModel(
            deck([
                [
                    spans([
                        [["Segment"], ["Item"], ["Value"]],
                        [["Group", { rowspan: 3 }], ["Expenses"], ["(4,905)"]],
                        [["One-off"], ["(320)"]],
                        [["Profit"], ["2,175"]],
                    ]),
                ],
            ]),
            deck([
                [
                    spans([
                        [["Segment"], ["Item"], ["Value"]],
                        [["Group", { rowspan: 2 }], ["Expenses"], ["(4,905)"]],
                        [["Profit"], ["2,175"]],
                    ]),
                ],
            ]),
        ).slides[0]?.objects[0];

        expect(tableRows(rows)[2]).toBe(`${struck("One-off")} ${struck("(320)")}`);
        expect(merges(rows)).toEqual(["Group 3x1"]);
        expect(rows?.kind === "table" ? rows.table.rows[0]?.cells.map(cell => cell.borders[0].color) : []).not.toContain(deleted);

        // "FY2025" spans three columns; its last goes and the header shrinks to two.
        const columns = blacklineModel(
            deck([
                [
                    spans([
                        [["Item"], ["FY2025", { colspan: 3 }]],
                        [["Revenue"], ["1"], ["2"], ["3"]],
                    ]),
                ],
            ]),
            deck([
                [
                    spans([
                        [["Item"], ["FY2025", { colspan: 2 }]],
                        [["Revenue"], ["1"], ["2"]],
                    ]),
                ],
            ]),
        ).slides[0]?.objects[0];

        expect(tableRows(columns)[1]).toBe(`Revenue|#000000| 1|#000000| 2|#000000| ${struck("3")}`);
        expect(merges(columns)).toEqual(["FY2025 1x3"]);
    });

    test("a table whose removed lines cannot go back is outlined by its edge borders, which draw though its frame has no height (#815)", () => {
        const table = deck([[grid(FIVE.slice(0, 2))]]).slides[0]?.objects[0];
        // BLACKLINE_DEFAULTS.colors are checked #RRGGBB colours.
        const outlined = table?.kind === "table" ? outlinedTable(table.table, deleted as CssColor, px(2)) : undefined;
        const sides: string[] = [];

        for (const row of outlined?.rows ?? []) {
            for (const cell of row.cells) {
                sides.push(cell.borders.map(border => (border.visible && border.color === deleted ? "D" : "-")).join(""));
            }
        }

        expect(table?.style.geometry.height).toBeUndefined();
        expect(sides).toEqual(["D--D", "DD--", "--DD", "-DD-"]);
    });

    const rect =
        (name: string, x: number, y: number, color: string): SlideBuilder =>
        slide => {
            slide.addShape("rect", { x, y, w: 3, h: 2, fill: { color }, objectName: name });
        };

    test("an inserted paragraph break and line break show their mark, underlined, at the end of the line they end (#808)", () => {
        const body =
            (runs: { text: string; options?: { breakLine?: boolean; softBreakBefore?: boolean } }[]): SlideBuilder =>
            slide => {
                slide.addText(
                    runs.map(run => ({ text: run.text, options: { ...run.options, fontFace: "Arial" } })),
                    { x: 0.5, y: 0.5, w: 9, h: 2, objectName: "Body" },
                );
            };
        const marks = (after: SlideBuilder): string[] => {
            const marked = blacklineModel(deck([[body([{ text: "Alpha bravo charlie delta echo foxtrot" }])]]), deck([[after]]));
            const pieces: string[] = [];
            const object = named(marked.slides[0], "Body")[0];

            for (const [index, paragraph] of (object?.kind === "text" ? object.text.paragraphs : []).entries()) {
                for (const run of paragraph.runs) {
                    pieces.push(`${index}:${run.softBreakBefore ? "|" : ""}${run.text}${run.decoration.underline ? "_" : ""}${run.decoration.strike ? "-" : ""}`);
                }
            }

            return pieces;
        };

        expect(marks(body([{ text: "Alpha bravo charlie", options: { breakLine: true } }, { text: "delta echo foxtrot" }]))).toEqual(["0:Alpha bravo charlie", "0: -", "0:¶_", "1:delta echo foxtrot"]);
        expect(marks(body([{ text: "Alpha bravo charlie" }, { text: "delta echo foxtrot", options: { softBreakBefore: true } }]))).toEqual(["0:Alpha bravo charlie", "0: -", "0:↵_", "0:|delta echo foxtrot"]);
    });

    test("an added slide that copies one says which, on its marker and in the list (#810)", () => {
        const marked = blacklineModel(deck([[text("Lorem ipsum")], [text("Dolor sit")]]), deck([[text("Lorem ipsum")], [text("Dolor sit")], [text("Lorem ipsum")]]));

        expect(textOf(marked.slides[2])).toContain("Slide added (copy of 1)");
        expect(textOf(marked.slides[3])).toContain("Slide 3: added (a copy of slide 1 of the first deck)");
    });

    test("an added slide copied and edited is marked against the slide it copies (#817)", () => {
        const marked = blacklineModel(deck([[text("Lorem ipsum dolor sit", 0.5, "Body")]]), deck([[text("Lorem ipsum dolor sit", 0.5, "Body")], [text("Lorem ipsum dolor amet", 0.5, "Body")]]));
        const runs: string[] = [];

        for (const run of runsOf(named(marked.slides[1], "Body")[0])) {
            runs.push(`${run.text.trim()}|${run.decoration.strike ? "s" : ""}${run.decoration.underline ? "u" : ""}`);
        }

        expect(textOf({ ...marked.slides[1]!, objects: marked.slides[1]!.objects.filter(object => object.style.objectName !== "Body") })).toContain("Slide added (copy of 1)");
        expect(runs).toEqual(["Lorem ipsum dolor|", "sit|s", "amet|u"]);
        expect(runsOf(named(marked.slides[0], "Body")[0]).map(run => run.text)).toEqual(["Lorem ipsum dolor sit"]);
    });

    test("ignoreWhitespace draws the second version's spacing without marks (#809)", () => {
        const marked = blacklineModel(deck([[text("Alpha bravo charlie delta", 0.5, "Body")]]), deck([[text("Alpha  bravo charlie\tdelta", 0.5, "Body")]]), { ignoreWhitespace: true });
        const body = named(marked.slides[0], "Body")[0];
        const runs: string[] = [];

        for (const run of body?.kind === "text" ? (body.text.paragraphs[0]?.runs ?? []) : []) {
            runs.push(`${run.text}${run.decoration.underline || run.decoration.strike ? "*" : ""}`);
        }

        expect(runs.join("")).toBe("Alpha  bravo charlie\tdelta");
        expect(marked.slides).toHaveLength(1);
    });

    test("a resized object is outlined dashed at its old frame (#807)", () => {
        const marked = blacklineModel(
            deck([[rect("Box", 1, 1, "4472C4")]]),
            deck([
                [
                    (slide): void => {
                        slide.addShape("rect", { x: 1, y: 1, w: 5, h: 3, fill: { color: "4472C4" }, objectName: "Box" });
                    },
                ],
            ]),
        );
        const frames: string[] = [];

        for (const outline of named(marked.slides[0], "Blackline")) {
            const { width, height } = outline.style.geometry;

            frames.push(`${outline.style.objectName} ${width} x ${height} ${outline.kind === "shape" ? outline.style.line?.style : ""}`);
        }

        expect(frames).toEqual(["Blackline old frame 0 288 x 192 dashed", "Blackline outline 0 480 x 288 solid"]);
    });

    test("moved text is double struck at its old place and double underlined at its new one, in the moved colour, and listed (#804)", () => {
        const marked = blacklineModel(deck([[text("Alpha bravo charlie delta. Echo foxtrot golf hotel.", 0.5, "Body")]]), deck([[text("Echo foxtrot golf hotel. Alpha bravo charlie delta.", 0.5, "Body")]]));
        const body = named(marked.slides[0], "Body")[0];
        const pieces: string[] = [];

        for (const run of body?.kind === "text" ? (body.text.paragraphs[0]?.runs ?? []) : []) {
            if (run.color === BLACKLINE_DEFAULTS.colors.moved) {
                pieces.push(`${run.text.trim()}|${run.decoration.doubleStrike ? "ss" : ""}${run.decoration.underline ? run.decoration.underlineStyle : ""}`);
            }
        }

        expect(pieces).toEqual(["Alpha bravo charlie delta.|ss", "Alpha bravo charlie delta.|double"]);
        expect(textOf(marked.slides[1])).toContain('Slide 1: text "Body" text moved within it: "Alpha bravo charlie delta."');
    });

    test("text moved and edited is one move, its edit plainly struck or underlined inside it; text moved into a cell is marked in the cell (#816)", () => {
        const { moved, inserted } = BLACKLINE_DEFAULTS.colors;
        const look = (run: NormalizedTextRun): string =>
            `${run.text.trim()}|${run.color === moved ? "moved " : run.color === inserted ? "inserted " : run.color === deleted ? "deleted " : ""}${run.decoration.doubleStrike ? "ss" : run.decoration.strike ? "s" : ""}${run.decoration.underline ? run.decoration.underlineStyle : ""}`;
        const marked = blacklineModel(deck([[text("Alpha bravo charlie delta. Echo foxtrot golf hotel.", 0.5, "Body")]]), deck([[text("Echo foxtrot golf hotel. Alpha bravo charlie echo.", 0.5, "Body")]]));
        const pieces: string[] = [];

        for (const run of runsOf(named(marked.slides[0], "Body")[0])) {
            pieces.push(look(run));
        }

        expect(pieces).toEqual(["Alpha bravo charlie|moved ss", "delta.|deleted s", "Echo foxtrot golf hotel.|", "Alpha bravo charlie|moved double", "echo.|inserted solid"]);
        expect(textOf(marked.slides[1])).toContain('Slide 1: text "Body" text moved within it and edited: "Alpha bravo charlie delta." -> "Alpha bravo charlie echo."');

        const note =
            (words: string): SlideBuilder =>
            slide => {
                slide.addTable([[{ text: "Item" }, { text: words }]], { x: 0.5, y: 3, w: 9, fontFace: "Arial", fontSize: 14, objectName: "Figures" });
            };
        const intoCell = blacklineModel(deck([[text("Alpha bravo. Kilo lima mike november.", 0.5, "Body"), note("Oscar")]]), deck([[text("Alpha bravo.", 0.5, "Body"), note("Oscar Kilo lima mike november.")]]));
        const table = named(intoCell.slides[0], "Figures")[0];
        const cellPieces: string[] = [];

        for (const paragraph of table?.kind === "table" ? (table.table.rows[0]?.cells[1]?.text.paragraphs ?? []) : []) {
            for (const run of paragraph.runs) {
                cellPieces.push(look(run));
            }
        }

        expect(cellPieces).toEqual(["Oscar|", "Kilo lima mike november.|moved double"]);
        expect(runsOf(named(intoCell.slides[0], "Body")[0]).map(look)).toEqual(["Alpha bravo.|", "Kilo lima mike november.|moved ss"]);
        expect(textOf(intoCell.slides[1])).toContain('Slide 1: table "Figures" cell (row 1, column 2) text moved from text "Body": "Kilo lima mike november."');
    });

    test("an object moved to another slide is a faded, labelled ghost on its old slide and labelled on its new one (#805)", () => {
        const callout = text("Callout excepteur sint occaecat", 4, "Callout");
        const marked = blacklineModel(deck([[text("Lorem ipsum"), callout], [text("Dolor sit")]]), deck([[text("Lorem ipsum")], [text("Dolor sit"), callout]]));
        const ghost = named(marked.slides[0], "Callout")[0];

        expect(ghost?.style.transform.opacity).toBe(BLACKLINE_DEFAULTS.fadedOpacity);
        expect(textOf({ ...marked.slides[0]!, objects: named(marked.slides[0], "Blackline object label") })).toBe("Moved to slide 2");
        expect(named(marked.slides[0], "Blackline removed outline 1").map(outline => (outline.kind === "shape" ? String(outline.style.line?.color) : ""))).toEqual([changed]);
        expect(named(marked.slides[1], "Callout")[0]?.style.transform.opacity).toBe(1);
        expect(textOf({ ...marked.slides[1]!, objects: named(marked.slides[1], "Blackline object label") })).toBe("Moved from slide 1");
        // Above the object, hiding none of it.
        for (const slide of marked.slides.slice(0, 2)) {
            const label = named(slide, "Blackline object label")[0];
            const callout = named(slide, "Callout")[0];

            expect((label?.style.geometry.y ?? 0) + (label?.style.geometry.height ?? 0)).toBeLessThanOrEqual(callout?.style.geometry.y ?? 0);
        }

        expect(textOf(marked.slides[2])).toContain('Slide 2: text "Callout" moved from slide 1');
    });

    test("an object brought in front of one it overlaps is outlined and listed (#802)", () => {
        const back = rect("Back", 2, 2, "4472C4");
        const front = rect("Front", 3, 2.5, "ED7D31");
        const marked = blacklineModel(deck([[back, front]]), deck([[front, back]]));
        const outlines = named(marked.slides[0], "Blackline outline");

        expect(outlines.map(outline => (outline.kind === "shape" ? `${outline.style.objectName} ${outline.style.line?.color}` : ""))).toEqual([`Blackline outline 1 ${changed}`]);
        expect(textOf(marked.slides[1])).toContain('Slide 1: shape "Back" brought in front of shape "Front"');
    });
});

describe("npm run blackline", () => {
    test("writes the blackline HTML, and exits 2 on a usage error", async () => {
        const directory = await mkdtemp(join(tmpdir(), "blackline-"));
        const script = resolve(import.meta.dirname, "../packages/diff/src/cli/blackline.ts");

        try {
            const before = join(directory, "before.json");
            const after = join(directory, "after.json");
            const out = join(directory, "blackline.html");
            const run = (...args: string[]) => spawnSync(process.execPath, ["--import", SOURCE_HOOKS, script, ...args]).status;

            await writeFile(before, JSON.stringify(BEFORE));
            await writeFile(after, JSON.stringify(AFTER));
            expect(run(before, after, "--out", out)).toBe(0);
            expect(await readFile(out, "utf8")).toBe((await modelToHtml(blacklineModel(BEFORE, AFTER))).html);
            expect(run(before, after, "--out", out, "--no-change-list")).toBe(0);
            expect(await readFile(out, "utf8")).toBe((await modelToHtml(blacklineModel(BEFORE, AFTER, { changeList: false }))).html);
            expect(run(before, after)).toBe(2);
            expect(run(before, after, "--out", join(directory, "x.png"))).toBe(2);
            expect(run(before, join(directory, "missing.json"), "--out", out)).toBe(2);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }, 30_000);

    test("--ignore-whitespace leaves a spacing change unmarked and still marks a word change", async () => {
        const directory = await mkdtemp(join(tmpdir(), "blackline-"));
        const script = resolve(import.meta.dirname, "../packages/diff/src/cli/blackline.ts");

        try {
            const files = { before: join(directory, "before.json"), spaced: join(directory, "spaced.json"), edited: join(directory, "edited.json") };
            const decks = { before: deck([[text("Alpha bravo charlie")]]), spaced: deck([[text("Alpha  bravo\tcharlie")]]), edited: deck([[text("Alpha  bravo delta")]]) };
            const out = join(directory, "blackline.html");

            for (const name of ["before", "spaced", "edited"] as const) {
                await writeFile(files[name], JSON.stringify(decks[name]));
            }

            for (const name of ["spaced", "edited"] as const) {
                expect(spawnSync(process.execPath, ["--import", SOURCE_HOOKS, script, files.before, files[name], "--out", out, "--ignore-whitespace"]).status).toBe(0);
                expect(await readFile(out, "utf8")).toBe((await modelToHtml(blacklineModel(decks.before, decks[name], { ignoreWhitespace: true }))).html);
            }

            expect(blacklineModel(decks.before, decks.spaced, { ignoreWhitespace: true })).toEqual(decks.spaced);
            expect(blacklineModel(decks.before, decks.edited, { ignoreWhitespace: true })).not.toEqual(decks.edited);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }, 30_000);

    test("draws a deck of path images relative to the model file to a PDF, and names an image it cannot read", async () => {
        const directory = await mkdtemp(join(tmpdir(), "blackline-"));
        const script = resolve(import.meta.dirname, "../packages/diff/src/cli/blackline.ts");

        try {
            // The models and the image sit in a subdirectory; the bin runs from the parent, so a path relative to the
            // working directory would not find the image.
            const decks = join(directory, "decks");
            const image =
                (path: string): SlideBuilder =>
                slide => {
                    slide.addImage({ path, x: 1, y: 2, w: 2, h: 2 });
                };

            await mkdir(decks);
            await copyFile(resolve(import.meta.dirname, "visual/wasm/images/sample.png"), join(decks, "sample.png"));
            await writeFile(join(decks, "before.json"), JSON.stringify(deck([[text("Lorem ipsum"), image("sample.png")]])));
            await writeFile(join(decks, "after.json"), JSON.stringify(deck([[text("Lorem dolor"), image("sample.png")]])));
            await writeFile(join(decks, "broken.json"), JSON.stringify(deck([[text("Lorem dolor"), image("missing.png")]])));
            const run = (...args: string[]) => {
                const child = spawnSync(process.execPath, ["--import", SOURCE_HOOKS, script, ...args], { cwd: directory });

                return { exitCode: child.status, stderr: child.stderr.toString() };
            };

            expect(run("decks/before.json", "decks/after.json", "--out", "blackline.pdf")).toEqual({ exitCode: 0, stderr: "" });
            expect((await readFile(join(directory, "blackline.pdf"))).subarray(0, 5).toString()).toBe("%PDF-");
            const failed = run("decks/before.json", "decks/broken.json", "--out", "broken.pdf");

            expect(failed.exitCode).toBe(2);
            expect(failed.stderr).toContain("missing.png");
            expect(failed.stderr).not.toContain("    at ");
            // #1016: a model's image path stays inside its directory unless the model is trusted.
            await copyFile(join(decks, "sample.png"), join(directory, "outside.png"));
            await writeFile(join(decks, "escape.json"), JSON.stringify(deck([[text("Lorem dolor"), image("../outside.png")]])));
            const escaped = run("decks/before.json", "decks/escape.json", "--out", "escape.pdf");

            expect(escaped.exitCode).toBe(2);
            expect(escaped.stderr).toContain('image "../outside.png" is outside the model file\'s directory; pass --allow-outside-paths');
            expect(run("decks/before.json", "decks/escape.json", "--out", "escape.pdf", "--allow-outside-paths")).toEqual({ exitCode: 0, stderr: "" });
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }, 60_000);
});
