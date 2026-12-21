// Stable ids in the core spec (#1064): checked unique, carried into the model, the HTML and the regions, and paired by
// diffDecks().
import { describe, expect, test } from "vitest";
import { diffDecks } from "../packages/diff/src/index";
import { CoreValidationError, type DocumentSpec, shape, table, text, toHtml, toModel } from "../packages/pptxgenjs/src/core/browser";
import { toPdf } from "../packages/pptxgenjs/src/core/node";
import { parseModel } from "../packages/pptxgenjs/src/modelSchema";
import { pdfContentStreams } from "./pdfContentStreams";

/** A text box, a table with a row and cells, and a shape, each with ids. */
const SPEC: DocumentSpec = {
    version: 1,
    pageSize: "16:9",
    pages: [
        {
            objects: [
                text({ x: 1, y: 0.5, w: 6, h: 1.5 }, [{ runs: ["Title"], id: "title.text", size: 28 }, { runs: ["Second line"] }, { runs: ["Third", "\nwith a break"], id: "third" }], { id: "title", valign: "middle" }),
                table({ x: 1, y: 2.5, w: 6 }, [{ cells: [{ content: "Region", id: "head.region" }, "Sales"], id: "head" }, ["North", { content: [{ runs: ["12"], id: "north.sales.text" }], id: "north.sales" }]], { id: "sales", rowHeights: [0.5, 0.6] }),
                shape({ x: 8, y: 1, w: 1, h: 1 }, { preset: "rect" }, { fill: "#2E75B6" }, { id: "box" }),
            ],
        },
    ],
};

/** `spec` without its ids: the same JSON with every `id` field left out. */
function withoutIds(spec: DocumentSpec): DocumentSpec {
    return JSON.parse(JSON.stringify(spec, (key, value: unknown) => (key === "id" ? undefined : value))) as DocumentSpec;
}

/** The issues CoreValidationError reports for `spec`; none when it builds. */
function issuesOf(spec: unknown): readonly { path: string; message: string }[] {
    try {
        toModel(spec as DocumentSpec);
    } catch (error) {
        if (error instanceof CoreValidationError) {
            return error.issues;
        }

        throw error;
    }

    return [];
}

