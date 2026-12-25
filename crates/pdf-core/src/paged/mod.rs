//! Paginated HTML documents (#873): a whole HTML document that is not a profile document, laid out by Blitz as one
//! continuous canvas the width of the `@page` box's content area, walked into one display list as components are
//! (`component.rs`), then split into pages (`fragment.rs`) and drawn a page at a time as a component the size of the
//! page, its margin boxes with it (`margin.rs`). Box decorations at a break are cut (`box-decoration-break: slice`).

mod css;
mod fragment;
mod margin;
mod resources;

pub use resources::ResourceKind;

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::rc::Rc;
use std::sync::Arc;

use blitz_dom::{DocumentConfig, MediaType, NodeData, NodeId, QualName, UserAgentStylesheet, local_name, ns};
use blitz_html::HtmlDocument;
use blitz_traits::net::{Bytes, NetProvider, Url};
use blitz_traits::shell::{ColorScheme, Viewport};
use krilla::Document;
use krilla::annotation::{Annotation, LinkAnnotation, Target};
use krilla::destination::XyzDestination;
use krilla::geom::{Point, Size, Transform};
use krilla::page::PageSettings;
use kurbo::{Affine, BezPath, PathEl, Rect, Shape as _};
use parley::fontique::{SourceCache, SourceKind};
use parley::{FontContext, PositionedLayoutItem};
use style::properties::ComputedValues;
use style::values::specified::box_::DisplayInside;

use crate::component::{Backgrounds, Faces, UNRESOLVED_URL, Walk, natural_size, rgba};
use crate::display_list::{self, Face, Gradient, Op};
use crate::link::URL_SCHEMES;
use crate::link::page_quad;
use crate::model::{Link, Metadata};
use crate::path::rect_path;
use crate::profile::dom::{self, DomError, MAX_ELEMENT_DEPTH};
use crate::{PT_PER_PX, PX_PER_IN, Renderer, document_info};
use blitz_dom::CopyStyleGetters;
use blitz_dom::node::SpecialElementData;
use fragment::{Break, Column, MAX_PAGES, Page, Row, Shift};
pub(crate) use resources::Resources;
use resources::{Outcome, Preloaded, background_urls, img_url, is_data_url, stylesheet_url};
use style::font_face::Source;
use style::stylesheets::{CssRule, StylesheetInDocument};
use style::values::computed::BoxDecorationBreak;

/// `orphans` and `widows` when the document sets neither (CSS Fragmentation 3).
const DEFAULT_ORPHANS_WIDOWS: usize = 2;
/// How much of the page a table's repeated header and footer may take together; taller ones are not repeated.
const MAX_REPEATED_SHARE: f64 = 0.5;
/// How far a link's or glyph's bounds may reach past the canvas; past it nothing is laid out.
const CANVAS_REACH: f64 = 1e9;
/// How far two pages' content widths may differ (px) and still lay out as one canvas: float noise in their margins.
const WIDTH_EPSILON: f64 = 1e-3;

/// A paginated document parsed with its stylesheets, not yet laid out (`Renderer::parse_document`).
pub(crate) struct Parsed {
    document: HtmlDocument,
    /// The family of each font Blitz may pick (`Renderer::blitz_fonts`), the loaded `@font-face` fonts not yet in it.
    families: HashMap<(u64, u32), String>,
    /// The `@page` rules, and the page size (px) where they set none.
    rules: Vec<css::PageRule>,
    fallback: (f64, f64),
    /// The first unnamed page's box, and the size of its content area, which the canvas is first laid out at (px).
    setup: css::PageSetup,
    content: (f64, f64),
    /// With the caller's loader: what serves Blitz the loaded stylesheets and fonts, and records what it asked for.
    provider: Option<Arc<Preloaded>>,
}

impl Renderer {
    /// Renders an HTML document that is not a PdfLapas profile document, split into pages: the page size and margins
    /// from its `@page` rule, `fallback` (inches) when it sets no size. Images are data URIs, or, with a loader
    /// (`set_resources`), URLs whose bytes `add_resource` added, as are stylesheets and fonts. What the renderer does
    /// not draw or load is an error naming the element and the property or URL.
    pub fn render_document(&mut self, html: &str, fallback: (f32, f32)) -> Result<Vec<u8>, String> {
        self.with_document(html, fallback, |r, paged| r.draw_document(&paged))
    }

