//! The subset of the normalized model (packages/model/src/types.ts) this renderer reads, filled
//! from the PdfLapas HTML profile by `crate::profile`.

use std::ops::Range;

use crate::color::Rgba;
use crate::svg::Svg;

pub(crate) struct Presentation {
    pub(crate) page_size: PageSize,
    pub(crate) metadata: Metadata,
    pub(crate) slides: Vec<Slide>,
    /// `<style id="pdflapas-fonts">`'s `@font-face` rules, in order (docs/HTML_PROFILE.md, "Embedded fonts").
    pub(crate) fonts: Vec<EmbeddedFont>,
    /// The text of `<head>`'s other `<style>` elements, in order: the deck stylesheet a component's markup is laid
    /// out under, as Chromium cascades it.
    pub(crate) stylesheet: String,
}

/// One `@font-face` rule: the font registered for the render under `family` in that weight and style.
pub(crate) struct EmbeddedFont {
    pub(crate) family: String,
    pub(crate) weight: f32,
    pub(crate) italic: bool,
    pub(crate) data: Vec<u8>,
}

/// `PresentationMetadata`: `<title>`, `<meta name="author">`, `<meta name="description">` (the
/// subject), `<meta name="pdflapas-company">`, `<meta name="pdflapas-revision">`,
/// `<meta name="keywords">`, `<meta name="pdflapas-creator">`, `<meta name="pdflapas-producer">`,
/// `<meta name="pdflapas-creation-date">` and `<meta name="pdflapas-modification-date">`. Read
/// from profile version 2 only.
#[derive(Default)]
pub(crate) struct Metadata {
    pub(crate) title: Option<String>,
    pub(crate) author: Option<String>,
    pub(crate) subject: Option<String>,
    pub(crate) company: Option<String>,
    pub(crate) revision: Option<String>,
    pub(crate) keywords: Option<String>,
    pub(crate) creator: Option<String>,
    pub(crate) producer: Option<String>,
    pub(crate) creation_date: Option<UtcDate>,
    pub(crate) modification_date: Option<UtcDate>,
}

/// A date and time in UTC, to the second: the profile's ISO dates without their milliseconds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct UtcDate {
    pub(crate) year: u16,
    pub(crate) month: u8,
    pub(crate) day: u8,
    pub(crate) hour: u8,
    pub(crate) minute: u8,
    pub(crate) second: u8,
}

pub(crate) struct PageSize {
    pub(crate) width: f32,
    pub(crate) height: f32,
}

pub(crate) struct Slide {
    /// The slide's number from `id="slide-N"`, which slide links name: hidden slides are not in
    /// the document, so it can be past the slide's position. `None` without an `id`.
    pub(crate) number: Option<u32>,
    pub(crate) background: Rgba,
    pub(crate) objects: Vec<SlideObject>,
}

/// `NormalizedSlideObject`, tagged by `kind`.
pub(crate) enum SlideObject {
    Text(TextObject),
    Shape(ShapeObject),
    Image(ImageObject),
    Table(TableObject),
    /// An object drawn from an SVG display list: a `.slide-chart`'s SVG (the chart options are not
    /// in the HTML), or a `.slide-component`'s markup as Blitz lays it out (its props are not either).
    Svg(SvgObject),
}

pub(crate) struct SvgObject {
    pub(crate) style: ObjectStyle,
    /// Empty for a component, which is drawn from `component`'s display list.
    pub(crate) svg: Svg,
    pub(crate) component: Option<ComponentMarkup>,
}

/// A `.slide-component` as the HTML has it, laid out with the render's fonts before drawing (`crate::component`).
pub(crate) struct ComponentMarkup {
    /// `component '<type>' v<version>`, which errors about its markup start with.
    pub(crate) label: String,
    /// The host `div.slide-element.slide-component` and its content, verbatim.
    pub(crate) html: String,
    /// Its display list, empty until `Renderer::lay_out_components` fills it.
    pub(crate) ops: Vec<crate::display_list::Op>,
}

pub(crate) struct TextObject {
    pub(crate) style: ObjectStyle,
    pub(crate) shape: Option<ShapeModel>,
    pub(crate) text: Option<TextBox>,
}

pub(crate) struct ShapeObject {
    pub(crate) style: ObjectStyle,
    pub(crate) shape: Option<ShapeModel>,
}

