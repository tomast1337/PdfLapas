// Flowing text (#1065): a flow's boxes hold the lines one tall box of the same width holds, broken where the renderer
// breaks them on the document's target, across columns and continuation pages, with the keep and break controls.
import { afterAll, describe, expect, test, vi } from "vitest";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import * as fc from "fast-check";
import { CoreValidationError, type DocumentInput, type DocumentSpec, flow, type FlowParagraph, LayoutError, layoutSpec, measureText, shape, snapshot, table, type TextSpec, text, toHtml, toModel, toPdf } from "../packages/pptxgenjs/src/core/node";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { PuppeteerSlide } from "../packages/pptxgenjs/src/PuppeteerSlide";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { PuppeteerPdfRenderer } from "../packages/puppeteer/src/puppeteerPdf";
import { createPdfkitRenderer, loadSystemFonts as loadPdfkitFonts } from "../packages/pdfkit/src/node";
import { onPath } from "./onPath";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";
import { installedAdvances } from "./installedFonts";
import { FUZZ_SEED, fuzzRuns, fuzzTimeout } from "./fuzzConfig";

const ready = existsSync(resolve(import.meta.dirname, "../packages/wasm/src/pdf_wasm_bg.wasm")) && installedAdvances("Arial") !== undefined;
const renderer = ready ? await createWasmRenderer({ fonts: await loadSystemFonts(), onMissingFont: "ignore" }) : undefined;

afterAll(async () => {
    renderer?.close();
    await closeBrowser();
});

const LOREM = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris.";
const STYLE = { font: "Arial", size: 14 } as const;
// The core default inset, top and bottom, in inches.
const INSET = 0.05;

/** A one-page document holding `objects`. */
function page(...objects: DocumentSpec["pages"][number]["objects"]): DocumentSpec {
    return { version: 1, pageSize: "16:9", pages: [{ objects }] };
}

/** The text boxes of a laid-out spec that a flow made, in page and column order. */
function boxes(spec: DocumentSpec, id = "f"): TextSpec[] {
    const found: TextSpec[] = [];

    for (const { objects } of spec.pages) {
        for (const object of objects) {
            if (object.kind === "text" && object.id !== undefined && new RegExp(`^${id}/\\d+/\\d+$`).test(object.id)) {
                found.push(object);
            }
        }
    }

    return found;
}

/** Each paragraph's text in a box. */
function texts(box: TextSpec): string[] {
    const found: string[] = [];

    for (const paragraph of typeof box.content === "string" ? [] : box.content) {
        let joined = "";

        for (const run of paragraph.runs) {
            joined += typeof run === "string" ? run : run.text;
        }

        found.push(joined);
    }

    return found;
}

/** The height of a box that holds `lines` lines of one-line STYLE paragraphs, with the inset, and a hair to spare. */
async function holding(lines: number): Promise<number> {
    const measured = await measureText("Item\nItem", { width: 3, style: STYLE, renderer });
    const [first, second] = measured.lines;

    return (first?.top ?? 0) + lines * ((second?.top ?? 0) - (first?.top ?? 0)) + INSET + 0.01;
}

