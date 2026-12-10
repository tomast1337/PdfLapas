//! Paginated HTML documents (#873): a whole HTML document that is not a profile document, laid out by Blitz as one
//! continuous canvas the width of the `@page` box's content area, walked into one display list as components are
//! (`component.rs`), then split into pages (`fragment.rs`) and drawn a page at a time as a component the size of the
//! page, its margin boxes with it (`margin.rs`). Box decorations at a break are cut (`box-decoration-break: slice`).

mod css;
mod fragment;
mod margin;

use std::collections::HashMap;

use blitz_dom::{DocumentConfig, MediaType, NodeData, NodeId, QualName, UserAgentStylesheet, local_name, ns};
use blitz_html::HtmlDocument;
use blitz_traits::shell::{ColorScheme, Viewport};
use krilla::Document;
use krilla::annotation::{Annotation, LinkAnnotation, Target};
use krilla::destination::XyzDestination;
use krilla::geom::{Point, Size, Transform};
use krilla::page::PageSettings;
use kurbo::{Affine, Rect, Shape as _};
use parley::fontique::SourceCache;
use parley::{FontContext, PositionedLayoutItem};
use style::properties::ComputedValues;
use style::values::specified::box_::DisplayInside;

use crate::color::Rgba;
use crate::component::{Faces, Walk, rgba};
use crate::display_list::Op;
use crate::link::page_quad;
use crate::model::{Link, Metadata};
use crate::path::rect_path;
use crate::profile::dom::{self, DomError, MAX_ELEMENT_DEPTH};
use crate::{PT_PER_PX, PX_PER_IN, Renderer, document_info};
use blitz_dom::CopyStyleGetters;
use blitz_dom::node::SpecialElementData;
use fragment::{Break, MAX_PAGES};

/// `orphans` and `widows` when the document sets neither (CSS Fragmentation 3).
const DEFAULT_ORPHANS_WIDOWS: usize = 2;
/// How much of the page a table's repeated header and footer may take together; taller ones are not repeated.
const MAX_REPEATED_SHARE: f64 = 0.5;
/// How far a link's or glyph's bounds may reach past the canvas; past it nothing is laid out.
const CANVAS_REACH: f64 = 1e9;
/// How far two pages' content widths may differ (px) and still lay out as one canvas: float noise in their margins.
const WIDTH_EPSILON: f64 = 1e-3;

impl Renderer {
    /// Renders an HTML document that is not a PdfLapas profile document, split into pages: the page size and margins
    /// from its `@page` rule, `fallback` (inches) when it sets no size. Images must be data URIs. What the renderer
    /// does not draw is an error naming the element and the property.
    pub fn render_document(&mut self, html: &str, fallback: (f32, f32)) -> Result<Vec<u8>, String> {
        self.reset();
        let paged = self.paginate(html, fallback).and_then(|paged| self.draw_document(&paged));
        paged.map_err(|e| {
            let e = e
                .replace("render this component with Puppeteer", "render this document with Puppeteer")
                .replace("a component loads no file or URL", "a document loads no file or URL");
            format!("HTML document: {e}")
        })
    }

