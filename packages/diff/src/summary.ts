// The side-by-side blackline's summary slides as a component (#775): plain props in the model, and the default
// template that draws them as styled HTML. A caller swaps the template by passing its own definition.
import type { ComponentProps } from "@pdflapas/model";
import type { DeckChange } from "./change";

/** The summary component's type and version, as `component` objects of the model name it. */
export const SIDE_BY_SIDE_SUMMARY_COMPONENT = Object.freeze({ type: "pdflapas/diff-summary", version: 1 });

/** Which BLACKLINE_DEFAULTS colour a kind of change is shown in. */
export type ChangeTone = "inserted" | "deleted" | "changed" | "moved";

/** How the summary names each kind of change: its count's label, its chip in the change table and its colour. */
export const CHANGE_KINDS: Readonly<Record<DeckChange["kind"], { readonly label: string; readonly chip: string; readonly tone: ChangeTone }>> = Object.freeze({
    slideAdded: { label: "Slides added", chip: "Slide added", tone: "inserted" },
    slideRemoved: { label: "Slides removed", chip: "Slide removed", tone: "deleted" },
    slideMoved: { label: "Slides moved", chip: "Slide moved", tone: "changed" },
    objectAdded: { label: "Objects added", chip: "Added", tone: "inserted" },
    objectRemoved: { label: "Objects removed", chip: "Removed", tone: "deleted" },
    objectMoved: { label: "Objects moved", chip: "Moved", tone: "changed" },
    objectMovedToSlide: { label: "Objects moved to another slide", chip: "Moved to slide", tone: "changed" },
    objectResized: { label: "Objects resized", chip: "Resized", tone: "changed" },
    objectReordered: { label: "Objects reordered", chip: "Reordered", tone: "changed" },
    textChanged: { label: "Text changes", chip: "Text", tone: "changed" },
    textMoved: { label: "Text moved", chip: "Text moved", tone: "moved" },
    styleChanged: { label: "Style changes", chip: "Style", tone: "changed" },
    attributeChanged: { label: "Attribute changes", chip: "Attribute", tone: "changed" },
    imageChanged: { label: "Image changes", chip: "Image", tone: "changed" },
    tableCellChanged: { label: "Table cell changes", chip: "Table cell", tone: "changed" },
    rowAdded: { label: "Table rows added", chip: "Row added", tone: "inserted" },
    rowRemoved: { label: "Table rows removed", chip: "Row removed", tone: "deleted" },
    rowMoved: { label: "Table rows moved", chip: "Row moved", tone: "moved" },
    columnAdded: { label: "Table columns added", chip: "Column added", tone: "inserted" },
    columnRemoved: { label: "Table columns removed", chip: "Column removed", tone: "deleted" },
    columnMoved: { label: "Table columns moved", chip: "Column moved", tone: "moved" },
});

/**
 * What one summary slide's component holds: plain JSON, so the model stays data and any template can draw it. Slide
 * numbers are 1-based; `null` marks what a change has not (a removed slide's `after`, a deck change's page).
 */
export type SideBySideSummaryProps = {
    title: string;
    /** This summary slide's number among the summary slides, and how many there are. */
    page: { index: number; count: number };
    /** The view the summary ends: the side-by-side layout, or blacklineModel's style. */
    layout: "sideBySide" | "stacked" | "marked" | "inline";
    labels: { before: string; after: string };
    /** Every kind of change the decks have, in CHANGE_KINDS order; on the first summary slide only, else empty. */
    counts: { kind: DeckChange["kind"]; label: string; count: number; color: string }[];
    /** How many changes there are in all. */
    total: number;
    /** This slide's share of the changes, in diffDecks' order. */
    changes: {
        kind: DeckChange["kind"];
        /** CHANGE_KINDS' chip and the kind's colour, `#RRGGBB`. */
        label: string;
        color: string;
        /** The slide in each version, or null when that version has none (or the change is the deck's). */
        before: number | null;
        after: number | null;
        /** The change as `changeLine` writes it. */
        text: string;
        /** The view's page holding its pair, and the link to it (`#slide-N`); null for a deck change. */
        page: number | null;
        href: string | null;
    }[];
};

