import { describe, expect, test } from "bun:test";
import PptxGenJS from "pptxgenjs";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { DECKS } from "./visual/wasm/decks";

describe("visual WASM decks", () => {
    test("leave no global document behind, for the PptxGenJS reference or PuppeteerGen (#900)", () => {
        expect("document" in globalThis).toBe(false);

        for (const deck of Object.values(DECKS)) {
            deck.populate(new PptxGenJS());
            deck.populate(new PuppeteerGen());
        }

        expect("document" in globalThis).toBe(false);
    });
});
