import { describe, expect, test } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { withTextMoves } from "../packages/diff/src/textMoves";
import { canonicalJson } from "../packages/diff/src/value";
import { drawnChanges } from "../packages/diff/src/deck";
import { COPY_SIMILARITY, MOVED_TEXT_WORDS } from "../packages/diff/src/pairing";
import { BLACKLINE_DEFAULTS, blacklineModel, blacklineSideBySide, changeLine, diffDecks, myersDiff, pairInOrder, type DeckChange, type TextOp } from "../packages/diff/src/index";
import type { NormalizedPresentation, NormalizedSlide } from "../packages/model/src/types";
import type { PuppeteerSlide } from "../packages/pptxgenjs/src/html";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { spawnSync } from "node:child_process";
import { SOURCE_HOOKS } from "../scripts/sourcePaths";

const RED = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const GRAY = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

type SlideBuilder = (slide: PuppeteerSlide) => void;

const title =
    (text: string): SlideBuilder =>
    slide => {
        slide.addText(text, { x: 0.5, y: 0.5, w: 9, h: 1, fontFace: "Arial", fontSize: 28 });
    };

/** A synthetic deck: one slide per builder, Arial text. */
function deck(slides: readonly SlideBuilder[]): NormalizedPresentation {
    const pres = new PuppeteerGen();

    for (const build of slides) {
        build(pres.addSlide());
    }

    return pres.getModel();
}

const BASE: readonly SlideBuilder[] = [title("Lorem ipsum dolor"), title("Sit amet consectetur"), title("Adipiscing elit sed"), title("Do eiusmod tempor")];

function edits(ops: readonly TextOp[]): string[] {
    const found: string[] = [];

    for (const op of ops) {
        if (op.op !== "equal") {
            found.push(`${op.op === "insert" ? "+" : "-"}${op.kind === "text" ? op.text : op.kind}`);
        }
    }

    return found;
}

describe("myersDiff", () => {
    test("finds the shortest edit script of the paper's example, deletions before insertions", () => {
        const steps = myersDiff([..."ABCABBA"], [..."CBABAC"]);
        let edits = 0;
        let rebuilt = "";

        for (const step of steps) {
            if (step.kind === "equal") {
                rebuilt += "ABCABBA"[step.a];
            } else if (step.kind === "insert") {
                rebuilt += "CBABAC"[step.b];
                edits++;
            } else {
                edits++;
            }
        }

        expect(edits).toBe(5);
        expect(rebuilt).toBe("CBABAC");
        expect(myersDiff([], [])).toEqual([]);
        expect(myersDiff(["x"], [])).toEqual([{ kind: "delete", a: 0 }]);
        expect(myersDiff([], ["x"])).toEqual([{ kind: "insert", b: 0 }]);
        expect(myersDiff(["a", "b"], ["a", "c"])).toEqual([
            { kind: "equal", a: 0, b: 0 },
            { kind: "delete", a: 1 },
            { kind: "insert", b: 1 },
        ]);
    });

    // #1023: the trace grew with the square of the changes; two disjoint 10k-token texts took 1.7 GB.
    test("past 4,096 changes keeps the common prefix and suffix and replaces the rest, in bounded time", () => {
        const a = ["p"];
        const b = ["p"];

        for (let index = 0; index < 20_000; index++) {
            a.push(`a${index}`);
            b.push(`b${index}`);
        }

        a.push("s");
        b.push("s");
        const start = performance.now();
        const steps = myersDiff(a, b);

        expect(performance.now() - start).toBeLessThan(2000);
        expect(steps).toHaveLength(40_002);
        expect(steps[0]).toEqual({ kind: "equal", a: 0, b: 0 });
        expect(steps[1]).toEqual({ kind: "delete", a: 1 });
        expect(steps[20_001]).toEqual({ kind: "insert", b: 1 });
        expect(steps[40_001]).toEqual({ kind: "equal", a: 20_001, b: 20_001 });
    });

    test("pairInOrder pairs kept elements, then changed ones in order inside each stretch", () => {
        expect(pairInOrder(["a", "b", "c"], ["a", "x", "c", "d"])).toEqual([
            [0, 0],
            [1, 1],
            [2, 2],
        ]);
    });
});

