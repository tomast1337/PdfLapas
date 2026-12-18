/**
 * Chromium-only declarations derived from values the PdfLapas HTML profile states once (docs/HTML_PROFILE.md,
 * "Renderer workarounds"), written into the document just before printing so they stay out of `toHtml()`.
 *
 * Every step reads attributes and raw `style` text, never layout, so this is a pure string transform: parse5
 * finds the elements, and each change is spliced into the original string at its source offsets, so every
 * byte the print step does not change stays as it was. HTML outside the profile comes back unchanged.
 */
import { applySourceEdits, degreesToRadians, isProfileDocument, LAYOUT_UNITS_PER_PX, MAX_ELEMENT_DEPTH, parseWithinDepth, type SourceEdit } from "@pdflapas/model";
import { type DefaultTreeAdapterTypes, defaultTreeAdapter, parse } from "parse5";

type Element = DefaultTreeAdapterTypes.Element;
type Parent = DefaultTreeAdapterTypes.ParentNode;

// Lengths are read from the raw `style` attribute: the CSSOM serializes them to 6 significant digits.
const LINE_HEIGHT = /(?:^|; )line-height: ([^;]+)px;/;
const LEFT = /(?:^|; )left: ([^;]+)px;/;
const TOP = /(?:^|; )top: ([^;]+)px;/;
const WIDTH = /(?:^|; )width: ([^;]+)px;/;
const HEIGHT = /(?:^|; )height: ([^;]+)px;/;
const ROTATE = /rotate\(([^)]+)deg\)/;
const SIDEWAYS = /(?:^|; )text-orientation: sideways;/;
const BORDER_WIDTH = /(?:^|; )border-(top|right|bottom|left): ([^ ;]+)px /g;
const ABSOLUTE = /(?:^|; )position: absolute;/;
/** Intervals of the table a translucent box's glyph shadow maps the fill's share to its opacity with (feFuncA). */
const GLYPH_SHADOW_TABLE_STEPS = 64;
// The separators of an SVG stroke-dasharray list: commas and/or whitespace.
const DASH_SEPARATOR = /\s*,\s*|\s+/;
// An inner shadow as render/style.ts applyShadow writes it on a box.
const INSET_SHADOW = /(?:^|; )box-shadow: inset ([^;]+);/;
// An outer shadow and a fill as render/style.ts applyObjectStyle writes them on a box.
const OUTER_BOX_SHADOW = /(?:^|; )box-shadow: (?!inset )/;
const BACKGROUND_COLOR = /(?:^|; )background-color: ([^;]+);/;
// An outer shadow's offset, blur and color as render/style.ts applyObjectStyle writes them.
const OUTER_BOX_SHADOW_VALUE = /(?:^|; )box-shadow: (?!inset )([^ ;]+)px ([^ ;]+)px ([^ ;]+)px ([^;]+);/;
// A shape's outer shadow as render/shape.ts writes it on its svg.shape-svg.
const DROP_SHADOW_VALUE = /(?:^|; )filter: drop-shadow\(([^ ;]+)px ([^ ;]+)px ([^ ;]+)px ([^;]+)\);/;
// The colors colorToCSS writes: #RRGGBB, and rgba() whose alpha is a JavaScript number string.
const HEX_COLOR = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i;
const RGBA_COLOR = /^rgba\((\d+), (\d+), (\d+), ([^)]+)\)$/;
// A box's line as render/style.ts applyLine writes it: color, width, style.
const TEXT_BORDER = /(?:^|; )border-color: ([^;]+); border-width: ([^;]+)px; border-style: ([^;]+);/;
// The face and its fallback faces as the profile writes them: CSS strings, `\` and `"` escaped; group 2 is the face, group 3 its fallback faces.
const FONT_FAMILY = /((?:^|; )font-family: "((?:[^"\\]|\\.)*)")((?:, "(?:[^"\\]|\\.)*")*)/;
// A run's underline and strike, its decoration style and thickness, as render/text.ts writes them.
const UNDERLINE_AND_STRIKE = /(?:^|; )text-decoration-line: underline line-through;/;
// A run's decoration lines, and an underline band stated in em (render/text.ts writes it from the target's rules).
const DECORATION_LINE = /((?:^|; )text-decoration-line: )([^;]+);/;
const UNDERLINE_OFFSET_EM = /(?:^|; )text-underline-offset: [^;]+em;/;
const DECORATION_STYLE = /((?:^|; )text-decoration-style: )[^;]+;/;
const DECORATION_THICKNESS = /(?:^|; )text-decoration-thickness: ([^;]+);/;
// U+2011 NON-BREAKING HYPHEN or U+2060 WORD JOINER in a run's source text, literal or as a character reference.
const NO_BREAK_CHARACTER = /(\u2011|&#(?:8209|x2011);)|\u2060|&#(?:8288|x2060);/gi;
// U+2060 WORD JOINER, hidden: it keeps its no-break, but Chromium writes no hidden text into the PDF, where pdftotext
// and copied text would carry a character the deck does not have.
const HIDDEN_JOINER = '<span style="visibility: hidden;">\u2060</span>';
// The joiner after a drawn U+2011, marked so the line start faces (prepareForPrint) count U+2011 as the one code point
// the profile's text holds.
const HYPHEN_JOINER = '<span style="visibility: hidden;" data-hyphen-joiner="">\u2060</span>';
// What each data-non-breaking-hyphen value draws U+2011 as: U+002D (the face's hyphen-minus) or U+2010 (its hyphen, or
// the first fallback face's), then a word joiner, which keeps U+2011's no-break after it.
const NON_BREAKING_HYPHEN_DRAWN: ReadonlyMap<string, string> = new Map([
    ["hyphen-minus", `-${HYPHEN_JOINER}`],
    ["hyphen", `\u2010${HYPHEN_JOINER}`],
]);
// The payload of a `src="data:…"` attribute. Inlined images make up most of a large deck's HTML, and no print
// step reads or writes them. It stops at `<` too, so text that only looks like one never spans markup.
const DATA_URI_PAYLOAD = /(\ssrc="data:[^,"<]*,)[^"<]*/g;
// A piece of a word span's `data-pieces`: its code points, then its letter-spacing in px as a CSS number.
const PIECE = /^([1-9]\d*):(-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)$/;
// One code point of source text, or a character reference standing for one.
const SOURCE_CODE_POINT = /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);|[\s\S]/giu;
// Calibri and Cambria name their metric-compatible faces first, as the WASM renderer's family_stack does
// (crates/pdf-core/src/text/font.rs), so lines wrap as in PowerPoint where the Office fonts are missing. Noto Sans
// comes last for Calibri because LibreOffice draws Calibri in it on a machine without Carlito.
const CALIBRI_FALLBACK = '"Noto Sans", Arial, "Liberation Sans", sans-serif';
const SANS_FALLBACK = 'Arial, "Liberation Sans", sans-serif';