    /// Lays out an HTML document and splits it into pages (`render_document`).
    pub(crate) fn paginate(&mut self, html: &str, fallback: (f32, f32)) -> Result<Paged, String> {
        let (fallback_w, fallback_h) = (f64::from(fallback.0 * PX_PER_IN), f64::from(fallback.1 * PX_PER_IN));
        if !(fallback_w > 0.0 && fallback_h > 0.0 && fallback_w.is_finite() && fallback_h.is_finite()) {
            return Err(format!("the page size {}x{} in is not a size", fallback.0, fallback.1));
        }
        // Blitz recurses once per level, so a deep document would exhaust the stack: the profile parser's limit first.
        if let Err(DomError::TooDeep) = dom::parse(html) {
            return Err(format!("elements nest deeper than {MAX_ELEMENT_DEPTH} levels"));
        }
        let (collection, families) = self.blitz_fonts();
        let config = DocumentConfig {
            viewport: Some(Viewport::new(fallback_w as u32, fallback_h as u32, 1.0, ColorScheme::Light)),
            font_ctx: Some(FontContext {
                collection,
                source_cache: SourceCache::default(),
            }),
            media_type: Some(MediaType::print()),
            ..DocumentConfig::default()
        };
        let mut document = HtmlDocument::from_html(html, config);

        // The page box from the `<style>` elements' `@page` rules, and the canvas the width of its content area.
        let styles = document
            .query_selector_all("style")
            .map_err(|_| "internal: the style selector does not parse")?;
        let mut stylesheets = String::new();
        for &id in &styles {
            if let Some(node) = document.get_node(id) {
                stylesheets += &node.text_content();
                stylesheets.push('\n');
            }
        }
        // Each kind of page's box: the first page, a left page, a right page after the first (the first page is a
        // right page); an error is the document's only if a page of its kind is printed.
        let rules = css::page_rules(&stylesheets)?;
        let kinds: Vec<Result<css::PageSetup, String>> = (0..3).map(|i| css::page_setup(&rules, (fallback_w, fallback_h), i)).collect();
        let kind = |index: usize| -> usize {
            match index {
                0 => 0,
                i if i % 2 == 1 => 1,
                _ => 2,
            }
        };
        let setup = kinds.first().cloned().unwrap_or_else(|| Err("internal: no first page".into()))?;
        let [margin_top, _, margin_bottom, margin_left] = setup.margins;
        let content = (setup.width - setup.margins[1] - margin_left, setup.height - margin_top - margin_bottom);
        // shortcut: Blitz's viewport is whole px, so a fractional content area (A4's 793.7 px) is rounded; pass the
        // fraction if a document's lines wrap differently from Chromium's because of it.
        document.set_viewport(Viewport::new(content.0.round() as u32, content.1.round() as u32, 1.0, ColorScheme::Light));

        // The fragmentation properties as custom properties (`css.rs`), in `<style>` elements and style attributes.
        let mut texts: Vec<(NodeId, String)> = Vec::new();
        for &id in &styles {
            let Some(node) = document.get_node(id) else { continue };
            for &child in &node.children {
                if let Some(NodeData::Text(text)) = document.get_node(child).map(|n| &n.data)
                    && let Some(renamed) = css::rename_break_properties(&text.content)
                {
                    texts.push((child, renamed));
                }
            }
        }
        let styled = document
            .query_selector_all("[style]")
            .map_err(|_| "internal: the style selector does not parse")?;
        let mut attributes: Vec<(NodeId, String)> = Vec::new();
        for id in styled {
            let value = document.get_node(id).and_then(|n| n.attr(local_name!("style")));
            if let Some(renamed) = value.and_then(css::rename_break_properties) {
                attributes.push((id, renamed));
            }
        }
        {
            let mut mutator = document.mutate();
            for (id, text) in &texts {
                mutator.set_node_text(*id, text);
            }
            for (id, value) in &attributes {
                mutator.set_attribute(*id, QualName::new(None, ns!(), local_name!("style")), value);
            }
        }
        document.add_user_agent_stylesheet(UserAgentStylesheet::parse(css::BREAK_RESET));
        let pictures = self.resolve_with_pictures(&mut document)?;

        let root = document.root_element().id;
        let body = document
            .query_selector("body")
            .map_err(|_| "internal: the body selector does not parse")?
            .filter(|&id| document.get_node(id).and_then(|n| n.parent) == Some(root));
        // The page background: the root's, else `<body>`'s (CSS Backgrounds 3 §2.11.2), over each whole page.
        let mut canvas = None;
        for id in [Some(root), body].into_iter().flatten() {
            let Some(styles) = document.get_node(id).and_then(|n| n.primary_styles()) else {
                continue;
            };
            let background = styles.get_background();
            let color = rgba(&background.background_color.resolve_to_absolute(&styles.clone_color()));
            let image = background.background_image.0.iter().any(|i| !matches!(i, style::values::computed::Image::None));
            if color.3 > 0.0 || image {
                if image {
                    return Err(format!(
                        "CSS property 'background-image' on <{}> (the page background) is not drawn by the WASM renderer: render this document with Puppeteer",
                        if id == root { "html" } else { "body" }
                    ));
                }
                canvas = Some((id, color));
                break;
            }
        }

        let mut faces = Faces::new(families, &self.font_files, &[]);
        let mut walk = Walk {
            document: &document,
            faces: &mut faces,
            pictures: &pictures,
            effects: &mut self.effects,
            ops: Vec::new(),
            // shortcut: the first page's margins bound what overflows the canvas sideways; take the widest of the
            // pages' if a document overflows into a left page's wider margin.
            clip: Rect::new(-margin_left, -CANVAS_REACH, setup.width - margin_left, CANVAS_REACH),
            canvas: canvas.map(|(id, _)| id),
        };
        walk.check(root)?;
        // Each element by its id, the links, and what paginating refuses: a fixed box, which Chromium repeats on
        // every page.
        let mut ids: HashMap<String, NodeId> = HashMap::new();
        let mut anchors: Vec<(NodeId, String, Option<String>)> = Vec::new();
        let mut floats: Vec<(f64, f64)> = Vec::new();
        let mut stack = vec![root];
        while let Some(id) = stack.pop() {
            let node = walk.node(id)?;
            stack.extend(node.children.iter().rev().copied());
            let NodeData::Element(element) = &node.data else { continue };
            if let Some(styles) = node.primary_styles()
                && styles.get_box().float != style::computed_values::float::T::None
                && !styles.get_box().display.is_none()
            {
                let top = f64::from(node.absolute_position(0.0, 0.0).y);
                floats.push((top, top + f64::from(node.final_layout().size.height)));
            }
            if let Some(styles) = node.primary_styles()
                && styles.get_box().position == style::computed_values::position::T::Fixed
            {
                return Err(format!(
                    "CSS property 'position: fixed' on <{}> (repeated on every page) is not drawn by the WASM renderer: render this document with Puppeteer",
                    element.name.local
                ));
            }
            if let Some(value) = element.attr(local_name!("id")) {
                ids.entry(value.to_owned()).or_insert(id);
            }
            if &*element.name.local == "a"
                && let Some(href) = element.attr(local_name!("href")).map(str::trim).filter(|h| !h.is_empty())
            {
                let title = element.attr(local_name!("title")).map(str::to_owned);
                anchors.push((id, href.to_owned(), title));
            }
        }
        walk.element(root, (0.0, 0.0), true)?;

        // The breaks, the canvas's length, and the pages.
        let mut breaks = Vec::new();
        let mut stretch = Vec::new();
        collect(&walk, root, 0, content.1, &mut stretch, &mut breaks)?;
        // A float is not split, unless taller than a page: the breaks beside it (between the lines wrapping it, or
        // the blocks next to it) go against that.
        for brk in &mut breaks {
            let inside = floats
                .iter()
                .filter(|(top, bottom)| bottom - top <= content.1)
                .filter(|&&(top, bottom)| brk.end > top + 0.5 && brk.end < bottom - 0.5)
                .count();
            brk.avoid += u32::try_from(inside).unwrap_or(u32::MAX);
        }
        let length = {
            let layout = walk.node(root)?.final_layout();
            f64::from(layout.location.y + layout.size.height)
        };
        let pages = fragment::paginate(&breaks, length, |index| {
            kinds
                .get(kind(index))
                .and_then(|k| k.as_ref().ok())
                .map_or(content.1, |s| s.height - s.margins[0] - s.margins[2])
        });
        if pages.len() > MAX_PAGES {
            return Err(format!("it lays out to more than the {MAX_PAGES} pages the WASM renderer draws"));
        }
        // Each page's box. The canvas is laid out once, at the first page's width: Chromium lays each page out at its
        // own.
        let mut setups = Vec::new();
        for index in 0..pages.len() {
            let page = kinds.get(kind(index)).cloned().unwrap_or_else(|| Err("internal: no page kind".into()))?;
            let width = page.width - page.margins[1] - page.margins[3];
            if (width - content.0).abs() > WIDTH_EPSILON {
                return Err(format!(
                    "the @page rules give page {} a content area {} px wide and page 1 one {} px wide: the WASM renderer lays a document out at one width (give every page the same width less its left and right margins), render this document with Puppeteer",
                    index + 1,
                    width.round(),
                    content.0.round()
                ));
            }
            setups.push(page);
        }

        // Each link's boxes on the canvas: an inline link's glyph runs, line by line, or a link box's border box.
        let mut links: Vec<(Vec<Rect>, String, Option<String>)> = Vec::new();
        for (id, href, title) in anchors {
            let node = walk.node(id)?;
            let inline = node.primary_styles().is_some_and(|s| {
                let display = s.get_box().display;
                display.outside() == style::values::specified::box_::DisplayOutside::Inline && display.inside() == DisplayInside::Flow
            });
            let mut rects = Vec::new();
            if inline {
                // The nearest inline formatting context holding it (an anonymous block is no element's child).
                let mut at = node.layout_parent.get().or(node.parent);
                while let Some(parent) = at {
                    let holder = walk.node(parent)?;
                    if holder.flags.is_inline_root() {
                        let p = holder.absolute_position(0.0, 0.0);
                        if let Some((text, (x, y))) = walk.inline_layout(parent, (f64::from(p.x), f64::from(p.y)))? {
                            for line in text.layout.lines() {
                                let mut line_rect: Option<Rect> = None;
                                for item in line.items() {
                                    let PositionedLayoutItem::GlyphRun(run) = item else { continue };
                                    let mut brush = Some(run.style().brush.id);
                                    while let Some(b) = brush
                                        && b != id
                                        && b != parent
                                    {
                                        brush = walk.node(b)?.parent;
                                    }
                                    if brush != Some(id) {
                                        continue;
                                    }
                                    let metrics = run.run().font_metrics();
                                    let (left, baseline) = (x + f64::from(run.offset()), y + f64::from(run.baseline()));
                                    let rect = Rect::new(
                                        left,
                                        baseline - f64::from(metrics.ascent),
                                        left + f64::from(run.advance()),
                                        baseline + f64::from(metrics.descent),
                                    );
                                    line_rect = Some(line_rect.map_or(rect, |r| r.union(rect)));
                                }
                                rects.extend(line_rect);
                            }
                        }
                        break;
                    }
                    at = holder.layout_parent.get().or(holder.parent);
                }
            } else {
                let p = node.absolute_position(0.0, 0.0);
                let size = node.final_layout().size;
                rects.push(Rect::new(
                    f64::from(p.x),
                    f64::from(p.y),
                    f64::from(p.x + size.width),
                    f64::from(p.y + size.height),
                ));
            }
            links.push((rects, href, title));
        }
        // Where each internal link lands: the page showing its target's top, and the place on that page (px).
        let page_of = |y: f64| -> Option<(usize, f64)> {
            for ((index, page), setup) in pages.iter().enumerate().zip(&setups) {
                if y < page.to || index + 1 == pages.len() {
                    let header = page.header.map_or(0.0, |h| h.height());
                    return Some((index, setup.margins[0].round() + header + (y - page.from).max(0.0)));
                }
            }
            None
        };

        let ops = std::mem::take(&mut walk.ops);
        drop(walk);
        let root_style = document
            .get_node(root)
            .and_then(|n| n.primary_styles())
            .map(|s| margin::inherited(&s))
            .unwrap_or_default();
        let furniture = self.margin_boxes(&setups, &mut faces, &root_style)?;
        let title = document
            .query_selector("head > title")
            .ok()
            .flatten()
            .and_then(|id| document.get_node(id))
            .map(|n| n.text_content().split_ascii_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|t| !t.is_empty());
        let mut paged = Paged {
            title,
            fonts: faces.fonts,
            pages: Vec::new(),
        };
        for ((page, setup), boxes) in pages.iter().zip(&setups).zip(furniture) {
            let [_, _, margin_bottom, _] = setup.margins;
            // Chromium puts the page area at whole px: a 0.3in (28.8px) margin starts the content at 29px. Its margin
            // boxes stay where the margins put them.
            let (margin_top, margin_left) = (setup.margins[0].round(), setup.margins[3].round());
            // The canvas strips the page shows: the repeated header, the content, the repeated footer; each as its
            // canvas band, the horizontal extent it is clipped to, and where it lands on the page.
            let header_height = page.header.map_or(0.0, |h| h.height());
            let below = margin_top + header_height + (page.to - page.from);
            let mut strips: Vec<Strip> = Vec::new();
            if let Some(h) = page.header {
                strips.push((h.y0, h.y1, Some((h.x0, h.x1)), margin_top));
            }
            strips.push((page.from, page.to, None, margin_top + header_height));
            let mut page_ops = Vec::new();
            if let Some((_, color)) = canvas {
                page_ops.push(Op::Fill {
                    path: rect_path(0.0, 0.0, setup.width as f32, setup.height as f32, 0.0),
                    even_odd: false,
                    color,
                });
            }
            page_ops.extend(boxes);
            for s in strips.iter().copied() {
                place(&mut page_ops, &ops, s, margin_left, setup.width);
            }
            // A box the page breaks inside fills the rest of the page with its background.
            let bottom = setup.height - margin_bottom;
            for &(x0, x1, color) in &page.stretch {
                if bottom > below {
                    page_ops.push(Op::Fill {
                        path: rect_path((margin_left + x0) as f32, below as f32, (x1 - x0) as f32, (bottom - below) as f32, 0.0),
                        even_odd: false,
                        color,
                    });
                }
            }
            if let Some(f) = page.footer {
                let strip = (f.y0, f.y1, Some((f.x0, f.x1)), below);
                place(&mut page_ops, &ops, strip, margin_left, setup.width);
                strips.push(strip);
            }
            // Each link on every strip it shows on, in page px.
            let mut page_links = Vec::new();
            for (rects, href, title) in &links {
                for rect in rects {
                    for &(y0, y1, x, at) in &strips {
                        let (x0, x1) = x.unwrap_or((f64::NEG_INFINITY, f64::INFINITY));
                        let shown = Rect::new(rect.x0.max(x0), rect.y0.max(y0), rect.x1.min(x1), rect.y1.min(y1));
                        if shown.width() <= 0.0 || shown.height() <= 0.0 {
                            continue;
                        }
                        let on_page = shown + kurbo::Vec2::new(margin_left, at - y0);
                        let target = match href.strip_prefix('#') {
                            Some(fragment) => {
                                let target = ids.get(fragment).and_then(|&id| document.get_node(id));
                                let Some((index, y)) = target.and_then(|t| page_of(f64::from(t.absolute_position(0.0, 0.0).y))) else {
                                    continue;
                                };
                                LinkTarget::Page(index, y)
                            }
                            None => LinkTarget::Uri(href.clone()),
                        };
                        page_links.push(PageLink {
                            rect: on_page,
                            target,
                            tooltip: title.clone().filter(|t| !t.is_empty()),
                        });
                    }
                }
            }
            paged.pages.push(DrawnPage {
                width: setup.width,
                height: setup.height,
                ops: page_ops,
                links: page_links,
            });
        }
        // An internal link to no element, as Chromium's, goes nowhere.
        for (_, href, _) in &links {
            if let Some(fragment) = href.strip_prefix('#')
                && !ids.contains_key(fragment)
            {
                self.warn(format!("link '{href}' not emitted: no element has the id '{fragment}'"));
            }
        }
        Ok(paged)
    }

