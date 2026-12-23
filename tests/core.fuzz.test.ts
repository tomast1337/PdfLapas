// Property-based tests for the core spec API (#459): random JSON, and specs whose fields are valid or random JSON (with
// templates, blocks and data binding, #1066), either build a model that parseModel() accepts or throw CoreValidationError. Any other exception means a value got past the
// schema to code that did not expect it.
import { describe, expect, test } from "vitest";
import * as fc from "fast-check";
import { type BlockLibrary, type CoreOptions, CoreValidationError, type DocumentSpec, toModel } from "../packages/pptxgenjs/src/core/browser";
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
    link: optional(fc.oneof(record({ url: or(fc.webUrl()) }), record({ page: or(fc.integer({ min: -1, max: 4 })) }))),
    align: optional(fc.constantFrom("left", "center", "right", "justify", "middle")),
    lineSpacing: optional(fc.oneof(record({ multiple: or(fc.double({ min: -1, max: 12, noNaN: true })) }), record({ exact: or(fc.double({ min: -1, max: 2000, noNaN: true })) }))),
    spaceBefore: optional(fc.double({ min: -1, max: 2000, noNaN: true })),
    // Bullets, levels and tab stops (#1066).
    bullet: optional(
        fc.oneof(
            fc.constant(false),
            record({ type: fc.constant("bullet"), char: optional(fc.constantFrom("-", "▪", "ab", "😀", "")), indent: optional(fc.double({ min: -1, max: 2000, noNaN: true })), level: optional(fc.integer({ min: -1, max: 9 })) }),
            record({ type: or(fc.constant("number")), style: optional(fc.constantFrom("arabicPeriod", "romanUcParenR", "alphaLcPeriod", "greek")), start: optional(fc.integer({ min: -1, max: 40000 })), level: optional(fc.integer({ min: 0, max: 9 })) }),
        ),
    ),
    tabStops: optional(fc.array(record({ position: or(fc.double({ min: -1, max: 60, noNaN: true })), align: optional(fc.constantFrom("left", "center", "right", "decimal", "middle")) }), { maxLength: 3 })),
};
// Ids (#1064): a few shared names (so duplicates), names that are no id, and unique ones.
const id = optional(
    fc.oneof(
        fc.constantFrom("a", "b.1", "c:d", "9x", "", "a b"),
        fc.uuid().map(uuid => `n${uuid}`),
    ),
);
const run = fc.oneof(fc.string(), record({ text: or(fc.string()), ...style }));
const paragraph = record({ runs: or(fc.array(or(run), { maxLength: 4 })), id, ...style });
const textObject = record({
    kind: fc.constant("text"),
    id,
    frame: or(frame),
    content: or(fc.oneof(fc.string(), fc.array(or(paragraph), { maxLength: 4 }))),
    style: optional(record(style)),
    valign: optional(fc.constantFrom("top", "middle", "bottom")),
    inset: optional(fc.oneof(fc.double({ min: -1, max: 100, noNaN: true }), fc.array(fc.double({ min: -1, max: 100, noNaN: true }), { minLength: 3, maxLength: 5 }))),
    wrap: optional(fc.boolean()),
    box: optional(box),
});
const shapeObject = record({
    kind: fc.constant("shape"),
    id,
    frame: or(frame),
    geometry: or(record({ preset: or(fc.constantFrom("rect", "roundRect", "line", "custGeom", "toString", "heart")) })),
    style: optional(box),
    link: optional(fc.oneof(record({ url: or(fc.webUrl()) }), record({ page: or(fc.integer({ min: -1, max: 4 })) }))),
});
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const inches = fc.double({ min: -1, max: 12, noNaN: true });
const imageObject = record({
    kind: fc.constant("image"),
    id,
    frame: or(frame),
    // Data URIs only: toModel() reads no image, and a path would only be read by toHtml().
    source: or(fc.oneof(record({ data: fc.constantFrom(PNG, "image/png;base64,iVBORw0KGgo=", "data:text/plain;base64,aGk=") }), record({ path: fc.constantFrom("a.png", "https://example.com/a.png", "") }))),
    sizing: optional(record({ type: or(fc.constantFrom("contain", "cover", "crop", "stretch")), w: or(inches), h: or(inches), x: optional(inches), y: optional(inches) })),
    transparency: optional(fc.double({ min: -10, max: 110, noNaN: true })),
    rounding: optional(fc.boolean()),
    shadow: optional(
        record({
            type: optional(fc.constantFrom("outer", "inner", "none")),
            color: optional(color),
            opacity: optional(fc.double({ min: -1, max: 2, noNaN: true })),
            blur: optional(fc.double({ min: -1, max: 120, noNaN: true })),
            offset: optional(fc.double({ min: -1, max: 220, noNaN: true })),
            angle: optional(fc.double({ min: -10, max: 400, noNaN: true })),
        }),
    ),
    altText: optional(fc.string()),
    link: optional(fc.oneof(record({ url: or(fc.webUrl()) }), record({ page: or(fc.integer({ min: -1, max: 4 })) }))),
});
const line = record({ color: or(color), width: or(fc.double({ min: -1, max: 30, noNaN: true })), dash: optional(fc.constantFrom("solid", "sysDash", "dash")) });
const cellStyle = {
    ...style,
    valign: optional(fc.constantFrom("top", "middle", "bottom")),
    fill: optional(color),
    border: optional(fc.oneof(line, record({ top: optional(line), left: optional(line) }))),
    inset: optional(fc.oneof(fc.double({ min: -1, max: 20, noNaN: true }), fc.array(fc.double({ min: 0, max: 20, noNaN: true }), { minLength: 4, maxLength: 4 }))),
};
const cell = fc.oneof(fc.string(), record({ content: or(fc.oneof(fc.string(), fc.array(or(paragraph), { maxLength: 2 }))), colspan: optional(fc.integer({ min: 0, max: 3 })), rowspan: optional(fc.integer({ min: 0, max: 3 })), id, ...cellStyle }));
const cells = fc.array(or(cell), { minLength: 1, maxLength: 3 });
const tableObject = record({
    kind: fc.constant("table"),
    id,
    frame: or(record({ x: or(coord), y: or(coord), w: optional(coord), h: optional(coord) })),
    rows: or(fc.array(fc.oneof(cells, record({ cells: or(cells), id })), { minLength: 1, maxLength: 4 })),
    columns: optional(fc.array(inches, { minLength: 1, maxLength: 3 })),
    rowHeights: optional(fc.array(inches, { minLength: 1, maxLength: 4 })),
    style: optional(record(cellStyle)),
    paginate: optional(record({ headerRows: optional(fc.integer({ min: -1, max: 3 })), startY: optional(inches), lineWeight: optional(fc.double({ min: -2, max: 2, noNaN: true })), charWeight: optional(fc.double({ min: -2, max: 2, noNaN: true })) })),
});
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><circle cx="2" cy="2" r="2"/></svg>';
const boxFrame = record({ x: or(coord), y: or(coord), w: or(coord), h: or(coord) });
const componentObject = record({
    kind: fc.constant("component"),
    id,
    frame: or(boxFrame),
    component: or(record({ type: or(fc.constantFrom("box", "other", " ")), version: or(fc.integer({ min: 0, max: 2 })), props: fc.jsonValue() })),
});
const svgObject = record({ kind: fc.constant("svg"), id, frame: or(boxFrame), svg: or(fc.constantFrom(SVG, "<div></div>", "", '<svg xmlns="http://www.w3.org/2000/svg"><image href="a.png"/></svg>')), altText: optional(fc.string()) });
/** A component that renders any props, so whatever reaches it is drawn. */
const COMPONENTS: CoreOptions["components"] = registrar => {
    registrar.registerComponent("box", 1, { render: () => "<div></div>" });
};
const spec = record({
    version: or(fc.constant(1)),
    pageSize: or(fc.oneof(fc.constantFrom("16:9", "4:3", "A4", "letter"), record({ width: or(fc.double({ min: -1, max: 60, noNaN: true })), height: or(fc.double({ min: -1, max: 60, noNaN: true })) }))),
    pages: or(
        fc.array(
            record({
                objects: or(fc.array(or(fc.oneof(textObject, shapeObject, imageObject, tableObject, componentObject, svgObject)), { maxLength: 3 })),
                background: optional(fc.oneof(record({ color: or(color) }), record({ image: or(record({ data: fc.constantFrom(PNG, "data:text/plain;base64,aGk=") })) }))),
            }),
            { maxLength: 2 },
        ),
    ),
});

