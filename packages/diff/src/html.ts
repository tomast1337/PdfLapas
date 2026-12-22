// diffHtml(): the changes between two versions of a deck from their HTML in the PdfLapas profile (docs/HTML_PROFILE.md),
// read into the slides, objects, paragraphs and runs diffDecks compares, then diffed by the same code.
import { htmlDocument, PROFILE_META_PREFIX, readHtmlTree, type HtmlElement, type HtmlNode, type HtmlPresentationDocument, type PresentationMetadata } from "@pdflapas/model";
import type { AttributeChange, CellChange, DeckChange, DiffOptions, HtmlAttributes, HtmlRunFormat } from "./change";
import { checkedDiffOptions, diffDeckValues, type DiffObject } from "./deck";
import { movedOnly } from "./textMoves";
import type { DiffParagraph } from "./text";
import { canonicalJson, type PropertyChange } from "./value";

/** A run read from a `.text-run`: its text, line break and word spans, and its other attributes as its formatting. */
type HtmlRun = { text: string; softBreakBefore: boolean; wordCharacterSpacing: HtmlAttributes; columnCell: HtmlAttributes; html: HtmlAttributes };

type HtmlParagraph = DiffParagraph<HtmlRun> & { html: HtmlAttributes };

type HtmlObject = DiffObject<HtmlRun>;

/** A slide read from a `.slide-container`: its colors as the model's `background` and `color`, its other attributes as written. */
type HtmlSlide = { background?: string; color?: string; objects: HtmlObject[]; html: HtmlAttributes };

/** A deck read from profile HTML: what diffDeckValues compares (a DiffDeck). */
type HtmlDeck = { pageSize: unknown; metadata: PresentationMetadata; html: HtmlAttributes; slides: HtmlSlide[] };

/** The `<meta>` names of the document properties (docs/HTML_PROFILE.md, Document properties) and their model field. */
const METADATA_META_NAMES: ReadonlyMap<string, keyof PresentationMetadata> = new Map([
    ["author", "author"],
    ["description", "subject"],
    ["keywords", "keywords"],
    [`${PROFILE_META_PREFIX}company`, "company"],
    [`${PROFILE_META_PREFIX}revision`, "revision"],
    [`${PROFILE_META_PREFIX}creator`, "creator"],
    [`${PROFILE_META_PREFIX}producer`, "producer"],
    [`${PROFILE_META_PREFIX}creation-date`, "creationDate"],
    [`${PROFILE_META_PREFIX}modification-date`, "modificationDate"],
]);
/** The profile `<meta>` tags htmlDocument() reads: the version (checked) and the page size's name. */
const PROFILE_META_NAMES: ReadonlySet<string> = new Set([`${PROFILE_META_PREFIX}profile`, `${PROFILE_META_PREFIX}page-size`]);
/** Each object kind's class on its `.slide-element`; `slide-chart` holds a chart's or a chart extension's SVG alike. */
const OBJECT_KIND_CLASSES = [
    ["slide-text", "text"],
    ["slide-shape", "shape"],
    ["slide-image", "image"],
    ["slide-table-container", "table"],
    ["slide-chart", "chartExtension"],
    ["slide-component", "component"],
] as const;
const PX = /^(-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)px$/i;
const SLIDE_ID = /^slide-\d+$/;
const NOT_WHITESPACE = /\S/;
/** A model path ending in an HtmlAttributes map's key: `html.<key>` or `<owner>.html.<key>`. */
const HTML_PATH = /^(?:(.*?)\.)?html\.(.*)$/s;

function hasClass(element: HtmlElement, name: string): boolean {
    return (element.attributes.get("class") ?? "").split(/\s+/).includes(name);
}

/** The text directly inside `element`, not in its child elements. */
function ownText(element: HtmlElement): string {
    let text = "";

    for (const node of element.children) {
        if (node.kind === "text") {
            text += node.text;
        }
    }

    return text;
}

/** `<n>px` as a number. */
function pxValue(value: string): { kind: "px"; px: number } | { kind: "invalid" } {
    const px = Number(PX.exec(value.trim())?.[1]);

    return Number.isFinite(px) ? { kind: "px", px } : { kind: "invalid" };
}

/**
 * The child elements of a node list, each with its selector among its siblings: its name, `#id`, `[name=…]` and
 * `.class`es, then `:<n>` (1-based) when siblings share that selector.
 */