/** The default template's sizes in CSS px, named once: pagination in blacklineSideBySide reads them too. */
export const SUMMARY_TEMPLATE = Object.freeze({
    marginPx: 40,
    headerPx: 64,
    titlePx: 28,
    tilesPx: 92,
    tableHeadPx: 34,
    rowPx: 28,
    textPx: 14,
    smallPx: 12,
    slideColumnPx: 120,
    kindColumnPx: 140,
    ink: "#1F1F1F",
    muted: "#6B6B6B",
    rule: "#E0E0E0",
    tile: "#F5F5F5",
});

/** How many change rows fit on a summary slide `height` px tall: the first holds the count tiles too. */
export function summaryRows(height: number, first: boolean): number {
    const t = SUMMARY_TEMPLATE;

    return Math.max(1, Math.floor((height - 2 * t.marginPx - t.headerPx - (first ? t.tilesPx : 0) - t.tableHeadPx) / t.rowPx));
}

const HTML_ESCAPES = /[&<>"']/g;
const ENTITIES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/u;
const SLIDE_HREF = /^#slide-\d+$/u;

// The same rule as the HTML profile's escaping in @pdflapas/pptxgenjs, which this package cannot import (AGENTS.md).
function escapeHtml(text: string): string {
    return text.replace(HTML_ESCAPES, character => ENTITIES[character] ?? character);
}

const LAYOUTS: ReadonlySet<unknown> = new Set<SideBySideSummaryProps["layout"]>(["sideBySide", "stacked", "marked", "inline"]);

/**
 * `props` read as SideBySideSummaryProps, or what is wrong with them: they come from a model, which may be stored, so
 * every field a template reads is checked before it gets them (#790).
 */
function readSummaryProps(props: ComponentProps): { kind: "props"; props: SideBySideSummaryProps } | { kind: "invalid"; problem: string } {
    const value = props as Partial<Record<keyof SideBySideSummaryProps, unknown>>;
    const isRecord = (item: unknown): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item);
    const isKind = (item: unknown): boolean => typeof item === "string" && Object.hasOwn(CHANGE_KINDS, item);
    const labels = value.labels;
    const page = value.page;

    if (typeof value.title !== "string" || !isRecord(labels) || typeof labels.before !== "string" || typeof labels.after !== "string") {
        return { kind: "invalid", problem: "title, labels.before and labels.after must be strings" };
    }

    if (!LAYOUTS.has(value.layout)) {
        return { kind: "invalid", problem: 'layout must be "sideBySide", "stacked", "marked" or "inline"' };
    }

    if (!isRecord(page) || !Number.isInteger(page.index) || !Number.isInteger(page.count) || !Number.isInteger(value.total)) {
        return { kind: "invalid", problem: "page.index, page.count and total must be integers" };
    }

    if (!Array.isArray(value.counts) || !Array.isArray(value.changes)) {
        return { kind: "invalid", problem: "counts and changes must be arrays" };
    }

    for (const count of value.counts) {
        if (!isRecord(count) || !isKind(count.kind) || typeof count.label !== "string" || !Number.isInteger(count.count) || typeof count.color !== "string" || !HEX_COLOR.test(count.color)) {
            return { kind: "invalid", problem: "each count needs a change kind, a label, an integer count and a #RRGGBB color" };
        }
    }

    for (const change of value.changes) {
        const slide = (item: unknown) => item === null || Number.isInteger(item);

        if (
            !isRecord(change) ||
            !isKind(change.kind) ||
            typeof change.label !== "string" ||
            typeof change.text !== "string" ||
            typeof change.color !== "string" ||
            !HEX_COLOR.test(change.color) ||
            !slide(change.before) ||
            !slide(change.after) ||
            !slide(change.page) ||
            !(change.href === null || (typeof change.href === "string" && SLIDE_HREF.test(change.href)))
        ) {
            return { kind: "invalid", problem: "each change needs a change kind, a label, a text, a #RRGGBB color, before, after and page numbers or null, and an href #slide-N or null" };
        }
    }

    // Checked field by field above.
    return { kind: "props", props: props as unknown as SideBySideSummaryProps };
}

