// Draws a laid-out text box: highlights, glyphs, decorations, links and bullets, on the profile's line boxes.
import { type Effect, sameEffect } from "#src/effect/index";
import { linkUrlCheck, pixelsToPoints, pointsToPixels, pt, px } from "@pdflapas/model";
import { type Face, uprightMetrics } from "#src/fonts";
import type { Drawn } from "#src/dom";
import { captureFill, captureGlyphs, captureStroke, fill, type GlyphPiece, glyphs, type Paint, stroke, useFace } from "#src/paint";
import { PDF_MITER_LIMIT } from "#src/path";
import { type BoxLayout, EAST_ASIAN, type Fragment, type Line, layoutText, MAX_TAB_REBREAK_BYTES, type PlacedBullet } from "./layout";
import type { Decoration, DecorationPiece, Paragraph, Run, TextBox } from "./read";
import { layoutColumns } from "./columns";
import { features } from "./shaper";

export type Frame = {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
};

/** A text box in the frame its lines run in: `box` with its padding and anchor turned, `frame` at 0, 0, and `matrix` from it to the page. */
export type Turned = { readonly box: TextBox; readonly frame: Frame; readonly matrix: readonly [number, number, number, number, number, number] };

/**
 * The frame `box`'s lines run in, as pdf-core's draw_text turns it: vertical ones (and East Asian and Mongolian vertical
 * ones without East Asian text, whose glyphs lie as `text-orientation: sideways` turns them) down the box with the first
 * line at the right, vertical270 ones up it with the first line at the left. Mongolian lines stack from the left: its
 * anchor is the far side and measureBox mirrors its lines. Stacked columns run down the box and stand side by side
 * from its left (right to left, from its right: the anchor's far side), their characters upright: the frame turned
 * for measuring only, its matrix a translation, as pdf-core draws them in the box's own frame (drawLayout swaps back).
 */
export function turnBox(box: TextBox, frame: Frame): Turned {
    const [top, right, bottom, left] = box.padding;
    const { x, y, width, height } = frame;
    const turned = { x: 0, y: 0, width: height, height: width };

    switch (box.direction) {
        case "horizontal":
            return { box, frame, matrix: [1, 0, 0, 1, 0, 0] };
        case "vertical270":
            return { box: { ...box, padding: [left, top, right, bottom] }, frame: turned, matrix: [0, -1, 1, 0, x, y + height] };
        case "stackedColumns":
        case "stackedColumnsRightToLeft": {
            const flip = box.direction === "stackedColumnsRightToLeft";
            const anchor = flip && box.anchor === "flex-start" ? "flex-end" : flip && box.anchor === "flex-end" ? "flex-start" : box.anchor;

            return { box: { ...box, padding: [left, bottom, right, top], anchor }, frame: turned, matrix: [1, 0, 0, 1, x, y] };
        }
        case "mongolianVertical": {
            const anchor = box.anchor === "flex-start" ? "flex-end" : box.anchor === "flex-end" ? "flex-start" : box.anchor;

            return { box: { ...box, padding: [right, bottom, left, top], anchor }, frame: turned, matrix: [0, 1, -1, 0, x + width, y] };
        }
        default:
            return { box: { ...box, padding: [right, bottom, left, top] }, frame: turned, matrix: [0, 1, -1, 0, x + width, y] };
    }
}

/** Lays the box's text out in `width` px, the box's padding taken off. */
export function measureBox(paint: Paint, box: TextBox, width: number): BoxLayout {
    const missing = (run: Run) => paint.missingFace(run.face.family, paint.shaper.chain(run.face));
    const room = width - box.padding[1] - box.padding[3];

    if (box.direction === "stackedColumns" || box.direction === "stackedColumnsRightToLeft") {
        return layoutColumns(box, room, paint.shaper, missing);
    }

    const layout = layoutText(box, room, paint.shaper, missing);

    if (box.direction !== "mongolianVertical") {
        return layout;
    }

    // `mongolianVert` stacks its lines from the left, the turned frame's far side: each line's slot mirrored across the
    // text, its baseline as far from the slot's top (the glyphs' top, at the right) as before.
    const lines: Line[] = [];
    const bullets: PlacedBullet[] = [];

    for (const line of layout.lines) {
        const top = layout.height - line.top - line.height;

        lines.push({ ...line, top, baseline: top + line.baseline - line.top });
    }

    for (const bullet of layout.bullets) {
        const line = layout.lines.find(candidate => bullet.baseline >= candidate.top && bullet.baseline <= candidate.top + candidate.height);
        const top = line ? layout.height - line.top - line.height : 0;

        bullets.push({ ...bullet, baseline: line ? top + bullet.baseline - line.top : layout.height - bullet.baseline });
    }

    return { ...layout, lines, bullets };
}

