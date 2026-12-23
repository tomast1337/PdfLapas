// PuppeteerGen addFlow() (#1078): text that flows through columns and onto new slides, in PptxGenJS terms, laid out by
// the core flow layout (core/flow.ts) with the runs and options it was given. The layout reads only what it needs from
// them (paragraphs, bullets, the flow controls); each box draws the caller's own options. Pure but for `measure`.
import type PptxGenJS from "pptxgenjs";
import { PPTX_DEFAULTS } from "./defaults";
import { CoreValidationError } from "./core/errors";
import { layoutFlow, NO_GLYPH, UNBULLETED_LEVEL } from "./core/flow";
import type { Bullet, FlowParagraph, FlowSpec, Run, TextSpec } from "./core/spec";
import { textMarginPixels } from "./normalize/margin";
import { ALIGN_LAST } from "./normalize/specId";
import type { MeasuredLine } from "./PuppeteerGen";
import { convertToInches } from "./units";

/**
 * A paragraph's flow controls, on its first run's options: `keepWithNext` keeps it in the box where the next starts,
 * `keepTogether` keeps its lines in one box, `breakBefore` starts it in a new column or on a new slide, and a split
 * leaves at least `orphans` lines (default 1) in the first box and `widows` (default 1) in the next.
 */
export type FlowControlProps = { keepWithNext?: boolean; keepTogether?: boolean; breakBefore?: "column" | "page"; orphans?: number; widows?: number };

/** A run of addFlow(): addText()'s, its options with the flow controls of its paragraph. */
export type FlowTextProps = { text?: string; options?: PptxGenJS.TextPropsOptions & FlowControlProps };

/**
 * addFlow()'s options: addText()'s, for every box, with the flow's `x`, `y`, `w` and `h` (required), its `columns`
 * (default 1, at most 16) `gap` inches apart (default 0), `keepTogether`, `orphans` and `widows` for every paragraph,
 * and, with `continue`, where the text that does not fit goes on: new slides on `masterName`, each with its text in `x`,
 * `y`, `w`, `h`, `columns` and `gap` (each the flow's own when unset).
 */
export type FlowProps = PptxGenJS.TextPropsOptions &
    Pick<FlowControlProps, "keepTogether" | "orphans" | "widows"> & {
        columns?: number;
        gap?: number;
        continue?: { x?: PptxGenJS.Coord; y?: PptxGenJS.Coord; w?: PptxGenJS.Coord; h?: PptxGenJS.Coord; columns?: number; gap?: number; masterName?: string };
    };

/** A laid-out flow: each slide's boxes, as addText() arguments, in column order (the first slide is the flow's own), and the runs that did not fit. */
export type CompatFlowLayout = { slides: { runs: PptxGenJS.TextProps[]; options: PptxGenJS.TextPropsOptions }[][]; overflow: PptxGenJS.TextProps[] };

/** An option the flow cannot honour: the error addFlow() throws for it. */
type Invalid = { kind: "invalid"; error: TypeError | RangeError };
type Checked = { kind: "valid" } | Invalid;

// The caller's run options on a core run, and a paragraph's first run's, carried through the layout's slices and copies.
const RUN_OPTIONS = Symbol("flowRunOptions");
const PARAGRAPH_OPTIONS = Symbol("flowParagraphOptions");
const CONTROLS = ["keepWithNext", "keepTogether", "breakBefore", "orphans", "widows"] as const;
// The options PptxGenJS reads from a paragraph's first run, which the rest of a split paragraph's first run takes too.
const PARAGRAPH_KEYS = ["align", "bullet", "indentLevel", "lineSpacing", "lineSpacingMultiple", "paraSpaceBefore", "paraSpaceAfter", "tabStops", "rtlMode"] as const;
// More columns than this is a typo, not a layout (core/schema.ts).
const MAX_COLUMNS = 16;

type Carried = { [RUN_OPTIONS]?: PptxGenJS.TextPropsOptions; [PARAGRAPH_OPTIONS]?: PptxGenJS.TextPropsOptions };

