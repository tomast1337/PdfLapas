// Templates, blocks and data binding of the core spec (#1066): expandSpec() and what toModel(), toHtml() and toPdf()
// draw from it, its ids and regions, and its errors.
import { describe, expect, test } from "vitest";
import { type BlockLibrary, CoreValidationError, type DocumentInput, type DocumentSpec, expandSpec, type ExpandOptions, shape, table, text, toHtml, toModel } from "../packages/pptxgenjs/src/core/browser";
import { PuppeteerGen } from "../packages/pptxgenjs/src/html";
import { PAGE_SIZES } from "../packages/pptxgenjs/src/pageLayouts";
import type { RenderingTarget } from "../packages/pptxgenjs/src/target/index";

const TARGETS: readonly RenderingTarget[] = ["powerpoint", "libreoffice"];

const BLOCKS: BlockLibrary = {
    "disclaimer@1": { params: { region: { type: "string" } }, objects: [text({ x: 0.5, y: 4.8, w: 9, h: 0.4 }, "Old wording")] },
    "disclaimer@2": {
        params: { region: { type: "string" }, size: { type: "number", default: 9 } },
        objects: [{ kind: "text", id: "body", frame: { x: 0.5, y: 4.8, w: 9, h: 0.4 }, content: [{ runs: ["Not advice in ", { text: { param: "region" } }, "."], size: { param: "size" } }] }],
    },
    "badge@1": { params: { label: {} }, objects: [{ kind: "block", id: "inner", use: "dot@1" }, text({ x: 8, y: 0.2, w: 1.5, h: 0.4 }, { param: "label" } as never)] },
    "dot@1": { objects: [{ kind: "shape", id: "dot", frame: { x: 7.7, y: 0.3, w: 0.2, h: 0.2 }, geometry: { preset: "ellipse" } }] },
};

const DATA = {
    client: { name: "Acme", region: "Ireland" },
    rows: [
        { name: "North", total: "12" },
        { name: "South", total: "7" },
    ],
    sections: [{ title: "Summary" }, { title: "Detail" }],
};

/** Pages on a template, with slots, a repeat of rows and of pages, binds, and blocks. */
const INPUT: DocumentInput = {
    version: 1,
    pageSize: "16:9",
    templates: {
        report: {
            objects: [
                { kind: "shape", id: "band", frame: { x: 0, y: 0, w: "100%", h: 0.8 }, geometry: { preset: "rect" }, style: { fill: "#2E75B6" } },
                { kind: "slot", name: "title" },
                { kind: "text", frame: { x: 6, y: 0.2, w: 3.5, h: 0.4 }, content: [{ runs: [{ text: { bind: "client.name" } }] }], allowOverlap: true },
                { kind: "block", id: "legal", use: "disclaimer@2", params: { region: { bind: "client.region" } } },
            ],
            slots: { title: [text({ x: 0.5, y: 0.2, w: 5, h: 0.4 }, "Report", { id: "title", allowOverlap: true })] },
            background: { color: "#FAFAFA" },
            pageNumber: { frame: { x: 9, y: 5.2, w: 0.8, h: 0.3 }, style: { size: 10 }, align: "right" },
        },
    },
    pages: [
        {
            id: "cover",
            template: "report",
            slots: { title: [text({ x: 0.5, y: 0.2, w: 5, h: 0.4 }, "Cover", { allowOverlap: true })] },
            objects: [
                table({ x: 0.5, y: 1.5, w: 4 }, [["Region", "Total"], { repeat: "rows", as: "row", each: { id: "row", cells: [{ content: { bind: "row.name" } }, { content: { bind: "row.total" } }] } }] as never),
                { kind: "block", id: "badge", use: "badge@1", params: { label: "New" } },
            ],
        },
        {
            repeat: "sections",
            as: "section",
            each: { template: "report", objects: [text({ x: 0.5, y: 1.5, w: 6, h: 1 }, [{ runs: [{ text: { bind: "section.title" } }], bullet: { type: "bullet" } }] as never)] },
        },
    ],
};