/** The content top of `layout` placed in `frame` by the box's anchor (`align-items`), the box's padding taken off. */
export function anchorTop(box: TextBox, layout: BoxLayout, frame: Frame): number {
    const [padTop, , padBottom] = box.padding;
    const slack = frame.height - padTop - padBottom - layout.height;
    const offset = box.anchor === "center" ? slack / 2 : box.anchor === "flex-end" ? slack : 0;

    return frame.y + padTop + offset;
}

/** Lays the box out in `frame`, shrinking it as its `data-text-fit` rule says; returns the layout and its content top. */
export function layoutBox(paint: Paint, box: TextBox, frame: Frame): { layout: BoxLayout; top: number; height: number } {
    const [padTop, padRight, padBottom, padLeft] = box.padding;
    const innerWidth = frame.width - padLeft - padRight;
    let innerHeight = frame.height - padTop - padBottom;
    let layout = measureBox(paint, box, frame.width);

    // Each level lays out a copy of the box: its font scale sets the sizes, in whole pt as LibreOffice rounds them
    // (ImpEditEngine::SeekCursor), its spacing scale the line heights and paragraph spacing too. A line moves as its
    // data-text-fit-line says (ImpEditEngine::CreateLines): a `fixed` height does not follow the font, `fixed` and
    // `bottom` lines keep the part below each baseline, scaled, at their bottom, and a `top` line keeps its baseline
    // unless that falls below `share` of the line.
    if (box.fit.kind === "shrink") {
        for (const { font, spacing } of box.fit.levels) {
            if (layout.height <= innerHeight + box.fit.tolerance && layout.width <= innerWidth + box.fit.tolerance) {
                break;
            }

            const scaled = (size: number) => (font === 1 ? size : pointsToPixels(pt(Math.max(1, Math.round(Math.round(pixelsToPoints(px(size))) * font)))));
            const paragraphs: Paragraph[] = [];

            for (const paragraph of box.paragraphs) {
                let largest = 0;
                const runs: Run[] = [];

                for (const run of paragraph.runs) {
                    const ratio = scaled(run.size) / run.size;

                    largest = Math.max(largest, run.size);
                    runs.push({ ...run, size: scaled(run.size), ...(run.cell ? { cell: { height: run.cell.height * ratio, baseline: run.cell.baseline * ratio } } : {}) });
                }

                // The line follows its largest run's size.
                const ratio = largest > 0 ? scaled(largest) / largest : font;
                const { bullet, columns, shrinkLine = { kind: "top", share: 1 } } = paragraph;
                const lineHeight = paragraph.lineHeight * (shrinkLine.kind === "fixed" ? 1 : ratio) * spacing;
                const moved = (baseline: number) => (shrinkLine.kind === "top" ? Math.min(baseline * ratio, shrinkLine.share * lineHeight) : lineHeight - (paragraph.lineHeight - baseline) * ratio);

                paragraphs.push({
                    ...paragraph,
                    runs,
                    lineHeight,
                    baseline: moved(paragraph.baseline),
                    markBaseline: moved(paragraph.markBaseline),
                    breakBaseline: moved(paragraph.breakBaseline),
                    ...(paragraph.lineExtents ? { lineExtents: { ...paragraph.lineExtents, baselines: paragraph.lineExtents.baselines.map(entry => ({ ...entry, baseline: moved(entry.baseline) })) } } : {}),
                    spaceBefore: paragraph.spaceBefore * spacing,
                    spaceAfter: paragraph.spaceAfter * spacing,
                    ...(bullet ? { bullet: { ...bullet, size: scaled(bullet.size) } } : {}),
                    ...(columns ? { columns: { ...columns, cellRoom: columns.cellRoom * ratio, markHeight: columns.markHeight * ratio * spacing } } : {}),
                });
            }

            layout = measureBox(paint, { ...box, paragraphs }, frame.width);
        }
    }

    // `fit: resize` writes the height as min-height: the box grows to its text (a turned one in drawBox, along its lines).
    if (box.fit.kind === "resize" && box.direction === "horizontal") {
        innerHeight = Math.max(innerHeight, layout.height);
    }

    const height = innerHeight + padTop + padBottom;

    return { layout, top: anchorTop(box, layout, { ...frame, height }), height };
}

