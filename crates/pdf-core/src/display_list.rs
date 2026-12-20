//! The display list a component's layout produces (#871): positioned drawing operations with nothing left to lay
//! out. pdf-core draws components only from it (`Renderer::draw_component`), and `@pdflapas/wasm` hands the same
//! list to PDFKit as JSON (`to_json`; the TypeScript type and its validation are `ComponentDisplayList` in
//! `@pdflapas/model`, docs/COMPONENTS.md "Display list").

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt::Write as _;
use std::ops::Range;
use std::rc::Rc;
use std::sync::Arc;

use base64::Engine as _;
use krilla::Data;
use krilla::geom::{Point, Size, Transform};
use krilla::num::NormalizedF32;
use krilla::paint::{Fill, FillRule, LinearGradient, RadialGradient, SpreadMethod};
use krilla::surface::Surface;
use krilla::text::{Font, GlyphId, KrillaGlyph};
use kurbo::{BezPath, Rect, Shape as _};

use crate::Renderer;
use crate::color::{Rgba, fill_of, unit};
use crate::image::{BASE64, Picture};
use crate::path::{rect_path, to_path};
use crate::svg::stop;
use crate::text::draw::stroke_of;

/// The format's version: a reader refuses any other.
pub(crate) const VERSION: u32 = 1;
/// How far krilla may reach past a glyph's pen when it unwraps a text run's box, per unit of font size, as
/// `text::draw` checks a run before drawing it.
const FONT_BOX_EM: f64 = 65536.0;

/// Every component of a deck, laid out in one document, and the faces their text runs are drawn in.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct DisplayList {
    pub(crate) faces: Vec<Face>,
    pub(crate) components: Vec<Component>,
}

/// A face a text run names by its index in `DisplayList::faces`.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Face {
    /// Face `index` of the renderer's font file `file`, counted in the order the fonts were added; `family` is the
    /// family it was found under (Liberation Sans for a run asking for Arial).
    File { file: u32, index: u32, family: String },
    /// The `font`th `@font-face` font of the deck's `<style id="pdflapas-fonts">`, of the family `family`.
    Embedded { font: u32, family: String },
    /// Face `index` of the font a paginated document's loader loaded from `url`, for its `@font-face` family `family`.
    Resource { url: String, index: u32, family: String },
}

/// One component: its box in slide px, and its operations in px from the box's top-left corner, clipped to the box.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Component {
    pub(crate) x: f32,
    pub(crate) y: f32,
    pub(crate) width: f32,
    pub(crate) height: f32,
    pub(crate) ops: Vec<Op>,
}

/// One drawing operation, in paint order.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Op {
    Fill {
        path: BezPath,
        even_odd: bool,
        color: Rgba,
    },
    /// `path` stroked `width` px wide, with butt caps and mitred joins: a box's square border of one width all round,
    /// as Chromium strokes its centre line.
    Stroke {
        path: BezPath,
        width: f32,
        color: Rgba,
    },
    /// `ops` drawn as one group at `opacity` (above 0, below 1).
    Opacity {
        opacity: f32,
        ops: Vec<Op>,
    },
    /// `ops` clipped to `path` (nonzero).
    Clip {
        path: BezPath,
        ops: Vec<Op>,
    },
    Text(TextRun),
    /// The picture of `src`, a base64 data URI (PNG, JPEG, GIF, WebP or SVG), drawn over the rectangle at `x, y`,
    /// `width` by `height` px: a component's `<img>`, or its inline `<svg>` as an SVG image.
    Image {
        x: f32,
        y: f32,
        width: f32,
        height: f32,
        src: Rc<str>,
    },
    /// `path` (nonzero) filled with `gradient`, padded past its ends: its `stops` (offset from 0 to 1, ascending, and
    /// colour) along it. A box's `linear-gradient()` or `radial-gradient()` background.
    Gradient {
        path: BezPath,
        gradient: Gradient,
        stops: Vec<(f32, Rgba)>,
    },
    /// `ops` drawn under `matrix` (`[a, b, c, d, e, f]`: x' = a x + c y + e, y' = b x + d y + f): a box's `transform`.
    Transform {
        matrix: [f32; 6],
        ops: Vec<Op>,
    },
    /// A blurred `box-shadow`: `color` over the whole-px rectangle at `x, y`, `width` by `height` px, at each px the
    /// colour's alpha times the px's `alpha` (row by row, 255 for full).
    Shadow {
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        color: Rgba,
        alpha: Arc<[u8]>,
    },
}

