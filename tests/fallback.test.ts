import { describe, expect, test } from "bun:test";
import type PptxGenJS from "pptxgenjs";
import type { FontMetricsLookup, GlyphAdvances } from "../packages/pptxgenjs/src/defaults";
import { fallbackChain, fallbackSegments } from "../packages/pptxgenjs/src/normalize/fallback";
import { normalizeText } from "../packages/pptxgenjs/src/normalize/text";
import { pointsToPixels, pt } from "@pdflapas/model";

// Which of the measured characters each face maps, as their cmaps do (PMingLiU as SimSun, ⅐ in the Arial PowerPoint drew).
const COVERAGE: Readonly<Record<string, string>> = {
    Arial: " ax⅐©™☺♥■↕12*",
    "Times New Roman": " ax⅐↉",
    "Cambria Math": "⇒①↕⏏\u20DD",
    "Segoe UI Symbol": "☆✓⭐😀①⇒🇯🇵☺♥↕⏏\u20DD\u20E3x2#㉄",
    "Segoe UI Emoji": "✓⭐😀❤⇒🇯🇵☺1\uFE0F\u20E3",
    "MS Gothic": "是あア働込ｱ〜，☆①⇒❤",
    "Yu Gothic": "够是あア働込ｱ〜，↉☆①⇒㉄",
    "Microsoft JhengHei": "够这是ㄅ，あ☆①亏〸",
    "Microsoft YaHei": "够这是ㄅ䶶，亏〸",
    "Malgun Gothic": "한국어是，☆①⇒亏",
    PMingLiU: "够这是ㄅ，亏",
    SimSun: "够这是ㄅ䶶，亏",
};
const advances = (characters: string): GlyphAdvances => ({ unitsPerEm: 1000, advances: new Map([...characters].map(character => [character.codePointAt(0) ?? 0, 1000])) });
const UNKNOWN = { kind: "unknown" } as const;
const FONTS: FontMetricsLookup = Object.assign(() => UNKNOWN, { glyphAdvances: (face: string) => (Object.hasOwn(COVERAGE, face) ? ({ kind: "advances", advances: advances(COVERAGE[face] ?? "") } as const) : UNKNOWN) });

/** The faces a renderer draws `text` in, in order: per character, the first of the run's face and its stretch's chain that has it. */
function drawn(text: string, fontFace = "Arial"): [string, string][] {
    const faces: [string, string][] = [];

    for (const { text: stretch, fallbackFaces } of fallbackSegments(text, fontFace, false, false, "en-US", "powerpoint", FONTS)) {
        for (const character of stretch) {
            const face = [fontFace, ...fallbackFaces].find(candidate => COVERAGE[candidate]?.includes(character)) ?? "none";
            const last = faces.at(-1);

            if (last?.[1] === face) {
                last[0] += character;
            } else {
                faces.push([character, face]);
            }
        }
    }

    return faces;
}

