//! Text box layout: runs to parley layouts, shrink-to-fit, bullets.

use std::ops::Range;

use parley::setting::{FontFeature, Tag};
use parley::{
    Alignment, AlignmentOptions, BaseDirection, BreakReason, CHROMIUM_LINE_BREAK_OVERRIDE, FontStyle, FontWeight, InlineBox, InlineBoxKind, Layout,
    OverflowWrap, StyleProperty, TextWrapMode, VerticalAlign, WhiteSpaceCollapse, YieldData,
};

use krilla::paint::Stroke;

use crate::Renderer;
use crate::color::Rgba;
use crate::effect::Effect;
use crate::model::{Decoration, EmBand, Keycap, LineBox, ParagraphAlign, ShrinkLevel, ShrinkLine, Synthesis, TextBox, TextDirection, TextFit};
use crate::text::draw::is_east_asian;
use crate::text::font::instance_variations;
use crate::text::tabs::{MAX_TAB_REBREAK_BYTES, RTL_TAB_MARK, TAB_PLACEHOLDER, TabRuler, place_tabs, tab_box};

/// What an empty paragraph holds so it still lays out one line; its glyph is never drawn, so PDF text extraction does
/// not read it as a word.
pub(crate) const EMPTY_PARAGRAPH_TEXT: &str = "\u{200B}";

/// Blink's `LayoutUnit`, the grid its line breaker measures on: 1/64 CSS px (`kFractionalBits` = 6 in
/// third_party/blink/renderer/platform/geometry/layout_unit.h).
const LAYOUT_UNIT: f32 = 1.0 / 64.0;

/// The grid the line breaker measures on in the HTML profile: a `LayoutUnit` at the print step's zoom of 8, 1/512 CSS px
/// (`BREAK_UNITS_PER_PX` in packages/model/src/units.ts), where Chromium's PDF breaks lines.
const BREAK_UNIT: f32 = 1.0 / 512.0;

/// A keycap's inline box id is this plus the index of its run's paint; a tab's is the tab's index, far below it.
pub(crate) const KEYCAP_BOX_ID: u64 = 1 << 32;

/// Most times a paragraph is laid out again for its line start faces (`data-line-start-faces`): `MAX_LINE_START_RELAYOUTS`
/// in packages/model/src/lineStartFaces.ts. Usually one, which breaks where the first layout did; a face whose advance
/// moves a break starts a line elsewhere, so the faces are taken again from the new line starts, and the bound stops
/// breaks that swap back and forth.
const MAX_LINE_START_RELAYOUTS: u32 = 4;

/// Bytes of the laid-out text, the family stack that draws them, their shift (px right and down) past their run's place
/// and how far they reach on their line, where they say (data-line-start-extents).
type FacedRange<Face = String> = (Range<usize>, Face, (f32, f32), Option<(f32, f32)>);

/// `font-kerning: none`: the OpenType `kern` feature off.
const NO_KERNING: [FontFeature; 1] = [FontFeature::new(Tag::new(b"kern"), 0)];

/// Per-run paint data that parley does not carry; the parley brush is the index.
#[derive(Clone)]
pub(crate) struct RunPaint {
    pub(crate) color: Rgba,
    pub(crate) highlight: Option<Rgba>,
    /// The band the highlight fills (`data-highlight-band`), drawn before the box's glyphs; None, the line box.
    pub(crate) highlight_band: Option<EmBand>,
    pub(crate) outline: Option<TextStroke>,
    pub(crate) decoration: Decoration,
    pub(crate) baseline_offset: f32,
    /// How the glyphs are emboldened or slanted when the face lacks the run's style.
    pub(crate) synthesis: Synthesis,
    /// The run whose `link` this run carries.
    pub(crate) link: Option<RunRef>,
    /// The glow drawn under the run's glyphs.
    pub(crate) glow: Option<Effect>,
    /// The keycap a keycap run draws at its inline box (`KEYCAP_BOX_ID`).
    pub(crate) keycap: Option<KeycapPaint>,
    /// East Asian glyphs stand upright on the turned line, their em box centred on it (`eaVert`, `mongolianVert`).
    pub(crate) upright_east_asian: bool,
    /// A run's `data-italic-pivot="edge"`: synthetic italic leans an upright glyph about its advance's left edge, not the run's
    /// baseline.
    pub(crate) lean_from_edge: bool,
    /// How far the glyphs move along the line: a run's CSS `top` on a line of an `eaVert` or `mongolianVert` box with
    /// East Asian text, where Chromium moves them down the page; 0 elsewhere.
    pub(crate) along: f32,
    /// The underline and strike's `baseline_offset` and `along` where they differ from the glyphs' (a run's
    /// `data-decoration-left`); None elsewhere.
    pub(crate) decoration_at: Option<(f32, f32)>,
}

/// A keycap run's keycap and its font size in px (scaled).
#[derive(Clone)]
pub(crate) struct KeycapPaint {
    pub(crate) keycap: Keycap,
    pub(crate) font_size: f32,
}

/// A run of a `TextBox`: its paragraph's index and its index in that paragraph.
#[derive(Clone, Copy)]
pub(crate) struct RunRef {
    pub(crate) paragraph: u32,
    pub(crate) run: u32,
}

/// A paragraph's bullet, laid out on its own.
pub(crate) struct BulletMarker {
    pub(crate) text: String,
    pub(crate) layout: Layout<Brush>,
    /// Its start, from the paragraph's left edge.
    pub(crate) x: f32,
    /// Stacked in columns: each character's baseline down the first column and that column's left side (as
    /// `BoxLayout::baselines` and `line_x`); empty otherwise.
    pub(crate) baselines: Vec<f32>,
    pub(crate) across: Vec<f32>,
}

/// A stroke around the glyphs: a run's outline, or a chart label's halo drawn `under` its fill
/// (SVG `paint-order: stroke`).
#[derive(Clone, Copy)]
pub(crate) struct TextStroke {
    pub(crate) color: Rgba,
    pub(crate) width: f32,
    pub(crate) miter_limit: f32,
    pub(crate) under: bool,
}

#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub(crate) struct Brush(pub(crate) u32);

pub(crate) struct ParaLayout {
    pub(crate) text: String,
    pub(crate) layout: Layout<Brush>,
    pub(crate) x: f32,
    pub(crate) y: f32,
    /// Where its line slots start down the box: `y`, or in `mongolianVert`, whose slots are mirrored and `y` zeroed,
    /// where they started before the mirror (measure_text).
    pub(crate) slots_y: f32,
    /// This paragraph's line baselines in `BoxLayout::baselines`, below `y`.
    pub(crate) baselines: Range<usize>,
    /// The slot each line takes down the paragraph (stack_lines); 0 when stacked in columns.
    pub(crate) line_height: f32,
    pub(crate) marker: Option<BulletMarker>,
    /// Stacked in columns: each column's width; 0 otherwise.
    pub(crate) column: f32,
    /// Stacked in columns: how far each character's cell starts above its glyph's advance.
    pub(crate) cell_room: f32,
    /// Stacked in columns: how far right of its column's middle each character goes.
    pub(crate) column_shift: f32,
    /// Stacked in columns: how much further right the characters of every column but the last go.
    pub(crate) wrap_shift: f32,
}

/// A character stacked in a column: its pitch down the column.
#[derive(Clone, Copy)]
pub(crate) struct ColumnCell {
    pub(crate) pitch: f32,
}

#[derive(Default)]
pub(crate) struct BoxLayout {
    pub(crate) paras: Vec<ParaLayout>,
    pub(crate) paints: Vec<RunPaint>,
    /// Every paragraph's line baselines, one flat buffer so it keeps its capacity across boxes.
    pub(crate) baselines: Vec<f32>,
    /// Stacked in columns: where each line (one character) starts across the box, its column's left side, beside
    /// `baselines`; empty otherwise.
    pub(crate) line_x: Vec<f32>,
    /// Stacked in columns: each line's cell, beside `baselines`; empty otherwise.
    pub(crate) cells: Vec<ColumnCell>,
    pub(crate) width: f32,
    pub(crate) height: f32,
}

impl Renderer {
    /// Lays the box out, applying the box's shrink-to-fit rule: lay it out at each level in turn while the content
    /// overflows the inset box by more than `tolerance`. Fills `layout`, reusing its buffers.
    pub(crate) fn fit_text(&mut self, text: &TextBox, w: f32, h: f32, layout: &mut BoxLayout) {
        let [top, right, bottom, left] = text.margin;
        // Lines (or columns) run down the box, and stack across it.
        let vertical = text.direction.is_vertical() || text.direction.is_columns();
        let (inner_w, inner_h) = if vertical {
            (h - top - bottom, w - left - right)
        } else {
            (w - left - right, h - top - bottom)
        };
        self.layout_text(text, inner_w, ShrinkLevel::NONE, layout);
        if let TextFit::Shrink(shrink) = &text.fit {
            for &level in &shrink.levels {
                if layout.height <= inner_h + shrink.tolerance && layout.width <= inner_w + shrink.tolerance {
                    break;
                }
                self.layout_text(text, inner_w, level, layout);
            }
        }
    }