describe.skipIf(!ready)("flowing text", () => {
    test.each(["powerpoint", "libreoffice"] as const)("a flowed paragraph's pieces hold the lines of one tall box of the same width (%s)", async target => {
        const content: FlowParagraph[] = [
            { runs: [LOREM], id: "a" },
            { runs: [{ text: "Bold start, ", bold: true }, `${LOREM} ${LOREM}`], id: "b", bullet: { type: "bullet" } },
            { runs: [`Line one\nline two runs on: ${LOREM}`], id: "c", align: "center" },
            { runs: [`Tab\tthen ${LOREM}`], id: "d", lineSpacing: { multiple: 1.3 } },
        ];
        const width = 3;
        const whole = await measureText(content, { width, style: STYLE, target, renderer });
        const laid = await layoutSpec(page(flow({ x: 0.5, y: 0.5, w: width, h: 1.3 }, content, { id: "f", style: STYLE, continue: {} })), { target, renderer });
        const pieces = boxes(laid.spec);
        const drawn: { text: string; x: number; width: number; slot: number }[] = [];

        expect(laid.flows[0]?.overflow).toEqual([]);
        expect(pieces.length).toBeGreaterThan(content.length);
        // A bulleted paragraph's rest keeps its bullet's indent with a bullet that draws nothing.
        expect(pieces.some(piece => typeof piece.content !== "string" && piece.content[0]?.bullet && piece.content[0].bullet.type === "bullet" && piece.content[0].bullet.char === "\u00A0")).toBe(true);

        for (const piece of pieces) {
            const measured = await measureText(piece.content, { width: Number(piece.frame.w), style: piece.style, target, renderer });

            for (const line of measured.lines) {
                expect(line.bottom).toBeLessThanOrEqual(Number(piece.frame.h) - INSET + 0.001);
                drawn.push({ text: line.text.trimEnd(), x: line.x, width: line.width, slot: line.bottom - line.top });
            }
        }

        // A head leaves out the spaces its last line ends in, which hang past the line in the tall box.
        expect(drawn.map(line => line.text)).toEqual(whole.lines.map(line => line.text.trimEnd()));

        // The same breaks and slots, and x and width within 0.2pt: the PowerPoint target's device positions move a line's
        // glyphs by a fraction of a point when a split changes where its run starts (a centred line by half its width's
        // change); a centred paragraph in a box moves the box's left-aligned lines by 0.004px in the WASM layout, which the tall
        // box has and most pieces do not.
        for (const [index, line] of whole.lines.entries()) {
            expect(Math.abs((drawn[index]?.x ?? 0) - line.x)).toBeLessThan(0.003);
            expect(Math.abs((drawn[index]?.width ?? 0) - line.width)).toBeLessThan(0.003);
            expect(drawn[index]?.slot).toBeCloseTo(line.bottom - line.top, 5);
        }
    });

    test("columns, then continuation pages on a template, with its page number, before the next page", async () => {
        const content: FlowParagraph[] = [];

        for (let index = 0; index < 12; index++) {
            content.push({ runs: [`${index}: ${LOREM}`], id: `p${index}` });
        }

        const spec: DocumentInput = {
            version: 1,
            pageSize: "16:9",
            templates: {
                more: {
                    objects: [
                        { kind: "text", id: "head", frame: { x: 0.5, y: 0.2, w: 6, h: 0.5 }, content: [{ runs: [{ text: { bind: "title" } }] }] },
                        { kind: "slot", name: "body" },
                        { kind: "shape", id: "rule", frame: { x: 0.5, y: 6.5, w: 12, h: 0.05 }, geometry: { preset: "rect" }, style: { fill: "#000000" } },
                    ],
                    pageNumber: { frame: { x: 12, y: 6.8, w: 1, h: 0.4 }, align: "right" },
                },
            },
            pages: [
                { objects: [{ kind: "flow", id: "f", frame: { x: 0.5, y: 0.5, w: 8, h: 2 }, content, columns: 2, gap: 0.5, style: STYLE, continue: { template: "more", slot: "body", frame: { x: 0.5, y: 1, w: 12, h: 2.5 }, columns: 3 } }] },
                { objects: [text({ x: 1, y: 1, w: 3, h: 1 }, "After", { id: "after" })] },
            ],
        };
        const options = { renderer, data: { title: "Report, continued" } };
        const laid = await layoutSpec(spec, options);
        const [first, second] = laid.spec.pages;
        const flowed = laid.flows[0];

        expect(first?.objects.map(object => object.id)).toEqual(["f/1/1", "f/1/2"]);
        expect(first?.objects.map(object => object.frame)).toEqual([
            { x: 0.5, y: 0.5, w: 3.75, h: 2 },
            { x: 4.75, y: 0.5, w: 3.75, h: 2 },
        ]);
        expect(second?.objects.map(object => object.id)).toEqual(["f/2/head", "f/2/1", "f/2/2", "f/2/3", "f/2/rule"]);
        // The template's bindings are filled from the data, as on any page.
        expect(second?.objects[0]).toMatchObject({ content: [{ runs: [{ text: "Report, continued" }] }] });
        expect(second?.objects[2]?.frame).toEqual({ x: 0.5 + (12 - 1) / 3 + 0.5, y: 1, w: (12 - 1) / 3, h: 2.5 });
        expect(second?.pageNumber).toEqual({ frame: { x: 12, y: 6.8, w: 1, h: 0.4 }, align: "right" });
        expect(laid.spec.pages.at(-1)?.objects[0]?.id).toBe("after");
        expect(flowed?.overflow).toEqual([]);
        expect(flowed?.boxes.slice(0, 3)).toEqual([
            { id: "f/1/1", page: 0, column: 0 },
            { id: "f/1/2", page: 0, column: 1 },
            { id: "f/2/1", page: 1, column: 0 },
        ]);

        // Every paragraph is placed once, in order, a split one in two boxes, less the spaces at each split.
        let joined = "";

        for (const box of boxes(laid.spec)) {
            joined += texts(box).join("");
        }

        expect(joined.replaceAll(" ", "")).toBe(
            content
                .map(paragraph => paragraph.runs.join(""))
                .join("")
                .replaceAll(" ", ""),
        );

        // The page number counts the continuation pages, as the deck's slides.
        const model = toModel(laid.spec).value;

        expect(model.slides).toHaveLength(laid.spec.pages.length);
        const html = (await toHtml(spec, options)).value.html;

        for (let number = 2; number < laid.spec.pages.length; number++) {
            expect(html).toContain(`>${number}<`);
        }
    });

    describe("keep and break controls", () => {
        /** The paragraph texts of each box of a one-page flow of `content` in `columns` columns `lines` lines tall. */
        async function columns(content: FlowParagraph[], lines: number, count = 2, more = false): Promise<string[][]> {
            const h = await holding(lines);
            const laid = await layoutSpec(page(flow({ x: 0.5, y: 0.5, w: 3 * count + 0.5 * (count - 1), h }, content, { id: "f", columns: count, gap: 0.5, style: STYLE, ...(more ? { continue: {} } : {}) })), { renderer });

            return boxes(laid.spec).map(texts);
        }

        const items = (count: number): FlowParagraph[] => Array.from({ length: count }, (_, index) => ({ runs: [`Item ${index}`] }));

        test("breakBefore starts a new column, or a new page", async () => {
            const content = items(6);

            content[3] = { ...content[3]!, breakBefore: "column" };
            expect(await columns(content, 10)).toEqual([
                ["Item 0", "Item 1", "Item 2"],
                ["Item 3", "Item 4", "Item 5"],
            ]);

            const paged = items(3);

            paged[1] = { ...paged[1]!, breakBefore: "page" };
            expect(await columns(paged, 10, 2, true)).toEqual([["Item 0"], ["Item 1", "Item 2"]]);
        });

        test("keepWithNext moves a paragraph to the column where the next one starts", async () => {
            const content = items(5);

            content[2] = { ...content[2]!, keepWithNext: true };
            expect(await columns(content, 3)).toEqual([
                ["Item 0", "Item 1"],
                ["Item 2", "Item 3", "Item 4"],
            ]);
        });

        test("keepTogether, orphans and widows decide where a paragraph splits", async () => {
            const two = { runs: ["a\nb"] };
            const four = (controls: Partial<FlowParagraph>): FlowParagraph => ({ runs: ["c\nd\ne\nf"], ...controls });

            // Without controls the paragraph splits where the column ends.
            expect(await columns([two, four({})], 4)).toEqual([["a\nb", "c\nd"], ["e\nf"]]);
            expect(await columns([two, four({ keepTogether: true })], 4)).toEqual([["a\nb"], ["c\nd\ne\nf"]]);
            expect(await columns([two, four({ orphans: 3 })], 4)).toEqual([["a\nb"], ["c\nd\ne\nf"]]);
            expect(await columns([{ runs: ["a"] }, four({ widows: 2 })], 4)).toEqual([["a", "c\nd"], ["e\nf"]]);
            // The flow's style sets them for every paragraph.
            const h = await holding(4);
            const laid = await layoutSpec(page(flow({ x: 0.5, y: 0.5, w: 6.5, h }, [two, four({})], { id: "f", columns: 2, gap: 0.5, style: { ...STYLE, keepTogether: true } })), { renderer });

            expect(boxes(laid.spec).map(texts)).toEqual([["a\nb"], ["c\nd\ne\nf"]]);
            // A paragraph kept together that no column holds splits where the column ends, as nothing can do better.
            expect(await columns([four({ keepTogether: true })], 3)).toEqual([["c\nd\ne"], ["f"]]);
        });
    });

    test("text that does not fit is reported, as a layout warning on the last box and as an error when asked", async () => {
        const h = await holding(2);
        const spec = page(flow({ x: 0.5, y: 0.5, w: 6.5, h }, "Item 0\nItem 1\nItem 2\nItem 3\nItem 4\nItem 5", { id: "f", columns: 2, gap: 0.5, style: STYLE }));
        const laid = await layoutSpec(spec, { renderer });

        expect(laid.flows[0]?.overflow).toEqual([{ runs: ["Item 4"] }, { runs: ["Item 5"] }]);

        const built = await toHtml(spec, { renderer });
        const warning = { code: "textOverflow", page: 1, object: 1, id: "f/1/2" };

        expect(built.layoutWarnings).toContainEqual(warning);
        expect(built.flows?.[0]?.overflow).toHaveLength(2);
        expect((await snapshot(spec, { renderer })).layoutWarnings).toContainEqual(warning);
        await expect(toHtml(spec, { renderer, layoutErrors: ["textOverflow"] })).rejects.toThrow(LayoutError);
    });

    test.each(["powerpoint", "libreoffice"] as const)("numbered paragraphs count on across boxes as in one tall box (%s)", async target => {
        const number = { type: "number" } as const;
        const content: FlowParagraph[] = [];

        for (let index = 0; index < 14; index++) {
            content.push({ runs: [index === 5 ? LOREM : `Item ${index}`], bullet: number });

            if (index === 3) {
                content.push({ runs: ["Sub"], bullet: { ...number, level: 1 } }, { runs: [""], bullet: number });
            }

            if (index === 9) {
                content.push({ runs: ["Letter"], bullet: { ...number, style: "alphaUcPeriod" } }, { runs: ["Plain"], bullet: false }, { runs: ["Three"], bullet: { ...number, start: 3 } });
            }
        }

        /** The markers of every numbered paragraph of the text objects of `spec`, in order. */
        const markers = (spec: DocumentSpec): string[] => {
            const found: string[] = [];

            for (const slide of toModel(spec, { target }).value.slides) {
                for (const object of slide.objects) {
                    for (const paragraph of object.kind === "text" ? object.text.paragraphs : []) {
                        if (paragraph.bullet?.kind === "number") {
                            found.push(paragraph.bullet.marker);
                        }
                    }
                }
            }

            return found;
        };
        const laid = await layoutSpec(page(flow({ x: 0.5, y: 0.5, w: 4, h: await holding(4) }, content, { id: "f", style: STYLE, columns: 2, gap: 0.5, continue: {} })), { target, renderer });
        const whole = markers(page(text({ x: 0.5, y: 0.5, w: 4, h: 7 }, content, { style: STYLE })));

        expect(boxes(laid.spec).length).toBeGreaterThan(3);
        expect(markers(laid.spec)).toEqual(whole);
        // The empty paragraph draws no number; PowerPoint skips it, LibreOffice restarts after it.
        expect(whole.slice(0, 7)).toEqual(["1.", "2.", "3.", "4.", "1.", ...(target === "powerpoint" ? ["5.", "6."] : ["1.", "2."])]);
    });

    test("a list whose start is an earlier list's number in a box starts the next column, so it does not go on with it", async () => {
        const number = { type: "number" } as const;
        const content: FlowParagraph[] = [
            { runs: ["A"], bullet: number },
            { runs: ["B"], bullet: number },
            { runs: ["C"], bullet: number },
            { runs: ["X"], bullet: { ...number, start: 3 } },
            { runs: ["Y"], bullet: { ...number, start: 3 } },
        ];
        const laid = await layoutSpec(page(flow({ x: 0.5, y: 0.5, w: 3, h: await holding(2) }, content, { id: "f", style: STYLE, continue: {} })), { renderer });
        const found: string[] = [];

        for (const slide of toModel(laid.spec).value.slides) {
            for (const object of slide.objects) {
                for (const paragraph of object.kind === "text" ? object.text.paragraphs : []) {
                    found.push(paragraph.bullet?.kind === "number" ? paragraph.bullet.marker : "");
                }
            }
        }

        // In one tall box X starts a new list at 3; in C's box, whose list starts at 3, it would draw 4.
        expect(found).toEqual(["1.", "2.", "3.", "3.", "4."]);
        expect(boxes(laid.spec).map(box => texts(box))).toEqual([["A", "B"], ["C"], ["X", "Y"]]);
    });

    test("a flow among a continuation template's objects fills its frame on each continuation page", async () => {
        const content: FlowParagraph[] = [];

        for (let index = 0; index < 8; index++) {
            content.push({ runs: [`${index}: ${LOREM}`] });
        }

        const spec: DocumentInput = {
            version: 1,
            pageSize: "16:9",
            templates: {
                more: {
                    objects: [
                        { kind: "flow", id: "side", frame: { x: 9, y: 1, w: 3, h: 0.5 }, content: "Side A\nSide B\nSide C\nSide D", style: STYLE },
                        { kind: "slot", name: "body" },
                    ],
                },
            },
            pages: [{ objects: [{ kind: "flow", id: "f", frame: { x: 0.5, y: 0.5, w: 8, h: 2 }, content, style: STYLE, continue: { template: "more", slot: "body" } }] }],
        };
        const laid = await layoutSpec(spec, { renderer });
        const [, second] = laid.spec.pages;
        const side = laid.flows[1];

        expect(laid.spec.pages.length).toBeGreaterThan(2);
        expect(second?.objects.map(object => object.id)).toEqual(["f/2/side/1/1", "f/2/1"]);
        expect(side).toMatchObject({ id: "f/2/side", path: "pages[0].objects[0].continue.under[0]", boxes: [{ id: "f/2/side/1/1", page: 1, column: 0 }] });
        expect(side?.overflow.length).toBeGreaterThan(0);
        expect(laid.flows.map(flowed => flowed.id).slice(0, 3)).toEqual(["f", "f/2/side", "f/3/side"]);
        expect((await toHtml(spec, { renderer })).layoutWarnings).toContainEqual({ code: "textOverflow", page: 2, object: 0, id: "f/2/side/1/1" });

        // It cannot go on itself: its own new pages would have no place among the flow's.
        const nested = page(flow({ x: 0.5, y: 0.5, w: 3, h: 1 }, LOREM, { id: "f", style: STYLE, continue: { under: [{ ...flow({ x: 5, y: 1, w: 3, h: 1 }, "Hi", { id: "g" }), continue: {} } as never] } }));

        await expect(layoutSpec(nested, { renderer })).rejects.toThrow("pages[0].objects[0].continue.under[0]");
    });

    test("a split justified paragraph's first part justifies its last line, as one tall box does", async () => {
        const justified = { ...STYLE, align: "justify" } as const;
        const h = await holding(3);
        const spec = page(flow({ x: 0.5, y: 0.5, w: 12, h }, [{ runs: [LOREM] }, { runs: [LOREM] }], { id: "f", style: justified, columns: 4, gap: 0.2 }));
        const laid = await layoutSpec(spec, { renderer });
        const parts: [string | undefined, string][] = [];

        for (const box of boxes(laid.spec)) {
            for (const [index, paragraph] of (typeof box.content === "string" ? [] : box.content).entries()) {
                parts.push([paragraph.alignLast, texts(box)[index] ?? ""]);
            }
        }

        // Each part but a paragraph's last justifies its last line.
        expect(parts.map(([alignLast, text]) => [alignLast, text.endsWith("laboris.")])).toEqual([
            ["justify", false],
            ["justify", false],
            [undefined, true],
            ["justify", false],
            ["justify", false],
        ]);
        expect((await toHtml(spec, { renderer })).value.html.split("text-align-last: justify").length).toBe(5);

        // A part holding a line break: only its last line takes `alignLast`, the line the break ends stays as it is,
        // and the lines stay where one paragraph puts them.
        const broken = await layoutSpec(page(flow({ x: 0.5, y: 0.5, w: 3, h }, [{ runs: [`Short\n${LOREM}`], bullet: { type: "number" }, spaceAfter: 6 }], { id: "f", style: justified, continue: {} })), { renderer });
        const [head] = boxes(broken.spec);
        const headParts = typeof head?.content === "string" ? [] : (head?.content ?? []);

        expect(boxes(broken.spec).length).toBeGreaterThan(1);
        expect(headParts.map(({ alignLast, bullet, spaceBefore, spaceAfter }) => ({ alignLast, bullet: bullet && bullet.type, spaceBefore, spaceAfter }))).toEqual([
            { alignLast: undefined, bullet: "number", spaceBefore: undefined, spaceAfter: 0 },
            { alignLast: "justify", bullet: "bullet", spaceBefore: 0, spaceAfter: 6 },
        ]);
        expect(head ? texts(head)[0] : "").toBe("Short");

        const joined: FlowParagraph[] = [{ runs: [head ? texts(head).join("\n") : ""], bullet: { type: "number" } }];
        const tops = async (content: TextSpec["content"]): Promise<number[]> => {
            const measured = await measureText(content, { width: 3, style: justified, renderer });
            const found: number[] = [];

            for (const line of measured.lines) {
                found.push(Math.round(line.top * 1000));
            }

            return found;
        };

        expect(await tops(headParts)).toEqual(await tops(joined));
    });

    test.skipIf(!onPath("pdftotext")).each(["wasm", "puppeteer", "pdfkit"] as const)("draws the first part's last line to the column's edge, as the lines before it (%s)", async kind => {
        const spec = page(flow({ x: 0.5, y: 0.5, w: 12, h: await holding(3) }, LOREM, { id: "f", style: { ...STYLE, align: "justify" }, columns: 4, gap: 0.2 }));
        const drawing = kind === "wasm" ? renderer : kind === "puppeteer" ? new PuppeteerPdfRenderer() : await createPdfkitRenderer({ fonts: await loadPdfkitFonts() });
        const pdf = await toPdf(spec, { renderer: drawing });
        const directory = await mkdtemp(join(tmpdir(), "core-flow-justify-"));
        let bbox = "";

        try {
            const file = join(directory, "flow.pdf");

            await writeFile(file, pdf.value);
            bbox = spawnSync("pdftotext", ["-bbox", "-f", "1", "-l", "1", file, "-"]).stdout.toString();
        } finally {
            await rm(directory, { recursive: true, force: true });
        }

        // Each line's right end in the first column (left of 3.35in, in pt), by its top.
        const ends = new Map<number, number>();

        for (const [, left = "", top = "", right = ""] of bbox.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)"/g)) {
            if (Number(left) < 3.35 * 72) {
                ends.set(Math.round(Number(top)), Math.max(ends.get(Math.round(Number(top))) ?? 0, Number(right)));
            }
        }

        const [first, , last] = [...ends.entries()].sort(([a], [b]) => a - b).map(([, end]) => end);

        expect(ends.size).toBe(3);
        expect(Math.abs((last ?? 0) - (first ?? 0))).toBeLessThan(0.5);
    });

    test("a deck with ids and a justified paragraph renders on PDFKit under its default onUnsupported (#1122)", async () => {
        const spec = page(
            text({ x: 0.5, y: 0.5, w: 4, h: 2 }, LOREM, { id: "intro", style: { ...STYLE, align: "justify" } }),
            shape({ x: 5, y: 0.5, w: 1, h: 1 }, { preset: "rect" }, undefined, { id: "badge" }),
            table({ x: 0.5, y: 3, w: 4 }, [{ id: "head", cells: [{ content: "a" }, { content: "b" }] }], { id: "grid" }),
        );
        const html = (await toHtml(spec, { target: "powerpoint", renderer })).value.html;

        expect(html).toContain("data-spec-id");
        expect(html).toContain("text-justify: inter-word");
        const pdf = await toPdf(spec, { target: "powerpoint", renderer: await createPdfkitRenderer({ fonts: await loadPdfkitFonts() }) });

        expect(new TextDecoder().decode(pdf.value.subarray(0, 5))).toBe("%PDF-");
    });

    test("a box's page is the PDF page in a drawn result, after a paginated table's continuation pages", async () => {
        const rows = [];

        for (let index = 0; index < 60; index++) {
            rows.push([`Row ${index}`]);
        }

        const spec: DocumentSpec = {
            version: 1,
            pageSize: "16:9",
            pages: [{ objects: [table({ x: 0.5, y: 0.5, w: 4 }, rows, { paginate: {} })] }, { objects: [flow({ x: 0.5, y: 0.5, w: 3, h: 1 }, "Hi", { id: "f", style: STYLE })] }],
        };
        const laid = await layoutSpec(spec, { renderer });
        const built = await toHtml(spec, { renderer });
        const slides = toModel(laid.spec).value.slides;

        expect(laid.flows[0]?.boxes).toEqual([{ id: "f/1/1", page: 1, column: 0 }]);
        expect(slides.length).toBeGreaterThan(2);
        expect(built.flows?.[0]?.boxes).toEqual([{ id: "f/1/1", page: slides.length - 1, column: 0 }]);
    });

    test("ids name the boxes and the continuation's objects; regions map a paragraph to every box it lands in", async () => {
        const content: FlowParagraph[] = [
            { runs: [LOREM], id: "intro" },
            { runs: [`${LOREM} ${LOREM}`], id: "body" },
        ];
        const spec = page(flow({ x: 0.5, y: 0.5, w: 3, h: 1.2 }, content, { id: "f", style: STYLE, continue: { under: [text({ x: 0.5, y: 0.1, w: 3, h: 0.3 }, "More", { id: "more" })] } }));
        const built = await toHtml(spec, { renderer, regions: true });
        const regions = built.regions ?? [];
        const body = regions.filter(region => region.id === "body");

        expect(body.length).toBeGreaterThan(1);
        expect(body[0]?.path).toMatch(/^pages\[\d+\]\.objects\[\d+\]\.content\[\d+\]$/);
        // The rest of a split paragraph carries no id in the spec, so each id is there once; its region names it.
        const laid = await layoutSpec(spec, { renderer });
        const second = boxes(laid.spec)[1];

        expect(typeof second?.content !== "string" && second?.content[0]?.id).toBeUndefined();
        expect(regions.map(region => region.id)).toEqual(expect.arrayContaining(["f/1/1", "f/2/1", "f/2/more", "intro"]));
        expect(built.value.html).toContain('data-spec-id="f/2/more"');

        // A continuation's id that another node has already is a CoreValidationError at the laid-out path.
        const clash = page(flow({ x: 0.5, y: 0.5, w: 3, h: 1.2 }, content, { id: "f", style: STYLE, continue: { under: [text({ x: 0.5, y: 0.1, w: 3, h: 0.3 }, "More", { id: "more" })] } }), text({ x: 5, y: 5, w: 1, h: 1 }, "x", { id: "f/2/more" }));

        await expect(layoutSpec(clash, { renderer })).rejects.toThrow('id "f/2/more" is already used');
    });

    test("refused: flows in toModel, a flow without id, two continuing flows on a page, a frame too short", async () => {
        const one = flow({ x: 0.5, y: 0.5, w: 3, h: 1 }, "Hi", { id: "f" });

        expect(() => toModel(page(one))).toThrow(CoreValidationError);
        expect(() => toModel(page(one))).toThrow("layoutSpec(spec, options)");
        await expect(layoutSpec(page({ ...one, id: undefined } as never))).rejects.toThrow("pages[0].objects[0].id");
        await expect(layoutSpec(page({ ...one, continue: {} }, { ...one, id: "g", continue: {} }))).rejects.toThrow("pages[0].objects[1].continue: another flow of this page");
        await expect(layoutSpec(page(flow({ x: 0.5, y: 0.5, w: 3, h: 0.1 }, "Hi", { id: "f" })), { renderer })).rejects.toThrow("pages[0].objects[0].frame.h: is too short");
        await expect(layoutSpec(page(flow({ x: 0.5, y: 0.5, w: 1, h: 1 }, "Hi", { id: "f", columns: 3, gap: 0.5 })), { renderer })).rejects.toThrow("pages[0].objects[0].frame.w: leaves no width");
        await expect(layoutSpec({ version: 1, pageSize: "16:9", pages: [{ objects: [{ ...one, continue: { template: "none" } }] }] })).rejects.toThrow("pages[0].objects[0].continue.template: no template");
        await expect(layoutSpec({ version: 1, pageSize: "16:9", templates: { t: { objects: [{ kind: "slot", name: "body" }] } }, pages: [{ objects: [{ ...one, continue: { template: "t", slot: "main" } }] }] })).rejects.toThrow(
            'continue.slot: template t has no slot "main"; it has "body"',
        );
    });

    test.each(["powerpoint", "libreoffice"] as const)("splits text whose measured lines hold the joiners, breaks and hyphens normalization adds, or a lone surrogate (%s)", async target => {
        // A lone surrogate, as slicing through an emoji leaves, is measured as U+FFFD (#1137).
        for (const source of [`Results improved.[1] ${LOREM}`, `f(x)(y) ${LOREM}`, `A non\u2011breaking hyphen ${LOREM}`, "这是一个测试，包含标点。".repeat(30), `Cut \uD83D short \uDE00 ${LOREM}`]) {
            const laid = await layoutSpec(page(flow({ x: 0.5, y: 0.5, w: 6, h: 1.2 }, [{ runs: [source] }], { id: "f", style: STYLE, columns: 2, gap: 0.2, continue: {} })), { target, renderer });
            let joined = "";

            for (const box of boxes(laid.spec)) {
                joined += texts(box).join("");
            }

            expect(boxes(laid.spec).length).toBeGreaterThan(1);
            // A head leaves out the spaces its last line ends in.
            expect(joined.replaceAll(" ", "")).toBe(source.replaceAll(" ", ""));
        }
    });

    test("pure and deterministic: the input is not changed, and the same input lays out and draws the same", async () => {
        const content: FlowParagraph[] = [{ runs: [LOREM], id: "a", bullet: { type: "bullet" } }, { runs: [`${LOREM} ${LOREM}`] }];
        const spec = page(flow({ x: 0.5, y: 0.5, w: 3, h: 1 }, content, { id: "f", style: STYLE, columns: 1, continue: {} }));
        const before = JSON.stringify(spec);
        const first = await layoutSpec(spec, { renderer });

        expect(JSON.stringify(spec)).toBe(before);
        expect(await layoutSpec(spec, { renderer })).toEqual(first);
        expect((await toHtml(spec, { renderer })).value.html).toBe((await toHtml(spec, { renderer })).value.html);
        // The laid-out spec draws the same HTML through toHtml() as the flow does.
        expect((await toHtml(first.spec, { renderer })).value.html).toBe((await toHtml(spec, { renderer })).value.html);
    });

    test("toPdf() builds the drawn deck's model once, for the PDF, the warnings, the flows and the regions", async () => {
        const spec = page(flow({ x: 0.5, y: 0.5, w: 3, h: 1 }, [{ runs: [`${LOREM} ${LOREM}`], id: "a" }], { id: "f", style: STYLE, continue: {} }));
        const options = { renderer, regions: true, layoutErrors: ["offPage"] } as const;
        const built = vi.spyOn(PuppeteerSlide.prototype, "toModel");
        const laid = await layoutSpec(spec, options);
        // Laying out measures with decks of its own; what toPdf() adds to that is the drawn deck, one build per page.
        const measuring = built.mock.calls.length;

        await toPdf(spec, options);
        expect(built.mock.calls.length - measuring * 2).toBe(laid.spec.pages.length);
        built.mockRestore();
    });

    test("a long flow measures each column about once, reusing the heights of paragraphs it measured before", async () => {
        let calls = 0;
        const wasm = renderer as NonNullable<typeof renderer>;
        const counting = {
            render: wasm.render.bind(wasm),
            measureText: (document: Parameters<typeof wasm.measureText>[0]) => {
                calls++;

                return wasm.measureText(document);
            },
        };
        const content: FlowParagraph[] = [];

        for (let index = 0; index < 200; index++) {
            content.push({ runs: [`${index} ${LOREM.slice(0, 30 + ((index * 37) % 90))}`], id: `p${index}` });
        }

        const laid = await layoutSpec(page(flow({ x: 0.5, y: 0.5, w: 9, h: 4.5 }, content, { id: "f", columns: 3, gap: 0.3, style: { font: "Arial", size: 12 }, continue: {} })), { renderer: counting });
        const placed: string[] = [];

        for (const box of boxes(laid.spec)) {
            for (const [index, joined] of texts(box).entries()) {
                // The rest of a split paragraph has no id and continues the one before it.
                if (index === 0 && (typeof box.content === "string" ? [] : box.content)[0]?.id === undefined && placed.length) {
                    placed[placed.length - 1] += joined;
                } else {
                    placed.push(joined);
                }
            }
        }

        expect(placed.map(joined => joined.replaceAll(" ", ""))).toEqual(content.map(p => p.runs.join("").replaceAll(" ", "")));
        // 26 boxes; doubling a window of 8 for each made 45 calls.
        expect(laid.flows[0]?.boxes.length).toBe(26);
        expect(calls).toBeLessThanOrEqual(29);
    });

    test(
        "property: every paragraph is placed once, in order, and no box's lines reach past its bottom",
        async () => {
            const word = fc.constantFrom("a", "flow", "column", "paragraph", "measured", "lines", "x", "breaking", "PowerPoint", "wrap");
            const paragraph = fc.record({
                words: fc.array(word, { minLength: 1, maxLength: 60 }),
                softBreak: fc.boolean(),
                bullet: fc.boolean(),
                size: fc.integer({ min: 8, max: 20 }),
                keepTogether: fc.boolean(),
                keepWithNext: fc.boolean(),
            });

            await fc.assert(
                fc.asyncProperty(fc.array(paragraph, { minLength: 1, maxLength: 8 }), fc.integer({ min: 1, max: 3 }), fc.double({ min: 0.8, max: 3, noNaN: true }), async (paragraphs, count, h) => {
                    const content: FlowParagraph[] = paragraphs.map((p, index) => ({
                        runs: [p.words.join(p.softBreak ? "\n" : " ")],
                        id: `q${index}`,
                        size: p.size,
                        ...(p.bullet ? { bullet: { type: "bullet" as const } } : {}),
                        ...(p.keepTogether ? { keepTogether: true } : {}),
                        ...(p.keepWithNext ? { keepWithNext: true } : {}),
                    }));
                    const laid = await layoutSpec(page(flow({ x: 0.5, y: 0.5, w: 2.5 * count, h }, content, { id: "f", columns: count, gap: 0.2, style: { font: "Arial" }, continue: {} })), { renderer });
                    const placed: string[] = [];

                    for (const box of boxes(laid.spec)) {
                        const measured = await measureText(box.content, { width: Number(box.frame.w), style: box.style, renderer });

                        for (const line of measured.lines) {
                            expect(line.bottom).toBeLessThanOrEqual(Number(box.frame.h) - INSET + 0.001);
                        }

                        for (const [index, joined] of texts(box).entries()) {
                            const paragraphs = typeof box.content === "string" ? [] : box.content;

                            // The rest of a split paragraph has no id and continues the one before it.
                            if (index === 0 && paragraphs[0]?.id === undefined && placed.length) {
                                placed[placed.length - 1] += joined;
                            } else {
                                placed.push(joined);
                            }
                        }
                    }

                    expect(laid.flows[0]?.overflow).toEqual([]);
                    // Less the line breaks and spaces a split leaves out.
                    expect(placed.map(joined => joined.replaceAll(/[\n ]/g, ""))).toEqual(content.map(p => p.runs.join("").replaceAll(/[\n ]/g, "")));
                }),
                { seed: FUZZ_SEED, numRuns: fuzzRuns(8) },
            );
        },
        fuzzTimeout(120_000),
    );
});
