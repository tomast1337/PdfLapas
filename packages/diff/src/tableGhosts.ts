// A blackline table with its removed rows and columns put back where they were, their text struck through (#815).
import type { CssColor, NormalizedTable, NormalizedTableCell, NormalizedTableRow, NormalizedTextRun, Px } from "@pdflapas/model";
import { px } from "@pdflapas/model";
import type { DeckChange } from "./change";
import { startingCell, tableGrid } from "./tableGrid";

/** A table's rows or columns as its rowX or columnX changes name them: removed and added indices, moved [a, b] pairs. */
export type TableLines = { removed: number[]; added: number[]; moved: [number, number][] };

/** Adds `change`'s row or column to `table`'s `rows` or `columns`, the line changes withGhostLines places ghosts by. */
export function recordTableLine(table: { rows: TableLines; columns: TableLines }, change: Extract<DeckChange, { kind: "rowAdded" | "rowRemoved" | "rowMoved" | "columnAdded" | "columnRemoved" | "columnMoved" }>): void {
    const lines = change.kind.startsWith("row") ? table.rows : table.columns;

    if (typeof change.index !== "number") {
        lines.moved.push([change.index.a, change.index.b]);
    } else if (change.kind === "rowAdded" || change.kind === "columnAdded") {
        lines.added.push(change.index);
    } else {
        lines.removed.push(change.index);
    }
}

/**
 * The partner in the second table of each paired line of the first (`countA` lines): the moved ones as named; the others
 * kept their order (diffDecks reports every other pair as moved), so the lines left on each side pair in order.
 */
function linePartners(countA: number, countB: number, lines: TableLines): Map<number, number> {
    const partners = new Map<number, number>(lines.moved);
    const movedB = new Set<number>();
    const removed = new Set(lines.removed);
    const added = new Set(lines.added);
    const keptB: number[] = [];

    for (const [, b] of lines.moved) {
        movedB.add(b);
    }

    for (let b = 0; b < countB; b++) {
        if (!added.has(b) && !movedB.has(b)) {
            keptB.push(b);
        }
    }

    for (let a = 0; a < countA; a++) {
        if (!removed.has(a) && !partners.has(a)) {
            const b = keptB.shift();

            if (b !== undefined) {
                partners.set(a, b);
            }
        }
    }

    return partners;
}

/** Where removed line `a` goes among the second table's lines: just after the partner of the nearest paired line before it, else first. */
function ghostPlace(a: number, partners: ReadonlyMap<number, number>): number {
    for (let before = a - 1; before >= 0; before--) {
        const partner = partners.get(before);

        if (partner !== undefined) {
            return partner + 1;
        }
    }

    return 0;
}

/**
 * `tableB` with the rows and columns of `tableA` that `rows` and `columns` report removed put back, each just after the
 * line paired with the one before it in `tableA`, every run of theirs rebuilt by `struck`. A ghost's cells are one
 * grid position each: a merged cell's text goes in the position it starts at, the others stay blank. A ghost inside a
 * merged cell of `tableB` (a merge that shrank when the line went) widens that merge over it again, as it was in
 * `tableA`, and has no cell of its own there. A table without cells gets no ghosts (`complete` false). The table keeps
 * its width: with ghost columns every column narrows in proportion.
 */