    /// One unwrapped line of `text` in one face, every glyph with brush 0: a chart SVG `<text>`.
    pub(crate) fn layout_line(&mut self, text: &str, face: &str, size: f32, weight: FontWeight, style: FontStyle) -> Layout<Brush> {
        let family = self.run_family_stack(face, &[], None);
        // A regular run of a legacy family ("Yu Gothic Light") takes that face's weight, as a text run does.
        let weight = if weight == FontWeight::NORMAL { self.run_weight(face, false) } else { weight };
        let mut builder = self.layout_cx.ranged_builder(&mut self.fonts, text, 1.0, false);
        builder.push_default(StyleProperty::WhiteSpaceCollapse(WhiteSpaceCollapse::Preserve));
        builder.push_default(StyleProperty::FontFamily(family.as_str().into()));
        builder.push_default(StyleProperty::FontSize(size));
        builder.push_default(StyleProperty::FontWeight(weight));
        if let Some(variations) = instance_variations(&self.font_instances, face, weight.value() >= FontWeight::BOLD.value()) {
            builder.push_default(StyleProperty::FontVariations(variations.into()));
        }
        builder.push_default(StyleProperty::FontStyle(style));
        builder.push_default(StyleProperty::Brush(Brush(0)));
        let mut layout: Layout<Brush> = builder.build(text);
        layout.break_all_lines(None);
        layout
    }