    /// Draws a paginated document's pages.
    fn draw_document(&mut self, paged: &Paged) -> Result<Vec<u8>, String> {
        let metadata = Metadata {
            title: paged.title.clone(),
            ..Metadata::default()
        };
        let mut pdf = Document::new();
        pdf.set_metadata(document_info::krilla_metadata(&metadata));
        for page in &paged.pages {
            let (width, height) = (page.width as f32, page.height as f32);
            let page_size = Size::from_wh(width * PT_PER_PX, height * PT_PER_PX).ok_or("invalid page size")?;
            let (ops, links) = (&page.ops, &page.links);
            let mut out = pdf.start_page_with(PageSettings::new(page_size));
            let mut surface = out.surface();
            surface.push_transform(&Transform::from_scale(PT_PER_PX, PT_PER_PX));
            self.draw_component(&mut surface, ops, &paged.fonts, (0.0, 0.0, width, height));
            let mut failed = Ok(());
            for link in links {
                let r = link.rect;
                let Some(quad) = page_quad(&surface, r.x0 as f32, r.y0 as f32, r.width() as f32, r.height() as f32) else {
                    continue;
                };
                match &link.target {
                    LinkTarget::Page(index, y) => {
                        let to = XyzDestination::new(*index, Point::from_xy(0.0, *y as f32 * PT_PER_PX));
                        self.links.push(Annotation::new_link(
                            LinkAnnotation::new_with_quad_points(vec![quad], Target::Destination(to.into())),
                            link.tooltip.clone(),
                        ));
                    }
                    LinkTarget::Uri(href) => {
                        if failed.is_ok() {
                            let model = Link {
                                href: href.clone(),
                                tooltip: link.tooltip.clone(),
                                slide: None,
                            };
                            failed = self.add_link(&model, quad).map_err(|e| format!("<a href>: {e}"));
                        }
                    }
                }
            }
            surface.pop();
            surface.finish();
            for link in self.links.drain(..) {
                out.add_annotation(link);
            }
            out.finish();
            failed?;
        }
        let bytes = pdf.finish().map_err(|e| format!("PDF serialization failed: {e:?}"))?;
        document_info::with_custom_entries(bytes, &metadata)
    }
}

/// A band of the canvas on a page: from `y0` to `y1`, over the horizontal extent given (else the page's width), drawn
/// at the px from the top of the page given.
type Strip = (f64, f64, Option<(f64, f64)>, f64);

/// A document laid out into pages.
pub(crate) struct Paged {
    pub(crate) title: Option<String>,
    pub(crate) fonts: Vec<parley::FontData>,
    pub(crate) pages: Vec<DrawnPage>,
}

/// A page's size, display list and links, in px.
pub(crate) struct DrawnPage {
    pub(crate) width: f64,
    pub(crate) height: f64,
    pub(crate) ops: Vec<Op>,
    pub(crate) links: Vec<PageLink>,
}

/// A link's box on a page.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PageLink {
    pub(crate) rect: Rect,
    pub(crate) target: LinkTarget,
    pub(crate) tooltip: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum LinkTarget {
    Uri(String),
    /// A place on a page of the document: its index and px from its top.
    Page(usize, f64),
}

/// The ops of `ops` (under `affine`) that show in the canvas band from `y0` to `y1`: a text run by its baseline, so a
/// line shows on one page only, anything else by its bounds.
fn cull(ops: &[Op], (y0, y1): (f64, f64), affine: Affine) -> Vec<Op> {
    let mut kept = Vec::new();
    let overlaps = |rect: Rect| {
        let rect = affine.transform_rect_bbox(rect);
        rect.y1 > y0 && rect.y0 < y1
    };
    for op in ops {
        match op {
            Op::Fill { path, .. } | Op::Gradient { path, .. } => {
                if overlaps(path.bounding_box()) {
                    kept.push(op.clone());
                }
            }
            Op::Image { x, y, width, height, .. } => {
                if overlaps(Rect::new(f64::from(*x), f64::from(*y), f64::from(x + width), f64::from(y + height))) {
                    kept.push(op.clone());
                }
            }
            Op::Shadow { x, y, width, height, .. } => {
                let (x, y) = (f64::from(*x), f64::from(*y));
                if overlaps(Rect::new(x, y, x + f64::from(*width), y + f64::from(*height))) {
                    kept.push(op.clone());
                }
            }
            Op::Text(run) => {
                let baseline = affine * kurbo::Point::new(f64::from(run.x), f64::from(run.y));
                if baseline.y >= y0 && baseline.y < y1 {
                    kept.push(op.clone());
                }
            }
            Op::Clip { path, ops } => {
                if overlaps(path.bounding_box()) {
                    let ops = cull(ops, (y0, y1), affine);
                    if !ops.is_empty() {
                        kept.push(Op::Clip { path: path.clone(), ops });
                    }
                }
            }
            Op::Opacity { opacity, ops } => {
                let ops = cull(ops, (y0, y1), affine);
                if !ops.is_empty() {
                    kept.push(Op::Opacity { opacity: *opacity, ops });
                }
            }
            Op::Transform { matrix, ops } => {
                let ops = cull(ops, (y0, y1), affine * Affine::new(matrix.map(f64::from)));
                if !ops.is_empty() {
                    kept.push(Op::Transform { matrix: *matrix, ops });
                }
            }
        }
    }
    kept
}