/**
 * The metric-compatible face the print step names first after `face`: Carlito for every Calibri face, Caladea for every
 * Cambria face. Text drawn in it is drawn as intended, so it is not a missing font (PptxGenJS writes Calibri and the
 * theme's Calibri Light by default).
 */
export function metricSubstitute(face: string): { kind: "substitute"; face: "Carlito" | "Caladea" } | { kind: "none" } {
    const lower = face.toLowerCase();

    if (lower.startsWith("calibri")) {
        return { kind: "substitute", face: "Carlito" };
    }

    return lower.startsWith("cambria") ? { kind: "substitute", face: "Caladea" } : { kind: "none" };
}

/**
 * Print zoom: Chromium paints every text baseline and SVG root on a whole CSS px, so text sits up to 1 px above
 * LibreOffice's fractional baselines (#49). The printed document is laid out at this zoom and `page.pdf()` scales
 * it back by its inverse, so the snap step becomes 1 / PRINT_ZOOM px. 8 is the largest power of two whose
 * inverse is within Chromium's smallest pdf scale (0.1); a power of two keeps the scale exact in binary.
 */
export const PRINT_ZOOM = 8;

// A viewport-percentage length (vw, vh, vi, vb, vmin, vmax, each also with an s, l or d prefix), as CSS writes it.
const VIEWPORT_UNIT = /\d[sld]?v(?:[whib]|min|max)\b/i;
// A data: URL's base64 payload, which the search skips: its letters and digits spell lookalikes such as "8dvb/" (#958).
const BASE64_PAYLOAD = /;base64,[A-Za-z0-9+/=]*/gi;

/**
 * The zoom `printHtml(html)` lays `html` out at, which `page.pdf()` scales back by its inverse: PRINT_ZOOM, or 1 for a
 * document outside the profile that names a viewport unit, which Chromium resolves against the zoomed viewport, so a
 * zoom would make it PRINT_ZOOM times too large (#913). The document's other boxes then snap to whole px, as Chromium
 * prints them unzoomed.
 */
// shortcut: a text search, so a viewport unit only inside a base64 data: stylesheet is missed and a lookalike in text or
// a non-base64 payload turns the zoom off; parse the stylesheets if either shows up.
export function printZoom(html: string): number {
    return isProfileDocument(html) || !VIEWPORT_UNIT.test(html.replace(BASE64_PAYLOAD, ";base64,")) ? PRINT_ZOOM : 1;
}

const isElement = (node: DefaultTreeAdapterTypes.ChildNode | Parent): node is Element => "tagName" in node;
const attribute = (element: Element, name: string) => element.attrs.find(attr => attr.name === name)?.value;
const classes = (element: Element) => (attribute(element, "class") ?? "").split(/\s+/).filter(Boolean);
const hasClass = (element: Element, name: string) => classes(element).includes(name);
const parentElement = ({ parentNode }: Element) => (parentNode && isElement(parentNode) ? parentNode : undefined);
// A double-quoted attribute value, escaped as the HTML serializer does.
const quoted = (value: string) => `"${value.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"`;

function* descendants(node: Parent): Generator<Element> {
    for (const child of node.childNodes) {
        if (!isElement(child)) {
            continue;
        }

        yield child;
        yield* descendants(child);
    }
}

/** The data-object-name of the slide object that holds `element`. */
function objectName(element: Element): string {
    let named: Element | undefined = element;

    while (named && attribute(named, "data-object-name") === undefined) {
        named = parentElement(named);
    }

    return (named && attribute(named, "data-object-name")) ?? "unnamed object";
}

function number(element: Element, value: string | undefined, what: string): number {
    const parsed = Number(value);

    if (value !== undefined && Number.isFinite(parsed)) {
        return parsed;
    }

    const first = classes(element)[0];

    throw new Error(`Cannot print '${objectName(element)}': its ${first ? `.${first}` : `<${element.tagName}>`} has no ${what} (PdfLapas HTML profile)`);
}

const px = (element: Element, pattern: RegExp, property: string) => number(element, attribute(element, "style")?.match(pattern)?.[1], `'${property}: <number>px' in its style attribute`);
// 1e-4 px is far below Chromium's 1/64 px layout unit; it drops float noise from inch conversions.
const fraction = (value: number) => Math.round((value - Math.round(value)) * 1e4) / 1e4;
const local = (value: number) => Number(value.toFixed(4)) || 0;

