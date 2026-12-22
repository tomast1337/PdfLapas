// The normalizers as the tests call them: each returns its value or throws the error its result names, as the
// public method that calls it does (AGENTS.md, "Errors are values inside, exceptions only at the API").
import * as htmlLimits from "../packages/pptxgenjs/src/normalize/table/htmlLimits";
import * as image from "../packages/pptxgenjs/src/normalize/image";
import * as pagination from "../packages/pptxgenjs/src/normalize/table/pagination";
import * as shape from "../packages/pptxgenjs/src/normalize/shape";
import * as table from "../packages/pptxgenjs/src/normalize/table";
import * as text from "../packages/pptxgenjs/src/normalize/text";

function valueOf<Result extends { kind: string }>(result: Result): Exclude<Result, { kind: "invalid" }> {
    if (result.kind === "invalid") {
        throw (result as unknown as { error: Error }).error;
    }

    return result as Exclude<Result, { kind: "invalid" }>;
}

export function normalizeTextRun(...args: Parameters<typeof text.normalizeTextRun>) {
    return valueOf(text.normalizeTextRun(...args)).run;
}

export function normalizeText(...args: Parameters<typeof text.normalizeText>) {
    return valueOf(text.normalizeText(...args)).text;
}

export function normalizeShape(...args: Parameters<typeof shape.normalizeShape>) {
    return valueOf(shape.normalizeShape(...args)).shape;
}

export function normalizeImage(...args: Parameters<typeof image.normalizeImage>) {
    return valueOf(image.normalizeImage(...args)).image;
}

export function normalizeTable(...args: Parameters<typeof table.normalizeTable>) {
    return valueOf(table.normalizeTable(...args)).table;
}

export function paginateTableRows(...args: Parameters<typeof pagination.paginateTableRows>) {
    return valueOf(pagination.paginateTableRows(...args)).pages;
}

export function checkTableHtmlLimits(...args: Parameters<typeof htmlLimits.checkTableHtmlLimits>): void {
    valueOf(htmlLimits.checkTableHtmlLimits(...args));
}