/** What a summary template gets besides its props: the component's size in px and the prefix its element ids take. */
export type SummaryTemplateContext = { readonly idPrefix: string; readonly width: number; readonly height: number };

/** A summary slide's size in px, and whether it is the first, which holds the count tiles too. */
export type SummaryPage = { readonly width: number; readonly height: number; readonly first: boolean };

/**
 * A summary template: `render` draws one summary slide's props as HTML text, and `rows`, if given, says how many
 * changes fit on a summary slide (a positive integer; default the default template's). `sideBySideComponents(template)`
 * checks the props a model holds before `render` gets them. Trusted code: it must escape every string of its props,
 * as change lines hold the decks' own text.
 */
export type SummaryTemplate = {
    readonly render: (props: SideBySideSummaryProps, context: SummaryTemplateContext) => string;
    readonly rows?: (page: SummaryPage) => number;
};

/** What `sideBySideComponents` returns for the summary component: a component definition `modelToHtml` calls with the model's props. */
export type SummaryComponent = { readonly render: (props: ComponentProps, context: SummaryTemplateContext) => string };

/**
 * The default summary template, a component definition `modelToHtml`'s `components` lookup returns for
 * SIDE_BY_SIDE_SUMMARY_COMPONENT: a header with the title and the two labels, a tile per kind of change in its colour,
 * and a table of the changes (before and after slide, the kind as a chip, the change), each row linked to its pair's page.
 * Arial, inline styles only, every string escaped; the same props give the same markup.
 */
export const sideBySideSummaryTemplate: SummaryTemplate = Object.freeze({
    render(summary: SideBySideSummaryProps, context: SummaryTemplateContext): string {
        const t = SUMMARY_TEMPLATE;
        const pageNote = summary.page.count > 1 ? ` · ${summary.page.index} of ${summary.page.count}` : "";
        let tiles = "";

        if (summary.page.index === 1) {
            tiles += `<div style="display:flex;gap:12px;height:${t.tilesPx}px;padding:14px 0;box-sizing:border-box">`;
            tiles += `<div style="min-width:110px;padding:8px 14px;box-sizing:border-box;border-left:6px solid ${t.ink};background:${t.tile}"><div style="font-size:26px;font-weight:bold">${summary.total}</div><div style="font-size:${t.smallPx}px;color:${t.muted}">${summary.total === 1 ? "change" : "changes"}</div></div>`;
            for (const count of summary.counts) {
                tiles += `<div style="min-width:110px;padding:8px 14px;box-sizing:border-box;border-left:6px solid ${count.color};background:${t.tile}"><div style="font-size:26px;font-weight:bold;color:${count.color}">${count.count}</div><div style="font-size:${t.smallPx}px;color:${t.muted}">${escapeHtml(count.label)}</div></div>`;
            }

            tiles += "</div>";
        }

        let rows = "";

        for (const change of summary.changes) {
            const slides = `${change.before ?? "—"} → ${change.after ?? "—"}`;
            const cell = (content: string) => (change.href === null ? content : `<a href="${change.href}" style="color:inherit;text-decoration:none">${content}</a>`);

            rows += `<tr style="height:${t.rowPx}px;border-bottom:1px solid ${t.rule}">`;
            rows += `<td style="padding:0 8px;white-space:nowrap">${cell(escapeHtml(slides))}</td>`;
            rows += `<td style="padding:0 8px;white-space:nowrap"><span style="display:inline-block;padding:2px 8px;border-radius:4px;background:${change.color};color:#FFFFFF;font-size:${t.smallPx}px;font-weight:bold">${escapeHtml(change.label)}</span></td>`;
            rows += `<td style="padding:0 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${cell(escapeHtml(change.text))}</td>`;
            rows += "</tr>";
        }

        if (summary.total === 0) {
            rows += `<tr style="height:${t.rowPx}px"><td colspan="3" style="padding:0 8px;color:${t.muted}">The decks are identical.</td></tr>`;
        }

        const head = `<th style="padding:0 8px;text-align:left;font-size:${t.smallPx}px;color:${t.muted};text-transform:uppercase;letter-spacing:0.05em">`;

        let html = `<div id="${escapeHtml(context.idPrefix)}-summary" style="box-sizing:border-box;width:100%;height:100%;padding:${t.marginPx}px;background:#FFFFFF;color:${t.ink};font-family:Arial,sans-serif;font-size:${t.textPx}px">`;

        html += `<div style="display:flex;align-items:flex-end;justify-content:space-between;height:${t.headerPx}px;padding-bottom:10px;box-sizing:border-box;border-bottom:2px solid ${t.ink}">`;
        html += `<div style="font-size:${t.titlePx}px;font-weight:bold">${escapeHtml(summary.title)}</div>`;
        html += `<div style="font-size:${t.textPx}px;color:${t.muted}">${escapeHtml(summary.labels.before)} → ${escapeHtml(summary.labels.after)}${pageNote}</div></div>`;
        html += tiles;
        html += `<table style="width:100%;border-collapse:collapse;table-layout:fixed"><colgroup><col style="width:${t.slideColumnPx}px"><col style="width:${t.kindColumnPx}px"><col></colgroup>`;
        html += `<thead><tr style="height:${t.tableHeadPx}px;border-bottom:1px solid ${t.ink}">${head}Slide</th>${head}Change</th>${head}Description</th></tr></thead>`;
        html += `<tbody>${rows}</tbody></table></div>`;

        return html;
    },
    rows: (page: SummaryPage): number => summaryRows(page.height, page.first),
});

