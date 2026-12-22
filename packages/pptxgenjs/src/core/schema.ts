// The core spec's schema (#459): checks a whole document at the API boundary and lists every problem with its path.
import { LINK_URL_SCHEME } from "@pdflapas/model";
import { z } from "zod";
import { PPTX_DEFAULTS } from "#src/defaults";
import { CORE_SVG_SHAPES } from "#src/normalize/shape/index";
import { RESOLVED_IMAGE } from "#src/normalize/image";
import { cloneComponentProps } from "#src/components/normalize";
import { SPEC_ID_PATTERN } from "#src/normalize/specId";
import type { CellSpec, Color, Coord, DocumentSpec, FlowSpec, Paragraph, RowSpec, TableSpec } from "./spec";

const { fontSizePt, charSpacingPt, lineWidthPt } = PPTX_DEFAULTS.limits;
// The page sides PowerPoint allows, in inches.
const MIN_PAGE_INCHES = 1;
const MAX_PAGE_INCHES = 56;
// PowerPoint's paragraph dialog: spacing multiples up to 9.99, spacing in points up to 1,584.
const MAX_LINE_MULTIPLE = 9.99;
const MAX_SPACING_PT = 1584;
// A bound on positions, in inches, so a typo such as 1e300 is refused instead of laid out.
const MAX_COORD_INCHES = 1000;
// PowerPoint's paragraph levels (lvl 0 to 8) and the highest number it starts a list at.
const MAX_LEVEL = 8;
const MAX_LIST_START = 32767;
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
const idSchema = z.string().regex(SPEC_ID_PATTERN, { error: 'expected an id: a letter, then letters, digits, "_", ".", ":", "/" or "-"' }).optional();

const frameSchema = z.strictObject({ x: coord, y: coord, w: extent, h: extent, rotate: z.number().min(-360).max(360).optional(), flipH: z.boolean().optional(), flipV: z.boolean().optional() });

const linkSchema = z
    .union([z.strictObject({ url: z.string().regex(LINK_URL_SCHEME, { error: "expected an http:, https: or mailto: URL" }) }), z.strictObject({ page: z.int().min(1) })], {
        error: "expected a link: { url } or { page }, a page number from 1",
    })
    .optional();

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

/**
 * The schema `pick` chooses for a value, by its shape, with that schema's issues at their own paths. A zod union that no
 * option matches reports "Invalid input" at the union, which hides where inside a paragraph list or a run the problem is
 * (a bound value of the wrong type, a bad bullet).
 */
function shaped<S extends z.ZodType>(pick: (value: unknown) => S) {
    return z.unknown().transform((value, context): z.output<S> => {
        const result = pick(value).safeParse(value);

        if (result.success) {
            return result.data;
        }

        for (const issue of result.error.issues) {
            context.addIssue({ code: "custom", path: issue.path, message: issue.message });
        }

        return z.NEVER;
    });
}

const bulletSchema = z.discriminatedUnion(
    "type",
    [
        z.strictObject({
            type: z.literal("bullet"),
            // PptxGenJS writes a bullet character as 4 hex digits, so one character of the Basic Multilingual Plane.
            char: z
                .string()
                .refine(char => char.length === 1 && !/[\uD800-\uDFFF]/.test(char), { error: "expected one character from U+0000 to U+FFFF" })
                .optional(),
            indent: z.number().gt(0).max(MAX_SPACING_PT).optional(),
            level: z.int().min(0).max(MAX_LEVEL).optional(),
        }),
        z.strictObject({
            type: z.literal("number"),
            style: z
                .enum([
                    "alphaLcParenBoth",
                    "alphaLcParenR",
                    "alphaLcPeriod",
                    "alphaUcParenBoth",
                    "alphaUcParenR",
                    "alphaUcPeriod",
                    "arabicParenBoth",
                    "arabicParenR",
                    "arabicPeriod",
                    "arabicPlain",
                    "romanLcParenBoth",
                    "romanLcParenR",
                    "romanLcPeriod",
                    "romanUcParenBoth",
                    "romanUcParenR",
                    "romanUcPeriod",
                ])
                .optional(),
            start: z.int().min(1).max(MAX_LIST_START).optional(),
            indent: z.number().gt(0).max(MAX_SPACING_PT).optional(),
            level: z.int().min(0).max(MAX_LEVEL).optional(),
        }),
    ],
    { error: 'expected a bullet of type "bullet" or "number", or false' },
);

