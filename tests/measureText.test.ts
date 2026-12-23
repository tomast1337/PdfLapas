// measureText (#1063): the lines it reports are the lines the renderer draws. Each case is measured, then drawn in a
// box at a known place, and the drawn words (pdftotext -bbox) are compared with the measured lines: their text, where
// each starts and ends, and their baselines.
import { afterAll, describe, expect, test } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { CoreValidationError, measureText, type Paragraph, toPdf } from "../packages/pptxgenjs/src/core/node";
import { PuppeteerGen, PuppeteerGenPowerPoint } from "../packages/pptxgenjs/src/node";
import type { MeasuredLine, TextMeasurement } from "../packages/pptxgenjs/src/PuppeteerGen";
import { createPdfkitRenderer, loadSystemFonts as loadPdfkitFonts } from "../packages/pdfkit/src/node";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";
import type { RenderingTarget } from "../packages/pptxgenjs/src/target";
import { installedAdvances } from "./installedFonts";
import { onPath } from "./onPath";

const wasmBuilt = existsSync(resolve(import.meta.dirname, "../packages/wasm/src/pdf_wasm_bg.wasm"));
const ready = wasmBuilt && onPath("pdftotext") && installedAdvances("Arial") !== undefined && installedAdvances("Times New Roman") !== undefined && installedAdvances("Courier New") !== undefined;
const renderer = ready ? await createWasmRenderer({ fonts: await loadSystemFonts(), onMissingFont: "ignore" }) : undefined;

afterAll(() => renderer?.close());

const PT_PER_IN = 72;
// Where the drawn box sits on its page, in inches.
const AT = { x: 0.5, y: 0.25 };
const LOREM = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.";

/**
 * pt between the end of a line's last glyph in the PDF and the line's measured end. pdftotext ends a glyph at its pen
 * plus the font's advance; the measured end is the layout's. The PowerPoint target draws a word's glyphs at device
 * positions and gives its last glyph the letter-spacing piece that puts the next word where PowerPoint does
 * (data-pieces), so the last glyph's pen and advance land a fraction of a point either side of the layout's end.
 */
const END_SLACK: Record<RenderingTarget, number> = { libreoffice: 0.05, powerpoint: 0.75 };

type Word = { text: string; xMin: number; yMin: number; xMax: number; yMax: number };

/** The words of the PDF's first page as pdftotext -bbox reads them, in pt from the page's top-left corner. */
async function drawnWords(pdf: Uint8Array): Promise<Word[]> {
    const directory = await mkdtemp(join(tmpdir(), "measure-text-"));

    try {
        const file = join(directory, "box.pdf");

        await writeFile(file, pdf);
        const html = spawnSync("pdftotext", ["-bbox", "-f", "1", "-l", "1", "-enc", "UTF-8", file, "-"]).stdout.toString();
        const words: Word[] = [];

        for (const [, xMin = "", yMin = "", xMax = "", yMax = "", text = ""] of html.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)) {
            words.push({ text: text.replaceAll("&amp;", "&"), xMin: Number(xMin), yMin: Number(yMin), xMax: Number(xMax), yMax: Number(yMax) });
        }

        return words;
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}

/**
 * Checks the drawn words against the measured lines of a box drawn at `AT`: each word lies in one line's slot, the words
 * of each line spell its text, the first starts at its `x` and the last ends at `x + width`, and, in text of one face,
 * every line's words sit at the same height above its baseline. Returns how far each line's baseline is above its
 * words' bottom, in pt.
 */
