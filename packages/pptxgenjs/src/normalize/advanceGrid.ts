// The PowerPoint target's advance grid (RENDERING_TARGETS.advanceGridPt) as letter-spacing on each word of a run.
import { LAYOUT_UNITS_PER_PX, type NormalizedWordPiece, pointsToPixels, pt, type Px, px } from "@pdflapas/model";
import type { GlyphAdvances } from "#src/defaults";

/**
 * A run's letter-spacing in px: `space` on its spaces and tabs, `words[i]` on its i-th word (`runPieces`), and, when
 * one of them is kerned or ends off the grid, `spaces[i]` on its i-th stretch of spaces between words (tabs left out).
 */
export type WordSpacing = {
    readonly space: Px;
    readonly words: readonly (Px | readonly NormalizedWordPiece[])[];
    readonly spaces?: readonly Px[];
};

/** A run's letter-spacing on the advance grid, or `natural`: its natural advances, each character taking `charSpacing`. */
export type GridSpacing = { kind: "grid"; spacing: WordSpacing } | { kind: "natural" };

/**
 * Where a paragraph's runs have ended so far, px: `rounded` is PowerPoint's width of them, `laidOut` the profile's, on
 * whole LayoutUnits. The paragraph creates one at 0 and each run (`advanceGridWordSpacing`) starts from it and moves it
 * to its own end, so the rounding carries across run boundaries instead of starting again at each. `word` is the
 * letter-spacing of a word that goes on into the next run, which its first piece takes; the sums already end with it.
 * `atRunSize`: the paragraph breaks without spaces somewhere (breaksWithoutSpaces), so its runs are drawn at their own
 * size, Latin ones beside Han included.
 */
export type GridCursor = {
    rounded: number;
    laidOut: number;
    word?: readonly NormalizedWordPiece[] | undefined;
    readonly atRunSize?: boolean;
};

/** Whether `piece` (`runPieces`) is a stretch of spaces, which `WordSpacing.spaces` spaces: no word, no tab. */
export function isSpaces(piece: string): boolean {
    return piece.startsWith(" ") && !piece.includes("\t");
}

/** A word of a run's text (`NormalizedTextRun.wordCharacterSpacing`), or the spaces and tabs between two words. */
const PIECE = /[^ \t]+|[ \t]+/g;
/** The first space or tab of a text, where a word that crosses into it ends. */
const WORD_END = /[ \t]/;
/** A LayoutUnit, the grid the profile's line breaker rounds each piece's width up to (docs/HTML_PROFILE.md). */
const LAYOUT_UNIT = 1 / LAYOUT_UNITS_PER_PX;
/**
 * How far below its LayoutUnit width each piece is laid out, so the round-up lands on it through Chromium's float
 * advances and at the print zoom's 1/8 LayoutUnit: 1/16 LayoutUnit.
 */
const UNDER_LAYOUT_UNIT = LAYOUT_UNIT / 16;
/**
 * How much further under its width each piece of a word cut after each full-width character is laid out: one
 * LayoutUnit at Chromium's print zoom (8, packages/puppeteer/src/printWorkarounds.ts `PRINT_ZOOM`), 1/512 px. Chromium
 * rounds each span's width up to that unit, once per span: four Han characters at 8pt that fill their box exactly, one
 * span each, came out a print-zoom unit wider than in one span, and the fourth broke onto a line of its own. Each
 * piece then lands a unit under its LayoutUnit end, as the glyphs of one span did; the WASM renderer, which rounds up
 * to whole LayoutUnits, still lands on it.
 */
const UNDER_PRINT_UNIT = LAYOUT_UNIT / 8;
/** Float noise in a width that is a whole number of LayoutUnits, kept from flooring a whole one away. */
const FLOAT_NOISE = 1e-9;
/**
 * How far past a grid step, px, a width is off the grid: under any kern pair (one font unit at 1pt is 6.5e-4 px) or
 * charSpacing (1/100 pt), over the float noise of a sum of steps.
 */