const paragraphStyleFields = {
    align: z.enum(["left", "center", "right", "justify"]).optional(),
    lineSpacing: z.union([z.strictObject({ multiple: z.number().gt(0).max(MAX_LINE_MULTIPLE) }), z.strictObject({ exact: z.number().gt(0).max(MAX_SPACING_PT) })]).optional(),
    spaceBefore: points(MAX_SPACING_PT).optional(),
    spaceAfter: points(MAX_SPACING_PT).optional(),
    bullet: shaped(value => (value === false ? z.literal(false) : bulletSchema)).optional(),
    tabStops: z.array(z.strictObject({ position: z.number().gt(0).max(MAX_PAGE_INCHES), align: z.enum(["left", "center", "right", "decimal"]).optional() })).optional(),
};

const runObjectSchema = z.strictObject({ text: z.string(), ...textStyleFields });
const runSchema = shaped(value => (typeof value === "string" ? z.string() : runObjectSchema));
const paragraphFields = { runs: z.array(runSchema).min(1, { error: 'a paragraph needs at least one run; write [""] for an empty one' }), id: idSchema, ...paragraphStyleFields, ...textStyleFields };
const paragraphsSchema = z.array(z.strictObject(paragraphFields)).min(1);
const contentSchema = shaped(value => (typeof value === "string" ? z.string() : paragraphsSchema));
const valignSchema = z.enum(["top", "middle", "bottom"]).optional();
const insetSchema = z.union([points(MAX_SPACING_PT), z.tuple([points(MAX_SPACING_PT), points(MAX_SPACING_PT), points(MAX_SPACING_PT), points(MAX_SPACING_PT)])]).optional();

const textSchema = z.strictObject({
    kind: z.literal("text"),
    id: idSchema,
    frame: frameSchema,
    content: contentSchema,
    style: z.strictObject({ ...textStyleFields, ...paragraphStyleFields }).optional(),
    valign: valignSchema,
    inset: insetSchema,
    wrap: z.boolean().optional(),
    box: boxStyleSchema.optional(),
    allowOverlap: z.boolean().optional(),
});

const shapeSchema = z.strictObject({
    kind: z.literal("shape"),
    id: idSchema,
    frame: frameSchema,
    geometry: z.strictObject({ preset: z.string().refine(name => PRESETS.has(name), { error: 'expected a preset shape name of PptxGenJS ShapeType, such as "rect" or "roundRect"' }) }),
    style: boxStyleSchema.optional(),
    allowOverlap: z.boolean().optional(),
});

const imageInches = z.number().gt(0).max(MAX_COORD_INCHES);
const imageSourceSchema = z.union(
    [z.strictObject({ data: z.string().regex(RESOLVED_IMAGE, { error: 'expected a data URI such as "data:image/png;base64,iVBORw0KGgo…"' }) }), z.strictObject({ path: z.string().min(1, { error: "expected a file path or an http(s) URL" }) })],
    { error: "expected { data } with a data URI or { path } with a file path or an http(s) URL" },
);
const cropOffset = z.number().min(0).max(MAX_COORD_INCHES);