describe("diffDecks", () => {
    test("identical decks, built twice, give no changes", () => {
        expect(diffDecks(deck(BASE), deck(BASE))).toEqual([]);
    });

    test("a slide inserted in the middle is one insertion, not every later slide changed", () => {
        expect(diffDecks(deck(BASE), deck([BASE[0]!, BASE[1]!, title("Incididunt ut labore"), BASE[2]!, BASE[3]!]))).toEqual([{ kind: "slideAdded", slide: 2 }]);
    });

    test("a slide rewritten in place pairs by position between its unchanged neighbours", () => {
        const changes = diffDecks(deck(BASE), deck([BASE[0]!, title("Magna aliqua"), BASE[2]!, BASE[3]!]));

        expect(changes.length).toBe(1);
        expect(changes[0]).toMatchObject({ kind: "textChanged", slide: { a: 1, b: 1 }, object: { a: 0, b: 0 } });
    });

    test("a removed slide and a moved slide", () => {
        expect(diffDecks(deck(BASE), deck([BASE[0]!, BASE[2]!, BASE[3]!]))).toEqual([{ kind: "slideRemoved", slide: 1 }]);
        expect(diffDecks(deck(BASE), deck([BASE[0]!, BASE[2]!, BASE[1]!, BASE[3]!]))).toEqual([{ kind: "slideMoved", slide: { a: 1, b: 2 } }]);
    });

    test("of equally long in-order runs, the slides that moved least stay: a swap marks the two swapped slides (#806)", () => {
        const five = [...BASE, title("Incididunt ut labore")];
        const moved = (order: readonly number[]): string[] => diffDecks(deck(five), deck(order.map(index => five[index]!))).map(changeLine);

        expect(moved([0, 3, 2, 1, 4])).toEqual(["slide 2 (was 4): moved", "slide 4 (was 2): moved"]);
        expect(moved([4, 3, 2, 1, 0])).toEqual(["slide 1 (was 5): moved", "slide 2 (was 4): moved", "slide 4 (was 2): moved", "slide 5 (was 1): moved"]);
        expect(moved([0, 2, 3, 1, 4])).toEqual(["slide 4 (was 2): moved"]);
    });

    test("an edited slide pairs with its earlier version by its words, and a word changed inside a styled run keeps the run's formatting", () => {
        const runs =
            (word: string): SlideBuilder =>
            slide => {
                slide.addText(
                    [
                        { text: "Lorem ", options: { fontFace: "Arial" } },
                        { text: `${word} dolor sit`, options: { fontFace: "Arial", bold: true, color: "C00000" } },
                        { text: " amet consectetur", options: { fontFace: "Arial" } },
                    ],
                    { x: 1, y: 1, w: 8, h: 2 },
                );
            };
        const changes = diffDecks(deck([BASE[0]!, runs("ipsum")]), deck([BASE[0]!, runs("magna")]));

        expect(changes.length).toBe(1);
        const change = changes[0];

        if (change?.kind !== "textChanged") {
            throw new Error(`expected a text change, got ${JSON.stringify(change)}`);
        }

        expect(change.slide).toEqual({ a: 1, b: 1 });
        expect(change.object).toMatchObject({ a: 0, b: 0, kind: "text" });
        expect(edits(change.ops)).toEqual(["-ipsum", "+magna"]);
        // Equal text around the edit merges per run, and every piece carries its run's formatting.
        const pieces: string[] = [];

        for (const op of change.ops) {
            if (op.kind === "text") {
                pieces.push(`${op.op} ${JSON.stringify(op.text)} ${op.format.bold ? "bold" : "plain"} ${op.format.color}`);
            }
        }

        expect(pieces).toEqual(['equal "Lorem " plain #000000', 'delete "ipsum" bold #C00000', 'insert "magna" bold #C00000', 'equal " dolor sit" bold #C00000', 'equal " amet consectetur" plain #000000']);
    });

    test("a changed space is its own token, and paragraph breaks are operations", () => {
        const one =
            (text: string): SlideBuilder =>
            slide => {
                slide.addText(text, { x: 1, y: 1, w: 8, h: 2, fontFace: "Arial" });
            };
        const spaced = diffDecks(deck([one("Lorem ipsum dolor sit amet")]), deck([one("Lorem  ipsum dolor sit amet")]));

        expect(spaced.length).toBe(1);
        expect(spaced[0]?.kind === "textChanged" ? edits(spaced[0].ops) : []).toEqual(["- ", "+  "]);
        const split = diffDecks(deck([one("Lorem ipsum dolor sit amet")]), deck([one("Lorem ipsum\ndolor sit amet")]));

        expect(split[0]?.kind === "textChanged" ? edits(split[0].ops) : []).toEqual(["- ", "+paragraphBreak"]);
    });

    test("objects added, removed, moved and resized, and a style change with its path", () => {
        const shapes =
            (options: { x: number; w: number; fill: string; extra: boolean }): SlideBuilder =>
            slide => {
                slide.addShape("rect", { x: options.x, y: 1, w: options.w, h: 1, fill: { color: options.fill }, objectName: "Box" });
                if (options.extra) {
                    slide.addText("Lorem ipsum", { x: 5, y: 3, w: 3, h: 1, fontFace: "Arial", objectName: "Note" });
                }
            };
        const before = deck([shapes({ x: 1, w: 2, fill: "FF0000", extra: true })]);

        expect(diffDecks(before, deck([shapes({ x: 1, w: 2, fill: "FF0000", extra: false })]))).toEqual([{ kind: "objectRemoved", slide: { a: 0, b: 0 }, object: 1, objectKind: "text", name: "Note" }]);
        expect(diffDecks(deck([shapes({ x: 1, w: 2, fill: "FF0000", extra: false })]), before)).toEqual([{ kind: "objectAdded", slide: { a: 0, b: 0 }, object: 1, objectKind: "text", name: "Note" }]);
        const box = { a: 0, b: 0, kind: "shape", name: "Box" } as const;

        expect(diffDecks(before, deck([shapes({ x: 2, w: 3, fill: "00FF00", extra: true })]))).toEqual([
            { kind: "objectMoved", slide: { a: 0, b: 0 }, object: box, before: { x: 96, y: 96 }, after: { x: 192, y: 96 } },
            { kind: "objectResized", slide: { a: 0, b: 0 }, object: box, before: { width: 192, height: 96 }, after: { width: 288, height: 96 } },
            { kind: "styleChanged", slide: { a: 0, b: 0 }, object: box, path: "style.fill.color", before: "#FF0000", after: "#00FF00" },
        ]);
    });

    test("an image changed in place is reported by content hash", () => {
        const image =
            (data: string): SlideBuilder =>
            slide => {
                slide.addImage({ data, x: 1, y: 1, w: 2, h: 2 });
            };
        const changes = diffDecks(deck([image(RED)]), deck([image(GRAY)]));

        expect(changes.length).toBe(1);
        expect(changes[0]).toMatchObject({ kind: "imageChanged", slide: { a: 0, b: 0 }, object: { a: 0, b: 0, kind: "image" } });
        if (changes[0]?.kind === "imageChanged") {
            expect(changes[0].before).toMatch(/^[0-9a-f]{14}$/);
            expect(changes[0].before).not.toBe(changes[0].after);
        }
    });

    test("an edited table cell names its row and column, then what changed inside it", () => {
        const table =
            (cell: string, fill: string): SlideBuilder =>
            slide => {
                slide.addTable(
                    [
                        [{ text: "Lorem" }, { text: "Ipsum" }],
                        [{ text: "Dolor" }, { text: cell, options: { fill: { color: fill } } }],
                    ],
                    { x: 1, y: 1, w: 6, fontFace: "Arial" },
                );
            };
        const changes = diffDecks(deck([table("Sit amet", "FFFFFF")]), deck([table("Sit consectetur", "EEEEEE")]));

        expect(changes.length).toBe(1);
        const change = changes[0];

        if (change?.kind !== "tableCellChanged") {
            throw new Error(`expected a cell change, got ${JSON.stringify(change)}`);
        }

        expect([change.row, change.column]).toEqual([1, 1]);
        expect(change.changes[0]?.kind === "textChanged" ? edits(change.changes[0].ops) : []).toEqual(["-amet", "+consectetur"]);
        expect(change.changes.slice(1)).toEqual([{ kind: "styleChanged", path: "fill.color", before: "#FFFFFF", after: "#EEEEEE" }]);
    });

    test("slide and deck properties are style changes without an object", () => {
        const before = deck(BASE);
        const after = deck([
            slide => {
                slide.background = { color: "EEEEEE" };
                BASE[0]!(slide);
            },
            ...BASE.slice(1),
        ]);

        expect(diffDecks(before, after)).toEqual([{ kind: "styleChanged", slide: { a: 0, b: 0 }, path: "background", before: "#FFFFFF", after: "#EEEEEE" }]);
        expect(diffDecks(before, { ...before, metadata: { title: "Lorem" } })).toEqual([{ kind: "styleChanged", path: "metadata.title", after: "Lorem" }]);
    });

    test("is deterministic, ignores key order, and leaves its inputs as they were", () => {
        const before = deck(BASE);
        const after = deck([BASE[1]!, title("Lorem ipsum magna"), BASE[3]!, title("Incididunt ut labore")]);
        const snapshot = JSON.stringify([before, after]);
        const first = diffDecks(before, after);
        // The same decks with every object's keys written in reverse order, as another producer might.
        const reversed = (value: unknown): unknown => {
            if (Array.isArray(value)) {
                return value.map(reversed);
            }

            if (typeof value === "object" && value !== null) {
                const out: Record<string, unknown> = {};

                for (const key of Object.keys(value).reverse()) {
                    out[key] = reversed((value as Record<string, unknown>)[key]);
                }

                return out;
            }

            return value;
        };

        expect(first.length).toBeGreaterThan(0);
        expect(diffDecks(before, after)).toEqual(first);
        expect(canonicalJson(diffDecks(reversed(before) as NormalizedPresentation, reversed(after) as NormalizedPresentation))).toBe(canonicalJson(first));
        expect(JSON.stringify([before, after])).toBe(snapshot);
        const kinds: DeckChange["kind"][] = [];

        for (const change of first) {
            kinds.push(change.kind);
        }

        expect(kinds).toEqual(["slideRemoved", "slideMoved", "textChanged", "slideAdded"]);
    });
});