pub(crate) struct TableObject {
    pub(crate) style: ObjectStyle,
    pub(crate) table: Table,
}

/// `NormalizedTable`. Its `width`/`height` are the sums of `columns` and of the row heights
/// that normalization resolved; rows without one grow to their content, so they are not read.
pub(crate) struct Table {
    /// Grid column widths (px).
    pub(crate) columns: Vec<f32>,
    pub(crate) rows: Vec<TableRow>,
}

pub(crate) struct TableRow {
    /// Minimum height (px); the row grows to fit its cells' text.
    pub(crate) height: Option<f32>,
    /// Origin cells only, as in HTML: grid slots covered by a span have no entry.
    pub(crate) cells: Vec<TableCell>,
}

pub(crate) struct TableCell {
    pub(crate) text: TextBox,
    pub(crate) colspan: u32,
    pub(crate) rowspan: u32,
    pub(crate) fill: Option<FillModel>,
    /// Top, right, bottom, left.
    pub(crate) borders: [TableBorder; 4],
}

pub(crate) struct TableBorder {
    pub(crate) visible: bool,
    pub(crate) color: Rgba,
    pub(crate) width: f32,
    /// SVG stroke-dasharray (px) of a dashed border.
    pub(crate) dash_array: Option<String>,
}

pub(crate) struct ImageObject {
    pub(crate) style: ObjectStyle,
    pub(crate) image: ImageModel,
}

/// `NormalizedImage`. `source` is a data URI: the profile admits no other image source.
pub(crate) struct ImageModel {
    pub(crate) source: String,
    pub(crate) sizing: ImageSizing,
    pub(crate) rounding: bool,
    pub(crate) opacity: f32,
    pub(crate) link: Option<Link>,
    /// The outer shadow is `drop-shadow()`: cast by the picture's alpha, not by its box (`box-shadow`).
    pub(crate) shadow_from_alpha: bool,
}

/// `NormalizedImageSizing`: where the picture sits relative to the object box, in px.
pub(crate) enum ImageSizing {
    Stretch,
    Contain { x: f32, y: f32, width: f32, height: f32 },
    Cover { x: f32, y: f32, width: f32, height: f32 },
    Crop { offset_x: f32, offset_y: f32, width: f32, height: f32 },
}

pub(crate) struct ObjectStyle {
    pub(crate) geometry: Geometry,
    pub(crate) transform: Transform2,
    pub(crate) fill: Option<FillModel>,
    pub(crate) line: Option<LineModel>,
    pub(crate) shadow: Option<Shadow>,
    /// Names the object in errors; optional so hand-written models need not carry it.
    pub(crate) object_name: Option<String>,
    /// Carries `data-pdf-comment`: review comments, which this renderer reports as not written.
    pub(crate) has_comments: bool,
}

pub(crate) struct Geometry {
    pub(crate) x: f32,
    pub(crate) y: f32,
    pub(crate) width: Option<f32>,
    pub(crate) height: Option<f32>,
}

pub(crate) struct Transform2 {
    pub(crate) rotation: f32,
    pub(crate) flip_h: bool,
    pub(crate) flip_v: bool,
    pub(crate) opacity: f32,
}

/// `NormalizedTextLink` / `NormalizedShapeLink` / `NormalizedImageLink`: a slide jump when `slide`
/// is set (its `href` is then `#slide-N`), otherwise the URL in `href`.
pub(crate) struct Link {
    pub(crate) href: String,
    pub(crate) tooltip: Option<String>,
    /// 1-based slide number.
    pub(crate) slide: Option<u32>,
}

/// `NormalizedShadow`: an object's drop shadow, or a run's glow (no offset). Lengths in px.
pub(crate) struct Shadow {
    pub(crate) visible: bool,
    pub(crate) color: Rgba,
    pub(crate) blur: f32,
    pub(crate) offset_x: f32,
    pub(crate) offset_y: f32,
    pub(crate) kind: ShadowKind,
}

/// PptxGenJS `ShadowProps.type`: cast outside the object, or inside it (CSS `inset`).
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum ShadowKind {
    Outer,
    Inner,
}

pub(crate) struct FillModel {
    pub(crate) visible: bool,
    pub(crate) color: Rgba,
}