    /// The display list of an HTML document's pages, laid out as `render_document` lays them out, as JSON
    /// (docs/COMPONENTS.md "Display list"): what PDFKit draws a paginated document from. A font the loader loaded is
    /// named by its URL. Errors as `render_document`'s.
    pub fn document_display_list(&mut self, html: &str, fallback: (f32, f32)) -> Result<String, String> {
        self.with_document(html, fallback, |r, paged| {
            let mut faces = paged.faces;
            for (face, font) in faces.iter_mut().zip(&paged.fonts) {
                if let Face::Embedded { family, .. } = face {
                    let url = r
                        .resources
                        .loaded
                        .iter()
                        .find(|((kind, _), bytes)| *kind == ResourceKind::Font && bytes.as_ref() == font.data.data())
                        .map(|((_, url), _)| url.clone())
                        .ok_or("internal: a font the document draws is neither added nor loaded")?;
                    *face = Face::Resource {
                        url,
                        index: font.index,
                        family: std::mem::take(family),
                    };
                }
            }
            let mut out = String::new();
            display_list::faces_json(&mut out, &faces);
            out += r#","title":"#;
            match &paged.title {
                Some(title) => display_list::json_string(&mut out, title),
                None => out += "null",
            }
            out += r#","pages":["#;
            for (i, page) in paged.pages.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                let _ = write!(out, r#"{{"width":{},"height":{},"ops":"#, page.width, page.height);
                display_list::ops_json(&mut out, &page.ops);
                out += r#","links":["#;
                for (j, link) in page.links.iter().enumerate() {
                    if j > 0 {
                        out.push(',');
                    }
                    let rect = link.rect;
                    let _ = write!(out, r#"{{"x":{},"y":{},"width":{},"height":{},"#, rect.x0, rect.y0, rect.width(), rect.height());
                    match &link.target {
                        LinkTarget::Page(index, y) => {
                            let _ = write!(out, r#""page":{index},"top":{y}"#);
                        }
                        LinkTarget::Uri(href) => {
                            if !URL_SCHEMES
                                .iter()
                                .any(|scheme| href.get(..scheme.len()).is_some_and(|s| s.eq_ignore_ascii_case(scheme)))
                            {
                                return Err(format!("<a href>: link '{href}' is not an http, https or mailto URL"));
                            }
                            out += r#""uri":"#;
                            display_list::json_string(&mut out, href);
                        }
                    }
                    if let Some(tooltip) = &link.tooltip {
                        out += r#","tooltip":"#;
                        display_list::json_string(&mut out, tooltip);
                    }
                    out.push('}');
                }
                out += "]}";
            }
            out += "]}";
            display_list::finite_json(out)
        })
    }

    /// Lays out an HTML document into pages and hands them to `then`, its errors naming the document.
    fn with_document<T>(&mut self, html: &str, fallback: (f32, f32), then: impl FnOnce(&mut Self, Paged) -> Result<T, String>) -> Result<T, String> {
        self.reset();
        let paged = self.paginate(html, fallback).and_then(|paged| then(self, paged));
        // A loaded font's PDF font is this render's only: its blob is the document's.
        let files = &self.font_files;
        self.pdf_fonts.retain(|(id, _, _), _| files.contains(id));
        paged.map_err(|e| {
            let e = e
                .replace("render this component with Puppeteer", "render this document with Puppeteer")
                .replace("a component loads no file or URL", "a document loads no file or URL");
            format!("HTML document: {e}")
        })
    }

    /// Starts the resources of the next paginated documents over: their relative URLs resolve against `base_url`, an
    /// absolute URL; with `loader` the URLs they name are drawn from the bytes `add_resource` adds, without it they load
    /// no file or URL (what names one is an error). An error names a base URL that is not absolute.
    pub fn set_resources(&mut self, base_url: Option<&str>, loader: bool) -> Result<(), String> {
        let base = match base_url {
            Some(url) => Some(Url::parse(url).map_err(|e| format!("the base URL '{url}' is not an absolute URL: {e}"))?),
            None => None,
        };
        self.resources = Resources {
            base,
            loader,
            loaded: BTreeMap::new(),
        };
        Ok(())
    }

    /// Adds the bytes loaded for the `kind` resource at `url`, an absolute URL `document_resources` listed.
    pub fn add_resource(&mut self, kind: ResourceKind, url: &str, bytes: Vec<u8>) {
        self.resources.loaded.insert((kind, url.to_owned()), Bytes::from(bytes));
    }

    /// The resources an HTML document names that `add_resource` has not added, each once: the stylesheets and fonts in
    /// the order Blitz requests them (a loaded stylesheet's imports and fonts included), then the images of its
    /// `<img>` elements and `background-image`s in document order. Neither data: URLs nor URLs that do not resolve are
    /// listed. Empty without a loader. A URL that is not http: or https:, nor of the caller's base URL's scheme, is an
    /// error: a document cannot name `file:` or another scheme the caller did not choose, with a `<base href>` or not.
    pub fn document_resources(&mut self, html: &str, fallback: (f32, f32)) -> Result<Vec<(ResourceKind, String)>, String> {
        self.reset();
        if !self.resources.loader {
            return Ok(Vec::new());
        }
        let Parsed { mut document, provider, .. } = self.parse_document(html, fallback).map_err(|e| format!("HTML document: {e}"))?;
        document.resolve(0.0);
        let mut wanted: Vec<(ResourceKind, String)> = Vec::new();
        for (kind, url, outcome) in provider.map(|p| p.requests()).unwrap_or_default() {
            if outcome == Outcome::Missing && !is_data_url(&url) {
                wanted.push((kind, url));
            }
        }
        let images = document.query_selector_all("img").map_err(|_| "internal: the image selector does not parse")?;
        let mut urls: Vec<String> = Vec::new();
        for id in images {
            if let Some(url) = img_url(&document, id) {
                urls.push(url);
            }
        }
        urls.extend(background_urls(&document));
        for url in urls {
            let key = (ResourceKind::Image, url);
            if !is_data_url(&key.1) && !self.resources.loaded.contains_key(&key) && !wanted.contains(&key) {
                wanted.push(key);
            }
        }
        let caller = self.resources.base.as_ref().map(Url::scheme);
        for (kind, url) in &wanted {
            let scheme = Url::parse(url).map(|url| url.scheme().to_owned()).unwrap_or_default();
            if !["http", "https"].contains(&scheme.as_str()) && caller != Some(scheme.as_str()) {
                return Err(format!(
                    "HTML document: the {} {url} is not loaded: only http: and https: URLs, and those of the base URL's scheme, are",
                    kind.name()
                ));
            }
        }
        Ok(wanted)
    }

    /// Parses an HTML document with its stylesheets (the loaded ones served to Blitz) and reads its page boxes, for
    /// `paginate` and `document_resources`.
    fn parse_document(&mut self, html: &str, fallback: (f32, f32)) -> Result<Parsed, String> {
        let (fallback_w, fallback_h) = (f64::from(fallback.0 * PX_PER_IN), f64::from(fallback.1 * PX_PER_IN));
        if !(fallback_w > 0.0 && fallback_h > 0.0 && fallback_w.is_finite() && fallback_h.is_finite()) {
            return Err(format!("the page size {}x{} in is not a size", fallback.0, fallback.1));
        }
        // Blitz recurses once per level, so a deep document would exhaust the stack. html5ever builds a deep DOM in
        // quadratic time (100,000 levels took 70 s), so the document is counted as html5ever would build it first
        // (#1030), whether the profile parser accepts it or not: that parser reads some markup as text html5ever reads
        // as elements (`<!-->`, #1110). The profile parser's own count stands for a document that count does not follow
        // and it refuses. Every document is then measured on the DOM Blitz builds, below.
        let counted = dom::nests_too_deep(html);
        if counted == Some(true) || (counted.is_none() && matches!(dom::parse(html), Err(DomError::TooDeep))) {
            return Err(format!("elements nest deeper than {MAX_ELEMENT_DEPTH} levels"));
        }
        // With a loader, relative URLs resolve against the document's first `<base href>`, itself resolved against the
        // caller's base URL, else against the caller's (HTML §2.4.1, "document base URL"); Blitz reads no `<base>`.
        // A `<base href>` stays on the caller's origin, or on http: or https: without a base URL (#1030).
        let mut base = self.resources.base.clone();
        if self.resources.loader && html.to_ascii_lowercase().contains("<base") {
            let probe = HtmlDocument::from_html(html, DocumentConfig::default());
            let href = probe
                .query_selector("base[href]")
                .ok()
                .flatten()
                .and_then(|id| probe.get_node(id))
                .and_then(|node| node.attr(local_name!("href")))
                .map(|href| href.trim().to_owned());
            if let Some(href) = href {
                let origin = |url: &Url| (url.scheme().to_owned(), url.host_str().map(str::to_owned), url.port_or_known_default());
                match (&base, base.as_ref().map_or_else(|| Url::parse(&href), |base| base.join(&href))) {
                    (Some(caller), Ok(resolved)) if origin(&resolved) != origin(caller) => {
                        self.warn(format!("<base href> '{href}' not applied: its origin is not the base URL's"));
                    }
                    (None, Ok(resolved)) if !["http", "https"].contains(&resolved.scheme()) => {
                        self.warn(format!("<base href> '{href}' not applied: without a base URL only an http: or https: one is"));
                    }
                    (_, Ok(resolved)) => base = Some(resolved),
                    (_, Err(_)) => {}
                }
            }
        }
        let provider = self.resources.loader.then(|| Arc::new(Preloaded::new(&self.resources)));
        let (collection, families) = self.blitz_fonts();
        let config = DocumentConfig {
            viewport: Some(Viewport::new(fallback_w as u32, fallback_h as u32, 1.0, ColorScheme::Light)),
            font_ctx: Some(FontContext {
                collection,
                source_cache: SourceCache::default(),
            }),
            media_type: Some(MediaType::print()),
            base_url: base.map(String::from),
            net_provider: provider.clone().map(|p| p as Arc<dyn NetProvider>),
            ..DocumentConfig::default()
        };
        let mut document = HtmlDocument::from_html(html, config);
        // Blitz reads a document that starts `<?xml`, or declares the XHTML namespace, as XML: that can build no element (#1154).
        if document.try_root_element().is_none() {
            return Err("it has no root element".into());
        }
        // Building the DOM does not recurse; styling and laying it out do. Measured without recursion (#1023, #1110): the
        // lenient count above refuses only what surely nests too deep.
        if crate::component::nests_too_deep(&document) {
            return Err(format!("elements nest deeper than {MAX_ELEMENT_DEPTH} levels"));
        }
        // Puppeteer prints a document that names a viewport unit, in its markup or a stylesheet, unzoomed, so Chromium
        // lays it out on whole px (`printZoom` in @pdflapas/puppeteer's printWorkarounds.ts).
        if css::names_viewport_unit(html.as_bytes()) || provider.as_ref().is_some_and(|p| p.stylesheets().any(|(_, css)| css::names_viewport_unit(css))) {
            document.set_print_zoom(1.0);
        }

        // The page box from the `@page` rules of the `<style>` elements and linked stylesheets, in document order, and
        // the canvas the width of its content area.
        let sheets = document
            .query_selector_all("style, link")
            .map_err(|_| "internal: the style selector does not parse")?;
        let mut stylesheets = String::new();
        let mut linked: Vec<String> = Vec::new();
        for &id in &sheets {
            let Some(node) = document.get_node(id) else { continue };
            if node.data.is_element_with_tag_name(&local_name!("style")) {
                stylesheets += &node.text_content();
                stylesheets.push('\n');
            } else if let Some(provider) = &provider
                && let Some(url) = stylesheet_url(&document, id)
                && let Some(css) = provider.stylesheet(&url)
            {
                stylesheets += &String::from_utf8_lossy(css);
                stylesheets.push('\n');
                linked.push(url);
            }
        }
        // shortcut: an imported stylesheet's `@page` rules are not read (its place in the cascade is its importer's);
        // read them if a document needs it.
        if let Some(provider) = &provider {
            for (url, css) in provider.stylesheets() {
                if !linked.iter().any(|l| l == url) && String::from_utf8_lossy(css).contains("@page") {
                    return Err(format!(
                        "the @page rule of the stylesheet {url}, which another one imports, is not read by the WASM renderer: move it to a <link>ed stylesheet or a <style>"
                    ));
                }
            }
        }
        let rules = css::page_rules(&stylesheets)?;
        let setup = css::page_setup(&rules, (fallback_w, fallback_h), 0, "")?;
        let [margin_top, margin_right, margin_bottom, margin_left] = setup.margins;
        let content = (setup.width - margin_right - margin_left, setup.height - margin_top - margin_bottom);
        // shortcut: Blitz's viewport is whole px, so a fractional content area (A4's 793.7 px) is rounded; pass the
        // fraction if a document's lines wrap differently from Chromium's because of it.
        document.set_viewport(Viewport::new(content.0.round() as u32, content.1.round() as u32, 1.0, ColorScheme::Light));

        // The fragmentation properties as custom properties (`css.rs`), in `<style>` elements and style attributes (a
        // loaded stylesheet's are renamed as it is served).
        let styles = document
            .query_selector_all("style")
            .map_err(|_| "internal: the style selector does not parse")?;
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
        Ok(Parsed {
            document,
            families,
            rules,
            fallback: (fallback_w, fallback_h),
            setup,
            content,
            provider,
        })
    }

    /// Lays out an HTML document and splits it into pages (`render_document`).
    pub(crate) fn paginate(&mut self, html: &str, fallback: (f32, f32)) -> Result<Paged, String> {
        let Parsed {
            mut document,
            mut families,
            rules,
            fallback,
            setup,
            content,
            provider,
        } = self.parse_document(html, fallback)?;
        // With a loader, each `<img>` whose image is loaded takes its bytes as a data URI, which `resolve_with_pictures`
        // decodes within the pixel limits as any other; one that is not stays, for `Walk::check` to refuse.
        let loaded = self.resources.loaded.clone();
        if provider.is_some() {
            let images = document.query_selector_all("img").map_err(|_| "internal: the image selector does not parse")?;
            let mut sources: Vec<(NodeId, String)> = Vec::new();
            for id in images {
                if let Some(url) = img_url(&document, id)
                    && let Some(bytes) = loaded.get(&(ResourceKind::Image, url))
                {
                    sources.push((id, resources::data_uri(bytes)));
                }
            }
            let mut mutator = document.mutate();
            for (id, src) in &sources {
                mutator.set_attribute(*id, QualName::new(None, ns!(), local_name!("src")), src);
            }
        }
        let pictures = self.resolve_with_pictures(&mut document)?;

        // With a loader: each background url()'s picture, decoded once within the pixel limits (a data: URL as given);
        // what the document names that is not loaded is refused, as a data: URI that does not decode is; and the
        // `@font-face` fonts Blitz registered, each under its rule's family, are drawn as the document's own fonts.
        let mut backgrounds: Backgrounds = HashMap::new();
        let mut loaded_fonts: Vec<u64> = Vec::new();
        if let Some(provider) = &provider {
            for url in background_urls(&document) {
                let src: Rc<str> = if is_data_url(&url) {
                    Rc::from(url.as_str())
                } else if let Some(bytes) = loaded.get(&(ResourceKind::Image, url.clone())) {
                    Rc::from(resources::data_uri(bytes))
                } else {
                    backgrounds.insert(url, Err(UNRESOLVED_URL.to_owned()));
                    continue;
                };
                let picked = natural_size(self.picture(&src)).map(|size| (src, size));
                backgrounds.insert(url, picked);
            }

            let requests = provider.requests();
            for (kind, url, outcome) in &requests {
                let kind = kind.name();
                match outcome {
                    Outcome::Served => {}
                    Outcome::Invalid => {
                        return Err(format!(
                            "the font {url} is not a TrueType or OpenType font the WASM renderer can read (it reads no WOFF, WOFF2 or collection)"
                        ));
                    }
                    Outcome::Missing if is_data_url(url) => {
                        return Err(format!(
                            "a {kind} in a data: URL is not loaded by the WASM renderer: name it by a URL loadResource loads"
                        ));
                    }
                    Outcome::Missing => return Err(format!("the {kind} {url} is not loaded")),
                }
            }
            let served = |kind: ResourceKind, url: &str| requests.iter().any(|(k, u, o)| *k == kind && u == url && *o == Outcome::Served);
            let links = document.query_selector_all("link").map_err(|_| "internal: the link selector does not parse")?;
            for id in links {
                let Some(node) = document.get_node(id) else { continue };
                let attr = |name| node.attr(name).unwrap_or_default();
                if !attr(local_name!("rel")).split_ascii_whitespace().any(|r| r.eq_ignore_ascii_case("stylesheet")) {
                    return Err(format!(
                        "<link rel=\"{}\"> is not drawn by the WASM renderer: render this document with Puppeteer",
                        attr(local_name!("rel"))
                    ));
                }
                if !stylesheet_url(&document, id).is_some_and(|url| served(ResourceKind::Stylesheet, &url)) {
                    return Err(format!("<link href=\"{}\"> is not loaded: {UNRESOLVED_URL}", attr(local_name!("href"))));
                }
            }
            // Each `@import` loaded, and each `@font-face` with a loaded source (Blitz skips a local(), WOFF or WOFF2
            // one, so its text would fall back silently).
            let guard = document.guard().read();
            let mut rules: Vec<&CssRule> = Vec::new();
            for sheet in document.author_stylesheets() {
                rules.extend(sheet.0.contents(&guard).rules(&guard));
            }
            while let Some(rule) = rules.pop() {
                match rule {
                    CssRule::Import(import) => {
                        let import = import.read_with(&guard);
                        let skipped = import.supports.as_ref().is_some_and(|s| !s.enabled);
                        if import.stylesheet.as_sheet().is_none() && !skipped {
                            return Err(format!("an @import is not loaded: {UNRESOLVED_URL}"));
                        }
                        rules.extend(import.stylesheet.rules(&guard));
                    }
                    CssRule::FontFace(face) => {
                        let descriptors = &face.read_with(&guard).descriptors;
                        let sources = descriptors.src.iter().flat_map(|list| list.0.iter());
                        let mut urls = sources.filter_map(|source| match source {
                            Source::Url(source) => source.url.url(),
                            Source::Local(_) => None,
                        });
                        if !urls.any(|url| served(ResourceKind::Font, url.as_str())) {
                            let family = descriptors.font_family.as_ref().map(|f| f.name.to_string()).unwrap_or_default();
                            return Err(format!(
                                "@font-face \"{family}\" is not loaded: the WASM renderer loads a TrueType or OpenType url() source, not local(), WOFF or WOFF2"
                            ));
                        }
                    }
                    _ => rules.extend(rule.children(&guard)),
                }
            }
            drop(guard);
            let mut context = document.font_ctx().lock().map_err(|_| "internal: the font context is poisoned")?;
            let names: Vec<String> = context.collection.family_names().map(String::from).collect();
            for name in &names {
                let Some(family) = context.collection.family_by_name(name) else { continue };
                for font in family.fonts() {
                    if let SourceKind::Memory(blob) = &font.source().kind
                        && !families.contains_key(&(blob.id(), font.index()))
                    {
                        families.insert((blob.id(), font.index()), family.name().to_owned());
                        loaded_fonts.push(blob.id());
                    }
                }
            }
            loaded_fonts.sort_unstable();
            loaded_fonts.dedup();
        }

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

        stick(&mut document, content)?;
        // Each element by its id, the links, and the floats.
        let mut ids: HashMap<String, NodeId> = HashMap::new();
        let mut anchors: Vec<(NodeId, String, Option<String>)> = Vec::new();
        let mut floating: Vec<NodeId> = Vec::new();
        let mut stack = vec![root];
        while let Some(id) = stack.pop() {
            let Some(node) = document.get_node(id) else { continue };
            stack.extend(node.children.iter().rev().copied());
            let NodeData::Element(element) = &node.data else { continue };
            if let Some(styles) = node.primary_styles()
                && styles.get_box().float != style::computed_values::float::T::None
                && !styles.get_box().display.is_none()
            {
                floating.push(id);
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

        // The page boxes of a page name: its first page, a left page, a right page after the first (the first page is
        // a right page); an error is the document's only if a page of its kind is printed.
        let kinds = |name: &str| -> Vec<Result<css::PageSetup, String>> { (0..3).map(|i| css::page_setup(&rules, fallback, i, name)).collect() };
        let kind = |index: usize| -> usize {
            match index {
                0 => 0,
                i if i % 2 == 1 => 1,
                _ => 2,
            }
        };
        let mut faces = Faces::new(families, &self.font_files, &loaded_fonts);
        // The document runs of pages of one name each (CSS Paged Media 3 §6.1), each laid out at the width of its first
        // page's content area, as Chromium lays each page out at its own: a run's pages share it. The canvas is laid out
        // again only when a run's width differs from the last one's.
        let mut names: Vec<(String, Option<NodeId>)> = Vec::new();
        let mut laid: Option<Laid> = None;
        // The boxes fixed to the viewport, laid out against the first page's content area and drawn on every page in
        // their stacking order (`Laid::fixed`), with their links, as Chromium prints them.
        let mut fixed: (Vec<Vec<Op>>, Vec<LinkBoxes>) = (Vec::new(), Vec::new());
        let mut setups: Vec<css::PageSetup> = Vec::new();
        let mut drawn: Vec<DrawnPage> = Vec::new();
        // Each internal link drawn: its page, its index among the page's links, the id it goes to.
        let mut internal: Vec<(usize, usize, String)> = Vec::new();
        // Where each id's element lands: the page showing its top, and the place on that page (px).
        let mut landing: HashMap<String, (usize, f64)> = HashMap::new();
        let mut segment = 0;
        loop {
            let base = drawn.len();
            let run_kinds = names.get(segment).map(|(name, _)| kinds(name));
            let (page_box, area) = match &run_kinds {
                None => (setup.clone(), content),
                Some(k) => {
                    let first = k.get(kind(base)).cloned().unwrap_or_else(|| Err("internal: no page kind".into()))?;
                    let area = (
                        first.width - first.margins[1] - first.margins[3],
                        first.height - first.margins[0] - first.margins[2],
                    );
                    // Later runs keep the first page's height, which places fixed boxes and resolves sticky ones.
                    let height = laid.as_ref().filter(|_| segment > 0).map_or(area.1, |l| l.area.1);
                    (first, (area.0, height))
                }
            };
            if laid
                .as_ref()
                .is_none_or(|l| (l.area.0 - area.0).abs() > WIDTH_EPSILON || (l.area.1 - area.1).abs() > WIDTH_EPSILON)
            {
                if laid.is_some() {
                    // The first page is the viewport, which resolves vw and vh in every run, as Chromium's (#906, #914);
                    // a later run lays out at its own width. shortcut: Blitz's viewport is whole px (see
                    // `parse_document`), so the run's width is too.
                    if segment == 0 {
                        document.set_viewport(Viewport::new(area.0.round() as u32, area.1.round() as u32, 1.0, ColorScheme::Light));
                    } else {
                        document.set_layout_size(Some((area.0.round() as f32, area.1.round() as f32)));
                    }
                    document.resolve(0.0);
                    if segment == 0 {
                        stick(&mut document, area)?;
                    } else {
                        stick(&mut document, laid.as_ref().map_or(area, |l| l.scrollport))?;
                    }
                }
                let margin_left = page_box.margins[3];
                let mut walk = Walk {
                    document: &document,
                    faces: &mut faces,
                    pictures: &pictures,
                    effects: &mut self.effects,
                    ops: Vec::new(),
                    // shortcut: the run's first page's margins bound what overflows the canvas sideways; take the
                    // widest of the pages' if a document overflows into a left page's wider margin.
                    clip: Rect::new(-margin_left, -CANVAS_REACH, page_box.width - margin_left, CANVAS_REACH),
                    canvas: canvas.map(|(id, _)| id),
                    clones: Some(Vec::new()),
                    backgrounds: provider.is_some().then_some(&backgrounds),
                    fixed: Some(Vec::new()),
                    decoration_pieces: &mut self.decoration_pieces,
                };
                if laid.is_none() {
                    walk.check(root)?;
                }
                let mut floats: Vec<(f64, f64)> = Vec::new();
                for &id in &floating {
                    let node = walk.node(id)?;
                    let top = f64::from(node.absolute_position(0.0, 0.0).y);
                    floats.push((top, top + f64::from(node.final_layout().size.height)));
                }
                walk.element(root, (0.0, 0.0), true)?;
                let fixed_boxes = walk.fixed.take().unwrap_or_default();

                // The breaks, the canvas's length, and the page names.
                let mut breaks = Vec::new();
                let mut rows = Vec::new();
                collect(&walk, root, 0, (0.0, 0.0), area.1, &mut breaks, &mut rows)?;
                // A float is not split, unless taller than a page: the breaks beside it (between the lines wrapping it,
                // or the blocks next to it) go against that.
                for brk in &mut breaks {
                    let inside = floats
                        .iter()
                        .filter(|(top, bottom)| bottom - top <= area.1)
                        .filter(|&&(top, bottom)| brk.end > top + 0.5 && brk.end < bottom - 0.5)
                        .count();
                    brk.avoid += u32::try_from(inside).unwrap_or(u32::MAX);
                }
                // Where the content ends: the root's box less the bottom margins at its end (the last box's, through
                // each parent that ends with it), which Chromium truncates at the end of a page instead of adding one.
                let length = {
                    let mut at = root;
                    loop {
                        let node = walk.node(at)?;
                        let layout = node.final_layout();
                        let bottom = f64::from(node.absolute_position(0.0, 0.0).y + layout.size.height);
                        let flow = node.primary_styles().is_some_and(|s| breakable_block(&s));
                        let last = if flow { in_flow(&walk, at)?.last().copied() } else { None };
                        let Some(kid) = last.filter(|_| layout.padding.bottom + layout.border.bottom <= 0.0) else {
                            break bottom;
                        };
                        // The margin below the last box: the largest of its own and those collapsing through it.
                        let mut margin = 0.0_f32;
                        let mut below = Some(kid);
                        while let Some(id) = below {
                            let node = walk.node(id)?;
                            let layout = node.final_layout();
                            margin = margin.max(layout.margin.bottom);
                            let through = layout.padding.bottom + layout.border.bottom <= 0.0 && node.primary_styles().is_some_and(|s| breakable_block(&s));
                            below = if through { in_flow(&walk, id)?.last().copied() } else { None };
                        }
                        let kid_node = walk.node(kid)?;
                        let kid_end = kid_node.absolute_position(0.0, 0.0).y + kid_node.final_layout().size.height + margin;
                        if bottom > f64::from(kid_end) + 0.5 {
                            break bottom;
                        }
                        at = kid;
                    }
                };
                if names.is_empty() {
                    names.push((edge_page(&walk, root, false)?, None));
                    let mut named: Vec<&Break> = Vec::new();
                    for b in &breaks {
                        if b.page.is_some() {
                            named.push(b);
                        }
                    }
                    named.sort_by(|a, b| a.end.total_cmp(&b.end));
                    for b in named {
                        if let Some((name, id)) = &b.page {
                            names.push((name.clone(), Some(*id)));
                        }
                    }
                }

                // Each link's boxes on the canvas: an inline link's glyph runs, line by line, or a link box's border
                // box; a fixed box's apart.
                let mut links: Vec<LinkBoxes> = Vec::new();
                let mut fixed_links: Vec<LinkBoxes> = Vec::new();
                for (id, href, title) in &anchors {
                    let (id, node) = (*id, walk.node(*id)?);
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
                                        // Chromium's link boxes stop at the line's glyphs: the whitespace hanging at
                                        // its end (the space a soft wrap leaves) is in no box (#915).
                                        let (mut start, mut end) = (f64::INFINITY, f64::NEG_INFINITY);
                                        for item in line.items() {
                                            if let PositionedLayoutItem::GlyphRun(run) = item {
                                                start = start.min(x + f64::from(run.offset()));
                                                end = end.max(x + f64::from(run.offset() + run.advance()));
                                            }
                                        }
                                        let hanging = f64::from(line.metrics().hanging_advance);
                                        if text.layout.is_rtl() {
                                            start += hanging;
                                        } else {
                                            end -= hanging;
                                        }
                                        let mut line_rect: Option<(Rect, Option<f64>)> = None;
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
                                            // The run's content area, its font's ascent and descent in whole
                                            // device px as blink's FontMetrics rounds them.
                                            let metrics = run.run().font_metrics();
                                            let z = f64::from(walk.document.print_zoom());
                                            let (left, baseline) = (x + f64::from(run.offset()), y + f64::from(run.baseline()));
                                            let rect = Rect::new(
                                                left.max(start),
                                                baseline - (f64::from(metrics.ascent) * z).round() / z,
                                                (left + f64::from(run.advance())).min(end),
                                                baseline + (f64::from(metrics.descent) * z).round() / z,
                                            );
                                            // A run of nothing but hanging whitespace.
                                            if rect.width() <= 0.0 {
                                                continue;
                                            }
                                            line_rect = Some(line_rect.map_or((rect, Some(baseline)), |(r, b)| (r.union(rect), b)));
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
                        rects.push((
                            Rect::new(f64::from(p.x), f64::from(p.y), f64::from(p.x + size.width), f64::from(p.y + size.height)),
                            None,
                        ));
                    }
                    let mut up = Some(id);
                    while let Some(at) = up
                        && !fixed_boxes.iter().any(|(f, ..)| *f == at)
                    {
                        up = walk.node(at)?.parent;
                    }
                    if up.is_some() {
                        fixed_links.push((rects, href.clone(), title.clone()));
                    } else {
                        links.push((rects, href.clone(), title.clone()));
                    }
                }
                let mut targets: HashMap<String, (f64, f64)> = HashMap::new();
                for (name, &id) in &ids {
                    let p = walk.node(id)?.absolute_position(0.0, 0.0);
                    targets.insert(name.clone(), (f64::from(p.x), f64::from(p.y)));
                }

                let ops = std::mem::take(&mut walk.ops);
                let boxes = walk.clones.take().unwrap_or_default();
                // Where each fixed box paints: where the walk met it, or over everything when a group around it (an
                // ancestor's opacity or clip) leaves no place among the canvas's ops.
                // shortcut: such a box is drawn without its ancestors' opacity; paint it inside their group if documents
                // need it.
                let mut fixed_at = Vec::new();
                for (.., at) in &fixed_boxes {
                    fixed_at.push(at.unwrap_or(ops.len()));
                }
                // The fixed boxes, walked on their own in the first run's layout.
                if segment == 0 {
                    walk.fixed = None;
                    for (id, parent, _) in fixed_boxes {
                        walk.element(id, parent, true)?;
                        fixed.0.push(std::mem::take(&mut walk.ops));
                    }
                    fixed.1 = fixed_links;
                }
                let scrollport = laid.as_ref().filter(|_| segment > 0).map_or(area, |l| l.scrollport);
                laid = Some(Laid {
                    area,
                    scrollport,
                    ops,
                    boxes,
                    breaks,
                    rows,
                    length,
                    links,
                    fixed: fixed_at,
                    targets,
                });
                if segment == 0 && run_kinds.is_none() {
                    continue;
                }
            }
            let Some(l) = &laid else { return Err("internal: no layout".into()) };
            let run_kinds = run_kinds.unwrap_or_default();
            // The run's part of the canvas: from where its first box starts to where the last box before the next
            // run's ends.
            let at_break = |id: Option<NodeId>| l.breaks.iter().find(|b| b.page.as_ref().map(|p| Some(p.1)) == Some(id));
            let from = match names.get(segment).and_then(|n| n.1) {
                None => 0.0,
                Some(id) => at_break(Some(id)).ok_or("internal: a page name's break is not in the layout")?.start,
            };
            let end = match names.get(segment + 1).and_then(|n| n.1) {
                None => l.length,
                Some(id) => at_break(Some(id)).ok_or("internal: a page name's break is not in the layout")?.end,
            };
            let single = names.len() == 1;
            let mut breaks: Vec<Break> = Vec::new();
            for b in &l.breaks {
                if single || (b.page.is_none() && b.end > from && b.end < end) {
                    breaks.push(b.clone());
                }
            }
            let mut rows: Vec<Row> = Vec::new();
            for r in &l.rows {
                if single || (r.bottom > from && r.top < end) {
                    rows.push(r.clone());
                }
            }
            let (pages, shifts) = fragment::paginate(&breaks, &rows, (from, end), |index| {
                run_kinds
                    .get(kind(base + index))
                    .and_then(|k| k.as_ref().ok())
                    .map_or(area.1, |s| s.height - s.margins[0] - s.margins[2])
            });
            if base + pages.len() > MAX_PAGES {
                return Err(format!("it lays out to more than the {MAX_PAGES} pages the WASM renderer draws"));
            }
            // Each page's box. A run is laid out once, at its first page's width: Chromium lays each page out at its own.
            let mut run_setups = Vec::new();
            for index in base..base + pages.len() {
                let page = run_kinds.get(kind(index)).cloned().unwrap_or_else(|| Err("internal: no page kind".into()))?;
                let width = page.width - page.margins[1] - page.margins[3];
                if (width - l.area.0).abs() > WIDTH_EPSILON {
                    return Err(format!(
                        "the @page rules give page {} a content area {} px wide and page {} one {} px wide: the WASM renderer lays the pages of one page name out at one width (give them the same width less their left and right margins), render this document with Puppeteer",
                        index + 1,
                        width.round(),
                        base + 1,
                        l.area.0.round()
                    ));
                }
                run_setups.push(page);
            }

            // Where each element of the run lands.
            for (name, &(x, y)) in &l.targets {
                if (segment > 0 && y < from) || (segment + 1 < names.len() && y >= end) {
                    continue;
                }
                let y = stitched(&shifts, x, y, y);
                for (index, (page, setup)) in pages.iter().zip(&run_setups).enumerate() {
                    if y < page.end || index + 1 == pages.len() {
                        let header = page.header.map_or(0.0, |h| h.height());
                        landing.insert(name.clone(), (base + index, setup.margins[0].round() + header + (y - page.from).max(0.0)));
                        break;
                    }
                }
            }

            // The canvas stitched as the pages cut it, each clone box's decorations painted on each of its fragments.
            let mut clones = Clones {
                boxes: &l.boxes,
                next: 0,
                pages: &pages,
                shifts: &shifts,
            };
            // In parts cut where each fixed box paints, in order.
            let mut parts: Vec<Vec<Op>> = Vec::new();
            let mut cut = 0;
            for &at in &l.fixed {
                let at = at.clamp(cut, l.ops.len());
                let part = l.ops.get(cut..at).unwrap_or_default();
                parts.push(reshape(part, &|x, y, top| stitched(&shifts, x, y, top), Some(&mut clones)));
                cut = at;
            }
            let rest = l.ops.get(cut..).unwrap_or_default();
            parts.push(reshape(rest, &|x, y, top| stitched(&shifts, x, y, top), Some(&mut clones)));
            // Each link's boxes on the stitched canvas the pages cut.
            let mut links = l.links.clone();
            for (rects, ..) in &mut links {
                for (rect, baseline) in rects {
                    *rect = match *baseline {
                        Some(y) => *rect + kurbo::Vec2::new(0.0, stitched(&shifts, rect.x0, y, y) - y),
                        None => {
                            let x = rect.center().x;
                            Rect::new(rect.x0, stitched(&shifts, x, rect.y0, rect.y0), rect.x1, stitched(&shifts, x, rect.y1, rect.y0))
                        }
                    };
                }
            }
            let last_run = segment + 1 >= names.len();
            for (index, (page, setup)) in pages.iter().zip(&run_setups).enumerate() {
                // Chromium puts the page area at whole px: a 0.3in (28.8px) margin starts the content at 29px. Its
                // margin boxes stay where the margins put them.
                let (margin_top, margin_left) = (setup.margins[0].round(), setup.margins[3].round());
                // The canvas strips the page shows: the repeated header, the content, the repeated footer; each as its
                // canvas band, the horizontal extent it is clipped to, and where it lands on the page.
                let header_height = page.header.map_or(0.0, |h| h.height());
                let below = margin_top + header_height + (page.to - page.from);
                let mut strips: Vec<Strip> = Vec::new();
                if let Some(h) = page.header {
                    strips.push((h.y0, h.y1, Some((h.x0, h.x1)), margin_top));
                }
                // The page down to its end, where the boxes broken at its end reach; down to its content's end above a
                // repeated footer, or before the next run's.
                let shown = if page.footer.is_some() || (!last_run && index + 1 == pages.len()) {
                    page.to
                } else {
                    page.end
                };
                strips.push((page.from, shown, None, margin_top + header_height));
                let mut page_ops = Vec::new();
                if let Some((_, color)) = canvas {
                    page_ops.push(Op::Fill {
                        path: rect_path(0.0, 0.0, setup.width as f32, setup.height as f32, 0.0),
                        even_odd: false,
                        color,
                    });
                }
                if let Some(f) = page.footer {
                    strips.push((f.y0, f.y1, Some((f.x0, f.x1)), below));
                }
                for (index, part) in parts.iter().enumerate() {
                    for s in strips.iter().copied() {
                        place(&mut page_ops, part, s, margin_left, setup.width);
                    }
                    if let Some(ops) = fixed.0.get(index).filter(|ops| !ops.is_empty()) {
                        page_ops.push(Op::Transform {
                            matrix: [1.0, 0.0, 0.0, 1.0, margin_left as f32, margin_top as f32],
                            ops: ops.clone(),
                        });
                    }
                }
                // Each link on every strip it shows on, in page px; a fixed box's where the box is.
                let mut page_links = Vec::new();
                let mut shown_links: Vec<(Rect, &String, &Option<String>)> = Vec::new();
                for (rects, href, title) in &links {
                    for (rect, _) in rects {
                        for &(y0, y1, x, at) in &strips {
                            let (x0, x1) = x.unwrap_or((f64::NEG_INFINITY, f64::INFINITY));
                            let shown = Rect::new(rect.x0.max(x0), rect.y0.max(y0), rect.x1.min(x1), rect.y1.min(y1));
                            if shown.width() <= 0.0 || shown.height() <= 0.0 {
                                continue;
                            }
                            shown_links.push((shown + kurbo::Vec2::new(margin_left, at - y0), href, title));
                        }
                    }
                }
                for (rects, href, title) in &fixed.1 {
                    for (rect, _) in rects {
                        shown_links.push((*rect + kurbo::Vec2::new(margin_left, margin_top), href, title));
                    }
                }
                for (rect, href, title) in shown_links {
                    let target = match href.strip_prefix('#') {
                        Some(fragment) => {
                            if !ids.contains_key(fragment) {
                                continue;
                            }
                            internal.push((drawn.len(), page_links.len(), fragment.to_owned()));
                            LinkTarget::Page(0, 0.0)
                        }
                        None => LinkTarget::Uri(href.clone()),
                    };
                    page_links.push(PageLink {
                        rect,
                        target,
                        tooltip: title.clone().filter(|t| !t.is_empty()),
                    });
                }
                drawn.push(DrawnPage {
                    width: setup.width,
                    height: setup.height,
                    ops: page_ops,
                    links: page_links,
                });
            }
            setups.extend(run_setups);
            segment += 1;
            if segment >= names.len() {
                break;
            }
        }
        // Where each internal link lands, once every run is drawn.
        for &(page, index, ref fragment) in internal.iter().rev() {
            let Some(link) = drawn.get_mut(page).and_then(|p| p.links.get_mut(index)) else {
                continue;
            };
            match landing.get(fragment) {
                Some(&(page, y)) => link.target = LinkTarget::Page(page, y),
                None => {
                    drawn.get_mut(page).map(|p| p.links.remove(index));
                }
            }
        }

        let root_style = document
            .get_node(root)
            .and_then(|n| n.primary_styles())
            .map(|s| margin::inherited(&s))
            .unwrap_or_default();
        let furniture = self.margin_boxes(&setups, &mut faces, &root_style)?;
        // The margin boxes over the page background, under the page area.
        for (page, boxes) in drawn.iter_mut().zip(furniture) {
            let at = usize::from(canvas.is_some());
            page.ops.splice(at..at, boxes);
        }
        let title = document
            .query_selector("head > title")
            .ok()
            .flatten()
            .and_then(|id| document.get_node(id))
            .map(|n| n.text_content().split_ascii_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|t| !t.is_empty());
        // An internal link to no element, as Chromium's, goes nowhere.
        for (_, href, _) in &anchors {
            if let Some(fragment) = href.strip_prefix('#')
                && !ids.contains_key(fragment)
            {
                self.warn(format!("link '{href}' not emitted: no element has the id '{fragment}'"));
            }
        }
        Ok(Paged {
            title,
            faces: faces.list,
            fonts: faces.fonts,
            pages: drawn,
        })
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

/// A link's boxes, its URL and its title. A box with a baseline is a line's glyph runs, which move with their line as
/// its text does (overhanging the break into the page above as in Chromium, never into the page below); one without, a
/// link box, which breaks with the page.
type LinkBoxes = (Vec<(Rect, Option<f64>)>, String, Option<String>);

/// The canvas laid out at one width (`Renderer::paginate`), in canvas px.
struct Laid {
    /// The content area it is laid out at, and the first page's, which sticky boxes stick in.
    area: (f64, f64),
    scrollport: (f64, f64),
    ops: Vec<Op>,
    /// The `box-decoration-break: clone` boxes the walk marked (`Clones`).
    boxes: Vec<Rect>,
    breaks: Vec<Break>,
    rows: Vec<Row>,
    length: f64,
    /// Each link's boxes, its URL and its title, but a fixed box's.
    links: Vec<LinkBoxes>,
    /// Where each fixed box paints, in paint order: before the op of `ops` at that index.
    fixed: Vec<usize>,
    /// Where each element with an id has its top left corner.
    targets: HashMap<String, (f64, f64)>,
}

/// A document laid out into pages.
pub(crate) struct Paged {
    pub(crate) title: Option<String>,
    /// The face of each font in `fonts`, as a display list names it.
    pub(crate) faces: Vec<Face>,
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
            Op::Stroke { path, width, .. } => {
                let half = f64::from(*width) / 2.0;
                if overlaps(path.bounding_box().inflate(half, half)) {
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

/// Where the canvas point at `x`, `y` of a shape whose top is at `top` lands on the stitched canvas the pages cut
/// (`Shift::y_on`).
fn stitched(shifts: &[Shift], x: f64, y: f64, top: f64) -> f64 {
    let (mut y, mut top) = (y, top);
    for shift in shifts {
        // A shift moves nothing above the page it was made on, nor does any later one.
        if y < shift.top {
            break;
        }
        (y, top) = (shift.y_on(x, y, top), shift.y_on(x, top, top));
    }
    y
}

/// The `box-decoration-break: clone` boxes the walk marked, in paint order, and the pages their fragments fall on.
struct Clones<'a> {
    boxes: &'a [Rect],
    next: usize,
    pages: &'a [Page],
    shifts: &'a [Shift],
}

/// `ops` with each point moved down the page to `to(x, y, top)`, `x` being the op's centre (a text run's start)
/// and `top` the op's top: a path
/// point by point, so a box grows with what it holds; a text run, an image and a transformed group whole; a gradient
/// stretched with its box; a shadow's mask by repeating its middle row. With `clones`, each group the walk marked as a
/// clone box's decorations is painted once per fragment instead (`fragments`).
fn reshape(ops: &[Op], to: &dyn Fn(f64, f64, f64) -> f64, mut clones: Option<&mut Clones>) -> Vec<Op> {
    let mut out = Vec::with_capacity(ops.len());
    for op in ops {
        let moved = match op {
            Op::Fill { path, even_odd, color } => {
                // A fill starting between where a page ends and the next one starts (a collapsed border two table rows
                // share) shows on both pages, as in Chromium.
                let b = path.bounding_box();
                let probe = b.y0 + 1e-3;
                if to(b.center().x, probe, f64::NAN) != to(b.center().x, probe, probe) {
                    out.push(Op::Fill {
                        path: bend(path, &|x, y, _| to(x, y, f64::NAN)),
                        even_odd: *even_odd,
                        color: *color,
                    });
                }
                Op::Fill {
                    path: bend(path, to),
                    even_odd: *even_odd,
                    color: *color,
                }
            }
            Op::Stroke { path, width, color } => Op::Stroke {
                path: bend(path, to),
                width: *width,
                color: *color,
            },
            Op::Gradient { path, gradient, stops } => {
                let b = path.bounding_box();
                let x = b.center().x;
                let (top, bottom) = (to(x, b.y0, b.y0), to(x, b.y1, b.y0));
                let scale = if b.height() > 0.0 { (bottom - top) / b.height() } else { 1.0 };
                let along = |y: f32| (top + (f64::from(y) - b.y0) * scale) as f32;
                let gradient = match *gradient {
                    Gradient::Linear { x1, y1, x2, y2 } => Gradient::Linear {
                        x1,
                        y1: along(y1),
                        x2,
                        y2: along(y2),
                    },
                    Gradient::Radial { cx, cy, rx, ry } => Gradient::Radial {
                        cx,
                        cy: along(cy),
                        rx,
                        ry: if scale > 0.0 { (f64::from(ry) * scale) as f32 } else { ry },
                    },
                };
                Op::Gradient {
                    path: bend(path, to),
                    gradient,
                    stops: stops.clone(),
                }
            }
            Op::Image { x, y, width, height, src } => Op::Image {
                x: *x,
                y: to(f64::from(*x + width / 2.0), f64::from(*y), f64::from(*y)) as f32,
                width: *width,
                height: *height,
                src: src.clone(),
            },
            // Half a px into the run's first glyph: its pen start is the unrounded content edge of its box, which may sit
            // up to half a device px left of the box's snapped edge, in the column to its left.
            Op::Text(run) => Op::Text(crate::display_list::TextRun {
                y: to(f64::from(run.x) + 0.5, f64::from(run.y), f64::from(run.y)) as f32,
                ..run.clone()
            }),
            Op::Shadow {
                x,
                y,
                width,
                height,
                color,
                alpha,
            } => {
                let cx = f64::from(*x) + f64::from(*width) / 2.0;
                let top = to(cx, f64::from(*y), f64::from(*y)).round();
                let rows = (to(cx, f64::from(*y) + f64::from(*height), f64::from(*y)) - top).round().max(0.0) as u32;
                // The mask's top half from its top, its bottom half from its bottom, the middle row repeated between.
                let (w, h, n) = (*width as usize, *height as usize, rows as usize);
                let mut mask = Vec::with_capacity(w * n);
                for r in 0..n {
                    let source = if h == 0 {
                        0
                    } else if r < n / 2 {
                        r.min(h / 2)
                    } else {
                        (h + r).saturating_sub(n).max(h / 2).min(h - 1)
                    };
                    mask.extend_from_slice(alpha.get(source * w..(source + 1) * w).unwrap_or_default());
                }
                Op::Shadow {
                    x: *x,
                    y: top as i32,
                    width: *width,
                    height: if mask.len() == w * n { rows } else { 0 },
                    color: *color,
                    alpha: mask.into(),
                }
            }
            Op::Clip { path, ops } => Op::Clip {
                path: bend(path, to),
                ops: reshape(ops, to, clones.as_deref_mut()),
            },
            Op::Opacity { opacity, ops } if *opacity >= 1.0 && clones.is_some() => {
                if let Some(clones) = clones.as_deref_mut() {
                    out.extend(fragments(clones, ops));
                }
                continue;
            }
            Op::Opacity { opacity, ops } => Op::Opacity {
                opacity: *opacity,
                ops: reshape(ops, to, clones.as_deref_mut()),
            },
            Op::Transform { matrix, ops } => {
                // A transformed box does not break: it moves whole, by as much as its top.
                // shortcut: a transformed box a break crosses is not stretched (its background stays its height);
                // bend transformed paths if documents need it.
                let mut bounds: Option<Rect> = None;
                extent(ops, Affine::new(matrix.map(f64::from)), &mut bounds);
                let dy = bounds.map_or(0.0, |b| to(b.center().x, b.y0, b.y0) - b.y0);
                let mut matrix = *matrix;
                matrix[5] += dy as f32;
                // A clone box inside it does not break either: its decorations stay as they are.
                let mut ops = ops.clone();
                if let Some(clones) = clones.as_deref_mut() {
                    ops = reshape(&ops, &|_, y, _| y, Some(clones));
                }
                Op::Transform { matrix, ops }
            }
        };
        out.push(moved);
    }
    out
}

/// A clone box's decorations, the next marked one's (`Clones`), painted on each of its fragments: each fragment its own
/// box, from the box's top or its page's, to the box's bottom or its page's end (CSS Fragmentation 3 §5.4).
fn fragments(clones: &mut Clones, ops: &[Op]) -> Vec<Op> {
    let Some(&b) = clones.boxes.get(clones.next) else {
        return ops.to_vec();
    };
    clones.next += 1;
    let x = b.center().x;
    let (top, bottom) = (stitched(clones.shifts, x, b.y0, b.y0), stitched(clones.shifts, x, b.y1, b.y0));
    let middle = (b.y0 + b.y1) / 2.0;
    let mut out = Vec::new();
    for page in clones.pages {
        let end = if page.footer.is_some() { page.to } else { page.end };
        if top >= end - 0.5 || bottom <= page.from + 0.5 {
            continue;
        }
        let (f0, f1) = (top.max(page.from), bottom.min(end));
        // Its top edge from the fragment's top, its bottom edge from the fragment's bottom.
        let anchored = reshape(ops, &|_, y, _| if y <= middle { f0 + (y - b.y0) } else { f1 - (b.y1 - y) }, None);
        out.push(Op::Clip {
            path: rect_path(
                -CANVAS_REACH as f32,
                page.from as f32,
                (2.0 * CANVAS_REACH) as f32,
                (end - page.from) as f32,
                0.0,
            ),
            ops: anchored,
        });
    }
    out
}

/// `path` with each point moved down the page to `to(x, y)`, `x` being the path's centre.
fn bend(path: &BezPath, to: &dyn Fn(f64, f64, f64) -> f64) -> BezPath {
    let b = path.bounding_box();
    let x = b.center().x;
    let at = |p: kurbo::Point| kurbo::Point::new(p.x, to(x, p.y, b.y0));
    let mut out = BezPath::new();
    for el in path.elements() {
        out.push(match *el {
            PathEl::MoveTo(p) => PathEl::MoveTo(at(p)),
            PathEl::LineTo(p) => PathEl::LineTo(at(p)),
            PathEl::QuadTo(a, p) => PathEl::QuadTo(at(a), at(p)),
            PathEl::CurveTo(a, c, p) => PathEl::CurveTo(at(a), at(c), at(p)),
            PathEl::ClosePath => PathEl::ClosePath,
        });
    }
    out
}

/// Adds to `bounds` the bounds of `ops` under `affine` (a text run by its pen's start).
fn extent(ops: &[Op], affine: Affine, bounds: &mut Option<Rect>) {
    for op in ops {
        let rect = match op {
            Op::Fill { path, .. } | Op::Gradient { path, .. } => path.bounding_box(),
            Op::Stroke { path, width, .. } => path.bounding_box().inflate(f64::from(*width) / 2.0, f64::from(*width) / 2.0),
            Op::Image { x, y, width, height, .. } => Rect::new(f64::from(*x), f64::from(*y), f64::from(x + width), f64::from(y + height)),
            Op::Shadow { x, y, width, height, .. } => Rect::new(
                f64::from(*x),
                f64::from(*y),
                f64::from(*x) + f64::from(*width),
                f64::from(*y) + f64::from(*height),
            ),
            Op::Text(run) => Rect::new(f64::from(run.x), f64::from(run.y), f64::from(run.x), f64::from(run.y)),
            Op::Clip { ops, .. } | Op::Opacity { ops, .. } => {
                extent(ops, affine, bounds);
                continue;
            }
            Op::Transform { matrix, ops } => {
                extent(ops, affine * Affine::new(matrix.map(f64::from)), bounds);
                continue;
            }
        };
        let rect = affine.transform_rect_bbox(rect);
        *bounds = Some(bounds.map_or(rect, |b| b.union(rect)));
    }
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

/// The page name the box `id` is on: its used `page`, its own value or its nearest ancestor's not `auto`, "" for none
/// (CSS Paged Media 3 §6.1). Names match by case, as Chromium's.
fn page_name(walk: &Walk, id: NodeId) -> Result<String, String> {
    let mut at = Some(id);
    while let Some(id) = at {
        let node = walk.node(id)?;
        if let Some(styles) = node.primary_styles()
            && let Some(value) = styles.custom_properties().get_for_cssom(&style::Atom::from("pdflapas-page"))
            && let Some(value) = value.as_universal()
            && value.css.trim() != "auto"
        {
            return Ok(value.css.trim().to_owned());
        }
        at = node.parent;
    }
    Ok(String::new())
}

/// The page name at the start (`after` false) or end of the box `id`: its first (last) in-flow descendant's, down to
/// an inline formatting context, as Chromium propagates it (CSS Paged Media 3 §6.1, start and end page values). A table
/// takes its first (last) row's; a box whose items sit side by side, one name at both ends (`side_page`).
fn edge_page(walk: &Walk, id: NodeId, after: bool) -> Result<String, String> {
    let mut at = id;
    loop {
        let node = walk.node(at)?;
        if node.flags.is_inline_root() {
            break;
        }
        if let Some(SpecialElementData::TableRoot(table)) = node.element_data().map(|e| &e.special_data) {
            let row = if after { table.rows.len().checked_sub(1) } else { Some(0) };
            return match row {
                Some(row) => row_page(walk, at, row),
                None => page_name(walk, at),
            };
        }
        if node.primary_styles().is_some_and(|s| side_by_side(&s)) {
            return side_page(walk, at, &in_flow(walk, at)?);
        }
        let kids = in_flow(walk, at)?;
        let Some(&kid) = (if after { kids.last() } else { kids.first() }) else {
            break;
        };
        at = kid;
    }
    page_name(walk, at)
}

/// Whether a box with `styles` lays its items out side by side, in rows: a grid container or a row flex container.
fn side_by_side(styles: &ComputedValues) -> bool {
    use style::computed_values::flex_direction::T as Direction;
    match styles.get_box().display.inside() {
        DisplayInside::Grid => true,
        DisplayInside::Flex => matches!(styles.get_position().flex_direction, Direction::Row | Direction::RowReverse),
        _ => false,
    }
}

/// The page name of the box `id` whose `items` sit side by side (a row flex container, a grid container, a table row),
/// at its start and its end: the first item's start page name other than the box's own, else the box's own. Chromium
/// gives such a box one name and breaks between none of its items or rows for a change of name.
fn side_page(walk: &Walk, id: NodeId, items: &[NodeId]) -> Result<String, String> {
    let own = page_name(walk, id)?;
    for &item in items {
        let name = edge_page(walk, item, false)?;
        if name != own {
            return Ok(name);
        }
    }
    Ok(own)
}

/// The page name of the row at `index` of the table `id` (`side_page` over its cells); a change of it between rows
/// breaks.
fn row_page(walk: &Walk, id: NodeId, index: usize) -> Result<String, String> {
    let Some(SpecialElementData::TableRoot(table)) = walk.node(id)?.element_data().map(|e| &e.special_data) else {
        return Err("internal: not a table".into());
    };
    let Some(row) = table.rows.get(index) else {
        return Err("internal: no table row".into());
    };
    let mut cells = Vec::new();
    for cell in &table.cells {
        if usize::from(cell.row) == index {
            cells.push(cell.node_id);
        }
    }
    side_page(walk, row.node_id, &cells)
}

/// Moves each `position: sticky` box of `document` where Chromium prints it: as scrolled to the top, its scrollport
/// the first page's content area `(width, height)`, each inset edge kept that far inside it, within its containing
/// block (CSS Positioned Layout 3 §3.4). A box at the document's start moves to its `top`; one past the first page,
/// to its `bottom` above the first page's end, as far as its containing block lets it.
fn stick(document: &mut HtmlDocument, (width, height): (f64, f64)) -> Result<(), String> {
    let all = document
        .query_selector_all("*")
        .map_err(|_| "internal: the universal selector does not parse")?;
    for id in all {
        let Some(node) = document.get_node(id) else { continue };
        let Some(styles) = node.primary_styles() else { continue };
        if styles.get_box().position != style::computed_values::position::T::Sticky || styles.get_box().display.is_none() {
            continue;
        }
        let inset = |value: &style::values::computed::Inset, basis: f64| match value {
            style::values::generics::position::GenericInset::LengthPercentage(lp) => {
                Some(f64::from(lp.resolve(style::values::computed::Length::new(basis as f32)).px()))
            }
            _ => None,
        };
        let position = styles.get_position();
        let (top, bottom) = (inset(&position.top, height), inset(&position.bottom, height));
        let (left, right) = (inset(&position.left, width), inset(&position.right, width));
        let Some(block) = node.containing_block().and_then(|cb| document.get_node(cb)) else {
            continue;
        };
        let layout = node.final_layout();
        let (at, b) = (node.absolute_position(0.0, 0.0), block.absolute_position(0.0, 0.0));
        let outer = block.final_layout();
        // Along one axis: the box's border box from `start` to `end`, its margins, its containing block's content box.
        let shift = |(start, end): (f64, f64), (before, after): (f64, f64), (c0, c1): (f64, f64), (low, high): (Option<f64>, Option<f64>), port: f64| {
            if let Some(low) = low
                && start < low
            {
                return (low - start).min(c1 - end - after).max(0.0);
            }
            if let Some(high) = high
                && end > port - high
            {
                return (port - high - end).max(c0 - start + before).min(0.0);
            }
            0.0
        };
        let dy = shift(
            (f64::from(at.y), f64::from(at.y + layout.size.height)),
            (f64::from(layout.margin.top), f64::from(layout.margin.bottom)),
            (
                f64::from(b.y + outer.border.top + outer.padding.top),
                f64::from(b.y + outer.size.height - outer.border.bottom - outer.padding.bottom),
            ),
            (top, bottom),
            height,
        );
        let dx = shift(
            (f64::from(at.x), f64::from(at.x + layout.size.width)),
            (f64::from(layout.margin.left), f64::from(layout.margin.right)),
            (
                f64::from(b.x + outer.border.left + outer.padding.left),
                f64::from(b.x + outer.size.width - outer.border.right - outer.padding.right),
            ),
            (left, right),
            width,
        );
        drop(styles);
        if let Some(node) = document.get_node_mut(id) {
            let location = &mut node.final_layout_mut().location;
            location.x += dx as f32;
            location.y += dy as f32;
        }
    }
    Ok(())
}

/// Whether a box with `styles` fragments by its children for `break-before` and `break-after`: a block container in
/// normal flow. A flex or grid container, a transformed box and a replaced element pass none on.
fn breakable_block(styles: &ComputedValues) -> bool {
    let b = styles.get_box();
    matches!(b.display.inside(), DisplayInside::Flow | DisplayInside::FlowRoot)
        && b.display.outside() == style::values::specified::box_::DisplayOutside::Block
        && b.transform.0.is_empty()
}

/// Whether `styles` avoid breaks inside its box (`break-inside: avoid`): 1 if so.
fn avoids(styles: &ComputedValues) -> u32 {
    u32::from(matches!(property(styles, "pdflapas-break-inside").as_deref(), Some("avoid" | "avoid-page")))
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

/// A box of a row that breaks inside (a flex or grid item, a table cell) as a column: its extent, content and breaks;
/// it reaches the row's `bottom` if stretched.
fn column(walk: &Walk, id: NodeId, bottom: f64, page: f64) -> Result<Column, String> {
    let node = walk.node(id)?;
    let p = node.absolute_position(0.0, 0.0);
    let layout = node.final_layout();
    let mut breaks = Vec::new();
    // shortcut: a row inside a box of a row does not break inside, so a box taller than the page in it is cut where the
    // page ends; break nested rows if documents need it.
    let end = collect(walk, id, 0, (0.0, 0.0), page, &mut breaks, &mut Vec::new())?;
    Ok(Column {
        x0: f64::from(p.x),
        x1: f64::from(p.x + layout.size.width),
        top: f64::from(p.y + layout.border.top + layout.padding.top),
        end,
        below: f64::from(layout.padding.bottom + layout.border.bottom),
        stretched: f64::from(p.y + layout.size.height) >= bottom - 0.5,
        avoid: node.primary_styles().map_or(0, |s| avoids(&s)),
        breaks,
    })
}

/// Adds to `breaks` the places the box `id` breaks: between its block children, flex lines and grid rows, between
/// its lines, between its table rows and in its empty end; and to `rows` its flex lines, grid rows and table rows of
/// boxes side by side, which break inside each box. `avoid` counts the `break-inside: avoid` boxes around it, `inset`
/// sums the `box-decoration-break: clone` boxes' (`Break::inset`). Returns where its content ends.
fn collect(walk: &Walk, id: NodeId, avoid: u32, inset: (f64, f64), page: f64, breaks: &mut Vec<Break>, rows: &mut Vec<Row>) -> Result<f64, String> {
    let node = walk.node(id)?;
    let p = node.absolute_position(0.0, 0.0);
    let layout = node.final_layout();
    let bottom = f64::from(p.y + layout.size.height);
    let Some(styles) = node.primary_styles() else { return Ok(bottom) };
    let b = styles.get_box();
    // A block container, flex or grid container in normal flow, or a table cell, breaks inside; a transformed box and
    // a replaced element (an `<img>` or `<svg>`, whatever its `display`) do not.
    let breakable = b.transform.0.is_empty()
        && !walk.pictures.contains_key(&id)
        && (b.display == style::values::specified::box_::Display::TableCell
            || (b.display.outside() == style::values::specified::box_::DisplayOutside::Block
                && matches!(
                    b.display.inside(),
                    DisplayInside::Flow | DisplayInside::FlowRoot | DisplayInside::Flex | DisplayInside::Grid
                )));
    if b.display.is_none() || (id != walk.document.root_element().id && !breakable) {
        if let Some(SpecialElementData::TableRoot(_)) = node.element_data().map(|e| &e.special_data) {
            table(walk, id, avoid, inset, page, breaks, rows)?;
        }
        return Ok(bottom);
    }
    let avoid = avoid + avoids(&styles);
    let inset = if styles.get_border().box_decoration_break == BoxDecorationBreak::Clone {
        (
            inset.0 + f64::from(layout.border.top + layout.padding.top),
            inset.1 + f64::from(layout.padding.bottom + layout.border.bottom),
        )
    } else {
        inset
    };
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
        let mut lines: Vec<(f64, f64)> = Vec::new();
        for line in text.layout.lines() {
            let m = line.metrics();
            lines.push((y + f64::from(m.block_min_coord), y + f64::from(m.block_max_coord)));
        }
        let mut previous: Option<f64> = None;
        for (index, &(top, bottom)) in lines.iter().enumerate() {
            if let Some(end) = previous {
                let against = index < orphans || lines.len() - index < widows;
                breaks.push(Break {
                    avoid: avoid + u32::from(against),
                    inset,
                    ..Break::at(end, top.max(end))
                });
            }
            previous = Some(bottom);
        }
        last = last.max(previous.unwrap_or(last));
    } else {
        // The boxes that break as one: each block child alone; in a flex or grid container, the items whose boxes
        // overlap down the page (a flex line, a grid row), from the top.
        let mut kids: Vec<(NodeId, f64, f64)> = Vec::new();
        for kid in in_flow(walk, id)? {
            let kid_node = walk.node(kid)?;
            let top = f64::from(kid_node.absolute_position(0.0, 0.0).y);
            kids.push((kid, top, top + f64::from(kid_node.final_layout().size.height)));
        }
        let banded = matches!(b.display.inside(), DisplayInside::Flex | DisplayInside::Grid);
        if banded {
            kids.sort_by(|a, b| a.1.total_cmp(&b.1));
        }
        let mut groups: Vec<(f64, f64, Vec<NodeId>)> = Vec::new();
        for (kid, top, bottom) in kids {
            if banded
                && let Some(group) = groups.last_mut()
                && top < group.1 - 0.5
            {
                group.1 = group.1.max(bottom);
                group.2.push(kid);
                continue;
            }
            groups.push((top, bottom, vec![kid]));
        }
        // Items side by side carry one page name (`side_page`): no change of it breaks between their rows.
        let named = !(banded && side_by_side(&styles));
        let mut previous: Option<(NodeId, f64)> = None;
        for (top, bottom, items) in groups {
            let (Some(&first), Some(&final_item)) = (items.first(), items.last()) else {
                continue;
            };
            if let Some((before, end)) = previous {
                let (after_forced, after_avoid) = edge_break(walk, before, true)?;
                let (before_forced, before_avoid) = edge_break(walk, first, false)?;
                // A change of page name forces a break, whatever avoids one (as Chromium prints it).
                let page = if named {
                    let name = edge_page(walk, first, false)?;
                    (edge_page(walk, before, true)? != name).then_some((name, first))
                } else {
                    None
                };
                let forced = before_forced || after_forced || page.is_some();
                // A forced break keeps the next box's top margin, an unforced one truncates it.
                let margin = f64::from(walk.node(first)?.final_layout().margin.top);
                let start = if !forced { top } else { (top - margin).max(end) };
                breaks.push(Break {
                    forced,
                    avoid: avoid + u32::from(after_avoid) + u32::from(before_avoid),
                    inset,
                    page,
                    ..Break::at(end, start.max(end))
                });
            }
            if let [kid] = items[..] {
                collect(walk, kid, avoid, inset, page, breaks, rows)?;
            } else {
                let mut columns = Vec::new();
                for &item in &items {
                    columns.push(column(walk, item, bottom, page)?);
                }
                rows.push(Row {
                    top,
                    bottom,
                    avoid,
                    inset,
                    header: None,
                    footer: None,
                    columns,
                });
            }
            previous = Some((final_item, bottom));
            // The last box's bottom margin is no empty end: an auto height ends there.
            for &item in &items {
                let item_node = walk.node(item)?;
                let item_bottom = f64::from(item_node.absolute_position(0.0, 0.0).y + item_node.final_layout().size.height);
                last = last.max(item_bottom + f64::from(item_node.final_layout().margin.bottom));
            }
        }
    }
    // The empty end of a box taller than its content (a `height` or `min-height`) breaks anywhere.
    if content_bottom > last + 0.5 {
        breaks.push(Break {
            span_to: content_bottom,
            avoid,
            inset,
            ..Break::at(last, last)
        });
    }
    Ok(last)
}

/// Adds to `breaks` the places the table `id` breaks: between its rows, each page after the first repeating its
/// header rows and each but the last its footer rows (when they take at most half the page together); and to `rows`
/// its body rows, which break inside their cells.
fn table(walk: &Walk, id: NodeId, avoid: u32, inset: (f64, f64), page: f64, breaks: &mut Vec<Break>, rows: &mut Vec<Row>) -> Result<(), String> {
    let node = walk.node(id)?;
    let Some(SpecialElementData::TableRoot(table)) = node.element_data().map(|e| &e.special_data) else {
        return Ok(());
    };
    let Some(styles) = node.primary_styles() else { return Ok(()) };
    let avoid = avoid + avoids(&styles);
    let p = node.absolute_position(0.0, 0.0);
    let (x0, x1) = (f64::from(p.x), f64::from(p.x + node.final_layout().size.width));
    // Each row's extent, from the cells that start and end in it; and the rows a cell spans across.
    let count = table.rows.len();
    let mut tops = vec![f64::INFINITY; count];
    let mut bottoms = vec![f64::NEG_INFINITY; count];
    let mut spanned = vec![false; count];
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
            // A change of page name forces a break, whatever avoids one (as Chromium prints it).
            let name = row_page(walk, id, index)?;
            let page = (row_page(walk, id, before)? != name).then_some((name, row.node_id));
            let forced = before_forced || after_forced || page.is_some();
            let against = u32::from(after_avoid) + u32::from(before_avoid) + u32::from(spanned.get(index).copied().unwrap_or(false));
            breaks.push(Break {
                forced,
                avoid: avoid + against,
                header,
                footer,
                inset,
                page,
                // A collapsed border shared by the two rows shows on both pages, as in Chromium.
                ..Break::at(end, top)
            });
        }
        previous = Some((index, bottom));
        // A row whose cells break inside, unless a cell spans it.
        // shortcut: a row a `rowspan` cell starts in or crosses breaks only between rows, so such a row taller than the
        // page is cut where the page ends; break spanned rows if documents need it.
        let multi_row = table.cells.iter().any(|c| usize::from(c.row) == index && c.rowspan > 1);
        if spanned.get(index).copied().unwrap_or(false) || multi_row {
            continue;
        }
        let mut columns = Vec::new();
        for cell in table.cells.iter().filter(|c| usize::from(c.row) == index) {
            columns.push(column(walk, cell.node_id, bottom, page)?);
        }
        let row_avoid = walk.node(row.node_id)?.primary_styles().map_or(0, |s| avoids(&s));
        // The rest of a cell starts below its half of a collapsed border it shares with the row above, as in Chromium.
        let shared = index
            .checked_sub(1)
            .and_then(|i| bottoms.get(i))
            .map_or(0.0, |&b| if b.is_finite() { (b - top).max(0.0) } else { 0.0 });
        rows.push(Row {
            top,
            bottom,
            avoid: avoid + row_avoid,
            inset: (inset.0 + shared / 2.0, inset.1),
            header,
            footer,
            columns,
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{DocumentConfig, DrawnPage, HtmlDocument, LinkTarget, MAX_ELEMENT_DEPTH, Paged, dom};
    use crate::Renderer;
    use crate::color::Rgba;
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
                    Op::Stroke { path, width, color: c } if *c == color => {
                        let b = path.bounding_box().inflate(0.0, f64::from(*width) / 2.0);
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
    fn breaks_each_item_of_a_flex_line_grid_row_and_table_row_at_its_own_lines() {
        let lines = |tag: &str, count: u32| (1..=count).map(|i| format!("{tag}{i}")).collect::<Vec<_>>().join("<br>");
        // A 150 px spacer leaves 138 px: six lines of the tall item, five of the short one (widows keep two for the
        // next page), the rest of each on the next page, what follows after the taller.
        let row = format!(
            "<div style=\"height: 150px\"></div><div class=\"row\"><div>{}</div><div>{}</div></div><p>after</p>",
            lines("a", 20),
            lines("b", 7)
        );
        let first = "a1 a2 a3 a4 a5 a6 b1 b2 b3 b4 b5";
        let second = "a7 a8 a9 a10 a11 a12 a13 a14 a15 a16 a17 a18 a19 a20 b6 b7";
        for css in [
            ".row { display: flex } .row > div { flex: 1 }",
            ".row { display: grid; grid-template-columns: 1fr 1fr }",
        ] {
            assert_eq!(texts(&paginate(css, &row).unwrap()), [first, second, "after"], "{css}");
        }
        let table = format!(
            "<div style=\"height: 150px\"></div><table style=\"border-spacing: 0\"><tr><td>{}</td><td>{}</td></tr></table><p>after</p>",
            lines("a", 20),
            lines("b", 7)
        );
        assert_eq!(
            texts(&paginate("td { padding: 0; vertical-align: top }", &table).unwrap()),
            [first, second, "after"]
        );

        // The second page starts each item's rest at its top: the stitched canvas from 288 px down.
        let paged = paginate(".row { display: flex } .row > div { flex: 1 }", &row).unwrap();
        let mut tops = Vec::new();
        for op in &paged.pages[1].ops {
            let Op::Clip { ops, .. } = op else { continue };
            for op in ops {
                let Op::Transform { matrix, ops } = op else { continue };
                for op in ops {
                    if let Op::Text(run) = op
                        && matches!(run.text.trim(), "a7" | "b6")
                    {
                        tops.push(f64::from(run.y + matrix[5]));
                    }
                }
            }
        }
        assert_eq!(tops.len(), 2, "{tops:?}");
        assert!((tops[0] - tops[1]).abs() < 0.01 && tops[0] > 0.0 && tops[0] < 20.0, "{tops:?}");

        // A column flex container breaks between and inside its items as blocks do.
        let column = format!(
            "<div style=\"height: 150px\"></div><div style=\"display: flex; flex-direction: column\"><div>{}</div><div>{}</div></div>",
            lines("a", 8),
            lines("b", 4)
        );
        assert_eq!(texts(&paginate("", &column).unwrap()), ["a1 a2 a3 a4 a5 a6", "a7 a8 b1 b2 b3 b4"]);

        // An item that avoids breaks inside and fits a page pushes its line.
        let avoid = format!(
            "<div style=\"height: 150px\"></div><div class=\"row\"><div style=\"break-inside: avoid\">{}</div><div>{}</div></div>",
            lines("a", 8),
            lines("b", 4)
        );
        assert_eq!(
            texts(&paginate(".row { display: flex } .row > div { flex: 1 }", &avoid).unwrap()),
            ["", "a1 a2 a3 a4 a5 a6 a7 a8 b1 b2 b3 b4"]
        );
    }

    #[test]
    fn clones_or_slices_box_decorations_at_a_break() {
        let red = Rgba(255, 0, 0, 1.0);
        let lines = (1..=12).map(|i| format!("a{i}")).collect::<Vec<_>>().join("<br>");
        let body = format!("<div style=\"height: 150px\"></div><div class=\"b\">{lines}</div>");
        let css = |extra: &str| format!(".b {{ border: 6px solid red; padding: 10px; {extra} }}");
        // Sliced, the box's lines run to the page's end; cloned, its bottom border and padding come first.
        let slice = paginate(&css(""), &body).unwrap();
        let clone = paginate(&css("box-decoration-break: clone"), &body).unwrap();
        assert_eq!(texts(&slice)[0], "a1 a2 a3 a4 a5 a6");
        assert_eq!(texts(&clone)[0], "a1 a2 a3 a4 a5");
        // Each cloned fragment draws its own border from its page's top; a sliced box draws one, broken.
        let starts = |paged: &Paged, page: usize| fills(paged, red)[page].iter().filter(|(top, _)| (top - 288.0).abs() < 0.01).count();
        assert!(starts(&clone, 1) > 0, "{:?}", fills(&clone, red));
        assert_eq!(starts(&slice, 1), 0, "{:?}", fills(&slice, red));

        // A gradient spans a sliced box across its pages and starts again in each cloned fragment.
        fn gradients(ops: &[Op], out: &mut Vec<(f64, f64)>) {
            for op in ops {
                match op {
                    Op::Gradient { path, .. } => out.push((path.bounding_box().y0, path.bounding_box().y1)),
                    Op::Clip { ops, .. } | Op::Opacity { ops, .. } | Op::Transform { ops, .. } => gradients(ops, out),
                    _ => {}
                }
            }
        }
        let gradient = |extra: &str| {
            let paged = paginate(&format!(".b {{ padding: 10px; background: linear-gradient(red, blue); {extra} }}"), &body).unwrap();
            let mut out = Vec::new();
            gradients(&paged.pages[1].ops, &mut out);
            out
        };
        assert!(gradient("").iter().all(|&(top, bottom)| top < 288.0 && bottom > 288.0), "{:?}", gradient(""));
        assert!(
            gradient("box-decoration-break: clone").iter().all(|&(top, _)| top >= 288.0 - 0.01),
            "{:?}",
            gradient("box-decoration-break: clone")
        );
        assert!(!gradient("").is_empty() && !gradient("box-decoration-break: clone").is_empty());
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

    #[test]
    fn rounds_metrics_and_box_edges_to_the_print_zoom_as_chromium() {
        if liberation_sans().is_none() {
            return eprintln!("Liberation Sans not installed: the print zoom not checked");
        }
        // Liberation Sans 14px (Arial's metrics) has a 12.67 px ascent, 2.97 px descent and 0.46 px line gap. Chromium
        // prints at Puppeteer's zoom of 8 and rounds each to 1/8 px, a 16.125 px normal line; a document naming a viewport
        // unit Puppeteer prints unzoomed, so they round to whole px there, a 16 px line (#952).
        let gap = |css: &str| {
            let paged = paginate(&format!("p {{ font: 14px Arial }} {css}"), "<p>alpha<br>bravo</p>").unwrap();
            run(&paged, 0, "bravo").3 - run(&paged, 0, "alpha").3
        };
        assert_eq!(gap(""), 16.125);
        assert_eq!(gap("div { height: 1vh }"), 16.0);
        // Box edges snap to the same grid: bold 18px text's 20.75 px line in 4 px of padding and 2 px borders is a
        // 32.75 px box, as Chromium paints it, not Blitz's whole 33 px (the CSS suite's `inheritance` fixture).
        let red = Rgba(255, 0, 0, 1.0);
        let paged = paginate("", "<div style=\"font: bold 18px Arial; border: 2px solid #ff0000; padding: 4px\">dolor</div>").unwrap();
        let (mut top, mut bottom) = (f64::INFINITY, f64::NEG_INFINITY);
        for (y, height) in &fills(&paged, red)[0] {
            (top, bottom) = (top.min(*y), bottom.max(y + height));
        }
        assert_eq!(bottom - top, 32.75);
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
    fn repeats_fixed_boxes_on_every_page() {
        // As Chromium prints them: placed once against the first page's content area, on every page over the rest.
        let css = "@page { margin: 20px } .h { position: fixed; top: 0; left: 0 } .f { position: fixed; bottom: 0; right: 0 }";
        let body = format!(
            "{}<div class=\"f\"><a href=\"https://example.com/\">F</a></div><div class=\"h\">H</div>",
            blocks(&["A", "B", "C", "D"], 100)
        );
        let paged = paginate(css, &body).unwrap();
        assert_eq!(texts(&paged), ["A B F H", "C D F H"]);
        for page in 0..2 {
            let (h, f) = (run(&paged, page, "H"), run(&paged, page, "F"));
            assert_eq!((h.1, h.3.round()), (20.0, 37.0), "{h:?}");
            // The footer's bottom at the content area's (288 - 20 px), its right at 384 - 20 px.
            assert_eq!((f.2.round(), f.3.round()), (364.0, 265.0), "{f:?}");
            let links = &paged.pages[page].links;
            assert_eq!(links.len(), 1, "{links:?}");
            assert_eq!(links[0].rect.y1.round(), 269.0);
        }
    }

    #[test]
    fn paints_fixed_boxes_in_stacking_order() {
        // Each fill's colour on page `page`, in paint order.
        fn colors(ops: &[Op], out: &mut Vec<Rgba>) {
            for op in ops {
                match op {
                    Op::Fill { color, .. } => out.push(*color),
                    Op::Clip { ops, .. } | Op::Opacity { ops, .. } | Op::Transform { ops, .. } => colors(ops, out),
                    _ => {}
                }
            }
        }
        // Under the flow at a negative z-index, over it at none, under a positioned box of a higher z-index: on every
        // page, as Chromium paints them (#904).
        let css = ".f { position: fixed; top: 0; left: 0; width: 50px; height: 50px } .under { background: #00f; z-index: -1 } .mid { background: #0f0; z-index: 1 } .top { position: relative; z-index: 2; background: #ff0 } .A, .B, .C, .D { background: #f00 }";
        let body = format!(
            "<div class=\"f under\"></div><div class=\"f mid\"></div><div class=\"top\">T</div>{}",
            blocks(&["A", "B", "C", "D"], 100)
        );
        let paged = paginate(css, &body).unwrap();
        assert_eq!(paged.pages.len(), 2);
        let (blue, red, green, yellow) = (Rgba(0, 0, 255, 1.0), Rgba(255, 0, 0, 1.0), Rgba(0, 255, 0, 1.0), Rgba(255, 255, 0, 1.0));
        for page in &paged.pages {
            let mut order = Vec::new();
            colors(&page.ops, &mut order);
            order.dedup();
            order.retain(|c| [blue, red, green, yellow].contains(c));
            let expected: &[Rgba] = if order.contains(&yellow) {
                &[blue, red, green, yellow]
            } else {
                &[blue, red, green]
            };
            assert_eq!(order, expected);
        }
    }

    #[test]
    fn moves_sticky_boxes_as_scrolled_to_the_top() {
        // A sticky box at the document's start moves down to its `top`, within its containing block; one further
        // down stays.
        let css = ".s { position: sticky; top: 50px }";
        let paged = paginate(
            css,
            &format!("<div class=\"s\">S</div>{}<div class=\"s\">T</div>", blocks(&["A", "B", "C"], 100)),
        )
        .unwrap();
        assert_eq!(run(&paged, 0, "S").3.round(), 67.0);
        // Positioned, it paints after the blocks.
        assert_eq!(texts(&paged), ["A B S", "C T"]);
        assert_eq!(run(&paged, 1, "T").3.round(), 117.0);
        let held = paginate(css, "<div style=\"height: 60px\"><div class=\"s\">S</div></div>").unwrap();
        assert_eq!(run(&held, 0, "S").3.round(), 57.0);
    }

    #[test]
    fn breaks_and_sizes_named_pages() {
        let css = "@page wide { size: 6in 3in; margin: 10px 40px } @page wide:first { margin-top: 30px } .W, .X { page: wide }";
        let paged = paginate(css, &blocks(&["A", "W", "X", "B"], 50)).unwrap();
        // A change of page name forces a break; same-named siblings share their pages.
        assert_eq!(texts(&paged), ["A", "W X", "B"]);
        let sizes: Vec<(f64, f64)> = paged.pages.iter().map(|p| (p.width, p.height)).collect();
        assert_eq!(sizes, [(384.0, 288.0), (576.0, 288.0), (384.0, 288.0)]);
        // Laid out at the named page's content area: 576 - 80 px wide, from its margins.
        let w = run(&paged, 1, "W");
        assert_eq!((w.1, w.3.round()), (40.0, 42.0), "{w:?}");
        // The root's name gives the first page its own, with `:first`; `break-before: avoid` keeps no name together.
        let first = paginate(css, "<div class=\"W\">W</div><div style=\"break-before: avoid\">B</div>").unwrap();
        assert_eq!(texts(&first), ["W", "B"]);
        assert_eq!(run(&first, 0, "W").3.round(), 47.0);
        // `auto` takes the parent's name; a name no rule matches breaks to the default page.
        let nested = paginate(
            css,
            "<div class=\"W\">W<div style=\"page: auto\">V</div></div><div style=\"page: other\">O</div>",
        )
        .unwrap();
        assert_eq!(texts(&nested), ["W V", "O"]);
        assert_eq!(nested.pages[1].width, 384.0);
    }

    #[test]
    fn breaks_for_page_names_between_table_rows_and_names_items_side_by_side_once() {
        // As Chromium 157 prints them (#905): a change of name between table rows breaks, a row taking its first named
        // cell's; a row flex container or a grid container takes its first named item's at both ends and breaks
        // between none of its items or rows; a column flex container breaks between its items as a block does.
        let css = ".b { page: b }";
        let cases = [
            (
                "<div>x</div><table><tr><td>A</td></tr><tr class=\"b\"><td>B</td></tr><tr><td>C</td></tr></table><div>E</div>",
                vec!["x A", "B", "C E"],
            ),
            (
                "<div>x</div><table><tr><td>A</td><td class=\"b\">A2</td></tr><tr><td>B</td></tr></table><div>E</div>",
                vec!["x", "A A2", "B E"],
            ),
            (
                "<div>x</div><div style=\"display: flex\"><div>A</div><div class=\"b\">B</div></div><div>C</div>",
                vec!["x", "A B", "C"],
            ),
            (
                "<div>x</div><div style=\"display: grid; grid-template-columns: 1fr 1fr\"><div>A</div><div>B</div><div class=\"b\">C</div><div>D</div></div><div>E</div>",
                vec!["x", "A B C D", "E"],
            ),
            (
                "<div>x</div><div style=\"display: flex; flex-direction: column\"><div>A</div><div class=\"b\">B</div></div><div>C</div>",
                vec!["x A", "B", "C"],
            ),
        ];
        for (body, pages) in cases {
            assert_eq!(texts(&paginate(css, body).unwrap()), pages, "{body}");
        }
    }

    #[test]
    fn resolves_vh_against_the_first_page_in_every_run() {
        // As Chromium 157 prints it (#906): 10vh is 28.8 px on a taller named page too, the first page being 288 px tall.
        let css = "@page tall { size: 4in 5in } .tall { page: tall } .box { height: 10vh }";
        let with = paginate(css, "<div>x</div><div class=\"tall\"><div class=\"box\"></div><div>after</div></div>").unwrap();
        let without = paginate(css, "<div>x</div><div class=\"tall\"><div>after</div></div>").unwrap();
        assert_eq!(with.pages[1].height, 480.0);
        let moved = run(&with, 1, "after").3 - run(&without, 1, "after").3;
        assert!((moved - 28.8).abs() < 0.01, "{moved}");
    }

    #[test]
    fn resolves_vw_against_the_first_page_in_every_run() {
        // As Chromium 157 prints it (#914): 50vw is 192 px on a wider named page too, the first page being 384 px wide,
        // while the run's lines still fill its own 576 px.
        let css = "@page wide { size: 6in 3in } .wide { page: wide } .half { margin-left: 50vw }";
        let line = "a b c d e f g h i j k l m n o p q r s t u v w x y z a b c d e";
        let paged = paginate(
            css,
            &format!("<div>x</div><div class=\"wide\"><div class=\"half\">B</div><div>{line}</div></div>"),
        )
        .unwrap();
        assert_eq!(paged.pages[1].width, 576.0);
        assert_eq!(run(&paged, 1, "B").1, 192.0);
        let text = run(&paged, 1, line);
        assert!(text.2 > 384.0 && text.2 <= 576.0, "{text:?}");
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
        // The stitched canvas from 0, 192 and 480 px down (each page starting where the one before ends), at each
        // page's top left content corner.
        assert_eq!(offsets, [(40.0, 96.0), (20.0, -192.0), (40.0, -480.0)]);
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
                Op::Stroke { path, color, .. } => Some((kurbo::Shape::bounding_box(path), *color)),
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
    fn refuses_text_decorations_past_the_render_budget() {
        // #1023: a wave of half waves three thicknesses long across a 1e8 px letter-spacing is tens of millions of
        // curves, and past x of 1e16 a half wave no longer moves x.
        if liberation_sans().is_none() {
            return;
        }
        let start = std::time::Instant::now();
        let error = paginate("", "<span style=\"text-decoration: wavy underline; letter-spacing: 100000000px\">ab</span>")
            .err()
            .unwrap_or_default();
        assert!(
            error.contains(
                "CSS property 'text-decoration' on <span> is not drawn by the WASM renderer: the render's underlines and strikes pass 1000000 dashes and waves"
            ),
            "{error}"
        );
        assert!(start.elapsed().as_secs() < 5, "{:?}", start.elapsed());
        assert!(paginate("", "<span style=\"text-decoration: wavy underline\">ab</span>").is_ok());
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
    fn moves_a_link_line_with_its_text() {
        // Liberation Sans's 22.4 px glyph boxes overhang each 20 px line, by 1.25 px above (Chromium floors the
        // half-leading to a device px, #932) and 1.125 px below: a line pushed to the next page links from that page's
        // top, its overhang left on the page above, and the line above the break links on its own page only, as
        // Chromium's (#903). It left a 1 px link at the top of the next page.
        let body = format!("<p style=\"margin: 0\"><a href=\"https://example.com/\">{}</a></p>", "link ".repeat(200));
        let paged = paginate("", &body).unwrap();
        let rects = |page: usize| {
            let mut rects: Vec<(f64, f64)> = paged.pages[page].links.iter().map(|l| (l.rect.y0, l.rect.y1)).collect();
            rects.sort_by(|a, b| a.0.total_cmp(&b.0));
            rects
        };
        let (first, second) = (rects(0), rects(1));
        // 14 lines on the first page, the 15th's overhang at its end.
        assert_eq!(first.len(), 15, "{first:?}");
        let (last, overhang) = (first[13], first[14]);
        assert!(
            (last.1 - 281.125).abs() < 0.05 && (overhang.0 - 286.75).abs() < 0.05 && overhang.1 == 288.0,
            "{first:?}"
        );
        assert!(second.iter().all(|(y0, y1)| y1 - y0 > 20.0), "{second:?}");
        assert!(second[0].0 == 0.0 && (second[0].1 - 21.125).abs() < 0.05, "{second:?}");
    }

    #[test]
    fn leaves_the_space_at_a_wrap_out_of_a_link_line() {
        // As Chromium's (#915): "link link" wrapped into two lines links each "link" alone; the first line's box took in
        // the 5.56 px space the wrap leaves at its end.
        let widths = |body: &str| {
            let paged = paginate("", body).unwrap();
            paged.pages[0].links.iter().map(|l| l.rect.width()).collect::<Vec<_>>()
        };
        let one = widths("<a href=\"https://example.com/\">link</a>");
        let wrapped = widths("<p style=\"margin: 0; width: 60px\"><a href=\"https://example.com/\">link link</a></p>");
        assert_eq!(one.len(), 1);
        assert_eq!(wrapped.len(), 2, "{wrapped:?}");
        assert!(wrapped.iter().all(|w| (w - one[0]).abs() < 0.01), "{wrapped:?} vs {one:?}");
    }

    #[test]
    fn keeps_an_image_whole_and_truncates_the_margins_at_the_end() {
        // Each image's top and height on a page.
        fn images(ops: &[Op], dy: f32, out: &mut Vec<(f32, f32)>) {
            for op in ops {
                match op {
                    Op::Image { y, height, .. } => out.push((dy + y, *height)),
                    Op::Transform { matrix, ops } => images(ops, dy + matrix[5], out),
                    Op::Clip { ops, .. } | Op::Opacity { ops, .. } => images(ops, dy, out),
                    _ => {}
                }
            }
        }
        // A block image that does not fit goes whole to the next page, as Chromium's (#902): it was cut at the page's
        // end, as an empty box is.
        // <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>
        let svg = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMCIgaGVpZ2h0PSIxMCIvPg==";
        let body = format!("<div style=\"height: 250px\"></div><img src=\"{svg}\" style=\"display: block; width: 80px; height: 80px\"><div>after</div>");
        let paged = paginate("", &body).unwrap();
        let mut shown = Vec::new();
        for page in &paged.pages {
            let mut out = Vec::new();
            images(&page.ops, 0.0, &mut out);
            shown.push(out);
        }
        assert_eq!(shown, [vec![], vec![(0.0, 80.0)]]);
        // Bottom margins past the page's end, the last box's and its parents', add no page.
        let end = paginate(
            "body { margin-bottom: 30px }",
            "<div style=\"height: 248px\"></div><p style=\"margin: 0 0 40px\">end</p>",
        )
        .unwrap();
        assert_eq!(texts(&end), ["end"]);
    }

    #[test]
    fn places_images_at_their_fractional_layout_position() {
        // Each image's left and top on a page.
        fn images(ops: &[Op], d: (f32, f32), out: &mut Vec<(f32, f32)>) {
            for op in ops {
                match op {
                    Op::Image { x, y, .. } => out.push((d.0 + x, d.1 + y)),
                    Op::Transform { matrix, ops } => images(ops, (d.0 + matrix[4], d.1 + matrix[5]), out),
                    Op::Clip { ops, .. } | Op::Opacity { ops, .. } => images(ops, d, out),
                    _ => {}
                }
            }
        }
        // The paged `break/img-top` fixture: an image after "Lorem ", and a block image below a spacer broken across
        // pages, whose remainder is as fractional as the line holding the first image. They were at Blitz's whole px box
        // edges, 60 px and 38 px; Chromium draws them at their layout position snapped to 1/8 px, 59.625 px and 38.25 px
        // (#923). The second needs the line around the first image 44.25 px tall, as Chromium's strut ascent and descent
        // are whole device px and its half-leading floored to one (#932).
        let svg = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMCIgaGVpZ2h0PSIxMCIvPg==";
        let body = format!(
            "<div class=\"spacer\"></div><p>Lorem <img src=\"{svg}\"> ipsum</p><p>alpha bravo charlie delta echo foxtrot golf hotel india juliet</p><div class=\"spacer\"></div><img class=\"block\" src=\"{svg}\"><p>after</p>"
        );
        let paged = paginate(
            "body { margin: 16px; font: 14px/18px Arial } p { margin: 0 0 8px } img { width: 80px; height: 40px } .spacer { height: 230px } .block { display: block; width: 160px; height: 80px; margin-bottom: 8px }",
            &body,
        )
        .unwrap();
        let mut shown = Vec::new();
        for page in &paged.pages {
            images(&page.ops, (0.0, 0.0), &mut shown);
        }
        assert_eq!(shown.len(), 2, "{shown:?}");
        assert_eq!((shown[0].0, shown[1].1), (59.625, 38.25), "{shown:?}");
        // A raster image is written without /Interpolate, as Chromium writes it, so viewers resample both alike.
        let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        let mut r = Renderer::new();
        if let Some(font) = liberation_sans() {
            r.add_font(font);
        }
        let pdf = r
            .render_document(
                &format!("<!DOCTYPE html><html><head><title>t</title><style>img {{ width: 80px; height: 40px }}</style></head><body><img src=\"{png}\"></body></html>"),
                (4.0, 3.0),
            )
            .unwrap();
        assert!(pdf.windows(14).any(|w| w == b"/Subtype/Image"), "no image written");
        assert!(!pdf.windows(12).any(|w| w == b"/Interpolate"));
    }

    #[test]
    fn sizes_images_without_fonts() {
        // parley dropped a paragraph with no font for its characters, the image's object character included, so the
        // image had no box (#933). With no fonts, and with only a fallback face, it keeps its CSS size.
        let svg = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMCIgaGVpZ2h0PSIxMCIvPg==";
        let html = format!(
            "<!DOCTYPE html><html><head><title>t</title><style>img {{ width: 80px; height: 40px }}</style></head><body>x <img src=\"{svg}\"></body></html>"
        );
        let mut fonts: Vec<Option<Vec<u8>>> = vec![None];
        if let Some(font) = crate::tests::noto_sans_cjk() {
            fonts.push(Some(font));
        }
        for font in fonts {
            let mut r = Renderer::new();
            if let Some(font) = font {
                r.add_font(font);
            }
            let paged = r.paginate(&html, (4.0, 3.0)).unwrap();
            let ops = format!("{:?}", paged.pages[0].ops);
            assert!(ops.contains("width: 80.0, height: 40.0"), "{ops}");
        }
    }

    #[test]
    fn counts_depth_leniently_no_deeper_than_html5ever_builds() {
        // Tag soup: each document the lenient count refuses nests too deep in the DOM html5ever builds.
        const TAGS: [&str; 47] = [
            "<div>",
            "</div>",
            "<span>",
            "</span>",
            "<b>",
            "</b>",
            "<i>",
            "</i>",
            "<p>",
            "</p>",
            "<li>",
            "</li>",
            "<ul>",
            "</ul>",
            "<dd>",
            "<dt>",
            "</dd>",
            "<dl>",
            "<h1>",
            "<h2>",
            "</h3>",
            "<a>",
            "</a>",
            "<em>",
            "<br>",
            "<hr>",
            "<section>",
            "</section>",
            "<nobr>",
            "<!-->",
            "<!-- </div> -->",
            "<x-y>",
            "</x-y>",
            "<title></div></title>",
            "<pre>",
            "</pre>",
            "<img>",
            "<address>",
            "</address>",
            "<!doctype html>",
            "</br>",
            "<b title='</b>'>",
            "</body>",
            "<menu>",
            "<noscript>",
            "</noscript>",
            "</head>",
        ];
        let (mut seed, mut refused) = (0x2545_f491_u32, 0);
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed as usize
        };
        // `<noscript>` before and after the body starts (#1134), then the soup.
        let mut documents = vec![
            "<noscript>".repeat(257),
            format!("x{}", "<noscript>".repeat(257)),
            format!("</head>{}", "<noscript>".repeat(257)),
            format!("<noscript>{}", "<div>".repeat(257)),
            format!("<body><noscript>{}", "<div>".repeat(256)),
        ];
        for _ in 0..200 {
            // A few tags per document, so some of them nest deep.
            let mut tags = Vec::new();
            for _ in 0..5 {
                tags.push(TAGS[next() % TAGS.len()]);
            }
            let mut html = String::from("</x>");
            for _ in 0..500 {
                html += tags[next() % tags.len()];
                html += "<div>";
            }
            documents.push(html);
        }
        for html in documents {
            if dom::nests_too_deep(&html) != Some(true) {
                continue;
            }
            refused += 1;
            let document = HtmlDocument::from_html(&html, DocumentConfig::default());
            let (mut stack, mut deepest) = (vec![(document.root_node().id, 0_usize)], 0);
            while let Some((id, depth)) = stack.pop() {
                let Some(node) = document.get_node(id) else { continue };
                let depth = depth + usize::from(node.is_element());
                deepest = deepest.max(depth);
                stack.extend(node.children.iter().map(|&child| (child, depth)));
            }
            assert!(deepest > MAX_ELEMENT_DEPTH, "{deepest}: {html}");
        }
        assert!(refused > 0);
    }

    #[test]
    fn refuses_what_it_does_not_draw_and_renders_a_pdf() {
        let mut r = Renderer::new();
        let error = r
            .render_document("<ul><li style=\"list-style-type: georgian\">x</li></ul>", (4.0, 3.0))
            .unwrap_err();
        assert!(error.contains("render this document with Puppeteer"), "{error}");
        let deep = format!("{}{}", "<div>".repeat(300), "</div>".repeat(300));
        assert_eq!(
            r.render_document(&deep, (4.0, 3.0)).unwrap_err(),
            "HTML document: elements nest deeper than 256 levels"
        );
        // A stray end tag stops the strict parser before it counts any depth (#1023).
        let repaired = format!("</p>{}", "<div>".repeat(2_000));
        assert_eq!(
            r.render_document(&repaired, (4.0, 3.0)).unwrap_err(),
            "HTML document: elements nest deeper than 256 levels"
        );
        // Counted before html5ever builds it, which took 70 s at this depth (#1030).
        let start = std::time::Instant::now();
        let deep = format!("</p>{}", "<div>".repeat(100_000));
        assert_eq!(
            r.render_document(&deep, (4.0, 3.0)).unwrap_err(),
            "HTML document: elements nest deeper than 256 levels"
        );
        assert!(start.elapsed().as_secs() < 10, "{:?}", start.elapsed());
        // Markup the profile parser once read as text and html5ever reads as elements (#1110).
        let deep = "<div>".repeat(5_000);
        for html in [
            format!("<!-->{deep}-->"),
            format!("<!--->{deep}-->"),
            format!("<!-- x --!>{deep}-->"),
            format!("<math><title>{deep}</title></math>"),
            format!("<SVG><title>{deep}</title></SVG>"),
        ] {
            assert_eq!(
                r.render_document(&html, (4.0, 3.0)).unwrap_err(),
                "HTML document: elements nest deeper than 256 levels",
                "{}",
                &html[..20]
            );
        }
        // Shallow: a debug build lays out a few hundred nested blocks past the test thread's 2 MiB stack.
        assert!(r.render_document(&format!("</p>{}", "<div>".repeat(20)), (4.0, 3.0)).is_ok());
        // Unclosed paragraphs and list items close each other: hundreds of them render.
        let items = r.render_document(&format!("<ul>{}</ul>{}", "<li>x".repeat(400), "<p>y".repeat(400)), (4.0, 3.0));
        assert!(items.is_ok(), "{items:?}");
        let long = r.render_document("<div style=\"height: 10000000px\"></div>", (4.0, 3.0)).unwrap_err();
        assert_eq!(long, "HTML document: it lays out to more than the 10000 pages the WASM renderer draws");
        let pdf = r.render_document("<p>hello</p>", (4.0, 3.0)).unwrap();
        assert!(pdf.starts_with(b"%PDF"));
        assert!(r.render_document("x", (0.0, 3.0)).is_err());
    }

    #[test]
    fn refuses_a_document_without_a_root_element() {
        // The render_document fuzzer's input (#1154): `<?xml` sends Blitz to its XML parser, which builds no element.
        let mut r = Renderer::new();
        let html = "<?xml\r\r\r\r\r<style>\u{12}\r<#hpc\0";
        assert_eq!(r.render_document(html, (4.0, 3.0)).unwrap_err(), "HTML document: it has no root element");
        assert_eq!(r.document_display_list(html, (4.0, 3.0)).unwrap_err(), "HTML document: it has no root element");
        assert!(r.render_document("<p>next</p>", (4.0, 3.0)).is_ok());
    }

    #[test]
    fn lays_out_blocks_inside_math_content() {
        // The render_document fuzzer's input (#1154): a block inside `<mi>` left the layout tree inconsistent, which
        // a debug build asserts.
        let mut r = Renderer::new();
        if let Some(font) = liberation_sans() {
            r.add_font(font);
        }
        assert!(r.render_document("<math><mi>x</ath>6m<div>ath>6", (4.0, 3.0)).is_ok());
        assert!(r.render_document("<p>next</p>", (4.0, 3.0)).is_ok());
    }
}