function childElements(children: readonly HtmlNode[]): { element: HtmlElement; selector: string }[] {
    const elements: { element: HtmlElement; selector: string }[] = [];
    const counts = new Map<string, number>();

    for (const node of children) {
        if (node.kind === "element") {
            const id = node.attributes.get("id");
            const name = node.attributes.get("name");
            let selector = `${node.name}${id === undefined ? "" : `#${id}`}${name === undefined ? "" : `[name=${name}]`}`;

            for (const className of (node.attributes.get("class") ?? "").split(/\s+/)) {
                if (className) {
                    selector += `.${className}`;
                }
            }

            elements.push({ element: node, selector });
            counts.set(selector, (counts.get(selector) ?? 0) + 1);
        }
    }

    const seen = new Map<string, number>();

    for (const entry of elements) {
        if ((counts.get(entry.selector) ?? 0) > 1) {
            const index = (seen.get(entry.selector) ?? 0) + 1;

            seen.set(entry.selector, index);
            entry.selector = `${entry.selector}:${index}`;
        }
    }

    return elements;
}

/** `child` under `parent`, as CSS writes a child selector; an empty `parent` is the map's own element. */
function under(parent: string, child: string): string {
    return parent ? `${parent} > ${child}` : child;
}

/** Puts `element`'s attributes, each style declaration on its own, and its own text when it is more than whitespace, in `bag`. */
function addElement(element: HtmlElement, selector: string, bag: Map<string, string>): void {
    for (const [name, value] of element.attributes) {
        if (name !== "style") {
            bag.set(`${selector}[${name}]`, value);
            continue;
        }

        // The declarations, split at each `;` outside quotes and parentheses (a `url(data:…;base64,…)` stays whole).
        let quote = "";
        let depth = 0;
        let start = 0;

        for (let index = 0; index <= value.length; index++) {
            const character = value.charAt(index);

            if (index < value.length) {
                if (quote) {
                    if (character === "\\") {
                        index++;
                    } else if (character === quote) {
                        quote = "";
                    }

                    continue;
                }

                if (character === '"' || character === "'") {
                    quote = character;
                } else if (character === "(") {
                    depth++;
                } else if (character === ")") {
                    depth = Math.max(0, depth - 1);
                }

                if (character !== ";" || depth > 0) {
                    continue;
                }
            }

            const declaration = value.slice(start, index);
            const colon = declaration.indexOf(":");

            start = index + 1;
            if (colon >= 0) {
                bag.set(`${selector}[style.${declaration.slice(0, colon).trim()}]`, declaration.slice(colon + 1).trim());
            } else if (NOT_WHITESPACE.test(declaration)) {
                bag.set(`${selector}[style.${declaration.trim()}]`, "");
            }
        }
    }

    const text = ownText(element);

    if (NOT_WHITESPACE.test(text)) {
        bag.set(`${selector}[#text]`, text);
    }
}

/** Puts `element` and everything inside it in `bag` (addElement); an element with neither attributes nor text is there by its selector alone. */
function addSubtree(element: HtmlElement, selector: string, bag: Map<string, string>): void {
    const size = bag.size;

    addElement(element, selector, bag);
    // Nesting is bounded: readHtmlTree refuses elements deeper than MAX_ELEMENT_DEPTH.
    for (const child of childElements(element.children)) {
        addSubtree(child.element, under(selector, child.selector), bag);
    }

    if (bag.size === size) {
        bag.set(selector, "");
    }
}

/**
 * Removes `keys` from `bag` and returns their values, in order, each missing one as undefined: what a reader takes out
 * of the raw attributes into model fields.
 */
function take(bag: Map<string, string>, ...keys: readonly string[]): (string | undefined)[] {
    const values: (string | undefined)[] = [];

    for (const key of keys) {
        values.push(bag.get(key));
        bag.delete(key);
    }

    return values;
}

/**
 * The paragraphs of a `.text-content`, anything else in it put in `bag` under `selector`. A paragraph's attributes and
 * its bullet are its properties; a run's text is its text content (word spans included), its line break
 * `data-soft-break-before` or a `<br>` before it, and every other attribute its formatting.
 */
