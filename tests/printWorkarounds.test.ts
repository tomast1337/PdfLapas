import { afterAll, describe, expect, test } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installedAdvances } from "./installedFonts";
import { pdfContentStreams } from "./pdfContentStreams";
import { JSDOM } from "jsdom";
import type PptxGenJS from "pptxgenjs";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { PuppeteerGen, PuppeteerGenPowerPoint } from "../packages/pptxgenjs/src/node";
import { PRINT_ZOOM, printHtml, printZoom } from "../packages/puppeteer/src/printWorkarounds";
import { PuppeteerPdfRenderer } from "../packages/puppeteer/src/puppeteerPdf";
import { inchesToPixels, inchesToPoints, MAX_ELEMENT_DEPTH, pixelsToInches, pointsToInches, pointsToPixels, inches, pt, px } from "@pdflapas/model";
import { spawnSync } from "node:child_process";
import { onPath } from "./onPath";

/** The document Puppeteer prints, parsed for structural assertions. */
async function printedPage(presentation: PuppeteerGen): Promise<Document> {
    return new JSDOM(printHtml((await presentation.toHtml()).html)).window.document;
}

afterAll(() => closeBrowser());

describe("Puppeteer print workarounds", () => {
    test("moves each paragraph so the strut's centred baseline lands on data-line-baseline", async () => {
        const presentation = new PuppeteerGen();
        const slide = presentation.addSlide();

        slide.addText("Horizontal", { x: 1, y: 1, w: 4, h: 1 });
        slide.addText("Vertical", { x: 1, y: 3, w: 1, h: 3, vert: "vert270" });
        const [horizontal, vertical] = (await printedPage(presentation)).querySelectorAll<HTMLElement>(".text-paragraph");

        // 18pt (24px) default: a 28.8px line box with its baseline at 24px. The strut's sits 115 of the 230.39 zoomed
        // layout px of the line below its top (half, floored to a whole px), 14.375px, so the paragraph moves 9.625px.
        expect(horizontal?.style.position).toBe("relative");
        expect(parseFloat(horizontal?.style.top ?? "")).toBeCloseTo(9.625, 9);
        // A `vertical270` box's lines stack left to right, its glyphs' under side to the right: it moves right as much (#654).
        expect([vertical?.style.position, vertical?.style.top, parseFloat(vertical?.style.left ?? "")]).toEqual(["relative", "", parseFloat(horizontal?.style.top ?? "")]);
    });

    test("prints each baseline at data-line-baseline, within half a print device px", async () => {
        const presentation = new PuppeteerGen(undefined, { renderer: "puppeteer" });
        const slide = presentation.addSlide();
        const boxes = [
            { fontSize: 6, y: 0.3137 },
            { fontSize: 7, y: 0.9071 },
            { fontSize: 9.5, y: 1.5513 },
            { fontSize: 12, y: 2.2299 },
            { fontSize: 14, y: 2.8642 },
            { fontSize: 18, y: 3.6085 },
        ];

        for (const { fontSize, y } of boxes) {
            slide.addText("Hxg", { x: 1, y, w: 3, h: 0.6, fontSize, fontFace: "Arial", margin: 0, valign: "top" });
        }

        const baselines = [...(await presentation.toHtml()).html.matchAll(/data-line-baseline="([^"]*)"/g)].map(match => Number(match[1]));
        // The text baselines of the one-page Chromium PDF, in drawing order and PRINT_ZOOM device px from the page top
        // (each `Tm`'s y).
        const printed: number[] = [];

        for (const content of pdfContentStreams(await presentation.toPdf())) {
            for (const match of content.matchAll(/(?:^|\n)1 0 0 -1 [\d.]+ ([\d.]+) Tm(?=\n)/g)) {
                printed.push(Number(match[1]));
            }
        }

        // Printed less intended, in pt: Chromium paints a baseline at a whole device px, 0.09375pt, so half of it at most.
        const errors = boxes.map(({ y }, index) => inchesToPoints(pixelsToInches(px((printed[index] ?? NaN) / PRINT_ZOOM - inchesToPixels(inches(y)) - (baselines[index] ?? NaN)))));

        for (const error of errors) {
            expect(Math.abs(error)).toBeLessThanOrEqual(0.05);
        }
    }, 60_000);

    test("prints a line whose box crosses the page's end on its slide's page when another slide follows (#966)", async () => {
        const presentation = new PuppeteerGenPowerPoint(undefined, { renderer: "puppeteer" });

        // Bottom-anchored 2x lines: the second line's box ends 0.2in past the page, its glyphs on it.
        presentation.addSlide().addText("Lorem\nipsum", { x: 1, y: 5.4, w: 4, h: 0.3, fontFace: "Arial", fontSize: 32, lineSpacingMultiple: 2, valign: "bottom", margin: 0 });
        presentation.addSlide().addText("dolor", { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial", fontSize: 32 });
        // The distinct text baselines (each `Tm`'s y) of each page's content stream.
        const lines: number[] = [];

        for (const content of pdfContentStreams(await presentation.toPdf())) {
            const baselines = new Set<string>();

            for (const match of content.matchAll(/(?:^|\n)1 0 0 -1 [\d.]+ ([\d.]+) Tm(?=\n)/g)) {
                baselines.add(match[1] ?? "");
            }

            if (baselines.size) {
                lines.push(baselines.size);
            }
        }

        expect(lines).toEqual([2, 1]);
    }, 60_000);

    test("undoes Chromium's whole-px SVG root snap, in the object's pre-transform space (issue #42)", async () => {
        const presentation = new PuppeteerGen();
        const slide = presentation.addSlide();

        slide.addShape("rect", { x: 1, y: 1, w: 1, h: 1 });
        // 6.55in, 1.6in -> 628.8px, 153.6px: Chromium draws the SVG from the nearest 1 / PRINT_ZOOM px, 628.75, 153.625.
        slide.addShape("line", { x: 6.55, y: 1.6, w: 2.6, h: 0, line: { color: "4472C4", width: 2.25 } });
        slide.addText("Shape text", { x: 6.55, y: 1.6, w: 2, h: 1, shape: "rect" });
        // Chromium applies the page-space difference after the object's rotation and flips.
        slide.addShape("rect", { x: 6.55, y: 1.6, w: 1, h: 1, rotate: 90 });
        slide.addShape("rect", { x: 6.55, y: 1.6, w: 1, h: 1, flipH: true });
        slide.addShape("rect", { x: 6.55, y: 1.6, w: 1, h: 1, rotate: 180, flipH: true, flipV: true });
        const offsets = Array.from((await printedPage(presentation)).querySelectorAll<SVGSVGElement>(".shape-svg"), svg => svg.style.transform);

        expect(offsets).toEqual(["", "translate(0.05px, -0.025px)", "translate(0.05px, -0.025px)", "translate(-0.025px, -0.05px)", "translate(-0.05px, -0.025px)", "translate(0.05px, -0.025px)"]);
    });

    // PptxGenJS writes <a:ext cx="0"> and PowerPoint and LibreOffice draw the stroke; Chromium paints no SVG root 0px wide.
    test("prints a zero-width line as a stroke at its x, from its y over its height", async () => {
        const presentation = new PuppeteerGen(undefined, { renderer: "puppeteer" });

        presentation.addSlide().addShape("line", { x: 3.13, y: 1.07, w: 0, h: 2, line: { color: "2CA8E2", width: 1 } });
        const content = pdfContentStreams(await presentation.toPdf()).join("\n");
        // The SVG's `scale 0 0 scale x y cm`, then (no nested q) its stroked path in CSS px.
        const [, scale, x, y, length] = content.match(/\n([\d.]+) 0 0 \1 ([\d.]+) ([\d.]+) cm\n[^q]*?\n0 0 m\n0 ([\d.]+) l\nS\n/) ?? [];

        expect([Number(x) / Number(scale), Number(y) / Number(scale), Number(length)].map(value => value.toFixed(3))).toEqual([inchesToPixels(inches(3.13)), inchesToPixels(inches(1.07)), inchesToPixels(inches(2))].map(value => value.toFixed(3)));
    }, 60_000);

    // A cell has no autofit (PptxGenJS writes a bare <a:bodyPr/>), so hand-written cell shrink fails, as in WASM (#197).
    test("fails on a table cell with a text fit other than none", async () => {
        const presentation = new PuppeteerGen();

        presentation.addSlide().addTable([[{ text: "Cell" }]], { x: 1, y: 1, w: 2, objectName: "Grid" });
        const html = (await presentation.toHtml()).html;
        const shrink = html.replace('class="table-cell-text" data-text-fit="none"', 'class="table-cell-text" data-text-fit="shrink" data-text-fit-scales="1 0.9" data-text-fit-tolerance="0.5"');

        expect(shrink).not.toBe(html);
        expect(() => printHtml(html)).not.toThrow();
        expect(() => printHtml(shrink)).toThrow(`Cannot print 'Grid': its .table-cell-text needs data-text-fit="none"`);
    });

    test("draws a dash pattern that starts with a gap as the same pattern shifted by an offset", async () => {
        const presentation = new PuppeteerGen();
        const slide = presentation.addSlide();

        slide.addShape("line", { x: 1, y: 1, w: 4, h: 0, line: { color: "ED7D31", width: 2.25, dashType: "dash", beginArrowType: "oval" } });
        slide.addShape("line", { x: 1, y: 2, w: 4, h: 0, line: { color: "ED7D31", width: 2, dashType: "dash" } });
        const [gapFirst, plain] = (await printedPage(presentation)).querySelectorAll(".shape-geometry");
        // The model's "0 3.9 12 9 ..." loses its zero-length dash; the offset leaves the first 3.9px blank.
        const parts = gapFirst?.getAttribute("stroke-dasharray")?.split(" ").map(Number) ?? [];

        expect(parts.slice(0, 2)).toEqual([12, expect.closeTo(9, 9)]);
        let period = 0;

        for (const part of parts) {
            period += part;
        }

        expect(Number(gapFirst?.getAttribute("stroke-dashoffset"))).toBeCloseTo(period - 3.9, 9);
        expect(plain?.getAttribute("stroke-dasharray")).toBe(presentation.getModel().slides[0]?.objects[1]?.style.line?.dashArray ?? "");
        expect(plain?.hasAttribute("stroke-dashoffset")).toBe(false);
    });

    test("reads a dash pattern separated by commas and/or whitespace, as SVG allows", async () => {
        const presentation = new PuppeteerGen();

        presentation.addSlide().addShape("line", { x: 1, y: 1, w: 4, h: 0, line: { color: "ED7D31", width: 2.25, dashType: "dash", beginArrowType: "oval" } });
        const { html } = await presentation.toHtml();
        const dashes = html.match(/stroke-dasharray="([^"]+)"/)?.[1] ?? "";
        const printed = printHtml(html);

        expect(dashes).toStartWith("0 ");
        expect(printed).toContain("stroke-dashoffset");

        for (const separator of [",", ", ", " ,", "  ", " \t", ",\n"]) {
            const written = dashes.split(" ").join(separator);

            expect(printHtml(html.replace(`stroke-dasharray="${dashes}"`, `stroke-dasharray=" ${written} "`))).toBe(printed);
        }
    });

    test("draws a text box's line as an outline centred on its edge, which leaves the text where its inset puts it", async () => {
        const presentation = new PuppeteerGen();
        const slide = presentation.addSlide();

        slide.addText("outlined", { x: 1, y: 1, w: 2, h: 1, line: { color: "FF0000", width: 3, dashType: "dash" } });
        slide.addText("plain", { x: 1, y: 3, w: 2, h: 1 });
        const [outlined, plain] = (await printedPage(presentation)).querySelectorAll<HTMLElement>(".slide-text");

        // 3pt = 4px: centred on the edge, from 2px outside the box to 2px inside it.
        expect(outlined?.getAttribute("style")).toEndWith("border-style: none; outline: 4px dashed #FF0000; outline-offset: -2px;");
        expect(plain?.getAttribute("style")).not.toContain("outline");
    });

    test("offsets a table by half its first row's widest top border and its first column's widest left border, which DrawingML centres on the grid", async () => {
        const presentation = new PuppeteerGen();
        const slide = presentation.addSlide();
        const cell = (pt: number) => ({ text: "x", options: { border: { type: "solid" as const, pt, color: "000000" } } });

        slide.addTable([[cell(1), cell(3)]], { x: 1, y: 1, w: 4 });
        slide.addTable([[{ text: "x", options: { border: { type: "none" as const } } }]], { x: 1, y: 3, w: 4 });
        const [bordered, borderless] = (await printedPage(presentation)).querySelectorAll<HTMLElement>("table.slide-table");

        // The first column's left border is 1pt (1.25px snapped), the first row's widest top 3pt = 4px: Chromium puts their
        // outer halves inside the table box, so the grid moves left by 0.625px and up by 2px.
        expect([bordered?.style.position, bordered?.style.left, bordered?.style.top]).toEqual(["relative", "-0.625px", "-2px"]);
        expect([borderless?.style.position, borderless?.style.left]).toEqual(["", ""]);
    });

    test("grows each bordered cell's text box over the inner half of its borders, where DrawingML measures the margins from", async () => {
        const presentation = new PuppeteerGen();
        const slide = presentation.addSlide();
        const table = (text: string, position: { y: number; h?: number }, textDirection?: "vert") =>
            slide.addTable([[{ text, options: { textDirection, border: [{ type: "solid", pt: 3, color: "000000" }, { type: "none" }, { type: "solid", pt: 1.5, color: "000000" }, { type: "none" }] } }]], { x: 1, w: 4, ...position });

        // Text in a row keeps its box in flow; vertical text in a row with a height fills the cell absolutely.
        table("flow", { y: 1 });
        table("absolute", { y: 3, h: 1 }, "vert");
        slide.addTable([[{ text: "none", options: { border: { type: "none" as const } } }]], { x: 1, y: 5, w: 4 });
        const [flow, absolute, none] = Array.from((await printedPage(presentation)).querySelectorAll(".table-cell-text"), text => text.getAttribute("style") ?? "");

        // 3pt = 4px on top, 1.5pt = 2px at the bottom, hidden sides 0px.
        expect(flow).toEndWith("; margin: -2px 0px -1px 0px; width: calc(100% + 0px);");
        expect(absolute).toEndWith("; inset: -2px 0px -1px 0px;");
        expect(none).not.toMatch(/margin|inset/);
    });

    test("grows a cell's text box over the half of a neighbour's wider border that Chromium collapses into it", async () => {
        const presentation = new PuppeteerGen();
        const line = { type: "solid", pt: 1.5, color: "000000" } as const;
        const none = { type: "none" } as const;

        // A bottom border only on the first row, a right border only on the first column: the cells below and to the
        // right write none, yet Chromium gives each the inner half of the shared 2px line.
        presentation.addSlide().addTable(
            [
                [
                    { text: "a", options: { border: [none, line, line, none] } },
                    { text: "b", options: { border: [none, none, line, none] } },
                ],
                [{ text: "c", options: { border: [none, line, none, none], colspan: 2 } }],
                [{ text: "d" }, { text: "e" }],
            ],
            { x: 1, y: 1, w: 4 },
        );
        const page = await printedPage(presentation);
        const [a, b, c] = Array.from(page.querySelectorAll(".table-cell-text"), text => text.getAttribute("style") ?? "");

        expect(a).toEndWith("; margin: 0px -1px -1px 0px; width: calc(100% + 1px);");
        expect(b).toEndWith("; margin: 0px 0px -1px -1px; width: calc(100% + 1px);");
        // The spanning cell takes the widest of the edges above it; its own right border is the table's outer edge.
        expect(c).toEndWith("; margin: -1px -1px 0px 0px; width: calc(100% + 1px);");
        // No top border on the first row and no left border on the first column: the table stays where it is.
        expect(page.querySelector<HTMLElement>("table.slide-table")?.getAttribute("style")).not.toContain("position: relative");
    });

    // PowerPoint keeps 0.2667in rows of 10pt text (0.05in margins, filling the row) 19.2pt apart whatever the borders;
    // Chromium grew each row by the half of the border above it that the cell itself does not write.
    test("prints rows at their height when the borders between them belong to one side only", async () => {
        const presentation = new PuppeteerGen(undefined, { renderer: "puppeteer" });
        const line = { type: "solid", pt: 0.5, color: "000000" } as const;
        const none = { type: "none" } as const;
        const rows = (count: number): PptxGenJS.TableRow[] => Array.from({ length: count }, (_, index) => [{ text: `Row ${index + 1}`, options: { fill: { color: index % 2 ? "FF0000" : "0000FF" }, border: [none, none, line, none] } }]);
        const slide = presentation.addSlide();
        const heights = [0.2667, 0.31, 0.2667, 0.2833, 0.2667, 0.29];

        slide.addTable(rows(12), { x: 0.5, y: 0.5, w: 3, rowH: 0.2667, fontSize: 10, fontFace: "Arial" });
        slide.addTable(rows(heights.length), { x: 5, y: 0.5, w: 3, rowH: heights, fontSize: 10, fontFace: "Arial" });
        // The red and blue cell fills of the Chromium PDF, in page order, at their top-left corner in PRINT_ZOOM device px
        // (the unit Chromium writes rectangles in, after its page `cm`).
        const fills: Array<{ x: number; y: number }> = [];

        for (const content of pdfContentStreams(await presentation.toPdf())) {
            // A rectangle filled (`re` then `f`) while the fill colour (`rg`) is red or blue.
            let colored = false;

            for (const [, color, x, y] of content.matchAll(/(?:^|\n)(?:(?:.* )?([\d.]+ [\d.]+ [\d.]+) rg|([\d.]+) ([\d.]+) [\d.]+ [\d.]+ re\nf)(?=\n)/g)) {
                if (color !== undefined) {
                    colored = color === "1 0 0" || color === "0 0 1";
                } else if (colored) {
                    fills.push({ x: Number(x), y: Number(y) });
                }
            }
        }

        // Each fill's top, in PRINT_ZOOM device px from the page top, against the exact running sum of the row heights.
        const expected = (x: number, rowHeights: number[]) => {
            const tops: { x: number; y: number }[] = [];
            let above = 0;

            for (const h of rowHeights) {
                tops.push({ x, y: Math.round(inchesToPixels(inches(0.5 + above)) * PRINT_ZOOM) });
                above += h;
            }

            return tops;
        };

        expect(fills).toEqual([...expected(inchesToPixels(inches(0.5)) * PRINT_ZOOM, Array(12).fill(0.2667)), ...expected(inchesToPixels(inches(5)) * PRINT_ZOOM, heights)].map(({ x, y }) => ({ x, y: expect.closeTo(y, -0.5) as unknown as number })));
    }, 60_000);

    test("measures the inset and offset from the border width Chromium lays out, floored to a whole print device px", async () => {
        const presentation = new PuppeteerGen();

        presentation.addSlide().addTable([[{ text: "x", options: { border: { type: "solid", pt: 1, color: "000000" } } }]], { x: 1, y: 1, w: 4 });
        const page = await printedPage(presentation);

        // 1pt = 1.333px is 10.667 device px at PRINT_ZOOM 8; Chromium draws 10, so 1.25px and its half 0.625px.
        expect(page.querySelector(".table-cell-text")?.getAttribute("style")).toEndWith("; margin: -0.625px -0.625px -0.625px -0.625px; width: calc(100% + 1.25px);");
        expect(page.querySelector<HTMLElement>("table.slide-table")?.style.top).toBe("-0.625px");
    });

    test("lays the document out at the print zoom, which page.pdf() scales back", () => {
        const meta = `<meta name="pdflapas-profile" content="2">`;
        const html = `<!DOCTYPE html><html lang="en"><head>${meta}</head><body></body></html>`;

        expect(printHtml(html)).toBe(`<!DOCTYPE html><html style="zoom: ${PRINT_ZOOM};" lang="en"><head>${meta}</head><body></body></html>`);
        expect(printHtml(`<!DOCTYPE html><html style="color: red">${meta}<body></body></html>`)).toBe(`<!DOCTYPE html><html style="color: red; zoom: ${PRINT_ZOOM};">${meta}<body></body></html>`);
        expect(() => printHtml("<p>fragment")).toThrow("Cannot print: <html> must be written out in the document");
    });

    // Under a zoomed <html> Chromium multiplied the @page margins by PRINT_ZOOM: 0.5in became 4in a side, which left no
    // room on the 4in page, so it dropped the rule and printed on the fallback page with no margins.
    test("zooms the <body> of a document outside the profile, so its @page box keeps its size", () => {
        const html = `<!DOCTYPE html><html><head><style>@page { size: 4in 3in; margin: 0.5in }</style></head><body class="x"><p>Lorem</p></body></html>`;

        expect(printHtml(html)).toBe(html.replace(`<body class="x">`, `<body style="zoom: ${PRINT_ZOOM};" class="x">`));
        // No <body> written out: the zoom stays on <html>.
        expect(printHtml(`<html><p>Lorem</p></html>`)).toBe(`<html style="zoom: ${PRINT_ZOOM};"><p>Lorem</p></html>`);
    });

    // Chromium resolves viewport units against the zoomed viewport: under the zoom 50vh came out PRINT_ZOOM times too tall (#913).
    test("leaves a document outside the profile that names a viewport unit unzoomed, and printZoom says so", () => {
        for (const unit of ["vh", "vw", "VMIN", "vmax", "dvh", "svw", "lvb", "vi"]) {
            const html = `<!DOCTYPE html><html><head><style>div { height: 5${unit} }</style></head><body><div>Lorem</div></body></html>`;

            expect({ unit, printed: printHtml(html), zoom: printZoom(html) }).toEqual({ unit, printed: html, zoom: 1 });
        }

        // A profile document keeps its zoom; an identifier or unit merely ending in v... does not count.
        expect(printZoom(`<meta name="pdflapas-profile" content="2"><style>div { height: 5vh }</style>`)).toBe(PRINT_ZOOM);
        expect(printZoom(`<html><body style="width: 5vwx; height: 2em"></body></html>`)).toBe(PRINT_ZOOM);
    });

    // A data: font's base64 spelled "8dvb/", so Chromium printed a document with an inline font unzoomed, its lines on
    // whole px, a fraction of a px off the renderers that read the same font from its URL (#958).
    test("does not count a lookalike inside a data: URL's base64 payload as a viewport unit", () => {
        const font = `@font-face { font-family: F; src: url(data:font/ttf;BASE64,PD29sE8dvb/lvb2) }`;

        expect(printZoom(`<html><head><style>${font}</style></head><body>Lorem</body></html>`)).toBe(PRINT_ZOOM);
        // A unit after the payload still counts.
        expect(printZoom(`<html><head><style>${font} div { height: 5vh }</style></head><body>Lorem</body></html>`)).toBe(1);
    });

    test("stops parsing at the element depth limit, so deep nesting is refused in milliseconds", () => {
        // html and body take two levels, so 254 nested divs reach MAX_ELEMENT_DEPTH (256).
        const nested = (depth: number) => `<!DOCTYPE html><html><body>${"<div>".repeat(depth)}x${"</div>".repeat(depth)}</body></html>`;
        const refusal = "Cannot print: the HTML's elements nest deeper than 256 levels (toHtml() nests about a dozen); flatten the markup";

        expect(printHtml(nested(MAX_ELEMENT_DEPTH - 2))).toContain("x</div>");
        expect(() => printHtml(nested(MAX_ELEMENT_DEPTH - 1))).toThrow(refusal);
        const start = performance.now();

        // Before the limit, 100k nested divs took 28 s and then overflowed the stack. A <template>'s content has no
        // parent, so nested templates are counted through the template that holds each one.
        expect(() => printHtml(`<!DOCTYPE html><html><body>${"<div>".repeat(100_000)}</body></html>`)).toThrow(refusal);
        expect(() => printHtml(`<!DOCTYPE html><html><body>${"<template><div>".repeat(100_000)}</body></html>`)).toThrow(refusal);
        expect(performance.now() - start).toBeLessThan(500);
    });

    test("appends Chromium's fallback list to each run's and bullet's face", async () => {
        const presentation = new PuppeteerGen();

        presentation.addSlide().addText(
            [
                { text: "a", options: { fontFace: "Calibri Light" } },
                { text: "b", options: { fontFace: 'Odd "Face"' } },
                { text: "c", options: { fontFace: "Cambria" } },
            ],
            { x: 1, y: 1, w: 4, h: 1, bullet: true },
        );
        const page = await printedPage(presentation);
        const family = (selector: string) =>
            page
                .querySelector(selector)
                ?.getAttribute("style")
                ?.match(/font-family: ([^;]+);/)?.[1];

        // Carlito and Caladea come right after the face, before its fallback faces: metric-compatible with Calibri and Cambria, as the WASM renderer maps them.
        expect(family(".text-bullet")).toBe('"Calibri Light", "Carlito", "DejaVu Sans", "Noto Sans CJK SC", "Noto Sans", Arial, "Liberation Sans", sans-serif');
        expect(family(".text-run:nth-of-type(3)")).toBe('"Odd \\"Face\\"", "DejaVu Sans", "Noto Sans CJK SC", Arial, "Liberation Sans", sans-serif');
        expect(family(".text-run:nth-of-type(4)")).toBe('"Cambria", "Caladea", "DejaVu Serif", "DejaVu Sans", "Noto Serif CJK SC", Arial, "Liberation Sans", sans-serif');
    });

    test("appends Chromium's fallback list after the run's fallback faces, which keep their order", () => {
        const html = `<html><body><span class="text-run" style="font-family: &quot;Calibri&quot;, &quot;Arial&quot;, &quot;Cambria Math&quot;; font-size: 16px;">x</span></body></html>`;

        expect(printHtml(html)).toContain("font-family: &quot;Calibri&quot;, &quot;Carlito&quot;, &quot;Arial&quot;, &quot;Cambria Math&quot;, &quot;Noto Sans&quot;, Arial, &quot;Liberation Sans&quot;, sans-serif;");
    });

    test("prints U+2011 as U+002D and a hidden word joiner in a run with data-non-breaking-hyphen, word spans included", () => {
        const run = (attrs: string, text: string) => `<html><body><span class="text-run"${attrs} style="font-family: &quot;Arial&quot;;">${text}</span></body></html>`;
        const joiner = '<span style="visibility: hidden;">\u2060</span>';
        const hyphenJoiner = '<span style="visibility: hidden;" data-hyphen-joiner="">\u2060</span>';

        expect(printHtml(run(' data-non-breaking-hyphen="hyphen-minus"', 'a‑b&#8209;c <span style="letter-spacing: 1px;">d&#x2011;e</span>'))).toContain(
            `>a-${hyphenJoiner}b-${hyphenJoiner}c <span style="letter-spacing: 1px;">d-${hyphenJoiner}e</span></span>`,
        );
        expect(printHtml(run("", "a‑b"))).toContain(">a‑b</span>");
        // "hyphen": U+2010, the LibreOffice target's.
        expect(printHtml(run(' data-non-breaking-hyphen="hyphen"', "a‑b"))).toContain(`>a‐${hyphenJoiner}b</span>`);
        // A word joiner in the run text (RENDERING_TARGETS.joinsOpeningBracket), literal or a reference, is hidden too.
        expect(printHtml(run("", 'a)\u2060(b <span style="letter-spacing: 1px;">c)&#8288;(d</span>'))).toContain(`>a)${joiner}(b <span style="letter-spacing: 1px;">c)${joiner}(d</span></span>`);
    });

    test.skipIf(!onPath("pdftotext"))("writes no empty paragraph's U+200B and no word joiner into the PDF's text", async () => {
        const presentation = new PuppeteerGenPowerPoint(undefined, { renderer: "puppeteer" });
        const slide = presentation.addSlide();

        // Verdana has no U+200B: the fallback face drew it with an advance, and pdftotext joined it to the line beside it.
        slide.addText("Lorem ipsum\n\ndolor sit", { x: 1, y: 1, w: 4, h: 1, fontFace: "Verdana", fontSize: 12 });
        slide.addText("", { x: 1, y: 1, w: 4, h: 0.4, fontFace: "Verdana", fontSize: 12, valign: "top" });
        // The PowerPoint target joins ")(" with U+2060 (RENDERING_TARGETS.joinsOpeningBracket), and a non-breaking hyphen.
        slide.addText("Amet)(elit sed\u2011do", { x: 1, y: 3, w: 4, h: 1, fontFace: "Arial", fontSize: 12 });
        const directory = await mkdtemp(join(tmpdir(), "empty-run-"));

        try {
            const file = join(directory, "deck.pdf");

            await writeFile(file, await presentation.toPdf());
            const text = spawnSync("pdftotext", ["-enc", "UTF-8", file, "-"]).stdout.toString();

            expect(text).toContain("Lorem ipsum");
            expect(text).toContain("Amet)(elit sed-do");
            expect(text).not.toMatch(/[\u200b\u2060]/u);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });

    test("draws a run's strike on a span of its own, in the text colour, and keeps the underline's colour and style on the run (#470)", async () => {
        const presentation = new PuppeteerGenPowerPoint();
        const slide = presentation.addSlide();
        const underline = { style: "dotted", color: "FF0000" } as const;

        // A face without installed metrics: its bands are the font's, which only Chromium's own decorations draw.
        slide.addText(
            [
                { text: "Single‑one", options: { strike: "sngStrike", underline } },
                { text: "Double", options: { strike: "dblStrike", underline } },
                { text: "Plain", options: { strike: "sngStrike" } },
            ],
            { x: 1, y: 1, w: 6, h: 1, fontFace: "Placeholder Sans", color: "0000FF" },
        );
        const [single, double, plain] = (await printedPage(presentation)).querySelectorAll<HTMLElement>(".text-run");

        for (const run of [single, double]) {
            const strike = run?.firstElementChild as HTMLElement | null;

            expect([run?.style.textDecorationLine, run?.style.textDecorationStyle, run?.style.textDecorationColor]).toEqual(["underline", "dotted", "#FF0000"]);
            expect([strike?.style.textDecorationLine, strike?.style.textDecorationColor, strike?.style.textDecorationThickness]).toEqual(["line-through", "", "from-font"]);
        }

        expect((single?.firstElementChild as HTMLElement | null)?.style.textDecorationStyle).toBe("solid");
        expect((double?.firstElementChild as HTMLElement | null)?.style.textDecorationStyle).toBe("double");
        // The hyphen rewrite still reaches the text inside the strike span.
        expect(single?.textContent).toBe("Single-⁠one");
        expect([plain?.style.textDecorationLine, plain?.children.length]).toEqual(["line-through", 0]);
    });

    test("leaves a run whose decorations state their bands in em to prepareForPrint, and Chromium draws none of them", async () => {
        const presentation = new PuppeteerGen();

        presentation.addSlide().addText([{ text: "Both", options: { strike: "dblStrike", underline: { style: "dbl" } } }, { text: "Plain" }], { x: 1, y: 1, w: 6, h: 1, fontFace: "Arial" });
        const [both, plain] = (await printedPage(presentation)).querySelectorAll<HTMLElement>(".text-run");

        expect([both?.style.textDecorationLine, both?.dataset.printDecoration, both?.children.length]).toEqual(["none", "underline line-through", 0]);
        expect([plain?.style.textDecorationLine, plain?.dataset.printDecoration]).toEqual(["", undefined]);
    });

    test("draws an underline and a strike at the bands the run states, from its baseline (#396, #489)", async () => {
        const presentation = new PuppeteerGen();

        presentation.addSlide().addText([{ text: "Underline", options: { strike: "sngStrike", underline: { style: "sng" } } }], { x: 1, y: 1.07, w: 6, h: 1, fontFace: "Arial", fontSize: 24 });
        const document = await presentation.toHtml();
        const [, thickness = "", offset = ""] = document.html.match(/text-decoration-thickness: ([\d.]+)em; text-underline-offset: ([\d.]+)em;/) ?? [];
        const [, strikeOffset = "", strikeThickness = ""] = document.html.match(/data-strike-band="(-[\d.]+)em ([\d.]+)em"/) ?? [];
        const content = pdfContentStreams(await new PuppeteerPdfRenderer().render(document)).join("\n");
        // The SVG's `scale 0 0 scale x y cm` and its two fills (underline, strike) in CSS px; the text's baseline is its
        // `Tm`'s y, at 1 / PRINT_ZOOM of the SVG's scale.
        const [, scale = "", y = "", underlineTop = "", underlineHeight = "", strikeTop = "", strikeHeight = ""] =
            content.match(/\n([\d.]+) 0 0 \1 [\d.]+ ([\d.]+) cm\n(?:(?!Q\n).*\n)*?[\d.]+ ([\d.]+) [\d.]+ ([\d.]+) re\nf\n[\d.]+ ([\d.]+) [\d.]+ ([\d.]+) re\nf\n/) ?? [];
        const [, text = ""] = content.match(/\n1 0 0 -1 [\d.]+ ([\d.]+) Tm\n/) ?? [];
        const baseline = ((Number(text) * Number(scale)) / PRINT_ZOOM - Number(y)) / Number(scale);
        const size = inchesToPixels(pointsToInches(pt(24)));

        // Chromium paints the baseline at a whole print device px, 1 / PRINT_ZOOM CSS px: half of it, and float noise.
        expect(Math.abs(Number(underlineTop) - baseline - Number(offset) * size)).toBeLessThanOrEqual(0.5 / PRINT_ZOOM + 0.01);
        expect(Math.abs(Number(strikeTop) - baseline - Number(strikeOffset) * size)).toBeLessThanOrEqual(0.5 / PRINT_ZOOM + 0.01);
        expect([underlineHeight, strikeHeight].map(value => Number(value).toFixed(3))).toEqual([thickness, strikeThickness].map(value => (Number(value) * size).toFixed(3)));
    }, 60_000);

    test("ends the PowerPoint target's strike before the spaces hanging at a wrap, as PowerPoint draws it (#948)", async () => {
        const presentation = new PuppeteerGenPowerPoint();

        // "Lorem  " and "ipsum " wrap; "dolor" ends the paragraph.
        presentation.addSlide().addText([{ text: "Lorem  ipsum dolor", options: { strike: "sngStrike" } }], { x: 1, y: 1, w: 0.9, h: 1.5, fontFace: "Arial", fontSize: 18, margin: 0, valign: "top" });
        const document = await presentation.toHtml();

        expect(document.html.match(/ data-strike-trim=""/g)).toHaveLength(1);
        // Each strike's width (a filled path, `x y m` then `x' y l` along it), with the attribute and without it.
        const widths = async (html: string) => {
            const content = pdfContentStreams(await new PuppeteerPdfRenderer().render({ ...document, html })).join("\n");
            const found: number[] = [];

            for (const match of content.matchAll(/\n([\d.-]+) ([\d.-]+) m\n([\d.-]+) \2 l\n/g)) {
                found.push(Number(match[3]) - Number(match[1]));
            }

            return found;
        };
        const [trimmed, full] = [await widths(document.html), await widths(document.html.replace(' data-strike-trim=""', ""))];
        const cut: number[] = [];

        for (const [index, width] of full.entries()) {
            cut.push(width - (trimmed[index] ?? 0));
        }

        // Two spaces off the first line's strike, one off the second's, none off the last.
        expect(trimmed).toHaveLength(3);
        expect(cut[0]).toBeGreaterThan(1);
        expect(cut[0]).toBeCloseTo(2 * (cut[1] ?? 0), 1);
        expect(cut[2]).toBe(0);
    }, 60_000);

    test("draws the PowerPoint target's highlight as the band the run states, under the glyphs and in place of the run's background (#819)", async () => {
        const presentation = new PuppeteerGenPowerPoint();

        // y: where the band and Chromium's baseline, each on its own 1 / PRINT_ZOOM step, fall within half a step both
        // with and without the PowerPoint target's text stretch; at some y (1.07 in with it, 1.08 without) they are 0.086 px apart.
        presentation.addSlide().addText([{ text: "Lorem", options: { highlight: "FFFF00" } }], { x: 1, y: 1.06, w: 6, h: 1, fontFace: "Arial", fontSize: 24 });
        const document = await presentation.toHtml();
        const [, offset = "", thickness = ""] = document.html.match(/data-highlight-band="(-[\d.]+)em ([\d.]+)em"/) ?? [];
        const content = pdfContentStreams(await new PuppeteerPdfRenderer().render(document)).join("\n");
        // The under SVG's `scale 0 0 scale x y cm` and its yellow fill in CSS px, then the text, whose baseline is its
        // `Tm`'s y at 1 / PRINT_ZOOM of the SVG's scale.
        const [, scale = "", y = "", top = "", height = ""] = content.match(/\n([\d.]+) 0 0 \1 [\d.]+ ([\d.]+) cm\n1 1 0 RG 1 1 0 rg\n(?:(?!Q\n).*\n)*?[\d.]+ ([\d.]+) [\d.]+ ([\d.]+) re\nf\n(?:.*\n)*?BT\n/) ?? [];
        const [, text = ""] = content.match(/\n1 0 0 -1 [\d.]+ ([\d.]+) Tm\n/) ?? [];
        const baseline = ((Number(text) * Number(scale)) / PRINT_ZOOM - Number(y)) / Number(scale);
        const size = inchesToPixels(pointsToInches(pt(24)));

        expect([offset, thickness]).toEqual(["-0.957", "1.222"]);
        // Chromium paints the baseline at a whole print device px, 1 / PRINT_ZOOM CSS px: half of it, and float noise.
        expect(Math.abs(Number(top) - baseline - Number(offset) * size)).toBeLessThanOrEqual(0.5 / PRINT_ZOOM + 0.01);
        expect(Number(height)).toBeCloseTo(Number(thickness) * size, 2);
        // One yellow fill: the run's line-box background is not painted as well.
        expect(content.match(/1 1 0 rg/g)).toHaveLength(1);
    }, 60_000);

    test("draws a vertical box's underline and strike across its line, on the glyphs' under side of the baseline (#570, #654)", async () => {
        for (const vert of ["vert", "vert270"] as const) {
            const presentation = new PuppeteerGen();

            presentation.addSlide().addText([{ text: "Underline", options: { strike: "sngStrike", underline: { style: "sng" } } }], { x: 1, y: 1, w: 1, h: 4, fontFace: "Arial", fontSize: 24, vert });
            const document = await presentation.toHtml();
            const [, thickness = "", offset = ""] = document.html.match(/text-decoration-thickness: ([\d.]+)em; text-underline-offset: ([\d.]+)em;/) ?? [];
            const [, strikeOffset = "", strikeThickness = ""] = document.html.match(/data-strike-band="(-[\d.]+)em ([\d.]+)em"/) ?? [];
            const content = pdfContentStreams(await new PuppeteerPdfRenderer().render(document)).join("\n");
            // The SVG's group turned a quarter (`0 -c c 0 x y cm`: clockwise for `vert`, c < 0, so a fill's y grows leftwards;
            // counter-clockwise for `vert270`, rightwards), so a fill's y is across the line towards the glyphs' under
            // side; the text's `cm` is turned the same way, its baseline the `Tm`'s y.
            const [, scale = "", x = "", underlineTop = "", underlineHeight = "", strikeTop = "", strikeHeight = ""] =
                content.match(/\n0 -?[\d.]+ (-?[\d.]+) 0 (-?[\d.]+) [\d.]+ cm\n(?:(?!Q\n).*\n)*?-?[\d.]+ (-?[\d.]+) [\d.]+ ([\d.]+) re\nf\n-?[\d.]+ (-?[\d.]+) [\d.]+ ([\d.]+) re\nf\n/) ?? [];
            const [, textScale = "", textX = "", text = ""] = content.match(/\n0 -?[\d.]+ (-?[\d.]+) 0 (-?[\d.]+) -?[\d.]+ cm\n(?:(?!Q\n).*\n)*?1 0 0 -1 [\d.]+ ([\d.]+) Tm\n/) ?? [];
            const baseline = (Number(textX) + Number(textScale) * Number(text) - Number(x)) / Number(scale);
            const size = inchesToPixels(pointsToInches(pt(24)));

            expect(Math.sign(Number(scale))).toBe(vert === "vert" ? -1 : 1);
            expect(Math.abs(Number(underlineTop) - baseline - Number(offset) * size)).toBeLessThanOrEqual(0.5 / PRINT_ZOOM + 0.01);
            expect(Math.abs(Number(strikeTop) - baseline - Number(strikeOffset) * size)).toBeLessThanOrEqual(0.5 / PRINT_ZOOM + 0.01);
            expect([underlineHeight, strikeHeight].map(value => Number(value).toFixed(3))).toEqual([thickness, strikeThickness].map(value => (Number(value) * size).toFixed(3)));
        }
    }, 60_000);

    test("draws the underlines of a stacked column from the column's baseline in its largest run's band (#758, #761)", async () => {
        const presentation = new PuppeteerGenPowerPoint();

        // "Lo" at 12pt, then "rem" at 28pt in the same column and "ipsum" in the next.
        presentation.addSlide().addText(
            [
                { text: "Lo", options: { fontSize: 12, underline: { style: "sng" } } },
                { text: "rem ipsum", options: { fontSize: 28, underline: { style: "sng" } } },
            ],
            { x: 1, y: 0.3, w: 2, h: 4, fontFace: "Arial", vert: "wordArtVert", valign: "top" },
        );
        const document = await presentation.toHtml();
        const runs: { size: number; thickness: number; offset: number }[] = [];

        for (const [, size, thickness, offset] of document.html.matchAll(/font-size: ([\d.]+)px;[^"]*?text-decoration-thickness: ([\d.]+)em; text-underline-offset: ([\d.]+)em;/g)) {
            runs.push({ size: Number(size), thickness: Number(thickness), offset: Number(offset) });
        }

        const content = pdfContentStreams(await new PuppeteerPdfRenderer().render(document)).join("\n");
        // The bands in the SVG's group turned a quarter clockwise, in CSS px: a fill's y is across the column, toward the
        // glyphs' under side; a band is a rectangle or a four-corner path.
        const bands: { top: number; height: number }[] = [];

        for (const [, top, height] of content.matchAll(/\n-?[\d.]+ (-?[\d.]+) [\d.]+ ([\d.]+) re\nf\n/g)) {
            bands.push({ top: Number(top), height: Number(height) });
        }

        for (const [, first, second, third] of content.matchAll(/\n-?[\d.]+ (-?[\d.]+) m\n-?[\d.]+ (-?[\d.]+) l\n-?[\d.]+ (-?[\d.]+) l\n/g)) {
            const ys = [Number(first), Number(second), Number(third)];

            bands.push({ top: Math.min(...ys), height: Math.max(...ys) - Math.min(...ys) });
        }

        const [small, large] = runs;

        expect(runs).toHaveLength(2);

        // One band each for "Lo", "rem" and "ipsum", all in the 28pt run's band, as PowerPoint draws a column's underline
        // in the band of the run with its widest character, here the 28pt "m" (#761, #769): "Lo" and "rem" at one place
        // across their column.
        const thick = (run: { size: number; thickness: number }) => bands.filter(({ height }) => Math.abs(height - run.thickness * run.size) < 0.01);
        const largeBands = large ? thick(large) : [];

        expect(small ? thick(small) : []).toHaveLength(0);
        expect(largeBands).toHaveLength(3);
        expect(largeBands.filter(({ top }) => Math.abs(top - (largeBands[0]?.top ?? Infinity)) < 0.1)).toHaveLength(2);
    }, 60_000);

    // #769: measured against PowerPoint's PDF export of synthetic decks, "Lore" at 28pt then "m" at 20pt in one stacked
    // column draw one underline 1.44pt thick, the 20pt run's, whose "m" is the column's widest character, its band the
    // face's underline position left of that character's advance.
    test("draws the underlines of a stacked column from its widest character's advance in that run's band (#769)", async () => {
        const presentation = new PuppeteerGenPowerPoint();

        presentation.addSlide().addText(
            [
                { text: "Lore", options: { fontSize: 28, underline: { style: "sng" } } },
                { text: "m", options: { fontSize: 20, underline: { style: "sng" } } },
            ],
            { x: 1, y: 0.3, w: 2, h: 4, fontFace: "Arial", vert: "wordArtVert", valign: "top" },
        );
        const document = await presentation.toHtml();
        const runs: { size: number; thickness: number }[] = [];

        for (const [, size, thickness] of document.html.matchAll(/font-size: ([\d.]+)px;[^"]*?text-decoration-thickness: ([\d.]+)em;/g)) {
            runs.push({ size: Number(size), thickness: Number(thickness) });
        }

        const content = pdfContentStreams(await new PuppeteerPdfRenderer().render(document)).join("\n");
        const heights: number[] = [];

        for (const [, height] of content.matchAll(/\n-?[\d.]+ -?[\d.]+ [\d.]+ ([\d.]+) re\nf\n/g)) {
            heights.push(Number(height));
        }

        const [large, small] = runs;

        expect(runs).toHaveLength(2);
        // One band down the column: the two runs' segments join, as they share one look.
        expect(heights.filter(height => small && Math.abs(height - small.thickness * small.size) < 0.01)).toHaveLength(1);
        expect(heights.filter(height => large && Math.abs(height - large.thickness * large.size) < 0.01)).toHaveLength(0);
    }, 60_000);

    test("runs a line-band underline's dash pattern on across runs of one look, and starts it again at a colour change (#397)", async () => {
        // A face no runner has, its post band (Arial's) given through fontMetrics, so the HTML states the band in em and
        // the print step draws the dashes whatever fonts are installed (#391).
        const presentation = new PuppeteerGenPowerPoint(undefined, { fontMetrics: { Lorem: { unitsPerEm: 2048, winAscent: 1854, winDescent: 434, underline: { position: -217, thickness: 150 } } } });

        presentation.addSlide().addText(
            [
                { text: "Large ", options: { fontSize: 24, underline: { style: "dash" } } },
                { text: "small ", options: { fontSize: 12, underline: { style: "dash" } } },
                { text: "other", options: { fontSize: 12, underline: { style: "dash", color: "C00000" } } },
            ],
            { x: 1, y: 1, w: 6, h: 1, fontFace: "Lorem", margin: 0, valign: "top" },
        );
        const content = pdfContentStreams(await new PuppeteerPdfRenderer().render(await presentation.toHtml())).join("\n");
        // Each dash is a subpath from its top-left corner; the text is glyphs, so these are the dashes only.
        const lefts = [...content.matchAll(/\n([\d.]+) [\d.]+ m\n/g)].map(match => Number(match[1]));
        const period = (lefts[1] ?? 0) - (lefts[0] ?? 0);
        const restarts = [];

        for (const [index, left] of lefts.entries()) {
            const previous = lefts[index - 1];

            if (previous !== undefined && Math.abs(left - previous - period) > 0.01) {
                restarts.push(index);
            }
        }

        expect(lefts.length).toBeGreaterThan(10);
        expect(restarts.length).toBe(1);
    }, 60_000);

    test("rounds a line-band underline's averaged thickness to the grid the HTML states (#794)", async () => {
        // As above, Arial's post band through fontMetrics; a 10pt then a 30pt run on one line.
        const presentation = new PuppeteerGenPowerPoint(undefined, { fontMetrics: { Lorem: { unitsPerEm: 2048, winAscent: 1854, winDescent: 434, underline: { position: -217, thickness: 150 } } } });

        presentation.addSlide().addText(
            [
                { text: "Lorem ipsum ", options: { fontSize: 10, underline: { style: "sng" } } },
                { text: "dolor sit", options: { fontSize: 30, underline: { style: "sng" } } },
            ],
            { x: 1, y: 1, w: 6, h: 1, fontFace: "Lorem", margin: 0, valign: "top" },
        );
        const html = await presentation.toHtml();
        const content = pdfContentStreams(await new PuppeteerPdfRenderer().render(html)).join("\n");
        // The underline is a rect in the box's CSS px; the others are the page's and the background's.
        const heights: number[] = [];

        for (const [, height] of content.matchAll(/\n[\d.]+ [\d.]+ [\d.]+ ([\d.]+) re\n/g)) {
            if (Number(height) < 10) {
                heights.push(Number(height));
            }
        }

        const grid = 96 / 600;

        expect(html.html).toContain(`data-underline-line-band="${grid}px"`);
        // One band for the line, its runs joined, on the grid: 14 steps (1.68pt), as PowerPoint draws it, not the runs'
        // 1.634pt average.
        expect(heights.map(height => Number((height / grid).toFixed(3)))).toEqual([14]);
    }, 60_000);

    test("rounds a line-band double underline's pieces to the grid at the line's thickness, down on an East Asian line (#794)", async () => {
        const presentation = new PuppeteerGenPowerPoint(undefined, { fontMetrics: { Lorem: { unitsPerEm: 2048, winAscent: 1854, winDescent: 434, underline: { position: -217, thickness: 150 } } } });

        // A 12 then a 24pt run, double underlined: the line's band 1.32pt (11 steps), as PowerPoint draws it.
        presentation.addSlide().addText(
            [
                { text: "Lorem ipsum ", options: { fontSize: 12, underline: { style: "dbl" } } },
                { text: "dolor sit", options: { fontSize: 24, underline: { style: "dbl" } } },
            ],
            { x: 1, y: 1, w: 6, h: 1, fontFace: "Lorem", margin: 0, valign: "top" },
        );
        // 14pt East Asian text: T 1.08pt (9 steps), its pieces T/2 rounded down.
        presentation.addSlide().addText([{ text: "中文", options: { fontSize: 14, underline: { style: "dbl" } } }], { x: 1, y: 1, w: 6, h: 1, fontFace: "Lorem", margin: 0, valign: "top" });
        const html = await presentation.toHtml();
        const grid = 96 / 600;
        const streams = pdfContentStreams(await new PuppeteerPdfRenderer().render(html));
        // Each piece is a subpath of the box's CSS px: m, then l along, then l down its height.
        const heights: number[][] = [];

        for (const content of streams) {
            const found: number[] = [];

            for (const [, top = "", bottom = ""] of content.matchAll(/\n[\d.]+ ([\d.]+) m\n[\d.]+ [\d.]+ l\n[\d.]+ ([\d.]+) l\n/g)) {
                found.push(Number(((Number(bottom) - Number(top)) / grid).toFixed(3)));
            }

            if (found.length) {
                heights.push(found);
            }
        }

        expect(html.html).toContain("data-underline-east-asian-start");
        // 0.72 + 1.20 + 0.72pt, PowerPoint's, where each run's own band gave 0.75 and 0.70; 0.48 + 0.60 + 0.48 down.
        expect(heights).toEqual([
            [6, 6],
            [4, 4],
        ]);
    }, 60_000);

    // #797: PowerPoint underlines each line of an eaVert paragraph on the lowest win baseline of that line's underlined
    // runs, so a wrapped line of Latin alone sits on the Latin face's, not on the East Asian face's of the first line.
    test("underlines each eaVert line on the lowest baseline of its own underlined runs (#797)", async () => {
        // Each face's metrics stated, the machine's fonts not read, so the HTML is the same wherever it runs: the East
        // Asian run's win baseline lies left of the Latin runs' (synthetic 1950/550 of 2048 against 220/36 of 256).
        const fontMetrics = {
            Calibri: { unitsPerEm: 2048, winAscent: 1950, winDescent: 550, underline: { position: -113, thickness: 134 } },
            "MS Gothic": { unitsPerEm: 256, winAscent: 220, winDescent: 36, underline: { position: -24, thickness: 13 } },
        };
        const presentation = new PuppeteerGenPowerPoint(undefined, { fontMetrics, resolveFontMetrics: null, resolveGlyphAdvances: null });
        const box = { x: 1, y: 0.3, w: 5, h: 3, fontFace: "Calibri", fontSize: 40, vert: "eaVert", valign: "top", margin: 0 } as const;
        const latin = " Lorem ipsum dolor sit amet consectetur";

        // The same wrapped paragraph, its East Asian characters underlined on the first slide only.
        presentation.addSlide().addText(
            [
                { text: "中文", options: { fontFace: "MS Gothic", underline: { style: "sng" } } },
                { text: latin, options: { underline: { style: "sng" } } },
            ],
            { ...box },
        );
        presentation.addSlide().addText(
            [
                { text: "中文", options: { fontFace: "MS Gothic" } },
                { text: latin, options: { underline: { style: "sng" } } },
            ],
            { ...box },
        );
        const streams = pdfContentStreams(await new PuppeteerPdfRenderer().render(await presentation.toHtml()));
        // Each page's underlines that start their line, by where they start and end: the wrapped lines of Latin alone.
        const pages: string[][] = [];

        for (const content of streams) {
            const lines = [...content.matchAll(/\s0 (-?[\d.]+) m\s+(-?[\d.]+) \1 l\s/g)].map(([, across = "", end = ""]) => `${across} ${end}`);

            if (lines.length) {
                pages.push(lines);
            }
        }

        const [first, second] = pages;

        expect(second?.length).toBeGreaterThanOrEqual(2);

        for (const line of second ?? []) {
            expect(first).toContain(line);
        }
    }, 60_000);

    // As PowerPoint's PDF export of synthetic decks draws it, horizontal and eaVert, at 24 and 44pt (target/powerpoint.ts).
    test("takes a line's double underline shape from its first character, East Asian or not (#794)", async () => {
        // Arial's metrics and post band stated, and its advances Liberation Sans's (no Han, so East Asian text falls back
        // to another face's run), so the HTML does not depend on which fonts the machine has.
        const fontMetrics = { Arial: { unitsPerEm: 2048, winAscent: 1854, winDescent: 434, underline: { position: -217, thickness: 150 } } };
        const advances = installedAdvances("Liberation Sans");

        if (!advances) {
            throw new Error("Liberation Sans is not installed");
        }

        const presentation = new PuppeteerGenPowerPoint(undefined, {
            fontMetrics,
            resolveFontMetrics: null,
            resolveGlyphAdvances: face => (face === "Arial" ? { kind: "advances", advances } : { kind: "unknown" }),
        });
        const box = { x: 1, y: 1, w: 2.6, h: 3, fontFace: "Arial", fontSize: 24, margin: 0, valign: "top" } as const;

        // A Latin run then an East Asian one, the other way round, and one run whose wrapped lines start East Asian.
        presentation.addSlide().addText(
            [
                { text: "Lorem ", options: { underline: { style: "dbl" } } },
                { text: "中文", options: { underline: { style: "dbl" } } },
            ],
            { ...box },
        );
        presentation.addSlide().addText(
            [
                { text: "中文 ", options: { underline: { style: "dbl" } } },
                { text: "Lorem", options: { underline: { style: "dbl" } } },
            ],
            { ...box },
        );
        presentation.addSlide().addText([{ text: "Lorem ipsum 中文中文中文中文中文中文中文中文中文中文", options: { underline: { style: "dbl" } } }], { ...box });
        const streams = pdfContentStreams(await new PuppeteerPdfRenderer().render(await presentation.toHtml()));
        const heights: number[][] = [];

        for (const content of streams) {
            const found: number[] = [];

            for (const match of content.matchAll(/\n[\d.]+ ([\d.]+) m\n[\d.]+ [\d.]+ l\n[\d.]+ ([\d.]+) l\n/g)) {
                found.push(Number((Number(match[2]) - Number(match[1])).toFixed(2)));
            }

            if (found.length) {
                heights.push(found);
            }
        }

        // 24pt Arial's pieces in px: 0.96pt on a line starting with Latin, 0.84pt on one starting with East Asian text.
        const [latin, eastAsian] = [1.28, 1.12];

        expect(heights).toHaveLength(3);
        expect(heights[0]?.every(height => height === latin)).toBe(true);
        expect(heights[1]?.every(height => height === eastAsian)).toBe(true);
        expect(heights[2]?.filter(height => height === latin)).toHaveLength(2);
        expect(heights[2]?.filter(height => height === eastAsian).length).toBeGreaterThanOrEqual(2);
        expect(heights[2]?.every(height => height === latin || height === eastAsian)).toBe(true);
    }, 60_000);

    test("shears a horizontal italic run's East Asian characters by data-synthetic-italic about the baseline (#798)", async () => {
        // In the frame of the box's first `cm`: a sheared glyph is drawn under a `cm` of the scale and the shear, its
        // origin on the baseline at the `Tm`; upright glyphs under one plain scale.
        const content = async (italic: boolean) => {
            const presentation = new PuppeteerGenPowerPoint(undefined, { renderer: "puppeteer" });

            presentation.addSlide().addText([{ text: "中文", options: { italic, fontFace: "Arial", fontSize: 28 } }], { x: 1, y: 1, w: 4, h: 1 });

            return pdfContentStreams(await presentation.toPdf())[0] ?? "";
        };
        const sheared = [...(await content(true)).matchAll(/\n([\d.]+) 0 (-?[\d.]+) [\d.]+ ([\d.]+) [\d.]+ cm\n(?:(?!Q\n).*\n)*?1 0 0 -1 ([\d.]+) ([\d.]+) Tm\n/g)].map(match => {
            const [scale = 1, shear = 0, x = 0, textX = 0, textY = 0] = match.slice(1).map(Number);

            return { shear: shear / scale, x: x + shear * textY + scale * textX };
        });
        const upright = await content(false);
        const scale = Number(upright.match(/\n([\d.]+) 0 0 [\d.]+ 0 0 cm\n(?:(?!Q\n).*\n)*?1 0 0 -1 /)?.[1]);

        // PowerPoint's 1/3 (`1 0 0.3333 1`), not Chromium's 0.25, each glyph's origin where it is upright.
        expect(sheared.map(glyph => glyph.shear)).toEqual([expect.closeTo(-1 / 3, 5), expect.closeTo(-1 / 3, 5)]);
        expect(sheared.map(glyph => glyph.x)).toEqual([...upright.matchAll(/\n1 0 0 -1 ([\d.]+) [\d.]+ Tm\n/g)].map(match => expect.closeTo(scale * Number(match[1]), 0)));
    });

    test("names the object when a run's decoration geometry is malformed", async () => {
        const presentation = new PuppeteerGen();

        presentation.addSlide().addText([{ text: "Run", options: { strike: "sngStrike", underline: { style: "dbl" } } }], { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial", objectName: "Title" });
        const document = await presentation.toHtml();
        const renderer = new PuppeteerPdfRenderer();

        await expect(renderer.render({ ...document, html: document.html.replace(/data-underline="[^"]*"/, 'data-underline="line(0)"') })).rejects.toThrow("Cannot print 'Title': a .text-run has data-underline piece 'line(0)'");
        await expect(renderer.render({ ...document, html: document.html.replace(/data-strike-band="[^"]*"/, 'data-strike-band="1px 2px"') })).rejects.toThrow(
            `Cannot print 'Title': a .text-run has data-strike-band="1px 2px", which is not '<offset>em <thickness>em'`,
        );
    }, 60_000);

    test("names the object when a paragraph has no line box", async () => {
        const presentation = new PuppeteerGen();

        presentation.addSlide().addText("Text", { x: 1, y: 1, w: 4, h: 1, objectName: "Title" });
        const html = (await presentation.toHtml()).html.replace(/ data-line-baseline="[^"]*"/, "");

        expect(() => printHtml(html)).toThrow("Cannot print 'Title': its .text-paragraph has no numeric data-line-baseline");
    });

    // Chromium paints an inset box-shadow under the box's content, where the <img> would hide it.
    test("draws a picture's inner shadow on a box laid over the picture, inside its rounded frame", async () => {
        const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        const presentation = new PuppeteerGenPowerPoint();

        presentation
            .addSlide()
            .addImage({ data: PNG, x: 1, y: 1, w: 2, h: 2, rounding: true, shadow: { type: "inner", blur: 3, offset: 3, angle: 45 } })
            .addShape("ellipse", { x: 4, y: 1, w: 1, h: 1, shadow: { type: "outer", blur: 3, offset: 3, angle: 45 } });
        const html = (await presentation.toHtml()).html;
        const inset = html.match(/box-shadow: (inset [^;]+);/)?.[1];

        expect(inset).toStartWith("inset ");
        const image = new JSDOM(printHtml(html)).window.document.querySelector<HTMLElement>(".slide-image");

        expect(image?.style.boxShadow).toBe("none");
        const overlay = image?.lastElementChild;

        expect(overlay?.previousElementSibling?.querySelector("img")).toBeTruthy();
        expect(overlay?.getAttribute("style")).toBe(`position: absolute; inset: 0; border-radius: inherit; box-shadow: ${inset}; pointer-events: none;`);
        expect(image?.style.borderRadius).toBe("50%");
    });

    // LibreOffice, WASM and PDFKit cast a text box's shadow from everything it draws, under it (#626).
    test("casts a text box's shadow from its fill, or from its glyphs alone where it has no fill", async () => {
        const presentation = new PuppeteerGenPowerPoint();
        const slide = presentation.addSlide();
        const shadow = (): PptxGenJS.ShadowProps => ({ type: "outer", blur: 1, offset: 8, angle: 180, color: "000000", opacity: 1 });

        slide.addText("Solid", { x: 1, y: 1, w: 2, h: 1, fill: { color: "70AD47" }, shadow: shadow() });
        slide.addText("Half", { x: 4, y: 1, w: 2, h: 1, fill: { color: "70AD47", transparency: 50 }, shadow: shadow() });
        slide.addText("None", { x: 1, y: 3, w: 2, h: 1, shadow: shadow() });
        slide.addText([{ text: "Runs", options: { bold: true } }], { x: 4, y: 3, w: 2, h: 1, rotate: 30, shadow: shadow() });
        const printed = [...(await printedPage(presentation)).querySelectorAll<HTMLElement>(".slide-text")];
        const boxes = printed.map(box => ({
            box: box.style.boxShadow === "none" ? "none" : "cast",
            glyphs: [...box.querySelectorAll<HTMLElement>(".text-run")].map(run => run.dataset.textShadow),
        }));
        const half = printed[1]?.style;

        // The half-transparent fill casts its share at half strength, laid inside the box under the fill too (#639): a
        // layer behind the runs, clipped to the box, holds a box one width to the left whose shadow falls back inside
        // at the box's offset and blur, then the fill.
        const [, x = "", y = "", blur = ""] = half?.boxShadow.match(/^(\S+)px (\S+)px (\S+)px rgba\(0, 0, 0, 0\.5\)$/) ?? [];

        expect(Number(x)).toBeCloseTo(-pointsToPixels(pt(8)));
        expect(half?.backgroundColor).toBe("transparent");
        expect(half?.isolation).toBe("isolate");
        const layer = printed[1]?.querySelector<HTMLElement>(":scope > :last-child");
        const [share, fill] = layer?.querySelectorAll<HTMLElement>(":scope > div") ?? [];

        expect(layer?.previousElementSibling?.className).toBe("print-glyph-shadow");
        expect(layer?.previousElementSibling?.previousElementSibling?.className).toBe("text-content");
        expect(layer?.getAttribute("style")).toBe("position: absolute; inset: 0; z-index: -1; overflow: hidden; border-radius: inherit; pointer-events: none;");
        expect(share?.style.right).toBe("100%");
        expect(share?.style.boxShadow).toBe(`${inchesToPixels(inches(2)) + Number(x)}px ${y}px ${blur}px rgba(0, 0, 0, 0.5)`);
        expect(fill?.style.backgroundColor).toBe("rgba(112, 173, 71, 0.5)");

        // Under a fill the runs cast none: an opaque fill hides the glyphs' share, and the print step casts it under a
        // translucent one (#724). A run array casts the box's shadow as a string does.
        expect(boxes).toEqual([
            { box: "cast", glyphs: [undefined] },
            { box: "cast", glyphs: [undefined] },
            { box: "none", glyphs: ["shadow"] },
            { box: "none", glyphs: ["shadow"] },
        ]);
        const model = presentation.getModel().slides[0]?.objects ?? [];
        const glyphShadow = (index: number) => {
            const object = model[index];

            return object?.kind === "text" ? object.text.paragraphs[0]?.runs[0]?.shadow : undefined;
        };

        expect(glyphShadow(1)).toBeUndefined();
        // The rotated array box's glyph shadow is cast in slide space, as the box's own.
        const boxShadow = model[3]?.style.shadow;

        expect(boxShadow).toBeDefined();
        expect(glyphShadow(3) ?? "none").toEqual(boxShadow ?? "none");
    });

    // The glyphs' share of the box's shadow lies under the fill, tinted by it, and past it, plain (#724): a copy of the
    // text behind the fill, blurred and moved by the shadow's offset. Over the fill's share F it must add
    // s * blur(glyphs * (1 - a * box)), so a plain box's filter weighs the glyphs by the box and divides by 1 - F through
    // a table on the blurred box; a shape's fill and shadow are its svg's, so its filter weighs them by the svg's geometry.
    test("casts a translucent box's glyph shadow from a copy of its text behind the fill", async () => {
        const presentation = new PuppeteerGenPowerPoint();
        const slide = presentation.addSlide();
        const shadow = (): PptxGenJS.ShadowProps => ({ type: "outer", blur: 6, offset: 12, angle: 90, color: "1F3864", opacity: 0.5 });

        slide.addText("Half", { x: 4, y: 1, w: 2, h: 1, fill: { color: "70AD47", transparency: 50 }, shadow: shadow() });
        slide.addText("Shape", { x: 4, y: 3, w: 2, h: 1, shape: "ellipse", fill: { color: "70AD47", transparency: 50 }, shadow: shadow() });
        slide.addText("Solid", { x: 1, y: 3, w: 2, h: 1, shape: "ellipse", fill: { color: "70AD47" }, shadow: shadow() });
        const document = await printedPage(presentation);
        const boxes = [...document.querySelectorAll<HTMLElement>(".slide-text")];
        const offset = pointsToPixels(pt(12));
        // PowerPoint's Gaussian: sigma blurRad / 3 (outerShadowSigmaPerBlur), the plain box's box-shadow blur halved and
        // the shape's drop-shadow() as written.
        const deviation = pointsToPixels(pt(6)) / 3;

        expect(boxes[2]?.querySelector(".print-glyph-shadow")).toBeNull();
        for (const [index, box] of boxes.slice(0, 2).entries()) {
            const ghost = box.querySelector<HTMLElement>(":scope > .print-glyph-shadow");
            const filter = ghost?.querySelector("filter");
            const [, x = "", y = ""] = ghost?.style.transform.match(/^translate\((\S+)px, (\S+)px\)$/) ?? [];

            // Behind the shape's svg (z-index 0) or the plain box's fill layer, after it in the box.
            expect(ghost?.style.zIndex).toBe("-1");
            expect(index === 0 ? ghost?.nextElementSibling?.getAttribute("style") : ghost?.previousElementSibling?.className).toBe(
                index === 0 ? "position: absolute; inset: 0; z-index: -1; overflow: hidden; border-radius: inherit; pointer-events: none;" : "text-content",
            );
            expect(Number(x)).toBeCloseTo(0, 9);
            expect(Number(y)).toBeCloseTo(offset, 9);
            expect(ghost?.style.filter).toBe(`url(#print-glyph-shadow-${index})`);
            expect(filter?.id).toBe(`print-glyph-shadow-${index}`);
            const blurs = [...(filter?.querySelectorAll("feGaussianBlur") ?? [])];
            const floods = [...(filter?.querySelectorAll("feFlood") ?? [])];
            const ghostColor = floods.at(-1);
            const weighed = filter?.querySelector('feComposite[operator="arithmetic"]');

            expect(blurs.every(blur => Number(blur.getAttribute("stdDeviation")) === deviation)).toBe(true);
            expect(ghostColor?.getAttribute("flood-color")).toBe("rgb(31, 56, 100)");

            const table = filter?.querySelector("feFuncA")?.getAttribute("tableValues")?.split(" ").map(Number) ?? [];
            const fill = filter?.firstElementChild;

            if (index === 0) {
                // The plain box (2in by 1in): the glyphs under its fill weigh 1 - a, past it 1.
                expect(fill?.tagName.toLowerCase()).toBe("feflood");
                expect(fill?.getAttribute("flood-opacity")).toBe("0.5");
                expect(fill?.getAttribute("width")).toBe(String(inchesToPixels(inches(2))));
                expect(fill?.getAttribute("height")).toBe(String(inchesToPixels(inches(1))));
            } else {
                // The shape: its svg's own geometry, without the drop-shadow() it casts, over the filter region.
                const image = decodeURIComponent(fill?.getAttribute("href")?.replace("data:image/svg+xml,", "") ?? "");

                expect(fill?.tagName.toLowerCase()).toBe("feimage");
                expect(fill?.getAttribute("width")).toBe(String(3 * inchesToPixels(inches(2))));
                expect(image).toContain('<ellipse cx="96" cy="48" rx="96" ry="48" class="shape-geometry" fill="rgba(112, 173, 71, 0.5)"');
                expect(image).not.toContain("drop-shadow");
            }

            expect(filter?.querySelector('feComposite[operator="out"]')?.getAttribute("in")).toBe("SourceAlpha");
            // (1 - s * a) / (1 - s * v) from v = 0 past the fill to v = a inside it (step 32 of 64), times s / (1 - s * a).
            expect(table[0]).toBeCloseTo(1 - 0.5 * 0.5, 6);
            expect(table[32]).toBeCloseTo(1, 6);
            expect(Number(weighed?.getAttribute("k1"))).toBeCloseTo(0.5 / (1 - 0.5 * 0.5), 9);
            expect((table[32] ?? 0) * Number(weighed?.getAttribute("k1")) * (1 - 0.5)).toBeCloseTo((0.5 * 0.5) / (1 - 0.5 * 0.5), 6);

            // Empty until the print stage copies the settled text in.
            expect(ghost?.querySelector(".text-content")).toBeNull();
        }
    });

    // In Chromium the copy is filled after layout and prints as an image: every run's text is in the PDF once.
    test.skipIf(!onPath("pdftotext"))(
        "prints a translucent box's glyph shadow without writing its text twice",
        async () => {
            const presentation = new PuppeteerGenPowerPoint(undefined, { renderer: "puppeteer" });

            presentation.addSlide().addText("Lorem ipsum", { x: 1, y: 1, w: 4, h: 1, fontFace: "Arial", fill: { color: "4472C4", transparency: 30 }, shadow: { type: "outer", blur: 4, offset: 14, angle: 90, color: "000000", opacity: 1 } });
            const directory = await mkdtemp(join(tmpdir(), "glyph-shadow-"));

            try {
                const file = join(directory, "deck.pdf");

                await writeFile(file, await presentation.toPdf());
                const text = spawnSync("pdftotext", ["-enc", "UTF-8", file, "-"]).stdout.toString();

                expect(text.match(/Lorem ipsum/g)?.length).toBe(1);
            } finally {
                await rm(directory, { recursive: true, force: true });
            }
        },
        60_000,
    );

    // addText rejects an inner shadow (tests/shape.test.ts): hand-written HTML can still write one on a text box or run,
    // where Chromium would draw it differently from the WASM renderer, or outside the glyphs.
    test("fails on an inner shadow on a text box or a run", async () => {
        const presentation = new PuppeteerGen();

        presentation.addSlide().addText("Inset", { x: 1, y: 1, w: 2, h: 1, objectName: "Box", shadow: { type: "outer", blur: 3, offset: 3, angle: 45 } });
        const html = (await presentation.toHtml()).html;
        const box = html.replace("box-shadow: ", "box-shadow: inset ");

        expect(box).not.toBe(html);
        expect(() => printHtml(box)).toThrow("Cannot print 'Box': its box-shadow is inset, and the profile draws an inner shadow only on a .slide-image");
        const run = html.replace('<span class="text-run"', '<span class="text-run" data-shadow-inset=""');

        expect(run).not.toBe(html);
        expect(() => printHtml(run)).toThrow("Cannot print 'Box': a .text-run has data-shadow-inset");
    });

    // Hand-written HTML can still mark a shape's shadow inset; drop-shadow() would draw it outside the shape (#198).
    test("fails on an inner shadow on a shape instead of drawing it as an outer one", async () => {
        const presentation = new PuppeteerGen();

        presentation.addSlide().addShape("ellipse", { x: 1, y: 1, w: 1, h: 1, objectName: "Inset", shadow: { type: "outer", blur: 3, offset: 3, angle: 45 } });
        const html = (await presentation.toHtml()).html;
        const inner = html.replace('<svg class="shape-svg"', '<svg class="shape-svg" data-shadow-inset=""');

        expect(inner).not.toBe(html);
        expect(() => printHtml(inner)).toThrow("Cannot print 'Inset': its .shape-svg has data-shadow-inset");
    });

    test("changes only the bytes it rewrites, the same way every time", async () => {
        const presentation = new PuppeteerGen();
        const slide = presentation.addSlide();

        slide.addText("Text", { x: 1, y: 1, w: 4, h: 1 });
        slide.addShape("line", { x: 6.55, y: 1.6, w: 2.6, h: 0, line: { color: "4472C4", width: 2.25, dashType: "dash", beginArrowType: "oval" } });
        const html = (await presentation.toHtml()).html;
        const printed = printHtml(html);

        expect(printHtml(html)).toBe(printed);
        // Only additions inside start tags: the text and the structure around them are untouched.
        const outsideTags = (markup: string) => markup.replace(/<[^>]*>/g, "<>");

        expect(outsideTags(printed)).toBe(outsideTags(html));
        // Numbers are written as JavaScript prints them, the same text the in-page step gave the CSSOM setters.
        expect(printed).toContain('line-height: 28.799999999999997px; tab-size: 96px; position: relative; top: 9.624999999999996px;"');
        expect(printed).toContain('style="overflow: visible; transform: translate(0.05px, -0.025px);"');
    });

    // #654: a turned box stacks its lines across the page, so the paragraph moves sideways towards the glyphs' under side.
    test("moves a turned box's paragraph sideways by the shift a horizontal one moves down", async () => {
        const shifts: string[] = [];

        for (const vert of ["horz", "vert", "vert270", "eaVert", "mongolianVert", "wordArtVert"] as const) {
            const presentation = new PuppeteerGen();

            presentation.addSlide().addText("Text", { x: 1, y: 1, w: 4, h: 1, vert });
            const paragraph = new JSDOM(printHtml((await presentation.toHtml()).html)).window.document.querySelector<HTMLElement>(".text-paragraph");

            shifts.push(`${paragraph?.style.top ?? ""}|${paragraph?.style.left ?? ""}`);
        }

        expect(shifts).toEqual(["9.624999999999996px|", "|-9.624999999999996px", "|9.624999999999996px", "|-9.624999999999996px", "|-9.624999999999996px", "|"]);
    });

    // #714: with East Asian text PowerPoint centres each glyph's em box on the line, where Chromium's central baseline puts it.
    test("keeps an eaVert or mongolianVert paragraph with East Asian text on the central baseline", async () => {
        const shifts: string[] = [];

        for (const vert of ["eaVert", "mongolianVert"] as const) {
            const presentation = new PuppeteerGen();

            presentation.addSlide().addText("Text \u65E5\u672C", { x: 1, y: 1, w: 4, h: 1, vert });
            const paragraph = new JSDOM(printHtml((await presentation.toHtml()).html)).window.document.querySelector<HTMLElement>(".text-paragraph");

            shifts.push(`${paragraph?.style.top ?? ""}|${paragraph?.style.left ?? ""}`);
        }

        expect(shifts).toEqual(["|", "|"]);
    });

    test("keeps data: URI payloads byte for byte while it skips them in the parse", async () => {
        const presentation = new PuppeteerGen();
        const slide = presentation.addSlide();
        const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

        slide.addImage({ data: png, x: 1, y: 1, w: 1, h: 1 });
        slide.addImage({ data: png.replace("iVBOR", "iVBOr"), x: 3, y: 1, w: 1, h: 1 });
        // Text that looks like a src attribute is escaped text, not an attribute, and stays as written.
        slide.addText('a src="data:x,y<b>z</b>', { x: 1, y: 3, w: 4, h: 1 });
        const html = (await presentation.toHtml()).html;
        const printed = printHtml(html);
        const uris = (markup: string) => [...markup.matchAll(/src="(data:[^"]*)"/g)].map(match => match[1]);

        expect(uris(printed)).toEqual(uris(html));
        expect(uris(printed)).toHaveLength(2);
        expect(new JSDOM(printed).window.document.querySelector(".text-run")?.textContent).toBe('a src="data:x,y<b>z</b>');
        expect(printed).toContain("position: relative; top:");
    });

    test("passes HTML outside the profile through with only the print zoom added", () => {
        const html = `<!DOCTYPE html><html><head><style>h1 { color: red }</style></head><body><h1 class="title" style="top: 1.5px;">Any HTML</h1><svg><path stroke-dasharray="0 2 4"/></svg></body></html>`;

        expect(printHtml(html)).toBe(html.replace("<body>", `<body style="zoom: ${PRINT_ZOOM};">`));
    });
});
