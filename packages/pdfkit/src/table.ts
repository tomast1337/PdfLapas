// Tables (docs/HTML_PROFILE.md "Table"), as pdf-core's table.rs draws them: origin cells placed on the column grid the
// way HTML places them, rows grown until their cells' text fits (a row's `height` is a minimum), then every cell fill,
// every cell's text through the text box code, and every grid edge once.
import { type Color, color, px, readStyle, type Style, take, takePx } from "#src/css";
import { attribute, children, type Drawn, type Element, hasClass, type Invalid, type Read } from "#src/dom";
import { dash, fill, type Paint, stroke } from "#src/paint";
import { anchorTop, drawLayout, type Frame, measureBox, turnBox } from "#src/text/draw";
import type { BoxLayout } from "#src/text/layout";
import { type Report, readTextBox, reportUnread, type TextBox } from "#src/text/read";

/** A drawn cell side. A hidden side, or one too thin or transparent to see, is undefined. */
type Border = {
    readonly width: number;
    readonly color: Color;
    readonly dashArray?: string;
};

/** Top, right, bottom, left, as `TableCell.borders` orders them. */
type Borders = readonly [Border | undefined, Border | undefined, Border | undefined, Border | undefined];

type Cell = {
    readonly colspan: number;
    readonly rowspan: number;
    readonly fill?: Color;
    readonly borders: Borders;
    /** Undefined for text the renderer reports instead of drawing (stacked text, upright East Asian glyphs). */
    readonly text?: TextBox;
};

type Row = {
    readonly height: number;
    readonly cells: readonly Cell[];
};

/** One origin cell on the grid: its first row and column and how many it covers, and its text laid out to its width. */
type Placed = {
    readonly cell: Cell;
    readonly row: number;
    readonly col: number;
    readonly rows: number;
    readonly cols: number;
    readonly layout?: BoxLayout;
};

const SIDES = ["top", "right", "bottom", "left"] as const;
/** What the profile's `borderCSS` writes for a hidden side. */
const HIDDEN_BORDER = "0px none transparent";
const SPAN = /^\d+$/;
/** CSS that `toHtml()` writes for Chromium's table layout and that states no drawn value of its own. */
const TABLE_LAYOUT: ReadonlySet<string> = new Set(["width", "height", "table-layout", "border-collapse", "border-spacing"]);
/** `vertical-align` repeats the cell text's `align-items`, which is what the text is anchored by. */
const CELL_LAYOUT: ReadonlySet<string> = new Set(["overflow", "position", "vertical-align"]);
const CELL_TEXT_LAYOUT: ReadonlySet<string> = new Set(["display", "box-sizing", "position", "inset", "width", "overflow"]);
const CELL_ATTRIBUTES = SIDES.map(side => `data-border-${side}-dash-array`);
/**
 * Most rows x columns a table's grid may have: borders keep a slot per grid edge, so a grid costs its area whatever its
 * cells. 4 000 x 4 000 `<col>`s and rows of one cell each (1.2 MB) took +445 MB (#448); a dense table of a million
 * cells is about 270 MB of HTML.
 */
const MAX_TABLE_GRID_CELLS = 1_000_000;

function invalid(what: string): Invalid {
    return { kind: "invalid", message: `invalid PdfLapas HTML: ${what}` };
}

