//! Lays out `.slide-component` markup with Blitz (html5ever, Stylo, Taffy and parley) into the display list
//! (`display_list.rs`, #871) pdf-core draws and PDFKit gets as JSON (#101).
//!
//! The walk turns the laid-out boxes into positioned drawing operations: fills, solid borders, clips, opacity groups
//! and text runs with the glyphs Blitz shaped, their positions and their source text. What the walk does not draw is
//! an error naming the element and the property, never skipped.

use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::rc::Rc;
use std::sync::{Arc, LazyLock};

use base64::Engine as _;

use blitz_dom::CopyStyleGetters;
use blitz_dom::node::{ImageData, ListItemLayout, ListItemLayoutPosition, Marker, RasterImageData, SpecialElementData, TextBrush, TextLayout};
use blitz_dom::{BaseDocument, CollapsedEdge, DocumentConfig, MediaType, Node, NodeData, NodeId, ns};
use blitz_html::HtmlDocument;
use blitz_traits::shell::{ColorScheme, Viewport};
use icu_collections::codepointtrie::TrieValue;
use krilla::paint::FillRule;
use kurbo::{Affine, BezPath, Rect, Shape as _};
use parley::fontique::{FallbackKey, FontInfoOverride, FontStyle, FontWeight, FontWidth, GenericFamily, Script, SourceCache, SourceKind};
use parley::{FontContext, GlyphRun, PositionedLayoutItem};
use skrifa::{FontRef, MetadataProvider};
use style::computed_values::object_fit::T as ObjectFit;
use style::computed_values::text_decoration_style::T as DecorationStyle;
use style::counter_style::CounterStyle;
use style::properties::ComputedValues;
use style::values::computed::{BorderStyle, BoxDecorationBreak, CSSPixelLength, TextDecorationLine};
use style::values::generics::image::{GenericCircle, GenericEllipse, GenericEndingShape, GenericGradient, GenericGradientItem, GradientFlags, ShapeExtent};
use style::values::generics::text::GenericTextDecorationLength;
use style::values::specified::background::{BackgroundRepeat, BackgroundRepeatKeyword};
use style::values::specified::box_::{DisplayInside, DisplayOutside};
use style::values::specified::position::{HorizontalPositionKeyword, VerticalPositionKeyword};

use crate::Renderer;
use crate::color::Rgba;
use crate::display_list::{Face, Glyph, Gradient, Op, TextRun};
use crate::effect::{Effects, MAX_RENDER_SAMPLES};
use crate::image::{BASE64, Picture};
use crate::model::{Presentation, SlideObject, Synthesis};
use crate::path::{rect_path, to_path};
use crate::profile::dom::MAX_ELEMENT_DEPTH;
use crate::text::draw::{MAX_RENDER_DECORATION_PIECES, glyph_run_clusters};
use crate::text::font::{CJK_FALLBACK_BY_LANG, FALLBACK_FAMILIES, METRIC_ALIASES};
use crate::text::outline::{Ink, glyph_ink, glyph_intercepts};

/// Elements Blitz draws as replaced content, form controls or scripts, which the walk does not draw.
const UNDRAWN_ELEMENTS: [&str; 15] = [
    "canvas", "video", "audio", "iframe", "object", "embed", "picture", "input", "button", "select", "textarea", "meter", "progress", "script", "link",
];
/// Chromium's size for a replaced element without one of its own (CSS Images 3 default object size).
const DEFAULT_OBJECT_SIZE: (f32, f32) = (300.0, 150.0);
/// The faces each CSS generic family resolves to inside components, as in Chromium on Linux: Blink's default font
/// settings (`WebPreferences`, third_party/blink/common/web_preferences/web_preferences.cc) name Times New Roman for
/// the standard and serif fonts, Arial for sans-serif, Courier New for monospace, Script for cursive and Impact for
/// fantasy, each looked up by name (so through `METRIC_ALIASES` without the face); a generic whose face has no font,
/// and the ones Blink has no setting for (`ui-*`, `math`, `fangsong`), draw in the standard font. `system-ui` is
/// fontconfig's sans-serif, the first face of the slide text's `FALLBACK_FAMILIES` (empty list here). Measured with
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
/// The font Blitz lays out in when the renderer has none for the generic families: parley drops all of a paragraph
/// after a character it finds no font for, an image's box included (#933). Its one glyph is blank and has no advance,
/// and nothing is drawn in it: its text is missing, as with no font.
static LAST_RESORT: LazyLock<parley::fontique::Blob<u8>> =
    LazyLock::new(|| parley::fontique::Blob::from(crate::text::embolden::truetype(1000, 0.0, &[(0, Vec::new())]).unwrap_or_default()));
/// The greys Chromium paints an `<hr>`'s default inset border in: its top and left sides, then its bottom and right.
const HR_DARK: Rgba = Rgba(154, 154, 154, 1.0);
const HR_LIGHT: Rgba = Rgba(238, 238, 238, 1.0);
/// The greys Chromium shades a black inset or outset side to, darker then lighter.
const BLACK_DARK: Rgba = Rgba(84, 84, 84, 1.0);
const BLACK_LIGHT: Rgba = Rgba(168, 168, 168, 1.0);
/// blink's Color::Dark and Color::Light scale a channel from 0..1 to whole bytes by just under 256.
const SHADE_SCALE: f64 = 255.999_98;
/// The `list-style-type`s whose markers the walk draws, besides `none` and a string (`drawn_marker`).
const MARKER_STYLES: [&str; 11] = [
    "disc",
    "circle",
    "square",
    "decimal",
    "lower-alpha",
    "upper-alpha",
    "lower-latin",
    "upper-latin",
    "lower-roman",
    "upper-roman",
    "cjk-decimal",
];
/// Control-point distance of a cubic quarter circle, per unit radius.
const KAPPA: f64 = 0.552_284_8;
/// A Gaussian is below 0.5% of its peak past three standard deviations: how far a shadow's mask reaches past its shape.
const SHADOW_SIGMAS: f64 = 3.0;
/// How far a wavy decoration's outline may stray from its curve, px.
const WAVE_TOLERANCE: f64 = 0.05;
/// How far before an outside bullet's box Chromium ends its marker (blink's kCMarkerPaddingPx), less what its bullet
/// starts inside that box: device px, not zoomed.
const MARKER_PADDING: f64 = 7.0;
/// Dashes or dots one border side may have; a longer side is solid.
const MAX_DASHES: f64 = 10_000.0;
/// Tiles one `background-image` layer may repeat into; more is an error, as an image that large would be.
const MAX_BACKGROUND_TILES: usize = 10_000;
/// Why a URL a document names is not loaded when the caller loads every URL `document_resources` lists: it did not
/// resolve to one.
pub(crate) const UNRESOLVED_URL: &str = "its URL does not resolve: a relative URL needs a base URL (pass baseUrl, or set <base href>)";
/// How far inside a side's end blink lets its last dot stop, so that rounding never drops it (kEpsilon).
const DOT_EPSILON: f64 = 1e-2;

/// Whether the elements of `document` nest deeper than `MAX_ELEMENT_DEPTH`, counted without recursion.
pub(crate) fn nests_too_deep(document: &HtmlDocument) -> bool {
    let mut stack = vec![(document.root_node().id, 0_usize)];
    while let Some((id, depth)) = stack.pop() {
        let Some(node) = document.get_node(id) else { continue };
        let depth = depth + usize::from(node.is_element());
        if depth > MAX_ELEMENT_DEPTH {
            return true;
        }
        stack.extend(node.children.iter().map(|&child| (child, depth)));
    }
    false
}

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

        let (collection, families) = self.blitz_fonts();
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
        // The profile parser read each component's markup, but html5ever may read it deeper (#1110): counted before
        // html5ever builds it in quadratic time (#1030), and measured on its DOM before Blitz styles it, which recurses
        // once per level.
        let too_deep = || format!("invalid PdfLapas HTML: a component's elements nest deeper than {MAX_ELEMENT_DEPTH} levels");
        if crate::profile::dom::nests_too_deep(&html) == Some(true) {
            return Err(too_deep());
        }
        let mut document = HtmlDocument::from_html(&html, config);
        if nests_too_deep(&document) {
            return Err(too_deep());
        }
        let pictures = self.resolve_with_pictures(&mut document)?;
        let hosts = document
            .query_selector_all("body > .slide-container > .slide-component")
            .map_err(|_| "internal: the component selector does not parse")?;

        let deck_fetches = fetches(&model.stylesheet);
        let mut faces = Faces::new(families, &self.font_files, embedded);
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
                    effects: &mut self.effects,
                    ops: Vec::new(),
                    clip: Rect::new(0.0, 0.0, f64::from(g.width.unwrap_or(0.0)), f64::from(g.height.unwrap_or(0.0))),
                    canvas: None,
                    clones: None,
                    backgrounds: None,
                    fixed: None,
                    decoration_pieces: &mut self.decoration_pieces,
                };
                if let Some(css) = deck_fetches {
                    return Err(at(format!(
                        "CSS '{css}' in the deck stylesheet is not loaded by the WASM renderer: render this deck with Puppeteer"
                    )));
                }
                walk.check(host).map_err(at)?;
                // The host box itself is drawn by `object_style`: its text, then its children, as `element` draws a box.
                walk.text(host, (0.0, 0.0)).map_err(at)?;
                walk.children(host, (0.0, 0.0)).map_err(at)?;
                component.ops = walk.ops;
            }
        }
        self.component_fonts = faces.fonts;
        Ok(faces.list)
    }

    /// The fonts Blitz lays HTML out with: the renderer's, each face without a font under its metric alias's fonts,
    /// the generic families and the per-script fallbacks as Chromium resolves them. Also the family of each font Blitz
    /// may pick, by its blob and index, to name the family pdf-core shapes each run in.
    pub(crate) fn blitz_fonts(&self) -> crate::BlitzFonts {
        // Built once for the registered fonts (#1098).
        self.blitz_fonts
            .get_or_init(|| {
                // The faces Blitz may pick, by their file, to name the family pdf-core shapes each run in.
                let mut families: HashMap<(u64, u32), String> = HashMap::new();
                // The files with a face that is not italic: an override would restyle all of a file's faces.
                let mut upright: HashSet<u64> = HashSet::new();
                let mut collection = self.fonts.collection.clone();
                // Sorted, first name kept: a face filed under several families (`register_font`'s other names) is named the same
                // in every render.
                let mut names: Vec<String> = collection.family_names().map(String::from).collect();
                names.sort_unstable();
                for name in &names {
                    if let Some(family) = collection.family_by_name(name) {
                        for font in family.fonts() {
                            if let SourceKind::Memory(blob) = &font.source().kind {
                                families.entry((blob.id(), font.index())).or_insert_with(|| family.name().to_owned());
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
                // Each generic family takes the faces Chromium's default font settings name for it (`GENERIC_FAMILIES`), and
                // system-ui fontconfig's sans-serif, one face: its other characters fall back as below.
                for (generic, names) in GENERIC_FAMILIES {
                    let ids: Vec<_> = if names.is_empty() {
                        FALLBACK_FAMILIES.iter().filter_map(|name| collection.family_id(name)).take(1).collect()
                    } else {
                        names.iter().filter_map(|name| collection.family_id(name)).collect()
                    };
                    collection.set_generic_families(generic, ids.into_iter());
                }
                // parley falls back to the first font of sans-serif, serif or monospace: without one, the last resort.
                let generic_font = [GenericFamily::SansSerif, GenericFamily::Serif, GenericFamily::Monospace]
                    .into_iter()
                    .any(|generic| collection.generic_families(generic).next().is_some());
                if !generic_font {
                    let name = "PdfLapas last resort";
                    collection.register_fonts(
                        LAST_RESORT.clone(),
                        Some(FontInfoOverride {
                            family_name: Some(name),
                            ..FontInfoOverride::default()
                        }),
                    );
                    let ids: Vec<_> = collection.family_id(name).into_iter().collect();
                    collection.set_generic_families(GenericFamily::SansSerif, ids.into_iter());
                }
                // Blink takes a fallback face as fontconfig gives it for the character, regular and upright whatever the run's
                // weight and style, and emboldens it from weight 600 or slants it (`PlatformFallbackFontForCharacter`,
                // blink/renderer/platform/fonts/linux/font_cache_linux.cc). Measured in the visual image: bold `x☆` in Arial
                // draws ☆ in DejaVu Sans, not DejaVu Sans Bold. So each fallback family is an alias holding only its regular
                // face, its weight 399 where it is not bold, as fontique emboldens past a face's weight + 200.
                let mut regular = |name: &str| {
                    let family = collection.family_by_name(name)?;
                    let font = family.match_font(FontWidth::NORMAL, FontStyle::Normal, FontWeight::NORMAL, false)?.clone();
                    // shortcut: fontique registers all the faces of a collection file (.ttc) at once, so a face after a file's
                    // first (Noto Sans CJK KR, SC, TC and HK) keeps its family, whose bold face a bold run takes; alias it if
                    // a fixture needs it.
                    let (SourceKind::Memory(blob), 0) = (&font.source().kind, font.index()) else {
                        return Some(family.id());
                    };
                    let alias = format!("{name} (fallback)");
                    if let Some(id) = collection.family_id(&alias) {
                        return Some(id);
                    }
                    collection.register_fonts(
                        blob.clone(),
                        Some(FontInfoOverride {
                            family_name: Some(&alias),
                            style: Some(FontStyle::Normal),
                            weight: (font.weight().value() < 600.0).then_some(FontWeight::new(399.0)),
                            ..FontInfoOverride::default()
                        }),
                    );
                    collection.family_id(&alias)
                };
                let chain: Vec<_> = FALLBACK_FAMILIES.iter().filter_map(|name| regular(name)).collect();
                let by_lang: Vec<_> = CJK_FALLBACK_BY_LANG.iter().map(|(lang, face)| (*lang, regular(face))).collect();
                // Then DejaVu Serif, where fontconfig finds the mathematical italic letters MathML's `<mi>` draws (U+1D400 on),
                // which no face of the chain has.
                let chain: Vec<_> = chain.into_iter().chain(regular("DejaVu Serif")).collect();
                // A character no face of its `font-family` list has falls back by its script, as Blink asks fontconfig's
                // sans-serif per character: the slide text's chain, keyed for every script parley names a segment by (the ICU
                // short names it converts them with), with Han's `lang` keys starting with that `lang`'s CJK face.
                // zh-CN comes from Blitz as zh-SG (crates/vendor/blitz-dom/PATCHES.md): fontique gives zh-CN Han's default key.
                // shortcut: Kana and Hangul have no `lang` keys, so they take the chain's Noto Sans CJK JP; other scripts'
                // `lang` keys (Arabic `fa`, Hebrew `yi`, ...) get no fallback; key them when a fixture needs them.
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
                for (lang, first) in by_lang {
                    let key = FallbackKey::from((han, if lang == "zh-cn" { "zh-SG" } else { lang }));
                    if key.is_default() {
                        continue;
                    }
                    collection.set_fallbacks(key, first.into_iter().chain(chain.iter().copied().filter(|id| Some(*id) != first)));
                }
                (collection, families)
            })
            .clone()
    }

    /// Styles and lays out `document` with its pictures: each `<img>` and outermost inline `<svg>`'s picture, decoded
    /// once (within the pixel limits), by its node; or why it is not drawn.
    pub(crate) fn resolve_with_pictures(&mut self, document: &mut HtmlDocument) -> Result<Pictures, String> {
        // Each `<img>` and outermost inline `<svg>`: its picture's data URI and natural size, decoded once (within the
        // pixel limits) and drawn as an image; or why it is not drawn. Blitz loads no image (no network): it sizes the
        // box from the natural size set here, as Chromium does from the decoded image.
        let mut pictures: Pictures = HashMap::new();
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
                    let picture = natural_size(self.picture(src));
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
        // Each `<math>` it does not draw is refused where it is, as a picture that is not drawn is.
        for (id, why) in crate::mathml::lay_out(document)? {
            pictures.insert(id, Err(why));
        }
        // Each inline `<svg>` as an SVG image: its markup, in the SVG namespace, with the font its text inherits from
        // the component and the `color` its `currentColor` names set on its root, where Chromium's CSS cascade gives them.
        // shortcut: a `fill` or `stroke` inherited from HTML is not resolved; resolve it from the computed styles if a
        // component's SVG uses one.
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
                if !has("color") {
                    let Rgba(r, g, b, a) = rgba(&styles.clone_color());
                    root += &format!(r#" color="rgba({r}, {g}, {b}, {a})""#);
                }
            }
            // `width` and `height` sized the box, in any unit Stylo resolves (`ex` against the inherited font's x-height,
            // as Chromium does), and the picture fills that box through its viewBox, or in px without one: the markup
            // leaves them out, as the SVG reader takes only px. Taken off for the markup and put back.
            let Some(element) = document.get_node_mut(id).and_then(|node| node.element_data_mut()) else {
                continue;
            };
            let attrs = element.attrs.clone();
            element.attrs.retain(|a| a.name.ns != ns!() || !matches!(&*a.name.local, "width" | "height"));
            let markup = document.get_node(id).map(Node::outer_html).unwrap_or_default();
            if let Some(element) = document.get_node_mut(id).and_then(|node| node.element_data_mut()) {
                element.attrs = attrs;
            }
            let markup = format!("<svg{root}{}", markup.strip_prefix("<svg").unwrap_or(&markup));
            let src = format!("data:image/svg+xml;base64,{}", BASE64.encode(markup));
            let picture = match self.picture(&src) {
                Ok(Picture::Svg(_)) => Ok((Rc::from(src), None)),
                Ok(_) => Err(format!("it nests deeper than {} levels", crate::profile::svg::MAX_ELEMENT_DEPTH)),
                Err(e) => Err(e),
            };
            pictures.insert(id, picture);
        }
        Ok(pictures)
    }
}

/// The natural size of a decoded picture in px, `None` for an SVG without one; or why it is not drawn.
pub(crate) fn natural_size(picture: Result<Picture, String>) -> Result<Option<(f32, f32)>, String> {
    match picture? {
        Picture::Raster(image) => {
            let (w, h) = image.size();
            Ok(Some((w as f32, h as f32)))
        }
        Picture::Svg(svg) => Ok(svg.size),
        Picture::TooDeepSvg => Err(format!(
            "its SVG image's elements nest deeper than {} levels",
            crate::profile::svg::MAX_ELEMENT_DEPTH
        )),
    }
}

/// Each `<img>` and outermost inline `<svg>`'s picture by its node (`Renderer::resolve_with_pictures`).
/// An inline formatting context's layout and where its lines start (`Walk::inline_layout`).
pub(crate) type InlineLayout<'d> = (&'d TextLayout, (f64, f64));

pub(crate) type Pictures = HashMap<NodeId, Result<Picked, String>>;

impl Faces {
    /// No faces yet, for a document laid out with `blitz_fonts`'s `families`; `added` holds the blob of each font
    /// file the renderer added and `embedded` of each embedded font, in order.
    pub(crate) fn new(families: HashMap<(u64, u32), String>, added: &[u64], embedded: &[u64]) -> Self {
        // Each font file's blob by the order it was added, which a face names to PDFKit.
        let mut files: HashMap<u64, FaceFile> = HashMap::new();
        for (file, id) in (0u32..).zip(added) {
            files.insert(*id, FaceFile::Added(file));
        }
        for (font, id) in (0u32..).zip(embedded) {
            files.insert(*id, FaceFile::Embedded(font));
        }
        Faces {
            families,
            files,
            list: Vec::new(),
            fonts: Vec::new(),
            indices: HashMap::new(),
        }
    }
}

impl Walk<'_> {
    /// Fails on any element under `host` the walk does not draw, hidden ones and the `display: none` `<script>` and
    /// `<link>` included: those are not laid out, so the walk would not see them. Likewise CSS that would fetch.
    pub(crate) fn check(&self, host: NodeId) -> Result<(), String> {
        let mut stack = vec![host];
        while let Some(id) = stack.pop() {
            let node = self.node(id)?;
            // A document with a loader has its `<link>`s checked where they are loaded (`Renderer::paginate`).
            if let NodeData::Element(element) = &node.data
                && UNDRAWN_ELEMENTS.contains(&&*element.name.local)
                && !(self.backgrounds.is_some() && &*element.name.local == "link")
            {
                return Err(format!(
                    "<{}> is not drawn by the WASM renderer: render this component with Puppeteer",
                    element.name.local
                ));
            }
            // An `<img>` or inline `<svg>` is drawn as one picture: an SVG's content is read as an SVG image.
            let picture = self.pictures.get(&id);
            if let (NodeData::Element(element), Some(Err(e))) = (&node.data, picture) {
                return Err(format!("<{}> is not drawn by the WASM renderer: {e}", element.name.local));
            }
            if let NodeData::Element(element) = &node.data
                && picture.is_none()
                && &*element.name.local == "img"
                && element.name.ns == ns!(html)
            {
                let src = element.attr(blitz_dom::local_name!("src")).unwrap_or_default();
                if self.backgrounds.is_some() {
                    return Err(format!("<img src=\"{src}\"> is not loaded: {UNRESOLVED_URL}"));
                }
                return Err(format!(
                    "<img src=\"{src}\"> is not drawn by the WASM renderer: a component loads no file or URL; inline the image as a base64 data: URI, or render this component with Puppeteer"
                ));
            }
            // A table's parts nest as Blitz lays them out: it builds no anonymous table boxes, drops captions
            // and draws no row, row group or column box of its own.
            let parent = node
                .parent
                .and_then(|p| self.document.get_node(p))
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
                return Err(
                            "text directly inside a table, row group or row is not drawn by the WASM renderer (no anonymous cells): put it in a <td>, or render this component with Puppeteer".into(),
                        );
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
                        return Err(format!(
                            "the table caption {name} is not drawn by the WASM renderer: render this component with Puppeteer"
                        ));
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
                    return Err(format!(
                        "{name} is not drawn by the WASM renderer where it is: a table part outside its table, row group or row, or another box inside one (Blitz builds no anonymous table boxes); nest them as <table>, <tbody>, <tr> and <td> do, or render this component with Puppeteer"
                    ));
                }
                let unsupported_part = |property: &str| {
                    format!("CSS property '{property}' on the table part {name} is not drawn by the WASM renderer: render this component with Puppeteer")
                };
                if display.outside() == DisplayOutside::InternalTable || display.inside() == DisplayInside::Table {
                    // `position: relative` without an offset moves nothing (KaTeX's vertical lists are such cells). Blitz
                    // offsets a table's box and a cell's as Chromium does, but a row, row group or column has no box,
                    // and a collapsed-border table paints its cells' backgrounds on their grid slots.
                    let position = styles.get_box().position;
                    let p = styles.get_position();
                    let offset = !(p.top.is_auto() && p.right.is_auto() && p.bottom.is_auto() && p.left.is_auto());
                    let own_box = display.inside() == DisplayInside::Table
                        || (display.inside() == DisplayInside::TableCell
                            && styles.get_inherited_table().border_collapse == style::computed_values::border_collapse::T::Separate);
                    let relative = position == style::computed_values::position::T::Relative;
                    if relative && offset && !own_box {
                        return Err(unsupported_part("position: relative with an offset"));
                    }
                    if position != style::computed_values::position::T::Static && !relative {
                        return Err(unsupported_part("position"));
                    }
                    if styles.get_inherited_box().visibility == style::computed_values::visibility::T::Collapse {
                        return Err(unsupported_part("visibility: collapse"));
                    }
                }
                if display.outside() == DisplayOutside::InternalTable && display.inside() != DisplayInside::TableCell {
                    unsupported(&styles, &name, true)?;
                    if styles.get_effects().opacity < 1.0 {
                        return Err(unsupported_part("opacity"));
                    }
                }
                if display.inside() == DisplayInside::Table && styles.get_inherited_box().direction == style::computed_values::direction::T::Rtl {
                    return Err(unsupported_part("direction: rtl"));
                }
                if display.inside() == DisplayInside::TableCell {
                    // A collapsed-border table paints its cells' backgrounds and borders under them.
                    if transformed(&styles) {
                        return Err(unsupported_part("transform"));
                    }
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
                        return Err(format!(
                            "CSS property 'vertical-align' on the table cell {name} is not drawn by the WASM renderer (top, middle and bottom only): render this component with Puppeteer"
                        ));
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
                // With a loader, what CSS names is checked once loaded (`Renderer::paginate`) and drawn by the walk, but for
                // `border-image`, which nothing draws.
                if let Some(css) = fetches(&css)
                    && self.backgrounds.is_none()
                {
                    return Err(format!(
                        "CSS '{css}' in {place} is not loaded by the WASM renderer: render this component with Puppeteer"
                    ));
                }
                if self.backgrounds.is_some()
                    && node
                        .primary_styles()
                        .is_some_and(|s| !matches!(s.get_border().border_image_source, style::values::computed::Image::None))
                {
                    return Err(format!(
                        "CSS property 'border-image' on <{}> is not drawn by the WASM renderer: render this document with Puppeteer",
                        element.name.local
                    ));
                }
                // Blitz styles no `::marker` (a list marker takes its item's colour and font), and Stylo parses
                // `text-decoration-skip-ink` for Gecko only (an underline always skips ink).
                let lower = css.to_ascii_lowercase();
                let skip_ink = lower.split("text-decoration-skip-ink").skip(1).any(|rest| {
                    let value = rest.trim_start().trim_start_matches(':').trim_start();
                    !value.starts_with("auto")
                });
                for (needle, found) in [("::marker", lower.contains("::marker")), ("text-decoration-skip-ink", skip_ink)] {
                    if found {
                        return Err(format!(
                            "CSS '{needle}' in {place} is not drawn by the WASM renderer: render this component with Puppeteer"
                        ));
                    }
                }
            }
            if picture.is_none() {
                stack.extend(node.children.iter().copied());
            }
        }
        Ok(())
    }
}