/** Sets attribute `name` to `value`: replaces it where it is written, or adds it right after the tag name. */
function setAttribute(element: Element, name: string, value: string): SourceEdit {
    const at = element.sourceCodeLocation?.attrs?.[name];

    if (at) {
        return { start: at.startOffset, end: at.endOffset, text: `${name}=${quoted(value)}` };
    }

    const tag = element.sourceCodeLocation?.startTag;

    // Only elements the parser invented (an implied <tbody>) have no location, and none of them is edited.
    if (!tag) {
        throw new Error(`Cannot print: <${element.tagName}> must be written out in the document`);
    }

    // Right after the tag name, so a self-closed `<path … />` stays well formed.
    const start = tag.startOffset + 1 + element.tagName.length;

    return { start, end: start, text: ` ${name}=${quoted(value)}` };
}

/** Appends `declarations` to the element's style; later declarations win, as the CSSOM setters made them. */
function addStyle(element: Element, declarations: string): SourceEdit {
    const style = (attribute(element, "style") ?? "").trim();

    return setAttribute(element, "style", style ? `${style}${style.endsWith(";") ? "" : ";"} ${declarations}` : declarations);
}

/**
 * `html` as Puppeteer prints it: the document with the print workarounds written in. Open the result in a
 * browser to see what Chromium prints. It is for Chromium only: the declarations it adds are outside the
 * profile, so the WASM renderer, which needs none of them, rejects it, and it is laid out at PRINT_ZOOM times the
 * deck size, which `page.pdf()` scales back (a browser shows it at 1 / PRINT_ZOOM page zoom). The same input always
 * gives the same output. The document must write out its `<html>` start tag, which carries the zoom; a document
 * outside the profile carries it on its `<body>` when it writes that out, which leaves its @page box unzoomed, and is
 * not zoomed at all when it names a viewport unit (`printZoom`).
 * @deprecated Still supported, but prefer `toHtml()` for the document to read and `WasmRenderer.render` from
 * `@pdflapas/wasm` for the PDF: neither needs print workarounds. Use it only to see what `PuppeteerPdfRenderer` prints.
 * See docs/MIGRATION.md.
 */
