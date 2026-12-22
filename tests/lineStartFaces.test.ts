import { afterAll, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type PresentationRenderer, px } from "@pdflapas/model";
import { createPdfkitRenderer, loadSystemFonts as loadPdfkitFonts } from "../packages/pdfkit/src/node";
import { modelToHtml } from "../packages/pptxgenjs/src/html";
import { PuppeteerGenPowerPoint } from "../packages/pptxgenjs/src/node";
import { PuppeteerPdfRenderer } from "../packages/puppeteer/src/puppeteerPdf";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";
import { installedAdvances } from "./installedFonts";
import { existsSync } from "node:fs";
import { onPath } from "./onPath";

afterAll(closeBrowser);

// The Microsoft faces PowerPoint draws these characters in: the test skips itself without them. They are not freely
// redistributable, so CI and the visual image never have them.
const installed = installedAdvances("MS Gothic") !== undefined && installedAdvances("Microsoft JhengHei") !== undefined;
const hasPdffonts = onPath("pdffonts");
const wasmBuilt = existsSync(resolve(import.meta.dirname, "../packages/wasm/src/pdf_wasm_bg.wasm"));
const PDFKIT_FONTS = /^(?:arial.*|LiberationSans-.*|msgothic|msjh|YuGothR|msyh|malgun)\.(?:ttf|ttc)$/i;