// Near-valid images, tables, components and SVG objects: valid by construction but for the odd span outside the grid, a first row that does not
// fit, or one field of random JSON, so most reach the layout code.
const size = fc.double({ min: 0.1, max: 6, noNaN: true });
const someColor = fc.constantFrom("#000000", "#FF0000", "#2e75b6");
const maybe = <T>(value: fc.Arbitrary<T>) => fc.option(value, { nil: undefined });
const someLine = record({ color: someColor, width: fc.double({ min: 0, max: 6, noNaN: true }), dash: maybe(fc.constantFrom("solid", "sysDash")) });
const someCellStyle = {
    font: maybe(fc.constantFrom("Calibri", "Arial")),
    size: maybe(fc.double({ min: 6, max: 40, noNaN: true })),
    bold: maybe(fc.boolean()),
    align: maybe(fc.constantFrom("left", "center", "right")),
    valign: maybe(fc.constantFrom("top", "middle", "bottom")),
    fill: maybe(someColor),
    border: maybe(fc.oneof(someLine, record({ top: maybe(someLine), bottom: maybe(someLine) }))),
    inset: maybe(fc.oneof(fc.double({ min: 0, max: 12, noNaN: true }), fc.tuple(size, size, size, size))),
};
// Unique ids, on some nodes only, so most near-valid specs still build.
const someId = maybe(fc.uuid().map(uuid => `n${uuid}`));
const someContent = fc.oneof(fc.string({ maxLength: 40 }), fc.constant([{ runs: ["a ", { text: "b\nc d", bold: true }] }, { runs: [""], align: "center" }]));
const someTable = fc.integer({ min: 1, max: 3 }).chain(columns =>
    record({
        kind: fc.constant("table"),
        id: someId,
        frame: or(record({ x: fc.double({ min: 0, max: 5, noNaN: true }), y: fc.double({ min: 0, max: 5.5, noNaN: true }), w: size })),
        rows: or(
            fc.array(
                fc
                    .array(fc.oneof(someContent, record({ content: someContent, colspan: maybe(fc.integer({ min: 1, max: 2 })), rowspan: maybe(fc.integer({ min: 1, max: 2 })), id: someId, ...someCellStyle })), { minLength: columns, maxLength: columns })
                    .chain(row => fc.oneof(fc.constant<unknown>(row), record({ cells: fc.constant(row), id: someId }))),
                {
                    minLength: 1,
                    maxLength: 12,
                },
            ),
        ),
        style: maybe(record(someCellStyle)),
        paginate: maybe(
            record({
                headerRows: maybe(fc.integer({ min: 0, max: 2 })),
                startY: maybe(fc.double({ min: 0, max: 3, noNaN: true })),
                lineWeight: maybe(fc.double({ min: -1, max: 1, noNaN: true })),
                charWeight: maybe(fc.double({ min: -1, max: 1, noNaN: true })),
            }),
        ),
    }),
);
const someImage = record({
    kind: fc.constant("image"),
    frame: or(record({ x: fc.double({ min: 0, max: 8, noNaN: true }), y: fc.double({ min: 0, max: 5, noNaN: true }), w: size, h: size, rotate: maybe(fc.double({ min: -360, max: 360, noNaN: true })), flipH: maybe(fc.boolean()) })),
    source: fc.constant({ data: PNG }),
    sizing: maybe(fc.oneof(record({ type: fc.constantFrom("contain", "cover"), w: size, h: size }), record({ type: fc.constant("crop"), w: size, h: size, x: fc.double({ min: 0, max: 2, noNaN: true }), y: fc.double({ min: 0, max: 2, noNaN: true }) }))),
    transparency: maybe(fc.double({ min: 0, max: 100, noNaN: true })),
    rounding: maybe(fc.boolean()),
    shadow: maybe(
        record({
            type: maybe(fc.constantFrom("outer", "inner")),
            opacity: maybe(fc.double({ min: 0.01, max: 1, noNaN: true })),
            blur: maybe(fc.double({ min: 0.1, max: 100, noNaN: true })),
            offset: maybe(fc.double({ min: 0.1, max: 200, noNaN: true })),
            angle: maybe(fc.double({ min: 0, max: 360, noNaN: true })),
        }),
    ),
    altText: maybe(fc.string()),
    link: maybe(record({ url: fc.webUrl() })),
});
const someComponent = record({ kind: fc.constant("component"), frame: record({ x: size, y: size, w: size, h: size }), component: record({ type: fc.constant("box"), version: fc.constant(1), props: fc.dictionary(fc.string(), fc.jsonValue()) }) });
const someSvg = record({ kind: fc.constant("svg"), frame: record({ x: size, y: size, w: size, h: size }), svg: fc.constant(SVG), altText: maybe(fc.string()) });
const nearSpec = record({ version: fc.constant(1), pageSize: fc.constant("16:9"), pages: fc.array(record({ objects: fc.array(fc.oneof(someImage, someTable, someComponent, someSvg), { minLength: 1, maxLength: 3 }) }), { minLength: 1, maxLength: 2 }) });

