// The core spec's validation error, apart from the schema so the layout can throw it without loading zod.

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
