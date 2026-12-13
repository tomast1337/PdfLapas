import type { NormalizedLineStartFaces, NormalizedTextRun } from "@pdflapas/model";
import type { FontMetricsLookup, GlyphAdvancesResult } from "#src/defaults";
import { RENDERING_TARGETS, type RenderingTarget } from "#src/target/index";
import { BREAK_MARKER } from "./advanceGrid";

/** A stretch of a run's text and the faces a character its face lacks is drawn in, first to last. */
export type FallbackSegment = {
    readonly text: string;
    readonly fallbackFaces: readonly string[];
};

/** The East Asian face the last character of a run was drawn in, which the next run of identical options keeps. */
export type FallbackHold = { face: string | undefined };

// Han, kana, bopomofo and Hangul, the CJK symbols, punctuation and compatibility blocks, and the full- and half-width
// forms: what PowerPoint draws from the East Asian faces it links to the run's face (eastAsianFallback).
const EAST_ASIAN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}\p{Script=Hangul}　-㏿︰-﹏＀-￯]/u;
// An emoji: a pictograph, or a flag of two regional indicators.
const PICTOGRAPHIC = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
// An emoji whose default presentation is emoji (😀 ⭐ ✅, a flag): the only ones PowerPoint takes from emojiFace.
const EMOJI_PRESENTATION = /^[\p{Emoji_Presentation}\p{Regional_Indicator}]/u;
// A variation selector or keycap mark stays with its emoji, as a renderer draws them.
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });
// A character of the Miscellaneous Symbols block (☺ ♥ ♀ ♪), which PowerPoint draws in `miscSymbolFace` when the face lacks it.
const MISC_SYMBOL = /^[\u2600-\u26FF]/u;
// An enclosing mark (U+20E3 COMBINING ENCLOSING KEYCAP, U+20DD), which PowerPoint draws apart from its base without U+FE0F.
const ENCLOSING_MARK = /^\p{Me}/u;

// East Asian characters PowerPoint draws from its chain, not its East Asian faces, when the run's face lacks them: ㉄
// (U+3244), which only Yu Gothic among those faces holds, is drawn in Segoe UI Symbol, measured against its PDF export
// of synthetic decks (MS Gothic, Arial, Times New Roman and Calibri runs; Yu Gothic runs draw their own, #947).
// shortcut: one character of the Enclosed CJK Letters and Months block measured; add others when a deck shows them.
const CHAIN_EAST_ASIAN = /^\u3244/u;

/** Whether `character` is one PowerPoint draws from its East Asian faces when the run's face lacks it. */
export function isEastAsian(character: string): boolean {
    return EAST_ASIAN.test(character);
}

/** Whether a `segment` the run's face lacks keeps the East Asian face of the one before it (fallbackSegments). */
function holdsEastAsianFace(segment: string): boolean {
    return isEastAsian(segment) && !CHAIN_EAST_ASIAN.test(segment);
}

/** The target's East Asian faces for a run in `fontFace` (eastAsianFallback). */
function eastAsianFaces(fontFace: string, target: RenderingTarget): readonly string[] {
    const { byFace, otherFaces } = RENDERING_TARGETS[target].eastAsianFallback;
    const face = fontFace.toLowerCase();

    // Own keys only: a face named like an Object.prototype member is just another face.
    return (Object.hasOwn(byFace, face) ? byFace[face] : undefined) ?? otherFaces;
}

/**
 * The target's chain for a run in `fontFace` and `language`: `fallbackFaces`, then its generic family's faces
 * (`genericFallback`), then its East Asian faces, without `fontFace`.
 */
export function fallbackChain(fontFace: string, language: string, target: RenderingTarget): readonly string[] {
    const face = fontFace.toLowerCase();
    const { fallbackFaces, genericFallback } = RENDERING_TARGETS[target];
    const chain = [...fallbackFaces];

    if (genericFallback !== undefined) {
        const { serif, monospace, faces, eastAsianFace, regionByLanguage, otherRegion, sansSerifRegions } = genericFallback;
        const family = serif.has(face) ? "serif" : monospace.has(face) ? "monospace" : "sans-serif";
        const tag = language.toLowerCase();
        const primary = tag.split("-")[0] ?? tag;
        // Own keys only: a tag named like an Object.prototype member is just another language.
        const region = (Object.hasOwn(regionByLanguage, tag) ? regionByLanguage[tag] : undefined) ?? (Object.hasOwn(regionByLanguage, primary) ? regionByLanguage[primary] : undefined) ?? otherRegion;

        chain.push(...faces[family], `${eastAsianFace[sansSerifRegions.has(region) ? "sans-serif" : family]} ${region}`);
    }

    chain.push(...eastAsianFaces(fontFace, target));

    return chain.filter((value, index, all) => value.toLowerCase() !== face && all.indexOf(value) === index);
}