/// Adds to `page` the canvas band from `y0` to `y1` (over `x` only, else the page's width), drawn at `at` px from the
/// top of the page and clipped to its band.
fn place(page: &mut Vec<Op>, ops: &[Op], (y0, y1, x, at): Strip, margin_left: f64, width: f64) {
    let ops = cull(ops, (y0, y1), Affine::IDENTITY);
    if ops.is_empty() || y1 <= y0 {
        return;
    }
    let (x0, x1) = x.map_or((0.0, width), |(x0, x1)| (margin_left + x0, margin_left + x1));
    page.push(Op::Clip {
        path: rect_path(x0 as f32, at as f32, (x1 - x0) as f32, (y1 - y0) as f32, 0.0),
        ops: vec![Op::Transform {
            matrix: [1.0, 0.0, 0.0, 1.0, margin_left as f32, (at - y0) as f32],
            ops,
        }],
    });
}

/// A fragmentation property of `styles` as written, lower case (`css::RENAMED`), or `None` when unset.
fn property(styles: &ComputedValues, name: &str) -> Option<String> {
    let value = styles.custom_properties().get_for_cssom(&style::Atom::from(name))?;
    Some(value.as_universal()?.css.trim().to_ascii_lowercase())
}

/// A box's `break-before` or `break-after`: the break it forces, and whether it avoids one.
fn side_break(styles: &ComputedValues, name: &str) -> (bool, bool) {
    match property(styles, name).as_deref() {
        Some("page" | "always" | "left" | "right" | "recto" | "verso") => (true, false),
        Some("avoid" | "avoid-page") => (false, true),
        _ => (false, false),
    }
}

/// The break `break-before` (`after` false) or `break-after` of `id` and of its first (last) in-flow descendants
/// forces at its edge, which they share (CSS Fragmentation 3 §3.1), and whether the box itself avoids one there.
fn edge_break(walk: &Walk, id: NodeId, after: bool) -> Result<(bool, bool), String> {
    let name = if after { "pdflapas-break-after" } else { "pdflapas-break-before" };
    let mut at = Some(id);
    let mut own_avoid = false;
    let mut first = true;
    while let Some(id) = at {
        let node = walk.node(id)?;
        let Some(styles) = node.primary_styles() else { break };
        let (forced, avoid) = side_break(&styles, name);
        if first {
            own_avoid = avoid;
            first = false;
        }
        if forced {
            return Ok((forced, own_avoid));
        }
        if !breakable_block(&styles) {
            break;
        }
        let kids = in_flow(walk, id)?;
        at = if after { kids.last().copied() } else { kids.first().copied() };
    }
    Ok((false, own_avoid))
}

/// Whether a box with `styles` fragments by its children: a block container in normal flow. A flex or grid container,
/// a transformed box and a replaced element are monolithic.
// shortcut: flex and grid containers and table cells are not broken inside, a row or item taller than a page is cut;
// break them by their lines and items if documents need it.
fn breakable_block(styles: &ComputedValues) -> bool {
    let b = styles.get_box();
    matches!(b.display.inside(), DisplayInside::Flow | DisplayInside::FlowRoot)
        && b.display.outside() == style::values::specified::box_::DisplayOutside::Block
        && b.transform.0.is_empty()
}

/// The children of `id` in normal flow, as Blitz lays them out (anonymous blocks included): no float.
fn in_flow(walk: &Walk, id: NodeId) -> Result<Vec<NodeId>, String> {
    let node = walk.node(id)?;
    let children: Vec<NodeId> = node.layout_children.borrow().as_deref().map(<[NodeId]>::to_vec).unwrap_or_default();
    let mut kept = Vec::new();
    for child in children {
        let Some(styles) = walk.node(child)?.primary_styles() else { continue };
        let b = styles.get_box();
        if b.display.is_none()
            || b.float != style::computed_values::float::T::None
            || matches!(
                b.position,
                style::computed_values::position::T::Absolute | style::computed_values::position::T::Fixed
            )
        {
            continue;
        }
        kept.push(child);
    }
    Ok(kept)
}

/// Adds to `breaks` the places the box `id` breaks inside: between its block children, between its lines, between
/// its table rows and in its empty end. `avoid` counts the `break-inside: avoid` boxes around it; `stretch` holds their
/// background colours.
fn collect(walk: &Walk, id: NodeId, avoid: u32, page: f64, stretch: &mut Vec<(f64, f64, Rgba)>, breaks: &mut Vec<Break>) -> Result<(), String> {
    let node = walk.node(id)?;
    let Some(styles) = node.primary_styles() else { return Ok(()) };
    if styles.get_box().display.is_none() || (id != walk.document.root_element().id && !breakable_block(&styles)) {
        if let Some(SpecialElementData::TableRoot(_)) = node.element_data().map(|e| &e.special_data) {
            return table(walk, id, avoid, page, stretch, breaks);
        }
        return Ok(());
    }
    let avoid = avoid + u32::from(matches!(property(&styles, "pdflapas-break-inside").as_deref(), Some("avoid" | "avoid-page")));
    let p = node.absolute_position(0.0, 0.0);
    let layout = node.final_layout();
    let background = styles.get_background();
    let color = rgba(&background.background_color.resolve_to_absolute(&styles.clone_color()));
    let pushed = color.3 > 0.0 && walk.canvas != Some(id);
    if pushed {
        stretch.push((f64::from(p.x), f64::from(p.x + layout.size.width), color));
    }
    let content_top = f64::from(p.y + layout.border.top + layout.padding.top);
    let content_bottom = f64::from(p.y + layout.size.height - layout.border.bottom - layout.padding.bottom);
    let mut last = content_top;
    if let Some((text, (_, y))) = walk.inline_layout(id, (f64::from(p.x), f64::from(p.y)))? {
        let count = |name: &str| {
            property(&styles, name)
                .and_then(|v| v.parse::<usize>().ok())
                .filter(|n| *n > 0)
                .unwrap_or(DEFAULT_ORPHANS_WIDOWS)
        };
        let (orphans, widows) = (count("pdflapas-orphans"), count("pdflapas-widows"));
        let lines: Vec<(f64, f64)> = text
            .layout
            .lines()
            .map(|line| {
                let m = line.metrics();
                (y + f64::from(m.block_min_coord), y + f64::from(m.block_max_coord))
            })
            .collect();
        let mut previous: Option<f64> = None;
        for (index, &(top, bottom)) in lines.iter().enumerate() {
            if let Some(end) = previous {
                let against = index < orphans || lines.len() - index < widows;
                breaks.push(Break {
                    avoid: avoid + u32::from(against),
                    stretch: stretch.clone(),
                    ..Break::at(end, top.max(end))
                });
            }
            previous = Some(bottom);
        }
        last = last.max(previous.unwrap_or(last));
    } else {
        let kids = in_flow(walk, id)?;
        let mut previous: Option<(NodeId, f64)> = None;
        for &kid in &kids {
            let kid_node = walk.node(kid)?;
            let kid_layout = kid_node.final_layout();
            let top = f64::from(kid_node.absolute_position(0.0, 0.0).y);
            let bottom = top + f64::from(kid_layout.size.height);
            if let Some((before, end)) = previous {
                let (after_forced, after_avoid) = edge_break(walk, before, true)?;
                let (before_forced, before_avoid) = edge_break(walk, kid, false)?;
                let forced = before_forced || after_forced;
                // A forced break keeps the next box's top margin, an unforced one truncates it.
                let start = if !forced { top } else { (top - f64::from(kid_layout.margin.top)).max(end) };
                breaks.push(Break {
                    forced,
                    avoid: avoid + u32::from(after_avoid) + u32::from(before_avoid),
                    stretch: stretch.clone(),
                    ..Break::at(end, start.max(end))
                });
            }
            collect(walk, kid, avoid, page, stretch, breaks)?;
            previous = Some((kid, bottom));
            // The last box's bottom margin is no empty end: an auto height ends there.
            last = last.max(bottom + f64::from(kid_layout.margin.bottom));
        }
    }
    // The empty end of a box taller than its content (a `height` or `min-height`) breaks anywhere.
    if content_bottom > last + 0.5 {
        breaks.push(Break {
            span_to: content_bottom,
            avoid,
            stretch: stretch.clone(),
            ..Break::at(last, last)
        });
    }
    if pushed {
        stretch.pop();
    }
    Ok(())
}

