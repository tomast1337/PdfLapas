// The experimental core spec API (#459, phases 1 to 3): validation, inheritance, and equivalence with the compatibility layer.
import { describe, expect, test } from "vitest";
import type PptxGenJS from "pptxgenjs";
import { resolve } from "node:path";
import * as esbuild from "esbuild";
import { createElement } from "react";
import { z } from "zod";
import { component, CORE_DEFAULTS, type CoreOptions, CoreValidationError, type DocumentSpec, image, shape, svg, table, text, toHtml, toModel } from "../packages/pptxgenjs/src/core/browser";
import { toHtml as nodeToHtml, toModel as nodeToModel } from "../packages/pptxgenjs/src/core/node";
import { type ComponentDefinition, modelToHtml, parseModel, PuppeteerGen } from "../packages/pptxgenjs/src/html";
import { registerReactComponent } from "../packages/react/src/index";
import { ComponentRegistry } from "../packages/pptxgenjs/src/components/registry";
import { PAGE_SIZES } from "../packages/pptxgenjs/src/pageLayouts";
import type { RenderingTarget } from "../packages/pptxgenjs/src/target/index";

const TARGETS: readonly RenderingTarget[] = ["powerpoint", "libreoffice"];

/** Two pages: rich text in explicit paragraphs, a soft break, a filled box, and three shapes. */
const SPEC: DocumentSpec = {
    version: 1,
    pageSize: "16:9",
    pages: [
        {
            objects: [
                text(
                    { x: 1, y: 0.5, w: 8, h: 1.5 },
                    [
                        { runs: ["Quarterly ", { text: "results", bold: true }], size: 32, align: "center" },
                        { runs: [{ text: "red", color: "#FF0000", underline: true }, " and ", { text: "struck\nnext line", strike: "single" }], lineSpacing: { multiple: 1.5 }, spaceBefore: 6 },
                        { runs: [""] },
                        { runs: ["x", { text: "2", baseline: "super" }, " ", { text: "link", link: { url: "https://example.com" } }], align: "right" },
                    ],
                    { style: { font: "Arial", size: 14 }, inset: [4, 8, 4, 8], box: { fill: "#EEEEEE", line: { color: "#333333", width: 1, dash: "dash" } } },
                ),
                shape({ x: 1, y: 2.5, w: 3, h: 2 }, { preset: "roundRect" }, { fill: "#2E75B6" }),
            ],
        },
        {
            objects: [shape({ x: "50%", y: "50%", w: "20%", h: 1, rotate: 30, flipH: true }, { preset: "ellipse" }, { line: { color: "#000000", width: 2 } }), text({ x: 0.5, y: 0.5, w: 4, h: 1 }, "One\nTwo", { valign: "middle", wrap: false })],
        },
    ],
};

/** The same document through the PptxGenJS-compatible API, leaving to PptxGenJS what it draws the same by default. */
function compatDeck(target: RenderingTarget): PuppeteerGen {
    const deck = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { target });
    const first = deck.addSlide();
    const body = { fontFace: "Arial", fontSize: 14 };

    first.addText(
        [
            { text: "Quarterly ", options: { ...body, fontSize: 32, align: "center" } },
            { text: "results", options: { ...body, fontSize: 32, align: "center", bold: true, breakLine: true } },
            { text: "red", options: { ...body, align: "left", lineSpacingMultiple: 1.5, paraSpaceBefore: 6, color: "FF0000", underline: { style: "sng" } } },
            { text: " and ", options: { ...body, align: "left", lineSpacingMultiple: 1.5, paraSpaceBefore: 6 } },
            { text: "struck", options: { ...body, align: "left", lineSpacingMultiple: 1.5, paraSpaceBefore: 6, strike: "sngStrike" } },
            { text: "next line", options: { ...body, align: "left", lineSpacingMultiple: 1.5, paraSpaceBefore: 6, strike: "sngStrike", softBreakBefore: true, breakLine: true } },
            { text: "", options: { ...body, align: "left", breakLine: true } },
            { text: "x", options: { ...body, align: "right" } },
            { text: "2", options: { ...body, align: "right", superscript: true } },
            { text: " ", options: { ...body, align: "right" } },
            // A link keeps the colour and underline it inherits in core; PptxGenJS gives a link without them the hyperlink style.
            { text: "link", options: { ...body, align: "right", color: "000000", underline: { style: "none" }, hyperlink: { url: "https://example.com" } } },
        ],
        { x: 1, y: 0.5, w: 8, h: 1.5, ...body, valign: "top", margin: [8, 8, 4, 4], fill: { color: "EEEEEE" }, line: { color: "333333", width: 1, dashType: "dash" } },
    );
    first.addShape("roundRect", { x: 1, y: 2.5, w: 3, h: 2, fill: { color: "2E75B6" } });
    const second = deck.addSlide();

    second.addShape("ellipse", { x: "50%", y: "50%", w: "20%", h: 1, rotate: 30, flipH: true, line: { color: "000000", width: 2 } });
    second.addText(
        [
            { text: "One", options: { breakLine: true } },
            { text: "Two", options: {} },
        ],
        // PptxGenJS's 0.05in and 0.1in inset as points: the same inset, without a 1e-15px difference from converting inches.
        { x: 0.5, y: 0.5, w: 4, h: 1, fontFace: "Calibri", fontSize: 18, valign: "middle", wrap: false, margin: [7.2, 7.2, 3.6, 3.6] },
    );

    return deck;
}

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const LONG_ROWS = Array.from({ length: 24 }, (_, index) => [`Row ${index + 1}`, `Value ${index + 1}`]);

