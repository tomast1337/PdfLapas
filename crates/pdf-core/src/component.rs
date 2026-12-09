//! Lays out `.slide-component` markup with Blitz (html5ever, Stylo, Taffy and parley) into the display list
//! (`display_list.rs`, #871) pdf-core draws and PDFKit gets as JSON (#101).
//!
//! The walk turns the laid-out boxes into positioned drawing operations: fills, solid borders, clips, opacity groups
//! and text runs with the glyphs Blitz shaped, their positions and their source text. What the walk does not draw is
//! an error naming the element and the property, never skipped.

use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::rc::Rc;
use std::sync::Arc;

use base64::Engine as _;

use blitz_dom::CopyStyleGetters;
use blitz_dom::node::{ImageData, RasterImageData, SpecialElementData, TextBrush};
use blitz_dom::{BaseDocument, CollapsedEdge, DocumentConfig, MediaType, Node, NodeData, NodeId, ns};
use blitz_html::HtmlDocument;
use blitz_traits::shell::{ColorScheme, Viewport};
use icu_collections::codepointtrie::TrieValue;
use krilla::paint::FillRule;
use kurbo::{BezPath, Rect, Shape as _};
use parley::fontique::{FallbackKey, FontInfoOverride, FontStyle, GenericFamily, Script, SourceCache, SourceKind};
use parley::{FontContext, GlyphRun, PositionedLayoutItem};
use skrifa::{FontRef, MetadataProvider};
use style::computed_values::object_fit::T as ObjectFit;
use style::properties::ComputedValues;
use style::values::computed::{BorderStyle, CSSPixelLength};
use style::values::specified::box_::{DisplayInside, DisplayOutside};

use crate::Renderer;
use crate::color::Rgba;
use crate::display_list::{Face, Glyph, Op, TextRun};
use crate::image::{BASE64, Picture};
use crate::model::{Presentation, SlideObject, Synthesis};
use crate::path::{rect_path, to_path};
use crate::text::draw::glyph_run_clusters;
use crate::text::font::{CJK_FALLBACK_BY_LANG, FALLBACK_FAMILIES, METRIC_ALIASES};
use crate::text::outline::{Ink, glyph_ink};

/// Elements Blitz draws as replaced content, form controls or scripts, which the walk does not draw.
const UNDRAWN_ELEMENTS: [&str; 16] = [
    "canvas", "video", "audio", "iframe", "object", "embed", "picture", "input", "button", "select", "textarea", "meter", "progress", "script", "link", "math",
];
/// Chromium's size for a replaced element without one of its own (CSS Images 3 default object size).
const DEFAULT_OBJECT_SIZE: (f32, f32) = (300.0, 150.0);
/// The faces each CSS generic family resolves to inside components, as in Chromium on Linux: Blink's default font
/// settings (`WebPreferences`, third_party/blink/common/web_preferences/web_preferences.cc) name Times New Roman for
/// the standard and serif fonts, Arial for sans-serif, Courier New for monospace, Script for cursive and Impact for
/// fantasy, each looked up by name (so through `METRIC_ALIASES` without the face); a generic whose face has no font,
/// and the ones Blink has no setting for (`ui-*`, `math`, `fangsong`), draw in the standard font. `system-ui` is
/// fontconfig's sans-serif, the slide text's `FALLBACK_FAMILIES` (empty list here). Measured with
/// chrome-headless-shell in the visual image (`CSS.getPlatformFontsForNode`): Liberation Serif for serif, cursive,
/// fantasy, `ui-*`, `math`, `fangsong` and no `font-family`, Liberation Sans for sans-serif, Liberation Mono for
/// monospace, DejaVu Sans for system-ui.
const GENERIC_FAMILIES: [(GenericFamily, &[&str]); 12] = [
    (GenericFamily::Serif, &["Times New Roman"]),
    (GenericFamily::SansSerif, &["Arial"]),
    (GenericFamily::Monospace, &["Courier New"]),
    (GenericFamily::Cursive, &["Script", "Times New Roman"]),
    (GenericFamily::Fantasy, &["Impact", "Times New Roman"]),
    (GenericFamily::SystemUi, &[]),
    (GenericFamily::UiSerif, &["Times New Roman"]),
    (GenericFamily::UiSansSerif, &["Times New Roman"]),
    (GenericFamily::UiMonospace, &["Times New Roman"]),
    (GenericFamily::UiRounded, &["Times New Roman"]),
    (GenericFamily::Math, &["Times New Roman"]),
    (GenericFamily::FangSong, &["Times New Roman"]),
];
/// Control-point distance of a cubic quarter circle, per unit radius.
const KAPPA: f64 = 0.552_284_8;