export function withGhostLines(tableA: NormalizedTable, tableB: NormalizedTable, rows: TableLines, columns: TableLines, struck: (run: NormalizedTextRun) => NormalizedTextRun): { table: NormalizedTable; complete: boolean } {
    const gridA = tableGrid(tableA.rows);
    const gridB = tableGrid(tableB.rows);
    const rowPartners = linePartners(tableA.rows.length, tableB.rows.length, rows);
    const columnPartners = linePartners(gridA.columns, gridB.columns, columns);
    const rowOfA = new Map<number, number>();
    const columnOfA = new Map<number, number>();
    let complete = true;

    for (const [a, b] of rowPartners) {
        rowOfA.set(b, a);
    }

    for (const [a, b] of columnPartners) {
        columnOfA.set(b, a);
    }

    // The merged cell of tableB a ghost's position at first-table row `rowA`, column `columnA` goes inside: the partner
    // of the tableA merge covering that position, where the merge starts at a line both tables have (it shrank when the
    // line went).
    const insideMerge = (rowA: number | undefined, columnA: number | undefined, at: number, other: number, byRow: boolean): { kind: "cell"; key: string } | { kind: "none" } => {
        const slot = rowA === undefined || columnA === undefined ? undefined : gridA.slots[rowA]?.[columnA];

        // No tableA position (an added line): the cell of tableB spanning the boundary the ghost goes in at.
        if (slot === undefined) {
            const before = byRow ? gridB.slots[at - 1]?.[other] : gridB.slots[other]?.[at - 1];
            const after = byRow ? gridB.slots[at]?.[other] : gridB.slots[other]?.[at];

            return before?.kind === "cell" && after?.kind === "cell" && before.row === after.row && before.cell === after.cell ? { kind: "cell", key: `${before.row}:${before.cell}` } : { kind: "none" };
        }

        if (slot.kind !== "cell" || slot.start) {
            return { kind: "none" };
        }

        const row = rowPartners.get(slot.row);
        const column = columnPartners.get(gridA.starts[slot.row]?.[slot.cell] ?? -1);
        const start = row === undefined || column === undefined ? { kind: "none" as const } : startingCell(gridB, row, column);

        return start.kind === "cell" ? { kind: "cell", key: `${row}:${start.cell}` } : { kind: "none" };
    };
    // The merged cells of tableB a ghost goes inside, by `<row>:<cell>`: how many more rows and columns each spans.
    const widened = new Map<string, { rows: number; columns: number }>();
    const widen = (key: string, byRow: boolean): void => {
        const more = widened.get(key) ?? { rows: 0, columns: 0 };

        widened.set(key, byRow ? { ...more, rows: more.rows + 1 } : { ...more, columns: more.columns + 1 });
    };

    // The ghost columns, by first-table column, with the second-table column they go before.
    const ghostColumns: { a: number; at: number }[] = [];

    for (const a of [...columns.removed].sort((x, y) => x - y)) {
        ghostColumns.push({ a, at: ghostPlace(a, columnPartners) });
    }

    ghostColumns.sort((x, y) => x.at - y.at || x.a - y.a);
    // The first-table column each column of the result shows (none for an added one), in order.
    const columnsOfResult: { a?: number; b?: number }[] = [];

    for (let b = 0; b <= gridB.columns; b++) {
        for (const ghost of ghostColumns) {
            if (ghost.at === b) {
                columnsOfResult.push({ a: ghost.a });
            }
        }

        if (b < gridB.columns) {
            const a = columnOfA.get(b);

            columnsOfResult.push(a === undefined ? { b } : { a, b });
        }
    }

    // The cell a ghost shows at first-table row `row`, column `column`: the cell starting there, struck, else a blank one.
    const ghostCell = (row: number | undefined, column: number | undefined, template: NormalizedTableCell): NormalizedTableCell => {
        const start = row === undefined || column === undefined ? { kind: "none" as const } : startingCell(gridA, row, column);
        const cell = start.kind === "cell" && row !== undefined ? tableA.rows[row]?.cells[start.cell] : undefined;

        // No cell starts there: `template` with no text and no spans.
        if (cell === undefined) {
            const blank = [];

            for (const paragraph of template.text.paragraphs.slice(0, 1)) {
                blank.push({ ...paragraph, runs: paragraph.runs.slice(0, 1).map(run => ({ ...run, text: "" })) });
            }

            return { ...template, colspan: 1, rowspan: 1, text: { ...template.text, paragraphs: blank } };
        }

        const paragraphs = [];

        for (const paragraph of cell.text.paragraphs) {
            paragraphs.push({ ...paragraph, runs: paragraph.runs.map(struck) });
        }

        return { ...cell, colspan: 1, rowspan: 1, text: { ...cell.text, paragraphs } };
    };
    const resultRows: NormalizedTableRow[] = [];
    // Which ghost column already widened which merge, as `<ghost>|<row>:<cell>`.
    const widenedBy = new Set<string>();
    // cellsAt[row][cell]: where cell `cell` of tableB's row `row` is in that row of the result.
    const cellsAt: number[][] = [];

    for (const [rowIndex, row] of tableB.rows.entries()) {
        const template = row.cells[0] ?? tableA.rows[0]?.cells[0];

        if (template === undefined) {
            return { table: tableB, complete: false };
        }

        // Each ghost column's cell goes before the first cell starting at or after its place; layout then puts it there.
        // Inside a merged cell it has none: the merge widens over it.
        const cells: NormalizedTableCell[] = [];
        const at: number[] = [];
        let next = 0;
        const pushGhosts = (upTo: number): void => {
            for (; next < ghostColumns.length && (ghostColumns[next]?.at ?? 0) <= upTo; next++) {
                const ghost = ghostColumns[next];
                const inside = ghost === undefined ? { kind: "none" as const } : insideMerge(rowOfA.get(rowIndex), ghost.a, ghost.at, rowIndex, false);

                if (inside.kind === "cell") {
                    // A merge spanning several rows widens once per ghost column.
                    if (!widenedBy.has(`${next}|${inside.key}`)) {
                        widenedBy.add(`${next}|${inside.key}`);
                        widen(inside.key, false);
                    }
                } else {
                    cells.push(ghostCell(rowOfA.get(rowIndex), ghost?.a, template));
                }
            }
        };

        for (const [cellIndex, cell] of row.cells.entries()) {
            pushGhosts(gridB.starts[rowIndex]?.[cellIndex] ?? cellIndex);
            at.push(cells.length);
            cells.push(cell);
        }

        pushGhosts(Number.POSITIVE_INFINITY);
        cellsAt.push(at);
        resultRows.push({ ...row, cells });
    }

    // The ghost rows, in first-table order, each before the second-table row it goes before (or after the last).
    const ghostRows: { at: number; row: NormalizedTableRow }[] = [];

    for (const a of [...rows.removed].sort((x, y) => x - y)) {
        const at = ghostPlace(a, rowPartners);
        const rowA = tableA.rows[a];
        const template = rowA?.cells[0] ?? tableB.rows[0]?.cells[0];

        if (rowA === undefined || template === undefined) {
            complete = false;
            continue;
        }

        const cells: NormalizedTableCell[] = [];
        const counted = new Set<string>();

        for (const column of columnsOfResult) {
            const inside = insideMerge(a, column.a, at, column.b ?? -1, true);

            if (inside.kind === "none") {
                cells.push(ghostCell(a, column.a, template));
            } else if (!counted.has(inside.key)) {
                counted.add(inside.key);
                widen(inside.key, true);
            }
        }

        ghostRows.push({ at, row: { ...rowA, cells } });
    }

    for (const [key, more] of widened) {
        const [row, cell] = key.split(":").map(Number);
        const resultRow = resultRows[row ?? -1];
        const index = cellsAt[row ?? -1]?.[cell ?? -1];
        const merged = index === undefined ? undefined : resultRow?.cells[index];

        if (resultRow !== undefined && index !== undefined && merged !== undefined) {
            const cells = [...resultRow.cells];

            cells[index] = { ...merged, rowspan: merged.rowspan + more.rows, colspan: merged.colspan + more.columns };
            resultRows[row ?? -1] = { ...resultRow, cells };
        }
    }

    const allRows: NormalizedTableRow[] = [];

    for (let at = 0; at <= resultRows.length; at++) {
        for (const ghost of ghostRows) {
            if (ghost.at === at) {
                allRows.push(ghost.row);
            }
        }

        const row = resultRows[at];

        if (row !== undefined) {
            allRows.push(row);
        }
    }

    // Each column's width, the ghosts' from tableA, then all scaled so they add up to tableB's width again.
    const widths: number[] = [];
    let total = 0;

    for (const column of columnsOfResult) {
        const width = (column.b === undefined ? tableA.columns[column.a ?? -1] : tableB.columns[column.b]) ?? 0;

        widths.push(width);
        total += width;
    }

    const scale = total > 0 ? tableB.width / total : 1;

    return { table: { ...tableB, rows: allRows, columns: widths.map(width => px(width * scale)) }, complete };
}

