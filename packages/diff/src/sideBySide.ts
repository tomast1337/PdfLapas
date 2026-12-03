// blacklineSideBySide(): two versions of a deck as one model, each slide pair old | new on one page with the changes
// marked on each side, then summary slides listing every change (#775). Text stays text: each side is its slide's own
// objects, so every renderer draws it with no renderer code.
import type { CssColor, NormalizedPresentation, NormalizedSlide, NormalizedSlideObject, NormalizedTextRun } from "@pdflapas/model";
import { inches, inchesToPixels, pixelsToInches, pointsToPixels, pt, px } from "@pdflapas/model";
import { BLACK, BLACKLINE_DEFAULTS, blacklineColors, markText, outlineShape, ownRun, ownTextBox, WHITE, type BlacklineColors } from "./blackline";
import type { DeckChange } from "./change";
import { changeLine } from "./changeLine";
import { diffDecks } from "./deck";

/** Where the second version goes: right of the first (`sideBySide`) or below it (`stacked`). */
export type SideBySideLayout = "sideBySide" | "stacked";

export type SideBySideOptions = {
    /** Overrides some of `BLACKLINE_DEFAULTS.colors`. */
    colors?: Partial<BlacklineColors>;
    /** Default `SIDE_BY_SIDE_DEFAULTS.layout`. */
    layout?: SideBySideLayout;
    /** The labels above each side; default `SIDE_BY_SIDE_DEFAULTS.labels`. */
    labels?: { before?: string; after?: string };
};

/** The side-by-side view's own values, named once; colours, faces and the summary's text come from BLACKLINE_DEFAULTS. */
export const SIDE_BY_SIDE_DEFAULTS = Object.freeze({
    layout: "sideBySide" as SideBySideLayout,
    labels: Object.freeze({ before: "Before", after: "After" }),
    /** The label above each side, in pt; its band is one line of it plus the text inset above and below. */
    labelPt: 14,
    /** The line around each side's slide, and its width in pt. */
    frameColor: "#808080",
    framePt: 0.75,
    /** The fill of a side without a slide (an added or removed slide's other side). */
    emptyColor: "#F2F2F2",
    summaryTitle: "Summary",
    /** The summary's title and lines, in pt: larger than the blackline's change list, as its page is twice a slide. */
    summaryTitlePt: 24,
    summaryLinePt: 14,
});

