import {
    assertHtmlPresentationDocument,
    checkImagePixels,
    type HtmlPresentationDocument,
    type ImagePixelLimits,
    imagePixelLimits,
    inches,
    inchesToPixels,
    linkUrlCheck,
    MAX_LINE_START_RELAYOUTS,
    MAX_TEXT_FIT_STEPS,
    type MissingFont,
    type MissingFontPolicy,
    missingFontPolicy,
    pointsToPixels,
    type PresentationRenderer,
    pt,
    reportMissingFonts,
} from "@pdflapas/model";
import { withBrowser } from "./browser";
import { DEFAULT_LAUNCH_OPTIONS, type PuppeteerLaunchOptions } from "./launchOptions";
import { type DocumentInfo, withDocumentInfo } from "./pdfInfo";
import { type PdfComment, withPdfComments } from "./pdfComments";
import { LINK_PLACEHOLDER, withLinkUris } from "./pdfLinks";
import { metricSubstitute, printHtml, printZoom } from "./printWorkarounds";
import { restrictedFonts } from "./fontEmbedding";
import { withUnifiedIdeographs } from "./toUnicode";
import { type3FontNames, withType1CFonts } from "./type3Fonts";

/**
 * Options for `PuppeteerPdfRenderer`.
 * @deprecated Still supported, but prefer `WasmRendererOptions` with `createWasmRenderer` from `@pdflapas/wasm`. The
 * `tagged` option has no WASM equivalent yet: keep Chromium if you need a tagged PDF. See docs/MIGRATION.md.
 */
export type PuppeteerPdfRendererOptions = {
    /** Merged over `DEFAULT_LAUNCH_OPTIONS` (shallowly: `args` given here replaces the default args). */
    readonly launchOptions?: PuppeteerLaunchOptions;
    /**
     * What to do when a text run asks for a face Chromium has no font for (its metric-compatible fontconfig alias
     * counts as the face): `"warn"` (default), `"throw"` (`MissingFontError`), `"ignore"`, or a function receiving the list.
     */
    readonly onMissingFont?: MissingFontPolicy;
    /** Decoded-pixel limits on the deck's raster images, checked from their headers before printing. Default IMAGE_PIXEL_LIMITS. */
    readonly imageLimits?: ImagePixelLimits;
    /**
     * Print a tagged PDF (Chromium's structure tree). Default false: the tree holds one untyped element per text span,
     * often most of the file, and its only real structure is a table's rows and cells, which screen readers then lose.
     */
    readonly tagged?: boolean;
};

/**
 * Prints the HTML presentation document to PDF in a shared headless Chromium.
 * @deprecated Still supported, but prefer the default WASM renderer: leave `renderer` out, or pass
 * `createWasmRenderer({ fonts })` from `@pdflapas/wasm`. Chromium is kept for what WASM refuses: HTML outside its
 * profile and pagination subset, component CSS it names as unsupported (such as `filter`), `@font-face` fonts in a
 * component or in WOFF/WOFF2, PDF comments, and tagged PDFs. See docs/MIGRATION.md.
 */
export class PuppeteerPdfRenderer implements PresentationRenderer {
    private readonly launchOptions: PuppeteerLaunchOptions;
    private readonly onMissingFont: MissingFontPolicy;
    private readonly imageLimits: Required<ImagePixelLimits>;
    private readonly tagged: boolean;

    constructor({ launchOptions, onMissingFont, imageLimits, tagged = false }: PuppeteerPdfRendererOptions = {}) {
        if (typeof tagged !== "boolean") {
            throw new TypeError(`tagged must be true or false, got ${JSON.stringify(tagged)}`);
        }

        this.launchOptions = { ...DEFAULT_LAUNCH_OPTIONS, ...launchOptions };
        this.onMissingFont = missingFontPolicy(onMissingFont);
        this.imageLimits = imagePixelLimits(imageLimits);
        this.tagged = tagged;
    }

    async render(document: HtmlPresentationDocument): Promise<Uint8Array> {
        assertHtmlPresentationDocument(document);
        checkImagePixels(document.html, this.imageLimits);

        return withBrowser(async browser => {
            // A browser context per document: no cache, storage or cookies shared with another render.
            const context = await browser.createBrowserContext();

            try {
                const page = await context.newPage();

                // Cut the print page off from the network and turn off its scripts, so markup that names a URL (a CSS
                // url(), an iframe, a link, a script) reaches no host from the server. page.evaluate runs through the
                // DevTools protocol, which these settings do not stop, so the print steps below still run.
                await page.setJavaScriptEnabled(false);
                await page.setRequestInterception(true);
                page.on("request", request => {
                    if (ALLOWED_REQUEST.test(request.url())) {
                        void request.continue();
                    } else {
                        void request.abort("blockedbyclient");
                    }
                });

                const { html, pageSize } = document;

                await page.setViewport({
                    width: Math.round(inchesToPixels(inches(pageSize.width))),
                    height: Math.round(inchesToPixels(inches(pageSize.height))),
                });
                // Images are inlined by resolveDocumentImages; prepareForPrint waits for fonts and decoding.
                // The print workarounds are in the document before anything measures it: its text shrinking scales them.
                await page.setContent(printHtml(html), { waitUntil: "load" });
                const failed = await page.evaluate(prepareForPrint, MAX_TEXT_FIT_STEPS, MAX_LINE_START_RELAYOUTS, pointsToPixels(pt(1)));

                if (failed.length) {
                    throw new Error(`Image failed to decode: ${failed.join(", ")}`);
                }

                // Before printing, so "throw" does not print first; the fonts are loaded once prepareForPrint returns. A Calibri or
                // Cambria face drawn in its metric-compatible substitute is drawn as intended (the theme's Calibri Light in Carlito).
                const missing = await page.evaluate(missingFonts);

                reportMissingFonts(
                    missing.filter(({ face, usedFace }) => {
                        const substitute = metricSubstitute(face);

                        return !usedFace || substitute.kind === "none" || usedFace !== substitute.face;
                    }),
                    this.onMissingFont,
                );
                const links = await page.evaluate(placeLinkPlaceholders, LINK_PLACEHOLDER);

                for (const { href, object } of links) {
                    const checked = linkUrlCheck(href, object);

                    if (checked.kind === "invalid") {
                        throw new Error(checked.message);
                    }
                }

                const uris = links.map(({ href }) => href);
                const comments = await page.evaluate(pdfComments);

                const pdf = await page.pdf({
                    width: `${pageSize.width}in`,
                    height: `${pageSize.height}in`,
                    // The document's @page size wins over width and height, which are only the fallback. Chromium rounds a
                    // width/height paper up and centres the @page box on it at a whole CSS px, shifting everything by up to
                    // 1px (0.75pt) on sizes such as 8.2646 x 11.695in; LibreOffice and PowerPoint place it at the origin.
                    preferCSSPageSize: true,
                    // printHtml lays the document out at printZoom(html); this scales it back to the deck size.
                    scale: 1 / printZoom(html),
                    printBackground: true,
                    margin: { top: 0, right: 0, bottom: 0, left: 0 },
                    tagged: this.tagged,
                });
                // The links update reads the newest cross-reference section, so it follows the Info update, which needs the original
                // one; the fonts, ToUnicode and comments updates follow every section.
                const informed = withDocumentInfo(pdf, await page.evaluate(documentInfo));

                if (informed.kind === "failed") {
                    throw new Error(informed.message);
                }

                const linked = withLinkUris(informed.pdf, uris);

                if (linked.kind === "failed") {
                    throw new Error(linked.message);
                }

                const type3 = type3FontNames(linked.pdf);

                if (type3.kind === "failed") {
                    throw new Error(type3.message);
                }

                const embedded = withType1CFonts(linked.pdf, await restrictedFonts(type3.names));

                if (embedded.kind === "failed") {
                    throw new Error(embedded.message);
                }

                const unified = withUnifiedIdeographs(embedded.pdf, await page.evaluate(() => globalThis.document.documentElement.textContent ?? ""));

                if (unified.kind === "failed") {
                    throw new Error(unified.message);
                }

                const commented = withPdfComments(unified.pdf, comments);

                if (commented.kind === "failed") {
                    throw new Error(commented.message);
                }

                return commented.pdf;
            } finally {
                await context.close();
            }
        }, this.launchOptions);
    }
}

// The print page loads only inline content: resolveDocumentImages has turned every image into a data: URI.
const ALLOWED_REQUEST = /^(?:data:|about:blank$)/;

// prepareForPrint and documentInfo run inside the page: page.evaluate sends their source text, so they may use only
// their own code (prepareForPrint's stages are written in it for that reason) and the page's globals.

/**
 * Settles the document for printing in one page.evaluate round trip, and returns the names of the images that did
 * not decode. `maxTextFitSteps` is MAX_TEXT_FIT_STEPS, `maxLineStartRelayouts` MAX_LINE_START_RELAYOUTS and `pxPerPt` px in a pt, passed in
 * because the page cannot import them.
 */