/** Images in every sizing, and tables: spans, borders, insets, and one that paginates with a repeated header. */
const MEDIA_SPEC: DocumentSpec = {
    version: 1,
    pageSize: "16:9",
    pages: [
        {
            objects: [
                image({ x: 0.5, y: 0.5, w: 2, h: 1.5 }, { data: PNG }),
                image({ x: 3, y: 0.5, w: 2, h: 1.5, rotate: 15, flipV: true }, { data: PNG }, { sizing: { type: "contain", w: 4, h: 2 }, transparency: 40, altText: "Logo", link: { url: "https://example.com" } }),
                image({ x: "60%", y: 0.5, w: 2, h: 2 }, { data: PNG }, { sizing: { type: "cover", w: 1, h: 2 } }),
                image({ x: 0.5, y: 3, w: 1.5, h: 1 }, { data: PNG }, { sizing: { type: "crop", w: 3, h: 2, x: 0.5, y: 0.25 } }),
            ],
        },
        {
            objects: [
                table(
                    { x: 0.5, y: 0.5, w: 6 },
                    [
                        [
                            { content: "Region", colspan: 2, bold: true, fill: "#DDDDDD" },
                            { content: "Q1", align: "right" },
                        ],
                        [{ content: "North", rowspan: 2 }, "a", "12"],
                        ["b", { content: [{ runs: ["1", { text: "3", color: "#FF0000" }] }] }],
                    ],
                    { style: { font: "Arial", size: 12, border: { color: "#999999", width: 1 } }, rowHeights: [0.5, 0.4, 0.4] },
                ),
                table({ x: 0.5, y: 3, w: "50%", h: 1 }, [
                    [
                        { content: "x", border: { top: { color: "#FF0000", width: 2, dash: "sysDash" }, bottom: { color: "#0000FF", width: 1 } }, inset: [2, 4, 2, 4], valign: "middle" },
                        { content: "y", inset: 0 },
                    ],
                ]),
            ],
        },
        { objects: [table({ x: 0.5, y: 4 }, [["Name", "Value"], ...LONG_ROWS], { columns: [2, 2.5], style: { size: 14 }, paginate: { headerRows: 1 } })] },
    ],
};

/** The same images and tables through the PptxGenJS-compatible API, cell options inherited from the table. */
function compatMediaDeck(target: RenderingTarget): PuppeteerGen {
    const deck = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { target });
    const first = deck.addSlide();

    first.addImage({ data: PNG, x: 0.5, y: 0.5, w: 2, h: 1.5 });
    first.addImage({ data: PNG, x: 3, y: 0.5, w: 4, h: 2, rotate: 15, flipV: true, sizing: { type: "contain", w: 2, h: 1.5 }, transparency: 40, altText: "Logo", hyperlink: { url: "https://example.com" } });
    first.addImage({ data: PNG, x: "60%", y: 0.5, w: 1, h: 2, sizing: { type: "cover", w: 2, h: 2 } });
    first.addImage({ data: PNG, x: 0.5, y: 3, w: 3, h: 2, sizing: { type: "crop", w: 1.5, h: 1, x: 0.5, y: 0.25 } });
    const second = deck.addSlide();
    // Core's cell defaults: Calibri 18pt black, top-aligned, PowerPoint's Normal inset in points.
    const cell: PptxGenJS.TableProps & PptxGenJS.TableCellProps = { fontFace: "Calibri", fontSize: 18, color: "000000", valign: "top", margin: [3.6, 7.2, 3.6, 7.2] };

    second.addTable(
        [
            [
                { text: "Region", options: { colspan: 2, bold: true, fill: { color: "DDDDDD" } } },
                { text: "Q1", options: { align: "right" } },
            ],
            [{ text: "North", options: { rowspan: 2 } }, { text: "a" }, { text: "12" }],
            [{ text: "b" }, { text: [{ text: "1" }, { text: "3", options: { color: "FF0000" } }] }],
        ],
        { ...cell, x: 0.5, y: 0.5, colW: [2, 2, 2], rowH: [0.5, 0.4, 0.4], fontFace: "Arial", fontSize: 12, border: { type: "solid", color: "999999", pt: 1 } },
    );
    second.addTable(
        [
            [
                {
                    text: "x",
                    options: { valign: "middle", margin: [2, 4, 2, 4], border: [{ type: "dash", color: "FF0000", pt: 2 }, { type: "none" }, { type: "solid", color: "0000FF", pt: 1 }, { type: "none" }] },
                },
                { text: "y", options: { margin: [0, 0, 0, 0] } },
            ],
        ],
        { ...cell, x: 0.5, y: 3, colW: [2.5, 2.5], rowH: [1] },
    );
    // autoPage reads a table-level margin as inches whatever its size, so each cell gives its own.
    deck.addSlide().addTable(
        [["Name", "Value"], ...LONG_ROWS].map(row => row.map(value => ({ text: value, options: { margin: cell.margin } }))),
        { ...cell, fontSize: 14, x: 0.5, y: 4, colW: [2, 2.5], autoPage: true, autoPageRepeatHeader: true, autoPageHeaderRows: 1, autoPageSlideStartY: 0.5 },
    );

    return deck;
}