impl Renderer {
    /// Lays out every component of `model` with the render's fonts and fills its display list. All of them go in one
    /// Blitz document under the deck stylesheet, each in a `.slide-container` of its own, as Chromium cascades the
    /// deck: a component's `<style>` reaches the others there too. Returns the faces the runs name, whose fonts it
    /// keeps in `component_fonts` for drawing.
    /// `embedded` holds the blob of each of the deck's embedded fonts, in order.
    pub(crate) fn lay_out_components(&mut self, model: &mut Presentation, embedded: &[u64]) -> Result<Vec<Face>, String> {
        self.component_fonts.clear();
        let mut html = format!("<!DOCTYPE html><html><head><style>{}</style></head><body>", model.stylesheet);
        let mut count = 0usize;
        for slide in &model.slides {
            for object in &slide.objects {
                if let SlideObject::Svg(svg) = object
                    && let Some(component) = &svg.component
                {
                    html += r#"<div class="slide-container">"#;
                    html += &component.html;
                    html += "</div>";
                    count += 1;
                }
            }
        }
        if count == 0 {
            return Ok(Vec::new());
        }
        html += "</body></html>";

        // The faces Blitz may pick, by their file, to name the family pdf-core shapes each run in.
        let mut families: HashMap<(u64, u32), String> = HashMap::new();
        // The files with a face that is not italic: an override would restyle all of a file's faces.
        let mut upright: HashSet<u64> = HashSet::new();
        let mut collection = self.fonts.collection.clone();
        let names: Vec<String> = collection.family_names().map(String::from).collect();
        for name in &names {
            if let Some(family) = collection.family_by_name(name) {
                for font in family.fonts() {
                    if let SourceKind::Memory(blob) = &font.source().kind {
                        families.insert((blob.id(), font.index()), family.name().to_owned());
                        if font.style() != FontStyle::Italic {
                            upright.insert(blob.id());
                        }
                    }
                }
            }
        }
        // fontique ignores fontconfig's substitutions: each face without a font takes its metric alias's fonts under
        // its own name, as `text::font::family_stack` does for profile text, and sans-serif is the fallback chain.
        for (face, alias) in METRIC_ALIASES {
            if collection.family_id(face).is_some() {
                continue;
            }
            let Some(family) = collection.family_by_name(alias) else { continue };
            let blobs: Vec<_> = family
                .fonts()
                .iter()
                .filter_map(|font| match &font.source().kind {
                    SourceKind::Memory(blob) => Some(blob.clone()),
                    SourceKind::Path(_) => None,
                })
                .collect();
            for blob in blobs {
                collection.register_fonts(
                    blob,
                    Some(FontInfoOverride {
                        family_name: Some(face),
                        ..FontInfoOverride::default()
                    }),
                );
            }
        }
        // `font-style: oblique` takes a family's italic face where it has no oblique one, as Chromium gets it from
        // fontconfig, which ranks italic nearer oblique than upright; fontique would slant the upright face instead.
        let names: Vec<String> = collection.family_names().map(String::from).collect();
        for name in &names {
            let Some(family) = collection.family_by_name(name) else { continue };
            if family.fonts().iter().any(|font| matches!(font.style(), FontStyle::Oblique(_))) {
                continue;
            }
            let italics: Vec<_> = family
                .fonts()
                .iter()
                .filter_map(|font| match &font.source().kind {
                    SourceKind::Memory(blob) if !upright.contains(&blob.id()) => Some(blob.clone()),
                    _ => None,
                })
                .collect();
            for blob in italics {
                collection.register_fonts(
                    blob,
                    Some(FontInfoOverride {
                        family_name: Some(name),
                        style: Some(FontStyle::Oblique(None)),
                        ..FontInfoOverride::default()
                    }),
                );
            }
        }
        // Each generic family takes the faces Chromium's default font settings name for it (`GENERIC_FAMILIES`).
        let chain: Vec<_> = FALLBACK_FAMILIES.iter().filter_map(|name| collection.family_id(name)).collect();
        for (generic, names) in GENERIC_FAMILIES {
            let ids: Vec<_> = if names.is_empty() {
                chain.clone()
            } else {
                names.iter().filter_map(|name| collection.family_id(name)).collect()
            };
            collection.set_generic_families(generic, ids.into_iter());
        }
        // A character no face of its `font-family` list has falls back by its script, as Blink asks fontconfig's
        // sans-serif per character: the slide text's chain, keyed for every script parley names a segment by (the ICU
        // short names it converts them with), with Han's `lang` keys starting with that `lang`'s CJK face.
        // shortcut: zh-CN shares Han's default key and Kana and Hangul have no `lang` keys, so they take the chain's
        // Noto Sans CJK JP; other scripts' `lang` keys (Arabic `fa`, Hebrew `yi`, ...) get no fallback; key them when
        // a fixture needs them.
        let names = icu_properties::PropertyNamesShort::<icu_properties::props::Script>::new();
        for value in 0..=u32::from(u8::MAX) {
            let Ok(icu) = icu_properties::props::Script::try_from_u32(value) else {
                continue;
            };
            if let Some(script) = names.get(icu).and_then(|name| Script::parse(name).ok()) {
                collection.set_fallbacks(FallbackKey::new(script, None), chain.iter().copied());
            }
        }
        let han = Script::from_bytes(*b"Hani");
        for (lang, face) in CJK_FALLBACK_BY_LANG {
            let key = FallbackKey::from((han, lang));
            if key.is_default() {
                continue;
            }
            let first = collection.family_id(face);
            collection.set_fallbacks(key, first.into_iter().chain(chain.iter().copied().filter(|id| Some(*id) != first)));
        }

        let (width, height) = (model.page_size.width * crate::PX_PER_IN, model.page_size.height * crate::PX_PER_IN);
        let config = DocumentConfig {
            viewport: Some(Viewport::new(width as u32, height as u32, 1.0, ColorScheme::Light)),
            font_ctx: Some(FontContext {
                collection,
                source_cache: SourceCache::default(),
            }),
            // Chromium prints the deck.
            media_type: Some(MediaType::print()),
            ..DocumentConfig::default()
        };
        let mut document = HtmlDocument::from_html(&html, config);

        // Each `<img>` and outermost inline `<svg>`: its picture's data URI and natural size, decoded once (within the
        // pixel limits) and drawn as an image; or why it is not drawn. Blitz loads no image (no network): it sizes the
        // box from the natural size set here, as Chromium does from the decoded image.
        let mut pictures: HashMap<NodeId, Result<Picked, String>> = HashMap::new();
        let mut inline_svgs = Vec::new();
        let replaced = document
            .query_selector_all("img, svg")
            .map_err(|_| "internal: the image selector does not parse")?;
        for id in replaced {
            let Some(node) = document.get_node(id) else { continue };
            let Some(element) = node.element_data() else { continue };
            let in_svg = node
                .parent
                .and_then(|p| document.get_node(p))
                .and_then(|p| p.element_data())
                .is_some_and(|p| p.name.ns == ns!(svg));
            let natural = match (&*element.name.local, &element.name.ns) {
                ("img", &ns!(html)) => {
                    let src = element.attr(blitz_dom::local_name!("src")).unwrap_or_default().trim();
                    if !src.get(..5).is_some_and(|scheme| scheme.eq_ignore_ascii_case("data:")) {
                        continue;
                    }
                    let picture = match self.picture(src) {
                        Ok(Picture::Raster(image)) => {
                            let (w, h) = image.size();
                            Ok(Some((w as f32, h as f32)))
                        }
                        Ok(Picture::Svg(svg)) => Ok(svg.size),
                        Ok(Picture::TooDeepSvg) => Err(format!(
                            "its SVG image's elements nest deeper than {} levels",
                            crate::profile::svg::MAX_ELEMENT_DEPTH
                        )),
                        Err(e) => Err(e),
                    };
                    let natural = picture.as_ref().ok().copied().flatten();
                    pictures.insert(id, picture.map(|size| (Rc::from(src), size)));
                    natural
                }
                // Read once styled, below, for the font its text inherits.
                // shortcut: an `<svg>` without a width and height is 300 x 150 px unless CSS sizes it, where Chromium
                // stretches one with a viewBox across its container; follow it if a component needs it.
                ("svg", &ns!(svg)) if !in_svg => {
                    inline_svgs.push(id);
                    None
                }
                _ => continue,
            };
            let (w, h) = natural.unwrap_or(DEFAULT_OBJECT_SIZE);
            if let Some(element) = document.get_node_mut(id).and_then(|node| node.element_data_mut()) {
                // Only the size is read: Blitz's own painter, which would read the pixels, is not used.
                element.special_data = SpecialElementData::Image(Box::new(ImageData::Raster(RasterImageData::new(
                    w.round() as u32,
                    h.round() as u32,
                    Arc::new(Vec::new()),
                ))));
            }
        }
        document.resolve(0.0);
        // Each inline `<svg>` as an SVG image: its markup, in the SVG namespace, with the font its text inherits from
        // the component set on its root, where Chromium's CSS cascade gives it.
        // shortcut: `currentColor` and a `fill` or `stroke` inherited from HTML are not resolved; resolve them from
        // the computed styles if a component's SVG uses them.
        for id in inline_svgs {
            let Some(node) = document.get_node(id) else { continue };
            let Some(element) = node.element_data() else { continue };
            let has = |name: &str| element.attrs().iter().any(|a| &*a.name.local == name);
            let mut root = String::new();
            if !has("xmlns") {
                root += r#" xmlns="http://www.w3.org/2000/svg""#;
            }
            if let Some(styles) = node.primary_styles() {
                let font = styles.get_font();
                // shortcut: a generic family (sans-serif) is left to the SVG's default face; map it to its face as
                // `GENERIC_FAMILIES` does if a component's SVG text inherits one.
                if !has("font-family")
                    && let Some(style::values::computed::font::SingleFontFamily::FamilyName(family)) = font.font_family.families.iter().next()
                {
                    root += &format!(r#" font-family="{}""#, family.name.to_string().replace('&', "&amp;").replace('"', "&quot;"));
                }
                if !has("font-size") {
                    root += &format!(r#" font-size="{}""#, font.font_size.computed_size().px());
                }
                if !has("font-weight") && font.font_weight.value() >= 600.0 {
                    root += r#" font-weight="bold""#;
                }
                if !has("font-style") && font.font_style != style::values::computed::FontStyle::NORMAL {
                    root += r#" font-style="italic""#;
                }
            }
            let markup = node.outer_html();
            let markup = format!("<svg{root}{}", markup.strip_prefix("<svg").unwrap_or(&markup));
            let src = format!("data:image/svg+xml;base64,{}", BASE64.encode(markup));
            let picture = match self.picture(&src) {
                Ok(Picture::Svg(_)) => Ok((Rc::from(src), None)),
                Ok(_) => Err(format!("it nests deeper than {} levels", crate::profile::svg::MAX_ELEMENT_DEPTH)),
                Err(e) => Err(e),
            };
            pictures.insert(id, picture);
        }
        let hosts = document
            .query_selector_all("body > .slide-container > .slide-component")
            .map_err(|_| "internal: the component selector does not parse")?;

        // Each font file's blob by the order it was added, which a face names to PDFKit.
        let mut files: HashMap<u64, FaceFile> = HashMap::new();
        for (file, id) in (0u32..).zip(&self.font_files) {
            files.insert(*id, FaceFile::Added(file));
        }
        for (font, id) in (0u32..).zip(embedded) {
            files.insert(*id, FaceFile::Embedded(font));
        }
        let deck_fetches = fetches(&model.stylesheet);
        let mut faces = Faces {
            families,
            files,
            list: Vec::new(),
            fonts: Vec::new(),
            indices: HashMap::new(),
        };
        let mut hosts = hosts.into_iter();
        for (index, slide) in model.slides.iter_mut().enumerate() {
            for object in &mut slide.objects {
                let SlideObject::Svg(svg) = object else { continue };
                let Some(component) = &mut svg.component else { continue };
                let name = svg.style.object_name.as_deref().unwrap_or("?");
                let label = &component.label;
                let at = |e: String| format!("invalid PdfLapas HTML: slide {}: object '{name}': {label}: {e}", index + 1);
                let host = hosts.next().ok_or_else(|| at("its markup closes the elements around it".into()))?;
                let g = &svg.style.geometry;
                let mut walk = Walk {
                    document: &document,
                    faces: &mut faces,
                    pictures: &pictures,
                    ops: Vec::new(),
                    clip: Rect::new(0.0, 0.0, f64::from(g.width.unwrap_or(0.0)), f64::from(g.height.unwrap_or(0.0))),
                };
                if let Some(css) = deck_fetches {
                    return Err(at(format!(
                        "CSS '{css}' in the deck stylesheet is not loaded by the WASM renderer: render this deck with Puppeteer"
                    )));
                }
                // Any element the walk does not draw, hidden ones and the `display: none` `<script>` and `<link>`
                // included: those are not laid out, so the walk would not see them. Likewise CSS that would fetch.
                let mut stack = vec![host];
                while let Some(id) = stack.pop() {
                    let node = walk.node(id).map_err(at)?;
                    if let NodeData::Element(element) = &node.data
                        && UNDRAWN_ELEMENTS.contains(&&*element.name.local)
                    {
                        return Err(at(format!(
                            "<{}> is not drawn by the WASM renderer: render this component with Puppeteer",
                            element.name.local
                        )));
                    }
                    // An `<img>` or inline `<svg>` is drawn as one picture: an SVG's content is read as an SVG image.
                    let picture = pictures.get(&id);
                    if let (NodeData::Element(element), Some(Err(e))) = (&node.data, picture) {
                        return Err(at(format!("<{}> is not drawn by the WASM renderer: {e}", element.name.local)));
                    }
                    if let NodeData::Element(element) = &node.data
                        && picture.is_none()
                        && &*element.name.local == "img"
                        && element.name.ns == ns!(html)
                    {
                        let src = element.attr(blitz_dom::local_name!("src")).unwrap_or_default();
                        return Err(at(format!(
                            "<img src=\"{src}\"> is not drawn by the WASM renderer: a component loads no file or URL; inline the image as a base64 data: URI, or render this component with Puppeteer"
                        )));
                    }
                    // A table's parts nest as Blitz lays them out: it builds no anonymous table boxes, drops captions
                    // and draws no row, row group or column box of its own.
                    let parent = node
                        .parent
                        .and_then(|p| walk.document.get_node(p))
                        .and_then(|p| p.primary_styles())
                        .map(|s| s.get_box().display);
                    let in_table = parent.is_some_and(|d| {
                        matches!(
                            d.inside(),
                            DisplayInside::Table
                                | DisplayInside::TableRowGroup
                                | DisplayInside::TableHeaderGroup
                                | DisplayInside::TableFooterGroup
                                | DisplayInside::TableRow
                        )
                    });
                    if let NodeData::Text(text) = &node.data
                        && in_table
                        && !text.content.trim().is_empty()
                    {
                        return Err(at(
                            "text directly inside a table, row group or row is not drawn by the WASM renderer (no anonymous cells): put it in a <td>, or render this component with Puppeteer".into(),
                        ));
                    }
                    if let (NodeData::Element(element), Some(styles)) = (&node.data, node.primary_styles())
                        && !styles.get_box().display.is_none()
                    {
                        let name = format!("<{}>", element.name.local);
                        let display = styles.get_box().display;
                        let parent = parent.map(|d| d.inside());
                        let group = |inside: Option<DisplayInside>| {
                            matches!(
                                inside,
                                Some(DisplayInside::TableRowGroup | DisplayInside::TableHeaderGroup | DisplayInside::TableFooterGroup)
                            )
                        };
                        let nests = match (display.outside(), display.inside()) {
                            (DisplayOutside::TableCaption, _) => {
                                return Err(at(format!(
                                    "the table caption {name} is not drawn by the WASM renderer: render this component with Puppeteer"
                                )));
                            }
                            (DisplayOutside::InternalTable, DisplayInside::TableColumnGroup) => parent == Some(DisplayInside::Table),
                            (DisplayOutside::InternalTable, DisplayInside::TableColumn) => {
                                matches!(parent, Some(DisplayInside::Table | DisplayInside::TableColumnGroup))
                            }
                            (DisplayOutside::InternalTable, DisplayInside::TableRow) => parent == Some(DisplayInside::Table) || group(parent),
                            (DisplayOutside::InternalTable, DisplayInside::TableCell) => parent == Some(DisplayInside::TableRow),
                            (DisplayOutside::InternalTable, _) => parent == Some(DisplayInside::Table),
                            _ => !in_table,
                        };
                        if !nests {
                            return Err(at(format!(
                                "{name} is not drawn by the WASM renderer where it is: a table part outside its table, row group or row, or another box inside one (Blitz builds no anonymous table boxes); nest them as <table>, <tbody>, <tr> and <td> do, or render this component with Puppeteer"
                            )));
                        }
                        let unsupported_part = |property: &str| {
                            at(format!(
                                "CSS property '{property}' on the table part {name} is not drawn by the WASM renderer: render this component with Puppeteer"
                            ))
                        };
                        if display.outside() == DisplayOutside::InternalTable || display.inside() == DisplayInside::Table {
                            if styles.get_box().position != style::computed_values::position::T::Static {
                                return Err(unsupported_part("position"));
                            }
                            if styles.get_inherited_box().visibility == style::computed_values::visibility::T::Collapse {
                                return Err(unsupported_part("visibility: collapse"));
                            }
                        }
                        if display.outside() == DisplayOutside::InternalTable && display.inside() != DisplayInside::TableCell {
                            unsupported(&styles, &name).map_err(at)?;
                            if styles.get_effects().opacity < 1.0 {
                                return Err(unsupported_part("opacity"));
                            }
                        }
                        if display.inside() == DisplayInside::Table && styles.get_inherited_box().direction == style::computed_values::direction::T::Rtl {
                            return Err(unsupported_part("direction: rtl"));
                        }
                        if display.inside() == DisplayInside::TableCell {
                            // Taffy aligns a cell's content top, middle or bottom; Blitz has no row baseline.
                            let b = styles.get_box();
                            let aligned = matches!(
                                (b.slow_clone_alignment_baseline(), b.slow_clone_baseline_shift()),
                                (
                                    _,
                                    style::values::computed::BaselineShift::Keyword(
                                        style::values::generics::box_::BaselineShiftKeyword::Top | style::values::generics::box_::BaselineShiftKeyword::Bottom
                                    )
                                ) | (style::values::computed::AlignmentBaseline::Middle, _)
                            );
                            if !aligned {
                                return Err(at(format!(
                                    "CSS property 'vertical-align' on the table cell {name} is not drawn by the WASM renderer (top, middle and bottom only): render this component with Puppeteer"
                                )));
                            }
                            if styles.get_inherited_table().empty_cells == style::computed_values::empty_cells::T::Hide {
                                return Err(unsupported_part("empty-cells: hide"));
                            }
                            if element
                                .attr(blitz_dom::local_name!("rowspan"))
                                .is_some_and(|v| v.trim().parse::<u32>() == Ok(0))
                            {
                                return Err(unsupported_part("rowspan=\"0\""));
                            }
                        }
                    }
                    if let NodeData::Element(element) = &node.data {
                        let (css, place) = if &*element.name.local == "style" {
                            (node.text_content(), "a <style>".to_owned())
                        } else {
                            let inline = element.attr(blitz_dom::local_name!("style")).unwrap_or_default().to_owned();
                            (inline, format!("the style attribute of <{}>", element.name.local))
                        };
                        if let Some(css) = fetches(&css) {
                            return Err(at(format!(
                                "CSS '{css}' in {place} is not loaded by the WASM renderer: render this component with Puppeteer"
                            )));
                        }
                    }
                    if picture.is_none() {
                        stack.extend(node.children.iter().copied());
                    }
                }
                // The host box itself is drawn by `object_style`: its text, then its children, as `element` draws a box.
                walk.text(host, (0.0, 0.0)).map_err(at)?;
                walk.children(host, (0.0, 0.0)).map_err(at)?;
                component.ops = walk.ops;
            }
        }
        self.component_fonts = faces.fonts;
        Ok(faces.list)
    }
}

/// An `<img>` or inline `<svg>`'s picture: its data URI and its natural size in px (`None` for an SVG without one).
type Picked = (Rc<str>, Option<(f32, f32)>);

/// The faces the runs of a deck's components are drawn in, each listed once.
struct Faces {
    /// The family of each font Blitz may pick, by its blob and index.
    families: HashMap<(u64, u32), String>,
    /// Where each font file Blitz may pick comes from, by its blob.
    files: HashMap<u64, FaceFile>,
    list: Vec<Face>,
    /// The font of each face in `list`.
    fonts: Vec<parley::FontData>,
    indices: HashMap<(u64, u32), usize>,
}

#[derive(Clone, Copy)]
enum FaceFile {
    /// The renderer's font file added in this place.
    Added(u32),
    /// The deck's embedded font in this place.
    Embedded(u32),
}

/// The walk over one component's laid-out boxes, in paint order, appending to its display list.
struct Walk<'d> {
    document: &'d BaseDocument,
    faces: &'d mut Faces,
    /// Each `<img>` and inline `<svg>`'s picture and natural size (`lay_out_components`).
    pictures: &'d HashMap<NodeId, Result<Picked, String>>,
    ops: Vec<Op>,
    /// The bounds of the clips around `ops`, the component box's included, in px from the component box.
    clip: Rect,
}

impl<'d> Walk<'d> {
    fn node(&self, id: NodeId) -> Result<&'d Node, String> {
        self.document.get_node(id).ok_or_else(|| format!("internal: no Blitz node #{id:?}"))
    }