const OFF_GRID = 1e-6;
/**
 * How far past its floored grid step, on whole LayoutUnits, a word ends whose rounded end is past the step: the fit
 * tests floor the width to a LayoutUnit and keep one more (`break_lines`, `CanFitOnLine`), so two put it past both.
 */
const PAST_STEP = 2 * LAYOUT_UNIT;
/** How far past its floored grid step a line starts after spaces that end past the step: a LayoutUnit past PAST_STEP. */
const START_PAST_STEP = PAST_STEP + LAYOUT_UNIT;
/** A character the East Asian faces a run falls back to draw 1em wide: Han, kana, Hangul, CJK and full-width punctuation. */
const FULL_WIDTH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\ufe30-\ufe4f\uff00-\uff60]/u;
/** The letter-spacing's precision, px: 1e-6 px over a word's characters stays far below UNDER_LAYOUT_UNIT and keeps the HTML short. */
const SPACING_DIGITS = 1e6;

/** The break markers the PowerPoint target writes (normalize/eastAsianLineBreak.ts): no advance, no side of their own. */
export const BREAK_MARKER = /[​⁠]/u;

/**
 * Whether `text` has a character that lines break around without a space (FULL_WIDTH) or a break marker. The target's
 * break markers go in after the letter-spacing is set (normalize/text.ts) and take a share of it, so such a paragraph
 * is drawn at its runs' own sizes: drawn at 9.96pt, each Han character of a 10pt run takes 0.052px of letter-spacing,
 * and a line's markers took it as well, past the box's width.
 */
export function breaksWithoutSpaces(text: string): boolean {
    return FULL_WIDTH.test(text) || BREAK_MARKER.test(text);
}

/** Whether `character` is FULL_WIDTH and `font` does not map it, so a fallback face draws it 1em wide. */
function fallsBackFullWidth(character: string, font: GlyphAdvances): boolean {
    return FULL_WIDTH.test(character) && !font.advances.has(character.codePointAt(0) ?? 0);
}

/**
 * `text` cut where it goes from characters a fallback face draws 1em wide (FULL_WIDTH, not in `font`) to others and
 * back, each stretch for a run of its own; a break marker stays with the stretch before it. A word spreads its
 * letter-spacing evenly (`advanceGridWordSpacing`), so a line that breaks inside a word, as between Han and Latin
 * text, ended past PowerPoint's end by the rounding of the Latin characters after the break.
 */
export function fullWidthStretches(text: string, font: GlyphAdvances): string[] {
    const stretches: string[] = [];
    let wide: boolean | undefined;

    for (const character of text) {
        const kind = BREAK_MARKER.test(character) ? wide : fallsBackFullWidth(character, font);

        if (stretches.length === 0 || (wide !== undefined && kind !== wide)) {
            stretches.push(character);
        } else {
            stretches[stretches.length - 1] += character;
        }

        wide = kind ?? wide;
    }

    // An empty run stays one run: it is an empty paragraph's line, whose height the paragraph keeps.
    return stretches.length ? stretches : [text];
}

/** `text` as its words and the spaces and tabs between them, in order. */
export function runPieces(text: string): string[] {
    return text.match(PIECE) ?? [];
}

export function isWord(piece: string): boolean {
    return !piece.startsWith(" ") && !piece.startsWith("\t");
}

/** `text` up to its first space or tab included: all `advanceGridWordSpacing` reads of the text after a run. */
export function wordAfter(text: string): string {
    const end = text.search(WORD_END);

    return end < 0 ? text : text.slice(0, end + 1);
}

/** `pieces` cut after their first `characters` characters: the pieces before, and those after; a piece across the cut is in both. */
function cutPieces(pieces: readonly NormalizedWordPiece[], characters: number): { before: NormalizedWordPiece[]; after: NormalizedWordPiece[] } {
    const before: NormalizedWordPiece[] = [];
    const after: NormalizedWordPiece[] = [];
    let at = 0;

    for (const piece of pieces) {
        const inBefore = Math.min(piece.characters, Math.max(0, characters - at));

        if (inBefore > 0) {
            before.push({ characters: inBefore, spacing: piece.spacing });
        }

        if (inBefore < piece.characters) {
            after.push({ characters: piece.characters - inBefore, spacing: piece.spacing });
        }

        at += piece.characters;
    }

    return { before, after };
}

