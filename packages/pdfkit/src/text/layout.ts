// Text box layout: breaks each paragraph into lines and places every piece of text on them. The line boxes are the
// profile's, not the fonts': every line is `line-height` tall with its baseline `data-line-baseline` below its top (the
// last line at `data-mark-baseline`, a line before a soft break at `data-break-baseline`), as pdf-core's `stack_lines`
// draws them, so only the breaks and the x positions are measured here.
import { BREAK_UNITS_PER_PX, MAX_LINE_START_RELAYOUTS } from "@pdflapas/model";
import bidiFactory from "bidi-js";
import type { Face } from "#src/fonts";
import { breakOpportunities } from "#src/lineBreak";
import type { Bullet, Extent, Run, TextBox } from "./read";
import { type Features, features, type Shaper } from "./shaper";

/** A piece of one run in one face, on one line. `x` is from the content box's left edge. */
export type Fragment = {
    readonly run: Run;
    readonly face: Face;
    readonly text: string;
    readonly size: number;
    readonly features: Features;
    readonly x: number;
    readonly width: number;
    /** Where its glyphs sit off its pen and the line's baseline, px along the line and down across it. */
    readonly glyphsAt: Offset;
    /** Where its underline, strike and highlight band sit, the same way. */
    readonly decorationAt: Offset;
    /** Its East Asian characters stand upright on the turned line (eaVert, mongolianVert). */
    readonly upright: boolean;
};

export type Offset = { readonly along: number; readonly down: number };

export type Line = {
    readonly fragments: readonly Fragment[];
    /** Line top and baseline, from the content box's top before the vertical anchor. */
    readonly top: number;
    readonly height: number;
    readonly baseline: number;
    /** On a left-to-right line the text wraps after, where its last glyph but the spaces hanging past it ends, as `x`. */
    readonly wrapInkEnd?: number;
};

export type PlacedBullet = {
    readonly bullet: Bullet;
    readonly face: Face;
    readonly size: number;
    readonly x: number;
    readonly baseline: number;
};

export type BoxLayout = {
    readonly lines: readonly Line[];
    readonly bullets: readonly PlacedBullet[];
    readonly width: number;
    readonly height: number;
    /** Whether a paragraph's tabs ran past MAX_TAB_REBREAK_BYTES of filling lines again: the last ones stay measured on their old lines. */
    readonly tabsCapped: boolean;
    /**
     * Stacked in columns (columns.ts): the underline bands down each column. Each line is then one upright character,
     * laid out in the box's own frame, not its turned one.
     */
    readonly columns?: readonly ColumnUnderlines[];
};

/** One column's underline bands, each a run's from `start` to `end` down it, below `at` across (the left side of its widest underlined character's advance); the line-band ones take `holder`'s band. */
export type ColumnUnderlines = {
    readonly at: number;
    readonly bands: readonly { readonly run: Run; readonly face: Face; readonly size: number; readonly start: number; readonly end: number }[];
    readonly holder: number;
};

/** UAX #9 (bidi-js): built once and never written, its tables are a module constant. */
const BIDI = bidiFactory();
/** Letters of the right-to-left scripts (Hebrew, Arabic, Syriac, Thaana, NKo, …, and their presentation forms). */
const RTL_LETTER = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
/** Characters that take part in breaking but draw nothing: U+200B (an empty run's text) and U+2060 (the profile's no-break). */
const INVISIBLE: ReadonlySet<string> = new Set(["\u200B", "\u2060"]);
const TAB = "\t";

/**
 * What `text-orientation: mixed` stands upright, as pdf-core's `is_east_asian` (normalize/fallback.ts `isEastAsian`): Han,
 * kana, bopomofo, Hangul, the CJK symbols and compatibility blocks and the full- and half-width forms.
 */
export const EAST_ASIAN = /[\u1100-\u11FF\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF\u{20000}-\u{3FFFF}]/u;