async function prepareForPrint(maxTextFitSteps: number, maxLineStartRelayouts: number, pxPerPt: number): Promise<string[]> {
    await document.fonts.ready;
    await Promise.all(Array.from(document.images, settled));

    // LibreOffice's PDF export drops animated GIFs, so it cannot be used as the visual oracle here. Freeze through
    // Chromium's static bitmap decoder to match PowerPoint's PDF first frame.
    const gifs = Array.from(document.images).filter(image => image.src.startsWith("data:image/gif"));

    if (gifs.length) {
        if (typeof createImageBitmap !== "function") {
            throw new Error("This Chromium build cannot freeze animated GIF images");
        }

        await Promise.all(
            gifs.map(async image => {
                const frame = await createImageBitmap(await (await fetch(image.src)).blob());
                const canvas = document.createElement("canvas");

                canvas.width = frame.width;
                canvas.height = frame.height;
                canvas.getContext("2d")?.drawImage(frame, 0, 0);
                image.src = canvas.toDataURL("image/png");
                frame.close();
            }),
        );
    }

    // The frozen GIFs decode again from their new PNG source.
    await Promise.all(gifs.map(settled));

    // PowerPoint scales the decoded image surface into its declared blip rectangle. Explicitly transform from
    // natural pixels so SVG preserveAspectRatio rules cannot override that geometry.
    for (const image of Array.from(document.querySelectorAll<HTMLImageElement>(".slide-image-content"))) {
        if (!image.naturalWidth || !image.naturalHeight) {
            continue;
        }

        const computed = getComputedStyle(image);
        const targetWidth = parseFloat(computed.width);
        const targetHeight = parseFloat(computed.height);

        if (!targetWidth || !targetHeight) {
            continue;
        }

        image.style.width = `${image.naturalWidth}px`;
        image.style.height = `${image.naturalHeight}px`;
        image.style.transformOrigin = "top left";
        image.style.transform = `scale(${targetWidth / image.naturalWidth}, ${targetHeight / image.naturalHeight})`;
    }

    // A paragraph whose last line holds the mark at another height (data-mark-line-height, stacked columns): an empty span
    // of that line height at its end, which grows the last column about its central baseline, as PowerPoint widens it.
    // shortcut: the span keeps its line height when a shrink box scales the paragraph's; PowerPoint does not shrink
    // stacked text (#715), so only hand-written HTML combines them.
    for (const paragraph of Array.from(document.querySelectorAll<HTMLElement>(".text-paragraph[data-mark-line-height]"))) {
        const height = parseFloat(paragraph.dataset.markLineHeight ?? "");

        if (!(height >= 0)) {
            const name = paragraph.closest<HTMLElement>("[data-object-name]")?.dataset.objectName ?? "unnamed text box";

            throw new Error(`Cannot print '${name}': data-mark-line-height must be a non-negative number (px), got ${JSON.stringify(paragraph.dataset.markLineHeight)} (PdfLapas HTML profile)`);
        }

        const strut = document.createElement("span");

        strut.style.lineHeight = `${height}px`;
        paragraph.append(strut);
    }

    // The horizontal paragraphs whose last line (data-mark-baseline) or lines ending in a soft break
    // (data-break-baseline) sit elsewhere in their line box than data-line-baseline, where the print step put every
    // line, or whose lines' baselines lie on a grid (data-baseline-grid), with those baselines as fractions of the line
    // height: read before the text shrinking below scales the line height. `grid` is in line heights too, 0 for none.
    // `extents`: data-line-extents and its companions, each stretch from code point `from` to `to` of the runs' text,
    // its baselines in line heights.
    type Extent = { ascent: number; descent: number };
    type Extents = { stretches: (Extent & { from: number; to: number })[]; mark?: Extent; soft?: Extent; baselines: (Extent & { baseline: number })[] };
    const marked: { paragraph: HTMLElement; baseline: number; mark: number; soft: number; grid: number; extents?: Extents }[] = [];
    // Each paragraph's line starts with their faces' lengths and extents (data-line-start-extents), by start code point.
    const startReaches = new Map<HTMLElement, Map<number, { length: number; extent: Extent }[]>>();

    for (const paragraph of Array.from(document.querySelectorAll<HTMLElement>(".text-paragraph[data-mark-baseline], .text-paragraph[data-break-baseline], .text-paragraph[data-baseline-grid], .text-paragraph[data-line-extents]"))) {
        const content = paragraph.parentElement;

        if (!content?.classList.contains("text-content") || content.parentElement?.dataset.textDirection !== "horizontal") {
            continue;
        }

        const { lineBaseline = "", markBaseline = lineBaseline, breakBaseline = lineBaseline, baselineGrid } = paragraph.dataset;
        const [baseline, mark, soft, height] = [parseFloat(lineBaseline), parseFloat(markBaseline), parseFloat(breakBaseline), parseFloat(paragraph.style.lineHeight)] as const;
        const grid = baselineGrid === undefined ? 0 : /^[0-9.]+px$/.test(baselineGrid) ? parseFloat(baselineGrid) : NaN;

        if (!Number.isFinite(baseline) || !Number.isFinite(mark) || !Number.isFinite(soft) || !height || !(grid >= 0) || (baselineGrid !== undefined && !grid)) {
            const name = paragraph.closest<HTMLElement>("[data-object-name]")?.dataset.objectName ?? "unnamed text box";

            throw new Error(
                `Cannot print '${name}': a .text-paragraph with data-mark-baseline, data-break-baseline or data-baseline-grid needs numeric data-line-baseline, data-mark-baseline and data-break-baseline (px), a data-baseline-grid of '<number>px' above 0 and a px line-height (PdfLapas HTML profile)`,
            );
        }

        let extents: Extents | undefined;

        if (paragraph.dataset.lineExtents !== undefined) {
            const { lineExtents, markExtent, breakExtent, lineBaselines = "" } = paragraph.dataset;
            const entries = (value: string, count: number) => {
                const list: number[][] = [];

                for (const entry of value.split(", ")) {
                    const numbers = entry.split(" ").map(Number);

                    if (numbers.length !== count || numbers.some(number => !Number.isFinite(number) || number < 0)) {
                        const name = paragraph.closest<HTMLElement>("[data-object-name]")?.dataset.objectName ?? "unnamed text box";

                        throw new Error(`Cannot print '${name}': ${JSON.stringify(entry)} in data-line-extents or its companions is not ${count} numbers at least 0 (PdfLapas HTML profile)`);
                    }

                    list.push(numbers);
                }

                return list;
            };
            const stretches: Extents["stretches"] = [];
            let from = 0;

            for (const [length = 0, ascent = 0, descent = 0] of entries(lineExtents, 3)) {
                stretches.push({ from, to: from + length, ascent, descent });
                from += length;
            }

            const baselines: Extents["baselines"] = [];

            for (const [ascent = 0, descent = 0, line = 0] of entries(lineBaselines, 3)) {
                baselines.push({ ascent, descent, baseline: line / height });
            }

            const [markPair] = markExtent === undefined ? [] : entries(markExtent, 2);
            const [softPair] = breakExtent === undefined ? [] : entries(breakExtent, 2);

            extents = {
                stretches,
                ...(markPair ? { mark: { ascent: markPair[0] ?? 0, descent: markPair[1] ?? 0 } } : {}),
                ...(softPair ? { soft: { ascent: softPair[0] ?? 0, descent: softPair[1] ?? 0 } } : {}),
                baselines,
            };
        }

        marked.push({ paragraph, baseline: baseline / height, mark: mark / height, soft: soft / height, grid: grid / height, ...(extents ? { extents } : {}) });
    }

    // Chromium puts a run's 0-height inline box (line-height 0) at its glyphs' middle, (ascent - descent) / 2 above the
    // baseline. Where that is more than half the line height (exact spacing under 0.69em of Arial), the box sticks out of
    // the strut and grows the line (#977): 16pt Arial on exact 10pt lines was drawn 10.6pt apart. Such a horizontal
    // paragraph lowers its runs and bullets by one length, about their boxes' middle, onto the strut, and moves itself up
    // as much: the glyphs stay and the line keeps its height. The text shrinking below seats them again at each level.
    // shortcut: horizontal paragraphs only, and a line-start face span keeps its own box; seat vertical lines and
    // fallback faces when a deck spaces them that close.
    const seatZoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    // A font's (ascent - descent) / 2 in CSS px, and how far each seated paragraph lowered its runs.
    const middles = new Map<string, number>();
    const lowered = new Map<HTMLElement, number>();
    const seatRunBoxes = (scope: ParentNode) => {
        const seats: { paragraph: HTMLElement; height: number; boxes: { box: HTMLElement; font: string }[] }[] = [];
        const probes = new Map<string, { probe: HTMLElement; text: Text; mark: HTMLElement }>();

        for (const paragraph of Array.from(scope.querySelectorAll<HTMLElement>(".text-paragraph"))) {
            const content = paragraph.parentElement;
            const height = parseFloat(paragraph.style.lineHeight);

            if (!content?.classList.contains("text-content") || content.parentElement?.dataset.textDirection !== "horizontal" || !paragraph.style.lineHeight.endsWith("px") || !paragraph.style.top.endsWith("px")) {
                continue;
            }

            const boxes: { box: HTMLElement; font: string }[] = [];

            for (const box of Array.from(paragraph.querySelectorAll<HTMLElement>(":scope > .text-run, :scope > .text-bullet"))) {
                const style = getComputedStyle(box);
                const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;

                boxes.push({ box, font });

                if (!middles.has(font) && !probes.has(font)) {
                    const probe = document.createElement("div");
                    const text = document.createTextNode("x");
                    const mark = document.createElement("span");

                    probe.setAttribute("style", "position: absolute; left: 0px; top: 0px; white-space: pre; line-height: normal;");
                    probe.style.fontFamily = style.fontFamily;
                    probe.style.fontSize = style.fontSize;
                    probe.style.fontWeight = style.fontWeight;
                    probe.style.fontStyle = style.fontStyle;
                    mark.setAttribute("style", "display: inline-block; width: 0px; height: 0px; vertical-align: baseline;");
                    probe.append(text, mark);
                    document.body.append(probe);
                    probes.set(font, { probe, text, mark });
                }
            }

            seats.push({ paragraph, height, boxes });
        }

        // All reads first, then the writes, so the document is laid out once. Client rects are in zoomed px.
        const range = document.createRange();

        for (const [font, { probe, text, mark }] of probes) {
            range.selectNodeContents(text);
            const box = range.getBoundingClientRect();

            middles.set(font, (mark.getBoundingClientRect().top - (box.top + box.bottom) / 2) / seatZoom);
            probe.remove();
        }

        for (const { paragraph, height, boxes } of seats) {
            let highest = -Infinity;
            let lowest = Infinity;

            for (const { font } of boxes) {
                highest = Math.max(highest, middles.get(font) ?? 0);
                lowest = Math.min(lowest, middles.get(font) ?? 0);
            }

            // The middle of the boxes' span, on Chromium's 1/64 px layout grid at the print zoom so the paragraph's move
            // cancels the runs' exactly; none while every box is inside the strut.
            const lower = highest - height / 2 > 0 || lowest + height / 2 < 0 ? Math.round(((highest + lowest) / 2) * seatZoom * 64) / (seatZoom * 64) : 0;
            const before = lowered.get(paragraph) ?? 0;

            if (lower === before) {
                continue;
            }

            for (const { box } of boxes) {
                box.style.verticalAlign = lower ? `${-lower}px` : "";
            }

            paragraph.style.top = `${parseFloat(paragraph.style.top) + before - lower}px`;
            lowered.set(paragraph, lower);
        }
    };

    seatRunBoxes(document);

    // Shrinks the text of `fit: "shrink"` boxes until it fits inside the box padding, by the rule the box states
    // (docs/HTML_PROFILE.md, Text): each level, from the unscaled text, sets the run and bullet font sizes by its font
    // scale, in whole pt, and the line heights and paragraph spacing by its spacing scale too.
    for (const box of Array.from(document.querySelectorAll<HTMLElement>('.slide-text[data-text-fit="shrink"]'))) {
        const content = box.querySelector<HTMLElement>(".text-content");

        if (!content) {
            continue;
        }

        const levels: { font: number; spacing: number }[] = [];

        for (const level of (box.dataset.textFitScales ?? "").split(",")) {
            const [font = NaN, spacing = NaN, ...rest] = level.trim().split(/\s+/).map(Number);

            levels.push({ font: rest.length ? NaN : font, spacing });
        }

        const tolerance = Number(box.dataset.textFitTolerance);

        // Each level lays the box out again, so the levels are bounded as the other renderers bound them.
        if (levels.length > maxTextFitSteps || levels.some(({ font, spacing }) => !(font > 0 && font <= 1 && spacing > 0 && spacing <= 1)) || !(tolerance >= 0)) {
            const name = box.dataset.objectName ?? "unnamed text box";

            throw new Error(
                `Cannot print '${name}': a shrink box needs data-text-fit-scales, 1 to ${maxTextFitSteps} comma-separated pairs of a font and a spacing scale above 0 and at most 1, and data-text-fit-tolerance not negative, got ${JSON.stringify(box.dataset.textFitScales)} and ${JSON.stringify(box.dataset.textFitTolerance)}; toHtml() writes LibreOffice's 12 levels and 0.5 (complete hand-written HTML with completeProfileHtml())`,
            );
        }

        const boxStyle = getComputedStyle(box);
        const availableWidth = box.clientWidth - parseFloat(boxStyle.paddingLeft) - parseFloat(boxStyle.paddingRight);
        const availableHeight = box.clientHeight - parseFloat(boxStyle.paddingTop) - parseFloat(boxStyle.paddingBottom);
        // The laid-out height: scrollHeight would add the last paragraph's `top`, the print step's baseline move.
        const overflows = () => content.scrollWidth > availableWidth + tolerance || content.offsetHeight > availableHeight + tolerance;

        if (!overflows()) {
            continue;
        }

        // The unscaled values each level scales from.
        const runs: { run: HTMLElement; size: number; lineHeight: number }[] = [];

        for (const run of Array.from(content.querySelectorAll<HTMLElement>(".text-run, .text-bullet"))) {
            runs.push({ run, size: parseFloat(getComputedStyle(run).fontSize), lineHeight: run.style.lineHeight.endsWith("px") ? parseFloat(run.style.lineHeight) : NaN });
        }

        const paragraphs: { paragraph: HTMLElement; largest: number; lineHeight: number; baseline: number; top: number; before: number; after: number; fixed: boolean; share: number }[] = [];

        for (const paragraph of Array.from(content.querySelectorAll<HTMLElement>(".text-paragraph"))) {
            const { lineHeight, top, marginTop, marginBottom } = paragraph.style;
            // How a level moves the line (data-text-fit-line): `fixed` and `bottom` keep the part below the baseline at
            // its bottom (a share of NaN), `top <share>` keeps the baseline at most that share of the line down.
            const fitLine = (paragraph.dataset.textFitLine ?? "top 1").trim();
            const [kind, share = "", ...rest] = fitLine.split(/\s+/);
            let largest = 0;

            if (fitLine !== "fixed" && fitLine !== "bottom" && !(kind === "top" && Number(share) > 0 && Number(share) <= 1 && !rest.length)) {
                const name = box.dataset.objectName ?? "unnamed text box";

                throw new Error(`Cannot print '${name}': a paragraph's data-text-fit-line is "fixed", "bottom" or "top" and a share above 0 and at most 1, got ${JSON.stringify(paragraph.dataset.textFitLine)} (PdfLapas HTML profile)`);
            }

            for (const run of Array.from(paragraph.querySelectorAll<HTMLElement>(".text-run"))) {
                largest = Math.max(largest, parseFloat(getComputedStyle(run).fontSize));
            }

            paragraphs.push({
                paragraph,
                largest,
                lineHeight: lineHeight.endsWith("px") ? parseFloat(lineHeight) : NaN,
                baseline: parseFloat(paragraph.dataset.lineBaseline ?? ""),
                // Without the run seat's move (seatRunBoxes), which each level keeps until it seats the runs again.
                top: top.endsWith("px") ? parseFloat(top) + (lowered.get(paragraph) ?? 0) : NaN,
                before: marginTop.endsWith("px") ? parseFloat(marginTop) : NaN,
                after: marginBottom.endsWith("px") ? parseFloat(marginBottom) : NaN,
                fixed: fitLine === "fixed",
                share: kind === "top" ? Number(share) : NaN,
            });
        }

        for (const { font, spacing } of levels) {
            // LibreOffice rounds the size to a whole pt, scales it and rounds it again (ImpEditEngine::SeekCursor).
            const scaled = (size: number) => (font === 1 ? size : Math.max(1, Math.round(Math.round(size / pxPerPt) * font)) * pxPerPt);

            for (const { run, size, lineHeight } of runs) {
                run.style.fontSize = `${scaled(size)}px`;

                // A run's cell across a stacked column (#740) shrinks with its font.
                if (Number.isFinite(lineHeight)) {
                    run.style.lineHeight = `${(lineHeight * scaled(size)) / size}px`;
                }
            }

            for (const { paragraph, largest, lineHeight, baseline, top, before, after, fixed, share } of paragraphs) {
                // The line follows its largest run's size (unless fixed), less the spacing scale, as
                // ImpEditEngine::CreateLines shortens it: cut above the text, or below it down to `share` of the line.
                const ratio = largest > 0 ? scaled(largest) / largest : font;
                const height = lineHeight * (fixed ? 1 : ratio) * spacing;
                const moved = Number.isNaN(share) ? height - (lineHeight - baseline) * ratio : Math.min(baseline * ratio, share * height);

                if (Number.isFinite(lineHeight)) {
                    paragraph.style.lineHeight = `${height}px`;
                }

                // The print step moved the paragraph from the strut's baseline, about the line's middle, to the line's
                // baseline: the move follows both.
                // shortcut: the strut baseline's floor stays the unscaled line's (printWorkarounds strutBaseline), up to
                // 1 device px off; recompute it from data-line-baseline when shrunk baselines are measured.
                if (Number.isFinite(top)) {
                    paragraph.style.top = `${(Number.isFinite(moved) ? top + moved - baseline - (height - lineHeight) / 2 : top * ratio) - (lowered.get(paragraph) ?? 0)}px`;
                }

                if (Number.isFinite(before)) {
                    paragraph.style.marginTop = `${before * spacing}px`;
                }

                if (Number.isFinite(after)) {
                    paragraph.style.marginBottom = `${after * spacing}px`;
                }
            }

            seatRunBoxes(content);

            if (!overflows()) {
                break;
            }
        }
    }

    // Steps each character stacked in columns its face's line height down the column, as the profile states it (#759):
    // Chromium steps an upright character by its face's ascent and descent each rounded to a device pixel, up to 1/16 px
    // more or less per character at the print zoom, which moves a column's end and so where a word is cut. A probe in
    // each run's font gives Chromium's step; the canvas, at a size where rounding is negligible, the face's line height;
    // the run and its word spans take the difference in their letter-spacing.
    // shortcut: a character drawn in a fallback face takes its run's first face's difference; measure each face when a
    // deck stacks one where it moves a column's end.
    {
        const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
        // The canvas font size the line height is read at: canvas metrics are whole px, so 1/2048 em off at most.
        const METRICS_PX = 2048;
        const runs = Array.from(document.querySelectorAll<HTMLElement>('.slide-text[data-text-direction="stackedColumns"] .text-run, .slide-text[data-text-direction="stackedColumnsRightToLeft"] .text-run'));
        const context = document.createElement("canvas").getContext("2d");
        const range = document.createRange();
        const fontOf = (run: HTMLElement) => `${run.style.fontStyle || "normal"} ${run.style.fontWeight || "normal"} ${run.style.fontSize} ${run.style.fontFamily}`;
        const probes = new Map<string, { probe: HTMLElement; size: number; family: string; style: string; weight: string; difference: number }>();

        for (const run of runs) {
            const key = fontOf(run);
            const size = parseFloat(run.style.fontSize);

            if (!probes.has(key) && size > 0) {
                const probe = document.createElement("div");

                probe.setAttribute("style", "position: absolute; left: 0px; top: 0px; writing-mode: vertical-lr; text-orientation: upright; white-space: pre; line-height: normal; letter-spacing: 0px;");
                probe.style.font = key;
                probe.textContent = "x";
                document.body.append(probe);
                probes.set(key, { probe, size, family: run.style.fontFamily, style: run.style.fontStyle || "normal", weight: run.style.fontWeight || "normal", difference: 0 });
            }
        }

        // All reads first, so the letter-spacings below do not lay the document out again for each probe.
        for (const entry of probes.values()) {
            range.selectNodeContents(entry.probe);
            const step = range.getBoundingClientRect().height / zoom;

            if (context) {
                context.font = `${entry.style} ${entry.weight} ${METRICS_PX}px ${entry.family}`;
                const metrics = context.measureText("x");
                const line = ((metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent) * entry.size) / METRICS_PX;

                entry.difference = step > 0 && line > 0 ? line - step : 0;
            }
        }

        for (const { probe } of probes.values()) {
            probe.remove();
        }

        for (const run of runs) {
            const difference = probes.get(fontOf(run))?.difference ?? 0;

            if (!difference) {
                continue;
            }

            // The run and each word span that states its own letter-spacing; not a keycap's <svg>, which steps by its size.
            for (const element of [run, ...Array.from(run.querySelectorAll<HTMLElement>(":scope span[style*='letter-spacing']"))]) {
                element.style.letterSpacing = `${(parseFloat(element.style.letterSpacing) || 0) + difference}px`;
            }
        }
    }

    // Takes each keycap <svg> stacked in columns out of the flow, where it lies, and gives its run the advance it had down
    // the column as end padding, around a hidden U+2060. Chromium starts a column before or after an atomic inline even
    // beside a U+2060 (CSS Text's soft wrap opportunity around replaced elements); a U+2060 in a padded run is none, so
    // the keycap stays in its word, and a word longer than its column still breaks where it reaches the column's end,
    // between a keycap's emoji and its square too (the U+2060 gives that break a place in the text), as in PowerPoint and
    // pdf-core (docs/HTML_PROFILE.md, Keycaps).
    {
        const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
        const keycaps = Array.from(document.querySelectorAll<SVGSVGElement>('.slide-text[data-text-direction="stackedColumns"] .text-run > svg.keycap, .slide-text[data-text-direction="stackedColumnsRightToLeft"] .text-run > svg.keycap'));
        // All reads first, so the moves below do not lay the document out again for each keycap.
        const moves: { keycap: SVGSVGElement; run: HTMLElement; left: number; top: number }[] = [];

        for (const keycap of keycaps) {
            const run = keycap.parentElement;

            if (!run) {
                continue;
            }

            const svg = keycap.getBoundingClientRect();
            const box = run.getBoundingClientRect();

            moves.push({ keycap, run, left: (svg.left - box.left) / zoom, top: (svg.top - box.top) / zoom });
        }

        for (const { keycap, run, left, top } of moves) {
            // Down the column: the ring's size (`height`) and the run's letter-spacing (`margin-bottom`). The run is the
            // <svg>'s containing block; a run stacked by ink is already relatively positioned (its `top`).
            run.style.paddingInlineEnd = `calc(${keycap.style.height} + ${keycap.style.marginBottom || "0px"})`;

            if (!run.style.position) {
                run.style.position = "relative";
            }

            // Hidden, Chromium writes no text for it into the PDF.
            const joiner = document.createElement("span");

            joiner.style.visibility = "hidden";
            joiner.textContent = "\u2060";
            run.append(joiner);
            keycap.style.position = "absolute";
            keycap.style.margin = "0";
            keycap.style.left = `${left}px`;
            keycap.style.top = `${top}px`;
        }
    }

    // Lays each bullet marker stacked in columns out inline, its inline-size kept down the column by an end margin.
    // Chromium starts a column after an inline-block, so a first word that does not fit after the marker went whole to
    // the next column; inline, the marker's no-break space joins it to the word, which breaks where it reaches the
    // column's end, as in PowerPoint and pdf-core (#749).
    {
        const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
        const range = document.createRange();
        const markers = Array.from(document.querySelectorAll<HTMLElement>('.slide-text[data-text-direction="stackedColumns"] .text-bullet, .slide-text[data-text-direction="stackedColumnsRightToLeft"] .text-bullet'));
        // All reads first, so the changes below do not lay the document out again for each marker.
        const ends: number[] = [];

        for (const marker of markers) {
            range.selectNodeContents(marker);
            ends.push((marker.getBoundingClientRect().height - range.getBoundingClientRect().height) / zoom);
        }

        for (const [index, marker] of markers.entries()) {
            marker.style.display = "inline";
            marker.style.marginInlineEnd = `${ends[index] ?? 0}px`;
        }
    }

    // Widens each stacked column to the largest part of its runs' cells above their baselines plus the largest part below
    // (a run's data-line-baseline from the right side of its cell, its line-height; the paragraph's last column holds the
    // mark's too, data-mark-line-height and data-mark-baseline), as PowerPoint adds them (#746). Chromium centres each
    // run's line box on the column, so a column is only as wide as its widest cell; where the cells it holds split
    // differently, an empty span of the sum's line height after the column's first character widens it about its
    // central baseline, as pdf-core lays it out. Cells that all split alike add up to the widest, so those paragraphs are
    // not read.
    {
        const range = document.createRange();
        const paragraphs = Array.from(document.querySelectorAll<HTMLElement>('.slide-text[data-text-direction="stackedColumns"] .text-paragraph, .slide-text[data-text-direction="stackedColumnsRightToLeft"] .text-paragraph'));
        // All reads first, so the struts below do not lay the document out again for each column.
        const struts: { at: { node: Text; offset: number } | { node: Element }; height: number }[] = [];
        const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

        for (const paragraph of paragraphs) {
            const runs = Array.from(paragraph.querySelectorAll<HTMLElement>(".text-run[data-line-baseline]"));
            const markHeight = parseFloat(paragraph.dataset.markLineHeight ?? paragraph.style.lineHeight);
            const markBaseline = parseFloat(paragraph.dataset.markBaseline ?? paragraph.dataset.lineBaseline ?? "");
            const cells: { run: HTMLElement; height: number; baseline: number }[] = [];

            for (const run of runs) {
                cells.push({ run, height: parseFloat(run.style.lineHeight), baseline: parseFloat(run.dataset.lineBaseline ?? "") });
            }

            const ratio = (height: number, baseline: number) => (height > 0 ? baseline / height : 0);
            const first = cells[0];

            if (!first || !Number.isFinite(markHeight) || !Number.isFinite(markBaseline)) {
                continue;
            }

            let alike = Math.abs(ratio(markHeight, markBaseline) - ratio(first.height, first.baseline)) < 1e-6;

            for (const { height, baseline } of cells) {
                alike &&= Number.isFinite(height) && Number.isFinite(baseline) && Math.abs(ratio(height, baseline) - ratio(first.height, first.baseline)) < 1e-6;
            }

            if (alike) {
                continue;
            }

            // Each column by the middle of its runs' rects across the box, in order: its largest parts above and below the
            // baseline, its widest cell, and where its strut goes: after its first grapheme, so a cluster is not split, or
            // after a keycap's <svg> that starts it.
            const columns: { middle: number; above: number; below: number; widest: number; at?: { node: Text; offset: number } | { node: Element } }[] = [];
            const columnAt = (rect: DOMRect) => columns.find(found => Math.abs(found.middle - (rect.left + rect.right) / 2) < 1);

            for (const { run, height, baseline } of cells) {
                range.selectNodeContents(run);

                for (const rect of Array.from(range.getClientRects())) {
                    if (!(rect.width > 0)) {
                        continue;
                    }

                    const column = columnAt(rect) ?? { middle: (rect.left + rect.right) / 2, above: 0, below: 0, widest: 0 };

                    if (!columns.includes(column)) {
                        columns.push(column);
                    }

                    column.above = Math.max(column.above, baseline);
                    column.below = Math.max(column.below, height - baseline);
                    column.widest = Math.max(column.widest, height);
                }

                for (const svg of Array.from(run.querySelectorAll(":scope > svg"))) {
                    const column = columnAt(svg.getBoundingClientRect());

                    if (column && !column.at) {
                        column.at = { node: svg };
                    }
                }

                const walker = document.createTreeWalker(run, NodeFilter.SHOW_TEXT);

                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                    if (node.parentElement?.closest("svg")) {
                        continue;
                    }

                    for (const { index, segment } of graphemes.segment(node.textContent ?? "")) {
                        range.setStart(node, index);
                        range.setEnd(node, index + segment.length);
                        const rect = range.getClientRects()[0];
                        const column = rect && rect.width > 0 ? columnAt(rect) : undefined;

                        // `as`: a SHOW_TEXT walker yields only Text nodes.
                        if (column && !column.at) {
                            column.at = { node: node as Text, offset: index + segment.length };
                        }
                    }
                }
            }

            const last = columns.at(-1);

            if (last) {
                last.above = Math.max(last.above, markBaseline);
                last.below = Math.max(last.below, markHeight - markBaseline);
                last.widest = Math.max(last.widest, markHeight);
            }

            for (const { above, below, widest, at } of columns) {
                if (at && above + below > widest + 1e-3) {
                    struts.push({ at, height: above + below });
                }
            }
        }

        // Last first, so splitting a text node keeps the offsets of the struts before it in that node.
        for (const { at, height } of struts.toReversed()) {
            const strut = document.createElement("span");

            strut.style.lineHeight = `${height}px`;
            at.node.parentNode?.insertBefore(strut, "offset" in at ? at.node.splitText(at.offset) : at.node.nextSibling);
        }
    }

    // Draws the characters a line starts with in the faces data-line-start-faces gives for that line start (docs/HTML_PROFILE.md,
    // Text): which characters start a line is known only after layout. They go in spans whose font-family puts the face
    // first; a changed face can move a later break, so the line starts are read again until the spans are the ones they
    // ask for. Usually the second reading finds the first's line starts; the spans are put in at most
    // maxLineStartRelayouts times, in case breaks swap back and forth.
    // Horizontal and turned lines only: normalization already draws each stacked character in its own face (#756).
    {
        // A face's optional shift: px right and down past its run's place.
        const ENTRY = /(0|[1-9]\d*)((?: [1-9]\d* "(?:[^"\\]|\\.)*"(?: -?\d+(?:\.\d+)?(?:e[+-]?\d+)?px -?\d+(?:\.\d+)?(?:e[+-]?\d+)?px)?)+)(?:, |$)/y;
        const FACE = / ([1-9]\d*) "((?:[^"\\]|\\.)*)"(?: (-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)px (-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)px)?/g;
        const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
        const range = document.createRange();

        for (const paragraph of Array.from(document.querySelectorAll<HTMLElement>(".text-paragraph[data-line-start-faces]"))) {
            const direction = paragraph.closest<HTMLElement>(".slide-text")?.dataset.textDirection ?? "horizontal";

            if (direction.startsWith("stacked")) {
                continue;
            }

            const value = paragraph.dataset.lineStartFaces ?? "";
            const starts = new Map<number, { length: number; face: string; shift: string[] | undefined }[]>();

            ENTRY.lastIndex = 0;

            while (ENTRY.lastIndex < value.length) {
                const at = ENTRY.lastIndex;
                const entry = ENTRY.exec(value);

                if (!entry || entry.index !== at) {
                    const name = paragraph.closest<HTMLElement>("[data-object-name]")?.dataset.objectName ?? "unnamed text box";

                    throw new Error(`Cannot print '${name}': data-line-start-faces must list '<code point> <length> "<face>"[ <left>px <top>px]…' entries separated by ', ', got ${JSON.stringify(value)} (PdfLapas HTML profile)`);
                }

                const faces: { length: number; face: string; shift: string[] | undefined }[] = [];

                for (const face of (entry[2] ?? "").matchAll(FACE)) {
                    faces.push({ length: Number(face[1]), face: (face[2] ?? "").replace(/\\(.)/g, "$1"), shift: face[3] === undefined ? undefined : [`${face[3]}px`, `${face[4]}px`] });
                }

                starts.set(Number(entry[1]), faces);
            }

            if (paragraph.dataset.lineStartExtents !== undefined) {
                const value = paragraph.dataset.lineStartExtents;
                const extents = value.split(", ");
                const reaches = new Map<number, { length: number; extent: Extent }[]>();
                const invalid = () => {
                    const name = paragraph.closest<HTMLElement>("[data-object-name]")?.dataset.objectName ?? "unnamed text box";

                    return new Error(`Cannot print '${name}': data-line-start-extents must list '<ascent> <descent>' entries at least 0, one for each face of data-line-start-faces, got ${JSON.stringify(value)} (PdfLapas HTML profile)`);
                };
                let pair = 0;

                for (const [start, faces] of starts) {
                    const reached: { length: number; extent: Extent }[] = [];

                    for (const { length } of faces) {
                        const [ascent = NaN, descent = NaN, ...rest] = (extents[pair++] ?? "").split(" ").map(Number);

                        if (!(ascent >= 0) || !(descent >= 0) || rest.length) {
                            throw invalid();
                        }

                        reached.push({ length, extent: { ascent, descent } });
                    }

                    reaches.set(start, reached);
                }

                if (pair !== extents.length) {
                    throw invalid();
                }

                startReaches.set(paragraph, reaches);
            }

            // Lines stack down a horizontal box and across a turned one, each one line height apart.
            const across = direction === "horizontal";
            let applied = "";

            for (let round = 0; round < maxLineStartRelayouts; round++) {
                // The paragraph's code points as the profile counts them, in its runs' text: a keycap or empty run counts
                // none, and the joiner the print step draws after a U+2011 belongs to it.
                const characters: { node: Text; at: number; size: number }[] = [];

                for (const run of Array.from(paragraph.querySelectorAll<HTMLElement>(":scope > .text-run"))) {
                    if (run.hasAttribute("data-empty") || run.querySelector(":scope > svg.keycap")) {
                        continue;
                    }

                    const walker = document.createTreeWalker(run, NodeFilter.SHOW_TEXT);

                    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                        if (!(node instanceof Text) || node.parentElement?.hasAttribute("data-hyphen-joiner")) {
                            continue;
                        }

                        let at = 0;

                        for (const character of node.data) {
                            characters.push({ node, at, size: character.length });
                            at += character.length;
                        }
                    }
                }

                // Where each line starts: a character more than half a line height from the last drawn one's centre.
                const band = ((parseFloat(paragraph.style.lineHeight) || 0) * zoom) / 2;
                const lineStarts: number[] = [];
                let last: number | undefined;

                for (const [index, { node, at, size }] of characters.entries()) {
                    range.setStart(node, at);
                    range.setEnd(node, at + size);
                    const rect = range.getClientRects()[0];

                    if (!rect) {
                        continue;
                    }

                    const centre = across ? rect.top + rect.height / 2 : rect.left + rect.width / 2;

                    if (last === undefined || Math.abs(centre - last) > band) {
                        lineStarts.push(index);
                    }

                    last = centre;
                }

                // Each line start with faces, which reach no further than its line.
                const wanted: { start: number; end: number; faces: { length: number; face: string; shift: string[] | undefined }[] }[] = [];

                for (const [line, start] of lineStarts.entries()) {
                    const faces = starts.get(start);

                    if (faces) {
                        wanted.push({ start, end: lineStarts[line + 1] ?? characters.length, faces });
                    }
                }

                const key = wanted.map(({ start, end }) => `${start}-${end}`).join(" ");

                if (key === applied) {
                    break;
                }

                // The last round's spans out (their text nodes stay the ones `characters` holds), then this round's in,
                // from the paragraph's end, so each split leaves the characters before it where they were.
                for (const span of Array.from(paragraph.querySelectorAll<HTMLElement>("span[data-line-start-face]"))) {
                    span.replaceWith(...Array.from(span.childNodes));
                }

                for (const { start, end: lineEnd, faces } of wanted.toReversed()) {
                    let position = start;
                    const pieces: { from: number; to: number; face: string; shift: string[] | undefined }[] = [];

                    for (const { length, face, shift } of faces) {
                        if (position < lineEnd) {
                            pieces.push({ from: position, to: Math.min(position + length, lineEnd), face, shift });
                        }

                        position += length;
                    }

                    for (const { from, to, face, shift } of pieces.toReversed()) {
                        for (let index = to - 1; index >= from;) {
                            const end = characters[index];

                            if (!end) {
                                break;
                            }

                            // This node's characters in the piece, from its last back.
                            let first = index;

                            while (first > from && characters[first - 1]?.node === end.node) {
                                first--;
                            }

                            const begin = characters[first];
                            const parent = end.node.parentElement;

                            if (begin && parent) {
                                const span = document.createElement("span");

                                span.dataset.lineStartFace = "";
                                span.style.fontFamily = `${JSON.stringify(face)}, ${getComputedStyle(parent).fontFamily}`;

                                if (shift) {
                                    span.style.position = "relative";
                                    span.style.left = shift[0] ?? "0px";
                                    span.style.top = shift[1] ?? "0px";
                                }

                                if (end.at + end.size < end.node.length) {
                                    end.node.splitText(end.at + end.size);
                                }

                                const piece = begin.at > 0 ? end.node.splitText(begin.at) : end.node;

                                piece.replaceWith(span);
                                span.append(piece);
                            }

                            index = first - 1;
                        }
                    }
                }

                applied = key;
            }
        }
    }

    // Raises the glyphs of each marked paragraph's last line by its mark raise and of each line ending in a soft break by
    // its break raise, and moves the glyphs of each stacked paragraph's columns before its last right by its
    // data-wrap-shift. Which characters are on that line is known only after layout, so the text from the line's first
    // character on (before it, for a wrap shift) is wrapped in relatively positioned spans, which move the glyphs and
    // leave every line break as it is. A keycap's <svg> (docs/HTML_PROFILE.md, Text) counts as one character and is
    // moved itself: its <text> stays SVG.
    {
        // Client rects are in zoomed px (the print zoom on <html>), line heights in CSS px.
        const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
        const range = document.createRange();
        // `before`: the nodes up to `offset` in the last move, else from `offset` in the first up to `end` in the last (to
        // its end without one); `left`: across stacked columns.
        const moves: { nodes: (Text | SVGSVGElement)[]; offset: number; end?: number; before: boolean; property: "top" | "left"; by: number; bullet?: HTMLElement }[] = [];
        // A line moved less than this, in CSS px, stays: far below a device px at the print zoom, above the layout unit
        // noise of a measured paragraph top (1/1,024 px).
        const MOVE_EPSILON = 0.01;
        const length = (node: Text | SVGSVGElement) => (node instanceof Text ? node.length : 1);
        /**
         * The centre across its line of the character at `offset` in `node`, in client px, where its line puts it (its
         * vertical centre, or its horizontal one in stacked columns): without the `top` that raises or lowers its run
         * (#298), which moves the glyph and not the line. None when it draws no box.
         */
        const centre = (node: Text | SVGSVGElement, offset: number, columns: boolean): { kind: "centre"; at: number } | { kind: "none" } => {
            let rect: DOMRect | undefined;

            if (node instanceof Text) {
                range.setStart(node, offset);
                range.setEnd(node, offset + 1);
                rect = range.getClientRects()[0];
            } else {
                rect = node.getBoundingClientRect();
            }

            if (!rect) {
                return { kind: "none" };
            }

            if (columns) {
                return { kind: "centre", at: rect.left + rect.width / 2 };
            }

            const shift = node.parentElement ? parseFloat(getComputedStyle(node.parentElement).top) || 0 : 0;

            return { kind: "centre", at: rect.top + rect.height / 2 - shift * zoom };
        };
        /**
         * Where the line of the last character of `nodes` starts: the node index and offset of its first character. Each
         * line is `height` CSS px across, so a character is on that line when its centre is within half of it of the last
         * one's. None when the last character draws no box.
         */
        const lineStart = (nodes: (Text | SVGSVGElement)[], height: number, columns: boolean): { kind: "start"; index: number; offset: number } | { kind: "none" } => {
            const band = (height * zoom) / 2;
            const lastNode = nodes[nodes.length - 1];

            if (!lastNode) {
                return { kind: "none" };
            }

            const last = centre(lastNode, length(lastNode) - 1, columns);

            if (last.kind === "none") {
                return { kind: "none" };
            }

            const onLine = (node: Text | SVGSVGElement, offset: number) => {
                const at = centre(node, offset, columns);

                return at.kind === "none" || Math.abs(at.at - last.at) < band;
            };
            let start = { index: nodes.length - 1, offset: length(lastNode) - 1 };

            for (let nodeIndex = nodes.length - 1; nodeIndex >= 0; nodeIndex--) {
                const node = nodes[nodeIndex];

                if (!node || !onLine(node, length(node) - 1)) {
                    break;
                }

                if (onLine(node, 0)) {
                    start = { index: nodeIndex, offset: 0 };
                    continue;
                }

                // Lines only move on through the text: offset `low` is on an earlier line, `high` on this one.
                let [low, high] = [0, length(node) - 1];

                while (high - low > 1) {
                    const middle = Math.floor((low + high) / 2);

                    if (onLine(node, middle)) {
                        high = middle;
                    } else {
                        low = middle;
                    }
                }

                start = { index: nodeIndex, offset: high };
                break;
            }

            return { kind: "start", ...start };
        };
        /**
         * Where each line of `nodes` starts: the node index and offset of its first character. Lines only move on through
         * the text, so a character starts the next line when its centre is more than half a line past the first
         * character's of the line before; one that draws no box stays on its line.
         */
        const lineStartsOf = (nodes: (Text | SVGSVGElement)[], height: number): { index: number; offset: number }[] => {
            const band = (height * zoom) / 2;
            const starts: { index: number; offset: number }[] = [];
            let current: number | undefined;
            const past = (node: Text | SVGSVGElement, offset: number) => {
                const at = centre(node, offset, false);

                return at.kind === "centre" && (current === undefined || at.at - current >= band) ? at.at : undefined;
            };

            for (const [index, node] of nodes.entries()) {
                const last = length(node) - 1;
                let offset = 0;

                while (offset <= last) {
                    const at = past(node, offset);

                    if (at !== undefined) {
                        starts.push({ index, offset });
                        current = at;
                    }

                    if (past(node, last) === undefined) {
                        break;
                    }

                    // Offset `low` is on the current line, `high` past it.
                    let [low, high] = [offset, last];

                    while (high - low > 1) {
                        const middle = Math.floor((low + high) / 2);

                        if (past(node, middle) === undefined) {
                            low = middle;
                        } else {
                            high = middle;
                        }
                    }

                    offset = high;
                }
            }

            return starts;
        };
        /** The text nodes of `paragraph`'s runs (their words' spans', inside the print step's strike span or not) and keycaps, in order, split at its line feeds. */
        const segmentsOf = (paragraph: HTMLElement) => {
            const segments: (Text | SVGSVGElement)[][] = [[]];

            for (const child of Array.from(paragraph.children)) {
                if (child.tagName === "BR") {
                    segments.push([]);
                } else if (child.classList.contains("text-run")) {
                    const segment = segments[segments.length - 1];
                    const keycap = child.querySelector<SVGSVGElement>(":scope > svg.keycap");

                    if (keycap) {
                        segment?.push(keycap);
                        continue;
                    }

                    const walker = document.createTreeWalker(child, NodeFilter.SHOW_TEXT);

                    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
                        if (text instanceof Text && text.length > 0) {
                            segment?.push(text);
                        }
                    }
                }
            }

            return segments;
        };

        // All reads first, so the wrapping below does not lay the document out again for each paragraph.
        for (const paragraph of Array.from(document.querySelectorAll<HTMLElement>(".text-paragraph[data-wrap-shift]"))) {
            const shift = parseFloat(paragraph.dataset.wrapShift ?? "");
            const height = parseFloat(paragraph.style.lineHeight);

            if (!Number.isFinite(shift) || !(height > 0)) {
                const name = paragraph.closest<HTMLElement>("[data-object-name]")?.dataset.objectName ?? "unnamed text box";

                throw new Error(`Cannot print '${name}': a .text-paragraph with data-wrap-shift needs a numeric data-wrap-shift and a px line-height (PdfLapas HTML profile)`);
            }

            const nodes = segmentsOf(paragraph).flat();
            const start = lineStart(nodes, height, true);

            if (start.kind === "start" && (start.index > 0 || start.offset > 0)) {
                moves.push({ nodes: nodes.slice(0, start.offset > 0 ? start.index + 1 : start.index), offset: start.offset, before: true, property: "left", by: shift });
            }
        }

        // Line k's baseline at its own baseline (the mark's on the paragraph's last line, the break's on a line before a
        // soft break) below its top, k line heights below the paragraph's; on a grid, that from the text block's top
        // rounded to it (#826). The print step put it at data-line-baseline, on the grid as from a line top on it
        // (printWorkarounds). Only the paragraphs with a line to move are read line by line.
        for (const { paragraph, baseline, mark, soft, grid, extents } of marked) {
            const height = parseFloat(paragraph.style.lineHeight);
            const content = paragraph.parentElement?.getBoundingClientRect();
            const box = paragraph.getBoundingClientRect();
            // The paragraph's top from the block's, in CSS px, without its own move.
            const top = content ? (box.top - content.top) / zoom - (parseFloat(paragraph.style.top) || 0) : 0;
            const step = grid * height;
            // A half step rounds up, with 1/50 step of slack: the measured top is off by up to half a layout unit at the
            // print zoom (1/1,024 px), and a baseline exactly on a half step is common (16.56px, 103.5 steps).
            const onGrid = (value: number) => (step ? Math.round(value / step + 0.02) * step : value);
            const placed = onGrid(baseline * height);
            const by = (line: number, own: number) => onGrid(top + line * height + own * height) - top - line * height - placed;
            const lines = Math.round(box.height / zoom / height);
            let moving = false;

            for (let line = 0; line < lines && !moving; line++) {
                moving = [baseline, mark, soft, ...(extents?.baselines.map(entry => entry.baseline) ?? [])].some(own => Math.abs(by(line, own)) > MOVE_EPSILON);
            }

            if (!moving) {
                continue;
            }

            const segments = segmentsOf(paragraph);
            const lineMoves: (typeof moves)[number][] = [];
            let line = 0;
            // Where each node's text starts among the code points data-line-extents counts: a keycap, an empty run and the
            // joiner the print step draws after a U+2011 count none.
            const firstPoints = new Map<Text | SVGSVGElement, number>();
            const counted = new Set<Text>();
            let points = 0;

            for (const node of segments.flat()) {
                firstPoints.set(node, points);
                if (node instanceof Text && !node.parentElement?.closest("[data-hyphen-joiner], [data-empty]")) {
                    counted.add(node);
                    points += [...node.data].length;
                }
            }

            const pointAt = (node: Text | SVGSVGElement | undefined, offset: number) => (node === undefined ? points : (firstPoints.get(node) ?? points)) + (node instanceof Text && counted.has(node) ? [...node.data.slice(0, offset)].length : 0);

            for (const [index, nodes] of segments.entries()) {
                const starts = lineStartsOf(nodes, height);

                // A soft break between two others is a line of its own.
                if (!starts.length) {
                    line += 1;
                    continue;
                }

                for (const [at, start] of starts.entries()) {
                    const next = starts[at + 1];
                    let own = next ? baseline : index === segments.length - 1 ? mark : soft;

                    // The baseline for the largest extent of what the line holds, where the paragraph has one.
                    if (extents) {
                        let from = pointAt(nodes[start.index], start.offset);
                        const to = next ? pointAt(nodes[next.index], next.offset) : pointAt(nodes.at(-1), Number.MAX_SAFE_INTEGER);
                        const held = [...(!next && index === segments.length - 1 && extents.mark ? [extents.mark] : []), ...(!next && index < segments.length - 1 && extents.soft ? [extents.soft] : [])];

                        // The line start's faces reach as far as they say over what they draw; the stretches over the rest.
                        for (const { length, extent } of startReaches.get(paragraph)?.get(from) ?? []) {
                            if (from < to) {
                                held.push(extent);
                            }

                            from += length;
                        }

                        for (const stretch of extents.stretches) {
                            if (from < to && stretch.from < to && from < stretch.to) {
                                held.push(stretch);
                            }
                        }

                        const [ascent, descent] = [Math.max(...held.map(extent => extent.ascent)), Math.max(...held.map(extent => extent.descent))];

                        own = extents.baselines.find(entry => entry.ascent === ascent && entry.descent === descent)?.baseline ?? own;
                    }

                    const move = by(line, own);

                    // With line extents every line is positioned, moved or not: Chromium paints a positioned line after
                    // the others, out of reading order in the PDF.
                    if (Math.abs(move) > MOVE_EPSILON || extents) {
                        const bullet = line === 0 ? (paragraph.querySelector<HTMLElement>(":scope > .text-bullet") ?? undefined) : undefined;

                        lineMoves.push({ nodes: nodes.slice(start.index, next ? next.index + 1 : nodes.length), offset: start.offset, ...(next ? { end: next.offset } : {}), before: false, property: "top", by: move, bullet });
                    }

                    line += 1;
                }
            }

            // From the last line back, so a text node split for a later line keeps its first part for the earlier ones.
            moves.push(...lineMoves.reverse());
        }

        for (const { nodes, offset, end, before, property, by, bullet } of moves) {
            for (const [index, node] of nodes.entries()) {
                if (!(node instanceof Text)) {
                    node.style.position = "relative";
                    node.style[property] = `${by}px`;
                    continue;
                }

                const span = document.createElement("span");

                span.style.position = "relative";
                span.style[property] = `${by}px`;
                let moved = node;

                // A line's last node ends at the next line's first character, which stays.
                if (!before && end !== undefined && index === nodes.length - 1 && end < node.length) {
                    node.splitText(end);
                }

                if (!before && index === 0 && offset > 0) {
                    moved = node.splitText(offset);
                } else if (before && index === nodes.length - 1 && offset > 0) {
                    // The rest of the node, from the last line's first character, stays where it is.
                    node.splitText(offset);
                }

                moved.replaceWith(span);
                span.append(moved);
            }

            if (bullet) {
                bullet.style.position = "relative";
                bullet.style[property] = `${by}px`;
            }
        }
    }

    // Leans each upright East Asian character of an italic run with data-italic-pivot="edge" (#714) along the line by its
    // data-synthetic-italic, about its advance's left edge, as the profile states it (docs/HTML_PROFILE.md, Text):
    // Chromium leans an upright glyph across the line. Each such character goes in an inline-block, centred on the line
    // as the glyph is, sheared with Chromium's own synthesis turned off. Chromium centres the glyph its
    // data-italic-pivot-offset toward the over side of the inline-block's centre (#797), so the pivot moves with it.
    // shortcut: every upright character of such a run is taken as synthetic, as no East Asian face has an italic, and as
    // an atomic inline it gives a break opportunity before and after it, also where line breaking rules forbid one (a
    // closing mark); keep the text inline when a deck shows a line that breaks otherwise.
    {
        const UPRIGHT = /[\u{1100}-\u{11FF}\u{2E80}-\u{9FFF}\u{AC00}-\u{D7AF}\u{F900}-\u{FAFF}\u{FE30}-\u{FE4F}\u{FF00}-\u{FFEF}\u{20000}-\u{3FFFF}]/u;

        for (const run of Array.from(document.querySelectorAll<HTMLElement>(".text-run[data-italic-pivot]"))) {
            const shear = Number(run.dataset.syntheticItalic);

            if (run.dataset.italicPivot !== "edge" || !Number.isFinite(shear)) {
                throw new Error(
                    `Cannot print '${run.closest<HTMLElement>("[data-object-name]")?.dataset.objectName ?? "unnamed object"}': a .text-run has data-italic-pivot="${run.dataset.italicPivot ?? ""}"; it takes "edge", with a numeric data-synthetic-italic (PdfLapas HTML profile, Text)`,
                );
            }

            // Omitted: the glyph centred, as in a run of one face.
            const offset = run.dataset.italicPivotOffset === undefined ? 0 : parseFloat(run.dataset.italicPivotOffset);

            if (!Number.isFinite(offset)) {
                throw new Error(
                    `Cannot print '${run.closest<HTMLElement>("[data-object-name]")?.dataset.objectName ?? "unnamed object"}': a .text-run has data-italic-pivot-offset="${run.dataset.italicPivotOffset ?? ""}"; it takes a length in px (PdfLapas HTML profile, Text)`,
                );
            }

            const walker = document.createTreeWalker(run, NodeFilter.SHOW_TEXT);
            const nodes: Text[] = [];

            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                nodes.push(node as Text); // `as`: SHOW_TEXT walks text nodes only.
            }

            for (const node of nodes) {
                let rest: Text | undefined = node;

                while (rest) {
                    const at: number = rest.data.search(UPRIGHT);

                    if (at < 0) {
                        break;
                    }

                    const character: Text = at > 0 ? rest.splitText(at) : rest;
                    const length = String.fromCodePoint(character.data.codePointAt(0) ?? 0).length;

                    rest = character.data.length > length ? character.splitText(length) : undefined;

                    const box = document.createElement("span");

                    box.setAttribute("style", `display: inline-block; font-synthesis-style: none; transform: matrix(1, ${shear}, 0, 1, 0, 0); transform-origin: calc(50% - 0.5em + ${offset}px) 0px;`);
                    character.replaceWith(box);
                    box.append(character);
                }
            }
        }
    }

    // Justifies each `text-justify: inter-word` paragraph (docs/HTML_PROFILE.md, Text) at its spaces only, which Chromium
    // has no `text-justify` for: its `auto` widens every Han character too. The paragraph is laid out left-aligned, which
    // moves no break, and each line that CSS justifies (not the last, not one ending in a soft break) gets the
    // `word-spacing` that takes its last character to the right edge, on spans around its text (the last line too, and
    // those ending in a soft break, with `text-align-last: justify`). A line without a space
    // stays at its start, as `inter-word` says, and the spaces a paragraph starts with stay outside the spans. The
    // spacing must not move a break: a paragraph in which a line no longer fits after it (the line breaker sums widths
    // its own way) goes back to left-aligned, every break where it was.
    // shortcut: horizontal left-to-right paragraphs only; an RTL or vertical one keeps Chromium's `auto`.
    {
        const INTER_WORD = /(?:^|; )text-justify: inter-word(?:;|$)/;
        // CSS word-separator characters, which word-spacing widens; trailing ones and zero-width ones end no line.
        const SEPARATOR = /^[  ]$/;
        const TRAILING = /^[\s​⁠　]$/;
        const paragraphs = Array.from(document.querySelectorAll<HTMLElement>(".text-paragraph")).filter(
            paragraph => INTER_WORD.test(paragraph.getAttribute("style") ?? "") && paragraph.style.direction !== "rtl" && paragraph.closest<HTMLElement>(".slide-text")?.dataset.textDirection === "horizontal",
        );

        if (paragraphs.length) {
            // Transforms move no layout: read lines in the boxes' own axes, where the text runs left to right even in a
            // turned or flipped box (a flipV box turns its text 180 degrees, #627).
            const flat = document.createElement("style");

            flat.textContent = "* { transform: none !important; }";
            document.head.append(flat);
            // Client rects are in zoomed px, word-spacing in CSS px; the line breaker rounds each piece up to a LayoutUnit.
            const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
            const LAYOUT_UNIT = 1 / 64;

            // A paragraph with `text-align-last: justify` has its last line widened too.
            const lastToo = new Set<HTMLElement>();

            for (const paragraph of paragraphs) {
                if (paragraph.style.textAlignLast === "justify") {
                    lastToo.add(paragraph);
                }

                paragraph.style.textAlign = "left";
                paragraph.style.textAlignLast = "";
            }

            const range = document.createRange();

            type Character = { node: Text; offset: number; left: number; right: number; text: string };
            const spreads: { paragraph: HTMLElement; characters: Character[]; spacing: number }[] = [];

            // All reads first, so the wrapping below does not lay the document out again for each line.
            for (const paragraph of paragraphs) {
                const style = getComputedStyle(paragraph);
                const edge = paragraph.getBoundingClientRect().right - (parseFloat(style.paddingRight) + parseFloat(style.borderRightWidth)) * zoom;
                const lines: Character[][] = [];
                const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);

                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                    // shortcut: a keycap's <svg> text is not a character of its line, so a line ending in a keycap is
                    // spread to the character before it, and a space after a paragraph's leading keycap keeps its
                    // advance as a leading space; measure the <svg> when a deck justifies one.
                    if (!(node instanceof Text) || node.parentElement?.closest(".text-bullet, svg")) {
                        continue;
                    }

                    for (let offset = 0; offset < node.length; offset++) {
                        range.setStart(node, offset);
                        range.setEnd(node, offset + 1);
                        const rect = range.getClientRects()[0];

                        if (!rect) {
                            continue;
                        }

                        const character = { node, offset, left: rect.left, right: rect.right, text: node.data.charAt(offset) };
                        const line = lines[lines.length - 1];
                        const previous = line?.[line.length - 1];

                        // Left to right, a line starts where the text moves back left.
                        if (!line || !previous || rect.left < previous.left - zoom) {
                            lines.push([character]);
                        } else {
                            line.push(character);
                        }
                    }
                }

                for (const [index, line] of (lastToo.has(paragraph) ? lines : lines.slice(0, -1)).entries()) {
                    const last = line[line.length - 1];
                    const next = lines[index + 1]?.[0];

                    if (!last || (!next && !lastToo.has(paragraph))) {
                        continue;
                    }

                    if (next) {
                        range.setStart(last.node, last.offset + 1);
                        range.setEnd(next.node, next.offset);
                    }

                    // With `text-align-last: justify` a line a soft break ends is widened too, as CSS says.
                    if (next && !lastToo.has(paragraph) && range.cloneContents().querySelector("br")) {
                        continue;
                    }

                    let end = line.length;

                    while (end > 0 && TRAILING.test(line[end - 1]?.text ?? "")) {
                        end--;
                    }

                    // The paragraph's leading spaces separate no words: they keep their advance, and the line widens
                    // from its first word on.
                    let start = 0;

                    while (index === 0 && start < end && SEPARATOR.test(line[start]?.text ?? "")) {
                        start++;
                    }

                    const content = line.slice(start, end);
                    const spaces = content.filter(({ text }) => SEPARATOR.test(text)).length;
                    const right = content[content.length - 1]?.right;

                    if (!spaces || right === undefined) {
                        continue;
                    }

                    const slack = edge - right - (spaces + 1) * LAYOUT_UNIT;

                    if (slack > 0) {
                        spreads.push({ paragraph, characters: content, spacing: slack / zoom / spaces });
                    }
                }
            }

            // Last line first: splitting a text node leaves the offsets of the lines before it valid.
            const spans = new Map<HTMLElement, HTMLElement[][]>();

            for (const { paragraph, characters, spacing } of spreads.reverse()) {
                const line: HTMLElement[] = [];

                spans.set(paragraph, [...(spans.get(paragraph) ?? []), line]);
                // One span per text node of the line, around the line's part of it.
                const parts = new Map<Text, { from: number; to: number }>();

                for (const { node, offset } of characters) {
                    const part = parts.get(node);

                    parts.set(node, { from: part?.from ?? offset, to: offset + 1 });
                }

                for (const [node, { from, to }] of parts) {
                    if (to < node.length) {
                        node.splitText(to);
                    }

                    const part = from > 0 ? node.splitText(from) : node;
                    const span = document.createElement("span");

                    span.style.wordSpacing = `${spacing}px`;
                    part.replaceWith(span);
                    span.append(part);
                    line.push(span);
                }
            }

            // A line still fits while each of its spans is one box on the line its first span is on: a wrapped part lands a
            // line height lower, where faces and raised runs move a box's middle by less than half its height.
            const middle = (rect: DOMRect) => rect.top + rect.height / 2;

            for (const lines of spans.values()) {
                const moved = lines.some(line => {
                    const first = line[0]?.getClientRects()[0];

                    return (
                        !first ||
                        line.some(span => {
                            const rects = span.getClientRects();
                            const rect = rects[0];

                            return rects.length !== 1 || !rect || Math.abs(middle(rect) - middle(first)) > Math.max(rect.height, first.height) / 2;
                        })
                    );
                });

                if (moved) {
                    for (const line of lines) {
                        for (const span of line) {
                            span.style.wordSpacing = "";
                        }
                    }
                }
            }

            flat.remove();
        }
    }

    // Strokes table borders as the profile draws them (docs/HTML_PROFILE.md, Table): one line per run of grid edges
    // with the same border, at the border's width, centred on the grid line. Chromium paints a CSS border as a filled
    // box floored to whole device px (a 0.5pt border prints 0.47pt high), which viewers anti-alias to a pale line,
    // where they draw a stroke crisp. The CSS borders keep their width, so the layout stays as it is, and turn
    // transparent; an SVG over the table strokes the lines on the edges of the cells, which a collapsed border centres
    // on the grid line. Read after the text has settled, since a row grows to its text.
    {
        const BORDER = /(?:^|; )border-(top|right|bottom|left): ([^ ;]+)px ([^ ;]+) ([^;]+)(?=;|$)/g;
        const SVG = "http://www.w3.org/2000/svg";
        const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;

        type Side = { width: number; color: string; dash: string | undefined };
        for (const table of Array.from(document.querySelectorAll<HTMLTableElement>("table.slide-table"))) {
            const container = table.parentElement;

            if (!container) {
                continue;
            }

            // A transform moves no layout: measure without the object's rotation or flip, in CSS px from its corner.
            const transform = container.style.transform;

            container.style.transform = "none";
            const origin = container.getBoundingClientRect();
            const cells: { sides: Record<string, Side>; left: number; right: number; top: number; bottom: number }[] = [];

            for (const cell of Array.from(table.querySelectorAll<HTMLTableCellElement>("td"))) {
                const rect = cell.getBoundingClientRect();
                const sides: Record<string, Side> = {};

                for (const [, name = "", width, style, color = ""] of (cell.getAttribute("style") ?? "").matchAll(BORDER)) {
                    if (style === "none" || !(Number(width) > 0)) {
                        continue;
                    }

                    sides[name] = { width: Number(width), color, dash: cell.getAttribute(`data-border-${name}-dash-array`) ?? undefined };
                }

                const at = (value: number, from: number) => (value - from) / zoom;

                cells.push({ sides, left: at(rect.left, origin.left), right: at(rect.right, origin.left), top: at(rect.top, origin.top), bottom: at(rect.bottom, origin.top) });
            }

            container.style.transform = transform;
            // After every read: a style write between two reads makes Chromium recompute styles for the second.
            for (const cell of Array.from(table.querySelectorAll<HTMLTableCellElement>("td"))) {
                cell.style.borderColor = "transparent";
            }

            // The grid lines are the cells' edges; a key rounds away layout-unit noise. The first line is drawn on the
            // object's corner, where DrawingML starts the grid: the table offset centres only the widest border there.
            const key = (value: number) => Math.round(value * 64);
            const grid = (values: number[]) => {
                const sorted = Array.from(new Map(values.map(value => [key(value), value])).values()).sort((a, b) => a - b);
                const first = sorted[0] ?? 0;

                return { lines: sorted.map(value => value - first), index: new Map(sorted.map((value, index) => [key(value), index])) };
            };
            const xs = grid(cells.flatMap(cell => [cell.left, cell.right]));
            const ys = grid(cells.flatMap(cell => [cell.top, cell.bottom]));
            // Edge `line * steps + step` of each direction. The wider side wins an edge two cells share, as in CSS's
            // collapsing border model, and on a tie the first cell in document order keeps it.
            const horizontal: (Side | undefined)[] = [];
            const vertical: (Side | undefined)[] = [];
            const columns = xs.lines.length - 1;
            const rows = ys.lines.length - 1;
            const claim = (edges: (Side | undefined)[], slot: number, side: Side | undefined) => {
                const held = edges[slot];

                if (side && (!held || side.width > held.width)) {
                    edges[slot] = side;
                }
            };

            for (const { sides, left, right, top, bottom } of cells) {
                const [x0 = 0, x1 = 0, y0 = 0, y1 = 0] = [xs.index.get(key(left)), xs.index.get(key(right)), ys.index.get(key(top)), ys.index.get(key(bottom))];

                for (let column = x0; column < x1; column++) {
                    claim(horizontal, y0 * columns + column, sides.top);
                    claim(horizontal, y1 * columns + column, sides.bottom);
                }

                for (let row = y0; row < y1; row++) {
                    claim(vertical, x0 * rows + row, sides.left);
                    claim(vertical, x1 * rows + row, sides.right);
                }
            }

            const svg = document.createElementNS(SVG, "svg");

            svg.setAttribute("style", "position: absolute; left: 0px; top: 0px; width: 1px; height: 1px; overflow: visible;");
            /** The dashes of `side` from `from` to `to`: Skia prints a dashed stroke as filled outlines, so each dash is its own subpath. */
            const dashes = (side: Side, from: number, to: number): [number, number][] => {
                const pattern = (side.dash ?? "").split(/[\s,]+/).map(Number);
                let period = 0;

                for (const part of pattern) {
                    period += part;
                }

                if (!(period > 0) || pattern.some(part => !(part >= 0))) {
                    return [[from, to]];
                }

                const on: [number, number][] = [];

                for (let at = from, index = 0; at < to; index++) {
                    const length = pattern[index % pattern.length] ?? 0;

                    if (index % 2 === 0 && length > 0) {
                        on.push([at, Math.min(at + length, to)]);
                    }

                    at += length;
                }

                return on;
            };
            const strokeLines = (edges: (Side | undefined)[], lines: number[], steps: number[], segment: (at: number, from: number, to: number) => string) => {
                for (const [line, at] of lines.entries()) {
                    let run: { start: number; side: Side } | undefined;

                    for (let step = 0; step <= steps.length - 1; step++) {
                        const side = step < steps.length - 1 ? edges[line * (steps.length - 1) + step] : undefined;

                        if (run && side && side.width === run.side.width && side.color === run.side.color && side.dash === run.side.dash) {
                            continue;
                        }

                        if (run) {
                            const path = document.createElementNS(SVG, "path");

                            path.setAttribute(
                                "d",
                                dashes(run.side, steps[run.start] ?? 0, steps[step] ?? 0)
                                    .map(([from, to]) => segment(at, from, to))
                                    .join(" "),
                            );
                            path.setAttribute("fill", "none");
                            path.setAttribute("stroke", run.side.color);
                            path.setAttribute("stroke-width", String(run.side.width));
                            // Solid lines close the corners they share with the lines across them.
                            path.setAttribute("stroke-linecap", run.side.dash ? "butt" : "square");
                            svg.append(path);
                        }

                        run = side && { start: step, side };
                    }
                }
            };

            strokeLines(horizontal, ys.lines, xs.lines, (y, from, to) => `M ${from} ${y} H ${to}`);
            strokeLines(vertical, xs.lines, ys.lines, (x, from, to) => `M ${x} ${from} V ${to}`);
            if (svg.childElementCount) {
                table.after(svg);
            }
        }
    }

    // Shears each East Asian character of an italic run with data-synthetic-italic in a horizontal box by that shear
    // about its baseline (#798), where Chromium synthesizes its own 0.25. Each goes in an inline-block, Chromium's
    // synthesis turned off, with a zero-size mark on its baseline that gives the baseline's place below the box's top
    // (the box can be 0px tall: a run's line-height may be 0), read with transforms set aside. Here, once the text has
    // settled (fit, raises and justification move it), and before the decorations, which read the text's rects with
    // transforms set aside too.
    // shortcut: every East Asian character of such a run is taken as synthetic, as no East Asian face has an italic, and
    // as an atomic inline it gives a break opportunity before and after it (the text has settled, so no line moves); a
    // Latin character in a face without an italic keeps Chromium's 0.25, as do table cells, which state no direction,
    // and an underline Chromium draws itself (a `from-font` band) skips the sheared characters. Do them when a deck
    // shows one.
    {
        const EAST_ASIAN = /[\u{1100}-\u{11FF}\u{2E80}-\u{9FFF}\u{AC00}-\u{D7AF}\u{F900}-\u{FAFF}\u{FE30}-\u{FE4F}\u{FF00}-\u{FFEF}\u{20000}-\u{3FFFF}]/u;
        const sheared: { box: HTMLElement; mark: HTMLElement; shear: number }[] = [];

        for (const run of Array.from(document.querySelectorAll<HTMLElement>('.slide-text[data-text-direction="horizontal"] .text-run[data-synthetic-italic]'))) {
            const shear = Number(run.dataset.syntheticItalic);

            if (!Number.isFinite(shear)) {
                throw new Error(
                    `Cannot print '${run.closest<HTMLElement>("[data-object-name]")?.dataset.objectName ?? "unnamed object"}': a .text-run has data-synthetic-italic="${run.dataset.syntheticItalic ?? ""}"; it takes a number (PdfLapas HTML profile, Text)`,
                );
            }

            const walker = document.createTreeWalker(run, NodeFilter.SHOW_TEXT);
            const nodes: Text[] = [];

            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                nodes.push(node as Text); // `as`: SHOW_TEXT walks text nodes only.
            }

            for (const node of nodes) {
                let rest: Text | undefined = node;

                while (rest) {
                    const at: number = rest.data.search(EAST_ASIAN);

                    if (at < 0) {
                        break;
                    }

                    const character: Text = at > 0 ? rest.splitText(at) : rest;
                    const length = String.fromCodePoint(character.data.codePointAt(0) ?? 0).length;

                    rest = character.data.length > length ? character.splitText(length) : undefined;

                    const box = document.createElement("span");
                    const mark = document.createElement("span");

                    box.setAttribute("style", "display: inline-block; font-synthesis-style: none;");
                    mark.setAttribute("style", "display: inline-block; width: 0px; height: 0px; vertical-align: baseline;");
                    character.replaceWith(box);
                    box.append(character, mark);
                    sheared.push({ box, mark, shear });
                }
            }
        }

        if (sheared.length) {
            const flat = document.createElement("style");

            flat.textContent = "* { transform: none !important; }";
            document.head.append(flat);
            // All reads first, then the writes, so the document is laid out once. Client rects are in zoomed px.
            const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
            const origins: number[] = [];

            for (const { box, mark } of sheared) {
                origins.push((mark.getBoundingClientRect().top - box.getBoundingClientRect().top) / zoom);
            }

            flat.remove();

            for (const [index, { box, mark, shear }] of sheared.entries()) {
                mark.remove();
                box.style.transformOrigin = `0px ${origins[index] ?? 0}px`;
                box.style.transform = `matrix(1, 0, ${-shear}, 1, 0, 0)`;
            }
        }
    }

    // Draws the underline and strike of each run the print step marked (data-print-decoration) from the profile's
    // geometry (docs/HTML_PROFILE.md, Text, "Underline and strike geometry"), which CSS cannot state: Chromium draws its
    // own double, wavy and thick underlines, and one band per run (#396). A segment is the run's part on one line,
    // measured from its text's client rects; its baseline sits where a probe in the run's font puts it in the text's
    // content box. The pieces go into one SVG per text box, after its .text-content, in the box's CSS px, so they turn
    // with the box. Read after the text has settled: shrinking, raises and justification move it. In a `vertical` box
    // the glyphs lie turned a quarter clockwise, so a segment runs down its text's rects and its band lies left of the
    // baseline, where the glyphs' under side is; in a `vertical270` box they lie turned a quarter counter-clockwise, so
    // a segment runs up and its band lies right of the baseline, as pdf-core draws both in its turned frame. Stacked in
    // columns (#713), a run's underline runs down each column from its first character to its last that is not a space
    // (its spaces too when the next run goes on in the column),
    // its band left of the column's baseline (the left side of the advance of the column's widest underlined character,
    // whose run's band it takes, #769), and its strike goes across each character's horizontal
    // advance at the character's own baseline, as PowerPoint draws them.
    // A character's cell starts data-cell-room above its advance, the room the top padding holds above the first glyph.
    // shortcut: `stacked` text (one character per line) keeps Chromium's decorations at the same em bands, a line down
    // the column, where LibreOffice and pdf-core decorate each character (#654).
    // A run's `data-highlight-band` (#819) is drawn the same way, as one stripe filling the band in its background
    // colour, into a second SVG per text box, before its .text-content, so that every band lies under the box's glyphs.
    {
        const drawn: HTMLElement[] = [];

        for (const run of Array.from(document.querySelectorAll<HTMLElement>(".text-run[data-print-decoration], .text-run[data-highlight-band]"))) {
            if (run.closest<HTMLElement>("[data-text-direction]")?.dataset.textDirection !== "stacked") {
                drawn.push(run);
            } else if (run.hasAttribute("data-highlight-band")) {
                throw new Error(
                    `Cannot print '${run.closest<HTMLElement>("[data-object-name]")?.dataset.objectName ?? "unnamed object"}': a .text-run of a stacked box has data-highlight-band, which only a horizontal, vertical, vertical270, eastAsianVertical or mongolianVertical line takes (PdfLapas HTML profile, Text)`,
                );
            } else {
                run.style.textDecorationLine = run.dataset.printDecoration ?? "";
            }
        }

        if (drawn.length) {
            const SVG = "http://www.w3.org/2000/svg";
            const NUMBER = String.raw`-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?`;
            const EM = new RegExp(`^(${NUMBER})em$`);
            const STRIKE_BAND = new RegExp(`^(${NUMBER})em (${NUMBER})em$`);
            const PIECE = new RegExp(`^(line|wave|zigzag)\\(([^()]*)\\)$`);
            const PX = new RegExp(`^${NUMBER}px$`);
            const LINE_GRID = new RegExp(`^(${NUMBER})px$`);
            // The smallest dash, height, half-wave, stroke or zigzag line the profile accepts (docs/HTML_PROFILE.md).
            const MIN_LENGTH = 0.01;
            const PLAIN = new RegExp(`^${NUMBER}$`);
            // The thinnest band the profile draws, in CSS px.
            const MIN_BAND = 0.5;
            // Widest gap, client px, between two underline segments of a line that one continues: rects of adjacent
            // runs meet up to layout rounding.
            const JOIN_PX = 0.05;
            // Slack, in grid steps, for a height that floating point puts a hair past a step (pdf-core's GRID_EPSILON).
            const GRID_EPSILON = 1e-3;
            const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;

            type Piece =
                { kind: "line"; top: number; height: number; dashes: number[] } | { kind: "wave"; centre: number; amplitude: number; half: number; stroke: number } | { kind: "zigzag"; top: number; height: number; line: number; lineInBand: boolean };
            // A band in CSS px: its top below the baseline and its thickness.
            type Band = { offset: number; thickness: number };
            // A segment in client px in its line's axes, with its band; `joined` once an earlier one of its line continues
            // over it. Along the line from start to end, across it from top, the glyphs' over side, down height. A
            // clockwise line's across axis points left, so its top is minus the rects' right edge, and its along axis points
            // down; a counter-clockwise one's across axis points right and its along axis up.
            // `across`, in a stacked column: the band's baseline from the segment's middle across, in CSS px, in place of the
            // run's probe baseline. `eastAsian`: its line starts with East Asian text (data-underline-east-asian-start).
            type Segment = { start: number; end: number; top: number; height: number; band: Band; joined: boolean; across?: number; eastAsian?: boolean };
            // `under`: a highlight band, drawn under the box's glyphs. `grid`: the CSS px each line piece's height rounds
            // to (data-underline-line-band), and its band's top floors to from `block`, the text block's top in client px
            // in the line's across axis. `eastAsian`: the pieces an `eastAsian` segment takes, rounded down.
            type Decoration = { pieces: Piece[]; color: string; segments: Segment[]; under?: boolean; grid?: number; block?: number; eastAsian?: Piece[] };
            // How a run's glyphs lie: upright, or turned a quarter clockwise (`vertical`) or counter-clockwise (`vertical270`).
            type Turn = "none" | "clockwise" | "counterclockwise";
            type Placed = { run: HTMLElement; svg: SVGSVGElement; under: SVGSVGElement | undefined; origin: DOMRect; turn: Turn; baseline: number; decorations: Decoration[] };
            const fail: (run: HTMLElement, what: string) => never = (run, what) => {
                throw new Error(`Cannot print '${run.closest<HTMLElement>("[data-object-name]")?.dataset.objectName ?? "unnamed object"}': a .text-run has ${what} (PdfLapas HTML profile, Text, Underline and strike geometry)`);
            };
            // data-underline or data-strike: pieces in thicknesses, each wave's last value a px stroke, each zigzag's a px
            // line or, unitless, one in thicknesses.
            const pieces = (run: HTMLElement, name: string): Piece[] => {
                const value = run.getAttribute(name) ?? "line(0 1)";
                const parsed: Piece[] = [];

                for (const written of value.match(/\S+\([^()]*\)/g) ?? []) {
                    const [, kind, list = ""] = written.match(PIECE) ?? [];
                    const parts = list.split(" ");
                    const last = parts.length - 1;
                    const values = parts.map(part => parseFloat(part));
                    const [a = NaN, b = NaN, c = NaN, d = NaN] = values;
                    const plain = parts.every((part, index) => (kind === "wave" && index === last ? PX : PLAIN).test(part) || (kind === "zigzag" && index === last && PX.test(part)));

                    if (kind === "line" && plain && parts.length >= 2 && parts.length % 2 === 0 && b >= MIN_LENGTH && values.slice(2).every(length => length >= MIN_LENGTH)) {
                        parsed.push({ kind, top: a, height: b, dashes: values.slice(2) });
                    } else if (kind === "wave" && plain && parts.length === 4 && b >= 0 && c >= MIN_LENGTH && d >= MIN_LENGTH) {
                        parsed.push({ kind, centre: a, amplitude: b, half: c, stroke: d });
                    } else if (kind === "zigzag" && plain && parts.length === 3 && b >= MIN_LENGTH && c >= MIN_LENGTH) {
                        parsed.push({ kind, top: a, height: b, line: c, lineInBand: PLAIN.test(parts[last] ?? "") });
                    } else {
                        fail(run, `${name} piece '${written}', which is not line(<top> <height> [<on> <off>]...), wave(<centre> <amplitude> <half> <w>px) or zigzag(<top> <height> <w>px|<w>)`);
                    }
                }

                // Every character belongs to a piece or a single space between two.
                if (!parsed.length || value.replace(/\S+\([^()]*\)/g, "").replace(/ /g, "") !== "" || value.includes("  ") || value.trim() !== value) {
                    fail(run, `${name}="${value}", which is not a space-separated list of line(), wave() and zigzag() pieces`);
                }

                return parsed;
            };
            const em = (run: HTMLElement, value: string, what: string): number => {
                const match = value.match(EM);

                return match ? Number(match[1]) : fail(run, `${what} '${value}', which is not a length in em`);
            };

            // Transforms move no layout: measure the runs and each box's SVG in the boxes' own axes.
            const flat = document.createElement("style");

            flat.textContent = "* { transform: none !important; }";
            document.head.append(flat);
            // One SVG per text box, in first, so its origin is read with the runs; and one for its highlight bands, at the
            // same place, before the .text-content and in its layer (z-index 1, the stylesheet's), under its glyphs.
            const hosts = new Map<Element, SVGSVGElement>();
            const unders = new Map<Element, SVGSVGElement>();

            for (const run of drawn) {
                const content = run.closest<HTMLElement>(".text-content");
                const host = content?.parentElement;

                for (const [svgs, banded] of [
                    [hosts, true],
                    [unders, run.hasAttribute("data-highlight-band")],
                ] as const) {
                    if (content && host && banded && !svgs.has(host)) {
                        const svg = document.createElementNS(SVG, "svg");

                        svg.setAttribute("style", `position: absolute; left: 0px; top: 0px; width: 1px; height: 1px; overflow: visible; pointer-events: none;${svgs === unders ? " z-index: 1;" : ""}`);
                        // A mirrored .text-content (#627) mirrors its lines with it, about its own middle.
                        if (content.style.transform) {
                            svg.style.transformOrigin = `${content.offsetLeft + content.offsetWidth / 2}px 0px`;
                            svg.style.transform = content.style.transform;
                        }

                        if (svgs === unders) {
                            content.before(svg);
                        } else {
                            host.append(svg);
                        }

                        svgs.set(host, svg);
                    }
                }
            }

            // A probe per font: a text and a zero-size inline-block on its baseline, which gives the baseline's place in the
            // text's content box (its client rect) as a fraction of that box's height.
            const probes = new Map<string, { probe: HTMLElement; text: Text; mark: HTMLElement; baseline: number }>();
            const fontKey = (run: HTMLElement) => `${run.style.fontFamily}|${run.style.fontSize}|${run.style.fontWeight}|${run.style.fontStyle}`;

            for (const run of drawn) {
                const key = fontKey(run);

                if (!probes.has(key)) {
                    const probe = document.createElement("div");
                    const text = document.createTextNode("x");
                    const mark = document.createElement("span");

                    probe.setAttribute("style", "position: absolute; left: 0px; top: 0px; white-space: pre; line-height: normal;");
                    probe.style.fontFamily = run.style.fontFamily;
                    probe.style.fontSize = run.style.fontSize;
                    probe.style.fontWeight = run.style.fontWeight;
                    probe.style.fontStyle = run.style.fontStyle;
                    mark.setAttribute("style", "display: inline-block; width: 0px; height: 0px; vertical-align: baseline;");
                    probe.append(text, mark);
                    document.body.append(probe);
                    probes.set(key, { probe, text, mark, baseline: 0 });
                }
            }

            const range = document.createRange();

            for (const probe of probes.values()) {
                range.selectNodeContents(probe.text);
                const box = range.getBoundingClientRect();

                probe.baseline = box.height > 0 ? (probe.mark.getBoundingClientRect().top - box.top) / box.height : 0;
            }

            /**
             * The segments of `run`'s text in client px, each with `band`: its text's rects merged where they share a line
             * (they overlap by more than half the smaller one's height). With `trim` (`data-strike-trim`), the spaces that
             * end a line the text wraps after, which hang past it, are left out, as pdf-core's `line_segments` does.
             */
            const segments = (run: HTMLElement, band: Band, turn: Turn, trim = false): Segment[] => {
                const found: Segment[] = [];
                const walker = document.createTreeWalker(run, NodeFilter.SHOW_TEXT);
                const across = (rect: DOMRect) => (turn === "clockwise" ? { top: -rect.right, height: rect.width } : turn === "counterclockwise" ? { top: rect.left, height: rect.width } : { top: rect.top, height: rect.height });
                const sameLine = (a: { top: number; height: number }, b: { top: number; height: number }) => Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top) > Math.min(a.height, b.height) / 2;

                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                    // shortcut: a keycap's <svg> is not underlined or struck, in pdf-core either; draw its advance when a
                    // deck decorates one.
                    if (node.parentElement?.closest("svg")) {
                        continue;
                    }

                    const text = node.textContent ?? "";
                    // The node's stretches drawn: all of it, or with `trim` the parts between the spaces a wrap leaves.
                    const parts: [number, number][] = [];
                    let from = 0;

                    for (const spaces of trim ? text.matchAll(/ +/g) : []) {
                        const [start, end] = [spaces.index, spaces.index + spaces[0].length];
                        // The next character in the paragraph, unless a line feed (<br>) or its end comes first.
                        let next: { node: Node; offset: number } | undefined = end < text.length ? { node, offset: end } : undefined;

                        if (!next) {
                            const paragraph = run.closest(".text-paragraph");
                            const after = paragraph ? document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT) : undefined;

                            if (after) {
                                after.currentNode = node;
                            }

                            for (let item = after?.nextNode(); item; item = after?.nextNode()) {
                                if (item.nodeName === "BR") {
                                    break;
                                }

                                if (item.nodeType === Node.TEXT_NODE && item.textContent && !item.parentElement?.closest("svg")) {
                                    next = { node: item, offset: 0 };
                                    break;
                                }
                            }
                        }

                        if (!next) {
                            continue;
                        }

                        range.setStart(node, start);
                        range.setEnd(node, start + 1);
                        const space = range.getClientRects()[0];

                        range.setStart(next.node, next.offset);
                        range.setEnd(next.node, next.offset + 1);
                        const following = range.getClientRects()[0];

                        if (space && following && !sameLine(across(space), across(following))) {
                            parts.push([from, start]);
                            from = end;
                        }
                    }

                    parts.push([from, text.length]);

                    for (const [partStart, partEnd] of parts) {
                        if (partEnd <= partStart) {
                            continue;
                        }

                        range.setStart(node, partStart);
                        range.setEnd(node, partEnd);

                        for (const rect of Array.from(range.getClientRects())) {
                            const start = turn === "clockwise" ? rect.top : turn === "counterclockwise" ? -rect.bottom : rect.left;
                            const end = turn === "clockwise" ? rect.bottom : turn === "counterclockwise" ? -rect.top : rect.right;
                            const top = turn === "clockwise" ? -rect.right : turn === "counterclockwise" ? rect.left : rect.top;
                            const height = turn === "none" ? rect.height : rect.width;

                            if (!(end > start)) {
                                continue;
                            }

                            const last = found.at(-1);

                            if (last && sameLine(last, { top, height })) {
                                last.start = Math.min(last.start, start);
                                last.end = Math.max(last.end, end);
                            } else {
                                found.push({ start, end, top, height, band, joined: false });
                            }
                        }
                    }
                }

                return found;
            };

            // Stacked in columns: a character's horizontal advance in its run's font, CSS px.
            const measure = document.createElement("canvas").getContext("2d");
            /**
             * A stacked run's underline segments: its characters' rects merged per column, each with its baseline half its
             * widest character's advance left of its middle (`across`, CSS px): the left side of that character's advance,
             * as PowerPoint underlines a column (#769).
             */
            const columnSegments = (run: HTMLElement, band: Band): Segment[] => {
                const found: Segment[] = [];
                const paragraph = run.closest<HTMLElement>(".text-paragraph");

                if (!paragraph) {
                    return found;
                }

                // The cells start this far above the advances, client px.
                // Less the run's own shift down its column (its relative `top`, from its baseline offset), which moves its
                // glyphs in their cells but not the cells, as pdf-core lays them out.
                const room = (parseFloat(paragraph.dataset.cellRoom ?? "0") + (parseFloat(run.style.top) || 0)) * zoom;

                if (!Number.isFinite(room)) {
                    fail(run, "a stacked .text-paragraph without a numeric data-cell-room");
                }

                // The run's last rect and the next run's first: trailing spaces count when that run goes on in the column.
                range.selectNodeContents(run);
                const runEnd = Array.from(range.getClientRects()).at(-1);
                const runs = Array.from(paragraph.querySelectorAll<HTMLElement>(".text-run"));
                const next = runs[runs.indexOf(run) + 1];

                if (next) {
                    range.selectNodeContents(next);
                }

                const nextStart = next ? range.getClientRects()[0] : undefined;
                const style = getComputedStyle(run);

                if (measure) {
                    measure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
                }

                const walker = document.createTreeWalker(run, NodeFilter.SHOW_TEXT);

                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                    let offset = 0;

                    for (const character of node.textContent ?? "") {
                        range.setStart(node, offset);
                        range.setEnd(node, offset + character.length);
                        offset += character.length;
                        const rect = range.getClientRects()[0];

                        if (!character.trim() || !rect || !(rect.bottom > rect.top)) {
                            continue;
                        }

                        const middle = (rect.left + rect.right) / 2;
                        const half = (measure?.measureText(character).width ?? 0) / 2;
                        const last = found.at(-1);

                        if (last && Math.abs(-(last.top + last.height / 2) - middle) < rect.width / 2) {
                            last.start = Math.min(last.start, rect.top - room);
                            last.end = Math.max(last.end, rect.bottom - room);
                            last.across = Math.max(last.across ?? 0, half);
                        } else {
                            found.push({ start: rect.top - room, end: rect.bottom - room, top: -rect.right, height: rect.width, band, joined: false, across: half });
                        }
                    }
                }

                const last = found.at(-1);

                if (last && runEnd && nextStart && Math.abs((runEnd.left + runEnd.right) / 2 - (nextStart.left + nextStart.right) / 2) < nextStart.width / 2 && Math.abs(-(last.top + last.height / 2) - (runEnd.left + runEnd.right) / 2) < runEnd.width / 2) {
                    last.end = Math.max(last.end, runEnd.bottom - room);
                }

                return found;
            };
            /** A stacked run's strike segments: one per character, across its horizontal advance about its middle. */
            const characterSegments = (run: HTMLElement, band: Band): Segment[] => {
                const found: Segment[] = [];
                const style = getComputedStyle(run);
                const walker = document.createTreeWalker(run, NodeFilter.SHOW_TEXT);

                if (measure) {
                    measure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
                }

                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                    let offset = 0;

                    for (const character of node.textContent ?? "") {
                        range.setStart(node, offset);
                        range.setEnd(node, offset + character.length);
                        offset += character.length;
                        const rect = range.getClientRects()[0];
                        const advance = (measure?.measureText(character).width ?? 0) * zoom;

                        if (rect && advance > 0) {
                            const middle = (rect.left + rect.right) / 2;

                            found.push({ start: middle - advance / 2, end: middle + advance / 2, top: rect.top, height: rect.width, band, joined: false });
                        }
                    }
                }

                return found;
            };

            const placed: Placed[] = [];
            // The underline segments of data-underline-line-band runs, per paragraph, each with its baseline in client px,
            // its shape and colour, and the grid in px its line's thickness rounds to (0: none).
            // Upright: placed by data-decoration-left, about the run's own baseline.
            const lineBands = new Map<Element, { segment: Segment; baseline: number; look: string; grid: number; upright: boolean; eastAsianStart: boolean }[]>();
            // The underline segments of data-underline-line-band runs stacked in columns, per paragraph.
            const columnBands = new Map<Element, Segment[]>();

            // All reads first, so the drawing below does not lay the document out again for each run.
            for (const run of drawn) {
                const host = run.closest(".text-content")?.parentElement;
                const svg = host && hosts.get(host);
                const under = host ? unders.get(host) : undefined;
                const probe = probes.get(fontKey(run));
                const size = parseFloat(run.style.fontSize);
                const lines = run.dataset.printDecoration ?? "";
                const direction = run.closest<HTMLElement>("[data-text-direction]")?.dataset.textDirection;
                const columns = direction === "stackedColumns" || direction === "stackedColumnsRightToLeft";
                // An upright East Asian run in an `eastAsianVertical` or `mongolianVertical` box takes the turned band too.
                const turn: Turn = direction === "vertical270" ? "counterclockwise" : direction === "vertical" || direction === "eastAsianVertical" || direction === "mongolianVertical" ? "clockwise" : "none";

                if (!svg || !probe || !(size > 0)) {
                    fail(run, "no font-size in px or no .text-content around it");
                }

                const style = getComputedStyle(run);
                const band = (offset: number, thickness: number): Band => ({ offset: offset * size, thickness: Math.max(thickness * size, MIN_BAND) });
                // data-decoration-left (a turned line's run placed by its faces' win metrics, #714): its decorations go
                // without the run's `left` and `top`, their baseline that far to the page's right instead.
                const decorationLeft = run.dataset.decorationLeft;
                const placedAt = (found: Segment[]): Segment[] => {
                    if (decorationLeft === undefined) {
                        return found;
                    }

                    const across = parseFloat(decorationLeft) - (parseFloat(run.style.left) || 0);
                    const along = parseFloat(run.style.top) || 0;

                    if (!PX.test(decorationLeft) || turn !== "clockwise") {
                        fail(run, `data-decoration-left="${decorationLeft}" off a line of an eastAsianVertical or mongolianVertical box, or not a length in px`);
                    }

                    for (const segment of found) {
                        segment.top -= across * zoom;
                        segment.start -= along * zoom;
                        segment.end -= along * zoom;
                    }

                    return found;
                };
                const decorations: Decoration[] = [];

                if (lines.includes("underline")) {
                    const offset = em(run, run.style.textUnderlineOffset, "text-underline-offset");
                    const thickness = em(run, run.style.textDecorationThickness, "text-decoration-thickness");
                    const found = columns ? columnSegments(run, band(offset, thickness)) : placedAt(segments(run, band(offset, thickness), turn));
                    const paragraph = run.closest(".text-paragraph");
                    const written = run.getAttribute("data-underline-line-band") ?? "";
                    const [, step = "0"] = written === "" ? [] : (written.match(LINE_GRID) ?? []);
                    const eastAsianStart = run.hasAttribute("data-underline-east-asian-start");
                    const grid = Number(step);

                    if (written !== "" && !(grid > 0)) {
                        fail(run, `data-underline-line-band="${written}", which is neither empty nor a length in px above 0`);
                    }

                    if (paragraph && run.hasAttribute("data-underline-line-band") && columns) {
                        const entries = columnBands.get(paragraph) ?? [];

                        // shortcut: a stacked column takes the shape of its run's own start, as no deck has measured one.
                        for (const segment of found) {
                            segment.eastAsian = eastAsianStart;
                        }

                        entries.push(...found);
                        columnBands.set(paragraph, entries);
                    } else if (paragraph && run.hasAttribute("data-underline-line-band")) {
                        const look = `${run.getAttribute("data-underline") ?? ""}|${style.textDecorationColor}`;
                        const entries = lineBands.get(paragraph) ?? [];

                        for (const segment of found) {
                            entries.push({ segment, baseline: segment.top + segment.height * probe.baseline, look, grid, upright: decorationLeft !== undefined, eastAsianStart });
                        }

                        lineBands.set(paragraph, entries);
                    }

                    const content = run.closest(".text-content")?.getBoundingClientRect();
                    const block = content && (turn === "clockwise" ? -content.right : turn === "counterclockwise" ? content.left : content.top);

                    decorations.push({
                        pieces: pieces(run, "data-underline"),
                        color: style.textDecorationColor,
                        segments: found,
                        ...(grid > 0 ? { grid } : {}),
                        ...(grid > 0 && block !== undefined && !columns ? { block } : {}),
                        ...(run.hasAttribute("data-underline-east-asian") ? { eastAsian: pieces(run, "data-underline-east-asian") } : {}),
                    });
                }

                if (lines.includes("line-through")) {
                    const written = run.dataset.strikeBand ?? "";
                    const [, offset = "", thickness = ""] = written.match(STRIKE_BAND) ?? fail(run, `data-strike-band="${written}", which is not '<offset>em <thickness>em'`);

                    const strikeBand = band(Number(offset), Number(thickness));
                    // data-strike-grid: the grid its band's top lies on from the text block's top.
                    const writtenGrid = run.dataset.strikeGrid;
                    const [, gridStep = ""] = writtenGrid === undefined ? [] : (writtenGrid.match(LINE_GRID) ?? fail(run, `data-strike-grid="${writtenGrid}", which is not a length in px above 0`));
                    const strikeGrid = Number(gridStep);

                    if (writtenGrid !== undefined && !(strikeGrid > 0)) {
                        fail(run, `data-strike-grid="${writtenGrid}", which is not a length in px above 0`);
                    }

                    const content = run.closest(".text-content")?.getBoundingClientRect();
                    const block = content && (turn === "clockwise" ? -content.right : turn === "counterclockwise" ? content.left : content.top);
                    const strike: Decoration = {
                        pieces: pieces(run, "data-strike"),
                        color: style.color,
                        segments: columns ? characterSegments(run, strikeBand) : placedAt(segments(run, strikeBand, turn, run.hasAttribute("data-strike-trim"))),
                        ...(strikeGrid > 0 && block !== undefined && !columns ? { grid: strikeGrid, block } : {}),
                    };

                    // Across each upright character, unturned.
                    if (columns) {
                        placed.push({ run, svg, under, origin: svg.getBoundingClientRect(), turn: "none", baseline: probe.baseline, decorations: [strike] });
                    } else {
                        decorations.push(strike);
                    }
                }

                // data-highlight-band (#819): one stripe filling the band, in the run's background colour, which goes.
                const highlightBand = run.dataset.highlightBand;

                if (highlightBand !== undefined) {
                    const [, offset = "", thickness = ""] = highlightBand.match(STRIKE_BAND) ?? fail(run, `data-highlight-band="${highlightBand}", which is not '<offset>em <thickness>em'`);

                    if (columns || !(Number(thickness) > 0)) {
                        fail(run, `data-highlight-band="${highlightBand}" with a thickness not above 0, or on a line stacked in columns`);
                    }

                    decorations.push({ pieces: [{ kind: "line", top: 0, height: 1, dashes: [] }], color: style.backgroundColor, segments: placedAt(segments(run, band(Number(offset), Number(thickness)), turn)), under: true });
                }

                // A stacked run's underline runs down its columns: turned a quarter clockwise, as a `vertical` run's.
                placed.push({ run, svg, under, origin: svg.getBoundingClientRect(), turn: columns ? "clockwise" : turn, baseline: probe.baseline, decorations });
            }

            flat.remove();
            for (const { probe } of probes.values()) {
                probe.remove();
            }

            // data-underline-line-band: the underlines on one line of a paragraph share one band, their bands averaged by
            // their segments' widths, its thickness rounded to the grid a run states (at least one step). A segment is on
            // a line when it overlaps the line's first one by more than half.
            // Then a segment continues the one before it on its line when both have one shape and colour, sit on one
            // baseline and touch, so a dash pattern or zigzag runs on across runs (pdf-core's `join_line_band`).
            for (const found of lineBands.values()) {
                const lines: (typeof found)[number][][] = [];

                for (const entry of found) {
                    const { segment } = entry;
                    const line = lines.find(([first]) => first && Math.min(first.segment.top + first.segment.height, segment.top + segment.height) - Math.max(first.segment.top, segment.top) > Math.min(first.segment.height, segment.height) / 2);

                    if (line) {
                        line.push(entry);
                    } else {
                        lines.push([entry]);
                    }
                }

                for (const line of lines) {
                    let width = 0;
                    let offset = 0;
                    let thickness = 0;
                    let grid = 0;
                    // A turned line's upright runs underline on the lowest of their baselines, the one furthest toward the
                    // under side (the page's left, the largest across the turned frame), as pdf-core's
                    // `lower_upright_underlines` (#797).
                    let lowest = -Infinity;

                    for (const { baseline, upright } of line) {
                        if (upright) {
                            lowest = Math.max(lowest, baseline);
                        }
                    }

                    for (const entry of line) {
                        if (entry.upright) {
                            entry.segment.top += lowest - entry.baseline;
                            entry.baseline = lowest;
                        }

                        // The line's first run picks its double underlines' shape (#794), as pdf-core's `line_segments`.
                        entry.segment.eastAsian = line[0]?.eastAsianStart ?? false;
                    }

                    for (const { segment, grid: stated } of line) {
                        const { start, end, band } = segment;

                        width += end - start;
                        offset += band.offset * (end - start);
                        thickness += band.thickness * (end - start);
                        grid ||= stated;
                    }

                    const averaged = thickness / width;

                    for (const { segment } of line) {
                        segment.band = { offset: offset / width, thickness: grid ? Math.max(1, Math.round(averaged / grid)) * grid : averaged };
                    }
                }

                let last: (typeof found)[number] | undefined;

                for (const entry of found) {
                    const { segment } = entry;

                    if (last && last.look === entry.look && Math.abs(last.baseline - entry.baseline) < JOIN_PX && Math.abs(segment.start - last.segment.end) < JOIN_PX) {
                        last.segment.end = Math.max(last.segment.end, segment.end);
                        segment.joined = true;
                    } else {
                        last = entry;
                    }
                }
            }

            // data-underline-line-band stacked in columns: the underlines down one column share the band and the baseline of
            // the run with its widest character (the first on a tie), as PowerPoint draws them (#769). A segment is in a
            // column when its middle across lies within half the narrower one's height of the column's first.
            for (const found of columnBands.values()) {
                const columns: { middle: number; height: number; widest: Segment; members: Segment[] }[] = [];

                for (const segment of found) {
                    const middle = segment.top + segment.height / 2;
                    const column = columns.find(c => Math.abs(c.middle - middle) < Math.min(c.height, segment.height) / 2);

                    if (!column) {
                        columns.push({ middle, height: segment.height, widest: segment, members: [segment] });
                        continue;
                    }

                    column.members.push(segment);

                    if ((segment.across ?? 0) > (column.widest.across ?? 0)) {
                        column.widest = segment;
                    }
                }

                for (const { widest, members } of columns) {
                    for (const segment of members) {
                        segment.band = widest.band;
                        segment.across = widest.across;
                    }
                }
            }

            const number = (value: number) => String(Number(value.toFixed(4)));

            for (const { run, svg, under, origin, turn, baseline, decorations } of placed) {
                // The SVG's origin in the segments' axes; a turned run's pieces are drawn in its line's axes, turned back
                // a quarter into the SVG's. The highlight SVG lies where the other does.
                const originStart = turn === "clockwise" ? origin.top : turn === "counterclockwise" ? -origin.top : origin.left;
                const originTop = turn === "clockwise" ? -origin.left : turn === "counterclockwise" ? origin.left : origin.top;
                const layers = new Map<SVGSVGElement, SVGElement>();

                if (run.hasAttribute("data-highlight-band")) {
                    run.style.backgroundColor = "transparent";
                }

                for (const { pieces: ownPieces, color, segments: found, under: below, grid, block, eastAsian } of decorations) {
                    const root = below && under ? under : svg;
                    let layer = layers.get(root);

                    if (!layer) {
                        layer = turn === "none" ? root : document.createElementNS(SVG, "g");

                        if (turn !== "none") {
                            layer.setAttribute("transform", turn === "clockwise" ? "matrix(0 1 -1 0 0 0)" : "matrix(0 -1 1 0 0 0)");
                            root.append(layer);
                        }

                        layers.set(root, layer);
                    }

                    let fill = "";

                    for (const segment of found) {
                        if (segment.joined) {
                            continue;
                        }

                        // The segment in the SVG's CSS px, P its band's top and t its thickness.
                        const start = (segment.start - originStart) / zoom;
                        const end = (segment.end - originStart) / zoom;
                        const at = segment.across === undefined ? (segment.top + segment.height * baseline - originTop) / zoom : (segment.top + segment.height / 2 - originTop) / zoom + segment.across;
                        // On a grid, from the text block's top, the baseline and the band's offset each rounded to it, as
                        // pdf-core's `draw_decoration` (#794, #942).
                        const from = block === undefined ? 0 : (block - originTop) / zoom;
                        const p = grid && block !== undefined ? from + (Math.round((at - from) / grid) + Math.round(segment.band.offset / grid)) * grid : at + segment.band.offset;
                        const t = segment.band.thickness;
                        // On a line starting with East Asian text, its East Asian pieces, rounded down.
                        const down = segment.eastAsian === true && eastAsian !== undefined;
                        const drawnPieces = down ? eastAsian : ownPieces;

                        for (const piece of drawnPieces) {
                            if (piece.kind === "line") {
                                // On a grid, the height rounded to it at the band's thickness on it, as pdf-core's `grid_piece`.
                                const tg = grid ? Math.max(1, Math.round(t / grid)) * grid : t;
                                const steps = (piece.height * tg) / (grid ?? 1);
                                const height = grid ? (down ? Math.max(1, Math.floor(steps + GRID_EPSILON)) : Math.ceil(steps - GRID_EPSILON)) * grid : piece.height * t;
                                const top = grid && !down && piece.top + piece.height >= 1 ? p + (piece.top + piece.height) * tg - height : p + piece.top * tg;
                                const bottom = top + height;
                                const period = piece.dashes.map(length => length * t);
                                // Without a dash pattern, or one with no length, the stripe is whole.
                                const dashed = period.some(length => length > 0);

                                for (let x = start, index = 0; x < end; index++) {
                                    const length = dashed ? (period[index % period.length] ?? 0) : end - start;

                                    if (index % 2 === 0 && length > 0) {
                                        fill += `M${number(x)} ${number(top)}H${number(Math.min(x + length, end))}V${number(bottom)}H${number(x)}Z`;
                                    }

                                    x += length;
                                }
                            } else if (piece.kind === "zigzag") {
                                // pdf-core's zigzag: 45-degree slopes, whole half-waves of `reach` from the top down first.
                                const top = p + piece.top * t;
                                const line = piece.lineInBand ? piece.line * t : piece.line;
                                const reach = Math.max(piece.height * t - line, line);
                                const halves = Math.max(Math.ceil((end - start) / reach), 1);
                                const lower: string[] = [];
                                const upper: string[] = [];

                                for (let index = 0; index <= halves; index++) {
                                    const edge = index % 2 === 0 ? top : top + reach;

                                    lower.push(`${number(start + reach * index)} ${number(edge + line)}`);
                                    upper.push(`${number(start + reach * index)} ${number(edge)}`);
                                }

                                fill += `M${number(start)} ${number(top)}L${lower.join("L")}L${upper.reverse().join("L")}Z`;
                            } else {
                                // Cubic half-waves about the centre line, as many as cover the segment: the first control
                                // point on the half-wave's start, the second at its middle, the amplitude off the line, up first.
                                const centre = p + piece.centre * t;
                                const half = piece.half * t;
                                const path = document.createElementNS(SVG, "path");
                                let d = `M${number(start)} ${number(centre)}`;

                                for (let x = start, index = 0; x < end; x += half, index++) {
                                    const peak = index % 2 === 0 ? centre - piece.amplitude * t : centre + piece.amplitude * t;

                                    d += `C${number(x)} ${number(centre)} ${number(x + half / 2)} ${number(peak)} ${number(x + half)} ${number(centre)}`;
                                }

                                path.setAttribute("d", d);
                                path.setAttribute("fill", "none");
                                path.setAttribute("stroke", color);
                                path.setAttribute("stroke-width", number(piece.stroke));
                                layer.append(path);
                            }
                        }
                    }

                    if (fill) {
                        const path = document.createElementNS(SVG, "path");

                        path.setAttribute("d", fill);
                        path.setAttribute("fill", color);
                        layer.append(path);
                    }
                }

                run.removeAttribute("data-print-decoration");
            }

            for (const svg of [...hosts.values(), ...unders.values()]) {
                if (!svg.childElementCount) {
                    svg.remove();
                }
            }
        }
    }

    // Copies each translucent box's settled text, and the decoration lines drawn after it, into the .print-glyph-shadow
    // the print step wrote into the box, whose filter casts the glyphs' share of the box's shadow from it under the fill
    // (docs/HTML_PROFILE.md, "Glyph shadow"). Last, so the copy has every move above; its links lead nowhere.
    for (const shadow of Array.from(document.querySelectorAll<HTMLElement>(".print-glyph-shadow"))) {
        const content = shadow.parentElement?.querySelector(":scope > .text-content");
        let next = content ?? null;

        while (next) {
            if (next === content || (next instanceof SVGSVGElement && !next.classList.contains("shape-svg"))) {
                shadow.append(next.cloneNode(true));
            }

            next = next.nextElementSibling;
        }

        for (const link of Array.from(shadow.querySelectorAll("a[href]"))) {
            link.removeAttribute("href");
        }
    }

    // The names of the images that did not decode.
    const failed: string[] = [];

    for (const image of Array.from(document.images)) {
        if (image.naturalWidth === 0 || image.naturalHeight === 0) {
            failed.push(image.alt || image.closest<HTMLElement>("[data-object-name]")?.dataset.objectName || "unnamed image");
        }
    }

    return failed;

    /** Resolves once `image` has loaded or failed. */
    function settled(image: HTMLImageElement): Promise<void> {
        if (image.complete) {
            return Promise.resolve();
        }

        return new Promise<void>(resolve => {
            image.addEventListener("load", () => resolve(), { once: true });
            image.addEventListener("error", () => resolve(), { once: true });
        });
    }
}

