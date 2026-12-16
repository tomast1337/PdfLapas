// The PowerPoint target's advance grid (RENDERING_TARGETS.advanceGridPt) as letter-spacing on each word of a run.
import { BREAK_UNITS_PER_PX, CSS_PX_PER_INCH, type NormalizedWordPiece, POINTS_PER_INCH, pointsToPixels, pt, type Px, px } from "@pdflapas/model";
import type { GlyphAdvances } from "#src/defaults";
import type { DeviceAdvanceRule } from "#src/target/index";

/**
 * A run's letter-spacing in px: `space` on its spaces and tabs, `words[i]` on its i-th word (`runPieces`), and, when
 * one of them is kerned or is not as wide as the run's spaces, `spaces[i]` on its i-th stretch of spaces between words
 * (tabs left out).
 */
export type WordSpacing = {
    readonly space: Px;
    readonly words: readonly (Px | readonly NormalizedWordPiece[])[];
    readonly spaces?: readonly Px[];
};

/**
 * How a run's pairs are kerned: not at all, or each pair of the font's `kern` table rounded to `gridPt`, to the nearest
 * step and half away from zero (`RenderingTargetProfile.kernGridPt`), or unrounded without a grid.
 */
export type PairKerning = { kind: "none" } | { kind: "kerned"; grid: { kind: "rounded"; gridPt: number } | { kind: "unrounded" } };

/**
 * Where glyphs inside a word go: on the layout's advances, or at device widths pulled toward them (`DeviceAdvanceRule`,
 * RenderingTargetProfile.inWordDeviceAdvances). `evenFallbackWidths`: the glyphs a fallback face draws step their device
 * width rounded up to an even px (RenderingTargetProfile.evenFallbackDeviceWidths).
 */
export type InWordAdvances = { kind: "layout" } | { kind: "device"; rule: DeviceAdvanceRule; evenFallbackWidths?: true };

/** A glyph as `devicePositions` steps it, in device px: its device width and its layout advance, both kerned. */
export type DeviceGlyph = { readonly device: number; readonly ideal: number };

/** How far a position is moved off a threshold it sits exactly on (DeviceAdvanceRule.tiePx), device px: far above float noise, far below a px. */
const TIE_NUDGE = 1e-6;

/**
 * Where PowerPoint draws each glyph of a word, in whole device px from the run's start (`DeviceAdvanceRule`): the
 * first on the layout's position `start` rounded, each next one its predecessor's device width on, pulled toward the
 * layout's position (`start` plus the ideal advances before it). Glyph by glyph as the rule says; `glyphs` may end with
 * the space after the word, whose position is then where the word's last glyph ends.
 */
export function devicePositions(glyphs: readonly DeviceGlyph[], start: number, rule: DeviceAdvanceRule): number[] {
    const tie = (position: number) => (position < rule.tiePx ? position - TIE_NUDGE : position + TIE_NUDGE);
    let ideal = start;
    let at = Math.floor(tie(start) + 0.5);
    const positions = [at];

    for (const [index, glyph] of glyphs.entries()) {
        const next = glyphs[index + 1];

        if (next === undefined) {
            break;
        }

        ideal += glyph.ideal;
        let position = at + glyph.device;
        const nextEnd = tie(ideal + next.ideal);

        if (nextEnd - (position + next.device) >= rule.catchUpPx) {
            position += 1;
            while (tie(ideal) - position > rule.catchUpLimitPx) {
                position += 1;
            }
        } else if (position + next.device - nextEnd >= rule.holdBackPx) {
            position -= 1;
        }

        while (position - tie(ideal) > rule.leadLimitPx) {
            position -= 1;
        }

        positions.push(position);
        at = position;
    }

    return positions;
}

/** A run's letter-spacing on the advance grid, or `natural`: its natural advances, each character taking `charSpacing`. */
export type GridSpacing = { kind: "grid"; spacing: WordSpacing } | { kind: "natural" };

