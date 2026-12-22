// Core spec parity for text-heavy documents (#1066): bullets and numbering, levels, hanging indents, tab stops, page
// backgrounds and links to a page, each equal to the PptxGenJS-style deck that draws the same.
import { describe, expect, test } from "vitest";
import type PptxGenJS from "pptxgenjs";
import { CoreValidationError, type DocumentSpec, image, table, text, toHtml, toModel } from "../packages/pptxgenjs/src/core/browser";
import { PuppeteerGen } from "../packages/pptxgenjs/src/html";
import { PAGE_SIZES } from "../packages/pptxgenjs/src/pageLayouts";
import type { RenderingTarget } from "../packages/pptxgenjs/src/target/index";

const TARGETS: readonly RenderingTarget[] = ["powerpoint", "libreoffice"];
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const SPEC: DocumentSpec = {
    version: 1,
    pageSize: "16:9",
    pages: [
        {
            background: { color: "#F2F2F2" },
            objects: [
                text(
                    { x: 0.5, y: 0.5, w: 6, h: 3 },
                    [
                        { runs: ["First"] },
                        { runs: ["Second, ", { text: "bold", bold: true }] },
                        { runs: ["Nested"], bullet: { type: "bullet", char: "–", level: 1, indent: 18 } },
                        { runs: ["Plain"], bullet: false },
                        { runs: ["One"], bullet: { type: "number" } },
                        { runs: ["Two"], bullet: { type: "number" } },
                        { runs: ["iv"], bullet: { type: "number", style: "romanLcParenR", start: 4, level: 1 } },
                        { runs: ["Name\tValue"], tabStops: [{ position: 2 }, { position: 4, align: "right" }] },
                        { runs: [{ text: "Go to page 2", link: { page: 2 } }] },
                    ],
                    { style: { bullet: { type: "bullet" } } },
                ),
                table({ x: 7, y: 0.5, w: 2.5 }, [[{ content: [{ runs: ["Cell item"], bullet: { type: "bullet", char: "▪" } }] }]]),
            ],
        },
        { background: { image: { data: PNG } }, objects: [image({ x: 1, y: 1, w: 1, h: 1 }, { data: PNG }, { link: { page: 1 } })] },
    ],
};

/** The same document through the PptxGenJS-compatible API. */
function compatDeck(target: RenderingTarget): PuppeteerGen {
    const deck = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { target });
    const first = deck.addSlide();
    const box: PptxGenJS.TextPropsOptions = { fontFace: "Calibri", fontSize: 18, valign: "top", margin: [7.2, 7.2, 3.6, 3.6] };

    first.background = { color: "F2F2F2" };
    first.addText(
        [
            { text: "First", options: { bullet: true, breakLine: true } },
            { text: "Second, ", options: { bullet: true } },
            { text: "bold", options: { bold: true, breakLine: true } },
            { text: "Nested", options: { bullet: { characterCode: "2013", indent: 18 }, indentLevel: 1, breakLine: true } },
            { text: "Plain", options: { breakLine: true } },
            { text: "One", options: { bullet: { type: "number" }, breakLine: true } },
            { text: "Two", options: { bullet: { type: "number" }, breakLine: true } },
            { text: "iv", options: { bullet: { type: "number", style: "romanLcParenR", numberStartAt: 4 }, indentLevel: 1, breakLine: true } },
            {
                text: "Name\tValue",
                options: {
                    bullet: true,
                    tabStops: [
                        { position: 2, alignment: "l" },
                        { position: 4, alignment: "r" },
                    ],
                    breakLine: true,
                },
            },
            // A link keeps the colour and underline it inherits in core.
            { text: "Go to page 2", options: { bullet: true, color: "000000", underline: { style: "none" }, hyperlink: { slide: 2 } } },
        ],
        { x: 0.5, y: 0.5, w: 6, h: 3, ...box },
    );
    first.addTable([[{ text: [{ text: "Cell item", options: { bullet: { characterCode: "25AA" } } }] }]], {
        x: 7,
        y: 0.5,
        colW: [2.5],
        fontFace: "Calibri",
        fontSize: 18,
        color: "000000",
        valign: "top",
        margin: [3.6, 7.2, 3.6, 7.2],
    });
    const second = deck.addSlide();

    second.background = { data: PNG };
    second.addImage({ data: PNG, x: 1, y: 1, w: 1, h: 1, hyperlink: { slide: 1 } });

    return deck;
}