function readParagraphs(content: HtmlElement, selector: string, bag: Map<string, string>): HtmlParagraph[] {
    const paragraphs: HtmlParagraph[] = [];

    addElement(content, selector, bag);
    for (const child of childElements(content.children)) {
        if (!hasClass(child.element, "text-paragraph")) {
            addSubtree(child.element, under(selector, child.selector), bag);
            continue;
        }

        const paragraphBag = new Map<string, string>();
        const runs: HtmlRun[] = [];
        let breakBefore = false;

        addElement(child.element, "", paragraphBag);
        const [lineStartFaces] = take(paragraphBag, "[data-line-start-faces]");
        const lineExtents = take(paragraphBag, "[data-line-extents]", "[data-mark-extent]", "[data-break-extent]", "[data-line-baselines]", "[data-line-start-extents]").filter(value => value !== undefined);

        for (const node of childElements(child.element.children)) {
            const run = node.element;

            if (run.name === "br" && run.attributes.size === 0) {
                breakBefore = true;
                continue;
            }

            if (!hasClass(run, "text-run")) {
                addSubtree(run, node.selector, paragraphBag);
                continue;
            }

            const runBag = new Map<string, string>();
            const wordSpans = new Map<string, string>();
            const columnCell = new Map<string, string>();
            let text = "";

            addElement(run, "", runBag);
            runBag.delete("[#text]");
            const softBreakBefore = runBag.has("[data-soft-break-before]") || breakBefore;
            // An empty run's U+200B only gives its paragraph a line box.
            const empty = runBag.has("[data-empty]");

            runBag.delete("[data-soft-break-before]");
            runBag.delete("[data-empty]");
            // A run in stacked columns states its cell (`columnCell`, derived from its text) as its line height and baseline.
            for (const key of ["[data-line-baseline]", "[style.line-height]"]) {
                const [value] = take(runBag, key);

                if (value !== undefined) {
                    columnCell.set(key, value);
                }
            }

            for (const [index, piece] of run.children.entries()) {
                if (piece.kind === "text") {
                    text += piece.text;
                } else if (piece.name === "span" && !piece.attributes.has("class")) {
                    // A word span: its text is the run's, its letter-spacing derived from that text (`wordCharacterSpacing`).
                    text += ownText(piece);
                    for (const [name, value] of piece.attributes) {
                        wordSpans.set(`span:${index}[${name}]`, value);
                    }
                } else {
                    addSubtree(piece, `${piece.name}:${index}`, runBag);
                }
            }

            runs.push({ text: empty ? "" : text, softBreakBefore, wordCharacterSpacing: Object.fromEntries(wordSpans), columnCell: Object.fromEntries(columnCell), html: Object.fromEntries(runBag) });
            breakBefore = false;
        }

        paragraphs.push({ runs, ...(lineStartFaces === undefined ? {} : { lineStartFaces }), ...(lineExtents.length ? { lineExtents } : {}), html: Object.fromEntries(paragraphBag) });
    }

    return paragraphs;
}

/**
 * The changes from document `a` to document `b`, two versions of a deck in the PdfLapas HTML profile
 * (docs/HTML_PROFILE.md): `toHtml()` or another producer's, as a string or as `toHtml()`'s result. The HTML is read into
 * the slides, objects, paragraphs, runs and table cells diffDecks compares, which pair and diff the same way, so
 * `diffHtml(await toHtml(), …)` gives the change list diffDecks gives on the models, but for what the HTML states
 * differently (docs/USAGE.md, Diffing HTML): page size, document properties, slide colors, object kinds, names and
 * frames, text, images and table rows are model values; every other attribute and inline CSS declaration is compared as
 * written and reported as `attributeChanged`, and a run's formatting is its element's attributes (HtmlRunFormat).
 * Throws when either document is not profile HTML, naming the document (`a` or `b`) and the problem. The inputs are not
 * modified. `options` as for diffDecks.
 */
