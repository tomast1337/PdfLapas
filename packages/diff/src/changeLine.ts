// One change as one line of text: what `bun run diff:decks` prints and the side-by-side blackline's summary lists.
import type { DeckChange, ObjectRef, SlideRef, TextMoveEnd, TextOp } from "./change";
import type { ModelValue } from "./value";

/** A listed value longer than this many characters is cut; the change itself has it whole. */
export const LISTED_VALUE_LENGTH = 60;

/** A property value as listed: its JSON, cut at LISTED_VALUE_LENGTH, `(none)` when absent. */
export function listedValue(value: ModelValue | undefined): string {
    const text = value === undefined ? "(none)" : JSON.stringify(value);

    return text.length > LISTED_VALUE_LENGTH ? `${text.slice(0, LISTED_VALUE_LENGTH - 1)}…` : text;
}

/** A position or size in px as listed: rounded to 2 decimals, without trailing zeros (153.6, not 153.60000000000002). */
export function listedPixels(value: number): string {
    return String(Math.round(value * 100) / 100);
}

/** A frame side as listed: `auto` without a size. */
export function listedSize(value: number | undefined): string {
    return value === undefined ? "auto" : listedPixels(value);
}

function slideName(slide: SlideRef): string {
    if (slide.copy === true) {
        return `slide ${slide.b + 1} (copy of ${slide.a + 1})`;
    }

    return slide.a === slide.b ? `slide ${slide.b + 1}` : `slide ${slide.b + 1} (was ${slide.a + 1})`;
}

function objectName(object: ObjectRef): string {
    return `${object.kind} "${object.name}"`;
}

/** The inserted and deleted text of a text diff, `-"old" +"new"`, breaks as ¶ (paragraph) and ↵ (line). */
function textEdits(ops: readonly TextOp<unknown>[]): string {
    const edits: string[] = [];

    for (const op of ops) {
        // Moved text, and text edited inside a move, is its textMoved's line.
        if (op.op !== "equal" && (op.kind !== "text" || (op.move === undefined && op.within === undefined))) {
            const sign = op.op === "insert" ? "+" : "-";

            edits.push(op.kind === "text" ? `${sign}${JSON.stringify(op.text)}` : `${sign}${op.kind === "paragraphBreak" ? "¶" : "↵"}`);
        }
    }

    return edits.join(" ");
}

/**
 * A textMoved change as one line, at its new place: `slide 3: text "Body" text moved from slide 2, text "Body": "…"`
 * (the old slide numbered in the first deck), `from text "Left"` on the same slide, or `within it` in the same object
 * and cell; a cell named as `table "Figures" cell (row 2, column 1)`, a whole removed or added object as `removed text
 * "Left"` or `added text "Right"`. Moved and edited: `text moved within it and edited: "old" -> "new"`.
 */
function textMovedLine(change: Extract<DeckChange<unknown>, { kind: "textMoved" }>): string {
    const { from } = change;
    const place = (end: TextMoveEnd): string => {
        const cell = end.cell === undefined ? "" : ` cell (row ${end.cell.row + 1}, column ${end.cell.column + 1})`;

        return end.whole === undefined ? `${end.object.kind} "${end.object.name}"${cell}` : `${end.whole} ${end.objectKind} "${end.name}"${cell}`;
    };
    const sameSlide = from.slide.b === change.slide.b;
    const sameObject = from.whole === undefined && change.whole === undefined && from.object.b === change.object.b;
    const where = sameSlide && sameObject && place(from) === place(change) ? "within it" : `from ${sameSlide ? "" : `slide ${from.slide.a + 1}, `}${place(from)}`;
    const text = change.before === undefined ? `: ${listedValue(change.text)}` : ` and edited: ${listedValue(change.before)} -> ${listedValue(change.text)}`;

    return `slide ${change.slide.b + 1}: ${place(change)} text moved ${where}${text}`;
}