/** Variation selectors, which stay with the character before them. */
const VARIATION_SELECTOR = /[\uFE00-\uFE0F]/;
/** Slack for float noise when a line's measured width equals its box. */
const FIT_EPSILON = 0.01;
/**
 * The widest line `available` px holds: the width floored to the profile's break unit plus one unit, as Chromium and
 * pdf-core test a line (docs/HTML_PROFILE.md), so a line PowerPoint wraps 0.005pt past its box wraps here too (#395).
 */
// FIT_EPSILON of a unit absorbs the float noise of a width on the grid.
const fitLimit = (available: number) => (Math.floor(available * BREAK_UNITS_PER_PX + FIT_EPSILON) + 1) / BREAK_UNITS_PER_PX;
/** A tab that ends text on a stop sits on it: positions this many px before a stop count as on it (pdf-core's ON_STOP). */
const ON_STOP = 0.01;

/** A measured piece before it is placed: one run, one face, no break opportunity inside. */
type Piece = {
    readonly run: Run;
    readonly face: Face;
    readonly text: string;
    readonly size: number;
    readonly features: Features;
    readonly width: number;
    /** Width without trailing spaces, which hang past the line end in `pre-wrap`. */
    readonly inkWidth: number;
    readonly tab: boolean;
    readonly spaces: number;
    /**
     * Where its first character is in the paragraph's runs' text. Each character's is `start` plus its index only in a
     * paragraph with line start faces, whose pieces end at each U+200B and U+2060 they leave out.
     */
    readonly start: number;
    /** Its characters' UAX #9 embedding level: a piece holds one level, a tab its paragraph's. */
    readonly level: number;
    /** A line start face's shift past its run's place, px right and down (data-line-start-faces). */
    readonly shift?: { readonly x: number; readonly y: number };
};

/** The text a tab aligns on a right, center or decimal stop: its width and how far into it the first '.' is. */
type Aligned = { readonly width: number; readonly dot?: number };

/**
 * Text that tab placement may fill into lines again, summed over its refills, per chunk: pdf-core's
 * MAX_TAB_REBREAK_BYTES (crates/pdf-core/src/text/tabs.rs), so a hostile paragraph with many tabs stays bounded.
 */
export const MAX_TAB_REBREAK_BYTES = 1 << 20;

/** A word: the pieces between two break opportunities. */
type Word = Piece[];

/** The width of `word` up to its last ink: its trailing spaces hang. */
function wordInkWidth(word: Word): number {
    const last = word.findLastIndex(piece => piece.inkWidth > 0 || piece.tab);
    let sum = 0;

    for (const [index, piece] of word.slice(0, last + 1).entries()) {
        sum += index === last ? piece.inkWidth : piece.width;
    }

    return sum;
}

type LineDraft = {
    pieces: { piece: Piece; x: number }[];
    width: number;
    inkWidth: number;
};