/** A word's pieces as `WordSpacing.words` holds them: one number when it is not cut. */
function wordEntry(pieces: readonly NormalizedWordPiece[]): Px | readonly NormalizedWordPiece[] {
    const [piece, ...others] = pieces;

    return piece !== undefined && !others.length ? piece.spacing : pieces;
}

const floorLayoutUnit = (width: number) => Math.floor(width * LAYOUT_UNITS_PER_PX + FLOAT_NOISE) / LAYOUT_UNITS_PER_PX;
const ceilLayoutUnit = (width: number) => Math.ceil(width * LAYOUT_UNITS_PER_PX - FLOAT_NOISE) / LAYOUT_UNITS_PER_PX;
const spacing = (value: number): Px => px(Math.round(value * SPACING_DIGITS) / SPACING_DIGITS);

/**
 * The letter-spacing that lays each word of `text` out as wide as PowerPoint does, `charSpacingPt` included: each
 * advance at `sizePt` rounded to the nearest `gridPt`, plus, when `kerned`, the font's pair kerning, unrounded. Natural
 * for a font without a space, which keeps the natural advances; without a grid or a font the caller keeps them.
 *
 * A line fits in PowerPoint while the sum of its rounded advances, without its trailing spaces, is no wider than the
 * box (zero tolerance). The profile's line breaker rounds each piece of a line (a word span, or the spaces between)
 * up to a LayoutUnit, 1/64 px, and keeps it on the line while the sum is within the box plus one LayoutUnit
 * (crates/pdf-core/src/text/layout.rs `break_lines`, Blink's `LineBreaker::CanFitOnLine`). So each word ends where
 * the run's rounded advances do, floored to a LayoutUnit: the word takes whatever its predecessors' rounding left
 * over, and no error builds up along the run. Every space takes one LayoutUnit more than its rounded advance, rounded
 * up, which the next word gives back: a line then starts at most two LayoutUnits past its rounded start and ends at
 * most one before its rounded end, so it is never wider than PowerPoint's (save the step below), and at most 3/64 px
 * narrower against PowerPoint's 0.125pt (1/6 px) step. A tab starts the sums again, from its tab stop.
 * A kern pair or a charSpacing off the grid moves a line's rounded end off the grid too, and the box's width is on it
 * (`wrapWidthGridPt`), so PowerPoint wraps a line that ends past a step by 0.002pt where the floored end, a LayoutUnit
 * (0.0117pt) short of it, fits (#341). A word whose rounded end is off the grid so ends at least PAST_STEP past its
 * floored step, and the spaces before a word that starts off the grid end at least START_PAST_STEP past theirs: a line
 * that starts on the grid, as every paragraph's first line does, then wraps as PowerPoint's does, and a line is still
 * never laid out wider than the narrowest box on the grid PowerPoint keeps it in.
 * shortcut: a line that starts off the grid wraps as PowerPoint's only when its end is a LayoutUnit or more further
 * off the grid than its start (PowerPoint compares the two unrounded; 1/64 px orders no finer). In PowerPoint's PDF
 * export of a synthetic ladder (Arial, 64 boxes whose second line starts 0.02 to 0.12pt off the grid), every second
 * line breaks where its rounded advances and kern pairs against the floored box say, and Chromium's with it; no line
 * ended within a LayoutUnit of a step but one exactly on it, which both keep. Lay lines out finer than a LayoutUnit
 * if a deck shows one (#395).
 * Kerned, PowerPoint kerns each pair on its left glyph's advance, so a pair whose left glyph is the space before a
 * break leaves the line's width with that space, and one whose left glyph ends the line stays in it (target/
 * powerpoint.ts). Kerning is the `kern` table's (GlyphAdvances.kerning), the only one PowerPoint reads, and the
 * renderers draw every run on the grid unkerned (`font-kerning: none`, normalize/text.ts): they would kern from GPOS,
 * which differs from the `kern` table in Calibri Light, Constantia and Cambria and leaves Segoe UI and Palatino
 * Linotype unkerned (#399). So a word's letter-spacing carries each pair whose left character is in it, and a pair whose left glyph is a space goes to the spaces' own span (`spaces`): the word ends where
 * PowerPoint's does, and the spaces before Arial's " T" take that pair.
 * Each pair's left character is a piece of the word of its own, a span whose letter-spacing carries the pair, so every
 * glyph sits where PowerPoint's does to a LayoutUnit: with the pairs spread over the word, a glyph inside a 48pt word sat up to 4.3pt
 * (Arial "P.A.V."), 4.6pt (Times New Roman "WAV") or 5.5pt (Segoe UI) off PowerPoint's (#577).
 * A glyph that several code points map is kerned only as the last of them, and as the space, as PowerPoint does
 * (readGlyphAdvances, #539): Segoe UI's "(j" and Palatino Linotype's "Y-" are not kerned.
 * The sums run on across the runs of a paragraph through `cursor`: started again at each run, they added up to a
 * LayoutUnit per run boundary on a line, enough for pdf-core to break a line of SimSun and Arial runs that fills its
 * box to 0.01pt one character early (#370). A run without a grid or font (normalize/text.ts) or a space in its font
 * sets `cursor` back to 0, as a tab and a soft break do.
 * `after` is the text of the next runs that PowerPoint kerns with this one (same face, size, weight and style, kerned),
 * up to `wordAfter`. A pair across the run edge is kerned like one inside the run, on its left character's piece (#398).
 * A word that goes on into `after` is laid out as one word, cut at its pairs as one: the next run takes the pieces past
 * this run's characters (`cursor.word`), a piece across the edge on both sides with its letter-spacing, which carries the
 * pair at the run edge with the others. With the sums floored at each run's end instead, the spans' letter-spacings
 * differed by a LayoutUnit, and the pair, counted in neither sum, went unkerned. A word does not go on from Han or full-width
 * marks into other characters or back (`fullWidthStretches`), nor into a mark that hangs (normalize/text.ts).
 * A word of Han and full-width marks is cut after each character, so a break between two of them starts the line where
 * the rounded advances do, floored: spread evenly, the catch-up after a Latin word (its floored end) widened the
 * broken line past the box in Chromium (#686).
 * shortcut: a break inside a word after a hyphen sees the word's spacing spread evenly, its start up to a LayoutUnit
 * before PowerPoint's; spread it by character when a deck shows the difference.
 * shortcut: FreeType sets Chromium's font size in 1/64 device px, truncated, so at the print zoom (8) its advances are
 * up to 1/(512 x size px) narrower than the font's (8pt: 0.044 px over a 720 px line, against the 1/6 px step); the
 * WASM renderer uses the exact size. Size the words for that truncation if a tie between steps flips in Chromium.
 * `drawnSizePt` is the size the renderers draw the glyphs at (`NormalizedTextRun.drawnFontSize`): the letter-spacing
 * takes their natural advances at it, so the words still end where the rounded advances at `sizePt` do.
 */
