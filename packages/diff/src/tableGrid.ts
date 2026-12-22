// A table's cells on its grid, as HTML lays a table out: each cell at the row and column it starts at, and the
// positions its rowspan and colspan cover (#815). Rows and columns of a table with merged cells pair through it.
import { MAX_TABLE_SPANS } from "@pdflapas/model";
import type { HtmlAttributes } from "./change";

/** What the grid reads of a cell: its spans, as model fields (diffDecks) or as HTML attributes (diffHtml). */
export type GridCell = { readonly colspan?: number; readonly rowspan?: number; readonly html?: HtmlAttributes };

/**
 * A grid position: the start of cell `cell` (its index in its row's `cells`) of row `row`, a position that cell's spans
 * cover (`start` false), or no cell (a row shorter than the table).
 */
export type GridSlot = { kind: "cell"; row: number; cell: number; start: boolean } | { kind: "empty" };

/** `slots[row][column]` for every row and every column of the widest row; `starts[row][cell]`: the column cell `cell` starts at. */
export type TableGrid = { columns: number; slots: GridSlot[][]; starts: number[][] };

/** A cell's span, 1 to the HTML cap (`MAX_TABLE_SPANS`, so a huge `colspan` cannot allocate a slot per column): the model field, else its HTML attribute. */
function cellSpan(cell: GridCell, span: "colspan" | "rowspan"): number {
    const value = cell[span] ?? Number(cell.html?.[`[${span}]`] ?? 1);

    return Number.isInteger(value) && value > 1 ? Math.min(value, MAX_TABLE_SPANS[span]) : 1;
}

/** The grid of `rows`: each cell takes the first column its row has free, and its spans cover the positions after it; a rowspan past the last row is cut there. */
export function tableGrid(rows: readonly { readonly cells: readonly GridCell[] }[]): TableGrid {
    const slots: GridSlot[][] = rows.map(() => []);
    const starts: number[][] = [];
    let columns = 0;

    for (const [rowIndex, row] of rows.entries()) {
        const rowStarts: number[] = [];
        let column = 0;

        for (const [cellIndex, cell] of row.cells.entries()) {
            while (slots[rowIndex]?.[column] !== undefined) {
                column++;
            }

            rowStarts.push(column);
            const colspan = cellSpan(cell, "colspan");

            for (let down = 0; down < Math.min(cellSpan(cell, "rowspan"), rows.length - rowIndex); down++) {
                for (let across = 0; across < colspan; across++) {
                    const line = slots[rowIndex + down];

                    if (line !== undefined) {
                        line[column + across] = { kind: "cell", row: rowIndex, cell: cellIndex, start: down === 0 && across === 0 };
                    }
                }
            }

            column += colspan;
        }

        starts.push(rowStarts);
    }

    for (const line of slots) {
        columns = Math.max(columns, line.length);
    }

    // A position no cell reached: a short row, or a gap a span left before a later cell.
    for (const line of slots) {
        for (let column = 0; column < columns; column++) {
            line[column] ??= { kind: "empty" };
        }
    }

    return { columns, slots, starts };
}

/** The cell that starts at `row`, `column` of `grid`: its index in that row's `cells`; none where a span covers it or no cell is. */
export function startingCell(grid: TableGrid, row: number, column: number): { kind: "cell"; cell: number } | { kind: "none" } {
    const slot = grid.slots[row]?.[column];

    return slot?.kind === "cell" && slot.start ? { kind: "cell", cell: slot.cell } : { kind: "none" };
}
