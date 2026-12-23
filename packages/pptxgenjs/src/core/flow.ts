// Flow layout (#1065): each flow of a checked document split into one fixed text box per column per page, its lines
// broken by the renderer's own measurement on the document's target, so a box draws what a text spec of its text draws.
// Pure but for `measure`: the spec is read, never written. Browser-safe.
import { POINTS_PER_INCH } from "@pdflapas/model";
import { PPTX_DEFAULTS } from "#src/defaults";
import type { MeasuredLine } from "#src/PuppeteerGen";
import { CoreValidationError } from "./errors";
import type { Coord, DocumentSpec, FlowParagraph, FlowSpec, ObjectSpec, PageSpec, Paragraph, Run, TextSpec } from "./spec";

/**
 * One text box of a laid-out flow: its `id` (`<flow id>/<page>/<column>`, both from 1), its page and its column, from
 * 0. `page` is the PDF page in a drawn result (toHtml(), toPdf()), after a paginated table's continuation pages, and the
 * index in the laid-out spec's `pages` in layoutSpec()'s.
 *
 * @experimental The core spec may change in a minor release.
 */
export type FlowBox = { id: string; page: number; column: number };

/**
 * How a flow was laid out: its `id`, its `path` in the expanded spec, its `boxes` in reading order and the paragraphs
 * that did not fit (`overflow`, empty when all did), the first of them the rest of a split paragraph.
 *
 * @experimental The core spec may change in a minor release.
 */
export type FlowLayout = { id: string; path: string; boxes: readonly FlowBox[]; overflow: readonly FlowParagraph[] };

/** The lines of a top-aligned text box, in inches from its top left, as measureText() reports them. */
export type FlowMeasure = (box: TextSpec) => Promise<readonly MeasuredLine[]>;

/**
 * A paragraph waiting to be placed; `continued` when it is the rest of one split at a line. A numbered one has the
 * `value` it counts to in the whole flow and the `list` it counts in, an index of the flow's lists.
 */
type Item = { paragraph: FlowParagraph; continued: boolean; head?: boolean; number?: { value: number; list: number } };

/** What layoutFlows() reads besides the spec: the page size, the default inset, and how the target counts an empty numbered paragraph. */
export type FlowDefaults = { page: { width: number; height: number }; inset: readonly [number, number, number, number]; emptyNumbered: "restarts" | "skipped" };

const LINE_FEED = /\r\n?/g;
// Paragraphs measured at once for a column past those whose height is known, doubled until they overflow it.
const WINDOW = 8;
// How far past a column's bottom a line may reach, in inches: float noise, not layout.
const EPSILON = 0.001;

// A bullet with no glyph: the rest of a split paragraph keeps its bullet's indent, so its lines wrap as they did.
export const NO_GLYPH = "\u00A0";

// The indent level of a paragraph without a bullet, which addFlow() sets from `indentLevel`, as PptxGenJS writes `lvl`
// with or without one: numbered lists count by it (normalize/text.ts paragraphLevel). The core spec has no such field.
export const UNBULLETED_LEVEL = Symbol("unbulletedLevel");

// U+2060 WORD JOINER and U+200B ZERO WIDTH SPACE, which normalization adds to a run's text (normalize/text.ts).
const INSERTED: ReadonlySet<string> = new Set(["\u2060", "\u200B"]);
// What a U+2011 NON-BREAKING HYPHEN is drawn as.
const HYPHENS: ReadonlySet<string> = new Set(["-", "\u2010"]);

/** Inches of a frame value: a percentage is of `page` inches. */
function inches(value: Coord, page: number): number {
    return typeof value === "number" ? value : (Number.parseFloat(value) / 100) * page;
}

/** A run as an object, its line feeds as "\n", so offsets into its text match the measured lines. */
function runObject(run: Run): { text: string } & Exclude<Run, string> {
    return typeof run === "string" ? { text: run.replace(LINE_FEED, "\n") } : { ...run, text: run.text.replace(LINE_FEED, "\n") };
}