    /// Lays out every paragraph into `out`, replacing what it held.
    fn layout_text(&mut self, text: &TextBox, inner_w: f32, level: ShrinkLevel, out: &mut BoxLayout) {
        out.paras.clear();
        out.paints.clear();
        out.baselines.clear();
        out.line_x.clear();
        out.cells.clear();
        let paints = &mut out.paints;
        let (mut y, mut width) = (0.0f32, 0.0f32);
        let columns = text.direction.is_columns();
        // Every character on a line of its own; in columns, each line is one character Columns::place puts in its column.
        let stacked = text.direction == TextDirection::Stacked || columns;
        // An `eaVert` or `mongolianVert` box with East Asian text lays its lines on Chromium's central baseline.
        let vertical_lines = matches!(text.direction, TextDirection::EastAsianVertical | TextDirection::MongolianVertical);
        let central = vertical_lines && text.paragraphs.iter().any(|p| p.runs.iter().any(|r| r.text.chars().any(is_east_asian)));
        for (p, paragraph) in (0u32..).zip(&text.paragraphs) {
            let (indent, marker_x) = match &paragraph.bullet {
                Some(b) => (b.indent, b.indent / (b.level as f32 + 1.0) * b.level as f32),
                None => (paragraph.margin_left, 0.0),
            };
            // The line box follows the paragraph's largest run at the shrink level.
            let largest = paragraph.runs.iter().fold(0.0f32, |m, r| m.max(r.font_size));
            let scale = if largest > 0.0 { level.font_size(largest) / largest } else { level.font };
            // In columns, each character is centred across the widest cell, then moved to its column's middle (Columns).
            let column_width = scale
                * paragraph
                    .runs
                    .iter()
                    .filter_map(|r| r.column_cell.map(|c| c.height))
                    .fold(paragraph.line_box.height.max(paragraph.line_box.mark_height), f32::max);
            let max_w = if columns {
                Some(column_width)
            } else if text.wrap {
                Some((inner_w - indent).max(1.0))
            } else {
                None
            };

            // Runs -> one string plus one style span per run, zipped with `paragraph.runs`.
            // Empty paragraphs keep a line box: a single span styled by the first run.
            let mut s = String::new();
            let mut spans = std::mem::take(&mut self.span_ranges);
            spans.clear();
            let mut tabs = std::mem::take(&mut self.tab_indices);
            tabs.clear();
            // The bytes a tab takes in `s`: its placeholder, between two marks in a right-to-left paragraph.
            let tab_bytes = TAB_PLACEHOLDER.len_utf8() + if paragraph.rtl { 2 * RTL_TAB_MARK.len_utf8() } else { 0 };
            for (i, run) in paragraph.runs.iter().enumerate() {
                // The break belongs to the run's span: parley dropped the text after a newline outside every span.
                let start = s.len();
                if run.soft_break_before && i > 0 {
                    s.push('\n');
                }
                // A keycap is an inline box of its advance, at an object replacement character as a tab is.
                if run.keycap.is_some() {
                    stack_break(&mut s, stacked);
                    s.push(TAB_PLACEHOLDER);
                    spans.push(start..s.len());
                    continue;
                }
                for (i, part) in run.text.split('\t').enumerate() {
                    if i > 0 {
                        stack_break(&mut s, stacked);
                        if paragraph.rtl {
                            s.push(RTL_TAB_MARK);
                        }
                        tabs.push(s.len());
                        s.push(TAB_PLACEHOLDER);
                        if paragraph.rtl {
                            s.push(RTL_TAB_MARK);
                        }
                    }
                    if stacked {
                        for c in part.chars() {
                            // A variation selector stays with the character before it.
                            if !matches!(c, '\u{FE00}'..='\u{FE0F}') {
                                stack_break(&mut s, stacked);
                            }
                            s.push(c);
                        }
                    } else {
                        s.push_str(part);
                    }
                }
                spans.push(start..s.len());
            }
            let first = paragraph.runs.first();
            if s.is_empty() {
                s.push_str(EMPTY_PARAGRAPH_TEXT);
                spans.clear();
                spans.push(0..s.len());
            }

            // LibreOffice's font-independent line box, not parley's font metrics, places the lines (draw_layout).
            let LineBox {
                height,
                baseline,
                mark_baseline,
                break_baseline,
                mark_height,
                cell_room,
                column_shift,
                wrap_shift,
                shrink,
                baseline_grid,
            } = paragraph.line_box;
            // shortcut: vertical text keeps one baseline on every line, as in the Puppeteer print step (stacked text
            // breaks after every character); give it the mark and break baselines once vertical text is measured.
            let horizontal = text.direction == TextDirection::Horizontal;
            // Chromium's central baseline: the line's middle, each run moved off it by its paint's `baseline_offset`.
            let baseline = if central { height / 2.0 } else { baseline };
            // The spacing scale shortens the line as `data-text-fit-line` says (ImpEditEngine::CreateLines): LibreOffice
            // cuts it above the text, or below it down to a share of the line.
            let line_height = height * if shrink == ShrinkLine::Fixed { 1.0 } else { scale } * level.spacing;
            let moved = |baseline: f32| match shrink {
                _ if level == ShrinkLevel::NONE => baseline * scale,
                ShrinkLine::Top(share) => (baseline * scale).min(share * line_height),
                ShrinkLine::Fixed | ShrinkLine::Bottom => line_height - (height - baseline) * scale,
            };
            let line_box = LineBox {
                height: line_height,
                baseline: moved(baseline),
                mark_baseline: moved(if horizontal { mark_baseline } else { baseline }),
                break_baseline: moved(if horizontal { break_baseline } else { baseline }),
                mark_height: mark_height * scale * level.spacing,
                cell_room: cell_room * scale,
                column_shift: column_shift * scale,
                wrap_shift: wrap_shift * scale,
                shrink,
                baseline_grid: if horizontal { baseline_grid } else { 0.0 },
            };
            let mut families = std::mem::take(&mut self.span_families);
            families.clear();
            let mut weights = Vec::with_capacity(spans.len());
            for run in paragraph.runs.iter().take(spans.len()) {
                families.push(self.run_family_stack(&run.font_face, &run.fallback_faces, run.language.as_deref()));
                weights.push(self.run_weight(&run.font_face, run.bold));
            }
            let alignment = match paragraph.align {
                _ if columns => Alignment::Center,
                ParagraphAlign::Left => Alignment::Left,
                ParagraphAlign::Center => Alignment::Center,
                ParagraphAlign::Right => Alignment::Right,
                ParagraphAlign::Justify => Alignment::Justify,
            };
            // A justified paragraph's leading spaces keep their advance, as PowerPoint draws them
            // (docs/HTML_PROFILE.md, Justification): the bytes they take, when the paragraph has them.
            // shortcut: horizontal left-to-right paragraphs without tabs (place_tabs breaks the lines again), as in
            // the Puppeteer print step; the others widen them with the line.
            let lead = if alignment == Alignment::Justify && horizontal && !paragraph.rtl && text.wrap && tabs.is_empty() {
                s.len() - s.trim_start_matches([' ', '\u{a0}']).len()
            } else {
                0
            };
            // Each line start's faces (data-line-start-faces) as bytes of `s`, each with its run's family stack, the face
            // first among its fallback faces; the ones the last layout's line starts asked for, which this one draws.
            // Stacked text has none: normalization draws each stacked character in its own face (#756).
            let mut line_starts: Vec<(usize, Vec<FacedRange>)> = Vec::new();
            // Each line's baseline from what it holds (data-line-extents), as bytes of `s`, its baselines moved as the line box's.
            let mut reach: Option<LineReach> = None;
            if !stacked {
                // A run's text starts after its soft break, and each tab became `tab_bytes` (as `word_spacing` below).
                let widened = |text: &str| text.len() + text.matches('\t').count() * (tab_bytes - 1);
                let at = |run: usize, byte: usize| -> Option<usize> {
                    let text = &paragraph.runs.get(run)?.text;
                    Some(spans.get(run)?.end.checked_sub(widened(text))? + widened(text.get(..byte)?))
                };
                for entry in &paragraph.line_start_faces {
                    let Some(start) = at(entry.run, entry.byte) else { continue };
                    let mut faces = Vec::with_capacity(entry.faces.len());
                    for face in &entry.faces {
                        let (Some(run), Some(from), Some(to)) = (paragraph.runs.get(face.run), at(face.run, face.bytes.start), at(face.run, face.bytes.end))
                        else {
                            continue;
                        };
                        let mut fallback = Vec::with_capacity(run.fallback_faces.len() + 1);
                        fallback.push(face.face.clone());
                        fallback.extend(run.fallback_faces.iter().filter(|f| **f != face.face).cloned());
                        faces.push((
                            from..to,
                            self.run_family_stack(&run.font_face, &fallback, run.language.as_deref()),
                            face.shift,
                            face.extent,
                        ));
                    }
                    line_starts.push((start, faces));
                }
                if let Some(extents) = paragraph.line_extents.as_ref().filter(|_| horizontal) {
                    let mut stretches = Vec::with_capacity(extents.stretches.len());
                    for (run, bytes, extent) in &extents.stretches {
                        if let (Some(from), Some(to)) = (at(*run, bytes.start), at(*run, bytes.end)) {
                            stretches.push((from..to, *extent));
                        }
                    }
                    let mut baselines = Vec::with_capacity(extents.baselines.len());
                    for (extent, baseline) in &extents.baselines {
                        baselines.push((*extent, moved(*baseline)));
                    }
                    reach = Some(LineReach {
                        stretches,
                        starts: Vec::new(),
                        mark: extents.mark,
                        soft_break: extents.soft_break,
                        baselines,
                    });
                }
            }
            let mut start_faces: Vec<FacedRange<&str>> = Vec::new();
            let mut start_rounds = 0;
            // On a line of upright East Asian text, each East Asian cluster's bytes of `s` and how much further than its
            // horizontal advance it steps (`upright_steps`), from the last layout's faces; it adds them to its spacing.
            let mut upright: Vec<(Range<usize>, f32)> = Vec::new();
            let ruler = TabRuler {
                stops: &paragraph.tab_stops,
                default_stop: paragraph.default_tab_stop,
                indent,
                rtl: paragraph.rtl,
                max_w,
            };
            let mut clusters = std::mem::take(&mut self.tab_clusters);
            let mut tabs_capped = false;
            // A line of an `eaVert` or `mongolianVert` box with East Asian text has Chromium's central baseline: each run's
            // baseline (ascent - descent) / 2 of its first face's line pair before the line's middle, moved across by its
            // `left` and along by its `top` (HTML profile, Text direction). The first face is the stack's first that is
            // installed, as Chromium's primary font, so a space is laid out in the stack.
            let mut centrals = std::mem::take(&mut self.run_centrals);
            centrals.clear();
            if central {
                for ((run, family), &weight) in paragraph.runs.iter().zip(&families).zip(&weights) {
                    let mut builder = self.layout_cx.ranged_builder(&mut self.fonts, " ", 1.0, false);
                    builder.push_default(StyleProperty::FontFamily(family.as_str().into()));
                    builder.push_default(StyleProperty::FontSize(level.font_size(run.font_size)));
                    builder.push_default(StyleProperty::FontWeight(weight));
                    builder.push_default(StyleProperty::FontStyle(if run.italic { FontStyle::Italic } else { FontStyle::Normal }));
                    builder.push_default(StyleProperty::Brush(Brush(0)));
                    let mut probe: Layout<Brush> = builder.build(" ");
                    probe.break_all_lines(None);
                    let pair = probe.lines().next().and_then(|line| {
                        line.items().find_map(|item| match item {
                            parley::PositionedLayoutItem::GlyphRun(glyphs) => Some(*glyphs.run().font_metrics()),
                            parley::PositionedLayoutItem::InlineBox(_) => None,
                        })
                    });
                    centrals.push(pair.map_or(0.0, |m| (m.ascent - m.descent) / 2.0));
                }
            }
            let paints_start = paints.len();
            // What the second pass takes off each leading space: what justification adds to every space of the
            // first line, so they end at their advance and the line's other spaces share its slack.
            let mut lead_spacing = 0.0f32;
            // parley tries the run's own stack before the emoji family, so a text font that has U+2764 wins even with
            // VS16. Force emoji presentation: base char + U+FE0F go to the emoji font, after the run's own emoji faces,
            // as Chromium takes a listed colour face first (normalization lists one for an emoji stacked by ink, #745).
            // shortcut: covers only `X U+FE0F`; ZWJ/keycap sequences already resolve via parley's emoji path.
            let mut emoji_families: Vec<(Range<usize>, String)> = Vec::new();
            for (i, _) in s.match_indices('\u{FE0F}') {
                if let Some((start, _)) = s[..i].char_indices().next_back() {
                    let run = spans.iter().position(|span| span.contains(&start)).and_then(|k| paragraph.runs.get(k));
                    let mut family = String::new();
                    for face in run.map_or(&[][..], |run| &run.fallback_faces[..]) {
                        if face.to_ascii_lowercase().contains("emoji") {
                            family.push_str(&format!("\"{face}\", "));
                        }
                    }
                    family.push_str("\"Noto Color Emoji\"");
                    emoji_families.push((start..i + 3, family));
                }
            }
            let layout: Layout<Brush> = loop {
                paints.truncate(paints_start);
                let mut builder = self.layout_cx.ranged_builder(&mut self.fonts, &s, 1.0, false);
                builder.set_base_direction(if paragraph.rtl { BaseDirection::Rtl } else { BaseDirection::Ltr });
                // Break where Chromium does (PowerPoint agrees): after every space run, even before "." or a closing
                // guillemet where UAX #14 LB13/LB15b forbid it, and by Blink's ASCII pair table, so no break around "/"
                // inside "amet/consectetur" or a URL (text_break_iterator.cc, character_property_data_generator.cc).
                // shortcut: Blink's fast table also covers pairs up to U+00FF (ICU on the two characters alone) and keeps
                // U+2019 to its neighbours; here those pairs take ICU on the whole text, which can differ where a UAX #14
                // rule reads past the pair. Port that table when a deck shows a difference.
                builder.set_line_break_override(Some(CHROMIUM_LINE_BREAK_OVERRIDE));
                builder.push_default(StyleProperty::WhiteSpaceCollapse(WhiteSpaceCollapse::Preserve));
                builder.push_default(StyleProperty::OverflowWrap(OverflowWrap::BreakWord));
                builder.push_default(StyleProperty::TextWrapMode(if text.wrap { TextWrapMode::Wrap } else { TextWrapMode::NoWrap }));
                for (r, (((range, run), family), &weight)) in (0u32..).zip(spans.iter().zip(&paragraph.runs).zip(&families).zip(&weights)) {
                    let index = paints.len() as u32;
                    paints.push(RunPaint {
                        color: run.color,
                        highlight: run.highlight,
                        highlight_band: run.highlight_band,
                        outline: run.outline.as_ref().map(|o| TextStroke {
                            color: o.color,
                            width: o.width,
                            // krilla's default, which run outlines have always been drawn with.
                            miter_limit: Stroke::default().miter_limit,
                            under: false,
                        }),
                        decoration: run.decoration.clone(),
                        baseline_offset: match centrals.get(r as usize) {
                            Some(central) => run.left - central,
                            // A line of such a box without East Asian text lies sideways on its alphabetic baseline,
                            // which `left` moves across the line too (HTML profile, Text direction).
                            None if vertical_lines => run.baseline_offset + run.left,
                            None => run.baseline_offset,
                        },
                        synthesis: run.synthesis,
                        link: run.link.is_some().then_some(RunRef { paragraph: p, run: r }),
                        glow: run.glow.as_ref().and_then(Effect::glow),
                        keycap: run.keycap.as_ref().map(|keycap| KeycapPaint {
                            keycap: keycap.clone(),
                            font_size: level.font_size(run.font_size),
                        }),
                        upright_east_asian: matches!(text.direction, TextDirection::EastAsianVertical | TextDirection::MongolianVertical),
                        lean_from_edge: run.italic_pivot_edge,
                        along: if central { -run.baseline_offset } else { 0.0 },
                        decoration_at: match (centrals.get(r as usize), run.decoration_left) {
                            (Some(central), Some(left)) => Some((left - central, 0.0)),
                            _ => None,
                        },
                    });
                    if let Some(keycap) = &run.keycap {
                        builder.push_inline_box(InlineBox {
                            id: KEYCAP_BOX_ID + u64::from(index),
                            kind: InlineBoxKind::InFlow,
                            index: range.end - TAB_PLACEHOLDER.len_utf8(),
                            width: keycap.advance * level.font_size(run.font_size),
                            // The line box is the paragraph's (stack_lines); the keycap adds no height, as in Chromium.
                            height: 0.0,
                            baseline: None,
                            vertical_align: VerticalAlign::default(),
                        });
                    }
                    let r = range.clone();
                    builder.push(StyleProperty::FontFamily(family.as_str().into()), r.clone());
                    builder.push(StyleProperty::FontSize(level.font_size(run.font_size)), r.clone());
                    builder.push(StyleProperty::FontWeight(weight), r.clone());
                    if let Some(variations) = instance_variations(&self.font_instances, &run.font_face, run.bold) {
                        builder.push(StyleProperty::FontVariations(variations.into()), r.clone());
                    }
                    builder.push(
                        StyleProperty::FontStyle(if run.italic { FontStyle::Italic } else { FontStyle::Normal }),
                        r.clone(),
                    );
                    builder.push(StyleProperty::Brush(Brush(index)), r.clone());
                    // In columns the spacing goes down the column (Columns::place), not across it.
                    if run.character_spacing != 0.0 && !columns {
                        builder.push(StyleProperty::LetterSpacing(run.character_spacing), r.clone());
                    }
                    // Stacked text puts a line break between characters, and a word's spacing only moves line ends.
                    if !stacked {
                        // The run's text starts after its soft break, and each tab before a word became `tab_bytes`.
                        let widened = |text: &str| text.len() + text.matches('\t').count() * (tab_bytes - 1);
                        let start = r.end.saturating_sub(widened(&run.text));
                        for (word, spacing) in &run.word_spacing {
                            let at = start + run.text.get(..word.start).map_or(0, widened);
                            builder.push(StyleProperty::LetterSpacing(*spacing), at..at + word.len());
                        }
                        for (cluster, extra) in upright.iter().filter(|(cluster, _)| r.contains(&cluster.start)) {
                            let mut spacing = run.character_spacing;
                            for (word, own) in &run.word_spacing {
                                let at = start + run.text.get(..word.start).map_or(0, widened);
                                if (at..at + word.len()).contains(&cluster.start) {
                                    spacing = *own;
                                }
                            }
                            builder.push(StyleProperty::LetterSpacing(spacing + extra), cluster.clone());
                        }
                    }
                    if !run.kerning {
                        builder.push(StyleProperty::FontFeatures((&NO_KERNING).into()), r.clone());
                    }
                }
                for (range, family) in &emoji_families {
                    builder.push(StyleProperty::FontFamily(family.as_str().into()), range.clone());
                }
                for (k, &index) in tabs.iter().enumerate() {
                    builder.push_inline_box(tab_box(k, index));
                }
                if lead_spacing != 0.0 {
                    builder.push(StyleProperty::WordSpacing(-lead_spacing), 0..lead);
                }
                for (range, family, shift, _) in &start_faces {
                    builder.push(StyleProperty::FontFamily((*family).into()), range.clone());
                    // A shifted stretch takes a copy of its run's paint (each run pushed one), moved across and along the line.
                    if *shift != (0.0, 0.0)
                        && let Some(paint) = spans
                            .iter()
                            .position(|span| span.contains(&range.start))
                            .and_then(|run| paints.get(paints_start + run))
                    {
                        let mut paint = paint.clone();
                        paint.baseline_offset += shift.0;
                        paint.along += shift.1;
                        builder.push(StyleProperty::Brush(Brush(paints.len() as u32)), range.clone());
                        paints.push(paint);
                    }
                }
                let mut layout: Layout<Brush> = builder.build(&s);
                // parley applies the alignment while breaking lines, so set it first.
                layout.set_alignment(
                    alignment,
                    AlignmentOptions {
                        align_when_overflowing: true,
                        // A line a soft break ends takes it too, as CSS `text-align-last` says.
                        last_line_alignment: (alignment == Alignment::Justify && paragraph.justify_last).then_some(Alignment::Justify),
                    },
                );
                let leads = s.get(..lead).map_or(0, |spaces| spaces.chars().count());
                break_first_line(&mut layout, max_w, leads as f32 * lead_spacing, None);
                // Tab stops move breaks, so the line starts are read after them.
                if !tabs.is_empty() {
                    tabs_capped = place_tabs(&mut layout, &s, &tabs, &ruler, &mut clusters).capped;
                }
                if !line_starts.is_empty() && start_rounds < MAX_LINE_START_RELAYOUTS {
                    // The faces each line start asks for, none past its line.
                    let mut wanted = Vec::new();
                    for line in layout.lines() {
                        let line = line.text_range();
                        let Ok(entry) = line_starts.binary_search_by_key(&line.start, |(start, _)| *start) else {
                            continue;
                        };
                        let Some((_, faces)) = line_starts.get(entry) else { continue };
                        for (range, family, shift, extent) in faces {
                            let range = range.start.max(line.start)..range.end.min(line.end);
                            if !range.is_empty() {
                                wanted.push((range, family.as_str(), *shift, *extent));
                            }
                        }
                    }
                    if wanted != start_faces {
                        start_faces = wanted;
                        start_rounds += 1;
                        continue;
                    }
                }
                if central && start_rounds < MAX_LINE_START_RELAYOUTS {
                    let wanted = upright_steps(&layout, &s);
                    if wanted != upright {
                        upright = wanted;
                        start_rounds += 1;
                        continue;
                    }
                }
                if lead == 0 || lead_spacing != 0.0 {
                    break layout;
                }
                let Some(line) = layout.lines().next() else { break layout };
                let metrics = *line.metrics();
                let slack = metrics.inline_max_coord - metrics.inline_min_coord - metrics.indent - metrics.advance + metrics.hanging_advance;
                // parley justifies every line but the last and those ending in a break, at its spaces but the trailing ones.
                let spaces = s
                    .get(line.text_range())
                    .map_or(0, |text| text.trim_end().chars().filter(|c| matches!(c, ' ' | '\u{a0}')).count());
                if matches!(line.break_reason(), BreakReason::None | BreakReason::Explicit) || slack <= 0.0 {
                    break layout;
                }
                if spaces > leads {
                    lead_spacing = slack / (spaces - leads) as f32;
                    continue;
                }
                // Only leading spaces: the line stays at its start, as one without a space does.
                break_first_line(&mut layout, max_w, 0.0, Some(metrics.advance - metrics.hanging_advance));
                break layout;
            };
            self.span_ranges = spans;
            self.span_families = families;
            self.run_centrals = centrals;
            self.tab_clusters = clusters;
            if tabs_capped {
                // shortcut: past the budget a tab that should wrap is measured on its old line; raise it if a real deck needs more.
                self.warn(format!(
                    "tab stops past {MAX_TAB_REBREAK_BYTES} bytes of re-broken text in one paragraph measured before their lines wrapped"
                ));
            }
            self.tab_indices = tabs;

            // Unwrapped text: align the single line manually against the inset box.
            let x = indent
                + if max_w.is_none() {
                    let slack = inner_w - indent - layout.width();
                    match alignment {
                        Alignment::Center => slack / 2.0,
                        Alignment::Right => slack,
                        _ => 0.0,
                    }
                } else {
                    0.0
                };

            let mut marker = match (&paragraph.bullet, first) {
                (Some(b), Some(run)) => {
                    // The span.text-bullet sits outside the run, so it has no `lang` in Chromium either.
                    let family = self.run_family_stack(&run.font_face, &run.fallback_faces, None);
                    // In columns one character per line, as the paragraph's.
                    let mut marker_text = String::new();
                    for c in b.marker.chars() {
                        stack_break(&mut marker_text, columns);
                        marker_text.push(c);
                    }
                    let mut mb = self.layout_cx.ranged_builder(&mut self.fonts, &marker_text, 1.0, false);
                    let index = paints.len() as u32;
                    paints.push(RunPaint {
                        color: run.color,
                        highlight: None,
                        highlight_band: None,
                        outline: None,
                        decoration: Decoration::default(),
                        baseline_offset: 0.0,
                        synthesis: run.synthesis,
                        link: None,
                        glow: None,
                        keycap: None,
                        upright_east_asian: false,
                        lean_from_edge: false,
                        along: 0.0,
                        decoration_at: None,
                    });
                    mb.push_default(StyleProperty::FontFamily(family.as_str().into()));
                    mb.push_default(StyleProperty::FontSize(level.font_size(run.font_size)));
                    mb.push_default(StyleProperty::Brush(Brush(index)));
                    let mut ml: Layout<Brush> = mb.build(&marker_text);
                    if columns {
                        // Centred across its column, as the paragraph's characters.
                        ml.set_alignment(Alignment::Center, AlignmentOptions::default());
                        break_lines(&mut ml, max_w);
                    } else {
                        ml.break_all_lines(None);
                    }
                    Some(BulletMarker {
                        text: marker_text,
                        layout: ml,
                        x: marker_x,
                        baselines: Vec::new(),
                        across: Vec::new(),
                    })
                }
                _ => None,
            };

            // PowerPoint adds paragraph spacing (CSS would collapse adjacent margins).
            y += paragraph.space_before * level.spacing;
            let first = out.baselines.len();
            let height = if columns {
                let placed = Columns {
                    text: &s,
                    spans: &self.span_ranges,
                    runs: &paragraph.runs,
                    scale,
                    reference: column_width,
                    cell: (line_box.height, line_box.baseline),
                    mark: (line_box.mark_height, mark_baseline * scale),
                    room: inner_w,
                    // The first column's text after its marker, the others at marL (data-bullet-indent).
                    starts: match &paragraph.bullet {
                        Some(b) => (marker_x + b.text_start.unwrap_or(b.indent / (b.level as f32 + 1.0)), b.indent),
                        None => (0.0, 0.0),
                    },
                    wrap: text.wrap,
                    align: paragraph.align,
                };
                let (mut lines, mut lengths) = (std::mem::take(&mut self.column_lines), std::mem::take(&mut self.column_lengths));
                let (across, longest, first_shift) = placed.place(&layout, y, (&mut out.baselines, &mut out.line_x, &mut out.cells), &mut lines, &mut lengths);
                (self.column_lines, self.column_lengths) = (lines, lengths);
                width = width.max(longest);
                // The marker steps its cells from marL + indent down the paragraph's first column.
                if let (Some(m), Some(b)) = (marker.as_mut(), &paragraph.bullet) {
                    let left = out.line_x.get(first).copied().unwrap_or(y);
                    // It moves with its line, as `text-align` moves the marker's inline-block in Chromium.
                    let mut at = marker_x + first_shift;
                    for line in m.layout.lines() {
                        let (ascent, descent) = line
                            .items()
                            .find_map(|item| match item {
                                parley::PositionedLayoutItem::GlyphRun(glyphs) => {
                                    Some((glyphs.run().font_metrics().ascent, glyphs.run().font_metrics().descent))
                                }
                                parley::PositionedLayoutItem::InlineBox(_) => None,
                            })
                            .unwrap_or_default();
                        m.baselines.push(at + ascent);
                        m.across.push(left);
                        at += ascent + descent + b.letter_spacing;
                    }
                }
                across
            } else {
                width = width.max(x + layout.width());
                if let Some(reach) = reach.as_mut() {
                    reach.starts = start_faces
                        .iter()
                        .filter_map(|(range, _, _, extent)| Some((range.clone(), (*extent)?)))
                        .collect();
                }
                let stacked = stack_lines(&layout, line_box, reach.as_ref(), y, &mut out.baselines);
                // Mirrored below: a line's slot from the other side, its baseline as far from the slot's over side.
                if text.direction == TextDirection::MongolianVertical {
                    for b in out.baselines.iter_mut().skip(first) {
                        *b += line_box.height - 2.0 * line_box.baseline;
                    }
                }
                stacked
            };
            out.paras.push(ParaLayout {
                text: s,
                layout,
                x: if columns { 0.0 } else { x },
                y: if columns { 0.0 } else { y },
                slots_y: if columns { 0.0 } else { y },
                baselines: first..out.baselines.len(),
                line_height: if columns { 0.0 } else { line_box.height },
                marker,
                column: if columns { column_width } else { 0.0 },
                cell_room: line_box.cell_room,
                column_shift: if columns { line_box.column_shift } else { 0.0 },
                wrap_shift: if columns { line_box.wrap_shift } else { 0.0 },
            });
            y += height + paragraph.space_after * level.spacing;
        }
        // `mongolianVert`: lines stack from the left, the turned frame's far side, so each slot is mirrored across the text.
        if text.direction == TextDirection::MongolianVertical {
            for para in &mut out.paras {
                if let Some(baselines) = out.baselines.get_mut(para.baselines.clone()) {
                    for b in baselines {
                        *b = y - para.y - *b;
                    }
                }
                para.y = 0.0;
            }
        }
        // Right to left: each column's left side mirrored across the columns' extent.
        if text.direction == TextDirection::StackedColumnsRightToLeft {
            for para in &mut out.paras {
                if let Some(xs) = out.line_x.get_mut(para.baselines.clone()) {
                    for x in xs {
                        *x = y - *x - para.column;
                    }
                }
                if let Some(marker) = &mut para.marker {
                    for x in &mut marker.across {
                        *x = y - *x - para.column;
                    }
                }
            }
        }
        // Each paragraph's characters moved across their columns, which stay where they are, those of the columns
        // before its last by its wrap shift more. A column's characters share its `line_x`.
        for para in &mut out.paras {
            if let Some(xs) = out.line_x.get_mut(para.baselines.clone()) {
                let last = xs.last().copied();
                for x in xs {
                    *x += para.column_shift + if Some(*x) == last { 0.0 } else { para.wrap_shift };
                }
            }
            if let Some(marker) = &mut para.marker {
                for x in &mut marker.across {
                    *x += para.column_shift;
                }
            }
        }
        out.width = width;
        out.height = y;
    }
}