    /// How far Blitz's rounding moved the border box of `id`: its unrounded position less that rounded, as Blitz rounds it.
    fn subpixel(&self, id: NodeId) -> Result<(f32, f32), String> {
        let mut unrounded = (0.0_f32, 0.0_f32);
        let mut walk = Some(id);
        while let Some(at) = walk {
            let node = self.node(at)?;
            unrounded.0 += node.unrounded_layout().location.x;
            unrounded.1 += node.unrounded_layout().location.y;
            walk = node.containing_block();
        }
        Ok((unrounded.0 - unrounded.0.round(), unrounded.1 - unrounded.1.round()))
    }

    /// An element's name for an error, `<td>`.
    fn name(&self, id: NodeId) -> Result<String, String> {
        Ok(match &self.node(id)?.data {
            NodeData::Element(element) => format!("<{}>", element.name.local),
            _ => "an anonymous box".to_owned(),
        })
    }

    /// The children of `id`, whose border box is at `origin` (px from the component box), in Blitz's paint order:
    /// negative z-index, then in flow, then positive z-index.
    fn children(&mut self, id: NodeId, origin: (f64, f64)) -> Result<(), String> {
        let node = self.node(id)?;
        let mut placed: Vec<(NodeId, (f64, f64))> = Vec::new();
        if let Some(context) = &node.stacking_context {
            for child in context.neg_z_hoisted_children() {
                let p = child.position(node.tree(), id);
                placed.push((child.node_id, (origin.0 + f64::from(p.x), origin.1 + f64::from(p.y))));
            }
        }
        if let Some(children) = &*node.paint_children.borrow() {
            for &child in children {
                let lifted = self.node(child)?.lifted_paint_offset(id);
                let (dx, dy) = lifted.map_or((0.0, 0.0), |p| (f64::from(p.x), f64::from(p.y)));
                placed.push((child, (origin.0 + dx, origin.1 + dy)));
            }
        }
        if let Some(context) = &node.stacking_context {
            for child in context.pos_z_hoisted_children() {
                let p = child.position(node.tree(), id);
                placed.push((child.node_id, (origin.0 + f64::from(p.x), origin.1 + f64::from(p.y))));
            }
        }
        let table = match node.element_data().map(|element| &element.special_data) {
            Some(SpecialElementData::TableRoot(table)) => Some(table.clone()),
            _ => None,
        };
        let Some(table) = table else {
            for (child, parent) in placed {
                self.element(child, parent, true)?;
            }
            return Ok(());
        };

        // A table's grid: each cell by its node, which grid slots each covers and the table's rows.
        let (rows, columns) = (
            table.rows.len(),
            table
                .columns
                .len()
                .max(table.cells.iter().map(|c| usize::from(c.column) + usize::from(c.colspan)).max().unwrap_or(0)),
        );
        let mut cells = HashMap::new();
        let mut covered = vec![false; rows * columns];
        for cell in &table.cells {
            let (row, end) = (usize::from(cell.row), usize::from(cell.row) + usize::from(cell.rowspan));
            let group = table.rows.get(row).map(|r| r.group);
            if end > rows || table.rows.get(end - 1).map(|r| r.group) != group {
                return Err(format!(
                    "rowspan=\"{}\" on {} reaches past its row group, where Chromium stops it: it is not drawn by the WASM renderer, render this component with Puppeteer",
                    cell.rowspan,
                    self.name(cell.node_id)?
                ));
            }
            for r in row..end {
                for c in usize::from(cell.column)..usize::from(cell.column) + usize::from(cell.colspan) {
                    if let Some(slot) = covered.get_mut(r * columns + c) {
                        *slot = true;
                    }
                }
            }
            cells.insert(cell.node_id, cell);
        }
        // A collapsed-border table's unrounded grid lines (Blitz rounds the cells, not the lines): its cells' boxes run
        // from line to line, as in Chromium, where Blitz's cells keep their own borders (their margins make up for it).
        let mut xs = Vec::new();
        let mut ys = Vec::new();
        if let Some(borders) = &table.collapsed_borders {
            if covered.contains(&false) {
                return Err(
                    "a collapsed-border table with a grid slot no cell covers (a row shorter than the others) is not drawn by the WASM renderer: render this component with Puppeteer"
                        .into(),
                );
            }
            let (dx, dy) = self.subpixel(id)?;
            let info = table.computed_grid_info.borrow();
            let info = info.as_ref().ok_or("internal: a laid-out table without its grid")?;
            for (tracks, out, origin, count) in [
                (&info.columns, &mut xs, origin.0 + f64::from(dx), borders.columns),
                (&info.rows, &mut ys, origin.1 + f64::from(dy), borders.rows),
            ] {
                let explicit = tracks.positions.get(usize::from(tracks.negative_implicit_tracks)..).unwrap_or_default();
                for track in explicit.iter().take(count) {
                    out.push(origin + f64::from(track.start));
                }
                if let Some(last) = explicit.get(count.wrapping_sub(1)) {
                    out.push(origin + f64::from(last.end));
                }
            }
            if xs.len() != borders.columns + 1 || ys.len() != borders.rows + 1 {
                return Err("internal: a collapsed-border table's grid lines do not match its edges".into());
            }
        }
        let collapsed = table.collapsed_borders.is_some();
        let line = |lines: &[f64], i: usize| lines.get(i).copied().ok_or("internal: a cell past its table's grid lines");

        // The backgrounds of a cell's column group, column, row group and row, in that order, behind the cell only; in a
        // collapsed-border table the cell's own too, over its grid slots.
        let background = |document: &BaseDocument, part: Option<NodeId>| {
            let styles = part.and_then(|id| document.get_node(id)).and_then(|node| node.primary_styles())?;
            let color = rgba(&styles.get_background().background_color.resolve_to_absolute(&styles.clone_color()));
            (color.3 > 0.0 && styles.get_inherited_box().visibility == style::computed_values::visibility::T::Visible).then_some(color)
        };
        for (child, parent) in placed {
            if let Some(cell) = cells.get(&child)
                && let Some(styles) = self.node(child)?.primary_styles()
                && styles.get_inherited_box().visibility == style::computed_values::visibility::T::Visible
            {
                let column = table.columns.get(usize::from(cell.column));
                let row = table.rows.get(usize::from(cell.row));
                let parts = [
                    column.and_then(|c| c.group),
                    column.map(|c| c.node_id),
                    row.and_then(|r| r.group),
                    row.map(|r| r.node_id),
                    collapsed.then_some(child),
                ];
                let rect = if collapsed {
                    let (c, r) = (usize::from(cell.column), usize::from(cell.row));
                    Rect::new(
                        line(&xs, c)?,
                        line(&ys, r)?,
                        line(&xs, c + usize::from(cell.colspan))?,
                        line(&ys, r + usize::from(cell.rowspan))?,
                    )
                } else {
                    let layout = self.node(child)?.final_layout();
                    let (x, y) = (parent.0 + f64::from(layout.location.x), parent.1 + f64::from(layout.location.y));
                    Rect::new(x, y, x + f64::from(layout.size.width), y + f64::from(layout.size.height))
                };
                for part in parts {
                    if let Some(color) = background(self.document, part) {
                        self.fill(
                            rect_path(rect.x0 as f32, rect.y0 as f32, rect.width() as f32, rect.height() as f32, 0.0),
                            color,
                            FillRule::NonZero,
                        );
                    }
                }
            }
            self.element(child, parent, !collapsed || !cells.contains_key(&child))?;
        }

        // The collapsed borders, each edge centred on its grid line, as Chromium draws them, reaching half the widest
        // edge across each of its ends.
        let Some(borders) = &table.collapsed_borders else { return Ok(()) };
        let width = |edge: Option<&CollapsedEdge>| edge.map_or(0.0, |e| f64::from(e.width));
        let h = |r: usize, c: usize| borders.horizontal.get(r * borders.columns + c);
        let v = |r: usize, c: Option<usize>| c.and_then(|c| borders.vertical.get(r * (borders.columns + 1) + c));
        // Each edge as (its rect, the edge), the horizontal ones then the vertical ones.
        let mut edges: Vec<(Rect, &CollapsedEdge)> = Vec::new();
        for r in 0..=borders.rows {
            for c in 0..borders.columns {
                let Some(edge) = h(r, c).filter(|e| e.width > 0.0) else { continue };
                let across = |c: usize| width(r.checked_sub(1).and_then(|r| v(r, Some(c)))).max(width(if r < borders.rows { v(r, Some(c)) } else { None }));
                let (y, half) = (line(&ys, r)?, f64::from(edge.width) / 2.0);
                edges.push((
                    Rect::new(line(&xs, c)? - across(c) / 2.0, y - half, line(&xs, c + 1)? + across(c + 1) / 2.0, y + half),
                    edge,
                ));
            }
        }
        for r in 0..borders.rows {
            for c in 0..=borders.columns {
                let Some(edge) = v(r, Some(c)).filter(|e| e.width > 0.0) else { continue };
                let across = |r: usize| width(c.checked_sub(1).and_then(|c| h(r, c))).max(width(if c < borders.columns { h(r, c) } else { None }));
                let (x, half) = (line(&xs, c)?, f64::from(edge.width) / 2.0);
                edges.push((
                    Rect::new(x - half, line(&ys, r)? - across(r) / 2.0, x + half, line(&ys, r + 1)? + across(r + 1) / 2.0),
                    edge,
                ));
            }
        }
        // The wider edge, then the higher style, covers the corners it shares with another, as it wins their conflict.
        edges.sort_by(|a, b| a.1.width.total_cmp(&b.1.width));
        for (rect, edge) in edges {
            if edge.style != BorderStyle::Solid {
                return Err(format!(
                    "CSS property 'border-style: {}' on a collapsed table border is not drawn by the WASM renderer (solid only)",
                    css_keyword(&format!("{:?}", edge.style))
                ));
            }
            let color = rgba(&edge.color);
            // Overlapping corners would show twice through a translucent border.
            if color.3 < 1.0 {
                return Err("a translucent collapsed table border is not drawn by the WASM renderer: render this component with Puppeteer".into());
            }
            self.fill(
                rect_path(rect.x0 as f32, rect.y0 as f32, rect.width() as f32, rect.height() as f32, 0.0),
                color,
                FillRule::NonZero,
            );
        }
        Ok(())
    }

