// Where a wordArtVert box breaks a column next to an atomic inline. PowerPoint keeps a keycap in its word (#744) and
// cuts a paragraph's first word after its bullet's marker where it reaches the column's end (#749), as any word longer
// than its column (measured against its PDF export of synthetic decks); Chromium starts a column around an atomic
// inline (the keycap's <svg>, the marker's inline-block), which the Puppeteer print step takes out of line breaking.
import { afterAll, expect, test } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PuppeteerGenPowerPoint, readFontWinMetrics } from "../packages/pptxgenjs/src/index";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";
import { spawnSync } from "node:child_process";
import { installedFontFile } from "./installedFonts";
import { onPath } from "./onPath";

afterAll(closeBrowser);

const liberationSans = installedFontFile("Liberation Sans", "LiberationSans-Regular.ttf");
const pdftotext = onPath("pdftotext") ? "pdftotext" : null;
const box = { x: 1, y: 0.5, w: 1, fontFace: "Liberation Sans", fontSize: 18, vert: "wordArtVert", valign: "top" } as const;

type Glyph = { text: string; x: number };

/** A deck of one slide in Liberation Sans, the box `text` and `options` on it, and its HTML. */
async function stackedBox(text: string, options: { h: number; bullet?: boolean }) {
    const presentation = new PuppeteerGenPowerPoint(undefined, { renderer: "puppeteer", fontMetrics: { "Liberation Sans": readFontWinMetrics(readFileSync(liberationSans)) } });

    presentation.addSlide().addText(text, { ...box, ...options });

    return { presentation, html: await presentation.toHtml() };
}

/**
 * Each glyph's text and horizontal centre (its column) in Chromium's PDF and in WASM's, from `pdftotext -bbox`, where
 * each stacked glyph is a word of its own.
 */
async function renderedGlyphs({ presentation, html }: Awaited<ReturnType<typeof stackedBox>>): Promise<Glyph[][]> {
    const dir = await mkdtemp(join(tmpdir(), "stacked-breaks-"));
    const renderer = await createWasmRenderer({ fonts: await loadSystemFonts({ match: /^(?:LiberationSans-Regular|DejaVuSans)\.ttf$/i }) });
    const found: Glyph[][] = [];

    try {
        for (const pdf of [await presentation.toPdf(), await renderer.render(html)]) {
            const file = join(dir, "deck.pdf");
            const glyphs: Glyph[] = [];

            await writeFile(file, pdf);

            for (const [, xMin, xMax, text] of spawnSync(pdftotext ?? "pdftotext", ["-bbox", file, "-"])
                .stdout.toString()
                .matchAll(/<word xMin="([\d.]+)" yMin="[\d.]+" xMax="([\d.]+)" yMax="[\d.]+">([^<]*)<\/word>/g)) {
                glyphs.push({ text: text ?? "", x: (Number(xMin) + Number(xMax)) / 2 });
            }

            found.push(glyphs);
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }

    return found;
}

/** The leftmost column holding `text` (pdftotext's reading order varies between environments, so by position). */
function column(glyphs: Glyph[], text: string) {
    let x = Infinity;

    for (const glyph of glyphs) {
        if (glyph.text === text) {
            x = Math.min(x, glyph.x);
        }
    }

    return x;
}

test.skipIf(!existsSync(liberationSans) || !pdftotext)("keeps a stacked keycap in its word in Chromium and in WASM", async () => {
    // 1.6in tall: the keycap and "Lor" fill the first column and "em" goes on in the second, where Chromium moved
    // "Lorem" whole to the second column.
    const deck = await stackedBox("1️⃣Lorem ipsum dolor", { h: 1.6 });

    // The HTML keeps the keycap in its line: only the print step changes how Chromium breaks around it.
    expect(deck.html.html).toContain('<svg class="keycap"');

    for (const glyphs of await renderedGlyphs(deck)) {
        // The keycap's base "1" and "Lor" in the first column, "em" in the second.
        for (const letter of ["L", "o", "r"]) {
            expect(Math.abs(column(glyphs, letter) - column(glyphs, "1"))).toBeLessThan(4);
        }

        expect(column(glyphs, "e") - column(glyphs, "L")).toBeGreaterThan(15);
    }
});

test.skipIf(!existsSync(liberationSans) || !pdftotext)("ends a stacked column where the face's line heights add up in Chromium and in WASM (#759)", async () => {
    // 1.404in tall: four 18pt characters fill the first column with 0.1px to spare. Chromium steps each by the face's
    // ascent and descent rounded to a print device pixel, 0.06px more here, and moved "D" to the second column.
    const deck = await stackedBox("ABCDEFGH", { h: 1.404 });

    for (const glyphs of await renderedGlyphs(deck)) {
        for (const letter of ["B", "C", "D"]) {
            expect(Math.abs(column(glyphs, letter) - column(glyphs, "A"))).toBeLessThan(4);
        }

        expect(column(glyphs, "E") - column(glyphs, "A")).toBeGreaterThan(15);
    }
});

test.skipIf(!existsSync(liberationSans) || !pdftotext)("breaks a bulleted stacked paragraph's first word inside the first column in Chromium and in WASM", async () => {
    // 2in tall: the marker and "Lore" fill the first column and "m" goes on in the second, where Chromium moved "Lorem"
    // whole to the second column.
    const deck = await stackedBox("Lorem ipsum dolor", { h: 2, bullet: true });

    // The HTML keeps the marker's inline-block: only the print step changes how Chromium breaks after it.
    expect(deck.html.html).toContain('<span class="text-bullet" style="display: inline-block;');

    for (const glyphs of await renderedGlyphs(deck)) {
        for (const letter of ["L", "o", "r", "e"]) {
            expect(Math.abs(column(glyphs, letter) - column(glyphs, "•"))).toBeLessThan(4);
        }
    }
});
