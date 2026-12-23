// PuppeteerGen addFlow() (#1078): addText()'s runs and options flowed through columns and onto new slides by the core
// flow layout, each box drawing the caller's options, its lines broken where the renderer breaks them.
import { afterAll, describe, expect, test } from "vitest";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type PptxGenJS from "pptxgenjs";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { type FlowTextProps, layoutCompatFlow } from "../packages/pptxgenjs/src/addFlow";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";
import { installedAdvances } from "./installedFonts";
import { onPath } from "./onPath";

const ready = existsSync(resolve(import.meta.dirname, "../packages/wasm/src/pdf_wasm_bg.wasm")) && installedAdvances("Arial") !== undefined;
const renderer = ready ? await createWasmRenderer({ fonts: await loadSystemFonts(), onMissingFont: "ignore" }) : undefined;

afterAll(() => renderer?.close());

const LOREM = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris.";

/** Each text object's paragraphs in a deck's model: their text and their bullet's marker. */
function drawn(pres: PuppeteerGen): { text: string; marker: string }[][] {
    const boxes: { text: string; marker: string }[][] = [];

    for (const slide of pres.getModel().slides) {
        for (const object of slide.objects) {
            const paragraphs = [];

            for (const paragraph of object.kind === "text" ? object.text.paragraphs : []) {
                let text = "";

                for (const run of paragraph.runs) {
                    text += run.text;
                }

                paragraphs.push({ text, marker: paragraph.bullet?.marker ?? "" });
            }

            boxes.push(paragraphs);
        }
    }

    return boxes;
}

test("the flow layout returns an option it cannot honour as a value; only addFlow() throws it (#1141)", async () => {
    const page = { width: 10, height: 5.625 };
    const measure = (): Promise<{ lines: [] }> => Promise.reject(new Error("not measured"));

    await expect(layoutCompatFlow("Hi", { x: 0.5, y: 0.5, w: 3 }, page, "skipped", measure)).resolves.toEqual({ kind: "invalid", error: new TypeError("addFlow(): `h` is required; a flow fills the frame its x, y, w and h give") });
    await expect(layoutCompatFlow([{ text: "Hi", options: { widows: 0 } }], { x: 0.5, y: 0.5, w: 3, h: 1 }, page, "skipped", measure)).resolves.toMatchObject({ kind: "invalid", error: expect.any(TypeError) });
});