/** A decoration band in px: its top `top` below the baseline, `thickness` tall. */
type Band = {
    readonly top: number;
    readonly thickness: number;
};

/** The font's metrics in px at `size`: hhea ascent and descent, post underline band, OS/2 strikeout band. */
function metrics(face: Face, size: number) {
    const font = face.font;
    const scale = size / font.unitsPerEm;
    const os2 = font["OS/2"] as { yStrikeoutPosition?: number; yStrikeoutSize?: number } | undefined; // `as`: the declared Os2Table omits these fields
    const underline: Band = { top: -font.underlinePosition * scale, thickness: font.underlineThickness * scale };
    const strike: Band = { top: -(os2?.yStrikeoutPosition ?? 0) * scale, thickness: (os2?.yStrikeoutSize ?? font.underlineThickness) * scale };

    return { ascent: font.ascent * scale, descent: -font.descent * scale, underline, strike };
}

/** The thinnest decoration band, px, as pdf-core draws it. */
const MIN_THICKNESS = 0.5;
/** Slack, in grid steps, for a height that floating point puts a hair past a step (pdf-core's GRID_EPSILON). */
const GRID_EPSILON = 1e-3;
/** Widest gap, px, between two underline stretches of a line that one continues (pdf-core's SEGMENT_JOIN_PX). */
const JOIN_PX = 1e-3;
/** Half a 1/600 in step, px: upright baselines closer than this take the lowest's band together (pdf-core's LOWEST_BASELINE_PX). */
const LOWEST_BASELINE_PX = 0.08;
/**
 * Dashes, half-waves and zigzag halves one render draws for underlines and strikes, as many as tiny-skia dashes one
 * stroke into (path.ts MAX_DASH_COUNT). Each is a path in the PDF (about 0.4 us and 190 bytes of PDFKit buffer), and
 * their count grows with a run's width over its dash length, not with the HTML: four letters spaced 1e7 pt with a
 * dashed underline cut millions (4 s, +1.7 GB). A slide of dotted lines spends a few thousand.
 */
const MAX_RENDER_DECORATION_PIECES = 1_000_000;

/** A decoration's band in px at `size`: the HTML's em band, else the face's (`fallback`). */
function decorationBand(decoration: Decoration, fallback: Band, size: number): Band {
    return decoration.band ? { top: decoration.band.top * size, thickness: decoration.band.thickness * size } : fallback;
}

/** A run's part of a line a decoration is drawn under, from `start` to `end` px, on the baseline `y`. */
type Stretch = {
    readonly run: Run;
    readonly face: Face;
    readonly size: number;
    readonly y: number;
    readonly start: number;
    readonly end: number;
    /** Where its strike ends: `end`, or before the line's hanging spaces with `data-strike-trim`. */
    readonly strikeEnd: number;
};

/**
 * Draws `decoration`'s pieces around `band` along `stretch` (docs/HTML_PROFILE.md "Underline and strike geometry"):
 * stripes and zigzags filled, waves stroked, lengths in the band's thickness (at least MIN_THICKNESS).
 */
