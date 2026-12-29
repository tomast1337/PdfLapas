//! Drawing laid-out text boxes: glyph runs, outlines, highlights and decorations.

use std::ops::Range;
use std::sync::Arc;

use krilla::Data;
use krilla::color::rgb;
use krilla::geom::Quadrilateral;
use krilla::geom::{Point, Transform};
use krilla::paint::Stroke;
use krilla::surface::Surface;
use krilla::text::{Font, Glyph as _, GlyphId, KrillaGlyph};
use kurbo::{BezPath, Rect};
use parley::{BreakReason, FontStyle, FontWeight, GlyphRun, Layout, Line, PositionedLayoutItem};
use skrifa::instance::{LocationRef, Size};
use skrifa::raw::TableProvider;
use skrifa::raw::types::Tag;
use skrifa::{FontRef, MetadataProvider};

use crate::Renderer;
use crate::color::{Rgba, fill_of, unit};
use crate::effect::Effect;
use crate::effect::EffectSource;
use crate::link::page_quad;
use crate::model::{Decoration, DecorationPiece, DecorationShape, Synthesis, TextBox, TextDirection, VerticalAlign, ZigzagLine};
use crate::path::{rect_path, stroke_width, to_path};
use crate::text::layout::{
    BoxLayout, Brush, BulletMarker, ColumnCell, EMPTY_PARAGRAPH_TEXT, KEYCAP_BOX_ID, KeycapPaint, ParaLayout, RunPaint, RunRef, TextStroke,
    horizontal_advances, vertical_metrics,
};
use crate::text::outline::glyph_outlines;

/// Most distinct glows drawn under one text box.
const MAX_GLOWS_PER_BOX: usize = 16;

/// Thinnest band a decoration is drawn around, px (docs/HTML_PROFILE.md).
const MIN_DECORATION_PX: f32 = 0.5;
/// Widest gap, px, between two glyph runs of one run that still continue one decoration segment: parley sums their
/// offsets, so a run split by a style change meets itself again up to float rounding.
const SEGMENT_JOIN_PX: f32 = 1e-3;
/// Widest a font's box reaches from a glyph's pen position, in em: the full i16 range of `head`'s
/// box over the smallest units per em (1), so the text placement check holds for any font.
const FONT_BOX_EM: f64 = 65536.0;
/// Dashes, half-waves and zigzag halves one render draws for underlines and strikes: `MAX_RENDER_DECORATION_PIECES` in
/// packages/pdfkit/src/text/draw.ts. Their count grows with a run's width over its dash length, not with the HTML:
/// four letters spaced 1e7 px with a dashed underline took 16.6 s and +1.4 GB. A slide of dotted lines spends a few
/// thousand.
pub(crate) const MAX_RENDER_DECORATION_PIECES: usize = 1_000_000;

/// A decoration band in px: its top `offset` above the baseline (below it when negative), `size` tall.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct Band {
    pub(crate) offset: f32,
    pub(crate) size: f32,
}

/// What one decoration is drawn along: a run's part on one line.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Segment {
    /// The run's paint, its parley brush.
    pub(crate) paint: usize,
    /// The strike's segment, else the underline's.
    pub(crate) strike: bool,
    pub(crate) start: f32,
    pub(crate) end: f32,
    pub(crate) baseline: f32,
    /// The face's own band for this decoration: `post` for the underline, OS/2 for the strike.
    pub(crate) face: Band,
    pub(crate) font_size: f32,
    /// Its line starts with East Asian text: an underline takes its run's `underline_east_asian`, if any.
    pub(crate) east_asian: bool,
}

impl Segment {
    /// The band `shape` states, in em, else the face's.
    fn band(&self, shape: &DecorationShape) -> Band {
        match shape.band {
            Some(band) => Band {
                offset: band.offset * self.font_size,
                size: band.size * self.font_size,
            },
            None => self.face,
        }
    }
}

/// Fills `out` with the decoration segments of `line`, drawn with its top at `oy` and its start at `ox`: each run's
/// glyph runs on the line joined into one. With `trim`, a `data-strike-trim` strike stops where the spaces hanging past
/// the end of a line the text wraps after start.
pub(crate) fn line_segments(line: &Line<'_, Brush>, paints: &[RunPaint], (ox, oy): (f32, f32), trim: bool, out: &mut Vec<Segment>) {
    out.clear();
    // Where the line's hanging spaces start, along the line; parley hangs them at its right end, after its last glyph run.
    // shortcut: a line whose last glyph run is right to left keeps its strike there; trim it when a deck needs it.
    let mut hang_start = f32::INFINITY;
    if trim && matches!(line.break_reason(), BreakReason::Regular | BreakReason::Emergency) {
        let last = line.items().filter_map(|item| match item {
            PositionedLayoutItem::GlyphRun(glyph_run) => Some(glyph_run),
            PositionedLayoutItem::InlineBox(_) => None,
        });
        if let Some(last) = last.last()
            && !last.run().is_rtl()
        {
            hang_start = last.offset() + last.advance() - line.metrics().hanging_advance;
        }
    }
    for item in line.items() {
        let PositionedLayoutItem::GlyphRun(glyph_run) = item else { continue };
        let index = glyph_run.style().brush.0 as usize;
        let Some(paint) = paints.get(index) else { continue };
        let decoration = &paint.decoration;
        if decoration.underline.is_none() && decoration.strike.is_none() {
            continue;
        }
        let run = glyph_run.run();
        let metrics = run.font_metrics();
        let (baseline_offset, along) = paint.decoration_at.unwrap_or((paint.baseline_offset, paint.along));
        let start = ox + along + glyph_run.offset();
        let segment = |strike: bool, start: f32, end: f32| Segment {
            paint: index,
            strike,
            start,
            end,
            baseline: oy + glyph_run.baseline() - baseline_offset,
            face: if strike {
                Band {
                    offset: metrics.strikethrough_offset,
                    size: metrics.strikethrough_size,
                }
            } else {
                Band {
                    offset: metrics.underline_offset,
                    size: metrics.underline_size,
                }
            },
            font_size: run.font_size(),
            east_asian: false,
        };
        if decoration.strike.is_some() {
            let end = if decoration.strike_trim {
                glyph_run.advance().min(hang_start - glyph_run.offset())
            } else {
                glyph_run.advance()
            };
            if end > 0.0 {
                join_segment(out, segment(true, start, start + end));
            }
        }
        if decoration.underline.is_some() {
            join_segment(out, segment(false, start, start + glyph_run.advance()));
        }
    }
}

/// Adds `segment`, or continues the last segment of its kind when that one is its run's and ends where it starts.
fn join_segment(out: &mut Vec<Segment>, segment: Segment) {
    match out.iter_mut().rev().find(|s| s.strike == segment.strike) {
        Some(last) if last.paint == segment.paint && (segment.start - last.end).abs() < SEGMENT_JOIN_PX => last.end = segment.end,
        _ => out.push(segment),
    }
}

/// Joins each `data-underline-line-band` underline segment of a line to the one before it when both have one shape and
/// one colour, sit on one baseline and touch, so a dash pattern or zigzag runs on across runs, as PowerPoint draws
/// them (a dash underline on a 24pt then a 12pt run of a synthetic deck is one dash pattern of their shared band;
/// a colour change starts a new one). Run after `line_band`, which weighs each run by its own segment.
pub(crate) fn join_line_band(segments: &mut Vec<Segment>, paints: &[RunPaint]) {
    let key = |segment: &Segment| {
        let paint = paints.get(segment.paint).filter(|p| !segment.strike && p.decoration.underline_line_band)?;
        let shape = paint.decoration.underline.as_ref()?;
        Some((&shape.pieces, paint.decoration.underline_color.unwrap_or(paint.color)))
    };
    let mut kept = 0;
    for index in 0..segments.len() {
        let Some(&segment) = segments.get(index) else { break };
        let previous = segments.get_mut(..kept).and_then(|done| done.iter_mut().rev().find(|s| !s.strike));
        match previous {
            Some(last)
                if key(&segment).is_some()
                    && key(last) == key(&segment)
                    && (last.baseline - segment.baseline).abs() < SEGMENT_JOIN_PX
                    && (segment.start - last.end).abs() < SEGMENT_JOIN_PX =>
            {
                last.end = segment.end;
            }
            _ => {
                if let Some(slot) = segments.get_mut(kept) {
                    *slot = segment;
                }
                kept += 1;
            }
        }
    }
    segments.truncate(kept);
}