/** A text box named `name` at `x`, `y` in, 4 in wide. */
const box =
    (words: string, name: string, x = 0.5, y = 1.5): SlideBuilder =>
    slide => {
        slide.addText(words, { x, y, w: 4, h: 1, fontFace: "Arial", fontSize: 18, objectName: name });
    };

/** A filled rectangle named `name` at `x`, `y` in. */
const rect =
    (name: string, x: number, y: number, color: string): SlideBuilder =>
    slide => {
        slide.addShape("rect", { x, y, w: 2, h: 1, fill: { color }, objectName: name });
    };

/** One slide per list of builders. */
function slides(list: readonly (readonly SlideBuilder[])[]): NormalizedPresentation {
    return deck(
        list.map(builders => slide => {
            for (const build of builders) {
                build(slide);
            }
        }),
    );
}

describe("pairing inside a gap by score (#803)", () => {
    const lines = (a: NormalizedPresentation, b: NormalizedPresentation): string[] => diffDecks(a, b).map(changeLine);
    const five = [
        [title("Lorem ipsum dolor"), box("Minim veniam quis nostrud exercitation", "Body")],
        [title("Sit amet consectetur"), box("Ullamco laboris nisi aliquip commodo", "Body")],
        [title("Adipiscing elit sed"), box("Duis aute irure reprehenderit voluptate", "Body")],
        [title("Do eiusmod tempor"), box("Velit esse cillum fugiat nulla", "Body")],
    ];

    test("a slide inserted before a rewritten one is the added one; the rewrite pairs with its old self", () => {
        const fresh = [title("Brand new slide"), box("Quis autem vel eum iure", "Body")];
        const rewritten = [title("Sit amet rewritten"), box("Completely different wording here now", "Body")];

        expect(lines(slides(five), slides([five[0]!, fresh, rewritten, five[2]!, five[3]!]))[0]).toBe("slide 2: added");
    });

    test("a slide deleted next to a rewritten one: the rewrite pairs with the slide whose words it kept", () => {
        const rewritten = [title("Adipiscing rewritten"), box("Completely different wording here now", "Body")];
        const found = lines(slides(five), slides([five[0]!, rewritten, five[3]!]));

        expect(found[0]).toBe("slide 2 of the first deck: removed");
        expect(found[1]).toBe('slide 2 (was 3): text "Text 0" text -"elit sed" +"rewritten"');
    });

    test("most of one box's text moved into the box beside it: each box pairs with its old self by frame and name", () => {
        const before = slides([[title("Lorem"), box("Alpha bravo charlie delta. Echo foxtrot golf hotel. India juliet kilo lima.", "Left"), box("Mike november.", "Right", 5)]]);
        const after = slides([[title("Lorem"), box("Alpha bravo.", "Left"), box("Mike november. Charlie delta. Echo foxtrot golf hotel. India juliet kilo lima.", "Right", 5)]]);
        const changes = diffDecks(before, after);

        // The text that left one box for the other is a move too (#816), the only change of the box it went to.
        expect(changes.map(change => change.kind)).toEqual(["textChanged", "textMoved"]);
        expect(changes[0]).toMatchObject({ object: { a: 1, b: 1, name: "Left" } });
        expect(changes[1]).toMatchObject({ object: { a: 2, b: 2, name: "Right" }, from: { object: { a: 1, b: 1, name: "Left" } } });
    });

    test("two identical boxes that swapped places pair by their look and name, as moves, not as recoloured", () => {
        const before = slides([[title("Lorem"), rect("LeftBox", 0.5, 3, "4472C4"), rect("RightBox", 6, 3, "ED7D31")]]);
        const after = slides([[title("Lorem"), rect("RightBox", 0.5, 3, "ED7D31"), rect("LeftBox", 6, 3, "4472C4")]]);

        expect(lines(before, after)).toEqual(['slide 1: shape "RightBox" moved (576, 288) -> (48, 288) px', 'slide 1: shape "LeftBox" moved (48, 288) -> (576, 288) px']);
    });
});

describe("paint order (#802)", () => {
    test("two overlapping shapes whose order swapped are reported once; two apart are not", () => {
        const overlapping = [rect("Back", 2, 2, "4472C4"), rect("Front", 3, 2.5, "ED7D31")];
        const apart = [rect("Back", 0.5, 2, "4472C4"), rect("Front", 6, 2, "ED7D31")];

        expect(diffDecks(slides([[title("Lorem"), ...overlapping]]), slides([[title("Lorem"), overlapping[1]!, overlapping[0]!]])).map(changeLine)).toEqual(['slide 1: shape "Back" brought in front of shape "Front"']);
        expect(diffDecks(slides([[title("Lorem"), ...apart]]), slides([[title("Lorem"), apart[1]!, apart[0]!]]))).toEqual([]);
    });
});

