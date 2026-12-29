//! Renders a PdfLapas HTML profile document (`toHtml()`, docs/HTML_PROFILE.md) straight to PDF: text,
//! shape, image, table and chart objects, and components (HTML and CSS laid out by Blitz, `component.rs`).
//!
//! Pure core of the `@pdflapas/wasm` backend, wrapped by `crates/pdf-wasm` (wasm-bindgen): HTML +
//! font bytes in, PDF bytes out. `profile` parses the document into the `model` structs (the subset of
//! the normalized model this renderer reads). Units are CSS px at 96 dpi (`PX_PER_IN`); the PDF page is
//! drawn in px under a `PT_PER_PX` (0.75) scale.

mod color;
mod component;
mod display_list;
mod document_info;
mod effect;
mod image;
mod link;
mod mathml;
mod model;
mod paged;
mod path;
mod profile;
mod shape;
mod svg;
mod table;
mod text;

use std::collections::{BTreeSet, HashMap};
use std::ops::Range;
use std::rc::Rc;

use krilla::Document;
use krilla::annotation::Annotation;
use krilla::geom::{Size, Transform};
use krilla::page::PageSettings;
use krilla::surface::Surface;
use krilla::text::{Font, KrillaGlyph};
use parley::fontique::{Blob, Collection, CollectionOptions, FontInfoOverride, FontStyle, FontWeight, GenericFamily, SourceCache};
use parley::{FontContext, LayoutContext};
use skrifa::{FontRef, MetadataProvider, string::StringId};

use crate::color::unit;
use crate::effect::{Alpha, Effect, EffectSource, Effects};
use crate::image::Picture;
use crate::link::page_quad;
use crate::model::{Presentation, SlideObject, TextFit};
pub use crate::paged::ResourceKind;
use crate::path::rect_path;
use crate::table::{MAX_TABLE_GRID_CELLS, TableLayout};
use crate::text::draw::LinkQuad;
pub use crate::text::font::MissingFont;
/// Font file bytes behind an `Arc`, which renderers on several threads can register without copying them.
pub type SharedFont = Blob<u8>;
use crate::text::layout::{BoxLayout, Brush};

/// Model page sizes are in inches; PDF user space is in points.
const PT_PER_IN: f32 = 72.0;
/// Model geometry is in CSS px.
const PX_PER_IN: f32 = 96.0;
/// The page is drawn in px under this scale.
const PT_PER_PX: f32 = PT_PER_IN / PX_PER_IN;

/// A variable font's location in user coordinates, an entry per axis, as krilla takes it.
type UserLocation = Vec<(krilla::text::Tag, f32)>;
/// The fonts Blitz lays HTML out with and the family of each font it may pick (`Renderer::blitz_fonts`).
type BlitzFonts = (Collection, HashMap<(u64, u32), String>);

pub struct Renderer {
    fonts: FontContext,
    layout_cx: LayoutContext<Brush>,
    /// PDF fonts by blob id, face index and the named instance's normalized location (`text::font::coords_key`).
    pdf_fonts: HashMap<(u64, u32, Vec<i16>), Font>,
    /// Registered variable fonts' named instances by lower-case family (`text::font::named_instances`).
    font_instances: HashMap<String, Vec<text::font::NamedInstance>>,
    /// Each lower-case legacy family (name ID 1) a face of a collection file is filed under no family by, with the
    /// family fontique files the face under and its weight (`Renderer::legacy_family`).
    legacy_families: HashMap<String, (String, FontWeight)>,
    /// The user-space location of each named instance by blob id and normalized location, for its PDF font.
    instance_locations: HashMap<(u64, Vec<i16>), UserLocation>,
    warnings: BTreeSet<String>,
    /// Run faces of the current render that no registered font provides (`text::font`).
    missing_fonts: Vec<MissingFont>,
    /// Images of the current render by data URI: each distinct picture is decoded once per
    /// document however often it repeats. Cleared per render so a renderer does not pin old images.
    images: HashMap<String, Picture>,
    /// Pixels of the raster images in `images`, against `image::MAX_DECK_IMAGE_PIXELS`.
    image_pixels: u64,
    /// The alpha channels of the raster images in `images` that cast a shadow from it, decoded once
    /// per render (`None`: the picture is opaque, its box casts the shadow).
    image_alphas: HashMap<String, Option<Rc<Alpha>>>,
    /// The slide number each page shows (its `id`, else its position): a slide link jumps to the
    /// page showing that slide, and one to a slide no page shows (hidden, or past the last) is reported.
    page_slides: Vec<u32>,
    /// Link annotations of the page being drawn, attached to it once its surface is finished.
    links: Vec<Annotation>,
    /// Text links of the box being drawn: their run and its clickable area per glyph run.
    link_quads: Vec<LinkQuad>,
    /// Shadow and glow silhouettes being captured, and the buffers their masks are made in.
    effects: Effects,
    /// Decoration pieces drawn in the current render, against `text::draw::MAX_RENDER_DECORATION_PIECES`.
    decoration_pieces: usize,
    // Scratch buffers for the per-object, per-paragraph and per-glyph-run paths: each user
    // clear()s one before filling it, so its capacity survives across objects and renders.
    text_layout: BoxLayout,
    table_layout: TableLayout,
    span_ranges: Vec<Range<usize>>,
    span_families: Vec<String>,
    /// Each run's central baseline shift (layout_text), reused per paragraph.
    run_centrals: Vec<f32>,
    tab_indices: Vec<usize>,
    /// Scratch for a paragraph stacked in columns (text::layout::Columns).
    column_lines: Vec<crate::text::layout::ColumnLine>,
    column_lengths: Vec<crate::text::layout::ColumnExtent>,
    tab_clusters: Vec<crate::text::tabs::ClusterX>,
    glyph_ranges: Vec<Range<usize>>,
    positioned: Vec<parley::Glyph>,
    glyphs: Vec<KrillaGlyph>,
    decoration_segments: Vec<crate::text::draw::Segment>,
    /// The text box being drawn's `decoration_shift`, which its underlines and strikes move by (`draw_text`).
    decoration_shift: [f32; 2],
    /// The blob of each font file `add_font` registered, in order: a component's face names its file by this order.
    font_files: Vec<u64>,
    /// The font of each face the current render's component display lists name (`lay_out_components`).
    component_fonts: Vec<parley::FontData>,
    /// The caller's base URL and loaded resources for the next paginated document (`set_resources`).
    resources: paged::Resources,
    /// `blitz_fonts`'s result, built once for the fonts registered: cleared when a font is added, and set aside while a
    /// deck's embedded fonts are registered.
    blitz_fonts: std::cell::OnceCell<BlitzFonts>,
}

impl Default for Renderer {
    fn default() -> Self {
        Self::new()
    }
}

impl Renderer {
    pub fn new() -> Self {
        let fonts = FontContext {
            collection: Collection::new(CollectionOptions {
                shared: false,
                system_fonts: false,
            }),
            source_cache: SourceCache::default(),
        };
        Self {
            fonts,
            layout_cx: LayoutContext::new(),
            pdf_fonts: HashMap::new(),
            font_instances: HashMap::new(),
            legacy_families: HashMap::new(),
            instance_locations: HashMap::new(),
            warnings: BTreeSet::new(),
            missing_fonts: Vec::new(),
            images: HashMap::new(),
            image_pixels: 0,
            image_alphas: HashMap::new(),
            page_slides: Vec::new(),
            links: Vec::new(),
            link_quads: Vec::new(),
            effects: Effects::default(),
            decoration_pieces: 0,
            text_layout: BoxLayout::default(),
            table_layout: TableLayout::default(),
            span_ranges: Vec::new(),
            span_families: Vec::new(),
            run_centrals: Vec::new(),
            tab_indices: Vec::new(),
            column_lines: Vec::new(),
            column_lengths: Vec::new(),
            tab_clusters: Vec::new(),
            glyph_ranges: Vec::new(),
            positioned: Vec::new(),
            glyphs: Vec::new(),
            decoration_segments: Vec::new(),
            decoration_shift: [0.0; 2],
            font_files: Vec::new(),
            component_fonts: Vec::new(),
            resources: paged::Resources::default(),
            blitz_fonts: std::cell::OnceCell::new(),
        }
    }

    /// Registers a font file (TTF/OTF/TTC). Returns the number of faces registered.
    pub fn add_font(&mut self, data: Vec<u8>) -> u32 {
        if !text::font::usable_font_file(&data) {
            return 0;
        }
        self.register_font(SharedFont::from(data))
    }

    /// `add_font` for bytes several renderers share: each renderer (one per thread in `crates/pdf-ffi`'s pool) keeps
    /// its own parsed collection, layout and PDF font caches, but they all point at these bytes instead of a copy each.
    pub fn add_shared_font(&mut self, data: SharedFont) -> u32 {
        if !text::font::usable_font_file(data.data()) {
            return 0;
        }
        self.register_font(data)
    }

    /// Registers a font file `text::font::usable_font_file` accepted.
    fn register_font(&mut self, data: SharedFont) -> u32 {
        self.blitz_fonts.take();
        self.font_files.push(data.id());
        let families = self.fonts.collection.register_fonts(data.clone(), None);
        // PowerPoint and Chromium match a run's face against a face's legacy family (name ID 1) as well, and PowerPoint
        // against its full name (4); fontique files a face under its typographic family (16) only, so "Calibri Light"
        // and "Arial Black", weights of Calibri and Arial there, found no font. Each other name is a family of its own.
        // shortcut: an override renames every face of a file, so only a one-face file gets them; a collection file
        // (.ttc) whose faces have a typographic family keeps that one only, until a deck needs another.
        if let [(id, faces)] = families.as_slice()
            && let [_] = faces.as_slice()
            && let Some(family) = self.fonts.collection.family_name(*id).map(str::to_owned)
            && let Ok(font) = FontRef::new(data.data())
        {
            let mut names: Vec<String> = Vec::new();
            for id in [StringId::FAMILY_NAME, StringId::FULL_NAME] {
                if let Some(name) = font.localized_strings(id).english_or_first().map(|name| name.to_string())
                    && !name.eq_ignore_ascii_case(&family)
                    && !names.iter().any(|seen| seen.eq_ignore_ascii_case(&name))
                {
                    names.push(name);
                }
            }
            for name in &names {
                self.fonts.collection.register_fonts(
                    data.clone(),
                    Some(FontInfoOverride {
                        family_name: Some(name),
                        ..FontInfoOverride::default()
                    }),
                );
            }
            // Windows lists a variable font's named instances as families of their own, which PowerPoint decks name
            // ("Segoe UI Variable Display"); a run of one is shaped and drawn at the instance's location.
            for instance in text::font::named_instances(&font) {
                self.fonts.collection.register_fonts(
                    data.clone(),
                    Some(FontInfoOverride {
                        family_name: Some(&instance.family),
                        weight: Some(FontWeight::new(instance.weight)),
                        ..FontInfoOverride::default()
                    }),
                );
                let location = font
                    .axes()
                    .location(instance.variations.iter().map(|v| (skrifa::Tag::new(&v.tag.to_bytes()), v.value)));
                let user = instance
                    .variations
                    .iter()
                    .map(|v| (krilla::text::Tag::new(&v.tag.to_bytes()), v.value))
                    .collect();
                self.instance_locations
                    .insert((data.id(), text::font::coords_key(location.coords().iter().map(|c| c.to_bits()))), user);
                self.font_instances.entry(instance.family.to_ascii_lowercase()).or_default().push(instance);
            }
        }
        // A collection file's faces cannot take a family override of their own (above): each face's legacy family
        // ("Yu Gothic Light", "Yu Gothic Medium", weights of Yu Gothic there) resolves to its family and weight instead,
        // as PowerPoint resolves both names.
        for (id, faces) in &families {
            let Some(family) = self.fonts.collection.family_name(*id).map(str::to_owned) else {
                continue;
            };
            for face in faces {
                if let Ok(font) = FontRef::from_index(data.data(), face.index())
                    && let Some(legacy) = font.localized_strings(StringId::FAMILY_NAME).english_or_first().map(|name| name.to_string())
                    && !legacy.eq_ignore_ascii_case(&family)
                {
                    self.legacy_families
                        .entry(legacy.to_ascii_lowercase())
                        .or_insert_with(|| (family.clone(), face.weight()));
                }
            }
        }
        // parley appends the `emoji` generic family for emoji-presentation clusters.
        for (id, _) in &families {
            if self
                .fonts
                .collection
                .family_name(*id)
                .is_some_and(|name| name.to_ascii_lowercase().contains("emoji"))
            {
                self.fonts.collection.set_generic_families(GenericFamily::Emoji, std::iter::once(*id));
            }
        }
        families.iter().map(|(_, faces)| faces.len() as u32).sum()
    }

    /// Features of the last rendered document that were not drawn (unsupported object kinds,
    /// effects, options), deduplicated and sorted. `@pdflapas/wasm` throws on them unless the caller passes
    /// `onUnsupported: "warn"`.
    pub fn warnings(&self) -> Vec<String> {
        self.warnings.iter().cloned().collect()
    }

    /// Run faces of the last rendered document that no registered font provides, in the order
    /// the document first uses them. Kept out of `warnings()`: the text is drawn, in a fallback
    /// face, and `@pdflapas/wasm` applies its own `onMissingFont` policy to them.
    pub fn missing_fonts(&self) -> &[MissingFont] {
        &self.missing_fonts
    }

    /// Renders a PdfLapas HTML profile document (`toHtml()`, docs/HTML_PROFILE.md): parses it into
    /// the `model` structs once, then draws them.
    pub fn render_html(&mut self, html: &str) -> Result<Vec<u8>, String> {
        self.with_components(html, |r, model, _| r.draw_presentation(model))
    }

    /// The display list of every component of a PdfLapas HTML profile document, laid out as `render_html` lays them
    /// out, as JSON (docs/COMPONENTS.md "Display list"): what PDFKit draws components from.
    pub fn component_display_list(&mut self, html: &str) -> Result<String, String> {
        self.with_components(html, |_, model, faces| {
            let mut components = Vec::new();
            for slide in &model.slides {
                for object in &slide.objects {
                    if let SlideObject::Svg(svg) = object
                        && let Some(component) = &svg.component
                    {
                        let g = &svg.style.geometry;
                        components.push(display_list::Component {
                            x: g.x,
                            y: g.y,
                            width: g.width.unwrap_or(0.0),
                            height: g.height.unwrap_or(0.0),
                            ops: component.ops.clone(),
                        });
                    }
                }
            }
            display_list::finite_json(display_list::DisplayList { faces, components }.to_json())
        })
    }