/// Where a gradient's stops lie.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Gradient {
    /// Along the line from `x1, y1` (offset 0) to `x2, y2` (offset 1).
    Linear { x1: f32, y1: f32, x2: f32, y2: f32 },
    /// From the centre `cx, cy` (offset 0) out to the ellipse of radii `rx, ry` (offset 1), both above 0.
    Radial { cx: f32, cy: f32, rx: f32, ry: f32 },
}

/// A shaped run of one face and size: its glyphs from the pen at `x` on the baseline at `y`.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct TextRun {
    pub(crate) face: usize,
    /// px.
    pub(crate) size: f32,
    pub(crate) x: f32,
    pub(crate) y: f32,
    pub(crate) color: Rgba,
    /// The run's source text, which the glyphs' ranges index: what a PDF reader extracts.
    pub(crate) text: String,
    pub(crate) glyphs: Vec<Glyph>,
    /// Synthetic bold: the width of the stroke drawn around the glyphs in px, 0 for none.
    pub(crate) embolden: f32,
    /// Synthetic italic: the shear to the right per px above the baseline, 0 for none.
    pub(crate) skew: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Glyph {
    pub(crate) id: u32,
    /// px from this glyph's pen to the next one's.
    pub(crate) advance: f32,
    /// px from the pen, right and down.
    pub(crate) dx: f32,
    pub(crate) dy: f32,
    /// The bytes of `TextRun::text` this glyph shows (in JSON: UTF-16 code units).
    pub(crate) text: Range<usize>,
}

impl DisplayList {
    /// The list as JSON (docs/COMPONENTS.md "Display list"). Numbers are written in Rust's shortest form that reads
    /// back to the same value, so the list reads back exactly.
    pub(crate) fn to_json(&self) -> String {
        let mut out = String::new();
        faces_json(&mut out, &self.faces);
        out += r#","components":["#;
        for (i, c) in self.components.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            let _ = write!(out, r#"{{"x":{},"y":{},"width":{},"height":{},"ops":"#, c.x, c.y, c.width, c.height);
            ops_json(&mut out, &c.ops);
            out.push('}');
        }
        out += "]}";
        out
    }
}