export function advanceGridWordSpacing(text: string, sizePt: number, font: GlyphAdvances, gridPt: number, charSpacingPt: number, kerned: boolean, cursor: GridCursor = { rounded: 0, laidOut: 0 }, after = "", drawnSizePt = sizePt): GridSpacing {
    const spaceAdvance = font.advances.get(" ".codePointAt(0) ?? 0);
    const continued = cursor.word;

    cursor.word = undefined;
    if (spaceAdvance === undefined) {
        cursor.rounded = 0;
        cursor.laidOut = 0;

        return { kind: "natural" };
    }

    const sizePx = pointsToPixels(pt(sizePt));
    const gridPx = pointsToPixels(pt(gridPt));
    const charSpacing = pointsToPixels(pt(charSpacingPt));
    // The grid step at or below `width`, floored to a LayoutUnit, when `width` is off the grid.
    const offStep = (width: number): { kind: "off"; step: number } | { kind: "on" } => {
        const step = Math.floor(width / gridPx + FLOAT_NOISE) * gridPx;

        return width - step > OFF_GRID ? { kind: "off", step: floorLayoutUnit(step) } : { kind: "on" };
    };
    // Natural advance of a character drawn at `drawnSizePt` and rounded advance at `sizePt`, px; one the font does not
    // map is 1em when FULL_WIDTH (its fallback face draws it so), else neither widened nor narrowed.
    const advance = (character: string) => {
        const units = font.advances.get(character.codePointAt(0) ?? 0);
        const em = units === undefined ? (FULL_WIDTH.test(character) ? 1 : 0) : units / font.unitsPerEm;

        return { natural: pointsToPixels(pt(em * drawnSizePt)), rounded: Math.round((em * sizePt) / gridPt) * gridPx };
    };
    // Pair kerning of `left` then `right` in px, unrounded; none unkerned, or without a character on either side.
    const kern = (left: string | undefined, right: string | undefined) => {
        if (!kerned || left === undefined || right === undefined) {
            return 0;
        }

        const units = font.kerning?.get(left.codePointAt(0) ?? 0)?.get(right.codePointAt(0) ?? 0) ?? 0;

        return pointsToPixels(pt((units * sizePt) / font.unitsPerEm));
    };
    const space = advance(" ");
    // Each space is laid out one LayoutUnit wider than its rounded advance, rounded up, and a little under that.
    const spaceWidth = ceilLayoutUnit(space.rounded + charSpacing) + LAYOUT_UNIT;
    const spaceSpacing = spaceWidth - UNDER_LAYOUT_UNIT - space.natural;
    const words: (Px | readonly NormalizedWordPiece[])[] = [];
    // `rounded`: PowerPoint's width of the paragraph so far; `laidOut`: the profile's, on whole LayoutUnits.
    let { rounded, laidOut } = cursor;
    const spaces: Px[] = [];
    let ownSpaces = false;
    const pieces = runPieces(text).map(piece => [...piece]);
    const following = runPieces(after).map(piece => [...piece]);
    // A word does not go on from characters a fallback face draws 1em wide to others or back: see fullWidthStretches.
    let goesOn = false;

    if (following[0] !== undefined && isWord(following[0].join(""))) {
        // Whether the last character of the run that is not a break marker and the first of `after` both fall back
        // full-width, or neither does.
        const left: string[] = [];
        const right: string[] = [];

        for (const character of pieces.at(-1) ?? []) {
            if (!BREAK_MARKER.test(character)) {
                left.push(character);
            }
        }

        for (const character of following[0]) {
            if (!BREAK_MARKER.test(character)) {
                right.push(character);
            }
        }

        goesOn = fallsBackFullWidth(left.at(-1) ?? "", font) === fallsBackFullWidth(right[0] ?? "", font);
    }

    for (const [index, piece] of pieces.entries()) {
        const last = index === pieces.length - 1;

        if (piece.includes("\t")) {
            rounded = 0;
            laidOut = 0;
            continue;
        }

        if (index === 0 && continued !== undefined && isWord(piece.join(""))) {
            // The rest of a word an earlier run started: the sums already end with it.
            const { before, after: rest } = cutPieces(continued, piece.length);

            words.push(wordEntry(before));
            if (last && goesOn && rest.length) {
                cursor.word = rest;
            }

            continue;
        }

        const joins = last && goesOn && isWord(piece.join(""));
        const characters = joins ? [...piece, ...(following[0] ?? [])] : piece;
        // The pairs whose left character is in the piece: PowerPoint kerns a pair on its left glyph's advance.
        let inner = 0;

        for (const [at, character] of characters.entries()) {
            inner += kern(characters[at - 1], character);
        }

        const next = last ? following[joins ? 1 : 0] : pieces[index + 1];
        const edge = next === undefined || next.includes("\t") ? 0 : kern(characters.at(-1), next[0]);

        if (characters[0] === " ") {
            const width = characters.length * (space.rounded + charSpacing);

            rounded += width + inner + edge;
            const pair = inner + edge !== 0;
            // Kerned, its own span: one LayoutUnit wider than its kerned width, rounded up, as an unkerned space is.
            const own = pair ? ceilLayoutUnit(width + inner + edge) + LAYOUT_UNIT : ceilLayoutUnit(characters.length * (spaceWidth - UNDER_LAYOUT_UNIT));
            const step = offStep(rounded);
            const stretch = step.kind === "on" ? own : Math.max(own, step.step + START_PAST_STEP - laidOut);

            if (!pair && stretch === own) {
                spaces.push(spacing(spaceSpacing));
            } else {
                spaces.push(spacing((stretch - UNDER_LAYOUT_UNIT - characters.length * space.natural) / characters.length));
                ownSpaces = true;
            }

            laidOut += stretch;
        } else {
            // The renderers draw the word unkerned: its letter-spacing carries its pairs. Each pair's left character is
            // a piece of its own, the pair in its letter-spacing, so the pair moves only the glyphs after it, as
            // PowerPoint's does: each piece but the last ends where the rounded advances and pairs so far do, floored to
            // a LayoutUnit, as a word does. No break opportunity is added, so the word's start and end, and the lines,
            // stay as they were.
            const wordPieces: NormalizedWordPiece[] = [];
            let natural = 0;
            let count = 0;
            let start = laidOut;
            let roundedSum = 0;
            let pairs = 0;
            // A word of full-width characters is cut after each one (below): each piece lays out a print-zoom LayoutUnit further under.
            const under = characters.some(character => fallsBackFullWidth(character, font)) ? UNDER_LAYOUT_UNIT + UNDER_PRINT_UNIT : UNDER_LAYOUT_UNIT;
            // Ends the piece so far where the word's sums are now.
            const cut = () => {
                const end = floorLayoutUnit(rounded + pairs + roundedSum);

                wordPieces.push({ characters: count, spacing: spacing((end - start - under - natural) / count) });
                start = end;
                natural = 0;
                count = 0;
            };

            for (const [at, character] of characters.entries()) {
                const advanced = advance(character);
                const last = at === characters.length - 1;
                const pair = last ? edge : kern(character, characters[at + 1]);

                if (pair !== 0 && count > 0) {
                    cut();
                }

                natural += advanced.natural;
                count += 1;
                roundedSum = roundedSum + advanced.rounded + charSpacing;
                if (pair !== 0 && !last) {
                    pairs += pair;
                    cut();
                } else if (!last && fallsBackFullWidth(character, font)) {
                    // A piece per full-width character, each ending at its own floored end: a break inside the word
                    // then starts the line where PowerPoint's does, instead of a share of the word's catch-up.
                    cut();
                }
            }

            rounded += inner + edge + roundedSum;
            const step = offStep(rounded);
            const end = step.kind === "on" ? floorLayoutUnit(rounded) : Math.max(floorLayoutUnit(rounded), step.step + PAST_STEP);

            wordPieces.push({ characters: count, spacing: spacing((end - start - under - natural) / count) });
            // A word that goes on into the next run leaves it the pieces past this run's characters.
            const { before, after: rest } = cutPieces(wordPieces, piece.length);

            words.push(wordEntry(before));
            if (joins) {
                cursor.word = rest;
            }

            laidOut = end;
        }
    }

    cursor.rounded = rounded;
    cursor.laidOut = laidOut;

    return { kind: "grid", spacing: { space: spacing(spaceSpacing), words, ...(ownSpaces ? { spaces } : {}) } };
}
