import { describe, expect, test } from "bun:test";
import { MAX_ELEMENT_DEPTH, readComponentDisplayList, readDocumentDisplayList } from "@pdflapas/model";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { PAGE_SIZES } from "../packages/pptxgenjs/src/pageLayouts";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";

const TEXT = {
    kind: "text",
    face: 0,
    size: 16,
    x: 0,
    y: 12,
    color: [0, 0, 0, 1],
    text: "Lö",
    glyphs: [
        [1, 9, 0, 0, 0, 1],
        [2, 9, 0, 0, 1, 2],
    ],
    embolden: 0,
    skew: 0,
};
const IMAGE = { kind: "image", x: -2.5, y: 0, width: 100, height: 70.25, src: "data:image/png;base64,iVBORw0KGgo=" };
const LINEAR = {
    kind: "linearGradient",
    x1: 0,
    y1: 25,
    x2: 100,
    y2: 25,
    path: "M0,0 L100,0 L100,50 Z",
    stops: [
        [0, 255, 0, 0, 1],
        [0.5, 255, 0, 0, 0],
        [1, 0, 0, 255, 1],
    ],
};
const RADIAL = { kind: "radialGradient", cx: 50, cy: 25, rx: 70.5, ry: 35, path: "M0,0 L100,0 L100,50 Z", stops: [[0, 1, 2, 3, 1]] };
// A 2 x 2 px mask: 4 bytes.
const SHADOW = { kind: "shadow", x: -5, y: 3, width: 2, height: 2, color: [0, 0, 0, 0.5], alpha: "AH+A/w==" };
const LIST = {
    version: 1,
    faces: [{ kind: "file", file: 0, index: 0, family: "Lorem" }],
    components: [
        {
            x: 96,
            y: 96,
            width: 384,
            height: 48,
            ops: [
                { kind: "opacity", opacity: 0.5, ops: [{ kind: "clip", path: "M0,0 L384,0 L384,48 Z", ops: [{ kind: "fill", path: "M0,0 C1,2 3,4 5,6 Q7,8 9,10 Z", evenOdd: false, color: [255, 0, 0, 1] }, TEXT] }] },
                IMAGE,
                { kind: "stroke", path: "M1.5,1.5 L44.5,1.5 L44.5,24.5 L1.5,24.5 Z", width: 3, color: [0, 0, 255, 0.5] },
                { kind: "transform", matrix: [-1, 0.5, 0, 2, 0.25, -7], ops: [LINEAR, RADIAL] },
                SHADOW,
            ],
        },
    ],
};
const json = (value: unknown) => JSON.stringify(value);
const reason = (value: unknown) => {
    const read = readComponentDisplayList(typeof value === "string" ? value : json(value));

    return read.kind === "invalid" ? read.reason : "valid";
};