/**
 * `text` cut where PowerPoint draws a character the run's face lacks in another face than the chain's first that has
 * it, each stretch with its chain reordered so a renderer that takes the first face with the character does the same.
 * Measured against PowerPoint's PDF export of a synthetic deck (RENDERING_TARGETS.powerpoint.eastAsianFallback): an
 * East Asian character keeps the face the one before it was drawn in while that face has it; a space, a character of
 * the run's face or any other character ends that. `hold` carries that face in from the run before and out to the
 * next: the caller clears it between runs whose options differ, as PowerPoint starts over at a change of colour or
 * weight but carries the face into a run of identical options ("这"|"是" both Microsoft JhengHei). An emoji the run's
 * face lacks takes `emojiFace` when it has it and its default presentation is emoji (😀 ⭐ ✅, a flag); one whose
 * default is text (☺ ♥ ♠) follows the chain, save that one of the Miscellaneous Symbols block takes `miscSymbolFace`
 * when it has it, and one the face has stays in the face: in the same export they are laid out at the face's advances
 * (☺ 1.021em in Arial and Times New Roman, 0.6em in Courier New) or, in Calibri, which lacks ☺ ♥ ♠, at Segoe UI
 * Symbol's (1, 0.685 and 0.685em), not Arial's, though Arial is the chain's first with them, never at Segoe UI Emoji's
 * 1.373em, and drawn black; ↕ and ⏏ follow the chain (target/powerpoint.ts). An enclosing mark after a character the
 * face has, without U+FE0F ("2⃣", "a⃝"), is cut from that character into a stretch of its own: PowerPoint draws 2 in
 * the face and U+20E3 at no advance, in the face where it has it (Segoe UI) and from the chain where it lacks it
 * (Segoe UI Symbol), where a renderer given the whole cluster draws a face's composed keycap (Segoe UI's `ccmp`).
 * shortcut: Chromium shapes neighbouring runs of one font together; the mark's run in the face that has it (Segoe UI)
 * stays apart from its base only because their `letter-spacing` differs on the advance grid; give the run something
 * of its own to split on if a deck shows a composed keycap.
 * One stretch with the plain chain when every character takes the chain's first, or a face's characters are unknown.
 * The held face goes on across a wrap here; where a line starts, the target may pick again (lineStartFaces).
 * `holds` false picks each East Asian character afresh, as such a target does where every character starts a line
 * (stacked columns, see normalize/text.ts).
 * A keycap with U+FE0F ("1️⃣") stays whole in the run's face; on a target with `selectsFaceText` its U+FE0F
 * becomes U+FE0E after this (normalize/text.ts), so a renderer draws the outline, not a colour emoji (#588).
 * With `genericFallback` (LibreOffice), no face's characters are looked up: `text` is cut around each emoji, whose
 * stretch lists `genericFallback.emojiFace` first.
 */