/** A count option: an integer from `min` to `max`. Invalid with a TypeError naming it otherwise. */
function checkedCount(name: string, value: unknown, min: number, max: number): Checked {
    if (value !== undefined && (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)) {
        return { kind: "invalid", error: new TypeError(`addFlow(): \`${name}\` must be an integer from ${min} to ${max}, not ${String(value)}`) };
    }

    return { kind: "valid" };
}

/** A keep option: true or false. */
function checkedFlag(name: string, value: unknown): Checked {
    if (value !== undefined && typeof value !== "boolean") {
        return { kind: "invalid", error: new TypeError(`addFlow(): \`${name}\` must be true or false, not ${String(value)}`) };
    }

    return { kind: "valid" };
}

/** A gap option: inches, 0 or more. */
function checkedGap(name: string, value: unknown): Checked {
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
        return { kind: "invalid", error: new TypeError(`addFlow(): \`${name}\` must be a number of inches, 0 or more, not ${String(value)}`) };
    }

    return { kind: "valid" };
}

/**
 * The paragraphs of `text` as PptxGenJS 4.0.1 genXmlTextBody groups them (normalize/text.ts normalizeText): a line feed
 * ends a paragraph and makes its run end one, `breakLine` ends one, and a run starts one when its `align` differs from
 * the run before it (with an `align` on it or the box), else when it has a `bullet`, which then ends none.
 */
function paragraphs(text: string | readonly FlowTextProps[], options: FlowProps): FlowTextProps[][] {
    const pieces: { text: string; options: PptxGenJS.TextPropsOptions & FlowControlProps }[] = [];

    for (const run of typeof text === "string" ? [{ text, options: {} }] : text) {
        const lines = String(run.text ?? "")
            .replace(/\r\n?/g, "\n")
            .split("\n");
        // A copy, so the writes below never reach the caller's options.
        const own = { ...run.options, ...(lines.length > 1 ? { breakLine: true } : {}) };

        for (const line of lines) {
            pieces.push({ text: line, options: own });
        }
    }

    const grouped: FlowTextProps[][] = [];
    let current: FlowTextProps[] = [];

    for (const [index, piece] of pieces.entries()) {
        const aligned = Boolean(piece.options.align || options.align);

        if (current.length > 0 && (aligned ? piece.options.align !== pieces[index - 1]?.options.align : Boolean(piece.options.bullet))) {
            grouped.push(current);
            current = [];
            piece.options.breakLine = aligned ? piece.options.breakLine : false;
        }

        current.push(piece);

        if (piece.options.breakLine && index + 1 < pieces.length) {
            grouped.push(current);
            current = [];
        }
    }

    grouped.push(current);

    return grouped;
}