pub(crate) struct LineModel {
    pub(crate) visible: bool,
    pub(crate) color: Rgba,
    pub(crate) width: f32,
    pub(crate) dash_array: Option<String>,
    /// `None` without an arrowhead (`none` or no attribute).
    pub(crate) begin_arrow: Option<ArrowKind>,
    pub(crate) end_arrow: Option<ArrowKind>,
    /// Resolved head outlines (`NormalizedLine.beginHeadPath`/`endHeadPath`): closed SVG path data
    /// in px, with the line end at the origin and +x pointing out of the line.
    pub(crate) begin_head_path: Option<String>,
    pub(crate) end_head_path: Option<String>,
}

/// `NormalizedLine.beginArrow`/`endArrow` other than `none`.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum ArrowKind {
    Arrow,
    Diamond,
    Oval,
    Stealth,
    Triangle,
}

pub(crate) struct ShapeModel {
    pub(crate) name: String,
    /// The coordinate space of `geometry` (an SVG viewBox stretched over the object box).
    pub(crate) width: f32,
    pub(crate) height: f32,
    pub(crate) geometry: ShapeGeometry,
    pub(crate) link: Option<Link>,
}

/// `NormalizedShapeGeometry`.
pub(crate) enum ShapeGeometry {
    Rect {
        radius: f32,
    },
    Ellipse,
    Line {
        inverse: bool,
    },
    Path {
        /// SVG path data.
        data: String,
        /// SVG `matrix(a b c d e f)`.
        transform: Option<String>,
        faces: Option<Vec<ShapeFace>>,
        outline_data: Option<String>,
    },
}

/// One face of a multi-face preset (can, cube, bevel, ...), with the shaded fill the HTML gives it.
pub(crate) struct ShapeFace {
    pub(crate) data: String,
    pub(crate) fill: Option<Rgba>,
}

pub(crate) struct TextBox {
    pub(crate) paragraphs: Vec<Paragraph>,
    pub(crate) margin: [f32; 4],
    pub(crate) vertical_align: VerticalAlign,
    pub(crate) wrap: bool,
    pub(crate) fit: TextFit,
    pub(crate) direction: TextDirection,
    /// `.text-content` `transform: scaleX(-1)`: the text mirrors back inside a box flipped one way (HTML_PROFILE).
    pub(crate) mirrored: bool,
    /// `data-decoration-shift`: right and down, px, the underlines and strikes lie from where the glyphs put them.
    pub(crate) decoration_shift: [f32; 2],
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum VerticalAlign {
    Top,
    Middle,
    Bottom,
}

/// `NormalizedTextBox.fit`: shrink the fonts, or grow the box, to fit the text.
#[derive(Clone, PartialEq, Debug)]
pub(crate) enum TextFit {
    None,
    Shrink(Shrink),
    Resize,
}

/// Most shrink levels a box states: `MAX_TEXT_FIT_STEPS` in packages/model/src/textFit.ts (tests/wasm.test.ts compares
/// them). Each level lays the box out again: 1 000 steps of a 21 KB box took 7 s.
pub(crate) const MAX_TEXT_FIT_STEPS: u32 = 20;

/// The shrink rule a `data-text-fit="shrink"` box states (`data-text-fit-*`): lay the text out at each level in turn
/// while it overflows by more than `tolerance` px.
#[derive(Clone, PartialEq, Debug)]
pub(crate) struct Shrink {
    pub(crate) levels: Vec<ShrinkLevel>,
    pub(crate) tolerance: f32,
}

/// A shrink level: the font scale sets the font sizes, in whole pt, and the spacing scale the line heights and
/// paragraph spacing too (docs/HTML_PROFILE.md, Text).
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct ShrinkLevel {
    pub(crate) font: f32,
    pub(crate) spacing: f32,
}

impl ShrinkLevel {
    /// The unscaled text.
    pub(crate) const NONE: ShrinkLevel = ShrinkLevel { font: 1.0, spacing: 1.0 };

