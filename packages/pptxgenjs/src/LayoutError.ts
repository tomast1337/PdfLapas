import type { LayoutWarning } from "@pdflapas/model";

/** What toHtml() and toPdf() throw when the deck has a layout warning whose code the `layoutErrors` option names (docs/SNAPSHOTS.md). */
export class LayoutError extends Error {
    readonly code = "LAYOUT";
    /** The warnings of the codes `layoutErrors` names, in layoutWarnings() order. */
    readonly warnings: readonly LayoutWarning[];

    constructor(warnings: readonly LayoutWarning[]) {
        let list = "";

        for (const warning of warnings) {
            list += `${list ? "; " : ""}${warning.code} on page ${warning.page}, object ${warning.object}${warning.by === undefined ? "" : ` (with object ${warning.by})`}`;
        }

        super(
            `The layout check failed: ${list}. Objects count in paint order from 0 (getModel().slides[page - 1].objects). Fix the layout, give an object meant to overlap others \`allowOverlap: true\`, or leave the code out of the \`layoutErrors\` option.`,
        );
        this.name = "LayoutError";
        this.warnings = [...warnings];
    }
}