/** The core paragraphs of `text`, each run's options and the paragraph's first run's carried along. */
function flowParagraphs(text: string | readonly FlowTextProps[], options: FlowProps): { kind: "paragraphs"; paragraphs: FlowParagraph[] } | Invalid {
    const flowed: FlowParagraph[] = [];

    for (const group of paragraphs(text, options)) {
        const runs: Run[] = [];
        const first: PptxGenJS.TextPropsOptions & FlowControlProps = group[0]?.options ?? {};
        // The paragraph's options: its first run's over the box's, where the run leaves them unset.
        const inherited: PptxGenJS.TextPropsOptions = { ...options };
        const controls: FlowControlProps = {};

        for (const [key, value] of Object.entries(first)) {
            if (value != null) {
                Object.assign(inherited, { [key]: value });
            }
        }

        for (const run of group) {
            const { breakLine: _breakLine, keepWithNext: _keepWithNext, keepTogether: _keepTogether, breakBefore: _breakBefore, orphans: _orphans, widows: _widows, ...own } = run.options ?? {};

            // `as`: a core run carries the caller's options under a symbol, which the core layout copies with the run. A
            // soft break before it is the core's line break, "\n", which compatRuns() turns back into one.
            runs.push({ text: `${own.softBreakBefore ? "\n" : ""}${run.text ?? ""}`, [RUN_OPTIONS]: own } as Run);
        }

        for (const name of CONTROLS) {
            if (first[name] !== undefined) {
                Object.assign(controls, { [name]: first[name] });
            }
        }

        // The core takes any `breakBefore` but "page" for a column break.
        const { breakBefore } = controls;
        // The core takes any `breakBefore` but "page" for a column break.
        const checks: Checked[] = [
            checkedCount("orphans", controls.orphans, 1, Number.MAX_SAFE_INTEGER),
            checkedCount("widows", controls.widows, 1, Number.MAX_SAFE_INTEGER),
            checkedFlag("keepWithNext", controls.keepWithNext),
            checkedFlag("keepTogether", controls.keepTogether),
            breakBefore === undefined || breakBefore === "column" || breakBefore === "page" ? { kind: "valid" } : { kind: "invalid", error: new TypeError(`addFlow(): \`breakBefore\` must be "column" or "page", not ${String(breakBefore)}`) },
        ];

        for (const check of checks) {
            if (check.kind === "invalid") {
                return check;
            }
        }

        // The core bullet the layout counts and splits by, as PptxGenJS draws the paragraph's: a number for `type:
        // "number"` counting from `numberStartAt || startAt || 1`, none for another truthy `type`, which PptxGenJS
        // writes none for (#513).
        const { bullet } = inherited;
        const config = typeof bullet === "object" ? bullet : {};
        const level = Math.max(0, Math.floor(inherited.indentLevel ?? 0));
        const indent = config.indent ? { indent: config.indent } : {};
        let mirrored: { bullet?: Bullet } = {};

        if (bullet && config.type?.toString().toLowerCase() === "number") {
            // `as`: PptxGenJS's style names are the core's NumberStyle names.
            const style = (config.style || PPTX_DEFAULTS.bullet.numberType) as Extract<Bullet, { type: "number" }>["style"];

            mirrored = { bullet: { type: "number", style, start: config.numberStartAt || config.startAt || PPTX_DEFAULTS.bullet.numberStartAt, level, ...indent } };
        } else if (bullet && !config.type) {
            mirrored = { bullet: { type: "bullet", level, ...indent } };
        }

        // A paragraph drawn without a bullet keeps its level for the counting, as addText() counts it.
        const unbulleted: { [UNBULLETED_LEVEL]?: number } = !mirrored.bullet && level > 0 ? { [UNBULLETED_LEVEL]: level } : {};

        // A justified paragraph tells the layout so, as the line before its split is justified too (`alignLast`).
        const justified: Pick<FlowParagraph, "align"> = inherited.align === "justify" ? { align: "justify" } : {};

        // `as`: the paragraph's first run's options go along under a symbol, as the runs' do.
        flowed.push({ runs: runs.length ? runs : [""], ...controls, ...mirrored, ...unbulleted, ...justified, [PARAGRAPH_OPTIONS]: group[0]?.options ?? {} } as FlowParagraph);
    }

    return { kind: "paragraphs", paragraphs: flowed };
}