export function fallbackSegments(text: string, fontFace: string, bold: boolean, italic: boolean, language: string, target: RenderingTarget, fontMetrics: FontMetricsLookup, hold: FallbackHold = { face: undefined }, holds = true): FallbackSegment[] {
    const chain = fallbackChain(fontFace, language, target);
    const { emojiFace, miscSymbolFace, genericFallback } = RENDERING_TARGETS[target];
    const lookup = fontMetrics.glyphAdvances;
    const heldBefore = hold.face;

    // Nothing is held after a run whose faces are not looked up.
    hold.face = undefined;

    // Without an emoji every grapheme below takes `chain`: one stretch, without segmenting the text.
    if (genericFallback !== undefined && !PICTOGRAPHIC.test(text)) {
        return [{ text, fallbackFaces: chain }];
    }

    if (genericFallback !== undefined) {
        const emojiChain = [genericFallback.emojiFace, ...chain.filter(face => face !== genericFallback.emojiFace)];
        const stretches: { text: string; fallbackFaces: readonly string[] }[] = [];

        for (const { segment } of GRAPHEMES.segment(text)) {
            const fallbackFaces = PICTOGRAPHIC.test(segment) ? emojiChain : chain;
            const last = stretches.at(-1);

            if (last?.fallbackFaces === fallbackFaces) {
                last.text += segment;
            } else {
                stretches.push({ text: segment, fallbackFaces });
            }
        }

        // An empty text keeps its one run.
        return stretches.length ? stretches : [{ text, fallbackFaces: chain }];
    }

    if (lookup === undefined || !chain.length) {
        return [{ text, fallbackFaces: chain }];
    }

    const ownFont = lookup(fontFace, bold, italic);

    if (ownFont.kind === "unknown") {
        return [{ text, fallbackFaces: chain }];
    }

    const own = ownFont.advances;
    // Each face's characters, looked up once for the run.
    const characters = new Map<string, GlyphAdvancesResult>();
    const has = (face: string, codePoint: number) => {
        let font = characters.get(face);

        if (font === undefined) {
            font = lookup(face, bold, italic);
            characters.set(face, font);
        }

        return font.kind === "advances" && font.advances.advances.has(codePoint);
    };
    const eastAsian = eastAsianFaces(fontFace, target).filter(face => chain.includes(face));
    const segments: { text: string; first: string | undefined; cut: boolean }[] = [];
    let held = heldBefore;

    // Each grapheme, with an enclosing mark after a character the face has, without U+FE0F, cut off (`cut`).
    const graphemes: { segment: string; cut: boolean }[] = [];

    for (const { segment } of GRAPHEMES.segment(text)) {
        const codePoints = [...segment];
        const markAt = segment.includes("\uFE0F") || !own.advances.has(segment.codePointAt(0) ?? 0) ? -1 : codePoints.findIndex(character => ENCLOSING_MARK.test(character));

        if (markAt > 0) {
            graphemes.push({ segment: codePoints.slice(0, markAt).join(""), cut: false }, { segment: codePoints.slice(markAt).join(""), cut: true });
        } else {
            graphemes.push({ segment, cut: false });
        }
    }

    for (const { segment, cut } of graphemes) {
        const codePoint = segment.codePointAt(0) ?? 0;
        const missing = !own.advances.has(codePoint);
        const natural = missing ? chain.find(face => has(face, codePoint)) : undefined;
        const emoji = missing && emojiFace !== undefined && EMOJI_PRESENTATION.test(segment) && has(emojiFace, codePoint);
        const symbol = missing && !emoji && miscSymbolFace !== undefined && MISC_SYMBOL.test(segment) && has(miscSymbolFace, codePoint);
        const sticky = missing && !emoji && holdsEastAsianFace(segment);
        const first = emoji ? emojiFace : symbol ? miscSymbolFace : sticky ? ((held && has(held, codePoint) ? held : eastAsian.find(face => has(face, codePoint))) ?? natural) : natural;

        held = sticky && holds ? first : undefined;
        // The chain's own first needs no stretch of its own, save for a cut mark, which a renderer would draw with its base,
        // so it joins no neighbour, and save where nothing is held: each face a stretch, so a stacked run's cells are in
        // the face it is drawn in (normalize/text.ts stackedFace).
        const key = first === natural && !cut && (holds || !missing) ? undefined : first;
        const last = segments.at(-1);

        if (last && last.first === key && !cut && !last.cut) {
            last.text += segment;
        } else {
            segments.push({ text: segment, first: key, cut });
        }
    }

    hold.face = held;

    if (segments.every(({ first, cut }) => first === undefined && !cut)) {
        return [{ text, fallbackFaces: chain }];
    }

    return segments.map(({ text: piece, first }) => ({ text: piece, fallbackFaces: first === undefined ? chain : [first, ...chain.filter(face => face !== first)] }));
}

