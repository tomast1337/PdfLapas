// Property-based tests for the core spec API (#459): random JSON, and specs whose fields are valid or random JSON, either
// build a model that parseModel() accepts or throw CoreValidationError. Any other exception means a value got past the
// schema to code that did not expect it.
import { describe, expect, test } from "vitest";
import * as fc from "fast-check";
import { CoreValidationError, type DocumentSpec, toModel } from "../packages/pptxgenjs/src/core/browser";
import { parseModel } from "../packages/pptxgenjs/src/modelSchema";
import { FUZZ_SEED, fuzzRuns, fuzzTimeout } from "./fuzzConfig";

const RUNS = fuzzRuns(300);

/** A valid value most of the time, any JSON value otherwise. */
const or = <T>(valid: fc.Arbitrary<T>): fc.Arbitrary<unknown> => fc.oneof({ weight: 4, arbitrary: valid }, { weight: 1, arbitrary: fc.jsonValue() });
const optional = (valid: fc.Arbitrary<unknown>) => fc.option(or(valid), { nil: undefined });
/** A record without its undefined fields, as JSON would carry it. */
const record = (fields: Record<string, fc.Arbitrary<unknown>>) => fc.record(fields).map(value => JSON.parse(JSON.stringify(value)) as unknown);

const coord = fc.oneof(
    fc.double({ min: -20, max: 20, noNaN: true }),
    fc.integer({ min: -100, max: 200 }).map(value => `${value}%`),
);
const color = fc.oneof(fc.constantFrom("#000000", "#FF0000", "#2e75b6"), fc.string());
const frame = record({ x: or(coord), y: or(coord), w: or(coord), h: or(coord), rotate: optional(fc.double({ min: -400, max: 400, noNaN: true })), flipH: optional(fc.boolean()) });
const box = record({ fill: optional(color), line: optional(record({ color: or(color), width: or(fc.double({ min: -1, max: 2000, noNaN: true })), dash: optional(fc.constantFrom("dash", "sysDot", "wavy")) })) });
const style = {
    font: optional(fc.constantFrom("Calibri", "Arial", "", "Not A Font")),
    size: optional(fc.double({ min: -1, max: 5000, noNaN: true })),
    color: optional(color),
    bold: optional(fc.boolean()),
    underline: optional(fc.boolean()),
    strike: optional(fc.constantFrom("single", "double", false, true)),
    baseline: optional(fc.constantFrom("normal", "super", "sub")),
    letterSpacing: optional(fc.double({ min: -5000, max: 5000, noNaN: true })),
    highlight: optional(color),
    link: optional(record({ url: or(fc.webUrl()) })),
    align: optional(fc.constantFrom("left", "center", "right", "justify", "middle")),
    lineSpacing: optional(fc.oneof(record({ multiple: or(fc.double({ min: -1, max: 12, noNaN: true })) }), record({ exact: or(fc.double({ min: -1, max: 2000, noNaN: true })) }))),
    spaceBefore: optional(fc.double({ min: -1, max: 2000, noNaN: true })),
};
const run = fc.oneof(fc.string(), record({ text: or(fc.string()), ...style }));
const paragraph = record({ runs: or(fc.array(or(run), { maxLength: 4 })), ...style });
const textObject = record({
    kind: fc.constant("text"),
    frame: or(frame),
    content: or(fc.oneof(fc.string(), fc.array(or(paragraph), { maxLength: 4 }))),
    style: optional(record(style)),
    valign: optional(fc.constantFrom("top", "middle", "bottom")),
    inset: optional(fc.oneof(fc.double({ min: -1, max: 100, noNaN: true }), fc.array(fc.double({ min: -1, max: 100, noNaN: true }), { minLength: 3, maxLength: 5 }))),
    wrap: optional(fc.boolean()),
    box: optional(box),
});
const shapeObject = record({ kind: fc.constant("shape"), frame: or(frame), geometry: or(record({ preset: or(fc.constantFrom("rect", "roundRect", "line", "custGeom", "toString", "heart")) })), style: optional(box) });
const spec = record({
    version: or(fc.constant(1)),
    pageSize: or(fc.oneof(fc.constantFrom("16:9", "4:3", "A4", "letter"), record({ width: or(fc.double({ min: -1, max: 60, noNaN: true })), height: or(fc.double({ min: -1, max: 60, noNaN: true })) }))),
    pages: or(fc.array(record({ objects: or(fc.array(or(fc.oneof(textObject, shapeObject)), { maxLength: 3 })) }), { maxLength: 2 })),
});

/** Builds `input`: a model parseModel() accepts (true), or CoreValidationError (false); anything else fails the property. */
function buildsOrRefuses(input: unknown): boolean {
    let model: unknown;

    try {
        // `as`: the point is to pass what the types refuse.
        model = toModel(input as DocumentSpec).value;
    } catch (error) {
        if (error instanceof CoreValidationError) {
            expect(error.issues.length).toBeGreaterThan(0);

            return false;
        }

        throw error;
    }

    expect(() => parseModel(model)).not.toThrow();

    return true;
}

describe("core spec fuzzing", () => {
    test(
        "any JSON value builds or throws CoreValidationError",
        () => {
            fc.assert(
                fc.property(fc.jsonValue(), input => {
                    buildsOrRefuses(input);
                }),
                { seed: FUZZ_SEED, numRuns: RUNS },
            );
        },
        fuzzTimeout(30_000),
    );

    test(
        "specs with random fields build or throw CoreValidationError",
        () => {
            let built = 0;

            fc.assert(
                fc.property(spec, input => {
                    built += buildsOrRefuses(input) ? 1 : 0;
                }),
                { seed: FUZZ_SEED, numRuns: RUNS },
            );
            // The generator must reach the layout code, not only the schema.
            expect(built).toBeGreaterThan(RUNS / 20);
        },
        fuzzTimeout(60_000),
    );
});
