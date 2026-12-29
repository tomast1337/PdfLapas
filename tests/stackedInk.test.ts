// #740, measured against PowerPoint's PDF export of synthetic decks: PowerPoint stacks a `wordArtVert` box whose text
// holds U+FE0F or U+20E3, and every box that takes its slot later, by glyph ink, each character its face's room above
// (0.166 of its win height), its glyf ink and a room below (369/2048 em in Arial and Calibri), a keycap its emoji and
// then its U+20E3 square (RENDERING_TARGETS.powerpoint.stackedText.ink).
import { afterAll, describe, expect, test } from "vitest";
import type PptxGenJS from "pptxgenjs";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type NormalizedTextRun, pixelsToPoints, POINTS_PER_INCH, pointsToPixels, pt, px } from "@pdflapas/model";
import { PdfLapasPowerPoint, readFontWinMetrics, readGlyphAdvances } from "../packages/pptxgenjs/src/index";
import type { GlyphAdvances } from "../packages/pptxgenjs/src/defaults";
import { fontMetricsLookup } from "../packages/pptxgenjs/src/fontMetrics";
import { type InkCarry, inkSlotText, takeInkSlot } from "../packages/pptxgenjs/src/normalize/inkCarry";
import { type TextInput } from "../packages/pptxgenjs/src/normalize/text";
import { normalizeText } from "./normalizers";
import { RENDERING_TARGETS } from "../packages/pptxgenjs/src/target";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";
import { spawnSync } from "node:child_process";
import { installedFontFile } from "./installedFonts";
import { onPath } from "./onPath";

afterAll(closeBrowser);

const KEYCAP = "1️⃣";
const EMOJI = "1\uFE0F";
const SQUARE = "\u20E3";
const NO_WARNINGS = () => {};
const codePoint = (character: string) => character.codePointAt(0) ?? 0;
// Arial's ink of L, o and m (glyf yMin, yMax) and its advances, the space mapped without ink.
const ARIAL_INK: GlyphAdvances = {
    unitsPerEm: 2048,
    advances: new Map([..."Lo m☺"].map(character => [codePoint(character), 1139])),
    ink: new Map<number, readonly [number, number]>([
        [codePoint("L"), [0, 1466]],
        [codePoint("o"), [-24, 1086]],
        [codePoint("m"), [0, 1086]],
        [codePoint("☺"), [-119, 1156]],
    ]),
};
const lookup = fontMetricsLookup(undefined, null, () => ({ kind: "advances", advances: ARIAL_INK }), NO_WARNINGS);
const BOX: PptxGenJS.TextPropsOptions = { fontFace: "Arial", fontSize: 18, vert: "wordArtVert" };
const stack = (text: TextInput, options: PptxGenJS.TextPropsOptions = {}, fonts = lookup, byInk = true) => normalizeText(text, { ...BOX, ...options }, "powerpoint", fonts, undefined, undefined, { byInk });
const texts = (runs: readonly NormalizedTextRun[] = []) => runs.map(run => run.text);