/// Breaks `layout` into lines no wider than `max_w` (unwrapped when None) by Blink's fit test at the print zoom, and
/// aligns them in `max_w`. Blink truncates the available width to a `LayoutUnit` (`LayoutUnit(float)`), rounds
/// the text's width up to one (`ShapeResult::SnappedWidth`, shape_result.h) and keeps it on the line while
/// `position_ <= AvailableWidth().AddEpsilon()` (`LineBreaker::CanFitOnLine`, core/layout/inline/
/// line_breaker.h): one `LayoutUnit` of slack, `BREAK_UNIT` at the print zoom. The limit is on the grid, so parley's float position
/// passes it exactly when its rounded-up value does, and a line as wide as its box stays one line
/// whatever float noise the box width or the advances carry.
/// shortcut: Blink rounds up each inline item (style run) on its own, so a line of many runs can take
/// up to one `LayoutUnit` per run less here; sum snapped run widths if a deck shows that.
pub(crate) fn break_lines(layout: &mut Layout<Brush>, max_w: Option<f32>) {
    break_first_line(layout, max_w, 0.0, None);
}

/// `break_lines` with the first line given `narrower` px less room (its leading spaces were narrowed by that
/// much, which must not move its break) and, with `width`, aligned in that width instead of the box.
fn break_first_line(layout: &mut Layout<Brush>, max_w: Option<f32>, narrower: f32, width: Option<f32>) {
    let Some(max_w) = max_w else {
        return layout.break_all_lines(None);
    };
    let fit = (max_w / BREAK_UNIT).floor() * BREAK_UNIT + BREAK_UNIT;
    let mut lines = layout.break_lines();
    let mut first = true;
    lines.state_mut().set_layout_max_advance(fit);
    lines.state_mut().set_line_max_advance(fit - narrower);
    while let Some(data) = lines.break_next() {
        match data {
            // As `break_remaining` does: no box here is out of flow, but place one at zero size so the loop ends.
            YieldData::InlineBoxBreak(b) => lines.state_mut().append_inline_box_to_line(b.advance, 0.0, 0.0),
            // Align in the box, as Blink does, not in the box plus the fit slack.
            _ => {
                lines.set_prior_line_width(if first { width.unwrap_or(max_w) } else { max_w });
                if first {
                    first = false;
                    lines.state_mut().set_line_max_advance(fit);
                }
            }
        }
    }
    lines.finish();
}

