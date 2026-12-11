import { describe, expect, test } from "bun:test";
import { readWords } from "./visual/words";

describe("readWords() (visual compare scripts)", () => {
    test("keeps words whose box has negative coordinates, at their bottom-left corners in 96 dpi px (#881)", () => {
        const xhtml = `<page width="720" height="405">
<word xMin="43.2" yMin="82.95" xMax="82.88" yMax="98.59">Lorem</word>
<word xMin="-3" yMin="-6.5" xMax="12" yMax="-1.5">\u{1F600}</word>
</page>`;

        expect(readWords(xhtml)).toEqual([
            { text: "Lorem", x: (43.2 * 96) / 72, y: (98.59 * 96) / 72 },
            { text: "\u{1F600}", x: -4, y: -2 },
        ]);
    });
});