describe("component display list", () => {
    test("reads the list @pdflapas/wasm writes, back to the same values", async () => {
        const renderer = await createWasmRenderer({ fonts: await loadSystemFonts({ match: /^LiberationSans-(Regular|Bold)\.ttf$/ }) });
        const deck = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { renderer });

        deck.registerComponent("test/text", 1, { render: () => `<p style="margin:0;opacity:0.5;border-radius:4px;overflow:hidden;background:#E0E0E0;font-family:'Liberation Sans'"><b>Lorem</b> ipsum 😀</p>` });
        deck.addSlide().addComponent({ type: "test/text", version: 1, props: {} }, { x: 1, y: 1, w: 4, h: 0.5 });
        const written = renderer.componentDisplayList(await deck.toHtml());
        const read = readComponentDisplayList(written);

        expect(read.kind).toBe("list");
        expect(read.kind === "list" && read.list).toEqual(JSON.parse(written));
        expect(read.kind === "list" && read.list.components[0]).toMatchObject({ x: 96, y: 96, width: 384, height: 48 });
        renderer.close();
        expect(readComponentDisplayList(json(LIST))).toEqual({ kind: "list", list: LIST as never });
    });

    test("resolves generic families, weights and fallback as Chromium does with the renderer's fonts (#880)", async () => {
        // Open faces only, as in the visual image: no Times New Roman, Arial or Courier New, so their aliases.
        const renderer = await createWasmRenderer({ fonts: await loadSystemFonts({ match: /^(LiberationSans-(Regular|Bold|Italic)|LiberationSerif-Regular|LiberationMono-Regular)\.ttf$|^NotoSansCJK-Regular\.ttc$/ }) });
        const deck = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { renderer });
        const markup = [
            `<p style="font-family:serif">serif</p><p style="font-family:sans-serif">sans</p><p style="font-family:monospace">mono</p><p style="font-family:fantasy">fantasy</p><p style="font-family:'No Such Face'">nogeneric</p>`,
            `<p style="font-family:Arial"><span style="font-weight:300">w300</span> <span style="font-weight:600">w600</span> <i>italic</i> <span style="font-style:oblique">oblique</span> <b><i>bolditalic</i></b></p>`,
            `<p style="font-family:'No Such Face', 'Times New Roman'">missing</p><p style="font-family:Arial">x 中</p><p lang="ko" style="font-family:Arial">中</p>`,
        ].join("");

        deck.registerComponent("test/fonts", 1, { render: () => `<div style="font-size:12px">${markup}</div>` });
        deck.addSlide().addComponent({ type: "test/fonts", version: 1, props: {} }, { x: 0.5, y: 0.5, w: 8, h: 4 });
        const read = readComponentDisplayList(renderer.componentDisplayList(await deck.toHtml()));

        renderer.close();
        if (read.kind !== "list") {
            throw new Error(read.reason);
        }

        const runs: string[] = [];

        for (const op of read.list.components[0]?.ops ?? []) {
            if (op.kind !== "text" || op.text.trim() === "") {
                continue;
            }

            const face = read.list.faces[op.face];
            const synthesis = `${op.embolden > 0 ? " emboldened" : ""}${op.skew !== 0 ? " slanted" : ""}`;

            runs.push(`${op.text.trim()}: ${face?.family}${synthesis}`);
        }

        // A list without a generic family ends with serif. Italic and oblique draw the italic face; bold italic has no
        // face, so the italic one is emboldened.
        expect(runs).toEqual([
            "serif: Liberation Serif",
            "sans: Liberation Sans",
            "mono: Liberation Mono",
            "fantasy: Liberation Serif",
            "nogeneric: Liberation Serif",
            "w300: Liberation Sans",
            "w600: Liberation Sans",
            "italic: Liberation Sans",
            "oblique: Liberation Sans",
            "bolditalic: Liberation Sans emboldened",
            "missing: Liberation Serif",
            "x: Liberation Sans",
            "中: Noto Sans CJK JP",
            "中: Noto Sans CJK KR",
        ]);
    });

    test("names what a malformed list breaks, never trusting its shape", () => {
        const component = LIST.components[0]!;
        const withOps = (ops: unknown[]) => ({ ...LIST, components: [{ ...component, ops }] });
        let nested: unknown = { kind: "fill", path: "Z", evenOdd: true, color: [0, 0, 0, 1] };

        for (let depth = 0; depth <= 3 * MAX_ELEMENT_DEPTH + 2; depth++) {
            nested = { kind: "opacity", opacity: 1, ops: [nested] };
        }

        expect(reason("{")).toStartWith("not JSON");
        expect(reason([])).toBe("not an object");
        expect(reason({ ...LIST, version: 2 })).toBe("version 2, expected 1");
        expect(reason({ ...LIST, faces: {} })).toBe("faces is not an array");
        expect(reason({ ...LIST, components: {} })).toBe("components is not an array");
        expect(reason({ ...LIST, faces: [{ kind: "resource", url: "https://example.test/a.ttf", index: 0, family: "A" }] })).toBe("face 0 is neither a font file's face nor an embedded font");
        expect(reason({ ...LIST, faces: [{ kind: "file", file: -1, index: 0, family: "Lorem" }] })).toBe("face 0 is neither a font file's face nor an embedded font");
        expect(reason({ ...LIST, faces: [{ kind: "embedded", font: 0 }] })).toBe("face 0 has no family");
        expect(reason({ ...LIST, components: [{ ...component, width: "384" }] })).toBe("component 0 has no box");
        expect(reason(withOps([{ kind: "fill", path: "M0,0 l1,1", evenOdd: false, color: [0, 0, 0, 1] }]))).toBe("component 0 op 0: path is not absolute SVG path data");
        expect(reason(withOps([{ kind: "fill", path: "Z", evenOdd: false, color: [256, 0, 0, 1] }]))).toBe("component 0 op 0: a fill needs a colour and evenOdd");
        expect(reason(withOps([{ kind: "stroke", path: "Z", width: -1, color: [0, 0, 0, 1] }]))).toBe("component 0 op 0: a stroke needs a colour and a width of 0 or more");
        expect(reason(withOps([{ kind: "opacity", opacity: 2, ops: [] }]))).toBe("component 0 op 0: opacity is not between 0 and 1");
        expect(reason(withOps([{ kind: "clip", path: "Z", ops: {} }]))).toBe("component 0 op 0: ops is not an array");
        expect(reason(withOps([{ ...TEXT, face: 1 }]))).toBe("component 0 op 0: a text run needs a listed face, a size, a pen, embolden and skew");
        expect(reason(withOps([{ ...TEXT, glyphs: [[1, 9, 0, 0, 0, 3]] }]))).toBe("component 0 op 0: glyph 0 is not [id, advance, dx, dy, start, end] within the run's text");
        expect(reason(withOps([{ ...TEXT, glyphs: [[1, 9, 0, 0]] }]))).toBe("component 0 op 0: a glyph is not [id, advance, dx, dy, start, end]");
        expect(reason(withOps([{ ...IMAGE, src: "a.png" }]))).toBe("component 0 op 0: an image needs a rectangle and a data: URI");
        expect(reason(withOps([{ ...IMAGE, width: -1 }]))).toBe("component 0 op 0: an image needs a rectangle and a data: URI");
        expect(reason(withOps([{ kind: "gradient" }]))).toBe('component 0 op 0: unknown kind "gradient"');
        expect(reason(withOps([{ ...LINEAR, stops: [] }]))).toBe("component 0 op 0: a gradient needs stops");
        expect(
            reason(
                withOps([
                    {
                        ...LINEAR,
                        stops: [
                            [0.5, 0, 0, 0, 1],
                            [0.25, 0, 0, 0, 1],
                        ],
                    },
                ]),
            ),
        ).toBe("component 0 op 0: stop 1 is not [offset, r, g, b, a] with offsets ascending from 0 to 1");
        expect(reason(withOps([{ ...LINEAR, stops: [[0, 0, 0, 0]] }]))).toBe("component 0 op 0: stop 0 is not [offset, r, g, b, a] with offsets ascending from 0 to 1");
        expect(reason(withOps([{ ...LINEAR, x2: "100" }]))).toBe("component 0 op 0: a linear gradient needs its two ends");
        expect(reason(withOps([{ ...LINEAR, path: "m0,0" }]))).toBe("component 0 op 0: path is not absolute SVG path data");
        expect(reason(withOps([{ ...RADIAL, ry: 0 }]))).toBe("component 0 op 0: a radial gradient needs a centre and radii above 0");
        expect(reason(withOps([{ kind: "transform", matrix: [1, 0, 0, 1, 0], ops: [] }]))).toBe("component 0 op 0: a transform needs six numbers");
        expect(reason(withOps([{ ...SHADOW, x: 0.5 }]))).toBe("component 0 op 0: a shadow needs a whole px rectangle, a colour and its mask");
        expect(reason(withOps([{ ...SHADOW, width: 4 }]))).toBe("component 0 op 0: a shadow's mask is not base64 of width x height bytes");
        expect(reason(withOps([nested]))).toEndWith(`groups nest deeper than ${3 * MAX_ELEMENT_DEPTH + 1}`);
    });
});

