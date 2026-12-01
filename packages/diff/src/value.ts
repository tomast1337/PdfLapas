// Model values as data: one canonical string per value, a content hash, and the leaf properties two values differ in.

/** A model value: the model is plain JSON data (`@pdflapas/model`, `NormalizedPresentation`). */
export type ModelValue = null | boolean | number | string | readonly ModelValue[] | { readonly [key: string]: ModelValue };

/** A property two values differ in: its path (`style.fill.color`, `borders[0].width`), absent on the side that lacks it. */
export type PropertyChange = { path: string; before?: ModelValue; after?: ModelValue };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * JSON with object keys sorted and undefined properties left out, so equal values give equal strings whatever order a
 * producer wrote their keys in.
 */
export function canonicalJson(value: unknown): string {
    if (Array.isArray(value)) {
        let text = "[";

        for (const [index, item] of value.entries()) {
            text += `${index ? "," : ""}${canonicalJson(item)}`;
        }

        return `${text}]`;
    }

    if (isRecord(value)) {
        let text = "{";

        for (const key of Object.keys(value).sort()) {
            if (value[key] !== undefined) {
                text += `${text === "{" ? "" : ","}${JSON.stringify(key)}:${canonicalJson(value[key])}`;
            }
        }

        return `${text}}`;
    }

    return JSON.stringify(value) ?? "null";
}

/**
 * A 53-bit hash of a string (cyrb53, public domain), as 14 hex digits: names an image's bytes without copying its data
 * URI into the change list. Not cryptographic: two different images collide with odds about n²/2^54 for n images.
 */
export function contentHash(text: string): string {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;

    for (let index = 0; index < text.length; index++) {
        const code = text.charCodeAt(index);

        h1 = Math.imul(h1 ^ code, 2654435761);
        h2 = Math.imul(h2 ^ code, 1597334677);
    }

    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);

    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

/**
 * Appends to `out` each leaf property `a` and `b` differ in, under `path`, keys in sorted order: objects compare key by
 * key, arrays of one length item by item, anything else (a primitive, arrays of two lengths) as a whole.
 */
export function diffValues(path: string, a: unknown, b: unknown, out: PropertyChange[]): void {
    if (isRecord(a) && isRecord(b)) {
        for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
            diffValues(path ? `${path}.${key}` : key, a[key], b[key], out);
        }

        return;
    }

    if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
        for (let index = 0; index < a.length; index++) {
            diffValues(`${path}[${index}]`, a[index], b[index], out);
        }

        return;
    }

    if (canonicalJson(a) !== canonicalJson(b)) {
        // Model values are JSON data, so what diffValues walks is a ModelValue; undefined is the absent side.
        out.push({ path, ...(a === undefined ? {} : { before: a as ModelValue }), ...(b === undefined ? {} : { after: b as ModelValue }) });
    }
}
