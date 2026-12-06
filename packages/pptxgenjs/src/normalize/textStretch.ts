import type { NormalizedSlideObject, NormalizedTextBox, PageSize } from "@pdflapas/model";
import { px } from "@pdflapas/model";
import { RENDERING_TARGETS, type RenderingTarget } from "#src/target/index";

/**
 * `objects` with their text drawn as the target draws a slide's text wider than the slide (RENDERING_TARGETS
 * .textStretchInches): each unrotated, unflipped text box and table cell with horizontal text moves its text right by
 * the stretch's share of its lines' start, its text area's left edge from the slide's left edge, when all its
 * paragraphs are left-aligned or justified and left to right. The text moves by its insets: the left one grows and the right one shrinks by the move, so lines wrap as before. A text
 * box whose right inset is narrower than the move grows by the rest; a table cell moves at most by its right inset.
 * shortcut: a table cell's move stops at its right inset, as its column cannot grow; that leaves at most 1/600 in of
 * a margin-0 cell's move out.
 */
export function stretchSlideText(objects: readonly NormalizedSlideObject[], pageSize: PageSize, target: RenderingTarget): NormalizedSlideObject[] {
    const stretch = RENDERING_TARGETS[target].textStretchInches;

    if (stretch === undefined) {
        return [...objects];
    }

    const share = stretch / pageSize.width;
    // The text moved right by `share` of its start; `left` is its box's or cell's left edge on the slide, in px.
    const moved = (text: NormalizedTextBox, left: number, grows: boolean): { text: NormalizedTextBox; grow: number } => {
        if (text.direction !== "horizontal") {
            return { text, grow: 0 };
        }

        const [top, right, bottom, inset] = text.margin;

        // shortcut: right-aligned, centred and RTL lines stay where the layout puts them; they join the rule together
        // with #837's device-width alignment, which their ends need first.
        if (text.rtl || !text.paragraphs.every(paragraph => !paragraph.rtl && (paragraph.align === "left" || paragraph.align === "justify"))) {
            return { text, grow: 0 };
        }

        const anchor = left + inset;
        const shift = grows ? anchor * share : Math.min(anchor * share, right);

        if (shift <= 0) {
            return { text, grow: 0 };
        }

        return { text: { ...text, margin: [top, px(Math.max(0, right - shift)), bottom, px(inset + shift)] }, grow: Math.max(0, shift - right) };
    };
    const result: NormalizedSlideObject[] = [];

    for (const object of objects) {
        const { rotation, flipH, flipV } = object.style.transform;

        if (rotation % 360 !== 0 || flipH || flipV) {
            result.push(object);
            continue;
        }

        const { geometry } = object.style;

        if (object.kind === "text") {
            const width = geometry.width ?? 0;
            const { text, grow } = moved(object.text, geometry.x, true);

            result.push(grow > 0 ? { ...object, style: { ...object.style, geometry: { ...geometry, width: px(width + grow) } }, text } : { ...object, text });
            continue;
        }

        if (object.kind !== "table") {
            result.push(object);
            continue;
        }

        // Each cell's left edge: the columns before the first one it starts in, past those a rowspan above takes, as
        // normalizeTable places it.
        const { columns } = object.table;
        const taken = new Set<string>();
        const rows: (typeof object.table.rows)[number][] = [];

        for (const [rowIndex, row] of object.table.rows.entries()) {
            let column = 0;
            const cells: (typeof row.cells)[number][] = [];

            for (const cell of row.cells) {
                while (taken.has(`${rowIndex},${column}`)) {
                    column++;
                }

                let left: number = geometry.x;

                for (const value of columns.slice(0, column)) {
                    left += value;
                }

                for (let r = rowIndex; r < rowIndex + cell.rowspan; r++) {
                    for (let c = column; c < column + cell.colspan; c++) {
                        taken.add(`${r},${c}`);
                    }
                }

                column += cell.colspan;
                cells.push({ ...cell, text: moved(cell.text, left, false).text });
            }

            rows.push({ ...row, cells });
        }

        result.push({ ...object, table: { ...object.table, rows } });
    }

    return result;
}