/** `border-<side>: <width>px <solid|dashed> <color>`, or `0px none transparent` when hidden. */
function readBorder(cell: Element, style: Style, side: (typeof SIDES)[number]): { kind: "border"; border: Border } | { kind: "none" } | Invalid {
    if (!style.has(`border-${side}`)) {
        return invalid(`a table cell has no border-${side}`);
    }

    const value = take(style, `border-${side}`, "");

    if (value === HIDDEN_BORDER) {
        return { kind: "none" };
    }

    const [width = "", lineStyle, ...rest] = value.split(" ");
    const parsedWidth = px(width);
    const parsedColor = color(rest.join(" "));

    if (parsedWidth.kind === "invalid" || (lineStyle !== "solid" && lineStyle !== "dashed") || parsedColor.kind === "invalid") {
        return invalid(`a table cell's border-${side} '${value}' is not '<width>px <solid|dashed> <color>' or '${HIDDEN_BORDER}'`);
    }

    if (!(parsedWidth.value > 0 && Number.isFinite(parsedWidth.value)) || parsedColor.value.alpha <= 0) {
        return { kind: "none" };
    }

    const dashArray = attribute(cell, `data-border-${side}-dash-array`, "");

    return { kind: "border", border: { width: parsedWidth.value, color: parsedColor.value, ...(dashArray ? { dashArray } : {}) } };
}

function readSpan(cell: Element, name: string): Read<number> {
    const value = attribute(cell, name, "");

    if (!SPAN.test(value)) {
        return invalid(`a table cell's ${name} '${value}' is missing or not a whole number`);
    }

    return { kind: "read", value: Math.max(1, Number(value)) };
}

function checkLength(what: string, value: number): Read<number> {
    if (!Number.isFinite(value) || value < 0) {
        return invalid(`a table ${what} has size ${value}: expected a finite px value >= 0`);
    }

    return { kind: "read", value };
}

/** Running offsets of `sizes`: `sizes.length + 1` grid lines from 0. */
function gridLines(sizes: readonly number[]): number[] {
    const lines = [0];

    for (const size of sizes) {
        lines.push((lines.at(-1) ?? 0) + size);
    }

    return lines;
}

/** Distance between grid lines `index` and `index + count`. */
function span(lines: readonly number[], index: number, count: number): number {
    return (lines[index + count] ?? 0) - (lines[index] ?? 0);
}

/**
 * Strokes one grid line: each run of neighbouring edges with the same border is one line from grid offset `along[start]`
 * to `along[end]`, centred on the grid line as DrawingML table borders are (`algn="ctr"`), with square caps when solid
 * so it closes the corners it shares with the lines across it, butt caps when dashed.
 */
function strokeGridLine(paint: Paint, edges: readonly (Border | undefined)[], along: readonly number[], point: (offset: number) => [number, number]): void {
    let run: { start: number; border: Border } | undefined;

    for (let index = 0; index <= edges.length; index++) {
        const border = edges[index];

        if (run && border && run.border.width === border.width && run.border.dashArray === border.dashArray && run.border.color.alpha === border.color.alpha && run.border.color.rgb.every((channel, i) => channel === border.color.rgb[i])) {
            continue;
        }

        if (run) {
            const doc = paint.doc;

            doc.save();
            stroke(paint, run.border.color, run.border.width);
            doc.lineCap(run.border.dashArray ? "butt" : "square");
            const visible = run.border.dashArray ? dash(doc, run.border.dashArray.split(/[\s,]+/).map(Number)) : true;

            if (visible) {
                doc.moveTo(...point(along[run.start] ?? 0))
                    .lineTo(...point(along[index] ?? 0))
                    .stroke();
            }

            doc.restore();
        }

        run = border ? { start: index, border } : undefined;
    }
}