/** A core box's paragraphs as addText() runs: the caller's options, with the bullet the layout gave each paragraph. */
function compatRuns(content: TextSpec["content"]): PptxGenJS.TextProps[] {
    const runs: PptxGenJS.TextProps[] = [];
    const list = typeof content === "string" ? [] : content;

    for (const [index, paragraph] of list.entries()) {
        const carried = (paragraph as Carried)[PARAGRAPH_OPTIONS] ?? {};
        const { bullet } = paragraph;
        let override: PptxGenJS.TextPropsOptions = {};

        // The rest of a split paragraph draws a bullet with no glyph at its bullet's indent; a numbered one counts from
        // the start the layout gave its box's list.
        if (bullet && bullet.type === "bullet" && bullet.char === NO_GLYPH) {
            override = { bullet: { characterCode: "00A0", ...(bullet.indent ? { indent: bullet.indent } : {}) } };
        } else if (bullet && bullet.type === "number" && typeof carried.bullet === "object") {
            override = { bullet: { ...carried.bullet, numberStartAt: bullet.start } };
        } else if (bullet && bullet.type === "number") {
            override = { bullet: { type: "number", style: bullet.style, numberStartAt: bullet.start, ...(bullet.indent ? { indent: bullet.indent } : {}) } };
        }

        // The layout's `alignLast` on each run, as the core draws it, and the spacing it leaves out where it cuts a part
        // at its last line break.
        const drawn: PptxGenJS.TextPropsOptions = {};

        Object.assign(drawn, paragraph.alignLast ? { [ALIGN_LAST]: true } : {}, paragraph.spaceBefore === 0 ? { paraSpaceBefore: 0 } : {}, paragraph.spaceAfter === 0 ? { paraSpaceAfter: 0 } : {});

        for (const [runIndex, run] of paragraph.runs.entries()) {
            const { softBreakBefore: _softBreakBefore, ...own } = typeof run === "string" ? {} : ((run as Carried)[RUN_OPTIONS] ?? {});
            const pieces = (typeof run === "string" ? run : run.text).split("\n");

            for (const [pieceIndex, piece] of pieces.entries()) {
                const opens = runIndex === 0 && pieceIndex === 0;
                const paragraphOptions: PptxGenJS.TextPropsOptions = {};

                if (opens) {
                    for (const key of PARAGRAPH_KEYS) {
                        if (carried[key] !== undefined) {
                            Object.assign(paragraphOptions, { [key]: carried[key] });
                        }
                    }
                }

                // A run's text before its soft break is empty, unless the paragraph starts there.
                if (piece === "" && pieceIndex === 0 && pieces.length > 1 && !opens) {
                    continue;
                }

                runs.push({
                    text: piece,
                    options: {
                        ...own,
                        ...paragraphOptions,
                        ...(opens ? override : {}),
                        ...drawn,
                        ...(pieceIndex > 0 ? { softBreakBefore: true } : {}),
                        breakLine: index < list.length - 1 && runIndex === paragraph.runs.length - 1 && pieceIndex === pieces.length - 1,
                    },
                });
            }
        }
    }

    return runs;
}

/**
 * `text` laid out as a flow of `options` on a page `page` inches in size, by `measure` (PuppeteerGen measureText()'s
 * lines of addText() arguments). Invalid with a TypeError for an option the flow cannot honour, and with a RangeError
 * for a column with no width or too short for one line.
 */