/** The Title (from <title>) and the other document properties from the meta tags, as the WASM reader reads them. */
function documentInfo(): DocumentInfo {
    const meta = (name: string) => document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content;

    return {
        Title: document.title,
        Author: meta("author"),
        Subject: meta("description"),
        Company: meta("pdflapas-company"),
        Revision: meta("pdflapas-revision"),
        Keywords: meta("keywords"),
        Creator: meta("pdflapas-creator"),
        Producer: meta("pdflapas-producer"),
        CreationDate: meta("pdflapas-creation-date"),
        ModDate: meta("pdflapas-modification-date"),
    };
}

/** Points each external link at `placeholder` and its index (see `withLinkUris`), and returns the links' URLs and objects. */
function placeLinkPlaceholders(placeholder: string): { href: string; object: string }[] {
    const links: { href: string; object: string }[] = [];

    for (const [index, link] of Array.from(document.querySelectorAll('a[href]:not([href^="#"])')).entries()) {
        const href = link.getAttribute("href") ?? "";

        link.setAttribute("href", `${placeholder}${index}`);
        const slide = link.closest(".slide-container")?.id.replace(/^slide-/, "") ?? "?";
        const name = link.closest<HTMLElement>("[data-object-name]")?.dataset.objectName;

        links.push({ href, object: name === undefined ? `an object on slide ${slide}` : `'${name}' on slide ${slide}` });
    }

    return links;
}

