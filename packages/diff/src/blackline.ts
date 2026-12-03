// blacklineModel(): deck `b` with diffDecks(a, b)'s changes marked using only what the HTML profile already draws
// (run colour, underline and strike, object opacity, rectangle shapes, text boxes), so every renderer draws it (#731).
import type { CssColor, NormalizedPresentation, NormalizedSlide, NormalizedSlideObject, NormalizedTextParagraph, NormalizedTextRun } from "@pdflapas/model";
import { inches, inchesToPixels, pointsToPixels, pt, px } from "@pdflapas/model";
import type { DeckChange, ObjectRef, SlideRef, TextOp } from "./change";
import { changeLine, LISTED_VALUE_LENGTH, listedPixels, listedSize, listedValue } from "./changeLine";
import { diffDecks } from "./deck";

/** The colours a blackline marks changes in, `#RRGGBB`. */
export type BlacklineColors = {
    /** Inserted words (underlined), added objects and slides. */
    inserted: string;
    /** Deleted words (struck through), removed objects and slides. */
    deleted: string;
    /** Moved, resized or restyled objects, changed images, moved or restyled slides. */
    changed: string;
};

/**
 * How a blackline shows the changes: `marked` (default) in BLACKLINE_DEFAULTS.colors; `inline` in
 * BLACKLINE_DEFAULTS.inlineColors (inserted green, deleted red) with each change also a PDF comment on its object.
 */
export type BlacklineStyle = "marked" | "inline";

export type BlacklineOptions = {
    /** Default `marked`. */
    style?: BlacklineStyle;
    /** Overrides some of the style's colours (`BLACKLINE_DEFAULTS.colors` or `inlineColors`). */
    colors?: Partial<BlacklineColors>;
    /** Whether to append slides listing every change the marks do not spell out (style, frame, image); default true. */
    changeList?: boolean;
};

/** The blackline's own values, named once. */
export const BLACKLINE_DEFAULTS = Object.freeze({
    colors: Object.freeze({ inserted: "#0050C8", deleted: "#C00000", changed: "#D97000" }),
    /** The `inline` style's: the red and green of a redline. */
    inlineColors: Object.freeze({ inserted: "#008000", deleted: "#C00000", changed: "#D97000" }),
    changeList: true,
    /** Opacity of what the first deck had and the second has not: removed objects and slides, multiplied in. */
    fadedOpacity: 0.35,
    /** Width of an object's outline, in pt. */
    outlinePt: 1.5,
    /** The blackline's own text (slide markers, change list): face, size in pt, and the line box. */
    fontFace: "Arial",
    markerPt: 12,
    listPt: 10,
    listTitlePt: 14,
    /** The inset of its text boxes, in pt. */
    textInsetPt: 3,
    // A single line 1.2 em tall, its baseline 1 em below its top: PPTX_DEFAULTS.text.singleLineEm and lineDescentEm in
    // @pdflapas/pptxgenjs, which this package cannot import (AGENTS.md, packages depend in one direction).
    lineEm: 1.2,
    baselineEm: 1,
    /** The change list's margin around the page, in inches. */
    listMarginIn: 0.5,
    /** A listed value longer than this many characters is cut. */
    listedValueLength: LISTED_VALUE_LENGTH,
});

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/u;

/** White and black, the blackline's own text and page colours. */
export const WHITE = "#FFFFFF" as CssColor;
export const BLACK = "#000000" as CssColor;

/** BLACKLINE_DEFAULTS.colors with `overrides` over them, each checked to be #RRGGBB, or what is wrong with one. */
export function blacklineColors(overrides: Partial<BlacklineColors>): { kind: "colors"; colors: { inserted: CssColor; deleted: CssColor; changed: CssColor } } | { kind: "invalid"; message: string } {
    const colors = { ...BLACKLINE_DEFAULTS.colors, ...overrides };

    for (const [name, value] of Object.entries(colors)) {
        if (typeof value !== "string" || !HEX_COLOR.test(value)) {
            return { kind: "invalid", message: `colors.${name} must be a #RRGGBB colour such as "${BLACKLINE_DEFAULTS.colors.inserted}", got ${JSON.stringify(value)}` };
        }
    }

    // Checked above to be #RRGGBB, one of the forms CssColor holds.
    return { kind: "colors", colors: colors as { inserted: CssColor; deleted: CssColor; changed: CssColor } };
}