/// Moves the `data-underline-line-band` underlines of a line's upright runs (`data-decoration-left`, each about its own
/// win baseline) to the lowest
/// of their baselines, the one furthest toward the under side (the largest in the turned frame), as PowerPoint draws
/// them per line (#797). Returns the segments that were on that baseline, whose bands alone make the line's (#942:
/// 24pt Arial "Lorem " then MS Gothic in `eaVert` takes MS Gothic's 1.20pt band, then Yu Gothic Arial's 1.80pt one,
/// measured against PowerPoint's PDF export of synthetic decks), or None when the line has no such underline. Baselines
/// within `LOWEST_BASELINE_PX` count as one (24pt Calibri then Yu Gothic, 0.01pt apart: their bands averaged).
pub(crate) fn lower_upright_underlines(segments: &mut [Segment], paints: &[RunPaint]) -> Option<Vec<Segment>> {
    let upright = |segment: &Segment| {
        !segment.strike
            && paints
                .get(segment.paint)
                .is_some_and(|paint| paint.decoration_at.is_some() && paint.decoration.underline_line_band)
    };
    let lowest = segments.iter().filter(|s| upright(s)).map(|s| s.baseline).fold(f32::NEG_INFINITY, f32::max);
    let on_lowest: Vec<Segment> = segments
        .iter()
        .filter(|s| upright(s) && lowest - s.baseline < LOWEST_BASELINE_PX)
        .copied()
        .collect();
    for segment in segments.iter_mut() {
        if upright(segment) {
            segment.baseline = lowest;
        }
    }
    (!on_lowest.is_empty()).then_some(on_lowest)
}

/// Half a 1/600 in step: upright baselines closer than this take the lowest's band together.
const LOWEST_BASELINE_PX: f32 = 0.08;

/// The glyph run of `count` glyphs that follows the first `skip` clusters of its shaped run `run`, in visual order: its
/// clusters are the next ones up to its glyph count, with the ligature parts that follow. Fills `ranges` with each
/// glyph's source text, its cluster's, and returns how many clusters the glyph run takes.
pub(crate) fn glyph_run_clusters<B: parley::Brush>(run: &parley::Run<'_, B>, skip: usize, count: usize, ranges: &mut Vec<Range<usize>>) -> usize {
    ranges.clear();
    let mut clusters = 0;
    for cluster in run.visual_clusters().skip(skip) {
        if ranges.len() >= count && !cluster.is_ligature_continuation() {
            break;
        }
        clusters += 1;
        for _ in cluster.glyphs() {
            ranges.push(cluster.text_range());
        }
    }
    clusters
}

/// The band of a line's `data-underline-line-band` underlines: their own bands averaged by their segments' widths (a
/// 12pt then a 24pt Arial run on the PowerPoint target: 1.44pt thick, its top 2.06pt below the baseline, where 12pt
/// alone is 0.84/1.27 and 24pt alone 1.80/2.42, measured against its PDF export of a synthetic deck), its thickness
/// rounded to the grid a run states (`underline_line_grid`), at least one step. None when the line has no such
/// underline.
pub(crate) fn line_band(segments: &[Segment], paints: &[RunPaint]) -> Option<Band> {
    let (mut width, mut offset, mut size, mut grid) = (0.0, 0.0, 0.0, None);
    for segment in segments.iter().filter(|s| !s.strike) {
        let decoration = paints.get(segment.paint).map(|paint| &paint.decoration);
        if let Some((shape, line_grid)) = decoration
            .filter(|d| d.underline_line_band)
            .and_then(|d| d.underline.as_ref().map(|shape| (shape, d.underline_line_grid)))
        {
            let (advance, band) = (segment.end - segment.start, segment.band(shape));
            width += advance;
            offset += advance * band.offset;
            size += advance * band.size;
            grid = grid.or(line_grid);
        }
    }
    (width > 0.0).then(|| {
        let size = size / width;
        Band {
            offset: offset / width,
            size: grid.map_or(size, |grid| (size / grid).round().max(1.0) * grid),
        }
    })
}

/// Slack, in grid steps, for a height that f32 arithmetic puts a hair past a step (a step is 0.16 px, far above it).
const GRID_EPSILON: f32 = 1e-3;

/// A `line` piece `at` thicknesses down from the band's top and `height` tall, on a band `t` px thick: its offset from
/// the band's top and its height in px. On a `grid` (`data-underline-line-band`, step px and whether it rounds down)
/// the band's thickness is taken to the nearest step first (a stacked column's band is its widest run's own, stated
/// in em of a font size off the grid), then the height is rounded to it, up keeping the piece's edge at the band's
/// foot when it reaches it and its top otherwise, or down, at least one step, keeping its top (#794).
fn grid_piece(at: f32, height: f32, t: f32, grid: Option<(f32, bool)>) -> (f32, f32) {
    let Some((step, down)) = grid else { return (at * t, height * t) };
    let t = (t / step).round().max(1.0) * step;
    let steps = height * t / step;
    let gridded = if down {
        (steps + GRID_EPSILON).floor().max(1.0)
    } else {
        (steps - GRID_EPSILON).ceil()
    } * step;
    let y = if !down && at + height >= 1.0 { (at + height) * t - gridded } else { at * t };
    (y, gridded)
}

/// `piece` from `start` to `end` around the band `t` px thick from `top` (y down), a line's height on `grid`
/// (`grid_piece`): the path, and the width it is stroked with, or None when it is filled.
fn piece_path(piece: &DecorationPiece, start: f32, end: f32, top: f32, t: f32, grid: Option<(f32, bool)>) -> (BezPath, Option<f32>) {
    match piece {
        DecorationPiece::Line { top: at, height, dashes } => {
            let (offset, h) = grid_piece(*at, *height, t, grid);
            let y = top + offset;
            if dashes.is_empty() {
                return (rect_path(start, y, end - start, h, 0.0), None);
            }
            // The pattern starts again with each segment; the last dash is cut at its end.
            let mut path = BezPath::new();
            let mut x = start;
            for (i, length) in dashes.iter().cycle().enumerate() {
                if x >= end {
                    break;
                }
                let length = length * t;
                if i.is_multiple_of(2) {
                    path.extend(rect_path(x, y, length.min(end - x), h, 0.0));
                }
                x += length;
            }
            (path, None)
        }
        DecorationPiece::Wave {
            centre,
            amplitude,
            half,
            stroke,
        } => (wave(start, end, top + centre * t, amplitude * t, half * t), Some(*stroke)),
        DecorationPiece::Zigzag { top: at, height, line } => {
            let line = match *line {
                ZigzagLine::Px(px) => px,
                ZigzagLine::Thicknesses(n) => n * t,
            };
            (zigzag(start, top + at * t, end - start, height * t, line), None)
        }
    }
}

/// The dashes, half-waves or zigzag halves `piece_path` cuts a `width` px segment into around a band `t` px thick, as
/// the PDFKit renderer counts them; not finite for a width that is not.
fn piece_count(piece: &DecorationPiece, width: f32, t: f32) -> f64 {
    let width = f64::from(width);
    match piece {
        DecorationPiece::Line { dashes, .. } => {
            let period: f64 = dashes.iter().map(|&length| f64::from(length * t)).sum();
            if period > 0.0 {
                (width / period).ceil() * (dashes.len() / 2) as f64
            } else {
                1.0
            }
        }
        DecorationPiece::Wave { half, .. } => (width / f64::from(half * t)).ceil(),
        DecorationPiece::Zigzag { height, line, .. } => {
            let line = match *line {
                ZigzagLine::Px(px) => px,
                ZigzagLine::Thicknesses(n) => n * t,
            };
            2.0 * (width / f64::from((height * t - line).max(line))).ceil()
        }
    }
}

/// Cubic half-waves `half` long about `centre`, `amplitude` off it, the first up (toward the baseline) and the next
/// ones alternating, from `start` until they cover `end` (the last one runs past it): each half-wave's first control
/// point on its start, its second at its middle, as LibreOffice's PDF export draws them.
fn wave(start: f32, end: f32, centre: f32, amplitude: f32, half: f32) -> BezPath {
    // A finite length over a half-wave of at least MIN_DECORATION_LENGTH thicknesses: a whole count of at least 1.
    let halves = ((end - start) / half).ceil().max(1.0) as u32;
    let point = |x: f32, y: f32| (f64::from(x), f64::from(y));
    let mut path = BezPath::new();
    path.move_to(point(start, centre));
    for i in 0..halves {
        let x = start + half * i as f32;
        let peak = if i.is_multiple_of(2) { centre - amplitude } else { centre + amplitude };
        path.curve_to(point(x, centre), point(x + half / 2.0, peak), point(x + half, centre));
    }
    path
}

