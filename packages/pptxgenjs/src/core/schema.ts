// The core spec's schema (#459): checks a whole document at the API boundary and lists every problem with its path.
import { z } from "zod";
import { PPTX_DEFAULTS } from "#src/defaults";
import { CORE_SVG_SHAPES } from "#src/normalize/shape/index";
import type { Color, Coord, DocumentSpec } from "./spec";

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
const color = z.custom<Color>(value => typeof value === "string" && HEX_COLOR.test(value), { error: 'expected a colour as "#RRGGBB"' });
const points = (max: number) => z.number().min(0).max(max);

const frameSchema = z.strictObject({ x: coord, y: coord, w: extent, h: extent, rotate: z.number().min(-360).max(360).optional(), flipH: z.boolean().optional(), flipV: z.boolean().optional() });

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
    link: z.strictObject({ url: z.string().min(1) }).optional(),
};

const paragraphStyleFields = {
    align: z.enum(["left", "center", "right", "justify"]).optional(),
    lineSpacing: z.union([z.strictObject({ multiple: z.number().gt(0).max(MAX_LINE_MULTIPLE) }), z.strictObject({ exact: z.number().gt(0).max(MAX_SPACING_PT) })]).optional(),
    spaceBefore: points(MAX_SPACING_PT).optional(),
    spaceAfter: points(MAX_SPACING_PT).optional(),
};

const runSchema = z.union([z.string(), z.strictObject({ text: z.string(), ...textStyleFields })]);

const textSchema = z.strictObject({
    kind: z.literal("text"),
    frame: frameSchema,
    content: z.union([z.string(), z.array(z.strictObject({ runs: z.array(runSchema).min(1, { error: 'a paragraph needs at least one run; write [""] for an empty one' }), ...paragraphStyleFields, ...textStyleFields })).min(1)]),
    style: z.strictObject({ ...textStyleFields, ...paragraphStyleFields }).optional(),
    valign: z.enum(["top", "middle", "bottom"]).optional(),
    inset: z.union([points(MAX_SPACING_PT), z.tuple([points(MAX_SPACING_PT), points(MAX_SPACING_PT), points(MAX_SPACING_PT), points(MAX_SPACING_PT)])]).optional(),
    wrap: z.boolean().optional(),
    box: boxStyleSchema.optional(),
});

const shapeSchema = z.strictObject({
    kind: z.literal("shape"),
    frame: frameSchema,
    geometry: z.strictObject({ preset: z.string().refine(name => PRESETS.has(name), { error: 'expected a preset shape name of PptxGenJS ShapeType, such as "rect" or "roundRect"' }) }),
    style: boxStyleSchema.optional(),
});

const pageSide = z.number().min(MIN_PAGE_INCHES).max(MAX_PAGE_INCHES);

const documentSchema: z.ZodType<DocumentSpec> = z.strictObject({
    version: z.literal(1, { error: "expected version 1, the only spec version" }),
    pageSize: z.union([z.enum(["16:9", "16:10", "4:3", "A4", "letter"]), z.strictObject({ width: pageSide, height: pageSide })]),
    pages: z.array(z.strictObject({ objects: z.array(z.discriminatedUnion("kind", [textSchema, shapeSchema], { error: 'expected an object with kind "text" or "shape"' })) })),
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
