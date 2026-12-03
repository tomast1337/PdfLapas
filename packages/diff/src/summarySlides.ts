// The summary slides both blackline views end with (#775, #776): the count of each kind of change, then each change's
// line linked to the view's page that shows it, as the pdflapas/diff-summary component or as plain text boxes.
import type { ComponentProps, CssColor, NormalizedSlide, NormalizedSlideObject, NormalizedTextRun } from "@pdflapas/model";
import { inches, inchesToPixels, pointsToPixels, pt, px } from "@pdflapas/model";
import { BLACKLINE_DEFAULTS } from "./blacklineDefaults";
import { BLACK, ownRun, ownTextBox, WHITE } from "./ownText";
import type { DeckChange } from "./change";
import { changeLine } from "./changeLine";
import { CHANGE_KINDS, SIDE_BY_SIDE_SUMMARY_COMPONENT, summaryRows, type SideBySideSummaryProps } from "./summary";

/** How the summary is drawn: the component a template draws (`modelToHtml` then needs its `components`), or text boxes. */
export type SummaryKind = "component" | "text";

export type SummarySlidesOptions = {
    kind: SummaryKind;
    /** The view the summary ends, and its two versions' names (the props' `layout` and `labels`). */
    view: SideBySideSummaryProps["layout"];
    labels: { before: string; after: string };
    colors: { inserted: CssColor; deleted: CssColor; changed: CssColor };
    /** The view's page size in px. */
    page: { width: number; height: number };
    /** The text summary's title and line sizes, in pt. */
    textPt: { title: number; line: number };
    /** The view's page (from 1) showing each slide of the first deck (`a`) and of the second (`b`); `a` is read only for a slide only the first has. */
    pages: { a: ReadonlyMap<number, number>; b: ReadonlyMap<number, number> };
};

/** The summary slides of `changes` (diffDecks' order), as `options` say; at least one, saying so when there is no change. */
export function summarySlides(changes: readonly DeckChange[], options: SummarySlidesOptions): NormalizedSlide[] {
    const { colors, page } = options;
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
        // The first summary slide holds the count tiles, so fewer rows (SUMMARY_TEMPLATE's sizes).
        const first = summaryRows(page.height, true);
        const rest = summaryRows(page.height, false);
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
                // SideBySideSummaryProps is plain JSON (strings, numbers, null, arrays and records), a ComponentProps.
                component: { ...SIDE_BY_SIDE_SUMMARY_COMPONENT, props: props as unknown as ComponentProps },
            };

            slides.push({ background: WHITE, color: BLACK, hidden: false, objects: [component] });
        }

        return slides;
    }

    const entries: { text: string; bold: boolean; page: number | null }[] = [];

    for (const count of countList) {
        entries.push({ text: `${count.label}: ${count.count}`, bold: false, page: null });
    }

    entries.push({ text: changes.length === 0 ? "The decks are identical." : `${changes.length} change${changes.length === 1 ? "" : "s"}`, bold: true, page: null });
    for (const change of changeList) {
        entries.push({ text: change.text, bold: false, page: change.page });
    }

    const margin = inchesToPixels(inches(BLACKLINE_DEFAULTS.listMarginIn));
    const titleHeight = BLACKLINE_DEFAULTS.lineEm * pointsToPixels(pt(options.textPt.title));
    const perPage = Math.max(1, Math.floor((page.height - 2 * margin - titleHeight) / (BLACKLINE_DEFAULTS.lineEm * pointsToPixels(pt(options.textPt.line)))));
    const pages = Math.ceil(entries.length / perPage);

    for (let index = 0; index < pages; index++) {
        const runs: NormalizedTextRun[] = [ownRun(`${BLACKLINE_DEFAULTS.summaryTitle}${pages > 1 ? ` (${index + 1} of ${pages})` : ""}`, BLACK, options.textPt.title, true)];

        for (const entry of entries.slice(index * perPage, (index + 1) * perPage)) {
            const run = ownRun(entry.text, BLACK, options.textPt.line, entry.bold);

            runs.push(entry.page === null ? run : { ...run, link: { href: `#slide-${entry.page}`, slide: entry.page } });
        }

        slides.push({ background: WHITE, color: BLACK, hidden: false, objects: [ownTextBox("Blackline summary", margin, margin, page.width - 2 * margin, runs)] });
    }

    return slides;
}