/** Each line of each `data-pdf-comment`, with its object's box as fractions of its slide container (see withPdfComments). */
function pdfComments(): PdfComment[] {
    const comments: PdfComment[] = [];

    for (const [page, slide] of Array.from(document.querySelectorAll(".slide-container")).entries()) {
        const frame = slide.getBoundingClientRect();

        for (const element of Array.from(slide.querySelectorAll<HTMLElement>(".slide-element[data-pdf-comment]"))) {
            const box = element.getBoundingClientRect();

            for (const text of (element.dataset.pdfComment ?? "").split("\n")) {
                comments.push({
                    page,
                    text,
                    left: (box.left - frame.left) / frame.width,
                    top: (box.top - frame.top) / frame.height,
                    right: (box.right - frame.left) / frame.width,
                    bottom: (box.bottom - frame.top) / frame.height,
                });
            }
        }
    }

    return comments;
}

/**
 * The run faces Chromium has no font for, with the objects asking for them and the face drawn instead. A family is
 * available when putting it before a generic family changes a sample's width against that generic alone (two generics
 * of different widths, so a font as wide as one of them still counts). Fontconfig's metric aliases (Arial -> Liberation
 * Sans, Calibri -> Carlito) count as the face: Chromium draws them for it. The width checks run once per distinct
 * font-family list; per run it reads the inline style. `document.fonts.check()` cannot tell: it is true for any
 * family that is not a web font.
 */