/// Stacked (`wordArtVert`) text, as LibreOffice draws it: every character on a line of its own (a
/// space is an empty line), aligned and anchored like horizontal text. Breaks before the next
/// character unless it starts the paragraph or follows a break already.
/// shortcut: breaks between chars, not grapheme clusters (but before a variation selector), so
/// combining marks and emoji sequences split; segment clusters when a deck stacks them.
fn stack_break(s: &mut String, stacked: bool) {
    if stacked && !s.is_empty() && !s.ends_with('\n') {
        s.push('\n');
    }
}

/// A font's upright ascent and descent per em, from its vertical metrics (`vertical_metrics`).
type UprightMetrics = Option<(f32, f32)>;

/// A font's vhea ascender and descender per em (the descender's size: fonts write it with either sign), when it has
/// vertical metrics with an ascender above 0 (`readFontWinMetrics` in packages/pptxgenjs/src/fontMetrics.ts).
pub(crate) fn vertical_metrics(data: &[u8], index: u32) -> UprightMetrics {
    use skrifa::raw::TableProvider;
    let font = skrifa::FontRef::from_index(data, index).ok()?;
    let units = f32::from(font.head().ok()?.units_per_em());
    let vhea = font.vhea().ok()?;
    let ascent = f32::from(vhea.ascender().to_i16());
    let descent = f32::from(vhea.descender().to_i16()).abs();
    (ascent > 0.0 && units > 0.0).then_some((ascent / units, descent / units))
}

/// Each East Asian cluster of `layout` in a face with vertical metrics, its bytes of `text` and how much further than its
/// horizontal advance it steps along an upright line, where that is not 0: the face's vhea ascender plus descender less
/// its glyphs' hmtx advances, px. PowerPoint and Chromium step an upright glyph by its vmtx advance (Malgun Gothic's 2176/2048em, #942),
/// which normalization takes as the vhea pair's sum too (FontWinMetrics.line in packages/pptxgenjs/src/defaults.ts).
/// shortcut: the vhea pair's sum, not each glyph's vmtx advance, as every East Asian glyph of Malgun Gothic and Yu
/// Gothic has; read vmtx (in normalization too) when a face's upright glyphs step unequally.
fn upright_steps(layout: &Layout<Brush>, text: &str) -> Vec<(Range<usize>, f32)> {
    let mut steps = Vec::new();
    for line in layout.lines() {
        for item in line.items() {
            let parley::PositionedLayoutItem::GlyphRun(glyphs) = item else { continue };
            let run = glyphs.run();
            let font = run.font();
            let size = run.font_size();
            let Some((ascent, descent)) = vertical_metrics(font.data.as_ref(), font.index) else {
                continue;
            };
            let Some(widths) = horizontal_advances(font.data.as_ref(), font.index) else {
                continue;
            };
            for cluster in run.clusters() {
                let range = cluster.text_range();
                if !text.get(range.clone()).is_some_and(|t| t.chars().any(is_east_asian)) {
                    continue;
                }
                let mut horizontal = 0.0;
                for glyph in cluster.glyphs() {
                    horizontal += widths(glyph.id);
                }
                // A glyph that steps its horizontal advance (Yu Gothic's 1em, Noto Sans CJK's) keeps its run's spacing.
                if ascent + descent != horizontal {
                    steps.push((range, (ascent + descent - horizontal) * size));
                }
            }
        }
    }
    steps
}