describe("stacked by glyph ink (#740)", () => {
    const ink = RENDERING_TARGETS.powerpoint.stackedText.kind === "columns" ? RENDERING_TARGETS.powerpoint.stackedText.ink : undefined;
    // 18pt is 24px; Arial's win height 2288 of 2048 units, its room above 0.166 of it.
    const em = 24 / 2048;
    const above = 0.166 * 2288 * em;
    const below = (369 / 2048) * 24;
    const line = 2288 * em;
    const emojiAbove = (0.166 * 2724) / 2048;

    test("the PowerPoint target's values: the rooms below, the emoji's win metrics and room, the U+20E3 square, 8 slots", () => {
        expect(ink).toEqual({
            textBelow: 369 / 2048,
            faceBelow: {
                arial: { regular: 369 / 2048, bold: 435 / 2048 },
                "times new roman": { regular: 315 / 2048, bold: 400 / 2048 },
                "segoe ui symbol": { regular: 305 / 2048, bold: 305 / 2048 },
                "microsoft jhenghei": { regular: 296 / 2048, bold: 307 / 2048 },
                "ms gothic": { regular: 295 / 2048, bold: 307 / 2048 },
                "malgun gothic": { regular: 532 / 2048, bold: 520 / 2048 },
                "yu gothic": { regular: 318 / 2048, bold: 318 / 2048 },
            },
            emoji: { winAscent: 2210 / 2048, winDescent: 514 / 2048 },
            emojiBelow: 305 / 2048,
            emojiInk: { "\u263A\uFE0F": 2306 / 2048, "\u2764\uFE0F": 2070 / 2048, "\u2600\uFE0F": 2312 / 2048, "\u2714\uFE0F": 1698 / 2048, "\u2708\uFE0F": 2312 / 2048 },
            mark: { size: 1434 / 2048, stroke: 124 / 2048 },
            carrySlots: 8,
        });
        expect(RENDERING_TARGETS.libreoffice.stackedText).toEqual({ kind: "characterPerLine" });
    });

    test("steps each character its room above, its ink and its room below, its glyph shifted down to its ink's place", () => {
        const box = stack(`${KEYCAP}Lo m`);
        const paragraph = box.paragraphs[0];
        const runs = paragraph?.runs ?? [];
        // The run's own spacing (the advance grid's for its spaces), as the horizontal run has it.
        const spacing = normalizeText(`${KEYCAP}Lo m`, { fontFace: "Arial", fontSize: 18 }, "powerpoint", lookup).paragraphs[0]?.runs[1]?.characterSpacing ?? 0;

        expect(texts(runs)).toEqual([EMOJI, SQUARE, "L", "o", " ", "m"]);
        // A character's advance (Arial's line, 2288 units) plus its letter-spacing is its box: room, ink, room.
        const step = (run?: NormalizedTextRun) => line + (run?.characterSpacing ?? 0) - spacing;

        expect(step(runs[2])).toBeCloseTo(above + 1466 * em + below, 9);
        expect(step(runs[3])).toBeCloseTo(above + 1110 * em + below, 9);
        expect(step(runs[4])).toBeCloseTo(above + below, 9);
        // Its ink top the room above below the advance's start, where the line puts the baseline 1854 units down.
        expect(runs[2]?.baselineOffset).toBeCloseTo(-(above + 1466 * em - 1854 * em), 9);
        expect(runs[3]?.baselineOffset).toBeCloseTo(-(above + 1086 * em - 1854 * em), 9);
        // The keycap: its emoji's ring and then its square, a keycap without a base, each the emoji's room above down
        // and its rooms in its spacing.
        for (const run of runs.slice(0, 2)) {
            expect(run.baselineOffset).toBeCloseTo(-emojiAbove * 24, 9);
            expect(run.characterSpacing).toBeCloseTo((emojiAbove + 305 / 2048) * 24, 9);
        }

        expect(runs[0]?.keycap?.base).toMatchObject({ fontFace: "Segoe UI" });
        expect(runs[1]?.keycap).toEqual({ advance: runs[0]?.keycap?.advance ?? 0, ring: { left: ((runs[0]?.keycap?.advance ?? 0) - 1434 / 2048) / 2, descent: 0, size: 1434 / 2048, stroke: 124 / 2048 } });
        expect(runs[1]?.softBreakBefore).toBe(false);
        // No cell room: the first box starts at the top inset. Each run's cell across its column: the keycap's its emoji's
        // (27.9pt at 18pt), Arial's 23.5pt, which every column reaches, and the mark's Calibri 25.6pt. The column is the
        // widest, 27.9pt, 28.2 measured (the emoji's win ascent and the mark's win descent, the shortcut in normalize).
        expect(paragraph?.lineBox.cellRoom).toBeUndefined();
        expect(runs[0]?.columnCell?.height).toBeCloseTo(1.166 * (2210 + 514) * em, 9);
        expect(runs[0]?.columnCell?.baseline).toBeCloseTo(1.166 * 2210 * em, 9);
        expect(runs[1]?.columnCell?.height).toBeCloseTo(1.166 * (2210 + 514) * em, 9);
        expect(runs[2]?.columnCell?.height).toBeCloseTo(1.166 * 2288 * em, 9);
        expect(paragraph?.lineBox.height).toBeCloseTo(1.166 * 2288 * em, 9);
        expect(paragraph?.lineBox.markHeight).toBeCloseTo(1.166 * (1950 + 550) * em, 9);
    });

    test("leaves bold Arial and Times New Roman their own room below, and `charSpacing` after a keycap's emoji and square", () => {
        // The same glyph ink (the lookup's, whatever the weight): only the room below tells the faces apart.
        const spacing = (options: PptxGenJS.TextPropsOptions) => stack("Lo", options).paragraphs[0]?.runs[0]?.characterSpacing ?? 0;
        const timesSpacing = (options: PptxGenJS.TextPropsOptions) => spacing({ ...options, fontFace: "Times New Roman" }) - spacing({ ...options, fontFace: "Times New Roman", bold: !options.bold });

        expect(spacing({ bold: true }) - spacing({})).toBeCloseTo(((435 - 369) / 2048) * 24, 9);
        expect(spacing({ italic: true })).toBeCloseTo(spacing({}), 9);
        expect(timesSpacing({ bold: true })).toBeCloseTo(((400 - 315) / 2048) * 24, 9);

        const spaced = stack(`${KEYCAP}L`, { charSpacing: 5 }).paragraphs[0]?.runs ?? [];

        // 5pt is 6.667px, after each of the keycap's two boxes, as after a letter.
        for (const run of spaced.slice(0, 2)) {
            expect(run.characterSpacing).toBeCloseTo((emojiAbove + 305 / 2048) * 24 + 20 / 3, 9);
        }
    });

    test("steps an emoji its face maps as the face's glyph, its variation selector with it", () => {
        const runs = stack("L☺️o").paragraphs[0]?.runs ?? [];

        // U+FE0F after a character the face maps is written U+FE0E (selectsFaceText).
        expect(texts(runs)).toEqual(["L", "☺\uFE0E", "o"]);
        expect(runs[1]?.baselineOffset).toBeCloseTo(-(above + 1156 * em - 1854 * em), 9);
    });

    test("steps a character its face lacks by its drawn face's ink, an emoji by the target's measured ink (#745)", () => {
        // Arial lacks ❤, ★, 語, 够 and 说, which these faces have: their win metrics and glyph ink are this test's own.
        const fallback = (ink: readonly (readonly [string, number, number])[]): GlyphAdvances => ({
            unitsPerEm: 2048,
            advances: new Map(ink.map(([character]) => [codePoint(character), 1800])),
            ink: new Map(ink.map(([character, yMin, yMax]) => [codePoint(character), [yMin, yMax] as const])),
        });
        const faces: Record<string, GlyphAdvances> = {
            Arial: ARIAL_INK,
            "Segoe UI Emoji": fallback([["❤", -100, 1500]]),
            "Segoe UI Symbol": fallback([
                ["❤", 0, 1400],
                ["★", 0, 1434],
            ]),
            "MS Gothic": fallback([["語", -100, 1700]]),
            "Yu Gothic": fallback([["够", -100, 1700]]),
            "Microsoft YaHei": fallback([["说", -100, 1700]]),
        };
        const win = { unitsPerEm: 2048, winAscent: 2210, winDescent: 514 };
        const fonts = fontMetricsLookup(
            { "Segoe UI Emoji": win, "Segoe UI Symbol": win, "MS Gothic": win, "Yu Gothic": win, "Microsoft YaHei": win },
            null,
            (face: string) => {
                const advances = faces[face];

                return advances ? { kind: "advances", advances } : { kind: "unknown" };
            },
            NO_WARNINGS,
        );
        // A character's advance, its drawn face's win height (2724 units), plus its letter-spacing: within the advance
        // grid's rounding of its run's own spacing (0.007px here).
        const step = (run?: NormalizedTextRun) => 2724 * em + (run?.characterSpacing ?? 0);
        const runs = stack("L❤️o", {}, fonts).paragraphs[0]?.runs ?? [];
        const heart = runs[1];

        expect(texts(runs)).toEqual(["L", "❤️", "o"]);
        // Drawn in the emoji face, listed first, so a renderer steps its advance and not its own emoji fallback's.
        expect(heart?.fallbackFaces?.[0]).toBe("Segoe UI Emoji");
        expect(step(heart)).toBeCloseTo(emojiAbove * 24 + ((2070 + 305) / 2048) * 24, 1);
        // The drawn ink (1600 units) centred on the measured 2070, under the room above; the baseline 2210 units down.
        expect(heart?.baselineOffset).toBeCloseTo(-(emojiAbove * 24 + ((2070 - 1600) / 2) * em + 1500 * em - 2210 * em), 9);

        // ★ (and ❤ without U+FE0F) steps the fallback face's room above, its glyph's ink and the face's room below.
        const star = stack("Lo★m", {}, fonts).paragraphs[0]?.runs[2];

        expect(star?.text).toBe("★");
        expect(step(star)).toBeCloseTo(emojiAbove * 24 + ((1434 + 305) / 2048) * 24, 1);
        expect(star?.baselineOffset).toBeCloseTo(-(emojiAbove * 24 + 1434 * em - 2210 * em), 9);

        // An East Asian character steps its face's room above (its cell less its win height: Yu Gothic's 1.758em cell) and
        // its measured room below (#747).
        const gothic = stack("L語o", {}, fonts).paragraphs[0]?.runs[1];
        const yu = stack("L够o", {}, fonts).paragraphs[0]?.runs[1];

        expect(step(gothic)).toBeCloseTo(emojiAbove * 24 + ((1800 + 295) / 2048) * 24, 1);
        expect(step(yu)).toBeCloseTo(1.758 * 24 - 2724 * em + ((1800 + 318) / 2048) * 24, 1);
        expect(yu?.baselineOffset).toBeCloseTo(-(1.758 * 24 - 2724 * em + 1700 * em - 2210 * em), 9);

        const celled = (text: string, lookupFonts = fonts) => stack(text, {}, lookupFonts).paragraphs[0]?.lineBox.cellRoom !== undefined;

        expect(celled("L❤o")).toBe(false);
        // A face without a measured room below (Microsoft YaHei), and without the fallback faces (not installed): cells.
        expect(celled("L说o")).toBe(true);
        expect(celled("L❤️o", lookup)).toBe(true);
        expect(celled("Lo★m", lookup)).toBe(true);
    });

    test("keeps cells unless the box stacks by ink, without the face's ink, with a bullet, and on LibreOffice", () => {
        const cells = (text: string, options: PptxGenJS.TextPropsOptions = {}, fonts = lookup, byInk = true) => {
            const paragraph = stack(text, options, fonts, byInk).paragraphs[0];

            return { texts: texts(paragraph?.runs), room: paragraph?.lineBox.cellRoom !== undefined };
        };

        expect(cells("Lo m", {}, lookup, false)).toEqual({ texts: ["Lo m"], room: true });
        expect(cells(`${KEYCAP}Lo m`, {}, lookup, false)).toEqual({ texts: [KEYCAP, "Lo m"], room: true });
        expect(cells(`${KEYCAP}Lo m`, {}, fontMetricsLookup(undefined, null, null, NO_WARNINGS))).toEqual({ texts: [KEYCAP, "Lo m"], room: true });
        expect(cells(`${KEYCAP}Lo x`)).toEqual({ texts: [KEYCAP, "Lo x"], room: true });
        expect(cells(`${KEYCAP}Lo m`, { bullet: true })).toEqual({ texts: [KEYCAP, "Lo m"], room: true });
        // A box carried by ink without a keycap of its own.
        expect(cells("Lo m")).toEqual({ texts: ["L", "o", " ", "m"], room: false });
        // The LibreOffice target keeps one character per line and writes no keycap.
        expect(texts(normalizeText(`${KEYCAP}Lo m`, BOX, "libreoffice", lookup, undefined, undefined, { byInk: true }).paragraphs[0]?.runs)).toEqual([`${KEYCAP}Lo m`]);
    });

    test("takes the 8 slots in turn, deck-wide: a box with U+FE0F or U+20E3 marks its slot for every box that takes it later", () => {
        const carry: InkCarry = { next: 0, marked: [] };
        const take = (input: TextInput) => takeInkSlot(carry, inkSlotText(input), "powerpoint");
        const taken: boolean[] = [];

        taken.push(take("Lorem"), take([{ text: "a" }, { text: "☺️" }]), take("x\u20E3"));

        for (let box = 3; box < 19; box++) {
            taken.push(take(box === 10 ? KEYCAP : "Lorem"));
        }

        // Slots 1 and 2 marked by boxes 1 and 2, and slot 2 again by box 10, each taken again 8 and 16 boxes later.
        expect(taken.flatMap((byInk, box) => (byInk ? [box] : []))).toEqual([1, 2, 9, 10, 17, 18]);
        expect(carry).toEqual({ next: 3, marked: [false, true, true, false, false, false, false, false] });
        expect(takeInkSlot({ next: 0, marked: [] }, inkSlotText(KEYCAP), "libreoffice")).toBe(false);
        // A box without a character takes no slot (#747).
        expect([inkSlotText(""), inkSlotText([{ text: "" }, { text: "" }]), inkSlotText(" "), inkSlotText([{ text: "a" }, { text: SQUARE }])]).toEqual(["none", "none", "plain", "trigger"]);
        expect(takeInkSlot(carry, "none", "powerpoint")).toBe(false);
        expect(carry.next).toBe(3);
    });

    // #747, measured against PowerPoint's PDF export of synthetic decks built as these are: each probe is a slide with a
    // keycap box and the shape under test, then a slide of 8 stacked detectors and 7 horizontal boxes, 16 boxes and the
    // shape's slots, so the next probe's keycap box takes the same slot when the shape takes none. Detector k takes the
    // slot k after the shape's: the detectors PowerPoint stacks by ink are the marked slots, turned by the shape's slots.
    const probeDeck = (probes: ReadonlyArray<(presentation: PdfLapasPowerPoint, keycapSlide: PptxGenJS.Slide) => void>) => {
        const presentation = new PdfLapasPowerPoint(undefined, { resolveGlyphAdvances: () => ({ kind: "advances", advances: ARIAL_INK }) });
        const horizontal: PptxGenJS.TextPropsOptions = { x: 3, y: 1, w: 3, h: 0.5, fontFace: "Arial", fontSize: 14 };

        presentation.defineSlideMaster({ title: "LAYOUT_TEXT", objects: [{ text: { text: "Lorem", options: horizontal } }] });
        presentation.defineSlideMaster({ title: "LAYOUT_PH", objects: [{ placeholder: { options: { name: "body", type: "body", x: 3, y: 1, w: 4, h: 1 }, text: "" } }] });

        for (const probe of probes) {
            const keycapSlide = presentation.addSlide();

            keycapSlide.addText(`${KEYCAP}Lo`, { x: 0.2, y: 0.3, w: 0.9, h: 3, ...BOX });
            probe(presentation, keycapSlide);
        }

        const carried: number[][] = [];

        for (const slide of presentation.getModel().slides) {
            const detectors: number[] = [];
            let stacked = 0;

            for (const object of slide.objects) {
                if (object.kind === "text" && object.text.direction === "stackedColumns") {
                    stacked += 1;

                    if (object.text.paragraphs[0]?.lineBox.cellRoom === undefined) {
                        detectors.push(stacked);
                    }
                }
            }

            if (stacked === 8) {
                carried.push(detectors);
            }
        }

        return carried;
    };
    const detectorSlide = (presentation: PdfLapasPowerPoint) => {
        const slide = presentation.addSlide();

        for (let k = 0; k < 8; k++) {
            slide.addText("Lo", { x: 0.2 + k * 1.2, y: 0.2, w: 0.9, h: 3.4, ...BOX });
        }

        for (let k = 0; k < 7; k++) {
            slide.addText(`Pad ${k + 1}`, { x: 0.2 + k * 1.35, y: 4.6, w: 1.3, h: 0.4, fontFace: "Arial", fontSize: 10 });
        }

        return slide;
    };

    test("a slide number and a box with text take a slot; tables, their cells and a box without text take none (#747)", () => {
        const carried = probeDeck([
            presentation => detectorSlide(presentation),
            (presentation, slide) => {
                slide.addText("Lorem", { x: 3, y: 1, w: 3, h: 0.5 });
                detectorSlide(presentation);
            },
            (presentation, slide) => {
                slide.addTable([[{ text: "Lorem" }]], { x: 3, y: 1, w: 3 });
                detectorSlide(presentation);
            },
            (presentation, slide) => {
                slide.addTable(
                    [
                        [{ text: "Lorem" }, { text: "Ipsum" }],
                        [{ text: "Dolor" }, { text: "Amet" }],
                    ],
                    { x: 3, y: 1, w: 4 },
                );
                detectorSlide(presentation);
            },
            (presentation, slide) => {
                slide.slideNumber = { x: 8.5, y: 5, w: 1, h: 0.4 };
                detectorSlide(presentation);
            },
            (presentation, slide) => {
                slide.addText("", { x: 3, y: 1, w: 3, h: 0.5 });
                detectorSlide(presentation);
            },
        ]);

        // PowerPoint's: nothing, a box, a 1x1 table and a 2x2 one, a slide number, a box without text.
        expect(carried).toEqual([[8], [7], [7, 8], [7, 8], [6, 7], [6, 7, 8]]);
    });

    test("placeholders take a slot, filled or not, a layout's own text none, and boxes go in file order (#747)", () => {
        const carried = probeDeck([
            presentation => detectorSlide(presentation),
            (presentation, slide) => {
                slide.addImage({ data: "image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", x: 3, y: 1, w: 1, h: 1 });
                detectorSlide(presentation);
            },
            presentation => {
                presentation.addSlide({ masterName: "LAYOUT_TEXT" });
                presentation.addSlide({ masterName: "LAYOUT_TEXT" });
                detectorSlide(presentation);
            },
            presentation => {
                presentation.addSlide({ masterName: "LAYOUT_PH" }).addText("Lorem", { placeholder: "body" });
                detectorSlide(presentation);
            },
            presentation => {
                presentation.addSlide({ masterName: "LAYOUT_PH" });
                detectorSlide(presentation);
            },
            (presentation, slide) => {
                detectorSlide(presentation);

                // Added to the keycap's slide after the detectors' slide is filled: PowerPoint takes their slots before.
                for (let k = 0; k < 3; k++) {
                    slide.addText("Lorem", { x: 3, y: 1 + k * 0.6, w: 3, h: 0.5 });
                }
            },
        ]);

        // PowerPoint's deck had a chart after the first probe, which these leave out (below): the slots each shape takes,
        // read from it, are 0 for the picture and the layout's text, 1 for each placeholder and 3 for the boxes added
        // late, which turn the marks as here.
        expect(carried).toEqual([[8], [8], [8], [7], [6, 7], [3, 4, 5]]);
    });

    test("a chart takes its title's slot, marked when the title holds a keycap; a hidden slide takes none (#747)", () => {
        const bars = [{ name: "Lorem", labels: ["A", "B"], values: [1, 2] }];
        const at = { x: 3, y: 0.5, w: 5, h: 3 };
        const carried = probeDeck([
            presentation => detectorSlide(presentation),
            (presentation, slide) => {
                slide.addChart("bar", bars, { ...at, showTitle: true, title: "Ipsum", showLegend: true });
                detectorSlide(presentation);
            },
            (presentation, slide) => {
                slide.addChart("pie", bars, at);
                detectorSlide(presentation);
            },
            (presentation, slide) => {
                slide.addChart("bar", bars, { ...at, showTitle: true, title: `${KEYCAP} Ipsum` });
                detectorSlide(presentation);
            },
            presentation => {
                const hidden = presentation.addSlide();

                hidden.hidden = true;
                hidden.addText("Lorem", { x: 3, y: 1, w: 3, h: 0.5 });
                detectorSlide(presentation);
            },
            presentation => {
                const hidden = presentation.addSlide();

                hidden.hidden = true;
                hidden.addText(`${KEYCAP}Lo`, { x: 0.2, y: 0.3, w: 0.9, h: 3, ...BOX });
                detectorSlide(presentation);
            },
        ]);

        // As PowerPoint stacked them: the titled chart turns the mark by one, the pie by none, the keycap title marks its
        // slot, and the hidden slides neither take nor mark one.
        expect(carried).toEqual([[8], [7], [7, 8], [6, 7, 8], [6, 7, 8], [6, 7, 8]]);
    });

    test("an untitled chart takes a slot per axis title, a titled one its title's alone, a pie one per label (#1006)", () => {
        const bars = [{ name: "Lorem", labels: ["A", "B"], values: [1, 2] }];
        const at = { x: 3, y: 0.5, w: 5, h: 3 };
        const axes = { showCatAxisTitle: true, catAxisTitle: "Ipsum", showValAxisTitle: true, valAxisTitle: "Dolor" };
        const carried = probeDeck([
            presentation => detectorSlide(presentation),
            (presentation, slide) => {
                slide.addChart("bar", bars, { ...at, ...axes });
                detectorSlide(presentation);
            },
            (presentation, slide) => {
                slide.addChart("bar", bars, { ...at, ...axes, showTitle: true, title: "Sit" });
                detectorSlide(presentation);
            },
            (presentation, slide) => {
                slide.addChart("bar", bars, { ...at, showValAxisTitle: true, valAxisTitle: "Dolor" });
                detectorSlide(presentation);
            },
            (presentation, slide) => {
                slide.addChart("pie", [{ name: "Lorem", labels: ["A", "B", "C"], values: [1, 2, 3] }], { ...at, showPercent: true });
                detectorSlide(presentation);
            },
            (presentation, slide) => {
                slide.addChart("bar", [...bars, { ...bars[0], name: "Ipsum" }], { ...at, showLegend: true });
                detectorSlide(presentation);
            },
            (presentation, slide) => {
                slide.addChart("bar", bars, { ...at, showValAxisTitle: true, valAxisTitle: `${KEYCAP} Dolor` });
                detectorSlide(presentation);
            },
        ]);

        // Each probe after its own keycap, so the marks add up: the slots PowerPoint's export took are 2 for both axis
        // titles, 1 with a title too, 1 for a value axis title, 3 for a pie's 3 percent labels, none for a legend, and 1
        // for a keycap value axis title, which marks it.
        expect(carried).toEqual([[8], [6], [5, 7], [4, 6, 7], [1, 3, 4, 5], [1, 3, 4, 5, 8], [2, 3, 4, 7, 8]]);
    });

    test("a titled pie takes its title's slot and one per label, and a doughnut one per label (#1006)", () => {
        const points = [{ name: "Lorem", labels: ["A", "B", "C"], values: [1, 2, 3] }];
        const at = { x: 3, y: 0.5, w: 5, h: 3 };
        const carried = probeDeck([
            presentation => detectorSlide(presentation),
            (presentation, slide) => {
                slide.addChart("pie", [{ ...points[0], labels: ["A", "B"], values: [1, 2] }], { ...at, showTitle: true, title: "Sit", showPercent: true });
                detectorSlide(presentation);
            },
            (presentation, slide) => {
                slide.addChart("doughnut", points, { ...at, showPercent: true });
                detectorSlide(presentation);
            },
            (presentation, slide) => {
                slide.addChart("doughnut", points, { ...at, showPercent: false, showValue: false });
                detectorSlide(presentation);
            },
        ]);

        // As PowerPoint's export took them: 3 slots for a titled pie's title and 2 labels, 3 for a doughnut's 3
        // labels, none for a doughnut without labels.
        expect(carried).toEqual([[8], [5], [2, 5], [2, 5, 8]]);
    });

    test("draws a carried box from its text as added, not as the caller changes it later (#747)", () => {
        const presentation = new PdfLapasPowerPoint(undefined, { resolveGlyphAdvances: () => ({ kind: "advances", advances: ARIAL_INK }) });
        const slide = presentation.addSlide();
        const runs = [{ text: "Lo" }];

        slide.addText(`${KEYCAP}Lo`, { x: 0.1, y: 1, w: 0.9, h: 3, ...BOX });

        for (let index = 0; index < 7; index++) {
            slide.addText("x", { x: 2, y: 0.2 + index * 0.6, w: 1, h: 0.4 });
        }

        slide.addText(runs, { x: 1.1, y: 1, w: 0.9, h: 3, ...BOX });
        runs[0] = { text: "m" };
        const carried = presentation.getModel().slides[0]?.objects.at(-1);
        const paragraph = carried?.kind === "text" ? carried.text.paragraphs[0] : undefined;

        expect(paragraph?.lineBox.cellRoom).toBeUndefined();
        expect(texts(paragraph?.runs)).toEqual(["L", "o"]);
    });

    test("gives each run its own cell across a column, the narrowest the paragraph's line height and the mark's its own", () => {
        const box = stack(
            [
                { text: "Lo ", options: { fontSize: 12 } },
                { text: "rem", options: { fontSize: 28 } },
            ],
            {},
            lookup,
            false,
        );
        const paragraph = box.paragraphs[0];
        const [small, large] = paragraph?.runs ?? [];
        const cell = (size: number) => 1.166 * (2288 / 2048) * pointsToPixels(pt(size));

        // Arial's win height 2288 units: 15.63pt at 12pt and 36.47pt at 28pt, measured 15.63 and 36.5 (#740).
        expect(small?.columnCell?.height).toBeCloseTo(cell(12), 9);
        expect(small?.columnCell?.baseline).toBeCloseTo((cell(12) * 1854) / 2288, 9);
        expect(large?.columnCell?.height).toBeCloseTo(cell(28), 9);
        expect(paragraph?.lineBox.height).toBeCloseTo(cell(12), 9);
        // The mark, Calibri at the last run's size.
        expect(paragraph?.lineBox.markHeight).toBeCloseTo(1.166 * (2500 / 2048) * pointsToPixels(pt(28)), 9);
    });

    test("moves a run of another size down its cells by its own room past the box's first run's (#712)", () => {
        const box = stack(
            [
                { text: "Lo", options: { fontSize: 12 } },
                { text: "rem", options: { fontSize: 28 } },
            ],
            {},
            lookup,
            false,
        );
        const [small, large] = box.paragraphs[0]?.runs ?? [];
        // A cell less winDescent less the line ascent (Arial's hhea and win alike): 0.166 of its win height.
        const room = (size: number) => ((0.166 * 2288) / 2048) * pointsToPixels(pt(size));

        expect(small?.baselineOffset).toBe(px(0));
        expect(large?.baselineOffset).toBeCloseTo(room(12) - room(28), 9);
        expect(box.paragraphs[0]?.lineBox.cellRoom).toBeCloseTo(room(12), 9);
    });

    test("steps an East Asian character the cell of the fallback face it is drawn in (#712)", () => {
        const coverage: Readonly<Record<string, string>> = { Arial: " Lo", "MS Gothic": "あア" };
        const fonts = fontMetricsLookup(
            { "MS Gothic": { unitsPerEm: 256, winAscent: 220, winDescent: 36, line: { ascent: 220, descent: 36 } } },
            null,
            (face: string) => {
                const characters = coverage[face];

                return characters === undefined ? { kind: "unknown" } : { kind: "advances", advances: { unitsPerEm: 1000, advances: new Map([...characters].map(character => [codePoint(character), 1000])) } };
            },
            NO_WARNINGS,
        );
        const runs = stack("Loあア", {}, fonts, false).paragraphs[0]?.runs ?? [];
        const japanese = runs.find(run => run.text === "あア");
        const cell = 1.166 * 24;

        expect(texts(runs)).toEqual(["Lo", "あア"]);
        expect(japanese?.fallbackFaces).toContain("MS Gothic");
        // MS Gothic's win height is 1em: a 28.0px cell at 18pt, its 24px advance and 4.0px letter-spacing, not Arial's.
        expect(japanese?.columnCell?.height).toBeCloseTo(cell, 9);
        expect(japanese?.columnCell?.baseline).toBeCloseTo((cell * 220) / 256, 9);
        expect(japanese?.characterSpacing).toBeCloseTo(cell - 24, 3);
        expect(runs[0]?.columnCell?.height).toBeCloseTo(1.166 * (2288 / 2048) * 24, 9);
    });

    test("steps a bold cell as the regular one, against the bold face's own vertical advance (#754)", () => {
        // Malgun Gothic's vhea: 1088 each way in regular, 1024 in bold; PowerPoint steps both 1.166 win heights.
        const fonts = fontMetricsLookup(
            { "Malgun Gothic": { unitsPerEm: 2048, winAscent: 2229, winDescent: 495, line: { ascent: 1088, descent: 1088 } } },
            null,
            (_face: string, bold: boolean) => ({ kind: "advances", advances: { unitsPerEm: 2048, advances: new Map([[codePoint("한"), 2048]]), vertical: bold ? { ascent: 1024, descent: 1024 } : { ascent: 1088, descent: 1088 } } }),
            NO_WARNINGS,
        );
        const cell = (1.166 * 2724 * 24) / 2048;
        const [regular, bold] = [false, true].map(isBold => stack("한한", { fontFace: "Malgun Gothic", bold: isBold }, fonts, false).paragraphs[0]);

        // The renderer advances the drawn weight's line: the letter-spacing makes both steps the cell.
        expect((2176 * 24) / 2048 + (regular?.runs[0]?.characterSpacing ?? 0)).toBeCloseTo(cell, 6);
        expect((2048 * 24) / 2048 + (bold?.runs[0]?.characterSpacing ?? 0)).toBeCloseTo(cell, 6);
        // Each baseline the cell less winDescent below the cell's top: the room above the line ascent of the drawn weight.
        expect(bold?.lineBox.cellRoom).toBeCloseTo(cell - ((495 + 1024) * 24) / 2048, 6);
        expect(regular?.lineBox.cellRoom).toBeCloseTo(cell - ((495 + 1088) * 24) / 2048, 6);
    });

    test("writes a stacked run's cell as its line-height and data-line-baseline", async () => {
        const presentation = new PdfLapasPowerPoint(undefined, { resolveGlyphAdvances: () => ({ kind: "advances", advances: ARIAL_INK }) });

        presentation.addSlide().addText([{ text: "Lo", options: { fontSize: 12 } }], { x: 1, y: 1, w: 1, h: 3, ...BOX });
        const model = presentation.getModel().slides[0]?.objects[0];
        const cell = model?.kind === "text" ? model.text.paragraphs[0]?.runs[0]?.columnCell : undefined;
        const html = (await presentation.toHtml()).html;

        expect(cell).toBeDefined();
        expect(html).toContain(`line-height: ${cell?.height}px;`);
        expect(html).toContain(`data-line-baseline="${cell?.baseline}"`);
    });

    test("writes the keycap's emoji and its square as two <svg>s, the square's a ring alone", async () => {
        const presentation = new PdfLapasPowerPoint(undefined, { resolveGlyphAdvances: () => ({ kind: "advances", advances: ARIAL_INK }) });

        presentation.addSlide().addText(`${KEYCAP}Lo m`, { x: 1, y: 1, w: 1, h: 3, ...BOX });
        const html = (await presentation.toHtml()).html;
        const svgs = [...html.matchAll(/<svg class="keycap" viewBox="0 -([\d.]+) 1.375 ([\d.]+)" style="width: 1.375em; height: ([\d.]+)em;[^"]*">(.*?)<\/svg>/g)];
        const [emoji, square] = svgs;

        expect(svgs).toHaveLength(2);
        expect(Number(emoji?.[2])).toBeCloseTo(2300 / 2048, 9);
        expect(emoji?.[4]).toContain("</text>");
        // The square: 1434 units, on the baseline, centred on the advance, its stroke inside it, and no base.
        expect(Number(square?.[1])).toBeCloseTo(1434 / 2048, 9);
        expect(Number(square?.[3])).toBeCloseTo(1434 / 2048, 9);
        expect(square?.[4]).toMatch(/^<rect x="([\d.]+)" y="([\d.-]+)" width="([\d.]+)" height="[\d.]+" fill="none" stroke="currentColor" stroke-width="([\d.]+)"><\/rect>$/);
        const [, x, y, width] = /<rect x="([\d.]+)" y="([\d.-]+)" width="([\d.]+)"/.exec(square?.[4] ?? "")?.map(Number) ?? [];

        expect(x).toBeCloseTo((1.375 - 1434 / 2048 + 124 / 2048) / 2, 9);
        expect(y).toBeCloseTo(-(1434 - 62) / 2048, 9);
        expect(width).toBeCloseTo(1310 / 2048, 9);
        // One span per character, each moved along its advance, the keycap's two too.
        expect([...html.matchAll(/<span class="text-run" style="[^"]*position: relative; top: [-\d.]+px;[^"]*"[^>]*>(<svg|[^<]*)/g)].map(match => match[1])).toEqual(["<svg", "<svg", "L", "o", " ", "m"]);
    });

    // Both renderers step the glyphs where the HTML puts them: from one baseline to the next the first glyph's ink below
    // its baseline, the room below it, the next one's room above and its ink above its baseline; a space adds its rooms.
    const liberationSans = installedFontFile("Liberation Sans", "LiberationSans-Regular.ttf");
    const pdftotext = onPath("pdftotext") ? "pdftotext" : null;

    test.skipIf(!existsSync(liberationSans) || !pdftotext)("steps the glyphs by their ink in Chromium and in WASM", async () => {
        const bytes = readFileSync(liberationSans);
        const glyphs = readGlyphAdvances(bytes);
        const metrics = readFontWinMetrics(bytes);
        const presentation = new PdfLapasPowerPoint(undefined, {
            renderer: "puppeteer",
            fontMetrics: { "Liberation Sans": metrics },
            resolveGlyphAdvances: (fontFace: string) => (fontFace === "Liberation Sans" ? { kind: "advances", advances: glyphs } : { kind: "unknown" }),
        });

        const slide = presentation.addSlide();
        const box = { y: 0.5, w: 1, h: 4, margin: 0, valign: "top", ...BOX, fontFace: "Liberation Sans" } as const;

        // The keycap's box, then 7 horizontal ones (a box without text would take no slot, #747) right of the stacked
        // boxes, and a plain stacked box, which takes the keycap box's slot.
        slide.addText(`${KEYCAP}Lo m`, { ...box, x: 1 });

        for (let index = 0; index < 7; index++) {
            slide.addText("x", { x: 8, y: 0.5 + index * 0.5, w: 1, h: 0.4, fontFace: "Liberation Sans" });
        }

        slide.addText("Lo m", { ...box, x: 3, charSpacing: 4 });
        const inkOf = (character: string) => glyphs.ink?.get(codePoint(character)) ?? [0, 0];
        const pt = 18 / 2048;
        const room = 0.166 * (metrics.winAscent + metrics.winDescent) * pt;
        const roomBelow = 369 * pt;
        const step = (from: string, to: string, spaces = 0) => -inkOf(from)[0] * pt + roomBelow + spaces * (room + roomBelow) + room + inkOf(to)[1] * pt;
        const dir = await mkdtemp(join(tmpdir(), "stacked-ink-"));

        try {
            const baselines = async (pdf: Uint8Array) => {
                const file = join(dir, "deck.pdf");

                await writeFile(file, pdf);
                const bbox = spawnSync(pdftotext ?? "pdftotext", ["-bbox", file, "-"]).stdout.toString();
                const words: { text: string; left: number; bottom: number }[] = [];

                for (const [, left, bottom, text] of bbox.matchAll(/<word xMin="([\d.]+)" yMin="[\d.]+" xMax="[\d.]+" yMax="([\d.]+)">([^<]*)<\/word>/g)) {
                    words.push({ text: text ?? "", left: Number(left), bottom: Number(bottom) });
                }

                // Box by box, down each column by position: pdftotext's reading order of one-glyph words varies with the
                // fonts installed.
                return words.toSorted((a, b) => Math.sign(Math.round((a.left - b.left) / 72)) || a.bottom - b.bottom);
            };
            const renderer = await createWasmRenderer({ fonts: await loadSystemFonts({ match: /^(?:LiberationSans-Regular|DejaVuSans)\.ttf$/i }) });

            for (const words of [await baselines(await presentation.toPdf()), await baselines(await renderer.render(await presentation.toHtml()))]) {
                const [, l, o, m, carriedL, carriedO, carriedM] = words;

                // The base character first, then the letters; a word's bottom is its baseline plus the face's descent.
                expect(words.map(word => word.text).slice(1)).toEqual(["L", "o", "m", "L", "o", "m", ..."xxxxxxx"]);
                expect((o?.bottom ?? 0) - (l?.bottom ?? 0)).toBeCloseTo(step("L", "o"), 0);
                expect((m?.bottom ?? 0) - (o?.bottom ?? 0)).toBeCloseTo(step("o", "m", 1), 0);
                // The carried box, 4pt after each character, the space's too.
                expect((carriedO?.bottom ?? 0) - (carriedL?.bottom ?? 0)).toBeCloseTo(step("L", "o") + 4, 0);
                expect((carriedM?.bottom ?? 0) - (carriedO?.bottom ?? 0)).toBeCloseTo(step("o", "m", 1) + 8, 0);
            }
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    test.skipIf(!existsSync(liberationSans) || !pdftotext)("makes each column as wide as the cells it holds in Chromium and in WASM", async () => {
        const bytes = readFileSync(liberationSans);
        const presentation = new PdfLapasPowerPoint(undefined, {
            renderer: "puppeteer",
            fontMetrics: { "Liberation Sans": readFontWinMetrics(bytes) },
            resolveGlyphAdvances: () => ({ kind: "unknown" }),
        });
        const slide = presentation.addSlide();
        const box = { y: 0.5, w: 2, h: 2, margin: 0, valign: "top", ...BOX, fontFace: "Liberation Sans" } as const;

        // "Lo " at 12pt then "rem" at 28pt, which wraps to the next column; then the space in the 28pt run.
        slide.addText(
            [
                { text: "Lo ", options: { fontSize: 12 } },
                { text: "rem", options: { fontSize: 28 } },
            ],
            { ...box, x: 1 },
        );
        slide.addText(
            [
                { text: "Lo", options: { fontSize: 12 } },
                { text: " rem", options: { fontSize: 28 } },
            ],
            { ...box, x: 4 },
        );
        const objects = presentation.getModel().slides[0]?.objects ?? [];
        // Each box's columns from the model, in pt: the first holds "Lo" and the space, the second "rem" and the mark.
        const widths: [number, number][] = [];

        for (const [index, object] of objects.entries()) {
            const paragraph = object.kind === "text" ? object.text.paragraphs[0] : undefined;
            const [small, large] = paragraph?.runs ?? [];
            const space = index === 0 ? small : large;
            const points = (value = 0) => pixelsToPoints(px(value));

            widths.push([Math.max(points(small?.columnCell?.height), points(space?.columnCell?.height)), Math.max(points(large?.columnCell?.height), points(paragraph?.lineBox.markHeight ?? paragraph?.lineBox.height))]);
        }

        const dir = await mkdtemp(join(tmpdir(), "stacked-columns-"));

        try {
            const centres = async (pdf: Uint8Array) => {
                const file = join(dir, "deck.pdf");

                await writeFile(file, pdf);
                const bbox = spawnSync(pdftotext ?? "pdftotext", ["-bbox", file, "-"]).stdout.toString();
                const found = new Map<string, number>();

                for (const [, left, right, text] of bbox.matchAll(/<word xMin="([\d.]+)" yMin="[\d.]+" xMax="([\d.]+)" yMax="[\d.]+">([^<]*)<\/word>/g)) {
                    found.set(`${text}${Number(left) < 4 * POINTS_PER_INCH ? 1 : 2}`, (Number(left) + Number(right)) / 2);
                }

                return found;
            };
            const renderer = await createWasmRenderer({ fonts: await loadSystemFonts({ match: /^(?:LiberationSans-Regular|DejaVuSans)\.ttf$/i }) });

            for (const found of [await centres(await presentation.toPdf()), await centres(await renderer.render(await presentation.toHtml()))]) {
                for (const [index, [first, second]] of widths.entries()) {
                    const left = (index === 0 ? 1 : 4) * POINTS_PER_INCH;

                    // The 12pt run's column is 15.6pt wide in the first box and the space's 36.5pt in the second.
                    expect((found.get(`L${index + 1}`) ?? 0) - left).toBeCloseTo(first / 2, 0);
                    expect((found.get(`r${index + 1}`) ?? 0) - left).toBeCloseTo(first + second / 2, 0);
                }
            }

            expect(widths[0]?.[0]).toBeCloseTo(15.6, 1);
            expect(widths[1]?.[0]).toBeCloseTo(36.5, 1);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    test.skipIf(!existsSync(liberationSans) || !pdftotext)("adds a column's largest parts above and below the baseline in Chromium and in WASM (#746)", async () => {
        const presentation = new PdfLapasPowerPoint(undefined, {
            renderer: "puppeteer",
            fontMetrics: { "Liberation Sans": readFontWinMetrics(readFileSync(liberationSans)) },
            resolveGlyphAdvances: () => ({ kind: "unknown" }),
        });

        // A keycap's column: its emoji's cell reaches furthest above the baseline and the mark's (Calibri) below.
        presentation.addSlide().addText(KEYCAP, { x: 1, y: 0.5, w: 2, h: 2, margin: 0, valign: "top", ...BOX, fontFace: "Liberation Sans" });
        const object = presentation.getModel().slides[0]?.objects[0];
        const paragraph = object?.kind === "text" ? object.text.paragraphs[0] : undefined;
        const emoji = paragraph?.runs[0]?.columnCell;
        const points = (value = 0) => pixelsToPoints(px(value));
        const above = Math.max(points(emoji?.baseline), points(paragraph?.lineBox.markBaseline));
        const below = Math.max(points((emoji?.height ?? 0) - (emoji?.baseline ?? 0)), points((paragraph?.lineBox.markHeight ?? 0) - (paragraph?.lineBox.markBaseline ?? 0)));
        const dir = await mkdtemp(join(tmpdir(), "stacked-parts-"));

        try {
            const renderer = await createWasmRenderer({ fonts: await loadSystemFonts({ match: /^(?:LiberationSans-Regular|DejaVuSans)\.ttf$/i }) });

            for (const pdf of [await presentation.toPdf(), await renderer.render(await presentation.toHtml())]) {
                const file = join(dir, "deck.pdf");

                await writeFile(file, pdf);
                const bbox = spawnSync(pdftotext ?? "pdftotext", ["-bbox", file, "-"]).stdout.toString();
                const [, left, right] = /<word xMin="([\d.]+)" yMin="[\d.]+" xMax="([\d.]+)" yMax="[\d.]+">1/.exec(bbox) ?? [];

                // The keycap centred on the 28.3pt column, not on its emoji's 27.9pt cell.
                expect((Number(left) + Number(right)) / 2 - POINTS_PER_INCH).toBeCloseTo((above + below) / 2, 1);
            }

            // PowerPoint draws this column 28.2pt wide at 18pt Arial.
            expect(above + below).toBeCloseTo(28.3, 1);
            expect(points(emoji?.height)).toBeCloseTo(27.9, 1);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