export function diffHtml(a: string | HtmlPresentationDocument, b: string | HtmlPresentationDocument, options: DiffOptions = {}): DeckChange<HtmlRunFormat>[] {
    const decks: HtmlDeck[] = [];

    for (const [side, input] of [
        ["a", a],
        ["b", b],
    ] as const) {
        // Untrusted: a JavaScript caller can pass anything; htmlDocument names what is not a string.
        const html: unknown = typeof input === "object" && input !== null ? input.html : input;
        const invalid = (problem: string): Error => new Error(`diffHtml: document ${side}: invalid PdfLapas HTML: ${problem}`);
        let pageSize: unknown;

        try {
            // Checks the profile version and reads the page size; its errors start with "invalid PdfLapas HTML".
            pageSize = htmlDocument(html as string).pageSize;
        } catch (error) {
            throw new Error(`diffHtml: document ${side}: ${error instanceof Error ? error.message : String(error)}`);
        }

        // htmlDocument() accepted it, so it is a string.
        const tree = readHtmlTree(html as string);

        if (tree.kind === "invalid") {
            throw invalid(tree.problem);
        }

        const deckBag = new Map<string, string>();
        const metadata: PresentationMetadata = {};
        const slides: HtmlSlide[] = [];
        let root: HtmlElement | undefined;
        let body: HtmlElement | undefined;

        for (const node of tree.children) {
            if (node.kind === "element" && node.name === "html" && root === undefined) {
                root = node;
            } else if (node.kind === "element") {
                addSubtree(node, node.name, deckBag);
            } else if (NOT_WHITESPACE.test(node.text)) {
                deckBag.set("[#text]", node.text);
            }
        }

        if (root === undefined) {
            throw invalid("the document has no <html> element");
        }

        addElement(root, "html", deckBag);
        for (const { element, selector } of childElements(root.children)) {
            if (element.name === "body" && body === undefined) {
                body = element;
                addElement(element, "body", deckBag);
                continue;
            }

            if (element.name !== "head") {
                addSubtree(element, under("html", selector), deckBag);
                continue;
            }

            // The head: the document properties are model values, the profile tags htmlDocument() read, the rest as written.
            addElement(element, "head", deckBag);
            const profileTags = new Set<string>();

            for (const child of childElements(element.children)) {
                const name = child.element.attributes.get("name") ?? "";
                const content = child.element.attributes.get("content");
                const field = METADATA_META_NAMES.get(name);
                const plain = child.element.name === "meta" && content !== undefined && child.element.attributes.size === 2;

                if (plain && field !== undefined && metadata[field] === undefined) {
                    metadata[field] = content;
                } else if (plain && PROFILE_META_NAMES.has(name) && !profileTags.has(name)) {
                    profileTags.add(name);
                } else if (child.element.name === "title" && child.element.attributes.size === 0 && metadata.title === undefined) {
                    metadata.title = ownText(child.element);
                } else {
                    addSubtree(child.element, under("head", child.selector), deckBag);
                }
            }
        }

        if (body === undefined) {
            throw invalid("the document has no <body>; slides are div.slide-container elements in it");
        }

        for (const { element: container, selector } of childElements(body.children)) {
            if (!hasClass(container, "slide-container")) {
                addSubtree(container, under("body", selector), deckBag);
                continue;
            }

            // A slide: its colors are model values; its `slide-<n>` id is its number in the deck, as a model slide's index.
            const slideNumber = slides.length + 1;
            const slideBag = new Map<string, string>();
            const objects: HtmlObject[] = [];

            addElement(container, "", slideBag);
            if (SLIDE_ID.test(slideBag.get("[id]") ?? "")) {
                slideBag.delete("[id]");
            }

            const [background, color] = take(slideBag, "[style.background-color]", "[style.--slide-text-color]");

            for (const { element, selector: objectSelector } of childElements(container.children)) {
                if (!hasClass(element, "slide-element")) {
                    addSubtree(element, objectSelector, slideBag);
                    continue;
                }

                const bag = new Map<string, string>();

                addElement(element, "", bag);
                const [objectName = ""] = take(bag, "[data-object-name]");
                const where = `slide ${slideNumber}: object '${objectName || `#${objects.length + 1}`}'`;
                const kind = OBJECT_KIND_CLASSES.find(([className]) => hasClass(element, className))?.[1];

                if (kind === undefined) {
                    throw invalid(`${where}: a .slide-element needs one of the classes ${OBJECT_KIND_CLASSES.map(([className]) => className).join(", ")}`);
                }

                // The frame: left, top, width and height in px; a text box that grows with its text has `height: auto` and a `min-height`.
                const frame: { x: number; y: number; width?: number; height?: number } = { x: 0, y: 0 };
                const [minHeight] = bag.get("[style.height]") === "auto" ? take(bag, "[style.min-height]") : [];
                const [left, top, width, height] = take(bag, "[style.left]", "[style.top]", "[style.width]", "[style.height]");

                for (const [field, property, value] of [
                    ["x", "left", left],
                    ["y", "top", top],
                    ["width", "width", width],
                    ["height", "height", minHeight ?? height],
                ] as const) {
                    const px = value === undefined ? undefined : pxValue(value);

                    if (px?.kind === "px") {
                        frame[field] = px.px;
                    } else if (px !== undefined || field === "x" || field === "y") {
                        throw invalid(`${where}: CSS property '${property}' is ${value === undefined ? "missing" : `'${value}'`}; write it in px, as '${property}: 48px'`);
                    }
                }

                const [id] = take(bag, "[data-spec-id]");
                const style = { geometry: frame, objectName, ...(id === undefined ? {} : { id }) };
                let object: HtmlObject;

                if (kind === "text" || kind === "shape") {
                    const [shapeName] = take(bag, "[data-shape]");
                    const paragraphs: HtmlParagraph[] = [];

                    for (const child of childElements(element.children)) {
                        if (kind === "text" && hasClass(child.element, "text-content") && paragraphs.length === 0) {
                            paragraphs.push(...readParagraphs(child.element, child.selector, bag));
                        } else {
                            addSubtree(child.element, child.selector, bag);
                        }
                    }

                    // The shape's geometry is its SVG, compared as written: a shape is its name here.
                    const shape = { name: shapeName ?? "", geometry: { kind: "svg" } };

                    object = kind === "text" ? { kind, style, text: { paragraphs }, ...(shapeName === undefined ? {} : { shape }), html: Object.fromEntries(bag) } : { kind, style, shape, html: Object.fromEntries(bag) };
                } else if (kind === "image") {
                    let source = "";
                    let sizing = "";

                    for (const child of childElements(element.children)) {
                        if (!hasClass(child.element, "slide-image-frame")) {
                            addSubtree(child.element, child.selector, bag);
                            continue;
                        }

                        addElement(child.element, child.selector, bag);
                        for (const picture of childElements(child.element.children)) {
                            const pictureSelector = under(child.selector, picture.selector);

                            if (picture.element.name === "img" && hasClass(picture.element, "slide-image-content")) {
                                addElement(picture.element, pictureSelector, bag);
                                [source = "", sizing = ""] = take(bag, `${pictureSelector}[src]`, `${pictureSelector}[data-image-sizing]`);
                            } else {
                                addSubtree(picture.element, pictureSelector, bag);
                            }
                        }
                    }

                    object = { kind, style, image: { source, sizing: { type: sizing } }, html: Object.fromEntries(bag) };
                } else if (kind === "table") {
                    const rows: { height?: number; cells: { text: { paragraphs: HtmlParagraph[] }; html: HtmlAttributes }[] }[] = [];

                    for (const child of childElements(element.children)) {
                        if (!(child.element.name === "table" && hasClass(child.element, "slide-table"))) {
                            addSubtree(child.element, child.selector, bag);
                            continue;
                        }

                        addElement(child.element, child.selector, bag);
                        // Rows are the table's `tr` children, or its `tbody`'s.
                        const rowElements: { element: HtmlElement; selector: string }[] = [];

                        for (const part of childElements(child.element.children)) {
                            const partSelector = under(child.selector, part.selector);

                            if (part.element.name === "tr") {
                                rowElements.push({ element: part.element, selector: partSelector });
                            } else if (part.element.name === "tbody") {
                                addElement(part.element, partSelector, bag);
                                for (const row of childElements(part.element.children)) {
                                    if (row.element.name === "tr") {
                                        rowElements.push({ element: row.element, selector: under(partSelector, row.selector) });
                                    } else {
                                        addSubtree(row.element, under(partSelector, row.selector), bag);
                                    }
                                }
                            } else {
                                addSubtree(part.element, partSelector, bag);
                            }
                        }

                        for (const row of rowElements) {
                            addElement(row.element, row.selector, bag);
                            const [height] = take(bag, `${row.selector}[style.height]`);
                            const px = height === undefined ? undefined : pxValue(height);
                            const cells: { text: { paragraphs: HtmlParagraph[] }; html: HtmlAttributes }[] = [];

                            if (px?.kind === "invalid") {
                                throw invalid(`${where}: row ${rows.length + 1}: CSS property 'height' is '${height}'; write it in px`);
                            }

                            for (const cell of childElements(row.element.children)) {
                                if (cell.element.name !== "td" && cell.element.name !== "th") {
                                    addSubtree(cell.element, under(row.selector, cell.selector), bag);
                                    continue;
                                }

                                // A cell: its td and text box attributes are its properties, its paragraphs as a text object's.
                                const cellBag = new Map<string, string>();
                                const paragraphs: HtmlParagraph[] = [];

                                addElement(cell.element, "", cellBag);
                                for (const box of childElements(cell.element.children)) {
                                    if (!hasClass(box.element, "table-cell-text")) {
                                        addSubtree(box.element, box.selector, cellBag);
                                        continue;
                                    }

                                    addElement(box.element, box.selector, cellBag);
                                    for (const content of childElements(box.element.children)) {
                                        if (hasClass(content.element, "text-content") && paragraphs.length === 0) {
                                            paragraphs.push(...readParagraphs(content.element, under(box.selector, content.selector), cellBag));
                                        } else {
                                            addSubtree(content.element, under(box.selector, content.selector), cellBag);
                                        }
                                    }
                                }

                                cells.push({ text: { paragraphs }, html: Object.fromEntries(cellBag) });
                            }

                            rows.push({ ...(px?.kind === "px" ? { height: px.px } : {}), cells });
                        }
                    }

                    object = { kind, style, table: { rows }, html: Object.fromEntries(bag) };
                } else if (kind === "chartExtension") {
                    // A chart's SVG is compared as a whole (its content hash), as a chart extension's in the model.
                    const [altText] = take(bag, "[aria-label]");
                    const svg = new Map<string, string>();

                    for (const child of childElements(element.children)) {
                        addSubtree(child.element, child.selector, child.element.name === "svg" ? svg : bag);
                    }

                    object = { kind, style, svg: canonicalJson(Object.fromEntries(svg)), ...(altText === undefined ? {} : { altText }), html: Object.fromEntries(bag) };
                } else {
                    const [type, version] = take(bag, "[data-component-type]", "[data-component-version]");

                    for (const child of childElements(element.children)) {
                        addSubtree(child.element, child.selector, bag);
                    }

                    object = { kind, style, component: { type, version: version === undefined || !Number.isFinite(Number(version)) ? version : Number(version) }, html: Object.fromEntries(bag) };
                }

                objects.push(object);
            }

            slides.push({ ...(background === undefined ? {} : { background }), ...(color === undefined ? {} : { color }), objects, html: Object.fromEntries(slideBag) });
        }

        decks.push({ pageSize, metadata, html: Object.fromEntries(deckBag), slides });
    }

    const [deckA, deckB] = decks;

    if (deckA === undefined || deckB === undefined) {
        throw new Error("diffHtml read two documents above");
    }

    // What the HTML holds outside model fields is in `html` maps: a change there is an attribute change.
    const attributeChange = (property: PropertyChange): { kind: "attribute"; change: AttributeChange } | { kind: "property" } => {
        const match = HTML_PATH.exec(property.path);
        const { before, after } = property;

        if (match === null || !(before === undefined || typeof before === "string") || !(after === undefined || typeof after === "string")) {
            return { kind: "property" };
        }

        const owner = match[1] ?? "";
        const key = match[2] ?? "";

        return { kind: "attribute", change: { path: owner ? `${owner} ${key}` : key, ...(before === undefined ? {} : { before }), ...(after === undefined ? {} : { after }) } };
    };
    const changes: DeckChange<HtmlRunFormat>[] = [];

    for (const change of diffDeckValues(deckA, deckB, checkedDiffOptions(options))) {
        // A change of moved text alone is its textMoved's (diffDecks).
        if (movedOnly(change)) {
            continue;
        }

        if (change.kind === "styleChanged") {
            const attribute = attributeChange(change);

            changes.push(attribute.kind === "attribute" ? { kind: "attributeChanged", ...(change.slide === undefined ? {} : { slide: change.slide }), ...(change.object === undefined ? {} : { object: change.object }), ...attribute.change } : change);
        } else if (change.kind === "tableCellChanged") {
            const cellChanges: CellChange<HtmlRunFormat>[] = [];

            for (const cellChange of change.changes) {
                const attribute = cellChange.kind === "styleChanged" ? attributeChange(cellChange) : { kind: "property" as const };

                cellChanges.push(attribute.kind === "attribute" ? { kind: "attributeChanged", ...attribute.change } : cellChange);
            }

            changes.push({ ...change, changes: cellChanges });
        } else {
            changes.push(change);
        }
    }

    return changes;
}