/** The plain spec INPUT stands for, written out by hand. */
function expanded(): DocumentSpec {
    const band = (page: string) => ({ kind: "shape", id: `${page}/band`, frame: { x: 0, y: 0, w: "100%", h: 0.8 }, geometry: { preset: "rect" }, style: { fill: "#2E75B6" } }) as const;
    const client = text({ x: 6, y: 0.2, w: 3.5, h: 0.4 }, [{ runs: [{ text: "Acme" }] }], { allowOverlap: true });
    const legal = (page: string) => text({ x: 0.5, y: 4.8, w: 9, h: 0.4 }, [{ runs: ["Not advice in ", { text: "Ireland" }, "."], size: 9 }], { id: `${page}/legal/body` });
    const furniture = { background: { color: "#FAFAFA" }, pageNumber: { frame: { x: 9, y: 5.2, w: 0.8, h: 0.3 }, style: { size: 10 }, align: "right" } } as const;
    const section = (index: number, title: string) => ({
        ...furniture,
        objects: [
            band(`page${index}`),
            text({ x: 0.5, y: 0.2, w: 5, h: 0.4 }, "Report", { id: `page${index}/title`, allowOverlap: true }),
            client,
            legal(`page${index}`),
            text({ x: 0.5, y: 1.5, w: 6, h: 1 }, [{ runs: [{ text: title }], bullet: { type: "bullet" } }]),
        ],
    });

    return {
        version: 1,
        pageSize: "16:9",
        pages: [
            {
                id: "cover",
                ...furniture,
                objects: [
                    band("cover"),
                    text({ x: 0.5, y: 0.2, w: 5, h: 0.4 }, "Cover", { allowOverlap: true }),
                    client,
                    legal("cover"),
                    table({ x: 0.5, y: 1.5, w: 4 }, [["Region", "Total"], { id: "row/0", cells: [{ content: "North" }, { content: "12" }] }, { id: "row/1", cells: [{ content: "South" }, { content: "7" }] }]),
                    shape({ x: 7.7, y: 0.3, w: 0.2, h: 0.2 }, { preset: "ellipse" }, undefined, { id: "badge/inner/dot" }),
                    text({ x: 8, y: 0.2, w: 1.5, h: 0.4 }, "New"),
                ],
            },
            section(1, "Summary"),
            section(2, "Detail"),
        ],
    };
}

const OPTIONS: ExpandOptions = { data: DATA, blocks: BLOCKS };

function deepFreeze<T>(value: T): T {
    if (typeof value === "object" && value !== null) {
        for (const child of Object.values(value)) {
            deepFreeze(child);
        }

        Object.freeze(value);
    }

    return value;
}

/** The issues expandSpec() throws for `input`, which must be invalid. */
function issuesOf(input: unknown, options: ExpandOptions = OPTIONS): { path: string; message: string }[] {
    try {
        // `as`: the point is to pass what the types refuse.
        expandSpec(input as DocumentInput, options);
    } catch (error) {
        expect(error).toBeInstanceOf(CoreValidationError);

        return [...(error as CoreValidationError).issues];
    }

    throw new Error("expandSpec() accepted an invalid document");
}

/** A one-page document holding `objects`. */
const page = (objects: unknown[], extra: object = {}): unknown => ({ version: 1, pageSize: "16:9", pages: [{ objects }], ...extra });