function missingFonts(): MissingFont[] {
    const sample = "mmmmmmmmmmlli WQ@#0";
    const context = document.createElement("canvas").getContext("2d");

    if (!context) {
        throw new Error("Cannot check the deck's fonts: this Chromium build has no 2D canvas");
    }

    const width = (fontFamily: string) => {
        context.font = `16px ${fontFamily}`;

        return context.measureText(sample).width;
    };
    const generics = ["monospace", "serif"].map(generic => ({ generic, alone: width(generic) }));
    // Chromium serializes a family as an identifier when it is one, else as a string with `"` and `\` escaped.
    const unquote = (family: string) => (family.startsWith('"') ? family.slice(1, -1).replace(/\\(.)/g, "$1") : family);
    // An embedded face (an @font-face rule, docs/HTML_PROFILE.md) is available though its subset may lack the sample.
    const embedded = new Set<string>();

    // `as`: a FontFaceSet is iterable, but the package's declaration build has no DOM iterable lib.
    for (const font of document.fonts as unknown as Iterable<FontFace>) {
        if (font.status === "loaded") {
            embedded.add(unquote(font.family).toLowerCase());
        }
    }

    const available = (family: string) => embedded.has(unquote(family).toLowerCase()) || generics.some(({ generic, alone }) => width(`${family}, ${generic}`) !== alone);
    // A font-family list -> its missing first face and the family drawn instead, or null when the face is available.
    const lists = new Map<string, { face: string; usedFace: string | undefined } | null>();
    const missing = new Map<string, { usedFace: string | undefined; objects: Set<string> }>();

    for (const run of Array.from(document.querySelectorAll<HTMLElement>(".text-run"))) {
        const list = run.style.fontFamily;

        if (!list) {
            continue;
        } // Out-of-profile HTML; the profile gives every run a face.

        if (!lists.has(list)) {
            const [face = "", ...fallbacks] = (list.match(/"(?:[^"\\]|\\.)*"|[^,\s][^,]*/g) ?? []).map(family => family.trim());
            const used = available(face) ? null : (fallbacks.find(family => available(family)) ?? "");

            lists.set(list, used === null ? null : { face: unquote(face), usedFace: used ? unquote(used) : undefined });
        }

        const found = lists.get(list);

        if (!found) {
            continue;
        }

        const entry = missing.get(found.face) ?? { usedFace: found.usedFace, objects: new Set<string>() };

        missing.set(found.face, entry);
        const object = run.closest<HTMLElement>(".slide-element");
        const slide = run.closest(".slide-container")?.id.replace(/^slide-/, "") ?? "?";
        const index = object?.parentElement ? Array.prototype.indexOf.call(object.parentElement.children, object) : -1;

        entry.objects.add(object?.dataset.objectName === undefined ? `slide ${slide} #${index}` : `slide ${slide} '${object.dataset.objectName}'`);
    }

    return Array.from(missing, ([face, { usedFace, objects }]) => ({ face, objects: [...objects].sort(), ...(usedFace ? { usedFace } : {}) }));
}
