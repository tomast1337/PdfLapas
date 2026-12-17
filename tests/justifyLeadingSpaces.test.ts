import { afterAll, describe, expect, test } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PuppeteerGenPowerPoint } from "../packages/pptxgenjs/src/node";
import { installedAdvances } from "./installedFonts";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { createWasmRenderer, loadSystemFonts } from "../packages/wasm/src/node";
import { spawnSync } from "node:child_process";
import { onPath } from "./onPath";

afterAll(closeBrowser);

// Justified paragraphs that start with spaces, measured against PowerPoint's PDF export of a synthetic deck (Arial 10pt,
// 3in boxes, default insets): the first word starts 2.76pt per leading space after where the second line starts, with
// or without a bullet, while the first line's other spaces widen by several pt (#698).
const LOREM = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.";
const CASES = [
    { bullet: false, spaces: 1, offset: 2.76 },
    { bullet: false, spaces: 2, offset: 5.52 },
    { bullet: true, spaces: 1, offset: 2.76 },
    { bullet: true, spaces: 2, offset: 5.52 },
] as const;

describe("a justified paragraph's leading spaces, in both renderers", () => {
    const pdftotext = onPath("pdftotext") ? "pdftotext" : null;
    const ready = pdftotext !== null && installedAdvances("Arial", false, false) !== undefined;
    const deck = (presentation: PuppeteerGenPowerPoint) => {
        for (const { bullet, spaces } of CASES) {
            presentation.addSlide().addText(`${" ".repeat(spaces)}${LOREM}`, { x: 1, y: 0.5, w: 3, h: 3, valign: "top", align: "justify", fontFace: "Arial", fontSize: 10, bullet });
        }

        return presentation.toPdf();
    };
    /** Each page's first two lines' first words (pdftotext -bbox), skipping a bullet: their left edges in pt. */
    const firstWords = async (pdf: Uint8Array) => {
        const directory = await mkdtemp(join(tmpdir(), "justify-leading-spaces-"));

        try {
            const file = join(directory, "deck.pdf");

            await writeFile(file, pdf);
            const html = spawnSync(pdftotext ?? "pdftotext", ["-bbox", "-enc", "UTF-8", file, "-"]).stdout.toString();
            const pages: { first: number; second: number }[] = [];

            for (const page of html.split("<page ").slice(1)) {
                const starts: { left: number; top: number }[] = [];

                for (const [, xMin = "", yMin = "", text = ""] of page.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="[\d.]+" yMax="[\d.]+">([^<]*)<\/word>/g)) {
                    const word = { left: Number(xMin), top: Number(yMin) };
                    const previous = starts[starts.length - 1];

                    if (text !== "•" && (!previous || word.top > previous.top + 3)) {
                        starts.push(word);
                    }
                }

                pages.push({ first: starts[0]?.left ?? 0, second: starts[1]?.left ?? 0 });
            }

            return pages;
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    };
    const check = (pages: Awaited<ReturnType<typeof firstWords>>) => {
        for (const [index, { bullet, spaces, offset }] of CASES.entries()) {
            const page = pages[index];
            const drawn = page ? page.first - page.second : Number.NaN;

            expect({ bullet, spaces, near: Math.abs(drawn - offset) < 0.3 }).toEqual({ bullet, spaces, near: true });
        }
    };

    test.skipIf(!ready)("keep their advance in Chromium", async () => check(await firstWords(await deck(new PuppeteerGenPowerPoint(undefined, { renderer: "puppeteer" })))), 60_000);

    test.skipIf(!ready)(
        "keep their advance in the WASM renderer",
        async () => {
            const renderer = await createWasmRenderer({ fonts: await loadSystemFonts() });

            check(await firstWords(await deck(new PuppeteerGenPowerPoint(undefined, { renderer }))));
        },
        60_000,
    );
});