    /// `size` px at this level: LibreOffice rounds it to a whole pt, scales it and rounds it again
    /// (ImpEditEngine::SeekCursor); at least 1pt.
    pub(crate) fn font_size(self, size: f32) -> f32 {
        if self.font == 1.0 {
            return size;
        }
        ((size * crate::PT_PER_PX).round() * self.font).round().max(1.0) / crate::PT_PER_PX
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum TextDirection {
    Horizontal,
    Vertical,
    Vertical270,
    /// Lines down the box, the first at the right, Latin glyphs turned a quarter clockwise (PowerPoint's `eaVert`).
    /// shortcut: East Asian glyphs turn too (reported), where Chromium and PowerPoint keep them upright.
    EastAsianVertical,
    /// As `EastAsianVertical` with the first line at the left (`mongolianVert`).
    MongolianVertical,
    /// Upright characters one per line (LibreOffice's `wordArtVert`).
    Stacked,
    /// Upright characters in columns, left to right (PowerPoint's `wordArtVert`).
    StackedColumns,
    /// Upright characters in columns, right to left (PowerPoint's `wordArtVertRtl`).
    StackedColumnsRightToLeft,
}

impl TextDirection {
    /// Lines run down the box (rotated 90 or 270 degrees).
    pub(crate) fn is_vertical(self) -> bool {
        matches!(self, Self::Vertical | Self::Vertical270 | Self::EastAsianVertical | Self::MongolianVertical)
    }

    /// Upright characters stacked in columns.
    pub(crate) fn is_columns(self) -> bool {
        matches!(self, Self::StackedColumns | Self::StackedColumnsRightToLeft)
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum ParagraphAlign {
    Left,
    Center,
    Right,
    Justify,
}

pub(crate) struct Paragraph {
    pub(crate) runs: Vec<Run>,
    pub(crate) align: ParagraphAlign,
    /// `text-align-last: justify` (`NormalizedTextParagraph.alignLast`): a justified paragraph's last line is justified too.
    pub(crate) justify_last: bool,
    pub(crate) rtl: bool,
    pub(crate) line_box: LineBox,
    pub(crate) space_before: f32,
    pub(crate) space_after: f32,
    pub(crate) tab_stops: Vec<TabStop>,
    /// Spacing of the default stops after the last explicit one, in px.
    pub(crate) default_tab_stop: f32,
    pub(crate) bullet: Option<Bullet>,
    /// `NormalizedTextParagraph.marginLeft`: without a bullet, where every line starts, in px.
    pub(crate) margin_left: f32,
    /// `data-line-start-faces`, in the order of their line starts.
    pub(crate) line_start_faces: Vec<LineStartFaces>,
    /// `data-line-extents` and its companions: each line's baseline from what it holds; None when the HTML gives none.
    pub(crate) line_extents: Option<LineExtents>,
}

/// `NormalizedLineExtents`: each stretch's run, bytes of the run's text and (ascent, descent) in px; the mark's and a
/// soft break's (ascent, descent); and the baseline for each (ascent, descent) a line can reach at most.
pub(crate) struct LineExtents {
    pub(crate) stretches: Vec<(usize, Range<usize>, (f32, f32))>,
    pub(crate) mark: Option<(f32, f32)>,
    pub(crate) soft_break: Option<(f32, f32)>,
    pub(crate) baselines: Vec<((f32, f32), f32)>,
}

/// `NormalizedLineStartFaces`: a line that starts at byte `byte` of run `run`'s text draws each of `faces` in its face.
pub(crate) struct LineStartFaces {
    pub(crate) run: usize,
    pub(crate) byte: usize,
    pub(crate) faces: Vec<LineStartFace>,
}

/// Bytes of run `run`'s text drawn with `face` first in the run's fallback faces, moved `shift` (px right and down) past
/// the run's own place, reaching `extent` (ascent, descent px) on their line where given.
pub(crate) struct LineStartFace {
    pub(crate) run: usize,
    pub(crate) bytes: Range<usize>,
    pub(crate) face: String,
    pub(crate) shift: (f32, f32),
    pub(crate) extent: Option<(f32, f32)>,
}

/// `NormalizedTextParagraph.tabStops[]`: `position` in px from the text area's left edge.
#[derive(Clone, Copy)]
pub(crate) struct TabStop {
    pub(crate) position: f32,
    pub(crate) alignment: TabAlign,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum TabAlign {
    Left,
    Right,
    Center,
    Decimal,
}

/// `NormalizedTextParagraph.lineBox`: every line is `height` px tall with its baseline `baseline` px below its top,
/// except the last line, whose baseline is `mark_baseline`, and a line ending in a soft break, `break_baseline`
/// (`baseline` when the HTML gives none). In stacked columns `height` is a column's width and `mark_height` the
/// paragraph's last column's (`data-mark-line-height`, `height` when the HTML gives none).
#[derive(Clone, Copy)]
pub(crate) struct LineBox {
    pub(crate) height: f32,
    pub(crate) baseline: f32,
    pub(crate) mark_baseline: f32,
    pub(crate) break_baseline: f32,
    pub(crate) mark_height: f32,
    /// Stacked in columns: how far each character's cell starts above its glyph's advance (`data-cell-room`, 0 when
    /// the HTML gives none).
    pub(crate) cell_room: f32,
    /// Stacked in columns: how far right of its column's middle each character and its underline go (the paragraph's
    /// `position: relative; left`, 0 when the HTML gives none).
    pub(crate) column_shift: f32,
    /// Stacked in columns: how much further right the characters of every column but the paragraph's last go
    /// (`data-wrap-shift`, 0 when the HTML gives none).
    pub(crate) wrap_shift: f32,
    /// How a shrink level moves the line (`data-text-fit-line`, `Top(1.0)` when the HTML gives none).
    pub(crate) shrink: ShrinkLine,
    /// Horizontal text: the grid each line's baseline lies on from the text block's top (`data-baseline-grid`, 0 when
    /// the HTML gives none): its line's top's distance from the block's top plus its baseline, rounded to whole steps.
    pub(crate) baseline_grid: f32,
}

/// `data-text-fit-line` (docs/HTML_PROFILE.md, Text): with `r` the line's font ratio and `s` the level's spacing scale,
/// a `Fixed` line becomes `s` times as tall and a `Bottom` or `Top` one `r s` times; `Fixed` and `Bottom` keep the part
/// below each baseline, times `r`, at the line's bottom, and `Top(share)` scales each baseline by `r`, at most `share` of
/// the new line down.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum ShrinkLine {
    Fixed,
    Bottom,
    Top(f32),
}

pub(crate) struct Bullet {
    pub(crate) marker: String,
    pub(crate) indent: f32,
    pub(crate) level: u32,
    /// Stacked in columns: how far along the first column its text starts after the marker's start (`inline-size`);
    /// absent, the hanging indent.
    pub(crate) text_start: Option<f32>,
    /// Stacked in columns: what each marker character's cell adds to its glyph's advance down the column.
    pub(crate) letter_spacing: f32,
}

/// A byte range of a run's text and its letter spacing in px.
pub(crate) type WordSpacing = (Range<usize>, f32);

pub(crate) struct Run {
    pub(crate) text: String,
    pub(crate) font_face: String,
    /// The faces a character `font_face` lacks is drawn in, the first that has it, ahead of the renderer's own
    /// fallbacks (`text::font::family_stack`).
    pub(crate) fallback_faces: Vec<String>,
    /// The run's `lang`, which picks the CJK fallback face (`text::font::family_stack`).
    pub(crate) language: Option<String>,
    pub(crate) font_size: f32,
    pub(crate) color: Rgba,
    pub(crate) bold: bool,
    pub(crate) italic: bool,
    pub(crate) decoration: Decoration,
    /// Super/subscript are already resolved into `font_size` and `baseline_offset`, the negated CSS `top`. On a line
    /// of an `eaVert` or `mongolianVert` box with East Asian text `top` moves the glyphs down the page, along the line.
    pub(crate) baseline_offset: f32,
    /// CSS `left` (`position: relative`), the glyphs' move to the page's right: across a line of an `eaVert` or
    /// `mongolianVert` box (`NormalizedTextRun.verticalShift`), 0 elsewhere.
    pub(crate) left: f32,
    /// `data-decoration-left`: the `left` its underline and strike take in place of the glyphs' `left` and `top`, on a
    /// line of such a box placed by its faces' win metrics (its own win baseline; a line's underlines take the lowest of
    /// its runs', lower_upright_underlines); None elsewhere.
    pub(crate) decoration_left: Option<f32>,
    /// `data-italic-pivot="edge"`: its synthetic italic leans each upright glyph along the line about the glyph's
    /// advance's left edge (its origin), not about the run's baseline.
    pub(crate) italic_pivot_edge: bool,
    pub(crate) character_spacing: f32,
    /// Byte ranges of `text` with their own letter spacing in px, in place of `character_spacing`: the
    /// words of a run whose spans each carry one (the PowerPoint target's advance grid, word by word).
    pub(crate) word_spacing: Vec<WordSpacing>,
    /// False: laid out without the font's pair kerning (`font-kerning: none`, the PowerPoint target).
    pub(crate) kerning: bool,
    pub(crate) synthesis: Synthesis,
    pub(crate) highlight: Option<Rgba>,
    /// `data-highlight-band`: the highlight fills this band about the run's decorations' baseline, along each of its
    /// parts, under every glyph of its box; None, its line box.
    pub(crate) highlight_band: Option<EmBand>,
    pub(crate) outline: Option<Outline>,
    pub(crate) glow: Option<Shadow>,
    // The run's `shadow` is not read: PptxGenJS writes no run shadow, only the object's (`style.shadow`).
    pub(crate) link: Option<Link>,
    pub(crate) soft_break_before: bool,
    /// `NormalizedTextRun.keycap`: the run is one keycap, drawn as a ring around its base character (`text`'s
    /// first character) instead of as text.
    pub(crate) keycap: Option<Keycap>,
    /// Stacked in columns: the run's cell across a column (`NormalizedTextRun.columnCell`, the run's `line-height` and
    /// `data-line-baseline`); a column is as wide as the largest part above the baseline plus the largest part below it
    /// of the cells of the runs it holds (#746). None: the paragraph's.
    pub(crate) column_cell: Option<ColumnCellBox>,
}

/// A run's cell across a stacked column: `height` wide, its underline baseline `baseline` from the column's right side.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct ColumnCellBox {
    pub(crate) height: f32,
    pub(crate) baseline: f32,
}

/// `NormalizedKeycap`, lengths in em of the run's `font_size`: a square ring of outer side `size` and `stroke`
/// thick, `left` after the keycap's start and `descent` below the baseline, around its `base`, or without one a
/// keycap's U+20E3 alone (stacked by ink).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Keycap {
    pub(crate) advance: f32,
    pub(crate) left: f32,
    pub(crate) descent: f32,
    pub(crate) size: f32,
    pub(crate) stroke: f32,
    pub(crate) base: Option<KeycapBase>,
}

/// `NormalizedKeycap.base`: the base `character` drawn in `face` at `weight` and `size` em, centred on the ring with
/// its baseline `rise` above the run's.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct KeycapBase {
    pub(crate) character: char,
    pub(crate) face: String,
    pub(crate) weight: f32,
    pub(crate) size: f32,
    pub(crate) rise: f32,
}

/// Chromium's synthetic styles, read from its PDF output of a regular-only Liberation Sans at 9 to 72pt: bold
/// draws an outline 1/64 em wider on each side (`106 -1516 244 1548 re` for the 138-318 x 0-1484 `l` of a
/// 2048-unit em), a 1/32 em stroke at every size; italic shears by a quarter (`1 0 .25 -1 x y Tm`).
const CHROMIUM_SYNTHETIC_BOLD_STROKE_EM: f32 = 1.0 / 32.0;
const CHROMIUM_SYNTHETIC_ITALIC_SHEAR: f32 = 0.25;

/// How a run is drawn when its face has no bold or italic style (`data-synthetic-bold`,
/// `data-synthetic-italic`); the default is the browser's, for HTML that does not say.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct Synthesis {
    /// The stroke drawn around the filled glyphs, as a fraction of the font size.
    pub(crate) bold_stroke_em: f32,
    /// The shear to the right per unit of height above the baseline.
    pub(crate) italic_shear: f32,
}

impl Default for Synthesis {
    fn default() -> Self {
        Self {
            bold_stroke_em: CHROMIUM_SYNTHETIC_BOLD_STROKE_EM,
            italic_shear: CHROMIUM_SYNTHETIC_ITALIC_SHEAR,
        }
    }
}

/// A run's underline and strike, as its HTML states them (docs/HTML_PROFILE.md, "Underline and strike geometry").
#[derive(Clone, Default)]
pub(crate) struct Decoration {
    /// `underline` in `text-decoration-line`: `data-underline` around the CSS band.
    pub(crate) underline: Option<DecorationShape>,
    pub(crate) underline_color: Option<Rgba>,
    /// `data-underline-line-band`: the underline takes its line's band, the width-weighted average of its runs'.
    pub(crate) underline_line_band: bool,
    /// `data-underline-line-band="<grid>px"`: the line's averaged band thickness rounded to that grid, at least one step,
    /// then each straight piece's height up to it (`grid_piece`).
    pub(crate) underline_line_grid: Option<f32>,
    /// `data-underline-east-asian`: the shape the underline takes on a line that starts with East Asian text, its
    /// straight pieces' heights rounded down to the grid instead (`grid_piece`).
    pub(crate) underline_east_asian: Option<DecorationShape>,
    /// `data-underline-east-asian-start`: a line this run starts takes its runs' `underline_east_asian`.
    pub(crate) underline_east_asian_start: bool,
    /// `line-through` in `text-decoration-line`, or `data-double-strike`: `data-strike` around `data-strike-band`.
    pub(crate) strike: Option<DecorationShape>,
    /// `data-strike-trim`: the strike leaves out the spaces that hang past the end of a line the text wraps after.
    pub(crate) strike_trim: bool,
    /// `data-strike-grid="<grid>px"`: the strike's band top lies on that grid from the text block's top
    /// (`draw_decoration`).
    pub(crate) strike_grid: Option<f32>,
}

/// A decoration's pieces around its band.
#[derive(Clone, PartialEq, Debug)]
pub(crate) struct DecorationShape {
    /// In em of the run's font size; None for the face's own band (`post` for an underline, OS/2 for a strike).
    pub(crate) band: Option<EmBand>,
    pub(crate) pieces: Vec<DecorationPiece>,
}

impl DecorationShape {
    /// `line(0 1)` around the face's band: what an omitted `data-underline` or `data-strike` means.
    pub(crate) fn solid() -> Self {
        Self {
            band: None,
            pieces: vec![DecorationPiece::Line {
                top: 0.0,
                height: 1.0,
                dashes: Vec::new(),
            }],
        }
    }
}

/// One piece of a decoration; lengths in thicknesses T of its band, measured down from the band's top.
#[derive(Clone, PartialEq, Debug)]
pub(crate) enum DecorationPiece {
    /// A stripe `height` tall from `top`, cut into dashes by `dashes` (on, off, ... from each segment's start) when
    /// not empty.
    Line { top: f32, height: f32, dashes: Vec<f32> },
    /// Cubic half-waves `half` long, `amplitude` off the line at `centre`, the first up, stroked `stroke` px wide.
    Wave { centre: f32, amplitude: f32, half: f32, stroke: f32 },
    /// A zigzag of 45-degree slopes filling `height` from `top`, its line `line` tall.
    Zigzag { top: f32, height: f32, line: ZigzagLine },
}

/// A zigzag's line height: in px, or in thicknesses of the band it is drawn around (`zigzag(<top> <height> <w>)`).
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum ZigzagLine {
    Px(f32),
    Thicknesses(f32),
}

/// A band in em of the run's font size: its top `offset` above the baseline (below when negative), `size` tall.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct EmBand {
    pub(crate) offset: f32,
    pub(crate) size: f32,
}

