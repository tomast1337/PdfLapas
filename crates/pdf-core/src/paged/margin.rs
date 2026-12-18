//! The page-margin boxes of a paginated document (CSS Paged Media 3 §5): where each goes on its page, sized from its
//! content as §5.3.2 says, and what it draws. Blitz lays them out as it does a component: once to measure their
//! content, once to draw them, every page's boxes in one document.

use blitz_dom::{CopyStyleGetters, DocumentConfig, MediaType};
use blitz_html::HtmlDocument;
use blitz_traits::shell::{ColorScheme, Viewport};
use kurbo::Rect;
use parley::FontContext;
use parley::fontique::SourceCache;
use style::properties::ComputedValues;
use style::values::computed::font::{GenericFontFamily, SingleFontFamily};

use super::css::{Content, MARGIN_BOXES, MAX_PAGE_SIDE, PageSetup};
use crate::Renderer;
use crate::component::{Faces, Walk, rgba};
use crate::display_list::Op;

/// The margin boxes along each side (top, right, bottom, left) by their place in `MARGIN_BOXES`, from the side's
/// start: left to right along the top and bottom, top to bottom along the left and right.
const SIDES: [[usize; 3]; 4] = [[1, 2, 3], [5, 6, 7], [11, 10, 9], [15, 14, 13]];
/// The corner boxes by their place in `MARGIN_BOXES`: top left, top right, bottom right, bottom left.
const CORNERS: [usize; 4] = [0, 4, 8, 12];