export async function layoutCompatFlow(
    text: string | readonly FlowTextProps[],
    options: FlowProps,
    page: { width: number; height: number },
    emptyNumbered: "restarts" | "skipped",
    measure: (runs: PptxGenJS.TextProps[], options: PptxGenJS.TextPropsOptions) => Promise<{ lines: readonly MeasuredLine[] }>,
): Promise<({ kind: "laid" } & CompatFlowLayout) | Invalid> {
    const { columns, gap, keepTogether, orphans, widows, continue: next, ...boxOptions } = options;

    for (const name of ["x", "y", "w", "h"] as const) {
        if (options[name] === undefined) {
            return { kind: "invalid", error: new TypeError(`addFlow(): \`${name}\` is required; a flow fills the frame its x, y, w and h give`) };
        }
    }

    // Each refused option would be dropped or would move lines the layout measured where they are.
    if ((options.fit && options.fit !== "none") || options.autoFit || options.shrinkText) {
        return { kind: "invalid", error: new TypeError("addFlow(): a flow's boxes are never shrunk or resized to their text; leave `fit`, `autoFit` and `shrinkText` out") };
    }

    if ((options.vert && options.vert !== "horz") || options.rotate) {
        return { kind: "invalid", error: new TypeError("addFlow(): a flow's lines run left to right across unrotated boxes; leave `vert` and `rotate` out") };
    }

    if (options.valign && options.valign !== "top") {
        return { kind: "invalid", error: new TypeError("addFlow(): a flow's boxes are top-aligned, as it fills them from the top; leave `valign` out") };
    }

    const checks: Checked[] = [
        checkedCount("columns", columns, 1, MAX_COLUMNS),
        checkedCount("continue.columns", next?.columns, 1, MAX_COLUMNS),
        checkedCount("orphans", orphans, 1, Number.MAX_SAFE_INTEGER),
        checkedCount("widows", widows, 1, Number.MAX_SAFE_INTEGER),
        checkedFlag("keepTogether", keepTogether),
        checkedGap("gap", gap),
        checkedGap("continue.gap", next?.gap),
    ];

    for (const check of checks) {
        if (check.kind === "invalid") {
            return check;
        }
    }

    const content = flowParagraphs(text, boxOptions);

    if (content.kind === "invalid") {
        return content;
    }

    const frame = { x: convertToInches(options.x, page.width), y: convertToInches(options.y, page.height), w: convertToInches(options.w, page.width), h: convertToInches(options.h, page.height) };
    const nextFrame = next
        ? {
              x: next.x === undefined ? frame.x : convertToInches(next.x, page.width),
              y: next.y === undefined ? frame.y : convertToInches(next.y, page.height),
              w: next.w === undefined ? frame.w : convertToInches(next.w, page.width),
              h: next.h === undefined ? frame.h : convertToInches(next.h, page.height),
          }
        : undefined;
    // The box's insets in points, [top, right, bottom, left], as PptxGenJS reads `margin` and `inset`.
    const [top = 0, right = 0, bottom = 0, left = 0] = textMarginPixels(options.margin, options.inset).map(side => (side * 72) / 96);
    const flow: FlowSpec = {
        kind: "flow",
        id: "flow",
        frame,
        content: content.paragraphs,
        ...(columns === undefined ? {} : { columns }),
        ...(gap === undefined ? {} : { gap }),
        style: { ...(keepTogether === undefined ? {} : { keepTogether }), ...(orphans === undefined ? {} : { orphans }), ...(widows === undefined ? {} : { widows }) },
        ...(next ? { continue: { ...(nextFrame ? { frame: nextFrame } : {}), ...(next.columns === undefined ? {} : { columns: next.columns }), ...(next.gap === undefined ? {} : { gap: next.gap }) } } : {}),
    };
    /** A core box as addText() arguments: the caller's options in the box's frame, top-aligned. */
    const compatBox = (box: TextSpec): { runs: PptxGenJS.TextProps[]; options: PptxGenJS.TextPropsOptions } => ({ runs: compatRuns(box.content), options: { ...boxOptions, ...box.frame, valign: "top" } });
    let laid;

    try {
        laid = await layoutFlow(
            flow,
            "addFlow()",
            { page, inset: [top, right, bottom, left], emptyNumbered },
            async box => {
                const { runs, options: drawn } = compatBox(box);

                return (await measure(runs, drawn)).lines;
            },
            new Map(),
        );
    } catch (error) {
        // The core names the frame by its spec path; here it is the option.
        if (error instanceof CoreValidationError) {
            const [issue] = error.issues;
            const name = issue?.path.replace("addFlow().continue.frame.", "continue.").replace("addFlow().frame.", "") ?? "";

            return { kind: "invalid", error: new RangeError(`addFlow(): \`${name}\` ${issue?.message ?? error.message}`) };
        }

        // Not an option's fault: a renderer that failed, or a bug.
        throw error;
    }

    const slides: CompatFlowLayout["slides"] = [];

    for (const pieces of laid.pages) {
        const boxes = [];

        for (const piece of pieces) {
            boxes.push(compatBox(piece.box));
        }

        slides.push(boxes);
    }

    return { kind: "laid", slides, overflow: compatRuns(laid.overflow) };
}
