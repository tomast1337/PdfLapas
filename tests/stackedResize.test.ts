// #715: PowerPoint draws a `fit: "resize"` (<a:spAutoFit/>) wordArtVert box at its stored size: its columns wrap at
// the box's height and, wider than the box, overflow it from the anchor (measured against its PDF export of synthetic
// decks: the same glyph positions as the boxes without fit, within 0.01pt).
import { afterAll, expect, test } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { POINTS_PER_INCH } from "@pdflapas/model";
import { PuppeteerGenPowerPoint, readFontWinMetrics } from "../packages/pptxgenjs/src/index";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";
import { spawnSync } from "node:child_process";
import { installedFontFile } from "./installedFonts";
import { onPath } from "./onPath";

afterAll(closeBrowser);

const liberationSans = installedFontFile("Liberation Sans", "LiberationSans-Regular.ttf");
const pdftotext = onPath("pdftotext") ? "pdftotext" : null;

test.skipIf(!existsSync(liberationSans) || !pdftotext)("wraps a resize box's columns at its height and overflows them from the anchor in Chromium and in WASM", async () => {
    const presentation = new PuppeteerGenPowerPoint(undefined, { renderer: "puppeteer", fontMetrics: { "Liberation Sans": readFontWinMetrics(readFileSync(liberationSans)) } });
    const slide = presentation.addSlide();
    // 1.3in tall: 3 cells of 23.45pt a column, so "Lorem ipsum dolor" takes 6 columns, about 2in across a 1in box.
    const box = { y: 0.5, w: 1, h: 1.3, margin: 0, fit: "resize", fontFace: "Liberation Sans", fontSize: 18, vert: "wordArtVert" } as const;
    const lefts = [1, 4.5, 8] as const;

    slide.addText("Lorem ipsum dolor", { ...box, x: lefts[0], valign: "top" });
    slide.addText("Lorem ipsum dolor", { ...box, x: lefts[1], valign: "middle" });
    slide.addText("Lorem ipsum dolor", { ...box, x: lefts[2], valign: "bottom" });
    const dir = await mkdtemp(join(tmpdir(), "stacked-resize-"));

    try {
        const glyphs = async (pdf: Uint8Array) => {
            const file = join(dir, "deck.pdf");

            await writeFile(file, pdf);
            const bbox = spawnSync(pdftotext ?? "pdftotext", ["-bbox", file, "-"]).stdout.toString();
            // Per box (by position: pdftotext's reading order varies between environments), its leftmost glyph from the
            // box's left side and its lowest glyph bottom from the box's top, in pt, and its letter count.
            const boxes = lefts.map(() => ({ left: Infinity, bottom: -Infinity, letters: 0 }));

            for (const [, xMin, yMax, text] of bbox.matchAll(/<word xMin="([\d.]+)" yMin="[\d.]+" xMax="[\d.]+" yMax="([\d.]+)">([^<]*)<\/word>/g)) {
                const left = Number(xMin);
                const index = left < 3.5 * POINTS_PER_INCH ? 0 : left < 6.5 * POINTS_PER_INCH ? 1 : 2;
                const found = boxes[index];

                if (found) {
                    found.left = Math.min(found.left, left - lefts[index] * POINTS_PER_INCH);
                    found.bottom = Math.max(found.bottom, Number(yMax) - box.y * POINTS_PER_INCH);
                    found.letters += (text ?? "").length;
                }
            }

            return boxes;
        };
        const renderer = await createWasmRenderer({ fonts: await loadSystemFonts({ match: /^(?:LiberationSans-Regular|DejaVuSans)\.ttf$/i }) });

        for (const [top, middle, bottom] of [await glyphs(await presentation.toPdf()), await glyphs(await renderer.render(await presentation.toHtml()))]) {
            for (const found of [top, middle, bottom]) {
                expect(found?.letters).toBe(15);
                // Down to the box's foot, not grown to one long column.
                expect(found?.bottom).toBeLessThanOrEqual(box.h * POINTS_PER_INCH);
            }

            const shift = (bottom?.left ?? 0) - (top?.left ?? 0);

            // About an inch of columns past the box: the bottom anchor moves them all of it, the middle one half.
            expect(shift).toBeLessThan(-0.8 * POINTS_PER_INCH);
            expect((middle?.left ?? 0) - (top?.left ?? 0)).toBeCloseTo(shift / 2, 0);
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