/// A font's hmtx advance of a glyph id per em, unrounded (skrifa's scaled advances are on a 1/64 px grid).
pub(crate) fn horizontal_advances(data: &[u8], index: u32) -> Option<impl Fn(u32) -> f32 + '_> {
    use skrifa::MetadataProvider;
    let font = skrifa::FontRef::from_index(data, index).ok()?;
    let units = f32::from(skrifa::raw::TableProvider::head(&font).ok()?.units_per_em());
    let metrics = font.glyph_metrics(skrifa::instance::Size::unscaled(), skrifa::instance::LocationRef::default());
    (units > 0.0).then_some(move |glyph: u32| metrics.advance_width(skrifa::GlyphId::new(glyph)).unwrap_or(0.0) / units)
}

/// A paragraph stacked in columns, as PowerPoint stacks `wordArtVert` text: each line of its layout is one upright
/// character, which steps its font's height (ascent and descent, CSS's vertical advance without vertical metrics) plus
/// its run's letter-spacing down its column. Words wrap to the next column when they would pass `room` (`wrap`), a word
/// longer than a column is cut, a soft break starts a column, and trailing spaces hang; `align` places each column's
/// characters along it (left at the top). Columns stand side by side from the left, each as wide as the largest part
/// above the baseline plus the largest part below it of the cells of the runs it holds, its hanging spaces' too
/// (`Run::column_cell`, else `cell`), and the last of the mark's (`mark`) too (#746); characters are laid out centred
/// across `reference` and move to their column's middle.
struct Columns<'a> {
    text: &'a str,
    /// Each run's bytes of `text`, its line break included.
    spans: &'a [Range<usize>],
    runs: &'a [crate::model::Run],
    /// The paragraph's fit scale (its largest run's), which each run's keycap and cell take.
    scale: f32,
    /// The width the characters are centred across in the layout.
    reference: f32,
    /// The cell of a run without its own and the mark's: width and baseline from the column's right side.
    cell: (f32, f32),
    mark: (f32, f32),
    room: f32,
    /// Where the text starts along the first column and along the others (a bullet's marker and marL; #715).
    starts: (f32, f32),
    wrap: bool,
    align: ParagraphAlign,
}

/// One character of a column: its pitch down the column, its font's ascent, its run's cell (width and baseline),
/// whether it is a space, whether a soft break comes before it, and the column it goes in.
#[derive(Clone, Copy)]
pub(crate) struct ColumnLine {
    pitch: f32,
    ascent: f32,
    cell: (f32, f32),
    blank: bool,
    soft: bool,
    column: usize,
}

/// A column: how far along it its last character that is not a space ends, its width, the largest part of its cells
/// above their baselines (from its right side) and the largest part below.
#[derive(Clone, Copy, Default)]
pub(crate) struct ColumnExtent {
    length: f32,
    width: f32,
    baseline: f32,
    descent: f32,
}

impl Columns<'_> {
    /// Pushes each line's baseline (below the box's top) and its column's left side (`across` from the box's left
    /// plus the columns before it), using `lines` and `columns` as scratch, and returns the width of the paragraph's
    /// columns, its longest column and how far its alignment moves the first column along.
    fn place(
        &self,
        layout: &Layout<Brush>,
        across: f32,
        (baselines, line_x, cells): (&mut Vec<f32>, &mut Vec<f32>, &mut Vec<ColumnCell>),
        lines: &mut Vec<ColumnLine>,
        columns: &mut Vec<ColumnExtent>,
    ) -> (f32, f32, f32) {
        lines.clear();
        columns.clear();
        // The run of the line before and where the next character is looked for in its text.
        let mut cursor = (usize::MAX, 0usize);
        // The last font's upright ascent and descent per em, read once per font: its blob, face index and the pair.
        let mut upright: Option<(u64, u32, UprightMetrics)> = None;
        for line in layout.lines() {
            let range = line.text_range();
            let run = self.spans.iter().position(|span| span.contains(&range.start));
            let own = run.and_then(|i| self.runs.get(i));
            // The letter-spacing of the character's word (`Run::word_spacing`), else the run's, as Chromium spaces the
            // word's span down the column.
            let mut spacing = own.map_or(0.0, |r| r.character_spacing);
            if let (Some(i), Some(r)) = (run, own) {
                if cursor.0 != i {
                    cursor = (i, 0);
                }
                let character = self.text.get(range.clone()).and_then(|t| t.chars().find(|c| *c != '\n'));
                if let Some((c, at)) = character.and_then(|c| Some((c, cursor.1 + r.text.get(cursor.1..)?.find(c)?))) {
                    cursor.1 = at + c.len_utf8();
                    if let Some((_, own_spacing)) = r.word_spacing.iter().find(|(word, _)| word.contains(&at)) {
                        spacing = *own_spacing;
                    }
                }
            }
            // The face the character is drawn in: its ascent and descent, its vhea ones where it has vertical metrics,
            // as Chromium steps an upright glyph by its vmtx advance (FontWinMetrics.line in packages/pptxgenjs/src/
            // defaults.ts); a keycap's ring, as Chromium steps its upright <svg> (HTML profile, Keycaps).
            let (ascent, descent) = match own.and_then(|r| r.keycap.as_ref().map(|keycap| (keycap, r.font_size * self.scale))) {
                Some((keycap, em)) => ((keycap.size - keycap.descent) * em, keycap.descent * em),
                None => line
                    .items()
                    .find_map(|item| match item {
                        parley::PositionedLayoutItem::GlyphRun(glyphs) => {
                            let run = glyphs.run();
                            let font = run.font();
                            let vertical = match upright {
                                Some((id, index, metrics)) if id == font.data.id() && index == font.index => metrics,
                                _ => {
                                    let metrics = vertical_metrics(font.data.as_ref(), font.index);
                                    upright = Some((font.data.id(), font.index, metrics));
                                    metrics
                                }
                            };
                            Some(match vertical {
                                Some((above, below)) => (above * run.font_size(), below * run.font_size()),
                                None => (run.font_metrics().ascent, run.font_metrics().descent),
                            })
                        }
                        parley::PositionedLayoutItem::InlineBox(_) => None,
                    })
                    .unwrap_or_default(),
            };
            lines.push(ColumnLine {
                pitch: ascent + descent + spacing,
                ascent,
                cell: own
                    .and_then(|r| r.column_cell)
                    .map_or(self.cell, |c| (c.height * self.scale, c.baseline * self.scale)),
                blank: self.text.get(range.clone()).is_none_or(|t| t.trim().is_empty()),
                // The line feed starts the span of a run after a soft break, so its first character follows it.
                soft: run.is_some_and(|i| i > 0)
                    && own.is_some_and(|r| r.soft_break_before)
                    && run.and_then(|i| self.spans.get(i)).is_some_and(|span| span.start + 1 == range.start),
                column: 0,
            });
        }
        let start = |column: usize| if column == 0 { self.starts.0 } else { self.starts.1 };
        let limit = |column: usize| if self.wrap { self.room - start(column) + LAYOUT_UNIT } else { f32::INFINITY };
        let first = baselines.len();
        let (mut column, mut at, mut i) = (0usize, 0.0f32, 0usize);
        while i < lines.len() {
            // A token: a word, then the spaces after it, cut at a soft break.
            let mut j = i;
            while lines.get(j).is_some_and(|l| !l.blank && (j == i || !l.soft)) {
                j += 1;
            }
            let mut k = j;
            while lines.get(k).is_some_and(|l| l.blank && (k == i || !l.soft)) {
                k += 1;
            }
            let word: f32 = lines.get(i..j).unwrap_or_default().iter().map(|l| l.pitch).sum();
            let soft = lines.get(i).is_some_and(|l| l.soft);
            if at > 0.0 && (soft || at + word > limit(column)) {
                (column, at) = (column + 1, 0.0);
            }
            for (t, line) in (i..k).zip(lines.get_mut(i..k).unwrap_or_default()) {
                // A word longer than a column is cut where it reaches the end; spaces hang past it.
                if t < j && at > 0.0 && at + line.pitch > limit(column) {
                    (column, at) = (column + 1, 0.0);
                }
                line.column = column;
                baselines.push(start(column) + at + line.ascent);
                if columns.len() <= column {
                    columns.resize(column + 1, ColumnExtent::default());
                }
                if let Some(extent) = columns.get_mut(column) {
                    if !line.blank {
                        extent.length = start(column) + at + line.pitch;
                    }
                    // The largest part of its cells above their baselines and the largest below, as PowerPoint adds them (#746).
                    extent.baseline = extent.baseline.max(line.cell.1);
                    extent.descent = extent.descent.max(line.cell.0 - line.cell.1);
                }
                at += line.pitch;
            }
            i = k;
        }
        let longest = columns.iter().map(|c| c.length).fold(0.0, f32::max);
        if lines.is_empty() {
            return (0.0, longest, 0.0);
        }
        // The last column also holds the paragraph mark.
        if let Some(last) = columns.last_mut() {
            last.baseline = last.baseline.max(self.mark.1);
            last.descent = last.descent.max(self.mark.0 - self.mark.1);
        }
        for extent in columns.iter_mut() {
            extent.width = extent.baseline + extent.descent;
        }
        // Each column along the box, as `text-align` places a vertical line.
        let room = if self.wrap { self.room } else { longest };
        let shift = |column: usize| {
            let slack = room - columns.get(column).map_or(0.0, |c| c.length);
            match self.align {
                ParagraphAlign::Center => slack / 2.0,
                ParagraphAlign::Right => slack,
                ParagraphAlign::Left | ParagraphAlign::Justify => 0.0,
            }
        };
        for (line, b) in lines.iter().zip(baselines.iter_mut().skip(first)) {
            *b += shift(line.column);
        }
        let first_shift = shift(0);
        // Each column's left side, its characters moved from the middle of `reference` to its own.
        let mut left = across;
        for extent in columns.iter_mut() {
            (extent.length, left) = (left, left + extent.width);
        }
        for line in lines.iter() {
            let extent = columns.get(line.column).copied().unwrap_or_default();
            line_x.push(extent.length + (extent.width - self.reference) / 2.0);
            cells.push(ColumnCell { pitch: line.pitch });
        }
        (left - across, longest, first_shift)
    }
}

