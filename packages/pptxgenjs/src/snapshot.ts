// Snapshots for regression checks (#1062): what a document is, in a few stable values, so a batch of documents can be
// compared before and after a change without reading every page (docs/SNAPSHOTS.md). Browser-safe: Web Crypto only.
import type { LayoutWarning } from "@pdflapas/model";
import type { PuppeteerGen } from "./PuppeteerGen";

/**
 * One document's snapshot: SHA-256 hashes (hex) of its model (getModel(), as JSON with sorted keys) and of its HTML
 * (toHtml()), the pages its PDF has (hidden slides left out), and its warnings() and measuredLayoutWarnings().
 */
export type DocumentSnapshot = { modelHash: string; htmlHash: string; pages: number; warnings: readonly string[]; layoutWarnings: readonly LayoutWarning[] };

/** Snapshots by document name, as the snapshot CLI writes them (docs/SNAPSHOTS.md). */
export type SnapshotSet = { readonly [name: string]: DocumentSnapshot };

/** A part of a DocumentSnapshot that changed: `model` and `html` are the hashes. */
export type SnapshotField = "model" | "html" | "pages" | "warnings" | "layoutWarnings";

/** A document only `after` has, only `before` has, or whose snapshot differs, with the fields that do. */
export type SnapshotChange = { name: string; kind: "added" } | { name: string; kind: "removed" } | { name: string; kind: "changed"; fields: SnapshotField[] };

/** What compareSnapshots() found: the documents that changed, by name, and how many documents of each kind. */
export type SnapshotComparison = { changes: SnapshotChange[]; summary: { unchanged: number; changed: number; added: number; removed: number } };

/** Hex SHA-256 of `text`'s UTF-8 bytes. */
async function sha256(text: string): Promise<string> {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
    let hex = "";

    for (const byte of digest) {
        hex += byte.toString(16).padStart(2, "0");
    }

    return hex;
}

/**
 * A JSON.stringify replacer that writes each object's keys sorted, so the text does not depend on the order code (or a
 * store such as Postgres jsonb) wrote them in.
 */
function sortedKeys(_key: string, value: unknown): unknown {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return value;
    }

    const sorted: Record<string, unknown> = {};

    // `as`: a JSON value that is neither null nor an array is an object of JSON values.
    for (const key of Object.keys(value).sort()) {
        sorted[key] = (value as Record<string, unknown>)[key];
    }

    return sorted;
}

/**
 * The snapshot of a deck. The same deck gives the same snapshot in any process: the model is hashed with its keys sorted,
 * and the HTML is deterministic (tests/htmlDeterminism.test.ts). Throws what toHtml() throws.
 */
export async function snapshot(deck: PuppeteerGen): Promise<DocumentSnapshot> {
    const model = deck.getModel();
    const modelJson = JSON.stringify(model, sortedKeys);
    const document = await deck.toHtml();
    const { html } = document;
    let pages = 0;

    for (const slide of model.slides) {
        pages += slide.hidden ? 0 : 1;
    }

    return { modelHash: await sha256(modelJson), htmlHash: await sha256(html), pages, warnings: deck.warnings(), layoutWarnings: await deck.measuredLayoutWarnings(document) };
}

/** What changed from `before` to `after`, document by document in name order; unchanged documents are only counted. */
export function compareSnapshots(before: SnapshotSet, after: SnapshotSet): SnapshotComparison {
    const changes: SnapshotChange[] = [];
    const summary = { unchanged: 0, changed: 0, added: 0, removed: 0 };

    for (const name of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
        const old = Object.hasOwn(before, name) ? before[name] : undefined;
        const now = Object.hasOwn(after, name) ? after[name] : undefined;

        if (old === undefined) {
            changes.push({ name, kind: "added" });
            summary.added++;
            continue;
        }

        if (now === undefined) {
            changes.push({ name, kind: "removed" });
            summary.removed++;
            continue;
        }

        const fields: SnapshotField[] = [];

        if (old.modelHash !== now.modelHash) {
            fields.push("model");
        }

        if (old.htmlHash !== now.htmlHash) {
            fields.push("html");
        }

        if (old.pages !== now.pages) {
            fields.push("pages");
        }

        if (JSON.stringify(old.warnings, sortedKeys) !== JSON.stringify(now.warnings, sortedKeys)) {
            fields.push("warnings");
        }

        if (JSON.stringify(old.layoutWarnings, sortedKeys) !== JSON.stringify(now.layoutWarnings, sortedKeys)) {
            fields.push("layoutWarnings");
        }

        if (fields.length) {
            changes.push({ name, kind: "changed", fields });
            summary.changed++;
        } else {
            summary.unchanged++;
        }
    }

    return { changes, summary };
}