impl Renderer {
    /// The display list of each page's margin boxes, in page px. `setups` holds each page's box in order; `root` the
    /// root element's inherited font and colour as a style attribute's text, which the page context inherits.
    pub(crate) fn margin_boxes(&mut self, setups: &[PageSetup], faces: &mut Faces, root: &str) -> Result<Vec<Vec<Op>>, String> {
        if setups.iter().all(|s| s.boxes.is_empty()) {
            return Ok(vec![Vec::new(); setups.len()]);
        }
        // Each page's counter, as Chromium counts: a page that resets the counter shows the reset value, and the
        // pages after it count on from the page before it.
        let mut texts: Vec<Vec<String>> = Vec::new();
        let mut running = 0i64;
        for setup in setups {
            let number = match setup.reset {
                Some(reset) => reset,
                None => {
                    running += setup.increment;
                    running
                }
            };
            let mut page = Vec::new();
            for margin_box in &setup.boxes {
                let mut text = String::new();
                for part in &margin_box.content {
                    match part {
                        Content::Text(t) => text += t,
                        Content::Page => text += &number.to_string(),
                        Content::Pages => text += &setups.len().to_string(),
                    }
                }
                page.push(escape(&text));
            }
            texts.push(page);
        }

        // Each side box's outer max-content and min-content extent along its side: its border box's width under a
        // containing block wider than any page and one 0 px wide, for a top or bottom box; its height at the
        // margin's width, both, for a left or right box. One measuring box per distinct markup.
        let mut html = format!(r#"<!DOCTYPE html><html style="{}"><body style="margin:0">"#, escape(root));
        let mut measured: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        let mut wanted: Vec<Vec<(usize, usize)>> = Vec::new();
        for (setup, page) in setups.iter().zip(&texts) {
            let mut own = Vec::new();
            for (margin_box, text) in setup.boxes.iter().zip(page) {
                let mut measure = |width: f64, stretch: bool| {
                    let markup = format!(
                        r#"<div style="position:absolute;left:0;top:0;width:{width}px;{}"><div style="position:absolute;left:0;top:0;{}{}">{text}</div></div>"#,
                        escape(&setup.context),
                        if stretch { "right:0;" } else { "" },
                        escape(&margin_box.style)
                    );
                    let next = measured.len();
                    *measured.entry(markup).or_insert(next)
                };
                own.push(match SIDES.iter().position(|side| side.contains(&margin_box.index)) {
                    Some(0 | 2) => (measure(2.0 * MAX_PAGE_SIDE, false), measure(0.0, false)),
                    Some(1) => (measure(setup.margins[1], true), usize::MAX),
                    Some(_) => (measure(setup.margins[3], true), usize::MAX),
                    None => (usize::MAX, usize::MAX),
                });
            }
            wanted.push(own);
        }
        let mut order: Vec<(&String, &usize)> = measured.iter().collect();
        order.sort_by_key(|(_, index)| **index);
        for (markup, _) in order {
            html += markup;
        }
        html += "</body></html>";
        let mut document = self.furniture_document(&html)?;
        self.resolve_with_pictures(&mut document)?;
        let measurers = document
            .query_selector_all("body > div > div")
            .map_err(|_| "internal: the margin box selector does not parse")?;
        let mut sizes = Vec::new();
        for id in measurers {
            let size = document.get_node(id).map(|n| n.final_layout().size).unwrap_or_default();
            sizes.push((f64::from(size.width), f64::from(size.height)));
        }

        // Each page's boxes where §5.3.2 puts them, all at the page's origin in one document, drawn a page at a time.
        let mut html = format!(r#"<!DOCTYPE html><html style="{}"><body style="margin:0">"#, escape(root));
        let mut placed: Vec<Vec<usize>> = Vec::new();
        for ((setup, page), own) in setups.iter().zip(&texts).zip(&wanted) {
            let mut extents = [None; 16];
            for (margin_box, &(max, min)) in setup.boxes.iter().zip(own) {
                let horizontal = matches!(SIDES.iter().position(|side| side.contains(&margin_box.index)), Some(0 | 2));
                let read = |at: usize| sizes.get(at).map_or(0.0, |&(w, h)| if horizontal { w } else { h });
                if let Some(extent) = extents.get_mut(margin_box.index) {
                    *extent = Some((read(max), if horizontal { read(min) } else { read(max) }));
                }
            }
            let rects = box_rects(setup, &extents);
            html += &format!(
                r#"<div style="position:absolute;left:0;top:0;width:{}px;height:{}px;{}">"#,
                setup.width,
                setup.height,
                escape(&setup.context)
            );
            let mut drawn = Vec::new();
            for (margin_box, text) in setup.boxes.iter().zip(page) {
                let (Some(Some(r)), Some((_, align, justify))) = (rects.get(margin_box.index), MARGIN_BOXES.get(margin_box.index)) else {
                    continue;
                };
                html += &format!(
                    r#"<div style="position:absolute;box-sizing:border-box;left:{}px;top:{}px;width:{}px;height:{}px;display:flex;flex-direction:column;justify-content:{};text-align:{align};{}"><div>{text}</div></div>"#,
                    r.x0,
                    r.y0,
                    r.width(),
                    r.height(),
                    margin_box.justify.unwrap_or(justify),
                    escape(&margin_box.style)
                );
                drawn.push(margin_box.index);
            }
            html += "</div>";
            placed.push(drawn);
        }
        html += "</body></html>";
        let mut document = self.furniture_document(&html)?;
        let pictures = self.resolve_with_pictures(&mut document)?;
        let pages = document
            .query_selector_all("body > div")
            .map_err(|_| "internal: the margin box selector does not parse")?;
        let mut walk = Walk {
            document: &document,
            faces,
            pictures: &pictures,
            effects: &mut self.effects,
            ops: Vec::new(),
            clip: Rect::ZERO,
            canvas: None,
            clones: None,
            backgrounds: None,
            fixed: None,
            decoration_pieces: &mut self.decoration_pieces,
        };
        let mut out = Vec::new();
        for ((page, drawn), setup) in pages.into_iter().zip(&placed).zip(setups) {
            walk.clip = Rect::new(0.0, 0.0, setup.width, setup.height);
            let boxes = walk.node(page)?.children.clone();
            for (id, index) in boxes.into_iter().zip(drawn) {
                let name = MARGIN_BOXES.get(*index).map_or("?", |b| b.0);
                let at = |e: String| format!("the page margin box '@{name}': {e}");
                walk.check(id).map_err(at)?;
                walk.element(id, (0.0, 0.0), true).map_err(at)?;
            }
            out.push(std::mem::take(&mut walk.ops));
        }
        Ok(out)
    }

    /// A document of margin boxes, laid out with the render's fonts as Chromium prints.
    fn furniture_document(&self, html: &str) -> Result<HtmlDocument, String> {
        let (collection, _) = self.blitz_fonts();
        let side = MAX_PAGE_SIDE as u32;
        let config = DocumentConfig {
            viewport: Some(Viewport::new(side, side, 1.0, ColorScheme::Light)),
            font_ctx: Some(FontContext {
                collection,
                source_cache: SourceCache::default(),
            }),
            media_type: Some(MediaType::print()),
            ..DocumentConfig::default()
        };
        let mut document = HtmlDocument::from_html(html, config);
        // Puppeteer zooms a document outside the profile on its `<body>`, which the page context does not inherit, so
        // Chromium lays margin boxes out on whole px.
        // shortcut: a document that does not write out its `<body>` start tag is zoomed on `<html>`, margin boxes too;
        // zoom them if such a document's margin boxes need it.
        document.set_print_zoom(1.0);
        Ok(document)
    }
}

/// The inherited font and colour of `styles` (the root element's), as a style attribute's text: what a page
/// context inherits (CSS Paged Media 3 §3.1).
// shortcut: only the font and colour are carried over; carry `letter-spacing`, `text-transform` and the like if a
// document's margin boxes inherit them from the root.
pub(crate) fn inherited(styles: &ComputedValues) -> String {
    let font = styles.get_font();
    let mut families = Vec::new();
    for family in font.font_family.families.iter() {
        families.push(match family {
            SingleFontFamily::FamilyName(name) => format!("\"{}\"", name.name.to_string().replace('\\', "\\\\").replace('"', "\\\"")),
            SingleFontFamily::Generic(generic) => match generic {
                GenericFontFamily::SansSerif => "sans-serif",
                GenericFontFamily::Monospace => "monospace",
                GenericFontFamily::Cursive => "cursive",
                GenericFontFamily::Fantasy => "fantasy",
                GenericFontFamily::SystemUi => "system-ui",
                _ => "serif",
            }
            .to_owned(),
        });
    }
    let style = if font.font_style == style::values::computed::FontStyle::NORMAL {
        "normal"
    } else if font.font_style == style::values::computed::FontStyle::ITALIC {
        "italic"
    } else {
        "oblique"
    };
    let line_height = match font.line_height {
        style::values::computed::LineHeight::Normal => "normal".to_owned(),
        style::values::computed::LineHeight::Number(n) => n.0.to_string(),
        style::values::computed::LineHeight::Length(l) => format!("{}px", l.0.px()),
    };
    let color = rgba(&styles.clone_color());
    format!(
        "font-family:{};font-size:{}px;font-weight:{};font-style:{style};line-height:{line_height};color:rgba({},{},{},{});",
        families.join(","),
        font.font_size.computed_size().px(),
        font.font_weight.value(),
        color.0,
        color.1,
        color.2,
        color.3
    )
}

/// Where each of a page's margin boxes goes, in page px, by its place in `MARGIN_BOXES`: a corner box fills its
/// corner of the margins; the boxes along a side share it (`resolve`). `extents` holds each generated box's outer
/// max-content and min-content extent along its side (for a corner, anything): `None` for a box not generated.
pub(crate) fn box_rects(setup: &PageSetup, extents: &[Option<(f64, f64)>; 16]) -> [Option<Rect>; 16] {
    let (w, h) = (setup.width, setup.height);
    let [top, right, bottom, left] = setup.margins;
    let mut rects = [None; 16];
    let corners = [
        Rect::new(0.0, 0.0, left, top),
        Rect::new(w - right, 0.0, w, top),
        Rect::new(w - right, h - bottom, w, h),
        Rect::new(0.0, h - bottom, left, h),
    ];
    for (index, rect) in CORNERS.into_iter().zip(corners) {
        if let (Some(Some(_)), Some(slot)) = (extents.get(index), rects.get_mut(index)) {
            *slot = Some(rect);
        }
    }
    for (side, boxes) in SIDES.iter().enumerate() {
        let (start, available) = if side % 2 == 0 { (left, w - left - right) } else { (top, h - top - bottom) };
        let spans = resolve(available, boxes.map(|i| extents.get(i).copied().flatten()));
        for (&index, span) in boxes.iter().zip(spans) {
            let Some((from, size)) = span else { continue };
            let (a, b) = (start + from, start + from + size);
            let Some(slot) = rects.get_mut(index) else { continue };
            *slot = Some(match side {
                0 => Rect::new(a, 0.0, b, top),
                1 => Rect::new(w - right, a, w, b),
                2 => Rect::new(a, h - bottom, b, h),
                _ => Rect::new(0.0, a, left, b),
            });
        }
    }
    rects
}

/// The start and size along a side `available` px long of its three boxes (A, B, C), from each generated box's
/// outer max-content and min-content extents (CSS Paged Media 3 §5.3.2): B centred and A and C taking what is left
/// on either side when B is generated; else A and C sharing the side.
pub(crate) fn resolve(available: f64, [a, b, c]: [Option<(f64, f64)>; 3]) -> [Option<(f64, f64)>; 3] {
    let (a_extent, c_extent) = (a.unwrap_or_default(), c.unwrap_or_default());
    let Some(b_extent) = b else {
        let (a_size, c_size) = share(available, a_extent, c_extent);
        return [a.map(|_| (0.0, a_size)), None, c.map(|_| (available - c_size, c_size))];
    };
    // B against an imaginary box twice as wide as the wider of A and C, so B stays centred.
    let ac = (2.0 * a_extent.0.max(c_extent.0), 2.0 * a_extent.1.max(c_extent.1));
    let (b_size, _) = share(available, b_extent, ac);
    let side = (available - b_size) / 2.0;
    [a.map(|_| (0.0, side)), Some((side, b_size)), c.map(|_| (available - side, side))]
}

/// How two boxes with outer (max-content, min-content) extents share `available` px (CSS Paged Media 3 §5.3.2.1):
/// from their max-content extents in proportion to them when both fit; else from their min-content extents in
/// proportion to the difference when those fit; else shrunk in proportion to their min-content extents.
fn share(available: f64, (a_max, a_min): (f64, f64), (c_max, c_min): (f64, f64)) -> (f64, f64) {
    let (base, factors) = if a_max + c_max <= available {
        ((a_max, c_max), (a_max, c_max))
    } else if a_min + c_min <= available {
        ((a_min, c_min), (a_max - a_min, c_max - c_min))
    } else {
        ((a_min, c_min), (a_min, c_min))
    };
    let flex = available - base.0 - base.1;
    let total = factors.0 + factors.1;
    if total <= 0.0 {
        return (base.0 + flex / 2.0, base.1 + flex / 2.0);
    }
    (base.0 + flex * factors.0 / total, base.1 + flex * factors.1 / total)
}

/// `text` escaped for HTML text and a double-quoted attribute value.
fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::{box_rects, resolve};
    use crate::paged::css::{page_rules, page_setup};
    use kurbo::Rect;

    #[test]
    fn sizes_the_boxes_of_a_side_as_css_paged_media_says() {
        // Both fit: the space left is shared in proportion to the max-content widths.
        assert_eq!(
            resolve(300.0, [Some((100.0, 20.0)), None, Some((50.0, 10.0))]),
            [Some((0.0, 200.0)), None, Some((200.0, 100.0))]
        );
        // Only the min-content widths fit: the space past them goes by max minus min.
        assert_eq!(
            resolve(100.0, [Some((150.0, 30.0)), None, Some((50.0, 10.0))]),
            [Some((0.0, 75.0)), None, Some((75.0, 25.0))]
        );
        // Not even those: shrunk in proportion to them.
        assert_eq!(
            resolve(30.0, [Some((80.0, 40.0)), None, Some((40.0, 20.0))]),
            [Some((0.0, 20.0)), None, Some((20.0, 10.0))]
        );
        // One box alone takes the side.
        assert_eq!(resolve(300.0, [None, None, Some((10.0, 10.0))]), [None, None, Some((0.0, 300.0))]);
        assert_eq!(resolve(300.0, [None, Some((10.0, 10.0)), None]), [None, Some((0.0, 300.0)), None]);
        // A centre box stays centred, its neighbours taking half of the rest each: against an imaginary box twice
        // the wider neighbour (here 2 x 175 max, 2 x 42 min), it keeps its 26 px.
        let [a, b, c] = resolve(304.0, [Some((175.0, 42.0)), Some((26.0, 26.0)), Some((10.0, 10.0))]);
        assert_eq!((a, b, c), (Some((0.0, 139.0)), Some((139.0, 26.0)), Some((165.0, 139.0))));
    }

    #[test]
    fn places_corners_and_sides_in_the_page_margins() {
        let rules = page_rules("@page { size: 400px 300px; margin: 40px 30px 20px 10px }").unwrap();
        let setup = page_setup(&rules, (1.0, 1.0), 0, "").unwrap();
        let mut extents = [None; 16];
        for index in [0, 2, 6, 8, 10, 13] {
            extents[index] = Some((50.0, 50.0));
        }
        let rects = box_rects(&setup, &extents);
        let placed: Vec<(usize, Rect)> = rects.iter().enumerate().filter_map(|(i, r)| r.map(|r| (i, r))).collect();
        assert_eq!(
            placed,
            [
                (0, Rect::new(0.0, 0.0, 10.0, 40.0)),
                (2, Rect::new(10.0, 0.0, 370.0, 40.0)),
                (6, Rect::new(370.0, 40.0, 400.0, 280.0)),
                (8, Rect::new(370.0, 280.0, 400.0, 300.0)),
                (10, Rect::new(10.0, 280.0, 370.0, 300.0)),
                (13, Rect::new(0.0, 40.0, 10.0, 280.0)),
            ]
        );
    }
}