export function printHtml(html: string): string {
    // parse5 tokenizes every character, so parse the document with data: URI payloads emptied (about 30 ms per MB
    // of payload otherwise) and put them back afterwards, in order: no edit below writes a src attribute.
    const payloads: string[] = [];
    let masked = html.replace(DATA_URI_PAYLOAD, (uri: string, head: string) => {
        payloads.push(uri.slice(head.length));

        return head;
    });

    // A word span with `data-pieces` (docs/HTML_PROFILE.md, Text) becomes a word span per piece, side by side, each with
    // its own letter-spacing and the piece's source text: CSS has one letter-spacing per element. A separate pass, as
    // every edit below reads the expanded document.
    // shortcut: Chromium prints each piece as a text object of its own (CSS has no per-glyph offset), where WASM and
    // PDFKit draw a line's pieces in one, so pdftotext splits words drawn twice (a shadow), right to left or beside a
    // superscript; upgrade if Chromium gets a way to place glyphs inside one text fragment (#773).
    if (masked.includes(" data-pieces=")) {
        const pieceEdits: SourceEdit[] = [];
        const expanding = parseWithinDepth(defaultTreeAdapter, treeAdapter => parse(masked, { sourceCodeLocationInfo: true, treeAdapter }), "document");

        if (expanding.kind === "too-deep") {
            throw new Error(`Cannot print: the HTML's elements nest deeper than ${MAX_ELEMENT_DEPTH} levels (toHtml() nests about a dozen); flatten the markup`);
        }

        for (const element of descendants(expanding.root)) {
            const pieces = attribute(element, "data-pieces");

            if (pieces === undefined) {
                continue;
            }

            const [text, ...others] = element.childNodes;
            const at = element.sourceCodeLocation;
            const textAt = text?.nodeName === "#text" ? text.sourceCodeLocation : undefined;

            if (element.tagName !== "span" || others.length || !at || !textAt) {
                throw new Error(`Cannot print '${objectName(element)}': data-pieces is on a <${element.tagName}> that is not a word span holding only its text (PdfLapas HTML profile)`);
            }

            // The word's source text a code point or a character reference at a time, as the pieces count them.
            const units = masked.slice(textAt.startOffset, textAt.endOffset).match(SOURCE_CODE_POINT) ?? [];
            let expanded = "";
            let next = 0;

            for (const piece of pieces.split(" ")) {
                const match = PIECE.exec(piece);
                const count = Number(match?.[1]);

                if (!match || next + count > units.length) {
                    throw new Error(`Cannot print '${objectName(element)}': data-pieces "${pieces}" is not a list of <code points>:<letter-spacing> covering its word's ${units.length} code points (PdfLapas HTML profile)`);
                }

                expanded += `<span style="letter-spacing: ${match[2]}px;">${units.slice(next, next + count).join("")}</span>`;
                next += count;
            }

            if (next !== units.length) {
                throw new Error(`Cannot print '${objectName(element)}': data-pieces "${pieces}" covers ${next} of its word's ${units.length} code points (PdfLapas HTML profile)`);
            }

            pieceEdits.push({ start: at.startOffset, end: at.endOffset, text: expanded });
        }

        masked = applySourceEdits(masked, pieceEdits);
    }

    const edits: SourceEdit[] = [];
    // Numbers the glyph shadows' filters, in document order.
    let glyphShadows = 0;
    const parsed = parseWithinDepth(defaultTreeAdapter, treeAdapter => parse(masked, { sourceCodeLocationInfo: true, treeAdapter }), "document");

    if (parsed.kind === "too-deep") {
        throw new Error(`Cannot print: the HTML's elements nest deeper than ${MAX_ELEMENT_DEPTH} levels (toHtml() nests about a dozen); flatten the markup`);
    }

    // The element the print zoom goes on: <html> in a profile document; in any other <body>, when written out, so the
    // page context, which inherits from the root, is not zoomed: Chromium would multiply its @page margins and margin
    // boxes by PRINT_ZOOM, and drop an @page rule (its size too) whose margins then leave no room on the page. None in
    // a document that printZoom leaves unzoomed.
    let zoomed = printZoom(html) === PRINT_ZOOM ? "html" : undefined;

    if (zoomed && !isProfileDocument(masked)) {
        for (const element of descendants(parsed.root)) {
            if (element.tagName === "body") {
                zoomed = element.sourceCodeLocation?.startTag ? "body" : "html";
                break;
            }
        }
    }

    for (const element of descendants(parsed.root)) {
        if (hasClass(element, "slide-element")) {
            // Inner shadow: the profile draws one only on a picture, over it and inside its frame. Chromium paints an inset
            // box-shadow under the box's content, where the <img> hides it, so the shadow moves onto an empty box laid over
            // the frame. On any other box it would be drawn where the WASM renderer draws none ("inner shadow not rendered"):
            // addShape and addText reject it, so only hand-written HTML gets here, and it fails.
            const shadow = attribute(element, "style")?.match(INSET_SHADOW)?.[1];

            if (shadow !== undefined) {
                if (!hasClass(element, "slide-image")) {
                    throw new Error(`Cannot print '${objectName(element)}': its box-shadow is inset, and the profile draws an inner shadow only on a .slide-image; remove the shadow or make it an outer one (PdfLapas HTML profile)`);
                }

                const end = element.sourceCodeLocation?.endTag;

                if (!end) {
                    throw new Error(`Cannot print '${objectName(element)}': its .slide-image must be written out with an end tag`);
                }

                const overlay = `<div style="position: absolute; inset: 0; border-radius: inherit; box-shadow: inset ${shadow}; pointer-events: none;"></div>`;

                edits.push(addStyle(element, "box-shadow: none;"), { start: end.startOffset, end: end.startOffset, text: overlay });
            }
        }

        if (element.tagName === zoomed) {
            edits.push(addStyle(element, `zoom: ${PRINT_ZOOM};`));
        } else if (hasClass(element, "slide-container")) {
            // Size containment makes the page monolithic: otherwise Chromium moves a line whose box crosses the page's end
            // onto the next page, the next slide's, where the slide's clip hides it (#966). The size is set, so it moves nothing.
            edits.push(addStyle(element, "contain: size;"));
        } else if (hasClass(element, "text-run") || hasClass(element, "text-bullet")) {
            // text-shadow has no inset form either: Chromium would draw a run's inner shadow outside its glyphs.
            if (attribute(element, "data-shadow-inset") !== undefined) {
                throw new Error(
                    `Cannot print '${objectName(element)}': a .text-run has data-shadow-inset, and the profile draws an inner shadow only on a .slide-image (text-shadow has no inset form); remove data-shadow-inset or the run's shadow (PdfLapas HTML profile)`,
                );
            }

            // Font fallback: Chromium does not apply LibreOffice's Microsoft-font substitutions to an unknown
            // single-family declaration. Keep the face first, then the metric-compatible sans fallback the
            // fixtures use. Written into the document, so the font loading Puppeteer awaits sees the final families.
            let style = attribute(element, "style") ?? "";
            const face = style.match(FONT_FAMILY)?.[2]?.toLowerCase();

            // A bullet takes its first run's font; one without runs has none.
            if (face === undefined) {
                continue;
            }

            const substitute = metricSubstitute(face);
            const fallback = substitute.kind === "substitute" && substitute.face === "Carlito" ? CALIBRI_FALLBACK : SANS_FALLBACK;

            // Underline and strike stated in em: prepareForPrint draws them from the profile's geometry (Renderer workarounds),
            // so Chromium draws none. data-print-decoration keeps the lines for that stage; a run whose band is the font's
            // keeps Chromium's decorations, below.
            const lines = style.match(DECORATION_LINE)?.[2];

            if (lines && lines !== "none") {
                const underline = !lines.includes("underline") || UNDERLINE_OFFSET_EM.test(style);
                const strike = !lines.includes("line-through") || attribute(element, "data-strike-band") !== undefined;

                if (underline && strike) {
                    style = style.replace(DECORATION_LINE, "$1none;");
                    edits.push(setAttribute(element, "data-print-decoration", lines));
                }
            }

            // Underline and strike: CSS gives every line of one box its text-decoration-color, which the profile gives the
            // underline alone; PowerPoint draws the strike in the text colour (OOXML's <a:uFill> is the underline's) and
            // solid unless double. The strike moves to a span around the run's content, whose line-through takes
            // currentColor, and the run keeps the underline in its own colour and style (#470).
            if (UNDERLINE_AND_STRIKE.test(style)) {
                const doubleStrike = attribute(element, "data-double-strike") !== undefined;
                const underlineStyle = attribute(element, "data-underline-style");
                const thickness = style.match(DECORATION_THICKNESS)?.[1];
                const tag = element.sourceCodeLocation?.startTag;
                const end = element.sourceCodeLocation?.endTag;

                if (!tag || !end) {
                    throw new Error(`Cannot print '${objectName(element)}': its .text-run must be written out with an end tag`);
                }

                const strike = `text-decoration-line: line-through; text-decoration-style: ${doubleStrike ? "double" : "solid"};${thickness ? ` text-decoration-thickness: ${thickness};` : ""}`;

                style = style.replace("text-decoration-line: underline line-through;", "text-decoration-line: underline;");
                // A double strike wrote `double` over the underline's style, which data-underline-style keeps.
                style = doubleStrike && underlineStyle ? style.replace(DECORATION_STYLE, `$1${underlineStyle};`) : style;
                // The start tag's closing `>`, not the content's first offset, so a hyphen edit there keeps its own start.
                edits.push({ start: tag.endOffset - 1, end: tag.endOffset, text: `><span style="${strike}">` }, { start: end.startOffset, end: end.startOffset, text: "</span>" });
            }

            // The metric-compatible face goes right after the face, before the run's fallback faces, which would
            // otherwise draw every character Calibri lacks on the machine.
            const metricFace = substitute.kind === "none" ? "" : `, "${substitute.face}"`;

            edits.push(setAttribute(element, "style", style.replace(FONT_FAMILY, `$1${metricFace}$3, ${fallback}`)));
            // data-non-breaking-hyphen: Chromium picks a face by the character, so it would draw U+2011 in a fallback face
            // where the run's face lacks it; it draws the U+002D or U+2010 the HTML says. No break opportunity is added.
            edits.push(...noBreakEdits(element, masked, NON_BREAKING_HYPHEN_DRAWN.get(attribute(element, "data-non-breaking-hyphen") ?? "")));
        } else if (hasClass(element, "text-paragraph")) {
            // Line box: the paragraph's 0px-font strut (stylesheet) puts the baseline about the middle of `line-height`
            // (the strut baseline below); moving the paragraph puts it at data-line-baseline, where LibreOffice puts it. A
            // turned box's lines stack across the page, so the paragraph moves left (`vertical`, `eastAsianVertical` and
            // `mongolianVertical`, whose Latin glyphs turn clockwise) or right (`vertical270`) by the same amount (#654).
            // With East Asian text (`text-orientation: mixed`) `eastAsianVertical` and `mongolianVertical` stay: Chromium
            // centres each glyph's em box on the line, as PowerPoint does there (#714).
            // shortcut: stacked text keeps the centred baseline; its upright columns have no alphabetic baseline to move.
            const content = parentElement(element);
            const box = content && parentElement(content);
            const direction = box && attribute(box, "data-text-direction");
            const sideways = content !== undefined && SIDEWAYS.test(attribute(content, "style") ?? "");

            if (!content || !box || !hasClass(content, "text-content") || !(direction === "horizontal" || direction === "vertical" || direction === "vertical270" || ((direction === "eastAsianVertical" || direction === "mongolianVertical") && sideways))) {
                continue;
            }

            const height = px(element, LINE_HEIGHT, "line-height");
            const exact = number(element, attribute(element, "data-line-baseline"), "numeric data-line-baseline");
            // On a baseline grid (data-baseline-grid) the baseline as a line whose top is on it puts it; the print step
            // moves each line whose top is off it (puppeteerPdf.ts).
            const gridValue = attribute(element, "data-baseline-grid");
            const grid = gridValue === undefined ? 0 : number(element, gridValue.match(/^(.+)px$/)?.[1], "data-baseline-grid of '<number>px'");

            if (grid < 0 || (gridValue !== undefined && !grid)) {
                throw new Error(`Cannot print '${objectName(element)}': its .text-paragraph has data-baseline-grid ${JSON.stringify(gridValue)}, not a px length above 0 (PdfLapas HTML profile)`);
            }

            // A half step rounds up; 1/1,000 step of slack for the float noise of a baseline exactly on one (#826).
            const baseline = grid > 0 ? Math.round(exact / grid + 1e-3) * grid : exact;
            // Strut baseline: Chromium puts the 0px-font strut's baseline its half-leading below the line top, that is half the
            // line height in its 1/64 px layout unit floored to a whole px of the zoomed layout (Blink FontHeight::AddLeading
            // floors the half-leading), then paints the baseline at the nearest device px. Measured on 80 Arial text boxes and
            // cells (6-18pt, fractional y): a 9.6px line puts the baseline 0.398 device px above the line's middle, 11.2px 0.797,
            // 12.8px 0.203, and every painted baseline is that layout baseline rounded. Moving by the centre instead printed
            // baselines 0.049pt high on average (sd 0.04, up to 0.12pt).
            // 1e-6 keeps float noise in `height x PRINT_ZOOM` from flooring a whole layout unit away.
            const strutBaseline = Math.floor(Math.floor(height * PRINT_ZOOM * LAYOUT_UNITS_PER_PX + 1e-6) / (2 * LAYOUT_UNITS_PER_PX)) / PRINT_ZOOM;

            const shift = baseline - strutBaseline;

            edits.push(addStyle(element, `position: relative; ${direction === "horizontal" ? `top: ${shift}` : `left: ${direction === "vertical270" ? shift : -shift}`}px;`));
        } else if (hasClass(element, "slide-text")) {
            // Text outline: DrawingML centres a text box's line on its edge and measures the inset from the edge;
            // a CSS border lies inside the box and pushes the text in by its width. An outline moves nothing.
            const style = attribute(element, "style") ?? "";
            const border = style.match(TEXT_BORDER);
            const background = style.match(BACKGROUND_COLOR)?.[1];
            const shadow = style.match(OUTER_BOX_SHADOW_VALUE);
            const fill = background?.match(RGBA_COLOR);
            let declarations = "";

            // A shaped box's shadow and fill are its svg's: drop-shadow() and the first color a geometry fills with.
            let shaped: Element | undefined;
            let shapeFill: string | undefined;

            for (const child of element.childNodes) {
                if (isElement(child) && child.tagName === "svg" && hasClass(child, "shape-svg")) {
                    shaped = child;
                    break;
                }
            }

            for (const geometry of shaped ? descendants(shaped) : []) {
                const color = attribute(geometry, "fill");

                if (color !== undefined && (HEX_COLOR.test(color) || RGBA_COLOR.test(color))) {
                    shapeFill = color;
                    break;
                }
            }

            const cast = shaped ? attribute(shaped, "style")?.match(DROP_SHADOW_VALUE) : shadow;
            const translucent = shaped ? shapeFill?.match(RGBA_COLOR) : fill;
            let inserted = "";

            if (cast && translucent) {
                const [, x = "", y = "", blur = "", color = ""] = cast;
                const hex = HEX_COLOR.exec(color);
                const rgba = RGBA_COLOR.exec(color);
                const channels = hex ? hex.slice(1, 4).map(channel => parseInt(channel, 16)) : rgba ? rgba.slice(1, 4).map(Number) : undefined;

                if (!channels) {
                    throw new Error(`Cannot print '${objectName(element)}': its ${shaped ? "drop-shadow()" : "box-shadow"} color ${JSON.stringify(color)} is neither #RRGGBB nor rgba(r, g, b, a) (PdfLapas HTML profile)`);
                }

                const opacity = Number(rgba?.[4] ?? 1);
                const alpha = Number(translucent[4]);

                // Translucent shadow: the profile casts a text box's shadow from what it draws, under it, so a fill of alpha a
                // casts its share at a times the shadow's opacity s, which also shows through the fill; Chromium casts the whole
                // box at full strength and hides it under the box (#626). Scale it, and lay the fill and its share inside the
                // box under the content: an isolated layer behind the runs, clipped to the box, holding a box one width to the
                // left whose box-shadow, moved back by that width, falls inside at the shadow's offset and blur (#639). A
                // shape's drop-shadow() already casts its fill's share so.
                if (!shaped) {
                    const share = `rgba(${channels.join(", ")}, ${opacity * alpha})`;
                    const width = px(element, WIDTH, "width");

                    inserted = `<div style="position: absolute; inset: 0; z-index: -1; overflow: hidden; border-radius: inherit; pointer-events: none;"><div style="position: absolute; top: 0px; right: 100%; width: 100%; height: 100%; box-shadow: ${width + Number(x)}px ${y}px ${blur}px ${share};"></div><div style="position: absolute; inset: 0; background-color: ${background};"></div></div>`;
                    declarations += ` box-shadow: ${x}px ${y}px ${blur}px ${share}; background-color: transparent; isolation: isolate;`;
                }

                // Glyph shadow under a translucent fill: the glyphs' share of the shadow lies under the fill, which tints it,
                // and past the fill, which does not (#724). An empty .print-glyph-shadow behind the fill, laid out as the box
                // lays out its text, gets a copy of the settled text after layout (prepareForPrint), which its filter blurs
                // and turns into the shadow's color, moved by the offset. The profile casts s times its blurred silhouette,
                // where the glyphs cover the fill (alpha a): the fill's share is F = s * a * blur(box), and the glyphs' is
                // s * blur(glyphs * (1 - a * box)), a glyph in the box adding 1 - a over the fill, one past it 1. The fill's
                // share is drawn over the ghost, which gives F + G * (1 - F), so the ghost is
                // G = s * blur(glyphs * (1 - fill)) / (1 - F), where fill is what the box draws under its text: a flood of
                // the box at alpha a, or for a shape its svg's own fill and line, painted by an feImage. The filter weighs
                // the glyphs by the fill before blurring them, and maps the blurred fill v to (1 - s * a) / (1 - s * v)
                // through a table (whose values stay at most 1), times s / (1 - s * a) when it multiplies the two. Well
                // inside the box that is s * (1 - a) / (1 - s * a), within a blur radius of its edge and past it more or
                // less. A filtered layer prints as an image, so the copy writes no text into the PDF.
                // shortcut: where a line more opaque than the fill raises v past a, the table holds 1 and the ghost comes
                // out a little light; extend the table to the line's alpha if a deck shows it.
                if (alpha < 1) {
                    const id = `print-glyph-shadow-${glyphShadows++}`;
                    // A shape's drop-shadow() states the Gaussian's standard deviation, a box-shadow twice it.
                    const deviation = shaped ? Number(blur) : Number(blur) / 2;
                    const [width, height] = [px(element, WIDTH, "width"), px(element, HEIGHT, "height")];
                    // The region of each primitive after the fill: the filter's, not the box's.
                    const region = `x="${-width}" y="${-height}" width="${3 * width}" height="${3 * height}"`;
                    const table: number[] = [];

                    for (let step = 0; step <= GLYPH_SHADOW_TABLE_STEPS; step++) {
                        table.push(Number(Math.min(1, (1 - opacity * alpha) / (1 - (opacity * step) / GLYPH_SHADOW_TABLE_STEPS)).toFixed(6)));
                    }

                    let fill = `<feFlood flood-opacity="${alpha}" x="0" y="0" width="${width}" height="${height}" result="fill"></feFlood>`;

                    if (shaped) {
                        const open = shaped.sourceCodeLocation?.startTag;
                        const close = shaped.sourceCodeLocation?.endTag;

                        if (!open || !close) {
                            throw new Error(`Cannot print '${objectName(element)}': its shape svg must be written out with an end tag`);
                        }

                        // The svg's geometry in a document of the filter region, without the drop-shadow() it casts.
                        const image = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-width} ${-height} ${3 * width} ${3 * height}" width="${3 * width}" height="${3 * height}"><svg width="${width}" height="${height}" viewBox="${attribute(shaped, "viewBox") ?? `0 0 ${width} ${height}`}" preserveAspectRatio="none" overflow="visible">${masked.slice(open.endOffset, close.startOffset)}</svg></svg>`;

                        fill = `<feImage href="data:image/svg+xml,${encodeURIComponent(image)}" preserveAspectRatio="none" ${region} result="fill"></feImage>`;
                    }

                    const filter = `${fill}<feComposite in="SourceAlpha" in2="fill" operator="out" ${region}></feComposite><feGaussianBlur stdDeviation="${deviation}" ${region} result="glyphs"></feGaussianBlur><feGaussianBlur in="fill" stdDeviation="${deviation}" ${region}></feGaussianBlur><feComponentTransfer result="weight"><feFuncA type="table" tableValues="${table.join(" ")}"></feFuncA></feComponentTransfer>`;
                    const scale = opacity / (1 - opacity * alpha);

                    inserted = `<div class="print-glyph-shadow" style="position: absolute; inset: 0; z-index: -1; display: flex; align-items: inherit; justify-content: inherit; padding: inherit; box-sizing: border-box; pointer-events: none; transform: translate(${x}px, ${y}px); filter: url(#${id});"><svg width="0" height="0" style="position: absolute;"><filter id="${id}" x="-100%" y="-100%" width="300%" height="300%" color-interpolation-filters="sRGB">${filter}<feComposite in="weight" in2="glyphs" operator="arithmetic" k1="${scale}" result="ghost"></feComposite><feFlood flood-color="rgb(${channels.join(", ")})"></feFlood><feComposite in2="ghost" operator="in"></feComposite></filter></svg></div>${inserted}`;
                }
            }

            if (inserted) {
                const end = element.sourceCodeLocation?.endTag;

                if (!end) {
                    throw new Error(`Cannot print '${objectName(element)}': its .slide-text must be written out with an end tag`);
                }

                edits.push({ start: end.startOffset, end: end.startOffset, text: inserted });
            }

            if (!border || border[3] === "none") {
                // Glyph shadow: the profile casts a text box's shadow from what it draws, which without a fill or line is
                // its glyphs alone, drawn by its runs' text-shadow; Chromium would cast the whole box (#626).
                if (OUTER_BOX_SHADOW.test(style) && (background === undefined || background === "transparent")) {
                    declarations += " box-shadow: none;";
                }
            } else {
                const width = number(element, border[2], "numeric border-width");

                declarations += ` border-style: none; outline: ${width}px ${border[3]} ${border[1]}; outline-offset: ${-width / 2}px;`;
            }

            if (declarations) {
                edits.push(addStyle(element, declarations.trim()));
            }
        } else if (element.tagName === "svg" && hasClass(element, "shape-svg")) {
            // drop-shadow() has no inset form, so Chromium would draw an inner shadow outside the shape. addShape rejects
            // one, so only hand-written HTML gets here: fail, as the WASM renderer does by default ("inner shadow not rendered").
            if (attribute(element, "data-shadow-inset") !== undefined) {
                throw new Error(
                    `Cannot print '${objectName(element)}': its .shape-svg has data-shadow-inset, and Puppeteer cannot draw an inner shadow on a shape (drop-shadow() has no inset form); remove data-shadow-inset or the shadow (PdfLapas HTML profile)`,
                );
            }

            // Print snap: Chromium paints an SVG root from a whole device px, 1 / PRINT_ZOOM CSS px under the print
            // zoom. In print it rounds the object's offset on its page half up (-10.5 -> -10) and moves the drawing by
            // the difference, in page space even under the object's rotation or flip. Measured from the PDF matrices
            // (issue #42), also on later A4 pages, whose 793.92px height puts them at fractional document offsets.
            // Translate the drawing back, in the SVG's own pre-transform space. Print only: on screen the snap step is
            // 1 / (devicePixelRatio * zoom).
            const object = parentElement(element);

            if (!object) {
                continue;
            }

            const dx = fraction(px(object, LEFT, "left") * PRINT_ZOOM) / PRINT_ZOOM;
            const dy = fraction(px(object, TOP, "top") * PRINT_ZOOM) / PRINT_ZOOM;

            if (dx || dy) {
                // Undo the object's `rotate() scaleX() scaleY()` on the page-space offset.
                const box = attribute(object, "style") ?? "";
                const angle = degreesToRadians(Number(box.match(ROTATE)?.[1] ?? 0));
                const x = local((dx * Math.cos(angle) + dy * Math.sin(angle)) * (box.includes("scaleX(-1)") ? -1 : 1));
                const y = local((dy * Math.cos(angle) - dx * Math.sin(angle)) * (box.includes("scaleY(-1)") ? -1 : 1));

                edits.push(addStyle(element, `transform: translate(${x}px, ${y}px);`));
            }

            // Dash rewrite: Chromium's PDF keeps a zero-length dash, which poppler paints as a hairline in every
            // gap. Draw a pattern that starts with a gap (startDashAt) as the same pattern shifted by an offset.
            for (const stroked of descendants(element)) {
                const dashes = attribute(stroked, "stroke-dasharray");

                if (dashes === undefined) {
                    continue;
                }

                const [first, gap = 0, ...rest] = dashes.trim().split(DASH_SEPARATOR).map(Number);
                const last = rest.at(-1);

                if (first !== 0 || last === undefined) {
                    continue;
                }

                const pattern = [...rest.slice(0, -1), last + gap];
                let period = 0;

                for (const part of pattern) {
                    period += part;
                }

                edits.push(setAttribute(stroked, "stroke-dasharray", pattern.join(" ")));
                edits.push(setAttribute(stroked, "stroke-dashoffset", String(period - gap)));
            }
        } else if (element.tagName === "table" && hasClass(element, "slide-table")) {
            // The table's cells placed on its grid as HTML table layout places them: each in the first free column of its row.
            const taken = new Set<string>();
            const cells: GridCell[] = [];
            let row = 0;

            for (const tr of descendants(element)) {
                if (tr.tagName !== "tr") {
                    continue;
                }

                let column = 0;

                for (const td of tr.childNodes) {
                    if (!isElement(td) || td.tagName !== "td") {
                        continue;
                    }

                    while (taken.has(`${row},${column}`)) {
                        column++;
                    }

                    const rows = Math.max(1, Number(attribute(td, "rowspan") ?? 1) || 1);
                    const columns = Math.max(1, Number(attribute(td, "colspan") ?? 1) || 1);

                    for (let r = row; r < row + rows; r++) {
                        for (let c = column; c < column + columns; c++) {
                            taken.add(`${r},${c}`);
                        }
                    }

                    const borders = { top: 0, right: 0, bottom: 0, left: 0 };

                    for (const [, side, width] of (attribute(td, "style") ?? "").matchAll(BORDER_WIDTH)) {
                        // The pattern's alternation matches only these four sides. A hidden border is written 0px wide.
                        // Border snap: Chromium lays a border out at a whole device px, its width floored (at least 1 device
                        // px), so under the print zoom a 1pt (1.333px) border is 10/8 px wide, not 10.667/8. Measured on the
                        // collapsed table borders of the visual fixture (#196): a row was 1/12 px shorter than its margins and
                        // line height, 1px every 12 rows.
                        const snapped = number(td, width, "numeric border width");

                        borders[side as keyof Sides] = snapped > 0 ? Math.max(1, Math.floor(snapped * PRINT_ZOOM)) / PRINT_ZOOM : 0;
                    }

                    cells.push({ element: td, row, column, rows, columns, borders });
                    column += columns;
                }

                row++;
            }

            let top = 0;
            let left = 0;

            for (const cell of cells) {
                // Each side of the cell as Chromium collapses it: the widest of its own border and the facing borders of the
                // cells across that grid line (CSS 2.1 17.6.2.1; none and hidden borders are written 0px wide).
                const overlaps = (start: number, count: number, otherStart: number, otherCount: number) => start < otherStart + otherCount && otherStart < start + count;
                const facing = (side: keyof Sides, opposite: keyof Sides, across: (other: GridCell) => boolean) => {
                    let widest = cell.borders[side];

                    for (const other of cells) {
                        if (across(other)) {
                            widest = Math.max(widest, other.borders[opposite]);
                        }
                    }

                    return widest;
                };
                const sameRows = (other: GridCell) => overlaps(cell.row, cell.rows, other.row, other.rows);
                const sameColumns = (other: GridCell) => overlaps(cell.column, cell.columns, other.column, other.columns);
                const borders: Sides = {
                    top: facing("top", "bottom", other => other.row + other.rows === cell.row && sameColumns(other)),
                    right: facing("right", "left", other => other.column === cell.column + cell.columns && sameRows(other)),
                    bottom: facing("bottom", "top", other => other.row === cell.row + cell.rows && sameColumns(other)),
                    left: facing("left", "right", other => other.column + other.columns === cell.column && sameRows(other)),
                };

                if (cell.row === 0) {
                    top = Math.max(top, borders.top);
                }

                if (cell.column === 0) {
                    left = Math.max(left, borders.left);
                }

                const text = cell.element.childNodes.find((child): child is Element => isElement(child) && hasClass(child, "table-cell-text"));
                // PptxGenJS writes a bare <a:bodyPr/> in a cell, so the profile has no cell autofit; the WASM parser rejects it too.
                const fit = text && attribute(text, "data-text-fit");

                if (text && fit !== undefined && fit !== "none") {
                    throw new Error(`Cannot print '${objectName(text)}': its .table-cell-text needs data-text-fit="none", since a table cell has no autofit and its row grows to the text (PdfLapas HTML profile)`);
                }

                const { top: t, right: r, bottom: b, left: l } = borders;

                if (text && (t || r || b || l)) {
                    // Cell inset: DrawingML measures a cell's margins from the grid line under its centred border; Chromium puts the
                    // inner half of a collapsed border inside the cell, its neighbour's when that one is wider, and the margins after it.
                    // Grow the cell's text box over that half on each side, or a row whose text fills it grows by the half (a 0.5pt
                    // bottom border on 0.2667in rows of 10pt text printed them 19.41-19.50pt apart, not 19.2): an absolute box by its
                    // inset, one in flow by negative margins and a wider width.
                    const [halfTop, halfRight, halfBottom, halfLeft] = [t / 2, r / 2, b / 2, l / 2];

                    if (ABSOLUTE.test(attribute(text, "style") ?? "")) {
                        edits.push(addStyle(text, `inset: ${-halfTop}px ${-halfRight}px ${-halfBottom}px ${-halfLeft}px;`));
                    } else {
                        edits.push(addStyle(text, `margin: ${-halfTop}px ${-halfRight}px ${-halfBottom}px ${-halfLeft}px; width: calc(100% + ${halfLeft + halfRight}px);`));
                    }
                }
            }

            // Table offset: DrawingML centres table borders on the grid; Chromium puts the outer half of the first row's
            // top borders and of the first column's left borders inside the table box, so move the grid up and left by them.
            if (top || left) {
                edits.push(addStyle(element, `position: relative; left: ${-left / 2}px; top: ${-top / 2}px;`));
            }
        }
    }

    let next = 0;

    return applySourceEdits(masked, edits).replace(DATA_URI_PAYLOAD, (head: string) => `${head}${payloads[next++] ?? ""}`);
}

