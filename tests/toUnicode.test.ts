import { afterAll, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { inflateSync } from "node:zlib";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { object, objectOffsets, pdfText } from "../packages/puppeteer/src/pdfUpdate";
import { unifiedIdeographCmap } from "../packages/puppeteer/src/toUnicode";

// A face whose cmap maps the Kangxi radical U+2F47 and the ideograph U+65E5 (日) to one glyph, as do U+2F42 and U+6587 (文).
// Microsoft's Yu Gothic is not freely redistributable, so CI never has it and these tests skip there; they run where it is installed.
const SHARED_GLYPH_FACE = ["Yu Gothic"].find(face => spawnSync("fc-list", [`:family=${face}`, "family"], { encoding: "utf8" }).stdout?.trim());

afterAll(closeBrowser);

function cmap(...blocks: string[]): string {
    return `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${blocks.join("")}endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
}

describe("unifiedIdeographCmap", () => {
    const skia = cmap("3 beginbfchar\n<0003> <0020>\n<0CD6> <2F47>\n<0E0A> <2F42>\nendbfchar\n", "1 beginbfrange\n<0046> <0047> <0063>\nendbfrange\n");

    test("maps a radical the text never contains to the ideograph it contains, ranges listed as bfchar", () => {
        expect(unifiedIdeographCmap(skia, "日本語の文")).toEqual({
            kind: "changed",
            cmap: cmap("5 beginbfchar\n<0003> <0020>\n<0CD6> <65E5>\n<0E0A> <6587>\n<0046> <0063>\n<0047> <0064>\nendbfchar\n"),
        });
    });

    test("keeps a radical the text contains, and one whose ideograph it does not", () => {
        expect(unifiedIdeographCmap(skia, "日本語の文 ⽇")).toEqual({
            kind: "changed",
            cmap: cmap("5 beginbfchar\n<0003> <0020>\n<0CD6> <2F47>\n<0E0A> <6587>\n<0046> <0063>\n<0047> <0064>\nendbfchar\n"),
        });
        expect(unifiedIdeographCmap(skia, "⽇⽂")).toEqual({ kind: "unchanged" });
        expect(unifiedIdeographCmap(skia, "Lorem ipsum")).toEqual({ kind: "unchanged" });
    });

    test("maps a compatibility ideograph and a radical inside a range or array, and leaves other characters", () => {
        // U+F900 decomposes to U+8C48; U+FF21 (fullwidth A) is no ideograph and keeps its entry.
        const ranges = cmap("2 beginbfrange\n<0010> <0011> <2F46>\n<0020> <0021> [<F900> <FF21>]\nendbfrange\n");

        expect(unifiedIdeographCmap(ranges, "日豈A")).toEqual({
            kind: "changed",
            cmap: cmap("4 beginbfchar\n<0010> <2F46>\n<0011> <65E5>\n<0020> <8C48>\n<0021> <FF21>\nendbfchar\n"),
        });
    });

    test("leaves a CMap it cannot read", () => {
        expect(unifiedIdeographCmap("no cmap", "日")).toEqual({ kind: "unchanged" });
        expect(unifiedIdeographCmap(cmap("1 beginbfrange\n<0010> <0001> <2F47>\nendbfrange\n"), "日")).toEqual({ kind: "unchanged" });
    });
});

/** Every ToUnicode destination of `pdf`'s newest CMaps, as text. */
function toUnicodeText(pdf: Uint8Array): string {
    const text = pdfText(pdf);
    const read = objectOffsets(text);

    if (read.kind === "unexpected-shape") {
        throw new Error(read.problem);
    }

    let destinations = "";

    for (const [, number] of text.matchAll(/\/ToUnicode\s+(\d+)\s+\d+\s+R/g)) {
        const cmap = object(text, read.offsets, Number(number));

        if (cmap.kind === "unexpected-shape") {
            throw new Error(cmap.problem);
        }

        const data = cmap.data ?? "";

        for (const [, unicode = ""] of inflateSync(Buffer.from(data, "latin1"))
            .toString("latin1")
            .matchAll(/<[0-9A-F]+>\s*<([0-9A-F]+)>/g)) {
            destinations += String.fromCharCode(Number.parseInt(unicode, 16));
        }
    }

    return destinations;
}

async function deck(...lines: string[]): Promise<Uint8Array> {
    const pptx = new PuppeteerGen();
    const slide = pptx.addSlide();

    for (const [index, line] of lines.entries()) {
        slide.addText(line, { x: 0.5, y: 0.5 + index, w: 8, h: 1, fontFace: index ? SHARED_GLYPH_FACE : "Times New Roman", lang: "ja-JP" });
    }

    return (await pptx.write({ outputType: "uint8array" })) as Uint8Array;
}

describe.skipIf(!SHARED_GLYPH_FACE)(`a Japanese deck in ${SHARED_GLYPH_FACE}`, () => {
    test("maps 日 and 文 to the ideographs, not the radicals that share their glyphs", async () => {
        const destinations = toUnicodeText(await deck("日本語の文", "日本語の文"));

        expect(destinations).toContain("日");
        expect(destinations).toContain("文");
        expect(destinations).not.toContain("⽇");
        expect(destinations).not.toContain("⽂");
    });

    test("keeps a radical the deck contains", async () => {
        expect(toUnicodeText(await deck("日本語の文", "⽇"))).toContain("⽇");
    });
});