pub(crate) struct Outline {
    pub(crate) color: Rgba,
    pub(crate) width: f32,
}

/// Test builders: plain objects with every optional field off, for tests that set only what they check.
#[cfg(test)]
pub(crate) mod build {
    use super::*;

    /// The shrink rule `toHtml()` writes (`PPTX_DEFAULTS.text.shrink`).
    pub(crate) fn shrink() -> TextFit {
        let mut levels = Vec::new();
        for (font, spacing) in [
            (1.0, 0.9),
            (0.925, 0.9),
            (0.85, 0.9),
            (0.85, 0.8),
            (0.775, 0.8),
            (0.7, 0.8),
            (0.625, 0.8),
            (0.55, 0.8),
            (0.475, 0.8),
            (0.4, 0.8),
            (0.325, 0.8),
            (0.25, 0.8),
        ] {
            levels.push(ShrinkLevel { font, spacing });
        }
        TextFit::Shrink(Shrink { levels, tolerance: 0.5 })
    }

    /// A color the test writes as CSS.
    pub(crate) fn css(color: &str) -> Rgba {
        crate::color::parse_color(color).expect("test colors are valid CSS")
    }

    /// One 10 x 5.625in white slide holding `objects`.
    pub(crate) fn deck(objects: Vec<SlideObject>) -> Presentation {
        Presentation {
            page_size: PageSize { width: 10.0, height: 5.625 },
            metadata: Metadata::default(),
            slides: vec![Slide {
                number: None,
                background: Rgba(255, 255, 255, 1.0),
                objects,
            }],
            fonts: Vec::new(),
            stylesheet: String::new(),
        }
    }