/**
 * Where a paragraph's runs have ended so far, px: `rounded` is PowerPoint's width of them, `laidOut` the profile's, on
 * whole break units. The paragraph creates one at 0 and each run (`advanceGridWordSpacing`) starts from it and moves it
 * to its own end, so the rounding carries across run boundaries instead of starting again at each. `word` is the
 * letter-spacing of a word that goes on into the next run, which its first piece takes; the sums already end with it.
 * `atRunSize`: the paragraph breaks without spaces somewhere (breaksWithoutSpaces), so its runs are drawn at their own
 * size, Latin ones beside Han included; inside words only full-width characters a fallback face draws take device
 * widths (normalize/text.ts). `layoutInWord`: its glyphs stay on the layout's advances inside words whatever the target's
 * `inWordDeviceAdvances`, as in a paragraph stacked in columns, where each character's letter-spacing steps it down its
 * column (not measured). `endsByDevice`: the paragraph is left-aligned, right-aligned
 * or centred left to right, so each word after spaces starts on its first glyph's device position, as PowerPoint's does;
 * right-aligned or centred, each word with in-word device widths also ends at its last glyph's device end, where
 * PowerPoint aligns the line by (#837), and `trim`, how far that is before its layout end, goes to the spaces after it.
 * `area`: where a paragraph's lines go,
 * when the caller knows it (DeviceTextArea), so each word ends where a line ending with it lands on PowerPoint's. `gaps`:
 * how many stretches of spaces the line has had so far, for DeviceAdvanceRule.gapLeadPx. `line`: where the line the
 * target breaks the paragraph into (PowerPoint's rule: a word goes to the next line when its rounded end, from the line's
 * start, is past `area`'s width) starts, `rounded` and `laidOut` at its first word; device positions and the lead count
 * from it, as PowerPoint places each line's words from its own start. `next`: the next run on the line (NextRun).
 * `untracked`: the paragraph is not all Han and kana, or a run before it in an area that wraps may have started a line
 * `line` does not know (normalizeTextRun). */
export type GridCursor = {
    rounded: number;
    laidOut: number;
    word?: readonly NormalizedWordPiece[] | undefined;
    trim?: number;
    readonly atRunSize?: boolean;
    readonly layoutInWord?: boolean;
    readonly endsByDevice?: boolean;
    readonly area?: DeviceTextArea;
    gaps?: number;
    line?: { readonly rounded: number; readonly laidOut: number };
    next?: NextRun;
    untracked?: boolean;
};

/**
 * The run after this one in its paragraph and line (GridCursor.next): its first word, which a word after this run's
 * trailing spaces is when the caller passes no kerned text after the run, and whether its options differ from this
 * run's, where PowerPoint starts that word on its device position with no lead and counts stretches of spaces again.
 */
export type NextRun = { readonly word: string; readonly restarts: boolean };

/**
 * A left-aligned, right-aligned or centred paragraph's text area across its box or table cell, device px (`DeviceAdvanceRule
 * .dotsPerInch`): its left edge from the box's, its width as the renderers draw it (the wrap width floored to its grid,
 * floorTextWrapWidth), and what that floor took off it; `wraps` false where its lines do not wrap.
 */
export type DeviceTextArea = { readonly align: "left" | "right" | "center"; readonly left: number; readonly width: number; readonly remainder: number; readonly wraps?: false };

/** Whether `piece` (`runPieces`) is a stretch of spaces, which `WordSpacing.spaces` spaces: no word, no tab. */
export function isSpaces(piece: string): boolean {
    return piece.startsWith(" ") && !piece.includes("\t");
}

/** A word of a run's text (`NormalizedTextRun.wordCharacterSpacing`), or the spaces and tabs between two words. */
const PIECE = /[^ \t]+|[ \t]+/g;
/** The first space or tab of a text, where a word that crosses into it ends. */
const WORD_END = /[ \t]/;
/** The grid the profile's line breaker rounds each piece's width up to, 1/512 px (docs/HTML_PROFILE.md). */
const BREAK_UNIT = 1 / BREAK_UNITS_PER_PX;
/**
 * How far below its whole BREAK_UNIT width each piece is laid out, so the round-up lands on it through Chromium's float
 * advances and the `letter-spacing` rounded to SPACING_DIGITS: 1/32 unit.
 * shortcut: the WASM renderer sums a line's pieces unrounded, n/32 unit under their whole units, so a line of 32 or more
 * pieces and stretches of spaces that PowerPoint wraps one kern step past its box can fit there (Chromium rounds each
 * up); snap each item's width in crates/pdf-core when a deck shows one.
 */
const UNDER_BREAK_UNIT = BREAK_UNIT / 32;
/**
 * How much further under its width each piece is laid out per character, per px of drawn font size: Chromium's shaped
 * advances at the print zoom run up to 0.00087 unit per character per px of size wider than the font's (Arial, Calibri
 * and two other faces, regular and bold, 8 to 40px), so a 12-character word at 10.7px came out 0.15 unit wide of its
 * end, rounded up a unit, and a line that fits its box wrapped. 1/1024 unit covers that.
 * shortcut: the WASM renderer and PDFKit add this up too, about W/512 unit over a line W px wide, so in a box wider than
 * about 700px a line PowerPoint wraps one kern step past its box can fit; snap each item's width in crates/pdf-core
 * when a deck shows one.
 */
