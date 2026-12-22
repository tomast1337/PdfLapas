// The normalizers as the tests call them: each returns its value or throws the error its result names, as the
// public method that calls it does (AGENTS.md, "Errors are values inside, exceptions only at the API").
import * as image from "../packages/pptxgenjs/src/normalize/image";
import * as shape from "../packages/pptxgenjs/src/normalize/shape";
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