/**
 * Where a line start changes the faces of a paragraph's `runs` (after every change to their text) on a target that
 * picks the East Asian face again at each line start (`picksFallbackAtLineStart`): for each code point a line can start
 * at, the faces from there on while they differ from the ones the runs draw. Measured against PowerPoint's PDF export
 * of a synthetic deck (Arial 20pt, "这是这是这是这是这是这是" five to a line): each line starts over as after a space,
 * its first East Asian character in the first East Asian face that has it, then holds that face as fallbackSegments
 * does, so the second line's 是 is MS Gothic and the rest Microsoft JhengHei, where the held face would draw it all in
 * Microsoft JhengHei. Once a line's face is the drawn one again, the rest of it is drawn alike. `chained[i]`: run `i`
 * goes on with the face held at the end of run `i - 1` (fallbackSegments's `hold`). A break marker holds nothing and
 * keeps the face held. A keycap run counts no code point.
 */
export function lineStartFaces(
    runs: readonly Pick<NormalizedTextRun, "text" | "fontFace" | "bold" | "italic" | "fallbackFaces" | "keycap" | "language">[],
    chained: readonly boolean[],
    target: RenderingTarget,
    fontMetrics: FontMetricsLookup,
): NormalizedLineStartFaces[] {
    const { emojiFace, picksFallbackAtLineStart } = RENDERING_TARGETS[target];
    const lookup = fontMetrics.glyphAdvances;
    const entries: NormalizedLineStartFaces[] = [];

    if (!picksFallbackAtLineStart || lookup === undefined) {
        return entries;
    }

    // Each face's characters by weight and style, looked up once for the paragraph.
    const fonts = new Map<string, GlyphAdvancesResult>();
    const has = (face: string, bold: boolean, italic: boolean, codePoint: number) => {
        const key = `${bold ? "b" : ""}${italic ? "i" : ""}|${face}`;
        let font = fonts.get(key);

        if (font === undefined) {
            font = lookup(face, bold, italic);
            fonts.set(key, font);
        }

        return font.kind === "advances" && font.advances.advances.has(codePoint);
    };
    // The lines started so far whose faces still differ from the drawn ones: the face each holds, and its faces.
    let open: { held: string; faces: { face: string; length: number }[] }[] = [];
    let offset = 0;

    for (const [index, run] of runs.entries()) {
        if (!chained[index]) {
            open = [];
        }

        if (run.keycap) {
            open = [];
            continue;
        }

        const { fontFace, bold, italic } = run;
        const chain = fallbackChain(fontFace, run.language, target);
        const eastAsian = eastAsianFaces(fontFace, target).filter(face => chain.includes(face));
        const drawnFaces = [fontFace, ...(run.fallbackFaces ?? [])];

        for (const { segment } of GRAPHEMES.segment(run.text)) {
            const length = [...segment].length;
            const codePoint = segment.codePointAt(0) ?? 0;

            if (BREAK_MARKER.test(segment)) {
                for (const line of open) {
                    const last = line.faces.at(-1);

                    if (last) {
                        last.length += length;
                    }
                }

                offset += length;
                continue;
            }

            const missing = !has(fontFace, bold, italic, codePoint);
            const emoji = missing && emojiFace !== undefined && EMOJI_PRESENTATION.test(segment) && has(emojiFace, bold, italic, codePoint);

            // A character of the face, an emoji or any other but an East Asian one holds no face (fallbackSegments).
            if (!missing || emoji || !holdsEastAsianFace(segment)) {
                open = [];
                offset += length;
                continue;
            }

            const drawn = drawnFaces.find(face => has(face, bold, italic, codePoint));
            const fresh = eastAsian.find(face => has(face, bold, italic, codePoint)) ?? chain.find(face => has(face, bold, italic, codePoint));
            const stillOpen: typeof open = [];

            for (const line of open) {
                const face = has(line.held, bold, italic, codePoint) ? line.held : fresh;

                if (face === undefined || face === drawn) {
                    continue;
                }

                const last = line.faces.at(-1);

                if (last?.face === face) {
                    last.length += length;
                } else {
                    line.faces.push({ face, length });
                }

                line.held = face;
                stillOpen.push(line);
            }

            if (fresh !== undefined && fresh !== drawn) {
                const line = { held: fresh, faces: [{ face: fresh, length }] };

                entries.push({ start: offset, faces: line.faces });
                stillOpen.push(line);
            }

            open = stillOpen;
            offset += length;
        }
    }

    return entries;
}
