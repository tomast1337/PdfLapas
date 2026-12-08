import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import baseline from "./visual/css/baseline.json";
import { CSS_RENDERERS, CSS_SUPPORT_DOC, cssSupportDoc, type CssBaseline } from "./visual/css/doc";
import { CSS_FIXTURES, CSS_GROUPS } from "./visual/css/fixtures";

describe("CSS fidelity suite", () => {
    test("docs/CSS_SUPPORT.md is the output of tests/visual/css/doc.ts (run it to regenerate the doc)", async () => {
        expect(await readFile(CSS_SUPPORT_DOC, "utf8")).toBe(cssSupportDoc(baseline as CssBaseline));
    });

    test("baseline.json has one result per renderer for every fixture, and nothing else", () => {
        const names = CSS_FIXTURES.map(fixture => fixture.name);

        expect(new Set(names).size).toBe(names.length);
        expect(Object.keys(baseline).toSorted()).toEqual(names.toSorted());
        for (const results of Object.values(baseline as CssBaseline)) {
            expect(Object.keys(results).toSorted()).toEqual(Object.keys(CSS_RENDERERS).toSorted());
        }
    });

    test("every feature group has fixtures", () => {
        for (const group of Object.keys(CSS_GROUPS)) {
            expect(CSS_FIXTURES.some(fixture => fixture.group === group)).toBe(true);
        }
    });
});