function expectDrawnAsMeasured(words: readonly Word[], measured: TextMeasurement, label: string, target: RenderingTarget, oneFace = true): number[] {
    const inLine: Word[][] = measured.lines.map(() => []);

    for (const word of words) {
        const middle = (word.yMin + word.yMax) / 2 / PT_PER_IN - AT.y;
        const index = measured.lines.findIndex(line => middle >= line.top && middle < line.bottom);

        expect(index, `${label}: "${word.text}" lies in no measured line`).toBeGreaterThanOrEqual(0);
        inLine[index]?.push(word);
    }

    const rises: number[] = [];

    for (const [index, line] of measured.lines.entries()) {
        const drawn = inLine[index] ?? [];
        const where = `${label}, line ${index} "${line.text}"`;

        expect(drawn.map(word => word.text).join(""), where).toBe(line.text.replace(/\s/g, ""));
        if (!drawn.length) {
            continue;
        }

        const left = Math.min(...drawn.map(word => word.xMin));
        const right = Math.max(...drawn.map(word => word.xMax));

        expect(Math.abs(left - (AT.x + line.x) * PT_PER_IN), `${where}: start`).toBeLessThan(0.05);
        const end = (AT.x + line.x + line.width) * PT_PER_IN;

        expect(Math.abs(right - end), `${where}: end`).toBeLessThan(END_SLACK[target]);
        rises.push((AT.y + line.baseline) * PT_PER_IN - Math.max(...drawn.map(word => word.yMax)));
    }

    // One face and size: each line's words end the same distance below its baseline.
    for (const rise of oneFace ? rises : []) {
        expect(Math.abs(rise - (rises[0] ?? 0)), `${label}: baselines`).toBeLessThan(0.05);
    }

    return rises;
}

/** Measures `content` with the core form, draws it in a spec box of the measured height at `AT`, and compares. */
async function check(content: string | readonly Paragraph[], width: number, font: string, size: number, target: RenderingTarget, oneFace = true): Promise<TextMeasurement> {
    const label = `${target} ${font} ${size}pt ${width}in`;
    const style = { font, size };
    const measured = await measureText(content, { width, style, target, renderer });
    const pdf = await toPdf(
        { version: 1, pageSize: { width: AT.x + width + 0.5, height: AT.y + measured.height + 0.5 }, pages: [{ objects: [{ kind: "text", frame: { x: AT.x, y: AT.y, w: width, h: measured.height }, content, style }] }] },
        { target, renderer },
    );

    expectDrawnAsMeasured(await drawnWords(pdf.value), measured, label, target, oneFace);

    return measured;
}

describe.skipIf(!ready)("measureText reports the lines the WASM renderer draws", () => {
    for (const target of ["powerpoint", "libreoffice"] as const) {
        test(`wraps a paragraph in several faces, sizes and widths (${target})`, async () => {
            for (const font of ["Arial", "Times New Roman", "Courier New"]) {
                for (const [size, width] of [
                    [10, 2],
                    [14, 3.5],
                    [24, 6],
                ] as const) {
                    const measured = await check(LOREM, width, font, size, target);

                    expect(measured.lines.length).toBeGreaterThan(1);
                    expect(measured.warnings).toEqual([]);
                }
            }
        }, 60_000);

        test(`breaks a word longer than the line, CJK text and explicit breaks (${target})`, async () => {
            const long = await check("Pneumonoultramicroscopicsilicovolcanoconiosis and more", 1.5, "Arial", 18, target);

            expect(long.lines.length).toBeGreaterThan(2);

            const cjk = await check("这是一个很长的中文段落，用来测试换行是否与渲染一致。日本語の文章も同じように折り返します。", 2, "Arial", 14, target, false);

            expect(cjk.lines.length).toBeGreaterThan(2);

            const paragraphs: Paragraph[] = [{ runs: ["First paragraph"] }, { runs: [""] }, { runs: ["Soft\nbreak and ", { text: "bold run", bold: true }] }];
            const broken = await check(paragraphs, 4, "Arial", 12, target);

            expect(broken.lines.map(({ paragraph, text }) => ({ paragraph, text }))).toEqual([
                { paragraph: 0, text: "First paragraph" },
                { paragraph: 1, text: "" },
                { paragraph: 2, text: "Soft" },
                { paragraph: 2, text: "break and bold run" },
            ]);
            // Single-spaced, no paragraph spacing: the box holds the lines and the insets of about 3.6pt above and below.
            expect(broken.height).toBeCloseTo((broken.lines.at(-1)?.bottom ?? 0) + 3.6 / PT_PER_IN, 3);
            expect(broken.lines[0]?.top).toBeCloseTo(3.6 / PT_PER_IN, 3);
        }, 60_000);
    }

    test("the slide form measures addText's box as it draws, without changing the deck or the options", async () => {
        const pres = new PuppeteerGenPowerPoint(undefined, { renderer });
        const options = { x: AT.x, y: AT.y, w: 3, h: 3, fontFace: "Times New Roman", fontSize: 16, valign: "middle", align: "center" } as const;
        const copy = structuredClone(options);
        const measured = await pres.measureText(LOREM, options);

        expect(options).toEqual(copy);
        expect(pres.getModel().slides).toEqual([]);
        expect(pres.warnings()).toEqual([]);
        // Centred down the 3in box: the content, insets included, leaves as much room above as below.
        expect((measured.lines[0] as MeasuredLine).top - (3 - measured.height) / 2).toBeCloseTo(3.6 / PT_PER_IN, 2);
        pres.addSlide().addText(LOREM, options);
        expectDrawnAsMeasured(await drawnWords(await pres.toPdf()), measured, "slide form", "powerpoint");
    }, 60_000);

    test("warns of a face the renderer does not have, measured in its fallback", async () => {
        const measured = await measureText("Hello", { width: 2, style: { font: "No Such Face Anywhere" }, renderer });

        expect(measured.lines.map(line => line.text)).toEqual(["Hello"]);
        expect(measured.warnings).toEqual([expect.stringContaining('font face "No Such Face Anywhere" is not available to the renderer')]);
    });
});