/**
 * `change` as one line, slides numbered from 1 in the second deck (`slide 3 (was 2)`), the first deck's for a removed
 * slide; values cut at LISTED_VALUE_LENGTH characters.
 */
export function changeLine(change: DeckChange<unknown>): string {
    switch (change.kind) {
        case "slideAdded": {
            return `slide ${change.slide + 1}: added${change.copyOf === undefined ? "" : ` (a copy of slide ${change.copyOf + 1} of the first deck)`}`;
        }

        case "slideRemoved": {
            return `slide ${change.slide + 1} of the first deck: removed`;
        }

        case "slideMoved": {
            return `${slideName(change.slide)}: moved`;
        }

        case "objectAdded": {
            return `${slideName(change.slide)}: ${change.objectKind} "${change.name}" added`;
        }

        case "objectRemoved": {
            return `${slideName(change.slide)}: ${change.objectKind} "${change.name}" removed`;
        }

        case "objectMoved": {
            return `${slideName(change.slide)}: ${objectName(change.object)} moved (${listedPixels(change.before.x)}, ${listedPixels(change.before.y)}) -> (${listedPixels(change.after.x)}, ${listedPixels(change.after.y)}) px`;
        }

        case "objectMovedToSlide": {
            return `${slideName(change.to)}: ${objectName(change.object)} moved from ${slideName(change.from)}`;
        }

        case "objectReordered": {
            return `${slideName(change.slide)}: ${objectName(change.object)} ${change.inFront ? "brought in front of" : "sent behind"} ${objectName(change.other)}`;
        }

        case "objectResized": {
            return `${slideName(change.slide)}: ${objectName(change.object)} resized ${listedSize(change.before.width)} x ${listedSize(change.before.height)} -> ${listedSize(change.after.width)} x ${listedSize(change.after.height)} px`;
        }

        case "textMoved": {
            return textMovedLine(change);
        }

        case "textChanged": {
            return `${slideName(change.slide)}: ${objectName(change.object)} text ${textEdits(change.ops)}`;
        }

        case "styleChanged":
        case "attributeChanged": {
            const where = change.slide === undefined ? "deck" : change.object === undefined ? slideName(change.slide) : `${slideName(change.slide)}: ${objectName(change.object)}`;

            return `${where}: ${change.path} ${listedValue(change.before)} -> ${listedValue(change.after)}`;
        }

        case "imageChanged": {
            return `${slideName(change.slide)}: ${objectName(change.object)} image ${change.before} -> ${change.after}`;
        }

        case "tableCellChanged": {
            const inside: string[] = [];

            for (const cellChange of change.changes) {
                if (cellChange.kind !== "textChanged") {
                    inside.push(`${cellChange.path} ${listedValue(cellChange.before)} -> ${listedValue(cellChange.after)}`);
                } else if (textEdits(cellChange.ops) !== "") {
                    inside.push(`text ${textEdits(cellChange.ops)}`);
                }
            }

            const was = change.was.row === change.row && change.was.column === change.column ? "" : ` (was row ${change.was.row + 1}, column ${change.was.column + 1})`;

            return `${slideName(change.slide)}: ${objectName(change.object)} cell (row ${change.row + 1}, column ${change.column + 1})${was} ${inside.join("; ")}`;
        }

        case "rowAdded":
        case "columnAdded": {
            return `${slideName(change.slide)}: ${objectName(change.object)} ${change.kind === "rowAdded" ? "row" : "column"} ${change.index + 1} added`;
        }

        case "rowRemoved":
        case "columnRemoved": {
            return `${slideName(change.slide)}: ${objectName(change.object)} ${change.kind === "rowRemoved" ? "row" : "column"} ${change.index + 1} of the first table removed`;
        }

        case "rowMoved":
        case "columnMoved": {
            return `${slideName(change.slide)}: ${objectName(change.object)} ${change.kind === "rowMoved" ? "row" : "column"} ${change.index.b + 1} (was ${change.index.a + 1}) moved`;
        }
    }
}