    /// Parses `html` into the `model` structs once, lays out its components with its embedded fonts registered, and
    /// hands both and the components' faces to `then`.
    fn with_components<T>(
        &mut self,
        html: &str,
        then: impl FnOnce(&mut Self, &Presentation, Vec<display_list::Face>) -> Result<T, String>,
    ) -> Result<T, String> {
        self.reset();
        let mut model = profile::parse(html).map_err(|e| format!("invalid PdfLapas HTML: {e}"))?;
        if model.fonts.is_empty() {
            let faces = self.lay_out_components(&mut model, &[])?;
            return then(self, &model, faces);
        }
        // The embedded fonts hold for this render only: the collection comes back as it was, and their
        // PDF fonts leave the cache, so the next document draws with the registered fonts again.
        let registered = self.fonts.collection.clone();
        let blitz_fonts = self.blitz_fonts.take();
        let embedded = self.register_embedded_fonts(&model.fonts);
        let drawn = embedded
            .as_ref()
            .map_err(String::clone)
            .and_then(|ids| self.lay_out_components(&mut model, ids))
            .and_then(|faces| then(self, &model, faces));
        self.fonts.collection = registered;
        self.blitz_fonts = blitz_fonts.map_or_else(std::cell::OnceCell::new, std::cell::OnceCell::from);
        if let Ok(ids) = &embedded {
            self.pdf_fonts.retain(|(id, _, _), _| !ids.contains(id));
        }
        drawn
    }

    /// Registers `<style id="pdflapas-fonts">`'s fonts (docs/HTML_PROFILE.md, "Embedded fonts") in place of every
    /// registered font of their families, as a browser's `@font-face` family hides the local one. Returns their
    /// blobs' ids; a font `usable_font_file` refuses, or one file holding several faces, is an error naming the family.
    fn register_embedded_fonts(&mut self, fonts: &[model::EmbeddedFont]) -> Result<Vec<u64>, String> {
        let mut ids = Vec::new();
        let mut replaced = Vec::new();
        for font in fonts {
            let family = font.family.replace('"', "");
            let invalid = |why: &str| format!("invalid PdfLapas HTML: the @font-face font of \"{family}\" {why}");
            if !text::font::usable_font_file(&font.data) {
                return Err(invalid("is not a font file this renderer can read"));
            }
            if !replaced.contains(&family.to_ascii_lowercase()) {
                replaced.push(family.to_ascii_lowercase());
                if let Some(info) = self.fonts.collection.family_by_name(&family) {
                    for face in info.fonts() {
                        self.fonts.collection.unregister_font(info.id(), face.width(), face.style(), face.weight());
                    }
                }
            }
            let data = SharedFont::from(font.data.clone());
            ids.push(data.id());
            let faces = self.fonts.collection.register_fonts(
                data,
                Some(FontInfoOverride {
                    family_name: Some(&family),
                    style: Some(if font.italic { FontStyle::Italic } else { FontStyle::Normal }),
                    weight: Some(FontWeight::new(font.weight)),
                    ..FontInfoOverride::default()
                }),
            );
            if faces.iter().map(|(_, faces)| faces.len()).sum::<usize>() != 1 {
                return Err(invalid("is not one font"));
            }
        }
        Ok(ids)
    }

    /// Forgets the previous render's warnings, missing fonts, images and links.
    fn reset(&mut self) {
        self.warnings.clear();
        self.missing_fonts.clear();
        self.images.clear();
        self.image_pixels = 0;
        self.image_alphas.clear();
        self.links.clear();
        self.effects.samples = 0;
        self.effects.over_budget = false;
        self.decoration_pieces = 0;
    }

    fn draw_presentation(&mut self, model: &Presentation) -> Result<Vec<u8>, String> {
        let mut document = Document::new();
        document.set_metadata(document_info::krilla_metadata(&model.metadata));
        let page_size = Size::from_wh(model.page_size.width * PT_PER_IN, model.page_size.height * PT_PER_IN).ok_or("invalid page size")?;
        let (page_w, page_h) = (model.page_size.width * PX_PER_IN, model.page_size.height * PX_PER_IN);
        self.find_missing_fonts(model);
        self.page_slides.clear();
        self.page_slides
            .extend(model.slides.iter().zip(1..).map(|(slide, position)| slide.number.unwrap_or(position)));
        for (index, slide) in model.slides.iter().enumerate() {
            let mut page = document.start_page_with(PageSettings::new(page_size));
            let mut surface = page.surface();
            surface.push_transform(&Transform::from_scale(PT_PER_PX, PT_PER_PX));
            if slide.background.3 > 0.0 {
                self.fill(&mut surface, &rect_path(0.0, 0.0, page_w, page_h, 0.0), slide.background);
            }
            // Close the surface before returning an error: krilla asserts balanced push/pop on finish.
            let drawn = slide.objects.iter().try_for_each(|object| self.draw_object(&mut surface, object));
            surface.pop();
            surface.finish();
            for link in self.links.drain(..) {
                page.add_annotation(link);
            }
            page.finish();
            drawn.map_err(|e| format!("slide {}: {e}", index + 1))?;
        }
        let pdf = document.finish().map_err(|e| format!("PDF serialization failed: {e:?}"))?;
        document_info::with_custom_entries(pdf, &model.metadata)
    }

    fn warn(&mut self, message: impl Into<String>) {
        self.warnings.insert(message.into());
    }

    fn draw_object(&mut self, surface: &mut Surface, object: &SlideObject) -> Result<(), String> {
        let (style, text, table) = match object {
            SlideObject::Text(o) => (&o.style, o.text.as_ref(), None),
            SlideObject::Shape(o) => (&o.style, None, None),
            SlideObject::Image(o) => (&o.style, None, None),
            SlideObject::Table(o) => (&o.style, None, Some(&o.table)),
            SlideObject::Svg(o) => (&o.style, None, None),
        };
        if let Some(table) = table
            && table.rows.len().saturating_mul(table.columns.len()) > MAX_TABLE_GRID_CELLS
        {
            self.warn(format!(
                "a table of {} rows and {} columns, past {} grid cells, is not drawn; split it into several tables (addTable's autoPage)",
                table.rows.len(),
                table.columns.len(),
                MAX_TABLE_GRID_CELLS
            ));
            return Ok(());
        }
        // shortcut: krilla 0.8 writes link annotations only, so a comment is reported, not written; write text
        // annotations when krilla has them or the PDF gets a post-processing step as Chromium's does.
        if style.has_comments {
            self.warn("PDF comments (data-pdf-comment) not written");
        }
        let g = &style.geometry;
        let (x, y, w) = (g.x, g.y, g.width.unwrap_or(0.0));
        let mut h = g.height.unwrap_or(0.0);

        // A table is as tall as its rows grow (table.rs), not its model height.
        let mut cells = std::mem::take(&mut self.table_layout);
        if let Some(table) = table {
            self.layout_table(table, &mut cells)?;
            h = cells.height();
        }
        let mut layout = std::mem::take(&mut self.text_layout);
        if let Some(t) = text {
            self.fit_text(t, w, h, &mut layout);
            if t.fit == TextFit::Resize {
                h = h.max(layout.height + t.margin[0] + t.margin[2]);
            }
        }

        let opacity = style.transform.opacity < 1.0;
        if opacity {
            surface.push_opacity(unit(style.transform.opacity));
        }
        let shadow = match style.shadow.as_ref().and_then(Effect::shadow) {
            // The profile draws an inner shadow only on a picture (docs/HTML_PROFILE.md): PptxGenJS writes a
            // shape's or text box's as malformed XML, so there is no drawing of one to match.
            Some(Ok(effect)) if effect.inner && !matches!(object, SlideObject::Image(_)) => {
                self.warn("inner shadow not rendered");
                None
            }
            // The offset is in the box's own space, turned and flipped with it, as CSS reads box-shadow and
            // drop-shadow(). The HTML already turns an outer shadow's back (normalizeShadow), so it lands in slide
            // space as PptxGenJS's rotWithShape="0" says (#624); an inner one turns with its picture, as
            // PowerPoint's PDF export draws it (#345).
            Some(Ok(effect)) => Some(effect.in_box_space(style.transform.rotation, style.transform.flip_h, style.transform.flip_v)),
            Some(Err(skipped)) => {
                self.warn(skipped);
                None
            }
            None => None,
        };
        let body = |r: &mut Self, surface: &mut Surface| r.draw_body(surface, object, &layout, &cells, x, y, w, h);
        let drawn = match shadow {
            Some(effect) => self.under_effect(surface, &effect, EffectSource::Everything, body),
            None => body(self, surface),
        };
        self.text_layout = layout;
        self.table_layout = cells;
        if opacity {
            surface.pop();
        }
        drawn
    }