/** The runs holding characters `from` to `to` of the paragraph's text; at least one, so an empty paragraph stays one. */
function sliceRuns(runs: readonly Run[], from: number, to: number): Run[] {
    const sliced: Run[] = [];
    let at = 0;

    for (const run of runs) {
        const object = runObject(run);
        const text = object.text.slice(Math.max(0, from - at), Math.max(0, to - at));

        at += object.text.length;

        if (text !== "") {
            sliced.push({ ...object, text });
        }
    }

    return sliced.length ? sliced : [""];
}

/**
 * `item` split after its first `count` lines (`lines`, the measured text of each): the head holds them, the tail the
 * rest, starting where the next line starts. A line ending in a line break gives the break to neither, and the spaces the
 * head's last line ends in go to neither.
 */
function split(item: Item, lines: readonly string[], count: number): [Item, Item] {
    const { runs } = item.paragraph;
    let source = "";

    for (const run of runs) {
        source += runObject(run).text;
    }

    let at = 0;
    let end = 0;

    for (let line = 0; line < count; line++) {
        const text = lines[line] ?? "";

        for (let index = 0; index < text.length; index++) {
            const char = text[index] ?? "";

            // The target's rules insert joiners and break opportunities into the measured text, draw U+2011 as a hyphen,
            // an emoji selector as a text one and a lone surrogate as U+FFFD: the line maps through them to the source.
            if (source[at] !== char && INSERTED.has(char)) {
                continue;
            }

            if (source[at] !== char && !(source[at] === "\u2011" && HYPHENS.has(char)) && !(source[at] === "\uFE0F" && char === "\uFE0E") && !(char === "\uFFFD" && /^[\uD800-\uDFFF]$/.test(source[at] ?? ""))) {
                throw new Error(`flow layout: the measured line ${JSON.stringify(text)} is not the paragraph's text at ${at}`);
            }

            at++;
        }

        // The spaces a line ends in hang past it mid-paragraph, but count at a paragraph's end: the head leaves them out.
        end = at - (/ *$/.exec(text)?.[0].length ?? 0);
        at += source[at] === "\n" ? 1 : 0;
    }

    const { breakBefore: _breakBefore, ...tail } = item.paragraph;

    return [
        { ...item, head: true, paragraph: { ...item.paragraph, runs: sliceRuns(runs, 0, end) } },
        { paragraph: { ...tail, runs: sliceRuns(runs, at, source.length) }, continued: true },
    ];
}

/**
 * Lays out every flow of `spec`: each is replaced by its boxes on its page, and, when it continues, followed by the new
 * pages its text needs. Returns the laid-out spec, each flow's layout, and the paragraph id of each box whose first
 * paragraph is the rest of a split one (that part carries no id in the spec, which holds each id once). Throws
 * CoreValidationError for a column with no width or too short for a line.
 */