describe("core spec parity for text-heavy documents", () => {
    test.each(TARGETS)("bullets, numbering, levels, tab stops, backgrounds and page links give the compatibility layer's model and HTML (%s)", async target => {
        const deck = compatDeck(target);
        const { value: model, warnings } = toModel(SPEC, { target });

        expect(model).toEqual(deck.getModel());
        expect(warnings).toEqual([]);
        expect((await toHtml(SPEC, { target })).value.html).toBe((await deck.toHtml()).html);
    });

    test("numbered paragraphs count per level, in their style, from their start", () => {
        const [object] = toModel(SPEC).value.slides[0]!.objects;
        const markers: string[] = [];

        for (const paragraph of object?.kind === "text" ? object.text.paragraphs : []) {
            markers.push(paragraph.bullet?.marker ?? "");
        }

        expect(markers).toEqual(["•", "•", "–", "", "1.", "2.", "iv)", "•", "•"]);
    });

    test.each([
        ["a bullet of two characters", { type: "bullet", char: "ab" }, "content[0].bullet.char", "expected one character"],
        ["a bullet outside the Basic Multilingual Plane", { type: "bullet", char: "😀" }, "content[0].bullet.char", "expected one character"],
        ["an unknown number style", { type: "number", style: "greek" }, "content[0].bullet.style", "Invalid option"],
        ["a list starting at 0", { type: "number", start: 0 }, "content[0].bullet.start", "Too small: expected number to be >=1"],
        ["a level past 8", { type: "bullet", level: 9 }, "content[0].bullet.level", "Too big: expected number to be <=8"],
        ["an unknown bullet type", { type: "dash" }, "content[0].bullet.type", 'expected a bullet of type "bullet" or "number"'],
    ])("refuses %s", (_name, bullet, path, message) => {
        const spec = { version: 1, pageSize: "16:9", pages: [{ objects: [{ kind: "text", frame: { x: 0, y: 0, w: 1, h: 1 }, content: [{ runs: ["a"], bullet }] }] }] };

        // `as`: the point is to pass what the types refuse.
        expect(() => toModel(spec as unknown as DocumentSpec)).toThrow(CoreValidationError);
        expect(() => toModel(spec as unknown as DocumentSpec)).toThrow(`pages[0].objects[0].${path}: ${message}`);
    });

    test.each([
        ["a page link to page 0", { kind: "text", frame: { x: 0, y: 0, w: 1, h: 1 }, content: [{ runs: [{ text: "a", link: { page: 0 } }] }] }, "pages[0].objects[0].content[0].runs[0].link.page", "Too small: expected number to be >=1"],
        ["a link url with no scheme", { kind: "text", frame: { x: 0, y: 0, w: 1, h: 1 }, content: [{ runs: [{ text: "a", link: { url: "example.com" } }] }] }, "pages[0].objects[0].content[0].runs[0].link.url", "expected an http:, https: or mailto: URL"],
        ["a javascript: link url", { kind: "image", frame: { x: 0, y: 0, w: 1, h: 1 }, data: PNG, link: { url: "javascript:alert(1)" } }, "pages[0].objects[0].link.url", "expected an http:, https: or mailto: URL"],
        ["a tab stop at 0", { kind: "text", frame: { x: 0, y: 0, w: 1, h: 1 }, content: [{ runs: ["a"], tabStops: [{ position: 0 }] }] }, "pages[0].objects[0].content[0].tabStops[0].position", "Too small: expected number to be >0"],
    ])("refuses %s", (_name, object, path, message) => {
        const spec = { version: 1, pageSize: "16:9", pages: [{ objects: [object] }] };

        expect(() => toModel(spec as unknown as DocumentSpec)).toThrow(`${path}: ${message}`);
    });

    test("a background is a colour or a picture, not both", () => {
        const spec = { version: 1, pageSize: "16:9", pages: [{ objects: [], background: { color: "#FFFFFF", image: { data: PNG } } }] };

        expect(() => toModel(spec as unknown as DocumentSpec)).toThrow("pages[0].background: expected a background { color } or { image }");
    });

    test("a background picture's path is confined by imageSources", async () => {
        const { toHtml: nodeToHtml } = await import("../packages/pptxgenjs/src/core/node");
        const spec: DocumentSpec = { version: 1, pageSize: "16:9", pages: [{ objects: [], background: { image: { path: "picture.png" } } }] };

        await expect(nodeToHtml(spec, { imageSources: { allowLocalPaths: false } })).rejects.toThrow("imageSources.allowLocalPaths is false");
    });
});
