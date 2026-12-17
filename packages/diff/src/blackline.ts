// blacklineModel(): deck `b` with diffDecks(a, b)'s changes marked using only what the HTML profile already draws
// (run colour, underline and strike, object opacity, rectangle shapes, text boxes), so every renderer draws it (#731).
import type { CssColor, NormalizedPresentation, NormalizedSlide, NormalizedSlideObject, NormalizedTable, NormalizedTableCell, NormalizedTableRow, NormalizedTextParagraph, NormalizedTextRun } from "@pdflapas/model";
import { inches, inchesToPixels, pointsToPixels, pt, px } from "@pdflapas/model";
import type { DeckChange, DiffOptions, ObjectRef, SlideRef, TextMoveEnd, TextOp } from "./change";
import { BLACKLINE_DEFAULTS } from "./blacklineDefaults";
import { changeLine, listedPixels, listedSize, listedValue } from "./changeLine";
import { drawnChanges } from "./deck";
import { movedOnly } from "./textMoves";
import { BLACK, ownRun, ownTextBox, WHITE } from "./ownText";
import { checkSummaryTemplate, sideBySideSummaryTemplate, type SummaryTemplate } from "./summary";
import { outlinedTable, recordTableLine, withGhostLines, type TableLines } from "./tableGhosts";
import { startingCell, tableGrid } from "./tableGrid";
import { summarySlides, versionLabels, type SummaryKind } from "./summarySlides";

/** The colours a blackline marks changes in, `#RRGGBB`. */
export type BlacklineColors = {
    /** Inserted words (underlined), added objects and slides. */
    inserted: string;
    /** Deleted words (struck through), removed objects and slides. */
    deleted: string;
    /** Moved, resized or restyled objects, changed images, moved or restyled slides. */
    changed: string;
    /** Moved text (double struck at its old place, double underlined at its new one), moved table rows and columns. */
    moved: string;
};

/** The colours as checked: BlacklineColors as CssColor. */
export type CheckedColors = { inserted: CssColor; deleted: CssColor; changed: CssColor; moved: CssColor };

/**
 * How a blackline shows the changes: `marked` (default) in BLACKLINE_DEFAULTS.colors; `inline` in
 * BLACKLINE_DEFAULTS.inlineColors (inserted green, deleted red) with each change also a PDF comment on its object.
 */
export type BlacklineStyle = "marked" | "inline";

export type BlacklineOptions = DiffOptions & {
    /** Default `marked`. */
    style?: BlacklineStyle;
    /** Overrides some of the style's colours (`BLACKLINE_DEFAULTS.colors` or `inlineColors`). */
    colors?: Partial<BlacklineColors>;
    /** Whether to append slides listing the changes (the change list, or the summary); default true. */
    changeList?: boolean;
    /**
     * Ends the deck with the side-by-side view's summary instead of the change list: every change counted and listed,
     * linked to its slide, as a component drawn by a template (`"component"`; `modelToHtml` then needs
     * `components: sideBySideComponents()`) or as plain text boxes (`"text"`) for WASM or PDFKit. Absent (the default):
     * the change list, which needs no `components`.
     */
    summary?: SummaryKind;
    /** The summary's names for the two versions; default `BLACKLINE_DEFAULTS.versionLabels`. Only with `summary`. */
    labels?: { before?: string; after?: string };
    /**
     * The template the summary component will be drawn with (pass the same one to `sideBySideComponents`): its `rows`
     * says how many changes go on each summary slide. Default `sideBySideSummaryTemplate`; only with `summary: "component"`.
     */
    summaryTemplate?: SummaryTemplate;
};

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/u;

/** BLACKLINE_DEFAULTS.colors with `overrides` over them, each checked to be #RRGGBB, or what is wrong with one. */
export function blacklineColors(overrides: Partial<BlacklineColors>): { kind: "colors"; colors: CheckedColors } | { kind: "invalid"; message: string } {
    const colors = { ...BLACKLINE_DEFAULTS.colors, ...overrides };

    for (const [name, value] of Object.entries(colors)) {
        if (typeof value !== "string" || !HEX_COLOR.test(value)) {
            return { kind: "invalid", message: `colors.${name} must be a #RRGGBB colour such as "${BLACKLINE_DEFAULTS.colors.inserted}", got ${JSON.stringify(value)}` };
        }
    }

    // Checked above to be #RRGGBB, one of the forms CssColor holds.
    return { kind: "colors", colors: colors as CheckedColors };
}