/// An `<img>` or inline `<svg>`'s picture: its data URI and its natural size in px (`None` for an SVG without one).
pub(crate) type Picked = (Rc<str>, Option<(f32, f32)>);

/// The faces the runs of a deck's components are drawn in, each listed once.
pub(crate) struct Faces {
    /// The family of each font Blitz may pick, by its blob and index.
    families: HashMap<(u64, u32), String>,
    /// Where each font file Blitz may pick comes from, by its blob.
    files: HashMap<u64, FaceFile>,
    pub(crate) list: Vec<Face>,
    /// The font of each face in `list`.
    pub(crate) fonts: Vec<parley::FontData>,
    indices: HashMap<(u64, u32), usize>,
}

#[derive(Clone, Copy)]
enum FaceFile {
    /// The renderer's font file added in this place.
    Added(u32),
    /// The deck's embedded font in this place.
    Embedded(u32),
}

/// The walk over one component's laid-out boxes (or a whole document's), in paint order, appending to its display list.
pub(crate) struct Walk<'d> {
    pub(crate) document: &'d BaseDocument,
    pub(crate) faces: &'d mut Faces,
    /// Each `<img>` and inline `<svg>`'s picture and natural size (`resolve_with_pictures`).
    pub(crate) pictures: &'d Pictures,
    /// The render's effect buffers and mask budget, which a blurred shadow's mask is made with.
    pub(crate) effects: &'d mut Effects,
    pub(crate) ops: Vec<Op>,
    /// The bounds of the clips around `ops`, the component box's included, in px from the component box.
    pub(crate) clip: Rect,
    /// The box whose background the page canvas takes instead (a document's root or `<body>`, CSS Backgrounds 3
    /// §2.11.2): the walk leaves its background colour out. None for a component.
    pub(crate) canvas: Option<NodeId>,
    /// A paginated document's walk: the border box of each box with `box-decoration-break: clone`, in paint order, its
    /// background, border and shadows wrapped in a group at opacity 1 (no other group has it), which paginating paints
    /// once per fragment. None for a component, whose boxes never break.
    pub(crate) clones: Option<Vec<Rect>>,
    /// A paginated document's walk with the caller's loader (`paged::resources`): the picture of each `url()` its
    /// `background-image`s name, by URL, or why it is not drawn. None for a component and for a document without a
    /// loader, which load no file or URL.
    pub(crate) backgrounds: Option<&'d Backgrounds>,
    /// A paginated document's walk: each box fixed to the viewport, with its parent's border box (as `element` takes
    /// it) and the index in `ops` it paints at (none inside an ancestor's group), left out of `ops` to be walked on its
    /// own and repeated on every page, as Chromium prints it. None for a component, which draws them where they are.
    pub(crate) fixed: Option<Vec<FixedBox>>,
    /// The render's decoration pieces, against `text::draw::MAX_RENDER_DECORATION_PIECES` (`Renderer::decoration_pieces`).
    pub(crate) decoration_pieces: &'d mut usize,
}

/// A box fixed to the viewport (`Walk::fixed`): its id, its parent's border box, and the index in `ops` it paints at.
pub(crate) type FixedBox = (NodeId, (f64, f64), Option<usize>);

/// The picture of each background `url()` by its absolute URL (`Walk::backgrounds`).
pub(crate) type Backgrounds = HashMap<String, Result<Picked, String>>;