function decorate(paint: Paint, decoration: Decoration, band: Band, stretch: Stretch): void {
    const t = Math.max(band.thickness, MIN_THICKNESS);
    const top = stretch.y + band.top;
    const { start, end } = stretch;
    const width = end - start;
    const filled: DecorationPiece[] = [];
    // The dashes, half-waves and zigzag halves the pieces cut the stretch into, counted before any is drawn.
    let count = 0;

    for (const piece of decoration.pieces) {
        if (piece.kind === "line") {
            let period = 0;

            for (const length of piece.dashes) {
                period += length * t;
            }

            count += period > 0 ? Math.ceil(width / period) * (piece.dashes.length / 2) : 1;
        } else if (piece.kind === "wave") {
            count += Math.ceil(width / (piece.half * t));
        } else {
            const line = piece.lineInBand ? piece.line * t : piece.line;

            count += 2 * Math.ceil(width / Math.max(piece.height * t - line, line));
        }
    }

    // Not a finite count within the budget (a huge letter-spacing or a tiny dash makes millions): reported, not drawn.
    if (!(paint.budget.decorationPieces + count <= MAX_RENDER_DECORATION_PIECES)) {
        paint.report(`underlines and strikes past ${MAX_RENDER_DECORATION_PIECES} dashes, waves and zigzag steps per render are not drawn`);

        return;
    }

    paint.budget.decorationPieces += count;

    for (const piece of decoration.pieces) {
        if (piece.kind !== "wave") {
            filled.push(piece);
            continue;
        }

        // Cubic half-waves from the stretch's start, first control on their start and second at their middle, the
        // first up toward the baseline, as many as cover the stretch.
        const centre = top + piece.centre * t;
        const [half, amplitude] = [piece.half * t, piece.amplitude * t];
        const halves = Math.max(1, Math.ceil(width / half));
        const trace = (pen: PDFKit.PDFDocument) => {
            pen.moveTo(start, centre);
            for (let index = 0; index < halves; index++) {
                const from = start + half * index;

                pen.bezierCurveTo(from, centre, from + half / 2, index % 2 === 0 ? centre - amplitude : centre + amplitude, from + half, centre);
            }
        };

        paint.doc.save();
        trace(paint.doc);
        stroke(paint, decoration.color, piece.stroke);
        paint.doc.lineCap("butt").lineJoin("miter").miterLimit(PDF_MITER_LIMIT).undash().stroke();
        paint.doc.restore();
        captureStroke(paint, decoration.color, { width: piece.stroke, cap: "butt", join: "miter", miterLimit: PDF_MITER_LIMIT }, trace);
    }

    if (!filled.length) {
        return;
    }

    const trace = (pen: PDFKit.PDFDocument) => {
        for (const piece of filled) {
            if (piece.kind === "line") {
                // On a line band's grid, the height rounded to it at the band's thickness on it, as pdf-core's `grid_piece`.
                const grid = decoration.lineBand?.grid ?? 0;
                const tg = grid > 0 ? Math.max(1, Math.round(t / grid)) * grid : t;
                const steps = grid > 0 ? (piece.height * tg) / grid : 0;
                const height = grid > 0 ? (decoration.lineBand?.down ? Math.max(1, Math.floor(steps + GRID_EPSILON)) : Math.ceil(steps - GRID_EPSILON)) * grid : piece.height * t;
                const pieceTop = grid > 0 && !decoration.lineBand?.down && piece.top + piece.height >= 1 ? top + (piece.top + piece.height) * tg - height : top + piece.top * tg;

                if (!piece.dashes.length) {
                    pen.rect(start, pieceTop, width, height);
                    continue;
                }

                // Dashes on and off in turn from the stretch's start, the last one cut at its end.
                let x = start;

                for (let index = 0; x < end; index += 2) {
                    const on = (piece.dashes[index % piece.dashes.length] ?? 0) * t;

                    pen.rect(x, pieceTop, Math.min(on, end - x), height);
                    x += on + (piece.dashes[(index + 1) % piece.dashes.length] ?? 0) * t;
                }
            } else if (piece.kind === "zigzag") {
                // 45-degree slopes `line` px tall filling the piece's height, whole half-waves of `reach`, down first:
                // pdf-core's zigzag.
                const zigzagTop = top + piece.top * t;
                const line = piece.lineInBand ? piece.line * t : piece.line;
                const reach = Math.max(piece.height * t - line, line);
                const halves = Math.max(1, Math.ceil(width / reach));
                const edge = (index: number) => (index % 2 === 0 ? zigzagTop : zigzagTop + reach);

                pen.moveTo(start, zigzagTop);
                for (let index = 0; index <= halves; index++) {
                    pen.lineTo(start + reach * index, edge(index) + line);
                }

                for (let index = halves; index >= 0; index--) {
                    pen.lineTo(start + reach * index, edge(index));
                }

                pen.closePath();
            }
        }
    };

    trace(paint.doc);
    fill(paint, decoration.color);
    paint.doc.fill();
    captureFill(paint, decoration.color, trace);
}

