//! Glyph outlines as paths, for the silhouettes shadows and glow are blurred from (krilla embeds
//! the font itself and never hands its outlines out).

use kurbo::BezPath;
use skrifa::instance::{LocationRef, Size};
use skrifa::outline::{DrawSettings, OutlineGlyphCollection, OutlinePen};
use skrifa::{FontRef, GlyphId, MetadataProvider};

/// Writes font-unit outlines (y up, origin on the pen) into a y-down path at the pen position.
pub(crate) struct Pen<'a> {
    pub(crate) path: &'a mut BezPath,
    pub(crate) x: f64,
    pub(crate) y: f64,
}

impl Pen<'_> {
    fn at(&self, x: f32, y: f32) -> (f64, f64) {
        (self.x + f64::from(x), self.y - f64::from(y))
    }
}

impl OutlinePen for Pen<'_> {
    fn move_to(&mut self, x: f32, y: f32) {
        let p = self.at(x, y);
        self.path.move_to(p);
    }

    fn line_to(&mut self, x: f32, y: f32) {
        let p = self.at(x, y);
        self.path.line_to(p);
    }

    fn quad_to(&mut self, cx0: f32, cy0: f32, x: f32, y: f32) {
        let (c, p) = (self.at(cx0, cy0), self.at(x, y));
        self.path.quad_to(c, p);
    }

    fn curve_to(&mut self, cx0: f32, cy0: f32, cx1: f32, cy1: f32, x: f32, y: f32) {
        let (c0, c1, p) = (self.at(cx0, cy0), self.at(cx1, cy1), self.at(x, y));
        self.path.curve_to(c0, c1, p);
    }

    fn close(&mut self) {
        self.path.close_path();
    }
}

/// The outlines of `glyphs` (pen x, baseline y, glyph id; px) of `font` at `size` px. Glyphs
/// without an outline (bitmap emoji) and fonts skrifa cannot read add nothing.
// shortcut: variable fonts are outlined at their default instance; pass the run's coordinates when a deck uses one.
pub(crate) fn glyph_outlines(font: &parley::FontData, size: f32, glyphs: impl Iterator<Item = (f32, f32, u32)>) -> BezPath {
    let mut path = BezPath::new();
    let Ok(font) = FontRef::from_index(font.data.as_ref(), font.index) else {
        return path;
    };
    let outlines = font.outline_glyphs();
    for (x, y, id) in glyphs {
        let settings = DrawSettings::unhinted(Size::new(size), LocationRef::default());
        if let Some(glyph) = outlines.get(GlyphId::new(id)) {
            let mut pen = Pen {
                path: &mut path,
                x: f64::from(x),
                y: f64::from(y),
            };
            // A glyph whose outline data is malformed casts no silhouette; krilla still draws what it can.
            let _ = glyph.draw(settings, &mut pen);
        }
    }
    path
}

/// Where each of `glyphs` (pen x, baseline y, glyph id; px) of `font` at `size` px inks the horizontal band from `y0`
/// down to `y1`: the leftmost and rightmost x of its outline inside the band, as Skia's text intercepts give Chromium
/// the gaps of an underline that skips ink. Glyphs that miss the band, or have no outline, give none.
pub(crate) fn glyph_intercepts(font: &parley::FontData, size: f32, glyphs: impl Iterator<Item = (f32, f32, u32)>, (y0, y1): (f64, f64)) -> Vec<(f64, f64)> {
    let mut out = Vec::new();
    let Ok(font) = FontRef::from_index(font.data.as_ref(), font.index) else {
        return out;
    };
    let outlines = font.outline_glyphs();
    let mut path = BezPath::new();
    for (x, y, id) in glyphs {
        let Some(glyph) = outlines.get(GlyphId::new(id)) else { continue };
        path.truncate(0);
        let mut pen = Pen {
            path: &mut path,
            x: f64::from(x),
            y: f64::from(y),
        };
        if glyph.draw(DrawSettings::unhinted(Size::new(size), LocationRef::default()), &mut pen).is_err() {
            continue;
        }
        let bounds = kurbo::Shape::bounding_box(&path);
        if bounds.y1 < y0 || bounds.y0 > y1 {
            continue;
        }
        // Each flattened edge's part inside the band widens the glyph's interval.
        let mut range: Option<(f64, f64)> = None;
        let (mut start, mut last) = (kurbo::Point::ZERO, kurbo::Point::ZERO);
        kurbo::flatten(&path, INTERCEPT_TOLERANCE, |element| {
            let (a, b) = match element {
                kurbo::PathEl::MoveTo(p) => {
                    (start, last) = (p, p);
                    return;
                }
                kurbo::PathEl::LineTo(p) => (last, p),
                kurbo::PathEl::ClosePath => (last, start),
                _ => return,
            };
            last = b;
            if a.y.max(b.y) < y0 || a.y.min(b.y) > y1 {
                return;
            }
            let (t0, t1) = if a.y == b.y {
                (0.0, 1.0)
            } else {
                let (ta, tb) = ((y0 - a.y) / (b.y - a.y), (y1 - a.y) / (b.y - a.y));
                (ta.min(tb).max(0.0), ta.max(tb).min(1.0))
            };
            for t in [t0, t1] {
                let x = a.x + (b.x - a.x) * t;
                range = Some(range.map_or((x, x), |(l, r)| (l.min(x), r.max(x))));
            }
        });
        out.extend(range);
    }
    out
}