// Documents on templates, with blocks, repeats and binds, read from random data: names and paths that are there most of
// the time, and data that is the right shape most of the time.
const FUZZ_BLOCKS: BlockLibrary = {
    "note@1": { params: { text: { type: "string" }, size: { type: "number", default: 10 } }, objects: [{ kind: "text", id: "note", frame: { x: 0.5, y: 4.5, w: 5, h: 0.5 }, content: [{ runs: [{ text: { param: "text" } }], size: { param: "size" } }] }] },
    "pair@1": {
        objects: [
            { kind: "block", id: "a", use: "note@1", params: { text: "a" } },
            { kind: "shape", id: "dot", frame: { x: 8, y: 0.2, w: 0.3, h: 0.3 }, geometry: { preset: "ellipse" } },
        ],
    },
};
const name = fc.constantFrom("rows", "title", "rows[0]", "rows[1].label", "item", "item.label", "__proto__", "constructor.name", "rows.length", "a b");
const bind = record({ bind: or(name) });
const words = fc.oneof(fc.string({ maxLength: 12 }), fc.integer());
const fuzzData = or(record({ title: or(words), rows: or(fc.array(or(record({ label: or(words) })), { maxLength: 3 })) }));
const runText = fc.oneof(fc.string({ maxLength: 12 }), bind);
const bound = record({
    kind: fc.constant("text"),
    id: optional(fc.oneof(fc.constantFrom("t", "u"), bind)),
    frame: or(record({ x: fc.double({ min: 0, max: 8, noNaN: true }), y: fc.double({ min: 0, max: 5, noNaN: true }), w: fc.constant(1.5), h: fc.constant(0.5) })),
    content: or(
        fc.array(
            or(
                fc.oneof(
                    record({ runs: or(fc.array(or(fc.oneof(fc.string({ maxLength: 8 }), record({ text: or(runText) }))), { minLength: 1, maxLength: 2 })) }),
                    record({ repeat: or(name), each: record({ runs: fc.constant([{ text: { bind: "item.label" } }]) }) }),
                ),
            ),
            { minLength: 1, maxLength: 3 },
        ),
    ),
    allowOverlap: fc.constant(true),
});
const use = record({
    kind: fc.constant("block"),
    id: optional(fc.constantFrom("b", "c")),
    use: or(fc.constantFrom("note@1", "note@2", "pair@1", "nope@1", "note")),
    params: optional(record({ text: optional(fc.oneof(fc.string({ maxLength: 8 }), bind, fc.integer())), size: optional(fc.integer({ min: -1, max: 30 })) })),
});
const inputObject = fc.oneof(bound, use, record({ kind: fc.constant("slot"), name: or(fc.constantFrom("body", "side")) }), record({ repeat: or(name), each: or(fc.oneof(bound, use)) }));
const expandable = record({
    version: fc.constant(1),
    pageSize: fc.constant("16:9"),
    templates: optional(
        fc.dictionary(
            fc.constantFrom("plain", "report"),
            record({
                objects: or(fc.array(inputObject, { maxLength: 3 })),
                slots: optional(fc.dictionary(fc.constantFrom("body", "side"), fc.array(bound, { maxLength: 1 }))),
                pageNumber: optional(record({ frame: or(record({ x: fc.constant(9), y: fc.constant(5), w: fc.constant(0.6), h: fc.constant(0.3) })) })),
            }),
        ),
    ),
    pages: or(
        fc.array(
            fc.oneof(
                record({
                    id: optional(fc.constantFrom("p", "q")),
                    template: optional(fc.constantFrom("plain", "report", "nope")),
                    slots: optional(fc.dictionary(fc.constantFrom("body", "side", "head"), fc.array(inputObject, { maxLength: 2 }))),
                    objects: optional(fc.array(inputObject, { maxLength: 3 })),
                }),
                record({ repeat: or(name), each: record({ template: optional(fc.constantFrom("plain", "report")), objects: fc.array(bound, { maxLength: 2 }) }) }),
            ),
            { maxLength: 3 },
        ),
    ),
});

