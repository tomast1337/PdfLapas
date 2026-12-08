import { describe, expect, test } from "bun:test";
import { MAX_ELEMENT_DEPTH, readComponentDisplayList } from "@pdflapas/model";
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
const LIST = {
    version: 1,
    faces: [{ kind: "file", file: 0, index: 0, family: "Lorem" }],
    components: [
        { x: 96, y: 96, width: 384, height: 48, ops: [{ kind: "opacity", opacity: 0.5, ops: [{ kind: "clip", path: "M0,0 L384,0 L384,48 Z", ops: [{ kind: "fill", path: "M0,0 C1,2 3,4 5,6 Q7,8 9,10 Z", evenOdd: false, color: [255, 0, 0, 1] }, TEXT] }] }] },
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

    test("names what a malformed list breaks, never trusting its shape", () => {
        const component = LIST.components[0]!;
        const withOps = (ops: unknown[]) => ({ ...LIST, components: [{ ...component, ops }] });
        let nested: unknown = { kind: "fill", path: "Z", evenOdd: true, color: [0, 0, 0, 1] };

        for (let depth = 0; depth <= 2 * MAX_ELEMENT_DEPTH + 1; depth++) {
            nested = { kind: "opacity", opacity: 1, ops: [nested] };
        }

        expect(reason("{")).toStartWith("not JSON");
        expect(reason([])).toBe("not an object");
        expect(reason({ ...LIST, version: 2 })).toBe("version 2, expected 1");
        expect(reason({ ...LIST, faces: {} })).toBe("faces or components is not an array");
        expect(reason({ ...LIST, faces: [{ kind: "file", file: -1, index: 0, family: "Lorem" }] })).toBe("face 0 is neither a font file's face nor an embedded font");
        expect(reason({ ...LIST, faces: [{ kind: "embedded", font: 0 }] })).toBe("face 0 has no family");
        expect(reason({ ...LIST, components: [{ ...component, width: "384" }] })).toBe("component 0 has no box");
        expect(reason(withOps([{ kind: "fill", path: "M0,0 l1,1", evenOdd: false, color: [0, 0, 0, 1] }]))).toBe("component 0 op 0: path is not absolute SVG path data");
        expect(reason(withOps([{ kind: "fill", path: "Z", evenOdd: false, color: [256, 0, 0, 1] }]))).toBe("component 0 op 0: a fill needs a colour and evenOdd");
        expect(reason(withOps([{ kind: "opacity", opacity: 2, ops: [] }]))).toBe("component 0 op 0: opacity is not between 0 and 1");
        expect(reason(withOps([{ kind: "clip", path: "Z", ops: {} }]))).toBe("component 0 op 0: ops is not an array");
        expect(reason(withOps([{ ...TEXT, face: 1 }]))).toBe("component 0 op 0: a text run needs a listed face, a size, a pen, embolden and skew");
        expect(reason(withOps([{ ...TEXT, glyphs: [[1, 9, 0, 0, 0, 3]] }]))).toBe("component 0 op 0: glyph 0 is not [id, advance, dx, dy, start, end] within the run's text");
        expect(reason(withOps([{ ...TEXT, glyphs: [[1, 9, 0, 0]] }]))).toBe("component 0 op 0: a glyph is not [id, advance, dx, dy, start, end]");
        expect(reason(withOps([{ kind: "image" }]))).toBe('component 0 op 0: unknown kind "image"');
        expect(reason(withOps([nested]))).toEndWith(`groups nest deeper than ${2 * MAX_ELEMENT_DEPTH}`);
    });
});