/** An outline of `object`'s frame in `color`, named `name`: a separate rectangle on top, so its own border is never changed. */
export function outlineShape(object: NormalizedSlideObject, color: CssColor, name: string, dashes: readonly number[] = []): NormalizedSlideObject[] {
    const { x, y, width, height } = object.style.geometry;
    const lineWidth = pointsToPixels(pt(BLACKLINE_DEFAULTS.outlinePt));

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
                line: { visible: true, color, width: lineWidth, ...(dashes.length === 0 ? { style: "solid" } : { style: "dashed", dashArray: dashes.map(dash => dash * lineWidth).join(" ") }) },
                objectName: name,
            },
            shape: { name: "rect", width, height, geometry: { kind: "rect", radius: px(0) } },
        },
    ];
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
export function markText(ops: readonly TextOp[], paragraphs: readonly NormalizedTextParagraph[], colors: { inserted: CssColor; deleted: CssColor; moved: CssColor }, side: MarkedText): NormalizedTextParagraph[] {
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
            // An inserted break shows its mark, underlined, at the end of the line it ends; a deleted one its mark, struck,
            // in place of the break. shortcut: a break before any text has no format to draw its mark in and shows none.
            const mark = op.kind === "paragraphBreak" ? "¶" : "↵";

            if (op.op === "insert" && lastFormat !== undefined) {
                runs.push(insertedRun({ ...lastFormat, text: mark, softBreakBefore: false }, colors.inserted));
            }

            if (op.op === "delete" && side === "both") {
                if (lastFormat !== undefined) {
                    runs.push(deletedRun({ ...lastFormat, text: mark, softBreakBefore: false }, colors.deleted));
                }
            } else if (op.kind === "lineBreak") {
                softBreak = true;
            } else {
                const paragraph = paragraphs[index];

                if (paragraph !== undefined) {
                    const { lineStartFaces, lineExtents, ...properties } = paragraph;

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
        if (op.move !== undefined && op.op !== "equal") {
            runs.push(movedRun(run, colors.moved, op.op === "insert"));
        } else if (op.op === "insert") {
            runs.push(insertedRun(run, colors.inserted));
        } else if (op.op === "delete") {
            runs.push(deletedRun(run, colors.deleted));
        } else {
            runs.push(run);
        }
    }

    return marked;
}

/**
 * `object`, a text object only one deck has, with the text that moved out of it or into it (`ops`, objectRemoved's or
 * objectAdded's) marked as moved text and any edit inside a move as an edit; its other text stays as it is, since the
 * object's outline already says it was removed or added. Any other object as it is.
 */
export function withMovedText(object: NormalizedSlideObject, ops: readonly TextOp[], colors: { inserted: CssColor; deleted: CssColor; moved: CssColor }): NormalizedSlideObject {
    if (object.kind !== "text") {
        return object;
    }

    const kept: TextOp[] = [];

    for (const op of ops) {
        kept.push(op.kind === "text" && (op.move !== undefined || op.within !== undefined) ? op : { ...op, op: "equal" });
    }

    return { ...object, text: { ...object.text, paragraphs: markText(kept, object.text.paragraphs, colors, "both") } };
}

/** `change`'s line without the slide it starts with, for a list that names the slide itself. */
function withoutSlide(change: DeckChange): string {
    const line = changeLine(change);

    return line.slice(line.indexOf(": ") + 2);
}

/** `object` with `lines` added to its review comments (NormalizedObjectStyle.comments), or as it is without any. */
function withComments(object: NormalizedSlideObject, lines: readonly string[] | undefined): NormalizedSlideObject {
    return lines === undefined ? object : { ...object, style: { ...object.style, comments: [...(object.style.comments ?? []), ...lines] } };
}

/**
 * `object`, a table, with every run of the cells `where` picks (by the row and grid column they start at, tableGrid)
 * rebuilt by `edit`; any other object as it is.
 */
export function editTableRuns(object: NormalizedSlideObject, where: (row: number, column: number) => boolean, edit: (run: NormalizedTextRun) => NormalizedTextRun): NormalizedSlideObject {
    if (object.kind !== "table") {
        return object;
    }

    const rows: NormalizedTableRow[] = [];
    const grid = tableGrid(object.table.rows);

    for (const [rowIndex, row] of object.table.rows.entries()) {
        const cells: NormalizedTableCell[] = [];

        for (const [cellIndex, cell] of row.cells.entries()) {
            if (!where(rowIndex, grid.starts[rowIndex]?.[cellIndex] ?? cellIndex)) {
                cells.push(cell);
                continue;
            }

            const paragraphs: NormalizedTextParagraph[] = [];

            for (const paragraph of cell.text.paragraphs) {
                paragraphs.push({ ...paragraph, runs: paragraph.runs.map(edit) });
            }

            cells.push({ ...cell, text: { ...cell.text, paragraphs } });
        }

        rows.push({ ...row, cells });
    }

    return { ...object, table: { ...object.table, rows } };
}

/** A run underlined in `color`: inserted text. */
export function insertedRun(run: NormalizedTextRun, color: CssColor): NormalizedTextRun {
    return { ...run, color, decoration: { ...run.decoration, underline: true, underlineColor: color } };
}

/** A run struck through in `color`: deleted text. */
export function deletedRun(run: NormalizedTextRun, color: CssColor): NormalizedTextRun {
    return { ...run, color, decoration: { ...run.decoration, strike: true } };
}

/** A run of moved text in `color`: double underlined at its new place (`to`), double struck at its old one. */
export function movedRun(run: NormalizedTextRun, color: CssColor, to: boolean): NormalizedTextRun {
    return to ? { ...run, color, decoration: { ...run.decoration, underline: true, underlineStyle: "double", underlineColor: color } } : { ...run, color, decoration: { ...run.decoration, strike: true, doubleStrike: true } };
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

    const summaryKind = options.summary;

    if (summaryKind !== undefined && summaryKind !== "component" && summaryKind !== "text") {
        throw new TypeError(`blacklineModel: summary must be "component" or "text", got ${JSON.stringify(summaryKind)}`);
    }

    if (options.labels !== undefined && summaryKind === undefined) {
        throw new TypeError('blacklineModel: labels name the versions in the summary; pass summary: "component" or "text" too');
    }

    const checkedLabels = versionLabels(options.labels ?? {});

    if (checkedLabels.kind === "invalid") {
        throw new TypeError(`blacklineModel: ${checkedLabels.message}`);
    }

    const template = options.summaryTemplate ?? sideBySideSummaryTemplate;
    const checkedTemplate = checkSummaryTemplate(template);

    if (checkedTemplate.kind === "invalid") {
        throw new TypeError(`blacklineModel: summaryTemplate: ${checkedTemplate.message}`);
    }

    if (options.summaryTemplate !== undefined && summaryKind !== "component") {
        throw new TypeError('blacklineModel: summaryTemplate pages the summary component; it needs summary: "component"');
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
    // Removed table rows and columns go back, struck, after every other mark (withGhostLines): by table of `b`, its
    // table in `a`, its line changes, and their lines for the change list should a ghost not fit.
    type SlideMarks = {
        objects: NormalizedSlideObject[];
        outlines: Map<number, CssColor>;
        /** Objects of `a` drawn faded at their old index: removed, or moved to another slide (outlined in `color`, labelled). */
        removed: { index: number; object: NormalizedSlideObject; color: CssColor; label?: string }[];
        /** Labels on objects of `b` by index: an object moved from another slide. */
        objectLabels: Map<number, string>;
        /** Objects of `a` by index in `b`: the old frame of a moved or resized object, outlined dashed. */
        oldFrames: Map<number, NormalizedSlideObject>;
        labels: string[];
        labelColor?: CssColor;
        tables: Map<number, { tableA: NormalizedTable; rows: TableLines; columns: TableLines; lines: string[] }>;
    };
    const marks: SlideMarks[] = [];

    for (const slide of b.slides) {
        marks.push({ objects: [...slide.objects], outlines: new Map(), removed: [], objectLabels: new Map(), oldFrames: new Map(), labels: [], tables: new Map() });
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
    const oldFrame = (slide: SlideRef, object: ObjectRef): void => {
        const old = a.slides[slide.a]?.objects[object.a];

        if (old !== undefined) {
            marks[slide.b]?.oldFrames.set(object.b, old);
        }
    };
    const label = (slide: number, text: string, color: CssColor): void => {
        const slideMarks = marks[slide];

        if (slideMarks !== undefined && !slideMarks.labels.includes(text)) {
            slideMarks.labels.push(text);
            slideMarks.labelColor ??= color;
        }
    };

    // A row or column change recorded on its table of `b` (rowX, columnX: the line changes withGhostLines places ghosts by).
    const tableLines = (change: Extract<DeckChange, { kind: "rowAdded" | "rowRemoved" | "rowMoved" | "columnAdded" | "columnRemoved" | "columnMoved" }>) => {
        const tableA = a.slides[change.slide.a]?.objects[change.object.a];
        const tables = marks[change.slide.b]?.tables;

        if (tableA?.kind !== "table" || tables === undefined) {
            return undefined;
        }

        const entry = tables.get(change.object.b) ?? { tableA: tableA.table, rows: { removed: [], added: [], moved: [] }, columns: { removed: [], added: [], moved: [] }, lines: [] };

        recordTableLine(entry, change);
        tables.set(change.object.b, entry);

        return entry;
    };

    // The inline style's PDF comments, each change's line by what carries it: object `o<slide>:<index>` of `b`, removed
    // object `r<slide>:<index>` of `a` on slide <slide> of `b`, the marker of slide `m<slide>` of `b` or of removed slide `s<index>`.
    const comments = new Map<string, string[]>();
    const comment = (key: string, change: DeckChange): void => {
        if (!movedOnly(change)) {
            comments.set(key, [...(comments.get(key) ?? []), changeLine(change)]);
        }
    };

    // Every change, those of moved text alone too (diffDecks leaves them out): their ops draw the move.
    const changes = drawnChanges(a, b, { ignoreWhitespace: options.ignoreWhitespace });

    for (const change of changes) {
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
            } else if (change.kind === "objectMovedToSlide") {
                comment(`o${change.to.b}:${change.object.b}`, change);
                comment(`r${change.from.b}:${change.object.a}`, change);
            } else if (change.kind === "textMoved") {
                // Each end's object, the removed one of a whole removed object (#832).
                const key = (end: TextMoveEnd): string => (end.whole === undefined ? `o${end.slide.b}:${end.object.b}` : `${end.whole === "removed" ? "r" : "o"}${end.slide.b}:${end.object}`);

                comment(key(change), change);
                if (key(change.from) !== key(change)) {
                    comment(key(change.from), change);
                }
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
                label(change.slide, change.copyOf === undefined ? "Slide added" : `Slide added (copy of ${change.copyOf + 1})`, colors.inserted);
                listed.push({ slide: { b: change.slide }, text: withoutSlide(change) });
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
                const object = slideMarks?.objects[change.object];

                if (slideMarks !== undefined && object !== undefined && change.ops !== undefined) {
                    slideMarks.objects[change.object] = withMovedText(object, change.ops, colors);
                }

                slideMarks?.outlines.set(change.object, colors.inserted);
                listed.push({ slide: change.slide, text: `${change.objectKind} "${change.name}" added` });
                break;
            }

            case "objectRemoved": {
                const object = a.slides[change.slide.a]?.objects[change.object];

                if (object !== undefined) {
                    marks[change.slide.b]?.removed.push({ index: change.object, object: change.ops === undefined ? object : withMovedText(object, change.ops, colors), color: colors.deleted });
                }

                listed.push({ slide: change.slide, text: `${change.objectKind} "${change.name}" removed` });
                break;
            }

            case "objectMoved": {
                outline(change.slide, change.object.b, colors.changed);
                oldFrame(change.slide, change.object);
                listed.push({ slide: change.slide, text: `${objectName(change.object)} moved (${listedPixels(change.before.x)}, ${listedPixels(change.before.y)}) -> (${listedPixels(change.after.x)}, ${listedPixels(change.after.y)}) px` });
                break;
            }

            case "objectMovedToSlide": {
                const object = a.slides[change.from.a]?.objects[change.object.a];

                if (object !== undefined) {
                    marks[change.from.b]?.removed.push({ index: change.object.a, object, color: colors.changed, label: `Moved to slide ${change.to.b + 1}` });
                }

                outline(change.slide, change.object.b, colors.changed);
                marks[change.to.b]?.objectLabels.set(change.object.b, `Moved from slide ${change.from.a + 1}`);
                listed.push({ slide: change.to, text: withoutSlide(change) });
                break;
            }

            case "objectReordered": {
                outline(change.slide, change.object.b, colors.changed);
                listed.push({ slide: change.slide, text: `${objectName(change.object)} ${change.inFront ? "brought in front of" : "sent behind"} ${objectName(change.other)}` });
                break;
            }

            case "objectResized": {
                outline(change.slide, change.object.b, colors.changed);
                oldFrame(change.slide, change.object);
                listed.push({ slide: change.slide, text: `${objectName(change.object)} resized ${listedSize(change.before.width)} x ${listedSize(change.before.height)} -> ${listedSize(change.after.width)} x ${listedSize(change.after.height)} px` });
                break;
            }

            // Its text is marked by the textChanged changes of both ends, whose ops carry the move.
            case "textMoved": {
                listed.push({ slide: change.slide, text: withoutSlide(change) });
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

            case "rowAdded":
            case "columnAdded":
            case "rowMoved":
            case "columnMoved": {
                tableLines(change);
                const slideMarks = marks[change.slide.b];
                const object = slideMarks?.objects[change.object.b];
                const index = typeof change.index === "number" ? change.index : change.index.b;
                const added = change.kind === "rowAdded" || change.kind === "columnAdded";

                if (slideMarks !== undefined && object !== undefined) {
                    slideMarks.objects[change.object.b] = editTableRuns(
                        object,
                        (row, column) => (change.kind === "rowAdded" || change.kind === "rowMoved" ? row : column) === index,
                        run => (added ? insertedRun(run, colors.inserted) : { ...run, color: colors.moved }),
                    );
                }

                if (!added) {
                    listed.push({ slide: change.slide, text: withoutSlide(change) });
                }

                break;
            }

            case "rowRemoved":
            case "columnRemoved": {
                tableLines(change)?.lines.push(withoutSlide(change));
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

                    // The cell starting at the change's grid position (a merged cell's start), as tableGrid lays it out.
                    const start = object?.kind === "table" ? startingCell(tableGrid(object.table.rows), change.row, change.column) : { kind: "none" as const };
                    const cell = object?.kind === "table" && start.kind === "cell" ? object.table.rows[change.row]?.cells[start.cell] : undefined;

                    if (slideMarks === undefined || object?.kind !== "table" || cell === undefined || start.kind !== "cell") {
                        continue;
                    }

                    const rows = [...object.table.rows];
                    const row = rows[change.row];

                    if (row !== undefined) {
                        const cells = [...row.cells];

                        cells[start.cell] = { ...cell, text: { ...cell.text, paragraphs: markText(cellChange.ops, cell.text.paragraphs, colors, "both") } };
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
    // A label just above an object's top left corner (inside the page), white on `color`, so it hides none of the
    // object: where a moved object went or came from.
    const objectLabel = (object: NormalizedSlideObject, text: string, color: CssColor): NormalizedSlideObject => {
        const { x, y } = object.style.geometry;
        const label = ownTextBox("Blackline object label", x, y, pageWidth / 4, [ownRun(text, WHITE, BLACKLINE_DEFAULTS.listPt, true)], color);

        return { ...label, style: { ...label.style, geometry: { ...label.style.geometry, y: px(Math.max(0, y - (label.style.geometry.height ?? 0))) } } };
    };
    const marker = (labels: readonly string[], color: CssColor, key: string): NormalizedSlideObject =>
        withComments(ownTextBox("Blackline marker", 0, 0, pageWidth / 4, [ownRun(labels.join(", "), WHITE, BLACKLINE_DEFAULTS.markerPt, true)], color), comments.get(key));

    for (const [index, slide] of b.slides.entries()) {
        const slideMarks = marks[index];

        if (slideMarks === undefined) {
            continue;
        }

        // Each removed row and column back where it was, struck through; one that does not fit outlines its table and is listed.
        for (const [objectIndex, table] of slideMarks.tables) {
            const object = slideMarks.objects[objectIndex];

            if (object?.kind !== "table" || (table.rows.removed.length === 0 && table.columns.removed.length === 0)) {
                continue;
            }

            const ghosts = withGhostLines(table.tableA, object.table, table.rows, table.columns, run => deletedRun(run, colors.deleted));

            slideMarks.objects[objectIndex] = { ...object, table: ghosts.complete ? ghosts.table : outlinedTable(ghosts.table, colors.deleted, pointsToPixels(pt(BLACKLINE_DEFAULTS.outlinePt))) };
            if (!ghosts.complete) {
                for (const line of table.lines) {
                    listed.push({ slide: { b: index }, text: line });
                }
            }
        }

        const objects = slideMarks.objects.map((object, objectIndex) => withComments(object, comments.get(`o${index}:${objectIndex}`)));
        const outlines: NormalizedSlideObject[] = [];

        for (const [objectIndex, old] of [...slideMarks.oldFrames].sort((x, y) => x[0] - y[0])) {
            outlines.push(...outlineShape(old, colors.changed, `Blackline old frame ${objectIndex}`, BLACKLINE_DEFAULTS.oldFrameDashes));
        }

        for (const [objectIndex, color] of [...slideMarks.outlines].sort((x, y) => x[0] - y[0])) {
            const object = slideMarks.objects[objectIndex];

            if (object !== undefined) {
                outlines.push(...outlineShape(object, color, `Blackline outline ${objectIndex}`));
            }
        }

        // Removed objects in their first-deck order; each goes at its old index, which approximates its paint order.
        for (const removed of slideMarks.removed.toSorted((x, y) => x.index - y.index)) {
            objects.splice(Math.min(removed.index, objects.length), 0, faded(withComments(removed.object, comments.get(`r${index}:${removed.index}`)), BLACKLINE_DEFAULTS.fadedOpacity));
            outlines.push(...outlineShape(removed.object, removed.color, `Blackline removed outline ${removed.index}`));
            if (removed.label !== undefined) {
                outlines.push(objectLabel(removed.object, removed.label, removed.color));
            }
        }

        for (const [objectIndex, text] of slideMarks.objectLabels) {
            const object = slideMarks.objects[objectIndex];

            if (object !== undefined) {
                outlines.push(objectLabel(object, text, colors.changed));
            }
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

    if (!(options.changeList ?? BLACKLINE_DEFAULTS.changeList) || (summaryKind === undefined && listed.length === 0)) {
        return { ...b, slides: slides.map(entry => entry.slide) };
    }

    // The blackline slide each slide of `b` and each removed slide of `a` became, numbered from 1.
    const slideNumberOfB = new Map<number, number>();
    const slideNumberOfRemoved = new Map<number, number>();

    for (const [position, entry] of slides.entries()) {
        if ("b" in entry.from) {
            slideNumberOfB.set(entry.from.b, position + 1);
        } else {
            slideNumberOfRemoved.set(entry.from.removed, position + 1);
        }
    }

    if (summaryKind !== undefined) {
        const summary = summarySlides(changes, {
            kind: summaryKind,
            template,
            view: style,
            labels: checkedLabels.labels,
            colors,
            page: { width: pageWidth, height: pageHeight },
            textPt: { title: BLACKLINE_DEFAULTS.listTitlePt, line: BLACKLINE_DEFAULTS.listPt },
            pages: { a: slideNumberOfRemoved, b: slideNumberOfB },
        });

        if (summary.kind === "invalid") {
            throw new TypeError(`blacklineModel: ${summary.message}`);
        }

        return { ...b, slides: [...slides.map(entry => entry.slide), ...summary.slides] };
    }

    // The change list: one line per change, as many slides as it fills, each line naming the blackline slide it is on.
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