/** Builds `input`: a model parseModel() accepts (true), or CoreValidationError (false); anything else fails the property. */
function buildsOrRefuses(input: unknown, options: CoreOptions = {}): boolean {
    let model: unknown;

    try {
        // `as`: the point is to pass what the types refuse.
        const built = toModel(input as DocumentSpec, { components: COMPONENTS, regions: true, ...options });

        model = built.value;
        // Every region is a box of finite inches on a page of the model.
        for (const region of built.regions ?? []) {
            expect([region.x, region.y, region.w, region.h].every(Number.isFinite)).toBe(true);
            expect(region.page).toBeLessThan(built.value.slides.length);
        }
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

    test(
        "near-valid images, tables, components and SVG objects build or throw CoreValidationError",
        () => {
            let built = 0;

            fc.assert(
                fc.property(nearSpec, input => {
                    built += buildsOrRefuses(input) ? 1 : 0;
                }),
                { seed: FUZZ_SEED, numRuns: RUNS },
            );
            // About one spec in seven builds: each object has its own chance of a span, space or row the schema refuses.
            expect(built).toBeGreaterThan(RUNS / 10);
        },
        fuzzTimeout(60_000),
    );

    test(
        "documents with templates, blocks, repeats and binds over random data build or throw CoreValidationError",
        () => {
            let built = 0;

            fc.assert(
                fc.property(expandable, fuzzData, (input, data) => {
                    built += buildsOrRefuses(input, { data, blocks: FUZZ_BLOCKS }) ? 1 : 0;
                }),
                { seed: FUZZ_SEED, numRuns: RUNS },
            );
            // One document in twenty or so builds: a bad name, path, parameter or slot anywhere refuses the whole of it.
            expect(built).toBeGreaterThan(RUNS / 40);
        },
        fuzzTimeout(60_000),
    );
});