/** Draws the `table.slide-table` of a `.slide-table-container` with its top-left grid corner at the object's corner. */
export function drawTable(container: Element, paint: Paint, box: Frame): Drawn {
    const [element, ...extra] = children(container);

    if (!element || element.tagName !== "table" || !hasClass(element, "slide-table")) {
        return invalid("a table container has no table.slide-table");
    }

    for (const child of extra) {
        paint.report(`<${child.tagName}> beside the table is not drawn`);
    }

    const report = paint.report;
    // The column widths of the <colgroup>, then the rows.
    const tableStyle = readStyle(element);

    reportUnread(element, tableStyle, [], report, TABLE_LAYOUT);
    const [colgroup, ...rest] = children(element);

    if (colgroup?.tagName !== "colgroup") {
        return invalid("table.slide-table must start with <colgroup>");
    }

    const columns: number[] = [];

    for (const col of children(colgroup)) {
        const colStyle = readStyle(col);
        const width = px(take(colStyle, "width", ""));

        if (col.tagName !== "col" || width.kind === "invalid") {
            return invalid("a <colgroup> may hold only <col style='width: <n>px'>");
        }

        reportUnread(col, colStyle, [], report);
        const checked = checkLength("column", width.value);

        if (checked.kind === "invalid") {
            return checked;
        }

        columns.push(checked.value);
    }

    const rows: Row[] = [];

    // The serializer writes rows straight under <table>; hand-written HTML may wrap them in <tbody>.
    for (const child of rest) {
        for (const row of child.tagName === "tbody" ? children(child) : [child]) {
            if (row.tagName !== "tr") {
                report(`<${row.tagName}> in a table is not drawn`);
                continue;
            }

            const rowStyle = readStyle(row);
            const rowHeight = takePx(rowStyle, "height", 0);

            if (rowHeight.kind === "invalid") {
                return rowHeight;
            }

            reportUnread(row, rowStyle, [], report);
            const tds: Element[] = [];

            for (const cell of children(row)) {
                if (cell.tagName !== "td") {
                    report(`<${cell.tagName}> in a table row is not drawn`);
                } else {
                    tds.push(cell);
                }
            }

            const rowChecked = checkLength("row", rowHeight.value);

            if (rowChecked.kind === "invalid") {
                return rowChecked;
            }

            let height = rowChecked.value;
            const cells: Cell[] = [];

            for (const cell of tds) {
                const cellStyle = readStyle(cell);
                const sides: (Border | undefined)[] = [];

                for (const side of SIDES) {
                    const border = readBorder(cell, cellStyle, side);

                    if (border.kind === "invalid") {
                        return border;
                    }

                    sides.push(border.kind === "border" ? border.border : undefined);
                }

                const [top, right, bottom, left] = sides;
                const borders: Borders = [top, right, bottom, left];
                const background = color(take(cellStyle, "background-color", ""));
                // The cell margin is the .table-cell-text padding; a td padding would add to it, as pdf-core refuses.
                const hasPadding = cellStyle.has("padding");
                const padding = take(cellStyle, "padding", "");
                const paddingPx = px(padding);

                if (hasPadding && (paddingPx.kind === "invalid" || paddingPx.value !== 0)) {
                    return invalid(`a <td>'s padding is '${padding}', expected 0px (the cell margin is the .table-cell-text padding)`);
                }

                const [textBox, ...others] = children(cell);

                if (!textBox || others.length || !hasClass(textBox, "table-cell-text")) {
                    return invalid("a <td> must hold one div.table-cell-text");
                }

                const fit = attribute(textBox, "data-text-fit", "none");

                if (fit !== "none") {
                    return invalid(`a table cell's data-text-fit is '${fit}', expected 'none' (a cell has no autofit; its row grows to the text)`);
                }

                const textStyle = readStyle(textBox);
                const text = readTextBox(textBox, textStyle, report);

                if (text.kind === "invalid") {
                    return text;
                }

                // A row a merged cell ends in carries its height as its cells' text `min-height` (render/table.ts),
                // the larger of the two winning, as pdf-core's profile/table.rs reads it.
                const textMinHeight = takePx(textStyle, "min-height", 0);
                const minHeight = textMinHeight.kind === "invalid" ? textMinHeight : checkLength("cell text min-height", textMinHeight.value);

                if (minHeight.kind === "invalid") {
                    return minHeight;
                }

                height = Math.max(height, minHeight.value);
                reportUnread(textBox, textStyle, ["data-text-fit", "data-text-direction", "data-decoration-shift"], report, CELL_TEXT_LAYOUT);
                reportUnread(cell, cellStyle, CELL_ATTRIBUTES, report, CELL_LAYOUT);
                const [colspan, rowspan] = [readSpan(cell, "colspan"), readSpan(cell, "rowspan")];

                if (colspan.kind === "invalid") {
                    return colspan;
                }

                if (rowspan.kind === "invalid") {
                    return rowspan;
                }

                cells.push({
                    colspan: colspan.value,
                    rowspan: rowspan.value,
                    ...(background.kind === "parsed" && background.value.alpha > 0 ? { fill: background.value } : {}),
                    borders,
                    ...(text.kind === "text" ? { text: text.box } : {}),
                });
            }

            rows.push({ height, cells });
        }
    }

    if (rows.length * columns.length > MAX_TABLE_GRID_CELLS) {
        report(`a table of ${rows.length} rows and ${columns.length} columns, past ${MAX_TABLE_GRID_CELLS} grid cells, is not drawn; split it into several tables (addTable's autoPage)`);

        return { kind: "drawn" };
    }

    // HTML's cell placement, which is also how PptxGenJS expands `colspan`/`rowspan` into `hMerge`/`vMerge` slots: each
    // origin cell takes the next grid column its row has free, and a span is clipped to the grid. Cells without a free
    // column are reported.
    const columnCount = columns.length;
    const busyUntil: number[] = new Array(columnCount).fill(0);
    const origins: Omit<Placed, "layout">[] = [];
    let dropped = 0;

    for (const [r, row] of rows.entries()) {
        let col = 0;

        for (const cell of row.cells) {
            while ((busyUntil[col] ?? 0) > r) {
                col++;
            }

            if (col >= columnCount) {
                dropped++;
                continue;
            }

            const spanRows = Math.min(cell.rowspan, rows.length - r);
            const spanCols = Math.min(cell.colspan, columnCount - col);

            busyUntil.fill(r + spanRows, col, col + spanCols);
            origins.push({ cell, row: r, col, rows: spanRows, cols: spanCols });
            col += spanCols;
        }
    }

    if (dropped) {
        report(`${dropped} table cell(s) beyond the column grid are not drawn`);
    }

    const colX = gridLines(columns);
    const heights = rows.map(row => row.height);
    const rowLines = gridLines(heights);
    // A cell's text laid out in the cell's frame for the rows' heights `lines`; turned text wraps against the row height,
    // as pdf-core's layout_table does, unwrapped at its natural length where the rows give none.
    const measure = (cell: Placed, lines: readonly number[]): Placed => {
        const { text } = cell.cell;

        if (!text) {
            return cell;
        }

        const width = span(colX, cell.col, cell.cols);
        const height = span(lines, cell.row, cell.rows);

        if (text.direction === "horizontal") {
            return { ...cell, layout: measureBox(paint, text, width) };
        }

        const turned = turnBox(text, { x: 0, y: 0, width, height });
        const natural = { ...turned.box, wrap: false, paragraphs: turned.box.paragraphs.map(paragraph => ({ ...paragraph, align: "left" as const })) };

        return { ...cell, layout: height > 0 ? measureBox(paint, turned.box, turned.frame.width) : measureBox(paint, natural, 0) };
    };
    const placed: Placed[] = [];

    for (const cell of origins) {
        placed.push(measure(cell, rowLines));
    }

    // Grows `heights` (the rows' minimums) until each cell fits: single-row cells first, then a spanning cell adds what
    // its rows still lack to its last row. Turned text needs its lines' length.
    const need = ({ cell, layout }: Placed) => (cell.text?.direction === "horizontal" ? (layout?.height ?? 0) : (layout?.width ?? 0)) + (cell.text ? cell.text.padding[0] + cell.text.padding[2] : 0);

    for (const cell of placed) {
        if (cell.rows === 1) {
            heights[cell.row] = Math.max(heights[cell.row] ?? 0, need(cell));
        }
    }

    // shortcut: the shortfall of a spanning cell goes to its last row, as in pdf-core; spread it if a reference shows otherwise.
    for (const cell of placed) {
        if (cell.rows === 1) {
            continue;
        }

        let spanned = 0;

        for (const rowHeight of heights.slice(cell.row, cell.row + cell.rows)) {
            spanned += rowHeight;
        }

        const last = cell.row + cell.rows - 1;

        if (need(cell) > spanned) {
            heights[last] = (heights[last] ?? 0) + need(cell) - spanned;
        }
    }

    const rowY = gridLines(heights);

    // Turned text wraps again against the rows as grown.
    for (const [index, cell] of placed.entries()) {
        if (cell.cell.text && cell.cell.text.direction !== "horizontal") {
            placed[index] = measure(cell, rowY);
        }
    }

    const frame = ({ row, col, rows: spanRows, cols }: Placed): Frame => ({ x: box.x + (colX[col] ?? 0), y: box.y + (rowY[row] ?? 0), width: span(colX, col, cols), height: span(rowY, row, spanRows) });

    // Every fill, then every text, then every border, so a neighbour's fill never covers a border.
    for (const cell of placed) {
        if (!cell.cell.fill) {
            continue;
        }

        const { x, y, width, height } = frame(cell);

        fill(paint, cell.cell.fill);
        paint.doc.rect(x, y, width, height).fill();
    }

    for (const cell of placed) {
        const { text } = cell.cell;

        if (!text || !cell.layout) {
            continue;
        }

        const { layout } = cell;
        const turned = turnBox(text, frame(cell));
        const [a, b, c, d, e, f] = turned.matrix;

        // Horizontal text draws in the page's frame, without a graphics state of its own.
        if (text.direction !== "horizontal") {
            paint.doc.save();
            paint.doc.transform(a, b, c, d, e, f);
        }

        const drawn = drawLayout(paint, layout, turned.frame.x + turned.box.padding[3], anchorTop(turned.box, layout, turned.frame), turned.box.decorationShift);

        if (text.direction !== "horizontal") {
            paint.doc.restore();
        }

        if (drawn.kind === "invalid") {
            return drawn;
        }
    }

    // Which cell side draws each grid edge: horizontal edges line by line (`rows + 1` lines of `columns` edges),
    // vertical edges line by line (`columns + 1` lines of `rows` edges). An edge is drawn once, however many cells
    // share it: the wider side wins, as in CSS's collapsing border model, and on a tie the first cell in document
    // order keeps it.
    const rowCount = rows.length;
    const horizontal: (Border | undefined)[] = new Array((rowCount + 1) * columnCount).fill(undefined);
    const vertical: (Border | undefined)[] = new Array((columnCount + 1) * rowCount).fill(undefined);
    const claim = (edges: (Border | undefined)[], slot: number, border: Border | undefined) => {
        const held = edges[slot];

        if (border && (!held || border.width > held.width)) {
            edges[slot] = border;
        }
    };

    for (const { cell, row, col, rows: spanRows, cols: spanCols } of placed) {
        const [top, right, bottom, left] = cell.borders;

        for (let c = col; c < col + spanCols; c++) {
            claim(horizontal, row * columnCount + c, top);
            claim(horizontal, (row + spanRows) * columnCount + c, bottom);
        }

        for (let r = row; r < row + spanRows; r++) {
            claim(vertical, col * rowCount + r, left);
            claim(vertical, (col + spanCols) * rowCount + r, right);
        }
    }

    for (let line = 0; line <= rows.length; line++) {
        const y = box.y + (rowY[line] ?? 0);

        strokeGridLine(paint, horizontal.slice(line * columns.length, (line + 1) * columns.length), colX, along => [box.x + along, y]);
    }

    for (let line = 0; line <= columns.length; line++) {
        const x = box.x + (colX[line] ?? 0);

        strokeGridLine(paint, vertical.slice(line * rows.length, (line + 1) * rows.length), rowY, along => [x, box.y + along]);
    }

    return { kind: "drawn" };
}
