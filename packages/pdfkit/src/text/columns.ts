// Text stacked in columns (`wordArtVert` and `wordArtVertRtl` on the PowerPoint target), laid out as pdf-core's
// `Columns::place`: each character upright on a line of its own, stepping its face's height down its column; words wrap
// to the next column, columns stand side by side across the box. Each character is a line of the layout as horizontal
// text draws it, upright: its fragment's `x` across the box, its line's baseline down it.
import { LAYOUT_UNITS_PER_PX } from "@pdflapas/model";
import { type Face, uprightMetrics } from "#src/fonts";
import type { BoxLayout, ColumnUnderlines, Line, PlacedBullet } from "./layout";
import type { Run, TextBox } from "./read";
import { type Features, features, type Shaper } from "./shaper";

/** An empty run's U+200B and the profile's no-break U+2060: they take part in breaking only, and take no cell here. */
const INVISIBLE: ReadonlySet<string> = new Set(["​", "⁠"]);
/** What an empty paragraph lays out, never drawn. */
const EMPTY = "\u200B";
/** Variation selectors, which stay with the character before them. */
const VARIATION_SELECTOR = /[︀-️]/;

/** One character of a column. */
type Character = {
    readonly run: Run;
    readonly face: Face;
    readonly text: string;
    readonly size: number;
    readonly features: Features;
    /** Its advance across the column. */
    readonly advance: number;
    /** Its face's upright ascent (vhea, else hhea) and its pitch down the column: ascent, descent and letter spacing. */
    readonly ascent: number;
    readonly pitch: number;
    /** Its face's hhea ascent, where its underline cell starts above. */
    readonly lineAscent: number;
    /** Its run's cell across the column: height and baseline. */
    readonly cell: readonly [number, number];
    readonly blank: boolean;
    /** A soft break comes before it: it starts a column. */
    readonly soft: boolean;
};

/** A placed character: its baseline down the box and its column. */
type Placed = { readonly character: Character; readonly baseline: number; readonly column: number };

/**
 * Lays out the box's paragraphs in columns `room` px long, every font size and cell scaled by `scale`. Each paragraph's
 * columns stand side by side across the box after its space before; right to left, they are mirrored across them all.
 */
