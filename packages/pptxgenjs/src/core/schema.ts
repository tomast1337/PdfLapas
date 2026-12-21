// The core spec's schema (#459): checks a whole document at the API boundary and lists every problem with its path.
import { z } from "zod";
import { PPTX_DEFAULTS } from "#src/defaults";
import { CORE_SVG_SHAPES } from "#src/normalize/shape/index";
import { RESOLVED_IMAGE } from "#src/normalize/image";
import type { CellSpec, Color, Coord, DocumentSpec, Paragraph, TableSpec } from "./spec";

const { fontSizePt, charSpacingPt, lineWidthPt } = PPTX_DEFAULTS.limits;
// The page sides PowerPoint allows, in inches.
const MIN_PAGE_INCHES = 1;
const MAX_PAGE_INCHES = 56;
// PowerPoint's paragraph dialog: spacing multiples up to 9.99, spacing in points up to 1,584.
const MAX_LINE_MULTIPLE = 9.99;
const MAX_SPACING_PT = 1584;
// A bound on positions, in inches, so a typo such as 1e300 is refused instead of laid out.
const MAX_COORD_INCHES = 1000;
const PERCENT = /^-?\d+(\.\d+)?%$/;
const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;
// custGeom needs points, which the spec has no field for yet.
const PRESETS = new Set(CORE_SVG_SHAPES.filter(name => name !== "custGeom"));

/** Inches or a percentage of the page, from `least` (in inches, or percent) to MAX_COORD_INCHES. */
const coordFrom = (least: number) =>
    z.custom<Coord>(value => (typeof value === "number" && value >= least && value <= MAX_COORD_INCHES) || (typeof value === "string" && PERCENT.test(value) && Number.parseFloat(value) >= least && Number.parseFloat(value) <= MAX_COORD_INCHES * 100), {
        error: `expected inches (a number from ${least} to ${MAX_COORD_INCHES}) or a percentage of the page such as "50%"`,
    });
const coord = coordFrom(-MAX_COORD_INCHES);
const extent = coordFrom(0);
// A size above 0: PptxGenJS reads a picture or table size of 0 as unset.
const size = extent.refine(value => Number.parseFloat(String(value)) > 0, { error: "expected a size above 0" });
const color = z.custom<Color>(value => typeof value === "string" && HEX_COLOR.test(value), { error: 'expected a colour as "#RRGGBB"' });
const points = (max: number) => z.number().min(0).max(max);

const frameSchema = z.strictObject({ x: coord, y: coord, w: extent, h: extent, rotate: z.number().min(-360).max(360).optional(), flipH: z.boolean().optional(), flipV: z.boolean().optional() });

const linkSchema = z.strictObject({ url: z.string().min(1) }).optional();

const boxStyleSchema = z.strictObject({
    fill: color.optional(),
    line: z.strictObject({ color, width: points(lineWidthPt), dash: z.enum(["solid", "dash", "dashDot", "lgDash", "lgDashDot", "lgDashDotDot", "sysDash", "sysDot"]).optional() }).optional(),
});

const textStyleFields = {
    font: z.string().min(1).optional(),
    size: z.number().min(1).max(fontSizePt).optional(),
    color: color.optional(),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    strike: z.enum(["single", "double"]).or(z.literal(false)).optional(),
    baseline: z.enum(["normal", "super", "sub"]).optional(),
    letterSpacing: z.number().min(-charSpacingPt).max(charSpacingPt).optional(),
    highlight: color.optional(),
    link: linkSchema,
};

const paragraphStyleFields = {
    align: z.enum(["left", "center", "right", "justify"]).optional(),
    lineSpacing: z.union([z.strictObject({ multiple: z.number().gt(0).max(MAX_LINE_MULTIPLE) }), z.strictObject({ exact: z.number().gt(0).max(MAX_SPACING_PT) })]).optional(),
    spaceBefore: points(MAX_SPACING_PT).optional(),
    spaceAfter: points(MAX_SPACING_PT).optional(),
};

const runSchema = z.union([z.string(), z.strictObject({ text: z.string(), ...textStyleFields })]);
const contentSchema = z.union([z.string(), z.array(z.strictObject({ runs: z.array(runSchema).min(1, { error: 'a paragraph needs at least one run; write [""] for an empty one' }), ...paragraphStyleFields, ...textStyleFields })).min(1)]);
const valignSchema = z.enum(["top", "middle", "bottom"]).optional();
const insetSchema = z.union([points(MAX_SPACING_PT), z.tuple([points(MAX_SPACING_PT), points(MAX_SPACING_PT), points(MAX_SPACING_PT), points(MAX_SPACING_PT)])]).optional();

const textSchema = z.strictObject({
    kind: z.literal("text"),
    frame: frameSchema,
    content: contentSchema,
    style: z.strictObject({ ...textStyleFields, ...paragraphStyleFields }).optional(),
    valign: valignSchema,
    inset: insetSchema,
    wrap: z.boolean().optional(),
    box: boxStyleSchema.optional(),
});

