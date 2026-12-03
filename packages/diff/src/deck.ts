// diffDecks(): the changes between two versions of a deck, as model values.
import type { NormalizedPresentation, NormalizedSlideObject, NormalizedTextRun } from "@pdflapas/model";
import type { CellChange, DeckChange, DiffOptions, HtmlAttributes, ObjectRef, SlideRef, TextOp } from "./change";
import { copySource, inOrderRun, MOVED_TEXT_WORDS, pairAcross, pairItems, type Pairing, type PairingItem } from "./pairing";
import { diffParagraphs, textWords, type DiffParagraph, type DiffRun, type RunFormat } from "./text";
import { canonicalJson, contentHash, diffValues, type PropertyChange } from "./value";

/** What the diff reads of an object's style: its frame and name; every other field is a property. */
type DiffStyle = { readonly geometry: { readonly x: number; readonly y: number; readonly width?: number; readonly height?: number }; readonly objectName: string };

/** What the diff reads of a shape: its name and geometry kind (its size repeats the frame's). */
type DiffShape = { readonly name: string; readonly width?: number; readonly height?: number; readonly geometry: { readonly kind: string } };

type DiffTextBox<Run extends DiffRun> = { readonly paragraphs: readonly DiffParagraph<Run>[] };

/**
 * What the diff reads of a slide object, by kind; fields it does not name are compared as properties. `html` holds what
 * profile HTML has that diffHtml does not read into model fields (a model object has none).
 */
export type DiffObject<Run extends DiffRun> = { readonly style: DiffStyle; readonly html?: HtmlAttributes } & (
    | { readonly kind: "text"; readonly text: DiffTextBox<Run>; readonly shape?: DiffShape }
    | { readonly kind: "shape"; readonly shape: DiffShape }
    | { readonly kind: "image"; readonly image: { readonly source: string; readonly sizing: { readonly type: string } } }
    | {
          readonly kind: "table";
          readonly table: {
              readonly columns?: readonly number[];
              readonly rows: readonly { readonly height?: number; readonly cells: readonly { readonly text: DiffTextBox<Run>; readonly colspan?: number; readonly rowspan?: number; readonly html?: HtmlAttributes }[] }[];
          };
      }
    | { readonly kind: "chart"; readonly chart: unknown }
    | { readonly kind: "chartExtension"; readonly svg: string; readonly altText?: string }
    | { readonly kind: "component"; readonly component: unknown }
);

/**
 * What the diff reads of a deck: a model deck (NormalizedPresentation) is one, and diffHtml reads one from profile HTML.
 * A slide's fields but `objects` are its properties.
 */
export type DiffDeck<Run extends DiffRun> = {
    readonly pageSize: unknown;
    readonly metadata?: unknown;
    readonly html?: HtmlAttributes;
    readonly slides: readonly { readonly objects: readonly DiffObject<Run>[] }[];
};

/**
 * The changes from deck `a` to deck `b`, in a fixed order: the deck's own properties, removed slides, then each slide of
 * `b` in order (added, or moved and changed: its properties, removed objects, then each object of `b`'s slide).
 * Slides and objects pair by content first, position second (`pairItems`); identical decks give no changes, and the same
 * decks always the same list. The decks are model values (`getModel()`, or `parseModel()` for model JSON from elsewhere)
 * and are not modified. `options.ignoreWhitespace` compares text without its spacing (DiffOptions).
 */
export function diffDecks(a: NormalizedPresentation, b: NormalizedPresentation, options: DiffOptions = {}): DeckChange[] {
    return diffDeckValues<NormalizedTextRun>(a, b, checkedDiffOptions(options));
}

/** `options` when each is of its type; throws, naming the option, otherwise: they come from the caller. */
export function checkedDiffOptions(options: DiffOptions): DiffOptions {
    if (options.ignoreWhitespace !== undefined && typeof options.ignoreWhitespace !== "boolean") {
        throw new TypeError(`ignoreWhitespace must be true or false, got ${JSON.stringify(options.ignoreWhitespace)}`);
    }

    return options;
}