const WORDY_ROWS = Array.from({ length: 12 }, (_, index) => [`Row ${index + 1}`, "Quarterly results by region"]);

/** Rounded and shadowed images, links on shapes and images (to a URL and to a page), and autoPage's weights. */
const GAPS_SPEC: DocumentSpec = {
    version: 1,
    pageSize: "16:9",
    pages: [
        {
            objects: [
                image({ x: 0.5, y: 0.5, w: 2, h: 2 }, { data: PNG }, { rounding: true, shadow: {}, link: { page: 2 } }),
                image({ x: 3, y: 0.5, w: 2, h: 1.5, rotate: 20 }, { data: PNG }, { shadow: { type: "outer", color: "#FF0000", opacity: 0.5, blur: 3, offset: 6, angle: 0 } }),
                image({ x: 5.5, y: 0.5, w: 2, h: 1.5 }, { data: PNG }, { shadow: { type: "inner", blur: 4, angle: 45 } }),
                shape({ x: 0.5, y: 3, w: 2, h: 1 }, { preset: "rect" }, { fill: "#2E75B6" }, { link: { url: "https://example.com" } }),
                shape({ x: 3, y: 3, w: 2, h: 1 }, { preset: "ellipse" }, undefined, { link: { page: 2 } }),
            ],
        },
        { objects: [table({ x: 0.5, y: 0.5 }, WORDY_ROWS, { columns: [1, 2], paginate: { lineWeight: 0.5, charWeight: -0.5 } })] },
    ],
};

/** The same deck through the PptxGenJS-compatible API, every shadow field given. */
function compatGapsDeck(target: RenderingTarget): PuppeteerGen {
    const deck = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { target });
    const first = deck.addSlide();
    const image = { data: PNG, transparency: 0, rotate: 0, flipH: false, flipV: false };

    first.addImage({ ...image, x: 0.5, y: 0.5, w: 2, h: 2, rounding: true, shadow: { type: "outer", color: "000000", opacity: 0.75, blur: 8, offset: 4, angle: 270 }, hyperlink: { slide: 2 } });
    // PptxGenJS reads an angle of 0 as unset (270); 360 points the same way.
    first.addImage({ ...image, x: 3, y: 0.5, w: 2, h: 1.5, rotate: 20, shadow: { type: "outer", color: "FF0000", opacity: 0.5, blur: 3, offset: 6, angle: 360 } });
    first.addImage({ ...image, x: 5.5, y: 0.5, w: 2, h: 1.5, shadow: { type: "inner", color: "000000", opacity: 0.75, blur: 4, offset: 4, angle: 45 } });
    first.addShape("rect", { x: 0.5, y: 3, w: 2, h: 1, fill: { color: "2E75B6" }, hyperlink: { url: "https://example.com" } });
    first.addShape("ellipse", { x: 3, y: 3, w: 2, h: 1, hyperlink: { slide: 2 } });
    deck.addSlide().addTable(
        WORDY_ROWS.map(row => row.map(value => ({ text: value, options: { fontSize: 18, margin: [3.6, 7.2, 3.6, 7.2] as [number, number, number, number] } }))),
        { fontFace: "Calibri", fontSize: 18, color: "000000", valign: "top", x: 0.5, y: 0.5, colW: [1, 2], autoPage: true, autoPageRepeatHeader: false, autoPageHeaderRows: 1, autoPageSlideStartY: 0.5, autoPageLineWeight: 0.5, autoPageCharWeight: -0.5 },
    );

    return deck;
}