export async function layoutFlows(spec: DocumentSpec, defaults: FlowDefaults, measure: FlowMeasure): Promise<{ spec: DocumentSpec; flows: FlowLayout[]; continued: Map<string, string> }> {
    const pages: PageSpec[] = [];
    const flows: FlowLayout[] = [];
    const continued = new Map<string, string>();

    for (const [pageIndex, page] of spec.pages.entries()) {
        const objects: ObjectSpec[] = [];
        const after: PageSpec[] = [];
        const pageNumber = pages.length;

        pages.push(page);

        for (const [objectIndex, object] of page.objects.entries()) {
            if (object.kind !== "flow") {
                objects.push(object);
                continue;
            }

            const path = `pages[${pageIndex}].objects[${objectIndex}]`;
            const result = await layoutFlow(object, path, defaults, measure, continued);
            const boxes: FlowBox[] = [];
            const nested: FlowLayout[] = [];

            for (const [flowPage, pieces] of result.pages.entries()) {
                const at = flowPage === 0 ? pageNumber : pageNumber + after.length + 1;

                for (const piece of pieces) {
                    boxes.push({ id: piece.box.id ?? "", page: at, column: piece.column });
                }

                if (flowPage === 0) {
                    for (const piece of pieces) {
                        objects.push(piece.box);
                    }

                    continue;
                }

                const { under = [], over = [], background, pageNumber: number } = object.continue ?? {};
                const prefix = `${object.id}/${flowPage + 1}/`;
                const drawn: ObjectSpec[] = [];
                // A flow among the continuation's objects fills its frame on this page, named after it, and stops there.
                const layer = async (copies: readonly ObjectSpec[], key: "under" | "over"): Promise<void> => {
                    for (const [index, copy] of copies.entries()) {
                        if (copy.kind !== "flow") {
                            drawn.push(copy);
                            continue;
                        }

                        const innerPath = `${path}.continue.${key}[${index}]`;
                        const inner = await layoutFlow(copy, innerPath, defaults, measure, continued);
                        const innerBoxes: FlowBox[] = [];

                        for (const piece of inner.pages[0] ?? []) {
                            drawn.push(piece.box);
                            innerBoxes.push({ id: piece.box.id ?? "", page: at, column: piece.column });
                        }

                        nested.push({ id: copy.id, path: innerPath, boxes: innerBoxes, overflow: inner.overflow });
                    }
                };

                await layer(namedCopy(under, prefix), "under");

                for (const piece of pieces) {
                    drawn.push(piece.box);
                }

                await layer(namedCopy(over, prefix), "over");
                after.push({ objects: drawn, ...(background ? { background } : {}), ...(number ? { pageNumber: number } : {}) });
            }

            flows.push({ id: object.id, path, boxes, overflow: result.overflow }, ...nested);
        }

        pages[pageNumber] = { ...page, objects };
        pages.push(...after);
    }

    return { spec: { ...spec, pages }, flows, continued };
}

/** A copy of `objects` with each id, theirs and their paragraphs', rows' and cells', named `prefix` + id. */
function namedCopy(objects: readonly ObjectSpec[], prefix: string): ObjectSpec[] {
    const copy = [...structuredClone(objects)];
    const visit = (node: unknown): void => {
        if (Array.isArray(node)) {
            for (const item of node) {
                visit(item);
            }

            return;
        }

        if (typeof node !== "object" || node === null) {
            return;
        }

        // `as`: a non-null, non-array object of a spec is a record of its fields.
        const record = node as Record<string, unknown>;

        for (const [key, value] of Object.entries(record)) {
            if (key === "id" && typeof value === "string") {
                record.id = `${prefix}${value}`;
            } else if (!(key === "component" && record.kind === "component")) {
                // Component props are the component's own JSON, whatever keys they have.
                visit(value);
            }
        }
    };

    visit(copy);

    return copy;
}

