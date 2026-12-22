// The core spec's ids (#1064) on the PptxGenJS options it draws through, never set by PptxGenJS input: symbols, so
// option checks, JSON and the run option writes (`for...in`) never see them, while spreads and pagination copy them.

/** An object's id on its options, a table cell's on the cell's. */
export const SPEC_ID = Symbol("specId");
/** A paragraph's id on each of its runs' options. */
export const PARAGRAPH_ID = Symbol("paragraphId");
/** A table row's id on each of its cells' options. */
export const ROW_ID = Symbol("rowId");
/** A core page number's `format` on its slide's `slideNumber`, filled with `{page}` and `{pages}` when the model is made. */
export const PAGE_NUMBER_FORMAT = Symbol("pageNumberFormat");
/** A core paragraph's `alignLast` on each of its runs' options: its last line is justified too. */
export const ALIGN_LAST = Symbol("alignLast");

/**
 * What an id is: a letter, then letters, digits, `_`, `.`, `:`, `/` and `-`. It goes into the HTML as `data-spec-id` as
 * it is, and reads well in a path or a selector. `/` joins the parts of the ids a spec's expansion makes (core/expand.ts).
 */
export const SPEC_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_.:/-]*$/;

/** The id under `key` on an options object, if the core spec set one; PptxGenJS input may pass any value, `null` too. */
export function specId(options: unknown, key: typeof SPEC_ID | typeof PARAGRAPH_ID | typeof ROW_ID): { id: string } | Record<string, never> {
    const value: unknown = typeof options === "object" && options !== null ? (options as Record<symbol, unknown>)[key] : undefined;

    return typeof value === "string" ? { id: value } : {};
}