/** An outline of `object`'s frame in `color`, named `name`: a separate rectangle on top, so its own border is never changed. */
export function outlineShape(object: NormalizedSlideObject, color: CssColor, name: string): NormalizedSlideObject[] {
    const { x, y, width, height } = object.style.geometry;

    // shortcut: an object without a frame size (auto-sized) gets no outline, only its change-list line; outline its laid-out box when the model carries one.
    if (width === undefined || height === undefined) {
        return [];
    }

    return [
        {
            kind: "shape",
            style: {
                geometry: { x, y, width, height },
                transform: { ...object.style.transform, opacity: 1 },
                fill: { visible: false, color: "transparent" as CssColor },
                line: { visible: true, color, width: pointsToPixels(pt(BLACKLINE_DEFAULTS.outlinePt)), style: "solid" },
                objectName: name,
            },
            shape: { name: "rect", width, height, geometry: { kind: "rect", radius: px(0) } },
        },
    ];
}

/** A text run in the blackline's own face: slide markers and the change list. */
export function ownRun(text: string, color: CssColor, sizePt: number, bold: boolean): NormalizedTextRun {
    return {
        text,
        fontFace: BLACKLINE_DEFAULTS.fontFace,
        fontSize: pointsToPixels(pt(sizePt)),
        color,
        bold,
        italic: false,
        decoration: { underline: false, underlineStyle: "solid", strike: false, doubleStrike: false },
        verticalAlign: "baseline",
        baselineOffset: px(0),
        characterSpacing: px(0),
        language: "en-US",
        softBreakBefore: false,
    };
}

/** A text box at `x`, `y`, `width` px, one paragraph per run, unwrapped and top-aligned, its frame `fill`ed or not. */
export function ownTextBox(name: string, x: number, y: number, width: number, runs: readonly NormalizedTextRun[], fill?: CssColor): NormalizedSlideObject {
    const paragraphs: NormalizedTextParagraph[] = [];
    let height = 0;

    for (const run of runs) {
        const lineHeight = BLACKLINE_DEFAULTS.lineEm * run.fontSize;

        height += lineHeight;
        paragraphs.push({
            runs: [run],
            align: "left",
            rtl: false,
            lineBox: { height: px(lineHeight), baseline: px(BLACKLINE_DEFAULTS.baselineEm * run.fontSize) },
            spaceBefore: px(0),
            spaceAfter: px(0),
            tabStops: [],
            defaultTabStop: inchesToPixels(inches(1)),
        });
    }

    const margin = pointsToPixels(pt(BLACKLINE_DEFAULTS.textInsetPt));

    return {
        kind: "text",
        style: {
            geometry: { x: px(x), y: px(y), width: px(width), height: px(height + 2 * margin) },
            transform: { rotation: 0, flipH: false, flipV: false, opacity: 1 },
            ...(fill === undefined ? {} : { fill: { visible: true, color: fill } }),
            objectName: name,
        },
        text: { paragraphs, margin: [margin, margin, margin, margin], verticalAlign: "top", wrap: false, fit: "none", direction: "horizontal", rtl: false },
    };
}

/**
 * Which version's text markText rebuilds: the first's with its deleted text marked (`a`), the second's with its inserted
 * text marked (`b`), or the second's with both, deleted text put back (`both`).
 */
export type MarkedText = "a" | "b" | "both";

/**
 * Paragraphs `paragraphs` (of the version `side` names; the second's for `both`) rebuilt from a word-level diff: inserted
 * text underlined in `inserted`, deleted text struck through in `deleted`, and for `both` deleted text put back where it
 * was and a deleted break as a struck ¶ or ↵. Each paragraph keeps its own properties, without the line-start faces its
 * old text positions named.
 */