const shapeSchema = z.strictObject({
    kind: z.literal("shape"),
    frame: frameSchema,
    geometry: z.strictObject({ preset: z.string().refine(name => PRESETS.has(name), { error: 'expected a preset shape name of PptxGenJS ShapeType, such as "rect" or "roundRect"' }) }),
    style: boxStyleSchema.optional(),
});

const imageInches = z.number().gt(0).max(MAX_COORD_INCHES);
const cropOffset = z.number().min(0).max(MAX_COORD_INCHES);

const imageSchema = z.strictObject({
    kind: z.literal("image"),
    frame: frameSchema.extend({ w: size, h: size }),
    source: z.union(
        [z.strictObject({ data: z.string().regex(RESOLVED_IMAGE, { error: 'expected a data URI such as "data:image/png;base64,iVBORw0KGgo…"' }) }), z.strictObject({ path: z.string().min(1, { error: "expected a file path or an http(s) URL" }) })],
        { error: "expected { data } with a data URI or { path } with a file path or an http(s) URL" },
    ),
    sizing: z
        .discriminatedUnion("type", [z.strictObject({ type: z.enum(["contain", "cover"]), w: imageInches, h: imageInches }), z.strictObject({ type: z.literal("crop"), w: imageInches, h: imageInches, x: cropOffset, y: cropOffset })], {
            error: 'expected sizing of type "contain", "cover" or "crop"',
        })
        .optional(),
    transparency: z.number().min(0).max(100).optional(),
    altText: z.string().optional(),
    link: linkSchema,
});

const cellLine = z.strictObject({ color, width: points(lineWidthPt), dash: z.enum(["solid", "sysDash"]).optional() });
const cellStyleFields = {
    ...textStyleFields,
    ...paragraphStyleFields,
    valign: valignSchema,
    fill: color.optional(),
    border: z.union([cellLine, z.strictObject({ top: cellLine.optional(), right: cellLine.optional(), bottom: cellLine.optional(), left: cellLine.optional() })]).optional(),
    inset: insetSchema,
};
const span = z.number().int().min(1);
const tableInches = z.number().gt(0).max(MAX_PAGE_INCHES);

/** The text of a paginated table's runs, each line with the place an issue about it points at. */
function paginatedLines(cell: CellSpec): { path: (string | number)[]; line: string }[] {
    const content: string | readonly Paragraph[] = typeof cell === "string" ? cell : cell.content;
    const at: (string | number)[] = typeof cell === "string" ? [] : ["content"];
    const lines: { path: (string | number)[]; line: string }[] = [];

    if (typeof content === "string") {
        for (const line of content.split(/\r\n?|\n/)) {
            lines.push({ path: at, line });
        }

        return lines;
    }

    for (const [paragraphIndex, paragraph] of content.entries()) {
        for (const [runIndex, run] of paragraph.runs.entries()) {
            const text = typeof run === "string" ? run : run.text;

            lines.push({ path: [...at, paragraphIndex, "runs", runIndex], line: text });
        }
    }

    return lines;
}

