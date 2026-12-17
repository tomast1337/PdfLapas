import type { NormalizedSlideObject, NormalizedTextBox, PageSize, Px } from "@pdflapas/model";
import { px } from "@pdflapas/model";
import { RENDERING_TARGETS, type RenderingTarget } from "#src/target/index";

/**
 * `objects` with their text drawn as the target draws a slide's text larger than the slide (RENDERING_TARGETS
 * .textStretchInches), its fills, borders and shapes staying put. Each unrotated, unflipped text box and table cell with
 * horizontal text moves its text down by the stretch's share (over the slide's height) of its text area's anchor edge
 * from the slide's top: its top, middle or bottom by its vertical anchor. When all its paragraphs are left-aligned or
 * justified and left to right, it also moves right by the share (over the slide's width) of its lines' start, its text
 * area's left edge from the slide's left edge. With glyphs at device widths inside words (`glyphPositions`, where
 * right-aligned and centred lines align by their device width, GridCursor.endsByDevice), text all right-aligned or all
 * centred left to right moves right by the share of its lines' end or middle: its text area's right edge or middle.
 * A text box with stacked columns (`wordArtVert`) moves down and right by the shares of its text area's top left corner.
 * The text moves by its insets: the top (left) one grows and the bottom (right) one shrinks by the move, so lines wrap
 * and rows size as before; its underlines and strikes stay where they were (`decorationShift`). A text box whose bottom or right inset is
 * narrower than the move grows by the rest; a table cell moves at most by that inset.
 * shortcut: a table cell's move stops at its bottom or right inset, as its row or column cannot grow; that leaves at
 * most 1/600 in of a margin-0 cell's move out.
 */
export function stretchSlideText(objects: readonly NormalizedSlideObject[], pageSize: PageSize, target: RenderingTarget, glyphPositions?: "device"): NormalizedSlideObject[] {
    const stretch = RENDERING_TARGETS[target].textStretchInches;

    if (stretch === undefined) {
        return [...objects];
    }

    const shareX = stretch / pageSize.width;
    const shareY = stretch / pageSize.height;
    // The text moved right by `shareX` of its anchor across and down by `shareY` of its anchor down; `left`, `top`,
    // `width` and `height` are its box's or cell's edges on the slide, in px.
    const moved = (text: NormalizedTextBox, left: number, top: number, width: number, height: number, grows: boolean): { text: NormalizedTextBox; growX: number; growY: number } => {
        // Stacked columns move by their text area's top left corner (#942).
        // shortcut: their anchors along and across the columns are left out, at most the box's size times the share
        // (0.03pt on a 3 in box); take them when a deck shows that.
        const stacked = text.direction === "stackedColumns" || text.direction === "stackedColumnsRightToLeft";

        if (text.direction !== "horizontal" && !stacked) {
            return { text, growX: 0, growY: 0 };
        }

        const [topInset, right, bottom, inset] = text.margin;
        const anchorY = top + topInset + (stacked ? 0 : (height - topInset - bottom) * (text.verticalAlign === "top" ? 0 : text.verticalAlign === "middle" ? 0.5 : 1));
        const down = Math.max(0, grows ? anchorY * shareY : Math.min(anchorY * shareY, bottom));
        const ltr = !text.rtl && text.paragraphs.every(paragraph => !paragraph.rtl);
        const startsLeft = ltr && text.paragraphs.every(paragraph => paragraph.align === "left" || paragraph.align === "justify");
        // shortcut: on the layout's widths inside words, right-aligned and centred lines stay where the layout puts them
        // across: their ends are off PowerPoint's by their device width, and moving them measured worse on synthetic
        // decks (#837); move them when their ends align by device width there too. RTL and mixed lines stay put.
        const endsRight = glyphPositions === "device" && ltr && text.paragraphs.every(paragraph => paragraph.align === "right");
        const centres = glyphPositions === "device" && ltr && text.paragraphs.every(paragraph => paragraph.align === "center");
        const anchorX = stacked ? left + inset : endsRight ? left + width - right : centres ? left + (inset + width - right) / 2 : left + inset;
        const across = stacked || startsLeft || endsRight || centres ? Math.max(0, grows ? anchorX * shareX : Math.min(anchorX * shareX, right)) : 0;

        if (down === 0 && across === 0) {
            return { text, growX: 0, growY: 0 };
        }

        // PowerPoint draws the underlines and strikes where the unstretched text puts them (#942): on synthetic decks, its
        // bars lie the move up and left of ours, to 0.003pt down and 0.007pt across, at every anchor and alignment.
        const decorated = text.paragraphs.some(paragraph => paragraph.runs.some(run => run.decoration.underline || run.decoration.strike));
        const shift = decorated ? { decorationShift: [px(-across), px(-down)] satisfies [Px, Px] } : {};

        return {
            text: { ...text, margin: [px(topInset + down), px(Math.max(0, right - across)), px(Math.max(0, bottom - down)), px(inset + across)], ...shift },
            growX: Math.max(0, across - right),
            growY: Math.max(0, down - bottom),
        };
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
            const { width = 0, height } = geometry;
            const { text, growX, growY } = moved(object.text, geometry.x, geometry.y, width, height ?? 0, true);
            const grown = {
                ...geometry,
                ...(growX > 0 ? { width: px(width + growX) } : {}),
                ...(growY > 0 && height !== undefined ? { height: px(height + growY) } : {}),
            };

            result.push({ ...object, style: { ...object.style, geometry: grown }, text });
            continue;
        }

        if (object.kind !== "table") {
            result.push(object);
            continue;
        }

        // Each row's top on the slide: the table's, past the rows above. A row sized to its content is estimated as its
        // tallest one-row cell's insets and unwrapped lines.
        // shortcut: a cell's wrapped lines are left out of its row's estimate, which puts the rows below it up to
        // (missing height) x the share off, 0.13 px per inch missed on a 7.5 in slide; measure wraps here if that shows.
        const { columns } = object.table;
        const tops: number[] = [];
        let rowTop: number = geometry.y;

        for (const row of object.table.rows) {
            tops.push(rowTop);

            let rowHeight = row.height ?? 0;

            for (const cell of row.cells) {
                if (cell.rowspan !== 1) {
                    continue;
                }

                let cellHeight = cell.text.margin[0] + cell.text.margin[2];

                for (const paragraph of cell.text.paragraphs) {
                    cellHeight += paragraph.lineBox.height + paragraph.spaceBefore + paragraph.spaceAfter;
                }

                rowHeight = Math.max(rowHeight, cellHeight + (object.table.contentRowSlack ?? 0));
            }

            rowTop += rowHeight;
        }

        tops.push(rowTop);

        // Each cell's left edge: the columns before the first one it starts in, past those a rowspan above takes, as
        // normalizeTable places it.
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
                let width = 0;

                for (const value of columns.slice(0, column)) {
                    left += value;
                }

                for (const value of columns.slice(column, column + cell.colspan)) {
                    width += value;
                }

                for (let r = rowIndex; r < rowIndex + cell.rowspan; r++) {
                    for (let c = column; c < column + cell.colspan; c++) {
                        taken.add(`${r},${c}`);
                    }
                }

                column += cell.colspan;

                const top = tops[rowIndex] ?? rowTop;
                const bottom = tops[Math.min(rowIndex + cell.rowspan, tops.length - 1)] ?? rowTop;

                cells.push({ ...cell, text: moved(cell.text, left, top, width, bottom - top, false).text });
            }

            rows.push({ ...row, cells });
        }

        result.push({ ...object, table: { ...object.table, rows } });
    }

    return result;
}