export function markText(ops: readonly TextOp[], paragraphs: readonly NormalizedTextParagraph[], colors: { inserted: CssColor; deleted: CssColor }, side: MarkedText): NormalizedTextParagraph[] {
    const marked: NormalizedTextParagraph[] = [];
    let index = 0;
    let runs: NormalizedTextRun[] = [];
    let softBreak = false;
    let lastFormat: Extract<TextOp, { kind: "text" }>["format"] | undefined;

    // A closing paragraph break ends the last paragraph as the others.
    const all: readonly TextOp[] = [...ops, { op: "equal", kind: "paragraphBreak" }];

    // The other version's text is not on side `a` or `b`.
    const skipped = side === "a" ? "insert" : side === "b" ? "delete" : undefined;

    for (const op of all) {
        if (op.op === skipped) {
            continue;
        }

        if (op.kind !== "text") {
            if (op.op === "delete" && side === "both") {
                if (lastFormat !== undefined) {
                    runs.push({ ...lastFormat, text: op.kind === "paragraphBreak" ? "¶" : "↵", softBreakBefore: false, color: colors.deleted, decoration: { ...lastFormat.decoration, strike: true } });
                }
            } else if (op.kind === "lineBreak") {
                softBreak = true;
            } else {
                const paragraph = paragraphs[index];

                if (paragraph !== undefined) {
                    const { lineStartFaces, ...properties } = paragraph;

                    marked.push({ ...properties, runs: runs.length > 0 ? runs : paragraph.runs });
                }

                index++;
                runs = [];
                softBreak = false;
            }

            continue;
        }

        const run: NormalizedTextRun = { ...op.format, text: op.text, softBreakBefore: softBreak };

        softBreak = false;
        lastFormat = op.format;
        if (op.op === "insert") {
            runs.push({ ...run, color: colors.inserted, decoration: { ...run.decoration, underline: true, underlineColor: colors.inserted } });
        } else if (op.op === "delete") {
            runs.push({ ...run, color: colors.deleted, decoration: { ...run.decoration, strike: true } });
        } else {
            runs.push(run);
        }
    }

    return marked;
}

/** `object` with `lines` added to its review comments (NormalizedObjectStyle.comments), or as it is without any. */
function withComments(object: NormalizedSlideObject, lines: readonly string[] | undefined): NormalizedSlideObject {
    return lines === undefined ? object : { ...object, style: { ...object.style, comments: [...(object.style.comments ?? []), ...lines] } };
}

/** `object` drawn at `opacity` of its own: what the first deck had and the second has not. */
export function faded(object: NormalizedSlideObject, opacity: number): NormalizedSlideObject {
    return { ...object, style: { ...object.style, transform: { ...object.style.transform, opacity: object.style.transform.opacity * opacity } } };
}

/**
 * Deck `b` marked with the changes from deck `a` (`diffDecks(a, b)`), as a model every renderer draws: inserted words
 * underlined and deleted words struck through, in place; added objects outlined; removed objects faded at their old
 * place and outlined; moved, resized, restyled objects and changed images outlined; added, removed, moved and restyled
 * slides marked at their top left, removed slides kept faded where they were; and, unless `changeList` is false, slides
 * appended that list every change the marks do not spell out. The `inline` style also gives each change, as its
 * `changeLine`, to the object it is on as a review comment (`comments`, a PDF text annotation), or to the slide's marker
 * for a slide's and the deck's own changes. Neither deck is modified; the same decks give the same model.
 */