describe("table rows and columns paired by content (#801)", () => {
    const grid =
        (rows: readonly (readonly string[])[]): SlideBuilder =>
        slide => {
            slide.addTable(
                rows.map(row => row.map(text => ({ text }))),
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
    const lines = (rows: readonly (readonly string[])[]): string[] => diffDecks(deck([grid(FIVE)]), deck([grid(rows)])).map(changeLine);

    test("an inserted, a deleted and a moved row are one change each", () => {
        expect(lines([FIVE[0]!, FIVE[1]!, ["Echo", "15"], ...FIVE.slice(2)])).toEqual(['slide 1: table "Figures" row 3 added']);
        expect(lines([FIVE[0]!, FIVE[1]!, FIVE[3]!, FIVE[4]!])).toEqual(['slide 1: table "Figures" row 3 of the first table removed']);
        expect(lines([FIVE[0]!, FIVE[2]!, FIVE[3]!, FIVE[4]!, FIVE[1]!])).toEqual(['slide 1: table "Figures" row 5 (was 2) moved']);
    });

    test("an inserted column is one change, the paired columns' widths changes of their own", () => {
        const before = [
            ["Item", "Value"],
            ["Alpha", "10"],
            ["Bravo", "20"],
        ];
        const after = [
            ["Item", "Unit", "Value"],
            ["Alpha", "kg", "10"],
            ["Bravo", "kg", "20"],
        ];

        expect(diffDecks(deck([grid(before)]), deck([grid(after)])).map(changeLine)).toEqual(['slide 1: table "Figures" column 2 added', 'slide 1: table "Figures": table.columns[0] 432 -> 288', 'slide 1: table "Figures": table.columns[2] 432 -> 288']);
    });

    test("a cell edited next to an inserted row names its place in both tables", () => {
        const changes = diffDecks(deck([grid(FIVE)]), deck([grid([FIVE[0]!, ["Echo", "15"], FIVE[1]!, ["Bravo", "25"], FIVE[3]!, FIVE[4]!])]));

        expect(changes.map(changeLine)).toEqual(['slide 1: table "Figures" row 2 added', 'slide 1: table "Figures" cell (row 4, column 2) (was row 3, column 2) text -"20" +"25"']);
        expect(changes[1]).toMatchObject({ kind: "tableCellChanged", row: 3, column: 1, was: { row: 2, column: 1 } });
    });
});

describe("table rows and columns with merged cells paired by content (#815)", () => {
    /** A cell's text, `|2` after it for a rowspan of 2 and `-2` for a colspan of 2. */
    type MergedCell = string;
    const merged =
        (rows: readonly (readonly MergedCell[])[]): SlideBuilder =>
        slide => {
            slide.addTable(
                rows.map(row =>
                    row.map(cell => {
                        const [text = "", span] = cell.split(/(?=[|-]\d$)/u);

                        return { text, options: span === undefined ? {} : span.startsWith("|") ? { rowspan: Number(span.slice(1)) } : { colspan: Number(span.slice(1)) } };
                    }),
                ),
                { x: 0.5, y: 1.3, w: 9, fontFace: "Arial", fontSize: 14, objectName: "Figures" },
            );
        };
    // Four rows of three columns; the first column merges rows 2 and 3.
    const MERGED = [
        ["Name", "Item", "Value"],
        ["Alpha|2", "Bravo", "1"],
        ["Charlie", "2"],
        ["Delta", "Echo", "3"],
    ];
    const lines = (rows: readonly (readonly MergedCell[])[]): string[] => diffDecks(deck([merged(MERGED)]), deck([merged(rows)])).map(changeLine);

    test("a row inserted above a merged cell is one change, a cell edited below it names its place in both tables", () => {
        expect(lines([MERGED[0]!, ["Foxtrot", "Golf", "9"], ...MERGED.slice(1)])).toEqual(['slide 1: table "Figures" row 2 added']);
        expect(lines([MERGED[0]!, ["Foxtrot", "Golf", "9"], MERGED[1]!, ["Charlie", "4"], MERGED[3]!])).toEqual(['slide 1: table "Figures" row 2 added', 'slide 1: table "Figures" cell (row 4, column 3) (was row 3, column 3) text -"2" +"4"']);
    });

    test("a removed column is one change, its index counted on the grid", () => {
        const without = [["Name", "Item"], ["Alpha|2", "Bravo"], ["Charlie"], ["Delta", "Echo"]];
        const found: string[] = [];

        // Without the column widths' own changes.
        for (const change of diffDecks(deck([merged(MERGED)]), deck([merged(without)]))) {
            if (change.kind !== "styleChanged") {
                found.push(changeLine(change));
            }
        }

        expect(found).toEqual(['slide 1: table "Figures" column 3 of the first table removed']);
    });

    test("a merge that grows past an inserted row is a rowspan change of the merged cell, not a text change", () => {
        expect(lines([MERGED[0]!, ["Alpha|3", "Bravo", "1"], ["Foxtrot", "9"], ["Charlie", "2"], MERGED[3]!])).toEqual(['slide 1: table "Figures" row 3 added', 'slide 1: table "Figures" cell (row 2, column 1) rowspan 2 -> 3']);
    });
});

describe("an object moved to another slide (#805)", () => {
    const first = (callout: SlideBuilder[]): SlideBuilder[] => [title("Lorem ipsum dolor"), box("Minim veniam quis nostrud exercitation", "Body"), ...callout];
    const second = (callout: SlideBuilder[]): SlideBuilder[] => [title("Sit amet consectetur"), box("Ullamco laboris nisi aliquip commodo", "Body"), ...callout];
    const callout = (words: string): SlideBuilder => box(words, "Callout", 0.5, 4);
    const lines = (before: SlideBuilder, after: SlideBuilder): string[] => diffDecks(slides([first([before]), second([])]), slides([first([]), second([after])])).map(changeLine);

    test("unchanged, it is one move naming both slides", () => {
        const changes = diffDecks(slides([first([callout("Callout excepteur sint occaecat cupidatat")]), second([])]), slides([first([]), second([callout("Callout excepteur sint occaecat cupidatat")])]));

        expect(changes).toEqual([{ kind: "objectMovedToSlide", slide: { a: 0, b: 1 }, object: { a: 2, b: 2, kind: "text", name: "Callout" }, from: { a: 0, b: 0 }, to: { a: 1, b: 1 } }]);
        expect(changes.map(changeLine)).toEqual(['slide 2: text "Callout" moved from slide 1']);
    });

    test("moved and edited, its own changes follow; below CROSS_SLIDE_SIMILARITY it stays removed and added", () => {
        expect(lines(callout("Callout excepteur sint occaecat cupidatat non proident"), callout("Callout excepteur sint occaecat cupidatat non culpa"))).toEqual([
            'slide 2: text "Callout" moved from slide 1',
            'slide 2 (was 1): text "Callout" text -"proident" +"culpa"',
        ]);
        expect(lines(callout("Callout excepteur sint occaecat"), callout("Callout sunt in culpa"))).toEqual(['slide 1: text "Callout" removed', 'slide 2: text "Callout" added']);
    });
});

describe("moved text (#804)", () => {
    const one = (words: string): SlideBuilder[] => [box(words, "Body")];
    const moveIds = (changes: DeckChange[]): (number | undefined)[] => {
        const ids: (number | undefined)[] = [];

        for (const change of changes) {
            if (change.kind === "textChanged") {
                for (const op of change.ops) {
                    if (op.kind === "text" && op.op !== "equal") {
                        ids.push(op.move);
                    }
                }
            }
        }

        return ids;
    };

    test("a sentence moved inside a box is one textMoved, listed once; the ops the blacklines draw carry the move's id", () => {
        const [before, after] = [slides([one("Alpha bravo charlie delta. Echo foxtrot golf hotel.")]), slides([one("Echo foxtrot golf hotel. Alpha bravo charlie delta.")])];
        const changes = diffDecks(before, after);

        expect(changes.map(changeLine)).toEqual(['slide 1: text "Body" text moved within it: "Alpha bravo charlie delta."']);
        expect(changes[0]).toMatchObject({ kind: "textMoved", move: 0, from: { slide: { a: 0, b: 0 }, op: 0 }, slide: { a: 0, b: 0 } });
        expect(moveIds(drawnChanges(before, after, {}))).toEqual([0, 0]);
    });

    test("between boxes and between slides, the line names the old box and slide", () => {
        const sentence = "Echo foxtrot golf hotel.";
        const between = diffDecks(
            slides([[box(`Alpha bravo charlie delta. ${sentence}`, "Left"), box("India juliet kilo lima.", "Right", 0.5, 4)]]),
            slides([[box("Alpha bravo charlie delta.", "Left"), box(`India juliet kilo lima. ${sentence}`, "Right", 0.5, 4)]]),
        );
        const [before, after] = [slides([one(`Alpha bravo charlie delta. ${sentence}`), one("India juliet kilo lima.")]), slides([one("Alpha bravo charlie delta."), one(`India juliet kilo lima. ${sentence}`)])];
        const across = diffDecks(before, after);

        expect(between.map(changeLine)).toContain(`slide 1: text "Right" text moved from text "Left": "${sentence}"`);
        expect(across.map(changeLine)).toContain(`slide 2: text "Body" text moved from slide 1, text "Body": "${sentence}"`);
        expect(across.map(change => change.kind)).toEqual(["textMoved"]);
        expect(moveIds(drawnChanges(before, after, {}))).toEqual([0, 0]);
    });

    test(`fewer than MOVED_TEXT_WORDS (${MOVED_TEXT_WORDS}) words stay an edit`, () => {
        const changes = diffDecks(slides([one("Alpha bravo. Charlie delta echo foxtrot.")]), slides([one("Charlie delta echo foxtrot. Alpha bravo.")]));

        expect(changes.map(change => change.kind)).not.toContain("textMoved");
        expect(moveIds(changes).every(id => id === undefined)).toBe(true);
    });
});

describe("moved text in a large deck (#1089)", () => {
    test("pairs only ends that share words, so 2,000 unrelated edits do not run a diff per pair, and a move among them is found", () => {
        const format = {};
        const change = (index: number, deleted: string, inserted: string): DeckChange<typeof format> => ({
            kind: "textChanged",
            slide: { a: index, b: index },
            object: { a: 0, b: 0, kind: "text", name: "Body" },
            ops: [
                { op: "delete", kind: "text", text: deleted, format },
                { op: "insert", kind: "text", text: inserted, format },
            ],
        });
        // Twelve words no other end has.
        const words = (prefix: string) => Array.from({ length: 12 }, (_, word) => `${prefix}w${word}`).join(" ");
        const changes: DeckChange<typeof format>[] = [];

        for (let index = 0; index < 2000; index++) {
            changes.push(change(index, words(`d${index}`), words(`i${index}`)));
        }

        // Moved from the first box to the last, edited on the way.
        changes.push(change(2000, "one two three four five six seven eight", "x"), change(2001, "y", "one two three four five six seven nine"));
        const started = performance.now();
        const marked = withTextMoves(changes);

        expect(performance.now() - started).toBeLessThan(5000);
        let moves = 0;

        for (const markedChange of marked) {
            moves += markedChange.kind === "textMoved" ? 1 : 0;
        }

        expect(moves).toBe(1);
    });
});

describe("text moved and edited, partly moved, or moved into or out of a table cell (#816)", () => {
    const moved = (changes: DeckChange[]): { line: string; ops: string[] }[] => {
        const found: { line: string; ops: string[] }[] = [];

        for (const change of changes) {
            const ops: string[] = [];
            const lists = change.kind === "textChanged" ? [change.ops] : [];

            if (change.kind === "tableCellChanged") {
                for (const cellChange of change.changes) {
                    if (cellChange.kind === "textChanged") {
                        lists.push(cellChange.ops);
                    }
                }
            }

            for (const list of lists) {
                for (const op of list) {
                    if (op.op !== "equal" && op.kind === "text") {
                        ops.push(`${op.op === "insert" ? "+" : "-"}${op.text}${op.move === undefined ? "" : `@${op.move}`}${op.within === undefined ? "" : `~${op.within}`}`);
                    }
                }
            }

            found.push({ line: changeLine(change), ops });
        }

        return found;
    };
    const one = (words: string): SlideBuilder[] => [box(words, "Body")];
    const cellTable =
        (note: string): SlideBuilder =>
        slide => {
            slide.addTable(
                [
                    [{ text: "Item" }, { text: "Note" }],
                    [{ text: "Alpha" }, { text: note }],
                ],
                { x: 0.5, y: 3, w: 9, fontFace: "Arial", fontSize: 14, objectName: "Figures" },
            );
        };

    test("a sentence moved and edited is one move, listed once, the edit a deletion and insertion inside it", () => {
        const [before, after] = [slides([one("Alpha bravo charlie delta. Echo foxtrot golf hotel.")]), slides([one("Echo foxtrot golf hotel. Alpha bravo charlie echo.")])];
        const changes = diffDecks(before, after);

        expect(changes.map(changeLine)).toEqual(['slide 1: text "Body" text moved within it and edited: "Alpha bravo charlie delta." -> "Alpha bravo charlie echo."']);
        expect(moved(drawnChanges(before, after, {}))[1]?.ops).toEqual(["-Alpha bravo charlie @0", "-delta. ~0", "+ Alpha bravo charlie @0", "+echo.~0"]);
        expect(changes[0]).toMatchObject({ kind: "textMoved", move: 0, op: 3, from: { op: 0 }, before: "Alpha bravo charlie delta.", text: "Alpha bravo charlie echo." });
    });

    test("part of a deleted sentence that reappears elsewhere is a move of that part; the rest stays deleted", () => {
        const changes = diffDecks(slides([[box("Alpha bravo charlie delta echo foxtrot.", "Left"), box("India juliet.", "Right", 0.5, 4)]]), slides([[box("Alpha bravo.", "Left"), box("India juliet. delta echo foxtrot.", "Right", 0.5, 4)]]));

        // The words left behind are the box's own edit; the moved words are the move's line alone.
        expect(moved(changes)).toEqual([
            { line: 'slide 1: text "Left" text -"bravo charlie " +"bravo."', ops: ["-bravo charlie ", "-delta echo foxtrot.@0", "+bravo."] },
            { line: 'slide 1: text "Right" text moved from text "Left": "delta echo foxtrot."', ops: [] },
        ]);
    });

    test("text moved from a box into a table cell, and out of one, names the cell", () => {
        const sentence = "Kilo lima mike november.";
        const into = diffDecks(slides([[box(`Alpha bravo. ${sentence}`, "Body"), cellTable("Oscar")]]), slides([[box("Alpha bravo.", "Body"), cellTable(`Oscar ${sentence}`)]]));
        const [before, after] = [slides([[box("Alpha bravo.", "Body"), cellTable(`Oscar ${sentence}`)]]), slides([[box(`Alpha bravo. ${sentence}`, "Body"), cellTable("Oscar")]])];
        const outOf = diffDecks(before, after);

        expect(into.map(changeLine)).toContain(`slide 1: table "Figures" cell (row 2, column 2) text moved from text "Body": "${sentence}"`);
        expect(into.find(change => change.kind === "textMoved")).toMatchObject({ cell: { row: 1, column: 1 }, from: { object: { name: "Body" } } });
        expect(outOf.map(changeLine)).toContain(`slide 1: text "Body" text moved from table "Figures" cell (row 2, column 2): "${sentence}"`);
        expect(into.map(change => change.kind)).toEqual(["textMoved"]);
        expect(outOf.map(change => change.kind)).toEqual(["textMoved"]);
        // The box's insertion first, the cell's deletion after it: both ends carry the move.
        expect(moved(drawnChanges(before, after, {}))).toMatchObject([{}, { ops: [`+ ${sentence}@0`] }, { ops: [`- ${sentence}@0`] }]);
    });

    test(`a word replaced in place, or a restyled sentence, is no move; fewer than ${MOVED_TEXT_WORDS} shared words or under SIMILARITY_THRESHOLD stay an edit`, () => {
        const bold = diffDecks(
            slides([[box("Alpha bravo charlie delta", "Body")]]),
            slides([
                [
                    slide => {
                        slide.addText("Alpha bravo charlie delta", { x: 0.5, y: 1.5, w: 4, h: 1, fontFace: "Arial", fontSize: 18, bold: true, objectName: "Body" });
                    },
                ],
            ]),
        );
        const unrelated = diffDecks(slides([one("Alpha bravo charlie delta echo foxtrot golf. Hotel india.")]), slides([one("Hotel india. Alpha bravo kilo lima mike november oscar.")]));

        expect(bold.map(change => change.kind)).toEqual(["textChanged"]);
        expect(unrelated.map(change => change.kind)).toEqual(["textChanged"]);
    });
});

describe("ignoreWhitespace (#809)", () => {
    const body =
        (runs: { text: string; options?: { breakLine?: boolean; softBreakBefore?: boolean } }[]): SlideBuilder =>
        slide => {
            slide.addText(
                runs.map(run => ({ text: run.text, options: { ...run.options, fontFace: "Arial" } })),
                { x: 0.5, y: 0.5, w: 9, h: 2, objectName: "Body" },
            );
        };
    const before = slides([[body([{ text: "Alpha bravo charlie delta" }])]]);

    test("off by default; on, spaces, tabs and line breaks compare equal and paragraph breaks still count", () => {
        const spaced = slides([[body([{ text: "Alpha  bravo charlie\tdelta" }])]]);
        const softBreak = slides([[body([{ text: "Alpha bravo" }, { text: "charlie delta", options: { softBreakBefore: true } }])]]);
        const split = slides([[body([{ text: "Alpha bravo", options: { breakLine: true } }, { text: "charlie delta" }])]]);

        expect(diffDecks(before, spaced).map(changeLine)).toEqual(['slide 1: text "Body" text -" " +"  " -" " +"\\t"']);
        expect(diffDecks(before, spaced, { ignoreWhitespace: true })).toEqual([]);
        expect(diffDecks(before, softBreak, { ignoreWhitespace: true })).toEqual([]);
        expect(diffDecks(before, split, { ignoreWhitespace: true }).map(changeLine)).toEqual(['slide 1: text "Body" text -" " +¶']);
        expect(diffDecks(before, slides([[body([{ text: "Alpha  bravo charlie echo" }])]]), { ignoreWhitespace: true }).map(changeLine)).toEqual(['slide 1: text "Body" text -"delta" +"echo"']);
    });

    test("an option of the wrong type is an error that names it", () => {
        // @ts-expect-error: an invalid option from untrusted input.
        expect(() => diffDecks(before, before, { ignoreWhitespace: "yes" })).toThrow('ignoreWhitespace must be true or false, got "yes"');
    });
});

describe("an added slide that copies one (#810)", () => {
    const base = [
        [title("Lorem ipsum dolor"), box("Minim veniam quis nostrud", "Body")],
        [title("Sit amet consectetur"), box("Ullamco laboris nisi aliquip commodo", "Body")],
    ];

    test("names the slide it copies, exact or edited, and lists an edited copy's edits against that slide (#817)", () => {
        const [first, second] = base;
        const duplicated = diffDecks(slides(base), slides([first!, second!, second!]));
        const edited = diffDecks(slides(base), slides([first!, second!, [title("Sit amet consectetur"), box("Ullamco laboris nisi aliquip consequat", "Body")]]));

        expect(duplicated).toEqual([{ kind: "slideAdded", slide: 2, copyOf: 1 }]);
        expect(duplicated.map(changeLine)).toEqual(["slide 3: added (a copy of slide 2 of the first deck)"]);
        expect(edited.map(changeLine)).toEqual(["slide 3: added (a copy of slide 2 of the first deck)", 'slide 3 (copy of 2): text "Body" text -"commodo" +"consequat"']);
        expect(edited[1]).toMatchObject({ slide: { a: 1, b: 2, copy: true } });
    });

    test(`a slide sharing less than COPY_SIMILARITY (${COPY_SIMILARITY}) of its words with every slide is plainly added`, () => {
        const [first, second] = base;
        const other = diffDecks(slides(base), slides([first!, second!, [title("Sit amet consectetur"), box("Excepteur sint occaecat cupidatat proident", "Body")]]));

        expect(other).toEqual([{ kind: "slideAdded", slide: 2 }]);
    });
});

describe("moves from whole objects, edited-copy lines and the side-by-side view of an edited copy (#832)", () => {
    // Each object named `name` on `slide` as `<name>@<opacity>` and its runs as `text|marks` (s struck, ss double struck,
    // u underlined, uu double underlined, m in the moved colour), plus its review comments.
    const drawn = (slide: NormalizedSlide | undefined, name: string): string[] => {
        const found: string[] = [];

        for (const object of slide?.objects ?? []) {
            if (object.style.objectName !== name) {
                continue;
            }

            found.push(`${name}@${object.style.transform.opacity}`);
            for (const paragraph of object.kind === "text" ? object.text.paragraphs : []) {
                for (const run of paragraph.runs) {
                    const { strike, doubleStrike, underline, underlineStyle } = run.decoration;
                    const marks = `${strike ? (doubleStrike ? "ss" : "s") : ""}${underline ? (underlineStyle === "double" ? "uu" : "u") : ""}${run.color === BLACKLINE_DEFAULTS.colors.moved ? "m" : ""}`;

                    found.push(`${run.text.trim()}|${marks}`);
                }
            }

            found.push(...(object.style.comments ?? []));
        }

        return found;
    };
    const sentence = "Echo foxtrot golf hotel.";
    const faded = BLACKLINE_DEFAULTS.fadedOpacity;

    test("text moved out of a removed box, or into an added one, is one move naming that box, double struck in its ghost or double underlined in it", () => {
        const [fromA, fromB] = [slides([[box("India juliet.", "Right"), box(sentence, "Old", 5, 4)]]), slides([[box(`India juliet. ${sentence}`, "Right")]])];
        const [intoA, intoB] = [slides([[box(`India juliet. ${sentence}`, "Left")]]), slides([[box("India juliet.", "Left"), box(sentence, "New", 5, 4)]])];
        const outOf = diffDecks(fromA, fromB);
        const into = diffDecks(intoA, intoB);

        expect(outOf.map(changeLine)).toEqual(['slide 1: text "Old" removed', `slide 1: text "Right" text moved from removed text "Old": "${sentence}"`]);
        expect(outOf[1]).toMatchObject({ kind: "textMoved", object: { name: "Right" }, from: { whole: "removed", object: 1, objectKind: "text", name: "Old" } });
        expect(into.map(changeLine)).toEqual(['slide 1: text "New" added', `slide 1: added text "New" text moved from text "Left": "${sentence}"`]);
        expect(into[1]).toMatchObject({ kind: "textMoved", whole: "added", object: 1, name: "New", from: { object: { name: "Left" } } });
        // An added or removed object with no moved text carries no ops.
        expect(diffDecks(slides([[box("India juliet.", "Right")]]), slides([[box("India juliet.", "Right"), box(sentence, "New", 5, 4)]]))).toEqual([{ kind: "objectAdded", slide: { a: 0, b: 0 }, object: 1, objectKind: "text", name: "New" }]);

        const marked = blacklineModel(fromA, fromB, { changeList: false });
        const inline = blacklineModel(intoA, intoB, { style: "inline", changeList: false });
        const sideBySide = blacklineSideBySide(fromA, fromB);
        const line = `slide 1: text "Right" text moved from removed text "Old": "${sentence}"`;

        expect(drawn(marked.slides[0], "Old")).toEqual([`Old@${faded}`, `${sentence}|ssm`]);
        expect(drawn(marked.slides[0], "Right")).toEqual(["Right@1", "India juliet.|", `${sentence}|uum`]);
        expect(drawn(inline.slides[0], "New")).toEqual(["New@1", `${sentence}|uu`, 'slide 1: text "New" added', `slide 1: added text "New" text moved from text "Left": "${sentence}"`]);
        expect(drawn(inline.slides[0], "Left")).toContain(`slide 1: added text "New" text moved from text "Left": "${sentence}"`);
        expect(drawn(sideBySide.slides[0], "Old")).toEqual(["Old@1", `${sentence}|ssm`]);
        expect(drawn(sideBySide.slides[0], "Right")).toEqual(["Right@1", "India juliet.|", "Right@1", "India juliet.|", `${sentence}|uum`]);
        expect(JSON.stringify(sideBySide.slides[1])).toContain(JSON.stringify(line).slice(1, -1));
    });

    test("an edited copy's lines say it is a copy, in the CLI line, the inline comments and the side-by-side summary", () => {
        const base = [[title("Sit amet consectetur"), box("Ullamco laboris nisi aliquip commodo", "Body")]];
        const edited = slides([...base, [title("Sit amet consectetur"), box("Ullamco laboris nisi aliquip consequat", "Body")]]);
        const line = 'slide 2 (copy of 1): text "Body" text -"commodo" +"consequat"';

        expect(diffDecks(slides(base), edited).map(changeLine)).toEqual(["slide 2: added (a copy of slide 1 of the first deck)", line]);
        expect(drawn(blacklineModel(slides(base), edited, { style: "inline" }).slides[1], "Body")).toContain(line);
        expect(JSON.stringify(blacklineSideBySide(slides(base), edited, { summary: "text" }).slides[2])).toContain(JSON.stringify(line).slice(1, -1));
    });

    test("the side-by-side view puts an edited copy's removed object and table row back on the copy, faded or struck", () => {
        const figures =
            (rows: readonly (readonly string[])[]): SlideBuilder =>
            slide => {
                slide.addTable(
                    rows.map(row => row.map(cell => ({ text: cell }))),
                    { x: 0.5, y: 3, w: 6, fontFace: "Arial", fontSize: 14, objectName: "Figures" },
                );
            };
        const original = [
            title("Sit amet consectetur adipiscing"),
            box("Ullamco laboris nisi", "Note", 0.5, 1.5),
            figures([
                ["Item", "Value"],
                ["Alpha", "One"],
                ["Bravo", "Two"],
                ["Charlie", "Three"],
            ]),
        ];
        const before = slides([original]);
        const after = slides([
            original,
            [
                title("Sit amet consectetur adipiscing"),
                figures([
                    ["Item", "Value"],
                    ["Alpha", "One"],
                    ["Charlie", "Three"],
                ]),
            ],
        ]);
        const view = blacklineSideBySide(before, after);
        const cells: string[] = [];

        for (const object of view.slides[1]?.objects ?? []) {
            for (const row of object.kind === "table" ? object.table.rows : []) {
                for (const cell of row.cells) {
                    for (const run of cell.text.paragraphs[0]?.runs ?? []) {
                        cells.push(`${run.text}${run.decoration.strike ? "~" : ""}`);
                    }
                }
            }
        }

        expect(diffDecks(before, after).map(changeLine)).toEqual(["slide 2: added (a copy of slide 1 of the first deck)", 'slide 2 (copy of 1): text "Note" removed', 'slide 2 (copy of 1): table "Figures" row 3 of the first table removed']);
        expect(drawn(view.slides[1], "Note")).toEqual([`Note@${faded}`, "Ullamco laboris nisi|"]);
        expect(drawn(view.slides[1], "Side by side After removed outline 1")).toEqual(["Side by side After removed outline 1@1"]);
        expect(cells).toEqual(["Item", "Value", "Alpha", "One", "Bravo~", "Two~", "Charlie", "Three"]);
    });
});

describe("changeLine", () => {
    test("changeLine lists positions and sizes rounded to 2 decimals", () => {
        const slide = { a: 0, b: 0 };
        const object = { a: 0, b: 0, kind: "shape" as const, name: "Box" };

        expect(changeLine({ kind: "objectMoved", slide, object, before: { x: 48, y: 153.60000000000002 }, after: { x: 576.005, y: 153.6 } })).toBe('slide 1: shape "Box" moved (48, 153.6) -> (576.01, 153.6) px');
        expect(changeLine({ kind: "objectResized", slide, object, before: { width: 240 }, after: { width: 57.599999999999994, height: 48 } })).toBe('slide 1: shape "Box" resized 240 x auto -> 57.6 x 48 px');
    });
});

describe("npm run diff:decks", () => {
    const script = resolve(import.meta.dirname, "../packages/diff/src/cli/diffDecks.ts");

    test("exits 0 for identical decks, 1 with a summary or JSON for changed ones, 2 on invalid input", async () => {
        const directory = await mkdtemp(join(tmpdir(), "diff-decks-"));

        try {
            const before = join(directory, "before.json");
            const after = join(directory, "after.json");
            const invalid = join(directory, "invalid.json");

            await writeFile(before, JSON.stringify(deck(BASE)));
            await writeFile(after, JSON.stringify(deck([BASE[0]!, title("Incididunt ut labore"), ...BASE.slice(1)])));
            await writeFile(invalid, JSON.stringify({ ...deck(BASE), slides: [{ background: "red" }] }));
            const run = (...args: string[]) => {
                const child = spawnSync(process.execPath, ["--import", SOURCE_HOOKS, script, ...args]);

                return { exitCode: child.status, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
            };

            expect(run(before, before)).toEqual({ exitCode: 0, stdout: "The decks are identical.\n", stderr: "" });
            expect(run(before, after)).toEqual({ exitCode: 1, stdout: "slide 2: added\n1 change\n", stderr: "" });
            expect(JSON.parse(run(before, after, "--json").stdout)).toEqual([{ kind: "slideAdded", slide: 1 }]);
            // Past the 64 KB a pipe takes at once, the output is whole (#1090).
            const long = join(directory, "long.json");

            await writeFile(long, JSON.stringify(deck(Array.from({ length: 2500 }, (_, index) => title(`Slide ${index}`)))));
            // A reader that starts late: the pipe fills and the rest waits in the process.
            const added = spawnSync("sh", ["-c", '"$0" --import "$1" "$2" "$3" "$4" --json | (sleep 1; cat)', process.execPath, SOURCE_HOOKS, script, before, long]).stdout.toString();

            expect(added.length).toBeGreaterThan(65_536);
            expect(JSON.parse(added)).toHaveLength(2500);
            const failed = run(before, invalid);

            expect(failed.exitCode).toBe(2);
            expect(failed.stderr).toContain("model JSON is not a valid presentation model");
            expect(run(before).exitCode).toBe(2);
            expect(run(before, after, "--yaml").exitCode).toBe(2);
            expect(run(before, join(directory, "missing.json")).exitCode).toBe(2);
            // --ignore-whitespace: a spacing change alone is no change, a word change still is.
            const spaced = join(directory, "spaced.json");
            const edited = join(directory, "edited.json");

            await writeFile(spaced, JSON.stringify(deck([title("Lorem  ipsum\tdolor"), ...BASE.slice(1)])));
            await writeFile(edited, JSON.stringify(deck([title("Lorem  ipsum amet"), ...BASE.slice(1)])));
            expect(run(before, spaced).exitCode).toBe(1);
            expect(run(before, spaced, "--ignore-whitespace")).toEqual({ exitCode: 0, stdout: "The decks are identical.\n", stderr: "" });
            const word = run(before, edited, "--ignore-whitespace");

            expect(word.exitCode).toBe(1);
            expect(word.stdout).toContain('-"dolor"');
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }, 30_000);
});