/**
 * In the text of `run` and its word spans, in `source`: each U+2060 as HIDDEN_JOINER, and each U+2011 as `hyphen` (a
 * hyphen and a hidden joiner) when the run states one.
 */
function noBreakEdits(run: Element, source: string, hyphen: string | undefined): SourceEdit[] {
    const edits: SourceEdit[] = [];

    for (const child of run.childNodes) {
        if (isElement(child)) {
            edits.push(...noBreakEdits(child, source, hyphen));
            continue;
        }

        const at = child.nodeName === "#text" ? child.sourceCodeLocation : undefined;

        if (!at) {
            continue;
        }

        for (const match of source.slice(at.startOffset, at.endOffset).matchAll(NO_BREAK_CHARACTER)) {
            const text = match[1] === undefined ? HIDDEN_JOINER : hyphen;

            if (text !== undefined) {
                edits.push({ start: at.startOffset + match.index, end: at.startOffset + match.index + match[0].length, text });
            }
        }
    }

    return edits;
}

type Sides = Record<"top" | "right" | "bottom" | "left", number>;

/** A `<td>` at its place in the table grid, with the snapped width of each border it writes. */
type GridCell = {
    element: Element;
    row: number;
    column: number;
    rows: number;
    columns: number;
    borders: Sides;
};