describe("document display list", () => {
    const PAGE = { width: 384, height: 288, ops: [TEXT], links: [{ x: 0, y: 10, width: 50, height: 20, page: 1, top: 16 }] };
    const DOCUMENT = {
        version: 1,
        faces: [{ kind: "resource", url: "https://example.test/a.ttf", index: 0, family: "A" }],
        title: null,
        pages: [PAGE, { ...PAGE, width: 576, links: [{ x: 1, y: 2, width: 3, height: 4, uri: "https://example.com/", tooltip: "Out" }] }],
    };
    const documentReason = (value: unknown) => {
        const read = readDocumentDisplayList(json(value));

        return read.kind === "invalid" ? read.reason : "valid";
    };

    test("reads pages, their links and resource faces", () => {
        const read = readDocumentDisplayList(json(DOCUMENT));

        expect(read.kind === "list" && read.list.title).toBeUndefined();
        expect(read.kind === "list" && read.list.faces).toEqual(DOCUMENT.faces as never);
        expect(read.kind === "list" && read.list.pages.map(({ width, links }) => [width, links])).toEqual([
            [384, [{ x: 0, y: 10, width: 50, height: 20, target: { kind: "page", page: 1, top: 16 }, tooltip: undefined }]],
            [576, [{ x: 1, y: 2, width: 3, height: 4, target: { kind: "uri", uri: "https://example.com/" }, tooltip: "Out" }]],
        ]);
        expect(readDocumentDisplayList(json({ ...DOCUMENT, title: "T" }))).toMatchObject({ kind: "list", list: { title: "T" } });
    });

    test("names what a malformed list breaks", () => {
        expect(documentReason({ ...DOCUMENT, title: 1 })).toBe("pages is not an array or title is not a string or null");
        expect(documentReason({ ...DOCUMENT, pages: [{ ...PAGE, width: 0 }] })).toBe("page 0 has no size or links");
        expect(documentReason({ ...DOCUMENT, pages: [PAGE] })).toBe("page 0 link 0 goes neither to a URL nor to a page");
        expect(documentReason({ ...DOCUMENT, pages: [{ ...PAGE, links: [{ x: 0 }] }] })).toBe("page 0 link 0 has no box");
        expect(documentReason({ ...DOCUMENT, pages: [{ ...PAGE, ops: [{ ...TEXT, face: 1 }], links: [] }] })).toBe("page 0 op 0: a text run needs a listed face, a size, a pen, embolden and skew");
    });
});