    /// One element box, its parent's border box at `parent`: background and border (unless `own_box` is false: a cell of a
    /// collapsed-border table, whose table draws them), its clip, text and children.
    fn element(&mut self, id: NodeId, parent: (f64, f64), own_box: bool) -> Result<(), String> {
        let node = self.node(id)?;
        if !matches!(node.data, NodeData::Element(_) | NodeData::AnonymousBlock(_)) {
            return Ok(());
        }
        let Some(styles) = node.primary_styles() else { return Ok(()) };
        if styles.get_box().display.is_none() {
            return Ok(());
        }
        let name = match &node.data {
            NodeData::Element(element) => format!("<{}>", element.name.local),
            _ => "an anonymous box".to_owned(),
        };
        // Blitz paints neither a hidden box nor its descendants.
        if styles.get_inherited_box().visibility != style::computed_values::visibility::T::Visible {
            return Ok(());
        }
        let opacity = styles.get_effects().opacity;
        if opacity <= 0.0 {
            return Ok(());
        }
        unsupported(&styles, &name)?;

        let layout = *node.final_layout();
        let origin = (parent.0 + f64::from(layout.location.x), parent.1 + f64::from(layout.location.y));
        let border_box = Rect::new(
            origin.0,
            origin.1,
            origin.0 + f64::from(layout.size.width),
            origin.1 + f64::from(layout.size.height),
        );
        let widths = [layout.border.top, layout.border.right, layout.border.bottom, layout.border.left].map(f64::from);
        let padding_box = Rect::new(
            border_box.x0 + widths[3],
            border_box.y0 + widths[0],
            border_box.x1 - widths[1],
            border_box.y1 - widths[2],
        );
        let radii = radii(&styles, border_box);
        // The padding box's corners: each radius less the widths of the two sides it joins.
        let [top, right, bottom, left] = widths;
        let [tl, tr, br, bl] = radii;
        let inner = |(rx, ry): (f64, f64), wx: f64, wy: f64| ((rx - wx).max(0.0), (ry - wy).max(0.0));
        let inner_radii = [inner(tl, left, top), inner(tr, right, top), inner(br, right, bottom), inner(bl, left, bottom)];

        // An opacity group holds the box's paint and content, a clip only its content: each collects its operations
        // in `self.ops` and is pushed around them once they are drawn.
        let outside = (opacity < 1.0).then(|| std::mem::take(&mut self.ops));
        if own_box && !node.is_inline_with_only_block_children() {
            let current = styles.clone_color();
            let background = rgba(&styles.get_background().background_color.resolve_to_absolute(&current));
            if background.3 > 0.0 {
                self.fill(box_path(border_box, radii), background, FillRule::NonZero);
            }
            let collapsed =
                matches!(node.element_data().map(|e| &e.special_data), Some(SpecialElementData::TableRoot(table)) if table.collapsed_borders.is_some());
            if !collapsed {
                self.border(&styles, &name, border_box, padding_box, radii, inner_radii, widths)?;
            }
        }
        // A picture in its content box, placed by `object-fit` and `object-position` and clipped to the box's inner
        // corners, as Chromium paints replaced content; it has no text or children to draw.
        if let Some(Ok((src, natural))) = self.pictures.get(&id) {
            let padding = [layout.padding.top, layout.padding.right, layout.padding.bottom, layout.padding.left].map(f64::from);
            let [top, right, bottom, left] = padding;
            let content = Rect::new(padding_box.x0 + left, padding_box.y0 + top, padding_box.x1 - right, padding_box.y1 - bottom);
            let [tl, tr, br, bl] = inner_radii;
            let content_radii = [inner(tl, left, top), inner(tr, right, top), inner(br, right, bottom), inner(bl, left, bottom)];
            let (cw, ch) = (content.width(), content.height());
            let fit = styles.get_position().object_fit;
            let (w, h) = match natural.map(|(w, h)| (f64::from(w), f64::from(h))) {
                // An SVG without a size of its own fills the box; its viewBox fits inside it.
                None => (cw, ch),
                Some((iw, ih)) => {
                    let contain = (cw / iw).min(ch / ih);
                    match fit {
                        ObjectFit::Fill => (cw, ch),
                        ObjectFit::Contain => (iw * contain, ih * contain),
                        ObjectFit::Cover => {
                            let cover = (cw / iw).max(ch / ih);
                            (iw * cover, ih * cover)
                        }
                        ObjectFit::None => (iw, ih),
                        ObjectFit::ScaleDown => (iw * contain.min(1.0), ih * contain.min(1.0)),
                    }
                }
            };
            let position = &styles.get_position().object_position;
            let offset = |length: &style::values::computed::LengthPercentage, free: f64| f64::from(length.resolve(CSSPixelLength::new(free as f32)).px());
            let (x, y) = (
                content.x0 + offset(&position.horizontal, cw - w),
                content.y0 + offset(&position.vertical, ch - h),
            );
            let path = box_path(content, content_radii);
            if to_path(&path).is_some() {
                self.ops.push(Op::Clip {
                    path,
                    ops: vec![Op::Image {
                        x: x as f32,
                        y: y as f32,
                        width: w as f32,
                        height: h as f32,
                        src: src.clone(),
                    }],
                });
            }
            if let Some(outside) = outside {
                let ops = std::mem::replace(&mut self.ops, outside);
                self.ops.push(Op::Opacity { opacity, ops });
            }
            return Ok(());
        }
        let clip_box = styles.get_box();
        let clips =
            clip_box.overflow_x != style::computed_values::overflow_x::T::Visible || clip_box.overflow_y != style::computed_values::overflow_x::T::Visible;
        let clip = clips.then(|| box_path(padding_box, inner_radii));
        // A clip krilla cannot write is an empty one: nothing inside it shows.
        if clip.as_ref().is_none_or(|path| to_path(path).is_some()) {
            let around = clip.as_ref().map(|_| std::mem::take(&mut self.ops));
            let bounds = self.clip;
            if let Some(path) = &clip {
                self.clip = bounds.intersect(path.bounding_box());
            }
            self.text(id, origin)?;
            self.children(id, origin)?;
            self.clip = bounds;
            if let (Some(path), Some(around)) = (clip, around) {
                let ops = std::mem::replace(&mut self.ops, around);
                self.ops.push(Op::Clip { path, ops });
            }
        }
        if let Some(outside) = outside {
            let ops = std::mem::replace(&mut self.ops, outside);
            self.ops.push(Op::Opacity { opacity, ops });
        }
        Ok(())
    }

    fn fill(&mut self, path: BezPath, color: Rgba, rule: FillRule) {
        self.ops.push(Op::Fill {
            path,
            even_odd: rule == FillRule::EvenOdd,
            color,
        });
    }

    /// The solid border of a box: one ring when its sides share a color, else a trapezoid per side (square corners
    /// only). Any other border style is an error.
    #[allow(clippy::too_many_arguments)] // the box's geometry, as blitz-paint's CssBox holds it
    fn border(
        &mut self,
        styles: &ComputedValues,
        name: &str,
        border_box: Rect,
        padding_box: Rect,
        radii: [(f64, f64); 4],
        inner_radii: [(f64, f64); 4],
        widths: [f64; 4],
    ) -> Result<(), String> {
        let border = styles.get_border();
        let current = styles.clone_color();
        let sides = [
            (border.border_top_style, &border.border_top_color, "top"),
            (border.border_right_style, &border.border_right_color, "right"),
            (border.border_bottom_style, &border.border_bottom_color, "bottom"),
            (border.border_left_style, &border.border_left_color, "left"),
        ];
        let mut colors = [Rgba::TRANSPARENT; 4];
        for ((style, color, side), (out, width)) in sides.into_iter().zip(colors.iter_mut().zip(widths)) {
            match style {
                BorderStyle::None | BorderStyle::Hidden => {}
                BorderStyle::Solid if width > 0.0 => *out = rgba(&color.resolve_to_absolute(&current)),
                BorderStyle::Solid => {}
                _ if width <= 0.0 => {}
                other => {
                    return Err(format!(
                        "CSS property 'border-{side}-style: {}' on {name} is not drawn by the WASM renderer (solid only)",
                        css_keyword(&format!("{other:?}"))
                    ));
                }
            }
        }
        let visible: Vec<(usize, Rgba)> = colors.iter().copied().enumerate().filter(|(_, c)| c.3 > 0.0).collect();
        let Some(&(_, first)) = visible.first() else { return Ok(()) };
        if visible.iter().all(|(_, c)| *c == first) {
            let mut ring = box_path(border_box, radii);
            ring.extend(box_path(padding_box, inner_radii));
            self.fill(ring, first, FillRule::EvenOdd);
            return Ok(());
        }
        if radii.iter().any(|&(rx, ry)| rx > 0.0 || ry > 0.0) {
            return Err(format!(
                "CSS property 'border-radius' on {name} with border colors that differ per side is not drawn by the WASM renderer"
            ));
        }
        let (o, i) = (border_box, padding_box);
        let corners = [
            [(o.x0, o.y0), (o.x1, o.y0), (i.x1, i.y0), (i.x0, i.y0)],
            [(o.x1, o.y0), (o.x1, o.y1), (i.x1, i.y1), (i.x1, i.y0)],
            [(o.x1, o.y1), (o.x0, o.y1), (i.x0, i.y1), (i.x1, i.y1)],
            [(o.x0, o.y1), (o.x0, o.y0), (i.x0, i.y0), (i.x0, i.y1)],
        ];
        for (side, color) in visible {
            let Some(points) = corners.get(side) else { continue };
            let mut path = BezPath::new();
            path.move_to(points[0]);
            for &point in &points[1..] {
                path.line_to(point);
            }
            path.close_path();
            self.fill(path, color, FillRule::NonZero);
        }
        Ok(())
    }