    /// An untransformed box with no fill, line, shadow or name.
    pub(crate) fn style(x: f32, y: f32, width: f32, height: f32) -> ObjectStyle {
        ObjectStyle {
            geometry: Geometry {
                x,
                y,
                width: Some(width),
                height: Some(height),
            },
            transform: Transform2 {
                rotation: 0.0,
                flip_h: false,
                flip_v: false,
                opacity: 1.0,
            },
            fill: None,
            line: None,
            shadow: None,
            object_name: None,
            has_comments: false,
        }
    }

    pub(crate) fn fill(color: &str) -> Option<FillModel> {
        Some(FillModel {
            visible: true,
            color: css(color),
        })
    }

    pub(crate) fn line(color: &str, width: f32) -> LineModel {
        LineModel {
            visible: true,
            color: css(color),
            width,
            dash_array: None,
            begin_arrow: None,
            end_arrow: None,
            begin_head_path: None,
            end_head_path: None,
        }
    }

    pub(crate) fn shadow(color: &str, blur: f32, offset: f32, kind: ShadowKind) -> Shadow {
        Shadow {
            visible: true,
            color: css(color),
            blur,
            offset_x: offset,
            offset_y: offset,
            kind,
        }
    }

    pub(crate) fn link(href: &str) -> Option<Link> {
        Some(Link {
            href: href.into(),
            tooltip: None,
            slide: None,
        })
    }