/** How the summary names each kind of change, in the order it counts them. */
const KIND_NAMES: Readonly<Record<DeckChange["kind"], string>> = {
    slideAdded: "Slides added",
    slideRemoved: "Slides removed",
    slideMoved: "Slides moved",
    objectAdded: "Objects added",
    objectRemoved: "Objects removed",
    objectMoved: "Objects moved",
    objectResized: "Objects resized",
    textChanged: "Text changes",
    styleChanged: "Style changes",
    attributeChanged: "Attribute changes",
    imageChanged: "Image changes",
    tableCellChanged: "Table cell changes",
};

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

    const labels = { ...SIDE_BY_SIDE_DEFAULTS.labels, ...options.labels };

    for (const [name, value] of Object.entries(labels)) {
        if (typeof value !== "string") {
            throw new TypeError(`blacklineSideBySide: labels.${name} must be a string such as "${SIDE_BY_SIDE_DEFAULTS.labels.before}", got ${JSON.stringify(value)}`);
        }
    }

    const changes = diffDecks(a, b);

    // The pairs, in `b`'s order: a changed pair names both slides in its changes; the pairs no change names kept their
    // order in both decks (diffDecks reports every other pair as moved), so the slides left over pair in order.
    const partnerOfB = new Map<number, number>();
    const pairedA = new Set<number>();
    const removed: number[] = [];
    const added = new Set<number>();

    for (const change of changes) {
        if (change.kind === "slideRemoved") {
            removed.push(change.slide);
        } else if (change.kind === "slideAdded") {
            added.add(change.slide);
        } else if (change.slide !== undefined) {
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
    type SideMarks = { objects: NormalizedSlideObject[]; outlines: Map<number, CssColor>; status: string; labelColor: CssColor };
    const sideMarks = (deck: NormalizedPresentation): SideMarks[] => deck.slides.map(slide => ({ objects: [...slide.objects], outlines: new Map(), status: "", labelColor: BLACK }));
    const marksA = sideMarks(a);
    const marksB = sideMarks(b);
    const mark = (marks: SideMarks | undefined, object: number, edit: (object: NormalizedSlideObject) => NormalizedSlideObject): void => {
        const found = marks?.objects[object];

        if (marks !== undefined && found !== undefined) {
            marks.objects[object] = edit(found);
        }
    };

    for (const change of changes) {
        switch (change.kind) {
            case "slideAdded": {
                const marks = marksB[change.slide];

                if (marks !== undefined) {
                    marks.status = " (added)";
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

                for (const side of [marksA[change.slide.a], marks]) {
                    if (side !== undefined) {
                        side.labelColor = colors.changed;
                    }
                }

                break;
            }

            case "objectAdded": {
                marksB[change.slide.b]?.outlines.set(change.object, colors.inserted);
                break;
            }

            case "objectRemoved": {
                marksA[change.slide.a]?.outlines.set(change.object, colors.deleted);
                break;
            }

            case "objectMoved":
            case "objectResized":
            case "imageChanged": {
                marksA[change.slide.a]?.outlines.set(change.object.a, colors.changed);
                marksB[change.slide.b]?.outlines.set(change.object.b, colors.changed);
                break;
            }

            case "styleChanged":
            case "attributeChanged": {
                if (change.slide !== undefined && change.object !== undefined) {
                    marksA[change.slide.a]?.outlines.set(change.object.a, colors.changed);
                    marksB[change.slide.b]?.outlines.set(change.object.b, colors.changed);
                } else if (change.slide !== undefined) {
                    for (const side of [marksA[change.slide.a], marksB[change.slide.b]]) {
                        if (side !== undefined) {
                            side.labelColor = colors.changed;
                        }
                    }
                }

                break;
            }

            case "textChanged": {
                for (const [marks, side, index] of [
                    [marksA[change.slide.a], "a", change.object.a],
                    [marksB[change.slide.b], "b", change.object.b],
                ] as const) {
                    mark(marks, index, object => (object.kind === "text" ? { ...object, text: { ...object.text, paragraphs: markText(change.ops, object.text.paragraphs, colors, side) } } : object));
                }

                break;
            }

            case "tableCellChanged": {
                for (const cellChange of change.changes) {
                    if (cellChange.kind !== "textChanged") {
                        marksA[change.slide.a]?.outlines.set(change.object.a, colors.changed);
                        marksB[change.slide.b]?.outlines.set(change.object.b, colors.changed);
                        continue;
                    }

                    // Cells pair by row and column, so the cell has the same place in both tables.
                    for (const [marks, side, index] of [
                        [marksA[change.slide.a], "a", change.object.a],
                        [marksB[change.slide.b], "b", change.object.b],
                    ] as const) {
                        mark(marks, index, object => {
                            const row = object.kind === "table" ? object.table.rows[change.row] : undefined;
                            const cell = row?.cells[change.column];

                            if (object.kind !== "table" || row === undefined || cell === undefined) {
                                return object;
                            }

                            const rows = [...object.table.rows];
                            const cells = [...row.cells];

                            cells[change.column] = { ...cell, text: { ...cell.text, paragraphs: markText(cellChange.ops, cell.text.paragraphs, colors, side) } };
                            rows[change.row] = { ...row, cells };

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
            // shortcut: objects past their slide's edge are not clipped and can reach into the other side; clip each side when the model has a clipping group.
            for (const object of marks.objects) {
                objects.push(translated(object, origin.x, origin.y));
            }

            for (const [objectIndex, outlineColor] of [...marks.outlines].sort((x, y) => x[0] - y[0])) {
                const object = marks.objects[objectIndex];

                if (object !== undefined) {
                    objects.push(...outlineShape(translated(object, origin.x, origin.y), outlineColor, `Side by side ${side.name} outline ${objectIndex}`));
                }
            }
        }

        // shortcut: a link to a slide inside a deck keeps that deck's slide number, which names another page here; map it to its pair's page when a side-by-side needs working slide links.
        slides.push({ background: WHITE, color, hidden: false, objects });
    }

    // The summary: the count of each kind of change, then each change's line, linked to its pair's page.
    const counts = new Map<DeckChange["kind"], number>();

    for (const change of changes) {
        counts.set(change.kind, (counts.get(change.kind) ?? 0) + 1);
    }

    const entries: { text: string; bold: boolean; page?: number }[] = [];

    for (const [kind, name] of Object.entries(KIND_NAMES)) {
        // Object.entries types its keys as string; KIND_NAMES's keys are the change kinds.
        const count = counts.get(kind as DeckChange["kind"]);

        if (count !== undefined) {
            entries.push({ text: `${name}: ${count}`, bold: false });
        }
    }

    entries.push({ text: changes.length === 0 ? "The decks are identical." : `${changes.length} change${changes.length === 1 ? "" : "s"}`, bold: true });
    for (const change of changes) {
        const page = change.kind === "slideRemoved" ? pageOfA.get(change.slide) : change.kind === "slideAdded" ? pageOfB.get(change.slide) : change.slide === undefined ? undefined : pageOfB.get(change.slide.b);

        entries.push({ text: changeLine(change), bold: false, ...(page === undefined ? {} : { page }) });
    }

    const margin = inchesToPixels(inches(BLACKLINE_DEFAULTS.listMarginIn));
    const titleHeight = BLACKLINE_DEFAULTS.lineEm * pointsToPixels(pt(SIDE_BY_SIDE_DEFAULTS.summaryTitlePt));
    const perPage = Math.max(1, Math.floor((pageHeight - 2 * margin - titleHeight) / (BLACKLINE_DEFAULTS.lineEm * pointsToPixels(pt(SIDE_BY_SIDE_DEFAULTS.summaryLinePt)))));
    const summaryPages = Math.ceil(entries.length / perPage);

    for (let page = 0; page < summaryPages; page++) {
        const runs: NormalizedTextRun[] = [ownRun(`${SIDE_BY_SIDE_DEFAULTS.summaryTitle}${summaryPages > 1 ? ` (${page + 1} of ${summaryPages})` : ""}`, BLACK, SIDE_BY_SIDE_DEFAULTS.summaryTitlePt, true)];

        for (const entry of entries.slice(page * perPage, (page + 1) * perPage)) {
            const run = ownRun(entry.text, BLACK, SIDE_BY_SIDE_DEFAULTS.summaryLinePt, entry.bold);

            runs.push(entry.page === undefined ? run : { ...run, link: { href: `#slide-${entry.page}`, slide: entry.page } });
        }

        slides.push({ background: WHITE, color: BLACK, hidden: false, objects: [ownTextBox("Side by side summary", margin, margin, pageWidth - 2 * margin, runs)] });
    }

    return {
        pageSize: { width: pixelsToInches(px(pageWidth)), height: pixelsToInches(px(pageHeight)), name: "side-by-side" },
        ...(b.metadata === undefined ? {} : { metadata: b.metadata }),
        slides,
    };
}
