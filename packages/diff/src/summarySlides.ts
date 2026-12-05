// The summary slides both blackline views end with (#775, #776): the count of each kind of change, then each change's
// line linked to the view's page that shows it, as the pdflapas/diff-summary component or as plain text boxes.
import { movedOnly } from "./textMoves";
import type { CssColor, NormalizedSlide, NormalizedSlideObject, NormalizedTextRun } from "@pdflapas/model";
import { inches, inchesToPixels, pointsToPixels, pt, px } from "@pdflapas/model";
import { BLACKLINE_DEFAULTS } from "./blacklineDefaults";
import { BLACK, ownRun, ownTextBox, WHITE } from "./ownText";
import type { DeckChange } from "./change";
import { changeLine } from "./changeLine";
import { CHANGE_KINDS, SIDE_BY_SIDE_SUMMARY_COMPONENT, summaryRows, type SideBySideSummaryProps, type SummaryTemplate } from "./summary";

/** How the summary is drawn: the component a template draws (`modelToHtml` then needs its `components`), or text boxes. */
export type SummaryKind = "component" | "text";

/** BLACKLINE_DEFAULTS.versionLabels with `overrides` over them, each checked to be a string, or what is wrong with one. */
export function versionLabels(overrides: { before?: string; after?: string }): { kind: "labels"; labels: { before: string; after: string } } | { kind: "invalid"; message: string } {
    const labels = { ...BLACKLINE_DEFAULTS.versionLabels, ...overrides };

    for (const [name, value] of Object.entries(labels)) {
        if (typeof value !== "string") {
            return { kind: "invalid", message: `labels.${name} must be a string such as "${BLACKLINE_DEFAULTS.versionLabels.before}", got ${JSON.stringify(value)}` };
        }
    }

    return { kind: "labels", labels };
}

export type SummarySlidesOptions = {
    kind: SummaryKind;
    /** The template the component will be drawn with: its `rows` pages the changes. */
    template: SummaryTemplate;
    /** The view the summary ends, and its two versions' names (the props' `layout` and `labels`). */
    view: SideBySideSummaryProps["layout"];
    labels: { before: string; after: string };
    colors: { inserted: CssColor; deleted: CssColor; changed: CssColor; moved: CssColor };
    /** The view's page size in px. */
    page: { width: number; height: number };
    /** The text summary's title and line sizes, in pt. */
    textPt: { title: number; line: number };
    /** The view's page (from 1) showing each slide of the first deck (`a`) and of the second (`b`); `a` is read only for a slide only the first has. */
    pages: { a: ReadonlyMap<number, number>; b: ReadonlyMap<number, number> };
};

/**
 * The summary slides of `all` (diffDecks' order, with the changes of moved text alone it leaves out), as `options` say; at least one, saying so when there is no
 * change. Invalid when the template's `rows` gives no positive integer.
 */