/// A paragraph's `LineExtents` as bytes of its laid-out text, each baseline moved as its line box's, and the line starts'
/// faces drawn in the last layout that reach as far as they say, each within its line.
struct LineReach {
    stretches: Vec<(Range<usize>, (f32, f32))>,
    starts: Vec<(Range<usize>, (f32, f32))>,
    mark: Option<(f32, f32)>,
    soft_break: Option<(f32, f32)>,
    baselines: Vec<((f32, f32), f32)>,
}

/// Stacks the lines of `layout` on the paragraph's line box and pushes each line's baseline (below
/// the paragraph top) onto `baselines`; returns the paragraph height. The last line takes
/// `line_box.mark_baseline` and a line ending in a soft break `line_box.break_baseline`. A raised or
/// lowered run moves only its glyphs: the line box already holds whatever the rendering target grows
/// a line by for it (normalization, `escapementGrowsLine`). On a baseline grid each baseline lies on it
/// from the text block's top, `paragraph_top` above the paragraph's (#826). With `reach`, a line takes the baseline
/// for the largest ascent and descent of what it holds, where `reach` has one: the extents of the line start's faces
/// over the characters they draw, then the stretches' over the rest.
fn stack_lines(layout: &Layout<Brush>, line_box: LineBox, reach: Option<&LineReach>, paragraph_top: f32, baselines: &mut Vec<f32>) -> f32 {
    let mut top = 0.0;
    let grid = line_box.baseline_grid;
    for (index, line) in layout.lines().enumerate() {
        let last = index + 1 == layout.len();
        let explicit = line.break_reason() == BreakReason::Explicit;
        let own = reach.and_then(|reach| {
            let range = line.text_range();
            let mut held: Vec<(f32, f32)> = Vec::new();
            let mut from = range.start;
            for (bytes, extent) in &reach.starts {
                if bytes.start <= from && from < bytes.end {
                    held.push(*extent);
                    from = bytes.end;
                }
            }
            for (bytes, extent) in &reach.stretches {
                if bytes.start < range.end && from < bytes.end && from < range.end {
                    held.push(*extent);
                }
            }
            held.extend(reach.mark.filter(|_| last));
            held.extend(reach.soft_break.filter(|_| explicit));
            let most = held.iter().copied().reduce(|(a, d), (ascent, descent)| (a.max(ascent), d.max(descent)))?;
            reach.baselines.iter().find(|(extent, _)| *extent == most).map(|(_, baseline)| *baseline)
        });
        let baseline = match own {
            Some(baseline) => baseline,
            None if last => line_box.mark_baseline,
            None if explicit => line_box.break_baseline,
            None => line_box.baseline,
        };
        baselines.push(if grid > 0.0 {
            // A half step up, with 1/1,000 step of slack for the float noise of a baseline exactly on one.
            ((f64::from(paragraph_top + top + baseline) / f64::from(grid) + 1e-3).round() * f64::from(grid)) as f32 - paragraph_top
        } else {
            top + baseline
        });
        top += line_box.height;
    }
    top
}

#[cfg(test)]
mod tests {
    use super::*;
    use parley::fontique::{Blob, Collection, CollectionOptions};
    use parley::{FontContext, LayoutContext};

    // #756: an upright glyph advances the vhea pair's sum, 1em in Noto Sans CJK (vhea 500 and -500, hhea 1160 and
    // -288); a face without vertical metrics keeps its line metrics.
    #[test]
    fn vertical_metrics_read_vhea_or_none() {
        if let Some(data) = crate::tests::noto_sans_cjk() {
            assert_eq!(vertical_metrics(&data, 0), Some((0.5, 0.5)));
        }
        if let Some(data) = crate::tests::liberation_sans() {
            assert_eq!(vertical_metrics(&data, 0), None);
        }
        assert_eq!(vertical_metrics(b"not a font", 0), None);
    }

    /// "mmmm mmmm" in 32px Liberation Sans (Arial's metrics), `letter_spacing` px apart, aligned
    /// `alignment` and not yet broken; None when the font is not installed.
    fn mmmm(letter_spacing: f32, alignment: Alignment) -> Option<Layout<Brush>> {
        let mut fonts = FontContext {
            collection: Collection::new(CollectionOptions {
                shared: false,
                system_fonts: false,
            }),
            ..FontContext::default()
        };
        fonts.collection.register_fonts(Blob::from(crate::tests::liberation_sans()?), None);
        let text = "mmmm mmmm";
        let mut layout_cx = LayoutContext::new();
        let mut builder = layout_cx.ranged_builder(&mut fonts, text, 1.0, false);
        builder.push_default(StyleProperty::TextWrapMode(TextWrapMode::Wrap));
        builder.push_default(StyleProperty::FontFamily("Liberation Sans".into()));
        builder.push_default(StyleProperty::FontSize(32.0));
        builder.push_default(StyleProperty::LetterSpacing(letter_spacing));
        let mut layout: Layout<Brush> = builder.build(text);
        layout.set_alignment(
            alignment,
            AlignmentOptions {
                align_when_overflowing: true,
                ..AlignmentOptions::default()
            },
        );
        Some(layout)
    }

    #[test]
    fn keeps_a_line_as_wide_as_its_box_on_one_line() {
        for spacing in [0.0, 0.3] {
            let Some(mut layout) = mmmm(spacing, Alignment::Left) else { return };
            layout.break_all_lines(None);
            let width = layout.width();
            // Exactly as wide, and a float hair narrower, as a box width computed in f32 can come out.
            for max_w in [width, width - 1e-4] {
                break_lines(&mut layout, Some(max_w));
                assert_eq!(layout.len(), 1, "letter spacing {spacing}: {width} in {max_w}");
            }
            // Two break units narrower, 1/256 px, does not fit in Chromium's PDF either (#395).
            break_lines(&mut layout, Some(width - 2.0 * BREAK_UNIT));
            assert_eq!(layout.len(), 2, "letter spacing {spacing}");
        }
    }

    #[test]
    fn aligns_in_the_box_not_in_the_fit_slack() {
        let Some(mut layout) = mmmm(0.0, Alignment::Right) else { return };
        layout.break_all_lines(None);
        let width = layout.width();
        break_lines(&mut layout, Some(width + 10.0));
        let offset = layout.lines().next().map(|line| line.metrics().offset);
        assert_eq!(offset, Some(10.0));
    }

    // #714: an eaVert line with East Asian text lies on Chromium's central baseline, the line's middle, each run's
    // baseline (ascent - descent) / 2 of its first face before it and moved by its `left`; an upright run's `top` moves
    // its glyphs along the line.
    #[test]
    fn lays_an_east_asian_vertical_line_on_the_central_baseline() {
        let (Some(sans), Some(cjk)) = (crate::tests::liberation_sans(), crate::tests::noto_sans_cjk()) else {
            return eprintln!("Liberation Sans or Noto Sans CJK not installed: central baseline not checked");
        };
        let mut r = Renderer::new();
        r.add_font(sans);
        r.add_font(cjk);
        let latin = crate::model::Run {
            left: 2.0,
            ..crate::model::build::run("Latin ", "Arial", 30.0)
        };
        let upright = crate::model::Run {
            baseline_offset: -3.0,
            ..crate::model::build::run("中文", "Arial", 30.0)
        };
        let text = TextBox {
            direction: TextDirection::EastAsianVertical,
            ..crate::model::build::text_box(vec![crate::model::build::paragraph(vec![latin, upright], 36.0, 30.0)])
        };
        let mut layout = BoxLayout::default();
        r.fit_text(&text, 400.0, 100.0, &mut layout);
        assert_eq!(layout.baselines.first().copied(), Some(18.0));
        // Liberation Sans: hhea 0.905 and 0.212 em.
        let central = 30.0 * (0.905 - 0.212) / 2.0;
        let offsets: Vec<(f32, f32)> = layout.paints.iter().map(|p| (p.baseline_offset, p.along)).collect();
        assert_eq!(offsets.len(), 2);
        assert!((offsets[0].0 - (2.0 - central)).abs() < 0.01, "{offsets:?}");
        assert!((offsets[1].0 + central).abs() < 0.01 && offsets[1].1 == 3.0, "{offsets:?}");
    }