const UNDER_PER_GLYPH_PX = BREAK_UNIT / 1024;
/**
 * How far under its whole BREAK_UNIT width each piece inside a word but its last is laid out where glyphs sit at device
 * widths (`InWordAdvances`), besides UNDER_PER_GLYPH_PX: enough for the letter-spacing rounded to SPACING_DIGITS (half
 * a millionth of a px per character, 1/3900 unit). Not UNDER_BREAK_UNIT: such a word is a piece per glyph or two, and
 * the WASM renderer adds up what each piece is under (see UNDER_BREAK_UNIT), so at 1/32 unit a piece a line of 45
 * glyphs that PowerPoint wraps one kern step past its box fitted there.
 */
const UNDER_IN_WORD = BREAK_UNIT / 1024;
/**
 * How far, in device px (`DeviceAdvanceRule.dotsPerInch`), a glyph inside a word may start off its device position, so
 * neighbouring glyphs share a piece of one letter-spacing: measured against PowerPoint's PDF export of synthetic decks
 * (TJ group sums within 0.5 px at 600 dpi), 0.25 px keeps every match of a cut wherever the letter-spacing changes
 * (541 of 588 boxes of one glyph repeated, 3022 of 4081 groups of mixed words, against 3017) with a third fewer pieces
 * on mixed words; 0.5 px loses 238 of those boxes.
 */
const IN_WORD_TOLERANCE_PX = 0.25;
/**
 * How much further under its width each piece of a word cut after each full-width character is laid out, half a
 * unit: Chromium shapes a character its fallback face draws a hair off the advance read here, and rounds each span's
 * width up, once per span: four Han characters at 8pt that fill their box exactly, one span each, came out a unit
 * wider than in one span, and the fourth broke onto a line of its own.
 */
const UNDER_FULL_WIDTH = BREAK_UNIT / 2;
/** Float noise in a line's device width against its text area's (GridCursor.line): a line exactly as wide fits. */
const WRAP_NOISE = 1e-6;
/** Float noise in a width that is a whole number of break units, kept from flooring a whole one away. */
const FLOAT_NOISE = 1e-9;
/** A character the East Asian faces a run falls back to draw 1em wide: Han, kana, Hangul, CJK and full-width punctuation. */
const FULL_WIDTH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\ufe30-\ufe4f\uff00-\uff60]/u;

