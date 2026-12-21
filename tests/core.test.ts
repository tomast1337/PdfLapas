// The experimental core spec API (#459, phase 1): validation, inheritance, and equivalence with the compatibility layer.
import { describe, expect, test } from "vitest";
import { resolve } from "node:path";
import * as esbuild from "esbuild";
import { CORE_DEFAULTS, CoreValidationError, type DocumentSpec, shape, text, toHtml, toModel } from "../packages/pptxgenjs/src/core/browser";
import { toModel as nodeToModel } from "../packages/pptxgenjs/src/core/node";
import { PuppeteerGen } from "../packages/pptxgenjs/src/html";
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
        toModel(spec as DocumentSpec);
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

        frame.x = 5;
        expect(built).toEqual({ kind: "shape", frame: { x: 1, y: 1, w: 2, h: 1 }, geometry: { preset: "rect" } });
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
            ["an unknown kind", base({ kind: "chart", frame }), "pages[1].objects[0].kind", 'kind "text" or "shape"'],
            ["a missing field", base({ kind: "shape", geometry: { preset: "rect" } }), "pages[1].objects[0].frame", "expected object"],
            ["an empty paragraph", base({ kind: "text", frame, content: [{ runs: [] }] }), "pages[1].objects[0].content[0].runs", "at least one run"],
            ["another spec version", { version: 2, pageSize: "16:9", pages: [] }, "version", "version 1"],
        ])("%s", (_name, spec, path, message) => {
            const issues = issuesOf(spec);

            expect(issues).toContainEqual({ path, message: expect.stringContaining(message) });
            expect(() => toModel(spec as DocumentSpec)).toThrow(path);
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