describe.skipIf(!ready)("measureText reports the lines drawn for bullets and right-to-left text", () => {
    const LOREM_RTL = "مرحبا بالعالم هذا نص طويل جدا لاختبار التفاف الأسطر في مربع النص الضيق שלום עולם";

    test.each([
        ["a bullet", LOREM, { bullet: true }],
        ["a bullet's indent", LOREM, { bullet: { indent: 40 } }],
        [
            "numbered paragraphs",
            [
                { text: LOREM, options: { bullet: { type: "number" as const }, breakLine: true } },
                { text: "second", options: { bullet: { type: "number" as const } } },
            ],
            {},
        ],
        ["right-to-left text", LOREM_RTL, { rtlMode: true }],
        ["left-to-right text in a right-to-left paragraph", LOREM, { rtlMode: true }],
    ])("%s", async (_label, text, extra) => {
        const options = { x: AT.x, y: AT.y, w: 3, h: 3, fontFace: "Arial", fontSize: 14, valign: "top", ...extra } as const;
        const pres = new PuppeteerGenPowerPoint(undefined, { renderer });
        const measured = await pres.measureText(text, options);

        pres.addSlide().addText(text, options);
        // The drawn words in rows by their bottom, less the markers left of the text.
        const rows = new Map<number, Word[]>();

        for (const word of await drawnWords(await pres.toPdf())) {
            if (word.xMax > (AT.x + (measured.lines[0]?.x ?? 0)) * PT_PER_IN) {
                const key = Math.round(word.yMax);

                rows.set(key, [...(rows.get(key) ?? []), word]);
            }
        }

        expect(measured.lines.length).toBeGreaterThan(1);
        expect(rows.size).toBe(measured.lines.length);

        for (const [index, bottom] of [...rows.keys()].sort((a, b) => a - b).entries()) {
            const line = measured.lines[index] as MeasuredLine;
            const row = rows.get(bottom) ?? [];

            expect(Math.abs(Math.min(...row.map(word => word.xMin)) - (AT.x + line.x) * PT_PER_IN), `line ${index}: start`).toBeLessThan(0.05);
            expect(Math.abs(Math.max(...row.map(word => word.xMax)) - (AT.x + line.x + line.width) * PT_PER_IN), `line ${index}: end`).toBeLessThan(END_SLACK.powerpoint);
        }
    });
});