    /// The text of `id` when it holds an inline formatting context, its border box at `origin`: the inline
    /// backgrounds, then one text run per glyph run, in the face Blitz picked and at its pen position.
    fn text(&mut self, id: NodeId, origin: (f64, f64)) -> Result<(), String> {
        let node = self.node(id)?;
        if !node.flags.is_inline_root() {
            return Ok(());
        }
        let Some(text) = node.element_data().and_then(|element| element.inline_layout_data.as_deref()) else {
            return Ok(());
        };
        // Blitz rounds box edges to whole px but not line positions, so the lines start from the unrounded content box,
        // as Chromium sets text at its fractional layout position and snaps only box paint.
        let (dx, dy) = self.subpixel(id)?;
        let layout = node.unrounded_layout();
        let x = origin.0 + f64::from(dx + layout.padding.left + layout.border.left + text.content_box_subpixel_offset.x);
        let y = origin.1 + f64::from(dy + layout.padding.top + layout.border.top + text.content_box_subpixel_offset.y + text.block_offset);
        // Blitz paints the inline backgrounds of a layout before its text.
        for line in text.layout.lines() {
            for item in line.items() {
                let PositionedLayoutItem::GlyphRun(run) = item else { continue };
                let brush = run.style().brush.id;
                if brush == id {
                    continue;
                }
                let Some(styles) = self.node(brush)?.primary_styles() else { continue };
                let background = rgba(&styles.get_background().background_color.resolve_to_absolute(&styles.clone_color()));
                if background.3 > 0.0 {
                    let metrics = run.run().font_metrics();
                    let (left, baseline) = (x + f64::from(run.offset()), y + f64::from(run.baseline()));
                    let rect = Rect::new(
                        left,
                        baseline - f64::from(metrics.ascent),
                        left + f64::from(run.advance()),
                        baseline + f64::from(metrics.descent),
                    );
                    self.fill(
                        rect_path(rect.x0 as f32, rect.y0 as f32, rect.width() as f32, rect.height() as f32, 0.0),
                        background,
                        FillRule::NonZero,
                    );
                }
            }
        }
        for line in text.layout.lines() {
            // A shaped run holds the text of every style drawn in one face and size; its glyph runs split it where the
            // style changes, in visual order. `skip` counts the clusters of the current run its earlier glyph runs drew.
            let mut current = None;
            let mut skip = 0;
            for item in line.items() {
                let PositionedLayoutItem::GlyphRun(run) = item else { continue };
                if current != Some(run.run().index()) {
                    current = Some(run.run().index());
                    skip = 0;
                }
                skip += self.run(&run, id, &text.text, (x, y), skip)?;
            }
        }
        Ok(())
    }

    /// One glyph run of the inline formatting context of `root`, whose content box is at `at`, whose clusters follow the
    /// first `skip` clusters of its shaped run: how many clusters it holds.
    fn run(&mut self, run: &GlyphRun<'_, TextBrush>, root: NodeId, source: &str, at: (f64, f64), skip: usize) -> Result<usize, String> {
        // Each inline box from the run's own up to the root: what the walk does not draw on them is an error, as on a box.
        let brush = run.style().brush.id;
        let mut walk = Some(brush);
        while let Some(id) = walk
            && id != root
        {
            let node = self.node(id)?;
            if let (NodeData::Element(element), Some(styles)) = (&node.data, node.primary_styles()) {
                let name = format!("<{}>", element.name.local);
                unsupported(&styles, &name)?;
                let border = styles.get_border();
                let sides = [
                    border.border_top_style,
                    border.border_right_style,
                    border.border_bottom_style,
                    border.border_left_style,
                ];
                if sides.iter().any(|s| !matches!(s, BorderStyle::None | BorderStyle::Hidden)) {
                    return Err(format!("CSS property 'border' on the inline box {name} is not drawn by the WASM renderer"));
                }
                if styles.get_effects().opacity < 1.0 {
                    return Err(format!("CSS property 'opacity' on the inline box {name} is not drawn by the WASM renderer"));
                }
            }
            walk = node.parent;
        }
        let glyphs = run.run();
        if glyphs.is_rtl() {
            return Err("right-to-left text is not drawn by the WASM renderer".into());
        }
        // Each glyph's source text, its cluster's, as `text::draw` maps glyphs for ToUnicode.
        let count = run.glyphs().count();
        let mut ranges = Vec::with_capacity(count);
        let clusters = glyph_run_clusters(glyphs, skip, count, &mut ranges);
        if ranges.len() != count {
            return Err("internal: a glyph run's clusters do not match its glyphs".into());
        }
        // Left to right, so its text runs from its first cluster's start to its last one's end.
        let (Some(first), Some(last)) = (ranges.first(), ranges.last()) else {
            return Ok(clusters);
        };
        let range = first.start..last.end;
        let text = source.get(range.clone()).ok_or("internal: a glyph run's text range")?;
        let text = text.trim_end_matches(['\n', '\r']);
        // A shaped run of white space only is not drawn; a blank glyph run beside text in its shaped run is.
        if source.get(glyphs.text_range()).is_none_or(|all| all.trim().is_empty()) {
            return Ok(clusters);
        }
        let font = glyphs.font();
        let key = (font.data.id(), font.index);
        let face = match self.faces.indices.get(&key) {
            Some(&face) => face,
            None => {
                let family = self.faces.families.get(&key).ok_or("internal: a glyph run's font is not registered")?.clone();
                self.faces.list.push(match self.faces.files.get(&key.0) {
                    Some(FaceFile::Added(file)) => Face::File {
                        file: *file,
                        index: font.index,
                        family,
                    },
                    Some(FaceFile::Embedded(font)) => Face::Embedded { font: *font, family },
                    None => return Err("internal: a glyph run's font is not a registered file".into()),
                });
                self.faces.fonts.push(font.clone());
                self.faces.indices.insert(key, self.faces.list.len() - 1);
                self.faces.list.len() - 1
            }
        };
        let size = glyphs.font_size();
        let styles = self.node(brush)?.primary_styles().ok_or("internal: a text run without styles")?;
        // fontique asks for synthesis when the face it matched lacks the requested style: Chromium's stroke and shear.
        let synthesis = glyphs.synthesis();
        let chromium = Synthesis::default();
        let embolden = if synthesis.embolden() { size * chromium.bold_stroke_em } else { 0.0 };
        let skew = if synthesis.skew().is_some() { chromium.italic_shear } else { 0.0 };
        let baseline = at.1 + f64::from(run.baseline());
        // Chromium (Skia's PDF device) leaves out of the PDF, drawing and text layer alike, each glyph whose ink box
        // misses the bounds of the clips around it, and each blank one whose pen is outside them (docs/COMPONENTS.md
        // "Clipped text"). A run 2 em inside those bounds keeps every glyph without measuring any.
        let reach = 2.0 * f64::from(size);
        let around = Rect::new(
            at.0 + f64::from(run.offset()) - reach,
            baseline - reach,
            at.0 + f64::from(run.offset() + run.advance()) + reach,
            baseline + reach,
        );
        let font = glyphs.font();
        let outlines = if self.clip.contains_rect(around) {
            None
        } else {
            FontRef::from_index(font.data.as_ref(), font.index).ok().map(|f| f.outline_glyphs())
        };
        let mut pen = run.offset();
        let mut list = Vec::with_capacity(count);
        // The glyphs of `list` each span of kept glyphs holds, with its first pen.
        let mut spans: Vec<(Range<usize>, f32)> = Vec::new();
        let mut dropped = false;
        // A glyph past the trimmed line end (a line break's) is not drawn.
        for (g, r) in run.positioned_glyphs().zip(ranges) {
            let r = r.start.saturating_sub(range.start)..r.end.saturating_sub(range.start);
            if r.start < text.len() {
                let glyph = Glyph {
                    id: g.id,
                    advance: g.advance,
                    dx: g.x - pen,
                    dy: g.y - run.baseline(),
                    text: r.start..r.end.min(text.len()),
                };
                let (x, y) = (at.0 + f64::from(g.x), baseline + f64::from(glyph.dy));
                let kept = match outlines.as_ref().map(|o| glyph_ink(o, size, g.id)) {
                    // Synthetic italic shears the ink right above the baseline, synthetic bold strokes around it.
                    Some(Ink::Box(ink)) => {
                        let (shear, grow) = (f64::from(skew), f64::from(embolden) / 2.0);
                        let ink = Rect::new(
                            x + ink.x0 - shear * (f64::from(glyph.dy) + ink.y1) - grow,
                            y + ink.y0 - grow,
                            x + ink.x1 - shear * (f64::from(glyph.dy) + ink.y0) + grow,
                            y + ink.y1 + grow,
                        );
                        ink.x0 < self.clip.x1 && self.clip.x0 < ink.x1 && ink.y0 < self.clip.y1 && self.clip.y0 < ink.y1
                    }
                    Some(Ink::Blank) => self.clip.contains((x, y)),
                    // shortcut: a bitmap glyph (colour emoji) has no outline to bound, so it is kept; bound its strike
                    // image if a clipped emoji ever lands in the text layer.
                    Some(Ink::Unknown) | None => true,
                };
                if kept {
                    match spans.last_mut() {
                        Some((span, _)) if span.end == list.len() => span.end += 1,
                        _ => spans.push((list.len()..list.len() + 1, pen)),
                    }
                }
                dropped |= !kept;
                list.push(glyph);
            }
            pen += g.advance;
        }
        let text_run = |x: f64, text: &str, glyphs: Vec<Glyph>| {
            Op::Text(TextRun {
                face,
                size,
                x: x as f32,
                y: baseline as f32,
                color: rgba(&styles.clone_color()),
                text: text.to_owned(),
                glyphs,
                embolden,
                skew,
            })
        };
        if !dropped {
            self.ops.push(text_run(at.0 + f64::from(run.offset()), text, list));
            return Ok(clusters);
        }
        // Each span of kept glyphs is a run of its own, with the text its glyphs show.
        for (span, pen) in spans {
            let Some(glyphs) = list.get(span) else { continue };
            let (Some(first), Some(last)) = (glyphs.first(), glyphs.last()) else {
                continue;
            };
            let from = first.text.start;
            let shown = text.get(from..last.text.end).ok_or("internal: a glyph span's text range")?;
            let mut own = glyphs.to_vec();
            for g in &mut own {
                g.text = g.text.start.saturating_sub(from)..g.text.end.saturating_sub(from);
            }
            self.ops.push(text_run(at.0 + f64::from(pen), shown, own));
        }
        Ok(clusters)
    }
}

/// The first `@font-face`, `@import` or `url(` in CSS text: Blitz has no network or font loader, so the rule or value
/// would be dropped and the component drawn without it.
// shortcut: a CSS escape (`\75 rl(`) hides a match; read Stylo's parsed rules if a component ever escapes one.
fn fetches(css: &str) -> Option<&'static str> {
    let css = css.to_ascii_lowercase();
    ["@font-face", "@import", "url("].into_iter().find(|needle| css.contains(needle))
}

/// The properties a box or inline box may not set to anything the walk would have to draw, by name.
fn unsupported(styles: &ComputedValues, name: &str) -> Result<(), String> {
    let effects = styles.get_effects();
    let box_ = styles.get_box();
    let text = styles.get_text();
    let inherited_text = styles.get_inherited_text();
    let set = [
        (
            "background-image",
            styles
                .get_background()
                .background_image
                .0
                .iter()
                .any(|image| !matches!(image, style::values::computed::Image::None)),
        ),
        ("box-shadow", !effects.box_shadow.0.is_empty()),
        ("filter", !effects.filter.0.is_empty()),
        ("backdrop-filter", !effects.backdrop_filter.0.is_empty()),
        ("mix-blend-mode", effects.mix_blend_mode != style::computed_values::mix_blend_mode::T::Normal),
        ("transform", !box_.transform.0.is_empty()),
        ("rotate", box_.rotate != style::values::computed::Rotate::None),
        ("scale", box_.scale != style::values::computed::Scale::None),
        ("translate", box_.translate != style::values::computed::Translate::None),
        ("float", box_.float != style::computed_values::float::T::None),
        ("display: list-item", box_.display.is_list_item()),
        ("clip-path", styles.get_svg().clip_path != style::values::computed::basic_shape::ClipPath::None),
        (
            "mask-image",
            styles
                .get_svg()
                .mask_image
                .0
                .iter()
                .any(|image| !matches!(image, style::values::computed::Image::None)),
        ),
        (
            "outline",
            styles.get_outline().outline_style != style::values::computed::OutlineStyle::BorderStyle(BorderStyle::None),
        ),
        ("text-shadow", !inherited_text.text_shadow.0.is_empty()),
        ("text-decoration-line", !text.text_decoration_line.is_empty()),
        ("letter-spacing", inherited_text.letter_spacing.0.to_length().is_none_or(|l| l.px() != 0.0)),
        ("word-spacing", inherited_text.word_spacing.to_length().is_none_or(|l| l.px() != 0.0)),
        (
            "text-align: justify",
            inherited_text.text_align == style::computed_values::text_align::T::Justify,
        ),
    ];
    match set.iter().find(|(_, is_set)| *is_set) {
        Some((property, _)) => Err(format!(
            "CSS property '{property}' on {name} is not drawn by the WASM renderer: render this component with Puppeteer"
        )),
        None => Ok(()),
    }
}