const BADGE: ComponentDefinition<{ label: string }> = { schema: z.object({ label: z.string() }), render: ({ label }, { idPrefix }) => `<p id="${idPrefix}-badge">${label}</p>` };
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="5" fill="#2E75B6"/><text x="1" y="9">Hi</text></svg>';
const COMPONENTS: CoreOptions["components"] = registrar => {
    registrar.registerComponent("badge", 1, BADGE);
};

/** Components and SVG objects, a component frame as a share of the page. */
const COMPONENT_SPEC: DocumentSpec = {
    version: 1,
    pageSize: "16:9",
    pages: [
        {
            objects: [component({ x: "50%", y: 1, w: 3, h: 2 }, { type: "badge", version: 1, props: { label: "Revenue" } }), svg({ x: "10%", y: 3, w: 2, h: 2 }, SVG, { altText: "Bar" }), svg({ x: 0.5, y: 0.5, w: 1, h: 1 }, SVG)],
        },
    ],
};

/** The same components and SVG objects through the PptxGenJS-compatible API. */
function compatComponentDeck(target: RenderingTarget): PuppeteerGen {
    const deck = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { target });
    const slide = deck.registerComponent("badge", 1, BADGE).addSlide();

    slide.addComponent({ type: "badge", version: 1, props: { label: "Revenue" } }, { x: 5, y: 1, w: 3, h: 2 });
    slide.addChartEx({ renderer: "svg", svg: SVG }, { x: "10%", y: 3, w: 2, h: 2, altText: "Bar" });
    slide.addChartEx({ renderer: "svg", svg: SVG }, { x: 0.5, y: 0.5, w: 1, h: 1 });

    return deck;
}

function deepFreeze<T>(value: T): T {
    if (typeof value === "object" && value !== null) {
        for (const child of Object.values(value)) {
            deepFreeze(child);
        }

        Object.freeze(value);
    }

    return value;
}

/** The issues toModel() throws for `spec`, which must be invalid. */
function issuesOf(spec: unknown): { path: string; message: string }[] {
    try {
        // `as`: the point is to pass what the types refuse.
        toModel(spec as DocumentSpec, { components: COMPONENTS });
    } catch (error) {
        expect(error).toBeInstanceOf(CoreValidationError);

        return [...(error as CoreValidationError).issues];
    }

    throw new Error("toModel() accepted an invalid spec");
}