/// A zigzag `line` px tall filling `band` px from `top`, 45-degree slopes, from `start` down first, over whole
/// half-waves covering `advance`.
fn zigzag(start: f32, top: f32, advance: f32, band: f32, line: f32) -> BezPath {
    let reach = (band - line).max(line);
    // A finite advance over a positive reach: a whole count of at least 1.
    let halves = (advance / reach).ceil().max(1.0) as u32;
    let point = |i: u32, y: f32| (f64::from(start + reach * i as f32), f64::from(y));
    let edge = |i: u32| if i.is_multiple_of(2) { top } else { top + reach };
    let mut path = BezPath::new();
    path.move_to(point(0, top));
    for i in 0..=halves {
        path.line_to(point(i, edge(i) + line));
    }
    for i in (0..=halves).rev() {
        path.line_to(point(i, edge(i)));
    }
    path.close_path();
    path
}

/// Shears what is drawn on `baseline` (y down) by `shear` to the right above it and to the left below it.
fn oblique(baseline: f32, shear: f32) -> Transform {
    Transform::from_row(1.0, 0.0, -shear, 1.0, shear * baseline, 0.0)
}

/// A text link's clickable area on one line, and the run whose link it is.
pub(crate) struct LinkQuad {
    pub(crate) run: RunRef,
    pub(crate) quad: Quadrilateral,
}

/// `None` for a width pdf-writer cannot write (stroke_width).
pub(crate) fn stroke_of(Rgba(r, g, b, a): Rgba, width: f32) -> Option<Stroke> {
    Some(Stroke {
        paint: rgb::Color::new(r, g, b).into(),
        width: stroke_width(width)?,
        opacity: unit(a),
        ..Stroke::default()
    })
}

fn outline_stroke(outline: TextStroke) -> Option<Stroke> {
    Some(Stroke {
        miter_limit: outline.miter_limit,
        ..stroke_of(outline.color, outline.width)?
    })
}