/// A kebab-case keyword from a Stylo enum variant's Debug name (`Dashed` -> `dashed`).
fn css_keyword(debug: &str) -> String {
    debug.to_ascii_lowercase()
}

fn rgba(color: &style::color::AbsoluteColor) -> Rgba {
    let [r, g, b, a] = *color.to_color_space(style::color::ColorSpace::Srgb).raw_components();
    let byte = |c: f32| (c.clamp(0.0, 1.0) * 255.0).round() as u8;
    Rgba(byte(r), byte(g), byte(b), a.clamp(0.0, 1.0))
}

/// The corner radii (x, y) of a box, top-left then clockwise, scaled down together when two of a side's overlap,
/// as CSS Backgrounds 3 §5.5 says.
fn radii(styles: &ComputedValues, border_box: Rect) -> [(f64, f64); 4] {
    let (w, h) = (border_box.width(), border_box.height());
    let border = styles.get_border();
    let resolve = |radius: &style::values::computed::BorderCornerRadius| {
        (
            f64::from(radius.0.width.0.resolve(CSSPixelLength::new(w as f32)).px()),
            f64::from(radius.0.height.0.resolve(CSSPixelLength::new(h as f32)).px()),
        )
    };
    let r = [
        resolve(&border.border_top_left_radius),
        resolve(&border.border_top_right_radius),
        resolve(&border.border_bottom_right_radius),
        resolve(&border.border_bottom_left_radius),
    ];
    let [(tl_x, tl_y), (tr_x, tr_y), (br_x, br_y), (bl_x, bl_y)] = r;
    let fit = |side: f64, sum: f64| if sum > side && sum > 0.0 { side / sum } else { 1.0 };
    let f = fit(w, tl_x + tr_x).min(fit(w, bl_x + br_x)).min(fit(h, tl_y + bl_y)).min(fit(h, tr_y + br_y));
    r.map(|(x, y)| (x * f, y * f))
}

/// A box, its corners rounded by `radii` (x, y; top-left then clockwise): `rect_path` when they are all square.
fn box_path(rect: Rect, radii: [(f64, f64); 4]) -> BezPath {
    if radii.iter().all(|&(x, y)| x <= 0.0 || y <= 0.0) {
        return rect_path(rect.x0 as f32, rect.y0 as f32, rect.width() as f32, rect.height() as f32, 0.0);
    }
    let [(tl_x, tl_y), (tr_x, tr_y), (br_x, br_y), (bl_x, bl_y)] = radii;
    let (x0, y0, x1, y1) = (rect.x0, rect.y0, rect.x1, rect.y1);
    let mut path = BezPath::new();
    path.move_to((x0 + tl_x, y0));
    path.line_to((x1 - tr_x, y0));
    path.curve_to((x1 - tr_x + tr_x * KAPPA, y0), (x1, y0 + tr_y - tr_y * KAPPA), (x1, y0 + tr_y));
    path.line_to((x1, y1 - br_y));
    path.curve_to((x1, y1 - br_y + br_y * KAPPA), (x1 - br_x + br_x * KAPPA, y1), (x1 - br_x, y1));
    path.line_to((x0 + bl_x, y1));
    path.curve_to((x0 + bl_x - bl_x * KAPPA, y1), (x0, y1 - bl_y + bl_y * KAPPA), (x0, y1 - bl_y));
    path.line_to((x0, y0 + tl_y));
    path.curve_to((x0, y0 + tl_y - tl_y * KAPPA), (x0 + tl_x - tl_x * KAPPA, y0), (x0 + tl_x, y0));
    path.close_path();
    path
}

#[cfg(test)]
mod tests {
    use crate::Renderer;
    use crate::color::Rgba;
    use crate::display_list::{Face, Op};
    use crate::model::SlideObject;
    use crate::profile::parse;
    use crate::profile::tests::{PROGRESS, document};
    use crate::tests::liberation_sans;
    use kurbo::Shape as _;

    /// The display lists of the components in `objects`, laid out by a renderer with Liberation Sans, and their faces.
    fn lay_out_faces(objects: &str) -> Result<(Vec<Vec<Op>>, Vec<Face>), String> {
        let mut r = Renderer::new();
        if let Some(font) = liberation_sans() {
            r.add_font(font);
        }
        let mut model = parse(&document(objects))?;
        let faces = r.lay_out_components(&mut model, &[])?;
        let mut out = Vec::new();
        for object in model.slides.into_iter().flat_map(|s| s.objects) {
            if let SlideObject::Svg(o) = object
                && let Some(component) = o.component
            {
                out.push(component.ops);
            }
        }
        Ok((out, faces))
    }

    fn lay_out(objects: &str) -> Result<Vec<Vec<Op>>, String> {
        lay_out_faces(objects).map(|(ops, _)| ops)
    }

    /// Each fill's box (x, y, width, height) and color, groups included, in paint order.
    fn shapes(ops: &[Op]) -> Vec<([f64; 4], Rgba)> {
        let mut out = Vec::new();
        for op in ops {
            match op {
                Op::Fill { path, color, .. } => {
                    let b = path.bounding_box();
                    out.push(([b.x0, b.y0, b.width(), b.height()], *color));
                }
                Op::Opacity { ops, .. } | Op::Clip { ops, .. } => out.extend(shapes(ops)),
                Op::Text(_) | Op::Image { .. } => {}
            }
        }
        out
    }

    /// Each text run: its text, pen x, baseline y, face, size and whether it is emboldened, groups included.
    fn texts(ops: &[Op]) -> Vec<(String, f32, f32, usize, f32, bool)> {
        let mut out = Vec::new();
        for op in ops {
            match op {
                Op::Text(t) => out.push((t.text.clone(), t.x, t.y, t.face, t.size, t.embolden > 0.0)),
                Op::Opacity { ops, .. } | Op::Clip { ops, .. } => out.extend(texts(ops)),
                Op::Fill { .. } | Op::Image { .. } => {}
            }
        }
        out
    }

    fn component(markup: &str) -> String {
        PROGRESS.replace(
            r#"<div style="width:100%;height:100%;background:#E0E0E0"><div style="width:75%;height:200%;background:#4472C4"></div></div>"#,
            markup,
        )
    }

    #[test]
    fn lays_out_the_fixture_progress_bars_as_the_box_reader_did() {
        let [progress] = &lay_out(PROGRESS).unwrap()[..] else {
            panic!("one component")
        };
        let grey = Rgba(0xE0, 0xE0, 0xE0, 1.0);
        let blue = Rgba(0x44, 0x72, 0xC4, 1.0);
        // The inner box is 200% of its parent's height: drawn past the component box, which clips it.
        assert_eq!(shapes(progress), vec![([0.0, 0.0, 384.0, 48.0], grey), ([0.0, 0.0, 288.0, 96.0], blue)]);
        assert!(texts(progress).is_empty());
    }

    #[test]
    fn lays_out_text_flexbox_and_class_styles() {
        if liberation_sans().is_none() {
            return eprintln!("Liberation Sans not installed: component text not checked");
        }
        let card = component(
            r#"<style>.card{display:flex;gap:8px;padding:4px;border:2px solid #17365D;border-radius:6px;background:#EEF2FF;font-family:Arial;font-size:20px}</style><div class="card"><strong>Revenue</strong><span>42</span></div>"#,
        );
        let (components, faces) = lay_out_faces(&card).unwrap();
        let [ops] = &components[..] else { panic!("one component") };
        let boxes = shapes(ops);
        assert_eq!(boxes.first().map(|b| b.1), Some(Rgba(0xEE, 0xF2, 0xFF, 1.0)), "{boxes:?}");
        assert_eq!(boxes.get(1).map(|b| b.1), Some(Rgba(0x17, 0x36, 0x5D, 1.0)), "{boxes:?}");
        let runs = texts(ops);
        let [(revenue, rx, ry, face, size, bold), (value, vx, vy, _, _, false)] = &runs[..] else {
            panic!("{runs:?}")
        };
        // Arial is Liberation Sans, the first font file; it has no bold face, so <strong> is emboldened.
        assert_eq!(
            (revenue.as_str(), value.as_str(), faces.get(*face), *size, *bold),
            (
                "Revenue",
                "42",
                Some(&Face::File {
                    file: 0,
                    index: 0,
                    family: "Liberation Sans".into()
                }),
                20.0,
                true
            )
        );
        // Border and padding put the first item 6px in; the gap and Revenue's width put 42 after it, on one baseline.
        assert!((rx - 6.0).abs() < 0.01 && *vx > rx + 8.0 && (ry - vy).abs() < 0.01, "{runs:?}");
    }