describe("core spec API", () => {
    test.each(TARGETS)("a spec gives the compatibility layer's model and HTML for the same deck (%s)", async target => {
        const deck = compatDeck(target);
        const { value: model, warnings } = toModel(SPEC, { target });

        expect(model).toEqual(deck.getModel());
        expect(warnings).toEqual([]);
        expect((await toHtml(SPEC, { target })).value.html).toBe((await deck.toHtml()).html);
    });

    test.each(TARGETS)("images and tables give the compatibility layer's model and HTML for the same deck (%s)", async target => {
        const deck = compatMediaDeck(target);
        const { value: model, warnings } = toModel(MEDIA_SPEC, { target });

        // The paginated table continues on new pages after its own.
        expect(model.slides.length).toBeGreaterThan(MEDIA_SPEC.pages.length);
        expect(model).toEqual(deck.getModel());
        expect(warnings).toEqual([]);
        expect((await toHtml(MEDIA_SPEC, { target })).value.html).toBe((await deck.toHtml()).html);
    });

    test.each(TARGETS)("components and SVG objects give the compatibility layer's model and HTML for the same deck (%s)", async target => {
        const deck = compatComponentDeck(target);
        const { value: model, warnings } = toModel(COMPONENT_SPEC, { target, components: COMPONENTS });

        expect(model).toEqual(deck.getModel());
        expect(warnings).toEqual([]);
        expect((await toHtml(COMPONENT_SPEC, { target, components: COMPONENTS })).value.html).toBe((await deck.toHtml()).html);
    });

    test.each(TARGETS)("image rounding and shadows, shape links, page links and autoPage weights give the compatibility layer's model and HTML (%s)", async target => {
        const deck = compatGapsDeck(target);
        const { value: model, warnings } = toModel(GAPS_SPEC, { target });

        expect(model).toEqual(deck.getModel());
        expect(warnings).toEqual([]);
        expect((await toHtml(GAPS_SPEC, { target })).value.html).toBe((await deck.toHtml()).html);
    });

    test("autoPage's weights change where a paginated table breaks", () => {
        const pages = (paginate: { lineWeight?: number; charWeight?: number }) => toModel({ version: 1, pageSize: "16:9", pages: [{ objects: [table({ x: 0.5, y: 0.5 }, WORDY_ROWS, { columns: [1, 2], paginate })] }] }).value.slides.length;

        expect(pages({ lineWeight: 1 })).toBeGreaterThan(pages({}));
        expect(pages({ charWeight: -1 })).toBeGreaterThan(pages({}));
    });

    test("a component's model survives JSON and draws the same HTML through modelToHtml", async () => {
        const model = JSON.parse(JSON.stringify(toModel(COMPONENT_SPEC, { components: COMPONENTS }).value)) as unknown;
        const html = (await toHtml(COMPONENT_SPEC, { components: COMPONENTS })).value.html;

        expect(parseModel(model)).toEqual(model);
        expect(html).toContain('-badge">Revenue</p>');
        const registry = new ComponentRegistry();

        registry.register("badge", 1, BADGE);
        expect((await modelToHtml(model, { components: registry })).html).toBe(html);
    });

    test("the React adapter registers a component of a core deck", async () => {
        const spec: DocumentSpec = { version: 1, pageSize: "4:3", pages: [{ objects: [component({ x: 1, y: 1, w: 3, h: 1 }, { type: "metric", version: 2, props: { value: 42 } })] }] };
        const Metric = ({ value }: { value: number }) => createElement("strong", null, `Value ${value}`);
        const { value } = await toHtml(spec, { components: registrar => registerReactComponent(registrar, "metric", 2, Metric, { schema: z.object({ value: z.number() }) }) });

        expect(value.html).toContain("<strong>Value 42</strong>");
    });

    test("a paginated table repeats its header rows on every new page", () => {
        const slides = toModel(MEDIA_SPEC).value.slides.slice(2);
        const firstCells: string[] = [];

        for (const slide of slides) {
            const [object] = slide.objects;

            firstCells.push(object?.kind === "table" ? object.table.rows[0]!.cells[0]!.text.paragraphs[0]!.runs[0]!.text : "");
        }

        expect(firstCells.length).toBeGreaterThan(1);
        expect(firstCells).toEqual(Array<string>(firstCells.length).fill("Name"));
    });

    test("a paginated table keeps the spaces between styled runs and the line breaks inside a run, on every page", () => {
        const filler = Array.from({ length: 24 }, (_, index) => [`Row ${index + 1}`]);
        const lines = Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n");
        const spec: DocumentSpec = {
            version: 1,
            pageSize: "16:9",
            pages: [
                { objects: [table({ x: 0.5, y: 0.5, w: 3 }, [["Name"], ...filler, [{ content: [{ runs: ["Quarterly ", { text: "results", bold: true }, " up\nnext line"] }] }]], { paginate: { headerRows: 1 } })] },
                { objects: [table({ x: 0.5, y: 0.5, w: 3 }, [["h"], [{ content: [{ runs: [lines] }] }]], { paginate: {} })] },
            ],
        };
        const cells: { text: string; bold: string; breaks: number; startsWithBreak: boolean }[] = [];

        for (const slide of toModel(spec).value.slides) {
            const [object] = slide.objects;
            const runs = object?.kind === "table" ? object.table.rows.at(-1)!.cells[0]!.text.paragraphs.flatMap(paragraph => paragraph.runs) : [];
            let bold = "";
            let breaks = 0;

            for (const run of runs) {
                bold += run.bold ? run.text : "";
                breaks += run.softBreakBefore ? 1 : 0;
            }

            cells.push({ text: runs.map(run => run.text).join(""), bold, breaks, startsWithBreak: runs[0]?.softBreakBefore ?? false });
        }

        // The styled row moved to a new page, with its space after "Quarterly" and one break, before "next".
        const styled = cells.find(cell => cell.text.startsWith("Quarterly"));

        expect(styled).toEqual({ text: "Quarterly results upnext line", bold: "results", breaks: 1, startsWithBreak: false });
        expect(cells.indexOf(styled!)).toBeGreaterThan(0);
        // The 40-line cell splits over pages: each piece starts on its page's first line, and every line break is kept.
        const split = cells.filter(cell => cell.text.startsWith("line"));
        let breaks = 0;

        for (const cell of split) {
            breaks += cell.breaks;
        }

        expect(split.length).toBeGreaterThan(1);
        expect(split.map(cell => cell.startsWithBreak)).toEqual(Array<boolean>(split.length).fill(false));
        expect(breaks).toBe(40 - split.length);
    });

    test("defaults to the PowerPoint target", () => {
        expect(toModel(SPEC).value).toEqual(toModel(SPEC, { target: "powerpoint" }).value);
        expect(toModel(SPEC).value).not.toEqual(toModel(SPEC, { target: "libreoffice" }).value);
    });

    test("a deep-frozen spec builds, twice, to the same model, and is not modified", () => {
        const frozen = deepFreeze(structuredClone(SPEC));

        expect(toModel(frozen).value).toEqual(toModel(SPEC).value);
        expect(toModel(frozen).value).toEqual(toModel(frozen).value);
        expect(frozen).toEqual(SPEC);
    });

    test("builders copy their arguments", () => {
        const frame = { x: 1, y: 1, w: 2, h: 1 };
        const built = shape(frame, { preset: "rect" });
        const rows = [["a", "b"]];
        const builtTable = table(frame, rows);
        const source = { data: PNG };
        const builtImage = image(frame, source);
        const input = { type: "badge", version: 1, props: { label: "a" } };
        const builtComponent = component(frame, input);

        frame.x = 5;
        rows[0]![0] = "c";
        source.data = "";
        input.props.label = "b";
        expect(built).toEqual({ kind: "shape", frame: { x: 1, y: 1, w: 2, h: 1 }, geometry: { preset: "rect" } });
        expect(builtTable.rows).toEqual([["a", "b"]]);
        expect(builtImage).toEqual({ kind: "image", frame: { x: 1, y: 1, w: 2, h: 1 }, source: { data: PNG } });
        expect(builtComponent).toEqual({ kind: "component", frame: { x: 1, y: 1, w: 2, h: 1 }, component: { type: "badge", version: 1, props: { label: "a" } } });
        expect(svg(frame, SVG, { altText: "a" })).toEqual({ kind: "svg", frame: { x: 5, y: 1, w: 2, h: 1 }, svg: SVG, altText: "a" });
    });

    test("styles inherit core defaults, then the box, the paragraph and the run", () => {
        const spec: DocumentSpec = {
            version: 1,
            pageSize: "4:3",
            pages: [{ objects: [text({ x: 0, y: 0, w: 4, h: 1 }, [{ runs: ["a", { text: "b", size: 30, italic: true }], size: 20, color: "#00FF00" }], { style: { font: "Georgia", size: 10, bold: true } })] }],
        };
        const [object] = toModel(spec).value.slides[0]!.objects;

        expect(object?.kind).toBe("text");
        const runs = object?.kind === "text" ? object.text.paragraphs.flatMap(paragraph => paragraph.runs) : [];

        expect(runs.map(run => ({ text: run.text, face: run.fontFace, bold: run.bold, italic: run.italic, color: run.color }))).toEqual([
            { text: "a", face: "Georgia", bold: true, italic: CORE_DEFAULTS.italic, color: "#00FF00" },
            { text: "b", face: "Georgia", bold: true, italic: true, color: "#00FF00" },
        ]);
        expect(runs[0]!.fontSize).toBeLessThan(runs[1]!.fontSize);
    });

    test("a percentage frame is of the page, as in PptxGenJS", () => {
        const spec: DocumentSpec = { version: 1, pageSize: { width: 8, height: 4 }, pages: [{ objects: [shape({ x: "25%", y: "50%", w: "50%", h: "25%" }, { preset: "rect" }, { fill: "#000000" })] }] };
        const [object] = toModel(spec).value.slides[0]!.objects;

        expect(object?.kind === "shape" ? [object.style.geometry.x, object.style.geometry.y, object.style.geometry.width, object.style.geometry.height] : []).toEqual([2 * 96, 2 * 96, 4 * 96, 96]);
    });

    test("the Node entry draws the same spec", () => {
        expect(nodeToModel(SPEC).value.slides.length).toBe(2);
    });

    test("imageSources confines the image paths a spec may read", async () => {
        const spec: DocumentSpec = { version: 1, pageSize: "16:9", pages: [{ objects: [image({ x: 0, y: 0, w: 1, h: 1 }, { path: "picture.png" })] }] };

        await expect(nodeToHtml(spec, { imageSources: { allowLocalPaths: false } })).rejects.toThrow("imageSources.allowLocalPaths is false");
    });

    describe("validation: one CoreValidationError listing every problem with its path", () => {
        const base = (object: unknown): unknown => ({ version: 1, pageSize: "16:9", pages: [{ objects: [] }, { objects: [object] }] });
        const frame = { x: 1, y: 1, w: 1, h: 1 };

        test.each([
            ["an unknown key", base({ kind: "shape", frame, geometry: { preset: "rect" }, colour: "#000000" }), "pages[1].objects[0]", 'Unrecognized key: "colour"'],
            ["a wrong type", base({ kind: "shape", frame: { ...frame, w: true }, geometry: { preset: "rect" } }), "pages[1].objects[0].frame.w", "expected inches"],
            ["a unit PptxGenJS has no number for", base({ kind: "shape", frame: { ...frame, w: "1in" }, geometry: { preset: "rect" } }), "pages[1].objects[0].frame.w", 'percentage of the page such as "50%"'],
            ["a colour that is not #RRGGBB", base({ kind: "shape", frame, geometry: { preset: "rect" }, style: { fill: "red" } }), "pages[1].objects[0].style.fill", '"#RRGGBB"'],
            ["a value out of range", base({ kind: "text", frame, content: [{ runs: [{ text: "a", size: 5000 }] }] }), "pages[1].objects[0].content[0].runs[0].size", "<=4000"],
            ["an unknown preset", base({ kind: "shape", frame, geometry: { preset: "blob" } }), "pages[1].objects[0].geometry.preset", "preset shape name"],
            ["an unknown kind", base({ kind: "chart", frame }), "pages[1].objects[0].kind", 'kind "text", "shape", "image", "table", "component", "svg" or "flow"'],
            ["an unregistered component", base({ kind: "component", frame, component: { type: "chart", version: 1, props: {} } }), "pages[1].objects[0].component", "no component chart@1 is registered"],
            ["component props that are not an object", base({ kind: "component", frame, component: { type: "badge", version: 1, props: [1] } }), "pages[1].objects[0].component.props", "Component props must be an object"],
            ["a component version of 0", base({ kind: "component", frame, component: { type: "badge", version: 0, props: {} } }), "pages[1].objects[0].component.version", ">=1"],
            ["a blank component type", base({ kind: "component", frame, component: { type: " ", version: 1, props: {} } }), "pages[1].objects[0].component.type", "component type name"],
            ["a rotated component", base({ kind: "component", frame: { ...frame, rotate: 90 }, component: { type: "badge", version: 1, props: {} } }), "pages[1].objects[0].frame", 'Unrecognized key: "rotate"'],
            ["SVG markup without an <svg> root", base({ kind: "svg", frame, svg: "<div></div>" }), "pages[1].objects[0].svg", "SVG root"],
            ["SVG markup that references a file", base({ kind: "svg", frame, svg: '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/a.png"/></svg>' }), "pages[1].objects[0].svg", "only drawing elements"],
            ["empty SVG markup", base({ kind: "svg", frame, svg: "" }), "pages[1].objects[0].svg", "markup of an <svg> element"],
            ["image data that is not a data URI", base({ kind: "image", frame, source: { data: "image/png;base64,iVBORw0KGgo=" } }), "pages[1].objects[0].source.data", "expected a data URI"],
            ["an image source of neither kind", base({ kind: "image", frame, source: { file: "a.png" } }), "pages[1].objects[0].source", "{ path }"],
            ["an unknown sizing", base({ kind: "image", frame, source: { data: PNG }, sizing: { type: "fill", w: 1, h: 1 } }), "pages[1].objects[0].sizing.type", 'sizing of type "contain", "cover" or "crop"'],
            ["crop offsets on contain", base({ kind: "image", frame, source: { data: PNG }, sizing: { type: "contain", w: 1, h: 1, x: 0 } }), "pages[1].objects[0].sizing", 'Unrecognized key: "x"'],
            ["an image shadow's unknown key", base({ kind: "image", frame, source: { data: PNG }, shadow: { spread: 1 } }), "pages[1].objects[0].shadow", 'Unrecognized key: "spread"'],
            ["an image shadow's blur of 0", base({ kind: "image", frame, source: { data: PNG }, shadow: { blur: 0 } }), "pages[1].objects[0].shadow.blur", ">0"],
            ["an image shadow's opacity above 1", base({ kind: "image", frame, source: { data: PNG }, shadow: { opacity: 2 } }), "pages[1].objects[0].shadow.opacity", "<=1"],
            ["an image shadow of type none", base({ kind: "image", frame, source: { data: PNG }, shadow: { type: "none" } }), "pages[1].objects[0].shadow.type", '"outer"|"inner"'],
            ["a rounding that is not a boolean", base({ kind: "image", frame, source: { data: PNG }, rounding: 1 }), "pages[1].objects[0].rounding", "boolean"],
            ["a shape link to page 0", base({ kind: "shape", frame, geometry: { preset: "rect" }, link: { page: 0 } }), "pages[1].objects[0].link.page", ">=1"],
            ["a paginated table's line weight above 1", base({ kind: "table", frame: { x: 1, y: 1, w: 2 }, rows: [["a"]], paginate: { lineWeight: 2 } }), "pages[1].objects[0].paginate.lineWeight", "<=1"],
            ["a paginated table's char weight below -1", base({ kind: "table", frame: { x: 1, y: 1, w: 2 }, rows: [["a"]], paginate: { charWeight: -2 } }), "pages[1].objects[0].paginate.charWeight", ">=-1"],
            ["an image of size 0", base({ kind: "image", frame: { ...frame, w: 0 }, source: { data: PNG } }), "pages[1].objects[0].frame.w", "above 0"],
            ["a colspan outside the grid", base({ kind: "table", frame: { x: 1, y: 1, w: 2 }, rows: [["a", "b"], [{ content: "c", colspan: 3 }]] }), "pages[1].objects[0].rows[1][0].colspan", "outside the table's 2 columns"],
            ["a rowspan outside the grid", base({ kind: "table", frame: { x: 1, y: 1, w: 2 }, rows: [[{ content: "a", rowspan: 3 }, "b"], ["c"]] }), "pages[1].objects[0].rows[0][0].rowspan", "outside the table's 2 rows"],
            [
                "a cell past the last column",
                base({
                    kind: "table",
                    frame: { x: 1, y: 1, w: 2 },
                    rows: [
                        ["a", "b"],
                        ["c", "d", "e"],
                    ],
                }),
                "pages[1].objects[0].rows[1][2]",
                "outside the table's 2 columns",
            ],
            ["cells that overlap", base({ kind: "table", frame: { x: 1, y: 1, w: 2 }, rows: [["a", { content: "b", rowspan: 2 }], [{ content: "c", colspan: 2 }]] }), "pages[1].objects[0].rows[1][0]", "overlaps the cell"],
            ["a row short of the grid", base({ kind: "table", frame: { x: 1, y: 1, w: 2 }, rows: [["a", "b"], ["c"]] }), "pages[1].objects[0].rows[1]", "covers 1 of the table's 2 columns"],
            ["a span of 0", base({ kind: "table", frame: { x: 1, y: 1, w: 2 }, rows: [[{ content: "a", colspan: 0 }]] }), "pages[1].objects[0].rows[0][0].colspan", ">=1"],
            ["column widths of another count", base({ kind: "table", frame: { x: 1, y: 1 }, rows: [["a", "b"]], columns: [1] }), "pages[1].objects[0].columns", "expected 2 widths"],
            ["a table without a width", base({ kind: "table", frame: { x: 1, y: 1 }, rows: [["a"]] }), "pages[1].objects[0].frame.w", 'frame "w" or as "columns"'],
            ["row heights of another count", base({ kind: "table", frame: { x: 1, y: 1, w: 2 }, rows: [["a"], ["b"]], rowHeights: [1] }), "pages[1].objects[0].rowHeights", "expected 2 heights"],
            ["a paginated table with row heights", base({ kind: "table", frame: { x: 1, y: 1, w: 2, h: 2 }, rows: [["a"]], paginate: {} }), "pages[1].objects[0].paginate", "as tall as their text"],
            ["more header rows than rows", base({ kind: "table", frame: { x: 1, y: 1, w: 2 }, rows: [["a"]], paginate: { headerRows: 2 } }), "pages[1].objects[0].paginate.headerRows", "at most the table's 1 rows"],
            ["a paginated table whose first row does not fit", base({ kind: "table", frame: { x: 1, y: 5.5, w: 2 }, rows: [["a"], ["b"]], paginate: {} }), "pages[1].objects[0].frame.y", "does not fit"],
            ["a missing field", base({ kind: "shape", geometry: { preset: "rect" } }), "pages[1].objects[0].frame", "expected object"],
            ["an empty paragraph", base({ kind: "text", frame, content: [{ runs: [] }] }), "pages[1].objects[0].content[0].runs", "at least one run"],
            ["another spec version", { version: 2, pageSize: "16:9", pages: [] }, "version", "version 1"],
        ])("%s", (_name, spec, path, message) => {
            const issues = issuesOf(spec);

            expect(issues).toContainEqual({ path, message: expect.stringContaining(message) });
            expect(() => toModel(spec as DocumentSpec, { components: COMPONENTS })).toThrow(path);
        });

        test("every problem is listed at once", () => {
            const issues = issuesOf({ version: 1, pageSize: "A5", pages: [{ objects: [{ kind: "shape", frame: { x: 1, y: 1, w: -1, h: 1 }, geometry: { preset: "rect" }, style: { fill: "#12" } }] }] });

            expect(issues.map(issue => issue.path)).toEqual(["pageSize", "pages[0].objects[0].frame.w", "pages[0].objects[0].style.fill"]);
        });
    });

    test("bundles for the browser without puppeteer, jsdom or node:* modules", async () => {
        const build = await esbuild.build({
            entryPoints: [resolve(import.meta.dirname, "../packages/pptxgenjs/src/core/browser.ts")],
            bundle: true,
            platform: "browser",
            format: "esm",
            metafile: true,
            write: false,
            external: ["node:*"],
            logLevel: "silent",
        });

        expect(build.errors).toEqual([]);
        const forbidden = /(^|\/)node_modules\/(puppeteer(-core)?|@puppeteer\/[^/]+|jsdom)\/|^node:/;
        const reached: string[] = [];

        for (const [path, input] of Object.entries(build.metafile.inputs)) {
            if (forbidden.test(path)) {
                reached.push(path);
            }

            for (const entry of input.imports) {
                if (forbidden.test(entry.path)) {
                    reached.push(entry.path);
                }
            }
        }

        expect(reached).toEqual([]);
        expect(Object.keys(build.metafile.inputs)).not.toContain("packages/pptxgenjs/src/node.ts");
    });
});