/// Adds to `breaks` the places the table `id` breaks: between its rows, each page after the first repeating its
/// header rows and each but the last its footer rows (when they take at most half the page together).
fn table(walk: &Walk, id: NodeId, avoid: u32, page: f64, stretch: &mut Vec<(f64, f64, Rgba)>, breaks: &mut Vec<Break>) -> Result<(), String> {
    let node = walk.node(id)?;
    let Some(SpecialElementData::TableRoot(table)) = node.element_data().map(|e| &e.special_data) else {
        return Ok(());
    };
    let Some(styles) = node.primary_styles() else { return Ok(()) };
    let avoid = avoid + u32::from(matches!(property(&styles, "pdflapas-break-inside").as_deref(), Some("avoid" | "avoid-page")));
    let p = node.absolute_position(0.0, 0.0);
    let (x0, x1) = (f64::from(p.x), f64::from(p.x + node.final_layout().size.width));
    let background = styles.get_background();
    let color = rgba(&background.background_color.resolve_to_absolute(&styles.clone_color()));
    let pushed = color.3 > 0.0;
    if pushed {
        stretch.push((x0, x1, color));
    }
    // Each row's extent, from the cells that start and end in it; and the rows a cell spans across.
    let rows = table.rows.len();
    let mut tops = vec![f64::INFINITY; rows];
    let mut bottoms = vec![f64::NEG_INFINITY; rows];
    let mut spanned = vec![false; rows];
    for cell in &table.cells {
        let cell_node = walk.node(cell.node_id)?;
        let top = f64::from(cell_node.absolute_position(0.0, 0.0).y);
        let bottom = top + f64::from(cell_node.final_layout().size.height);
        let (first, last) = (usize::from(cell.row), usize::from(cell.row) + usize::from(cell.rowspan.max(1)) - 1);
        if let Some(t) = tops.get_mut(first) {
            *t = t.min(top);
        }
        if let Some(b) = bottoms.get_mut(last) {
            *b = b.max(bottom);
        }
        for row in first + 1..=last {
            if let Some(s) = spanned.get_mut(row) {
                *s = true;
            }
        }
    }
    // The header and footer row groups' extents.
    let group_of = |group: Option<NodeId>, kind: DisplayInside| -> bool {
        group
            .and_then(|g| walk.node(g).ok())
            .and_then(|g| g.primary_styles())
            .is_some_and(|s| s.get_box().display.inside() == kind)
    };
    let mut header: Option<Rect> = None;
    let mut footer: Option<Rect> = None;
    for (index, row) in table.rows.iter().enumerate() {
        let (Some(&top), Some(&bottom)) = (tops.get(index), bottoms.get(index)) else {
            continue;
        };
        if !(top.is_finite() && bottom.is_finite()) {
            continue;
        }
        let band = Rect::new(x0, top, x1, bottom);
        if group_of(row.group, DisplayInside::TableHeaderGroup) {
            header = Some(header.map_or(band, |h| h.union(band)));
        } else if group_of(row.group, DisplayInside::TableFooterGroup) {
            footer = Some(footer.map_or(band, |f| f.union(band)));
        }
    }
    // The header runs down to the first body row and the footer up from the last, so a page shows them joined to its
    // rows as the table is: a collapsed border shared with a body row keeps its width, border-spacing its gap.
    let mut body = (f64::INFINITY, f64::NEG_INFINITY);
    for (index, row) in table.rows.iter().enumerate() {
        if group_of(row.group, DisplayInside::TableHeaderGroup) || group_of(row.group, DisplayInside::TableFooterGroup) {
            continue;
        }
        if let (Some(&top), Some(&bottom)) = (tops.get(index), bottoms.get(index))
            && top.is_finite()
            && bottom.is_finite()
        {
            body = (body.0.min(top), body.1.max(bottom));
        }
    }
    if body.0.is_finite() {
        header = header.map(|h| Rect::new(h.x0, h.y0, h.x1, body.0.max(h.y0)));
        footer = footer.map(|f| Rect::new(f.x0, body.1.min(f.y1), f.x1, f.y1));
    }
    if header.map_or(0.0, |h| h.height()) + footer.map_or(0.0, |f| f.height()) > MAX_REPEATED_SHARE * page {
        (header, footer) = (None, None);
    }
    let mut previous: Option<(usize, f64)> = None;
    for (index, row) in table.rows.iter().enumerate() {
        if group_of(row.group, DisplayInside::TableHeaderGroup) || group_of(row.group, DisplayInside::TableFooterGroup) {
            continue;
        }
        let (Some(&top), Some(&bottom)) = (tops.get(index), bottoms.get(index)) else {
            continue;
        };
        if !(top.is_finite() && bottom.is_finite()) {
            continue;
        }
        if let Some((before, end)) = previous {
            let row_styles = |i: usize| table.rows.get(i).and_then(|r| walk.node(r.node_id).ok()).and_then(|n| n.primary_styles());
            let (after_forced, after_avoid) = row_styles(before).map_or((false, false), |s| side_break(&s, "pdflapas-break-after"));
            let (before_forced, before_avoid) = row_styles(index).map_or((false, false), |s| side_break(&s, "pdflapas-break-before"));
            let forced = before_forced || after_forced;
            let against = u32::from(after_avoid) + u32::from(before_avoid) + u32::from(spanned.get(index).copied().unwrap_or(false));
            breaks.push(Break {
                forced,
                avoid: avoid + against,
                header,
                footer,
                stretch: stretch.clone(),
                // A collapsed border shared by the two rows shows on both pages, as in Chromium.
                ..Break::at(end, top)
            });
        }
        previous = Some((index, bottom));
    }
    if pushed {
        stretch.pop();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{DrawnPage, LinkTarget, Paged, Rgba};
    use crate::Renderer;
    use crate::display_list::Op;
    use crate::tests::liberation_sans;
    use kurbo::Shape;

    /// `body` lays out on 4in x 3in pages (384 x 288 px) unless `css` sets the page, with Liberation Sans.
    fn paginate(css: &str, body: &str) -> Result<Paged, String> {
        let mut r = Renderer::new();
        if let Some(font) = liberation_sans() {
            r.add_font(font);
        }
        let html = format!(
            "<!DOCTYPE html><html><head><title> Paged  test </title><style>body {{ margin: 0; font: 20px/20px Arial }} a {{ text-decoration: none }} {css}</style></head><body>{body}</body></html>"
        );
        r.paginate(&html, (4.0, 3.0))
    }

    /// Each page's text, its runs joined by spaces.
    fn texts(paged: &Paged) -> Vec<String> {
        fn walk(ops: &[Op], out: &mut Vec<String>) {
            for op in ops {
                match op {
                    Op::Text(run) => out.push(run.text.trim().to_owned()),
                    Op::Clip { ops, .. } | Op::Opacity { ops, .. } | Op::Transform { ops, .. } => walk(ops, out),
                    _ => {}
                }
            }
        }
        let mut pages = Vec::new();
        for page in &paged.pages {
            let mut runs = Vec::new();
            walk(&page.ops, &mut runs);
            runs.retain(|r| !r.is_empty());
            pages.push(runs.join(" "));
        }
        pages
    }

    /// A one-line block per name, `height` px tall. (A block whose `height` leaves an empty end breaks in it.)
    fn blocks(names: &[&str], height: u32) -> String {
        let mut out = String::new();
        for name in names {
            out += &format!("<div class=\"{name}\" style=\"line-height: {height}px\">{name}</div>");
        }
        out
    }

    #[test]
    fn breaks_between_blocks_and_cuts_a_box_taller_than_the_page() {
        let paged = paginate("", &blocks(&["A", "B", "C", "D", "E"], 100)).unwrap();
        assert_eq!(
            (paged.pages[0].width, paged.pages[0].height, paged.title.as_deref()),
            (384.0, 288.0, Some("Paged test"))
        );
        assert_eq!(texts(&paged), ["A B", "C D", "E"]);
        // An empty box taller than three pages is cut where each page ends.
        let tall = paginate("", "<div>top</div><div style=\"height: 700px; background: #eee\"></div><div>end</div>").unwrap();
        assert_eq!(texts(&tall), ["top", "", "end"]);
        // A margin at an unforced break is truncated.
        let margins = paginate("div { margin: 30px 0 }", &blocks(&["A", "B", "C"], 100)).unwrap();
        assert_eq!(texts(&margins), ["A B", "C"]);
    }

    #[test]
    fn honours_break_properties_and_their_aliases() {
        let names = ["A", "B", "C"];
        for (css, expected) in [
            (".B { break-before: page }", vec!["A", "B C"]),
            (".A { page-break-after: always }", vec!["A", "B C"]),
            (".B { page-break-before: always }", vec!["A", "B C"]),
            // As Chromium prints them: a page break, and no blank page.
            (".A { break-after: right }", vec!["A", "B C"]),
            (".B { break-before: verso }", vec!["A", "B C"]),
        ] {
            let paged = paginate(css, &blocks(&names, 80)).unwrap();
            assert_eq!(texts(&paged), expected, "{css}");
        }
        // A box that avoids breaks inside goes whole to the next page.
        let lines = format!("{}<div class=\"C\">c1<br>c2<br>c3<br>c4<br>c5</div>", blocks(&["A", "B"], 100));
        assert_eq!(texts(&paginate("", &lines).unwrap()), ["A B c1 c2 c3", "c4 c5"]);
        assert_eq!(texts(&paginate(".C { break-inside: avoid }", &lines).unwrap()), ["A B", "c1 c2 c3 c4 c5"]);
        // break-before on a first child is the parent's; avoid wins over the latest break.
        let nested = paginate(".inner { break-before: page }", "<div>A</div><div><div class=\"inner\">B</div></div>").unwrap();
        assert_eq!(texts(&nested), ["A", "B"]);
        let avoided = paginate(".B { page-break-after: avoid }", &blocks(&["A", "B", "C", "D"], 100)).unwrap();
        assert_eq!(texts(&avoided), ["A", "B C", "D"]);
        // Not inherited: only the box itself forces the break.
        let own = paginate(
            ".outer { break-before: page }",
            "<div>A</div><div class=\"outer\"><div>B</div><div>C</div></div>",
        )
        .unwrap();
        assert_eq!(texts(&own), ["A", "B C"]);
    }

    /// Each page's fills of `color`: their top and height.
    fn fills(paged: &Paged, color: Rgba) -> Vec<Vec<(f64, f64)>> {
        fn walk(ops: &[Op], color: Rgba, out: &mut Vec<(f64, f64)>) {
            for op in ops {
                match op {
                    Op::Fill { path, color: c, .. } if *c == color => {
                        let b = path.bounding_box();
                        out.push((b.y0, b.height()));
                    }
                    Op::Clip { ops, .. } | Op::Opacity { ops, .. } | Op::Transform { ops, .. } => walk(ops, color, out),
                    _ => {}
                }
            }
        }
        let mut pages = Vec::new();
        for page in &paged.pages {
            let mut out = Vec::new();
            walk(&page.ops, color, &mut out);
            pages.push(out);
        }
        pages
    }

    #[test]
    fn keeps_markers_and_decorations_with_their_lines_and_floats_whole() {
        let red = Rgba(255, 0, 0, 1.0);
        // 20 items of 20 px: 14 a page. Each number goes with its item's line.
        let items: String = (1..=20).map(|i| format!("<li>i{i}</li>")).collect();
        let paged = paginate("ol { margin: 0 }", &format!("<ol>{items}</ol>")).unwrap();
        let pages = texts(&paged);
        assert_eq!(pages.len(), 2, "{pages:?}");
        for page in &pages {
            let words: Vec<&str> = page.split(' ').collect();
            for word in &words {
                if let Some(n) = word.strip_prefix('i') {
                    assert!(words.contains(&format!("{n}.").as_str()), "{word} without its number: {page}");
                }
            }
        }
        // A bullet per item on each page.
        let bullets = paginate("ul { margin: 0; color: red }", &format!("<ul>{items}</ul>")).unwrap();
        let counts: Vec<usize> = fills(&bullets, red).iter().map(Vec::len).collect();
        let lines: Vec<usize> = texts(&bullets).iter().map(|p| p.split(' ').count()).collect();
        assert_eq!(counts, lines);

        // An underlined link broken across pages: each page underlines its own lines.
        let link = format!(
            "<div style=\"height: 200px\"></div><p style=\"margin: 0; width: 50px\"><a href=\"https://example.com/\" style=\"text-decoration: underline red\">{}</a></p>",
            "link ".repeat(6)
        );
        let paged = paginate("", &link).unwrap();
        let lines: Vec<usize> = texts(&paged).iter().map(|p| p.split(' ').filter(|w| *w == "link").count()).collect();
        let underlines: Vec<usize> = fills(&paged, red).iter().map(Vec::len).collect();
        assert_eq!(lines.len(), 2, "{lines:?}");
        assert_eq!(underlines, lines);

        // A float beside lines a page end would cut goes whole to the next page with them; one taller than a page is cut.
        let lines: String = (1..=8).map(|i| format!("l{i}<br>")).collect();
        let float = |height: u32| {
            format!("<div style=\"height: 200px\"></div><div><div style=\"float: left; width: 50px; height: {height}px; background: red\"></div>{lines}</div>")
        };
        let paged = paginate("", &float(150)).unwrap();
        assert_eq!(texts(&paged)[0], "", "{:?}", texts(&paged));
        assert_eq!(fills(&paged, red).iter().map(Vec::len).collect::<Vec<_>>(), [0, 1]);
        let paged = paginate("", &float(400)).unwrap();
        assert!(fills(&paged, red)[0].len() == 1 && texts(&paged)[0].contains("l1"), "{:?}", texts(&paged));
    }

    #[test]
    fn honours_orphans_and_widows() {
        let lines = "<p style=\"margin: 0\">one<br>two<br>three<br>four<br>five</p>";
        // A 250 px spacer leaves room for one line: the default orphans (2) push the paragraph.
        let spacer = |height: u32| format!("<div style=\"height: {height}px\"></div>{lines}");
        assert_eq!(texts(&paginate("", &spacer(250)).unwrap()), ["", "one two three four five"]);
        assert_eq!(texts(&paginate("p { orphans: 1 }", &spacer(250)).unwrap()), ["one", "two three four five"]);
        // A 200 px spacer leaves room for four lines: the default widows (2) take one back.
        assert_eq!(texts(&paginate("", &spacer(200)).unwrap()), ["one two three", "four five"]);
        assert_eq!(texts(&paginate("p { widows: 1 }", &spacer(200)).unwrap()), ["one two three four", "five"]);
        assert_eq!(texts(&paginate("p { widows: 3 }", &spacer(200)).unwrap()), ["one two", "three four five"]);
        // Orphans and widows that five lines cannot both meet push the paragraph whole.
        assert_eq!(texts(&paginate("p { widows: 4 }", &spacer(200)).unwrap()), ["", "one two three four five"]);
    }

    #[test]
    fn repeats_table_headers_and_footers_on_each_page() {
        let mut rows = String::new();
        for row in 0..8 {
            rows += &format!("<tr><td>R{row}</td></tr>");
        }
        let table = format!(
            "<table style=\"border-spacing: 0\"><thead><tr><td>Head</td></tr></thead><tbody>{rows}</tbody><tfoot><tr><td>Foot</td></tr></tfoot></table>"
        );
        let paged = paginate("td { height: 50px; padding: 0 }", &table).unwrap();
        let pages = texts(&paged);
        assert!(pages.len() >= 2, "{pages:?}");
        for page in &pages {
            assert!(page.starts_with("Head") && page.ends_with("Foot"), "{pages:?}");
        }
        let mut seen = Vec::new();
        for page in &pages {
            for word in page.split(' ') {
                if word.starts_with('R') {
                    seen.push(word.to_owned());
                }
            }
        }
        assert_eq!(seen, (0..8).map(|r| format!("R{r}")).collect::<Vec<_>>(), "each row once: {pages:?}");
    }

    #[test]
    fn reads_the_page_size_and_margins() {
        let paged = paginate("@page { size: 5in 4in; margin: 0.5in 1in }", &blocks(&["A", "B", "C", "D"], 100)).unwrap();
        assert_eq!((paged.pages[0].width, paged.pages[0].height), (480.0, 384.0));
        // 288 px of content height a page, from 48 px down and 96 px in.
        assert_eq!(texts(&paged), ["A B", "C D"]);
        let Some(DrawnPage { ops, .. }) = paged.pages.first() else {
            panic!("no page")
        };
        let Some(Op::Clip { ops, .. }) = ops.first() else { panic!("{ops:?}") };
        let Some(Op::Transform { matrix, .. }) = ops.first() else { panic!("{ops:?}") };
        assert_eq!((matrix[4], matrix[5]), (96.0, 48.0));
        let landscape = paginate("@page { size: A5 landscape }", "x").unwrap();
        assert!((landscape.pages[0].width - 793.7).abs() < 0.01 && (landscape.pages[0].height - 559.37).abs() < 0.01);
        let error = paginate("@page chapter { margin: 1in }", "x").err().unwrap_or_default();
        assert!(error.contains("'@page chapter' (a named page)"), "{error}");
    }

    /// Each text run of `ops` drawn at `at`: its text, left and right ends and baseline, in page px.
    fn runs(ops: &[Op], at: (f32, f32), out: &mut Vec<(String, f32, f32, f32)>) {
        for op in ops {
            match op {
                Op::Text(run) => {
                    let x = at.0 + run.x;
                    let width: f32 = run.glyphs.iter().map(|g| g.advance).sum();
                    out.push((run.text.trim().to_owned(), x, x + width, at.1 + run.y));
                }
                Op::Transform { matrix, ops } => runs(ops, (at.0 + matrix[4], at.1 + matrix[5]), out),
                Op::Clip { ops, .. } | Op::Opacity { ops, .. } => runs(ops, at, out),
                _ => {}
            }
        }
    }

    /// The run of page `page` whose text is `text`.
    fn run(paged: &Paged, page: usize, text: &str) -> (String, f32, f32, f32) {
        let mut out = Vec::new();
        runs(&paged.pages[page].ops, (0.0, 0.0), &mut out);
        out.into_iter()
            .find(|r| r.0 == text)
            .unwrap_or_else(|| panic!("no run '{text}' on page {}", page + 1))
    }

    #[test]
    fn gives_first_left_and_right_pages_their_own_box() {
        // The first page is a right page: :first adds its top margin to :right's sides. Every content area is
        // 324 px wide.
        let css = "@page :first { margin-top: 96px } @page :left { margin: 0 40px 0 20px } @page :right { margin: 0 20px 0 40px }";
        let paged = paginate(css, &blocks(&["A", "B", "C", "D", "E"], 100)).unwrap();
        assert_eq!(texts(&paged), ["A", "B C", "D E"]);
        let offsets: Vec<(f32, f32)> = paged
            .pages
            .iter()
            .map(|p| match p.ops.first() {
                Some(Op::Clip { ops, .. }) => match ops.first() {
                    Some(Op::Transform { matrix, .. }) => (matrix[4], matrix[5]),
                    _ => panic!("{ops:?}"),
                },
                other => panic!("{other:?}"),
            })
            .collect();
        // The canvas from 0, 100 and 300 px down, at each page's top left content corner.
        assert_eq!(offsets, [(40.0, 96.0), (20.0, -100.0), (40.0, -300.0)]);
        // As Chromium, the content starts at whole px: 28.8 and 43.2 px margins put it at 29, 43.
        let fractional = paginate("@page { margin: 43.2px 0 0 28.8px }", "x").unwrap();
        assert!(
            matches!(fractional.pages[0].ops.first(), Some(Op::Clip { ops, .. }) if matches!(ops.first(), Some(Op::Transform { matrix, .. }) if (matrix[4], matrix[5]) == (29.0, 43.0))),
            "{:?}",
            fractional.pages[0].ops.first()
        );
        // A size of its own for the first page.
        let one = paginate("@page :first { size: 5in 3in }", "x").unwrap();
        assert_eq!((one.pages[0].width, one.pages[0].height), (480.0, 288.0));
        // The canvas is laid out at one width: a page of another fails.
        let error = paginate("@page :first { size: 5in 3in }", &blocks(&["A", "B", "C", "D"], 100))
            .err()
            .unwrap_or_default();
        assert!(error.contains("give page 2 a content area 384 px wide and page 1 one 480 px wide"), "{error}");
    }

    #[test]
    fn draws_margin_boxes_where_css_paged_media_puts_them() {
        let css = "@page { margin: 40px; @top-left { content: 'Left' } @top-center { content: 'Mid' } @top-right { content: 'Right' } @bottom-center { content: 'Page ' counter(page) ' of ' counter(pages) } @left-middle { content: 'LM' } @top-left-corner { content: 'C' } }";
        let paged = paginate(css, &blocks(&["A", "B", "C"], 100)).unwrap();
        assert_eq!(texts(&paged).len(), 2);
        let near = |a: f32, b: f32| (a - b).abs() < 0.5;
        // The side boxes take their alignment: left, centred, right; in the middle of the 40 px margin.
        let left = run(&paged, 0, "Left");
        assert!(near(left.1, 40.0) && left.3 > 20.0 && left.3 < 40.0, "{left:?}");
        let mid = run(&paged, 0, "Mid");
        assert!(near((mid.1 + mid.2) / 2.0, 192.0), "{mid:?}");
        assert!(near(run(&paged, 0, "Right").2, 344.0));
        // A corner box aligns right; a left box centres both ways.
        assert!(near(run(&paged, 0, "C").2, 40.0));
        let lm = run(&paged, 0, "LM");
        assert!(near((lm.1 + lm.2) / 2.0, 20.0) && lm.3 > 144.0 && lm.3 < 164.0, "{lm:?}");
        for (page, text) in [(0, "Page 1 of 2"), (1, "Page 2 of 2")] {
            let footer = run(&paged, page, text);
            assert!(near((footer.1 + footer.2) / 2.0, 192.0) && footer.3 > 248.0, "{footer:?}");
        }
    }

    #[test]
    fn sizes_the_side_boxes_from_their_content() {
        // A long top-left and a short top-right share the 304 px side by their content (CSS Paged Media 3 §5.3.2):
        // the left box takes more than half, so its text does not wrap where it would in half the side.
        let words = "alpha bravo charlie delta echo foxtrot";
        let css = format!("html {{ font: 14px Arial }} @page {{ margin: 40px; @top-left {{ content: '{words}' }} @top-right {{ content: 'golf' }} }}");
        let paged = paginate(&css, "x").unwrap();
        let mut out = Vec::new();
        runs(&paged.pages[0].ops, (0.0, 0.0), &mut out);
        let line = out.iter().find(|r| r.0.starts_with("alpha")).unwrap_or_else(|| panic!("{out:?}"));
        assert_eq!(line.0, words, "{out:?}");
        assert!(line.2 > 192.0, "wider than half the side: {line:?}");
        assert!((run(&paged, 0, "golf").2 - 344.0).abs() < 0.5);
    }

    #[test]
    fn counts_pages_as_chromium_does() {
        // A reset page shows its value, and the next pages count on from the page before it; :first adds 3.
        let css = "@page { margin: 0 0 40px; @bottom-center { content: counter(page) } } @page :left { counter-reset: page 7 } @page :first { counter-increment: page 3 }";
        let body = "<div>A</div><div style=\"break-before: page\">B</div><div style=\"break-before: page\">C</div><div style=\"break-before: page\">D</div>";
        let paged = paginate(css, body).unwrap();
        assert_eq!(texts(&paged), ["3 A", "7 B", "4 C", "7 D"]);
    }

    #[test]
    fn styles_margin_boxes_from_the_page_context_and_their_own_rules() {
        let css = "html { color: rgb(0, 128, 0) } @page { margin: 40px; font-size: 12px; @top-center { content: 'Head'; color: rgb(0, 0, 255); text-align: left; vertical-align: top; background: rgb(255, 255, 0); border: 2px solid rgb(255, 0, 0) } @bottom-center { content: 'Foot' } }";
        let paged = paginate(css, "x").unwrap();
        let ops = &paged.pages[0].ops;
        let fills: Vec<_> = ops
            .iter()
            .filter_map(|op| match op {
                Op::Fill { path, color, .. } => Some((kurbo::Shape::bounding_box(path), *color)),
                _ => None,
            })
            .collect();
        let yellow = fills
            .iter()
            .find(|(_, c)| (c.0, c.1, c.2) == (255, 255, 0))
            .unwrap_or_else(|| panic!("{fills:?}"));
        assert_eq!(yellow.0, kurbo::Rect::new(40.0, 0.0, 344.0, 40.0), "the box's background fills its border box");
        assert!(fills.iter().any(|(_, c)| (c.0, c.1, c.2) == (255, 0, 0)), "{fills:?}");
        let mut out = Vec::new();
        runs(ops, (0.0, 0.0), &mut out);
        let find = |text: &str| -> super::super::display_list::TextRun {
            fn find_in(ops: &[Op], text: &str) -> Option<super::super::display_list::TextRun> {
                for op in ops {
                    match op {
                        Op::Text(run) if run.text.trim() == text => return Some(run.clone()),
                        Op::Clip { ops, .. } | Op::Opacity { ops, .. } | Op::Transform { ops, .. } => {
                            if let Some(run) = find_in(ops, text) {
                                return Some(run);
                            }
                        }
                        _ => {}
                    }
                }
                None
            }
            find_in(ops, text).unwrap_or_else(|| panic!("no run '{text}'"))
        };
        let head = find("Head");
        assert_eq!((head.size, (head.color.0, head.color.1, head.color.2)), (12.0, (0, 0, 255)));
        // Left in its 2 px border, at the top of the box.
        let placed = run(&paged, 0, "Head");
        assert!((placed.1 - 42.0).abs() < 0.5 && placed.3 < 20.0, "{placed:?}");
        // The page context's size, the root's colour.
        let foot = find("Foot");
        assert_eq!((foot.size, (foot.color.0, foot.color.1, foot.color.2)), (12.0, (0, 128, 0)));
        let error = paginate("@page { margin: 40px; @top-center { content: 'x'; border: 2px groove red } }", "x")
            .err()
            .unwrap_or_default();
        assert!(error.starts_with("the page margin box '@top-center': "), "{error}");
    }

    #[test]
    fn writes_margin_box_text_a_pdf_reader_extracts() {
        let mut r = Renderer::new();
        let Some(font) = liberation_sans() else { return };
        r.add_font(font);
        let html = "<!DOCTYPE html><html><head><style>html { font: 14px Arial } body { margin: 0 } @page { size: 4in 3in; margin: 40px; @bottom-center { content: 'Page ' counter(page) ' of ' counter(pages) } @top-right { content: 'Lorem ipsum' } }</style></head><body><p>First</p><p style=\"break-before: page\">Second</p></body></html>";
        let pdf = r.render_document(html, (4.0, 3.0)).unwrap();
        // pdftotext (poppler) reads the PDF from stdin; without it there is nothing to check here.
        let Ok(mut child) = std::process::Command::new("pdftotext")
            .args(["-", "-"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
        else {
            return;
        };
        if let Some(mut stdin) = child.stdin.take() {
            std::io::Write::write_all(&mut stdin, &pdf).unwrap();
        }
        let output = child.wait_with_output().unwrap();
        let text = String::from_utf8_lossy(&output.stdout);
        let pages: Vec<Vec<&str>> = text
            .split('\u{c}')
            .map(|p| p.split_whitespace().collect())
            .filter(|p: &Vec<&str>| !p.is_empty())
            .collect();
        assert_eq!(
            pages,
            [
                ["Lorem", "ipsum", "First", "Page", "1", "of", "2"],
                ["Lorem", "ipsum", "Second", "Page", "2", "of", "2"]
            ],
            "{text}"
        );
    }

    #[test]
    fn links_every_fragment_and_internal_anchors_to_their_page() {
        let body = "<a href=\"https://example.com/\" style=\"display: block; height: 400px\">long</a><a href=\"#end\">to end</a><div style=\"height: 200px\"></div><h2 id=\"end\" style=\"margin: 0\">End</h2>";
        let paged = paginate("", body).unwrap();
        let links: Vec<Vec<_>> = paged.pages.iter().map(|p| p.links.clone()).collect();
        assert_eq!(links.len(), 3, "{links:?}");
        // The 400 px block link shows on the first two pages, cut at the break.
        let uri = |page: &Vec<super::PageLink>| {
            page.iter()
                .filter(|l| l.target == LinkTarget::Uri("https://example.com/".into()))
                .map(|l| l.rect)
                .collect::<Vec<_>>()
        };
        let (first, second) = (uri(&links[0]), uri(&links[1]));
        assert_eq!((first.len(), second.len()), (1, 1), "{links:?}");
        assert_eq!((first[0].y0, first[0].y1, second[0].y0, second[0].y1), (0.0, 288.0, 0.0, 112.0));
        // The anchor goes to the page and place of the heading: 400 + 20 + 200 px, on the third page at 44 px.
        let internal: Vec<_> = links.iter().flatten().filter(|l| matches!(l.target, LinkTarget::Page(..))).collect();
        assert_eq!(internal.len(), 1, "{links:?}");
        assert_eq!(internal[0].target, LinkTarget::Page(2, 44.0));
    }

    #[test]
    fn refuses_what_it_does_not_draw_and_renders_a_pdf() {
        let mut r = Renderer::new();
        let error = r.render_document("<div style=\"position: fixed\">x</div>", (4.0, 3.0)).unwrap_err();
        assert!(error.starts_with("HTML document: CSS property 'position: fixed' on <div>"), "{error}");
        let error = r
            .render_document("<ul><li style=\"list-style-type: georgian\">x</li></ul>", (4.0, 3.0))
            .unwrap_err();
        assert!(error.contains("render this document with Puppeteer"), "{error}");
        let deep = format!("{}{}", "<div>".repeat(300), "</div>".repeat(300));
        assert_eq!(
            r.render_document(&deep, (4.0, 3.0)).unwrap_err(),
            "HTML document: elements nest deeper than 256 levels"
        );
        let long = r.render_document("<div style=\"height: 10000000px\"></div>", (4.0, 3.0)).unwrap_err();
        assert_eq!(long, "HTML document: it lays out to more than the 10000 pages the WASM renderer draws");
        let pdf = r.render_document("<p>hello</p>", (4.0, 3.0)).unwrap();
        assert!(pdf.starts_with(b"%PDF"));
        assert!(r.render_document("x", (0.0, 3.0)).is_err());
    }
}
