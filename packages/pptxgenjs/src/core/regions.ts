// Where each spec node with an id lies on the pages (#1064), from the model's own boxes: what a click on a page resolves to.
import { CSS_PX_PER_INCH, type NormalizedPresentation, type NormalizedTextBox } from "@pdflapas/model";

/**
 * Where a spec node with an `id` lies: on PDF page `page` (from 0), its box `x`, `y`, `w`, `h` in inches from the page's
 * top left, unrotated. `path` is where the node is in the spec, as CoreValidationIssue writes paths. A paginated table,
 * and a row it repeats or splits, has one region per page it is on.
 *
 * Boxes come from the model, not from the renderer: an object's is its frame, a table's the sum of its rows. A text
 * box's paragraphs, a table's rows and their cells are laid out from the model's line boxes, insets, spacing and
 * anchors, one line per paragraph and per line break: text that wraps onto more lines than that is drawn taller than
 * its region, and pushes the paragraphs and rows after it down.
 *
 * @experimental The core spec may change in a minor release.
 */
export type SpecRegion = { id: string; path: string; page: number; x: number; y: number; w: number; h: number };

/** The height of a text box's paragraphs, px: one line per paragraph and per soft break, adjacent spaces collapsed as CSS margins are. */
function paragraphsHeight(text: NormalizedTextBox): { heights: number[]; gaps: number[]; total: number } {
    const heights: number[] = [];
    const gaps: number[] = [];
    let total = 0;

    for (const [index, paragraph] of text.paragraphs.entries()) {
        let lines = 1;

        for (const run of paragraph.runs) {
            lines += run.softBreakBefore ? 1 : 0;
        }

        const previous = text.paragraphs[index - 1];
        const gap = previous === undefined ? paragraph.spaceBefore : Math.max(previous.spaceAfter, paragraph.spaceBefore);

        heights.push(paragraph.lineBox.height * lines);
        gaps.push(gap);
        total += gap + paragraph.lineBox.height * lines;
    }

    total += text.paragraphs.at(-1)?.spaceAfter ?? 0;

    return { heights, gaps, total };
}

/**
 * The regions of every node of `model` that has an id, its path from `paths` (specIdIndex), in paint order. `continued`
 * names the paragraph whose rest a flow's box starts with, by the box's id: its first paragraph takes that id.
 */
export function specRegions(model: NormalizedPresentation, paths: ReadonlyMap<string, string>, continued: ReadonlyMap<string, string> = new Map()): SpecRegion[] {
    const regions: SpecRegion[] = [];
    const add = (id: string | undefined, page: number, x: number, y: number, w: number, h: number, path = id === undefined ? undefined : paths.get(id)): void => {
        if (id !== undefined && path !== undefined) {
            regions.push({ id, path, page, x: x / CSS_PX_PER_INCH, y: y / CSS_PX_PER_INCH, w: w / CSS_PX_PER_INCH, h: h / CSS_PX_PER_INCH });
        }
    };
    // A text box's paragraphs inside the box (x, y, w, h), placed by its insets and vertical anchor.
    const addParagraphs = (text: NormalizedTextBox, page: number, x: number, y: number, w: number, h: number, boxId?: string): void => {
        const [top, right, bottom, left] = text.margin;
        const { heights, gaps, total } = paragraphsHeight(text);
        const free = h - top - bottom - total;
        let at = y + top + { top: 0, middle: free / 2, bottom: free }[text.verticalAlign];

        const rest = boxId === undefined ? undefined : continued.get(boxId);
        const boxPath = boxId === undefined ? undefined : paths.get(boxId);

        for (const [index, paragraph] of text.paragraphs.entries()) {
            at += gaps[index] ?? 0;

            if (index === 0 && rest !== undefined && boxPath !== undefined) {
                add(rest, page, x + left, at, w - left - right, heights[index] ?? 0, `${boxPath}.content[0]`);
            } else {
                add(paragraph.id, page, x + left, at, w - left - right, heights[index] ?? 0);
            }

            at += heights[index] ?? 0;
        }
    };

    for (const [page, slide] of model.slides.entries()) {
        for (const object of slide.objects) {
            const { x, y, width = 0, height } = object.style.geometry;

            if (object.kind === "text") {
                const h = height ?? paragraphsHeight(object.text).total + object.text.margin[0] + object.text.margin[2];

                add(object.style.id, page, x, y, width, h);
                addParagraphs(object.text, page, x, y, width, h, object.style.id);
                continue;
            }

            if (object.kind !== "table") {
                add(object.style.id, page, x, y, width, height ?? 0);
                continue;
            }

            const { columns, rows, contentRowSlack = 0 } = object.table;
            // A row is at least its height and grows to its tallest one-row cell's text; one without a height takes the slack.
            // shortcut: a merged cell taller than the rows it spans grows none of them here; spread it when a deck needs it.
            const rowHeights: number[] = [];

            for (const row of rows) {
                let content = 0;

                for (const cell of row.cells) {
                    content = cell.rowspan === 1 ? Math.max(content, paragraphsHeight(cell.text).total + cell.text.margin[0] + cell.text.margin[2]) : content;
                }

                rowHeights.push(row.height === undefined ? content + contentRowSlack : Math.max(row.height, content));
            }

            let tableHeight = 0;

            for (const rowHeight of rowHeights) {
                tableHeight += rowHeight;
            }

            add(object.style.id, page, x, y, width, tableHeight);
            // Each cell takes the first column of its row no rowspan from above holds, as the schema places it.
            const taken = new Set<string>();
            let rowTop: number = y;

            for (const [rowIndex, row] of rows.entries()) {
                const rowHeight = rowHeights[rowIndex] ?? 0;
                let column = 0;
                let left: number = x;

                add(row.id, page, x, rowTop, width, rowHeight);

                for (const cell of row.cells) {
                    while (taken.has(`${rowIndex},${column}`)) {
                        left += columns[column] ?? 0;
                        column++;
                    }

                    let cellWidth = 0;
                    let cellHeight = 0;

                    for (let c = column; c < column + cell.colspan; c++) {
                        cellWidth += columns[c] ?? 0;
                    }

                    for (let r = rowIndex; r < rowIndex + cell.rowspan; r++) {
                        cellHeight += rowHeights[r] ?? 0;

                        for (let c = column; c < column + cell.colspan; c++) {
                            taken.add(`${r},${c}`);
                        }
                    }

                    add(cell.id, page, left, rowTop, cellWidth, cellHeight);
                    addParagraphs(cell.text, page, left, rowTop, cellWidth, cellHeight);
                    left += cellWidth;
                    column += cell.colspan;
                }

                rowTop += rowHeight;
            }
        }
    }

    return regions;
}