describe("core spec expansion", () => {
    test("expandSpec gives the spec a document stands for: templates, slots, repeats, binds and blocks", () => {
        expect(expandSpec(INPUT, OPTIONS)).toEqual(expandSpec(expanded()));
    });

    test.each(TARGETS)("a document draws the model and HTML of the spec it stands for (%s)", async target => {
        expect(toModel(INPUT, { ...OPTIONS, target }).value).toEqual(toModel(expanded(), { target }).value);
        expect((await toHtml(INPUT, { ...OPTIONS, target })).value.html).toBe((await toHtml(expanded(), { target })).value.html);
    });

    test("is pure: the input, data and blocks are not modified, and the same input gives the same spec", () => {
        const input = deepFreeze(structuredClone(INPUT));
        const options = deepFreeze(structuredClone(OPTIONS));
        const first = expandSpec(input, options);

        expect(expandSpec(input, options)).toEqual(first);
        expect(input).toEqual(INPUT);
        expect(options).toEqual(OPTIONS);
        // Nothing of the result is shared with the input or the data.
        (first.pages[0]!.objects[0] as { frame: { x: number } }).frame.x = 3;
        expect(expandSpec(input, options).pages[0]!.objects[0]).toMatchObject({ frame: { x: 0 } });
    });

    test("a template's objects are drawn under the page's, and its page number over everything", () => {
        const { slides } = toModel(INPUT, OPTIONS).value;
        const kinds: string[] = [];

        for (const object of slides[0]!.objects) {
            kinds.push(object.kind === "text" ? `text:${object.text.paragraphs[0]!.runs.map(run => run.text).join("")}` : object.kind);
        }

        expect(kinds).toEqual(["shape", "text:Cover", "text:Acme", "text:Not advice in Ireland.", "table", "shape", "text:New", "text:1"]);
        expect(
            slides.map(slide => {
                const last = slide.objects.at(-1);

                return last?.kind === "text" ? last.text.paragraphs[0]!.runs[0]!.text : undefined;
            }),
        ).toEqual(["1", "2", "3"]);
    });

    test("regions report the expanded ids, at their paths in the expanded spec", () => {
        const { regions = [] } = toModel(INPUT, { ...OPTIONS, regions: true });
        const ids = regions.map(region => `${region.id} ${region.path} ${region.page}`);

        expect(ids).toEqual([
            "cover/band pages[0].objects[0] 0",
            "cover/legal/body pages[0].objects[3] 0",
            "row/0 pages[0].objects[4].rows[1] 0",
            "row/1 pages[0].objects[4].rows[2] 0",
            "badge/inner/dot pages[0].objects[5] 0",
            "page1/band pages[1].objects[0] 1",
            "page1/title pages[1].objects[1] 1",
            "page1/legal/body pages[1].objects[3] 1",
            "page2/band pages[2].objects[0] 2",
            "page2/title pages[2].objects[1] 2",
            "page2/legal/body pages[2].objects[3] 2",
        ]);
    });

    test.each(TARGETS)("a page number gives the compatibility layer's model and HTML for slideNumber (%s)", async target => {
        const spec: DocumentSpec = {
            version: 1,
            pageSize: "16:9",
            pages: [{ objects: [], pageNumber: { frame: { x: 9, y: 5, w: 0.8, h: 0.4 }, style: { font: "Arial", color: "#FF0000", bold: true }, align: "center", valign: "middle", inset: [1, 2, 3, 4] } }, { objects: [] }],
        };
        const deck = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { target });

        deck.addSlide().slideNumber = { x: 9, y: 5, w: 0.8, h: 0.4, fontFace: "Arial", fontSize: 18, color: "FF0000", bold: true, align: "center", valign: "middle", margin: [1, 2, 3, 4] };
        deck.addSlide();
        expect(toModel(spec, { target }).value).toEqual(deck.getModel());
        expect((await toHtml(spec, { target })).value.html).toBe((await deck.toHtml()).html);
    });

    test("a page number's format counts the pages a paginated table adds", async () => {
        const rows: string[][] = [];

        for (let index = 0; index < 40; index++) {
            rows.push([`Row ${index}`]);
        }

        const pageNumber = { frame: { x: 8, y: 5.2, w: 1.5, h: 0.3 }, format: "Page {page} of {pages}" };
        const spec: DocumentSpec = {
            version: 1,
            pageSize: "16:9",
            pages: [
                { objects: [table({ x: 0.5, y: 0.5, w: 4 }, rows, { paginate: {} })], pageNumber },
                { objects: [], pageNumber },
            ],
        };
        const model = toModel(spec).value;
        const count = model.slides.length;
        const last = model.slides[count - 1]!.objects.at(-1);

        expect(count).toBeGreaterThan(2);
        expect(JSON.stringify(model.slides[0]!.objects.at(-1))).toContain(`"Page 1 of ${count}"`);
        expect(JSON.stringify(last)).toContain(`"Page ${count} of ${count}"`);
        expect((await toHtml(spec)).value.html).toContain(`Page ${count} of ${count}`);
    });

    describe("templates", () => {
        const template = (extra: object = {}) => ({ objects: [{ kind: "slot", name: "body" }], slots: { body: [text({ x: 0, y: 0, w: 1, h: 1 }, "Default")] }, ...extra });

        test("a slot the page leaves out draws its default; a page's own background and page number replace the template's", () => {
            const spec = expandSpec({
                version: 1,
                pageSize: "16:9",
                templates: { plain: { ...template(), background: { color: "#000000" } } },
                pages: [
                    { template: "plain", background: { color: "#FFFFFF" } },
                    { template: "plain", slots: { body: [] } },
                ],
            } as DocumentInput);

            expect(spec.pages).toEqual([
                { background: { color: "#FFFFFF" }, objects: [text({ x: 0, y: 0, w: 1, h: 1 }, "Default")] },
                { background: { color: "#000000" }, objects: [] },
            ]);
        });

        test.each([
            ["an unknown template", { template: "nope" }, {}, "pages[0].template", 'no template "nope"; the document has "plain"'],
            ["an unknown slot", { template: "plain", slots: { head: [] } }, {}, "pages[0].slots.head", 'template plain has no slot "head"; it has "body"'],
            ["slots without a template", { objects: [], slots: { body: [] } }, {}, "pages[0].slots", "this page has no template"],
            ["a default for no slot", { template: "plain" }, { slots: { body: [], foot: [] } }, "templates.plain.slots.foot", 'no { kind: "slot", name: "foot" }'],
            [
                "a slot twice",
                { template: "plain" },
                {
                    objects: [
                        { kind: "slot", name: "body" },
                        { kind: "slot", name: "body" },
                    ],
                },
                "templates.plain.objects[1].name",
                "already in the template",
            ],
            ["an unknown template key", { template: "plain" }, { colour: "#000000" }, "templates.plain.colour", 'Unrecognized key: "colour"'],
        ])("refuses %s", (_name, pageInput, templateExtra, path, message) => {
            const issues = issuesOf({ version: 1, pageSize: "16:9", templates: { plain: template(templateExtra) }, pages: [pageInput] });

            expect(issues).toContainEqual({ path, message: expect.stringContaining(message) });
        });

        test("an unknown template of a repeated page is named once, not dropped for repeating (#1151)", () => {
            const issues = issuesOf({ version: 1, pageSize: "16:9", pages: [{ repeat: "rows", each: { template: "plain", objects: [] } }] }, { data: { rows: [{ label: "" }, { label: "" }] } });

            expect(issues).toEqual([{ path: "pages[0].each.template", message: 'no template "plain"; the document has none' }]);
        });

        test("a problem in a template's object is named once, in the template", () => {
            const issues = issuesOf({ version: 1, pageSize: "16:9", templates: { plain: { objects: [{ kind: "shape", frame: { x: 0, y: 0, w: -1, h: 1 }, geometry: { preset: "rect" } }] } }, pages: [{ template: "plain" }, { template: "plain" }] });

            expect(issues).toEqual([{ path: "templates.plain.objects[0].frame.w", message: expect.stringContaining("expected inches") }]);
        });

        test("a page's own objects keep their paths in errors", () => {
            const issues = issuesOf({ version: 1, pageSize: "16:9", templates: { plain: template() }, pages: [{ template: "plain", objects: [{ kind: "shape", frame: { x: 0, y: 0, w: 1, h: 1 }, geometry: { preset: "blob" } }] }] });

            expect(issues).toEqual([{ path: "pages[0].objects[0].geometry.preset", message: expect.stringContaining("preset shape name") }]);
        });

        test("ids of a template's nodes start with the page's id, or its place; two pages' ids do not clash", () => {
            const input = { version: 1, pageSize: "16:9", templates: { plain: { objects: [shape({ x: 0, y: 0, w: 1, h: 1 }, { preset: "rect" }, undefined, { id: "logo" })] } }, pages: [{ id: "first", template: "plain" }, { template: "plain" }] };
            const ids: unknown[] = [];

            for (const { objects } of expandSpec(input as DocumentInput).pages) {
                ids.push(objects[0]?.id);
            }

            expect(ids).toEqual(["first/logo", "page1/logo"]);
        });
    });

    describe("blocks", () => {
        test.each([
            ["an unknown block", { kind: "block", use: "nope@1" }, "pages[0].objects[0].use", 'no block nope in the "blocks" option'],
            ["an unknown version", { kind: "block", use: "disclaimer@3", params: { region: "x" } }, "pages[0].objects[0].use", 'block disclaimer has no version 3; the "blocks" option has versions 1, 2'],
            ["a name without a version", { kind: "block", use: "disclaimer" }, "pages[0].objects[0].use", '"name@version"'],
            ["an unknown parameter", { kind: "block", id: "a", use: "disclaimer@2", params: { region: "x", colour: "red" } }, "pages[0].objects[0].params.colour", 'block disclaimer@2 has no parameter "colour"; it has "region", "size"'],
            ["a missing parameter", { kind: "block", id: "a", use: "disclaimer@2" }, "pages[0].objects[0].params", 'block disclaimer@2 needs the parameter "region"'],
            ["a parameter of the wrong type", { kind: "block", id: "a", use: "disclaimer@2", params: { region: 3 } }, "pages[0].objects[0].params.region", 'block disclaimer@2 takes a string as "region"'],
            ["a bound parameter of the wrong type", { kind: "block", id: "a", use: "disclaimer@2", params: { region: { bind: "rows" } } }, "pages[0].objects[0].params.region", "takes a string"],
            ["a block with ids used without an id", { kind: "block", use: "disclaimer@2", params: { region: "x" } }, "pages[0].objects[0]", "give the use an id"],
            ["an unknown key on a use", { kind: "block", use: "disclaimer@1", params: { region: "x" }, frame: {} }, "pages[0].objects[0].frame", "Unrecognized key"],
        ])("refuses %s", (_name, use, path, message) => {
            expect(issuesOf(page([use]))).toContainEqual({ path, message: expect.stringContaining(message) });
        });

        test("a problem inside a block names the use and the block", () => {
            const blocks: BlockLibrary = { "bad@1": { objects: [{ kind: "shape", frame: { x: 0, y: 0, w: 1, h: 1 }, geometry: { preset: "blob" } }] } };

            expect(issuesOf(page([text({ x: 0, y: 0, w: 1, h: 1 }, "a"), { kind: "block", use: "bad@1" }]), { blocks })).toEqual([{ path: "pages[0].objects[1] > bad@1 > objects[0].geometry.preset", message: expect.stringContaining("preset shape name") }]);
        });

        test("a block reads only its parameters, not data, and a parameter only in a block", () => {
            const blocks: BlockLibrary = { "reads@1": { objects: [text({ x: 0, y: 0, w: 1, h: 1 }, { bind: "client.name" } as never)] } };

            expect(issuesOf(page([{ kind: "block", use: "reads@1" }]), { blocks, data: DATA })).toEqual([{ path: "pages[0].objects[0] > reads@1 > objects[0].content", message: expect.stringContaining("reads only its parameters") }]);
            expect(issuesOf(page([text({ x: 0, y: 0, w: 1, h: 1 }, { param: "x" } as never)]))).toEqual([{ path: "pages[0].objects[0].content", message: expect.stringContaining("only in a block's objects") }]);
        });

        test("a block that uses itself is refused, not expanded forever", () => {
            const blocks: BlockLibrary = { "loop@1": { objects: [{ kind: "block", use: "loop@1" }] } };

            expect(issuesOf(page([{ kind: "block", use: "loop@1" }]), { blocks })[0]?.message).toContain("does a block use itself?");
        });

        test("a block per item of a repeat", () => {
            const spec = expandSpec(page([{ repeat: "rows", each: { kind: "block", id: "legal", use: "disclaimer@2", params: { region: { bind: "item.name" } } } }]) as DocumentInput, OPTIONS);
            const ids: unknown[] = [];

            for (const object of spec.pages[0]!.objects) {
                ids.push([object.id, object.kind === "text" && typeof object.content !== "string" ? object.content[0]!.runs[1] : undefined]);
            }

            expect(ids).toEqual([
                ["legal/0/body", { text: "North" }],
                ["legal/1/body", { text: "South" }],
            ]);
        });

        test("a parameter named id keeps its value; only the use's own id is scoped", () => {
            const blocks: BlockLibrary = { "label@1": { params: { id: { type: "string" } }, objects: [text({ x: 0, y: 0, w: 1, h: 1 }, [{ runs: [{ param: "id" }] }] as never)] } };
            const spec = expandSpec(page([{ repeat: "rows", each: { kind: "block", id: "b", use: "label@1", params: { id: "INV-42" } } }]) as DocumentInput, { data: { rows: [1, 2] }, blocks });
            const runs: unknown[] = [];

            for (const object of spec.pages[0]!.objects) {
                runs.push(object.kind === "text" && typeof object.content !== "string" ? object.content[0]!.runs[0] : undefined);
            }

            expect(runs).toEqual(["INV-42", "INV-42"]);
        });

        test("an id from a parameter is named where the block is used, so a repeat keeps it unique; the parameter keeps its value (#1138)", () => {
            const blocks: BlockLibrary = { "label@1": { params: { id: { type: "string" } }, objects: [{ ...text({ x: 0, y: 0, w: 1, h: 1 }, [{ runs: [{ param: "id" }] }] as never), id: { param: "id" } } as never] } };
            const spec = expandSpec(page([{ repeat: "rows", each: { kind: "block", id: "b", use: "label@1", params: { id: "item" } } }]) as DocumentInput, { data: { rows: [1, 2] }, blocks });
            const ids: unknown[] = [];
            const runs: unknown[] = [];

            for (const object of spec.pages[0]!.objects) {
                ids.push(object.id);
                runs.push(object.kind === "text" && typeof object.content !== "string" ? object.content[0]!.runs[0] : undefined);
            }

            expect(ids).toEqual(["item/0", "item/1"]);
            expect(runs).toEqual(["item", "item"]);
        });
    });

    describe("binding", () => {
        const bound = (path: string, data: unknown): unknown => {
            const spec = expandSpec(page([text({ x: 0, y: 0, w: 1, h: 1 }, [{ runs: [{ text: { bind: path } }] }] as never)]) as DocumentInput, { data });
            const [object] = spec.pages[0]!.objects;

            return object?.kind === "text" && typeof object.content !== "string" ? object.content[0]!.runs[0] : undefined;
        };

        test("reads keys and list indexes", () => {
            expect(bound("client.name", DATA)).toEqual({ text: "Acme" });
            expect(bound("rows[1].total", DATA)).toEqual({ text: "7" });
            expect(bound("grid[1][0]", { grid: [["a"], ["b"]] })).toEqual({ text: "b" });
        });

        test("repeats paragraphs, runs and objects, and nested repeats read the outer item", () => {
            const input = page([
                {
                    repeat: "sections",
                    as: "section",
                    each: text({ x: 0, y: 0, w: 1, h: 1 }, [{ repeat: "rows", as: "row", each: { runs: [{ text: { bind: "section.title" } }, ": ", { text: { bind: "row.name" } }] } }] as never, { allowOverlap: true }),
                },
            ]);
            const contents: unknown[] = [];

            for (const object of expandSpec(input as DocumentInput, OPTIONS).pages[0]!.objects) {
                contents.push(object.kind === "text" ? object.content : undefined);
            }

            expect(contents).toEqual([
                [{ runs: [{ text: "Summary" }, ": ", { text: "North" }] }, { runs: [{ text: "Summary" }, ": ", { text: "South" }] }],
                [{ runs: [{ text: "Detail" }, ": ", { text: "North" }] }, { runs: [{ text: "Detail" }, ": ", { text: "South" }] }],
            ]);
        });

        test("a repeat of nodes stamps each of them per item, in order, rows included", () => {
            const input = page([
                {
                    repeat: "rows",
                    as: "row",
                    nodes: [
                        text({ x: 0, y: 0, w: 1, h: 1 }, [{ runs: [{ text: { bind: "row.name" } }] }] as never, { id: "name", allowOverlap: true }),
                        { repeat: "sections", nodes: [text({ x: 0, y: 0, w: 1, h: 1 }, [{ runs: [{ text: { bind: "item.title" } }] }] as never, { allowOverlap: true })] },
                    ],
                },
                table({ x: 2, y: 0, w: 1 }, [{ repeat: "rows", as: "row", nodes: [[{ content: { bind: "row.name" } }], [{ content: { bind: "row.total" } }]] }] as never),
            ]);
            const objects = expandSpec(input as DocumentInput, OPTIONS).pages[0]!.objects;
            const contents: unknown[] = [];

            for (const object of objects) {
                contents.push(object.kind === "text" ? [object.id, object.content] : object.kind === "table" ? object.rows : undefined);
            }

            expect(contents).toEqual([
                ["name/0", [{ runs: [{ text: "North" }] }]],
                [undefined, [{ runs: [{ text: "Summary" }] }]],
                [undefined, [{ runs: [{ text: "Detail" }] }]],
                ["name/1", [{ runs: [{ text: "South" }] }]],
                [undefined, [{ runs: [{ text: "Summary" }] }]],
                [undefined, [{ runs: [{ text: "Detail" }] }]],
                [[{ content: "North" }], [{ content: "12" }], [{ content: "South" }], [{ content: "7" }]],
            ]);
        });

        test("an image source and a cell's content are bound", () => {
            const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
            const spec = expandSpec(page([{ kind: "image", frame: { x: 0, y: 0, w: 1, h: 1 }, source: { data: { bind: "logo" } } }, table({ x: 2, y: 0, w: 1 }, [[{ content: { bind: "logo" } }]] as never)]) as DocumentInput, { data: { logo: PNG } });

            expect(spec.pages[0]!.objects).toMatchObject([{ source: { data: PNG } }, { rows: [[{ content: PNG }]] }]);
        });

        test.each([
            ["a missing key", "client.phone", DATA, 'no data at "client.phone": "client" has no key "phone"'],
            ["a missing item", "rows[5].name", DATA, 'no data at "rows[5].name": "rows" has no item 5'],
            ["no data at all", "client.name", undefined, 'no "data" option was given'],
            ["an expression", "rows.length > 1", DATA, "is not a data path"],
            ["a list's length", "rows.length", DATA, '"rows" has no key "length"'],
            ["__proto__", "__proto__.polluted", DATA, 'reads "__proto__", which is not data'],
            ["constructor", "client.constructor", DATA, 'reads "constructor", which is not data'],
            ["an inherited key", "client.toString", DATA, '"client" has no key "toString"'],
            ["a value that is not JSON", "when", { when: new Date(0) }, "is not a JSON value"],
            ["a key of a class instance", "map.size", { map: new Map() }, '"map" has no key "size"'],
        ])("refuses %s, naming the spec path and the data path", (_name, path, data, message) => {
            const input = page([text({ x: 0, y: 0, w: 1, h: 1 }, [{ runs: [{ text: { bind: path } }] }] as never)]);

            expect(issuesOf(input, data === undefined ? {} : { data })).toEqual([{ path: "pages[0].objects[0].content[0].runs[0].text", message: expect.stringContaining(message) }]);
        });

        test("a data key named __proto__ sets no prototype and is not read", () => {
            const data = JSON.parse('{"__proto__": {"name": "polluted"}, "client": {"name": "Acme"}}') as unknown;
            const input = page([text({ x: 0, y: 0, w: 1, h: 1 }, [{ runs: [{ text: { bind: "client.name" } }] }] as never)]);

            expect(expandSpec(input as DocumentInput, { data }).pages[0]!.objects[0]).toMatchObject({ content: [{ runs: [{ text: "Acme" }] }] });
            expect(({} as { name?: string }).name).toBeUndefined();
        });

        test("a bound value of the wrong type names its data path", () => {
            const input = page([text({ x: 0, y: 0, w: 1, h: 1 }, [{ runs: [{ text: { bind: "rows" } }] }] as never)]);

            expect(issuesOf(input)).toEqual([{ path: 'pages[0].objects[0].content[0].runs[0].text (data "rows")', message: expect.stringContaining("expected string") }]);
        });

        test.each([
            ["a repeat of what is not a list", { repeat: "client", each: shape({ x: 0, y: 0, w: 1, h: 1 }, { preset: "rect" }) }, "pages[0].objects[0].repeat", 'the data at "client" is not a list'],
            ["a repeat of missing data", { repeat: "nope", each: shape({ x: 0, y: 0, w: 1, h: 1 }, { preset: "rect" }) }, "pages[0].objects[0].repeat", 'data has no key "nope"'],
            ["a repeat without each", { repeat: "rows" }, "pages[0].objects[0].each", "what to repeat"],
            ["a repeat with each and nodes", { repeat: "rows", each: {}, nodes: [] }, "pages[0].objects[0].each", "not both"],
            ["a repeat whose nodes are not a list", { repeat: "rows", nodes: {} }, "pages[0].objects[0].nodes", "a list of the nodes"],
            ["a repeat named __proto__", { repeat: "rows", as: "__proto__", each: {} }, "pages[0].objects[0].as", "expected a name"],
            ["an unknown key on a repeat", { repeat: "rows", each: shape({ x: 0, y: 0, w: 1, h: 1 }, { preset: "rect" }), where: "x" }, "pages[0].objects[0].where", "Unrecognized key"],
        ])("refuses %s", (_name, object, path, message) => {
            expect(issuesOf(page([object]))).toContainEqual({ path, message: expect.stringContaining(message) });
        });

        test("ids inside a repeat end with the item's index; a bound id is used as it is", () => {
            const input = page([
                { repeat: "rows", each: shape({ x: 0, y: 0, w: 1, h: 1 }, { preset: "rect" }, undefined, { id: "cell", allowOverlap: true }) },
                { repeat: "rows", each: { ...shape({ x: 0, y: 0, w: 1, h: 1 }, { preset: "rect" }, undefined, { allowOverlap: true }), id: { bind: "item.name" } } },
            ]);
            const ids: unknown[] = [];

            for (const object of expandSpec(input as DocumentInput, OPTIONS).pages[0]!.objects) {
                ids.push(object.id);
            }

            expect(ids).toEqual(["cell/0", "cell/1", "North", "South"]);
        });

        test("component props are the component's own and never bound", () => {
            const input = page([{ kind: "component", frame: { x: 0, y: 0, w: 1, h: 1 }, component: { type: "badge", version: 1, props: { bind: "client.name" } } }]);

            expect(expandSpec(input as DocumentInput).pages[0]!.objects[0]).toMatchObject({ component: { props: { bind: "client.name" } } });
        });
    });
});