/** pdf-core's cap on distinct glows per text box: each one is a mask of the whole box. */
const MAX_GLOWS_PER_BOX = 16;

/**
 * Draws `layout` with its content box's left edge at `left` and top at `top`, each distinct run glow under the
 * runs that glow with it (pdf-core's `draw_layout`), its underlines and strikes moved right and down by `shift`
 * (TextBox.decorationShift). A run's link to a URL the model refuses makes the document invalid, before anything is drawn.
 */
export function drawLayout(paint: Paint, layout: BoxLayout, along: number, across: number, shift: readonly [number, number] = [0, 0]): Drawn {
    // Stacked columns are laid out in the box's own frame, measured in its turned one (turnBox): its sides swap back.
    const [left, top] = layout.columns ? [across, along] : [along, across];
    // A band's top `offset` below the baseline `y`; on a `grid` above 0, from the text block's top, the baseline and the
    // offset each rounded to it, as pdf-core's `draw_decoration` (#794, #942).
    const onGrid = (y: number, offset: number, grid: number) => (grid > 0 ? top + (Math.round((y - top) / grid) + Math.round(offset / grid)) * grid : y + offset);
    const [shiftX, shiftY] = shift;
    // A decoration's stretch moved by the shift, once its band is placed on the grid from the unmoved text.
    const moved = (stretch: Stretch, end: number): Stretch => ({ ...stretch, y: stretch.y + shiftY, start: stretch.start + shiftX, end: end + shiftX });
    const glows: Effect[] = [];

    for (const line of layout.lines) {
        for (const { run } of line.fragments) {
            if (run.glow && !glows.some(glow => run.glow && sameEffect(glow, run.glow))) {
                glows.push(run.glow);
            }

            // A slide link carries href="#slide-N" too: data-slide decides, as in pdf-core.
            if (run.link?.slide === undefined && run.link?.href !== undefined) {
                const checked = linkUrlCheck(run.link.href, "a text run");

                if (checked.kind === "invalid") {
                    return { kind: "invalid", message: checked.message };
                }
            }
        }
    }

    if (layout.tabsCapped) {
        paint.report(`tab stops past ${MAX_TAB_REBREAK_BYTES} bytes of re-broken text in one paragraph measured before their lines wrapped`);
    }

    if (glows.length > MAX_GLOWS_PER_BOX) {
        paint.report(`${glows.length - MAX_GLOWS_PER_BOX} glows past the first ${MAX_GLOWS_PER_BOX} in one text box are not drawn`);
    }

    const draw = () => {
        // Highlight bands (`data-highlight-band`) first, under every glyph of the box, as PowerPoint draws them.
        for (const line of layout.lines) {
            for (const { run, size, x, width, decorationAt } of line.fragments) {
                if (run.highlight && run.highlightBand) {
                    const band = run.highlightBand;
                    const trace = (pen: PDFKit.PDFDocument) => pen.rect(left + x + decorationAt.along, top + line.baseline + decorationAt.down + band.top * size, width, band.thickness * size);

                    fill(paint, run.highlight);
                    trace(paint.doc);
                    paint.doc.fill();
                    captureFill(paint, run.highlight, trace);
                }
            }
        }

        for (const line of layout.lines) {
            const baseline = top + line.baseline;

            // The fragments drawn as one text object: adjacent pieces of one run (a line's words and spaces, which the
            // PowerPoint target lays out as runs of their own) in one face, size and baseline, as PowerPoint writes a
            // line's run (#836). A highlight is filled before its fragment's glyphs and upright East Asian text is drawn a
            // character at a time, so either draws on its own.
            const joined: Fragment[] = [];
            const drawJoined = () => {
                const [first] = joined;

                if (!first) {
                    return;
                }

                const { run, face, size } = first;
                const doc = paint.doc;
                const x = left + first.x + first.glyphsAt.along;
                const y = baseline + first.glyphsAt.down;
                const m = metrics(face, size);

                useFace(paint, face, size);
                // The face lacks the run's bold or italic style: synthesize it as the HTML says (pdf-core's text/draw.rs).
                const embolden = run.face.bold && !face.bold;
                const oblique = run.face.italic && !face.italic;

                doc.save();
                if (oblique) {
                    doc.transform(1, 0, -run.synthesis.italicShear, 1, run.synthesis.italicShear * y, 0);
                }

                const drawText = (pieces: readonly GlyphPiece[], on: number) => {
                    fill(paint, run.color);
                    if (embolden) {
                        stroke(paint, run.color, size * run.synthesis.boldStroke);
                    }

                    glyphs(paint, pieces, on, { fill: true, stroke: embolden });
                    // The silhouette is the filled glyphs, without the synthetic-bold or outline strokes, as pdf-core captures it.
                    for (const piece of pieces) {
                        captureGlyphs(paint, face, size, piece.text, piece.x, on, { ...piece, color: run.color, ...(run.glow ? { glow: run.glow } : {}) });
                    }

                    if (run.outline) {
                        stroke(paint, run.outline.color, run.outline.width);
                        glyphs(paint, pieces, on, { fill: false, stroke: true });
                    }
                };
                const piece = (text: string, at: number): GlyphPiece => ({ text, x: at, features: first.features, letterSpacing: run.letterSpacing });

                if (first.upright && EAST_ASIAN.test(first.text)) {
                    // eaVert and mongolianVert: each East Asian character turned back upright, as Chromium's `text-orientation:
                    // mixed` stands it (pdf-core's draw_glyphs): centred across the run's baseline moved by (ascent - descent)
                    // / 2 of its face, its baseline the face's vhea ascender (else its ascent) below its pen along the line;
                    // the other characters keep the line's turn. Synthetic italic leans an upright glyph about the run's
                    // baseline, or with `data-italic-pivot="edge"` about its advance's left edge.
                    const vertical = uprightMetrics(face);
                    const belowPen = vertical.kind === "vhea" ? vertical.ascent * size : m.ascent;
                    const middle = y - (m.ascent - m.descent) / 2;
                    let pen = x;
                    let pending = "";

                    for (const char of first.text) {
                        if (!EAST_ASIAN.test(char)) {
                            pending += char;
                            continue;
                        }

                        if (pending) {
                            drawText([piece(pending, pen)], y);
                            pen += paint.shaper.width(face, pending, size, first.features, run.letterSpacing);
                            pending = "";
                        }

                        const edge = middle + paint.shaper.width(face, char, size, first.features, 0) / 2;
                        const lean = oblique && run.italicPivotEdge ? run.synthesis.italicShear * (edge - y) : 0;

                        doc.save();
                        doc.transform(0, -1, 1, 0, pen + belowPen + lean, edge);
                        drawText([piece(char, 0)], 0);
                        doc.restore();
                        pen += paint.shaper.width(face, char, size, first.features, run.letterSpacing);
                    }

                    if (pending) {
                        drawText([piece(pending, pen)], y);
                    }
                } else {
                    const pieces: GlyphPiece[] = [];

                    for (const fragment of joined) {
                        pieces.push({ text: fragment.text, x: left + fragment.x + fragment.glyphsAt.along, features: fragment.features, letterSpacing: fragment.run.letterSpacing });
                    }

                    drawText(pieces, y);
                }

                doc.restore();
                joined.length = 0;
            };

            for (const fragment of line.fragments) {
                const { run, face, size } = fragment;
                const doc = paint.doc;
                const x = left + fragment.x + fragment.glyphsAt.along;
                const y = baseline + fragment.glyphsAt.down;
                const m = metrics(face, size);
                const highlighted = run.highlight && !run.highlightBand;
                const upright = fragment.upright && EAST_ASIAN.test(fragment.text);
                const first = joined[0];

                // Pieces of one run share its paint objects (read.ts copies the run per word).
                if (
                    first &&
                    (highlighted ||
                        upright ||
                        first.face !== face ||
                        first.size !== size ||
                        first.glyphsAt.down !== fragment.glyphsAt.down ||
                        first.run.color !== run.color ||
                        first.run.face !== run.face ||
                        first.run.synthesis !== run.synthesis ||
                        first.run.outline !== run.outline ||
                        first.run.glow !== run.glow)
                ) {
                    drawJoined();
                }

                if (run.highlight && highlighted) {
                    fill(paint, run.highlight);
                    const trace = (pen: PDFKit.PDFDocument) => pen.rect(x, y - m.ascent, fragment.width, m.ascent + m.descent);

                    trace(doc);
                    doc.fill();
                    captureFill(paint, run.highlight, trace);
                }

                joined.push(fragment);
                if (highlighted || upright) {
                    drawJoined();
                }

                const link = run.link;

                // A slide link carries href="#slide-N" too: data-slide decides, as in pdf-core. One to a slide with no
                // page was reported (document.ts) and gets no link.
                if (link?.slide !== undefined) {
                    if (paint.slides.has(link.slide)) {
                        doc.goTo(x, y - m.ascent, fragment.width, m.ascent + m.descent, `slide-${link.slide}`);
                    }
                } else if (link?.href !== undefined) {
                    // Checked above, before drawing.
                    doc.link(x, y - m.ascent, fragment.width, m.ascent + m.descent, link.href);
                }
            }

            drawJoined();

            // The line's decoration stretches: each run's fragments merged into one (its consecutive fragments on the
            // line, so a pattern runs on across them). Stacked in columns, a character's strike goes across it and its
            // underline down its column (below).
            const runs: Stretch[] = [];

            for (const fragment of line.fragments) {
                const { size, face } = fragment;
                const run = layout.columns && fragment.run.underline ? { ...fragment.run, underline: undefined } : fragment.run;

                if (!run.underline && !run.strike) {
                    continue;
                }

                const [x, y] = [left + fragment.x + fragment.decorationAt.along, baseline + fragment.decorationAt.down];
                const last = runs.at(-1);
                // A trimmed strike stops where the hanging spaces of a line the text wraps after start, as pdf-core's `line_segments`.
                const strikeEnd = x + (run.strike?.trim && line.wrapInkEnd !== undefined ? Math.min(fragment.width, line.wrapInkEnd - fragment.x) : fragment.width);

                if (last?.run === run) {
                    runs.splice(-1, 1, { ...last, start: Math.min(last.start, x), end: Math.max(last.end, x + fragment.width), strikeEnd: Math.max(last.strikeEnd, strikeEnd) });
                } else {
                    runs.push({ run, face, size, y, start: x, end: x + fragment.width, strikeEnd });
                }
            }

            // The line-band underlines of upright runs (`data-decoration-left`, each about its own baseline) move to the
            // lowest of their baselines, the largest in the turned frame, as PowerPoint draws them per line, and only the
            // runs on that baseline, within half a 1/600 in step, make the line's band (pdf-core's
            // `lower_upright_underlines`, #942); their strikes stay.
            const lowered = (stretch: Stretch) => stretch.run.decorationLeft !== undefined && stretch.run.underline?.lineBand !== undefined;
            let lowest = -Infinity;

            for (const stretch of runs) {
                if (lowered(stretch)) {
                    lowest = Math.max(lowest, stretch.y);
                }
            }

            const underlined = runs.map(stretch => (lowered(stretch) ? { ...stretch, y: lowest } : stretch));
            const onLowest = runs.filter(stretch => lowered(stretch) && lowest - stretch.y < LOWEST_BASELINE_PX);

            // The band a `data-underline-line-band` underline takes: the bands of the line's runs carrying it,
            // averaged by their stretches' widths, its thickness rounded to the grid a run states, as pdf-core's
            // `line_band`.
            let [bandWidth, bandTop, bandThickness, bandGrid] = [0, 0, 0, 0];

            for (const stretch of onLowest.length > 0 ? onLowest : runs) {
                const underline = stretch.run.underline;

                if (!underline?.lineBand) {
                    continue;
                }

                const band = decorationBand(underline, metrics(stretch.face, stretch.size).underline, stretch.size);
                const width = stretch.end - stretch.start;

                bandWidth += width;
                bandTop += width * band.top;
                bandThickness += width * band.thickness;
                bandGrid ||= underline.lineBand.grid;
            }

            const lineThickness = bandWidth > 0 && bandGrid > 0 ? Math.max(1, Math.round(bandThickness / bandWidth / bandGrid)) * bandGrid : bandThickness / bandWidth;

            // Each stretch's underline, drawn along it and the stretches after it it continues: a line-band underline
            // continues the one before it when both look alike, sit on one baseline and touch, so a dash pattern or
            // zigzag runs on across runs (pdf-core's `join_line_band`).
            const underlines = new Map<Stretch, { band: Band; end: number }>();
            let last: { stretch: Stretch; look: string } | undefined;

            for (const stretch of underlined) {
                const underline = stretch.run.underline;

                if (!underline || stretch.end <= stretch.start) {
                    continue;
                }

                if (!underline.lineBand || bandWidth <= 0) {
                    underlines.set(stretch, { band: decorationBand(underline, metrics(stretch.face, stretch.size).underline, stretch.size), end: stretch.end });
                    last = undefined;
                    continue;
                }

                const head = last && last.look === underline.lineBand.look && Math.abs(last.stretch.y - stretch.y) < JOIN_PX ? underlines.get(last.stretch) : undefined;

                if (head && Math.abs(stretch.start - head.end) < JOIN_PX) {
                    head.end = stretch.end;
                } else {
                    underlines.set(stretch, { band: { top: onGrid(stretch.y, bandTop / bandWidth, bandGrid) - stretch.y, thickness: lineThickness }, end: stretch.end });
                    last = { stretch, look: underline.lineBand.look };
                }
            }

            // The line's first line-band underline picks its double underlines' shape (#794), as pdf-core's `draw_layout`.
            const eastAsianLine = runs.find(stretch => stretch.run.underline?.lineBand)?.run.underline?.lineBand?.eastAsianStart ?? false;

            for (const [index, stretch] of runs.entries()) {
                const { run, face, size } = stretch;
                const under = underlined[index] ?? stretch;
                const underline = underlines.get(under);
                const lineBand = run.underline?.lineBand;

                if (run.underline && underline && eastAsianLine && lineBand?.eastAsian) {
                    decorate(paint, { ...run.underline, pieces: lineBand.eastAsian, lineBand: { ...lineBand, down: true } }, underline.band, moved(under, underline.end));
                } else if (run.underline && underline) {
                    decorate(paint, run.underline, underline.band, moved(under, underline.end));
                }

                if (run.strike && stretch.strikeEnd > stretch.start) {
                    const band = decorationBand(run.strike, metrics(face, size).strike, size);

                    decorate(paint, run.strike, { ...band, top: onGrid(stretch.y, band.top, run.strike.grid ?? 0) - stretch.y }, moved(stretch, stretch.strikeEnd));
                }
            }
        }

        // Stacked in columns, each column's underline bands down it, on its under side (its left) below the left side of
        // its widest underlined character's advance, as pdf-core's draw_column_bands: the line-band ones take the band of
        // the run holding that character, if it is a line-band one. No grid floors their tops.
        for (const column of layout.columns ?? []) {
            const holder = column.bands[column.holder];
            const shared = holder?.run.underline?.lineBand ? decorationBand(holder.run.underline, metrics(holder.face, holder.size).underline, holder.size) : undefined;

            paint.doc.save();
            paint.doc.transform(0, 1, -1, 0, left + column.at + shiftX, top + shiftY);
            for (const { run, face, size, start, end } of column.bands) {
                const underline = run.underline;

                if (!underline) {
                    continue;
                }

                const band = (underline.lineBand && shared) || decorationBand(underline, metrics(face, size).underline, size);
                const stretch = { run, face, size, y: 0, start, end, strikeEnd: end };
                // shortcut: a column takes the shape of its run's own East Asian start, as no deck has measured one.
                const eastAsian = underline.lineBand?.eastAsianStart && underline.lineBand.eastAsian;

                decorate(paint, eastAsian && underline.lineBand ? { ...underline, pieces: eastAsian, lineBand: { ...underline.lineBand, down: true } } : underline, band, stretch);
            }

            paint.doc.restore();
        }

        for (const { bullet, face, size, x, baseline } of layout.bullets) {
            useFace(paint, face, size);
            fill(paint, bullet.color);
            const options = { features: features(true, 0), letterSpacing: 0 };

            glyphs(paint, [{ ...options, text: bullet.text, x: left + x }], top + baseline, { fill: true, stroke: false });
            captureGlyphs(paint, face, size, bullet.text, left + x, top + baseline, { ...options, color: bullet.color });
        }
    };
    // Each glow captures only its own runs, so the glows nest around one drawing of the text.
    let nested: () => void = draw;

    for (const glow of glows.slice(0, MAX_GLOWS_PER_BOX)) {
        const inner = nested;

        nested = () => paint.effects.under(paint.doc, glow, true, paint.opacity, paint.report, inner);
    }

    nested();

    return { kind: "drawn" };
}