export function summarySlides(all: readonly DeckChange[], options: SummarySlidesOptions): { kind: "slides"; slides: NormalizedSlide[] } | { kind: "invalid"; message: string } {
    const { colors, page } = options;
    // The changes diffDecks lists: one of moved text alone is its textMoved's.
    const changes: DeckChange[] = [];

    for (const change of all) {
        if (!movedOnly(change)) {
            changes.push(change);
        }
    }

    const counts = new Map<DeckChange["kind"], number>();

    for (const change of changes) {
        counts.set(change.kind, (counts.get(change.kind) ?? 0) + 1);
    }

    const countList: SideBySideSummaryProps["counts"] = [];

    for (const [kind, named] of Object.entries(CHANGE_KINDS)) {
        // Object.entries types its keys as string; CHANGE_KINDS's keys are the change kinds.
        const count = counts.get(kind as DeckChange["kind"]);

        if (count !== undefined) {
            countList.push({ kind: kind as DeckChange["kind"], label: named.label, count, color: colors[named.tone] });
        }
    }

    const changeList: SideBySideSummaryProps["changes"] = [];

    for (const change of changes) {
        const before = change.kind === "slideRemoved" ? change.slide : change.kind === "slideAdded" || change.slide === undefined ? undefined : change.slide.a;
        const after = change.kind === "slideAdded" ? change.slide : change.kind === "slideRemoved" || change.slide === undefined ? undefined : change.slide.b;
        const target = before !== undefined && after === undefined ? options.pages.a.get(before) : after === undefined ? undefined : options.pages.b.get(after);
        const kind = CHANGE_KINDS[change.kind];

        changeList.push({
            kind: change.kind,
            label: kind.chip,
            color: colors[kind.tone],
            before: before === undefined ? null : before + 1,
            after: after === undefined ? null : after + 1,
            text: changeLine(change),
            page: target ?? null,
            href: target === undefined ? null : `#slide-${target}`,
        });
    }

    const slides: NormalizedSlide[] = [];

    if (options.kind === "component") {
        // The first summary slide holds the count tiles, so fewer rows; the template says how many fit (#792).
        const template = options.template;
        const first = template.rows === undefined ? summaryRows(page.height, true) : template.rows({ ...page, first: true });
        const rest = template.rows === undefined ? summaryRows(page.height, false) : template.rows({ ...page, first: false });

        if (!Number.isInteger(first) || !Number.isInteger(rest) || first < 1 || rest < 1) {
            return { kind: "invalid", message: `the summary template's rows must be a positive integer, got ${first} for the first summary slide and ${rest} for the others` };
        }

        const pages = changeList.length <= first ? 1 : 1 + Math.ceil((changeList.length - first) / rest);

        for (let index = 0; index < pages; index++) {
            const start = index === 0 ? 0 : first + (index - 1) * rest;
            const props: SideBySideSummaryProps = {
                title: BLACKLINE_DEFAULTS.summaryTitle,
                page: { index: index + 1, count: pages },
                layout: options.view,
                labels: options.labels,
                counts: index === 0 ? countList : [],
                total: changes.length,
                changes: changeList.slice(start, start + (index === 0 ? first : rest)),
            };
            const component: NormalizedSlideObject = {
                kind: "component",
                style: {
                    geometry: { x: px(0), y: px(0), width: px(page.width), height: px(page.height) },
                    transform: { rotation: 0, flipH: false, flipV: false, opacity: 1 },
                    objectName: "Blackline summary",
                },
                component: { ...SIDE_BY_SIDE_SUMMARY_COMPONENT, props },
            };

            slides.push({ background: WHITE, color: BLACK, hidden: false, objects: [component] });
        }

        return { kind: "slides", slides };
    }

    const entries: { text: string; bold: boolean; page: number | null }[] = [];

    for (const count of countList) {
        entries.push({ text: `${count.label}: ${count.count}`, bold: false, page: null });
    }

    entries.push({ text: changes.length === 0 ? "The decks are identical." : `${changes.length} change${changes.length === 1 ? "" : "s"}`, bold: true, page: null });

    const margin = inchesToPixels(inches(BLACKLINE_DEFAULTS.listMarginIn));
    const linePx = pointsToPixels(pt(options.textPt.line));
    // The text box does not wrap and the pages are counted in lines, so a long change line is broken here, at spaces
    // (a longer word at the width), into lines of at most this many characters, each linked to the change's page (#792).
    const lineChars = Math.max(1, Math.floor((page.width - 2 * margin - 2 * pointsToPixels(pt(BLACKLINE_DEFAULTS.textInsetPt))) / (BLACKLINE_DEFAULTS.wrapCharEm * linePx)));

    for (const change of changeList) {
        let line = "";

        for (const word of change.text.split(" ")) {
            if (line !== "" && line.length + 1 + word.length > lineChars) {
                entries.push({ text: line, bold: false, page: change.page });
                line = "";
            }

            line = line === "" ? word : `${line} ${word}`;
            while (line.length > lineChars) {
                entries.push({ text: line.slice(0, lineChars), bold: false, page: change.page });
                line = line.slice(lineChars);
            }
        }

        entries.push({ text: line, bold: false, page: change.page });
    }

    const titleHeight = BLACKLINE_DEFAULTS.lineEm * pointsToPixels(pt(options.textPt.title));
    const perPage = Math.max(1, Math.floor((page.height - 2 * margin - titleHeight) / (BLACKLINE_DEFAULTS.lineEm * linePx)));
    const pages = Math.ceil(entries.length / perPage);

    for (let index = 0; index < pages; index++) {
        const runs: NormalizedTextRun[] = [ownRun(`${BLACKLINE_DEFAULTS.summaryTitle}${pages > 1 ? ` (${index + 1} of ${pages})` : ""}`, BLACK, options.textPt.title, true)];

        for (const entry of entries.slice(index * perPage, (index + 1) * perPage)) {
            const run = ownRun(entry.text, BLACK, options.textPt.line, entry.bold);

            runs.push(entry.page === null ? run : { ...run, link: { href: `#slide-${entry.page}`, slide: entry.page } });
        }

        slides.push({ background: WHITE, color: BLACK, hidden: false, objects: [ownTextBox("Blackline summary", margin, margin, page.width - 2 * margin, runs)] });
    }

    return { kind: "slides", slides };
}