const tableSchema = z
    .strictObject({
        kind: z.literal("table"),
        frame: z.strictObject({ x: coord, y: coord, w: size.optional(), h: size.optional() }),
        rows: z.array(z.array(z.union([z.string(), z.strictObject({ content: contentSchema, colspan: span.optional(), rowspan: span.optional(), ...cellStyleFields })]))).min(1),
        columns: z.array(tableInches).min(1).optional(),
        rowHeights: z.array(tableInches).min(1).optional(),
        style: z.strictObject(cellStyleFields).optional(),
        paginate: z.strictObject({ headerRows: z.number().int().min(0).optional(), startY: z.number().min(0).max(MAX_PAGE_INCHES).optional() }).optional(),
    })
    .superRefine((table: TableSpec, context) => {
        const issue = (path: (string | number)[], message: string) => context.addIssue({ code: "custom", path, message });
        const { rows, frame, columns, rowHeights, paginate } = table;
        let columnCount = 0;

        for (const cell of rows[0] ?? []) {
            columnCount += typeof cell === "string" ? 1 : (cell.colspan ?? 1);
        }

        if ((frame.w === undefined) === (columns === undefined)) {
            issue(["frame", "w"], 'give the table width as frame "w" or as "columns", one of the two');
        }

        if (columns && columns.length !== columnCount) {
            issue(["columns"], `expected ${columnCount} widths, one per column of the first row`);
        }

        if (frame.h !== undefined && rowHeights !== undefined) {
            issue(["frame", "h"], 'give the row heights as frame "h" or as "rowHeights", not both');
        }

        if (rowHeights && rowHeights.length !== rows.length) {
            issue(["rowHeights"], `expected ${rows.length} heights, one per row`);
        }

        // Each cell takes the first column of its row that no rowspan from above holds, as PowerPoint places it.
        const taken = new Set<string>();

        for (const [rowIndex, row] of rows.entries()) {
            let column = 0;
            // After a misplaced cell the rest of the row is not checked: every later cell would be misplaced too.
            let misplaced = false;

            for (const [cellIndex, cell] of row.entries()) {
                while (taken.has(`${rowIndex},${column}`)) {
                    column++;
                }

                const { colspan = 1, rowspan = 1 } = typeof cell === "string" ? {} : cell;
                const at = ["rows", rowIndex, cellIndex];

                if (column + colspan > columnCount) {
                    issue(colspan > 1 ? [...at, "colspan"] : at, `ends at column ${column + colspan}, outside the table's ${columnCount} columns`);
                    misplaced = true;
                } else if (rowIndex + rowspan > rows.length) {
                    issue([...at, "rowspan"], `ends at row ${rowIndex + rowspan}, outside the table's ${rows.length} rows`);
                    misplaced = true;
                }

                for (let r = rowIndex; r < rowIndex + rowspan && !misplaced; r++) {
                    for (let c = column; c < column + colspan && !misplaced; c++) {
                        if (taken.has(`${r},${c}`)) {
                            issue(at, `overlaps the cell that spans row ${r + 1}, column ${c + 1} from a row above`);
                            misplaced = true;
                        }

                        taken.add(`${r},${c}`);
                    }
                }

                if (misplaced) {
                    break;
                }

                column += colspan;
            }

            let covered = 0;

            for (let c = 0; c < columnCount; c++) {
                covered += taken.has(`${rowIndex},${c}`) ? 1 : 0;
            }

            if (!misplaced && covered < columnCount) {
                issue(["rows", rowIndex], `covers ${covered} of the table's ${columnCount} columns; add cells or widen a colspan`);
            }
        }

        if (!paginate) {
            return;
        }

        if (frame.h !== undefined || rowHeights !== undefined) {
            issue(["paginate"], 'a paginated table\'s rows are as tall as their text: leave out frame "h" and "rowHeights"');
        }

        if ((paginate.headerRows ?? 0) > rows.length) {
            issue(["paginate", "headerRows"], `expected at most the table's ${rows.length} rows`);
        }

        // PptxGenJS autoPage rebuilds every row from its words: it trims each run and starts a line at every word of a
        // run that follows a line break, so a paginated table refuses the text those would change.
        for (const [rowIndex, row] of rows.entries()) {
            for (const [cellIndex, cell] of row.entries()) {
                for (const { path, line } of paginatedLines(cell)) {
                    if (line !== line.trim()) {
                        issue(["rows", rowIndex, cellIndex, ...path], "a paginated table drops the spaces at the ends of a run, as PptxGenJS autoPage does; remove them or leave out paginate");
                    } else if (path.at(-2) === "runs" && /[\r\n]/.test(line)) {
                        issue(["rows", rowIndex, cellIndex, ...path], "a paginated table cannot break a line inside a run; start a new paragraph instead");
                    }
                }
            }
        }
    });

const pageSide = z.number().min(MIN_PAGE_INCHES).max(MAX_PAGE_INCHES);

const documentSchema: z.ZodType<DocumentSpec> = z.strictObject({
    version: z.literal(1, { error: "expected version 1, the only spec version" }),
    pageSize: z.union([z.enum(["16:9", "16:10", "4:3", "A4", "letter"]), z.strictObject({ width: pageSide, height: pageSide })]),
    pages: z.array(z.strictObject({ objects: z.array(z.discriminatedUnion("kind", [textSchema, shapeSchema, imageSchema, tableSchema], { error: 'expected an object with kind "text", "shape", "image" or "table"' })) })),
});

/**
 * One problem in a document spec: where (`pages[1].objects[0].frame.w`) and what.
 *
 * @experimental The core spec may change in a minor release.
 */
export type CoreValidationIssue = { path: string; message: string };

/**
 * What toModel(), toHtml() and toPdf() throw for a spec that is not valid, listing every problem at once.
 *
 * @experimental The core spec may change in a minor release.
 */
export class CoreValidationError extends Error {
    readonly issues: readonly CoreValidationIssue[];

    constructor(issues: readonly CoreValidationIssue[]) {
        super(`Invalid document spec:\n${issues.map(issue => `  ${issue.path}: ${issue.message}`).join("\n")}`);
        this.name = "CoreValidationError";
        this.issues = issues;
    }
}

/** The spec, checked and copied (zod builds new objects and arrays), or every problem in it. */
export function checkedSpec(input: unknown): { kind: "valid"; spec: DocumentSpec } | { kind: "invalid"; issues: CoreValidationIssue[] } {
    const result = documentSchema.safeParse(input);

    if (result.success) {
        return { kind: "valid", spec: result.data };
    }

    const issues: CoreValidationIssue[] = [];

    for (const issue of result.error.issues) {
        let path = "";

        for (const key of issue.path) {
            path += typeof key === "number" ? `[${key}]` : `${path ? "." : ""}${String(key)}`;
        }

        issues.push({ path: path || "(document)", message: issue.message });
    }

    return { kind: "invalid", issues };
}