    #[test]
    fn maps_each_span_of_a_shared_face_to_its_own_text() {
        if liberation_sans().is_none() {
            return eprintln!("Liberation Sans not installed: component text not checked");
        }
        // One face and size for the whole line, so one shaped run whose plain style comes back after the red span (#878).
        let line = component(r#"<p style="margin:0;font-family:Arial;font-size:16px">Lorem ipsum <span style="color:#C00000">dolor</span> sit amet</p>"#);
        let [ops] = &lay_out(&line).unwrap()[..] else { panic!("one component") };
        let mut runs = Vec::new();
        for op in ops {
            let Op::Text(run) = op else { continue };
            // Each glyph's text, read from the run's text by its range.
            let mut read = String::new();
            for g in &run.glyphs {
                read += run.text.get(g.text.clone()).unwrap_or("?");
            }
            runs.push((run.text.as_str(), read, run.color));
        }
        let plain = Rgba(0, 0, 0, 1.0);
        let red = Rgba(0xC0, 0, 0, 1.0);
        assert_eq!(
            runs,
            vec![
                ("Lorem ipsum ", "Lorem ipsum ".to_owned(), plain),
                ("dolor", "dolor".to_owned(), red),
                (" sit amet", " sit amet".to_owned(), plain),
            ]
        );
    }

    /// The font file at the Debian/Ubuntu or the Arch path, `None` when neither has it.
    fn system_font(debian: &str, arch: &str) -> Option<Vec<u8>> {
        std::fs::read(debian).or_else(|_| std::fs::read(arch)).ok()
    }

    /// A run's text, its face's family, its font file and whether it is emboldened or slanted.
    type RunFace = (String, String, u32, bool, bool);

    /// Each text run of a component of `markup` laid out with the open faces of the visual image, in this order:
    /// Liberation Sans regular, bold and italic, Liberation Serif, Liberation Mono and Noto Sans CJK (`None` when one
    /// is not installed): the text of each run but spaces, the family of its face, its font file and whether it is
    /// emboldened or slanted.
    fn faces_of(markup: &str) -> Option<Vec<RunFace>> {
        let liberation = |name: &str| {
            system_font(
                &format!("/usr/share/fonts/truetype/liberation/{name}.ttf"),
                &format!("/usr/share/fonts/liberation/{name}.ttf"),
            )
        };
        let fonts = [
            liberation("LiberationSans-Regular")?,
            liberation("LiberationSans-Bold")?,
            liberation("LiberationSans-Italic")?,
            liberation("LiberationSerif-Regular")?,
            liberation("LiberationMono-Regular")?,
            system_font(
                "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
                "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
            )?,
        ];
        let mut r = Renderer::new();
        for font in fonts {
            r.add_font(font);
        }
        // The fixture box is 48 px tall and clips: make room for every paragraph, so none is clipped out of the text.
        let mut model = parse(&document(&component(markup).replacen("height: 48px", "height: 960px", 1))).unwrap();
        let faces = r.lay_out_components(&mut model, &[]).unwrap();
        let mut out = Vec::new();
        for object in model.slides.into_iter().flat_map(|s| s.objects) {
            let SlideObject::Svg(o) = object else { continue };
            for op in o.component.map(|c| c.ops).unwrap_or_default() {
                let Op::Text(run) = op else { continue };
                if run.text.trim().is_empty() {
                    continue;
                }
                let Some(Face::File { file, family, .. }) = faces.get(run.face) else {
                    panic!("{run:?} has no font file")
                };
                out.push((run.text.trim().to_owned(), family.clone(), *file, run.embolden > 0.0, run.skew != 0.0));
            }
        }
        Some(out)
    }

    #[test]
    fn resolves_generic_families_as_chromium_default_font_settings() {
        let Some(runs) = faces_of(
            r#"<p style="font-family:serif">a</p><p style="font-family:sans-serif">b</p><p style="font-family:monospace">c</p><p style="font-family:cursive">d</p><p style="font-family:fantasy">e</p><p style="font-family:system-ui">f</p><p style="font-family:ui-monospace">g</p><p>h</p>"#,
        ) else {
            return eprintln!("Liberation or Noto Sans CJK not installed: generic families not checked");
        };
        let families: Vec<_> = runs.iter().map(|(text, family, ..)| format!("{text} {family}")).collect();
        // Times New Roman, Arial and Courier New through their metric aliases; cursive's Script and fantasy's Impact
        // have no font, so they and ui-monospace draw in the standard font, as does a paragraph without a family.
        // system-ui is the fallback chain, whose first face here is Liberation Sans (no DejaVu Sans registered).
        assert_eq!(
            families,
            [
                "a Liberation Serif",
                "b Liberation Sans",
                "c Liberation Mono",
                "d Liberation Serif",
                "e Liberation Serif",
                "f Liberation Sans",
                "g Liberation Serif",
                "h Liberation Serif"
            ]
        );
    }

    #[test]
    fn picks_the_nearest_weight_and_style_and_synthesizes_only_what_is_missing() {
        let Some(runs) = faces_of(
            r#"<p style="font-family:Arial"><span style="font-weight:100">a</span> <span style="font-weight:500">b</span> <span style="font-weight:600">c</span> <span style="font-weight:900">d</span> <i>e</i> <span style="font-style:oblique">f</span> <b><i>g</i></b></p>"#,
        ) else {
            return eprintln!("Liberation or Noto Sans CJK not installed: weights not checked");
        };
        let picked: Vec<_> = runs.iter().map(|(text, _, file, bold, slant)| (text.as_str(), *file, *bold, *slant)).collect();
        // Files 0, 1 and 2 are regular, bold and italic. 100 to 500 take regular and 600 up bold, as CSS font matching
        // does with those two weights; oblique takes the italic face. Bold italic has no face: the italic face is
        // emboldened (Chromium's synthetic bold), not slanted again.
        assert_eq!(
            picked,
            [
                ("a", 0, false, false),
                ("b", 0, false, false),
                ("c", 1, false, false),
                ("d", 1, false, false),
                ("e", 2, false, false),
                ("f", 2, false, false),
                ("g", 2, true, false)
            ]
        );
    }

    #[test]
    fn falls_back_along_the_family_list_then_per_character() {
        let Some(runs) = faces_of(
            r#"<p style="font-family:'No Such Face', 'Times New Roman', serif">a</p><p style="font-family:'No Such Face', Arial">b 中</p><p lang="ko" style="font-family:Arial">中</p><p lang="zh-TW" style="font-family:Arial">中</p>"#,
        ) else {
            return eprintln!("Liberation or Noto Sans CJK not installed: fallback not checked");
        };
        let families: Vec<_> = runs.iter().map(|(text, family, ..)| format!("{text} {family}")).collect();
        // A missing face is skipped; Han no listed face has falls back to the chain's Noto Sans CJK JP, or to the CJK
        // face of its `lang`.
        assert_eq!(
            families,
            [
                "a Liberation Serif",
                "b Liberation Sans",
                "中 Noto Sans CJK JP",
                "中 Noto Sans CJK KR",
                "中 Noto Sans CJK TC"
            ]
        );
    }

    #[test]
    fn stacks_lines_and_blocks_at_unrounded_line_heights_as_chromium() {
        if liberation_sans().is_none() {
            return eprintln!("Liberation Sans not installed: component line positions not checked");
        }
        // Arial 14px has a 16.1px normal line height: Chromium keeps the fraction, within a block and from one block to
        // the next, where whole-pixel lines or boxes would put each line 16px or 17px below the one above (#880).
        let [ops] = &lay_out(&component(
            r#"<div style="font-family:Arial;font-size:14px"><div>Alpha<br>Bravo</div><div>Charlie</div></div>"#,
        ))
        .unwrap()[..] else {
            panic!("one component")
        };
        let runs = texts(ops);
        let [(_, _, a, ..), (_, _, b, ..), (_, _, c, ..)] = &runs[..] else {
            panic!("{runs:?}")
        };
        let gaps = [b - a, c - b];
        assert!(gaps.iter().all(|gap| (gap - gaps[0]).abs() < 0.01 && (gap - 16.1).abs() < 0.05), "{runs:?}");
    }

    #[test]
    fn leaves_out_glyphs_outside_their_clips_as_chromium() {
        if liberation_sans().is_none() {
            return eprintln!("Liberation Sans not installed: clipped component text not checked");
        }
        // Each run's text and pen x: what Chromium's PDF holds of these boxes, measured with pdftotext (#879).
        let runs = |markup: &str| -> Vec<(String, f32)> {
            let [ops] = &lay_out(&component(markup)).unwrap()[..] else {
                panic!("one component")
            };
            texts(ops).into_iter().map(|(text, x, ..)| (text, x)).collect()
        };
        let text = |markup: &str| -> Vec<String> { runs(markup).into_iter().map(|(text, _)| text).collect() };
        let line = "white-space:nowrap;overflow:hidden;font-family:Arial;font-size:14px";
        // Partly outside: a glyph whose ink reaches into the clip stays.
        assert_eq!(
            text(&format!(r#"<div style="{line};width:100px">Alpha Bravo Charlie Delta</div>"#)),
            ["Alpha Bravo Cha"]
        );
        // Fully outside: the line below the box, and a glyph whose line box reaches into the clip but whose ink does not.
        let tall = "overflow:hidden;font-family:Arial;font-size:40px;line-height:40px";
        assert_eq!(text(&format!(r#"<div style="{tall};height:24px">Gamma<br>Kilo</div>"#)), ["Gamma"]);
        let tops = runs(&format!(r#"<div style="{tall};height:10px">xHxxH</div>"#));
        assert_eq!(tops.iter().map(|(text, _)| text.as_str()).collect::<Vec<_>>(), ["H", "H"]);
        // Each span of kept glyphs keeps its pen: the second H is past the first, one x and two x further on.
        assert!(tops[0].0 == "H" && tops[1].1 > tops[0].1 + 40.0, "{tops:?}");
        // The comma's ink starts past the clip its advance reaches into.
        assert_eq!(text(&format!(r#"<div style="{line};font-size:100px;width:71px">A,</div>"#)), ["A"]);
        // Nested: the outer clip bounds the wider inner one; a run inside both is untouched.
        let nested = format!(r#"<div style="overflow:hidden;width:100px"><div style="{line};width:300px">Lima Mike November</div></div>"#);
        assert_eq!(text(&nested), ["Lima Mike Nove"]);
        assert_eq!(
            text(&format!(r#"<div style="overflow:hidden"><div style="{line}">Lima Mike</div></div>"#)),
            ["Lima Mike"]
        );
    }

    /// Each fill's box rounded to 0.01 px, and its color, as `shapes` lists them.
    fn boxes(ops: &[Op]) -> Vec<([f64; 4], Rgba)> {
        shapes(ops).into_iter().map(|(b, c)| (b.map(|v| (v * 100.0).round() / 100.0), c)).collect()
    }

    const RED: Rgba = Rgba(0xFF, 0, 0, 1.0);
    const GREEN: Rgba = Rgba(0, 0xFF, 0, 1.0);
    const BLUE: Rgba = Rgba(0, 0, 0xFF, 1.0);
    const BLACK: Rgba = Rgba(0, 0, 0, 1.0);

    #[test]
    fn draws_separate_borders_with_border_spacing() {
        let cell = "width:40px;height:20px;padding:0";
        let [ops] = &lay_out(&component(&format!(
            r#"<table style="border-spacing:6px 4px;border:2px solid #0000FF"><tr><td style="{cell};border:1px solid #FF0000"></td><td style="{cell};border:1px solid #00FF00"></td></tr></table>"#
        )))
        .unwrap()[..] else {
            panic!("one component")
        };
        // The spacing sits between the table border and the cells and between the cells: 2 + 6 + 42 + 6 + 42 + 6 + 2.
        assert_eq!(
            boxes(ops),
            vec![([0.0, 0.0, 106.0, 34.0], BLUE), ([8.0, 6.0, 42.0, 22.0], RED), ([56.0, 6.0, 42.0, 22.0], GREEN)]
        );
    }

    #[test]
    fn resolves_collapsed_border_conflicts_as_css_2_1() {
        let cell = "width:20px;height:10px;padding:0";
        let [ops] = &lay_out(&component(&format!(
            r#"<table style="border-collapse:collapse"><tr style="border-bottom:2px solid #FF0000"><td style="{cell};border:3px solid #0000FF"></td><td style="{cell};border:1px solid #000000"></td></tr><tr><td style="{cell};border:1px solid #000000"></td><td style="{cell};border:1px solid #000000;border-right-color:#00FF00"></td></tr></table>"#
        )))
        .unwrap()[..] else {
            panic!("one component")
        };
        let fills = boxes(ops);
        // Grid lines: x 1.5, 24.5, 46.5 and y 1.5, 14.5, 26.5 (half the widest edge along each side of the table, then
        // each cell's slot is half of its widest edges around 20 x 10).
        // Under the blue cell its 3 px border beats the row's 2 px and the cell below's 1 px; under the black one the
        // row's 2 px red border beats the cells' 1 px, reaching under the 3 px blue edge on its left.
        assert!(fills.contains(&([0.0, 13.0, 26.0, 3.0], BLUE)), "{fills:?}");
        assert!(fills.contains(&([23.0, 13.5, 24.0, 2.0], RED)), "{fills:?}");
        // The last cell's green right border is the table's right edge in its row (the table has none); between the two
        // black cells the edge stays black, reaching under the 3 px blue corner above it.
        assert!(fills.contains(&([46.0, 13.5, 1.0, 13.5], GREEN)), "{fills:?}");
        assert!(fills.contains(&([24.0, 13.0, 1.0, 14.0], BLACK)), "{fills:?}");
        // The widest edges are drawn last, so the corners they share are theirs.
        assert!(fills.iter().rev().take(4).all(|(_, c)| *c == BLUE), "{fills:?}");
    }

    #[test]
    fn spans_rows_and_columns_with_row_and_column_backgrounds() {
        let [ops] = &lay_out(&component(
            r#"<table style="border-spacing:0"><colgroup><col style="background:#00FF00"></colgroup><tr style="background:#FF0000"><td rowspan="2" style="width:10px;padding:0"></td><td style="width:20px;height:10px;padding:0"></td></tr><tr><td style="height:10px;padding:0;background:#0000FF"></td></tr><tr><td colspan="2" style="height:5px;padding:0;background:#000000"></td></tr></table>"#,
        ))
        .unwrap()[..] else {
            panic!("one component")
        };
        // Column, then row backgrounds behind each cell only, then the cell's own: the rowspan cell covers both rows and
        // takes its first row's background, the colspan cell both columns.
        assert_eq!(
            boxes(ops),
            vec![
                ([0.0, 0.0, 10.0, 20.0], GREEN),
                ([0.0, 0.0, 10.0, 20.0], RED),
                ([10.0, 0.0, 20.0, 10.0], RED),
                ([10.0, 10.0, 20.0, 10.0], BLUE),
                ([0.0, 20.0, 30.0, 5.0], GREEN),
                ([0.0, 20.0, 30.0, 5.0], BLACK),
            ]
        );
    }

    #[test]
    fn shares_a_wide_table_out_by_max_content_as_chromium() {
        if liberation_sans().is_none() {
            return eprintln!("Liberation Sans not installed: table column widths not checked");
        }
        // Past the columns' max-content widths, each auto column grows in proportion to its own (CSS Tables 3), where
        // Taffy's grid would grow them equally: the long column takes most of the extra width.
        let [ops] = &lay_out(&component(
            r#"<table style="border-spacing:0;width:300px;font-family:Arial;font-size:14px"><tr><td style="padding:0;background:#FF0000">a</td><td style="padding:0;background:#00FF00">Lorem ipsum dolor</td></tr></table>"#,
        ))
        .unwrap()[..] else {
            panic!("one component")
        };
        let fills = boxes(ops);
        let [(a, _), (b, _)] = &fills[..] else { panic!("{fills:?}") };
        let (short, long) = (texts(ops)[0].1, a[2]);
        assert!(short < 10.0 && (a[2] + b[2] - 300.0).abs() < 0.01 && b[2] > 8.0 * long, "{fills:?}");
    }

    #[test]
    fn fails_on_deck_css_that_would_fetch() {
        let html = document(PROGRESS).replace(".slide-container {", "@import url(a.css); .slide-container {");
        let mut model = parse(&html).unwrap();
        let error = Renderer::new().lay_out_components(&mut model, &[]).err().unwrap_or_default();
        assert!(
            error.ends_with("CSS '@import' in the deck stylesheet is not loaded by the WASM renderer: render this deck with Puppeteer"),
            "{error}"
        );
    }

    #[test]
    fn fails_on_what_it_does_not_draw_naming_element_and_property() {
        for (markup, expected) in [
            (r#"<img src="data:image/png;base64,">"#, "<img> is not drawn by the WASM renderer"),
            (r#"<div style="box-shadow: 1px 1px red">x</div>"#, "CSS property 'box-shadow' on <div>"),
            (r#"<div style="border: 1px dashed red">x</div>"#, "'border-top-style: dashed' on <div>"),
            (r#"<p>a <u>b</u></p>"#, "CSS property 'text-decoration-line' on <u>"),
            (r#"<div style="transform: rotate(3deg)">x</div>"#, "CSS property 'transform' on <div>"),
            (r#"<ul><li>x</li></ul>"#, "CSS property 'display: list-item' on <li>"),
            (r#"<link rel="stylesheet" href="https://example.com/a.css"><p>x</p>"#, "<link> is not drawn"),
            (
                r#"<p>x<img hidden src="a.png"></p>"#,
                "<img src=\"a.png\"> is not drawn by the WASM renderer: a component loads no file or URL",
            ),
            (
                r#"<svg width="10" height="10"><foreignObject></foreignObject></svg>"#,
                "<svg> is not drawn by the WASM renderer: SVG image: <foreignObject> is not in the SVG subset",
            ),
            (
                r#"<style>@font-face{font-family:X;src:local(Arial)}</style><p>x</p>"#,
                "CSS '@font-face' in a <style> is not loaded",
            ),
            (r#"<style>@import "a.css";</style><p>x</p>"#, "CSS '@import' in a <style> is not loaded"),
            (
                r#"<ul style="list-style-image: URL(a.png)"><p>x</p></ul>"#,
                "CSS 'url(' in the style attribute of <ul> is not loaded",
            ),
            (
                r#"<table><caption>x</caption><tr><td>y</td></tr></table>"#,
                "the table caption <caption> is not drawn",
            ),
            (
                r#"<div style="display:table"><div>x</div></div>"#,
                "<div> is not drawn by the WASM renderer where it is",
            ),
            (
                r#"<div style="display:table-cell">x</div>"#,
                "<div> is not drawn by the WASM renderer where it is",
            ),
            (
                r#"<table><tr><td style="vertical-align:baseline">x</td></tr></table>"#,
                "'vertical-align' on the table cell <td>",
            ),
            (
                r#"<table><tr style="opacity:0.5"><td>x</td></tr></table>"#,
                "CSS property 'opacity' on the table part <tr>",
            ),
            (
                r#"<table><tr><td rowspan="3">x</td></tr><tr><td>y</td></tr></table>"#,
                "rowspan=\"3\" on <td> reaches past its row group",
            ),
            (
                r#"<table style="border-collapse:collapse"><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>"#,
                "a collapsed-border table with a grid slot no cell covers",
            ),
            (
                r#"<table style="border-collapse:collapse"><tr><td style="border:2px dashed red">x</td></tr></table>"#,
                "'border-style: dashed' on a collapsed table border",
            ),
        ] {
            let error = lay_out(&component(markup)).err().unwrap_or_default();
            let prefix = "invalid PdfLapas HTML: slide 1: object 'Component 0': component 'fixture/progress' v1: ";
            assert!(error.starts_with(prefix) && error.contains(expected), "{markup}: {error}");
        }
    }

    /// A `w` x `h` px black PNG as a data URI.
    fn png(w: u32, h: u32) -> String {
        use base64::Engine as _;
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, w, h);
            encoder.set_color(png::ColorType::Rgb);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&vec![0; (w * h * 3) as usize]).unwrap();
        }
        format!("data:image/png;base64,{}", crate::image::BASE64.encode(bytes))
    }

    /// Each picture: the bounds of the clip around it, its rectangle (x, y, width, height) and its source.
    fn images(ops: &[Op]) -> Vec<([f64; 4], [f32; 4], String)> {
        let mut out = Vec::new();
        for op in ops {
            match op {
                Op::Clip { path, ops } => {
                    for inner in ops {
                        if let Op::Image { x, y, width, height, src } = inner {
                            let b = path.bounding_box();
                            out.push(([b.x0, b.y0, b.width(), b.height()], [*x, *y, *width, *height], src.to_string()));
                        }
                    }
                    out.extend(images(ops));
                }
                Op::Opacity { ops, .. } => out.extend(images(ops)),
                _ => {}
            }
        }
        out
    }

    #[test]
    fn sizes_and_places_an_img_by_object_fit_and_object_position() {
        let src = png(40, 20);
        let img = |style: &str| format!(r#"<img src="{src}" style="width:100px;height:70px;{style}">"#);
        let markup = format!(
            r#"<div style="display:flex;align-items:flex-start">{}{}{}{}{}{}</div>"#,
            img("object-fit:fill"),
            img("object-fit:contain"),
            img("object-fit:cover"),
            img("object-fit:none"),
            img("object-fit:scale-down"),
            img("object-fit:cover;object-position:left top"),
        );
        let [ops] = &lay_out(&component(&markup)).unwrap()[..] else {
            panic!("one component")
        };
        let rects: Vec<_> = images(ops).into_iter().map(|(clip, rect, _)| (clip, rect)).collect();
        // A 40 x 20 picture in each 100 x 70 box: stretched; scaled by 2.5 and centred; by 3.5 and centred; at its own
        // size, centred; the same, as it is smaller than contained; by 3.5 at the box's top-left corner.
        assert_eq!(
            rects,
            vec![
                ([0.0, 0.0, 100.0, 70.0], [0.0, 0.0, 100.0, 70.0]),
                ([100.0, 0.0, 100.0, 70.0], [100.0, 10.0, 100.0, 50.0]),
                ([200.0, 0.0, 100.0, 70.0], [180.0, 0.0, 140.0, 70.0]),
                ([300.0, 0.0, 100.0, 70.0], [330.0, 25.0, 40.0, 20.0]),
                ([400.0, 0.0, 100.0, 70.0], [430.0, 25.0, 40.0, 20.0]),
                ([500.0, 0.0, 100.0, 70.0], [500.0, 0.0, 140.0, 70.0]),
            ]
        );
    }

    #[test]
    fn sizes_an_img_box_from_its_picture_and_clips_it_to_the_rounded_content_box() {
        let src = png(40, 20);
        // No size: the picture's own; a width only: the height by its ratio.
        let markup = format!(
            r#"<div style="display:flex;align-items:flex-start"><img src="{src}"><img src="{src}" style="width:80px"><img src="{src}" style="width:100px;height:40px;padding:5px;border:2px solid #FF0000;border-radius:12px;background:#00FF00"></div>"#
        );
        let [ops] = &lay_out(&component(&markup)).unwrap()[..] else {
            panic!("one component")
        };
        let found = images(ops);
        let rects: Vec<_> = found.iter().map(|(clip, rect, _)| (*clip, *rect)).collect();
        assert_eq!(
            rects,
            vec![
                ([0.0, 0.0, 40.0, 20.0], [0.0, 0.0, 40.0, 20.0]),
                ([40.0, 0.0, 80.0, 40.0], [40.0, 0.0, 80.0, 40.0]),
                ([127.0, 7.0, 100.0, 40.0], [127.0, 7.0, 100.0, 40.0]),
            ]
        );
        assert!(found.iter().all(|(_, _, s)| *s == src));
        // The box's background and border are drawn under the picture; its clip has the inner corners' curves.
        assert_eq!(shapes(ops).iter().map(|(_, c)| *c).collect::<Vec<_>>(), [GREEN, RED]);
        let rounded = ops
            .iter()
            .any(|op| matches!(op, Op::Clip { path, .. } if path.elements().iter().any(|e| matches!(e, kurbo::PathEl::CurveTo(..)))));
        assert!(rounded, "{ops:?}");
    }

    #[test]
    fn draws_an_inline_svg_as_an_svg_image_in_its_box() {
        use base64::Engine as _;
        let markup = r##"<div style="font-family:Arial;font-size:14px"><svg width="240" height="120" viewBox="0 0 240 120"><rect x="4" y="4" width="100" height="60" rx="8" fill="#4472C4"/><text x="20" y="40">Lorem &amp; ipsum</text></svg></div>"##;
        let [ops] = &lay_out(&component(markup)).unwrap()[..] else {
            panic!("one component")
        };
        // One picture, not the SVG's text as HTML text.
        assert!(texts(ops).is_empty(), "{ops:?}");
        let [(clip, rect, src)] = &images(ops)[..] else { panic!("{ops:?}") };
        assert_eq!((*clip, *rect), ([0.0, 0.0, 240.0, 120.0], [0.0, 0.0, 240.0, 120.0]));
        let svg = src.strip_prefix("data:image/svg+xml;base64,").unwrap();
        let svg = String::from_utf8(crate::image::BASE64.decode(svg).unwrap()).unwrap();
        // In the SVG namespace, with the font its text inherits from the component.
        assert!(
            svg.starts_with(r#"<svg xmlns="http://www.w3.org/2000/svg" font-family="Arial" font-size="14" width="240""#),
            "{svg}"
        );
        assert!(svg.contains(r#"<text x="20" y="40">Lorem &amp; ipsum</text></svg>"#), "{svg}");
        // It renders, drawn as vectors from the same picture.
        let mut r = Renderer::new();
        if let Some(font) = liberation_sans() {
            r.add_font(font);
        }
        assert!(r.render_html(&document(&component(markup))).unwrap().starts_with(b"%PDF"));
    }

    #[test]
    fn refuses_images_over_the_pixel_limit_before_decoding() {
        use base64::Engine as _;
        let (_, mut bytes) = crate::image::data_uri_bytes(&png(1, 1)).unwrap();
        // IHDR's width and height (big-endian, from byte 16): 10000 x 10000 px.
        bytes.splice(16..24, [10_000u32.to_be_bytes(), 10_000u32.to_be_bytes()].concat());
        let src = format!("data:image/png;base64,{}", crate::image::BASE64.encode(bytes));
        let error = lay_out(&component(&format!(r#"<img src="{src}" style="width:10px;height:10px">"#)))
            .err()
            .unwrap_or_default();
        assert!(
            error.contains("<img> is not drawn by the WASM renderer: 10000x10000 pixels is over the limit"),
            "{error}"
        );
    }
}
