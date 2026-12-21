// blacklineSideBySide(): two versions of a deck as one model, each slide pair old | new on one page with the changes
// marked on each side, then summary slides listing every change (#775). Text stays text: each side is its slide's own
// objects, so every renderer draws it with no renderer code.
import type { CssColor, NormalizedPresentation, NormalizedSlide, NormalizedSlideObject, NormalizedTable } from "@pdflapas/model";
import { inchesToPixels, MODEL_VERSION, pixelsToInches, pointsToPixels, pt, px } from "@pdflapas/model";
import type { DeckChange, DiffOptions, SlideRef } from "./change";
import { blacklineColors, deletedRun, editTableRuns, faded, insertedRun, markText, outlineShape, withMovedText, type BlacklineColors } from "./blackline";
import { BLACKLINE_DEFAULTS } from "./blacklineDefaults";
import { BLACK, ownRun, ownTextBox, WHITE } from "./ownText";
import { drawnChanges } from "./deck";
import { movedOnly } from "./textMoves";
import { checkSummaryTemplate, sideBySideSummaryTemplate, type SummaryTemplate } from "./summary";
import { outlinedTable, recordTableLine, withGhostLines, type TableLines } from "./tableGhosts";
import { startingCell, tableGrid } from "./tableGrid";
import { summarySlides, versionLabels, type SummaryKind } from "./summarySlides";

/** Where the second version goes: right of the first (`sideBySide`) or below it (`stacked`). */
export type SideBySideLayout = "sideBySide" | "stacked";

export type SideBySideOptions = DiffOptions & {
    /** Overrides some of `BLACKLINE_DEFAULTS.colors`. */
    colors?: Partial<BlacklineColors>;
    /** Default `SIDE_BY_SIDE_DEFAULTS.layout`. */
    layout?: SideBySideLayout;
    /** The labels above each side; default `SIDE_BY_SIDE_DEFAULTS.labels`. */
    labels?: { before?: string; after?: string };
    /**
     * The summary slides as a component drawn by a template (`"component"`, the default; `modelToHtml` then needs
     * `components: sideBySideComponents()`), or as plain text boxes (`"text"`) for a renderer that draws no HTML
     * component, such as WASM or PDFKit.
     */
    summary?: SummaryKind;
    /**
     * The template the summary component will be drawn with (pass the same one to `sideBySideComponents`): its `rows`
     * says how many changes go on each summary slide. Default `sideBySideSummaryTemplate`; only with `summary: "component"`.
     */
    summaryTemplate?: SummaryTemplate;
};

/** The side-by-side view's own values, named once; colours, faces and the summary's text come from BLACKLINE_DEFAULTS. */
export const SIDE_BY_SIDE_DEFAULTS = Object.freeze({
    layout: "sideBySide" as SideBySideLayout,
    labels: BLACKLINE_DEFAULTS.versionLabels,
    /** The label above each side, in pt; its band is one line of it plus the text inset above and below. */
    labelPt: 14,
    /** The line around each side's slide, and its width in pt. */
    frameColor: "#808080",
    framePt: 0.75,
    /** The fill of a side without a slide (an added or removed slide's other side). */
    emptyColor: "#F2F2F2",
    summary: "component" as SummaryKind,
    summaryTitle: BLACKLINE_DEFAULTS.summaryTitle,
    /** The text summary's title and lines, in pt: larger than the blackline's change list, as its page is twice a slide. */
    summaryTitlePt: 24,
    summaryLinePt: 14,
});

/** `object` moved `dx`, `dy` px. */
function translated(object: NormalizedSlideObject, dx: number, dy: number): NormalizedSlideObject {
    const geometry = object.style.geometry;

    return { ...object, style: { ...object.style, geometry: { ...geometry, x: px(geometry.x + dx), y: px(geometry.y + dy) } } };
}