/** One flow's boxes, page by page (the first is the flow's own), and what did not fit. */
export async function layoutFlow(
    flow: FlowSpec,
    path: string,
    { page, inset: defaultInset, emptyNumbered }: FlowDefaults,
    measure: FlowMeasure,
    continued: Map<string, string>,
): Promise<{ pages: { box: TextSpec; column: number }[][]; overflow: FlowParagraph[] }> {
    const { keepTogether: _keepTogether, orphans = 1, widows = 1, ...style } = flow.style ?? {};
    const keepAll = flow.style?.keepTogether ?? false;
    let queue: Item[] = [];

    for (const line of typeof flow.content === "string" ? flow.content.split(/\r\n?|\n/) : []) {
        queue.push({ paragraph: { runs: [line] }, continued: false });
    }

    for (const paragraph of typeof flow.content === "string" ? [] : flow.content) {
        queue.push({ paragraph, continued: false });
    }

    // Each numbered paragraph's number, counted over the whole flow as one box counts it (normalize/text.ts
    // sequenceIndex): a list goes on at its level while the style and start stay; a paragraph ends the lists at its
    // level and deeper, unless it is numbered and goes on with its own; an empty numbered paragraph is skipped or
    // restarts its list, as the target draws it.
    let open: { level: number; style: string; start: number; next: number; list: number }[] = [];
    let lists = 0;

    for (const item of queue) {
        const bullet = item.paragraph.bullet ?? style.bullet;
        const level = bullet ? (bullet.level ?? 0) : ((item.paragraph as { [UNBULLETED_LEVEL]?: number })[UNBULLETED_LEVEL] ?? 0);
        const shallower = open.filter(list => list.level < level);

        if (!bullet || bullet.type !== "number") {
            open = shallower;
            continue;
        }

        const numberStyle = bullet.style ?? PPTX_DEFAULTS.bullet.numberType;
        const start = bullet.start ?? PPTX_DEFAULTS.bullet.numberStartAt;
        const same = open.find(list => list.level === level && list.style === numberStyle && list.start === start);
        const index = same?.next ?? 0;
        const list = same?.list ?? lists++;
        let empty = true;

        for (const run of item.paragraph.runs) {
            empty &&= (typeof run === "string" ? run : run.text) === "";
        }

        item.number = { value: start + index, list };

        if (emptyNumbered === "skipped") {
            open = [...shallower, { level, style: numberStyle, start, next: index + (empty ? 0 : 1), list }];
        } else {
            open = [...shallower, empty ? { level, style: numberStyle, start, next: 0, list: lists++ } : { level, style: numberStyle, start, next: index + 1, list }];
        }
    }

    const pages: { box: TextSpec; column: number }[][] = [];
    const { inset } = flow;
    const [, , bottomInset] = typeof inset === "number" ? [inset, inset, inset] : (inset ?? defaultInset);
    const bottom = bottomInset / POINTS_PER_INCH;

    /**
     * The text box of `items` in a column. A box counts its numbers from its own first paragraph, so each list starts at
     * the number its first paragraph in the box has in the flow.
     */
    const box = (items: readonly Item[], frame: TextSpec["frame"], id: string): TextSpec => {
        const content: Paragraph[] = [];
        const starts = new Map<number, number>();

        for (const { number } of items) {
            if (number && !starts.has(number.list)) {
                starts.set(number.list, number.value);
            }
        }

        for (const { paragraph, continued: rest, head, number } of items) {
            const { keepWithNext: _keepWithNext, keepTogether: _keep, breakBefore: _break, orphans: _orphans, widows: _widows, id: paragraphId, ...own } = paragraph;
            const bullet = own.bullet ?? style.bullet;
            // The rest of a split paragraph keeps its bullet's indent and level, with a bullet that draws nothing.
            const glyphless = bullet ? { bullet: { type: "bullet", char: NO_GLYPH, ...(bullet.indent === undefined ? {} : { indent: bullet.indent }), ...(bullet.level === undefined ? {} : { level: bullet.level }) } as const } : {};
            let drawn = {};

            if (rest) {
                drawn = glyphless;
            } else if (number && bullet && bullet.type === "number") {
                drawn = { bullet: { ...bullet, start: starts.get(number.list) ?? number.value } };
            }

            const ids = rest || paragraphId === undefined ? {} : { id: paragraphId };

            // The first part's last line is not the paragraph's, so a justified one is drawn justified.
            if (!head || (own.align ?? style.align) !== "justify") {
                content.push({ ...own, ...drawn, ...ids });
                continue;
            }

            let source = "";

            for (const run of own.runs) {
                source += runObject(run).text;
            }

            const lastBreak = source.lastIndexOf("\n");

            if (lastBreak < 0) {
                content.push({ ...own, ...drawn, ...ids, alignLast: "justify" });
                continue;
            }

            // `alignLast` justifies the lines a break ends too, so the part's lines up to its last break stay one
            // paragraph, and its last line another, joined with no space between them and with the rest's bullet.
            content.push({ ...own, ...drawn, ...ids, runs: sliceRuns(own.runs, 0, lastBreak), spaceAfter: 0 });
            content.push({ ...own, ...glyphless, runs: sliceRuns(own.runs, lastBreak + 1, source.length), spaceBefore: 0, alignLast: "justify" });
        }

        return {
            kind: "text",
            id,
            frame,
            content,
            ...(Object.keys(style).length ? { style } : {}),
            ...(inset === undefined ? {} : { inset }),
            ...(flow.box ? { box: flow.box } : {}),
            ...(flow.allowOverlap ? { allowOverlap: true } : {}),
        };
    };

    /**
     * The index of the first of `items` that a box holding them would number other than the flow does, or their count.
     * The box counts as one box does (sequenceIndex) from the starts box() gives its lists, so a list whose start is the
     * number an earlier list of its level and style has in the box would go on with it there.
     */
    const clash = (items: readonly Item[]): number => {
        const starts = new Map<number, number>();
        let drawn: { level: number; style: string; start: number; next: number }[] = [];

        for (const [index, { paragraph, continued: rest, number }] of items.entries()) {
            const bullet = paragraph.bullet ?? style.bullet;
            const level = bullet ? (bullet.level ?? 0) : ((paragraph as { [UNBULLETED_LEVEL]?: number })[UNBULLETED_LEVEL] ?? 0);
            const shallower = drawn.filter(list => list.level < level);

            // The rest of a split paragraph draws a bullet with no glyph, which ends the lists at its level.
            if (rest || !number || !bullet || bullet.type !== "number") {
                drawn = shallower;
                continue;
            }

            const numberStyle = bullet.style ?? PPTX_DEFAULTS.bullet.numberType;
            const start = starts.get(number.list) ?? number.value;
            const at = drawn.find(list => list.level === level && list.style === numberStyle && list.start === start)?.next ?? 0;
            let empty = true;

            if (start + at !== number.value) {
                return index;
            }

            for (const run of paragraph.runs) {
                empty &&= (typeof run === "string" ? run : run.text) === "";
            }

            starts.set(number.list, start);
            drawn = [...shallower, { level, style: numberStyle, start, next: emptyNumbered === "skipped" ? at + (empty ? 0 : 1) : empty ? 0 : at + 1 }];
        }

        return items.length;
    };

    // How far down a column each paragraph measured at a page's width reaches, to its next paragraph's first line: a
    // column measures the paragraphs these say fit, and one more, rather than doubling a window from WINDOW.
    const heights = new Map<FlowParagraph, number>();
    let heightsWidth = 0;

    for (let flowPage = 0; queue.length; flowPage++) {
        // A new page takes the continuation's frame, columns and gap, each the flow's own when unset.
        const next = flowPage === 0 ? {} : (flow.continue ?? {});
        const area = next.frame ?? flow.frame;
        const framePath = next.frame ? `${path}.continue.frame` : `${path}.frame`;
        const columns = next.columns ?? flow.columns ?? 1;
        const gap = next.gap ?? flow.gap ?? 0;
        const x = inches(area.x, page.width);
        const y = inches(area.y, page.height);
        const h = inches(area.h, page.height);
        const width = (inches(area.w, page.width) - gap * (columns - 1)) / columns;
        const pieces: { box: TextSpec; column: number }[] = [];

        if (width <= 0) {
            throw new CoreValidationError([{ path: `${framePath}.w`, message: `leaves no width for ${columns} columns ${gap}in apart` }]);
        }

        for (let column = 0; column < columns && queue.length; column++) {
            if (column > 0 && queue[0]?.paragraph.breakBefore === "page") {
                break;
            }

            const frame = { x: x + column * (width + gap), y, w: width, h };
            const id = `${flow.id}/${flowPage + 1}/${column + 1}`;
            // The paragraphs up to the next that starts a column or page, measured a window at a time until they overflow.
            let cut = 1;

            while (cut < queue.length && queue[cut]?.paragraph.breakBefore === undefined) {
                cut++;
            }

            // A list that would go on with an earlier one in this box starts the next column, so it counts as it should.
            cut = clash(queue.slice(0, cut));

            // Any window that holds the first line past the bottom lays the column out alike, as a box's earlier lines
            // do not depend on its later paragraphs: the known heights only choose a window that likely does.
            if (heightsWidth !== width) {
                heights.clear();
                heightsWidth = width;
            }

            let count = 0;
            let reach = 0;

            while (count < cut && reach <= h) {
                const item = queue[count];
                const height = item && heights.get(item.paragraph);

                if (height === undefined) {
                    break;
                }

                reach += height;
                count++;
            }

            count = Math.min(cut, reach > h ? count : count + WINDOW);
            let lines = await measure(box(queue.slice(0, count), frame, id));
            let overflowing = lines.findIndex(line => line.bottom > h - bottom + EPSILON);

            while (overflowing < 0 && count < cut) {
                count = Math.min(cut, count * 2);
                lines = await measure(box(queue.slice(0, count), frame, id));
                overflowing = lines.findIndex(line => line.bottom > h - bottom + EPSILON);
            }

            let firstTop = 0;

            for (const [lineIndex, line] of lines.entries()) {
                const previous = lines[lineIndex - 1];

                if (previous?.paragraph === line.paragraph) {
                    continue;
                }

                const paragraph = previous && queue[previous.paragraph]?.paragraph;

                if (paragraph) {
                    heights.set(paragraph, line.top - firstTop);
                }

                firstTop = line.top;
            }

            let taken = count;

            if (overflowing >= 0) {
                // The paragraph of the first line that does not fit, and how many of its lines do.
                const index = lines[overflowing]?.paragraph ?? 0;
                const item = queue[index];
                const own: string[] = [];
                const tops: number[] = [];
                let fitting = 0;

                for (const [lineIndex, line] of lines.entries()) {
                    if (line.paragraph === index) {
                        own.push(line.text);
                        tops.push(line.top);
                        fitting += lineIndex < overflowing ? 1 : 0;
                    }
                }

                const keep = item?.paragraph.keepTogether ?? keepAll;
                const least = item?.paragraph.orphans ?? orphans;
                const rest = item?.paragraph.widows ?? widows;
                let lead = fitting > 0 && (keep || fitting < least) ? 0 : fitting;

                if (lead > 0 && own.length - lead < rest) {
                    lead = own.length - rest >= least ? own.length - rest : 0;
                }

                taken = index;

                // A paragraph kept with the next goes to the next column with it.
                while (lead === 0 && taken > 0 && queue[taken - 1]?.paragraph.keepWithNext) {
                    taken--;
                }

                // A column that keeping would leave empty breaks where its lines end instead, as it can do no better.
                if (taken === 0 && lead === 0) {
                    taken = index;
                    lead = fitting;
                }

                if (taken === 0 && lead === 0) {
                    throw new CoreValidationError([{ path: `${framePath}.h`, message: "is too short for one line of the flow's text in a column" }]);
                }

                if (lead > 0 && item) {
                    const [first, second] = split(item, own, lead);
                    const height = heights.get(item.paragraph);

                    if (height !== undefined) {
                        heights.set(second.paragraph, height - (tops[lead] ?? 0) + (tops[0] ?? 0));
                    }

                    queue = [...queue.slice(0, index), first, second, ...queue.slice(index + 1)];
                    taken = index + 1;
                }
            }

            const [leading] = queue;

            if (leading?.continued && leading.paragraph.id !== undefined) {
                continued.set(id, leading.paragraph.id);
            }

            pieces.push({ box: box(queue.slice(0, taken), frame, id), column });
            queue = queue.slice(taken);
        }

        pages.push(pieces);

        if (!flow.continue) {
            break;
        }
    }

    const overflow: FlowParagraph[] = [];

    for (const { paragraph } of queue) {
        overflow.push(paragraph);
    }

    return { pages, overflow };
}