    // #942: an upright East Asian glyph steps its face's vertical advance, the vhea pair's sum, as PowerPoint steps
    // Malgun Gothic's 2176/2048em: Noto Sans CJK with its vhea ascender raised from 500 to 600 steps 1.1em, so a
    // 95px line holds two 30px glyphs, not three; the run's letter-spacing comes on top.
    #[test]
    fn steps_upright_east_asian_glyphs_by_the_vertical_advance() {
        let Some(mut cjk) = crate::tests::noto_sans_cjk() else {
            return eprintln!("Noto Sans CJK not installed: upright step not checked");
        };
        let Some(vhea) = skrifa::FontRef::from_index(&cjk, 0).ok().and_then(|font| {
            font.table_directory
                .table_records()
                .iter()
                .find(|t| t.tag() == skrifa::Tag::new(b"vhea"))
                .map(|t| t.offset() as usize)
        }) else {
            return eprintln!("Noto Sans CJK without vhea: upright step not checked");
        };
        cjk[vhea + 4..vhea + 6].copy_from_slice(&600i16.to_be_bytes());
        let mut r = Renderer::new();
        r.add_font(cjk);
        let steps = |r: &mut Renderer, spacing: f32, direction: TextDirection| {
            let run = crate::model::Run {
                character_spacing: spacing,
                ..crate::model::build::run("中中中中", "Noto Sans CJK JP", 30.0)
            };
            let text = TextBox {
                direction,
                ..crate::model::build::text_box(vec![crate::model::build::paragraph(vec![run], 36.0, 30.0)])
            };
            let mut layout = BoxLayout::default();
            r.fit_text(&text, 400.0, 95.0, &mut layout);
            let mut lines = Vec::new();
            for line in layout.paras[0].layout.lines() {
                let mut pens = Vec::new();
                for item in line.items() {
                    if let parley::PositionedLayoutItem::GlyphRun(glyphs) = item {
                        pens.extend(glyphs.positioned_glyphs().map(|g| g.x));
                    }
                }
                lines.push(pens);
            }
            lines
        };
        let lines = steps(&mut r, 0.0, TextDirection::EastAsianVertical);
        assert_eq!(lines[0].len(), 2, "{lines:?}");
        assert!((lines[0][1] - lines[0][0] - 33.0).abs() < 0.01, "{lines:?}");
        let spaced = steps(&mut r, 2.0, TextDirection::EastAsianVertical);
        assert!((spaced[0][1] - spaced[0][0] - 35.0).abs() < 0.01, "{spaced:?}");
        // Turned text keeps the horizontal advance.
        let level = steps(&mut r, 0.0, TextDirection::Vertical);
        assert_eq!(level[0].len(), 3, "{level:?}");
        assert!((level[0][1] - level[0][0] - 30.0).abs() < 0.01, "{level:?}");
    }

    // #826: on a baseline grid each line's baseline goes on it from the block's top, a half step to the lower one: 16.56
    // px is 103.5 steps of 0.16 px (16.64), and the second paragraph's 23 + 16.56 px 247.25 (39.52, 16.52 below its top).
    #[test]
    fn rounds_each_line_baseline_to_the_grid_from_the_block_top() {
        let Some(sans) = crate::tests::liberation_sans() else {
            return eprintln!("Liberation Sans not installed: baseline grid not checked");
        };
        let mut r = Renderer::new();
        r.add_font(sans);
        for (grid, expected) in [(0.16, [16.64, 16.52]), (0.0, [16.56, 16.56])] {
            let paragraphs = Vec::from(["One", "Two"].map(|text| {
                let mut paragraph = crate::model::build::paragraph(vec![crate::model::build::run(text, "Arial", 16.0)], 23.0, 16.56);
                paragraph.line_box.baseline_grid = grid;
                paragraph
            }));
            let mut layout = BoxLayout::default();
            r.fit_text(&crate::model::build::text_box(paragraphs), 400.0, 100.0, &mut layout);
            assert_eq!(layout.baselines.len(), 2);
            for (baseline, expected) in layout.baselines.iter().zip(expected) {
                assert!((baseline - expected).abs() < 1e-4, "grid {grid}: {:?}", layout.baselines);
            }
        }
    }

    // #754: each line takes the baseline for the largest extent of what it holds, the mark's on the last line; a line
    // whose extent has no entry keeps the line box's.
    #[test]
    fn puts_each_line_on_the_baseline_of_what_it_holds() {
        let Some(sans) = crate::tests::liberation_sans() else {
            return eprintln!("Liberation Sans not installed: line extents not checked");
        };
        let mut r = Renderer::new();
        r.add_font(sans);
        for (mark, expected) in [
            (None, [15.0, 23.0 + 17.0]),
            (Some((11.0, 4.0)), [15.0, 23.0 + 18.0]),
            (Some((9.0, 9.0)), [15.0, 23.0 + 16.0]),
        ] {
            let runs = vec![
                crate::model::build::run("aaaa ", "Arial", 16.0),
                crate::model::build::run("bbbb", "Arial", 16.0),
            ];
            let mut paragraph = crate::model::build::paragraph(runs, 23.0, 16.0);
            paragraph.line_extents = Some(crate::model::LineExtents {
                stretches: vec![(0, 0..5, (10.0, 4.0)), (1, 0..4, (12.0, 3.0))],
                mark,
                soft_break: None,
                baselines: vec![((10.0, 4.0), 15.0), ((12.0, 3.0), 17.0), ((12.0, 4.0), 18.0), ((10.0, 3.0), 14.0)],
            });
            let mut layout = BoxLayout::default();
            r.fit_text(&crate::model::build::text_box(vec![paragraph]), 50.0, 100.0, &mut layout);
            assert_eq!(layout.baselines, expected, "mark {mark:?}");
        }
    }

    // #754: a line start's faces reach as far as their extents over the characters they draw, the stretches over the
    // rest of the line.
    #[test]
    fn puts_a_line_on_the_baseline_of_its_start_faces() {
        let Some(sans) = crate::tests::liberation_sans() else {
            return eprintln!("Liberation Sans not installed: line start extents not checked");
        };
        let mut r = Renderer::new();
        r.add_font(sans);
        for (covered, expected) in [(0..2, [15.0, 23.0 + 19.0]), (0..4, [15.0, 23.0 + 20.0])] {
            let runs = vec![
                crate::model::build::run("aaaa ", "Arial", 16.0),
                crate::model::build::run("bbbb", "Arial", 16.0),
            ];
            let mut paragraph = crate::model::build::paragraph(runs, 23.0, 16.0);
            paragraph.line_extents = Some(crate::model::LineExtents {
                stretches: vec![(0, 0..5, (10.0, 4.0)), (1, 0..4, (12.0, 3.0))],
                mark: None,
                soft_break: None,
                baselines: vec![((10.0, 4.0), 15.0), ((12.0, 3.0), 17.0), ((14.0, 3.0), 19.0), ((14.0, 2.0), 20.0)],
            });
            paragraph.line_start_faces = vec![crate::model::LineStartFaces {
                run: 1,
                byte: 0,
                faces: vec![crate::model::LineStartFace {
                    run: 1,
                    bytes: covered.clone(),
                    face: "Arial".to_owned(),
                    shift: (0.0, 0.0),
                    extent: Some((14.0, 2.0)),
                }],
            }];
            let mut layout = BoxLayout::default();
            r.fit_text(&crate::model::build::text_box(vec![paragraph]), 50.0, 100.0, &mut layout);
            assert_eq!(layout.baselines, expected, "covered {covered:?}");
        }
    }

    // #867: an eaVert line without East Asian text lies sideways on its line box's baseline, moved across by its `left`.
    #[test]
    fn moves_a_sideways_east_asian_vertical_line_by_its_left() {
        let Some(sans) = crate::tests::liberation_sans() else {
            return eprintln!("Liberation Sans not installed: sideways eaVert line not checked");
        };
        let mut r = Renderer::new();
        r.add_font(sans);
        let latin = crate::model::Run {
            left: -5.0,
            ..crate::model::build::run("Latin", "Arial", 30.0)
        };
        let text = TextBox {
            direction: TextDirection::EastAsianVertical,
            ..crate::model::build::text_box(vec![crate::model::build::paragraph(vec![latin], 60.0, 45.0)])
        };
        let mut layout = BoxLayout::default();
        r.fit_text(&text, 400.0, 100.0, &mut layout);
        let offsets: Vec<f32> = layout.paints.iter().map(|p| p.baseline_offset).collect();
        assert_eq!(offsets, vec![-5.0]);
    }
}