describe.skipIf(!ready)("addFlow", () => {
    test("flows runs through columns and onto slides on a master, each box drawing the caller's options", async () => {
        const pres = new PuppeteerGen(undefined, { renderer });

        pres.defineSlideMaster({ title: "MORE", objects: [{ text: { text: "Continued", options: { x: 0.5, y: 0.1, w: 4, h: 0.4 } } }] });

        const slide = pres.addSlide();
        const text: FlowTextProps[] = [
            { text: "Heading", options: { bold: true, breakLine: true, keepWithNext: true } },
            { text: `${LOREM} ${LOREM}`, options: { color: "C00000", breakLine: true } },
            { text: LOREM, options: { bullet: true } },
            { text: LOREM, options: { bullet: true } },
        ];
        const before = structuredClone(text);
        const options = { x: 0.5, y: 0.5, w: 6.5, h: 1.6, columns: 2, gap: 0.5, fontFace: "Arial", fontSize: 14, continue: { masterName: "MORE", y: 0.6, h: 2 } };
        const result = await pres.addFlow(slide, text, options);
        const boxes = drawn(pres);

        expect(result.slides[0]).toBe(slide);
        expect(result.slides.length).toBeGreaterThan(1);
        expect(result.overflow).toEqual([]);
        expect(text).toEqual(before);
        // Two columns 3in wide, then the continuation's frame on the master, under its text.
        const first = pres.getModel().slides[0]!.objects;

        expect(first.map(object => [object.style.geometry.x, object.style.geometry.width])).toEqual([
            [48, 288],
            [384, 288],
        ]);
        expect(pres.getModel().slides[1]!.objects[0]).toMatchObject({ kind: "text" });
        expect(boxes[2]?.[0]?.text).toBe("Continued");

        // Every word is drawn once, in order, a split paragraph in two boxes; its rest has a bullet with no glyph.
        let joined = "";
        const markers: string[] = [];

        for (const box of boxes) {
            for (const paragraph of box) {
                if (paragraph.text !== "Continued") {
                    joined += paragraph.text;
                    markers.push(paragraph.marker);
                }
            }
        }

        expect(joined.replaceAll(" ", "")).toBe(`Heading${LOREM}${LOREM}${LOREM}${LOREM}`.replaceAll(" ", ""));
        expect(markers).toContain("\u00A0");
        expect(markers.filter(marker => marker === "•")).toHaveLength(2);
        expect(first[0]?.kind === "text" && first[0].text.paragraphs[1]?.runs[0]?.color).toBe("#C00000");
    });

    const items: PptxGenJS.TextProps[] = [];
    const lines: string[] = [];
    // A paragraph without a bullet at level 1 leaves the level-0 list open, as addText() counts it.
    const indented: PptxGenJS.TextProps[] = [];

    for (let index = 0; index < 12; index++) {
        items.push({ text: index === 4 ? LOREM : `Item ${index}`, options: { bullet: { type: "number" }, breakLine: true } });
        lines.push(index === 4 ? LOREM : `Item ${index}`);
        indented.push(index === 4 ? { text: LOREM, options: { indentLevel: 1, breakLine: true } } : { text: `Item ${index}`, options: { bullet: { type: "number" }, breakLine: true } });
    }

    test.each([
        ["on each run", items, {}, "12."],
        ["on the box", lines.join("\n"), { bullet: { type: "number" } } as const, "12."],
        ["around an indented paragraph without one", indented, {}, "11."],
    ])("numbered paragraphs count on across boxes as in one addText() box, numbered %s", async (_, text, numbering, last) => {
        const options = { x: 0.5, y: 0.5, w: 4, h: 1.2, columns: 2, gap: 0.5, fontFace: "Arial", fontSize: 14, continue: {}, ...numbering };
        const pres = new PuppeteerGen(undefined, { renderer });

        await pres.addFlow(pres.addSlide(), text, options);

        const whole = new PuppeteerGen(undefined, { renderer });

        whole.addSlide().addText(text, { x: 0.5, y: 0.5, w: 1.75, h: 7, fontFace: "Arial", fontSize: 14, ...numbering });

        /** The numbers drawn, in order. */
        const numbers = (deck: PuppeteerGen): string[] => {
            const found: string[] = [];

            for (const box of drawn(deck)) {
                for (const { marker } of box) {
                    if (marker !== "\u00A0" && marker !== "") {
                        found.push(marker);
                    }
                }
            }

            return found;
        };

        expect(drawn(pres).length).toBeGreaterThan(2);
        expect(numbers(pres)).toEqual(numbers(whole));
        expect(numbers(whole).at(-1)).toBe(last);
    });

    test("continuation slides go right after the flow's slide, and the slides after it number on from them", async () => {
        const pres = new PuppeteerGen(undefined, { renderer });
        const first = pres.addSlide();
        const last = pres.addSlide();

        last.addText("Last", { x: 0.5, y: 0.5, w: 3, h: 0.5 });
        last.slideNumber = { x: 9, y: 5 };

        const { slides } = await pres.addFlow(first, `${LOREM} ${LOREM}`, { x: 0.5, y: 0.5, w: 3, h: 0.8, fontFace: "Arial", fontSize: 14, continue: {} });
        const order: string[] = [];

        for (const slide of pres.getModel().slides) {
            let text = "";

            for (const object of slide.objects) {
                for (const paragraph of object.kind === "text" ? object.text.paragraphs : []) {
                    for (const run of paragraph.runs) {
                        text += `${run.text}|`;
                    }
                }
            }

            order.push(text.startsWith("Last") ? text : "flow");
        }

        expect(slides.length).toBeGreaterThan(2);
        expect(order).toEqual([...slides.map(() => "flow"), `Last|${slides.length + 1}|`]);
    });

    test("a second continuing flow on a slide goes on after the first flow's slides, and after theirs (#1139)", async () => {
        const pres = new PuppeteerGen(undefined, { renderer });
        const first = pres.addSlide();
        const frame = { y: 0.5, w: 3, h: 0.8, fontFace: "Arial", fontSize: 14, continue: {} };

        pres.addSlide().addText("Last", { x: 0.5, y: 0.5, w: 3, h: 0.5 });

        const a = await pres.addFlow(first, "alpha ".repeat(60), { ...frame, x: 0.5 });
        // A flow from the first flow's last slide, whose slides the next flow on the first slide follows too.
        const c = await pres.addFlow(a.slides.at(-1)!, "charlie ".repeat(40), { ...frame, x: 5 });
        const b = await pres.addFlow(first, "bravo ".repeat(60), { ...frame, x: 5 });
        const order: string[] = [];

        for (const slide of pres.getModel().slides) {
            const marks: string[] = [];

            for (const object of slide.objects) {
                const run = object.kind === "text" ? (object.text.paragraphs[0]?.runs[0]?.text ?? "") : "";

                marks.push(run === "Last" ? "last" : run.charAt(0));
            }

            order.push(marks.join(""));
        }

        expect(c.slides.length).toBeGreaterThan(1);
        expect(b.slides.length).toBeGreaterThan(1);
        expect(order).toEqual(["ab", ...a.slides.slice(1, -1).map(() => "a"), "ac", ...c.slides.slice(1).map(() => "c"), ...b.slides.slice(1).map(() => "b"), "last"]);
    });

    test.skipIf(!onPath("pdftotext")).each([
        ["", [{ text: `${LOREM} ${LOREM}` }]],
        [" after a soft break", [{ text: "A short line" }, { text: `${LOREM} ${LOREM}`, options: { softBreakBefore: true } }]],
    ] as const)("draws the line before a split justified to the column's edge%s", async (_, text) => {
        const pres = new PuppeteerGen(undefined, { renderer });
        const box = { fontFace: "Arial", fontSize: 14, align: "justify" } as const;
        const measured = await pres.measureText("A\nB", { ...box, w: 3 });
        const [one, two] = measured.lines;
        // Three lines, the 0.05in insets above and below, and a hair.
        const h = 3 * ((two?.top ?? 0) - (one?.top ?? 0)) + 0.11;

        await pres.addFlow(pres.addSlide(), [...text], { ...box, x: 0.5, y: 0.5, w: 6.5, h, columns: 2, gap: 0.5, continue: {} });

        const directory = await mkdtemp(join(tmpdir(), "add-flow-justify-"));
        let bbox = "";

        try {
            const file = join(directory, "flow.pdf");

            await writeFile(file, await pres.toPdf());
            bbox = spawnSync("pdftotext", ["-bbox", "-f", "1", "-l", "1", file, "-"]).stdout.toString();
        } finally {
            await rm(directory, { recursive: true, force: true });
        }

        // Each line's right end in the first column (left of 3.5in, in pt), by its top.
        const ends = new Map<number, number>();

        for (const [, left = "", top = "", right = ""] of bbox.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)"/g)) {
            if (Number(left) < 3.5 * 72) {
                ends.set(Math.round(Number(top)), Math.max(ends.get(Math.round(Number(top))) ?? 0, Number(right)));
            }
        }

        const lines = [...ends.entries()].sort(([a], [b]) => a - b).map(([, end]) => end);
        const [first = 0, second = 0, last = 0] = lines;
        // The full line that the soft break leaves out of the reckoning: the first, or the one after the short line.
        const full = text.length === 1 ? first : second;

        expect(lines).toHaveLength(3);
        expect(Math.abs(last - full)).toBeLessThan(0.5);

        if (text.length > 1) {
            // The line the soft break ends stays as it is.
            expect(full - first).toBeGreaterThan(36);
        }
    });

    test("ids stay unique when continuation slides move a chart's slide on and a component goes on a new one", async () => {
        const pres = new PuppeteerGen(undefined, { renderer });
        const first = pres.addSlide();
        const moved = pres.addSlide();
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect id="face" width="10" height="10"/></svg>';

        pres.registerComponent("test/face", 1, { render: (_props, context) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect id="${context.idPrefix}-face" width="10" height="10"/></svg>` });
        // The chart is the moved slide's object 1, scoped "slide-2-object-1" when it is added.
        moved.addText("Before", { x: 0.5, y: 0.5, w: 3, h: 0.5 });
        moved.addChartEx({ renderer: "svg", svg }, { x: 4, y: 1, w: 1, h: 1 });

        const { slides } = await pres.addFlow(first, `${LOREM} ${LOREM}`, { x: 0.5, y: 0.5, w: 3, h: 0.8, fontFace: "Arial", fontSize: 14, continue: {} });

        // The new second slide's object 1, after its flow box.
        slides[1]?.addComponent({ type: "test/face", version: 1, props: {} }, { x: 4, y: 1, w: 1, h: 1 });

        const ids: string[] = [];

        for (const [, id = ""] of (await pres.toHtml()).html.matchAll(/\sid="([^"]+)"/g)) {
            ids.push(id);
        }

        // Both are scoped by their slide's position when the HTML is written, so they differ; the chart's scope when it
        // was added, which the component's now is, only checks its SVG.
        expect(ids.filter(id => id.endsWith("-face")).sort()).toEqual(["slide-2-object-1-face", `slide-${slides.length + 1}-object-1-face`]);
        expect(new Set(ids).size).toBe(ids.length);
    });

    test("text with a lone surrogate splits, its boxes drawing what one addText() box draws (#1137)", async () => {
        // What slicing through an emoji's surrogate pair leaves.
        const text = `Cut \uD83D short ${LOREM} ${LOREM}`;
        const pres = new PuppeteerGen(undefined, { renderer });
        const { slides } = await pres.addFlow(pres.addSlide(), text, { x: 0.5, y: 0.5, w: 3, h: 0.8, fontFace: "Arial", fontSize: 14, continue: {} });
        const whole = new PuppeteerGen(undefined, { renderer });

        whole.addSlide().addText(text, { x: 0.5, y: 0.5, w: 3, h: 7, fontFace: "Arial", fontSize: 14 });

        let flowed = "";

        for (const box of drawn(pres)) {
            flowed += box[0]?.text ?? "";
        }

        expect(slides.length).toBeGreaterThan(1);
        expect(flowed.replaceAll(" ", "")).toBe((drawn(whole)[0]?.[0]?.text ?? "").replaceAll(" ", ""));
        expect(flowed).toContain("\uD83D");
    });

    test("text that does not fit is returned and warned about; options a flow cannot honour throw", async () => {
        const pres = new PuppeteerGen(undefined, { renderer });
        const slide = pres.addSlide();
        const frame = { x: 0.5, y: 0.5, w: 3, h: 0.8, fontFace: "Arial", fontSize: 14 };
        const result = await pres.addFlow(slide, `${LOREM}\nSecond paragraph`, frame);

        expect(result.slides).toEqual([slide]);
        expect(result.overflow.at(-1)?.text).toBe("Second paragraph");
        expect(pres.warnings().join("\n")).toContain("addFlow(): text did not fit");

        await expect(pres.addFlow(slide, "Hi", { x: 0.5, y: 0.5, w: 3 })).rejects.toThrow("`h` is required");
        await expect(pres.addFlow(slide, "Hi", { ...frame, fit: "shrink" })).rejects.toThrow(TypeError);
        await expect(pres.addFlow(slide, "Hi", { ...frame, valign: "middle" })).rejects.toThrow("top-aligned");
        await expect(pres.addFlow(slide, "Hi", { ...frame, columns: 0 })).rejects.toThrow("`columns` must be an integer");
        // A misspelled break or a keep flag that is not a boolean is refused, not taken for a column break (#1140).
        await expect(
            pres.addFlow(
                slide,
                [
                    { text: "a", options: { breakLine: true } },
                    { text: "b", options: { breakBefore: "pagee" as never } },
                ],
                frame,
            ),
        ).rejects.toThrow(new TypeError('addFlow(): `breakBefore` must be "column" or "page", not pagee'));
        await expect(pres.addFlow(slide, [{ text: "a", options: { keepWithNext: "yes" as never } }], frame)).rejects.toThrow("addFlow(): `keepWithNext` must be true or false, not yes");
        await expect(pres.addFlow(slide, [{ text: "a", options: { keepTogether: 1 as never } }], frame)).rejects.toThrow("addFlow(): `keepTogether` must be true or false, not 1");
        await expect(pres.addFlow(slide, "Hi", { ...frame, keepTogether: "no" as never })).rejects.toThrow("addFlow(): `keepTogether` must be true or false, not no");
        await expect(pres.addFlow(slide, "Hi", { ...frame, h: 0.1 })).rejects.toThrow(new RangeError("addFlow(): `h` is too short for one line of the flow's text in a column"));
        await expect(pres.addFlow(slide, "Hi", { ...frame, columns: 4, gap: 1 })).rejects.toThrow("addFlow(): `w` leaves no width");
    });
});