/**
 * Decks `a` and `b` side by side, as a model every renderer draws: one page per slide pair, `a`'s slide left (or above,
 * `layout: "stacked"`) and `b`'s right (or below), each under its label, paired as `diffDecks(a, b)` pairs them. The left
 * side marks what `a` has and `b` has not (deleted words struck through, removed objects outlined), the right what `b`
 * adds (inserted words underlined, added objects outlined), and both outline objects moved, resized, restyled or with
 * a changed image, each at its own place. An added or removed slide pairs with an empty side, in `a`'s order for a
 * removed one. Summary slides follow: the count of each kind of change, then each change as `changeLine` writes it,
 * linked to its pair's page. Neither deck is modified; the same decks give the same model.
 */
export function blacklineSideBySide(a: NormalizedPresentation, b: NormalizedPresentation, options: SideBySideOptions = {}): NormalizedPresentation {
    const checked = blacklineColors(options.colors ?? {});

    if (checked.kind === "invalid") {
        throw new TypeError(`blacklineSideBySide: ${checked.message}`);
    }

    const colors = checked.colors;
    const layout = options.layout ?? SIDE_BY_SIDE_DEFAULTS.layout;

    if (layout !== "sideBySide" && layout !== "stacked") {
        throw new TypeError(`blacklineSideBySide: layout must be "sideBySide" or "stacked", got ${JSON.stringify(layout)}`);
    }

    const summaryKind = options.summary ?? SIDE_BY_SIDE_DEFAULTS.summary;

    if (summaryKind !== "component" && summaryKind !== "text") {
        throw new TypeError(`blacklineSideBySide: summary must be "component" or "text", got ${JSON.stringify(summaryKind)}`);
    }

    const template = options.summaryTemplate ?? sideBySideSummaryTemplate;
    const checkedTemplate = checkSummaryTemplate(template);

    if (checkedTemplate.kind === "invalid") {
        throw new TypeError(`blacklineSideBySide: summaryTemplate: ${checkedTemplate.message}`);
    }

    if (options.summaryTemplate !== undefined && summaryKind !== "component") {
        throw new TypeError('blacklineSideBySide: summaryTemplate pages the summary component; it needs summary: "component", not "text"');
    }

    const checkedLabels = versionLabels(options.labels ?? {});

    if (checkedLabels.kind === "invalid") {
        throw new TypeError(`blacklineSideBySide: ${checkedLabels.message}`);
    }

    const labels = checkedLabels.labels;

    // Every change, those of moved text alone too (diffDecks leaves them out): their ops draw the move.
    const changes = drawnChanges(a, b, { ignoreWhitespace: options.ignoreWhitespace });

    // The pairs, in `b`'s order: a changed pair names both slides in its changes; the pairs no change names kept their
    // order in both decks (diffDecks reports every other pair as moved), so the slides left over pair in order.
    const partnerOfB = new Map<number, number>();
    const pairedA = new Set<number>();
    const removed: number[] = [];
    const added = new Set<number>();

    // An object moved to another slide names its old slide in `a` and its new one in `b`, which are not a pair.
    const acrossSlides = new Set<string>();

    for (const change of changes) {
        if (change.kind === "objectMovedToSlide") {
            acrossSlides.add(`${change.slide.a}:${change.slide.b}`);
        }
    }

    for (const change of changes) {
        if (change.kind === "slideRemoved") {
            removed.push(change.slide);
        } else if (change.kind === "slideAdded") {
            added.add(change.slide);
        } else if (change.slide !== undefined && !added.has(change.slide.b) && !acrossSlides.has(`${change.slide.a}:${change.slide.b}`)) {
            partnerOfB.set(change.slide.b, change.slide.a);
            pairedA.add(change.slide.a);
        }
    }

    const removedSet = new Set(removed);
    const leftA: number[] = [];

    for (const index of a.slides.keys()) {
        if (!pairedA.has(index) && !removedSet.has(index)) {
            leftA.push(index);
        }
    }

    const pairs: { a?: number; b?: number }[] = [];

    for (const j of b.slides.keys()) {
        const i = added.has(j) ? undefined : (partnerOfB.get(j) ?? leftA.shift());

        pairs.push(i === undefined ? { b: j } : { a: i, b: j });
    }

    // A removed slide goes right after the pair of the slide before it in `a` (removed ones come in increasing order).
    for (const i of [...removed].sort((x, y) => x - y)) {
        pairs.splice(pairs.findIndex(pair => pair.a === i - 1) + 1, 0, { a: i });
    }

    const pageOfA = new Map<number, number>();
    const pageOfB = new Map<number, number>();

    for (const [index, pair] of pairs.entries()) {
        if (pair.a !== undefined) {
            pageOfA.set(pair.a, index + 1);
        }

        if (pair.b !== undefined) {
            pageOfB.set(pair.b, index + 1);
        }
    }

    // What each slide of each deck gets: its objects (copied when marked), outlines by object, and its label's colour.
    // An edited copy (#817) has no first-deck side, so what its edits removed goes back on it, as the marked blackline
    // draws it (#832): objects of `a` faded at their old index, and by table its table in `a` and its line changes.
    type SideMarks = {
        objects: NormalizedSlideObject[];
        outlines: Map<number, CssColor>;
        status: string;
        labelColor: CssColor;
        removed: { index: number; object: NormalizedSlideObject }[];
        tables: Map<number, { tableA: NormalizedTable; rows: TableLines; columns: TableLines }>;
    };
    const sideMarks = (deck: NormalizedPresentation): SideMarks[] => deck.slides.map(slide => ({ objects: [...slide.objects], outlines: new Map(), status: "", labelColor: BLACK, removed: [], tables: new Map() }));
    const marksA = sideMarks(a);
    const marksB = sideMarks(b);
    const mark = (marks: SideMarks | undefined, object: number, edit: (object: NormalizedSlideObject) => NormalizedSlideObject): void => {
        const found = marks?.objects[object];

        if (marks !== undefined && found !== undefined) {
            marks.objects[object] = edit(found);
        }
    };

    // An added slide's edits against the slide it copies (#817) are drawn on it alone, its deleted text put back struck:
    // that slide is shown with its own pair.
    const marksOfA = (slide: SlideRef) => marksA[added.has(slide.b) ? -1 : slide.a];
    const sideOfB = (slide: SlideRef): "b" | "both" => (added.has(slide.b) ? "both" : "b");
    // A row or column change of an edited copy's table, recorded on the copy for withGhostLines.
    const copyTableLine = (change: Extract<DeckChange, { kind: "rowAdded" | "rowRemoved" | "rowMoved" | "columnAdded" | "columnRemoved" | "columnMoved" }>): void => {
        const tableA = a.slides[change.slide.a]?.objects[change.object.a];
        const tables = marksB[change.slide.b]?.tables;

        if (change.slide.copy !== true || tableA?.kind !== "table" || tables === undefined) {
            return;
        }

        const entry = tables.get(change.object.b) ?? { tableA: tableA.table, rows: { removed: [], added: [], moved: [] }, columns: { removed: [], added: [], moved: [] } };

        recordTableLine(entry, change);
        tables.set(change.object.b, entry);
    };

    for (const change of changes) {
        switch (change.kind) {
            case "slideAdded": {
                const marks = marksB[change.slide];

                if (marks !== undefined) {
                    marks.status = change.copyOf === undefined ? " (added)" : ` (added, copy of slide ${change.copyOf + 1})`;
                    marks.labelColor = colors.inserted;
                }

                break;
            }

            case "slideRemoved": {
                const marks = marksA[change.slide];

                if (marks !== undefined) {
                    marks.status = " (removed)";
                    marks.labelColor = colors.deleted;
                }

                break;
            }

            case "slideMoved": {
                const marks = marksB[change.slide.b];

                if (marks !== undefined) {
                    marks.status = " (moved)";
                }

                for (const side of [marksOfA(change.slide), marks]) {
                    if (side !== undefined) {
                        side.labelColor = colors.changed;
                    }
                }

                break;
            }

            case "objectAdded": {
                const ops = change.ops;

                marksB[change.slide.b]?.outlines.set(change.object, colors.inserted);
                if (ops !== undefined) {
                    mark(marksB[change.slide.b], change.object, object => withMovedText(object, ops, colors));
                }

                break;
            }

            case "objectRemoved": {
                const ops = change.ops;
                const object = a.slides[change.slide.a]?.objects[change.object];

                marksOfA(change.slide)?.outlines.set(change.object, colors.deleted);
                if (ops !== undefined) {
                    mark(marksOfA(change.slide), change.object, found => withMovedText(found, ops, colors));
                }

                if (change.slide.copy === true && object !== undefined) {
                    marksB[change.slide.b]?.removed.push({ index: change.object, object: ops === undefined ? object : withMovedText(object, ops, colors) });
                }

                break;
            }

            case "objectMoved":
            case "objectMovedToSlide":
            case "objectReordered":
            case "objectResized":
            case "imageChanged": {
                marksOfA(change.slide)?.outlines.set(change.object.a, colors.changed);
                marksB[change.slide.b]?.outlines.set(change.object.b, colors.changed);
                break;
            }

            case "styleChanged":
            case "attributeChanged": {
                if (change.slide !== undefined && change.object !== undefined) {
                    marksOfA(change.slide)?.outlines.set(change.object.a, colors.changed);
                    marksB[change.slide.b]?.outlines.set(change.object.b, colors.changed);
                } else if (change.slide !== undefined) {
                    for (const side of [marksOfA(change.slide), marksB[change.slide.b]]) {
                        if (side !== undefined) {
                            side.labelColor = colors.changed;
                        }
                    }
                }

                break;
            }

            case "textChanged": {
                for (const [marks, side, index] of [
                    [marksOfA(change.slide), "a", change.object.a],
                    [marksB[change.slide.b], sideOfB(change.slide), change.object.b],
                ] as const) {
                    mark(marks, index, object => (object.kind === "text" ? { ...object, text: { ...object.text, paragraphs: markText(change.ops, object.text.paragraphs, colors, side) } } : object));
                }

                break;
            }

            case "rowAdded":
            case "columnAdded": {
                const byRow = change.kind === "rowAdded";

                copyTableLine(change);

                mark(marksB[change.slide.b], change.object.b, object =>
                    editTableRuns(
                        object,
                        (row, column) => (byRow ? row : column) === change.index,
                        run => insertedRun(run, colors.inserted),
                    ),
                );
                break;
            }

            case "rowRemoved":
            case "columnRemoved": {
                const byRow = change.kind === "rowRemoved";

                copyTableLine(change);

                mark(marksOfA(change.slide), change.object.a, object =>
                    editTableRuns(
                        object,
                        (row, column) => (byRow ? row : column) === change.index,
                        run => deletedRun(run, colors.deleted),
                    ),
                );
                break;
            }

            case "rowMoved":
            case "columnMoved": {
                const byRow = change.kind === "rowMoved";

                copyTableLine(change);

                for (const [marks, index, line] of [
                    [marksOfA(change.slide), change.object.a, change.index.a],
                    [marksB[change.slide.b], change.object.b, change.index.b],
                ] as const) {
                    mark(marks, index, object =>
                        editTableRuns(
                            object,
                            (row, column) => (byRow ? row : column) === line,
                            run => ({ ...run, color: colors.moved }),
                        ),
                    );
                }

                break;
            }

            case "tableCellChanged": {
                for (const cellChange of change.changes) {
                    if (cellChange.kind !== "textChanged") {
                        marksOfA(change.slide)?.outlines.set(change.object.a, colors.changed);
                        marksB[change.slide.b]?.outlines.set(change.object.b, colors.changed);
                        continue;
                    }

                    // The cell where it was on the left, where it is on the right.
                    for (const [marks, side, index, place] of [
                        [marksOfA(change.slide), "a", change.object.a, change.was],
                        [marksB[change.slide.b], sideOfB(change.slide), change.object.b, change],
                    ] as const) {
                        mark(marks, index, object => {
                            const row = object.kind === "table" ? object.table.rows[place.row] : undefined;
                            const start = object.kind === "table" ? startingCell(tableGrid(object.table.rows), place.row, place.column) : { kind: "none" as const };
                            const cell = start.kind === "cell" ? row?.cells[start.cell] : undefined;

                            if (object.kind !== "table" || row === undefined || cell === undefined || start.kind !== "cell") {
                                return object;
                            }

                            const rows = [...object.table.rows];
                            const cells = [...row.cells];

                            cells[start.cell] = { ...cell, text: { ...cell.text, paragraphs: markText(cellChange.ops, cell.text.paragraphs, colors, side) } };
                            rows[place.row] = { ...row, cells };

                            return { ...object, table: { ...object.table, rows } };
                        });
                    }
                }

                break;
            }
        }
    }

    // The page: a cell as large as either deck's slide for each side, a label band above each.
    const sizeA = { width: inchesToPixels(a.pageSize.width), height: inchesToPixels(a.pageSize.height) };
    const sizeB = { width: inchesToPixels(b.pageSize.width), height: inchesToPixels(b.pageSize.height) };
    const cellWidth = Math.max(sizeA.width, sizeB.width);
    const cellHeight = Math.max(sizeA.height, sizeB.height);
    const inset = pointsToPixels(pt(BLACKLINE_DEFAULTS.textInsetPt));
    const band = BLACKLINE_DEFAULTS.lineEm * pointsToPixels(pt(SIDE_BY_SIDE_DEFAULTS.labelPt)) + 2 * inset;
    const pageWidth = layout === "sideBySide" ? 2 * cellWidth : cellWidth;
    const pageHeight = layout === "sideBySide" ? band + cellHeight : 2 * (band + cellHeight);
    const origins =
        layout === "sideBySide"
            ? [
                  { x: 0, y: band },
                  { x: cellWidth, y: band },
              ]
            : [
                  { x: 0, y: band },
                  { x: 0, y: 2 * band + cellHeight },
              ];
    // Checked: the defaults are #RRGGBB.
    const frameColor = SIDE_BY_SIDE_DEFAULTS.frameColor as CssColor;
    const emptyColor = SIDE_BY_SIDE_DEFAULTS.emptyColor as CssColor;
    const rectangle = (name: string, x: number, y: number, width: number, height: number, fill: CssColor): NormalizedSlideObject => ({
        kind: "shape",
        style: {
            geometry: { x: px(x), y: px(y), width: px(width), height: px(height) },
            transform: { rotation: 0, flipH: false, flipV: false, opacity: 1 },
            fill: { visible: true, color: fill },
            line: { visible: true, color: frameColor, width: pointsToPixels(pt(SIDE_BY_SIDE_DEFAULTS.framePt)), style: "solid" },
            objectName: name,
        },
        shape: { name: "rect", width: px(width), height: px(height), geometry: { kind: "rect", radius: px(0) } },
    });
    const slides: NormalizedSlide[] = [];

    for (const pair of pairs) {
        const objects: NormalizedSlideObject[] = [];
        const sides = [
            { index: pair.a, deck: a, marks: marksA, size: sizeA, label: labels.before, name: "Before" },
            { index: pair.b, deck: b, marks: marksB, size: sizeB, label: labels.after, name: "After" },
        ];
        let color = BLACK;

        for (const [position, side] of sides.entries()) {
            const origin = origins[position] ?? { x: 0, y: 0 };
            const slide = side.index === undefined ? undefined : side.deck.slides[side.index];
            const marks = side.index === undefined ? undefined : side.marks[side.index];
            const labelText = side.index === undefined ? `${side.label}: no slide` : `${side.label}: slide ${side.index + 1}${marks?.status ?? ""}`;

            objects.push(ownTextBox(`Side by side ${side.name} label`, origin.x, origin.y - band, cellWidth, [ownRun(labelText, marks?.labelColor ?? BLACK, SIDE_BY_SIDE_DEFAULTS.labelPt, true)]));
            if (slide === undefined || marks === undefined) {
                objects.push(rectangle(`Side by side ${side.name} empty`, origin.x, origin.y, cellWidth, cellHeight, emptyColor));
                continue;
            }

            // shortcut: the page has one text colour, the second slide's (the first's alone); runs state their own colour, so only text that inherits it can differ. Give each side its own when the model can scope it.
            color = slide.color;
            objects.push(rectangle(`Side by side ${side.name} slide`, origin.x, origin.y, side.size.width, side.size.height, slide.background));
            // An edited copy's removed rows and columns back where they were, struck through; a table where one does not
            // fit is outlined (the summary lists the line).
            const drawn = [...marks.objects];

            for (const [objectIndex, table] of marks.tables) {
                const object = drawn[objectIndex];

                if (object?.kind !== "table" || (table.rows.removed.length === 0 && table.columns.removed.length === 0)) {
                    continue;
                }

                const ghosts = withGhostLines(table.tableA, object.table, table.rows, table.columns, run => deletedRun(run, colors.deleted));

                drawn[objectIndex] = { ...object, table: ghosts.complete ? ghosts.table : outlinedTable(ghosts.table, colors.deleted, pointsToPixels(pt(BLACKLINE_DEFAULTS.outlinePt))) };
            }

            const outlines: NormalizedSlideObject[] = [];

            for (const [objectIndex, outlineColor] of [...marks.outlines].sort((x, y) => x[0] - y[0])) {
                const object = drawn[objectIndex];

                if (object !== undefined) {
                    outlines.push(...outlineShape(translated(object, origin.x, origin.y), outlineColor, `Side by side ${side.name} outline ${objectIndex}`));
                }
            }

            // An edited copy's removed objects in their first-deck order, each faded at its old index (its paint order, about).
            for (const removed of marks.removed.toSorted((x, y) => x.index - y.index)) {
                drawn.splice(Math.min(removed.index, drawn.length), 0, faded(removed.object, BLACKLINE_DEFAULTS.fadedOpacity));
                outlines.push(...outlineShape(translated(removed.object, origin.x, origin.y), colors.deleted, `Side by side ${side.name} removed outline ${removed.index}`));
            }

            // shortcut: objects past their slide's edge are not clipped and can reach into the other side; clip each side when the model has a clipping group.
            for (const object of drawn) {
                objects.push(translated(object, origin.x, origin.y));
            }

            objects.push(...outlines);
        }

        // shortcut: a link to a slide inside a deck keeps that deck's slide number, which names another page here; map it to its pair's page when a side-by-side needs working slide links.
        slides.push({ background: WHITE, color, hidden: false, objects });
    }

    const summary = summarySlides(changes, {
        kind: summaryKind,
        template,
        view: layout,
        labels,
        colors,
        page: { width: pageWidth, height: pageHeight },
        textPt: { title: SIDE_BY_SIDE_DEFAULTS.summaryTitlePt, line: SIDE_BY_SIDE_DEFAULTS.summaryLinePt },
        pages: { a: pageOfA, b: pageOfB },
    });

    if (summary.kind === "invalid") {
        throw new TypeError(`blacklineSideBySide: ${summary.message}`);
    }

    slides.push(...summary.slides);

    return {
        version: MODEL_VERSION,
        pageSize: { width: pixelsToInches(px(pageWidth)), height: pixelsToInches(px(pageHeight)), name: "side-by-side" },
        ...(b.metadata === undefined ? {} : { metadata: b.metadata }),
        slides,
    };
}
