//! Synthetic bold as Chromium writes it into a PDF: Skia emboldens each glyph's path by stroking it and filling stroke
//! and glyph as one (`SkScalerContext::internalGetPath`, an `SkStrokeRec` stroke-and-fill, miter joins of limit 4),
//! then embeds those outlines in a font of their own, so a viewer fills the glyphs once with its font rasterizer.
//! Filling and stroking the regular glyphs gives the same shape, but a viewer rasterizes a stroke as a path, not as
//! part of the glyph, and draws it lighter at low resolution (#936).

use kurbo::{BezPath, Cap, CubicBez, Join, PathEl, Point, Shape as _, Stroke, StrokeOpts};
use skrifa::instance::{LocationRef, Size};
use skrifa::outline::DrawSettings;
use skrifa::raw::TableProvider as _;
use skrifa::{FontRef, GlyphId, MetadataProvider, Tag};

use crate::text::outline::Pen;

/// How far an emboldened outline may stray from the exact stroke, and its quadratic curves from the stroke's cubic
/// ones, in font units.
const TOLERANCE: f64 = 0.25;
/// TrueType's `head.checksumAdjustment` makes the whole file sum to this (OpenType spec, "head").
const CHECKSUM_MAGIC: u32 = 0xB1B0_AFBA;

/// `glyphs` of `font` emboldened by a stroke `width_em` of the em wide, as a TrueType font in which glyph `i + 1`
/// is `glyphs[i]` (0 is the font's .notdef) with its advance. `None` for a font with colour glyphs (CBDT, sbix, COLR,
/// SVG), whose ink is not its outlines, or one skrifa cannot read, or an outline past TrueType's 16-bit coordinates.
pub(crate) fn emboldened_font(font: &parley::FontData, width_em: f32, glyphs: &[u32]) -> Option<Vec<u8>> {
    let face = FontRef::from_index(font.data.as_ref(), font.index).ok()?;
    if [b"CBDT", b"sbix", b"COLR", b"SVG "].iter().any(|tag| face.table_data(Tag::new(tag)).is_some()) {
        return None;
    }
    let units_per_em = face.head().ok()?.units_per_em();
    let metrics = face.metrics(Size::unscaled(), LocationRef::default());
    let advances = face.glyph_metrics(Size::unscaled(), LocationRef::default());
    let outlines = face.outline_glyphs();
    let stroke = Stroke::new(f64::from(units_per_em) * f64::from(width_em))
        .with_join(Join::Miter)
        .with_caps(Cap::Butt);

    let mut bold_glyphs = Vec::with_capacity(glyphs.len() + 1);
    let mut path = BezPath::new();
    // .notdef too, as Chromium's subsets keep it, so the font's box spans it.
    for id in std::iter::once(0).chain(glyphs.iter().copied()) {
        path.truncate(0);
        if let Some(outline) = outlines.get(GlyphId::new(id)) {
            let mut pen = Pen {
                path: &mut path,
                x: 0.0,
                y: 0.0,
            };
            // A malformed outline draws what it can, as krilla embeds it.
            let _ = outline.draw(DrawSettings::unhinted(Size::unscaled(), LocationRef::default()), &mut pen);
        }
        let advance = advances.advance_width(GlyphId::new(id)).unwrap_or(0.0).round();
        let advance = u16::try_from(advance as i64).ok()?;

        // The stroke's band winds one way round every contour, holes included; Skia adds the glyph reversed when its
        // outer contours wind the other way, so that nonzero filling keeps the band over a hole's edge.
        let band = kurbo::stroke(&path, &stroke, &StrokeOpts::default(), TOLERANCE);
        let mut bold = BezPath::new();
        let glyph_area = path.area();
        let band_area = band.area();
        bold.extend(band);
        if glyph_area * band_area < 0.0 {
            bold.extend(path.reverse_subpaths());
        } else {
            bold.extend(path.iter());
        }

        // TrueType contours: on- and off-curve points, y up (the pen drew y down); cubics become quadratics.
        let mut contours: Contours = Vec::new();
        let mut at = Point::ZERO;
        for el in bold.elements() {
            let mut points: Vec<(Point, bool)> = Vec::new();
            match *el {
                PathEl::MoveTo(p) => {
                    contours.push(Vec::new());
                    points.push((p, true));
                }
                PathEl::LineTo(p) => points.push((p, true)),
                PathEl::QuadTo(c, p) => {
                    points.push((c, false));
                    points.push((p, true));
                }
                PathEl::CurveTo(c0, c1, p) => {
                    for (_, _, quad) in CubicBez::new(at, c0, c1, p).to_quads(TOLERANCE) {
                        points.push((quad.p1, false));
                        points.push((quad.p2, true));
                    }
                }
                PathEl::ClosePath => {}
            }
            if let Some(&(p, _)) = points.last() {
                at = p;
            }
            let contour = contours.last_mut()?;
            for (p, on) in points {
                contour.push((i16::try_from(p.x.round() as i64).ok()?, i16::try_from(-p.y.round() as i64).ok()?, on));
            }
        }
        for contour in &mut contours {
            // A contour closes on its own: its last point repeating its first is dropped.
            if contour.len() > 1 && contour.first() == contour.last() {
                contour.pop();
            }
        }
        contours.retain(|contour| contour.len() > 1);
        bold_glyphs.push((advance, contours));
    }
    truetype(units_per_em, metrics.italic_angle, &bold_glyphs)
}