/** The base font names of `pdf`, without their subset tags. */
async function pdfFonts(pdf: Uint8Array): Promise<string[]> {
    const dir = await mkdtemp(join(tmpdir(), "line-start-faces-"));

    try {
        await writeFile(join(dir, "deck.pdf"), pdf);
        const fonts: string[] = [];

        for (const line of spawnSync("pdffonts", [join(dir, "deck.pdf")], { encoding: "utf8" })
            .stdout.split("\n")
            .slice(2)) {
            const name = line.split(" ")[0]?.replace(/^[A-Z]{6}\+/, "");

            if (name) {
                fonts.push(name);
            }
        }

        return fonts;
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

// Measured against PowerPoint's PDF export of a synthetic deck (#721): in 20pt Arial five Han characters fill a 1.6in
// box's line. "这" is in Microsoft JhengHei, which "是" stays in after it; at the second line's start PowerPoint picks
// "是" again, from MS Gothic, the first linked face that has it. On one line "是" stays in Microsoft JhengHei.
describe.skipIf(!installed || !hasPdffonts)("a wrapped line's East Asian face, picked again at its start (#721)", () => {
    const renderers: readonly [string, () => Promise<{ renderer: PresentationRenderer | "puppeteer" }>][] = [
        ["Chromium", async () => ({ renderer: "puppeteer" })],
        ["WASM", async () => ({ renderer: await createWasmRenderer({ fonts: await loadSystemFonts() }) })],
        ["PDFKit", async () => ({ renderer: await createPdfkitRenderer({ fonts: await loadPdfkitFonts({ match: PDFKIT_FONTS }) }) })],
    ];

    for (const [name, create] of renderers) {
        test.skipIf(name === "WASM" && !wasmBuilt)(`${name} draws the second line's 是 in MS Gothic, and the one-line box's in Microsoft JhengHei`, async () => {
            const options = await create();
            const fonts = async (w: number) => {
                const presentation = new PuppeteerGenPowerPoint(undefined, options);

                presentation.addSlide().addText("这这这这这是这", { x: 0.5, y: 0.5, w, h: 1.5, fontFace: "Arial", fontSize: 20, margin: 4, valign: "top" });

                return pdfFonts(await presentation.toPdf());
            };

            expect(await fonts(1.6)).toEqual(expect.arrayContaining(["MS-Gothic", "MicrosoftJhengHeiRegular"]));
            expect(await fonts(4)).not.toContain("MS-Gothic");
        });
    }

    // Measured against PowerPoint's PDF export of a synthetic deck (#754): the 0.8in tab stop keeps seven characters
    // on the first line of a 2.4in box, so the second starts at 这, which keeps its face, and 是 stays in it. Laid out
    // without the stops, the first line held eight and the second started at 是, which drew it in MS Gothic.
    // Chromium has no tab stops (render/text.ts), so it is left out.
    for (const [name, create] of renderers.filter(([name]) => name !== "Chromium")) {
        test.skipIf(name === "WASM" && !wasmBuilt)(`${name} reads the line starts after the tab stops move a break`, async () => {
            const presentation = new PuppeteerGenPowerPoint(undefined, await create());

            presentation.addSlide().addText("这这\t这这是是是这是", { x: 0.5, y: 0.5, w: 2.4, h: 1.5, fontFace: "Arial", fontSize: 20, margin: 4, valign: "top", tabStops: [{ position: 0.8 }, { position: 1.6 }] });

            expect(await pdfFonts(await presentation.toPdf())).not.toContain("MS-Gothic");
        });
    }
});

/** The top of each line of words in `pdf`'s first page, in pt, as pdftotext reads its words' boxes. */
async function lineTops(pdf: Uint8Array): Promise<number[]> {
    const dir = await mkdtemp(join(tmpdir(), "line-extents-"));

    try {
        await writeFile(join(dir, "deck.pdf"), pdf);
        const tops: number[] = [];

        for (const [, top = ""] of spawnSync("pdftotext", ["-bbox", "-f", "1", "-l", "1", join(dir, "deck.pdf"), "-"], { encoding: "utf8" }).stdout.matchAll(/yMax="([\d.]+)">[A-Za-z]/g)) {
            if (!tops.some(seen => Math.abs(seen - Number(top)) < 1)) {
                tops.push(Number(top));
            }
        }

        return tops;
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

// Measured against PowerPoint's PDF export of synthetic decks (#754): in 14pt Arial the line holding MS Gothic fallback
// characters sits 0.24pt lower, and only that line; the next is 16.56pt below it, not the 16.8pt of a 1.2em line.
describe.skipIf(!installed || !hasPdffonts)("each line's baseline from the faces drawn on it (#754)", () => {
    const renderers: readonly [string, () => Promise<{ renderer: PresentationRenderer | "puppeteer" }>][] = [
        ["Chromium", async () => ({ renderer: "puppeteer" })],
        ["WASM", async () => ({ renderer: await createWasmRenderer({ fonts: await loadSystemFonts() }) })],
        ["PDFKit", async () => ({ renderer: await createPdfkitRenderer({ fonts: await loadPdfkitFonts({ match: PDFKIT_FONTS }) }) })],
    ];

    for (const [name, create] of renderers) {
        test.skipIf(name === "WASM" && !wasmBuilt)(`${name} lowers only the line with MS Gothic characters`, async () => {
            const presentation = new PuppeteerGenPowerPoint(undefined, await create());

            presentation.addSlide().addText("Lorem 是是 ipsum dolor sit amet consectetur adipiscing elit sed do", { x: 0.5, y: 0.5, w: 2, h: 2, fontFace: "Arial", fontSize: 14, margin: 4, valign: "top" });
            const [first = 0, second = 0, third = 0] = await lineTops(await presentation.toPdf());

            // Chromium puts a baseline up to 0.04pt off the grid (the measured paragraph top).
            expect(Math.abs(second - first - 16.56)).toBeLessThan(0.05);
            expect(Math.abs(third - second - 16.8)).toBeLessThan(0.05);
        });
    }
});

test("Chromium and PDFKit draw a paragraph's valid line start faces and name the object whose list is malformed", async () => {
    const presentation = new PuppeteerGenPowerPoint();

    presentation.addSlide().addText("这是是", { x: 1, y: 1, w: 3, h: 1, fontFace: "Arial", objectName: "Faces" });
    const model = presentation.getModel();
    const object = model.slides[0]?.objects[0];
    const paragraph = object?.kind === "text" ? object.text.paragraphs[0] : undefined;

    if (!paragraph) {
        throw new Error("expected a text box");
    }

    // Set here, so the markup does not depend on the installed fonts.
    paragraph.lineStartFaces = [
        {
            start: 1,
            faces: [
                { face: "MS Gothic", length: 1, shift: { x: px(6.92), y: px(-6.2) } },
                { face: "MS Gothic", length: 1 },
            ],
        },
    ];
    const document = await modelToHtml(model);

    expect(document.html).toContain('data-line-start-faces="1 1 &quot;MS Gothic&quot; 6.92px -6.2px 1 &quot;MS Gothic&quot;"');
    const malformed = { ...document, html: document.html.replace('data-line-start-faces="1 1', 'data-line-start-faces="1 0') };
    const chromium = new PuppeteerPdfRenderer();
    const pdfkit = await createPdfkitRenderer({ fonts: await loadPdfkitFonts() });

    expect(malformed.html).not.toBe(document.html);
    await chromium.render(document);
    await pdfkit.render(document);
    await expect(chromium.render(malformed)).rejects.toThrow("Cannot print 'Faces': data-line-start-faces must list");
    await expect(pdfkit.render(malformed)).rejects.toThrow("attribute 'data-line-start-faces' '1 0 \"MS Gothic\" 6.92px -6.2px 1 \"MS Gothic\"' must list");
});

/** The bottom of each line of Han text in `pdf`'s first page, in pt, as pdftotext reads its words' boxes (its first glyph's face's). */
async function hanBottoms(pdf: Uint8Array): Promise<number[]> {
    const dir = await mkdtemp(join(tmpdir(), "line-start-extents-"));

    try {
        await writeFile(join(dir, "deck.pdf"), pdf);
        const bottoms: number[] = [];

        for (const [, bottom = ""] of spawnSync("pdftotext", ["-bbox", "-f", "1", "-l", "1", join(dir, "deck.pdf"), "-"], { encoding: "utf8" }).stdout.matchAll(/yMax="([\d.]+)">\p{Script=Han}/gu)) {
            bottoms.push(Number(bottom));
        }

        return bottoms;
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

// Measured against PowerPoint's PDF export of synthetic decks (#754): a line that starts with a face picked again
// (data-line-start-faces) sits on the baseline that face's extents give it, as if its characters were drawn in it. In
// 14pt Arial, a line of 这 (Microsoft JhengHei) starting with 是 in MS Gothic sits on MS Gothic's ascent and JhengHei's
// descent, 0.16px lower than on JhengHei's.
describe.skipIf(!installed || !hasPdffonts)("a line's baseline from the faces picked again at its start (#754)", () => {
    const renderers: readonly [string, () => Promise<PresentationRenderer>][] = [
        ["Chromium", async () => new PuppeteerPdfRenderer()],
        ["WASM", async () => createWasmRenderer({ fonts: await loadSystemFonts() })],
        ["PDFKit", async () => createPdfkitRenderer({ fonts: await loadPdfkitFonts({ match: PDFKIT_FONTS }) })],
    ];

    for (const [name, create] of renderers) {
        test.skipIf(name === "WASM" && !wasmBuilt)(`${name} lowers the line starting with MS Gothic's 是 only with its extents`, async () => {
            const presentation = new PuppeteerGenPowerPoint();

            presentation.addSlide().addText("这这这这这是这这这这", { x: 0.5, y: 0.5, w: (5.33 * 14) / 72, h: 1, fontFace: "Arial", fontSize: 14, margin: 0, valign: "top" });
            const model = presentation.getModel();
            const object = model.slides[0]?.objects[0];
            const paragraph = object?.kind === "text" ? object.text.paragraphs[0] : undefined;
            const renderer = await create();
            const document = await modelToHtml(model);

            expect(document.html).toContain('data-line-start-extents="19.25 3.15"');
            const [, second = 0] = await hanBottoms(await renderer.render(document));

            if (!paragraph?.lineStartFaces) {
                throw new Error("expected line start faces");
            }

            // Without the extents the second line keeps the stretches' baseline (Microsoft JhengHei's), a grid step
            // (1/600in, 0.12pt) higher.
            paragraph.lineStartFaces = paragraph.lineStartFaces.map(entry => ({ ...entry, faces: entry.faces.map(({ extent: _, ...face }) => face) }));
            const [, plain = 0] = await hanBottoms(await renderer.render(await modelToHtml(model)));

            expect(second - plain).toBeCloseTo(0.12, 1);
        });
    }
});

test("Chromium and PDFKit name the object whose line start extents are not one for each face", async () => {
    const presentation = new PuppeteerGenPowerPoint();

    presentation.addSlide().addText("这是是", { x: 1, y: 1, w: 3, h: 1, fontFace: "Arial", objectName: "Extents" });
    const model = presentation.getModel();
    const object = model.slides[0]?.objects[0];
    const paragraph = object?.kind === "text" ? object.text.paragraphs[0] : undefined;

    if (!paragraph) {
        throw new Error("expected a text box");
    }

    // Set here, so the markup does not depend on the installed fonts.
    paragraph.lineStartFaces = [{ start: 1, faces: [{ face: "MS Gothic", length: 1, extent: { ascent: px(19.25), descent: px(3.15) } }] }];
    const document = await modelToHtml(model);

    expect(document.html).toContain('data-line-start-extents="19.25 3.15"');
    const malformed = { ...document, html: document.html.replace('data-line-start-extents="19.25 3.15"', 'data-line-start-extents="19.25 3.15, 1 1"') };
    const chromium = new PuppeteerPdfRenderer();
    const pdfkit = await createPdfkitRenderer({ fonts: await loadPdfkitFonts() });

    await chromium.render(document);
    await pdfkit.render(document);
    await expect(chromium.render(malformed)).rejects.toThrow("Cannot print 'Extents': data-line-start-extents must list");
    await expect(pdfkit.render(malformed)).rejects.toThrow("attribute 'data-line-start-extents' '19.25 3.15, 1 1' must list one entry for each of the 1 faces");
});