impl<'d> Walk<'d> {
    pub(crate) fn node(&self, id: NodeId) -> Result<&'d Node, String> {
        self.document.get_node(id).ok_or_else(|| format!("internal: no Blitz node #{id:?}"))
    }

    /// How far Blitz's rounding moved the border box of `id`: its unrounded position less that rounded, as Blitz rounds it
    /// (to the document's print zoom, half up).
    fn subpixel(&self, id: NodeId) -> Result<(f32, f32), String> {
        let mut unrounded = (0.0_f32, 0.0_f32);
        let mut walk = Some(id);
        while let Some(at) = walk {
            let node = self.node(at)?;
            unrounded.0 += node.unrounded_layout().location.x;
            unrounded.1 += node.unrounded_layout().location.y;
            walk = node.containing_block();
        }
        let z = self.document.print_zoom();
        let round = |v: f32| (v * z + 0.5).floor() / z;
        Ok((unrounded.0 - round(unrounded.0), unrounded.1 - round(unrounded.1)))
    }

    /// An element's name for an error, `<td>`.
    pub(crate) fn name(&self, id: NodeId) -> Result<String, String> {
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
            // An uncovered slot only matters to the edges around it: a table without visible borders draws as it lays out.
            let visible = borders.horizontal.iter().chain(&borders.vertical).any(|e| e.width > 0.0);
            if visible && covered.contains(&false) {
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
        // Each edge as (its rect, the edge, whether it is horizontal), the horizontal ones then the vertical ones.
        let mut edges: Vec<(Rect, &CollapsedEdge, bool)> = Vec::new();
        for r in 0..=borders.rows {
            for c in 0..borders.columns {
                let Some(edge) = h(r, c).filter(|e| e.width > 0.0) else { continue };
                let across = |c: usize| width(r.checked_sub(1).and_then(|r| v(r, Some(c)))).max(width(if r < borders.rows { v(r, Some(c)) } else { None }));
                let (y, half) = (line(&ys, r)?, f64::from(edge.width) / 2.0);
                edges.push((
                    Rect::new(line(&xs, c)? - across(c) / 2.0, y - half, line(&xs, c + 1)? + across(c + 1) / 2.0, y + half),
                    edge,
                    true,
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
                    false,
                ));
            }
        }
        // The wider edge, then the higher style, covers the corners it shares with another, as it wins their conflict.
        edges.sort_by(|a, b| a.1.width.total_cmp(&b.1.width));
        for (rect, edge, horizontal) in edges {
            let path = match edge.style {
                BorderStyle::Solid => rect_path(rect.x0 as f32, rect.y0 as f32, rect.width() as f32, rect.height() as f32, 0.0),
                // Each edge dashed along its own length, as Chromium paints a cell's.
                BorderStyle::Dashed | BorderStyle::Dotted => dashes(rect, horizontal, edge.style == BorderStyle::Dotted),
                style => {
                    return Err(format!(
                        "CSS property 'border-style: {}' on a collapsed table border is not drawn by the WASM renderer (solid, dashed and dotted only)",
                        css_keyword(&format!("{style:?}"))
                    ));
                }
            };
            let color = rgba(&edge.color);
            // Overlapping corners would show twice through a translucent border.
            if color.3 < 1.0 {
                return Err("a translucent collapsed table border is not drawn by the WASM renderer: render this component with Puppeteer".into());
            }
            self.fill(path, color, FillRule::NonZero);
        }
        Ok(())
    }

    /// One element box, its parent's border box at `parent`: background and border (unless `own_box` is false: a cell of a
    /// collapsed-border table, whose table draws them), its clip, text and children.
    pub(crate) fn element(&mut self, id: NodeId, parent: (f64, f64), own_box: bool) -> Result<(), String> {
        let node = self.node(id)?;
        if !matches!(node.data, NodeData::Element(_) | NodeData::AnonymousBlock(_)) {
            return Ok(());
        }
        let Some(styles) = node.primary_styles() else { return Ok(()) };
        if styles.get_box().display.is_none() {
            return Ok(());
        }
        // A box fixed to the viewport (its containing block the root's, not a transformed ancestor's), as Blitz places it.
        if self.fixed.is_some()
            && styles.get_box().position == style::computed_values::position::T::Fixed
            && node.containing_block() == Some(self.document.root_element().id)
        {
            // An ancestor's opacity, transform or clip gathers what it holds in a group of its own, so `ops` is that
            // group's, not the canvas's.
            let mut grouped = false;
            let mut up = node.parent;
            while let Some(at) = up {
                let ancestor = self.node(at)?;
                if let Some(s) = ancestor.primary_styles() {
                    let b = s.get_box();
                    grouped |= s.get_effects().opacity < 1.0
                        || !b.transform.0.is_empty()
                        || b.overflow_x != style::computed_values::overflow_x::T::Visible
                        || b.overflow_y != style::computed_values::overflow_x::T::Visible;
                }
                up = ancestor.parent;
            }
            let at = (!grouped).then_some(self.ops.len());
            if let Some(fixed) = &mut self.fixed {
                fixed.push((id, parent, at));
            }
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
        unsupported(&styles, &name, false)?;
        let b = styles.get_box();
        // Blitz leaves out a transform whose matrix is not 2D (rotateY(), perspective()), as no 3D context draws it.
        let flat = b.transform.0.is_empty() || b.transform.to_transform_3d_matrix(None).is_ok_and(|(m, _)| m.is_2d());
        if !flat || matches!(b.rotate, style::values::computed::Rotate::Rotate3D(x, y, ..) if x != 0.0 || y != 0.0) {
            return Err(format!(
                "CSS property 'transform' on {name} with a 3D function is not drawn by the WASM renderer (2D only): render this component with Puppeteer"
            ));
        }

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

        // The box's `transform` about its `transform-origin` (Blitz resolves both against its border box), from its border
        // box's corner into the component box's space. A transform that flattens the box draws nothing, as in Chromium;
        // one past f32 (`scale(1e38) scale(1e38)`) is drawn as nothing too, as its display-list matrix holds no number.
        let transform = node
            .transform()
            .as_deref()
            .map(|t| Affine::translate((origin.0, origin.1)) * *t * Affine::translate((-origin.0, -origin.1)));
        if transform.is_some_and(|t| !t.determinant().is_normal() || t.as_coeffs().iter().any(|&v| !(v as f32).is_finite())) {
            return Ok(());
        }
        // A transform group holds the box's paint and content, under it an opacity group the same, a clip only its
        // content: each collects its operations in `self.ops` and is pushed around them once they are drawn.
        let untransformed = transform.map(|_| std::mem::take(&mut self.ops));
        let around = self.clip;
        if let Some(t) = transform {
            // The clips' bounds, in the box's space, where its glyphs are measured against them.
            self.clip = t.inverse().transform_rect_bbox(around);
        }
        let outside = (opacity < 1.0).then(|| std::mem::take(&mut self.ops));
        let has_image = styles
            .get_background()
            .background_image
            .0
            .iter()
            .any(|image| !matches!(image, style::values::computed::Image::None));
        if !own_box && (has_image || !styles.get_effects().box_shadow.0.is_empty()) {
            let property = if has_image { "background-image" } else { "box-shadow" };
            return Err(format!(
                "CSS property '{property}' on the cell {name} of a collapsed-border table is not drawn by the WASM renderer: render this component with Puppeteer"
            ));
        }
        if own_box && !node.is_inline_with_only_block_children() {
            let first = self.ops.len();
            // Chromium's order: outer shadows, background colour, background images, inset shadows, border.
            self.shadows(&styles, &name, false, (border_box, radii), (padding_box, inner_radii))?;
            let current = styles.clone_color();
            let background = rgba(&styles.get_background().background_color.resolve_to_absolute(&current));
            if background.3 > 0.0 && self.canvas != Some(id) {
                self.fill(box_path(border_box, radii), background, FillRule::NonZero);
            }
            if has_image {
                self.gradients(&styles, &name, border_box, radii, padding_box)?;
            }
            self.shadows(&styles, &name, true, (border_box, radii), (padding_box, inner_radii))?;
            let collapsed =
                matches!(node.element_data().map(|e| &e.special_data), Some(SpecialElementData::TableRoot(table)) if table.collapsed_borders.is_some());
            if !collapsed {
                self.border(&styles, &name, border_box, padding_box, radii, inner_radii, widths)?;
            }
            if let Some(clones) = &mut self.clones
                && styles.get_border().box_decoration_break == BoxDecorationBreak::Clone
                && self.ops.len() > first
            {
                let ops = self.ops.split_off(first);
                self.ops.push(Op::Opacity { opacity: 1.0, ops });
                clones.push(border_box);
            }
        }
        // A picture in its content box, placed by `object-fit` and `object-position` and clipped to the box's inner
        // corners, as Chromium paints replaced content; it has no text or children to draw.
        if let Some(Ok((src, natural))) = self.pictures.get(&id) {
            let padding = [layout.padding.top, layout.padding.right, layout.padding.bottom, layout.padding.left].map(f64::from);
            let [top, right, bottom, left] = padding;
            // From its fractional layout position, as the text around it, with its edges snapped to device px
            // (the document's print zoom) as Chromium snaps replaced content: Blitz's whole px box put an image after "Lorem " up to
            // half a px off Chromium's (#923).
            let (dx, dy) = self.subpixel(id)?;
            let z = f64::from(self.document.print_zoom());
            let snap = |v: f64| (v * z).round() / z;
            let (x0, y0) = (padding_box.x0 + left + f64::from(dx), padding_box.y0 + top + f64::from(dy));
            let (x1, y1) = (padding_box.x1 - right + f64::from(dx), padding_box.y1 - bottom + f64::from(dy));
            let content = Rect::new(snap(x0), snap(y0), snap(x1), snap(y1));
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
            self.clip = around;
            if let (Some(t), Some(untransformed)) = (transform, untransformed) {
                let ops = std::mem::replace(&mut self.ops, untransformed);
                self.ops.push(Op::Transform {
                    matrix: t.as_coeffs().map(|v| v as f32),
                    ops,
                });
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
            self.marker(id, origin)?;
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
        self.clip = around;
        if let (Some(t), Some(untransformed)) = (transform, untransformed) {
            let ops = std::mem::replace(&mut self.ops, untransformed);
            self.ops.push(Op::Transform {
                matrix: t.as_coeffs().map(|v| v as f32),
                ops,
            });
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

    /// The border of a box. Solid sides alone are one ring when they share a colour, else a trapezoid per side (square
    /// corners only). Otherwise each side is drawn in its style and clipped to its trapezoid, as Chromium mitres the
    /// corners of dashed and dotted sides (a double border of one colour all round is its two rings): a double side
    /// is two stripes, the outer one a third of the width and the inner one a third from the inside, whole px as
    /// Chromium rounds them (blink's GetDoubleBorderStripeWidths), solid under 3 px; a dashed or dotted side is
    /// `dashes` along its full length (square corners only). An inset or outset side is a solid one, shaded. Any other
    /// border style is an error.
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
        let mut kinds = [BorderStyle::None; 4];
        for ((style, color, side), ((out, kind), width)) in sides.into_iter().zip(colors.iter_mut().zip(kinds.iter_mut()).zip(widths)) {
            match style {
                BorderStyle::None | BorderStyle::Hidden => {}
                _ if width <= 0.0 => {}
                BorderStyle::Solid | BorderStyle::Dashed | BorderStyle::Dotted | BorderStyle::Double => {
                    *out = rgba(&color.resolve_to_absolute(&current));
                    *kind = if style == BorderStyle::Double && width < 3.0 {
                        BorderStyle::Solid
                    } else {
                        style
                    };
                }
                // A solid side shaded as Chromium paints it (blink's CalculateBorderStyleColor with Color::Dark and
                // Color::Light): an inset box's top and left sides darker, its bottom and right ones lighter, an
                // outset box's the other way round.
                BorderStyle::Inset | BorderStyle::Outset => {
                    let darker = matches!(side, "top" | "left") == (style == BorderStyle::Inset);
                    *kind = BorderStyle::Solid;
                    *out = if name == "<hr>" && color.is_currentcolor() {
                        // Measured: Chromium paints an `<hr>` whose border colour is its `color` in these greys,
                        // whatever that colour.
                        if darker { HR_DARK } else { HR_LIGHT }
                    } else {
                        let Rgba(r, g, b, a) = rgba(&color.resolve_to_absolute(&current));
                        if (r, g, b) == (0, 0, 0) {
                            // Measured: Chromium shades black to these greys.
                            if darker { BLACK_DARK } else { BLACK_LIGHT }
                        } else {
                            let v = f64::from(r.max(g).max(b)) / 255.0;
                            let k = if darker { ((v - 0.33) / v).max(0.0) } else { (v + 0.33).min(1.0) / v };
                            let shade = |c: u8| (f64::from(c) / 255.0 * k * SHADE_SCALE).floor().min(255.0) as u8;
                            Rgba(shade(r), shade(g), shade(b), a)
                        }
                    };
                }
                other => {
                    return Err(format!(
                        "CSS property 'border-{side}-style: {}' on {name} is not drawn by the WASM renderer (solid, dashed, dotted, double, inset and outset only)",
                        css_keyword(&format!("{other:?}"))
                    ));
                }
            }
        }
        let visible: Vec<(usize, Rgba)> = colors.iter().copied().enumerate().filter(|(_, c)| c.3 > 0.0).collect();
        let Some(&(first_side, first)) = visible.first() else { return Ok(()) };
        let kind = |side: usize| kinds.get(side).copied().unwrap_or(BorderStyle::None);
        let square = radii.iter().all(|&(rx, ry)| rx <= 0.0 && ry <= 0.0);
        let (o, i) = (border_box, padding_box);
        let corners = [
            [(o.x0, o.y0), (o.x1, o.y0), (i.x1, i.y0), (i.x0, i.y0)],
            [(o.x1, o.y0), (o.x1, o.y1), (i.x1, i.y1), (i.x1, i.y0)],
            [(o.x1, o.y1), (o.x0, o.y1), (i.x0, i.y1), (i.x1, i.y1)],
            [(o.x0, o.y1), (o.x0, o.y0), (i.x0, i.y0), (i.x0, i.y1)],
        ];
        let trapezoid = |side: usize| {
            let mut path = BezPath::new();
            if let Some(points) = corners.get(side) {
                path.move_to(points[0]);
                for &point in &points[1..] {
                    path.line_to(point);
                }
                path.close_path();
            }
            path
        };
        let [top, right, bottom, left] = widths;
        // A side's full band, along the border box's whole edge.
        let band = |side: usize| match side {
            0 => Rect::new(o.x0, o.y0, o.x1, o.y0 + top),
            1 => Rect::new(o.x1 - right, o.y0, o.x1, o.y1),
            2 => Rect::new(o.x0, o.y1 - bottom, o.x1, o.y1),
            _ => Rect::new(o.x0, o.y0, o.x0 + left, o.y1),
        };
        if visible.iter().all(|&(side, _)| kind(side) == BorderStyle::Solid) {
            // A ring only when every side shows or the corners are round: a missing side would leave its outer and inner
            // edges on one line, which viewers antialias into a hairline (a left-only `<blockquote>` border).
            if visible.iter().all(|(_, c)| *c == first) && (visible.len() == 4 || !square) {
                // Measured: Chromium strokes the centre line of a square border of one width all round (`re S`), which
                // poppler snaps to whole pixels as it does not snap a ring.
                if square && visible.len() == 4 && widths.iter().all(|&w| w == top) {
                    self.ops.push(Op::Stroke {
                        path: box_path(border_box.inset(-top / 2.0), radii),
                        width: top as f32,
                        color: first,
                    });
                    return Ok(());
                }
                let mut ring = box_path(border_box, radii);
                ring.extend(box_path(padding_box, inner_radii));
                self.fill(ring, first, FillRule::EvenOdd);
                return Ok(());
            }
            if !square {
                return Err(format!(
                    "CSS property 'border-radius' on {name} with border colors that differ per side is not drawn by the WASM renderer"
                ));
            }
            if visible.iter().all(|(_, c)| c.3 >= 1.0) {
                // Opaque sides as Chromium paints them (blink's BoxBorderPainter): top, bottom, right, left, each its
                // full band, mitred only at a corner whose side is already painted in another colour (a side painted
                // later covers the corner). A band without a mitre is one rectangle, which poppler snaps to pixels.
                // The sides painted so far, a bit each.
                let mut painted = 0u8;
                for side in [0, 2, 1, 3] {
                    let Some(&(_, color)) = visible.iter().find(|&&(s, _)| s == side) else {
                        continue;
                    };
                    // The band's corners run outer start, outer end, inner end, inner start, clockwise.
                    let (start, end) = ((side + 3) % 4, (side + 1) % 4);
                    let [mitre_start, mitre_end] = [start, end].map(|adjacent| painted & (1 << adjacent) != 0 && colors.get(adjacent) != Some(&color));
                    painted |= 1 << side;
                    if !mitre_start && !mitre_end {
                        let b = band(side);
                        self.fill(
                            rect_path(b.x0 as f32, b.y0 as f32, b.width() as f32, b.height() as f32, 0.0),
                            color,
                            FillRule::NonZero,
                        );
                        continue;
                    }
                    // The trapezoid, its inner corner at an unmitred end moved out to the band's end.
                    let Some(&[outer_start, outer_end, inner_end, inner_start]) = corners.get(side) else {
                        continue;
                    };
                    let along = |(x, y): (f64, f64), outer: (f64, f64)| if side % 2 == 0 { (outer.0, y) } else { (x, outer.1) };
                    let mut path = BezPath::new();
                    path.move_to(outer_start);
                    path.line_to(outer_end);
                    path.line_to(if mitre_end { inner_end } else { along(inner_end, outer_end) });
                    path.line_to(if mitre_start { inner_start } else { along(inner_start, outer_start) });
                    path.close_path();
                    self.fill(path, color, FillRule::NonZero);
                }
                return Ok(());
            }
            if visible.iter().all(|(_, c)| *c == first) {
                // One path, so sides that meet leave no seam along their mitre.
                let mut sides = BezPath::new();
                for &(side, _) in &visible {
                    sides.extend(trapezoid(side));
                }
                self.fill(sides, first, FillRule::NonZero);
                return Ok(());
            }
            for (side, color) in visible {
                self.fill(trapezoid(side), color, FillRule::NonZero);
            }
            return Ok(());
        }
        // The border box shrunk by `by` (top, right, bottom, left), its corners less those widths.
        let shrunk = |by: [f64; 4]| {
            let [top, right, bottom, left] = by;
            let [tl, tr, br, bl] = radii;
            let inner = |(rx, ry): (f64, f64), wx: f64, wy: f64| ((rx - wx).max(0.0), (ry - wy).max(0.0));
            box_path(
                Rect::new(border_box.x0 + left, border_box.y0 + top, border_box.x1 - right, border_box.y1 - bottom),
                [inner(tl, left, top), inner(tr, right, top), inner(br, right, bottom), inner(bl, left, bottom)],
            )
        };
        let outer_stripe = widths.map(|w| ((w / 3.0).floor() + if w.rem_euclid(3.0) >= 2.0 { 1.0 } else { 0.0 }).round());
        let inner_stripe = widths.map(|w| ((w * 2.0 / 3.0).floor() + if w.rem_euclid(3.0) == 1.0 { 1.0 } else { 0.0 }).round());
        let uniform = visible.len() == 4 && visible.iter().all(|&(side, c)| c == first && kind(side) == kind(first_side));
        for (side, color) in visible {
            let (path, even_odd) = match kind(side) {
                BorderStyle::Solid => {
                    let mut ring = box_path(border_box, radii);
                    ring.extend(box_path(padding_box, inner_radii));
                    (ring, true)
                }
                BorderStyle::Double => {
                    let mut stripes = box_path(border_box, radii);
                    stripes.extend(shrunk(outer_stripe));
                    stripes.extend(shrunk(inner_stripe));
                    stripes.extend(box_path(padding_box, inner_radii));
                    (stripes, true)
                }
                style => {
                    // shortcut: a dashed or dotted side with rounded corners (Chromium strokes the rounded centre line
                    // of the whole border) is refused; draw it if a component needs it.
                    if !square {
                        return Err(format!(
                            "CSS property 'border-radius' on {name} with a dashed or dotted border is not drawn by the WASM renderer: render this component with Puppeteer"
                        ));
                    }
                    (dashes(band(side), side % 2 == 0, style == BorderStyle::Dotted), false)
                }
            };
            if uniform && kind(side) == BorderStyle::Double {
                // Measured: Chromium strokes the centre line of each stripe of a square border of one width all round.
                if square && widths.iter().all(|&w| w == top) {
                    let (outer, inner) = (outer_stripe[0], top - inner_stripe[0]);
                    for (inset, width) in [(outer / 2.0, outer), (top - inner / 2.0, inner)] {
                        self.ops.push(Op::Stroke {
                            path: box_path(border_box.inset(-inset), radii),
                            width: width as f32,
                            color,
                        });
                    }
                    return Ok(());
                }
                self.ops.push(Op::Fill { path, even_odd, color });
                return Ok(());
            }
            let fill = Op::Fill { path, even_odd, color };
            self.ops.push(Op::Clip {
                path: trapezoid(side),
                ops: vec![fill],
            });
        }
        Ok(())
    }

    /// The box's outer (`inset` false) or inset `box-shadow`s, the first listed on top, as Chromium paints them
    /// (CSS Backgrounds 3 §7.1): the border box (an inset one's padding box) grown (shrunk) by the spread with its radii,
    /// moved by the offset, blurred by a Gaussian of half the blur radius; an outer one is clipped to outside the border
    /// box, an inset one is what lies outside its shape, clipped to the padding box. Each box is (its rect, its radii).
    fn shadows(
        &mut self,
        styles: &ComputedValues,
        name: &str,
        inset: bool,
        border: (Rect, [(f64, f64); 4]),
        padding: (Rect, [(f64, f64); 4]),
    ) -> Result<(), String> {
        let current = styles.clone_color();
        for shadow in styles.get_effects().box_shadow.0.iter().rev() {
            let color = rgba(&shadow.base.color.resolve_to_absolute(&current));
            if shadow.inset != inset || color.3 <= 0.0 {
                continue;
            }
            let (dx, dy) = (f64::from(shadow.base.horizontal.px()), f64::from(shadow.base.vertical.px()));
            let sigma = f64::from(shadow.base.blur.px()) / 2.0;
            let ((rect, radii), spread) = if inset {
                (padding, -f64::from(shadow.spread.px()))
            } else {
                (border, f64::from(shadow.spread.px()))
            };
            // A radius grows with a spread, less so when smaller than it (§7.1.1), and shrinks with a negative one.
            let grown = |r: f64| {
                if r <= 0.0 {
                    0.0
                } else if spread > 0.0 && r < spread {
                    r + spread * (1.0 + (r / spread - 1.0).powi(3))
                } else {
                    (r + spread).max(0.0)
                }
            };
            let cast = Rect::new(rect.x0 - spread + dx, rect.y0 - spread + dy, rect.x1 + spread + dx, rect.y1 + spread + dy);
            let empty = cast.width() <= 0.0 || cast.height() <= 0.0;
            if empty && !inset {
                continue;
            }
            let shape = if empty {
                BezPath::new()
            } else {
                box_path(cast, radii.map(|(x, y)| (grown(x), grown(y))))
            };
            // The mask's whole-px rectangle: the shape and, inset, the padding box, with the blur's reach around them.
            let reach = SHADOW_SIGMAS * sigma + 1.0;
            let covered = if inset { rect.union(cast.abs()) } else { cast };
            let area = covered.inflate(reach, reach).expand();
            let clip = if inset {
                box_path(rect, radii)
            } else {
                // Outside the border box: a frame around it drawn the other way round, so that nonzero leaves it out.
                let frame = area.union(border.0).inflate(1.0, 1.0);
                let mut path = BezPath::new();
                path.move_to((frame.x0, frame.y0));
                path.line_to((frame.x0, frame.y1));
                path.line_to((frame.x1, frame.y1));
                path.line_to((frame.x1, frame.y0));
                path.close_path();
                path.extend(box_path(border.0, border.1));
                path
            };
            let op = if sigma <= 0.0 && inset {
                let mut path = rect_path(area.x0 as f32, area.y0 as f32, area.width() as f32, area.height() as f32, 0.0);
                path.extend(shape);
                Op::Fill { path, even_odd: true, color }
            } else if sigma <= 0.0 {
                Op::Fill {
                    path: shape,
                    even_odd: false,
                    color,
                }
            } else {
                let (x, y, width, height) = (area.x0 as i32, area.y0 as i32, area.width() as u32, area.height() as u32);
                let Some(alpha) = self.effects.box_shadow_mask(&shape, (x, y, width, height), sigma as f32, inset) else {
                    return Err(format!(
                        "CSS property 'box-shadow' on {name} is not drawn by the WASM renderer: the render's shadows pass {MAX_RENDER_SAMPLES} mask samples"
                    ));
                };
                Op::Shadow {
                    x,
                    y,
                    width,
                    height,
                    color,
                    alpha: alpha.into(),
                }
            };
            self.ops.push(Op::Clip { path: clip, ops: vec![op] });
        }
        Ok(())
    }

    /// The box's `linear-gradient()` and `radial-gradient()` background layers, the last listed at the bottom, each
    /// sized to the padding box (the background positioning area) and painted over the border box, as Chromium paints
    /// them (CSS Images 3 §3): stops without a position spread evenly between their neighbours, a position before an
    /// earlier one moved up to it.
    fn gradients(&mut self, styles: &ComputedValues, name: &str, border_box: Rect, radii: [(f64, f64); 4], padding_box: Rect) -> Result<(), String> {
        use style::properties::longhands::{background_clip, background_origin, background_position_x, background_position_y, background_size};
        let unsupported = |what: &str| format!("CSS {what} on {name} is not drawn by the WASM renderer: render this component with Puppeteer");
        let background = styles.get_background();
        let layered = background
            .background_size
            .0
            .iter()
            .all(|v| *v == background_size::single_value::get_initial_value())
            && background
                .background_position_x
                .0
                .iter()
                .all(|v| *v == background_position_x::single_value::get_initial_value())
            && background
                .background_position_y
                .0
                .iter()
                .all(|v| *v == background_position_y::single_value::get_initial_value())
            && background
                .background_origin
                .0
                .iter()
                .all(|v| *v == background_origin::single_value::get_initial_value())
            && background
                .background_clip
                .0
                .iter()
                .all(|v| *v == background_clip::single_value::get_initial_value());
        // shortcut: the gradient pads past the padding box into the border area, where Chromium repeats it as a tile;
        // only a dashed, dotted, double or translucent border shows the difference. Tile it if a component needs it.
        if !layered {
            return Err(unsupported(
                "property 'background-size', 'background-position', 'background-origin' or 'background-clip' with a background-image",
            ));
        }
        let current = styles.clone_color();
        let (w, h) = (padding_box.width(), padding_box.height());
        for (layer, image) in background.background_image.0.iter().enumerate().rev() {
            let gradient = match image {
                style::values::computed::Image::None => continue,
                style::values::computed::Image::Gradient(gradient) => gradient,
                // A document's url() image, with a loader: its picture at its natural size (an SVG without one fills the
                // padding box) from the padding box's corner, repeated as `background-repeat` says over the border box
                // it is clipped to (CSS Backgrounds 3 §3.4, §3.6).
                style::values::computed::Image::Url(url) if self.backgrounds.is_some() => {
                    let picked = url.url().and_then(|url| self.backgrounds.and_then(|b| b.get(url.as_str())));
                    let (src, natural) = match picked {
                        Some(Ok(picked)) => picked.clone(),
                        Some(Err(e)) => return Err(format!("CSS property 'background-image' on {name} is not drawn by the WASM renderer: {e}")),
                        None => return Err(format!("CSS property 'background-image' on {name} is not loaded: {UNRESOLVED_URL}")),
                    };
                    let (tile_w, tile_h) = natural.map_or((w, h), |(w, h)| (f64::from(w), f64::from(h)));
                    let repeat = &background.background_repeat.0;
                    let Some(BackgroundRepeat(repeat_x, repeat_y)) = repeat.get(layer % repeat.len().max(1)) else {
                        continue;
                    };
                    // Where the tiles start along one axis: once at the padding edge, or every tile size from before the
                    // border edge to past the far one.
                    let starts = |repeat: &BackgroundRepeatKeyword, start: f64, size: f64, (near, far): (f64, f64)| -> Result<Vec<f64>, String> {
                        match repeat {
                            BackgroundRepeatKeyword::NoRepeat => Ok(vec![start]),
                            BackgroundRepeatKeyword::Repeat => {
                                let first = start - ((start - near) / size).ceil() * size;
                                let count = ((far - first) / size).ceil();
                                if count.is_nan() || count > MAX_BACKGROUND_TILES as f64 {
                                    return Err(format!(
                                        "CSS property 'background-image' on {name} repeats its image more than {MAX_BACKGROUND_TILES} times: give it a larger image"
                                    ));
                                }
                                Ok((0..count as usize).map(|i| first + i as f64 * size).collect())
                            }
                            BackgroundRepeatKeyword::Space | BackgroundRepeatKeyword::Round => Err(unsupported("'background-repeat: space' or 'round'")),
                        }
                    };
                    if !(tile_w > 0.0 && tile_h > 0.0) {
                        continue;
                    }
                    let xs = starts(repeat_x, padding_box.x0, tile_w, (border_box.x0, border_box.x1))?;
                    let ys = starts(repeat_y, padding_box.y0, tile_h, (border_box.y0, border_box.y1))?;
                    if xs.len() * ys.len() > MAX_BACKGROUND_TILES {
                        return Err(format!(
                            "CSS property 'background-image' on {name} repeats its image more than {MAX_BACKGROUND_TILES} times: give it a larger image"
                        ));
                    }
                    let mut tiles = Vec::with_capacity(xs.len() * ys.len());
                    for &y in &ys {
                        for &x in &xs {
                            tiles.push(Op::Image {
                                x: x as f32,
                                y: y as f32,
                                width: tile_w as f32,
                                height: tile_h as f32,
                                src: src.clone(),
                            });
                        }
                    }
                    self.ops.push(Op::Clip {
                        path: box_path(border_box, radii),
                        ops: tiles,
                    });
                    continue;
                }
                _ => return Err(unsupported("property 'background-image' other than linear-gradient() and radial-gradient()")),
            };
            // Where its stops lie before any is placed past 0 to 1.
            let (geometry, items, flags, method) = match &**gradient {
                GenericGradient::Linear {
                    direction,
                    items,
                    flags,
                    color_interpolation_method,
                    ..
                } => {
                    use style::values::computed::LineDirection;
                    // The direction, down the page positive; a corner's is at right angles to the diagonal between the
                    // other two corners.
                    let (ux, uy) = match direction {
                        LineDirection::Angle(angle) => {
                            let (sin, cos) = angle.radians64().sin_cos();
                            (sin, -cos)
                        }
                        LineDirection::Horizontal(HorizontalPositionKeyword::Right) => (1.0, 0.0),
                        LineDirection::Horizontal(HorizontalPositionKeyword::Left) => (-1.0, 0.0),
                        LineDirection::Vertical(VerticalPositionKeyword::Top) => (0.0, -1.0),
                        LineDirection::Vertical(VerticalPositionKeyword::Bottom) => (0.0, 1.0),
                        LineDirection::Corner(x, y) => {
                            let sx = if *x == HorizontalPositionKeyword::Right { 1.0 } else { -1.0 };
                            let sy = if *y == VerticalPositionKeyword::Bottom { 1.0 } else { -1.0 };
                            let norm = w.hypot(h).max(f64::MIN_POSITIVE);
                            (sx * h / norm, sy * w / norm)
                        }
                    };
                    let half = ((w * ux).abs() + (h * uy).abs()) / 2.0;
                    let c = padding_box.center();
                    let line = Gradient::Linear {
                        x1: (c.x - ux * half) as f32,
                        y1: (c.y - uy * half) as f32,
                        x2: (c.x + ux * half) as f32,
                        y2: (c.y + uy * half) as f32,
                    };
                    (line, items, *flags, color_interpolation_method)
                }
                GenericGradient::Radial {
                    shape,
                    position,
                    items,
                    flags,
                    color_interpolation_method,
                    ..
                } => {
                    let at = |length: &style::values::computed::LengthPercentage, basis: f64| f64::from(length.resolve(CSSPixelLength::new(basis as f32)).px());
                    let (cx, cy) = (at(&position.horizontal, w), at(&position.vertical, h));
                    // The distances from the centre to the nearer and the farther side, across and down.
                    let (near_x, far_x) = (cx.abs().min((w - cx).abs()), cx.abs().max((w - cx).abs()));
                    let (near_y, far_y) = (cy.abs().min((h - cy).abs()), cy.abs().max((h - cy).abs()));
                    let (rx, ry) = match shape {
                        GenericEndingShape::Circle(GenericCircle::Radius(r)) => (f64::from(r.0.px()), f64::from(r.0.px())),
                        GenericEndingShape::Circle(GenericCircle::Extent(extent)) => {
                            let r = match extent {
                                ShapeExtent::ClosestSide | ShapeExtent::Contain => near_x.min(near_y),
                                ShapeExtent::FarthestSide => far_x.max(far_y),
                                ShapeExtent::ClosestCorner => near_x.hypot(near_y),
                                ShapeExtent::FarthestCorner | ShapeExtent::Cover => far_x.hypot(far_y),
                            };
                            (r, r)
                        }
                        GenericEndingShape::Ellipse(GenericEllipse::Radii(x, y)) => (at(&x.0, w), at(&y.0, h)),
                        // A corner's ellipse has the aspect of its side's and passes through the corner.
                        GenericEndingShape::Ellipse(GenericEllipse::Extent(extent)) => match extent {
                            ShapeExtent::ClosestSide | ShapeExtent::Contain => (near_x, near_y),
                            ShapeExtent::FarthestSide => (far_x, far_y),
                            ShapeExtent::ClosestCorner => (near_x * std::f64::consts::SQRT_2, near_y * std::f64::consts::SQRT_2),
                            ShapeExtent::FarthestCorner | ShapeExtent::Cover => (far_x * std::f64::consts::SQRT_2, far_y * std::f64::consts::SQRT_2),
                        },
                    };
                    let ellipse = Gradient::Radial {
                        cx: (padding_box.x0 + cx) as f32,
                        cy: (padding_box.y0 + cy) as f32,
                        rx: rx as f32,
                        ry: ry as f32,
                    };
                    (ellipse, items, *flags, color_interpolation_method)
                }
                GenericGradient::Conic { .. } => return Err(unsupported("conic-gradient()")),
            };
            if flags.contains(GradientFlags::REPEATING) {
                return Err(unsupported("repeating-linear-gradient() or repeating-radial-gradient()"));
            }
            // A gradient of legacy colours (hex, rgb(), named) interpolates in sRGB, as PDF does.
            // shortcut: a default-method gradient with a modern colour (oklch()) interpolates in Oklab in Chromium and in
            // sRGB here; split its stops if a component needs it.
            if !flags.contains(GradientFlags::HAS_DEFAULT_COLOR_INTERPOLATION_METHOD) && method.space != style::color::ColorSpace::Srgb {
                return Err(unsupported("gradient interpolated in a color space other than sRGB"));
            }
            // The length the stops' positions are taken along: the gradient line, or the ellipse's x radius.
            let ray = f64::from(match geometry {
                Gradient::Linear { x1, y1, x2, y2 } => (x2 - x1).hypot(y2 - y1),
                // An ellipse without height is empty too.
                Gradient::Radial { rx, ry, .. } => {
                    if ry > 0.0 {
                        rx
                    } else {
                        0.0
                    }
                }
            });
            let path = box_path(border_box, radii);
            // Each stop's offset along the ray, where it has one, and colour.
            let mut stops: Vec<(Option<f64>, Rgba)> = Vec::with_capacity(items.len());
            for item in items.iter() {
                stops.push(match item {
                    GenericGradientItem::SimpleColorStop(color) => (None, rgba(&color.resolve_to_absolute(&current))),
                    GenericGradientItem::ComplexColorStop { color, position } => {
                        let px = f64::from(position.resolve(CSSPixelLength::new(ray as f32)).px());
                        (Some(if ray > 0.0 { px / ray } else { 0.0 }), rgba(&color.resolve_to_absolute(&current)))
                    }
                    GenericGradientItem::InterpolationHint(_) => return Err(unsupported("gradient interpolation hint")),
                });
            }
            let Some(&(_, last)) = stops.last() else { continue };
            // A zero-size ending shape or gradient line (an empty box) shows its last colour.
            if ray <= 0.0 {
                self.fill(path, last, FillRule::NonZero);
                continue;
            }
            let count = stops.len();
            if let Some(stop) = stops.first_mut() {
                stop.0 = Some(stop.0.unwrap_or(0.0));
            }
            if let Some(stop) = stops.last_mut() {
                stop.0 = Some(stop.0.unwrap_or(1.0));
            }
            let mut furthest = f64::NEG_INFINITY;
            for stop in &mut stops {
                if let Some(offset) = &mut stop.0 {
                    *offset = offset.max(furthest);
                    furthest = *offset;
                }
            }
            let mut resolved: Vec<(f64, Rgba)> = Vec::with_capacity(count);
            let mut before = 0;
            for (index, &(offset, color)) in stops.iter().enumerate() {
                let offset = match offset {
                    Some(offset) => {
                        before = index;
                        offset
                    }
                    None => {
                        let from = stops.get(before).and_then(|s| s.0).unwrap_or(0.0);
                        let (after, to) = stops
                            .iter()
                            .enumerate()
                            .skip(index)
                            .find_map(|(i, s)| s.0.map(|o| (i, o)))
                            .unwrap_or((count - 1, 1.0));
                        from + (to - from) * (index - before) as f64 / (after - before) as f64
                    }
                };
                resolved.push((offset, color));
            }
            // Stops outside 0 to 1 stretch the gradient to reach them.
            let (low, high) = (resolved.first().map_or(0.0, |s| s.0).min(0.0), resolved.last().map_or(1.0, |s| s.0).max(1.0));
            let (low32, high32) = (low as f32, high as f32);
            let gradient = match geometry {
                Gradient::Linear { x1, y1, x2, y2 } => Gradient::Linear {
                    x1: x1 + (x2 - x1) * low32,
                    y1: y1 + (y2 - y1) * low32,
                    x2: x1 + (x2 - x1) * high32,
                    y2: y1 + (y2 - y1) * high32,
                },
                Gradient::Radial { cx, cy, rx, ry } => {
                    // shortcut: a radial stop before the centre is refused; resolve the colour at the centre if a
                    // component needs it.
                    if low < 0.0 {
                        return Err(unsupported("radial-gradient() stop at a negative position"));
                    }
                    Gradient::Radial {
                        cx,
                        cy,
                        rx: rx * high32,
                        ry: ry * high32,
                    }
                }
            };
            let low = if matches!(gradient, Gradient::Radial { .. }) { 0.0 } else { low };
            // PDF interpolates colour and alpha apart where CSS interpolates premultiplied colours: a transparent stop
            // takes the colour of each neighbour on its side, so that nothing darkens towards it.
            let mut out: Vec<(f32, Rgba)> = Vec::with_capacity(resolved.len() + 2);
            for (index, &(offset, color)) in resolved.iter().enumerate() {
                let offset = ((offset - low) / (high - low)) as f32;
                if color.3 > 0.0 {
                    out.push((offset, color));
                    continue;
                }
                let tint = |neighbour: Option<&(f64, Rgba)>| neighbour.map_or(color, |&(_, Rgba(r, g, b, _))| Rgba(r, g, b, 0.0));
                let (previous, next) = (tint(index.checked_sub(1).and_then(|i| resolved.get(i))), tint(resolved.get(index + 1)));
                out.push((offset, if index == 0 { next } else { previous }));
                if index > 0 && index + 1 < resolved.len() && next != previous {
                    out.push((offset, next));
                }
            }
            self.ops.push(Op::Gradient { path, gradient, stops: out });
        }
        Ok(())
    }

    /// The text of `id` when it holds an inline formatting context, its border box at `origin`: the inline
    /// backgrounds, then one text run per glyph run, in the face Blitz picked and at its pen position.
    fn text(&mut self, id: NodeId, origin: (f64, f64)) -> Result<(), String> {
        let Some((text, (x, y))) = self.inline_layout(id, origin)? else {
            return Ok(());
        };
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
                    // The run's content area: its font's ascent and descent in whole device px, as blink's FontMetrics
                    // rounds them (AscentDescentWithHacks).
                    let metrics = run.run().font_metrics();
                    let z = f64::from(self.document.print_zoom());
                    let (left, baseline) = (x + f64::from(run.offset()), y + f64::from(run.baseline()));
                    let rect = Rect::new(
                        left,
                        baseline - (f64::from(metrics.ascent) * z).round() / z,
                        left + f64::from(run.advance()),
                        baseline + (f64::from(metrics.descent) * z).round() / z,
                    );
                    self.fill(
                        rect_path(rect.x0 as f32, rect.y0 as f32, rect.width() as f32, rect.height() as f32, 0.0),
                        background,
                        FillRule::NonZero,
                    );
                }
            }
        }
        // An inside bullet: the no-break space Blitz starts the item's first line with for it (its `layout/list.rs`)
        // is drawn as the bullet's shape, not as text, as Chromium paints it.
        let bullet = match self.node(id)?.element_data().and_then(|e| e.list_item_data.as_deref()) {
            Some(ListItemLayout {
                marker: Marker::Char(kind),
                position: ListItemLayoutPosition::Inside,
                ..
            }) if text.text.starts_with('\u{a0}') => Some(*kind),
            _ => None,
        };
        let marker = bullet.map_or(0, |_| '\u{a0}'.len_utf8());
        for (index, line) in text.layout.lines().enumerate() {
            // A shaped run holds the text of every style drawn in one face and size; its glyph runs split it where the
            // style changes, in visual order. `skip` counts the clusters of the current run its earlier glyph runs drew.
            let mut current = None;
            let mut skip = 0;
            let last = line
                .items()
                .enumerate()
                .filter(|(_, item)| matches!(item, PositionedLayoutItem::GlyphRun(_)))
                .map(|(i, _)| i)
                .last();
            for (item_index, item) in line.items().enumerate() {
                let PositionedLayoutItem::GlyphRun(run) = item else { continue };
                if current != Some(run.run().index()) {
                    current = Some(run.run().index());
                    skip = 0;
                }
                if let Some(kind) = bullet
                    && index == 0
                    && item_index == 0
                {
                    let styles = self.node(id)?.primary_styles().ok_or("internal: a list item without styles")?;
                    let ascent = run.run().font_metrics().ascent;
                    self.bullet(
                        kind,
                        x + f64::from(run.offset()),
                        y + f64::from(run.baseline()),
                        ascent,
                        rgba(&styles.clone_color()),
                    );
                }
                // Underlines and overlines under the text, line-throughs over it, as Chromium paints them.
                // Chromium leaves a line's trailing spaces, which hang past its end, undecorated.
                let m = line.metrics();
                let hanging = if Some(item_index) == last { m.hanging_advance } else { 0.0 };
                // Chromium's baseline in device px (the document's print zoom a px): the line's top, half its leading
                // floored and its ascent (its runs' largest), each whole device px; a raised or lowered run keeps its
                // offset.
                let z = f64::from(self.document.print_zoom());
                let (mut ascent, mut descent) = (0.0_f64, 0.0_f64);
                for line_run in line.runs() {
                    let metrics = line_run.font_metrics();
                    ascent = ascent.max((f64::from(metrics.ascent) * z).round());
                    descent = descent.max((f64::from(metrics.descent) * z).round());
                }
                let leading = (f64::from(m.line_height) * z).round() - ascent - descent;
                let line_baseline = ((y + f64::from(m.block_min_coord)) * z).round() + (leading / 2.0).floor() + ascent;
                let baseline = line_baseline + (f64::from(run.baseline() - m.baseline) * z).round();
                let (under, over) = self.decorations(&run, (x, y), baseline, hanging)?;
                self.ops.extend(under);
                skip += self.run(&run, id, &text.text, (x, y), skip, marker)?;
                self.ops.extend(over);
            }
        }
        Ok(())
    }

    /// The `text-decoration` lines of one glyph run of an inline formatting context whose content box is at `at`: those
    /// of each decorating box from the run's own box up, a decoration reaching the in-flow text inside its box but not
    /// into a float, an absolutely positioned box or an atomic inline (CSS Text Decoration 3 §2.1). Each is placed and
    /// sized from the decorating box's font as Chromium draws it (blink's TextDecorationInfo, measured with its PDF
    /// output), in device px (the document's print zoom): `auto` thickness a tenth of the font size, at least 1, drawn cut to whole
    /// device px; an underline below the baseline by half the thickness rounded up (at least 1), or by
    /// `text-underline-offset`; an overline on the font's whole ascent; a line-through centred a third of that ascent
    /// above the baseline; each line's top at a whole device px. A double line's second stripe is the thickness plus 1
    /// further from the text. Underlines and
    /// overlines skip the glyphs' ink by the thickness each side (`text-decoration-skip-ink: auto`). Returns the
    /// underlines and overlines, drawn under the text, and the line-throughs, drawn over it. `base` is the run's baseline
    /// as Chromium places it, in device px; `hanging` is the width of the run's trailing spaces that end its line, left
    /// undecorated.
    fn decorations(&mut self, run: &GlyphRun<'_, TextBrush>, at: (f64, f64), base: f64, hanging: f32) -> Result<(Vec<Op>, Vec<Op>), String> {
        let (mut under, mut over) = (Vec::new(), Vec::new());
        let glyphs = run.run();
        let (metrics, size) = (glyphs.font_metrics(), glyphs.font_size());
        let (x0, x1) = (at.0 + f64::from(run.offset()), at.0 + f64::from(run.offset() + run.advance() - hanging));
        if x1 <= x0 || size <= 0.0 {
            return Ok((under, over));
        }
        let drawn = TextDecorationLine::UNDERLINE | TextDecorationLine::OVERLINE | TextDecorationLine::LINE_THROUGH;
        let mut walk = Some(run.style().brush.id);
        while let Some(id) = walk {
            let node = self.node(id)?;
            walk = node.parent;
            let Some(styles) = node.primary_styles() else { continue };
            let (b, text) = (styles.get_box(), styles.get_text());
            let lines = text.text_decoration_line;
            if lines.intersects(drawn) && !b.display.is_contents() && text.text_decoration_style != DecorationStyle::None {
                // In device px: Chromium rounds decorations to whole device px, the print zoom of them a CSS px.
                let z = f64::from(self.document.print_zoom());
                let font_size = f64::from(styles.get_font().font_size.computed_size().px());
                let ratio = font_size / f64::from(size);
                let length = |l: &style::values::computed::LengthPercentage| f64::from(l.resolve(CSSPixelLength::new(font_size as f32)).px()) * z;
                let auto = (font_size * z / 10.0).max(1.0);
                let thickness = match &text.text_decoration_thickness {
                    GenericTextDecorationLength::Auto => auto,
                    GenericTextDecorationLength::FromFont if metrics.underline_size > 0.0 => f64::from(metrics.underline_size) * ratio * z,
                    GenericTextDecorationLength::FromFont => auto,
                    GenericTextDecorationLength::LengthPercentage(l) => length(l),
                };
                let whole = thickness.floor().max(1.0);
                let ascent = (f64::from(metrics.ascent) * ratio * z).round();
                let color = rgba(&text.text_decoration_color.resolve_to_absolute(&styles.clone_color()));
                let offset = styles.get_inherited_text().text_underline_offset.non_auto().map(|l| length(&l));
                let style = text.text_decoration_style;
                let kinds = [
                    (
                        TextDecorationLine::UNDERLINE,
                        base + offset.unwrap_or_else(|| (thickness / 2.0).ceil().max(1.0)),
                        1.0,
                    ),
                    (TextDecorationLine::OVERLINE, base - ascent - whole, -1.0),
                    (TextDecorationLine::LINE_THROUGH, base - ascent / 3.0 - thickness / 2.0, 1.0),
                ];
                for (kind, top, away) in kinds {
                    if !lines.contains(kind) {
                        continue;
                    }
                    let top = top.round();
                    let stripe = Rect::new(x0, top / z, x1, (top + whole) / z);
                    let height = stripe.height();
                    // Half waves and dashes against the render's budget, which the slide path shares (text::draw): a
                    // huge letter-spacing makes millions, and a wave's x stops growing past 1e16 (#1023). A dash and
                    // its gap are at least two thicknesses, and a line of more than MAX_DASHES is solid.
                    let pieces = match style {
                        DecorationStyle::Wavy => ((x1 - x0) / (3.0 * height)).ceil(),
                        DecorationStyle::Dotted | DecorationStyle::Dashed => ((x1 - x0) / (2.0 * height)).min(MAX_DASHES).ceil(),
                        _ => 0.0,
                    };
                    let total = *self.decoration_pieces as f64 + pieces;
                    if !total.is_finite() || total > MAX_RENDER_DECORATION_PIECES as f64 {
                        return Err(format!(
                            "CSS property 'text-decoration' on {} is not drawn by the WASM renderer: the render's underlines and strikes pass {MAX_RENDER_DECORATION_PIECES} dashes and waves",
                            self.name(id)?
                        ));
                    }
                    // A whole count within the budget, so the cast is exact.
                    *self.decoration_pieces = total as usize;
                    let (path, band) = match style {
                        DecorationStyle::Double => {
                            let second = stripe + kurbo::Vec2::new(0.0, ((top + away * (thickness + 1.0)).round() - top) / z);
                            let mut path = rect_path(x0 as f32, stripe.y0 as f32, (x1 - x0) as f32, height as f32, 0.0);
                            path.extend(rect_path(x0 as f32, second.y0 as f32, (x1 - x0) as f32, height as f32, 0.0));
                            (path, stripe.union(second))
                        }
                        DecorationStyle::Dotted | DecorationStyle::Dashed => (dashes(stripe, true, style == DecorationStyle::Dotted), stripe),
                        DecorationStyle::Wavy => {
                            // shortcut: a wavy line is a wave of twice the thickness each side of the stripe's middle,
                            // three thicknesses per half wave; Chromium paints a tiled image of its own wave.
                            let (middle, half) = (stripe.center().y, 3.0 * height);
                            let mut wave = BezPath::new();
                            wave.move_to((x0, middle));
                            let mut x = x0;
                            let mut up = true;
                            while x < x1 {
                                let next = (x + half).min(x1);
                                let peak = if up { -4.0 } else { 4.0 } * height;
                                wave.quad_to(((x + next) / 2.0, middle + peak), (next, middle));
                                (x, up) = (next, !up);
                            }
                            let stroke = kurbo::Stroke::new(height);
                            let path = kurbo::stroke(wave, &stroke, &kurbo::StrokeOpts::default(), WAVE_TOLERANCE);
                            (path, Rect::new(x0, middle - 3.0 * height, x1, middle + 3.0 * height))
                        }
                        _ => (rect_path(x0 as f32, stripe.y0 as f32, (x1 - x0) as f32, height as f32, 0.0), stripe),
                    };
                    let fill = Op::Fill { path, even_odd: false, color };
                    if kind == TextDecorationLine::LINE_THROUGH {
                        over.push(fill);
                        continue;
                    }
                    // The glyphs' ink across the line's band, widened by the thickness each side and merged, cut out
                    // of it by a clip whose holes wind the other way round, so that nonzero leaves them out.
                    let positions = run
                        .positioned_glyphs()
                        .map(|g| ((at.0 + f64::from(g.x)) as f32, (at.1 + f64::from(g.y)) as f32, g.id));
                    // A wave's ink is cut where glyphs cross its middle stripe, not its whole swing.
                    let across = if style == DecorationStyle::Wavy { stripe } else { band };
                    let mut cuts = glyph_intercepts(glyphs.font(), size, positions, (across.y0, across.y1));
                    if cuts.is_empty() {
                        under.push(fill);
                        continue;
                    }
                    cuts.sort_by(|a, b| a.0.total_cmp(&b.0));
                    let mut merged: Vec<(f64, f64)> = Vec::with_capacity(cuts.len());
                    for (left, right) in cuts {
                        let (left, right) = (left - thickness / z, right + thickness / z);
                        match merged.last_mut() {
                            Some(last) if left <= last.1 => last.1 = last.1.max(right),
                            _ => merged.push((left, right)),
                        }
                    }
                    let frame = band.inflate(1.0, 1.0);
                    let mut clip = BezPath::new();
                    clip.move_to((frame.x0, frame.y0));
                    clip.line_to((frame.x1, frame.y0));
                    clip.line_to((frame.x1, frame.y1));
                    clip.line_to((frame.x0, frame.y1));
                    clip.close_path();
                    for (left, right) in merged {
                        clip.move_to((left, frame.y0));
                        clip.line_to((left, frame.y1));
                        clip.line_to((right, frame.y1));
                        clip.line_to((right, frame.y0));
                        clip.close_path();
                    }
                    under.push(Op::Clip { path: clip, ops: vec![fill] });
                }
            }
            let atomic = b.display.outside() == DisplayOutside::Inline && b.display.inside() != DisplayInside::Flow;
            let out_of_flow = matches!(
                b.position,
                style::computed_values::position::T::Absolute | style::computed_values::position::T::Fixed
            );
            if atomic || out_of_flow || b.float != style::computed_values::float::T::None {
                break;
            }
        }
        Ok((under, over))
    }

    /// The outside marker of the list item `id`, its border box at `origin`, as Chromium places it (blink's
    /// ListMarker, measured with its PDF output): a number or string ending where the item's content box starts, on
    /// the baseline of the item's first line, in the item's font and colour; a bullet (`bullet`) two thirds of the
    /// font's ascent plus 7, in device px (the document's print zoom), before it. An inside marker is part of the item's first line (`text`).
    fn marker(&mut self, id: NodeId, origin: (f64, f64)) -> Result<(), String> {
        let node = self.node(id)?;
        let Some(item) = node.element_data().and_then(|e| e.list_item_data.as_deref()) else {
            return Ok(());
        };
        let ListItemLayoutPosition::Outside(layout) = &item.position else {
            return Ok(());
        };
        let Some(styles) = node.primary_styles() else { return Ok(()) };
        let Some(marker_line) = layout.lines().next() else { return Ok(()) };
        // The item's first line, down its first in-flow boxes: its baseline.
        let own = self.inline_layout(id, origin)?;
        let mut first = None;
        let mut at = Some((id, origin));
        while let Some((box_id, box_origin)) = at.take() {
            if let Some((text, (_, y))) = self.inline_layout(box_id, box_origin)? {
                first = text.layout.lines().next().map(|line| y + f64::from(line.metrics().baseline));
                break;
            }
            let children = self.node(box_id)?.layout_children.borrow();
            for &child in children.as_deref().unwrap_or_default() {
                let child_node = self.node(child)?;
                let Some(child_styles) = child_node.primary_styles() else { continue };
                let b = child_styles.get_box();
                let out_of_flow = matches!(
                    b.position,
                    style::computed_values::position::T::Absolute | style::computed_values::position::T::Fixed
                );
                if b.display.is_none() || out_of_flow || b.float != style::computed_values::float::T::None {
                    continue;
                }
                let l = child_node.final_layout();
                at = Some((child, (box_origin.0 + f64::from(l.location.x), box_origin.1 + f64::from(l.location.y))));
                break;
            }
        }
        let l = node.final_layout();
        let content = match own {
            Some((_, (x, y))) => (x, y),
            None => (
                origin.0 + f64::from(l.border.left + l.padding.left),
                origin.1 + f64::from(l.border.top + l.padding.top),
            ),
        };
        let marker_baseline = f64::from(marker_line.metrics().baseline);
        // An item with no line (empty, or a replaced box first) puts the marker's own first line at its top.
        let baseline = first.unwrap_or(content.1 + marker_baseline);
        match &item.marker {
            Marker::Char(kind) => {
                let ascent = marker_line.runs().next().map_or(0.0, |run| run.font_metrics().ascent);
                let z = f64::from(self.document.print_zoom());
                let third = ((f64::from(ascent) * z).round() as i64 * 2 / 3) as f64;
                let left = content.0 - (third + MARKER_PADDING) / z;
                self.bullet(*kind, left, baseline, ascent, rgba(&styles.clone_color()));
            }
            Marker::String(text) => {
                let at = (content.0 - f64::from(layout.full_width()), baseline - marker_baseline);
                let mut current = None;
                let mut skip = 0;
                for item in marker_line.items() {
                    let PositionedLayoutItem::GlyphRun(run) = item else { continue };
                    if current != Some(run.run().index()) {
                        current = Some(run.run().index());
                        skip = 0;
                    }
                    skip += self.run(&run, id, text, at, skip, 0)?;
                }
            }
        }
        Ok(())
    }

    /// A list item's bullet, `kind` being Blitz's character for it (• disc, ◦ circle, ▪ square), from `left` on the line
    /// whose baseline is at `baseline` in a font `ascent` px high, as blink's ListMarker::RelativeSymbolMarkerRect sizes
    /// it in device px (the document's print zoom): half of two thirds of the whole ascent across, its top half as far again below
    /// the line's ascent as the ascent's last third. A circle is a 1 device px ring centred on that circle's edge.
    fn bullet(&mut self, kind: char, left: f64, baseline: f64, ascent: f32, color: Rgba) {
        // In device px, the print zoom of them a CSS px, as Chromium rounds them.
        let z = f64::from(self.document.print_zoom());
        let a = (f64::from(ascent) * z).round() as i64;
        let third = a * 2 / 3;
        let size = ((third + 1) / 2) as f64 / z;
        let top = ((baseline * z).round() - a as f64 + (3 * (a - third) / 2) as f64) / z;
        let rect = Rect::new(left, top, left + size, top + size);
        let r = size / 2.0;
        match kind {
            '◦' => {
                let ring = 0.5 / z;
                let mut path = box_path(rect.inflate(ring, ring), [(r + ring, r + ring); 4]);
                path.extend(box_path(rect.inflate(-ring, -ring), [(r - ring, r - ring); 4]));
                self.fill(path, color, FillRule::EvenOdd);
            }
            '▪' => self.fill(box_path(rect, [(0.0, 0.0); 4]), color, FillRule::NonZero),
            _ => self.fill(box_path(rect, [(r, r); 4]), color, FillRule::NonZero),
        }
    }

    /// The inline layout of `id` when it holds an inline formatting context, its border box at `origin`, and where its
    /// lines start.
    pub(crate) fn inline_layout(&self, id: NodeId, origin: (f64, f64)) -> Result<Option<InlineLayout<'d>>, String> {
        let node = self.node(id)?;
        if !node.flags.is_inline_root() {
            return Ok(None);
        }
        let Some(text) = node.element_data().and_then(|element| element.inline_layout_data.as_deref()) else {
            return Ok(None);
        };
        // Blitz rounds box edges to whole px but not line positions, so the lines start from the unrounded content box,
        // as Chromium sets text at its fractional layout position and snaps only box paint.
        let (dx, dy) = self.subpixel(id)?;
        let layout = node.unrounded_layout();
        let x = origin.0 + f64::from(dx + layout.padding.left + layout.border.left + text.content_box_subpixel_offset.x);
        let y = origin.1 + f64::from(dy + layout.padding.top + layout.border.top + text.content_box_subpixel_offset.y + text.block_offset);
        Ok(Some((text, (x, y))))
    }

    /// One glyph run of the inline formatting context of `root`, whose content box is at `at`, whose clusters follow the
    /// first `skip` clusters of its shaped run: how many clusters it holds. The first `marker` bytes of `source` are an
    /// inside bullet's space, drawn as a shape instead (`text`).
    fn run(&mut self, run: &GlyphRun<'_, TextBrush>, root: NodeId, source: &str, at: (f64, f64), skip: usize, marker: usize) -> Result<usize, String> {
        // Each inline box from the run's own up to the root: what the walk does not draw on them is an error, as on a box.
        let brush = run.style().brush.id;
        let mut walk = Some(brush);
        while let Some(id) = walk
            && id != root
        {
            let node = self.node(id)?;
            if let (NodeData::Element(element), Some(styles)) = (&node.data, node.primary_styles()) {
                let name = format!("<{}>", element.name.local);
                unsupported(&styles, &name, true)?;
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
        if key.0 == LAST_RESORT.id() {
            return Ok(clusters);
        }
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
            let bullet = r.end <= marker;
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
                } && !bullet;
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
pub(crate) fn fetches(css: &str) -> Option<&'static str> {
    let css = css.to_ascii_lowercase();
    ["@font-face", "@import", "url("].into_iter().find(|needle| css.contains(needle))
}

/// Whether a box sets `transform`, `rotate`, `scale` or `translate`.
fn transformed(styles: &ComputedValues) -> bool {
    let box_ = styles.get_box();
    !box_.transform.0.is_empty()
        || box_.rotate != style::values::computed::Rotate::None
        || box_.scale != style::values::computed::Scale::None
        || box_.translate != style::values::computed::Translate::None
}

/// The properties a box or inline box may not set to anything the walk would have to draw, by name; with `effects`
/// (an inline box or a table part, which draw none), `background-image`, `box-shadow` and the transforms too.
fn unsupported(styles: &ComputedValues, name: &str, effects: bool) -> Result<(), String> {
    let box_ = styles.get_box();
    let text = styles.get_text();
    let inherited_text = styles.get_inherited_text();
    let has_image = styles
        .get_background()
        .background_image
        .0
        .iter()
        .any(|image| !matches!(image, style::values::computed::Image::None));
    let transform = transformed(styles);
    let styles_effects = styles.get_effects();
    let set = [
        ("background-image", effects && has_image),
        ("box-shadow", effects && !styles_effects.box_shadow.0.is_empty()),
        ("transform", effects && transform),
        ("filter", !styles_effects.filter.0.is_empty()),
        ("backdrop-filter", !styles_effects.backdrop_filter.0.is_empty()),
        (
            "mix-blend-mode",
            styles_effects.mix_blend_mode != style::computed_values::mix_blend_mode::T::Normal,
        ),
        (
            "list-style-image",
            box_.display.is_list_item() && !matches!(styles.get_list().list_style_image, style::values::computed::Image::None),
        ),
        (
            "list-style-type",
            box_.display.is_list_item() && !drawn_marker(&styles.get_list().list_style_type),
        ),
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
        (
            "text-underline-position",
            text.text_decoration_line.contains(TextDecorationLine::UNDERLINE)
                && inherited_text.text_underline_position != style::values::computed::TextUnderlinePosition::AUTO,
        ),
    ];
    match set.iter().find(|(_, is_set)| *is_set) {
        Some((property, _)) => Err(format!(
            "CSS property '{property}' on {name} is not drawn by the WASM renderer: render this component with Puppeteer"
        )),
        None => Ok(()),
    }
}

/// Whether the walk draws a list item's marker of this `list-style-type`: none, a bullet (disc, circle, square), a
/// decimal, alphabetic or roman number, or a string.
fn drawn_marker(kind: &style::values::computed::ListStyleType) -> bool {
    match &kind.0 {
        CounterStyle::None | CounterStyle::String(_) => true,
        CounterStyle::Name(name) => MARKER_STYLES.contains(&&*name.0.to_string()),
        CounterStyle::Symbols { .. } => false,
    }
}

/// A dashed or dotted line along the middle of `band`, from end to end (`horizontal`, or down), as Chromium strokes a
/// border side (blink's StyledStrokeData and GraphicsContext::DrawLine): dashes 2 widths long and 1 apart from 3 px wide,
/// 3 and 2 below; dots round and one width across past 3 px wide, one-width square dashes one width apart up to it; the
/// gap stretched so that a dash or dot ends each end (SelectBestDashGap). A band too short for two dashes is solid.
fn dashes(band: Rect, horizontal: bool, dotted: bool) -> BezPath {
    let (length, width) = if horizontal {
        (band.width(), band.height())
    } else {
        (band.height(), band.width())
    };
    let (dash, gap) = if dotted {
        (width, width)
    } else if width >= 3.0 {
        (2.0 * width, width)
    } else {
        (3.0 * width, 2.0 * width)
    };
    let solid = || rect_path(band.x0 as f32, band.y0 as f32, band.width() as f32, band.height() as f32, 0.0);
    // shortcut: a side of more than MAX_DASHES dashes is solid; dash it if a component ever has one that long.
    if length <= 2.0 * dash || length / (dash + gap) > MAX_DASHES {
        return solid();
    }
    // Of the dash counts either side of the natural one, the one whose stretched gap is nearer the natural gap.
    let fewer = ((length + gap) / (dash + gap)).floor();
    let stretched = |count: f64| (length - count * dash) / (count - 1.0);
    let (wide, narrow) = (stretched(fewer), stretched(fewer + 1.0));
    let gap = if narrow <= 0.0 || (wide - gap).abs() < (narrow - gap).abs() {
        wide
    } else {
        narrow
    };
    // The piece `size` px long from `from` px along the band.
    let piece = |from: f64, size: f64| {
        if horizontal {
            Rect::new(band.x0 + from, band.y0, band.x0 + from + size, band.y1)
        } else {
            Rect::new(band.x0, band.y0 + from, band.x1, band.y0 + from + size)
        }
    };
    let round = dotted && width > 3.0;
    let mut path = BezPath::new();
    let mut at = 0.0;
    while at < length - if round { width - DOT_EPSILON } else { 0.0 } {
        let rect = piece(at, dash.min(length - at));
        let r = if round { width / 2.0 } else { 0.0 };
        path.extend(box_path(rect, [(r, r); 4]));
        at += dash + gap;
    }
    path
}

/// A kebab-case keyword from a Stylo enum variant's Debug name (`Dashed` -> `dashed`).
fn css_keyword(debug: &str) -> String {
    debug.to_ascii_lowercase()
}

pub(crate) fn rgba(color: &style::color::AbsoluteColor) -> Rgba {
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
    use crate::display_list::{Face, Gradient, Op};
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
                // A stroke by the box its outer edge bounds.
                Op::Stroke { path, width, color } => {
                    let b = path.bounding_box().inflate(f64::from(*width) / 2.0, f64::from(*width) / 2.0);
                    out.push(([b.x0, b.y0, b.width(), b.height()], *color));
                }
                Op::Opacity { ops, .. } | Op::Clip { ops, .. } | Op::Transform { ops, .. } => out.extend(shapes(ops)),
                Op::Text(_) | Op::Image { .. } | Op::Gradient { .. } | Op::Shadow { .. } => {}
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
                Op::Opacity { ops, .. } | Op::Clip { ops, .. } | Op::Transform { ops, .. } => out.extend(texts(ops)),
                Op::Fill { .. } | Op::Stroke { .. } | Op::Image { .. } | Op::Gradient { .. } | Op::Shadow { .. } => {}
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
    fn builds_blitz_fonts_once_for_the_registered_fonts() {
        use base64::Engine as _;
        let Some(font) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: Blitz fonts not checked");
        };
        let families = |r: &Renderer| {
            let mut names: Vec<String> = r.blitz_fonts().1.into_values().collect();
            names.sort_unstable();
            names.dedup();
            names
        };
        let mut r = Renderer::new();
        assert!(families(&r).is_empty());
        // Adding a font builds them again.
        r.add_font(font.clone());
        let registered = families(&r);
        assert!(registered.contains(&"Liberation Sans".to_owned()), "{registered:?}");
        // A deck's embedded font is in its components' fonts for its render only.
        let uri = base64::engine::general_purpose::STANDARD.encode(&font);
        let rule = format!(
            r#"<style id="pdflapas-fonts">@font-face {{ font-family: "Embedded Sans"; font-style: normal; font-weight: 400; src: url(data:font/ttf;base64,{uri}); }}</style></head>"#
        );
        let deck = document(&component(r#"<p style="font-family:'Embedded Sans'">x</p>"#)).replacen("</head>", &rule, 1);
        let list = r.component_display_list(&deck).unwrap();
        assert!(list.contains("Embedded Sans"), "{list}");
        assert_eq!(families(&r), registered);
        assert_eq!(r.component_display_list(&deck).unwrap(), list);
    }

    #[test]
    fn refuses_component_markup_html5ever_nests_too_deep() {
        // Past what a debug build lays out on the test thread's stack, and quick for html5ever to build.
        let deep = "<div>".repeat(1_000);
        for markup in [
            format!("<!-->{deep}-->"),
            format!("<math><title>{deep}</title></math>"),
            format!("<SVG><title>{deep}</title></SVG>"),
            format!("<noscript>{deep}</noscript>"),
        ] {
            let error = lay_out(&component(&markup)).unwrap_err();
            assert!(error.contains("nest deeper than 256 levels"), "{error}");
            // Past the profile parser, as markup it reads shallower than html5ever would be.
            let mut model = parse(&document(PROGRESS)).unwrap();
            for object in &mut model.slides[0].objects {
                if let SlideObject::Svg(svg) = object
                    && let Some(component) = &mut svg.component
                {
                    component.html = component.html.replace("<div style=", &format!("{markup}<div style="));
                }
            }
            let error = Renderer::new().lay_out_components(&mut model, &[]).unwrap_err();
            assert_eq!(error, "invalid PdfLapas HTML: a component's elements nest deeper than 256 levels");
        }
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
            system_font(
                "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
                "/usr/share/fonts/noto-cjk/NotoSansCJK-Bold.ttc",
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
    fn falls_back_to_a_regular_upright_face_emboldened_or_slanted_as_chromium() {
        let Some(runs) = faces_of(
            r#"<p style="font-family:Arial;font-weight:700">b 中</p><p style="font-family:Arial;font-style:italic">i 中</p><p style="font-family:Arial;font-weight:600">c 中</p><p style="font-family:'Noto Sans CJK JP';font-weight:700">中</p><p style="font-family:system-ui;font-weight:700">s 中</p>"#,
        ) else {
            return eprintln!("Liberation or Noto Sans CJK not installed: fallback weights not checked");
        };
        let picked: Vec<_> = runs.iter().map(|(text, _, file, bold, slant)| (text.as_str(), *file, *bold, *slant)).collect();
        // Files 1 and 2 are Liberation Sans Bold and Italic, 5 and 6 Noto Sans CJK Regular and Bold. Han in a face
        // without it falls back to Noto Sans CJK JP's regular face, emboldened from weight 600 and slanted, also after
        // system-ui's single face; named, it is weight-matched.
        assert_eq!(
            picked,
            [
                ("b", 1, false, false),
                ("中", 5, true, false),
                ("i", 2, false, false),
                ("中", 5, false, true),
                ("c", 1, false, false),
                ("中", 5, true, false),
                ("中", 6, false, false),
                ("s", 1, false, false),
                ("中", 5, true, false)
            ]
        );
    }

    #[test]
    fn writes_fonts_ascent_and_descent_as_chromium() {
        let (Some(sans), Some(cjk)) = (liberation_sans(), crate::tests::noto_sans_cjk()) else {
            return eprintln!("Liberation Sans or Noto Sans CJK not installed: font descriptors not checked");
        };
        let mut r = Renderer::new();
        r.add_font(sans);
        r.add_font(cjk);
        let count = |pdf: &[u8], needle: &[u8]| pdf.windows(needle.len()).filter(|w| w == &needle).count();
        // Liberation Sans's OS/2 typo ascent and descent are 1491 and -431 of 2048 units, its hhea ones 1854 and -434.
        let (typo, hhea) = (
            b"/Ascent 728.02734/Descent -210.44922".as_slice(),
            b"/Ascent 905.27344/Descent -211.91406".as_slice(),
        );
        // Slide and component text in the same face share one font with FreeType's, the hhea ones (Liberation Sans
        // does not set USE_TYPO_METRICS), as Chromium writes them.
        let slide = r.render_html(&document(crate::profile::tests::TEXT)).unwrap();
        assert_eq!((count(&slide, typo), count(&slide, hhea)), (0, 1));
        let markup = component(r#"<p style="margin:0;font-family:Arial">Lorem <span lang="ja">日本</span></p>"#);
        let both = r.render_html(&document(&format!("{}{markup}", crate::profile::tests::TEXT))).unwrap();
        assert_eq!((count(&both, typo), count(&both, hhea)), (0, 1));
        // A CFF face keeps krilla's typo metrics: Chromium writes no ascent or descent, and readers take its subset's
        // bounds, which for CJK glyphs are the typo ascent and descent (880 and -120).
        assert_eq!(count(&both, b"/Ascent 880/Descent -120"), 1);
    }

    #[test]
    fn falls_back_along_the_family_list_then_per_character() {
        let Some(runs) = faces_of(
            r#"<p style="font-family:'No Such Face', 'Times New Roman', serif">a</p><p style="font-family:'No Such Face', Arial">b 中</p><p lang="ko" style="font-family:Arial">中</p><p lang="zh-TW" style="font-family:Arial">中</p><p lang="zh-CN" style="font-family:Arial">中</p><p lang="zh" style="font-family:Arial">中</p>"#,
        ) else {
            return eprintln!("Liberation or Noto Sans CJK not installed: fallback not checked");
        };
        let families: Vec<_> = runs.iter().map(|(text, family, ..)| format!("{text} {family}")).collect();
        // A missing face is skipped; Han no listed face has falls back to the chain's Noto Sans CJK JP, or to the CJK
        // face of its `lang`, Simplified Chinese's for zh-CN and zh as in Chromium.
        assert_eq!(
            families,
            [
                "a Liberation Serif",
                "b Liberation Sans",
                "中 Noto Sans CJK JP",
                "中 Noto Sans CJK KR",
                "中 Noto Sans CJK TC",
                "中 Noto Sans CJK SC",
                "中 Noto Sans CJK SC"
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

    /// Each top-level text run of the one component holding `markup`: its text, and each glyph's text and advance.
    fn glyphs_of(markup: &str) -> Vec<(String, Vec<(String, f32)>)> {
        let [ops] = &lay_out(&component(markup)).unwrap()[..] else {
            panic!("one component")
        };
        let mut out = Vec::new();
        for op in ops {
            let Op::Text(run) = op else { continue };
            let mut glyphs = Vec::new();
            for g in &run.glyphs {
                glyphs.push((run.text.get(g.text.clone()).unwrap_or_default().to_owned(), g.advance));
            }
            out.push((run.text.clone(), glyphs));
        }
        out
    }

    #[test]
    fn spaces_letters_and_words_as_chromium() {
        if liberation_sans().is_none() {
            return eprintln!("Liberation Sans not installed: component letter and word spacing not checked");
        }
        let p = "margin:0;font-family:Arial;font-size:16px";
        let [(plain, base)] = &glyphs_of(&format!(r#"<p style="{p}">Lorem ipsum dolor</p>"#))[..] else {
            panic!("one run")
        };
        // letter-spacing follows every character, the last one too; word-spacing every space. Each glyph keeps its own
        // text, so the run reads as the same words.
        for (style, letter, word) in [
            ("letter-spacing:3px", 3.0, 0.0),
            ("letter-spacing:0.2em", 3.2, 0.0),
            ("letter-spacing:-1px", -1.0, 0.0),
            ("word-spacing:12px", 0.0, 12.0),
            ("word-spacing:-2px", 0.0, -2.0),
            ("letter-spacing:2px;word-spacing:0.5em", 2.0, 8.0),
        ] {
            let runs = glyphs_of(&format!(r#"<p style="{p};{style}">Lorem ipsum dolor</p>"#));
            let [(text, spaced)] = &runs[..] else { panic!("{style}: {runs:?}") };
            assert_eq!(text, plain, "{style}");
            assert_eq!(spaced.len(), base.len(), "{style}");
            for ((t, a), (_, b)) in spaced.iter().zip(base) {
                let extra = letter + if t == " " { word } else { 0.0 };
                assert!((a - b - extra).abs() < 0.001, "{style}: {t:?} {a} {b}");
            }
        }
    }

    #[test]
    fn justifies_every_line_but_the_last_and_those_a_forced_break_ends() {
        if liberation_sans().is_none() {
            return eprintln!("Liberation Sans not installed: component justification not checked");
        }
        // Where each line's last visible glyph ends, and its text.
        let ends = |markup: &str| -> Vec<(String, f32)> {
            let [ops] = &lay_out(&component(markup)).unwrap()[..] else {
                panic!("one component")
            };
            let mut out = Vec::new();
            for op in ops {
                let Op::Text(run) = op else { continue };
                let mut pen = run.x;
                let mut end = pen;
                for g in &run.glyphs {
                    pen += g.advance;
                    if run.text.get(g.text.clone()).is_some_and(|t| !t.trim().is_empty()) {
                        end = pen;
                    }
                }
                out.push((run.text.clone(), end));
            }
            out
        };
        // Three lines fit in the 48 px component box, which clips.
        let p = "margin:0;font-family:Arial;font-size:16px;line-height:14px;width:200px;text-align:justify";
        let words = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor";
        let lines = ends(&format!(r#"<p style="{p}">{words}</p>"#));
        let Some(((_, last), full)) = lines.split_last() else { panic!("{lines:?}") };
        assert!(full.len() >= 2 && full.iter().all(|(_, end)| (end - 200.0).abs() < 0.01), "{lines:?}");
        assert!(*last < 190.0, "{lines:?}");
        // Inter-word: the spaces widen, the words do not, so the lines read as the same words in the same order.
        let mut read = Vec::new();
        for (text, _) in &lines {
            read.extend(text.split_whitespace());
        }
        assert_eq!(read, words.split_whitespace().collect::<Vec<_>>());
        // A line a <br> ends stays start-aligned; text-align-last: justify stretches the last line too.
        let broken = ends(&format!(r#"<p style="{p}">Lorem ipsum<br>dolor sit amet</p>"#));
        assert!(broken.iter().all(|(_, end)| *end < 150.0), "{broken:?}");
        let last = ends(&format!(r#"<p style="{p};text-align-last:justify">Lorem ipsum dolor</p>"#));
        assert!(last.iter().all(|(_, end)| (end - 200.0).abs() < 0.01), "{last:?}");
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
    fn sets_a_vertical_list_table_on_its_cells_bottom_as_katex_needs() {
        // KaTeX's vertical lists: an inline table whose bottom-aligned, relatively positioned cell holds the stacked
        // boxes, beside a strut column whose own `width` is its only content, inside a `min-content` box.
        let [ops] = &lay_out(&component(
            r#"<div style="font-size:10px;line-height:40px"><span style="display:inline-block;width:10px;height:10px;background:#0000FF"></span><span style="display:inline-block;width:min-content"><span style="display:inline-table;border-collapse:collapse"><span style="display:table-row"><span style="display:table-cell;vertical-align:bottom;position:relative"><span style="display:block;width:6px;height:30px;line-height:10px;background:#FF0000">x</span></span><span style="display:table-cell;vertical-align:bottom;width:2px;min-width:2px;font-size:1px;background:#00FF00">&#8203;</span></span></span></span></div>"#,
        ))
        .unwrap()[..] else {
            panic!("one component")
        };
        let fills = boxes(ops);
        let [(square, BLUE), (strut, GREEN), (list, RED)] = &fills[..] else {
            panic!("{fills:?}")
        };
        // A row with no baseline-aligned cell has its baseline at its cells' bottom (CSS 2.1 §17.5.3): the list sits on
        // the line's baseline as the square does, where the grid took the first cell's first line.
        assert_eq!(list[1] + list[3], square[1] + square[3], "{fills:?}");
        // The strut column keeps its 2 px at min-content.
        assert_eq!((strut[0], strut[2]), (list[0] + 6.0, 2.0), "{fills:?}");
    }

    #[test]
    fn lays_out_mathml_fractions_scripts_and_radicals_as_chromium_does_without_a_math_table() {
        let [ops] = &lay_out(&component(
            r#"<div style="font-size:20px;color:#FF0000"><math display="block"><mfrac><mn>1</mn><mn>22</mn></mfrac><msup><mi>x</mi><mn>2</mn></msup><msqrt><mn>3</mn></msqrt></math></div>"#,
        ))
        .unwrap()[..] else {
            panic!("one component")
        };
        let fills = boxes(ops);
        let [(bar, RED), (overbar, RED)] = &fills[..] else { panic!("{fills:?}") };
        let texts = texts(ops);
        let at = |text: &str| {
            let t = texts.iter().find(|t| t.0 == text).unwrap_or_else(|| panic!("{text} in {texts:?}"));
            (f64::from(t.1), f64::from(t.2), t.4)
        };
        // The fraction: its children in display style keep their size, the wider one 1 px inside the bar's ends, the
        // other centred; the numerator over the bar, the denominator under it.
        let (one, twenty_two) = (at("1"), at("22"));
        // Blitz rounds boxes, the bar's too, to whole px.
        assert!(
            (twenty_two.0 - bar[0]).abs() < 0.5 && one.0 > bar[0] + 1.0 && one.2 == 20.0,
            "{texts:?} {fills:?}"
        );
        assert!(one.1 < bar[1] && twenty_two.1 > bar[1] + bar[3] + 10.0, "{texts:?} {fills:?}");
        // The script a level down (71 %), raised; the base's `mi` in mathematical italic (`text-transform: math-auto`).
        let (x, two) = (at("\u{1D465}"), at("2"));
        assert!((two.2 - 14.2).abs() < 0.01 && two.1 < x.1 && two.0 > x.0, "{texts:?}");
        // The radical: its sign before the base and the overbar over the base, above its ink.
        let (sign, three) = (at("\u{221A}"), at("3"));
        assert!(
            sign.0 < three.0 && (overbar[0] - three.0).abs() < 0.5 && overbar[1] < three.1 - 10.0,
            "{texts:?} {fills:?}"
        );
        // A block in a token: its `<math>`, a box before the token turns inline-block, keeps no stale layout children,
        // which a debug build asserts (#1154).
        let block = lay_out(&component("<math><mi>x<div>y</div></mi></math>"));
        assert!(block.is_ok(), "{block:?}");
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
            (
                r#"<p>a <span style="box-shadow: 1px 1px red">b</span></p>"#,
                "CSS property 'box-shadow' on <span>",
            ),
            (r#"<div style="border: 1px groove red">x</div>"#, "'border-top-style: groove' on <div>"),
            (
                r#"<div style="border: 1px dashed red; border-radius: 4px">x</div>"#,
                "'border-radius' on <div> with a dashed or dotted border",
            ),
            (
                r#"<div style="background: repeating-linear-gradient(red, blue 10px)">x</div>"#,
                "repeating-linear-gradient()",
            ),
            (r#"<div style="background: conic-gradient(red, blue)">x</div>"#, "conic-gradient()"),
            (
                r#"<div style="background: linear-gradient(red, 30%, blue)">x</div>"#,
                "gradient interpolation hint",
            ),
            (
                r#"<div style="background: linear-gradient(in oklab, red, blue)">x</div>"#,
                "color space other than sRGB",
            ),
            (
                r#"<div style="background: linear-gradient(red, blue) 0 0 / 10px 10px">x</div>"#,
                "'background-size'",
            ),
            (r#"<div style="transform: rotateX(30deg)">x</div>"#, "'transform' on <div> with a 3D function"),
            (
                r#"<p>a <span style="transform: rotate(3deg)">b</span></p>"#,
                "CSS property 'transform' on <span>",
            ),
            (
                r#"<table style="border-collapse:collapse"><tr><td style="box-shadow: 1px 1px red">x</td></tr></table>"#,
                "'box-shadow' on the cell <td> of a collapsed-border table",
            ),
            (
                r#"<p><u style="text-underline-position:under">b</u></p>"#,
                "CSS property 'text-underline-position' on <u>",
            ),
            (
                r#"<ul><li style="list-style-type:georgian">x</li></ul>"#,
                "CSS property 'list-style-type' on <li>",
            ),
            (
                r#"<style>li::marker{color:red}</style><ul><li>x</li></ul>"#,
                "CSS '::marker' in a <style> is not drawn",
            ),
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
                r#"<table style="border-collapse:collapse"><tr><td style="border:1px solid">a</td><td>b</td></tr><tr><td>c</td></tr></table>"#,
                "a collapsed-border table with a grid slot no cell covers",
            ),
            (
                r#"<table><tr style="position:relative;top:2px"><td>x</td></tr></table>"#,
                "CSS property 'position: relative with an offset' on the table part <tr>",
            ),
            (
                r#"<table style="border-collapse:collapse"><tr><td style="position:relative;left:2px">x</td></tr></table>"#,
                "CSS property 'position: relative with an offset' on the table part <td>",
            ),
            (
                r#"<math><mmultiscripts><mi>x</mi></mmultiscripts></math>"#,
                "<math> is not drawn by the WASM renderer: its <mmultiscripts> is a MathML element outside MathML Core's common layouts",
            ),
            (
                r#"<math><mfrac><mi>x</mi></mfrac></math>"#,
                "<math> is not drawn by the WASM renderer: its <mfrac> has the wrong number of children",
            ),
            (
                r#"<table><tr><td style="position:sticky">x</td></tr></table>"#,
                "CSS property 'position' on the table part <td>",
            ),
            (
                r#"<table style="border-collapse:collapse"><tr><td style="border:2px double red">x</td></tr></table>"#,
                "'border-style: double' on a collapsed table border",
            ),
        ] {
            let error = lay_out(&component(markup)).err().unwrap_or_default();
            let prefix = "invalid PdfLapas HTML: slide 1: object 'Component 0': component 'fixture/progress' v1: ";
            assert!(error.starts_with(prefix) && error.contains(expected), "{markup}: {error}");
        }
    }

    /// The ops of the one component holding `markup`.
    fn ops_of(markup: &str) -> Vec<Op> {
        lay_out(&component(markup)).unwrap().into_iter().next().unwrap_or_default()
    }

    #[test]
    fn dashes_and_dots_a_border_as_chromium_spaces_them_each_side_clipped_to_its_mitre() {
        let red = Rgba(255, 0, 0, 1.0);
        // 3 px dashes are 6 long, 3 apart, the gap stretched so that a dash ends each end: 6 across the 46 px top
        // (2 px apart), 3 down the 26 px right side (4 apart).
        let ops = ops_of(r#"<div style="width:40px;height:20px;border:3px dashed red"></div>"#);
        let sides: Vec<_> = ops
            .iter()
            .filter_map(|op| match op {
                Op::Clip { path, ops } => Some((path.bounding_box(), shapes(ops))),
                _ => None,
            })
            .collect();
        assert_eq!(sides.len(), 4);
        let (top, top_dashes) = &sides[0];
        assert_eq!(*top, kurbo::Rect::new(0.0, 0.0, 46.0, 3.0));
        assert_eq!(top_dashes, &vec![([0.0, 0.0, 46.0, 3.0], red)]);
        let Some(Op::Clip { ops, .. }) = ops.first() else { panic!("{ops:?}") };
        let Some(Op::Fill { path, .. }) = ops.first() else { panic!("{ops:?}") };
        let starts: Vec<f64> = path
            .elements()
            .iter()
            .filter_map(|e| match e {
                kurbo::PathEl::MoveTo(p) => Some(p.x),
                _ => None,
            })
            .collect();
        assert_eq!(starts, [0.0, 8.0, 16.0, 24.0, 32.0, 40.0]);
        let Some(Op::Clip { ops, .. }) = ops_of(r#"<div style="width:40px;height:20px;border:3px dashed red"></div>"#).get(1).cloned() else {
            panic!()
        };
        let Some(Op::Fill { path, .. }) = ops.first() else { panic!("{ops:?}") };
        let starts: Vec<f64> = path
            .elements()
            .iter()
            .filter_map(|e| match e {
                kurbo::PathEl::MoveTo(p) => Some(p.y),
                _ => None,
            })
            .collect();
        assert_eq!(starts, [0.0, 10.0, 20.0]);

        // 4 px dots are round, 4 across: 7 along the 48 px top, their gap stretched to 3.33.
        let ops = ops_of(r#"<div style="width:40px;height:20px;border:4px dotted red"></div>"#);
        let Some(Op::Clip { ops, .. }) = ops.first() else { panic!("{ops:?}") };
        let Some(Op::Fill { path, .. }) = ops.first() else { panic!("{ops:?}") };
        let curves = path.elements().iter().filter(|e| matches!(e, kurbo::PathEl::CurveTo(..))).count();
        let dots = path.elements().iter().filter(|e| matches!(e, kurbo::PathEl::MoveTo(..))).count();
        assert_eq!((dots, curves), (7, 28));
        assert_eq!(path.bounding_box(), kurbo::Rect::new(0.0, 0.0, 48.0, 4.0));

        // A dashed edge of a collapsed table is dashed too.
        let ops =
            ops_of(r#"<table style="border-collapse:collapse"><tr><td style="border:3px dashed red;width:40px;height:20px;padding:0"></td></tr></table>"#);
        assert!(shapes(&ops).iter().any(|(_, c)| *c == red), "{ops:?}");
    }

    /// The ops of the one component holding `markup`, 400 px tall.
    fn tall_ops_of(markup: &str) -> Vec<Op> {
        let objects = component(markup).replace("height: 48px", "height: 400px");
        lay_out(&objects).unwrap().into_iter().next().unwrap_or_default()
    }

    /// Each text run's text and baseline, in paint order, groups included.
    fn baselines(ops: &[Op]) -> Vec<(String, f32)> {
        let mut out = Vec::new();
        for op in ops {
            match op {
                Op::Text(run) => out.push((run.text.clone(), run.y)),
                Op::Opacity { ops, .. } | Op::Clip { ops, .. } | Op::Transform { ops, .. } => out.extend(baselines(ops)),
                Op::Fill { .. } | Op::Stroke { .. } | Op::Image { .. } | Op::Gradient { .. } | Op::Shadow { .. } => {}
            }
        }
        out
    }

    #[test]
    fn decorates_text_where_chromium_puts_its_lines() {
        if liberation_sans().is_none() {
            return;
        }
        // 16 px Arial at the print zoom (8 device px a px): auto thickness 12.8, drawn 12 (1.5 px); the ascent 116.
        // The underline 7 under the baseline, the overline 128 over it, the line-through 45.07 over it, each top at a
        // whole device px.
        let ops = ops_of(r#"<p style="margin:0;font:16px Arial;color:red"><span style="text-decoration:underline overline line-through">HHH</span></p>"#);
        let baseline = f64::from(baselines(&ops)[0].1);
        let lines: Vec<_> = boxes(&ops).into_iter().filter(|(_, c)| *c == RED).map(|(b, _)| (b[1], b[3])).collect();
        let at = |dy: f64| ((baseline * 8.0 + dy).round() / 8.0 * 100.0).round() / 100.0;
        assert_eq!(lines, [(at(7.0), 1.5), (at(-128.0), 1.5), (at(-116.0 / 3.0 - 6.4), 1.5)], "{baseline}");
        // Chromium's baseline, not Blitz's: an 18 px line of 14 px text has its baseline 9 + 101 device px down (half
        // its leading floored, then the ascent), 13.75 px where Blitz has 13.85; the underline 6 below it.
        let snapped = ops_of(r#"<p style="margin:0;font:14px/18px Arial;color:red"><u>HH</u></p>"#);
        assert_eq!(
            boxes(&snapped).into_iter().find(|(_, c)| *c == RED).map(|(b, _)| (b[1], b[3])),
            Some((14.5, 1.38)),
            "{snapped:?}"
        );

        // Under and over lines paint before the text, the line-through after.
        let text = ops.iter().position(|op| matches!(op, Op::Text(_))).unwrap();
        assert!(matches!(ops.last(), Some(Op::Fill { .. })) && text > 0, "{ops:?}");

        // A link is underlined in the link blue; text-decoration-color and -thickness and text-underline-offset.
        let ops = ops_of(r#"<p style="margin:0;font:16px Arial"><a href="https://example.com/">HH</a></p>"#);
        assert!(boxes(&ops).iter().any(|(b, c)| *c == Rgba(0, 0, 238, 1.0) && b[3] == 1.5), "{ops:?}");
        let ops = ops_of(
            r#"<p style="margin:0;font:16px Arial"><span style="text-decoration:underline blue;text-decoration-thickness:3px;text-underline-offset:4px">HH</span></p>"#,
        );
        let baseline = f64::from(baselines(&ops)[0].1);
        let (b, _) = boxes(&ops).into_iter().find(|(_, c)| *c == BLUE).unwrap();
        assert_eq!((b[1], b[3]), ((((baseline * 8.0 + 32.0).round() / 8.0) * 100.0).round() / 100.0, 3.0));

        // A double underline's second stripe is the thickness plus 1 device px under the first: 16 + 17 = 33.
        let ops = ops_of(r#"<p style="margin:0;font:20px Arial"><span style="text-decoration:underline double red">HH</span></p>"#);
        let (b, _) = boxes(&ops).into_iter().find(|(_, c)| *c == RED).unwrap();
        assert_eq!(b[3], 4.13, "{ops:?}");

        // A line spanning two lines decorates each of them; an inline-block's text is not decorated by its parent.
        let ops = ops_of(
            r#"<p style="margin:0;width:60px;font:16px Arial;text-decoration:underline red">HHH HHH <span style="display:inline-block;color:blue">HH</span></p>"#,
        );
        let lines: Vec<_> = boxes(&ops).into_iter().filter(|(_, c)| *c == RED).collect();
        assert_eq!(lines.len(), 2, "{ops:?}");
        // The space that ends the first line hangs past it, undecorated: the line is three 'H's wide.
        assert_eq!(lines[0].0[2], 34.66, "{ops:?}");
    }

    #[test]
    fn skips_the_ink_of_descenders_under_an_underline() {
        if liberation_sans().is_none() {
            return;
        }
        let ops = ops_of(r#"<p style="margin:0;font:16px Arial"><u style="color:red">gHg</u></p>"#);
        let clips: Vec<_> = ops
            .iter()
            .filter_map(|op| match op {
                Op::Clip { path, .. } => Some(path.elements().iter().filter(|e| matches!(e, kurbo::PathEl::MoveTo(_))).count()),
                _ => None,
            })
            .collect();
        // The frame and one hole per 'g'.
        assert_eq!(clips, [3], "{ops:?}");
        let error = lay_out(&component(r#"<p><u style="text-decoration-skip-ink: none">gHg</u></p>"#)).unwrap_err();
        assert!(
            error.contains("CSS 'text-decoration-skip-ink' in the style attribute of <u> is not drawn"),
            "{error}"
        );
        assert!(lay_out(&component(r#"<p><u style="text-decoration-skip-ink: auto">gHg</u></p>"#)).is_ok());
    }

    #[test]
    fn draws_list_markers_where_chromium_puts_them() {
        if liberation_sans().is_none() {
            return;
        }
        // 16 px, in device px (8 a px): the ascent 116, a disc 39 across (4.875 px), 84 before the content edge (two
        // thirds of the ascent plus 7: 10.5 px), its top 58 over the baseline.
        let ops =
            tall_ops_of(r#"<ul style="margin:0;padding-left:40px;font:16px Arial;color:red"><li>Lorem</li><li style="list-style-type:square">Ipsum</li></ul>"#);
        let marks: Vec<_> = boxes(&ops).into_iter().filter(|(_, c)| *c == RED).map(|(b, _)| b).collect();
        let lines = baselines(&ops);
        assert_eq!(marks.len(), 2, "{ops:?}");
        assert_eq!((marks[0][0], marks[0][2], marks[0][3]), (29.5, 4.88, 4.88));
        assert_eq!(
            marks[0][1],
            (((f64::from(lines[0].1) * 8.0).round() - 58.0) / 8.0 * 100.0).round() / 100.0,
            "{lines:?}"
        );
        assert_eq!(marks[1][0], 29.5);
        assert!(lines.iter().all(|(text, _)| !text.contains('•')), "{lines:?}");

        // Numbers end at the content edge on the first line's baseline, as text: <ol start>, <li value>, reversed.
        let ops = tall_ops_of(
            r#"<ol start="7" style="margin:0;font:16px Arial"><li>a</li><li value="12">b</li><li>c</li></ol><ol reversed style="margin:0"><li>a</li><li>b</li></ol><ol style="margin:0;list-style-type:upper-roman"><li>a</li><li>b</li><li>c</li><li>d</li></ol>"#,
        );
        let texts: Vec<_> = baselines(&ops).into_iter().map(|(t, _)| t).filter(|t| t.ends_with(". ")).collect();
        assert_eq!(texts, ["7. ", "12. ", "13. ", "2. ", "1. ", "I. ", "II. ", "III. ", "IV. "]);

        // Markers are tabular (`tnum`) but kerned: Liberation Sans has no `tnum`, so its "11. " kerns as the item's "11".
        let ops = tall_ops_of(r#"<ol start="11" style="margin:0;font:14px Arial"><li>11</li></ol>"#);
        let runs: Vec<_> = ops
            .iter()
            .filter_map(|op| match op {
                Op::Text(run) => Some(run.glyphs[0].advance),
                _ => None,
            })
            .collect();
        assert_eq!(runs.len(), 2, "{ops:?}");
        assert_eq!(runs[0], runs[1], "{runs:?}");

        // An item whose first child is a block: the marker sits on that block's first line.
        let ops = tall_ops_of(r#"<ol style="margin:0;font:16px Arial"><li><p style="margin:10px 0 0">Lorem</p></li></ol>"#);
        let lines = baselines(&ops);
        assert_eq!(lines.len(), 2, "{lines:?}");
        assert_eq!(lines[0].1, lines[1].1, "{lines:?}");

        // Inside: the bullet starts the line and the text follows it by its size and 1 device px, and the font size.
        let ops = tall_ops_of(r#"<ul style="margin:0;padding:0;list-style-position:inside;font:16px Arial;color:red"><li>Lorem</li></ul>"#);
        let marks: Vec<_> = boxes(&ops).into_iter().filter(|(_, c)| *c == RED).map(|(b, _)| b).collect();
        assert_eq!(marks.len(), 1, "{ops:?}");
        assert_eq!(marks[0][0], 0.0);
        let Some(Op::Text(run)) = ops.iter().find(|op| matches!(op, Op::Text(_))) else {
            panic!("{ops:?}")
        };
        assert!(!run.text.contains('\u{a0}') || run.glyphs.iter().all(|g| g.text.start > 0), "{run:?}");
        let first = run.x + run.glyphs.iter().find(|g| g.text.start > 0).map_or(0.0, |g| g.dx);
        assert!((first - 21.0).abs() < 0.1, "{first} {run:?}");
    }

    #[test]
    fn shades_inset_and_outset_borders_and_an_hr_as_chromium() {
        let ops = ops_of(
            r#"<div style="width:40px;height:20px;border:2px inset gray"></div><div style="width:40px;height:20px;border:2px outset red"></div><hr style="margin:0">"#,
        );
        let colors: Vec<_> = boxes(&ops).into_iter().map(|(_, c)| c).collect();
        let (dark, light) = (Rgba(44, 44, 44, 1.0), Rgba(212, 212, 212, 1.0));
        assert_eq!(colors[..4], [dark, light, light, dark], "{colors:?}");
        let (dark, light) = (Rgba(171, 0, 0, 1.0), Rgba(255, 0, 0, 1.0));
        assert_eq!(colors[4..8], [light, dark, dark, light], "{colors:?}");
        let (dark, light) = (Rgba(154, 154, 154, 1.0), Rgba(238, 238, 238, 1.0));
        assert_eq!(colors[8..], [dark, light, light, dark], "{colors:?}");
    }

    #[test]
    fn draws_a_border_on_some_sides_without_the_missing_sides_edges() {
        // A left-only border is its band alone: no even-odd ring whose outer and inner edges meet on the other sides.
        let ops = ops_of(r#"<div style="width:40px;height:20px;border-left:3px solid red"></div>"#);
        assert_eq!(boxes(&ops), [([0.0, 0.0, 3.0, 20.0], RED)]);
        // Two sides of one colour are a rectangle each, along the box's whole edge, as Chromium paints them.
        let ops = ops_of(r#"<div style="width:40px;height:20px;border-left:3px solid red;border-bottom:2px solid red"></div>"#);
        assert_eq!(boxes(&ops), [([0.0, 20.0, 43.0, 2.0], RED), ([0.0, 0.0, 3.0, 22.0], RED)]);
    }

    /// The PDF operators that draw a component of `markup`: those of every stream inflated, after the component's clip.
    fn pdf_operators(markup: &str) -> Vec<String> {
        let pdf = Renderer::new().render_html(&document(&component(markup))).unwrap();
        let mut streams = String::new();
        let mut rest = &pdf[..];
        while let Some(start) = rest.windows(7).position(|w| w == b"stream\n") {
            rest = &rest[start + 7..];
            let end = rest.windows(9).position(|w| w == b"endstream").unwrap_or(rest.len());
            let data = &rest[..end];
            if let Ok(data) = fdeflate::decompress_to_vec(data.strip_suffix(b"\n").unwrap_or(data)) {
                streams += &String::from_utf8_lossy(&data);
            }
            rest = rest.get(end + 9..).unwrap_or_default();
        }
        let drawn = streams.rsplit("W\nn").next().unwrap_or_default();
        drawn
            .split_whitespace()
            .filter(|t| t.chars().all(|c| c.is_ascii_alphabetic() || c == '*'))
            .map(str::to_owned)
            .collect()
    }

    #[test]
    fn strokes_a_uniform_square_border_and_fills_a_rectangle_per_side_otherwise_as_chromium() {
        // One width and colour all round: its centre line stroked (Chromium's `re S`), which poppler snaps to pixels.
        let ops = ops_of(r#"<div style="width:40px;height:20px;border:3px solid red"></div>"#);
        let [Op::Stroke { path, width: 3.0, color: RED }] = &ops[..] else {
            panic!("{ops:?}")
        };
        let b = kurbo::Shape::bounding_box(path);
        assert_eq!((b.x0, b.y0, b.x1, b.y1), (1.5, 1.5, 44.5, 24.5));
        let drawn = pdf_operators(r#"<div style="width:40px;height:20px;border:3px solid red"></div>"#);
        assert_eq!(drawn, ["q", "cm", "RG", "w", "m", "l", "l", "l", "h", "S", "Q", "Q"]);
        // Colours that differ: top, bottom, right, left; top and bottom are whole rectangles (Chromium's `re f`), the
        // sides painted after them mitred where they meet another colour.
        let ops = ops_of(r#"<div style="width:40px;height:20px;border:3px solid;border-color:red #00ff00 blue black"></div>"#);
        assert_eq!(
            boxes(&ops),
            [
                ([0.0, 0.0, 46.0, 3.0], RED),
                ([0.0, 23.0, 46.0, 3.0], BLUE),
                ([43.0, 0.0, 3.0, 26.0], GREEN),
                ([0.0, 0.0, 3.0, 26.0], BLACK)
            ]
        );
        let corners = |op: &Op| match op {
            Op::Fill { path, even_odd: false, .. } => path.elements().iter().filter(|e| !matches!(e, kurbo::PathEl::ClosePath)).count(),
            other => panic!("{other:?}"),
        };
        assert!(ops.iter().all(|op| corners(op) == 4), "{ops:?}");
        let Some(Op::Fill { path, .. }) = ops.get(2) else { panic!("{ops:?}") };
        let points: Vec<(f64, f64)> = path.elements().iter().filter_map(|e| e.end_point().map(|p| (p.x, p.y))).collect();
        assert_eq!(points, [(46.0, 0.0), (46.0, 26.0), (43.0, 23.0), (43.0, 3.0)]);
        // Every side filled, none stroked.
        let drawn = pdf_operators(r#"<div style="width:40px;height:20px;border:3px solid;border-color:red #00ff00 blue black"></div>"#);
        assert_eq!(drawn.iter().filter(|op| *op == "f").count(), 4, "{drawn:?}");
        assert!(!drawn.iter().any(|op| op == "S" || op == "f*"), "{drawn:?}");
        // A mitre only where the corner's other side is already painted in another colour: an inset border's right side
        // meets the darker top, not the bottom of its own colour.
        let ops = ops_of(r#"<div style="width:40px;height:20px;border:3px inset gray"></div>"#);
        let Some(Op::Fill { path, .. }) = ops.get(2) else { panic!("{ops:?}") };
        let points: Vec<(f64, f64)> = path.elements().iter().filter_map(|e| e.end_point().map(|p| (p.x, p.y))).collect();
        assert_eq!(points, [(46.0, 0.0), (46.0, 26.0), (43.0, 26.0), (43.0, 3.0)]);
    }

    #[test]
    fn draws_a_double_border_as_its_two_stripes() {
        // 6 px of one width all round: the 2 px outer stripe and the 2 px inner one from 4 px in, each its centre line
        // stroked, as Chromium does.
        let ops = ops_of(r#"<div style="width:40px;height:20px;border:6px double red"></div>"#);
        let strokes: Vec<([f64; 4], f32)> = ops
            .iter()
            .filter_map(|op| match op {
                Op::Stroke { path, width, .. } => {
                    let b = kurbo::Shape::bounding_box(path);
                    Some(([b.x0, b.y0, b.x1, b.y1], *width))
                }
                _ => None,
            })
            .collect();
        assert_eq!(strokes, [([1.0, 1.0, 51.0, 31.0], 2.0), ([5.0, 5.0, 47.0, 27.0], 2.0)], "{ops:?}");
        // Widths that differ: one even-odd path of the four edges, the left side's stripes 3 px from 0 and 6 px in.
        let ops = ops_of(r#"<div style="width:40px;height:20px;border:6px double red;border-left-width:9px"></div>"#);
        let [Op::Fill { path, even_odd: true, .. }] = &ops[..] else {
            panic!("{ops:?}")
        };
        let corners: Vec<(f64, f64)> = path
            .elements()
            .iter()
            .filter_map(|e| match e {
                kurbo::PathEl::MoveTo(p) => Some((p.x, p.y)),
                _ => None,
            })
            .collect();
        assert_eq!(corners, [(0.0, 0.0), (3.0, 2.0), (6.0, 4.0), (9.0, 6.0)]);
        // Under 3 px it is solid.
        let ops = ops_of(r#"<div style="width:40px;height:20px;border:2px double red"></div>"#);
        assert!(matches!(&ops[..], [Op::Stroke { width: 2.0, .. }]), "{ops:?}");
    }

    #[test]
    fn casts_outer_and_inset_box_shadows_blurred_outside_and_inside_the_box() {
        let ops = ops_of(r#"<div style="width:40px;height:20px;box-shadow:2px 3px 4px red, inset 0 0 0 2px blue, inset 0 0 6px green"></div>"#);
        // The outer one first, clipped to outside the box: its mask the box moved by (2, 3), 7 px of blur around it.
        let Some(Op::Clip { path, ops: shadow }) = ops.first() else {
            panic!("{ops:?}")
        };
        assert!(!path.contains((20.0, 10.0).into()) && path.contains((44.0, 22.0).into()));
        let [
            Op::Shadow {
                x,
                y,
                width,
                height,
                color,
                alpha,
            },
        ] = &shadow[..]
        else {
            panic!("{shadow:?}")
        };
        assert_eq!((*x, *y, *width, *height, *color), (-5, -4, 54, 34, Rgba(255, 0, 0, 1.0)));
        let at = |px: u32, py: u32| alpha.get((py * width + px) as usize).copied().unwrap_or(0);
        assert_eq!((at(27, 17), at(0, 0)), (255, 0));
        assert!((100..160).contains(&at(7, 17)), "the edge is half covered: {}", at(7, 17));
        // Then the inset ones, the last listed at the bottom: a blurred one inside the padding box, dark at the edge.
        let Some(Op::Clip { path, ops: inset }) = ops.get(1) else { panic!("{ops:?}") };
        assert_eq!(path.bounding_box(), kurbo::Rect::new(0.0, 0.0, 40.0, 20.0));
        let [Op::Shadow { x, y, width, alpha, color, .. }] = &inset[..] else {
            panic!("{inset:?}")
        };
        assert_eq!(*color, Rgba(0, 128, 0, 1.0));
        let at = |px: i32, py: i32| alpha.get(((py - y) as u32 * width + (px - x) as u32) as usize).copied().unwrap_or(0);
        assert!(at(0, 10) > 100 && at(20, 10) < 10, "{} {}", at(0, 10), at(20, 10));
        // A spread without blur is a plain ring.
        let Some(Op::Clip { ops: ring, .. }) = ops.get(2) else { panic!("{ops:?}") };
        let [Op::Fill { even_odd: true, color, .. }] = &ring[..] else {
            panic!("{ring:?}")
        };
        assert_eq!(*color, Rgba(0, 0, 255, 1.0));
    }

    #[test]
    fn paints_linear_and_radial_gradients_over_the_padding_box() {
        let gradient = |markup: &str| match &ops_of(markup)[..] {
            [Op::Gradient { gradient, stops, .. }] => (*gradient, stops.clone()),
            ops => panic!("{markup}: {ops:?}"),
        };
        let (red, blue) = (Rgba(255, 0, 0, 1.0), Rgba(0, 0, 255, 1.0));
        // To a side, between that side and the other; a transparent stop takes each neighbour's colour.
        assert_eq!(
            gradient(r#"<div style="width:100px;height:50px;background:linear-gradient(to right, red, transparent, blue)"></div>"#),
            (
                Gradient::Linear {
                    x1: 0.0,
                    y1: 25.0,
                    x2: 100.0,
                    y2: 25.0
                },
                vec![(0.0, red), (0.5, Rgba(255, 0, 0, 0.0)), (0.5, Rgba(0, 0, 255, 0.0)), (1.0, blue)]
            )
        );
        // An angle: 180deg is to bottom; stops at lengths, one before an earlier one moved up to it.
        let (Gradient::Linear { x1, y1, x2, y2 }, stops) =
            gradient(r#"<div style="width:100px;height:50px;background:linear-gradient(180deg, red 10px, blue 5px)"></div>"#)
        else {
            panic!()
        };
        assert_eq!([x1, y1.abs().round(), x2, y2], [50.0, 0.0, 50.0, 50.0]);
        assert_eq!(stops, [(0.2, red), (0.2, blue)]);
        // To a corner: at right angles to the other diagonal, long enough that the corners take the end colours.
        let (Gradient::Linear { x1, y1, x2, y2 }, _) =
            gradient(r#"<div style="width:100px;height:50px;background:linear-gradient(to bottom right, red, blue)"></div>"#)
        else {
            panic!()
        };
        assert!(((x2 - x1) * 100.0 + (y2 - y1) * -50.0).abs() < 1e-3 && (x1 + x2 - 100.0).abs() < 1e-3);
        // A circle to the closest side, and an ellipse to the farthest corner.
        assert_eq!(
            gradient(r#"<div style="width:100px;height:50px;background:radial-gradient(circle closest-side, red, blue)"></div>"#).0,
            Gradient::Radial {
                cx: 50.0,
                cy: 25.0,
                rx: 25.0,
                ry: 25.0
            }
        );
        let (Gradient::Radial { rx, ry, .. }, _) = gradient(r#"<div style="width:100px;height:50px;background:radial-gradient(red, blue)"></div>"#) else {
            panic!()
        };
        assert!((rx - 50.0 * std::f32::consts::SQRT_2).abs() < 1e-3 && (ry - 25.0 * std::f32::consts::SQRT_2).abs() < 1e-3);
    }

    #[test]
    fn transforms_a_box_and_its_content_about_its_transform_origin() {
        let markup =
            r#"<div style="width:40px;height:20px;margin-left:100px;background:red;font-family:'Liberation Sans';transform:rotate(180deg) scale(2)">x</div>"#;
        let ops = ops_of(markup);
        let [Op::Transform { matrix, ops: inside }] = &ops[..] else {
            panic!("{ops:?}")
        };
        // About the centre (120, 10): x' = 360 - 2x, y' = 30 - 2y.
        let rounded = matrix.map(|v| (v * 1000.0).round() / 1000.0);
        assert_eq!(rounded, [-2.0, 0.0, 0.0, -2.0, 360.0, 30.0]);
        assert_eq!(shapes(inside), [([100.0, 0.0, 40.0, 20.0], Rgba(255, 0, 0, 1.0))]);
        if crate::tests::liberation_sans().is_some() {
            assert_eq!(texts(inside).len(), 1);
        }
        // Nested transforms nest.
        let ops = ops_of(r#"<div style="transform:translate(5px,0)"><div style="width:4px;height:4px;background:red;transform:translate(0,3px)"></div></div>"#);
        let [Op::Transform { ops: inner, .. }] = &ops[..] else { panic!("{ops:?}") };
        assert!(
            matches!(
                &inner[..],
                [Op::Transform {
                    matrix: [1.0, 0.0, 0.0, 1.0, 0.0, 3.0],
                    ..
                }]
            ),
            "{inner:?}"
        );
        // A 3D function whose matrix stays in the plane is 2D.
        let ops = ops_of(r#"<div style="width:4px;height:4px;transform:rotateZ(90deg) translate3d(1px, 0, 0)"></div>"#);
        assert!(matches!(&ops[..], [Op::Transform { .. }]), "{ops:?}");
        // A transform that flattens the box draws nothing.
        assert!(ops_of(r#"<div style="width:4px;height:4px;background:red;transform:scale(0)"></div>"#).is_empty());
        // One that overflows f32 draws nothing rather than writing `inf` into the display list's JSON (#1018).
        for transform in ["scale(1e38) scale(1e38)", "scale(1e38) rotate(45deg) scale(1e38)"] {
            let ops = ops_of(&format!(r#"<div style="width:4px;height:4px;background:red;transform:{transform}"></div>"#));
            assert!(ops.is_empty(), "{transform}: {ops:?}");
        }
    }

    #[test]
    fn renders_every_box_effect_to_a_pdf() {
        let markup = r#"<div style="width:60px;height:30px;border:4px dotted red;border-bottom-style:double;border-right:3px dashed blue;box-shadow:2px 2px 4px 1px rgba(0,0,0,0.5), inset 0 0 4px red;background:linear-gradient(45deg, red, transparent 40%, blue), radial-gradient(ellipse closest-side at 20% 30%, yellow, green);transform:rotate(10deg) translate(4px, 2px)"></div>"#;
        let mut r = Renderer::new();
        let pdf = r.render_html(&document(&component(markup))).unwrap();
        assert!(pdf.starts_with(b"%PDF"));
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
        // In the SVG namespace, with the font and colour its content inherits from the component; its box is laid
        // out, so its width and height are left out.
        assert!(
            svg.starts_with(r#"<svg xmlns="http://www.w3.org/2000/svg" font-family="Arial" font-size="14" color="rgba(0, 0, 0, 1)" viewBox="0 0 240 120">"#),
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
    fn reads_an_inline_svg_as_mathjax_writes_it() {
        use base64::Engine as _;
        // MathJax's SVG output: `vertical-align` on the root, a size in `ex`, metadata attributes and `currentColor`;
        // then a 10 px square on the baseline.
        let markup = r##"<div style="font-family:Arial;font-size:20px;line-height:60px;color:#FF0000">x<svg style="vertical-align: -0.5ex;" xmlns="http://www.w3.org/2000/svg" width="4ex" height="2ex" role="img" focusable="false" aria-hidden="true" viewBox="0 0 200 100"><g stroke="currentColor" fill="currentColor" stroke-width="0" data-mml-node="math"><rect data-c="78" width="200" height="100"></rect></g></svg><svg width="10" height="10" viewBox="0 0 1 1"><rect width="1" height="1"></rect></svg></div>"##;
        let [ops] = &lay_out(&component(markup)).unwrap()[..] else {
            panic!("one component")
        };
        let [(_, math, src), (_, square, _)] = &images(ops)[..] else {
            panic!("{ops:?}")
        };
        // `ex` is the font's x-height, OS/2 sxHeight as Chromium reads it, or half an em without the font.
        let ex = liberation_sans().map_or(10.0, |font| {
            use skrifa::MetadataProvider as _;
            let font = skrifa::FontRef::new(&font).unwrap();
            font.metrics(skrifa::instance::Size::new(20.0), skrifa::instance::LocationRef::default())
                .x_height
                .unwrap()
        });
        // Blitz rounds boxes to whole px.
        let close = |a: f32, b: f32| (a - b).abs() <= 0.5;
        assert!(close(math[2], 4.0 * ex) && close(math[3], 2.0 * ex), "{math:?} at ex {ex}");
        // `vertical-align` moves the inline box: its bottom sits half an ex below the square's, on the baseline.
        assert!((math[1] + math[3] - (square[1] + square[3]) - 0.5 * ex).abs() <= 1.0, "{math:?} {square:?}");
        // The picture: the inherited colour on its root for `currentColor`, read as a red rectangle.
        let svg = src.strip_prefix("data:image/svg+xml;base64,").unwrap();
        let svg = String::from_utf8(crate::image::BASE64.decode(svg).unwrap()).unwrap();
        assert!(svg.contains(r#" color="rgba(255, 0, 0, 1)""#) && !svg.contains(r#"ex""#), "{svg}");
        let crate::profile::svg::SvgImage::Read(picture) = crate::profile::svg::image(&svg).unwrap() else {
            panic!("{svg}")
        };
        let [crate::svg::Item::Shape(rect)] = &picture.items[..] else {
            panic!("{svg}")
        };
        assert!(matches!(rect.fill, Some(crate::svg::Paint::Color(Rgba(255, 0, 0, 1.0)))), "{svg}");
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