/// How far a flattened glyph outline may stray from its curves, px: well under what an underline's gap shows.
const INTERCEPT_TOLERANCE: f64 = 0.05;

/// What a glyph inks, y down from its pen on the baseline.
pub(crate) enum Ink {
    /// The box of its outline, px.
    Box(kurbo::Rect),
    /// An empty outline: a space.
    Blank,
    /// No outline to measure: a bitmap glyph, or one skrifa cannot read.
    Unknown,
}

/// The ink of glyph `id` of `outlines` at `size` px.
pub(crate) fn glyph_ink(outlines: &OutlineGlyphCollection, size: f32, id: u32) -> Ink {
    let Some(glyph) = outlines.get(GlyphId::new(id)) else {
        return Ink::Unknown;
    };
    let mut path = BezPath::new();
    let mut pen = Pen {
        path: &mut path,
        x: 0.0,
        y: 0.0,
    };
    if glyph.draw(DrawSettings::unhinted(Size::new(size), LocationRef::default()), &mut pen).is_err() {
        return Ink::Unknown;
    }
    if path.is_empty() {
        Ink::Blank
    } else {
        Ink::Box(kurbo::Shape::bounding_box(&path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use kurbo::Shape;

    #[test]
    fn outlines_glyphs_y_down_at_their_pen_positions() {
        let Some(data) = crate::tests::liberation_sans() else { return };
        let font = parley::FontData::new(parley::fontique::Blob::from(data), 0);
        let face = FontRef::from_index(font.data.as_ref(), 0).unwrap();
        let bar = face.charmap().map('|').unwrap().to_u32();
        let outline = glyph_outlines(&font, 100.0, [(10.0, 200.0, bar), (60.0, 200.0, bar)].into_iter());
        let bounds = outline.bounding_box();
        // Liberation Sans '|' rises above the baseline (y up in the font, so smaller y here) and
        // drops below it; the second copy sits 50 px further right.
        assert!(bounds.y0 < 200.0 - 70.0 && bounds.y1 > 200.0 + 15.0, "{bounds:?}");
        assert!(bounds.x0 > 10.0 && bounds.x1 > 60.0 && bounds.x1 < 80.0, "{bounds:?}");
        assert!(glyph_outlines(&font, 100.0, std::iter::once((0.0, 0.0, u32::MAX))).is_empty());
    }

    #[test]
    fn intercepts_only_the_glyphs_that_ink_the_band() {
        let Some(data) = crate::tests::liberation_sans() else { return };
        let font = parley::FontData::new(parley::fontique::Blob::from(data), 0);
        let face = FontRef::from_index(font.data.as_ref(), 0).unwrap();
        let (g, h) = (face.charmap().map('g').unwrap().to_u32(), face.charmap().map('H').unwrap().to_u32());
        // A band just below the baseline: 'g' descends through it, 'H' stops at the baseline.
        let band = (102.0, 104.0);
        let gaps = glyph_intercepts(&font, 20.0, [(0.0, 100.0, h), (20.0, 100.0, g)].into_iter(), band);
        assert_eq!(gaps.len(), 1, "{gaps:?}");
        let (left, right) = gaps[0];
        assert!(left > 20.0 && right < 32.0 && right - left > 5.0, "{gaps:?}");
        assert!(glyph_intercepts(&font, 20.0, std::iter::once((0.0, 100.0, h)), (90.0, 92.0)).len() == 1);
    }
}