describe("core spec ids", () => {
    test("a duplicate id is refused with both paths, wherever it is", () => {
        const spec = {
            version: 1,
            pageSize: "16:9",
            pages: [
                { objects: [shape({ x: 0, y: 0, w: 1, h: 1 }, { preset: "rect" }, undefined, { id: "a" }), text({ x: 0, y: 1, w: 2, h: 1 }, [{ runs: ["x"], id: "a" }])] },
                { objects: [table({ x: 0, y: 0, w: 2 }, [{ cells: ["x", { content: "y", id: "b" }], id: "b" }])] },
            ],
        };

        expect(issuesOf(spec)).toEqual([
            { path: "pages[0].objects[1].content[0].id", message: 'id "a" is already used at pages[0].objects[0]' },
            { path: "pages[1].objects[0].rows[0].cells[1].id", message: 'id "b" is already used at pages[1].objects[0].rows[0]' },
        ]);
    });

    test("an id is a letter, then letters, digits, _, ., :, / or -", () => {
        const spec = (id: string) => ({ version: 1, pageSize: "16:9", pages: [{ objects: [{ kind: "shape", id, frame: { x: 0, y: 0, w: 1, h: 1 }, geometry: { preset: "rect" } }] }] });

        expect(issuesOf(spec("a-1_b.c:d/e"))).toEqual([]);
        for (const id of ["", "1a", "a b", "_a", 'a"b']) {
            expect(issuesOf(spec(id))).toEqual([{ path: "pages[0].objects[0].id", message: 'expected an id: a letter, then letters, digits, "_", ".", ":", "/" or "-"' }]);
        }
    });

    test("a row object's cells are checked at their own paths", () => {
        const spec = { version: 1, pageSize: "16:9", pages: [{ objects: [table({ x: 0, y: 0, w: 2 }, [["a", "b"], { cells: ["c", "d", "e"], id: "r" }])] }] };

        expect(issuesOf(spec)).toEqual([{ path: "pages[0].objects[0].rows[1].cells[2]", message: "ends at column 3, outside the table's 2 columns" }]);
    });

    test("ids reach the model, and the model JSON round-trips through parseModel at version 1", () => {
        const model = toModel(SPEC).value;
        const [title, sales, box] = model.slides[0]?.objects ?? [];

        expect(model.version).toBe(1);
        expect(title?.style.id).toBe("title");
        expect(title?.kind === "text" ? title.text.paragraphs.map(paragraph => paragraph.id) : []).toEqual(["title.text", undefined, "third"]);
        expect(sales?.style.id).toBe("sales");
        expect(sales?.kind === "table" ? sales.table.rows.map(row => [row.id, ...row.cells.map(cell => cell.id)]) : []).toEqual([
            ["head", "head.region", undefined],
            [undefined, undefined, "north.sales"],
        ]);
        expect(sales?.kind === "table" ? sales.table.rows[1]?.cells[1]?.text.paragraphs[0]?.id : undefined).toBe("north.sales.text");
        expect(box?.style.id).toBe("box");

        const json: unknown = JSON.parse(JSON.stringify(model));

        expect(parseModel(json)).toEqual(model);
        // A model id is held to the same pattern as the spec's.
        expect(() => parseModel(JSON.parse(JSON.stringify(model).replace('"id":"box"', '"id":"a b"')))).toThrow(/must be a core spec id/);
    });

    test("ids are written as data-spec-id, and a deck without them writes the same HTML as before", async () => {
        const html = (await toHtml(SPEC)).value.html;
        const plain = (await toHtml(withoutIds(SPEC))).value.html;
        const written = [...html.matchAll(/ data-spec-id="([^"]*)"/g)].map(match => match[1]);

        expect(written).toEqual(["title", "title.text", "third", "sales", "head", "head.region", "north.sales", "north.sales.text", "box"]);
        expect(plain).not.toContain("data-spec-id");
        // The ids add their attributes and nothing else.
        expect(html.replaceAll(/ data-spec-id="[^"]*"/g, "")).toBe(plain);
    });

    test("a paginated table keeps its id, and its rows' and cells', on every page", () => {
        const rows = [{ cells: [{ content: "Head", id: "h" }], id: "header" }];

        for (let index = 0; index < 30; index++) {
            rows.push({ cells: [{ content: `Row ${index}`, id: `c${index}` }], id: `r${index}` });
        }

        const spec: DocumentSpec = { version: 1, pageSize: "16:9", pages: [{ objects: [table({ x: 1, y: 1, w: 4 }, rows, { id: "long", paginate: { headerRows: 1 } })] }] };
        const { value: model, regions = [] } = toModel(spec, { regions: true });
        const pages = model.slides.length;
        const onPages = (id: string) => {
            const found: number[] = [];

            for (const region of regions) {
                if (region.id === id) {
                    found.push(region.page);
                }
            }

            return found;
        };

        expect(pages).toBeGreaterThan(1);
        expect(onPages("long")).toEqual(Array.from({ length: pages }, (_, page) => page));
        expect(onPages("header")).toEqual(onPages("long"));
        expect(regions.find(region => region.id === "c29")).toMatchObject({ path: "pages[0].objects[0].rows[30].cells[0]", page: pages - 1 });
        // Every row but the repeated header is on one page.
        for (let index = 0; index < 30; index++) {
            expect(onPages(`r${index}`)).toHaveLength(1);
        }
    });

    test("a layout warning names the object's id", () => {
        const spec: DocumentSpec = {
            version: 1,
            pageSize: "16:9",
            pages: [{ objects: [shape({ x: 1, y: 1, w: 2, h: 2 }, { preset: "rect" }, undefined, { id: "panel" }), shape({ x: 2, y: 2, w: 2, h: 2 }, { preset: "rect" }), text({ x: 9, y: 1, w: 2, h: 1 }, "Edge", { id: "note" })] }],
        };

        expect(toModel(spec).layoutWarnings).toEqual([
            { code: "offPage", page: 1, object: 2, id: "note" },
            { code: "overlap", page: 1, object: 1, by: 0 },
        ]);
    });

    test("regions are the model's boxes in inches, with their spec paths", () => {
        const { regions = [] } = toModel(SPEC, { regions: true });
        const byId = new Map(regions.map(region => [region.id, region]));

        expect(toModel(SPEC).regions).toBeUndefined();
        expect(byId.get("title")).toEqual({ id: "title", path: "pages[0].objects[0]", page: 0, x: 1, y: 0.5, w: 6, h: 1.5 });
        expect(byId.get("sales")).toMatchObject({ path: "pages[0].objects[1]", x: 1, y: 2.5, w: 6 });
        expect(byId.get("sales")?.h).toBeCloseTo(1.1, 9);
        expect(byId.get("head")).toMatchObject({ path: "pages[0].objects[1].rows[0]", x: 1, y: 2.5, w: 6 });
        expect(byId.get("head")?.h).toBeCloseTo(0.5, 9);
        expect(byId.get("north.sales")).toMatchObject({ path: "pages[0].objects[1].rows[1][1]", x: 4, w: 3 });
        expect(byId.get("north.sales")?.y).toBeCloseTo(3, 9);
        expect(byId.get("north.sales.text")?.path).toBe("pages[0].objects[1].rows[1][1].content[0]");
        expect(byId.get("box")).toEqual({ id: "box", path: "pages[0].objects[2]", page: 0, x: 8, y: 1, w: 1, h: 1 });
        // Paragraphs lie inside their box, in order; a line break makes a paragraph two lines tall.
        const title = byId.get("title.text");
        const third = byId.get("third");

        expect(title && third && title.y + title.h <= third.y && third.y + third.h <= 2).toBe(true);
        expect(title && third && title.x === third.x && title.w === third.w).toBe(true);
        expect((third?.h ?? 0) / (title?.h ?? 1)).toBeGreaterThan(1);
    });

    test("regions line up with where the renderer draws each paragraph's text", async () => {
        // One run per paragraph and cell, none wrapping, so each run is one text object the renderer draws at its line.
        const spec: DocumentSpec = {
            version: 1,
            pageSize: "16:9",
            pages: [
                {
                    objects: [
                        text(
                            { x: 1, y: 0.5, w: 6, h: 2 },
                            [
                                { runs: ["One"], id: "p1", size: 24 },
                                { runs: ["Two"], id: "p2", spaceBefore: 12 },
                                { runs: ["Three"], id: "p3", size: 12 },
                            ],
                            { valign: "middle" },
                        ),
                        table({ x: 1, y: 3, w: 6 }, [{ cells: [{ content: [{ runs: ["A"], id: "p4" }] }, { content: [{ runs: ["B"], id: "p5" }], valign: "bottom" }], id: "row" }], { rowHeights: [1] }),
                    ],
                },
            ],
        };
        const { value: pdf, regions = [] } = await toPdf(spec, { regions: true });
        const paragraphs = regions.filter(region => region.id.startsWith("p"));
        // Each text object's origin (`cm`, PDF points, y up from a 7.5in page) and its baseline offset (`Tm`), in inches from the top left.
        const drawn: { x: number; y: number }[] = [];

        for (const content of pdfContentStreams(pdf)) {
            for (const match of content.matchAll(/q 0\.75 0 0 -0\.75 ([\d.]+) ([\d.]+) cm [^\n]*\nBT [^\n]*?1 0 0 -1 [\d.]+ ([\d.]+) Tm/g)) {
                drawn.push({ x: Number(match[1]) / 72, y: (405 - Number(match[2])) / 72 + Number(match[3]) / 96 });
            }
        }

        expect(drawn).toHaveLength(paragraphs.length);
        for (const [index, region] of paragraphs.entries()) {
            const at = drawn[index];

            // The baseline lies inside the paragraph's line, and the text starts at its left edge.
            expect(at?.y).toBeGreaterThan(region.y);
            expect(at?.y).toBeLessThan(region.y + region.h);
            expect(at?.x).toBeCloseTo(region.x, 2);
        }
    });

    test("diffDecks pairs objects by id: objects that swap places and are rewritten are moved", () => {
        // The note and the total trade places and share no words, so without ids each frame pairs with the other object.
        const deck = (ids: boolean, noteX: number, note: string, totalX: number, total: string) =>
            toModel({
                version: 1,
                pageSize: "16:9",
                pages: [{ objects: [text({ x: noteX, y: 1, w: 3, h: 1 }, note, ids ? { id: "note" } : {}), text({ x: totalX, y: 1, w: 3, h: 1 }, total, ids ? { id: "total" } : {})] }],
            }).value;
        const moves = (ids: boolean) => {
            const moved: string[] = [];

            for (const change of diffDecks(deck(ids, 1, "Hello world", 5, "Totals for the year"), deck(ids, 5, "Goodbye moon", 1, "Sums by quarter"))) {
                if (change.kind === "objectMoved") {
                    moved.push(`${change.object.a}->${change.object.b}: ${change.before.x} -> ${change.after.x}`);
                }
            }

            return moved;
        };

        expect(moves(true)).toEqual(["0->0: 96 -> 480", "1->1: 480 -> 96"]);
        expect(moves(false)).toEqual([]);
    });

    test("diffDecks pairs rows by id: swapped and rewritten rows are moved rows", () => {
        const deck = (ids: boolean, rows: readonly [string, string][]) =>
            toModel({
                version: 1,
                pageSize: "16:9",
                pages: [
                    {
                        objects: [
                            table(
                                { x: 1, y: 1, w: 4 },
                                rows.map(([id, words]) => (ids ? { cells: [words], id } : [words])),
                            ),
                        ],
                    },
                ],
            }).value;
        const rowChanges = (ids: boolean) => {
            const kinds: string[] = [];
            const before = deck(ids, [
                ["first", "alpha one"],
                ["second", "beta two"],
            ]);
            const after = deck(ids, [
                ["second", "gamma three"],
                ["first", "delta four"],
            ]);

            for (const change of diffDecks(before, after)) {
                if (change.kind.startsWith("row")) {
                    kinds.push(change.kind);
                }
            }

            return kinds;
        };

        expect(rowChanges(true)).toEqual(["rowMoved"]);
        // Without ids the rows share no words, so each keeps its place and is rewritten.
        expect(rowChanges(false)).toEqual([]);
    });
});