export function layoutColumns(box: TextBox, room: number, scale: number, shaper: Shaper, missing: (run: Run) => void): BoxLayout {
    const laid: { placed: Placed[]; across: number[]; reference: number; shift: number; wrapShift: number; cellRoom: number; bullets: PlacedBullet[]; bulletAcross: number[] }[] = [];
    let y = 0;
    let longest = 0;

    for (const paragraph of box.paragraphs) {
        const metrics = paragraph.columns ?? { cellRoom: 0, markHeight: paragraph.lineHeight, shift: 0, wrapShift: 0 };
        // Each character centred across the widest cell, then moved to its column's middle.
        let widestCell = Math.max(paragraph.lineHeight, metrics.markHeight);

        for (const run of paragraph.runs) {
            widestCell = Math.max(widestCell, run.cell?.height ?? 0);
        }

        const reference = widestCell * scale;
        const characters: Character[] = [];
        // An empty paragraph still takes one column, of an undrawn U+200B in its first run, as pdf-core lays it out.
        const anyText = paragraph.runs.some(run => Array.from(run.text).some(character => !INVISIBLE.has(character)));
        const runs = anyText ? paragraph.runs : paragraph.runs.slice(0, 1);

        for (const [index, run] of runs.entries()) {
            const chain = shaper.chain(run.face);
            const size = run.size * scale;
            const runFeatures = features(run.kerning, run.letterSpacing);
            const cell: readonly [number, number] = run.cell ? [run.cell.height * scale, run.cell.baseline * scale] : [paragraph.lineHeight * scale, paragraph.baseline * scale];
            let first = true;

            if (!chain.found) {
                missing(run);
            }

            for (const character of anyText ? run.text : EMPTY) {
                const last = characters.at(-1);

                if (anyText && INVISIBLE.has(character)) {
                    continue;
                }

                if (VARIATION_SELECTOR.test(character) && last?.run === run) {
                    characters.splice(-1, 1, { ...last, text: last.text + character });
                    continue;
                }

                const codePoint = character.codePointAt(0) ?? 0;
                const face = chain.faces.find(candidate => candidate.font.hasGlyphForCodePoint(codePoint)) ?? chain.faces[0];

                if (!face) {
                    continue;
                }

                // Its face's vhea ascent and descent where it has vertical metrics, as Chromium steps an upright glyph by
                // its vmtx advance; else its hhea ones.
                const em = size / face.font.unitsPerEm;
                const vertical = uprightMetrics(face);
                const [ascent, descent] = vertical.kind === "vhea" ? [vertical.ascent * size, vertical.descent * size] : [face.font.ascent * em, -face.font.descent * em];

                characters.push({
                    run,
                    face,
                    text: character,
                    size,
                    features: runFeatures,
                    // Letter spacing goes down the column, not across it.
                    advance: shaper.width(face, character, size, runFeatures, 0),
                    ascent,
                    pitch: ascent + descent + run.letterSpacing,
                    lineAscent: face.font.ascent * em,
                    cell,
                    blank: character.trim() === "",
                    // The first character of a run after a soft break, the paragraph's first run aside.
                    soft: first && index > 0 && run.softBreakBefore,
                });
                first = false;
            }
        }

        // Where the text starts along the first column (after a bullet's marker) and along the others (its indent).
        const markerAt = paragraph.indent + paragraph.textIndent;
        const starts = paragraph.bullet ? [markerAt + (paragraph.bullet.textStart ?? -paragraph.textIndent), paragraph.indent] : [0, 0];
        const start = (column: number) => (column === 0 ? (starts[0] ?? 0) : (starts[1] ?? 0));
        const limit = (column: number) => (box.wrap ? room - start(column) + 1 / LAYOUT_UNITS_PER_PX : Infinity);
        const placed: Placed[] = [];
        // Each column's end along it (its last character that is not a space), and the largest parts of its cells above
        // and below their baselines, as PowerPoint adds them.
        const extents: { length: number; baseline: number; descent: number }[] = [];
        let [column, at, i] = [0, 0, 0];

        while (i < characters.length) {
            // A token: a word, then the spaces after it, cut at a soft break.
            let j = i;

            while (characters[j] && !characters[j]?.blank && (j === i || !characters[j]?.soft)) {
                j++;
            }

            let k = j;

            while (characters[k]?.blank && (k === i || !characters[k]?.soft)) {
                k++;
            }

            let word = 0;

            for (const character of characters.slice(i, j)) {
                word += character.pitch;
            }

            if (at > 0 && (characters[i]?.soft || at + word > limit(column))) {
                [column, at] = [column + 1, 0];
            }

            for (const [offset, character] of characters.slice(i, k).entries()) {
                // A word longer than a column is cut where it reaches the end; spaces hang past it.
                if (i + offset < j && at > 0 && at + character.pitch > limit(column)) {
                    [column, at] = [column + 1, 0];
                }

                placed.push({ character, baseline: start(column) + at + character.ascent, column });
                const extent = extents[column] ?? { length: 0, baseline: 0, descent: 0 };

                extents[column] = {
                    length: character.blank ? extent.length : start(column) + at + character.pitch,
                    baseline: Math.max(extent.baseline, character.cell[1]),
                    descent: Math.max(extent.descent, character.cell[0] - character.cell[1]),
                };
                at += character.pitch;
            }

            i = k;
        }

        let paragraphLongest = 0;

        for (const extent of extents) {
            paragraphLongest = Math.max(paragraphLongest, extent.length);
        }

        longest = Math.max(longest, paragraphLongest);
        y += paragraph.spaceBefore;

        const lastExtent = extents.at(-1);

        // The last column also holds the paragraph mark.
        if (lastExtent) {
            const mark = [metrics.markHeight * scale, paragraph.markBaseline * scale] as const;

            extents[extents.length - 1] = { ...lastExtent, baseline: Math.max(lastExtent.baseline, mark[1]), descent: Math.max(lastExtent.descent, mark[0] - mark[1]) };
        }

        // Each column along the box, as `text-align` places a vertical line.
        const along = box.wrap ? room : paragraphLongest;
        const alignShift = (index: number) => {
            const slack = along - (extents[index]?.length ?? 0);

            return paragraph.align === "center" ? slack / 2 : paragraph.align === "right" ? slack : 0;
        };
        // Each column's left side, its characters moved from the middle of `reference` to its own.
        const lefts: number[] = [];
        let left = y;

        for (const extent of extents) {
            lefts.push(left + (extent.baseline + extent.descent - reference) / 2);
            left += extent.baseline + extent.descent;
        }

        const across: number[] = [];
        const shifted: Placed[] = [];

        for (const entry of placed) {
            shifted.push({ ...entry, baseline: entry.baseline + alignShift(entry.column) });
            across.push(lefts[entry.column] ?? y);
        }

        // The marker steps its characters from its start down the first column, one a line, each centred across it.
        const bullets: PlacedBullet[] = [];
        const bulletAcross: number[] = [];
        const bulletFace = paragraph.bullet ? shaper.chain(paragraph.bullet.face) : undefined;

        if (paragraph.bullet && bulletFace && placed.length) {
            let markerPen = markerAt + alignShift(0);

            for (const character of paragraph.bullet.text) {
                const codePoint = character.codePointAt(0) ?? 0;
                const face = bulletFace.faces.find(candidate => candidate.font.hasGlyphForCodePoint(codePoint)) ?? bulletFace.faces[0];

                if (!face) {
                    continue;
                }

                const size = paragraph.bullet.size * scale;
                const em = size / face.font.unitsPerEm;
                const [ascent, descent] = [face.font.ascent * em, -face.font.descent * em];
                const advance = shaper.width(face, character, size, features(true, 0), 0);

                bullets.push({ bullet: { ...paragraph.bullet, text: character }, face, size, x: (reference - advance) / 2, baseline: markerPen + ascent });
                bulletAcross.push(across[0] ?? y);
                markerPen += ascent + descent + (paragraph.bullet.letterSpacing ?? 0);
            }
        }

        laid.push({ placed: shifted, across, reference, shift: metrics.shift, wrapShift: metrics.wrapShift, cellRoom: metrics.cellRoom * scale, bullets, bulletAcross });
        y = left + paragraph.spaceAfter;
    }

    const lines: Line[] = [];
    const bullets: PlacedBullet[] = [];
    const columns: ColumnUnderlines[] = [];

    for (const paragraph of laid) {
        const rtl = box.direction === "stackedColumnsRightToLeft";
        // Right to left, each column's left side mirrored across the columns' extent; then each character moved across
        // its column, those of every column but the last by the wrap shift more.
        const mirror = (x: number) => (rtl ? y - x - paragraph.reference : x);
        const lastAcross = paragraph.across.at(-1);
        const characters: { character: Character; baseline: number; left: number; column: number }[] = [];

        for (const [index, { character, baseline }] of paragraph.placed.entries()) {
            if (character.text === EMPTY) {
                continue;
            }

            const given = paragraph.across[index] ?? 0;
            const left = mirror(given) + paragraph.shift + (given === lastAcross ? 0 : paragraph.wrapShift);
            const glyphLeft = left + (paragraph.reference - character.advance) / 2;

            characters.push({ character, baseline, left: glyphLeft, column: mirror(given) });
            // A raised or lowered run (CSS `top`) moves its glyph and strike down the column, not its cell.
            const at = { along: 0, down: character.run.shift };

            lines.push({
                fragments: [{ run: character.run, face: character.face, text: character.text, size: character.size, features: character.features, x: glyphLeft, width: character.advance, glyphsAt: at, decorationAt: at, upright: false }],
                top: baseline - character.ascent,
                height: character.pitch,
                baseline,
            });
        }

        for (const [index, bullet] of paragraph.bullets.entries()) {
            bullets.push({ ...bullet, x: bullet.x + mirror(paragraph.bulletAcross[index] ?? 0) + paragraph.shift });
        }

        // The underlines down each column, as pdf-core's draw_column_underlines: one band per run per column, from its
        // first character's cell to the end of its last that is not a space, or of its spaces too when another run's
        // character follows them in the column; the column's bands lie left of its widest underlined character's
        // advance. A run's word spans share its underline, so the underline names the run.
        let open: { run: Run; face: Face; size: number; start: number; end: number; at: number; key: object } | undefined;
        let openWidest = { advance: 0, left: 0 };
        let spaces = 0;
        let bands: ColumnUnderlines["bands"][number][] = [];
        let columnAt = 0;
        let widest: { advance: number; left: number; index: number } | undefined;
        const close = (band: NonNullable<typeof open>) => {
            if (band.at !== columnAt) {
                if (widest) {
                    columns.push({ at: widest.left, bands, holder: widest.index });
                }

                [bands, widest, columnAt] = [[], undefined, band.at];
            }

            if (!widest || openWidest.advance > widest.advance) {
                widest = { ...openWidest, index: bands.length };
            }

            bands.push({ run: band.run, face: band.face, size: band.size, start: band.start, end: band.end });
        };

        for (const { character, baseline, left, column } of characters) {
            const key = character.run.underline ?? character.run;
            const top = baseline - character.lineAscent - paragraph.cellRoom;

            if (open && (open.key !== key || open.at !== column)) {
                const band = open.at === column ? { ...open, end: Math.max(open.end, spaces) } : open;

                open = undefined;
                close(band);
            }

            if (!character.run.underline) {
                continue;
            }

            if (character.blank) {
                spaces = top + character.pitch;
                continue;
            }

            if (open) {
                open.end = top + character.pitch;
                if (character.advance > openWidest.advance) {
                    openWidest = { advance: character.advance, left };
                }
            } else {
                openWidest = { advance: character.advance, left };
                open = { run: character.run, face: character.face, size: character.size, start: top, end: top + character.pitch, at: column, key };
            }
        }

        if (open) {
            close(open);
        }

        if (widest) {
            columns.push({ at: widest.left, bands, holder: widest.index });
        }
    }

    return { lines, bullets, width: longest, height: y, tabsCapped: false, columns };
}