impl Renderer {
    /// Draws the box and queues its runs' link annotations; a link the PDF cannot carry is an error.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn draw_text(&mut self, surface: &mut Surface, text: &TextBox, layout: &BoxLayout, x: f32, y: f32, w: f32, h: f32) -> Result<(), String> {
        let [top, right, bottom, left] = text.margin;
        let (ix, iy, iw, ih) = (x + left, y + top, w - left - right, h - top - bottom);
        // Local frame: u along the line, v along the block axis.
        let (frame, block) = match text.direction {
            TextDirection::Vertical | TextDirection::EastAsianVertical | TextDirection::MongolianVertical => {
                (Transform::from_row(0.0, 1.0, -1.0, 0.0, ix + iw, iy), iw)
            }
            TextDirection::Vertical270 => (Transform::from_row(0.0, -1.0, 1.0, 0.0, ix, iy + ih), iw),
            TextDirection::Horizontal | TextDirection::Stacked => (Transform::from_translate(ix, iy), ih),
            // Columns stack across the box: the anchor moves them from the first column's side.
            TextDirection::StackedColumns | TextDirection::StackedColumnsRightToLeft => (Transform::from_translate(ix, iy), iw),
        };
        // `.text-content` `transform: scaleX(-1)`: the frame mirrored about the text area's middle, x to 2cx - x.
        let frame = if text.mirrored {
            let cx = ix + iw / 2.0;
            Transform::from_row(-frame.sx(), frame.ky(), -frame.kx(), frame.sy(), 2.0 * cx - frame.tx(), frame.ty())
        } else {
            frame
        };
        let v0 = match text.vertical_align {
            VerticalAlign::Top => 0.0,
            VerticalAlign::Middle => (block - layout.height) / 2.0,
            VerticalAlign::Bottom => block - layout.height,
        };
        // `mongolianVert` anchors from the left, the turned frame's far side.
        let v0 = if text.direction == TextDirection::MongolianVertical {
            block - layout.height - v0
        } else {
            v0
        };
        // Columns: the anchor moves them across (right to left, top is the right side), the lines stay at the top.
        let (u0, v0) = match text.direction {
            TextDirection::StackedColumns => (v0, 0.0),
            TextDirection::StackedColumnsRightToLeft => (block - layout.height - v0, 0.0),
            _ => (0.0, v0),
        };
        let mut lines = |r: &mut Self, surface: &mut Surface| {
            surface.push_transform(&frame);
            // Its underlines and strikes move by the box's shift (#942), along and across its lines: right and down in
            // a horizontal box or one stacked in columns, whose frame only translates.
            r.decoration_shift = text.decoration_shift;
            // Highlight bands (`data-highlight-band`, #819) first, under every glyph of the box, as PowerPoint draws
            // them: each glyph run's advance, about its decorations' baseline and from where they start along the line.
            for para in &layout.paras {
                let baselines = layout.baselines.get(para.baselines.clone()).unwrap_or_default();
                for (line, baseline) in para.layout.lines().zip(baselines) {
                    let oy = v0 + para.y + baseline - line.metrics().baseline;
                    for item in line.items() {
                        let PositionedLayoutItem::GlyphRun(glyph_run) = item else { continue };
                        let Some(paint) = layout.paints.get(glyph_run.style().brush.0 as usize) else {
                            continue;
                        };
                        let (Some(color), Some(band)) = (paint.highlight, paint.highlight_band) else {
                            continue;
                        };
                        let (baseline_offset, along) = paint.decoration_at.unwrap_or((paint.baseline_offset, paint.along));
                        let size = glyph_run.run().font_size();
                        let top = oy + glyph_run.baseline() - baseline_offset - band.offset * size;
                        let start = u0 + para.x + along + glyph_run.offset();
                        r.fill(surface, &rect_path(start, top, glyph_run.advance(), band.size * size, 0.0), color);
                    }
                }
            }
            for para in &layout.paras {
                if let Some(BulletMarker {
                    text,
                    layout: marker,
                    x,
                    baselines,
                    across,
                }) = &para.marker
                {
                    if across.is_empty() {
                        let first = layout.baselines.get(para.baselines.start..para.baselines.start + 1).unwrap_or_default();
                        r.draw_layout(surface, marker, text, &layout.paints, (*x, v0 + para.y), (first, &[], None));
                    } else {
                        r.draw_layout(surface, marker, text, &layout.paints, (u0, v0), (baselines, across, None));
                    }
                }
                let baselines = layout.baselines.get(para.baselines.clone()).unwrap_or_default();
                let across = layout.line_x.get(para.baselines.clone()).unwrap_or_default();
                r.draw_layout(
                    surface,
                    &para.layout,
                    &para.text,
                    &layout.paints,
                    (u0 + para.x, v0 + para.y),
                    (baselines, across, Some(v0)),
                );
                if let Some(cells) = layout.cells.get(para.baselines.clone()).filter(|cells| !cells.is_empty()) {
                    r.draw_column_underlines(surface, para, &layout.paints, (baselines, across, cells), (u0 + para.x, v0 + para.y));
                }
            }
            r.decoration_shift = [0.0; 2];
            surface.pop();
            Ok(())
        };
        // Each distinct glow of the box goes under all of its text, as LibreOffice draws it.
        let mut glows: Vec<Effect> = Vec::new();
        for glow in layout.paints.iter().filter_map(|p| p.glow) {
            if !glows.contains(&glow) {
                glows.push(glow);
            }
        }
        // Each glow nests one more sub-stream (and call frame) and holds its own mask, so the
        // count is bounded: a box with thousands of distinct glows overflowed the wasm stack.
        // shortcut: glows past the limit are left out, not merged; capture them in one pass when
        // a real deck needs more distinct glows in one box.
        if glows.len() > MAX_GLOWS_PER_BOX {
            glows.truncate(MAX_GLOWS_PER_BOX);
            self.warn(format!(
                "text glows past the first {MAX_GLOWS_PER_BOX} distinct ones in a text box not rendered"
            ));
        }
        self.under_glows(surface, &glows, &mut lines)?;
        let mut quads = std::mem::take(&mut self.link_quads);
        let linked = quads.drain(..).try_for_each(|LinkQuad { run, quad }| {
            let run = text.paragraphs.get(run.paragraph as usize).and_then(|para| para.runs.get(run.run as usize));
            match run.and_then(|run| run.link.as_ref()) {
                Some(link) => self.add_link(link, quad),
                None => Ok(()),
            }
        });
        self.link_quads = quads;
        linked
    }

    fn under_glows(
        &mut self,
        surface: &mut Surface,
        glows: &[Effect],
        draw: &mut dyn FnMut(&mut Self, &mut Surface) -> Result<(), String>,
    ) -> Result<(), String> {
        match glows.split_first() {
            Some((glow, rest)) => self.under_effect(surface, glow, EffectSource::GlowingRuns, |r, surface| r.under_glows(surface, rest, draw)),
            None => draw(self, surface),
        }
    }

    /// The PDF font text is drawn in. krilla writes a font's OS/2 typo ascent and descent into its PDF font descriptor;
    /// for a TrueType font Chromium (Skia over FreeType) writes the ones FreeType reads, the hhea ones unless the font
    /// sets USE_TYPO_METRICS, and text extraction boxes each word by them. Where the two differ, text is drawn in a copy
    /// of the file whose typo ascent and descent are FreeType's, so its words extract where Chromium's do. A CFF font
    /// keeps krilla's: Chromium writes it as Type1C without an ascent or descent, so readers take its subset's FontBBox,
    /// which for a CJK face (glyphs on the ideographic em box) is its typo ascent and descent.
    /// shortcut: other CFF faces' subset bounds differ from their typo metrics; write the subset's glyph bounds if a
    /// fixture shows it.
    ///
    /// `coords` is the run's normalized location: a named instance's (Renderer::instance_locations) is drawn at it, any
    /// other at the font's default location.
    /// shortcut: a location fontique synthesizes for a weight (a bold run of a variable font's own family) draws the
    /// default outlines, as before named instances; map it to user coordinates when a deck shows the difference.
    pub(crate) fn pdf_font(&mut self, font: &parley::FontData, coords: &[i16]) -> Option<Font> {
        let location = crate::text::font::coords_key(coords.iter().copied());
        let user = self
            .instance_locations
            .get(&(font.data.id(), location.clone()))
            .filter(|_| font.index == 0)
            .cloned();
        let key = (font.data.id(), font.index, if user.is_some() { location } else { Vec::new() });
        if let Some(f) = self.pdf_fonts.get(&key) {
            return Some(f.clone());
        }
        let data = font.data.as_ref();
        let face = FontRef::from_index(data, font.index).ok()?;
        let metrics = face.metrics(Size::unscaled(), LocationRef::default());
        // Font units: whole numbers, unscaled.
        let freetype = (metrics.ascent as i16, metrics.descent as i16);
        let records = face.table_directory.table_records();
        let os2 = records.iter().find(|record| record.tag() == Tag::new(b"OS/2"));
        let truetype = records.iter().any(|record| record.tag() == Tag::new(b"glyf"));
        let typo = face.os2().ok().map(|os2| (os2.s_typo_ascender(), os2.s_typo_descender()));
        let bytes: Arc<dyn AsRef<[u8]> + Send + Sync> = match (os2, typo) {
            (Some(record), Some(typo)) if truetype && typo != freetype => {
                // sTypoAscender and sTypoDescender, at bytes 68 and 70 of every OS/2 table version.
                let at = record.offset() as usize + 68;
                let mut bytes = data.to_vec();
                if let Some(field) = bytes.get_mut(at..at + 4) {
                    let ([a0, a1], [d0, d1]) = (freetype.0.to_be_bytes(), freetype.1.to_be_bytes());
                    field.copy_from_slice(&[a0, a1, d0, d1]);
                }
                Arc::new(bytes)
            }
            _ => Arc::new(font.data.clone()),
        };
        let f = Font::new_variable(Data::from(bytes), font.index, user.as_deref().unwrap_or_default())?;
        self.pdf_fonts.insert(key, f.clone());
        Some(f)
    }

    /// Draws `layout` at `(ox, oy)` with line `i`'s baseline `baselines[i]` below `oy` (from
    /// `stack_lines`, where LibreOffice puts it), instead of where parley's font metrics would.
    pub(crate) fn draw_layout(
        &mut self,
        surface: &mut Surface,
        layout: &Layout<Brush>,
        text: &str,
        paints: &[RunPaint],
        (ox, oy): (f32, f32),
        // Each line's baseline, where a line stacked in columns starts across (BoxLayout::line_x; empty otherwise), and
        // the text block's top, which a grid band's top lies on the grid from (draw_decoration).
        (baselines, across, block): (&[f32], &[f32], Option<f32>),
    ) {
        let mut segments = std::mem::take(&mut self.decoration_segments);
        for (index, (line, baseline)) in layout.lines().zip(baselines).enumerate() {
            let oy = oy + baseline - line.metrics().baseline;
            let ox = ox + across.get(index).copied().unwrap_or(0.0);
            // The first glyph run of the text object being gathered in `self.glyphs`, and the pen after its last glyph:
            // adjacent runs of one paint, face, size and baseline (a line's words and spaces) are one text object, as
            // PowerPoint writes a line's run, with the step to each run's start on the glyph before it.
            let mut pending: Option<(GlyphRun<'_, Brush>, &RunPaint)> = None;
            let mut pen = 0.0;
            // A shaped run holds the text of every style drawn in one face and size; its glyph runs split it where the
            // style changes, in visual order. `skip` counts the clusters of the current run its earlier glyph runs took.
            let mut current = None;
            let mut skip = 0;
            for item in line.items() {
                match item {
                    PositionedLayoutItem::GlyphRun(glyph_run) => {
                        if current != Some(glyph_run.run().index()) {
                            current = Some(glyph_run.run().index());
                            skip = 0;
                        }
                        skip += glyph_run_clusters(glyph_run.run(), skip, glyph_run.glyphs().count(), &mut self.glyph_ranges);
                        #[allow(clippy::expect_used)] // internal invariant, stated in the message
                        let paint = paints
                            .get(glyph_run.style().brush.0 as usize)
                            .expect("layout_text sets every brush to the index of the paint it pushes alongside");
                        // A highlight is filled before its run's glyphs, so it ends the text object before it.
                        let joins = pending.as_ref().is_some_and(|(first, _)| {
                            let (a, b) = (first.run(), glyph_run.run());
                            first.style().brush.0 == glyph_run.style().brush.0
                                && (paint.highlight.is_none() || paint.highlight_band.is_some())
                                && a.font().data.id() == b.font().data.id()
                                && a.font().index == b.font().index
                                && a.font_size() == b.font_size()
                                && a.synthesis() == b.synthesis()
                                && a.normalized_coords() == b.normalized_coords()
                                && !a.is_rtl()
                                && !b.is_rtl()
                                && first.baseline() == glyph_run.baseline()
                                // A run starting on a whole px keeps its own Tm: summed from a Tf a hair under the
                                // run's size (26.666666 for 20pt), it would land a hair short, across the pixel edge
                                // a rasterizer snaps it to (full-width CJK puts every third glyph there).
                                && (ox + paint.along + glyph_run.offset()).fract() != 0.0
                        });
                        if !joins && let Some((first, first_paint)) = pending.take() {
                            self.draw_glyphs(surface, &first, first_paint, text, (ox + first_paint.along, oy));
                        }
                        if self.draw_glyph_run(surface, &glyph_run, paint, text, (ox + paint.along, oy), &mut pen) && pending.is_none() {
                            pending = Some((glyph_run, paint));
                        }
                    }
                    PositionedLayoutItem::InlineBox(b) => {
                        // A tab's box draws nothing; a keycap's names its run's paint.
                        let paint = b.id.checked_sub(KEYCAP_BOX_ID).and_then(|i| paints.get(usize::try_from(i).ok()?));
                        if let Some(paint) = paint
                            && let Some(keycap) = &paint.keycap
                        {
                            if let Some((first, first_paint)) = pending.take() {
                                self.draw_glyphs(surface, &first, first_paint, text, (ox + first_paint.along, oy));
                            }
                            // A box of no height sits with its bottom on the baseline.
                            self.draw_keycap(surface, paint, keycap, (ox + b.x, oy + b.y + b.height - paint.baseline_offset));
                        }
                    }
                }
            }
            if let Some((first, first_paint)) = pending.take() {
                self.draw_glyphs(surface, &first, first_paint, text, (ox + first_paint.along, oy));
            }
            // Decorations go along each run's whole part of the line, so a dash pattern or a wave does not restart where
            // parley splits the run.
            line_segments(&line, paints, (ox, oy), across.is_empty(), &mut segments);
            // Stacked in columns, a character's strike goes across it and its underline down its column (draw_column_underlines).
            if !across.is_empty() {
                segments.retain(|segment| segment.strike);
            }
            let lowest = lower_upright_underlines(&mut segments, paints);
            // The line's first underline picks its double underlines' shape (#794).
            let east_asian = segments
                .iter()
                .find(|s| !s.strike)
                .and_then(|s| paints.get(s.paint))
                .is_some_and(|paint| paint.decoration.underline_east_asian_start);
            for segment in &mut segments {
                segment.east_asian = east_asian;
            }
            let band = line_band(lowest.as_deref().unwrap_or(&segments), paints);
            join_line_band(&mut segments, paints);
            let [sx, sy] = self.decoration_shift;
            for segment in &segments {
                let shifted = Segment {
                    start: segment.start + sx,
                    end: segment.end + sx,
                    baseline: segment.baseline + sy,
                    ..*segment
                };
                self.draw_decoration(surface, paints, &shifted, band, block.map(|block| block + sy));
            }
        }
        self.decoration_segments = segments;
    }

    /// The underlines of a paragraph stacked in columns, as PowerPoint draws them (#713): one band down each column per
    /// run, from its first character's cell to the end of its last one that is not a space, or of its spaces too when
    /// another run's character follows them in the column, on the column's under
    /// side (its left) below the column's underline baseline, the left side of the advance of its widest underlined
    /// character (#769), in the run's shape and colour. A character's cell starts `cell_room` above its glyph's advance.
    /// The `data-underline-line-band` runs of a column share the band of the run with that widest character, the first
    /// on a tie; other runs keep their own.
    fn draw_column_underlines(
        &mut self,
        surface: &mut Surface,
        para: &ParaLayout,
        paints: &[RunPaint],
        (baselines, across, cells): (&[f32], &[f32], &[ColumnCell]),
        (ox, oy): (f32, f32),
    ) {
        // The band being drawn, its column's left side across the box, and where its trailing spaces end; its widest
        // character's advance and that advance's left side.
        let mut open: Option<(Segment, f32)> = None;
        let mut open_widest = (0.0f32, 0.0f32);
        let mut spaces = 0.0f32;
        // The column's closed bands, drawn together once it ends, its left side across the box, and its widest
        // underlined character: its advance, that advance's left side and the band holding it.
        let mut column_bands = std::mem::take(&mut self.decoration_segments);
        column_bands.clear();
        let mut column_at = 0.0f32;
        let mut widest: Option<(f32, f32, usize)> = None;
        for (line, ((&baseline, &x), cell)) in para.layout.lines().zip(baselines.iter().zip(across).zip(cells)) {
            let Some(glyph_run) = line.items().find_map(|item| match item {
                PositionedLayoutItem::GlyphRun(glyph_run) => Some(glyph_run),
                PositionedLayoutItem::InlineBox(_) => None,
            }) else {
                continue;
            };
            let index = glyph_run.style().brush.0 as usize;
            let underlined = paints.get(index).is_some_and(|paint| paint.decoration.underline.is_some());
            let blank = para.text.get(line.text_range()).is_none_or(|t| t.trim().is_empty());
            let metrics = glyph_run.run().font_metrics();
            let top = oy + baseline - metrics.ascent - para.cell_room;
            let column = ox + x;
            // Another run or column ends the band, past its trailing spaces when the column goes on.
            if let Some((mut segment, at)) = open.take_if(|(segment, at)| segment.paint != index || *at != column) {
                if at == column {
                    segment.end = segment.end.max(spaces);
                }
                if at != column_at {
                    self.draw_column_bands(surface, paints, &column_bands, widest.take());
                    column_bands.clear();
                    column_at = at;
                }
                if widest.is_none_or(|(advance, _, _)| open_widest.0 > advance) {
                    widest = Some((open_widest.0, open_widest.1, column_bands.len()));
                }
                column_bands.push(segment);
            }
            if !underlined {
                continue;
            }
            if blank {
                spaces = top + cell.pitch;
                continue;
            }
            // The glyphs lie centred across the column, so the widest one's advance starts furthest left.
            let advance = glyph_run.advance();
            let left = ox + x + glyph_run.offset();
            match &mut open {
                Some((segment, _)) => {
                    segment.end = top + cell.pitch;
                    if advance > open_widest.0 {
                        open_widest = (advance, left);
                    }
                }
                None => {
                    open_widest = (advance, left);
                    let segment = Segment {
                        paint: index,
                        strike: false,
                        start: top,
                        end: top + cell.pitch,
                        baseline: 0.0,
                        face: Band {
                            offset: metrics.underline_offset,
                            size: metrics.underline_size,
                        },
                        font_size: glyph_run.run().font_size(),
                        // shortcut: a stacked column takes the shape of its run's own start, as no deck has measured one.
                        east_asian: paints.get(index).is_some_and(|paint| paint.decoration.underline_east_asian_start),
                    };
                    open = Some((segment, column));
                }
            }
        }
        if let Some((segment, at)) = open {
            if at != column_at {
                self.draw_column_bands(surface, paints, &column_bands, widest.take());
                column_bands.clear();
            }
            if widest.is_none_or(|(advance, _, _)| open_widest.0 > advance) {
                widest = Some((open_widest.0, open_widest.1, column_bands.len()));
            }
            column_bands.push(segment);
        }
        self.draw_column_bands(surface, paints, &column_bands, widest);
        column_bands.clear();
        self.decoration_segments = column_bands;
    }

    /// One column's `segments` down the page and their bands to the left, the under side of a column, below its baseline:
    /// the left side of its widest character's advance (`widest`: its advance, that side across the box and the segment
    /// holding it). The segments take that segment's band when it is a `data-underline-line-band` one.
    fn draw_column_bands(&mut self, surface: &mut Surface, paints: &[RunPaint], segments: &[Segment], widest: Option<(f32, f32, usize)>) {
        let Some((_, at, holder)) = widest else {
            return;
        };
        let band = segments.get(holder).and_then(|segment| {
            let paint = paints.get(segment.paint).filter(|paint| paint.decoration.underline_line_band)?;
            Some(segment.band(paint.decoration.underline.as_ref()?))
        });
        let [sx, sy] = self.decoration_shift;
        surface.push_transform(&Transform::from_row(0.0, 1.0, -1.0, 0.0, at + sx, sy));
        for segment in segments {
            self.draw_decoration(surface, paints, segment, band, None);
        }
        surface.pop();
    }

    /// A keycap starting at `x` on `baseline`: its ring stroked and its base character, if any, centred in it, in the run's
    /// colour, as the `<svg class="keycap">` draws them (docs/HTML_PROFILE.md).
    fn draw_keycap(&mut self, surface: &mut Surface, paint: &RunPaint, keycap: &KeycapPaint, (x, baseline): (f32, f32)) {
        let KeycapPaint { keycap: k, font_size: em } = keycap;
        if paint.highlight.is_some() || paint.link.is_some() {
            // shortcut: a keycap draws no highlight and has no link area; add them when a deck highlights or links one.
            self.warn("a keycap's highlight and link are not drawn");
        }
        let (stroke, size) = (k.stroke * em, k.size * em);
        let ring = rect_path(
            x + k.left * em + stroke / 2.0,
            baseline + k.descent * em - size + stroke / 2.0,
            size - stroke,
            size - stroke,
            0.0,
        );
        if let (Some(line), Some(pdf)) = (stroke_of(paint.color, stroke), to_path(&ring))
            && self.placed(surface, &ring, Some(&line))
        {
            self.effects.capture_stroke(surface.ctm(), &ring, &line);
            surface.set_fill(None);
            surface.set_stroke(Some(line));
            surface.draw_path(&pdf);
            surface.set_stroke(None);
        }
        let Some(base) = &k.base else { return };
        let mut buffer = [0; 4];
        let text: &str = base.character.encode_utf8(&mut buffer);
        let layout = self.layout_line(text, &base.face, base.size * em, FontWeight::new(base.weight), FontStyle::Normal);
        let base_paint = RunPaint {
            color: paint.color,
            highlight: None,
            highlight_band: None,
            outline: None,
            decoration: Decoration::default(),
            baseline_offset: 0.0,
            synthesis: Synthesis::default(),
            link: None,
            glow: None,
            keycap: None,
            upright_east_asian: false,
            lean_from_edge: false,
            along: 0.0,
            decoration_at: None,
        };
        // SVG's text-anchor middle: the base's advance centred on the ring.
        let left = x + (k.left + k.size / 2.0) * em - layout.width() / 2.0;
        self.draw_layout(
            surface,
            &layout,
            text,
            std::slice::from_ref(&base_paint),
            (left, baseline - base.rise * em),
            (&[0.0], &[], None),
        );
    }

    /// One segment's underline or strike: its pieces around its band (the line's `band` for a line-band underline), the
    /// underline in its colour, the strike in the run's.
    /// On a grid, a line-band underline's top and a strike's lie on it from `block`, the text block's top (#794, #942).
    fn draw_decoration(&mut self, surface: &mut Surface, paints: &[RunPaint], segment: &Segment, band: Option<Band>, block: Option<f32>) {
        let Some(paint) = paints.get(segment.paint) else { return };
        let decoration = &paint.decoration;
        let east_asian = decoration.underline_east_asian.as_ref().filter(|_| segment.east_asian && !segment.strike);
        let (shape, color, band) = match (segment.strike, &decoration.strike, east_asian.or(decoration.underline.as_ref())) {
            (true, Some(shape), _) => (shape, paint.color, segment.band(shape)),
            (false, _, Some(shape)) => {
                let own = segment.band(shape);
                let band = if decoration.underline_line_band { band.unwrap_or(own) } else { own };
                (shape, decoration.underline_color.unwrap_or(paint.color), band)
            }
            _ => return,
        };
        if segment.end <= segment.start {
            return;
        }
        let t = band.size.max(MIN_DECORATION_PX);
        let grid = decoration
            .underline_line_grid
            .filter(|_| !segment.strike)
            .map(|step| (step, east_asian.is_some()));
        // On its grid, from the text block's top, the baseline and the band's offset each rounded to it (#942).
        let snap = if segment.strike {
            decoration.strike_grid
        } else {
            grid.map(|(step, _)| step).filter(|_| decoration.underline_line_band)
        };
        let top = match (snap, block) {
            (Some(step), Some(block)) => block + (((segment.baseline - block) / step).round() - (band.offset / step).round()) * step,
            _ => segment.baseline - band.offset,
        };
        let count: f64 = shape.pieces.iter().map(|piece| piece_count(piece, segment.end - segment.start, t)).sum();
        // Not a finite count within the budget (a huge letter-spacing makes millions): reported, not drawn.
        let total = self.decoration_pieces as f64 + count;
        if !total.is_finite() || total > MAX_RENDER_DECORATION_PIECES as f64 {
            self.warn(format!(
                "underlines and strikes past {MAX_RENDER_DECORATION_PIECES} dashes, waves and zigzag steps per render are not drawn"
            ));
            return;
        }
        // A whole count within the budget, so the cast is exact.
        self.decoration_pieces += count as usize;
        for piece in &shape.pieces {
            match piece_path(piece, segment.start, segment.end, top, t, grid) {
                (path, None) => self.fill(surface, &path, color),
                (path, Some(width)) => {
                    if let (Some(stroke), Some(pdf)) = (stroke_of(color, width), to_path(&path))
                        && self.placed(surface, &path, Some(&stroke))
                    {
                        self.effects.capture_stroke(surface.ctm(), &path, &stroke);
                        surface.set_fill(None);
                        surface.set_stroke(Some(stroke));
                        surface.draw_path(&pdf);
                        surface.set_stroke(None);
                    }
                }
            }
        }
    }

    /// One glyph run of a line whose top is `oy`, whose glyphs' source text `self.glyph_ranges` holds: its link area and
    /// highlight, and its glyphs added to the text object being gathered (`draw_glyphs` draws it), whose pen `pen` is.
    /// Returns whether it added them.
    fn draw_glyph_run(
        &mut self,
        surface: &mut Surface,
        glyph_run: &GlyphRun<'_, Brush>,
        paint: &RunPaint,
        text: &str,
        (ox, oy): (f32, f32),
        pen: &mut f32,
    ) -> bool {
        let run = glyph_run.run();
        let metrics = *run.font_metrics();
        let size = run.font_size();
        let baseline = oy + glyph_run.baseline() - paint.baseline_offset;
        let start = ox + glyph_run.offset();
        let advance = glyph_run.advance();
        if let Some(link) = paint.link {
            // One annotation per line fragment, over the run's line box, as Chromium does for an inline <a>.
            if let Some(quad) = page_quad(surface, start, baseline - metrics.ascent, advance, metrics.ascent + metrics.descent) {
                self.link_quads.push(LinkQuad { run: link, quad });
            }
        }
        if let Some(hl) = paint.highlight
            && paint.highlight_band.is_none()
        {
            self.fill(
                surface,
                &rect_path(start, baseline - metrics.ascent, advance, metrics.ascent + metrics.descent, 0.0),
                hl,
            );
        }
        if text == EMPTY_PARAGRAPH_TEXT {
            return false;
        }
        // krilla unwraps the run's box: its pen positions grown by the font's box at this size.
        let pens = glyph_run.positioned_glyphs().flat_map(|g| {
            let y = f64::from(baseline + g.y - glyph_run.baseline());
            [(f64::from(ox + g.x), y), (f64::from(ox + g.x + g.advance), y)]
        });
        let reach = f64::from(size) * FONT_BOX_EM;
        let at = (f64::from(start), f64::from(baseline));
        let bbox = pens.fold(Rect::from_points(at, at), |b, p| b.union_pt(p));
        if !self.placed_box(surface, bbox.inflate(reach, reach), "text") {
            return false;
        }

        // Each glyph's source text, for the PDF ToUnicode map: the line walk took the glyph run's clusters (draw_layout).
        let mut ranges = std::mem::take(&mut self.glyph_ranges);
        let count = glyph_run.positioned_glyphs().count();
        if ranges.len() != count {
            // Keep the glyphs visible: map them all to the shaped run's text rather than dropping the run.
            self.warn("internal: a glyph run's clusters do not match its glyphs; its text maps to the whole shaped run");
            ranges.clear();
            ranges.resize(count, run.text_range());
        }
        // The glyph before this run steps on to its start (krilla takes a glyph's x offset back after it, so the step
        // cannot be the first glyph's offset).
        if let Some(last) = self.glyphs.last_mut() {
            last.x_advance += (glyph_run.offset() - *pen) / size;
        }
        *pen = glyph_run.offset();
        for (g, range) in glyph_run.positioned_glyphs().zip(ranges.drain(..)) {
            self.glyphs.push(KrillaGlyph::new(
                GlyphId::new(g.id),
                g.advance / size,
                (g.x - *pen) / size,
                -(g.y - glyph_run.baseline()) / size,
                0.0,
                range,
                None,
            ));
            *pen += g.advance;
            self.positioned.push(g);
        }
        self.glyph_ranges = ranges;
        true
    }

    /// The text object gathered from `glyph_run` on (`self.glyphs`, `self.positioned`), in its font: an outline under
    /// the glyphs, the fill (synthetic bold and italic as the run's `synthesis` says), their silhouette for a capture,
    /// an outline over them. Empties the gathered glyphs.
    fn draw_glyphs(&mut self, surface: &mut Surface, glyph_run: &GlyphRun<'_, Brush>, paint: &RunPaint, text: &str, (ox, oy): (f32, f32)) {
        let coords: Vec<i16> = glyph_run.run().normalized_coords().iter().map(|c| c.to_bits()).collect();
        let Some(font) = self.pdf_font(glyph_run.run().font(), &coords) else {
            self.warn("font could not be embedded");
            self.positioned.clear();
            self.glyphs.clear();
            return;
        };
        let mut positioned = std::mem::take(&mut self.positioned);
        let mut glyphs = std::mem::take(&mut self.glyphs);
        let run = glyph_run.run();
        let size = run.font_size();
        let baseline = oy + glyph_run.baseline() - paint.baseline_offset;
        let origin = Point::from_xy(ox + glyph_run.offset(), baseline);
        // fontique asks for synthesis when the face it matched lacks the requested style.
        let synthesis = run.synthesis();
        let skewed = synthesis.skew().is_some();
        if skewed {
            surface.push_transform(&oblique(baseline, paint.synthesis.italic_shear));
        }
        // The outline under the glyphs, their fill and the outline over them.
        let draw = |surface: &mut Surface, origin: Point, glyphs: &[KrillaGlyph]| {
            if let Some(outline) = paint.outline.filter(|o| o.under) {
                surface.set_fill(None);
                surface.set_stroke(outline_stroke(outline));
                surface.draw_glyphs(origin, glyphs, font.clone(), text, size, false);
            }
            surface.set_stroke(
                synthesis
                    .embolden()
                    .then(|| stroke_of(paint.color, size * paint.synthesis.bold_stroke_em))
                    .flatten(),
            );
            surface.set_fill(Some(fill_of(paint.color)));
            surface.draw_glyphs(origin, glyphs, font.clone(), text, size, false);
            if let Some(outline) = paint.outline.filter(|o| !o.under) {
                surface.set_fill(None);
                surface.set_stroke(outline_stroke(outline));
                surface.draw_glyphs(origin, glyphs, font.clone(), text, size, false);
            }
        };
        let east_asian = |glyph: &KrillaGlyph| text.get(glyph.text_range()).is_some_and(|t| t.chars().any(is_east_asian));
        if paint.upright_east_asian && glyphs.iter().any(east_asian) {
            // `eaVert` and `mongolianVert`: each East Asian glyph turned back upright, as Chromium's `text-orientation:
            // mixed` stands it: centred across the run's baseline moved by (ascent - descent) / 2 of its face, its
            // baseline the face's vhea ascender (else its ascent) below its pen along the line; the others keep the
            // line's turn. One glyph at a time, at its pen.
            // Synthetic italic leans an upright glyph along the line about the run's baseline, or with
            // `data-italic-pivot="edge"` about the glyph's advance's left edge (its origin), as PowerPoint does.
            // A face with vertical metrics steps its upright glyphs by the vhea pair's sum (upright_steps): centred
            // across the line on their horizontal advance, that step's excess left out of it.
            let metrics = run.font_metrics();
            let vertical = vertical_metrics(run.font().data.as_ref(), run.font().index);
            let below_pen = vertical.map_or(metrics.ascent, |(ascent, _)| ascent * size);
            let widths = horizontal_advances(run.font().data.as_ref(), run.font().index);
            let middle = baseline - (metrics.ascent - metrics.descent) / 2.0;
            for (g, glyph) in positioned.iter().zip(&glyphs) {
                let single = [KrillaGlyph::new(GlyphId::new(g.id), g.advance / size, 0.0, 0.0, 0.0, glyph.text_range(), None)];
                let pen = ox + g.x;
                if east_asian(glyph) {
                    let excess = match (vertical, &widths) {
                        (Some((ascent, descent)), Some(widths)) => (ascent + descent - widths(g.id)) * size,
                        _ => 0.0,
                    };
                    let edge = middle + (g.advance - excess) / 2.0;
                    // The run's lean about `edge` in place of its baseline: a move along the line inside it.
                    let lean = if skewed && paint.lean_from_edge {
                        paint.synthesis.italic_shear * (edge - baseline)
                    } else {
                        0.0
                    };
                    // Glyph x runs across the line (frame -v), glyph y along it (frame +u).
                    surface.push_transform(&Transform::from_row(0.0, -1.0, 1.0, 0.0, pen + below_pen + lean, edge));
                    draw(surface, Point::from_xy(0.0, 0.0), &single);
                    surface.pop();
                } else {
                    draw(surface, Point::from_xy(pen, baseline + g.y - glyph_run.baseline()), &single);
                }
            }
        } else {
            draw(surface, origin, &glyphs);
        }
        if self.effects.capturing() {
            // Pen positions as krilla places them: x from the line start, y from the line's top.
            let at = positioned.iter().map(|g| (ox + g.x, oy + g.y - paint.baseline_offset, g.id));
            let outline = glyph_outlines(run.font(), size, at);
            self.effects.capture(surface.ctm(), &outline, paint.color.3, paint.glow.as_ref());
        }
        surface.set_stroke(None);
        if skewed {
            surface.pop();
        }
        positioned.clear();
        glyphs.clear();
        self.positioned = positioned;
        self.glyphs = glyphs;
    }
}