export function blacklineModel(a: NormalizedPresentation, b: NormalizedPresentation, options: BlacklineOptions = {}): NormalizedPresentation {
    const style = options.style ?? "marked";

    if (style !== "marked" && style !== "inline") {
        throw new TypeError(`blacklineModel: style must be "marked" or "inline", got ${JSON.stringify(style)}`);
    }

    const inline = style === "inline";
    const checked = blacklineColors({ ...(inline ? BLACKLINE_DEFAULTS.inlineColors : {}), ...options.colors });

    if (checked.kind === "invalid") {
        throw new TypeError(`blacklineModel: ${checked.message}`);
    }

    const colors = checked.colors;
    const pageWidth = inchesToPixels(b.pageSize.width);
    const pageHeight = inchesToPixels(b.pageSize.height);

    // What each slide of `b` gets: its objects (copied when marked), outlines by object, removed objects, a marker.
    type SlideMarks = { objects: NormalizedSlideObject[]; outlines: Map<number, CssColor>; removed: { index: number; object: NormalizedSlideObject }[]; labels: string[]; labelColor?: CssColor };
    const marks: SlideMarks[] = [];

    for (const slide of b.slides) {
        marks.push({ objects: [...slide.objects], outlines: new Map(), removed: [], labels: [] });
    }

    // Change-list lines, each with the slide of `b` it is on (absent: the deck) or the removed slide of `a`.
    const listed: { slide?: { b: number } | { removed: number }; text: string }[] = [];
    const removedSlides: number[] = [];
    const objectName = (object: ObjectRef): string => `${object.kind} "${object.name}"`;
    const outline = (slide: SlideRef, object: number, color: CssColor): void => {
        const outlines = marks[slide.b]?.outlines;

        // An added object keeps its colour over the changes of others.
        if (outlines !== undefined && outlines.get(object) !== colors.inserted) {
            outlines.set(object, color);
        }
    };
    const label = (slide: number, text: string, color: CssColor): void => {
        const slideMarks = marks[slide];

        if (slideMarks !== undefined && !slideMarks.labels.includes(text)) {
            slideMarks.labels.push(text);
            slideMarks.labelColor ??= color;
        }
    };

    // shortcut: the inline style lists its changes on the change list slides only; give it the side-by-side view's
    // summary component (pdflapas/diff-summary) once that is built outside blacklineSideBySide.
    // The inline style's PDF comments, each change's line by what carries it: object `o<slide>:<index>` of `b`, removed
    // object `r<slide>:<index>` of `a` on slide <slide> of `b`, the marker of slide `m<slide>` of `b` or of removed slide `s<index>`.
    const comments = new Map<string, string[]>();
    const comment = (key: string, change: DeckChange): void => {
        comments.set(key, [...(comments.get(key) ?? []), changeLine(change)]);
    };

    for (const change of diffDecks(a, b)) {
        if (inline) {
            if (change.kind === "slideAdded") {
                comment(`m${change.slide}`, change);
            } else if (change.kind === "slideRemoved") {
                comment(`s${change.slide}`, change);
            } else if (change.kind === "objectAdded") {
                comment(`o${change.slide.b}:${change.object}`, change);
            } else if (change.kind === "objectRemoved") {
                comment(`r${change.slide.b}:${change.object}`, change);
            } else if (change.kind === "slideMoved") {
                comment(`m${change.slide.b}`, change);
            } else if (change.slide === undefined) {
                // The deck's own changes go on the first slide's marker, which says so.
                label(0, "Deck properties changed", colors.changed);
                comment("m0", change);
            } else if (change.object === undefined) {
                comment(`m${change.slide.b}`, change);
            } else {
                comment(`o${change.slide.b}:${change.object.b}`, change);
            }
        }

        switch (change.kind) {
            case "slideAdded": {
                label(change.slide, "Slide added", colors.inserted);
                listed.push({ slide: { b: change.slide }, text: "added" });
                break;
            }

            case "slideRemoved": {
                removedSlides.push(change.slide);
                listed.push({ slide: { removed: change.slide }, text: `removed (slide ${change.slide + 1} of the first deck)` });
                break;
            }

            case "slideMoved": {
                label(change.slide.b, `Slide moved (was ${change.slide.a + 1})`, colors.changed);
                listed.push({ slide: change.slide, text: `moved, was slide ${change.slide.a + 1} of the first deck` });
                break;
            }

            case "objectAdded": {
                const slideMarks = marks[change.slide.b];

                slideMarks?.outlines.set(change.object, colors.inserted);
                listed.push({ slide: change.slide, text: `${change.objectKind} "${change.name}" added` });
                break;
            }

            case "objectRemoved": {
                const object = a.slides[change.slide.a]?.objects[change.object];

                if (object !== undefined) {
                    marks[change.slide.b]?.removed.push({ index: change.object, object });
                }

                listed.push({ slide: change.slide, text: `${change.objectKind} "${change.name}" removed` });
                break;
            }

            case "objectMoved": {
                outline(change.slide, change.object.b, colors.changed);
                listed.push({ slide: change.slide, text: `${objectName(change.object)} moved (${listedPixels(change.before.x)}, ${listedPixels(change.before.y)}) -> (${listedPixels(change.after.x)}, ${listedPixels(change.after.y)}) px` });
                break;
            }

            case "objectResized": {
                outline(change.slide, change.object.b, colors.changed);
                listed.push({ slide: change.slide, text: `${objectName(change.object)} resized ${listedSize(change.before.width)} x ${listedSize(change.before.height)} -> ${listedSize(change.after.width)} x ${listedSize(change.after.height)} px` });
                break;
            }

            case "textChanged": {
                const slideMarks = marks[change.slide.b];
                const object = slideMarks?.objects[change.object.b];

                if (slideMarks !== undefined && object?.kind === "text") {
                    slideMarks.objects[change.object.b] = { ...object, text: { ...object.text, paragraphs: markText(change.ops, object.text.paragraphs, colors, "both") } };
                }

                break;
            }

            // diffDecks reports no attributeChanged; listed like a style change all the same.
            case "styleChanged":
            case "attributeChanged": {
                const where = change.object === undefined ? "" : `${objectName(change.object)} `;

                if (change.slide !== undefined && change.object !== undefined) {
                    outline(change.slide, change.object.b, colors.changed);
                } else if (change.slide !== undefined) {
                    label(change.slide.b, "Slide properties changed", colors.changed);
                }

                listed.push({ ...(change.slide === undefined ? {} : { slide: change.slide }), text: `${where}${change.path} ${listedValue(change.before)} -> ${listedValue(change.after)}` });
                break;
            }

            case "imageChanged": {
                outline(change.slide, change.object.b, colors.changed);
                listed.push({ slide: change.slide, text: `${objectName(change.object)} image ${change.before} -> ${change.after}` });
                break;
            }

            case "tableCellChanged": {
                const slideMarks = marks[change.slide.b];
                const object = slideMarks?.objects[change.object.b];

                for (const cellChange of change.changes) {
                    if (cellChange.kind === "styleChanged" || cellChange.kind === "attributeChanged") {
                        outline(change.slide, change.object.b, colors.changed);
                        listed.push({ slide: change.slide, text: `${objectName(change.object)} cell (row ${change.row + 1}, column ${change.column + 1}) ${cellChange.path} ${listedValue(cellChange.before)} -> ${listedValue(cellChange.after)}` });
                        continue;
                    }

                    const cell = object?.kind === "table" ? object.table.rows[change.row]?.cells[change.column] : undefined;

                    if (slideMarks === undefined || object?.kind !== "table" || cell === undefined) {
                        continue;
                    }

                    const rows = [...object.table.rows];
                    const row = rows[change.row];

                    if (row !== undefined) {
                        const cells = [...row.cells];

                        cells[change.column] = { ...cell, text: { ...cell.text, paragraphs: markText(cellChange.ops, cell.text.paragraphs, colors, "both") } };
                        rows[change.row] = { ...row, cells };
                        slideMarks.objects[change.object.b] = { ...object, table: { ...object.table, rows } };
                    }
                }

                break;
            }
        }
    }

    // The slides of `b`, marked: removed objects faded at their paint position, outlines and the marker on top.
    const slides: { slide: NormalizedSlide; from: { b: number } | { removed: number } }[] = [];
    const marker = (labels: readonly string[], color: CssColor, key: string): NormalizedSlideObject =>
        withComments(ownTextBox("Blackline marker", 0, 0, pageWidth / 4, [ownRun(labels.join(", "), WHITE, BLACKLINE_DEFAULTS.markerPt, true)], color), comments.get(key));

    for (const [index, slide] of b.slides.entries()) {
        const slideMarks = marks[index];

        if (slideMarks === undefined) {
            continue;
        }

        const objects = slideMarks.objects.map((object, objectIndex) => withComments(object, comments.get(`o${index}:${objectIndex}`)));
        const outlines: NormalizedSlideObject[] = [];

        for (const [objectIndex, color] of [...slideMarks.outlines].sort((x, y) => x[0] - y[0])) {
            const object = slideMarks.objects[objectIndex];

            if (object !== undefined) {
                outlines.push(...outlineShape(object, color, `Blackline outline ${objectIndex}`));
            }
        }

        // Removed objects come in their first-deck order; each goes at its old index, which approximates its paint order.
        for (const removed of slideMarks.removed) {
            objects.splice(Math.min(removed.index, objects.length), 0, faded(withComments(removed.object, comments.get(`r${index}:${removed.index}`)), BLACKLINE_DEFAULTS.fadedOpacity));
            outlines.push(...outlineShape(removed.object, colors.deleted, `Blackline removed outline ${removed.index}`));
        }

        objects.push(...outlines);
        if (slideMarks.labels.length > 0 && slideMarks.labelColor !== undefined) {
            objects.push(marker(slideMarks.labels, slideMarks.labelColor, `m${index}`));
        }

        slides.push({ slide: { ...slide, objects }, from: { b: index } });
    }

    // Removed slides, faded and marked, at their first-deck index (in increasing order), which approximates their place.
    for (const removed of removedSlides) {
        const slide = a.slides[removed];

        if (slide === undefined) {
            continue;
        }

        const objects: NormalizedSlideObject[] = [];

        for (const object of slide.objects) {
            objects.push(faded(object, BLACKLINE_DEFAULTS.fadedOpacity));
        }

        objects.push(marker([`Slide removed (was ${removed + 1})`], colors.deleted, `s${removed}`));
        slides.splice(Math.min(removed, slides.length), 0, { slide: { ...slide, objects }, from: { removed } });
    }

    if (!(options.changeList ?? BLACKLINE_DEFAULTS.changeList) || listed.length === 0) {
        return { ...b, slides: slides.map(entry => entry.slide) };
    }

    // The change list: one line per change, as many slides as it fills, each line naming the blackline slide it is on.
    const slideNumberOfB = new Map<number, number>();
    const slideNumberOfRemoved = new Map<number, number>();

    for (const [position, entry] of slides.entries()) {
        if ("b" in entry.from) {
            slideNumberOfB.set(entry.from.b, position + 1);
        } else {
            slideNumberOfRemoved.set(entry.from.removed, position + 1);
        }
    }

    // In blackline slide order, the deck's own changes first; a stable sort keeps diffDecks' order inside a slide.
    const numbered: { number: number; text: string }[] = [];

    for (const entry of listed) {
        const number = entry.slide === undefined ? 0 : "removed" in entry.slide ? slideNumberOfRemoved.get(entry.slide.removed) : slideNumberOfB.get(entry.slide.b);

        numbered.push({ number: number ?? 0, text: number === undefined || number === 0 ? `Deck: ${entry.text}` : `Slide ${number}: ${entry.text}` });
    }

    numbered.sort((x, y) => x.number - y.number);
    const lines = numbered.map(entry => entry.text);

    const margin = inchesToPixels(inches(BLACKLINE_DEFAULTS.listMarginIn));
    const titleHeight = BLACKLINE_DEFAULTS.lineEm * pointsToPixels(pt(BLACKLINE_DEFAULTS.listTitlePt));
    const perSlide = Math.max(1, Math.floor((pageHeight - 2 * margin - titleHeight) / (BLACKLINE_DEFAULTS.lineEm * pointsToPixels(pt(BLACKLINE_DEFAULTS.listPt)))));
    const pages = Math.ceil(lines.length / perSlide);
    const listSlides: NormalizedSlide[] = [];

    for (let page = 0; page < pages; page++) {
        const runs = [ownRun(`Changes${pages > 1 ? ` (${page + 1} of ${pages})` : ""}`, BLACK, BLACKLINE_DEFAULTS.listTitlePt, true)];

        for (const line of lines.slice(page * perSlide, (page + 1) * perSlide)) {
            runs.push(ownRun(line, BLACK, BLACKLINE_DEFAULTS.listPt, false));
        }

        listSlides.push({ background: WHITE, color: BLACK, hidden: false, objects: [ownTextBox("Blackline change list", margin, margin, pageWidth - 2 * margin, runs)] });
    }

    return { ...b, slides: [...slides.map(entry => entry.slide), ...listSlides] };
}