/**
 * `table` outlined in `color`: the outer border of every cell on its edge, visible, at least `width` wide. A table's
 * frame has no height when its rows size to their text, so an outline shape around it would not show.
 */
export function outlinedTable(table: NormalizedTable, color: CssColor, width: Px): NormalizedTable {
    const grid = tableGrid(table.rows);
    const rows: NormalizedTableRow[] = [];

    for (const [rowIndex, row] of table.rows.entries()) {
        const cells: NormalizedTableCell[] = [];

        for (const [cellIndex, cell] of row.cells.entries()) {
            const column = grid.starts[rowIndex]?.[cellIndex] ?? 0;
            // Top, right, bottom, left: whether that side is on the table's edge.
            const edges = [rowIndex === 0, column + cell.colspan >= grid.columns, rowIndex + cell.rowspan >= table.rows.length, column === 0];
            const borders = cell.borders.map((border, side) => (edges[side] === true ? { ...border, visible: true, color, width: px(Math.max(border.width, width)) } : border));
            const [top, right, bottom, left] = borders;

            cells.push(top === undefined || right === undefined || bottom === undefined || left === undefined ? cell : { ...cell, borders: [top, right, bottom, left] });
        }

        rows.push({ ...row, cells });
    }

    return { ...table, rows };
}