describe("the PowerPoint target's fallback faces", () => {
    test("writes Arial's and Calibri's linked East Asian faces after its symbol faces, and Times New Roman's for other faces", () => {
        const linked = ["MS Gothic", "Yu Gothic", "Malgun Gothic", "Microsoft JhengHei", "Microsoft YaHei"];

        expect(fallbackChain("Arial", "en-US", "powerpoint")).toEqual(["Cambria Math", "Segoe UI Symbol", ...linked]);
        expect(fallbackChain("CALIBRI", "en-US", "powerpoint")).toEqual(["Arial", "Cambria Math", "Segoe UI Symbol", ...linked]);
        expect(fallbackChain("Times New Roman", "en-US", "powerpoint")).toEqual(["Arial", "Cambria Math", "Segoe UI Symbol", "Yu Gothic", "PMingLiU", "SimSun", "Malgun Gothic", "Microsoft YaHei"]);
        expect(fallbackChain("constructor", "en-US", "powerpoint")).toEqual(fallbackChain("Times New Roman", "en-US", "powerpoint"));
    });

    // Measured against PowerPoint's PDF export of a synthetic deck (#403): "x这是x x够x xあアx x한글x" in ten faces.
    test("links Arial's East Asian faces to the other sans-serif faces, Yu Gothic first to the monospace ones", () => {
        const linked = ["MS Gothic", "Yu Gothic", "Malgun Gothic", "Microsoft JhengHei", "Microsoft YaHei"];
        const symbols = ["Arial", "Cambria Math", "Segoe UI Symbol"];

        for (const face of ["Aptos", "Segoe UI", "Verdana", "Tahoma"]) {
            expect(fallbackChain(face, "en-US", "powerpoint")).toEqual([...symbols, ...linked]);
        }

        for (const face of ["Courier New", "Consolas"]) {
            expect(fallbackChain(face, "en-US", "powerpoint")).toEqual([...symbols, "Yu Gothic", "Microsoft JhengHei", "Microsoft YaHei", "Malgun Gothic"]);
        }

        expect(fallbackChain("Georgia", "en-US", "powerpoint")).toEqual(fallbackChain("Times New Roman", "en-US", "powerpoint"));
        expect(fallbackChain("Cambria", "en-US", "powerpoint")).toEqual(fallbackChain("Times New Roman", "en-US", "powerpoint"));
    });

    // #868: measured against PowerPoint's PDF export of synthetic decks, 这 in an MS Gothic or Yu Gothic run is drawn in
    // Microsoft JhengHei, not SimSun.
    test("links Arial's East Asian faces to MS Gothic and Yu Gothic, less the run's face", () => {
        const symbols = ["Arial", "Cambria Math", "Segoe UI Symbol"];

        expect(fallbackChain("MS Gothic", "en-US", "powerpoint")).toEqual([...symbols, "Yu Gothic", "Malgun Gothic", "Microsoft JhengHei", "Microsoft YaHei"]);
        expect(fallbackChain("Yu Gothic", "en-US", "powerpoint")).toEqual([...symbols, "MS Gothic", "Malgun Gothic", "Microsoft JhengHei", "Microsoft YaHei"]);
        expect(drawn("是这", "MS Gothic")).toEqual([
            ["是", "MS Gothic"],
            ["这", "Microsoft JhengHei"],
        ]);
        expect(drawn("是这", "Yu Gothic")).toEqual([
            ["是", "Yu Gothic"],
            ["这", "Microsoft JhengHei"],
        ]);
    });

    // Measured against PowerPoint's PDF export of synthetic decks: 亏, which MS Gothic and Yu Gothic lack and Malgun
    // Gothic, Microsoft JhengHei and YaHei hold, is Malgun Gothic in MS Gothic, Yu Gothic, Arial and Calibri runs; 这,
    // which Malgun Gothic lacks, stays Microsoft JhengHei; 〸, which only Microsoft JhengHei and YaHei hold, is Microsoft
    // YaHei in Times New Roman.
    test("puts Malgun Gothic before Microsoft JhengHei, and Microsoft YaHei at the end of Times New Roman's faces", () => {
        for (const face of ["MS Gothic", "Yu Gothic", "Arial"]) {
            expect(drawn("亏 这", face)).toEqual([
                ["亏", "Malgun Gothic"],
                [" ", "Arial"],
                ["这", "Microsoft JhengHei"],
            ]);
        }

        expect(drawn("〸")).toEqual([["〸", "Microsoft JhengHei"]]);
        expect(drawn("〸", "Times New Roman")).toEqual([["〸", "Microsoft YaHei"]]);
    });

    // #947: measured against PowerPoint's PDF export of synthetic decks (MS Gothic, Yu Gothic, Arial, Times New Roman and
    // Calibri runs), ㉄ is drawn in Segoe UI Symbol, not in Yu Gothic, the only linked East Asian face with it.
    test("draws ㉄ from the chain, Segoe UI Symbol, unless the run's face has it", () => {
        for (const face of ["Arial", "Times New Roman", "MS Gothic"]) {
            expect(drawn("是㉄", face).at(-1)).toEqual(["㉄", "Segoe UI Symbol"]);
        }

        expect(drawn("是㉄", "Yu Gothic")).toEqual([["是㉄", "Yu Gothic"]]);
    });

    // Measured against PowerPoint's PDF export of a synthetic deck: each line's faces in Arial (Calibri and Arial bold
    // alike) and in Times New Roman, at 14pt.
    test("keeps an East Asian character in the face of the one before it while that face has it, as PowerPoint does", () => {
        expect(drawn("够是够是")).toEqual([["够是够是", "Yu Gothic"]]);
        expect(drawn("这是这是")).toEqual([["这是这是", "Microsoft JhengHei"]]);
        expect(drawn("这够")).toEqual([["这够", "Microsoft JhengHei"]]);
        expect(drawn("够这")).toEqual([
            ["够", "Yu Gothic"],
            ["这", "Microsoft JhengHei"],
        ]);
        expect(drawn("ㄅ是")).toEqual([["ㄅ是", "Microsoft JhengHei"]]);
        expect(drawn("这，是")).toEqual([["这，是", "Microsoft JhengHei"]]);
        expect(drawn("䶶是")).toEqual([["䶶是", "Microsoft YaHei"]]);
        expect(drawn("한국어是")).toEqual([["한국어是", "Malgun Gothic"]]);
        expect(drawn("あア働込是")).toEqual([["あア働込是", "MS Gothic"]]);
        expect(drawn("ｱ〜是")).toEqual([["ｱ〜是", "MS Gothic"]]);
        // A space, a character of the run's face or another character starts over.
        expect(drawn("这 是")).toEqual([
            ["这", "Microsoft JhengHei"],
            [" ", "Arial"],
            ["是", "MS Gothic"],
        ]);
        expect(drawn("这a是")).toEqual([
            ["这", "Microsoft JhengHei"],
            ["a", "Arial"],
            ["是", "MS Gothic"],
        ]);
        expect(drawn("⅐是↉是")).toEqual([
            ["⅐", "Arial"],
            ["是", "MS Gothic"],
            ["↉", "Yu Gothic"],
            ["是", "MS Gothic"],
        ]);
        expect(drawn("够是", "Times New Roman")).toEqual([["够是", "Yu Gothic"]]);
        expect(drawn("这是 是", "Times New Roman")).toEqual([
            ["这是", "PMingLiU"],
            [" ", "Times New Roman"],
            ["是", "Yu Gothic"],
        ]);
        expect(drawn("䶶是", "Times New Roman")).toEqual([["䶶是", "SimSun"]]);
    });

    // Measured in PowerPoint's PDF export of synthetic stacked boxes (#756): "这是中文这是中文" stacked in 18pt Arial draws
    // 这 in Microsoft JhengHei and each 是中文 in MS Gothic, in Times New Roman 这 in PMingLiU and 是中文 in Yu Gothic.
    test("picks each East Asian character afresh where nothing is held, one stretch a face", () => {
        const stretches = (text: string, fontFace: string) => fallbackSegments(text, fontFace, false, false, "en-US", "powerpoint", FONTS, { face: undefined }, false).map(({ text, fallbackFaces }) => [text, fallbackFaces[0]]);

        expect(stretches("这是这是", "Arial")).toEqual([
            ["这", "Microsoft JhengHei"],
            ["是", "MS Gothic"],
            ["这", "Microsoft JhengHei"],
            ["是", "MS Gothic"],
        ]);
        expect(stretches("这是是", "Times New Roman")).toEqual([
            ["这", "PMingLiU"],
            ["是是", "Yu Gothic"],
        ]);
        expect(stretches("ax", "Arial")).toEqual([["ax", "Cambria Math"]]);
    });

    // Measured in the same export: "x<c>x yo" in Arial at 18pt and lines of emoji, drawn from Segoe UI Emoji at its
    // 1.373em advance; ☆ and ✓ (not Extended_Pictographic) stay in Segoe UI Symbol, ⇒ and ① in Cambria Math. ❤,
    // whose default presentation is text, follows the chain (#403).
    test("draws an emoji the run's face lacks from Segoe UI Emoji when its default presentation is emoji, other symbols from the chain", () => {
        expect(drawn("x😀x")).toEqual([
            ["x", "Arial"],
            ["😀", "Segoe UI Emoji"],
            ["x", "Arial"],
        ]);
        expect(drawn("⭐❤🇯🇵")).toEqual([
            ["⭐", "Segoe UI Emoji"],
            ["❤", "MS Gothic"],
            ["🇯🇵", "Segoe UI Emoji"],
        ]);
        expect(drawn("x☆✓⇒①x")).toEqual([
            ["x", "Arial"],
            ["☆✓", "Segoe UI Symbol"],
            ["⇒①", "Cambria Math"],
            ["x", "Arial"],
        ]);
    });

    // Measured in a second export (#403): ☺ ™ ↔ ♥ ♠ ‼ are laid out at the face's advances where it has them, and at
    // Segoe UI Symbol's where it lacks them (☺ ♥ in Calibri, ahead of Arial, the chain's first with them, which still
    // draws Calibri's ■), never at Segoe UI Emoji's, and drawn black; so is 1️⃣. A third export: only the Miscellaneous
    // Symbols block goes to Segoe UI Symbol; ↕ in Segoe UI is Arial's and ⏏ Cambria Math's, as the chain has them.
    test("keeps an emoji whose default presentation is text, and a keycap, out of Segoe UI Emoji", () => {
        expect(drawn("x☺©™x")).toEqual([["x☺©™x", "Arial"]]);
        expect(drawn("x☺♥■↕⏏x", "Times New Roman")).toEqual([
            ["x", "Times New Roman"],
            ["☺♥", "Segoe UI Symbol"],
            ["■↕", "Arial"],
            ["⏏", "Cambria Math"],
            ["x", "Times New Roman"],
        ]);
        expect(fallbackSegments("x1\uFE0F\u20E3x", "Arial", false, false, "en-US", "powerpoint", FONTS)).toEqual([{ text: "x1\uFE0F\u20E3x", fallbackFaces: fallbackChain("Arial", "en-US", "powerpoint") }]);
    });

    // Measured in the second export (#403): "2⃣" without U+FE0F is 2 in the run's face and U+20E3 in Segoe UI Symbol at
    // no advance, not the composed keycap a renderer draws from one face given the whole cluster; "*⃣" and "*︎⃣" too.
    test("cuts an enclosing mark the face lacks from its base when there is no U+FE0F", () => {
        const chain = fallbackChain("Arial", "en-US", "powerpoint");
        const symbolFirst = ["Segoe UI Symbol", ...chain.filter(face => face !== "Segoe UI Symbol")];

        expect(fallbackSegments("x2\u20E3x", "Arial", false, false, "en-US", "powerpoint", FONTS)).toEqual([
            { text: "x2", fallbackFaces: chain },
            { text: "\u20E3", fallbackFaces: symbolFirst },
            { text: "x", fallbackFaces: chain },
        ]);
        expect(fallbackSegments("*\uFE0E\u20E3", "Arial", false, false, "en-US", "powerpoint", FONTS)).toEqual([
            { text: "*\uFE0E", fallbackFaces: chain },
            { text: "\u20E3", fallbackFaces: symbolFirst },
        ]);
        // U+20DD goes to Cambria Math, the chain's first with it, as PowerPoint draws it in Arial.
        expect(fallbackSegments("a\u20DD", "Arial", false, false, "en-US", "powerpoint", FONTS)).toEqual([
            { text: "a", fallbackFaces: chain },
            { text: "\u20DD", fallbackFaces: chain },
        ]);
        // With U+FE0F, or after a character the face lacks, the keycap stays whole.
        expect(fallbackSegments("2\uFE0F\u20E3", "Arial", false, false, "en-US", "powerpoint", FONTS)).toEqual([{ text: "2\uFE0F\u20E3", fallbackFaces: chain }]);
        expect(fallbackSegments("2\u20E3", "Times New Roman", false, false, "en-US", "powerpoint", FONTS)).toEqual([{ text: "2\u20E3", fallbackFaces: fallbackChain("Times New Roman", "en-US", "powerpoint") }]);
    });

    // Measured in the third export (#403): Segoe UI, which has U+20E3 and joins "2⃣" and "#⃣" into one keycap glyph
    // (`ccmp`), draws 2 or # and then its own U+20E3 at no advance, as it draws "*⃣".
    test("cuts an enclosing mark the face has from its base, in a stretch of its own", () => {
        const chain = fallbackChain("Segoe UI Symbol", "en-US", "powerpoint");

        expect(fallbackSegments("x2\u20E3x#\u20E3\u20E3", "Segoe UI Symbol", false, false, "en-US", "powerpoint", FONTS)).toEqual([
            { text: "x2", fallbackFaces: chain },
            { text: "\u20E3", fallbackFaces: chain },
            { text: "x#", fallbackFaces: chain },
            { text: "\u20E3\u20E3", fallbackFaces: chain },
        ]);
    });

    // In its PDF export of a synthetic deck (#588), a character followed by U+FE0F is the face's own text glyph where
    // the face has it ("☺️" in Arial), and a colour emoji where it lacks it ("☺️" in Calibri, "❤️"): U+FE0E asks every
    // renderer for that text glyph. A keycap with U+FE0F is a keycap run of its own (#606) and keeps it. LibreOffice was
    // not measured and keeps U+FE0F.
    test("writes U+FE0F after a character the face has as U+FE0E on the PowerPoint target only", () => {
        const texts = (target: "powerpoint" | "libreoffice", fontFace: string, fonts = FONTS) =>
            normalizeText([{ text: "x1\uFE0F\u20E3x \u263A\uFE0F 2\u20E3 \u2764\uFE0F" }], { fontFace, fontSize: 14 }, target, fonts)
                .paragraphs.flatMap(paragraph => paragraph.runs.map(run => run.text))
                .join("");
        const unknown: FontMetricsLookup = Object.assign(() => UNKNOWN, { glyphAdvances: () => UNKNOWN });

        expect(texts("powerpoint", "Arial")).toBe("x1\uFE0F\u20E3x \u263A\uFE0E 2\u20E3 \u2764\uFE0F");
        expect(texts("powerpoint", "Times New Roman")).toBe("x1\uFE0F\u20E3x \u263A\uFE0F 2\u20E3 \u2764\uFE0F");
        // A face whose characters are not known: none is taken as the face's.
        expect(texts("powerpoint", "Arial", unknown)).toBe("x1\uFE0F\u20E3x \u263A\uFE0F 2\u20E3 \u2764\uFE0F");
        expect(texts("libreoffice", "Arial")).toBe("x1\uFE0F\u20E3x \u263A\uFE0F 2\u20E3 \u2764\uFE0F");
    });

    test("leaves the text whole when a face's characters are unknown, and on the LibreOffice target", () => {
        const unknown: FontMetricsLookup = Object.assign(() => UNKNOWN, { glyphAdvances: () => UNKNOWN });

        expect(fallbackSegments("够这", "Arial", false, false, "en-US", "powerpoint", unknown)).toEqual([{ text: "够这", fallbackFaces: fallbackChain("Arial", "en-US", "powerpoint") }]);
        expect(fallbackSegments("够这", "Arial", false, false, "en-US", "libreoffice", FONTS)).toEqual([{ text: "够这", fallbackFaces: fallbackChain("Arial", "en-US", "libreoffice") }]);
    });

    test("cuts a run into one run a stretch, the first keeping its soft break", () => {
        const runs = (input: PptxGenJS.TextProps[]) => normalizeText(input, { fontFace: "Arial", fontSize: 14 }, "powerpoint", FONTS).paragraphs.flatMap(paragraph => paragraph.runs.map(run => [run.text, run.fallbackFaces?.[0], run.softBreakBefore]));

        expect(runs([{ text: "a" }, { text: "够是", options: { softBreakBefore: true } }])).toEqual([
            ["a", "Cambria Math", false],
            ["够", "Cambria Math", true],
            ["是", "Yu Gothic", false],
        ]);
    });

    // Measured in PowerPoint's PDF export of a synthetic deck (#403): "这"|"是" in two runs of identical options is all
    // Microsoft JhengHei; a run in another colour or weight, or after a soft break, starts 是 over in MS Gothic.
    test("carries the held East Asian face into the next run when their options are identical", () => {
        const firstFaces = (input: PptxGenJS.TextProps[]) => normalizeText(input, { fontFace: "Arial", fontSize: 14 }, "powerpoint", FONTS).paragraphs.flatMap(paragraph => paragraph.runs.map(run => [run.text, run.fallbackFaces?.[0]]));

        expect(firstFaces([{ text: "这" }, { text: "是" }, { text: "是" }])).toEqual([
            ["这", "Cambria Math"],
            ["是", "Microsoft JhengHei"],
            ["是", "Microsoft JhengHei"],
        ]);
        expect(firstFaces([{ text: "这" }, { text: "是", options: { color: "C00000" } }])).toEqual([
            ["这", "Cambria Math"],
            ["是", "Cambria Math"],
        ]);
        expect(firstFaces([{ text: "这" }, { text: "是", options: { bold: true } }])).toEqual([
            ["这", "Cambria Math"],
            ["是", "Cambria Math"],
        ]);
        expect(firstFaces([{ text: "这" }, { text: "是", options: { softBreakBefore: true } }])).toEqual([
            ["这", "Cambria Math"],
            ["是", "Cambria Math"],
        ]);
    });

    // Measured in PowerPoint's PDF export of a synthetic deck (#721): a wrapped line's first East Asian character is picked
    // again as after a space, from the first linked face that has it, and the characters after it stay in that face while
    // it has them, in kana, full-width brackets, Hangul and across runs of identical options alike.
    test("lists, for each character a line could start at, the faces PowerPoint picks there where they differ from the held ones", () => {
        const starts = (input: string | PptxGenJS.TextProps[], target: "libreoffice" | "powerpoint" = "powerpoint") => normalizeText(input, { fontFace: "Arial", fontSize: 14 }, target, FONTS).paragraphs.map(paragraph => paragraph.lineStartFaces);

        // 是 after 这 stays in Microsoft JhengHei; from a line start it is MS Gothic up to the next 这, which MS Gothic lacks.
        expect(starts("这是是这是")).toEqual([
            [
                { start: 1, faces: [{ face: "MS Gothic", length: 2 }] },
                { start: 2, faces: [{ face: "MS Gothic", length: 1 }] },
                { start: 4, faces: [{ face: "MS Gothic", length: 1 }] },
            ],
        ]);
        // MS Gothic lacks 够, so it is picked again from Yu Gothic, which keeps the next 是.
        expect(starts("这是够是这")).toEqual([
            [
                {
                    start: 1,
                    faces: [
                        { face: "MS Gothic", length: 1 },
                        { face: "Yu Gothic", length: 2 },
                    ],
                },
                { start: 2, faces: [{ face: "Yu Gothic", length: 2 }] },
                { start: 3, faces: [{ face: "MS Gothic", length: 1 }] },
            ],
        ]);
        // Offsets count the code points of the paragraph's runs, across runs of identical options.
        expect(starts([{ text: "这是" }, { text: "是这" }])).toEqual([
            [
                { start: 1, faces: [{ face: "MS Gothic", length: 2 }] },
                { start: 2, faces: [{ face: "MS Gothic", length: 1 }] },
            ],
        ]);
        // A run in another colour, a space or Latin text starts the face over already, so a line start there changes nothing.
        expect(starts([{ text: "这" }, { text: "是", options: { color: "C00000" } }])).toEqual([undefined]);
        expect(starts("这 是x是")).toEqual([undefined]);
        // LibreOffice holds no face.
        expect(starts("这是是这是", "libreoffice")).toEqual([undefined]);
    });

    // Measured against PowerPoint's PDF export of synthetic decks (#825): in an eaVert box the 是 a wrapped line starts
    // in MS Gothic lies where MS Gothic's own win metrics put it, not where those of its run's Microsoft JhengHei do.
    test("shifts an eaVert line start's face from its run's place by the two faces' win metrics", () => {
        // Synthetic metrics of 1000 units: the run's face tall, with a shorter vertical ascent; the line start's face square.
        const metrics: Readonly<Record<string, { unitsPerEm: number; winAscent: number; winDescent: number; line?: { ascent: number; descent: number } }>> = {
            Arial: { unitsPerEm: 1000, winAscent: 900, winDescent: 200 },
            "Microsoft JhengHei": { unitsPerEm: 1000, winAscent: 1100, winDescent: 250, line: { ascent: 880, descent: 120 } },
            "MS Gothic": { unitsPerEm: 1000, winAscent: 860, winDescent: 140 },
        };
        const fonts: FontMetricsLookup = Object.assign(
            (face: string) => {
                const found = metrics[face];

                return found ? ({ kind: "metrics", metrics: found } as const) : UNKNOWN;
            },
            { glyphAdvances: FONTS.glyphAdvances },
        );
        const starts = (vert: "eaVert" | undefined, target: "libreoffice" | "powerpoint" = "powerpoint") => normalizeText("这是这", { fontFace: "Arial", fontSize: 24, vert }, target, fonts).paragraphs[0]?.lineStartFaces;
        const size = pointsToPixels(pt(24));

        const [entry] = starts("eaVert") ?? [];
        const [face] = entry?.faces ?? [];

        expect(entry?.start).toBe(1);
        expect(face?.face).toBe("MS Gothic");
        expect(face?.shift?.x).toBeCloseTo(0.24 * size, 9);
        expect(face?.shift?.y).toBeCloseTo(-0.22 * size, 9);
        // Horizontal text, and LibreOffice, keep the run's place.
        expect(starts(undefined)?.[0]?.faces[0]?.shift).toBeUndefined();
        expect(starts("eaVert", "libreoffice")).toBeUndefined();
    });
});