/** The letter-spacing's precision, px: 1e-6 px over a word's characters stays far below UNDER_BREAK_UNIT and keeps the HTML short. */
export const SPACING_DIGITS = 1e6;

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
export function fallsBackFullWidth(character: string, font: GlyphAdvances): boolean {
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

const floorBreakUnit = (width: number) => Math.floor(width * BREAK_UNITS_PER_PX + FLOAT_NOISE) / BREAK_UNITS_PER_PX;
const ceilBreakUnit = (width: number) => Math.ceil(width * BREAK_UNITS_PER_PX - FLOAT_NOISE) / BREAK_UNITS_PER_PX;
const spacing = (value: number): Px => px(Math.round(value * SPACING_DIGITS) / SPACING_DIGITS);

/**
 * The letter-spacing that lays each word of `text` out as wide as PowerPoint does, `charSpacingPt` included: each
 * advance at `sizePt` rounded to the nearest `gridPt`, plus the font's pair kerning as `kerning` says (on the
 * PowerPoint target each pair rounded to 1/14400 in, `kernGridPt`). Natural for a font without a space, which keeps
 * the natural advances; without a grid or a font the caller keeps them.
 *
 * A line fits in PowerPoint while the sum of its rounded advances and pairs, without its trailing spaces, is no wider
 * than the box floored to the grid (zero tolerance, `wrapWidthGridPt`). Every such width is a whole number of kern
 * steps, 0.005pt (1/150 px), so a line PowerPoint wraps is at least that much wider than its box, from any start. The
 * profile's line breaker rounds each piece of a line (a word span, or the spaces between) up to a break unit, 1/512 px
 * (Blink's LayoutUnit at the print zoom of 8, where Chromium breaks the PDF's lines), and keeps it on the line while
 * the sum is within the box floored to a unit plus one (crates/pdf-core/src/text/layout.rs `break_lines`, Blink's
 * `LineBreaker::CanFitOnLine`). So each word ends where the run's rounded advances do, floored to a unit: the word
 * takes whatever its predecessors' rounding left over, and no error builds up along the run. Each stretch of spaces
 * takes its rounded width rounded up to a unit, so the word after it starts under a unit before PowerPoint's start or
 * up to a unit past it. A line laid out so is never wider than its box plus a unit when PowerPoint keeps it, and at
 * least a unit wider when PowerPoint wraps it, whether it starts on the grid or off it, as after a kern pair or a
 * charSpacing off the grid: measured against PowerPoint's PDF export of a synthetic deck (64 kerned lines ending
 * within a few kern steps of their box, #395), Chromium and the WASM renderer break all 64 as PowerPoint does, where a
 * LayoutUnit (1/64 px, 0.0117pt) kept the 10 lines one kern step past their box. A tab starts the sums again, from its
 * tab stop.
 * Kerned, PowerPoint kerns each pair on its left glyph's advance, so a pair whose left glyph is the space before a
 * break leaves the line's width with that space, and one whose left glyph ends the line stays in it (target/
 * powerpoint.ts). Kerning is the `kern` table's (GlyphAdvances.kerning), the only one PowerPoint reads but in a CFF
 * face without one, whose GPOS pairs GlyphAdvances.kerning holds instead, and the
 * renderers draw every run on the grid unkerned (`font-kerning: none`, normalize/text.ts): they would kern from GPOS,
 * which differs from the `kern` table in Calibri Light, Constantia and Cambria and leaves Segoe UI and Palatino
 * Linotype unkerned (#399). So a word's letter-spacing carries each pair whose left character is in it, and a pair whose left glyph is a space goes to the spaces' own span (`spaces`): the word ends where
 * PowerPoint's does, and the spaces before Arial's " T" take that pair.
 * Each pair's left character is a piece of the word of its own, a span whose letter-spacing carries the pair, so every
 * glyph sits where PowerPoint's does to a break unit: with the pairs spread over the word, a glyph inside a 48pt word sat up to 4.3pt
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
 * shortcut: a break inside a word after a hyphen sees the word's spacing spread evenly, its start off PowerPoint's by
 * the word's rounding; spread it by character when a deck shows the difference.
 * shortcut: FreeType sets Chromium's font size in 1/64 device px, truncated, so at the print zoom (8) its advances are
 * up to 1/(512 x size px) narrower than the font's when the drawn size is not a whole number of 1/64 px (normalize/
 * text.ts rounds a size it moves to the 1/600 in grid to one): a long line can then come out several break units
 * narrower than laid out here; the WASM renderer uses the exact size. Size the words for that truncation if a line a
 * kern step past its box fits in Chromium.
 * `boldWideningPt` widens every advance, the space's too, and each device width by as much (`syntheticBoldAdvance`);
 * `boldDevicePx` widens each device width inside a word by that many device px, the layout unchanged (its `inWordFaces`).
 * `drawing` is the face a fallback draws the run's full-width characters in: with it a word of them takes device widths,
 * each its glyph's in `drawing` (1em where `drawing` lacks it).
 * `drawnSizePt` is the size the renderers draw the glyphs at (`NormalizedTextRun.drawnFontSize`): the letter-spacing
 * takes their natural advances at it, so the words still end where the rounded advances at `sizePt` do.
 */
export function advanceGridWordSpacing(
    text: string,
    sizePt: number,
    font: GlyphAdvances,
    gridPt: number,
    charSpacingPt: number,
    kerning: PairKerning,
    cursor: GridCursor = { rounded: 0, laidOut: 0 },
    after = "",
    drawnSizePt = sizePt,
    inWord: InWordAdvances = { kind: "layout" },
    boldWideningPt = 0,
    boldDevicePx = 0,
    drawing?: GlyphAdvances,
): GridSpacing {
    const spaceAdvance = font.advances.get(" ".codePointAt(0) ?? 0);
    const continued = cursor.word;
    // How far the last word ended before its layout end (GridCursor.trim), for the spaces after it.
    let trim = cursor.trim ?? 0;

    cursor.word = undefined;
    cursor.trim = undefined;
    if (spaceAdvance === undefined) {
        cursor.rounded = 0;
        cursor.laidOut = 0;
        cursor.gaps = undefined;
        cursor.line = undefined;

        return { kind: "natural" };
    }

    const sizePx = pointsToPixels(pt(sizePt));
    const gridPx = pointsToPixels(pt(gridPt));
    const charSpacing = pointsToPixels(pt(charSpacingPt));
    // Natural advance of a character drawn at `drawnSizePt` and rounded advance at `sizePt`, px; one the font does not
    // map is 1em when FULL_WIDTH (its fallback face draws it so), else neither widened nor narrowed.
    const advance = (character: string) => {
        const units = font.advances.get(character.codePointAt(0) ?? 0);
        const em = units === undefined ? (FULL_WIDTH.test(character) ? 1 : 0) : units / font.unitsPerEm;

        return { natural: pointsToPixels(pt(em * drawnSizePt)), rounded: Math.round((em * sizePt) / gridPt) * gridPx + pointsToPixels(pt(boldWideningPt)) };
    };
    // Pair kerning of `left` then `right` in font units; none unkerned, or without a character on either side.
    const kernUnits = (left: string | undefined, right: string | undefined) => {
        if (kerning.kind === "none" || left === undefined || right === undefined) {
            return 0;
        }

        return font.kerning?.get(left.codePointAt(0) ?? 0)?.get(right.codePointAt(0) ?? 0) ?? 0;
    };
    // Pair kerning of `left` then `right` in px, on `kerning`'s grid.
    const kern = (left: string | undefined, right: string | undefined) => {
        if (kerning.kind === "none") {
            return 0;
        }

        const pairPt = (kernUnits(left, right) * sizePt) / font.unitsPerEm;

        // Math.round rounds a half up: on the magnitude, that is half away from zero.
        return pointsToPixels(pt(kerning.grid.kind === "unrounded" ? pairPt : Math.sign(pairPt) * Math.round(Math.abs(pairPt) / kerning.grid.gridPt) * kerning.grid.gridPt));
    };
    const space = advance(" ");
    // Each space is laid out as wide as its rounded advance, rounded up to a unit, and a little under that.
    const spaceWidth = ceilBreakUnit(space.rounded + charSpacing);
    // How much under its width a piece of `count` characters is laid out, besides UNDER_BREAK_UNIT.
    const glyphsUnder = (count: number) => count * pointsToPixels(pt(drawnSizePt)) * UNDER_PER_GLYPH_PX;
    const spaceSpacing = spaceWidth - UNDER_BREAK_UNIT - glyphsUnder(1) - space.natural;
    const words: (Px | readonly NormalizedWordPiece[])[] = [];
    // `rounded`: PowerPoint's width of the paragraph so far; `laidOut`: the profile's, on whole break units.
    let { rounded, laidOut } = cursor;
    let line = cursor.line ?? { rounded: 0, laidOut: 0 };
    // Whether a word from `rounded` to `end` goes to the next line (GridCursor.line): it is not the line's first and ends past the area.
    const wraps = (end: number) => inWord.kind === "device" && cursor.area !== undefined && rounded > line.rounded && ((end - line.rounded) * inWord.rule.dotsPerInch) / CSS_PX_PER_INCH > cursor.area.width + WRAP_NOISE;
    const spaces: Px[] = [];
    let ownSpaces = false;
    const pieces = runPieces(text).map(piece => [...piece]);
    // Whether a word's glyphs go at device widths with InWordAdvances "device": without charSpacing, each in the font, or
    // with `drawing` each a full-width character a fallback face draws or a break marker.
    const takesDeviceWidths = (characters: readonly string[]) =>
        charSpacingPt === 0 && (characters.every(character => font.advances.has(character.codePointAt(0) ?? 0)) || (drawing !== undefined && characters.every(character => fallsBackFullWidth(character, font) || BREAK_MARKER.test(character))));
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
            line = { rounded: 0, laidOut: 0 };
            trim = 0;
            cursor.gaps = undefined;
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
            const nextWord = next ?? (last && cursor.next !== undefined && cursor.next.word !== "" ? [...cursor.next.word] : undefined);
            const restarts = last && cursor.next?.restarts === true;

            rounded += width + inner + edge;
            // Its kerned width rounded up to a unit, so the word after it starts within a unit of PowerPoint's start;
            // spaces as wide as `spaceWidth` each take the run's letter-spacing, others a span of their own.
            // The trim of the word before them too, so the word after them starts where it would. In a right-aligned or
            // centred paragraph a word after them with in-word device widths starts on its first glyph's device position
            // (devicePositions), on a break unit: measured against PowerPoint's PDF export of synthetic decks, the second
            // word of "Dolor sit" in Arial 12pt starts 0.4 px (600 dpi) past its layout start, and lines end there.
            // In a box or cell whose width is known (`area`), each stretch of spaces before it in its line after the first
            // moves it `gapLeadPx` further left; the word keeps its end, so the line keeps its start (#857). A word that
            // starts a line PowerPoint wraps to starts it on its layout start, and the line's device positions and
            // stretches count from there (GridCursor.line). Spaces that end a run see the next run's first word: kerned
            // with it (`next`), else the cursor's (GridCursor.next), which starts on its device position with no lead
            // and counts the stretches again when its options differ from this run's (#859). Measured against
            // PowerPoint's PDF export of synthetic decks (Arial, Calibri and Times New Roman 8 to 24pt, 1,400 lines of
            // 2 to 8 words, left-aligned, right-aligned and centred, wrapped, soft-broken and split into runs): 90% of
            // word starts land within 0.5 px (600 dpi) of PowerPoint's from the line's first glyph, from 65%.
            // shortcut: a line PowerPoint breaks without spaces (East Asian text, a word longer than the line) keeps
            // counting from the line before; count it when a deck of such lines shows the difference.
            let stretch = ceilBreakUnit(width + inner + edge) + trim;
            // Where the word after them ends on the layout, for whether it starts the next line (GridCursor.line).
            let nextEnd = rounded;

            for (const [at, character] of (nextWord ?? []).entries()) {
                nextEnd += advance(character).rounded + kern(nextWord?.[at - 1], character);
            }

            if (nextWord !== undefined && wraps(nextEnd)) {
                // It starts the next line on its layout start, the line's device positions from there.
                line = { rounded, laidOut: laidOut + stretch };
                cursor.gaps = 0;
            } else if (cursor.endsByDevice === true && inWord.kind === "device" && nextWord !== undefined && isWord(nextWord.join("")) && takesDeviceWidths(nextWord)) {
                const devicePerPx = inWord.rule.dotsPerInch / CSS_PX_PER_INCH;
                const [start = 0] = devicePositions([], (rounded - line.rounded) * devicePerPx, inWord.rule);
                let lead = 0;

                if (restarts) {
                    cursor.gaps = 0;
                } else if (cursor.area !== undefined) {
                    cursor.gaps = (cursor.gaps ?? 0) + 1;
                    lead = (cursor.gaps - 1) * inWord.rule.gapLeadPx;
                }

                stretch = floorBreakUnit(line.laidOut + (start - lead) / devicePerPx) - laidOut;
            }

            trim = 0;
            if (stretch === characters.length * spaceWidth) {
                spaces.push(spacing(spaceSpacing));
            } else {
                spaces.push(spacing((stretch - UNDER_BREAK_UNIT - glyphsUnder(characters.length) - characters.length * space.natural) / characters.length));
                ownSpaces = true;
            }

            laidOut += stretch;
        } else if (inWord.kind === "device" && takesDeviceWidths(characters)) {
            // PowerPoint's in-word positions (`DeviceAdvanceRule`, devicePositions), from the word's start on the layout:
            // the word cut into pieces of one letter-spacing each, each ending where the next glyph starts, floored to a
            // break unit, and the last piece ending where the word's sums do. Each glyph steps its
            // device width at the drawn size's ppem, the hdmx width or else its advance scaled and rounded, kerned in
            // whole px; its layout advance is the rounded one plus its pair, as above. A character the run's face lacks
            // steps the width of the face that draws it (`drawing`), rounded up to an even px where `evenFallbackWidths`,
            // a break marker none.
            const { rule, evenFallbackWidths } = inWord;
            const devicePerPx = rule.dotsPerInch / CSS_PX_PER_INCH;
            const ppem = Math.round((drawnSizePt * rule.dotsPerInch) / POINTS_PER_INCH);
            const glyphs: DeviceGlyph[] = [];
            const naturals: number[] = [];
            // Where each glyph starts on the layout, px from the paragraph's start as `rounded` is.
            const layoutStarts: number[] = [];
            let roundedSum = 0;
            let pairs = 0;

            for (const [at, character] of characters.entries()) {
                layoutStarts.push(rounded + roundedSum + pairs);
                const last = at === characters.length - 1;
                const right = last ? (next === undefined || next.includes("\t") ? undefined : next[0]) : characters[at + 1];
                const advanced = advance(character);
                const pair = kern(character, right);
                const codePoint = character.codePointAt(0) ?? 0;
                const face = drawing === undefined || font.advances.has(codePoint) ? font : drawing;
                const units = face.advances.get(codePoint) ?? (fallsBackFullWidth(character, font) ? face.unitsPerEm : 0);
                const scaled = face.deviceWidths?.get(ppem)?.get(codePoint) ?? Math.round((units * ppem) / face.unitsPerEm);
                const device =
                    (evenFallbackWidths === true && face !== font && face.advances.has(codePoint) ? 2 * Math.ceil(scaled / 2) : scaled) +
                    Math.round((kernUnits(character, right) * ppem) / font.unitsPerEm) +
                    Math.round((boldWideningPt * rule.dotsPerInch) / POINTS_PER_INCH) +
                    boldDevicePx;

                glyphs.push({ device, ideal: (advanced.rounded + pair) * devicePerPx });
                naturals.push(advanced.natural);
                roundedSum += advanced.rounded;
                if (!last) {
                    pairs += pair;
                }
            }

            const total = naturals.length;
            const wordPieces: NormalizedWordPiece[] = [];
            // Its pieces hold one full-width character each, a span of their own, as in the layout (below).
            const perGlyph = characters.some(character => fallsBackFullWidth(character, font));
            // Where the target breaks such a word in a box that wraps (#754): each full-width character is a break
            // opportunity, and one whose rounded end, from its line's start, is past the area starts the next line, as a
            // word does (`wraps`). Each line's glyphs count their device positions from its own start, and the glyph that
            // ends a line ends where the layout does, so the device widths move no break: with them counted from the
            // line before, a glyph up to 0.56 px ahead of the layout at a line's end moved the break of boxes that fit the
            // layout exactly (tests/eastAsianLineBreak.test.ts). `starts`: each line's first glyph and its layout start.
            const starts: { at: number; rounded: number }[] = [{ at: 0, rounded: line.rounded }];

            if (perGlyph && cursor.area !== undefined && cursor.area.wraps !== false) {
                for (const [at, start] of layoutStarts.entries()) {
                    const lineStart = starts[starts.length - 1]?.rounded ?? line.rounded;
                    const glyphEnd = start + (glyphs[at]?.ideal ?? 0) / devicePerPx;

                    if (start > lineStart && (glyphEnd - lineStart) * devicePerPx > cursor.area.width + WRAP_NOISE) {
                        starts.push({ at, rounded: start });
                    }
                }
            }

            // Each line's device positions, from its start.
            const positions: number[] = [];

            for (const [index, { at, rounded: lineStart }] of starts.entries()) {
                const to = starts[index + 1]?.at ?? total;

                positions.push(...devicePositions(glyphs.slice(at, to), (index === 0 ? rounded - lineStart : 0) * devicePerPx, rule));
            }

            const first = positions[0] ?? 0;
            const lastStart = starts[starts.length - 1];

            // The word's last line is the line the next words count from.
            if (starts.length > 1 && lastStart !== undefined) {
                line = { rounded: lastStart.rounded, laidOut: floorBreakUnit(lastStart.rounded) };
                cursor.gaps = 0;
            }

            rounded += pairs + edge + roundedSum;
            // In a right-aligned or centred paragraph the word ends at its last glyph's device end (GridCursor
            // .endsByDevice), from the paragraph's start, on a break unit, before or past its layout end; its glyphs
            // start on their device positions. Measured against PowerPoint's PDF export of synthetic decks: right-aligned and
            // centred lines start within 0.5 px (600 dpi) of PowerPoint's for 98% and 87% of table cells, from 23% and
            // 38%, and for every right-aligned text box line.
            // shortcut: a line's last word fits by its device end too, so a line ending within its trim of the wrap width
            // can take or leave that word unlike the layout (unmeasured; no line moved on those decks); move the trim
            // into the renderers' alignment if a deck shows one.
            const layoutEnd = floorBreakUnit(rounded);
            // Its last glyph's device end, device px from the paragraph's start as `rounded` is.
            const deviceEnd = (positions[total - 1] ?? first) + (glyphs[total - 1]?.device ?? 0);
            // Device px from the line's start (GridCursor.line).
            // Where a line ending with the word ends for the renderers to start it where PowerPoint does (`area`). A
            // right-aligned line starts on a whole device px from the box's edge, rounded. A centred line starts half
            // the area's remainder plus a whole device px into the area: PowerPoint centres the floored area in the
            // unfloored one, then half the room left, floored after a quarter px. Measured against PowerPoint's PDF
            // export of synthetic decks (Arial 12pt, text boxes and table cells 630 to 750 px (600 dpi) wide at insets
            // 0 to 60 px, text boxes on eight slide sizes, dense number tables in three faces): 99% to 100% of 504
            // right-aligned and 504 centred lines start within 0.2 px of where this puts them, 91% to 100% of the other
            // decks' within 0.15 px, all within 0.5 px.
            // shortcut: `deviceEnd` counts from the paragraph's start, which is on a whole device px only where a line
            // starts after spaces (or at the paragraph's start); a line starting at a run's start can sit up to 1 px off.
            let alignedEnd = deviceEnd;

            if (cursor.area !== undefined) {
                const { align, left, width, remainder } = cursor.area;

                alignedEnd = align === "right" ? left + width - Math.round(left + width - deviceEnd) : width - remainder - 2 * Math.floor((width - deviceEnd) / 2 + 0.25);
            }

            trim = cursor.endsByDevice === true && cursor.area?.align !== "left" ? floorBreakUnit(layoutEnd - line.laidOut - alignedEnd / devicePerPx) : 0;
            const end = layoutEnd - trim;
            // Where glyph `at` starts, px from the word's start; glyph `total` is the word's end, the layout's. A glyph that
            // starts a line after the word's first starts where the layout does, the line's next ones from there, and the
            // line's first glyph is at least its layout advance wide, so the line before cannot take it.
            const target = (at: number) => {
                if (at >= total) {
                    return end - laidOut;
                }

                let lineIndex = 0;

                while ((starts[lineIndex + 1]?.at ?? total) <= at) {
                    lineIndex += 1;
                }

                const lineStart = starts[lineIndex];

                if (lineIndex === 0 || lineStart === undefined) {
                    return ((positions[at] ?? first) - first) / devicePerPx;
                }

                const from = floorBreakUnit(lineStart.rounded) - laidOut;
                const position = from + (positions[at] ?? 0) / devicePerPx;

                return at === lineStart.at + 1 ? Math.max(position, from + (glyphs[lineStart.at]?.ideal ?? 0) / devicePerPx) : position;
            };
            let from = 0;
            let start = laidOut;

            // The longest pieces whose glyphs, at one letter-spacing, each start within IN_WORD_TOLERANCE_PX of their device
            // positions, greedily from the word's start.
            while (from < total) {
                let to = from + 1;
                let natural = naturals[from] ?? 0;

                for (let candidate = from + 2; !perGlyph && candidate <= total; candidate++) {
                    const candidateNatural = natural + (naturals[candidate - 1] ?? 0);
                    const each = (target(candidate) - target(from) - candidateNatural) / (candidate - from);
                    let pen = target(from);
                    let fits = true;

                    for (let at = from; at < candidate; at++) {
                        if (Math.abs(pen - target(at)) * devicePerPx > IN_WORD_TOLERANCE_PX) {
                            fits = false;
                            break;
                        }

                        pen += (naturals[at] ?? 0) + each;
                    }

                    if (!fits) {
                        break;
                    }

                    to = candidate;
                    natural = candidateNatural;
                }

                const last = to === total;
                const cutAt = last ? end : floorBreakUnit(laidOut + target(to));
                const under = (last ? UNDER_BREAK_UNIT : UNDER_IN_WORD) + (perGlyph ? UNDER_FULL_WIDTH : 0);

                wordPieces.push({ characters: to - from, spacing: spacing((cutAt - start - under - glyphsUnder(to - from) - natural) / (to - from)) });
                start = cutAt;
                from = to;
            }

            // A word that goes on into the next run leaves it the pieces past this run's characters.
            const { before, after: rest } = cutPieces(wordPieces, piece.length);

            words.push(wordEntry(before));
            if (joins) {
                cursor.word = rest;
            }

            laidOut = end;
        } else {
            // The renderers draw the word unkerned: its letter-spacing carries its pairs. Each pair's left character is
            // a piece of its own, the pair in its letter-spacing, so the pair moves only the glyphs after it, as
            // PowerPoint's does: each piece but the last ends where the rounded advances and pairs so far do, floored to
            // a break unit, as a word does. No break opportunity is added, so the word's start and end, and the lines,
            // stay as they were.
            const wordPieces: NormalizedWordPiece[] = [];
            let natural = 0;
            let count = 0;
            let start = laidOut;
            let roundedSum = 0;
            let pairs = 0;
            // A word of full-width characters is cut after each one (below): each piece lays out half a unit further under.
            const under = characters.some(character => fallsBackFullWidth(character, font)) ? UNDER_BREAK_UNIT + UNDER_FULL_WIDTH : UNDER_BREAK_UNIT;
            // Ends the piece so far where the word's sums are now.
            const cut = () => {
                const end = floorBreakUnit(rounded + pairs + roundedSum);

                wordPieces.push({ characters: count, spacing: spacing((end - start - under - glyphsUnder(count) - natural) / count) });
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
            const end = floorBreakUnit(rounded);

            wordPieces.push({ characters: count, spacing: spacing((end - start - under - glyphsUnder(count) - natural) / count) });
            // A word that goes on into the next run leaves it the pieces past this run's characters.
            const { before, after: rest } = cutPieces(wordPieces, piece.length);

            words.push(wordEntry(before));
            if (joins) {
                cursor.word = rest;
            }

            laidOut = end;
            trim = 0;
        }
    }

    cursor.rounded = rounded;
    cursor.laidOut = laidOut;
    cursor.line = line;
    if (trim !== 0) {
        cursor.trim = trim;
    }

    return { kind: "grid", spacing: { space: spacing(spaceSpacing), words, ...(ownSpaces ? { spaces } : {}) } };
}