/// A TrueType glyph's contours, each its points in font units: x, y up, and whether it is on the curve.
type Contours = Vec<Vec<(i16, i16, bool)>>;

/// A TrueType font of `glyphs`, each its advance and its contours, glyph 0 the first, with a character map that maps
/// no character.
pub(crate) fn truetype(units_per_em: u16, italic_angle: f32, glyphs: &[(u16, Contours)]) -> Option<Vec<u8>> {
    let mut glyf: Vec<u8> = Vec::new();
    let mut loca: Vec<u32> = vec![0];
    let mut hmtx: Vec<u8> = Vec::new();
    let (mut bounds, mut max_points, mut max_contours, mut max_advance) = ([i16::MAX, i16::MAX, i16::MIN, i16::MIN], 0, 0, 0);
    for (advance, contours) in glyphs {
        max_advance = max_advance.max(*advance);
        let mut lsb = 0;
        if !contours.is_empty() {
            let mut b = [i16::MAX, i16::MAX, i16::MIN, i16::MIN];
            let mut count: u16 = 0;
            for &(x, y, _) in contours.iter().flatten() {
                b = [b[0].min(x), b[1].min(y), b[2].max(x), b[3].max(y)];
                count = count.checked_add(1)?;
            }
            bounds = [bounds[0].min(b[0]), bounds[1].min(b[1]), bounds[2].max(b[2]), bounds[3].max(b[3])];
            max_points = max_points.max(count);
            max_contours = max_contours.max(contours.len());
            lsb = b[0];
            // A simple glyph: its contour count and box, each contour's last point, no instructions, then each point's
            // flag (on curve or not) and its x and y as 16-bit steps from the one before.
            glyf.extend_from_slice(&i16::try_from(contours.len()).ok()?.to_be_bytes());
            for v in b {
                glyf.extend_from_slice(&v.to_be_bytes());
            }
            let mut end: u16 = 0;
            for contour in contours {
                end += u16::try_from(contour.len()).ok()?;
                glyf.extend_from_slice(&(end - 1).to_be_bytes());
            }
            glyf.extend_from_slice(&0u16.to_be_bytes());
            for &(_, _, on) in contours.iter().flatten() {
                glyf.push(u8::from(on));
            }
            for axis in 0..2 {
                let mut last: i16 = 0;
                for &(x, y, _) in contours.iter().flatten() {
                    let v = if axis == 0 { x } else { y };
                    glyf.extend_from_slice(&v.checked_sub(last)?.to_be_bytes());
                    last = v;
                }
            }
            glyf.resize(glyf.len().next_multiple_of(4), 0);
        }
        loca.push(u32::try_from(glyf.len()).ok()?);
        hmtx.extend_from_slice(&advance.to_be_bytes());
        hmtx.extend_from_slice(&lsb.to_be_bytes());
    }
    if bounds[0] > bounds[2] {
        bounds = [0; 4];
    }
    let count = u16::try_from(glyphs.len()).ok()?;
    let be16 = |out: &mut Vec<u8>, values: &[i32]| {
        for &v in values {
            out.extend_from_slice(&(v as u16).to_be_bytes());
        }
    };

    let mut head = Vec::with_capacity(54);
    head.extend_from_slice(&0x0001_0000u32.to_be_bytes()); // version
    head.extend_from_slice(&0x0001_0000u32.to_be_bytes()); // fontRevision
    head.extend_from_slice(&0u32.to_be_bytes()); // checksumAdjustment, set below
    head.extend_from_slice(&0x5F0F_3CF5u32.to_be_bytes()); // magicNumber
    be16(&mut head, &[0, i32::from(units_per_em)]); // flags, unitsPerEm
    head.extend_from_slice(&[0; 16]); // created, modified
    be16(&mut head, &[bounds[0], bounds[1], bounds[2], bounds[3]].map(i32::from));
    be16(&mut head, &[0, 8, 2, 1, 0]); // macStyle, lowestRecPPEM, fontDirectionHint, indexToLocFormat (long), glyphDataFormat

    // The ascent and descent are the glyphs' box, as Chromium's Type1C font of them gives its FontBBox's top and bottom,
    // which a reader boxes extracted words by.
    let mut hhea = Vec::with_capacity(36);
    hhea.extend_from_slice(&0x0001_0000u32.to_be_bytes());
    be16(
        &mut hhea,
        &[
            i32::from(bounds[3]),
            i32::from(bounds[1]),
            0,
            i32::from(max_advance),
            0,
            0,
            i32::from(bounds[2]),
            1,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
        ],
    );
    be16(&mut hhea, &[i32::from(count)]); // numberOfHMetrics

    let mut maxp = Vec::with_capacity(32);
    maxp.extend_from_slice(&0x0001_0000u32.to_be_bytes());
    be16(
        &mut maxp,
        &[i32::from(count), i32::from(max_points), max_contours as i32, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0],
    );

    let mut loca_bytes = Vec::with_capacity(loca.len() * 4);
    for offset in loca {
        loca_bytes.extend_from_slice(&offset.to_be_bytes());
    }
    // post version 3 (no glyph names) with the font's italic angle and nothing else; name with no records.
    let mut post = Vec::with_capacity(32);
    post.extend_from_slice(&0x0003_0000u32.to_be_bytes());
    post.extend_from_slice(&((italic_angle * 65536.0).round() as i32).to_be_bytes());
    post.extend_from_slice(&[0; 24]);
    let name = vec![0, 0, 0, 0, 0, 6];
    // A Windows Unicode BMP character map (format 4) of only the closing 0xFFFF segment: fontique registers no font
    // without one.
    let mut cmap = Vec::with_capacity(36);
    be16(&mut cmap, &[0, 1, 3, 1, 0, 12]); // version, one encoding record: platform, encoding, offset (32-bit)
    be16(&mut cmap, &[4, 24, 0, 2, 2, 0, 0, 0xFFFF, 0, 0xFFFF, 1, 0]);

    // The table directory, its tables in tag order, each at a 4-byte boundary.
    let tables: [(&[u8; 4], &[u8]); 9] = [
        (b"cmap", &cmap),
        (b"glyf", &glyf),
        (b"head", &head),
        (b"hhea", &hhea),
        (b"hmtx", &hmtx),
        (b"loca", &loca_bytes),
        (b"maxp", &maxp),
        (b"name", &name),
        (b"post", &post),
    ];
    let checksum = |bytes: &[u8]| {
        let mut sum: u32 = 0;
        for chunk in bytes.chunks(4) {
            let mut word = [0; 4];
            for (to, &byte) in word.iter_mut().zip(chunk) {
                *to = byte;
            }
            sum = sum.wrapping_add(u32::from_be_bytes(word));
        }
        sum
    };
    let mut out = Vec::new();
    out.extend_from_slice(&0x0001_0000u32.to_be_bytes());
    be16(&mut out, &[9, 128, 3, 16]); // numTables, searchRange, entrySelector, rangeShift
    let mut offset = 12 + 16 * tables.len();
    let mut head_at = 0;
    for (tag, data) in tables {
        if tag == b"head" {
            head_at = offset;
        }
        out.extend_from_slice(tag);
        out.extend_from_slice(&checksum(data).to_be_bytes());
        out.extend_from_slice(&u32::try_from(offset).ok()?.to_be_bytes());
        out.extend_from_slice(&u32::try_from(data.len()).ok()?.to_be_bytes());
        offset += data.len().next_multiple_of(4);
    }
    for (_, data) in tables {
        out.extend_from_slice(data);
        out.resize(out.len().next_multiple_of(4), 0);
    }
    // The whole file's checksum also tells krilla's fonts apart, which it keys by their metadata, not their bytes.
    let adjustment = CHECKSUM_MAGIC.wrapping_sub(checksum(&out));
    out.get_mut(head_at + 8..head_at + 12)?.copy_from_slice(&adjustment.to_be_bytes());
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::text::outline::glyph_outlines;
    use kurbo::Shape;

    #[test]
    fn emboldens_glyphs_into_a_truetype_font_as_chromium_embeds_them() {
        let Some(data) = crate::tests::liberation_sans() else { return };
        let font = parley::FontData::new(parley::fontique::Blob::from(data), 0);
        let face = FontRef::from_index(font.data.as_ref(), 0).unwrap();
        let (l, o) = (face.charmap().map('l').unwrap().to_u32(), face.charmap().map('o').unwrap().to_u32());
        let bytes = emboldened_font(&font, 1.0 / 32.0, &[l, o]).unwrap();
        let bold = parley::FontData::new(parley::fontique::Blob::from(bytes), 0);
        let read = FontRef::from_index(bold.data.as_ref(), 0).unwrap();
        // Liberation Sans has 2048 units per em, so at 2048 px a px is a unit.
        assert_eq!(read.head().unwrap().units_per_em(), 2048);
        let advances = read.glyph_metrics(Size::unscaled(), LocationRef::default());
        assert_eq!(
            advances.advance_width(GlyphId::new(1)),
            face.glyph_metrics(Size::unscaled(), LocationRef::default()).advance_width(GlyphId::new(l))
        );
        // Chromium's PDF of a bold `l` in the regular face: its 138-318 x 0-1484 stem 32 units (1/64 em) wider on
        // every side.
        let b = glyph_outlines(&bold, 2048.0, std::iter::once((0.0, 2000.0, 1))).bounding_box();
        assert_eq!((b.x0, b.x1, b.y0, b.y1), (106.0, 350.0, 2000.0 - 1516.0, 2032.0));
        // `o`: its outer contour (x 86-1053) and its counter (x 275-864, about y 542) both grow into a 32-unit band,
        // filled nonzero, so the counter shrinks and stays open.
        let o = glyph_outlines(&bold, 2048.0, std::iter::once((0.0, 2000.0, 2)));
        let filled = |x: f64| o.winding(Point::new(x, 2000.0 - 542.0)) != 0;
        assert!(filled(1053.0 + 16.0) && !filled(1053.0 + 48.0), "outer contour");
        assert!(filled(864.0 - 16.0) && !filled(864.0 - 48.0) && !filled(570.0), "counter");
        assert!(filled(960.0), "stem");
        // The file is whole: krilla embeds it.
        assert!(krilla::text::Font::new(krilla::Data::from(bold.data.as_ref().to_vec()), 0).is_some());
    }
}