/** What is wrong with `template` as a SummaryTemplate, if anything: it may come from untyped code. */
export function checkSummaryTemplate(template: SummaryTemplate): { kind: "valid" } | { kind: "invalid"; message: string } {
    if (typeof template?.render !== "function") {
        return { kind: "invalid", message: "the template must have a render(props, context) function that returns HTML text" };
    }

    if (template.rows !== undefined && typeof template.rows !== "function") {
        return { kind: "invalid", message: "the template's rows must be a function of the summary page that returns how many changes fit" };
    }

    return { kind: "valid" };
}

/**
 * A `components` lookup for `modelToHtml` that knows the summary component, drawn by `template` (default
 * sideBySideSummaryTemplate): pass `sideBySideComponents()` or `sideBySideComponents(myTemplate)`. The model's props
 * are checked to be SideBySideSummaryProps before the template gets them; invalid ones throw a TypeError naming the field.
 */
export function sideBySideComponents(template: SummaryTemplate = sideBySideSummaryTemplate): { get: (type: string, version: number) => SummaryComponent } {
    const checked = checkSummaryTemplate(template);

    if (checked.kind === "invalid") {
        throw new TypeError(`sideBySideComponents: ${checked.message}`);
    }

    const component: SummaryComponent = {
        render(props, context) {
            const read = readSummaryProps(props);

            if (read.kind === "invalid") {
                throw new TypeError(`${SIDE_BY_SIDE_SUMMARY_COMPONENT.type}@${SIDE_BY_SIDE_SUMMARY_COMPONENT.version}: ${read.problem}`);
            }

            return template.render(read.props, context);
        },
    };

    return {
        get(type, version) {
            if (type !== SIDE_BY_SIDE_SUMMARY_COMPONENT.type || version !== SIDE_BY_SIDE_SUMMARY_COMPONENT.version) {
                throw new Error(`Unknown component: ${type}@${version} (sideBySideComponents knows only ${SIDE_BY_SIDE_SUMMARY_COMPONENT.type}@${SIDE_BY_SIDE_SUMMARY_COMPONENT.version})`);
            }

            return component;
        },
    };
}