    pub(crate) fn shape(name: &str, width: f32, height: f32, geometry: ShapeGeometry) -> ShapeModel {
        ShapeModel {
            name: name.into(),
            width,
            height,
            geometry,
            link: None,
        }
    }

    pub(crate) fn shape_object(style: ObjectStyle, shape: ShapeModel) -> SlideObject {
        SlideObject::Shape(ShapeObject { style, shape: Some(shape) })
    }

    pub(crate) fn text_object(style: ObjectStyle, text: TextBox) -> SlideObject {
        SlideObject::Text(TextObject {
            style,
            shape: None,
            text: Some(text),
        })
    }

    /// A stretched picture at full opacity.
    pub(crate) fn image(source: &str) -> ImageModel {
        ImageModel {
            source: source.into(),
            sizing: ImageSizing::Stretch,
            rounding: false,
            opacity: 1.0,
            link: None,
            shadow_from_alpha: false,
        }
    }

    /// A plain black run.
    pub(crate) fn run(text: &str, font_face: &str, font_size: f32) -> Run {
        Run {
            text: text.into(),
            font_face: font_face.into(),
            fallback_faces: Vec::new(),
            language: None,
            font_size,
            color: Rgba(0, 0, 0, 1.0),
            bold: false,
            italic: false,
            decoration: Decoration::default(),
            baseline_offset: 0.0,
            left: 0.0,
            decoration_left: None,
            italic_pivot_edge: false,
            character_spacing: 0.0,
            word_spacing: Vec::new(),
            kerning: true,
            synthesis: Synthesis::default(),
            highlight: None,
            highlight_band: None,
            outline: None,
            glow: None,
            link: None,
            soft_break_before: false,
            keycap: None,
            column_cell: None,
        }
    }