    /// Draws the object over its box `x, y, w, h` (px), rotated and flipped about its centre.
    #[allow(clippy::too_many_arguments)] // the box is four plain numbers, as in draw_geometry
    fn draw_body(
        &mut self,
        surface: &mut Surface,
        object: &SlideObject,
        layout: &BoxLayout,
        cells: &TableLayout,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
    ) -> Result<(), String> {
        let (style, shape, text, image, table, chart) = match object {
            SlideObject::Text(o) => (&o.style, o.shape.as_ref(), o.text.as_ref(), None, None, None),
            SlideObject::Shape(o) => (&o.style, o.shape.as_ref(), None, None, None, None),
            SlideObject::Image(o) => (&o.style, None, None, Some(&o.image), None, None),
            SlideObject::Table(o) => (&o.style, None, None, None, Some(&o.table), None),
            SlideObject::Svg(o) => (&o.style, None, None, None, None, Some(o)),
        };
        let t = &style.transform;
        let (cx, cy) = (x + w / 2.0, y + h / 2.0);
        let (fx, fy) = (if t.flip_h { -1.0 } else { 1.0 }, if t.flip_v { -1.0 } else { 1.0 });
        let rotation = Transform::from_rotate_at(t.rotation, cx, cy);
        let flip = Transform::from_row(fx, 0.0, 0.0, fy, cx - fx * cx, cy - fy * cy);
        surface.push_transform(&rotation);
        surface.push_transform(&flip);

        let name = style.object_name.as_deref().unwrap_or("?");
        let drawn = match image {
            Some(image) => self.draw_image(surface, image, name, x, y, w, h),
            None => self.draw_geometry(surface, shape, style, x, y, w, h),
        };
        if let Some(svg) = chart {
            match &svg.component {
                Some(component) => {
                    let fonts = std::mem::take(&mut self.component_fonts);
                    self.draw_component(surface, &component.ops, &fonts, (x, y, w, h));
                    self.component_fonts = fonts;
                }
                None => self.draw_svg(surface, &svg.svg, x, y, w, h),
            }
        }
        // The whole object box is clickable, as the Puppeteer renderer's <a> wrapper is. A straight
        // line's box is flat: it gets the stroke's thickness (Chromium's is the SVG's 1px-high box).
        let link = shape.and_then(|s| s.link.as_ref()).or(image.and_then(|i| i.link.as_ref()));
        let stroke = style.line.as_ref().filter(|l| l.visible).map_or(0.0, |l| l.width).max(1.0);
        let thick = |at: f32, size: f32| if size > 0.0 { (at, size) } else { (at - stroke / 2.0, stroke) };
        let ((lx, lw), (ly, lh)) = (thick(x, w), thick(y, h));
        let mut drawn = drawn.and_then(|()| match link.map(|link| (link, page_quad(surface, lx, ly, lw, lh))) {
            Some((link, Some(quad))) => self.add_link(link, quad).map_err(|e| format!("'{name}': {e}")),
            Some((_, None)) => {
                self.warn("link on an object without a finite box not emitted");
                Ok(())
            }
            None => Ok(()),
        });

        if let Some(text) = text {
            drawn = drawn.and_then(|()| self.draw_text(surface, text, layout, x, y, w, h));
        }
        if let Some(table) = table {
            drawn = drawn.and_then(|()| self.draw_table(surface, table, cells, x, y));
        }
        surface.pop();
        surface.pop();
        drawn
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::color::Rgba;
    use crate::model::build::css;
    use crate::model::{
        ArrowKind, Bullet, ImageModel, ImageObject, ImageSizing, LineModel, Link, ObjectStyle, Outline, Shadow, ShadowKind, ShapeFace, ShapeGeometry,
        ShapeModel, Slide, Table, TableBorder, TableCell, TableObject, TableRow, TextDirection, TextObject, Transform2, VerticalAlign, build,
    };

    /// Draws an already parsed presentation, as `render_html` does after parsing.
    fn render(r: &mut Renderer, model: &Presentation) -> Result<Vec<u8>, String> {
        r.reset();
        r.draw_presentation(model)
    }

    #[test]
    fn renders_without_fonts() {
        let mut r = Renderer::new();
        let html = profile::tests::document(profile::tests::PROGRESS);
        let pdf = r.render_html(&html).unwrap();
        assert!(pdf.starts_with(b"%PDF"));
        assert_eq!(r.warnings(), Vec::<String>::new());
    }

    #[test]
    fn draws_embedded_fonts_for_that_render_only() {
        use base64::Engine;
        let (Some(liberation), Some(cjk)) = (tests::liberation_sans(), tests::noto_sans_cjk()) else {
            return;
        };
        let mut r = Renderer::new();
        r.add_font(cjk);
        let plain = profile::tests::document(&profile::tests::TEXT.replace("&quot;Arial&quot;", "&quot;Embedded Sans&quot;"));
        let rule = |data: &[u8]| {
            let uri = base64::engine::general_purpose::STANDARD.encode(data);
            format!(
                r#"<style id="pdflapas-fonts">@font-face {{ font-family: "Embedded Sans"; font-style: normal; font-weight: 400; src: url(data:font/ttf;base64,{uri}); }}</style></head>"#
            )
        };
        let embedded = plain.replacen("</head>", &rule(&liberation), 1);
        let has_liberation = |pdf: &[u8]| pdf.windows(14).any(|w| w == b"LiberationSans");

        let pdf = r.render_html(&embedded).unwrap();
        assert!(has_liberation(&pdf));
        assert!(r.missing_fonts().is_empty());
        assert_eq!(pdf, r.render_html(&embedded).unwrap());

        let pdf = r.render_html(&plain).unwrap();
        assert!(!has_liberation(&pdf));
        assert_eq!(r.missing_fonts().iter().map(|m| m.face.as_str()).collect::<Vec<_>>(), ["Embedded Sans"]);

        let error = r.render_html(&plain.replacen("</head>", &rule(b"not a font"), 1)).unwrap_err();
        assert!(error.contains("\"Embedded Sans\" is not a font file"), "{error}");
    }

    #[test]
    fn reports_pdf_comments_it_does_not_write() {
        let mut r = Renderer::new();
        let html = profile::tests::document(&profile::tests::PROGRESS.replace("data-object-name", "data-pdf-comment=\"slide 1: moved\" data-object-name"));
        let pdf = r.render_html(&html).unwrap();
        assert!(pdf.starts_with(b"%PDF"));
        assert_eq!(r.warnings(), vec!["PDF comments (data-pdf-comment) not written"]);
    }

    #[test]
    fn writes_the_metadata_and_producer_to_the_info_dictionary_without_a_date() {
        let mut r = Renderer::new();
        let plain = profile::tests::document("");
        let with = plain.replace("<style", r#"<title>Deck</title><meta name="author" content="Ana"><style"#);
        let contains = |pdf: &[u8], needle: &[u8]| pdf.windows(needle.len()).any(|w| w == needle);
        let pdf = r.render_html(&with).unwrap();
        assert!(contains(&pdf, b"<</Title(Deck)/Author(Ana)/Creator(PdfLapas)/Producer(PdfLapas)>>"));
        assert!(!contains(&pdf, b"/Company"));
        let bare = r.render_html(&plain).unwrap();
        assert!(contains(&bare, b"<</Creator(PdfLapas)/Producer(PdfLapas)>>"));
        assert!(!contains(&bare, b"/CreationDate"));
        assert_eq!(bare, r.render_html(&plain).unwrap());

        let company = r
            .render_html(&with.replace("<style", r#"<meta name="pdflapas-company" content="Acme"><style"#))
            .unwrap();
        assert!(contains(
            &company,
            b"<</Title<FEFF004400650063006B>/Author<FEFF0041006E0061>/Company<FEFF00410063006D0065>/Creator<FEFF005000640066004C0061007000610073>/Producer<FEFF005000640066004C0061007000610073>>>"
        ));
        assert!(company.ends_with(b"%%EOF"));
    }

    #[test]
    fn writes_the_caller_s_creator_producer_keywords_and_dates() {
        let mut r = Renderer::new();
        let contains = |pdf: &[u8], needle: &[u8]| pdf.windows(needle.len()).any(|w| w == needle);
        let head = r#"<meta name="keywords" content="k"><meta name="pdflapas-creator" content="App"><meta name="pdflapas-producer" content="Lib"><meta name="pdflapas-creation-date" content="2026-01-02T03:04:05.678Z">"#;
        let html = profile::tests::document("").replace("<style", &format!("{head}<style"));
        // One date is both: krilla writes it, with no incremental update.
        let one = r.render_html(&html).unwrap();
        assert!(contains(
            &one,
            b"<</Keywords(k)/Creator(App)/Producer(Lib)/ModDate(D:20260102030405Z)/CreationDate(D:20260102030405Z)>>"
        ));
        assert!(contains(&one, b"<xmp:ModifyDate>2026-01-02T03:04:05Z</xmp:ModifyDate>"));
        assert!(contains(&one, b"<xmp:CreateDate>2026-01-02T03:04:05Z</xmp:CreateDate>"));
        assert!(!contains(&one, b"/Prev"));
        assert_eq!(one, r.render_html(&html).unwrap());

        // A later modification date: the update's Info has both, and XMP's ModifyDate is replaced in place.
        let later = html.replace("<style", r#"<meta name="pdflapas-modification-date" content="2026-11-19T12:00:00.000Z"><style"#);
        let two = r.render_html(&later).unwrap();
        assert!(two.len() > one.len());
        assert!(contains(&two, b"<xmp:ModifyDate>2026-11-19T12:00:00Z</xmp:ModifyDate>"));
        assert!(contains(&two, b"<xmp:CreateDate>2026-01-02T03:04:05Z</xmp:CreateDate>"));
        assert!(contains(
            &two,
            b"/Creator<FEFF004100700070>/Producer<FEFF004C00690062>/CreationDate(D:20260102030405Z)/ModDate(D:20261119120000Z)>>"
        ));
        assert!(two.ends_with(b"%%EOF"));
    }

    #[test]
    fn renders_profile_html_and_prefixes_its_errors() {
        let mut r = Renderer::new();
        if let Some(font) = liberation_sans() {
            r.add_font(font);
        }
        let image = format!(
            r#"<div class="slide-element slide-image" data-object-name="P" style="left: 0px; top: 0px; width: 96px; height: 96px; transform-origin: center; border-style: none;"><div class="slide-image-frame" style="width: 100%; height: 100%; overflow: hidden; position: relative;"><img class="slide-image-content" data-image-sizing="stretch" alt="" src="{PNG_DATA}" style="display: block; opacity: 1; width: 100%; height: 100%; object-fit: fill;"></div></div>"#
        );
        let html = profile::tests::document(&format!("{}{image}", profile::tests::TEXT));
        assert!(r.render_html(&html).unwrap().starts_with(b"%PDF"));
        assert_eq!(r.warnings(), Vec::<String>::new());

        // A data URI that is not base64 (here not even ASCII) is the decoder's error.
        let broken = html.replace(PNG_DATA, "data:image/png;base64,\u{e9}\u{fffd}==");
        assert!(r.render_html(&broken).is_err());
        let error = r.render_html("<html></html>").unwrap_err();
        assert!(error.starts_with("invalid PdfLapas HTML: "), "{error}");
    }

    #[test]
    fn rejects_bad_colors_and_keywords_naming_the_property() {
        let mut r = Renderer::new();
        let html = profile::tests::document(profile::tests::TEXT);
        assert!(r.render_html(&html).is_ok());
        for (from, to, property) in [
            ("24px; color: #000000;", "24px; color: #FF0000zz;", "CSS property 'color': '#FF0000zz'"),
            ("transparent;", "rgba(1, 2, 3, x);", "CSS property 'background-color': 'rgba(1, 2, 3, x)'"),
            ("#FFFFFF;", "#FFFFF;", "CSS property 'background-color': '#FFFFF'"),
            ("data-text-fit=\"none\"", "data-text-fit=\"grow\"", "attribute 'data-text-fit': 'grow'"),
            ("text-align: left", "text-align: start", "CSS property 'text-align': 'start'"),
            ("align-items: center", "align-items: baseline", "CSS property 'align-items': 'baseline'"),
        ] {
            let error = r.render_html(&html.replacen(from, to, 1)).err().unwrap_or_default();
            assert!(error.starts_with("invalid PdfLapas HTML: ") && error.contains(property), "{error}");
        }
    }

    #[test]
    fn draws_chart_svg_without_warnings() {
        use profile::svg::tests::{BAR3D, ECHARTS, chart};
        let mut r = Renderer::new();
        if let Some(font) = liberation_sans() {
            r.add_font(font);
        }
        let blank = r.render_html(&profile::tests::document(&chart(""))).unwrap();
        let html = profile::tests::document(&format!("{}{}", chart(ECHARTS), chart(BAR3D)));
        let pdf = r.render_html(&html).unwrap();
        assert_eq!(r.warnings(), Vec::<String>::new());
        // Paths, a gradient, a soft mask for the group opacity and the text are all written.
        assert!(pdf.len() > blank.len() + 1000, "{} vs {}", pdf.len(), blank.len());
        assert_eq!(r.render_html(&html).unwrap(), pdf, "the same chart gives the same bytes");
    }

    /// A centred 17px cell over `colspan` x `rowspan` slots, with a dashed top border.
    fn cell(colspan: u32, rowspan: u32, fit: TextFit, direction: TextDirection) -> TableCell {
        let border = |dash_array: Option<&str>| TableBorder {
            visible: true,
            color: css("#C00000"),
            width: 2.67,
            dash_array: dash_array.map(Into::into),
        };
        let run = model::Run {
            color: css("#363636"),
            ..build::run("Cell", "Arial", 17.0)
        };
        let paragraph = model::Paragraph {
            align: model::ParagraphAlign::Center,
            ..build::paragraph(vec![run], 20.4, 17.0)
        };
        TableCell {
            text: model::TextBox {
                margin: [7.68; 4],
                vertical_align: VerticalAlign::Middle,
                fit,
                direction,
                ..build::text_box(vec![paragraph])
            },
            colspan,
            rowspan,
            fill: build::fill("#F2F2F2"),
            borders: [border(Some("8 2.67")), border(None), border(None), border(None)],
        }
    }

    #[test]
    fn draws_tables_and_reports_what_it_skips() {
        let mut r = Renderer::new();
        liberation_sans().map(|f| r.add_font(f));
        let table = |extra_cell: Option<TableCell>| {
            let mut style = build::style(48.0, 96.0, 200.0, 0.0);
            style.geometry.height = None;
            let mut second = vec![
                cell(1, 1, TextFit::None, TextDirection::Vertical),
                cell(1, 1, TextFit::None, TextDirection::Horizontal),
            ];
            second.extend(extra_cell);
            let rows = vec![
                TableRow {
                    height: Some(40.0),
                    cells: vec![cell(2, 1, TextFit::None, TextDirection::Horizontal)],
                },
                TableRow { height: None, cells: second },
            ];
            build::deck(vec![SlideObject::Table(TableObject {
                style,
                table: Table {
                    columns: vec![100.0, 100.0],
                    rows,
                },
            })])
        };
        assert!(render(&mut r, &table(None)).unwrap().starts_with(b"%PDF"));
        assert_eq!(r.warnings(), Vec::<String>::new());
        render(&mut r, &table(Some(cell(1, 1, build::shrink(), TextDirection::Horizontal)))).unwrap();
        assert_eq!(r.warnings(), vec!["table cells beyond the column grid not rendered".to_string()]);
    }

    #[test]
    fn reports_a_table_whose_grid_is_past_the_cell_limit() {
        // 1 001 rows of one cell over 1 000 columns: a sparse grid just past MAX_TABLE_GRID_CELLS.
        let rows = (0..1001)
            .map(|_| TableRow {
                height: None,
                cells: vec![cell(1, 1, TextFit::None, TextDirection::Horizontal)],
            })
            .collect();
        let deck = build::deck(vec![SlideObject::Table(TableObject {
            style: build::style(48.0, 96.0, 200.0, 0.0),
            table: Table {
                columns: vec![1.0; 1000],
                rows,
            },
        })]);
        let mut r = Renderer::new();
        assert!(render(&mut r, &deck).unwrap().starts_with(b"%PDF"));
        assert_eq!(
            r.warnings(),
            vec![
                "a table of 1001 rows and 1000 columns, past 1000000 grid cells, is not drawn; split it into several tables (addTable's autoPage)".to_string()
            ]
        );
    }

    /// A filled shape with a dashed line, rotated and flipped, over the box (10, 20, 200, 100)
    /// drawn from `geometry` in a 100 x 50 space.
    fn dashed_shape(geometry: ShapeGeometry) -> (ObjectStyle, ShapeModel) {
        let mut style = build::style(10.0, 20.0, 200.0, 100.0);
        style.transform = Transform2 {
            rotation: 30.0,
            flip_h: true,
            flip_v: false,
            opacity: 0.8,
        };
        style.fill = build::fill("rgba(68, 114, 196, 0.5)");
        style.line = Some(LineModel {
            dash_array: Some("8 6".into()),
            ..build::line("#17365D", 2.0)
        });
        (style, build::shape("test", 100.0, 50.0, geometry))
    }

    fn path(data: &str, transform: Option<&str>) -> ShapeGeometry {
        ShapeGeometry::Path {
            data: data.into(),
            transform: transform.map(Into::into),
            faces: None,
            outline_data: None,
        }
    }

    #[test]
    fn draws_every_geometry_kind_without_warnings() {
        let faces = ShapeGeometry::Path {
            data: "M 0 0".into(),
            transform: None,
            faces: Some(vec![
                ShapeFace {
                    data: "M 0 0 L 100 0 L 0 50 Z".into(),
                    fill: Some(Rgba(40, 68, 117, 0.5)),
                },
                ShapeFace {
                    data: "M 0 50 L 100 0 L 100 50 Z".into(),
                    fill: Some(Rgba(68, 114, 196, 0.5)),
                },
            ]),
            outline_data: Some("M 0 0 L 100 0 L 100 50 L 0 50 Z".into()),
        };
        for (index, geometry) in [
            ShapeGeometry::Rect { radius: 8.0 },
            ShapeGeometry::Ellipse,
            ShapeGeometry::Line { inverse: true },
            path("M 0 0 L 100 0 A 50 25 0 0 1 0 50 Q 10 10 0 0 Z", Some("matrix(1 0 0 -1 0 50)")),
            faces,
        ]
        .into_iter()
        .enumerate()
        {
            let (mut style, shape) = dashed_shape(geometry);
            if let Some(line) = style.line.as_mut() {
                line.begin_arrow = Some(ArrowKind::Oval);
                line.end_arrow = Some(ArrowKind::Triangle);
                line.begin_head_path = Some("M 4 0 A 4 4 0 1 0 -4 0 A 4 4 0 1 0 4 0 Z".into());
                line.end_head_path = Some("M 0 0 L -8 4 L -8 -4 Z".into());
            }
            let mut r = Renderer::new();
            let pdf = render(&mut r, &build::deck(vec![build::shape_object(style, shape)])).unwrap();
            assert!(pdf.starts_with(b"%PDF"), "geometry {index}");
            assert_eq!(r.warnings(), Vec::<String>::new(), "geometry {index}");
        }
    }

    #[test]
    fn rejects_invalid_shape_geometry() {
        let mut r = Renderer::new();
        for geometry in [path("M 0 0 X 5 5", None), path("M 0 0 L 5 5", Some("rotate(90)"))] {
            let (style, shape) = dashed_shape(geometry);
            let error = render(&mut r, &build::deck(vec![build::shape_object(style, shape)])).unwrap_err();
            assert!(error.contains("shape"), "{error}");
        }
    }

    #[test]
    fn reports_shape_features_it_does_not_draw() {
        let mut r = Renderer::new();
        let (mut style, shape) = dashed_shape(ShapeGeometry::Line { inverse: false });
        if let Some(line) = style.line.as_mut() {
            line.end_arrow = Some(ArrowKind::Stealth);
        }
        style.shadow = Some(build::shadow("rgba(0, 0, 0, 0.3)", 4.0, 3.0, ShadowKind::Outer));
        render(&mut r, &build::deck(vec![build::shape_object(style, shape)])).unwrap();
        assert_eq!(r.warnings(), vec!["line arrowhead Stealth not rendered"]);
    }

    /// `image` over the box (10, 20, 200, 100), rotated and flipped, named 'Picture 1'.
    fn picture(image: ImageModel) -> SlideObject {
        let mut style = build::style(10.0, 20.0, 200.0, 100.0);
        style.transform = Transform2 {
            rotation: -12.0,
            flip_h: true,
            flip_v: false,
            opacity: 1.0,
        };
        style.object_name = Some("Picture 1".into());
        SlideObject::Image(ImageObject { style, image })
    }

    const PNG_DATA: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    #[test]
    fn draws_every_image_option_and_decodes_each_source_once() {
        let mut r = Renderer::new();
        let sized = |sizing| ImageModel {
            sizing,
            ..build::image(PNG_DATA)
        };
        let objects = vec![
            picture(build::image(PNG_DATA)),
            picture(sized(ImageSizing::Contain {
                x: 50.0,
                y: 0.0,
                width: 100.0,
                height: 100.0,
            })),
            picture(ImageModel {
                rounding: true,
                ..sized(ImageSizing::Cover {
                    x: 0.0,
                    y: -50.0,
                    width: 200.0,
                    height: 200.0,
                })
            }),
            picture(ImageModel {
                opacity: 0.55,
                ..sized(ImageSizing::Crop {
                    offset_x: 20.0,
                    offset_y: 10.0,
                    width: 300.0,
                    height: 150.0,
                })
            }),
        ];
        let pdf = render(&mut r, &build::deck(objects)).unwrap();
        assert_eq!(r.warnings(), Vec::<String>::new());
        assert_eq!(r.images.len(), 1, "one distinct source, decoded once");
        assert_eq!(r.image_pixels, 1, "counted once against the presentation's pixel limit");
        // The RGBA picture and its alpha soft mask, written once for four draws.
        assert_eq!(pdf.windows(14).filter(|w| w == b"/Subtype/Image").count(), 2);
        // A second render starts with an empty cache, so old pictures are not kept alive.
        render(&mut r, &build::deck(Vec::new())).unwrap();
        assert!(r.images.is_empty());
        assert_eq!(r.image_pixels, 0);
    }

    /// The PDF's annotations, the PDF syntax of one object each.
    fn annotations(pdf: &[u8]) -> Vec<String> {
        let pdf = String::from_utf8_lossy(pdf);
        pdf.split("/Type/Annot")
            .skip(1)
            .map(|a| a.split("endobj").next().unwrap_or_default().to_owned())
            .collect()
    }

    /// The numbers of the array after `key` in a PDF dictionary, e.g. `/Rect[1 2 3 4]`.
    fn numbers_after(annotation: &str, key: &str) -> Vec<f32> {
        let rest = annotation.split(key).nth(1).unwrap_or_default();
        let list = rest.trim_start().trim_start_matches('[').split(']').next().unwrap_or_default();
        list.split_whitespace().filter_map(|n| n.parse().ok()).collect()
    }

    fn assert_close(got: &[f32], want: &[f32]) {
        assert_eq!(got.len(), want.len(), "{got:?} != {want:?}");
        assert!(got.iter().zip(want).all(|(g, w)| (g - w).abs() < 0.01), "{got:?} != {want:?}");
    }

    /// An unfilled rect over (10, 20, 200, 100) linked to `link`.
    fn linked_rect(link: Link, transform: Transform2) -> SlideObject {
        let mut style = build::style(10.0, 20.0, 200.0, 100.0);
        style.transform = transform;
        let shape = ShapeModel {
            link: Some(link),
            ..build::shape("rect", 200.0, 100.0, ShapeGeometry::Rect { radius: 0.0 })
        };
        build::shape_object(style, shape)
    }

    #[test]
    fn links_objects_to_urls_and_slides_over_their_transformed_box() {
        let mut r = Renderer::new();
        let upright = build::style(0.0, 0.0, 0.0, 0.0).transform;
        let turned = Transform2 {
            rotation: 90.0,
            flip_h: true,
            ..build::style(0.0, 0.0, 0.0, 0.0).transform
        };
        let url = Link {
            href: "https://example.com/a".into(),
            tooltip: Some("Open A".into()),
            slide: None,
        };
        let slide = Link {
            href: "#slide-1".into(),
            tooltip: None,
            slide: Some(1),
        };
        let objects = vec![
            linked_rect(url, upright),
            linked_rect(slide, turned),
            picture(ImageModel {
                link: build::link("mailto:a@example.com"),
                ..build::image(PNG_DATA)
            }),
        ];
        let pdf = render(&mut r, &build::deck(objects)).unwrap();
        assert_eq!(r.warnings(), Vec::<String>::new());
        let links = annotations(&pdf);
        let [url, slide, mail] = links.as_slice() else {
            panic!("expected 3 annotations: {links:?}")
        };
        assert!(url.contains("/Subtype/Link") && url.contains("/URI(https://example.com/a)"), "{url}");
        assert!(url.contains("/Contents(Open A)"), "the tooltip: {url}");
        assert!(slide.contains("/Dest ") && !slide.contains("/Contents"), "{slide}");
        assert!(mail.contains("/URI(mailto:a@example.com)"), "{mail}");
        // px -> pt (x 0.75), y up from the bottom of the 405pt-high page.
        assert_close(&numbers_after(url, "/QuadPoints"), &[7.5, 315.0, 157.5, 315.0, 157.5, 390.0, 7.5, 390.0]);
        // A quarter turn about the centre (82.5, 352.5) makes the 150 x 75pt box 75 x 150pt; /Rect is its bounding box.
        assert_close(&numbers_after(slide, "/QuadPoints"), &[45.0, 277.5, 45.0, 427.5, 120.0, 427.5, 120.0, 277.5]);
        // The destination is the top-left corner of page 1.
        assert!(String::from_utf8_lossy(&pdf).contains("/XYZ 0 405 0]"));
    }

    #[test]
    fn slide_links_jump_to_the_page_showing_that_slide_number() {
        let mut r = Renderer::new();
        let upright = || build::style(0.0, 0.0, 0.0, 0.0).transform;
        let to = |slide: u32| Link {
            href: format!("#slide-{slide}"),
            tooltip: None,
            slide: Some(slide),
        };
        // Slide 2 is hidden: the document holds slides 1 and 3, printed as pages 1 and 2.
        let mut deck = build::deck(vec![linked_rect(to(3), upright()), linked_rect(to(2), upright())]);
        let first = deck.slides.remove(0);
        deck.slides = vec![
            Slide { number: Some(1), ..first },
            Slide {
                number: Some(3),
                background: css("#FFFFFF"),
                objects: Vec::new(),
            },
        ];
        let pdf = render(&mut r, &deck).unwrap();
        assert_eq!(
            r.warnings(),
            vec!["link to slide 2 not emitted: no page shows it (hidden, or past the last slide)"]
        );
        let links = annotations(&pdf);
        let [link] = links.as_slice() else {
            panic!("expected 1 annotation: {links:?}")
        };
        // `/Dest <n> 0 R` is the array `[<page> 0 R/XYZ ...]`; its page is the second one /Kids lists.
        let text = String::from_utf8_lossy(&pdf);
        let dest = link.split("/Dest ").nth(1).and_then(|d| d.split(" 0 R").next()).unwrap_or_default();
        let array = text.split(&format!("\n{dest} 0 obj")).nth(1).unwrap_or_default();
        let page = array.trim_start().trim_start_matches('[').split(" 0 R").next().unwrap_or_default();
        let kids = text.split("/Kids[").nth(1).and_then(|k| k.split(']').next()).unwrap_or_default();
        assert_eq!(kids.split(" 0 R").map(str::trim).nth(1), Some(page), "{kids} / {link}");
    }

    /// A filled rect at (10, 20) 200 x 100 px linked to https://example.com, with `shadow`.
    fn linked_rect_with_shadow(shadow: Option<Shadow>) -> Presentation {
        let mut style = build::style(10.0, 20.0, 200.0, 100.0);
        style.fill = build::fill("#4472C4");
        style.shadow = shadow;
        let shape = ShapeModel {
            link: build::link("https://example.com"),
            ..build::shape("rect", 200.0, 100.0, ShapeGeometry::Rect { radius: 0.0 })
        };
        build::deck(vec![build::shape_object(style, shape)])
    }

    #[test]
    fn draws_shadows_as_soft_masked_images_under_the_object() {
        let mut r = Renderer::new();
        let plain = render(&mut r, &linked_rect_with_shadow(None)).unwrap();
        assert!(!String::from_utf8_lossy(&plain).contains("/SMask"));
        let shadow = build::shadow("rgba(0, 0, 0, 0.75)", 10.67, 4.0, ShadowKind::Outer);
        let pdf = render(&mut r, &linked_rect_with_shadow(Some(shadow))).unwrap();
        assert_eq!(r.warnings(), Vec::<String>::new());
        assert!(String::from_utf8_lossy(&pdf).contains("/SMask"), "the shadow is an image with a soft mask");
        // The object moves into a sub-stream; its link must stay on the page where it was.
        let links = annotations(&pdf);
        let [link] = links.as_slice() else { panic!("{links:?}") };
        assert_close(&numbers_after(link, "/QuadPoints"), &[7.5, 315.0, 157.5, 315.0, 157.5, 390.0, 7.5, 390.0]);
    }

    #[test]
    fn stops_drawing_shadows_past_the_renders_sample_budget() {
        // A blur this wide makes a mask of the largest size: the budget holds four of them.
        let huge = || Some(build::shadow("rgba(0, 0, 0, 0.75)", 1e6, 4.0, ShadowKind::Outer));
        let objects = (0..5).flat_map(|_| linked_rect_with_shadow(huge()).slides.remove(0).objects).collect();
        let mut r = Renderer::new();
        render(&mut r, &build::deck(objects)).unwrap();
        assert_eq!(
            r.warnings(),
            vec![format!(
                "shadows and glows past {} mask samples per render not rendered",
                effect::MAX_RENDER_SAMPLES
            )]
        );
        // The budget is per render.
        render(&mut r, &linked_rect_with_shadow(huge())).unwrap();
        assert_eq!(r.warnings(), Vec::<String>::new());
    }

    #[test]
    fn draws_a_pictures_inner_shadow_over_it() {
        let mut r = Renderer::new();
        let mut shadowed = picture(build::image(PNG_DATA));
        if let SlideObject::Image(object) = &mut shadowed {
            object.style.shadow = Some(build::shadow("rgba(0, 0, 0, 0.75)", 10.67, 4.0, ShadowKind::Inner));
        }
        let pdf = render(&mut r, &build::deck(vec![shadowed])).unwrap();
        assert_eq!(r.warnings(), Vec::<String>::new());
        assert!(String::from_utf8_lossy(&pdf).contains("/SMask"), "the shadow is an image with a soft mask");
    }

    /// The profile draws an inner shadow only on a picture: a shape's is reported.
    #[test]
    fn reports_inner_shadows_and_draws_the_object() {
        let mut r = Renderer::new();
        let inset = build::shadow("#000000", 4.0, 2.0, ShadowKind::Inner);
        let pdf = render(&mut r, &linked_rect_with_shadow(Some(inset))).unwrap();
        assert_eq!(r.warnings(), vec!["inner shadow not rendered".to_string()]);
        assert!(!String::from_utf8_lossy(&pdf).contains("/SMask"));
        assert_eq!(annotations(&pdf).len(), 1);
    }

    #[test]
    fn draws_text_glow_as_a_soft_masked_image() {
        let mut r = Renderer::new();
        let Some(font) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: text glow not checked");
        };
        r.add_font(font);
        let text = |glow: Option<Shadow>| {
            let run = model::Run {
                color: css("#17365D"),
                glow,
                ..build::run("Glow", "Liberation Sans", 30.0)
            };
            let text = build::text_box(vec![build::paragraph(vec![run], 36.0, 30.0)]);
            build::deck(vec![build::text_object(build::style(10.0, 20.0, 300.0, 60.0), text)])
        };
        let plain = render(&mut r, &text(None)).unwrap();
        assert!(!String::from_utf8_lossy(&plain).contains("/SMask"));
        let glow = build::shadow("rgba(255, 192, 0, 0.6)", 10.67, 0.0, ShadowKind::Outer);
        let pdf = render(&mut r, &text(Some(glow))).unwrap();
        assert_eq!(r.warnings(), Vec::<String>::new());
        assert!(String::from_utf8_lossy(&pdf).contains("/SMask"), "the glow is an image with a soft mask");
    }

    #[test]
    fn draws_a_bounded_number_of_glows_per_text_box() {
        let mut r = Renderer::new();
        let Some(font) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: glow limit not checked");
        };
        r.add_font(font);
        // One glow per run, each a different radius: thousands of them overflowed the wasm stack.
        let runs = (0..2000)
            .map(|i| model::Run {
                glow: Some(build::shadow("rgba(255, 192, 0, 0.6)", 1.0 + i as f32 / 100.0, 0.0, ShadowKind::Outer)),
                ..build::run("g", "Liberation Sans", 10.0)
            })
            .collect();
        let text = build::text_box(vec![build::paragraph(runs, 12.0, 10.0)]);
        let pdf = render(&mut r, &build::deck(vec![build::text_object(build::style(10.0, 20.0, 600.0, 400.0), text)])).unwrap();
        assert_eq!(r.warnings(), vec!["text glows past the first 16 distinct ones in a text box not rendered"]);
        assert_eq!(String::from_utf8_lossy(&pdf).matches("/SMask").count(), 16);
    }

    #[test]
    fn shadows_a_shape_with_huge_coordinates() {
        let mut r = Renderer::new();
        let (mut style, shape) = dashed_shape(path("M 0 0 C 1e17 0 1e17 1e17 0 1e17 Z", None));
        style.shadow = Some(build::shadow("rgba(0, 0, 0, 0.75)", 10.67, 4.0, ShadowKind::Outer));
        render(&mut r, &build::deck(vec![build::shape_object(style, shape)])).unwrap();
        assert_eq!(r.warnings(), Vec::<String>::new());
    }

    #[test]
    fn links_each_line_of_a_wrapped_run() {
        let mut r = Renderer::new();
        let Some(font) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: text links not checked");
        };
        r.add_font(font);
        let mut run = model::Run {
            color: css("#0563C1"),
            link: build::link("https://example.com"),
            ..build::run("linked words that wrap", "Liberation Sans", 20.0)
        };
        run.decoration.underline = Some(model::DecorationShape::solid());
        let text = build::text_box(vec![build::paragraph(vec![run], 24.0, 20.0)]);
        let pdf = render(&mut r, &build::deck(vec![build::text_object(build::style(10.0, 20.0, 120.0, 200.0), text)])).unwrap();
        assert_eq!(r.warnings(), Vec::<String>::new());
        let links = annotations(&pdf);
        assert!(links.len() > 1, "one annotation per line: {links:?}");
        assert!(links.iter().all(|l| l.contains("/URI(https://example.com)")));
    }

    #[test]
    fn links_a_flat_line_over_its_stroke() {
        let mut r = Renderer::new();
        let mut style = build::style(96.0, 192.0, 288.0, 0.0);
        style.line = Some(build::line("#4472C4", 3.0));
        let shape = ShapeModel {
            link: build::link("https://example.com"),
            ..build::shape("line", 288.0, 0.0, ShapeGeometry::Line { inverse: false })
        };
        let pdf = render(&mut r, &build::deck(vec![build::shape_object(style, shape)])).unwrap();
        assert_eq!(r.warnings(), Vec::<String>::new());
        let links = annotations(&pdf);
        let [link] = links.as_slice() else { panic!("{links:?}") };
        // 3px (2.25pt) thick about y 192px (261pt from the bottom).
        assert_close(
            &numbers_after(link, "/QuadPoints"),
            &[72.0, 259.875, 288.0, 259.875, 288.0, 262.125, 72.0, 262.125],
        );
    }

    #[test]
    fn rejects_unsafe_link_schemes_and_reports_missing_slides() {
        let mut r = Renderer::new();
        let linked = |link| {
            build::deck(vec![picture(ImageModel {
                link: Some(link),
                ..build::image(PNG_DATA)
            })])
        };
        let script = Link {
            href: "javascript:alert(1)".into(),
            tooltip: None,
            slide: None,
        };
        let error = render(&mut r, &linked(script)).unwrap_err();
        assert_eq!(error, "slide 1: 'Picture 1': link 'javascript:alert(1)' is not an http, https or mailto URL");
        let missing = Link {
            href: "#slide-3".into(),
            tooltip: None,
            slide: Some(3),
        };
        let pdf = render(&mut r, &linked(missing)).unwrap();
        assert_eq!(
            r.warnings(),
            vec!["link to slide 3 not emitted: no page shows it (hidden, or past the last slide)"]
        );
        assert!(annotations(&pdf).is_empty());
    }

    #[test]
    fn rejects_undecodable_image_data_by_object_name() {
        let mut r = Renderer::new();
        let error = render(&mut r, &build::deck(vec![picture(build::image("data:image/png;base64,iVBORw0KGgoAAAA="))])).unwrap_err();
        assert!(error.starts_with("slide 1: image 'Picture 1': cannot decode image/png data"), "{error}");
    }

    /// An SVG image of `body` in a 100 x 50 viewBox.
    fn svg_image(body: &str) -> String {
        use base64::Engine;
        let svg = format!(r#"<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50">{body}</svg>"#);
        format!("data:image/svg+xml;base64,{}", base64::engine::general_purpose::STANDARD.encode(svg))
    }

    #[test]
    fn draws_svg_images_as_vectors_and_names_what_it_cannot_read() {
        let mut r = Renderer::new();
        let blank = render(&mut r, &build::deck(vec![picture(build::image(&svg_image("")))])).unwrap();
        let shapes =
            svg_image(r##"<rect width="100" height="50" rx="8" fill="navy"/><circle cx="50" cy="25" r="20" style="fill: #fff; stroke: red" opacity=".5"/>"##);
        let mut shadowed = picture(build::image(&shapes));
        if let SlideObject::Image(object) = &mut shadowed {
            object.style.shadow = Some(build::shadow("rgba(0, 0, 0, 0.3)", 4.0, 3.0, ShadowKind::Outer));
        }
        let pdf = render(&mut r, &build::deck(vec![picture(build::image(&shapes)), shadowed])).unwrap();
        assert_eq!(r.warnings(), Vec::<String>::new());
        assert_eq!(r.images.len(), 1, "one distinct source, read once");
        // Vectors, not an image: the only image XObjects are the shadow's colour and soft mask.
        assert_eq!(pdf.windows(14).filter(|w| w == b"/Subtype/Image").count(), 2);
        assert!(pdf.len() > blank.len() + 500, "{} vs {}", pdf.len(), blank.len());

        let error = render(&mut r, &build::deck(vec![picture(build::image(&svg_image(r##"<use href="#a"/>"##)))])).unwrap_err();
        assert!(
            error.starts_with("slide 1: image 'Picture 1': SVG image: <use> is not in the SVG subset"),
            "{error}"
        );
    }

    #[test]
    fn reports_and_skips_svg_images_nested_past_the_element_depth() {
        // The root <svg> is level 1, so 255 nested <g> reach the limit. Each group transforms,
        // fades and clips, so the drawing nests as deep as the reading (#669).
        let group = r#"<g transform="translate(0.1 0)" opacity="0.99" clip-path="url(#c)">"#;
        let groups = |depth: usize| format!("{}{}", group.repeat(depth), "</g>".repeat(depth));
        let clip = r#"<defs><clipPath id="c"><rect width="100" height="50"/></clipPath></defs>"#;
        let mut r = Renderer::new();
        for depth in [33, 255] {
            render(
                &mut r,
                &build::deck(vec![picture(build::image(&svg_image(&format!("{clip}{}", groups(depth)))))]),
            )
            .unwrap();
            assert_eq!(r.warnings(), Vec::<String>::new());
        }
        render(&mut r, &build::deck(vec![picture(build::image(&svg_image(&groups(256))))])).unwrap();
        assert_eq!(
            r.warnings(),
            vec!["image 'Picture 1': an SVG image's elements nest deeper than 256 levels; the picture is not drawn"]
        );
    }

    /// A text-in-shape object whose fill, line, run, outline, highlight and
    /// underline all use `color`, on a slide of that colour.
    fn model_with_color(color: &str) -> Presentation {
        let mut run = model::Run {
            color: css(color),
            highlight: Some(css(color)),
            outline: Some(Outline { color: css(color), width: 1.0 }),
            ..build::run("Ag", "Liberation Sans", 24.0)
        };
        run.decoration.underline = Some(model::DecorationShape::solid());
        run.decoration.underline_color = Some(css(color));
        let mut style = build::style(10.0, 10.0, 300.0, 100.0);
        style.transform.opacity = 0.5;
        style.fill = build::fill(color);
        style.line = Some(build::line(color, 2.0));
        let object = SlideObject::Text(TextObject {
            style,
            shape: Some(build::shape("rect", 300.0, 100.0, ShapeGeometry::Rect { radius: 0.0 })),
            text: Some(build::text_box(vec![build::paragraph(vec![run], 38.4, 32.0)])),
        });
        let mut deck = build::deck(vec![object]);
        if let Some(slide) = deck.slides.first_mut() {
            slide.background = css(color);
        }
        deck
    }

    /// Glyph paths (outlines, decorations, glyph buffers) only run for shaped glyphs, which need a font.
    pub(crate) fn liberation_sans() -> Option<Vec<u8>> {
        [
            "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
            "/usr/share/fonts/liberation/LiberationSans-Regular.ttf",
        ]
        .iter()
        .find_map(|p| std::fs::read(p).ok())
    }

    /// The Noto Sans CJK collection (JP, KR, SC, TC and HK faces), at the Debian/Ubuntu or the Arch path.
    pub(crate) fn noto_sans_cjk() -> Option<Vec<u8>> {
        [
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
        ]
        .iter()
        .find_map(|p| std::fs::read(p).ok())
    }

    /// A text box of 30px Liberation Sans paragraphs, each a list of runs (every run after the first
    /// starts a new line) and its `lineBox` height and baseline.
    fn text_box(paragraphs: &[(&[&str], f32, f32)]) -> model::TextBox {
        let paragraph = |&(runs, height, baseline): &(&[&str], f32, f32)| {
            let runs = runs
                .iter()
                .enumerate()
                .map(|(i, text)| model::Run {
                    soft_break_before: i > 0,
                    ..build::run(text, "Liberation Sans", 30.0)
                })
                .collect();
            build::paragraph(runs, height, baseline)
        };
        build::text_box(paragraphs.iter().map(paragraph).collect())
    }

    /// `text` laid out in an 800x400 box with Liberation Sans, or None when it is not installed.
    fn laid_out(text: &model::TextBox) -> Option<BoxLayout> {
        let mut r = Renderer::new();
        r.add_font(liberation_sans()?);
        let mut layout = BoxLayout::default();
        r.fit_text(text, 800.0, 400.0, &mut layout);
        Some(layout)
    }

    /// The decoration segments of the first line of `layout`'s first paragraph, and its line band.
    fn first_line_segments(layout: &crate::text::layout::BoxLayout) -> (Vec<crate::text::draw::Segment>, Option<crate::text::draw::Band>) {
        let para = &layout.paras[0];
        let line = para.layout.lines().next().expect("one line");
        let mut segments = Vec::new();
        crate::text::draw::line_segments(&line, &layout.paints, (0.0, 0.0), true, &mut segments);
        let band = crate::text::draw::line_band(&segments, &layout.paints);
        (segments, band)
    }

    #[test]
    fn maps_each_glyph_run_of_a_returning_style_to_its_own_text() {
        let Some(font) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: the text layer not checked");
        };
        let mut r = Renderer::new();
        r.add_font(font);
        // Two paints, plain and red, from a box of two runs.
        let red = model::Run {
            color: css("#C00000"),
            ..build::run("dolor", "Liberation Sans", 24.0)
        };
        let runs = vec![build::run("Lorem", "Liberation Sans", 24.0), red];
        let mut boxed = BoxLayout::default();
        r.fit_text(&build::text_box(vec![build::paragraph(runs, 28.8, 24.0)]), 800.0, 400.0, &mut boxed);
        // parley's ranged builder gives every style its own index but the root style, 0: plain, red, plain in one face
        // and size is one shaped run whose style 0 comes back after the red word (#883).
        let text = "Lorem ipsum dolor sit amet";
        let mut builder = r.layout_cx.ranged_builder(&mut r.fonts, text, 1.0, false);
        builder.push_default(parley::StyleProperty::FontFamily("Liberation Sans".into()));
        builder.push_default(parley::StyleProperty::FontSize(24.0));
        builder.push(parley::StyleProperty::Brush(Brush(1)), 12..17);
        let mut layout = builder.build(text);
        layout.break_all_lines(None);
        let mut document = Document::new();
        let mut page = document.start_page_with(PageSettings::new(Size::from_wh(400.0, 100.0).unwrap()));
        let mut surface = page.surface();
        r.draw_layout(&mut surface, &layout, text, &boxed.paints, (10.0, 10.0), (&[30.0], &[], None));
        surface.finish();
        page.finish();
        let pdf = document.finish().unwrap();
        // Every stream inflated: a glyph mapped to more text than its own character is written in an ActualText span.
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
        assert!(streams.contains("beginbfchar"), "a ToUnicode map");
        assert!(!streams.contains("ActualText"), "a glyph mapped to its shaped run's whole text");
    }

    #[test]
    fn a_line_band_underline_takes_its_runs_post_bands_averaged_by_width() {
        let run = |text, size| {
            let mut run = build::run(text, "Liberation Sans", size);
            run.decoration.underline = Some(model::DecorationShape::solid());
            run.decoration.underline_line_band = true;
            run
        };
        let text = build::text_box(vec![build::paragraph(vec![run("Small run ", 16.0), run("Large run", 32.0)], 40.0, 32.0)]);
        let Some(layout) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: the line's underline band not checked");
        };
        let line = layout.paras[0].layout.lines().next().expect("one line");
        let runs: Vec<_> = line
            .items()
            .filter_map(|item| match item {
                parley::PositionedLayoutItem::GlyphRun(run) => Some((run.advance(), *run.run().font_metrics())),
                parley::PositionedLayoutItem::InlineBox(_) => None,
            })
            .collect();
        let [(small, s), (large, l)] = runs[..] else { panic!("two glyph runs") };
        let band = first_line_segments(&layout).1.expect("an underlined line");
        let mean = |a: f32, b: f32| (small * a + large * b) / (small + large);
        assert!((band.size - mean(s.underline_size, l.underline_size)).abs() < 1e-4);
        assert!((band.offset - mean(s.underline_offset, l.underline_offset)).abs() < 1e-4);
        // Between the two runs' own bands, nearer the wider run's.
        assert!(s.underline_size < band.size && band.size < l.underline_size && large > small);
    }

    #[test]
    fn a_line_band_underline_rounds_the_averaged_thickness_to_its_grid() {
        // 1/600 in in CSS px, PowerPoint's grid (#794).
        const GRID: f32 = 0.16;
        let run = |text, size, grid| {
            let mut run = build::run(text, "Liberation Sans", size);
            run.decoration.underline = Some(model::DecorationShape::solid());
            run.decoration.underline_line_band = true;
            run.decoration.underline_line_grid = grid;
            run
        };
        let band = |grid| {
            let text = build::text_box(vec![build::paragraph(
                vec![run("Small run ", 16.0, grid), run("Large run", 32.0, grid)],
                40.0,
                32.0,
            )]);
            laid_out(&text).map(|layout| first_line_segments(&layout).1.expect("an underlined line"))
        };
        let (Some(averaged), Some(gridded)) = (band(None), band(Some(GRID))) else {
            return eprintln!("Liberation Sans not installed: the line's rounded band not checked");
        };
        assert!((gridded.size - (averaged.size / GRID).round() * GRID).abs() < 1e-4);
        assert!(((gridded.size / GRID) - (gridded.size / GRID).round()).abs() < 1e-3);
        assert_eq!(gridded.offset, averaged.offset);
    }

    #[test]
    fn an_underline_with_an_em_band_takes_it_in_place_of_the_post_band() {
        let band_of = |band: Option<model::EmBand>| {
            let mut run = build::run("Band", "Liberation Sans", 20.0);
            run.decoration.underline = Some(model::DecorationShape {
                band,
                ..model::DecorationShape::solid()
            });
            run.decoration.underline_line_band = true;
            let layout = laid_out(&build::text_box(vec![build::paragraph(vec![run], 40.0, 32.0)]))?;
            let line = layout.paras[0].layout.lines().next().expect("one line");
            let metrics = line
                .items()
                .find_map(|item| match item {
                    parley::PositionedLayoutItem::GlyphRun(run) => Some(*run.run().font_metrics()),
                    parley::PositionedLayoutItem::InlineBox(_) => None,
                })
                .expect("a glyph run");
            let band = first_line_segments(&layout).1.expect("an underlined line");
            Some((band.offset, band.size, metrics))
        };
        let Some((offset, size, metrics)) = band_of(Some(model::EmBand { offset: -0.045, size: 0.072 })) else {
            return eprintln!("Liberation Sans not installed: the em underline band not checked");
        };
        assert!((offset - -0.9).abs() < 1e-4 && (size - 1.44).abs() < 1e-4);
        // The post band given as em draws as the post band.
        let post = model::EmBand {
            offset: metrics.underline_offset / 20.0,
            size: metrics.underline_size / 20.0,
        };
        let (offset, size, _) = band_of(Some(post)).expect("installed");
        let (post_offset, post_size, _) = band_of(None).expect("installed");
        assert!((offset - post_offset).abs() < 1e-4 && (size - post_size).abs() < 1e-4);
        assert!((post_offset - metrics.underline_offset).abs() < 1e-4);
    }

    #[test]
    fn a_run_is_one_decoration_segment_per_line() {
        let mut plain = build::run("ab ", "Liberation Sans", 20.0);
        plain.decoration.underline = Some(model::DecorationShape::solid());
        // Word spacing splits the run into several glyph runs.
        plain.word_spacing = vec![(0..2, 1.0)];
        let mut struck = build::run("cd  ef", "Liberation Sans", 20.0);
        struck.decoration.strike = Some(model::DecorationShape::solid());
        struck.decoration.underline = Some(model::DecorationShape::solid());
        let Some(layout) = laid_out(&build::text_box(vec![build::paragraph(vec![plain, struck], 40.0, 32.0)])) else {
            return eprintln!("Liberation Sans not installed: decoration segments not checked");
        };
        let spans: Vec<_> = first_line_segments(&layout).0.iter().map(|s| (s.paint, s.strike)).collect();
        assert_eq!(spans, [(0, false), (1, true), (1, false)]);
    }

    #[test]
    fn a_trimmed_strike_leaves_out_the_spaces_hanging_at_a_wrap() {
        let Some(font) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: trimmed strikes not checked");
        };
        let mut r = Renderer::new();
        r.add_font(font);
        // The strike's end on each line of "Lorem  ipsum dolor", wrapped after "Lorem  " and "ipsum ", and the advance of
        // each line's text without its trailing spaces.
        let mut ends = |trim: bool| {
            let mut run = build::run("Lorem  ipsum dolor", "Liberation Sans", 20.0);
            run.decoration.strike = Some(model::DecorationShape::solid());
            run.decoration.strike_trim = trim;
            let mut layout = BoxLayout::default();
            r.fit_text(&build::text_box(vec![build::paragraph(vec![run], 24.0, 18.0)]), 70.0, 400.0, &mut layout);
            let mut ends = Vec::new();
            let mut segments = Vec::new();
            for line in layout.paras[0].layout.lines() {
                crate::text::draw::line_segments(&line, &layout.paints, (0.0, 0.0), true, &mut segments);
                let ink = line.metrics().advance - line.metrics().hanging_advance;
                ends.push((segments.iter().map(|s| s.end).fold(0.0_f32, f32::max), ink));
            }
            ends
        };
        let trimmed = ends(true);
        assert_eq!(trimmed.len(), 3, "three lines");
        // Each wrapped line's strike ends at its last glyph; the last line, which does not wrap, keeps its own end.
        for (end, ink) in &trimmed {
            assert!((end - ink).abs() < 1e-3, "{trimmed:?}");
        }
        // Untrimmed, the strike goes on across the spaces: two at 20px Liberation Sans are 11.1px.
        let full = ends(false);
        assert!((full[0].0 - trimmed[0].0 - 11.12).abs() < 0.01, "{full:?}");
        assert!((full[1].0 - trimmed[1].0 - 5.56).abs() < 0.01, "{full:?}");
        assert_eq!(full[2], trimmed[2]);
    }

    #[test]
    fn stacked_text_puts_every_character_on_its_own_line() {
        let mut text = text_box(&[(&["Ab c", "d"], 36.0, 30.0)]);
        text.direction = TextDirection::Stacked;
        let Some(layout) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: stacked text not checked");
        };
        // A, b, the space (an empty line, as in LibreOffice), c, then the soft-broken d.
        assert_eq!(layout.baselines, [30.0, 66.0, 102.0, 138.0, 174.0]);
        assert_eq!(layout.paras[0].text, "A\nb\n \nc\nd");
    }

    #[test]
    fn mongolian_vertical_text_stacks_its_lines_from_the_far_side() {
        // Two paragraphs, three lines of 36px slots, baselines 30px past each slot's over side.
        let mut text = text_box(&[(&["ab", "c"], 36.0, 30.0), (&["d"], 36.0, 30.0)]);
        text.direction = TextDirection::Vertical;
        let Some(vertical) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: mongolian text not checked");
        };
        text.direction = TextDirection::MongolianVertical;
        let Some(mongolian) = laid_out(&text) else { return };
        let placed = |layout: &BoxLayout| -> Vec<f32> {
            let mut out = Vec::new();
            for para in &layout.paras {
                out.extend(layout.baselines[para.baselines.clone()].iter().map(|b| para.y + b));
            }
            out
        };
        assert_eq!(placed(&vertical), [30.0, 66.0, 102.0]);
        // The first line takes the far slot (72 to 108), each baseline still 30px past its slot's over side.
        assert_eq!(placed(&mongolian), [102.0, 66.0, 30.0]);
    }

    // LibreOffice's autofit levels (build::shrink): the first that fits, its font in whole pt, its spacing scale on the
    // line and the paragraph spacing, the baseline kept unless it falls below the shortened line (#970).
    #[test]
    fn a_shrink_box_takes_the_first_level_that_fits() {
        let mut text = model::TextBox {
            fit: build::shrink(),
            ..text_box(&[(&["Lorem"] as &[&str], 28.8, 24.0); 6])
        };
        for paragraph in &mut text.paragraphs {
            paragraph.runs[0].font_size = 24.0;
            paragraph.space_after = 6.0;
        }
        let mut r = Renderer::new();
        let Some(font) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: shrink levels not checked");
        };
        r.add_font(font);
        let mut layout = BoxLayout::default();
        let close = |got: f32, want: f32| (got - want).abs() < 0.01;
        // Baselines are from their paragraph's top.
        let first_two = |layout: &BoxLayout| [0, 1].map(|i| layout.paras[i].y + layout.baselines[i]);
        // At full size 6 lines of 28.8px and 6px spacing; the first level keeps 18pt and takes 0.9 of the spacing.
        r.fit_text(&text, 800.0, 190.0, &mut layout);
        let [first, second] = first_two(&layout);
        assert!(close(first, 24.0) && close(second - first, 0.9 * 34.8), "{first} {second}");
        // The fourth: 18pt x 0.85 is 15pt (20px), its 0.8 of the line under the 20px baseline.
        r.fit_text(&text, 800.0, 150.0, &mut layout);
        let [first, second] = first_two(&layout);
        assert!(close(first, 19.2) && close(second - first, 19.2 + 4.8), "{first} {second}");
    }

    // A spaced line shrinks as its data-text-fit-line says (ImpEditEngine::CreateLines): at the first level (24px kept,
    // 0.9 of the spacing) an exact 20px line keeps its height times 0.9 and its 4.8px under the baseline, a 1.5x line
    // shortens by 0.9 and keeps them too, and a 0.8x line keeps its baseline at most 0.8 of the new line down.
    #[test]
    fn a_shrunk_spaced_line_moves_its_baseline_by_its_rule() {
        let Some(font) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: shrunk spaced lines not checked");
        };
        let mut r = Renderer::new();
        r.add_font(font);
        let mut layout = BoxLayout::default();
        for (shrink, height, lines, room, first, pitch) in [
            (model::ShrinkLine::Fixed, 20.0, 6, 110.0, 18.0 - 4.8, 18.0),
            (model::ShrinkLine::Bottom, 43.2, 3, 120.0, 38.88 - 4.8, 38.88),
            (model::ShrinkLine::Top(0.8), 23.04, 6, 130.0, 0.8 * 20.736, 20.736),
        ] {
            let mut text = model::TextBox {
                fit: build::shrink(),
                ..text_box(&vec![(&["Lorem"] as &[&str], height, height - 4.8); lines])
            };
            for paragraph in &mut text.paragraphs {
                paragraph.runs[0].font_size = 24.0;
                paragraph.line_box.shrink = shrink;
            }
            r.fit_text(&text, 800.0, room, &mut layout);
            let [got, next] = [0, 1].map(|i| layout.paras[i].y + layout.baselines[i]);
            assert!((got - first).abs() < 0.01 && (next - got - pitch).abs() < 0.01, "{shrink:?}: {got} {next}");
        }
    }

    #[test]
    fn stacked_columns_wrap_words_and_start_a_column_at_a_soft_break() {
        let mut text = text_box(&[(&["ab cd", "e"], 36.0, 18.0)]);
        text.direction = TextDirection::StackedColumns;
        let Some(probe) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: stacked columns not checked");
        };
        // Each character steps the face's ascent plus descent; the first baseline is its ascent.
        let (ascent, pitch) = (probe.baselines[0], probe.baselines[1] - probe.baselines[0]);
        assert!((pitch - 30.0 * (0.905 + 0.212)).abs() < 0.1, "pitch {pitch}");
        // Room for three characters: "ab " (the space hangs), then "cd" in the next column, then "e" after its break.
        let mut r = Renderer::new();
        r.add_font(liberation_sans().expect("installed"));
        let mut layout = BoxLayout::default();
        r.fit_text(&text, 800.0, 3.5 * pitch, &mut layout);
        let at = |k: f32| ascent + k * pitch;
        let expected = [at(0.0), at(1.0), at(2.0), at(0.0), at(1.0), at(0.0)];
        for (got, want) in layout.baselines.iter().zip(expected) {
            assert!((got - want).abs() < 0.01, "{:?} vs {expected:?}", layout.baselines);
        }
        assert_eq!(layout.line_x, [0.0, 0.0, 0.0, 36.0, 36.0, 72.0]);
        assert_eq!(layout.height, 108.0);
        // Right to left, the first column is at the right.
        text.direction = TextDirection::StackedColumnsRightToLeft;
        r.fit_text(&text, 800.0, 3.5 * pitch, &mut layout);
        assert_eq!(layout.line_x, [72.0, 72.0, 72.0, 36.0, 36.0, 0.0]);
    }

    #[test]
    fn a_paragraphs_last_stacked_column_is_as_wide_as_its_mark_says() {
        // "ab cd" in two columns of 36px, the last 40px wide (data-mark-line-height), then "e" in its own paragraph.
        let mut text = text_box(&[(&["ab cd"], 36.0, 18.0), (&["e"], 36.0, 18.0)]);
        text.paragraphs[0].line_box.mark_height = 40.0;
        text.direction = TextDirection::StackedColumns;
        let Some(probe) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: stacked columns not checked");
        };
        let pitch = probe.baselines[1] - probe.baselines[0];
        let mut r = Renderer::new();
        r.add_font(liberation_sans().expect("installed"));
        let mut layout = BoxLayout::default();
        r.fit_text(&text, 800.0, 3.5 * pitch, &mut layout);
        // Each character's 40px frame (the widest cell) centred on its column: the first column's 36px, 2px before its
        // left side, the last column's 40px at its own; the next paragraph after its 76px.
        assert_eq!(layout.line_x, [-2.0, -2.0, -2.0, 36.0, 36.0, 76.0]);
        assert_eq!(layout.height, 112.0);
        text.direction = TextDirection::StackedColumnsRightToLeft;
        r.fit_text(&text, 800.0, 3.5 * pitch, &mut layout);
        assert_eq!(layout.line_x, [74.0, 74.0, 74.0, 36.0, 36.0, 0.0]);
        // The wrap shift (data-wrap-shift) moves the characters of every column but the paragraph's last (#779).
        text.paragraphs[0].line_box.wrap_shift = 3.0;
        r.fit_text(&text, 800.0, 3.5 * pitch, &mut layout);
        assert_eq!(layout.line_x, [77.0, 77.0, 77.0, 36.0, 36.0, 0.0]);
        text.direction = TextDirection::StackedColumns;
        r.fit_text(&text, 800.0, 3.5 * pitch, &mut layout);
        assert_eq!(layout.line_x, [1.0, 1.0, 1.0, 36.0, 36.0, 76.0]);
    }

    #[test]
    fn stacked_paragraph_spaces_lie_across_the_columns_and_the_shift_moves_only_the_characters() {
        // "ab" and "c", 36px columns, the first paragraph 10px after, the second's characters 5px left (#762, #770).
        let mut text = text_box(&[(&["ab"], 36.0, 18.0), (&["c"], 36.0, 18.0)]);
        text.paragraphs[0].space_after = 10.0;
        text.paragraphs[1].line_box.column_shift = -5.0;
        text.direction = TextDirection::StackedColumns;
        let mut r = Renderer::new();
        let Some(font) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: stacked spaces not checked");
        };
        r.add_font(font);
        let mut layout = BoxLayout::default();
        r.fit_text(&text, 800.0, 800.0, &mut layout);
        assert_eq!(layout.line_x, [0.0, 0.0, 41.0]);
        assert_eq!(layout.height, 82.0);
        text.direction = TextDirection::StackedColumnsRightToLeft;
        r.fit_text(&text, 800.0, 800.0, &mut layout);
        assert_eq!(layout.line_x, [46.0, 46.0, -5.0]);
    }