/** diffDecks over any DiffDeck: model decks, or decks diffHtml read from HTML. */
export function diffDeckValues<Run extends DiffRun>(a: DiffDeck<Run>, b: DiffDeck<Run>, options: DiffOptions): DeckChange<RunFormat<Run>>[] {
    const changes: DeckChange<RunFormat<Run>>[] = [];
    const deckProperties: PropertyChange[] = [];

    diffValues("pageSize", a.pageSize, b.pageSize, deckProperties);
    diffValues("metadata", a.metadata, b.metadata, deckProperties);
    diffValues("html", a.html, b.html, deckProperties);
    for (const property of deckProperties) {
        changes.push({ kind: "styleChanged", ...property });
    }

    // Each object's pairing item, once, for pairing both the slides and their objects.
    const objectItems = (deck: DiffDeck<Run>): PairingItem[][] => {
        const slides: PairingItem[][] = [];

        for (const slide of deck.slides) {
            const items: PairingItem[] = [];

            // What pairs an object: its kind, its whole value (images by hash), what it holds, its words and its frame.
            for (const object of slide.objects) {
                const words: string[] = [];
                let content = "";
                // The object as compared whole: an image's source and a chart extension's SVG by hash.
                let whole: DiffObject<Run> = object;

                if (object.kind === "text") {
                    words.push(...textWords(object.text.paragraphs));
                    content = canonicalJson({ shape: object.shape?.name, words });
                } else if (object.kind === "table") {
                    const cells: string[][] = [];

                    for (const row of object.table.rows) {
                        const texts: string[] = [];

                        for (const cell of row.cells) {
                            const cellWords = textWords(cell.text.paragraphs);

                            words.push(...cellWords);
                            texts.push(cellWords.join(" "));
                        }

                        cells.push(texts);
                    }

                    content = canonicalJson(cells);
                } else if (object.kind === "image") {
                    content = contentHash(object.image.source);
                    whole = { ...object, image: { ...object.image, source: content } };
                } else if (object.kind === "shape") {
                    content = canonicalJson([object.shape.name, object.shape.geometry.kind]);
                } else if (object.kind === "chart") {
                    content = canonicalJson(object.chart);
                } else if (object.kind === "chartExtension") {
                    content = contentHash(object.svg);
                    whole = { ...object, svg: content };
                } else {
                    content = canonicalJson(object.component);
                }

                const tokens = new Map<string, number>();

                for (const word of words) {
                    tokens.set(word, (tokens.get(word) ?? 0) + 1);
                }

                const { geometry, objectName, ...look } = whole.style;

                items.push({
                    group: object.kind,
                    exact: canonicalJson(whole),
                    content,
                    tokens,
                    tokenCount: words.length,
                    frame: canonicalJson(geometry),
                    look: canonicalJson({ ...whole, style: look }),
                    name: objectName,
                });
            }

            slides.push(items);
        }

        return slides;
    };
    const objectsA = objectItems(a);
    const objectsB = objectItems(b);
    // A slide pairs by its objects: unchanged as a whole, or edited when they share words and objects.
    const slideItems = (deck: DiffDeck<Run>, objects: PairingItem[][]): PairingItem[] => {
        const items: PairingItem[] = [];

        for (const [index, slide] of deck.slides.entries()) {
            const tokens = new Map<string, number>();
            const exact: string[] = [];
            let tokenCount = 0;

            for (const item of objects[index] ?? []) {
                exact.push(item.exact);
                for (const [token, count] of [...item.tokens, [`\u0001${item.group}\u0000${item.content}`, 1] as const]) {
                    tokens.set(token, (tokens.get(token) ?? 0) + count);
                    tokenCount += count;
                }
            }

            const slideExact = canonicalJson({ ...slide, objects: exact });
            // Its title: the words of its first text object, if any.
            let title: string | undefined;

            for (const object of slide.objects) {
                if (object.kind === "text") {
                    title = textWords(object.text.paragraphs).join(" ");
                    break;
                }
            }

            items.push({ group: "slide", exact: slideExact, content: slideExact, tokens, tokenCount, ...(title === undefined ? {} : { title }) });
        }

        return items;
    };
    const itemsA = slideItems(a, objectsA);
    const itemsB = slideItems(b, objectsB);
    const slides = pairItems(itemsA, itemsB);

    for (const index of slides.removed) {
        changes.push({ kind: "slideRemoved", slide: index });
    }

    // A paired slide moved when the longest run of pairs in the same order in both decks, the one that moved least, leaves it out.
    const kept = inOrderRun(slides.pairs);
    const partnerOfB = new Map<number, number>();

    for (const [i, j] of slides.pairs) {
        partnerOfB.set(j, i);
    }

    // Each paired slide's objects paired, by its index in b; then the objects removed from one paired slide and added
    // to another, paired across slides (pairAcross): one object moved to another slide.
    const objectPairings = new Map<number, Pairing>();
    const removedObjects: { slide: SlideRef; object: number; item: PairingItem }[] = [];
    const addedObjects: { slide: SlideRef; object: number; item: PairingItem }[] = [];

    for (const [i, j] of slides.pairs) {
        const pairing = pairItems(objectsA[i] ?? [], objectsB[j] ?? []);

        objectPairings.set(j, pairing);
        for (const index of pairing.removed) {
            const item = objectsA[i]?.[index];

            if (item !== undefined) {
                removedObjects.push({ slide: { a: i, b: j }, object: index, item });
            }
        }

        for (const index of pairing.added) {
            const item = objectsB[j]?.[index];

            if (item !== undefined) {
                addedObjects.push({ slide: { a: i, b: j }, object: index, item });
            }
        }
    }

    removedObjects.sort((x, y) => x.slide.a - y.slide.a || x.object - y.object);
    // movedFrom: by `<slide of b>:<object>`, the slide pair and object it came from; movedAway: `<slide of a>:<object>`.
    const movedFrom = new Map<string, { slide: SlideRef; object: number }>();
    const movedAway = new Set<string>();

    for (const [removedIndex, addedIndex] of pairAcross(
        removedObjects.map(entry => entry.item),
        addedObjects.map(entry => entry.item),
    )) {
        const from = removedObjects[removedIndex];
        const to = addedObjects[addedIndex];

        if (from !== undefined && to !== undefined && from.slide.b !== to.slide.b) {
            movedFrom.set(`${to.slide.b}:${to.object}`, { slide: from.slide, object: from.object });
            movedAway.add(`${from.slide.a}:${from.object}`);
        }
    }

    for (const [j, slideB] of b.slides.entries()) {
        const i = partnerOfB.get(j);
        const slideA = i === undefined ? undefined : a.slides[i];

        if (i === undefined || slideA === undefined) {
            const item = itemsB[j];
            const source = item === undefined ? { kind: "none" as const } : copySource(itemsA, item);

            changes.push({ kind: "slideAdded", slide: j, ...(source.kind === "copy" ? { copyOf: source.index } : {}) });
            continue;
        }

        const slide: SlideRef = { a: i, b: j };

        if (!kept.has(i)) {
            changes.push({ kind: "slideMoved", slide });
        }

        const { objects: objectsOfA, ...propertiesA } = slideA;
        const { objects: objectsOfB, ...propertiesB } = slideB;
        const slideProperties: PropertyChange[] = [];

        diffValues("", propertiesA, propertiesB, slideProperties);
        for (const property of slideProperties) {
            changes.push({ kind: "styleChanged", slide, ...property });
        }

        const objects = objectPairings.get(j) ?? { pairs: [], removed: [], added: [] };

        for (const index of objects.removed) {
            const object = objectsOfA[index];

            if (object !== undefined && !movedAway.has(`${i}:${index}`)) {
                changes.push({ kind: "objectRemoved", slide, object: index, objectKind: object.kind, name: object.style.objectName });
            }
        }

        const objectPartnerOfB = new Map<number, number>();

        for (const [objectA, objectB] of objects.pairs) {
            objectPartnerOfB.set(objectB, objectA);
        }

        // Paint order: a paired object outside the longest run kept in order (the one that moved least) was reordered,
        // reported against the first object of b it overlaps whose order to it flipped; without an overlap the change
        // is invisible. shortcut: frames are compared unrotated; compare rotated boxes when a deck needs it.
        const keptInOrder = inOrderRun(objects.pairs);
        const reordered = new Map<number, { other: ObjectRef; inFront: boolean }>();

        for (const [objectA, objectB] of objects.pairs) {
            const frame = objectsOfB[objectB]?.style.geometry;

            if (keptInOrder.has(objectA) || frame?.width === undefined || frame.height === undefined) {
                continue;
            }

            for (const [otherA, otherB] of [...objects.pairs].sort((x, y) => x[1] - y[1])) {
                const other = objectsOfB[otherB];
                const otherFrame = other?.style.geometry;

                if (other === undefined || otherFrame?.width === undefined || otherFrame.height === undefined || otherA < objectA === otherB < objectB) {
                    continue;
                }

                if (frame.x < otherFrame.x + otherFrame.width && otherFrame.x < frame.x + frame.width && frame.y < otherFrame.y + otherFrame.height && otherFrame.y < frame.y + frame.height) {
                    reordered.set(objectB, { other: { a: otherA, b: otherB, kind: other.kind, name: other.style.objectName }, inFront: objectB > otherB });
                    break;
                }
            }
        }

        for (const [objectIndex, objectB] of objectsOfB.entries()) {
            // An object moved from another slide pairs with its old self there; its changes name that slide in `a`.
            const movedHere = movedFrom.get(`${j}:${objectIndex}`);
            const partner = movedHere === undefined ? objectPartnerOfB.get(objectIndex) : movedHere.object;
            const objectA = partner === undefined ? undefined : (movedHere === undefined ? objectsOfA : (a.slides[movedHere.slide.a]?.objects ?? []))[partner];
            const pairSlide: SlideRef = movedHere === undefined ? slide : { a: movedHere.slide.a, b: j };

            if (partner === undefined || objectA === undefined) {
                changes.push({ kind: "objectAdded", slide, object: objectIndex, objectKind: objectB.kind, name: objectB.style.objectName });
                continue;
            }

            // The pair's changes: frame, then content (text, image, cells), then every other property.
            const object: ObjectRef = { a: partner, b: objectIndex, kind: objectB.kind, name: objectB.style.objectName };

            if (movedHere !== undefined) {
                changes.push({ kind: "objectMovedToSlide", slide: pairSlide, object, from: movedHere.slide, to: slide });
            }

            const { geometry: frameA, ...styleA } = objectA.style;
            const { geometry: frameB, ...styleB } = objectB.style;
            const resized = frameA.width !== frameB.width || frameA.height !== frameB.height;
            const properties: PropertyChange[] = [];

            if (frameA.x !== frameB.x || frameA.y !== frameB.y) {
                changes.push({ kind: "objectMoved", slide: pairSlide, object, before: { x: frameA.x, y: frameA.y }, after: { x: frameB.x, y: frameB.y } });
            }

            if (resized) {
                const size = (frame: typeof frameA) => ({ ...(frame.width === undefined ? {} : { width: frame.width }), ...(frame.height === undefined ? {} : { height: frame.height }) });

                changes.push({ kind: "objectResized", slide: pairSlide, object, before: size(frameA), after: size(frameB) });
            }

            const order = reordered.get(objectIndex);

            if (order !== undefined) {
                changes.push({ kind: "objectReordered", slide: pairSlide, object, ...order });
            }

            diffValues("style", styleA, styleB, properties);
            // A shape's size repeats its frame's, and a resized shape's path data follows its size: only its geometry kind is compared then.
            const diffShapes = (shapeA: DiffShape | undefined, shapeB: DiffShape | undefined): void => {
                if (shapeA === undefined || shapeB === undefined) {
                    diffValues("shape", shapeA, shapeB, properties);

                    return;
                }

                const { width: widthA, height: heightA, geometry: geometryA, ...restA } = shapeA;
                const { width: widthB, height: heightB, geometry: geometryB, ...restB } = shapeB;

                diffValues("shape", { ...restA, geometry: resized ? geometryA.kind : geometryA }, { ...restB, geometry: resized ? geometryB.kind : geometryB }, properties);
            };

            if (objectA.kind === "text" && objectB.kind === "text") {
                const text = diffParagraphs(objectA.text.paragraphs, objectB.text.paragraphs, "text", options);
                const { paragraphs: paragraphsA, ...boxA } = objectA.text;
                const { paragraphs: paragraphsB, ...boxB } = objectB.text;

                if (text.changed) {
                    changes.push({ kind: "textChanged", slide: pairSlide, object, ops: text.ops });
                }

                properties.push(...text.styles);
                diffValues("text", boxA, boxB, properties);
                diffShapes(objectA.shape, objectB.shape);
            } else if (objectA.kind === "shape" && objectB.kind === "shape") {
                diffShapes(objectA.shape, objectB.shape);
            } else if (objectA.kind === "image" && objectB.kind === "image") {
                const before = contentHash(objectA.image.source);
                const after = contentHash(objectB.image.source);
                // A resized image's contain, cover or crop box follows its frame: only the sizing type is compared then.
                const { source: sourceA, sizing: sizingA, ...imageA } = objectA.image;
                const { source: sourceB, sizing: sizingB, ...imageB } = objectB.image;

                if (before !== after) {
                    changes.push({ kind: "imageChanged", slide: pairSlide, object, before, after });
                }

                diffValues("image", { ...imageA, sizing: resized ? sizingA.type : sizingA }, { ...imageB, sizing: resized ? sizingB.type : sizingB }, properties);
            } else if (objectA.kind === "table" && objectB.kind === "table") {
                const { rows: rowsA, columns: columnsA, ...tableA } = objectA.table;
                const { rows: rowsB, columns: columnsB, ...tableB } = objectB.table;
                // Rows pair by their cells' text and columns by theirs (pairItems), so an inserted row is one change.
                // shortcut: a table with a merged cell pairs rows and columns by index, as its cells do not line up
                // with its grid; pair them through the grid when a deck needs it.
                let spanned = false;

                for (const row of [...rowsA, ...rowsB]) {
                    for (const cell of row.cells) {
                        spanned ||= (cell.colspan ?? 1) > 1 || (cell.rowspan ?? 1) > 1 || Number(cell.html?.["[colspan]"] ?? 1) > 1 || Number(cell.html?.["[rowspan]"] ?? 1) > 1;
                    }
                }

                const lines = (rows: typeof rowsA, columnCount: number): { rows: PairingItem[]; columns: PairingItem[] } => {
                    const words: string[][][] = [];

                    for (const row of rows) {
                        const cells: string[][] = [];

                        for (const cell of row.cells) {
                            cells.push(textWords(cell.text.paragraphs));
                        }

                        words.push(cells);
                    }

                    const item = (group: string, exact: unknown, texts: readonly (readonly string[])[]): PairingItem => {
                        const tokens = new Map<string, number>();
                        let tokenCount = 0;

                        for (const text of texts) {
                            for (const word of text) {
                                tokens.set(word, (tokens.get(word) ?? 0) + 1);
                                tokenCount++;
                            }
                        }

                        return { group, exact: canonicalJson(exact), content: canonicalJson(texts), tokens, tokenCount };
                    };
                    const rowItems: PairingItem[] = [];
                    const columnItems: PairingItem[] = [];

                    for (const [index, row] of rows.entries()) {
                        rowItems.push(item("row", row, words[index] ?? []));
                    }

                    for (let column = 0; column < columnCount; column++) {
                        const cells: unknown[] = [];
                        const texts: string[][] = [];

                        for (const [index, row] of rows.entries()) {
                            cells.push(row.cells[column] ?? null);
                            texts.push(words[index]?.[column] ?? []);
                        }

                        columnItems.push(item("column", cells, texts));
                    }

                    return { rows: rowItems, columns: columnItems };
                };
                const byIndex = (countA: number, countB: number): Pairing => {
                    const pairs: [number, number][] = [];
                    const removed: number[] = [];
                    const added: number[] = [];

                    for (let index = 0; index < Math.max(countA, countB); index++) {
                        if (index >= countB) {
                            removed.push(index);
                        } else if (index >= countA) {
                            added.push(index);
                        } else {
                            pairs.push([index, index]);
                        }
                    }

                    return { pairs, removed, added };
                };
                let columnCountA = 0;
                let columnCountB = 0;

                for (const row of rowsA) {
                    columnCountA = Math.max(columnCountA, row.cells.length);
                }

                for (const row of rowsB) {
                    columnCountB = Math.max(columnCountB, row.cells.length);
                }

                const linesA = lines(rowsA, columnCountA);
                const linesB = lines(rowsB, columnCountB);
                const rowPairs = spanned ? byIndex(rowsA.length, rowsB.length) : pairItems(linesA.rows, linesB.rows);
                const columnPairs = spanned ? byIndex(columnCountA, columnCountB) : pairItems(linesA.columns, linesB.columns);

                diffValues("table", tableA, tableB, properties);
                for (const [line, pairing] of [
                    ["row", rowPairs],
                    ["column", columnPairs],
                ] as const) {
                    const keptInOrder = inOrderRun(pairing.pairs);

                    for (const index of pairing.removed) {
                        changes.push({ kind: line === "row" ? "rowRemoved" : "columnRemoved", slide: pairSlide, object, index });
                    }

                    for (const index of pairing.added) {
                        changes.push({ kind: line === "row" ? "rowAdded" : "columnAdded", slide: pairSlide, object, index });
                    }

                    for (const [indexA, indexB] of pairing.pairs) {
                        if (!keptInOrder.has(indexA)) {
                            changes.push({ kind: line === "row" ? "rowMoved" : "columnMoved", slide: pairSlide, object, index: { a: indexA, b: indexB } });
                        }
                    }
                }

                // Column widths of paired columns, then each paired row's height and cells.
                if (columnsA === undefined || columnsB === undefined) {
                    diffValues("table.columns", columnsA, columnsB, properties);
                } else {
                    for (const [columnA, columnB] of columnPairs.pairs) {
                        diffValues(`table.columns[${columnB}]`, columnsA[columnA], columnsB[columnB], properties);
                    }
                }

                for (const [indexA, indexB] of rowPairs.pairs) {
                    const rowA = rowsA[indexA];
                    const rowB = rowsB[indexB];

                    if (rowA === undefined || rowB === undefined) {
                        continue;
                    }

                    diffValues(`table.rows[${indexB}].height`, rowA.height, rowB.height, properties);
                    for (const [columnA, columnB] of columnPairs.pairs) {
                        const cellA = rowA.cells[columnA];
                        const cellB = rowB.cells[columnB];
                        const cellChanges: CellChange<RunFormat<Run>>[] = [];
                        const text = diffParagraphs(cellA?.text.paragraphs ?? [], cellB?.text.paragraphs ?? [], "text", options);

                        if (text.changed) {
                            cellChanges.push({ kind: "textChanged", ops: text.ops });
                        }

                        // A cell only one row has (a merged cell's row) is its text alone.
                        if (cellA !== undefined && cellB !== undefined) {
                            const { text: textA, ...propertiesOfA } = cellA;
                            const { text: textB, ...propertiesOfB } = cellB;
                            const { paragraphs: paragraphsA, ...boxA } = textA;
                            const { paragraphs: paragraphsB, ...boxB } = textB;
                            const cellProperties: PropertyChange[] = [...text.styles];

                            diffValues("text", boxA, boxB, cellProperties);
                            diffValues("", propertiesOfA, propertiesOfB, cellProperties);
                            for (const property of cellProperties) {
                                cellChanges.push({ kind: "styleChanged", ...property });
                            }
                        }

                        if (cellChanges.length > 0) {
                            changes.push({ kind: "tableCellChanged", slide: pairSlide, object, row: indexB, column: columnB, was: { row: indexA, column: columnA }, changes: cellChanges });
                        }
                    }
                }
            } else if (objectA.kind === "chart" && objectB.kind === "chart") {
                diffValues("chart", objectA.chart, objectB.chart, properties);
            } else if (objectA.kind === "chartExtension" && objectB.kind === "chartExtension") {
                const before = contentHash(objectA.svg);
                const after = contentHash(objectB.svg);

                if (before !== after) {
                    changes.push({ kind: "imageChanged", slide: pairSlide, object, before, after });
                }

                diffValues("altText", objectA.altText, objectB.altText, properties);
            } else if (objectA.kind === "component" && objectB.kind === "component") {
                diffValues("component", objectA.component, objectB.component, properties);
            }

            diffValues("html", objectA.html, objectB.html, properties);
            for (const property of properties) {
                changes.push({ kind: "styleChanged", slide: pairSlide, object, ...property });
            }
        }
    }

    // Moved text: a deleted text op and an inserted one, in any text box of the deck, with the same words. Each pair is a
    // textMoved change just before the inserting textChanged, and both ops carry its id. Deletes pair with inserts in
    // change order, the first waiting delete first.
    type End = { change: Extract<DeckChange<RunFormat<Run>>, { kind: "textChanged" }>; op: number };
    const deletes = new Map<string, End[]>();

    for (const change of changes) {
        if (change.kind !== "textChanged") {
            continue;
        }

        for (const [op, textOp] of change.ops.entries()) {
            const key = textOp.kind === "text" && textOp.op === "delete" ? movedWords(textOp.text) : "";

            if (key !== "") {
                deletes.set(key, [...(deletes.get(key) ?? []), { change, op }]);
            }
        }
    }

    // The ops are this function's own: a textChanged gets a copy of its ops with `move` set on the moved ones.
    const movedOps = new Map<DeckChange<RunFormat<Run>>, TextOp<RunFormat<Run>>[]>();
    const movesBefore = new Map<DeckChange<RunFormat<Run>>, DeckChange<RunFormat<Run>>[]>();
    let move = 0;

    for (const change of changes) {
        if (change.kind !== "textChanged") {
            continue;
        }

        for (const [op, textOp] of change.ops.entries()) {
            const text = textOp.kind === "text" && textOp.op === "insert" ? movedWords(textOp.text) : "";
            const from = deletes.get(text)?.shift();

            if (from === undefined) {
                continue;
            }

            for (const end of [from, { change, op }]) {
                const ops = movedOps.get(end.change) ?? [...end.change.ops];
                const moved = ops[end.op];

                if (moved?.kind === "text") {
                    ops[end.op] = { ...moved, move };
                }

                movedOps.set(end.change, ops);
            }

            const textMoved: DeckChange<RunFormat<Run>> = { kind: "textMoved", move, text, slide: change.slide, object: change.object, op, from: { slide: from.change.slide, object: from.change.object, op: from.op } };

            movesBefore.set(change, [...(movesBefore.get(change) ?? []), textMoved]);
            move += 1;
        }
    }

    if (move === 0) {
        return changes;
    }

    const withMoves: DeckChange<RunFormat<Run>>[] = [];

    for (const change of changes) {
        const ops = movedOps.get(change);

        withMoves.push(...(movesBefore.get(change) ?? []), ops !== undefined && change.kind === "textChanged" ? { ...change, ops } : change);
    }

    return withMoves;
}

/** `text`'s words, whitespace collapsed, when they are enough to call a move (MOVED_TEXT_WORDS or more); otherwise "". */
function movedWords(text: string): string {
    const words = text.trim().split(/\s+/u);

    return words.length >= MOVED_TEXT_WORDS ? words.join(" ") : "";
}