/// Han, kana, bopomofo, Hangul, the CJK symbols and compatibility blocks and the full- and half-width forms, as
/// `isEastAsian` in normalize/fallback.ts: what `text-orientation: mixed` keeps upright.
/// shortcut: the main blocks only, not UAX #50's full Vertical_Orientation table; take it when a deck needs more.
pub(crate) fn is_east_asian(c: char) -> bool {
    matches!(c, '\u{1100}'..='\u{11FF}' | '\u{2E80}'..='\u{9FFF}' | '\u{AC00}'..='\u{D7AF}' | '\u{F900}'..='\u{FAFF}' | '\u{FE30}'..='\u{FE4F}' | '\u{FF00}'..='\u{FFEF}' | '\u{20000}'..='\u{3FFFF}')
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Decoration, Synthesis};
    use kurbo::Shape;

    #[test]
    fn obliques_lean_right_above_the_baseline_and_keep_it_in_place() {
        let t = oblique(100.0, 0.25);
        let map = |x: f32, y: f32| (t.sx() * x + t.kx() * y + t.tx(), t.ky() * x + t.sy() * y + t.ty());
        let close = |(x, y): (f32, f32), (ex, ey): (f32, f32)| assert!((x - ex).abs() < 1e-4 && (y - ey).abs() < 1e-4, "({x}, {y}) != ({ex}, {ey})");
        close(map(5.0, 100.0), (5.0, 100.0));
        close(map(5.0, 90.0), (7.5, 90.0));
        close(map(5.0, 110.0), (2.5, 110.0));
    }

    /// The path's subpaths as (min x, min y, max x, max y) boxes.
    fn pieces(path: &BezPath) -> Vec<(f64, f64, f64, f64)> {
        use kurbo::Shape as _;
        let mut boxes = Vec::new();
        let mut current = BezPath::new();
        for el in path.elements() {
            if matches!(el, kurbo::PathEl::MoveTo(_)) && !current.elements().is_empty() {
                let b = current.bounding_box();
                boxes.push((b.x0, b.y0, b.x1, b.y1));
                current = BezPath::new();
            }
            current.push(*el);
        }
        let b = current.bounding_box();
        boxes.push((b.x0, b.y0, b.x1, b.y1));
        boxes
    }

    fn line(top: f32, height: f32, dashes: &[f32]) -> DecorationPiece {
        DecorationPiece::Line {
            top,
            height,
            dashes: dashes.to_vec(),
        }
    }

    /// `piece` from 10 to 110 around a band 2px thick from 20, as filled boxes.
    fn filled(piece: &DecorationPiece) -> Vec<(f64, f64, f64, f64)> {
        let (path, stroke) = piece_path(piece, 10.0, 110.0, 20.0, 2.0, None);
        assert_eq!(stroke, None);
        pieces(&path)
    }

    #[test]
    fn lines_are_stripes_in_thicknesses_from_the_band_top() {
        assert_eq!(filled(&line(0.0, 1.0, &[])), [(10.0, 20.0, 110.0, 22.0)]);
        // Two half-thickness lines, one above the band and one below it.
        assert_eq!(filled(&line(-0.5, 0.5, &[])), [(10.0, 19.0, 110.0, 20.0)]);
        assert_eq!(filled(&line(1.5, 0.5, &[])), [(10.0, 23.0, 110.0, 24.0)]);
    }

    #[test]
    fn line_pieces_round_to_the_grid_at_the_line_band_thickness() {
        let close = |(y, h): (f32, f32), (ey, eh): (f32, f32)| assert!((y - ey).abs() < 1e-4 && (h - eh).abs() < 1e-4, "{y} {h}");
        // A 12 then 24pt line's band, 1.32pt (11 steps of 0.16px): a double's pieces T/2 rounded up, 0.72pt, the first
        // keeping its top, the second its foot, as PowerPoint's PDF export of a synthetic deck draws them (#794).
        let t = 11.0 * 0.16;
        close(grid_piece(-1.0, 0.5, t, Some((0.16, false))), (-t, 6.0 * 0.16));
        close(grid_piece(0.5, 0.5, t, Some((0.16, false))), (t - 6.0 * 0.16, 6.0 * 0.16));
        // Down (an East Asian double): 5 steps, keeping its top; a height already on the grid stays.
        close(grid_piece(1.0, 0.5, t, Some((0.16, true))), (t, 5.0 * 0.16));
        close(grid_piece(0.0, 1.0, t, Some((0.16, false))), (0.0, t));
        close(grid_piece(0.0, 1.0, t, Some((0.16, true))), (0.0, t));
        // No grid: as written.
        close(grid_piece(0.5, 0.5, t, None), (0.5 * t, 0.5 * t));
    }

    #[test]
    fn dash_patterns_cycle_from_the_segment_start_and_cut_the_last_dash() {
        // dotDash on a 1px band: dash 4, gap 2, dot 1, gap 2, then the dash again, cut at 12.
        let (path, _) = piece_path(&line(0.0, 1.0, &[4.0, 2.0, 1.0, 2.0]), 0.0, 12.0, 0.0, 1.0, None);
        assert_eq!(pieces(&path), [(0.0, 0.0, 4.0, 1.0), (6.0, 0.0, 7.0, 1.0), (9.0, 0.0, 12.0, 1.0)]);
    }

    #[test]
    fn waves_are_stroked_cubic_half_waves_starting_up_and_covering_the_segment() {
        let wave = DecorationPiece::Wave {
            centre: 0.5,
            amplitude: 2.0,
            half: 4.0,
            stroke: 0.25,
        };
        let (path, stroke) = piece_path(&wave, 0.0, 10.0, 20.0, 1.0, None);
        assert_eq!(stroke, Some(0.25));
        // Three half-waves cover 10px of 4px halves; the last runs past the end.
        let elements = path.elements();
        assert_eq!(elements.len(), 4);
        let curve = |i: usize| match elements.get(i) {
            Some(kurbo::PathEl::CurveTo(a, b, c)) => (*a, *b, *c),
            other => panic!("{other:?} is not a cubic"),
        };
        let (a, b, c) = curve(1);
        assert_eq!((a.x, a.y, b.x, b.y, c.x, c.y), (0.0, 20.5, 2.0, 18.5, 4.0, 20.5));
        let (_, b, c) = curve(2);
        assert_eq!((b.x, b.y, c.x), (6.0, 22.5, 8.0));
        assert_eq!(curve(3).2.x, 12.0);
    }

    #[test]
    fn zigzags_fill_their_height_with_whole_half_waves() {
        let zigzag = DecorationPiece::Zigzag {
            top: -0.5,
            height: 2.0,
            line: ZigzagLine::Px(0.25),
        };
        let [(x0, y0, x1, y1)] = filled(&zigzag)[..] else { panic!("one zigzag") };
        // From half a thickness above the band, 2 thicknesses tall; whole half-waves, so it may run past the text.
        let reach = 4.0 - 0.25;
        assert!((y0 - 19.0).abs() < 1e-4 && (y1 - 23.0).abs() < 1e-4, "{y0}..{y1}");
        assert!(x0 == 10.0 && (x1 - (10.0 + reach * (100.0_f64 / reach).ceil())).abs() < 1e-3, "{x0}..{x1}");
    }

    #[test]
    fn piece_counts_are_the_pieces_drawn_and_a_huge_width_passes_the_budget() {
        let wave = DecorationPiece::Wave {
            centre: 0.5,
            amplitude: 2.0,
            half: 4.0,
            stroke: 0.25,
        };
        let zigzag = DecorationPiece::Zigzag {
            top: -0.5,
            height: 2.0,
            line: ZigzagLine::Thicknesses(0.125),
        };
        // 100px around a 2px band: 6 dot-dash periods of 18px, 2 dashes each; the last period's dot falls past the end.
        let dot_dash = line(0.0, 1.0, &[4.0, 2.0, 1.0, 2.0]);
        assert_eq!(piece_count(&dot_dash, 100.0, 2.0), filled(&dot_dash).len() as f64 + 1.0);
        assert_eq!(piece_count(&line(0.0, 1.0, &[]), 100.0, 2.0), 1.0);
        assert_eq!(piece_count(&wave, 100.0, 2.0), 13.0);
        // Halves of 4 - 0.25 px over 100px, counted twice as the PDFKit renderer counts them.
        assert_eq!(piece_count(&zigzag, 100.0, 2.0), 2.0 * (100.0_f64 / 3.75).ceil());
        // A run 1e7 px wide under 4/2 dashes passes the per-render budget; an infinite one counts as not finite.
        assert!(piece_count(&line(0.0, 1.0, &[4.0, 2.0]), 1e7, 1.0) > MAX_RENDER_DECORATION_PIECES as f64);
        assert!(!piece_count(&wave, f32::INFINITY, 1.0).is_finite());
    }

    #[test]
    fn segments_join_a_runs_glyph_runs_but_not_other_runs_or_gaps() {
        let segment = |paint: usize, strike: bool, start: f32, end: f32| Segment {
            paint,
            strike,
            start,
            end,
            baseline: 0.0,
            face: Band { offset: 0.0, size: 1.0 },
            font_size: 10.0,
            east_asian: false,
        };
        let mut out = Vec::new();
        join_segment(&mut out, segment(0, false, 0.0, 10.0));
        join_segment(&mut out, segment(0, true, 0.0, 10.0));
        // The underline continues past the strike that came between, then a gap (a space) and another run split it.
        join_segment(&mut out, segment(0, false, 10.0, 20.0));
        join_segment(&mut out, segment(0, false, 25.0, 30.0));
        join_segment(&mut out, segment(1, false, 30.0, 40.0));
        let spans: Vec<_> = out.iter().map(|s| (s.paint, s.strike, s.start, s.end)).collect();
        assert_eq!(
            spans,
            [(0, false, 0.0, 20.0), (0, true, 0.0, 10.0), (0, false, 25.0, 30.0), (1, false, 30.0, 40.0)]
        );
    }

    #[test]
    fn upright_underlines_take_the_band_of_the_runs_on_the_lowest_baseline() {
        // An upright line (#942): 24pt Arial "Lorem " (0.075em band) then MS Gothic (0.05em), MS Gothic's baseline
        // 0.3pt further toward the under side, and a third run 0.05 px from it.
        let paint = |offset: f32, size: f32| RunPaint {
            color: Rgba(0, 0, 0, 1.0),
            highlight: None,
            highlight_band: None,
            outline: None,
            decoration: Decoration {
                underline: Some(DecorationShape {
                    band: Some(crate::model::EmBand { offset, size }),
                    ..DecorationShape::solid()
                }),
                underline_line_band: true,
                ..Decoration::default()
            },
            baseline_offset: 0.0,
            synthesis: Synthesis::default(),
            link: None,
            glow: None,
            keycap: None,
            upright_east_asian: true,
            lean_from_edge: false,
            along: 0.0,
            decoration_at: Some((0.0, 0.0)),
        };
        let paints = [paint(0.106, 0.075), paint(0.1, 0.05), paint(0.2, 0.1)];
        let segment = |paint: usize, start: f32, end: f32, baseline: f32| Segment {
            paint,
            strike: false,
            start,
            end,
            baseline,
            face: Band { offset: 0.0, size: 1.0 },
            font_size: 32.0,
            east_asian: false,
        };
        let mut segments = vec![segment(0, 0.0, 60.0, 10.0), segment(1, 60.0, 100.0, 10.4)];
        let lowest = lower_upright_underlines(&mut segments, &paints);
        let band = line_band(lowest.as_deref().unwrap_or(&segments), &paints).map(|band| (band.offset, band.size));
        assert_eq!(band, Some((3.2, 1.6)));
        assert!(segments.iter().all(|s| s.baseline == 10.4));
        // Within half a 1/600 in step of the lowest, both runs' bands average by width.
        let mut tied = vec![segment(1, 0.0, 40.0, 10.4), segment(2, 40.0, 80.0, 10.35)];
        let lowest = lower_upright_underlines(&mut tied, &paints);
        let band = line_band(lowest.as_deref().unwrap_or(&tied), &paints).map(|band| band.size);
        assert_eq!(band, Some(2.4));
    }

    #[test]
    fn line_band_underlines_of_one_shape_and_colour_run_on_across_runs() {
        let dashed = DecorationShape {
            band: None,
            pieces: vec![DecorationPiece::Line {
                top: 0.0,
                height: 1.0,
                dashes: vec![3.0, 2.0],
            }],
        };
        let paint = |color: Rgba, shape: &DecorationShape, line_band: bool| RunPaint {
            color,
            highlight: None,
            highlight_band: None,
            outline: None,
            decoration: Decoration {
                underline: Some(shape.clone()),
                underline_line_band: line_band,
                ..Decoration::default()
            },
            baseline_offset: 0.0,
            synthesis: Synthesis::default(),
            link: None,
            glow: None,
            keycap: None,
            upright_east_asian: false,
            lean_from_edge: false,
            along: 0.0,
            decoration_at: None,
        };
        let black = Rgba(0, 0, 0, 1.0);
        // 0 and 1 alike, 2 another colour, 3 like 2 but solid, 4 like 3 without the line band.
        let paints = [
            paint(black, &dashed, true),
            paint(black, &dashed, true),
            paint(Rgba(192, 0, 0, 1.0), &dashed, true),
            paint(Rgba(192, 0, 0, 1.0), &DecorationShape::solid(), true),
            paint(Rgba(192, 0, 0, 1.0), &DecorationShape::solid(), false),
            paint(Rgba(192, 0, 0, 1.0), &DecorationShape::solid(), false),
        ];
        let segment = |paint: usize, strike: bool, start: f32, end: f32| Segment {
            paint,
            strike,
            start,
            end,
            baseline: 0.0,
            face: Band { offset: 0.0, size: 1.0 },
            font_size: 10.0,
            east_asian: false,
        };
        let mut segments = vec![
            segment(0, false, 0.0, 10.0),
            segment(0, true, 0.0, 10.0),
            segment(1, false, 10.0, 30.0),
            segment(2, false, 30.0, 40.0),
            segment(3, false, 40.0, 50.0),
            segment(4, false, 50.0, 60.0),
            segment(5, false, 60.0, 70.0),
        ];
        join_line_band(&mut segments, &paints);
        let spans: Vec<_> = segments.iter().map(|s| (s.paint, s.strike, s.start, s.end)).collect();
        assert_eq!(
            spans,
            [
                (0, false, 0.0, 30.0),
                (0, true, 0.0, 10.0),
                (2, false, 30.0, 40.0),
                (3, false, 40.0, 50.0),
                (4, false, 50.0, 60.0),
                (5, false, 60.0, 70.0)
            ]
        );
    }

    #[test]
    fn a_zigzag_line_in_thicknesses_scales_with_its_band() {
        let zigzag = |line: ZigzagLine| {
            piece_path(&DecorationPiece::Zigzag { top: 0.0, height: 2.0, line }, 0.0, 10.0, 0.0, 2.0, None)
                .0
                .bounding_box()
        };
        assert_eq!(zigzag(ZigzagLine::Thicknesses(0.5)), zigzag(ZigzagLine::Px(1.0)));
    }
}