const imageSchema = z.strictObject({
    kind: z.literal("image"),
    id: idSchema,
    frame: frameSchema.extend({ w: size, h: size }),
    source: imageSourceSchema,
    sizing: z
        .discriminatedUnion("type", [z.strictObject({ type: z.enum(["contain", "cover"]), w: imageInches, h: imageInches }), z.strictObject({ type: z.literal("crop"), w: imageInches, h: imageInches, x: cropOffset, y: cropOffset })], {
            error: 'expected sizing of type "contain", "cover" or "crop"',
        })
        .optional(),
    transparency: z.number().min(0).max(100).optional(),
    altText: z.string().optional(),
    link: linkSchema,
    allowOverlap: z.boolean().optional(),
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

/** A row's cells: the row itself, or its `cells`. */
export function rowCells(row: RowSpec | undefined): readonly CellSpec[] {
    return row === undefined ? [] : "cells" in row ? row.cells : row;
}
const cellObjectSchema = z.strictObject({ content: contentSchema, colspan: span.optional(), rowspan: span.optional(), id: idSchema, ...cellStyleFields });
const cellsSchema = z.array(shaped(value => (typeof value === "string" ? z.string() : cellObjectSchema)));
const tableInches = z.number().gt(0).max(MAX_PAGE_INCHES);

const tableSchema = z
    .strictObject({
        kind: z.literal("table"),
        id: idSchema,
        frame: z.strictObject({ x: coord, y: coord, w: size.optional(), h: size.optional() }),
        rows: z.array(shaped(value => (Array.isArray(value) ? cellsSchema : z.strictObject({ cells: cellsSchema, id: idSchema }, { error: "expected a row: an array of cells, or { cells, id }" })))).min(1),
        columns: z.array(tableInches).min(1).optional(),
        rowHeights: z.array(tableInches).min(1).optional(),
        style: z.strictObject(cellStyleFields).optional(),
        paginate: z.strictObject({ headerRows: z.number().int().min(0).optional(), startY: z.number().min(0).max(MAX_PAGE_INCHES).optional() }).optional(),
        allowOverlap: z.boolean().optional(),
    })
    .superRefine((table: TableSpec, context) => {
        const issue = (path: (string | number)[], message: string) => context.addIssue({ code: "custom", path, message });
        const { rows, frame, columns, rowHeights, paginate } = table;
        let columnCount = 0;

        for (const cell of rowCells(rows[0])) {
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

            for (const [cellIndex, cell] of rowCells(row).entries()) {
                while (taken.has(`${rowIndex},${column}`)) {
                    column++;
                }

                const { colspan = 1, rowspan = 1 } = typeof cell === "string" ? {} : cell;
                const at = "cells" in row ? ["rows", rowIndex, "cells", cellIndex] : ["rows", rowIndex, cellIndex];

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
    });

const boxFrameSchema = z.strictObject({ x: coord, y: coord, w: size, h: size });

const componentSchema = z.strictObject({
    kind: z.literal("component"),
    id: idSchema,
    frame: boxFrameSchema,
    component: z.strictObject({
        type: z.string().refine(type => type.trim().length > 0, { error: "expected a component type name" }),
        version: z.int().min(1),
        // addComponent()'s own check and copy, so the props reach it as they would through PuppeteerGen.
        props: z.unknown().transform((props, context) => {
            try {
                return cloneComponentProps(props);
            } catch (error) {
                context.addIssue({ code: "custom", message: `expected props of JSON values: ${error instanceof Error ? error.message : String(error)}` });

                return z.NEVER;
            }
        }),
    }),
    allowOverlap: z.boolean().optional(),
});

const svgSchema = z.strictObject({ kind: z.literal("svg"), id: idSchema, frame: boxFrameSchema, svg: z.string().min(1, { error: "expected the markup of an <svg> element" }), altText: z.string().optional(), allowOverlap: z.boolean().optional() });

const backgroundSchema = z.union([z.strictObject({ color }), z.strictObject({ image: imageSourceSchema })], { error: "expected a background { color } or { image }" });
const pageNumberSchema = z.strictObject({
    frame: boxFrameSchema,
    style: z.strictObject({ font: textStyleFields.font, size: textStyleFields.size, color: textStyleFields.color, bold: textStyleFields.bold }).optional(),
    align: z.enum(["left", "center", "right"]).optional(),
    valign: valignSchema,
    inset: insetSchema,
    format: z.string().optional(),
});
const fixedObjectSchema = z.discriminatedUnion("kind", [textSchema, shapeSchema, imageSchema, tableSchema, componentSchema, svgSchema], { error: 'expected an object with kind "text", "shape", "image", "table", "component" or "svg"' });

// More columns than this is a typo, not a layout.
const MAX_COLUMNS = 16;
const lineCount = z.int().min(1).max(MAX_SPACING_PT);
const flowControlFields = { keepTogether: z.boolean().optional(), orphans: lineCount.optional(), widows: lineCount.optional() };
const columnsSchema = z.int().min(1).max(MAX_COLUMNS).optional();
const gapSchema = z.number().min(0).max(MAX_COORD_INCHES).optional();
const flowParagraphsSchema = z.array(z.strictObject({ ...paragraphFields, ...flowControlFields, keepWithNext: z.boolean().optional(), breakBefore: z.enum(["column", "page"]).optional() })).min(1);

const flowSchema = z
    .strictObject({
        kind: z.literal("flow"),
        id: z.string().regex(SPEC_ID_PATTERN, { error: 'expected an id: a letter, then letters, digits, "_", ".", ":", "/" or "-"; a flow needs one, which names its boxes' }),
        frame: boxFrameSchema,
        columns: columnsSchema,
        gap: gapSchema,
        content: shaped(value => (typeof value === "string" ? z.string() : flowParagraphsSchema)),
        style: z.strictObject({ ...textStyleFields, ...paragraphStyleFields, ...flowControlFields }).optional(),
        inset: insetSchema,
        box: boxStyleSchema.optional(),
        allowOverlap: z.boolean().optional(),
        continue: z
            .strictObject({
                frame: boxFrameSchema.optional(),
                columns: columnsSchema,
                gap: gapSchema,
                under: z.array(fixedObjectSchema).optional(),
                over: z.array(fixedObjectSchema).optional(),
                background: backgroundSchema.optional(),
                pageNumber: pageNumberSchema.optional(),
            })
            .optional(),
    })
    .superRefine((flow: FlowSpec, context) => {
        // A number counts on from the paragraph before it in the same box, so a list split between boxes would restart.
        // shortcut: numbered paragraphs are refused; carry each box's first number as its `start` when a flow needs lists.
        const refuse = (path: (string | number)[]) => context.addIssue({ code: "custom", path, message: 'a flow\'s paragraphs take bullet characters ({ type: "bullet" }), not numbers, which would restart in each box' });

        if (flow.style?.bullet && flow.style.bullet.type === "number") {
            refuse(["style", "bullet"]);
        }

        for (const [index, paragraph] of (typeof flow.content === "string" ? [] : flow.content).entries()) {
            if (paragraph.bullet && paragraph.bullet.type === "number") {
                refuse(["content", index, "bullet"]);
            }
        }
    });

const pageSide = z.number().min(MIN_PAGE_INCHES).max(MAX_PAGE_INCHES);

const documentSchema: z.ZodType<DocumentSpec> = z
    .strictObject({
        version: z.literal(1, { error: "expected version 1, the only spec version" }),
        pageSize: z.union([z.enum(["16:9", "16:10", "4:3", "A4", "letter"]), z.strictObject({ width: pageSide, height: pageSide })]),
        pages: z.array(
            z.strictObject({
                objects: z.array(
                    z.discriminatedUnion("kind", [textSchema, shapeSchema, imageSchema, tableSchema, componentSchema, svgSchema, flowSchema], { error: 'expected an object with kind "text", "shape", "image", "table", "component", "svg" or "flow"' }),
                ),
                background: backgroundSchema.optional(),
                id: idSchema,
                pageNumber: pageNumberSchema.optional(),
            }),
        ),
    })
    .superRefine((spec: DocumentSpec, context) => {
        // A flow's new pages follow its page, so two flows of one page cannot both go on.
        for (const [pageIndex, page] of spec.pages.entries()) {
            let continuing = false;

            for (const [objectIndex, object] of page.objects.entries()) {
                if (object.kind === "flow" && object.continue && continuing) {
                    context.addIssue({ code: "custom", path: ["pages", pageIndex, "objects", objectIndex, "continue"], message: "another flow of this page already continues onto new pages; one flow per page may" });
                }

                continuing ||= object.kind === "flow" && object.continue !== undefined;
            }
        }

        // Each id once in the whole document: a second use names the first.
        const seen = new Map<string, string>();

        for (const { id, path } of specIdPaths(spec)) {
            const first = seen.get(id);

            if (first === undefined) {
                seen.set(id, pathText(path));
            } else {
                context.addIssue({ code: "custom", path: [...path, "id"], message: `id "${id}" is already used at ${first}` });
            }
        }
    });

/** `pages[1].objects[0].frame.w` from its keys. */
function pathText(keys: readonly PropertyKey[]): string {
    let path = "";

    for (const key of keys) {
        path += typeof key === "number" ? `[${key}]` : `${path ? "." : ""}${String(key)}`;
    }

    return path;
}

/** Every node of the spec that has an id, in document order, with its path. */
function specIdPaths(spec: DocumentSpec): { id: string; path: (string | number)[] }[] {
    const found: { id: string; path: (string | number)[] }[] = [];
    const paragraphs = (content: string | readonly Paragraph[], path: (string | number)[]): void => {
        for (const [index, paragraph] of (typeof content === "string" ? [] : content).entries()) {
            if (paragraph.id !== undefined) {
                found.push({ id: paragraph.id, path: [...path, "content", index] });
            }
        }
    };

    for (const [pageIndex, page] of spec.pages.entries()) {
        if (page.id !== undefined) {
            found.push({ id: page.id, path: ["pages", pageIndex] });
        }

        for (const [objectIndex, object] of page.objects.entries()) {
            const path = ["pages", pageIndex, "objects", objectIndex];

            if (object.id !== undefined) {
                found.push({ id: object.id, path });
            }

            if (object.kind === "text" || object.kind === "flow") {
                paragraphs(object.content, path);
            }

            if (object.kind !== "table") {
                continue;
            }

            for (const [rowIndex, row] of object.rows.entries()) {
                const rowPath = [...path, "rows", rowIndex];

                if ("cells" in row && row.id !== undefined) {
                    found.push({ id: row.id, path: rowPath });
                }

                for (const [cellIndex, cell] of rowCells(row).entries()) {
                    const cellPath = "cells" in row ? [...rowPath, "cells", cellIndex] : [...rowPath, cellIndex];

                    if (typeof cell === "string") {
                        continue;
                    }

                    if (cell.id !== undefined) {
                        found.push({ id: cell.id, path: cellPath });
                    }

                    paragraphs(cell.content, cellPath);
                }
            }
        }
    }

    return found;
}

/** The path of each id in a valid spec, as CoreValidationIssue writes paths. */
export function specIdIndex(spec: DocumentSpec): Map<string, string> {
    const index = new Map<string, string>();

    for (const { id, path } of specIdPaths(spec)) {
        index.set(id, pathText(path));
    }

    return index;
}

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
        issues.push({ path: pathText(issue.path) || "(document)", message: issue.message });
    }

    return { kind: "invalid", issues };
}