/// The start of a display list: its version and faces, up to the closing `]` of `faces`.
pub(crate) fn faces_json(out: &mut String, faces: &[Face]) {
    let _ = write!(out, r#"{{"version":{VERSION},"faces":["#);
    for (i, face) in faces.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        match face {
            Face::File { file, index, family } => {
                let _ = write!(out, r#"{{"kind":"file","file":{file},"index":{index},"family":"#);
                json_string(out, family);
            }
            Face::Embedded { font, family } => {
                let _ = write!(out, r#"{{"kind":"embedded","font":{font},"family":"#);
                json_string(out, family);
            }
            Face::Resource { url, index, family } => {
                out.push_str(r#"{"kind":"resource","url":"#);
                json_string(out, url);
                let _ = write!(out, r#","index":{index},"family":"#);
                json_string(out, family);
            }
        }
        out.push('}');
    }
    out.push(']');
}

pub(crate) fn ops_json(out: &mut String, ops: &[Op]) {
    out.push('[');
    for (i, op) in ops.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        match op {
            Op::Fill { path, even_odd, color } => {
                out.push_str(r#"{"kind":"fill","path":"#);
                json_string(out, &path.to_svg());
                let _ = write!(out, r#","evenOdd":{even_odd},"color":"#);
                color_json(out, *color);
            }
            Op::Stroke { path, width, color } => {
                out.push_str(r#"{"kind":"stroke","path":"#);
                json_string(out, &path.to_svg());
                let _ = write!(out, r#","width":{width},"color":"#);
                color_json(out, *color);
            }
            Op::Opacity { opacity, ops } => {
                let _ = write!(out, r#"{{"kind":"opacity","opacity":{opacity},"ops":"#);
                ops_json(out, ops);
            }
            Op::Clip { path, ops } => {
                out.push_str(r#"{"kind":"clip","path":"#);
                json_string(out, &path.to_svg());
                out.push_str(r#","ops":"#);
                ops_json(out, ops);
            }
            Op::Text(run) => {
                let _ = write!(
                    out,
                    r#"{{"kind":"text","face":{},"size":{},"x":{},"y":{},"color":"#,
                    run.face, run.size, run.x, run.y
                );
                color_json(out, run.color);
                out.push_str(r#","text":"#);
                json_string(out, &run.text);
                let _ = write!(out, r#","embolden":{},"skew":{},"glyphs":["#, run.embolden, run.skew);
                for (j, g) in run.glyphs.iter().enumerate() {
                    if j > 0 {
                        out.push(',');
                    }
                    // A glyph's text range in UTF-16 code units, which JavaScript strings index.
                    let utf16 = |byte: usize| run.text.get(..byte).map_or(0, |s| s.encode_utf16().count());
                    let _ = write!(out, "[{},{},{},{},{},{}]", g.id, g.advance, g.dx, g.dy, utf16(g.text.start), utf16(g.text.end));
                }
                out.push(']');
            }
            Op::Image { x, y, width, height, src } => {
                let _ = write!(out, r#"{{"kind":"image","x":{x},"y":{y},"width":{width},"height":{height},"src":"#);
                json_string(out, src);
            }
            Op::Gradient { path, gradient, stops } => {
                let _ = match gradient {
                    Gradient::Linear { x1, y1, x2, y2 } => write!(out, r#"{{"kind":"linearGradient","x1":{x1},"y1":{y1},"x2":{x2},"y2":{y2},"path":"#),
                    Gradient::Radial { cx, cy, rx, ry } => write!(out, r#"{{"kind":"radialGradient","cx":{cx},"cy":{cy},"rx":{rx},"ry":{ry},"path":"#),
                };
                json_string(out, &path.to_svg());
                out.push_str(r#","stops":["#);
                for (i, (offset, color)) in stops.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    let Rgba(r, g, b, a) = color;
                    let _ = write!(out, "[{offset},{r},{g},{b},{a}]");
                }
                out.push(']');
            }
            Op::Transform { matrix, ops } => {
                let [a, b, c, d, e, f] = matrix;
                let _ = write!(out, r#"{{"kind":"transform","matrix":[{a},{b},{c},{d},{e},{f}],"ops":"#);
                ops_json(out, ops);
            }
            Op::Shadow {
                x,
                y,
                width,
                height,
                color,
                alpha,
            } => {
                let _ = write!(out, r#"{{"kind":"shadow","x":{x},"y":{y},"width":{width},"height":{height},"color":"#);
                color_json(out, *color);
                let _ = write!(out, r#","alpha":"{}""#, BASE64.encode(alpha));
            }
        }
        out.push('}');
    }
    out.push(']');
}

/// `json` back if it holds no non-finite number. Rust writes those as `inf` and `NaN`, which JSON has no token for,
/// so the PDFKit backend's JSON.parse would fail with an error that names nothing; the caller's error says what broke.
pub(crate) fn finite_json(json: String) -> Result<String, String> {
    let mut in_string = false;
    let mut escaped = false;
    for byte in json.bytes() {
        if in_string {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                in_string = false;
            }
        } else if byte == b'"' {
            in_string = true;
        } else if byte == b'i' || byte == b'N' {
            // Outside strings JSON has only true, false and null: an `i` or `N` starts `inf` or `NaN`.
            return Err("internal: the display list holds a number that is not finite".to_string());
        }
    }
    Ok(json)
}

fn color_json(out: &mut String, Rgba(r, g, b, a): Rgba) {
    let _ = write!(out, "[{r},{g},{b},{a}]");
}

/// `s` as a JSON string literal.
pub(crate) fn json_string(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if u32::from(c) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", u32::from(c));
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

/// The fonts a component's runs are drawn in: `list[i]` is the face `DisplayList::faces[i]` names, and `bold` the
/// font of the emboldened glyphs (`text::embolden`) of each face's synthetic bold runs, keyed by the face and the
/// stroke's millionths of an em, with each glyph's id in it.
struct ListFonts<'a> {
    list: &'a [parley::FontData],
    bold: HashMap<(usize, u32), (Font, HashMap<u32, u16>)>,
}

/// The key of a synthetic bold run's font in `ListFonts::bold`.
fn bold_key(run: &TextRun) -> (usize, u32) {
    (run.face, (run.embolden / run.size * 1e6).round() as u32)
}

/// The glyphs of the synthetic bold runs of `ops`, nested ones included, by `bold_key`.
fn bold_glyphs(ops: &[Op], out: &mut BTreeMap<(usize, u32), BTreeSet<u32>>) {
    for op in ops {
        match op {
            Op::Text(run) if run.embolden > 0.0 && run.size > 0.0 => {
                out.entry(bold_key(run)).or_default().extend(run.glyphs.iter().map(|g| g.id));
            }
            Op::Clip { ops, .. } | Op::Opacity { ops, .. } | Op::Transform { ops, .. } => bold_glyphs(ops, out),
            _ => {}
        }
    }
}

impl Renderer {
    /// Draws a component's operations over its box `x, y, w, h` (px), clipped to it, with `fonts[i]` the face
    /// `DisplayList::faces[i]` names.
    pub(crate) fn draw_component(&mut self, surface: &mut Surface, ops: &[Op], fonts: &[parley::FontData], (x, y, w, h): (f32, f32, f32, f32)) {
        let frame = rect_path(x, y, w, h, 0.0);
        let Some(clip) = to_path(&frame) else { return };
        if !self.push_clip(surface, &clip, frame.bounding_box(), FillRule::NonZero) {
            return;
        }
        // Synthetic bold glyphs are drawn from a font of their emboldened outlines, as Chromium embeds them: one per
        // face and stroke, holding the glyphs the component draws in it.
        let mut wanted = BTreeMap::new();
        bold_glyphs(ops, &mut wanted);
        let mut bold = HashMap::new();
        for ((face, millionths), glyphs) in wanted {
            let glyphs: Vec<u32> = glyphs.into_iter().collect();
            let made = fonts
                .get(face)
                .and_then(|data| crate::text::embolden::emboldened_font(data, millionths as f32 / 1e6, &glyphs))
                .and_then(|bytes| Font::new(Data::from(bytes), 0));
            // Without one (colour glyphs, an outline TrueType cannot hold), the runs stroke the regular glyphs.
            if let Some(font) = made {
                let ids = glyphs.iter().zip(1u16..).map(|(&id, new)| (id, new)).collect();
                bold.insert((face, millionths), (font, ids));
            }
        }
        let fonts = ListFonts { list: fonts, bold };
        surface.push_transform(&Transform::from_translate(x, y));
        self.draw_ops(surface, ops, &fonts);
        surface.pop();
        surface.pop();
    }

    fn draw_ops(&mut self, surface: &mut Surface, ops: &[Op], fonts: &ListFonts) {
        for op in ops {
            match op {
                Op::Fill { path, even_odd, color } => {
                    let rule = if *even_odd { FillRule::EvenOdd } else { FillRule::NonZero };
                    self.fill_with_rule(surface, path, *color, rule);
                }
                Op::Stroke { path, width, color } => {
                    if let Some(stroke) = stroke_of(*color, *width)
                        && let Some(pdf) = to_path(path)
                        && self.placed(surface, path, Some(&stroke))
                    {
                        self.effects.capture_stroke(surface.ctm(), path, &stroke);
                        surface.set_fill(None);
                        surface.set_stroke(Some(stroke));
                        surface.draw_path(&pdf);
                        surface.set_stroke(None);
                    }
                }
                // krilla unwraps the box of an opacity layer when it pops it (a unit box when the layer is empty), and
                // a clip path's when it pushes it (GHSA-fmx3-qwqc-h37c): a group it could not place is not drawn.
                Op::Opacity { opacity, ops } => {
                    if self.placed_box(surface, Rect::new(0.0, 0.0, 1.0, 1.0), "SVG group") {
                        surface.push_opacity(unit(*opacity));
                        self.draw_ops(surface, ops, fonts);
                        surface.pop();
                    }
                }
                Op::Clip { path, ops } => {
                    if let Some(clip) = to_path(path)
                        && self.placed_box(surface, path.bounding_box(), "clip path")
                    {
                        surface.push_clip_path(&clip, &FillRule::NonZero);
                        self.draw_ops(surface, ops, fonts);
                        surface.pop();
                    }
                }
                Op::Text(run) => self.draw_run(surface, run, fonts),
                // Decoded when the component was laid out, in this render.
                Op::Image { x, y, width, height, src } => match self.images.get(&**src).cloned() {
                    Some(Picture::Raster(image)) => {
                        let Some(size) = Size::from_wh(*width, *height) else { continue };
                        surface.push_transform(&Transform::from_translate(*x, *y));
                        // krilla unwraps the image's box under the current transform.
                        if self.placed_box(surface, Rect::new(0.0, 0.0, f64::from(*width), f64::from(*height)), "image") {
                            surface.draw_image(image, size);
                        }
                        surface.pop();
                    }
                    Some(Picture::Svg(svg)) => self.draw_svg(surface, &svg, *x, *y, *width, *height),
                    Some(Picture::TooDeepSvg) | None => self.warn("a component image was not decoded when it was laid out; it is not drawn"),
                },
                Op::Gradient { path, gradient, stops } => {
                    let Some(pdf) = to_path(path) else { continue };
                    if !self.placed(surface, path, None) {
                        continue;
                    }
                    self.effects.capture(surface.ctm(), path, 1.0, None);
                    let stops = stops.iter().map(|&(offset, color)| stop(offset, color)).collect();
                    let paint = match *gradient {
                        Gradient::Linear { x1, y1, x2, y2 } => LinearGradient {
                            x1,
                            y1,
                            x2,
                            y2,
                            transform: Transform::identity(),
                            spread_method: SpreadMethod::Pad,
                            stops,
                            anti_alias: false,
                        }
                        .into(),
                        // A circle of radius `rx` about the origin, stretched to the ellipse and moved to the centre.
                        Gradient::Radial { cx, cy, rx, ry } => RadialGradient {
                            fx: 0.0,
                            fy: 0.0,
                            fr: 0.0,
                            cx: 0.0,
                            cy: 0.0,
                            cr: rx,
                            transform: Transform::from_row(1.0, 0.0, 0.0, ry / rx, cx, cy),
                            spread_method: SpreadMethod::Pad,
                            stops,
                            anti_alias: false,
                        }
                        .into(),
                    };
                    surface.set_stroke(None);
                    surface.set_fill(Some(Fill {
                        paint,
                        opacity: NormalizedF32::ONE,
                        rule: FillRule::NonZero,
                    }));
                    surface.draw_path(&pdf);
                }
                Op::Transform { matrix, ops } => {
                    let [a, b, c, d, e, f] = *matrix;
                    surface.push_transform(&Transform::from_row(a, b, c, d, e, f));
                    self.draw_ops(surface, ops, fonts);
                    surface.pop();
                }
                Op::Shadow {
                    x,
                    y,
                    width,
                    height,
                    color,
                    alpha,
                } => {
                    let (Some(size), Some(image)) = (
                        Size::from_wh(*width as f32, *height as f32),
                        crate::effect::matte(*color, alpha, *width, *height),
                    ) else {
                        continue;
                    };
                    surface.push_transform(&Transform::from_translate(*x as f32, *y as f32));
                    if self.placed_box(surface, Rect::new(0.0, 0.0, f64::from(*width), f64::from(*height)), "shadow") {
                        surface.draw_image(image, size);
                    }
                    surface.pop();
                }
            }
        }
    }

    /// One text run as one text object, as `text::draw` writes a run: its glyphs and ranges as given, the fill in its
    /// colour, a stroke for synthetic bold, a shear about its baseline for synthetic italic.
    fn draw_run(&mut self, surface: &mut Surface, run: &TextRun, fonts: &ListFonts) {
        if run.glyphs.is_empty() || run.size <= 0.0 {
            return;
        }
        let Some(data) = fonts.list.get(run.face) else {
            self.warn("a component text run names no face");
            return;
        };
        // krilla unwraps the run's box: its pen positions grown by the font's box at this size.
        let at = (f64::from(run.x), f64::from(run.y));
        let mut bbox = Rect::from_points(at, at);
        let mut pen = run.x;
        for g in &run.glyphs {
            let gy = f64::from(run.y + g.dy);
            bbox = bbox.union_pt((f64::from(pen + g.dx), gy)).union_pt((f64::from(pen + g.dx + g.advance), gy));
            pen += g.advance;
        }
        let reach = f64::from(run.size) * FONT_BOX_EM;
        if !self.placed_box(surface, bbox.inflate(reach, reach), "text") {
            return;
        }
        let bold = if run.embolden > 0.0 { fonts.bold.get(&bold_key(run)) } else { None };
        let Some(font) = bold.map(|(font, _)| font.clone()).or_else(|| self.pdf_font(data, &[])) else {
            self.warn("font could not be embedded");
            return;
        };
        let size = run.size;
        let glyphs: Vec<KrillaGlyph> = run
            .glyphs
            .iter()
            .map(|g| {
                let id = bold.and_then(|(_, ids)| ids.get(&g.id)).map_or(g.id, |&id| u32::from(id));
                KrillaGlyph::new(GlyphId::new(id), g.advance / size, g.dx / size, -g.dy / size, 0.0, g.text.clone(), None)
            })
            .collect();
        if run.skew != 0.0 {
            surface.push_transform(&Transform::from_row(1.0, 0.0, -run.skew, 1.0, run.skew * run.y, 0.0));
        }
        let stroked = run.embolden > 0.0 && bold.is_none();
        surface.set_stroke(stroked.then(|| crate::text::draw::stroke_of(run.color, run.embolden)).flatten());
        surface.set_fill(Some(fill_of(run.color)));
        surface.draw_glyphs(Point::from_xy(run.x, run.y), &glyphs, font, &run.text, size, false);
        if self.effects.capturing() {
            let mut pen = run.x;
            let mut at = Vec::with_capacity(run.glyphs.len());
            for g in &run.glyphs {
                at.push((pen + g.dx, run.y + g.dy, g.id));
                pen += g.advance;
            }
            let outline = crate::text::outline::glyph_outlines(data, size, at.into_iter());
            self.effects.capture(surface.ctm(), &outline, run.color.3, None);
        }
        surface.set_stroke(None);
        if run.skew != 0.0 {
            surface.pop();
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn finite_json_refuses_inf_and_nan_outside_strings() {
        let ok = r#"{"family":"inf NaN \" i","matrix":[1,0,-0.5,1e-7,0,0],"title":null,"evenOdd":true}"#;
        assert_eq!(super::finite_json(ok.to_string()).as_deref(), Ok(ok));
        for bad in [format!("[{}]", f32::INFINITY), format!("[{}]", f32::NEG_INFINITY), format!("[{}]", f32::NAN)] {
            assert!(super::finite_json(bad).is_err());
        }
    }

    use super::{Component, DisplayList, Face, Glyph, Gradient, Op, TextRun, VERSION};
    use crate::Renderer;
    use crate::color::Rgba;
    use crate::image::BASE64;
    use crate::profile::tests::{PROGRESS, document};
    use crate::tests::liberation_sans;
    use base64::Engine as _;
    use kurbo::BezPath;
    use serde_json::Value;

    /// A display list read back from `to_json`'s output, as a reader of the format reads it (glyph ranges in UTF-16).
    fn read(json: &str) -> DisplayList {
        let root: Value = serde_json::from_str(json).unwrap();
        assert_eq!(root["version"], VERSION);
        let f32_of = |v: &Value| v.as_f64().unwrap() as f32;
        let color = |v: &Value| {
            Rgba(
                v[0].as_u64().unwrap() as u8,
                v[1].as_u64().unwrap() as u8,
                v[2].as_u64().unwrap() as u8,
                f32_of(&v[3]),
            )
        };
        let path = |v: &Value| BezPath::from_svg(v.as_str().unwrap()).unwrap();
        fn ops(v: &Value, color: &dyn Fn(&Value) -> Rgba, path: &dyn Fn(&Value) -> BezPath) -> Vec<Op> {
            let f32_of = |v: &Value| v.as_f64().unwrap() as f32;
            let mut out = Vec::new();
            for op in v.as_array().unwrap() {
                out.push(match op["kind"].as_str().unwrap() {
                    "fill" => Op::Fill {
                        path: path(&op["path"]),
                        even_odd: op["evenOdd"].as_bool().unwrap(),
                        color: color(&op["color"]),
                    },
                    "stroke" => Op::Stroke {
                        path: path(&op["path"]),
                        width: f32_of(&op["width"]),
                        color: color(&op["color"]),
                    },
                    "opacity" => Op::Opacity {
                        opacity: f32_of(&op["opacity"]),
                        ops: ops(&op["ops"], color, path),
                    },
                    "clip" => Op::Clip {
                        path: path(&op["path"]),
                        ops: ops(&op["ops"], color, path),
                    },
                    "text" => {
                        let text = op["text"].as_str().unwrap().to_owned();
                        // UTF-16 offset -> byte offset.
                        let byte = |units: u64| {
                            let mut count = 0;
                            for (at, c) in text.char_indices() {
                                if count >= units {
                                    return at;
                                }
                                count += c.len_utf16() as u64;
                            }
                            text.len()
                        };
                        let mut glyphs = Vec::new();
                        for g in op["glyphs"].as_array().unwrap() {
                            glyphs.push(Glyph {
                                id: g[0].as_u64().unwrap() as u32,
                                advance: f32_of(&g[1]),
                                dx: f32_of(&g[2]),
                                dy: f32_of(&g[3]),
                                text: byte(g[4].as_u64().unwrap())..byte(g[5].as_u64().unwrap()),
                            });
                        }
                        Op::Text(TextRun {
                            face: op["face"].as_u64().unwrap() as usize,
                            size: f32_of(&op["size"]),
                            x: f32_of(&op["x"]),
                            y: f32_of(&op["y"]),
                            color: color(&op["color"]),
                            text,
                            glyphs,
                            embolden: f32_of(&op["embolden"]),
                            skew: f32_of(&op["skew"]),
                        })
                    }
                    "image" => Op::Image {
                        x: f32_of(&op["x"]),
                        y: f32_of(&op["y"]),
                        width: f32_of(&op["width"]),
                        height: f32_of(&op["height"]),
                        src: op["src"].as_str().unwrap().into(),
                    },
                    kind @ ("linearGradient" | "radialGradient") => Op::Gradient {
                        path: path(&op["path"]),
                        gradient: if kind == "linearGradient" {
                            Gradient::Linear {
                                x1: f32_of(&op["x1"]),
                                y1: f32_of(&op["y1"]),
                                x2: f32_of(&op["x2"]),
                                y2: f32_of(&op["y2"]),
                            }
                        } else {
                            Gradient::Radial {
                                cx: f32_of(&op["cx"]),
                                cy: f32_of(&op["cy"]),
                                rx: f32_of(&op["rx"]),
                                ry: f32_of(&op["ry"]),
                            }
                        },
                        stops: op["stops"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|s| (f32_of(&s[0]), color(&Value::from(s.as_array().unwrap()[1..].to_vec()))))
                            .collect(),
                    },
                    "transform" => Op::Transform {
                        matrix: std::array::from_fn(|i| f32_of(&op["matrix"][i])),
                        ops: ops(&op["ops"], color, path),
                    },
                    "shadow" => Op::Shadow {
                        x: op["x"].as_i64().unwrap() as i32,
                        y: op["y"].as_i64().unwrap() as i32,
                        width: op["width"].as_u64().unwrap() as u32,
                        height: op["height"].as_u64().unwrap() as u32,
                        color: color(&op["color"]),
                        alpha: BASE64.decode(op["alpha"].as_str().unwrap()).unwrap().into(),
                    },
                    kind => panic!("unknown op {kind}"),
                });
            }
            out
        }
        let mut faces = Vec::new();
        for face in root["faces"].as_array().unwrap() {
            let family = face["family"].as_str().unwrap().to_owned();
            faces.push(match face["kind"].as_str().unwrap() {
                "file" => Face::File {
                    file: face["file"].as_u64().unwrap() as u32,
                    index: face["index"].as_u64().unwrap() as u32,
                    family,
                },
                "resource" => Face::Resource {
                    url: face["url"].as_str().unwrap().to_owned(),
                    index: face["index"].as_u64().unwrap() as u32,
                    family,
                },
                _ => Face::Embedded {
                    font: face["font"].as_u64().unwrap() as u32,
                    family,
                },
            });
        }
        let mut components = Vec::new();
        for c in root["components"].as_array().unwrap() {
            components.push(Component {
                x: f32_of(&c["x"]),
                y: f32_of(&c["y"]),
                width: f32_of(&c["width"]),
                height: f32_of(&c["height"]),
                ops: ops(&c["ops"], &color, &path),
            });
        }
        DisplayList { faces, components }
    }

    #[test]
    fn reads_back_what_it_writes() {
        let mut curve = BezPath::new();
        curve.move_to((0.1, 1.0 / 3.0));
        curve.line_to((384.0, -2.5e-3));
        curve.curve_to((1.0, 2.0), (3.0, 4.0), (5.123_456_789, 6.0));
        curve.close_path();
        let text = "Ünï \"q\"\\ \u{1}😀x";
        let square = kurbo::Shape::to_path(&kurbo::Rect::new(0.0, 0.0, 10.0, 10.0), 0.1);
        let list = DisplayList {
            faces: vec![
                Face::File {
                    file: 2,
                    index: 1,
                    family: "Liberation \"Sans\"".into(),
                },
                Face::Resource {
                    url: "https://example.com/a\"b.ttf".into(),
                    index: 0,
                    family: "R".into(),
                },
                Face::Embedded {
                    font: 3, family: "Ünï".into()
                },
            ],
            components: vec![Component {
                x: 0.1,
                y: 96.0,
                width: 384.5,
                height: 1.0 / 3.0,
                ops: vec![
                    Op::Fill {
                        path: curve.clone(),
                        even_odd: true,
                        color: Rgba(1, 2, 3, 0.25),
                    },
                    Op::Stroke {
                        path: square.clone(),
                        width: 1.5,
                        color: Rgba(4, 5, 6, 0.5),
                    },
                    Op::Opacity {
                        opacity: 0.5,
                        ops: vec![Op::Clip {
                            path: curve,
                            ops: vec![Op::Text(TextRun {
                                face: 1,
                                size: 13.333_333,
                                x: 6.1,
                                y: 20.7,
                                color: Rgba(0x17, 0x36, 0x5D, 1.0),
                                text: text.into(),
                                // Ü is 2 bytes, 😀 4 bytes and 2 UTF-16 units.
                                glyphs: vec![
                                    Glyph {
                                        id: 7,
                                        advance: 8.25,
                                        dx: 0.0,
                                        dy: -0.5,
                                        text: 0..2,
                                    },
                                    Glyph {
                                        id: 900,
                                        advance: 12.0,
                                        dx: 0.1,
                                        dy: 0.0,
                                        text: 12..16,
                                    },
                                    Glyph {
                                        id: 3,
                                        advance: 5.0,
                                        dx: 0.0,
                                        dy: 0.0,
                                        text: 16..17,
                                    },
                                ],
                                embolden: 0.625,
                                skew: 0.25,
                            })],
                        }],
                    },
                    Op::Image {
                        x: -2.5,
                        y: 1.0 / 3.0,
                        width: 100.0,
                        height: 70.25,
                        src: "data:image/png;base64,iVBORw0KGgo=".into(),
                    },
                    Op::Transform {
                        matrix: [-1.0, 0.5, -0.0, 2.0, 1.0 / 3.0, -7.25],
                        ops: vec![
                            Op::Gradient {
                                path: square.clone(),
                                gradient: Gradient::Linear {
                                    x1: 0.1,
                                    y1: -1.0,
                                    x2: 100.0,
                                    y2: 1.0 / 3.0,
                                },
                                stops: vec![(0.0, Rgba(255, 0, 0, 0.0)), (0.25, Rgba(255, 0, 0, 1.0)), (1.0, Rgba(0, 0, 255, 0.5))],
                            },
                            Op::Gradient {
                                path: square,
                                gradient: Gradient::Radial {
                                    cx: 50.0,
                                    cy: 25.0,
                                    rx: 70.5,
                                    ry: 1.0 / 3.0,
                                },
                                stops: vec![(0.0, Rgba(1, 2, 3, 1.0)), (1.0, Rgba(4, 5, 6, 1.0))],
                            },
                        ],
                    },
                    Op::Shadow {
                        x: -5,
                        y: 3,
                        width: 3,
                        height: 2,
                        color: Rgba(0, 0, 0, 0.25),
                        alpha: vec![0, 1, 127, 128, 254, 255].into(),
                    },
                ],
            }],
        };
        assert_eq!(text.get(12..16), Some("😀"));
        let json = list.to_json();
        assert_eq!(read(&json), list, "{json}");
    }

    #[test]
    fn exports_the_list_it_draws_with_faces_by_font_file() {
        let Some(font) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: the exported display list not checked");
        };
        let markup = PROGRESS.replace(
            r#"<div style="width:100%;height:100%;background:#E0E0E0"><div style="width:75%;height:200%;background:#4472C4"></div></div>"#,
            r#"<p style="margin:0;font-family:Arial;font-size:20px;color:#17365D">Lorem ipsum</p>"#,
        );
        let mut r = Renderer::new();
        r.add_font(font);
        let list = read(&r.component_display_list(&document(&markup)).unwrap());
        assert_eq!(
            list.faces,
            vec![Face::File {
                file: 0,
                index: 0,
                family: "Liberation Sans".into()
            }]
        );
        let [component] = &list.components[..] else { panic!("one component") };
        assert_eq!((component.width, component.height), (384.0, 48.0));
        let [Op::Text(run)] = &component.ops[..] else { panic!("{:?}", component.ops) };
        assert_eq!((run.text.as_str(), run.size, run.color), ("Lorem ipsum", 20.0, Rgba(0x17, 0x36, 0x5D, 1.0)));
        // One glyph per character, each showing its own, its pens from the run's start.
        assert_eq!(run.glyphs.len(), 11);
        assert!(
            run.glyphs
                .iter()
                .enumerate()
                .all(|(i, g)| g.text == (i..i + 1) && g.dx == 0.0 && g.advance > 0.0)
        );
        // The same document renders.
        assert!(r.render_html(&document(&markup)).unwrap().starts_with(b"%PDF"));
    }
}