    #[test]
    fn a_stacked_column_is_as_wide_as_the_widest_cell_it_holds() {
        // "ab" in 20px cells, a space in a 40px one, then "cd" in 20px cells: the first column holds "ab" and the
        // space, which hangs, so it is 40px wide; the second holds "cd" alone and is 20px wide (#740).
        let mut text = text_box(&[(&["ab", " ", "cd"], 20.0, 15.0)]);
        let cells = [(20.0, 15.0), (40.0, 30.0), (20.0, 15.0)];
        for (run, (height, baseline)) in text.paragraphs[0].runs.iter_mut().zip(cells) {
            run.soft_break_before = false;
            run.column_cell = Some(model::ColumnCellBox { height, baseline });
        }
        text.direction = TextDirection::StackedColumns;
        let Some(probe) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: stacked columns not checked");
        };
        let pitch = probe.baselines[1] - probe.baselines[0];
        let mut r = Renderer::new();
        r.add_font(liberation_sans().expect("installed"));
        let mut layout = BoxLayout::default();
        r.fit_text(&text, 800.0, 2.5 * pitch, &mut layout);
        // Characters laid out in 40px frames (the widest cell), each centred on its column: 0 to 40, then 40 to 60.
        assert_eq!(layout.line_x, [0.0, 0.0, 0.0, 30.0, 30.0]);
        assert_eq!(layout.height, 60.0);
    }

    #[test]
    fn a_stacked_column_adds_its_cells_largest_parts_above_and_below_the_baseline() {
        // "ab" in 20px cells 15px above the baseline, "cd" in 20px cells 5px above it, one column: 15px above and
        // 15px below, 30px wide, as PowerPoint adds them (#746); the widest cell alone would be 20px.
        let mut text = text_box(&[(&["ab", "cd"], 20.0, 15.0)]);
        let cells = [(20.0, 15.0), (20.0, 5.0)];
        for (run, (height, baseline)) in text.paragraphs[0].runs.iter_mut().zip(cells) {
            run.soft_break_before = false;
            run.column_cell = Some(model::ColumnCellBox { height, baseline });
        }
        text.direction = TextDirection::StackedColumns;
        let Some(probe) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: stacked columns not checked");
        };
        let pitch = probe.baselines[1] - probe.baselines[0];
        let mut r = Renderer::new();
        r.add_font(liberation_sans().expect("installed"));
        let mut layout = BoxLayout::default();
        r.fit_text(&text, 800.0, 5.0 * pitch, &mut layout);
        // Characters laid out in 20px frames (the widest cell), each centred on the 30px column.
        assert_eq!(layout.line_x, [5.0, 5.0, 5.0, 5.0]);
        assert_eq!(layout.height, 30.0);
    }

    #[test]
    fn a_stacked_character_steps_its_words_letter_spacing() {
        // "ab cd" with "ab" spaced 4px (its word's span) and the rest 1px (the run's), as Chromium spaces them down the
        // column.
        let mut text = text_box(&[(&["ab cd"], 36.0, 18.0)]);
        text.direction = TextDirection::StackedColumns;
        let Some(probe) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: stacked columns not checked");
        };
        let pitch = probe.baselines[1] - probe.baselines[0];
        if let Some(run) = text.paragraphs[0].runs.first_mut() {
            run.character_spacing = 1.0;
            run.word_spacing = vec![(0..2, 4.0)];
        }
        let Some(layout) = laid_out(&text) else { return };
        let steps: Vec<f32> = layout.baselines.windows(2).map(|w| w[1] - w[0] - pitch).collect();
        for (got, want) in steps.iter().zip([4.0, 4.0, 1.0, 1.0]) {
            assert!((got - want).abs() < 0.01, "{steps:?}");
        }
    }

    #[test]
    fn stacked_columns_cut_a_word_longer_than_a_column_and_align_along_it() {
        let mut text = text_box(&[(&["abcde"], 36.0, 18.0)]);
        text.direction = TextDirection::StackedColumns;
        let Some(probe) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: stacked columns not checked");
        };
        let (ascent, pitch) = (probe.baselines[0], probe.baselines[1] - probe.baselines[0]);
        let mut r = Renderer::new();
        r.add_font(liberation_sans().expect("installed"));
        let mut layout = BoxLayout::default();
        text.paragraphs[0].align = model::ParagraphAlign::Right;
        r.fit_text(&text, 800.0, 3.0 * pitch, &mut layout);
        assert_eq!(layout.line_x, [0.0, 0.0, 0.0, 36.0, 36.0]);
        // Right-aligned: the second column's two characters end at the column's foot.
        let foot = |got: f32, want: f32| assert!((got - want).abs() < 0.01, "{:?}", layout.baselines);
        foot(layout.baselines[3], ascent + pitch);
        foot(layout.baselines[4], ascent + 2.0 * pitch);
    }

    #[test]
    fn a_stacked_bullet_steps_its_marker_down_the_column_before_the_text() {
        // Level 1, marL 60px, hanging 30px: the marker from 30px, the text 50px after it (its inline-size), the next
        // column at marL.
        let mut text = text_box(&[(&["ab cd"], 36.0, 18.0)]);
        text.direction = TextDirection::StackedColumns;
        let Some(probe) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: stacked bullets not checked");
        };
        let (ascent, pitch) = (probe.baselines[0], probe.baselines[1] - probe.baselines[0]);
        text.paragraphs[0].bullet = Some(Bullet {
            marker: "1.".into(),
            indent: 60.0,
            level: 1,
            text_start: Some(50.0),
            letter_spacing: 2.0,
        });
        let mut r = Renderer::new();
        r.add_font(liberation_sans().expect("installed"));
        let mut layout = BoxLayout::default();
        r.fit_text(&text, 800.0, 80.0 + 3.0 * pitch, &mut layout);
        let near = |got: &[f32], want: &[f32]| {
            assert!(
                got.len() == want.len() && got.iter().zip(want).all(|(g, w)| (g - w).abs() < 0.01),
                "{got:?} vs {want:?}"
            )
        };
        let marker = layout.paras[0].marker.as_ref().expect("a marker");
        near(&marker.baselines, &[30.0 + ascent, 30.0 + ascent + pitch + 2.0]);
        assert_eq!(marker.across, [0.0, 0.0]);
        // "ab " from 80px fills the first column's room of three cells; "cd" starts the next at 60px.
        near(
            &layout.baselines,
            &[
                80.0 + ascent,
                80.0 + ascent + pitch,
                80.0 + ascent + 2.0 * pitch,
                60.0 + ascent,
                60.0 + ascent + pitch,
            ],
        );
        assert_eq!(layout.line_x, [0.0, 0.0, 0.0, 36.0, 36.0]);
        // Centred, the marker moves with its column's text, as PowerPoint draws it: "ab" leaves two of the first
        // column's four cells (its space hangs), so both move one cell.
        text.paragraphs[0].align = model::ParagraphAlign::Center;
        r.fit_text(&text, 800.0, 80.0 + 4.0 * pitch, &mut layout);
        let marker = layout.paras[0].marker.as_ref().expect("a marker");
        near(&marker.baselines, &[30.0 + ascent + pitch, 30.0 + ascent + 2.0 * pitch + 2.0]);
        near(&layout.baselines[..1], &[80.0 + ascent + pitch]);
        text.paragraphs[0].align = model::ParagraphAlign::Left;
        // Right to left, the marker stays in the first column, at the right.
        text.direction = TextDirection::StackedColumnsRightToLeft;
        r.fit_text(&text, 800.0, 80.0 + 3.0 * pitch, &mut layout);
        assert_eq!(layout.paras[0].marker.as_ref().expect("a marker").across, [36.0, 36.0]);
    }

    #[test]
    fn latin_text_in_a_missing_office_face_falls_back_to_liberation_sans_before_cjk() {
        let (Some(sans), Some(cjk)) = (liberation_sans(), noto_sans_cjk()) else {
            return eprintln!("Liberation Sans or Noto Sans CJK not installed: Latin fallback not checked");
        };
        let mut r = Renderer::new();
        r.add_font(sans.clone());
        r.add_font(cjk);
        // No Carlito or DejaVu Sans loaded: Calibri used to land on Noto Sans CJK JP.
        let mut text = text_box(&[(&["Calibri text"], 36.0, 30.0)]);
        text.paragraphs[0].runs[0].font_face = "Calibri".into();
        let mut layout = BoxLayout::default();
        r.fit_text(&text, 800.0, 400.0, &mut layout);
        let line = layout.paras[0].layout.lines().next().expect("one line");
        let Some(parley::PositionedLayoutItem::GlyphRun(glyph_run)) = line.items().next() else {
            panic!("the line starts with a glyph run");
        };
        assert!(
            glyph_run.run().font().data.as_ref() == sans.as_slice(),
            "Calibri text did not use Liberation Sans"
        );
    }

    #[test]
    fn font_kerning_none_lays_text_out_without_pair_kerning() {
        // Liberation Sans kerns "AV" and "Te" pairs tighter, so the kerned line is narrower.
        let mut text = text_box(&[(&["AVAVAV Te Te To"], 36.0, 30.0)]);
        let Some(kerned) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: kerning not checked");
        };
        text.paragraphs[0].runs[0].kerning = false;
        let Some(unkerned) = laid_out(&text) else { return };
        let width = |layout: &BoxLayout| layout.paras[0].layout.width();
        assert!(
            width(&unkerned) > width(&kerned) + 1.0,
            "unkerned {} vs kerned {}",
            width(&unkerned),
            width(&kerned)
        );
    }

    #[test]
    fn puts_every_line_on_the_models_line_box() {
        // 1.5x spacing at 30px (LibreOffice): 1.8em = 54px lines, baseline 0.2em = 6px above each line bottom.
        let Some(layout) = laid_out(&text_box(&[(&["Line one", "Line two"], 54.0, 48.0)])) else {
            return eprintln!("Liberation Sans not installed: line box not checked");
        };
        let para = &layout.paras[0];
        assert_eq!(layout.baselines.get(para.baselines.clone()), Some(&[48.0, 102.0][..]));
        assert_eq!(layout.height, 108.0);
    }

    #[test]
    fn raises_the_last_line_and_a_line_ending_in_a_soft_break_to_their_baselines() {
        // A wrapped line keeps the line baseline, the line before the soft break and the last line take theirs; every
        // line stays 36px tall, so only the baselines inside it move.
        let mut text = text_box(&[(&[&"word ".repeat(15), "End"], 36.0, 30.0)]);
        if let Some(p) = text.paragraphs.first_mut() {
            (p.line_box.mark_baseline, p.line_box.break_baseline) = (28.0, 29.0);
        }
        let Some(layout) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: mark and break baselines not checked");
        };
        let para = &layout.paras[0];
        assert_eq!(layout.baselines.get(para.baselines.clone()), Some(&[30.0, 65.0, 100.0][..]));
        assert_eq!(layout.height, 108.0);
    }

    #[test]
    fn tabs_end_at_their_stops() {
        use crate::model::{TabAlign, TabStop};
        let mut text = text_box(&[(&["a\tLeft\tEnd\t12.50\tMid\tx"], 36.0, 30.0)]);
        let stop = |position, alignment| TabStop { position, alignment };
        text.paragraphs[0].tab_stops = vec![
            stop(150.0, TabAlign::Left),
            stop(300.0, TabAlign::Right),
            stop(450.0, TabAlign::Decimal),
            stop(600.0, TabAlign::Center),
        ];
        let Some(layout) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: tab stops not checked");
        };
        let para = &layout.paras[0];
        // Left and right x of the ASCII `needle`.
        let span = |needle: &str| {
            let start = para.text.find(needle).expect("needle in text");
            let cluster = |i| parley::Cluster::from_byte_index(&para.layout, i).expect("cluster in text");
            let last = cluster(start + needle.len() - 1);
            let left = cluster(start).visual_offset().expect("cluster on a line");
            (left, last.visual_offset().expect("cluster on a line") + last.advance())
        };
        let close = |a: f32, b: f32| assert!((a - b).abs() < 0.01, "{a} != {b}");
        close(span("Left").0, 150.0);
        close(span("End").1, 300.0);
        close(span(".50").0, 450.0);
        let (left, right) = span("Mid");
        close((left + right) / 2.0, 600.0);
        let x = |needle| span(needle).0;
        // Past the last stop: the next 96px default stop.
        close(x("x"), 672.0);
    }

    #[test]
    fn a_keycap_is_its_advance_wide_between_tabs_that_still_reach_their_stops() {
        use crate::model::{Keycap, KeycapBase, TabAlign, TabStop};
        // Tabs before and after the keycap's box, which parley keeps in text order among theirs.
        let mut text = text_box(&[(&["a\t", "1", "\tEnd"], 36.0, 30.0)]);
        let paragraph = &mut text.paragraphs[0];
        for run in &mut paragraph.runs {
            run.soft_break_before = false;
        }
        paragraph.runs[1].text = "1\u{FE0F}\u{20E3}".into();
        paragraph.runs[1].keycap = Some(Keycap {
            advance: 1.375,
            left: 0.125,
            descent: 0.2,
            size: 1.1,
            stroke: 0.07,
            base: Some(KeycapBase {
                character: '1',
                face: "Liberation Sans".into(),
                weight: 600.0,
                size: 0.702,
                rise: 0.1,
            }),
        });
        paragraph.tab_stops = vec![
            TabStop {
                position: 150.0,
                alignment: TabAlign::Left,
            },
            TabStop {
                position: 400.0,
                alignment: TabAlign::Right,
            },
        ];
        let Some(layout) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: keycap layout not checked");
        };
        let para = &layout.paras[0];
        let line = para.layout.lines().next().expect("one line");
        let keycap = line
            .items()
            .find_map(|item| match item {
                parley::PositionedLayoutItem::InlineBox(b) if b.id >= crate::text::layout::KEYCAP_BOX_ID => Some(b),
                _ => None,
            })
            .expect("the keycap's box");
        let close = |a: f32, b: f32| assert!((a - b).abs() < 0.01, "{a} != {b}");
        close(keycap.x, 150.0);
        close(keycap.width, 1.375 * 30.0);
        let end = para.text.find("End").expect("End in text");
        let last = parley::Cluster::from_byte_index(&para.layout, end + 2).expect("cluster in text");
        close(last.visual_offset().expect("on a line") + last.advance(), 400.0);
        // The keycap is not text the layout shapes.
        assert!(!para.text.contains('1'));
    }

    #[test]
    fn a_16px_line_is_1_2em_tall_whatever_parleys_root_style() {
        // parley's root style has no family or size; its default strut once made this line 19.95px.
        let mut text = text_box(&[(&["Arial"], 19.2, 16.0)]);
        text.paragraphs[0].runs[0].font_size = 16.0;
        let Some(layout) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: 16px line height not checked");
        };
        assert!((layout.height - 19.2).abs() < 1e-4, "{}", layout.height);
    }

    #[test]
    fn a_raised_or_lowered_run_keeps_its_line_box() {
        // On a 36px line box (baseline 30): "Base" and a 20px subscript lowered 8px, a 30px "x" raised 12px, and an
        // empty run raised 4px. The line box already holds what the target grows a line by for an escapement
        // (normalization, #298), so every line is the box's, as Chromium lays out a relatively positioned run.
        let mut text = text_box(&[(&["Base", "sub"], 36.0, 30.0), (&["x"], 36.0, 30.0), (&[""], 36.0, 30.0)]);
        let sub = &mut text.paragraphs[0].runs[1];
        (sub.baseline_offset, sub.font_size, sub.soft_break_before) = (-8.0, 20.0, false);
        text.paragraphs[1].runs[0].baseline_offset = 12.0;
        text.paragraphs[2].runs[0].baseline_offset = 4.0;
        let Some(layout) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: escapement line box not checked");
        };
        // Baselines are below their paragraph's top.
        assert_eq!(layout.baselines, [30.0, 30.0, 30.0]);
        assert_eq!(layout.height, 108.0);
    }

    #[test]
    fn asks_for_synthetic_bold_and_italic_when_only_the_regular_face_is_loaded() {
        let mut text = text_box(&[(&["Ag"], 36.0, 30.0)]);
        let run = &mut text.paragraphs[0].runs[0];
        (run.bold, run.italic) = (true, true);
        // The LibreOffice target's, from data-synthetic-bold and data-synthetic-italic.
        let libreoffice = model::Synthesis {
            bold_stroke_em: 1.0 / 30.0,
            italic_shear: 0.346_253_56,
        };
        run.synthesis = libreoffice;
        let Some(layout) = laid_out(&text) else {
            return eprintln!("Liberation Sans not installed: synthesis not checked");
        };
        let line = layout.paras[0].layout.lines().next().expect("one line");
        let Some(parley::PositionedLayoutItem::GlyphRun(glyph_run)) = line.items().next() else {
            panic!("the line starts with a glyph run");
        };
        // draw_layout strokes (bold) and shears (italic) exactly these runs, by the run's own amounts.
        let synthesis = glyph_run.run().synthesis();
        assert!(synthesis.embolden() && synthesis.skew().is_some());
        let paint = layout.paints.get(glyph_run.style().brush.0 as usize).map(|p| p.synthesis);
        assert_eq!(paint, Some(libreoffice));
    }

    #[test]
    fn renders_out_of_range_alpha_without_panicking() {
        let mut r = Renderer::new();
        let has_font = liberation_sans().is_some_and(|f| r.add_font(f) > 0);
        if !has_font {
            eprintln!("Liberation Sans not installed: glyph outline paths not exercised");
        }
        // NaN and inf alphas no longer reach the model: `parse_color` rejects them.
        for alpha in ["2", "-1"] {
            let pdf = render(&mut r, &model_with_color(&format!("rgba(10, 20, 30, {alpha})"))).unwrap();
            assert!(pdf.starts_with(b"%PDF"), "alpha {alpha}");
            assert_eq!(
                has_font,
                pdf.windows(9).any(|w| w == b"/FontFile"),
                "alpha {alpha}: glyphs drawn iff a font is installed"
            );
        }
    }

    /// A shrink-to-fit box (re-laid out several times) holding a bulleted paragraph and an
    /// empty one, beside a plain text box.
    /// The lines of one paragraph of `runs` (all on one line) in a box 1px narrower than the unwrapped text, so
    /// it breaks once, at the last opportunity; None when Liberation Sans is not installed.
    fn lines_one_px_too_narrow(runs: &[&str]) -> Option<Vec<String>> {
        let runs = runs.iter().map(|text| build::run(text, "Liberation Sans", 30.0)).collect();
        let text = build::text_box(vec![build::paragraph(runs, 36.0, 30.0)]);
        let mut r = Renderer::new();
        r.add_font(liberation_sans()?);
        let mut layout = BoxLayout::default();
        r.fit_text(&text, 800.0, 400.0, &mut layout);
        let width = layout.paras.first()?.layout.width();
        r.fit_text(&text, width - 1.0, 400.0, &mut layout);
        let para = layout.paras.first()?;
        Some(
            para.layout
                .lines()
                .filter_map(|line| para.text.get(line.text_range()))
                .map(String::from)
                .collect(),
        )
    }

    #[test]
    fn breaks_lines_where_chromium_does() {
        let cases: [(&[&str], [&str; 2]); 6] = [
            // Blink's ASCII pair table: no break around "/" (UAX #14 breaks after it), also in a URL across two runs.
            (&["lorem amet/elit"], ["lorem ", "amet/elit"]),
            (&["see https://", "example.com/docs"], ["see ", "https://example.com/docs"]),
            // After a space run, even before "." (UAX #14 LB13) or a closing guillemet before ")" (LB15b).
            (&["lorem sit .elit"], ["lorem sit ", ".elit"]),
            (&["(dolor « sit »)"], ["(dolor « sit ", "»)"]),
            // The table breaks before "(" after ")"; the PowerPoint target's U+2060 still joins them (#274).
            (&["lorem word)(word"], ["lorem word)", "(word"]),
            (&["lorem word)\u{2060}(word"], ["lorem ", "word)\u{2060}(word"]),
        ];
        for (runs, expected) in cases {
            let Some(lines) = lines_one_px_too_narrow(runs) else {
                return eprintln!("Liberation Sans not installed: line breaks not checked");
            };
            assert_eq!(lines, expected, "{runs:?}");
        }
    }

    fn shrink_model() -> Presentation {
        let run = |text: &str| {
            let mut run = model::Run {
                color: css("rgb(17, 34, 51)"),
                ..build::run(text, "Arial", 28.0)
            };
            run.decoration.strike = Some(model::DecorationShape::solid());
            run
        };
        let para = |runs: Vec<model::Run>, bullet: Option<Bullet>| model::Paragraph {
            align: model::ParagraphAlign::Center,
            space_before: 2.0,
            space_after: 4.0,
            bullet,
            ..build::paragraph(runs, 44.8, 37.33)
        };
        let object = |x: f32, fit: TextFit, paragraphs: Vec<model::Paragraph>| {
            let text = model::TextBox {
                margin: [4.0; 4],
                vertical_align: VerticalAlign::Middle,
                fit,
                ..build::text_box(paragraphs)
            };
            build::text_object(build::style(x, 10.0, 200.0, 60.0), text)
        };
        let bullet = Bullet {
            marker: "•".into(),
            indent: 20.0,
            level: 1,
            text_start: None,
            letter_spacing: 0.0,
        };
        let long = vec![run("Shrink this oversized text until it fits "), run("within the fixed box")];
        let shrink = vec![para(long, Some(bullet)), para(vec![run("")], None), para(vec![run("Tail")], None)];
        build::deck(vec![
            object(10.0, build::shrink(), shrink),
            object(300.0, TextFit::None, vec![para(vec![run("Plain")], None)]),
        ])
    }

    #[test]
    fn reused_scratch_buffers_render_identically() {
        let font = liberation_sans();
        let renderer = || {
            let mut r = Renderer::new();
            if let Some(f) = &font {
                r.add_font(f.clone());
            }
            r
        };
        let fresh = render(&mut renderer(), &shrink_model()).unwrap();
        let mut reused = renderer();
        render(&mut reused, &model_with_color("#336699")).unwrap();
        for pass in 0..2 {
            assert!(
                render(&mut reused, &shrink_model()).unwrap() == fresh,
                "pass {pass}: output depends on earlier renders"
            );
        }
    }

    /// A renderer with Liberation Sans Regular only, so a bold run is drawn as synthetic bold.
    fn regular_only() -> Renderer {
        let mut r = Renderer::new();
        if let Some(font) = liberation_sans() {
            r.add_font(font);
        }
        r
    }

    // GHSA-fmx3-qwqc-h37c: each of these panicked in pdf-writer's `line width must be positive` assert, which aborts
    // the wasm instance. Now each is invalid HTML.
    #[test]
    fn rejects_negative_font_sizes_and_stroke_widths_as_invalid_html() {
        let bold = profile::tests::TEXT.replace("font-weight: normal", "font-weight: bold");
        let border = profile::tests::TEXT.replace("border-style: none;", "border-color: #FF0000; border-width: -2px; border-style: solid;");
        for (text, property) in [
            (bold.replace("font-size: 24px", "font-size: -1.33px"), "font-size"),
            (
                bold.replace(
                    "text-decoration-style: solid;",
                    "text-decoration-style: solid; -webkit-text-stroke: -2.67px #FF0000;",
                ),
                "-webkit-text-stroke",
            ),
            (border, "border-width"),
        ] {
            let error = regular_only().render_html(&profile::tests::document(&text)).unwrap_err();
            assert!(
                error.starts_with("invalid PdfLapas HTML: ") && error.contains(property) && error.contains("negative"),
                "{error}"
            );
        }
    }

    // GHSA-fmx3-qwqc-h37c: an arc of radius 1e38 gave a path whose bounding box is not finite, and krilla unwrapped it.
    #[test]
    fn rejects_svg_coordinates_that_overflow_once_drawn() {
        use profile::svg::tests::chart;
        for (path, expected) in [
            (
                r##"<path d="M1 0A1 1e38 0 1 1 1 -0.1" stroke="#FF0000" fill="#00FF00"></path>"##,
                "'1e38' is out of range",
            ),
            (r##"<path d="M0 0L-3.5e9-1" stroke="#FF0000"></path>"##, "'-3.5e9' is out of range"),
            (
                r##"<path d="M0 0L1 1" stroke="#FF0000" transform="scale(1e10)"></path>"##,
                "'scale(1e10)' is not a list",
            ),
        ] {
            let error = regular_only().render_html(&profile::tests::document(&chart(path))).unwrap_err();
            assert!(error.starts_with("invalid PdfLapas HTML: ") && error.contains(expected), "{error}");
        }
        let image = svg_image(r##"<path d="M1 0A1 1e38 0 1 1 1 -0.1" stroke="red"/>"##);
        let error = render(&mut regular_only(), &build::deck(vec![picture(build::image(&image))])).unwrap_err();
        assert!(error.contains("'1e38' is out of range"), "{error}");

        // Each transform is in range, their product is not: the path is reported and skipped.
        let nested = format!(
            "{}{}{}",
            r#"<g transform="scale(1e9)">"#.repeat(5),
            r##"<path d="M0 0L1 1Z" stroke="#FF0000" fill="#00FF00"></path>"##,
            "</g>".repeat(5)
        );
        let mut r = regular_only();
        assert!(r.render_html(&profile::tests::document(&chart(&nested))).unwrap().starts_with(b"%PDF"));
        assert_eq!(r.warnings(), vec!["path past the page's coordinate range not rendered".to_owned()]);
    }

    // GHSA-fmx3-qwqc-h37c: krilla unwraps the box of each glyph run, clip path, opacity layer and image it
    // writes, so one that overflows f32 once transformed aborted the wasm instance. Each is now reported and
    // not drawn; the deck still renders.
    #[test]
    fn skips_text_clips_and_images_whose_box_overflows_once_drawn() {
        use profile::svg::tests::chart;
        use profile::tests::{TEXT, document};
        // An opacity layer makes krilla compute the box of what it holds.
        let faded = TEXT.replace("transform-origin: center;", "transform-origin: center; opacity: 0.5;");
        let nested = |inner: &str| format!("{}{inner}{}", r#"<g transform="scale(1e9)">"#.repeat(5), "</g>".repeat(5));
        let clip = r##"<defs><clipPath id="c"><path d="M0 0L10 0L10 10Z" fill="#000"></path></clipPath></defs>"##;
        for (html, warning) in [
            (faded.replace("font-size: 24px", "font-size: 3e38px"), "text"),
            (faded.replace("left: 96px", "left: 3.4e38px").replace("width: 288px", "width: 3.4e38px"), "text"),
            (
                chart(&format!(
                    r#"<g opacity="0.5">{}</g>"#,
                    nested(r##"<text style="font-size:16px;font-family:Arial;" fill="#000000">Hi</text>"##)
                )),
                "text",
            ),
            (
                chart(&format!(
                    r##"{}{clip}"##,
                    nested(r##"<g clip-path="url(#c)"><path d="M0 0L1 1Z" fill="#00FF00"></path></g>"##)
                )),
                "clip path",
            ),
            (chart(&nested(r##"<g opacity="0.5"></g>"##)), "SVG group"),
        ] {
            let mut r = regular_only();
            assert!(r.render_html(&document(&html)).unwrap().starts_with(b"%PDF"), "{html}");
            assert_eq!(r.warnings(), vec![format!("{warning} past the page's coordinate range not rendered")], "{html}");
        }

        // The picture's corners are finite, but turned 45 degrees its box is wider than f32::MAX; the opacity
        // layer makes krilla compute it. Its frame is the clip path checked first.
        let SlideObject::Image(mut wide) = picture(build::image(PNG_DATA)) else {
            panic!("picture() builds an image object")
        };
        wide.style = build::style(-1.7e38, 0.0, 3.4e38, 3.4e38);
        wide.style.transform.rotation = 45.0;
        wide.style.transform.opacity = 0.5;
        let mut r = Renderer::new();
        assert!(render(&mut r, &build::deck(vec![SlideObject::Image(wide)])).unwrap().starts_with(b"%PDF"));
        assert_eq!(r.warnings(), vec!["clip path past the page's coordinate range not rendered".to_owned()]);
    }

    // GHSA-fmx3-qwqc-h37c, found by fuzzing add_font: a face with 0 units per em gave infinite glyph advances,
    // and krilla unwrapped the box of the run, a panic that aborts the wasm instance. Such a file is not registered.
    #[test]
    fn does_not_register_a_font_whose_units_per_em_opentype_forbids() {
        let Some(mut font) = liberation_sans() else { return };
        // The table directory: 12-byte header, then 16-byte records (tag, checksum, offset, length).
        let tables = usize::from(u16::from_be_bytes([font[4], font[5]]));
        let head = (0..tables)
            .map(|i| &font[12 + 16 * i..28 + 16 * i])
            .find(|record| &record[..4] == b"head")
            .map(|record| u32::from_be_bytes(record[8..12].try_into().unwrap()) as usize)
            .unwrap();
        // head.unitsPerEm is the u16 at byte 18 of the table.
        for units in [0u16, 15, 16385] {
            font[head + 18..head + 20].copy_from_slice(&units.to_be_bytes());
            let mut r = Renderer::new();
            let faces = r.add_font(font.clone());
            assert!(r.render_html(&profile::tests::document(profile::tests::TEXT)).unwrap().starts_with(b"%PDF"));
            assert_eq!(faces, 0, "{units} units per em");
        }
    }
}