// Measured in LibreOffice 26.2's PDF export in the visual image (RENDERING_TARGETS.libreoffice.genericFallback, #289).
describe("the LibreOffice target's fallback faces", () => {
    test("follows the run face's generic family: sans-serif, serif or monospace", () => {
        expect(fallbackChain("Arial", "en-US", "libreoffice")).toEqual(["DejaVu Sans", "Noto Sans CJK SC"]);
        expect(fallbackChain("Segoe UI", "en-US", "libreoffice")).toEqual(["DejaVu Sans", "Noto Sans CJK SC"]);
        expect(fallbackChain("Times New Roman", "en-US", "libreoffice")).toEqual(["DejaVu Serif", "DejaVu Sans", "Noto Serif CJK SC"]);
        expect(fallbackChain("CAMBRIA", "en-US", "libreoffice")).toEqual(["DejaVu Serif", "DejaVu Sans", "Noto Serif CJK SC"]);
        expect(fallbackChain("Courier New", "en-US", "libreoffice")).toEqual(["DejaVu Sans Mono", "DejaVu Sans", "Noto Sans Mono CJK SC"]);
        // A face of the chain is left out of it.
        expect(fallbackChain("DejaVu Serif", "en-US", "libreoffice")).toEqual(["DejaVu Sans", "Noto Serif CJK SC"]);
    });

    test("takes the East Asian face's region from the run's language, its tag then its primary subtag", () => {
        const region = (language: string) => fallbackChain("Arial", language, "libreoffice").at(-1);

        expect([region("zh-CN"), region("zh-Hans"), region("fr-FR")]).toEqual(["Noto Sans CJK SC", "Noto Sans CJK SC", "Noto Sans CJK SC"]);
        expect([region("ZH-tw"), region("zh-Hant-TW")]).toEqual(["Noto Sans CJK TC", "Noto Sans CJK TC"]);
        expect([region("zh"), region("zh-HK"), region("zh-MO"), region("zh-SG"), region("zh-Hant"), region("yue-HK")]).toEqual(Array(6).fill("Noto Sans CJK HK"));
        expect([region("ja"), region("ja-JP"), region("ko"), region("ko-KR"), region("ko-KP")]).toEqual(["Noto Sans CJK JP", "Noto Sans CJK JP", "Noto Sans CJK KR", "Noto Sans CJK KR", "Noto Sans CJK KR"]);
        // A tag named like an Object.prototype member is just another language.
        expect(region("constructor")).toBe("Noto Sans CJK SC");
        // The HK face is the sans-serif one in every family.
        expect([fallbackChain("Times New Roman", "zh-HK", "libreoffice").at(-1), fallbackChain("Consolas", "zh", "libreoffice").at(-1), fallbackChain("Georgia", "zh-TW", "libreoffice").at(-1)]).toEqual([
            "Noto Sans CJK HK",
            "Noto Sans CJK HK",
            "Noto Serif CJK TC",
        ]);
    });

    test("writes the chain and draws U+2011 as U+2010 on every run", () => {
        const runs = normalizeText([{ text: "lorem‑ipsum 1ᵉʳ" }, { text: "这", options: { fontFace: "Georgia", lang: "ja-JP" } }], { fontFace: "Arial", fontSize: 14 }, "libreoffice").paragraphs.flatMap(paragraph =>
            paragraph.runs.map(run => [run.text, run.fallbackFaces, run.nonBreakingHyphen]),
        );

        expect(runs).toEqual([
            ["lorem‑ipsum 1ᵉʳ", ["DejaVu Sans", "Noto Sans CJK SC"], "hyphen"],
            ["这", ["DejaVu Serif", "DejaVu Sans", "Noto Serif CJK JP"], undefined],
        ]);
    });

    // ❤ ✔ ⚠ ☀ ♠, which DejaVu Sans has, are drawn from Noto Color Emoji in Arial, Calibri and Times New Roman.
    test("cuts the run around each emoji, whose stretch lists Noto Color Emoji first, and looks up no face", () => {
        const unknown: FontMetricsLookup = Object.assign(() => UNKNOWN, {
            glyphAdvances: () => {
                throw new Error("looked up");
            },
        });
        const chain = ["DejaVu Sans", "Noto Sans CJK SC"];
        const emoji = ["Noto Color Emoji", ...chain];

        expect(fallbackSegments("a❤✔b 😀👍🏽 c", "Arial", false, false, "en-US", "libreoffice", unknown)).toEqual([
            { text: "a", fallbackFaces: chain },
            { text: "❤✔", fallbackFaces: emoji },
            { text: "b ", fallbackFaces: chain },
            { text: "😀👍🏽", fallbackFaces: emoji },
            { text: " c", fallbackFaces: chain },
        ]);
        expect(fallbackSegments("", "Arial", false, false, "en-US", "libreoffice", unknown)).toEqual([{ text: "", fallbackFaces: chain }]);
    });
});