/** Lays out the box's paragraphs in a content box `innerWidth` wide. */
export function layoutText(box: TextBox, innerWidth: number, shaper: Shaper, missing: (run: Run) => void): BoxLayout {
    const lines: Line[] = [];
    const bullets: PlacedBullet[] = [];
    let y = 0;
    let width = 0;
    let tabsCapped = false;
    const upright = box.direction === "eastAsianVertical" || box.direction === "mongolianVertical";
    // An eaVert or mongolianVert box with East Asian text lays its lines on Chromium's central baseline, the line's middle:
    // each run's baseline (ascent - descent) / 2 of the first face of its stack before it, moved across by its `left` and
    // along by its `top` (pdf-core's layout_text).
    const central = upright && box.paragraphs.some(paragraph => paragraph.runs.some(run => EAST_ASIAN.test(run.text)));

    // Every line of a turned or stacked box on the paragraph's baseline, as pdf-core's stack_lines keeps it.
    const oneBaseline = box.direction !== "horizontal" || box.stacked;

    for (const given of box.paragraphs) {
        // `stacked`: every character on a line of its own (a variation selector stays with the one before it), as
        // pdf-core's stack_break puts a line break before each.
        // shortcut: breaks between code points, not grapheme clusters, as pdf-core; segment them when a deck stacks them.
        let paragraph = given;

        if (box.stacked) {
            const runs: Run[] = [];

            for (const run of given.runs) {
                for (const character of run.text) {
                    const last = runs.at(-1);

                    // An empty run's U+200B and a no-break's U+2060 take no line.
                    if (INVISIBLE.has(character)) {
                        continue;
                    }

                    if (VARIATION_SELECTOR.test(character) && last) {
                        runs.splice(-1, 1, { ...last, text: last.text + character });
                    } else {
                        runs.push({ ...run, text: character, softBreakBefore: runs.length > 0 });
                    }
                }
            }

            paragraph = { ...given, runs: runs.length ? runs : given.runs };
        }

        y += paragraph.spaceBefore;
        const lineHeight = paragraph.lineHeight;
        const firstStart = paragraph.indent + (paragraph.bullet ? 0 : paragraph.textIndent);
        const tracked = paragraph.lineStartFaces.size > 0;
        // The UAX #9 embedding level of each UTF-16 unit of the runs' text (bidi-js), when it holds right-to-left text or
        // runs right to left; else every character is at level 0.
        const paragraphText = paragraph.runs.map(run => run.text).join("");
        const base = paragraph.rtl ? 1 : 0;
        const levels = paragraph.rtl || RTL_LETTER.test(paragraphText) ? BIDI.getEmbeddingLevels(paragraphText, paragraph.rtl ? "rtl" : "ltr").levels : undefined;
        const chunks: Run[][] = [];

        for (const [index, run] of paragraph.runs.entries()) {
            if (index === 0 || run.softBreakBefore) {
                chunks.push([]);
            }

            chunks.at(-1)?.push(run);
        }

        if (!chunks.length) {
            chunks.push([]);
        }

        const firstLine = lines.length;
        const top = y;
        const widthBefore = width;
        const tabsCappedBefore: boolean = tabsCapped;
        // The stretches of the runs' text drawn with a line start's faces (data-line-start-faces), from where the last
        // layout started its lines: a face can move a later break, so the paragraph is laid out again until its line
        // starts ask for the faces it was laid out with, at most MAX_LINE_START_RELAYOUTS times.
        let startFaces: { from: number; to: number; face: string; shift?: { x: number; y: number }; extent?: Extent }[] = [];

        for (let relayout = 0; ; relayout++) {
            lines.length = firstLine;
            y = top;
            width = widthBefore;
            tabsCapped = tabsCappedBefore;
            const lineStarts: number[] = [];
            let chunkStart = 0;

            for (const [chunkIndex, chunk] of chunks.entries()) {
                const chunkLine = lines.length - firstLine;
                // A line's left edge from the text area's left edge (tab stops count from there), and its width.
                const start = (line: number) => (chunkLine + line === 0 ? firstStart : paragraph.indent);
                const available = (line: number) => innerWidth - start(line);
                // The words of the chunk (the pieces between two break opportunities), measured.
                const text = chunk.map(run => run.text).join("");
                const cuts = new Set(breakOpportunities(text));
                const words: Word[] = [[]];
                let offset = 0;

                for (const run of chunk) {
                    const size = run.size;
                    const runFeatures = features(run.kerning, run.letterSpacing);
                    // Cut the run at the chunk's opportunities and at its tabs, which are measured where they land.
                    const segments: { text: string; startsWord: boolean; start: number }[] = [];
                    let segmentStart = 0;

                    for (let index = 1; index <= run.text.length; index++) {
                        if (index === run.text.length || cuts.has(offset + index) || run.text.charAt(index) === TAB || run.text.charAt(index - 1) === TAB) {
                            segments.push({ text: run.text.slice(segmentStart, index), startsWord: segmentStart === 0 ? cuts.has(offset) : true, start: chunkStart + offset + segmentStart });
                            segmentStart = index;
                        }
                    }

                    // The run's previous piece: the run is shaped as one, as Chromium and pdf-core shape it, so a kern pair across
                    // a break opportunity (Arial's "A " or " T") moves the next piece; it is added to the previous piece's width.
                    let previous: { word: Word; index: number } | undefined;

                    for (const segment of segments) {
                        if (segment.startsWord && words.at(-1)?.length) {
                            words.push([]);
                        }

                        const word = words.at(-1);

                        if (!word) {
                            continue;
                        }

                        // A tab is measured where it lands, never shaped as a glyph; without a face (an empty chain) it is
                        // dropped, as the text path drops a character no face draws.
                        if (segment.text === TAB) {
                            const tabFace = shaper.chain(run.face).faces[0];

                            if (tabFace) {
                                word.push({ run, face: tabFace, text: "", size, features: runFeatures, width: 0, inkWidth: 0, tab: true, spaces: 0, start: segment.start, level: base });
                            }

                            previous = undefined;
                            continue;
                        }

                        // Split the segment into maximal pieces each drawn in one face of the run's chain.
                        const chain = shaper.chain(run.face);

                        if (!chain.found) {
                            missing(run);
                        }

                        const faceRuns: { face: Face; text: string; start: number; level: number; shift?: { x: number; y: number } }[] = [];
                        let at = segment.start;
                        let cut = false;

                        for (const char of segment.text) {
                            const charStart = at;

                            at += char.length;

                            if (INVISIBLE.has(char)) {
                                cut = tracked;
                                continue;
                            }

                            // The first face of the chain with a glyph for the character, else its first face; a line start's
                            // face goes first among the run's fallback faces.
                            const stretch = tracked ? startFaces.find(candidate => candidate.from <= charStart && charStart < candidate.to) : undefined;
                            const startFace = stretch?.face;
                            const charChain = startFace === undefined ? chain : shaper.chain({ ...run.face, fallbacks: [startFace, ...run.face.fallbacks.filter(face => face !== startFace)] });
                            const codePoint = char.codePointAt(0) ?? 0;
                            const face = charChain.faces.find(candidate => candidate.font.hasGlyphForCodePoint(codePoint)) ?? charChain.faces[0];

                            if (!face) {
                                continue;
                            }

                            const last = faceRuns.at(-1);
                            const level = levels?.[charStart] ?? base;

                            if (last?.face === face && last.level === level && last.shift === stretch?.shift && !cut) {
                                faceRuns[faceRuns.length - 1] = { ...last, text: last.text + char };
                            } else {
                                faceRuns.push({ face, text: char, start: charStart, level, ...(stretch?.shift ? { shift: stretch.shift } : {}) });
                            }

                            cut = false;
                        }

                        for (const piece of faceRuns) {
                            const pieceWidth = shaper.width(piece.face, piece.text, size, runFeatures, run.letterSpacing);
                            const trimmed = piece.text.trimEnd();
                            const inkWidth = trimmed.length === piece.text.length ? pieceWidth : shaper.width(piece.face, trimmed, size, runFeatures, run.letterSpacing);
                            const before = previous && previous.word[previous.index];

                            if (previous && before?.face === piece.face && before.level === piece.level) {
                                const pair = shaper.kern(piece.face, Array.from(before.text).at(-1) ?? "", Array.from(piece.text)[0] ?? "", size, runFeatures);

                                if (pair) {
                                    previous.word[previous.index] = { ...before, width: before.width + pair };
                                }
                            }

                            word.push({
                                run,
                                face: piece.face,
                                text: piece.text,
                                size,
                                features: runFeatures,
                                width: pieceWidth,
                                inkWidth,
                                tab: false,
                                spaces: piece.text.length - trimmed.length,
                                start: piece.start,
                                level: piece.level,
                                ...(piece.shift ? { shift: piece.shift } : {}),
                            });
                            previous = { word, index: word.length - 1 };
                        }
                    }

                    offset += run.text.length;
                }

                // For each tab of the chunk, the pieces of the text it aligns on a right, center or decimal stop: up to the
                // next tab, or the chunk's end.
                const pieces = words.flat();
                const tabSegments = new Map<Piece, Piece[]>();

                for (const [index, tab] of pieces.entries()) {
                    if (!tab.tab) {
                        continue;
                    }

                    const segment: Piece[] = [];

                    for (let next = index + 1; next < pieces.length; next++) {
                        const piece = pieces[next];

                        if (!piece || piece.tab) {
                            break;
                        }

                        segment.push(piece);
                    }

                    tabSegments.set(tab, segment);
                }

                // The width of the pieces of `segment` that `kept` keeps and how far into them the first '.' is. The last one
                // kept ends at its ink when the text goes on past it on another line or ends the chunk: its trailing spaces hang.
                const measure = (segment: readonly Piece[], kept: (piece: Piece) => boolean): Aligned => {
                    const on: Piece[] = [];

                    for (const piece of segment) {
                        if (kept(piece)) {
                            on.push(piece);
                        }
                    }

                    let width = 0;
                    let dot: number | undefined;

                    for (const [index, piece] of on.entries()) {
                        const at = piece.text.indexOf(".");

                        if (dot === undefined && at >= 0) {
                            dot = width + shaper.width(piece.face, piece.text.slice(0, at), piece.size, piece.features, piece.run.letterSpacing);
                        }

                        const hangs = index === on.length - 1 && (on.length < segment.length || piece === pieces.at(-1));

                        width += hangs ? piece.inkWidth : piece.width;
                    }

                    return dot === undefined ? { width } : { width, dot };
                };
                // The text a tab aligns where it wraps: its part on the stop's line, as pdf-core's `place_tabs` measures it.
                // The lines are filled again with that part until it holds, at most MAX_TAB_REBREAK_BYTES of text per chunk.
                const onLine = new Map<Piece, Aligned>();
                // The line each piece went to.
                const lineOf = new Map<Piece, number>();
                let drafts: LineDraft[] = [];

                for (let refilled = 0; ; refilled += text.length) {
                    // Greedy line filling, as browsers and PowerPoint wrap: `available(i)` is line i's width (the first line can differ).
                    const filled: LineDraft[] = [{ pieces: [], width: 0, inkWidth: 0 }];

                    lineOf.clear();
                    // The tabs on a right, center or decimal stop, with their line and the text they were aligned by.
                    const alignedTabs: { tab: Piece; line: number; aligned: Aligned }[] = [];
                    const place = (word: Word) => {
                        const line = filled.at(-1);

                        if (!line) {
                            return;
                        }

                        for (const piece of word) {
                            let advance = piece.width;

                            lineOf.set(piece, filled.length - 1);

                            if (piece.tab) {
                                // The width of a tab at `pos` that brings its text to its stop: left starts it there, right ends it,
                                // center centres it, decimal puts its '.' there. The stop is the first explicit one past `pos`, else
                                // the next multiple of the tab size, as pdf-core's `next_stop`.
                                // A right-to-left line counts its stops from its start, the text area's right edge.
                                const pos = (paragraph.rtl ? 0 : start(filled.length - 1)) + line.width;
                                const aligned = onLine.get(piece) ?? measure(tabSegments.get(piece) ?? [], () => true);
                                const past = pos + ON_STOP;
                                const stop = paragraph.tabStops.find(candidate => candidate.position > past) ?? (paragraph.tabSize > 0 ? { position: (Math.floor(past / paragraph.tabSize) + 1) * paragraph.tabSize, alignment: "left" as const } : undefined);

                                advance = 0;
                                if (stop) {
                                    const lead = stop.alignment === "right" ? aligned.width : stop.alignment === "center" ? aligned.width / 2 : stop.alignment === "decimal" ? (aligned.dot ?? aligned.width) : 0;

                                    advance = Math.max(0, stop.position - pos - lead);
                                    if (stop.alignment !== "left") {
                                        alignedTabs.push({ tab: piece, line: filled.length - 1, aligned });
                                    }
                                }
                            }

                            line.pieces.push({ piece: { ...piece, width: advance, inkWidth: piece.tab ? advance : piece.inkWidth }, x: line.width });
                            line.inkWidth = line.width + (piece.tab ? advance : piece.inkWidth);
                            line.width += advance;
                        }
                    };

                    for (const word of words) {
                        const line = filled.at(-1);

                        if (!line) {
                            break;
                        }

                        const limit = available(filled.length - 1);

                        if (!box.wrap || line.width + wordInkWidth(word) <= fitLimit(limit) || word.some(piece => piece.tab)) {
                            place(word);
                            continue;
                        }

                        if (line.pieces.length) {
                            filled.push({ pieces: [], width: 0, inkWidth: 0 });
                        }

                        if (wordInkWidth(word) <= fitLimit(available(filled.length - 1))) {
                            place(word);
                            continue;
                        }

                        // A word wider than a line splits at characters (`overflow-wrap: break-word`), each part filling a line.
                        const partWidth = available(filled.length - 1);
                        const parts: Word[] = [[]];
                        let x = 0;

                        for (const piece of word) {
                            let charStart = piece.start;

                            for (const char of Array.from(piece.text)) {
                                const charWidth = shaper.width(piece.face, char, piece.size, piece.features, piece.run.letterSpacing);

                                if (x + charWidth > partWidth + FIT_EPSILON && parts.at(-1)?.length) {
                                    parts.push([]);
                                    x = 0;
                                }

                                const part = parts.at(-1);
                                const last = part?.at(-1);

                                if (last && last.run === piece.run && last.face === piece.face) {
                                    part?.splice(-1, 1, { ...last, text: last.text + char, width: last.width + charWidth, inkWidth: char === " " ? last.inkWidth : last.width + charWidth, spaces: char === " " ? last.spaces + 1 : 0 });
                                } else {
                                    part?.push({ ...piece, text: char, width: charWidth, inkWidth: char === " " ? 0 : charWidth, spaces: char === " " ? 1 : 0, start: charStart });
                                }

                                x += charWidth;
                                charStart += char.length;
                            }
                        }

                        for (const [index, part] of parts.entries()) {
                            if (index > 0) {
                                filled.push({ pieces: [], width: 0, inkWidth: 0 });
                            }

                            place(part);
                        }
                    }

                    drafts = filled;
                    // Each aligned tab's text on its line, where that is not what it was aligned by: the lines are filled again.
                    let moved = false;

                    for (const { tab, line, aligned } of alignedTabs) {
                        const part = measure(tabSegments.get(tab) ?? [], piece => lineOf.get(piece) === line);

                        if (Math.abs(part.width - aligned.width) > FIT_EPSILON || part.dot !== aligned.dot) {
                            onLine.set(tab, part);
                            moved = true;
                        }
                    }

                    if (!moved) {
                        break;
                    }

                    // Past the budget the tabs stay measured on the lines as last filled, reported as pdf-core does.
                    if (refilled + text.length > MAX_TAB_REBREAK_BYTES) {
                        tabsCapped = true;
                        break;
                    }
                }

                for (const draft of drafts) {
                    const first = draft.pieces[0];

                    if (first) {
                        lineStarts.push(first.piece.start);
                    }
                }

                chunkStart += text.length;

                for (const [index, draft] of drafts.entries()) {
                    const lastOfChunk = index === drafts.length - 1;
                    const lastOfParagraph = lastOfChunk && chunkIndex === chunks.length - 1;
                    // The baseline for the largest extent of what the line holds (data-line-extents), where the paragraph has one.
                    let own: number | undefined;

                    if (paragraph.lineExtents && !central && !oneBaseline) {
                        const { stretches, mark, softBreak, baselines } = paragraph.lineExtents;
                        let from = Math.min(...draft.pieces.map(({ piece }) => piece.start));
                        const to = Math.max(...draft.pieces.map(({ piece }) => piece.start + piece.text.length));
                        const held = [...(lastOfParagraph && mark ? [mark] : []), ...(lastOfChunk && !lastOfParagraph && softBreak ? [softBreak] : [])];

                        // The line start's faces reach as far as they say over what they draw; the stretches over the rest.
                        for (const stretch of startFaces) {
                            if (stretch.extent && stretch.from <= from && from < stretch.to) {
                                held.push(stretch.extent);
                                from = stretch.to;
                            }
                        }

                        for (const stretch of stretches) {
                            if (from < to && stretch.from < to && from < stretch.to) {
                                held.push(stretch);
                            }
                        }

                        if (held.length) {
                            const [ascent, descent] = [Math.max(...held.map(extent => extent.ascent)), Math.max(...held.map(extent => extent.descent))];

                            own = baselines.find(entry => entry.ascent === ascent && entry.descent === descent)?.baseline;
                        }
                    }

                    const baseline = central ? lineHeight / 2 : oneBaseline ? paragraph.baseline : (own ?? (lastOfParagraph ? paragraph.markBaseline : lastOfChunk ? paragraph.breakBaseline : paragraph.baseline));
                    const lineAvailable = available(index);
                    const alignOffset = paragraph.align === "center" ? (lineAvailable - draft.inkWidth) / 2 : paragraph.align === "right" ? lineAvailable - draft.inkWidth : 0;
                    const left = start(index) + alignOffset;
                    const justify = paragraph.align === "justify" && (!lastOfChunk || paragraph.justifyLast === true);
                    let spaces = 0;

                    for (const { piece } of draft.pieces.slice(0, -1)) {
                        spaces += piece.spaces;
                    }

                    const extra = justify && spaces > 0 ? (lineAvailable - draft.inkWidth) / spaces : 0;
                    let spacesBefore = 0;
                    // Each piece where it starts in reading order, and how far it advances. The line's last one hangs its
                    // trailing spaces past the span the line fills.
                    const placed: { piece: Piece; x: number; width: number; hang: number }[] = [];
                    let [highest, lowest] = [base, base];

                    for (const [pieceIndex, { piece, x }] of draft.pieces.entries()) {
                        const last = pieceIndex === draft.pieces.length - 1;

                        placed.push({ piece, x: left + x + extra * spacesBefore, width: last ? piece.width : piece.width + extra * piece.spaces, hang: last ? piece.width - piece.inkWidth : 0 });
                        spacesBefore += piece.spaces;
                        highest = Math.max(highest, piece.level);
                        lowest = Math.min(lowest, piece.level);
                    }

                    // UAX #9 rule L2: from the highest level down to the lowest odd one, each run of pieces at that level or
                    // above is reversed, every piece mirrored in the span the run fills (a right-to-left line, all of it).
                    for (let level = highest; level >= Math.max(1, lowest + (lowest % 2 ? 0 : 1)); level--) {
                        for (let first = 0; first < placed.length;) {
                            if ((placed[first]?.piece.level ?? 0) < level) {
                                first++;
                                continue;
                            }

                            let after = first;

                            while ((placed[after]?.piece.level ?? -1) >= level) {
                                after++;
                            }

                            const run = placed.slice(first, after);
                            const end = run.at(-1);
                            const [from, to] = [run[0]?.x ?? 0, end ? end.x + end.width - end.hang : 0];

                            run.reverse();
                            for (const [offset, item] of run.entries()) {
                                placed[first + offset] = { ...item, x: from + to - item.x - item.width, hang: 0 };
                            }

                            first = after;
                        }
                    }

                    const fragments: Fragment[] = [];

                    for (const { piece, x, width: advance } of placed) {
                        if (!piece.text) {
                            continue;
                        }

                        // A right-to-left piece draws its characters mirrored (UAX #9 rule L4) and, without a right-to-left
                        // letter that makes fontkit shape it right to left, in reverse.
                        let text = piece.text;

                        if (piece.level % 2) {
                            const mirrored: string[] = [];

                            for (const char of piece.text) {
                                mirrored.push(BIDI.getMirroredCharacter(char) ?? char);
                            }

                            text = (RTL_LETTER.test(piece.text) ? mirrored : mirrored.reverse()).join("");
                        }

                        const run = piece.run;
                        let glyphsAt: Offset = { along: 0, down: run.shift };
                        let decorationAt = glyphsAt;

                        if (central) {
                            const [first] = shaper.chain(run.face).faces;
                            const lift = first ? ((first.font.ascent + first.font.descent) / 2) * (piece.size / first.font.unitsPerEm) : 0;

                            glyphsAt = { along: run.shift + (piece.shift?.y ?? 0), down: lift - (run.left ?? 0) - (piece.shift?.x ?? 0) };
                            decorationAt = run.decorationLeft === undefined ? glyphsAt : { along: 0, down: lift - run.decorationLeft };
                        }

                        // Justified, the room a piece gains after its spaces lies past its end in reading order: left of a right-to-left one.
                        const at = piece.level % 2 ? x + advance - piece.width : x;

                        fragments.push({ run, face: piece.face, text, size: piece.size, features: piece.features, x: at, width: piece.width, glyphsAt, decorationAt, upright });
                    }

                    // Where the hanging spaces of a line the text wraps after start, from the pieces before the reversal.
                    let wrapInkEnd: number | undefined;

                    if (!lastOfChunk && highest === 0) {
                        wrapInkEnd = 0;

                        for (const item of placed) {
                            wrapInkEnd = Math.max(wrapInkEnd, item.x + item.width - item.hang);
                        }
                    }

                    // On a baseline grid, from the text block's top (#826), a half step up with 1/1,000 step of slack for float
                    // noise; a turned or stacked box keeps its baseline.
                    const grid = central || oneBaseline ? undefined : paragraph.baselineGrid;
                    const lineBaseline = grid === undefined ? y + baseline : Math.round((y + baseline) / grid + 1e-3) * grid;

                    lines.push({ fragments, top: y, height: lineHeight, baseline: lineBaseline, ...(wrapInkEnd === undefined ? {} : { wrapInkEnd }) });
                    width = Math.max(width, left + draft.inkWidth);
                    y += lineHeight;
                }
            }

            if (!tracked || relayout === MAX_LINE_START_RELAYOUTS) {
                break;
            }

            // The faces each line start asks for, none past its line.
            const wanted: { from: number; to: number; face: string; shift?: { x: number; y: number }; extent?: Extent }[] = [];

            for (const [index, start] of lineStarts.entries()) {
                const lineEnd = lineStarts[index + 1] ?? Number.POSITIVE_INFINITY;
                let from = start;

                for (const { end, face, shift, extent } of paragraph.lineStartFaces.get(start) ?? []) {
                    if (from < Math.min(end, lineEnd)) {
                        wanted.push({ from, to: Math.min(end, lineEnd), face, ...(shift ? { shift } : {}), ...(extent ? { extent } : {}) });
                    }

                    from = end;
                }
            }

            if (wanted.length === startFaces.length && wanted.every((stretch, index) => stretch.from === startFaces[index]?.from && stretch.to === startFaces[index]?.to && stretch.face === startFaces[index]?.face)) {
                break;
            }

            startFaces = wanted;
        }

        // The marker sits on the first line's baseline (a raised mark or break baseline moves it too).
        const face = paragraph.bullet ? shaper.chain(paragraph.bullet.face).faces[0] : undefined;
        const first = lines[firstLine];

        if (paragraph.bullet && face && first) {
            bullets.push({ bullet: paragraph.bullet, face, size: paragraph.bullet.size, x: paragraph.indent + paragraph.textIndent, baseline: first.baseline });
        }

        y += paragraph.spaceAfter;
    }

    return { lines, bullets, width, height: y, tabsCapped };
}