    /// A left-aligned paragraph whose lines are `height` px with the baseline `baseline` px below their top.
    pub(crate) fn paragraph(runs: Vec<Run>, height: f32, baseline: f32) -> Paragraph {
        Paragraph {
            runs,
            align: ParagraphAlign::Left,
            justify_last: false,
            rtl: false,
            line_box: LineBox {
                height,
                baseline,
                mark_baseline: baseline,
                break_baseline: baseline,
                mark_height: height,
                cell_room: 0.0,
                column_shift: 0.0,
                wrap_shift: 0.0,
                shrink: ShrinkLine::Top(1.0),
                baseline_grid: 0.0,
            },
            space_before: 0.0,
            space_after: 0.0,
            tab_stops: Vec::new(),
            default_tab_stop: 96.0,
            bullet: None,
            margin_left: 0.0,
            line_start_faces: Vec::new(),
            line_extents: None,
        }
    }

    /// A top-aligned, wrapping, horizontal box without insets.
    pub(crate) fn text_box(paragraphs: Vec<Paragraph>) -> TextBox {
        TextBox {
            paragraphs,
            margin: [0.0; 4],
            vertical_align: VerticalAlign::Top,
            wrap: true,
            fit: TextFit::None,
            direction: TextDirection::Horizontal,
            mirrored: false,
            decoration_shift: [0.0; 2],
        }
    }
}