describe.skipIf(!ready)("measureText reports the lines drawn for vertical text", () => {
    const W = 3;
    const H = 2;

    for (const [target, Gen] of [
        ["powerpoint", PuppeteerGenPowerPoint],
        ["libreoffice", PuppeteerGen],
    ] as const) {
        test.each(["vert", "eaVert", "vert270", "mongolianVert"] as const)(
            `%s (${target})`,
            async vert => {
                // The baselines across the box: as far from the drawn words as in the same text drawn horizontally.
                const flat = new Gen(undefined, { renderer });
                const flatOptions = { x: AT.x, y: AT.y, w: H, h: W, fontFace: "Arial", fontSize: 14 } as const;
                const flatMeasured = await flat.measureText(LOREM, flatOptions);

                flat.addSlide().addText(LOREM, flatOptions);
                const [rise = 0] = expectDrawnAsMeasured(await drawnWords(await flat.toPdf()), flatMeasured, "horizontal", target);

                for (const valign of ["top", "bottom"] as const) {
                    const options = { x: AT.x, y: AT.y, w: W, h: H, fontFace: "Arial", fontSize: 14, valign, vert } as const;
                    const pres = new Gen(undefined, { renderer });
                    const measured = await pres.measureText(LOREM, options);

                    pres.addSlide().addText(LOREM, options);
                    expect(measured.lines.length).toBeGreaterThan(2);
                    expect(measured.warnings).toEqual([]);

                    // PowerPoint moves an upright column's runs off the line's baseline by their face's placement (MeasuredLine).
                    const moved = target === "powerpoint" && (vert === "eaVert" || vert === "mongolianVert") ? 0.5 : 0.05;

                    // The box turned so its lines run left to right (MeasuredLine): each drawn word's page box turned
                    // into that frame, as if drawn horizontally at `AT`, then compared as horizontal lines are.
                    const turned: Word[] = [];

                    for (const word of await drawnWords(await pres.toPdf())) {
                        const [x0, x1, y0, y1] = [word.xMin / PT_PER_IN - AT.x, word.xMax / PT_PER_IN - AT.x, word.yMin / PT_PER_IN - AT.y, word.yMax / PT_PER_IN - AT.y];
                        // vert270: along up from the bottom edge, across from the left; the others: down from the top, across from the right.
                        const [along0, along1, across0, across1] = vert === "vert270" ? [H - y1, H - y0, x0, x1] : [y0, y1, W - x1, W - x0];

                        turned.push({ text: word.text, xMin: (AT.x + along0) * PT_PER_IN, xMax: (AT.x + along1) * PT_PER_IN, yMin: (AT.y + across0) * PT_PER_IN, yMax: (AT.y + across1) * PT_PER_IN });
                    }

                    for (const turnedRise of expectDrawnAsMeasured(turned, measured, `${vert} ${valign}`, target)) {
                        expect(Math.abs(turnedRise - rise), `${vert} ${valign}: baseline across the box`).toBeLessThan(moved);
                    }

                    // The lines stack from the right edge, `mongolianVert`'s from the left, and hold the box's width.
                    const tops = measured.lines.map(line => line.top);

                    expect(tops).toEqual([...tops].sort((a, b) => (vert === "mongolianVert" ? b - a : a - b)));
                    expect(measured.height).toBeLessThan(W);
                }
            },
            60_000,
        );
    }
});

describe("measureText refuses what it cannot measure as drawn", () => {
    test("a renderer that does not measure text: PDFKit, Chromium, a pool or a custom one", async () => {
        const custom = { render: async () => new Uint8Array() };

        await expect(measureText("Hi", { width: 2, renderer: custom })).rejects.toThrow("measureText() needs a renderer that measures text with the layout it draws: the WASM renderer");
        await expect(new PuppeteerGen(undefined, { renderer: "puppeteer" }).measureText("Hi", { w: 2 })).rejects.toThrow("PDFKit, Chromium and the renderer pools");
        const pdfkit = await createPdfkitRenderer({ fonts: await loadPdfkitFonts() });

        await expect(measureText("Hi", { width: 2, renderer: pdfkit })).rejects.toThrow("measureText() needs a renderer");
    });

    test("invalid content and options, named by their argument", async () => {
        const invalid = measureText([{ runs: [{ text: "Hi", size: -1 }] }], { width: -2, style: { font: "" } });

        await expect(invalid).rejects.toThrow(CoreValidationError);
        await invalid.catch((error: CoreValidationError) => {
            const paths = error.issues.map(issue => issue.path);

            expect(paths).toContain("width");
            expect(paths).toContain("content[0].runs[0].size");
            expect(paths).toContain("style.font");
        });
    });

    test.skipIf(!wasmBuilt)("stacked text", async () => {
        const wasm = await createWasmRenderer({ fonts: await loadSystemFonts(), onMissingFont: "ignore" });

        try {
            for (const vert of ["wordArtVert", "wordArtVertRtl"] as const) {
                await expect(new PuppeteerGenPowerPoint(undefined, { renderer: wasm }).measureText("Hi", { w: 2, h: 2, vert })).rejects.toThrow("not stacked text");
            }
        } finally {
            wasm.close();
        }
    });
});
