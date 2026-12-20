//! A paginated document's external resources (#873): the images, stylesheets and fonts its URLs name, loaded by the
//! caller (`@pdflapas/wasm`'s `loadResource`) before layout, since Blitz lays a document out synchronously. The caller
//! asks `Renderer::document_resources` which URLs a document names, loads them, and adds the bytes with
//! `Renderer::add_resource`; nested stylesheets name more URLs, so it asks again until none is new. Nothing is fetched
//! here: a URL without bytes is not loaded.
//!
//! Blitz gets stylesheets and fonts through `Preloaded`, a net provider that answers each request at once from the
//! bytes in hand. Images never reach Blitz's decoder: the walk draws them from the same bytes as data URIs, so they
//! pass the pixel limits and format sniffing data URIs pass.

use std::collections::BTreeMap;
use std::sync::Mutex;

use base64::Engine;
use blitz_dom::{BaseDocument, NodeId, local_name, ns};
use blitz_traits::net::{Bytes, NetHandler, NetProvider, Request, Url};

use crate::image::BASE64;
use crate::text::font::usable_font_file;

/// What a document loads a URL as: the `kind` `loadResource` is called with.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ResourceKind {
    /// An `<img src>` or a CSS `background-image: url()`.
    Image,
    /// A `<link rel="stylesheet" href>` or an `@import`.
    Stylesheet,
    /// An `@font-face` `src: url()`.
    Font,
}

impl ResourceKind {
    pub fn name(self) -> &'static str {
        match self {
            ResourceKind::Image => "image",
            ResourceKind::Stylesheet => "stylesheet",
            ResourceKind::Font => "font",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        [ResourceKind::Image, ResourceKind::Stylesheet, ResourceKind::Font]
            .into_iter()
            .find(|kind| kind.name() == name)
    }
}

/// The caller's resources for the next paginated document.
#[derive(Default)]
pub(crate) struct Resources {
    /// The URL the document's relative URLs resolve against, unless its `<base href>` says otherwise.
    pub(crate) base: Option<Url>,
    /// Whether the caller loads what the document names. Without a loader the document loads no file or URL, as
    /// before #873: what names one is refused.
    pub(crate) loader: bool,
    /// The bytes of each loaded resource, by its kind and absolute URL.
    pub(crate) loaded: BTreeMap<(ResourceKind, String), Bytes>,
}

/// What became of a stylesheet or font request Blitz made.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Outcome {
    Served,
    /// The caller loaded no bytes for it.
    Missing,
    /// The caller's bytes are not a font file the renderer reads.
    Invalid,
}

/// Serves the loaded stylesheets and fonts to Blitz, and records each stylesheet and font request with its outcome.
pub(crate) struct Preloaded {
    /// Each stylesheet's text with its fragmentation properties renamed (`css::rename_break_properties`, as for a
    /// `<style>`), and each font's bytes, or `Err` when they are not a font file `add_font` would take.
    served: BTreeMap<(ResourceKind, String), Result<Bytes, ()>>,
    pub(crate) requests: Mutex<Vec<(ResourceKind, String, Outcome)>>,
}

impl Preloaded {
    pub(crate) fn new(resources: &Resources) -> Self {
        let mut served = BTreeMap::new();
        for ((kind, url), bytes) in &resources.loaded {
            let entry = match kind {
                ResourceKind::Image => continue,
                // shortcut: a stylesheet is read as UTF-8 (Chromium's default), not by its @charset or BOM; decode
                // others if a document needs it.
                ResourceKind::Stylesheet => {
                    let text = String::from_utf8_lossy(bytes);
                    Ok(Bytes::from(super::css::rename_break_properties(&text).unwrap_or_else(|| text.into_owned())))
                }
                // The checks `add_font` makes, and only the formats Blitz registers (it skips a collection or WOFF).
                ResourceKind::Font => {
                    let sfnt = matches!(bytes.get(..4), Some(b"OTTO" | b"\0\x01\0\0" | b"true"));
                    if sfnt && usable_font_file(bytes) { Ok(bytes.clone()) } else { Err(()) }
                }
            };
            served.insert((*kind, url.clone()), entry);
        }
        Preloaded {
            served,
            requests: Mutex::new(Vec::new()),
        }
    }

    /// The text of the loaded stylesheet at `url`, as Blitz gets it.
    pub(crate) fn stylesheet(&self, url: &str) -> Option<&[u8]> {
        match self.served.get(&(ResourceKind::Stylesheet, url.to_owned())) {
            Some(Ok(bytes)) => Some(bytes),
            _ => None,
        }
    }

    /// Each loaded stylesheet's URL and text.
    pub(crate) fn stylesheets(&self) -> impl Iterator<Item = (&str, &[u8])> {
        self.served.iter().filter_map(|((kind, url), bytes)| match (kind, bytes) {
            (ResourceKind::Stylesheet, Ok(bytes)) => Some((url.as_str(), &bytes[..])),
            _ => None,
        })
    }

    /// The stylesheet and font requests so far, each once, in the order Blitz first made them.
    pub(crate) fn requests(&self) -> Vec<(ResourceKind, String, Outcome)> {
        let mut out: Vec<(ResourceKind, String, Outcome)> = Vec::new();
        if let Ok(requests) = self.requests.lock() {
            for request in requests.iter() {
                if !out.iter().any(|(kind, url, _)| (*kind, url) == (request.0, &request.1)) {
                    out.push(request.clone());
                }
            }
        }
        out
    }
}

impl NetProvider for Preloaded {
    fn fetch(&self, _doc_id: usize, request: Request, handler: Box<dyn NetHandler>) {
        let url = request.url.to_string();
        let kind = match request.headers.get("sec-fetch-dest").map(|v| v.as_bytes()) {
            Some(b"style") => ResourceKind::Stylesheet,
            Some(b"font") => ResourceKind::Font,
            // An image is drawn by the walk from the caller's bytes, within the pixel limits, never decoded by Blitz;
            // an iframe is not drawn. Every request is answered: an unanswered stylesheet would hold layout back.
            _ => return handler.error(url, "not loaded".into()),
        };
        let served = self.served.get(&(kind, url.clone()));
        let outcome = match served {
            Some(Ok(_)) => Outcome::Served,
            Some(Err(())) => Outcome::Invalid,
            None => Outcome::Missing,
        };
        // Recorded before the handler runs: a stylesheet's handler parses it at once and requests its imports.
        if let Ok(mut requests) = self.requests.lock() {
            requests.push((kind, url.clone(), outcome));
        }
        match served {
            Some(Ok(bytes)) => handler.bytes(url, bytes.clone()),
            _ => handler.error(url, "not loaded".into()),
        }
    }
}

/// `bytes` as a base64 data URI. The type is never the caller's: a raster image is told by its signature when it is
/// decoded, and anything else that is text naming `<svg` is read as an SVG image.
pub(crate) fn data_uri(bytes: &[u8]) -> String {
    let svg = std::str::from_utf8(bytes).is_ok_and(|text| text.contains("<svg"));
    let mime = if svg { "image/svg+xml" } else { "application/octet-stream" };
    format!("data:{mime};base64,{}", BASE64.encode(bytes))
}

/// Whether `url` is a data: URL, which is never loaded: an image's is decoded as it is, a stylesheet's or font's is
/// refused.
pub(crate) fn is_data_url(url: &str) -> bool {
    url.get(..5).is_some_and(|scheme| scheme.eq_ignore_ascii_case("data:"))
}

/// The absolute URL of the HTML `<img>` `id`'s `src`, unless it is empty, a data: URL or does not resolve.
pub(crate) fn img_url(document: &BaseDocument, id: NodeId) -> Option<String> {
    let element = document.get_node(id)?.element_data()?;
    if element.name.ns != ns!(html) {
        return None;
    }
    let src = element.attr(local_name!("src"))?.trim();
    if src.is_empty() || is_data_url(src) {
        return None;
    }
    document.base_url().join(src).ok().map(String::from)
}

/// The absolute URL of `<link>` `id`'s `href` when it links a stylesheet, as Blitz requests it.
pub(crate) fn stylesheet_url(document: &BaseDocument, id: NodeId) -> Option<String> {
    let node = document.get_node(id)?;
    let rel = node.attr(local_name!("rel"))?;
    if !rel.split_ascii_whitespace().any(|r| r.eq_ignore_ascii_case("stylesheet")) {
        return None;
    }
    let href = node.attr(local_name!("href")).filter(|href| !href.is_empty())?;
    document.base_url().join(href).ok().map(String::from)
}

/// The absolute URL of each `url()` image the styled elements' `background-image`s name, each once, in node order.
pub(crate) fn background_urls(document: &BaseDocument) -> Vec<String> {
    let mut urls: Vec<String> = Vec::new();
    for (_, node) in document.tree().iter() {
        let Some(styles) = node.primary_styles() else { continue };
        for image in styles.get_background().background_image.0.iter() {
            if let style::values::computed::Image::Url(url) = image
                && let Some(url) = url.url()
                && !urls.iter().any(|known| known == url.as_str())
            {
                urls.push(url.to_string());
            }
        }
    }
    urls
}

#[cfg(test)]
mod tests {
    use super::ResourceKind::{Font, Image, Stylesheet};
    use crate::Renderer;
    use crate::display_list::Op;
    use crate::tests::liberation_sans;

    const BASE: &str = "https://example.test/docs/";

    /// A renderer with Liberation Sans and a loader, its relative URLs resolving against `BASE`.
    fn loading() -> Renderer {
        let mut r = Renderer::new();
        if let Some(font) = liberation_sans() {
            r.add_font(font);
        }
        r.set_resources(Some(BASE), true).unwrap();
        r
    }

    /// A `w` x `h` px black PNG.
    fn png(w: u32, h: u32) -> Vec<u8> {
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, w, h);
            encoder.set_color(png::ColorType::Rgb);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&vec![0; (w * h * 3) as usize]).unwrap();
        }
        bytes
    }

    /// Each picture's rectangle (x, y, width, height) and source, across clips.
    fn images(ops: &[Op], out: &mut Vec<([f32; 4], String)>) {
        for op in ops {
            match op {
                Op::Image { x, y, width, height, src } => out.push(([*x, *y, *width, *height], src.to_string())),
                Op::Clip { ops, .. } | Op::Opacity { ops, .. } | Op::Transform { ops, .. } => images(ops, out),
                _ => {}
            }
        }
    }

    fn names(list: Vec<(super::ResourceKind, String)>) -> Vec<String> {
        list.into_iter().map(|(kind, url)| format!("{} {url}", kind.name())).collect()
    }

    #[test]
    fn lists_what_a_document_names_resolved_as_a_browser_resolves_it() {
        let mut r = loading();
        let html = r#"<html><head><base href="sub/"><link rel="stylesheet" href="main.css"><style>@font-face { font-family: Face; src: url(face.ttf) }</style></head><body><img src="a.png"><img src="data:image/png;base64,AA=="><div style="background-image: url('/b.png')">x</div><p>p</p><img src="https://cdn.example.test/c.png"></body></html>"#;
        assert_eq!(
            names(r.document_resources(html, (4.0, 3.0)).unwrap()),
            [
                "stylesheet https://example.test/docs/sub/main.css",
                "font https://example.test/docs/sub/face.ttf",
                "image https://example.test/docs/sub/a.png",
                "image https://cdn.example.test/c.png",
                "image https://example.test/b.png",
            ]
        );
        // A loaded stylesheet's URLs resolve against its own URL; what is loaded is not listed again.
        r.add_resource(
            Stylesheet,
            "https://example.test/docs/sub/main.css",
            b"@import 'css/more.css'; p { background-image: url(img/d.png) }".to_vec(),
        );
        r.add_resource(Image, "https://example.test/docs/sub/a.png", png(1, 1));
        assert_eq!(
            names(r.document_resources(html, (4.0, 3.0)).unwrap()),
            [
                "stylesheet https://example.test/docs/sub/css/more.css",
                "font https://example.test/docs/sub/face.ttf",
                "image https://cdn.example.test/c.png",
                "image https://example.test/b.png",
                "image https://example.test/docs/sub/img/d.png",
            ]
        );
        // Without a loader nothing is listed, and a URL is refused as before.
        r.set_resources(Some(BASE), false).unwrap();
        assert!(r.document_resources(html, (4.0, 3.0)).unwrap().is_empty());
        let error = r.render_document("<img src=\"a.png\">", (4.0, 3.0)).unwrap_err();
        assert!(error.contains("a document loads no file or URL"), "{error}");
        assert!(r.set_resources(Some("docs/"), true).unwrap_err().contains("not an absolute URL"));
    }

    #[test]
    fn refuses_schemes_the_caller_did_not_choose() {
        // #1023: a `<base href>` or an absolute URL handed the loader file:///etc/passwd.
        let mut r = loading();
        for (html, url) in [
            (r#"<img src="ftp://example.test/a.png">"#, "ftp://example.test/a.png"),
            (r#"<link rel="stylesheet" href="file:///a.css">"#, "file:///a.css"),
        ] {
            let error = r.document_resources(html, (4.0, 3.0)).unwrap_err();
            assert!(error.contains(&format!("{url} is not loaded: only http: and https: URLs")), "{error}");
        }
        // A caller whose base URL is a file: URL loads the files it names.
        r.set_resources(Some("file:///srv/docs/"), true).unwrap();
        assert_eq!(
            names(r.document_resources(r#"<img src="a.png">"#, (4.0, 3.0)).unwrap()),
            ["image file:///srv/docs/a.png"]
        );
    }

    #[test]
    fn applies_a_base_href_only_on_the_base_urls_origin() {
        // #1030: a `<base href>` on another origin is not applied, so relative URLs stay on the caller's.
        let mut r = loading();
        for href in [
            "file:///",
            "https://other.test/",
            "//other.test/",
            "http://example.test/",
            "https://example.test:8443/",
        ] {
            let html = format!(r#"<base href="{href}"><img src="a.png">"#);
            assert_eq!(
                names(r.document_resources(&html, (4.0, 3.0)).unwrap()),
                ["image https://example.test/docs/a.png"]
            );
            assert_eq!(r.warnings(), [format!("<base href> '{href}' not applied: its origin is not the base URL's")]);
        }
        let html = r#"<base href="https://example.test/other/"><img src="a.png">"#;
        assert_eq!(
            names(r.document_resources(html, (4.0, 3.0)).unwrap()),
            ["image https://example.test/other/a.png"]
        );
        assert!(r.warnings().is_empty());
        // Without a base URL, an http: or https: `<base href>` is applied as before, and no other.
        r.set_resources(None, true).unwrap();
        let html = r#"<base href="https://cdn.example.test/"><img src="a.png">"#;
        assert_eq!(names(r.document_resources(html, (4.0, 3.0)).unwrap()), ["image https://cdn.example.test/a.png"]);
        let html = r#"<base href="file:///etc/"><img src="passwd">"#;
        assert!(r.document_resources(html, (4.0, 3.0)).unwrap().is_empty());
        assert_eq!(
            r.warnings(),
            ["<base href> 'file:///etc/' not applied: without a base URL only an http: or https: one is"]
        );
    }

    #[test]
    fn draws_loaded_images_stylesheets_and_fonts() {
        let mut r = loading();
        r.add_resource(Image, "https://example.test/docs/a.png", png(40, 20));
        r.add_resource(Image, "https://example.test/docs/css/tile.png", png(10, 10));
        // The linked stylesheet's break-before is renamed as a `<style>`'s is.
        r.add_resource(
            Stylesheet,
            "https://example.test/docs/css/main.css",
            b".tiled { width: 25px; height: 10px; background: url(tile.png) } .next { break-before: page }".to_vec(),
        );
        let html = r#"<link rel="stylesheet" href="css/main.css"><img src="a.png"><div class="tiled"></div><p class="next">two</p>"#;
        let paged = r.paginate(html, (4.0, 3.0)).unwrap();
        assert_eq!(paged.pages.len(), 2);
        let mut drawn = Vec::new();
        images(&paged.pages[0].ops, &mut drawn);
        let rects: Vec<[f32; 4]> = drawn.iter().map(|(rect, _)| *rect).collect();
        // The image at its natural size, then three tiles of the 25 px wide box's background.
        assert_eq!(rects.len(), 4, "{rects:?}");
        assert_eq!(&rects[0][2..], [40.0, 20.0]);
        assert!(rects[1..].iter().all(|r| r[2..] == [10.0, 10.0]));
        assert!(drawn.iter().all(|(_, src)| src.starts_with("data:application/octet-stream;base64,")));

        // An `@font-face` font draws its family's text; the renderer's own fonts are not needed for it.
        let Some(font) = liberation_sans() else { return };
        let mut r = Renderer::new();
        r.set_resources(Some(BASE), true).unwrap();
        r.add_resource(Font, "https://example.test/docs/face.ttf", font);
        let html = "<style>@font-face { font-family: 'Loaded Face'; src: local(Nothing), url(face.woff2) format('woff2'), url(face.ttf) } p { font-family: 'Loaded Face' }</style><p>loaded</p>";
        let pdf = r.render_document(html, (4.0, 3.0)).unwrap();
        assert!(pdf.windows(14).any(|w| w == b"LiberationSans"));
        assert!(r.pdf_fonts.is_empty(), "a loaded font's PDF font is dropped after its render");
        // The display list names it by its URL, with the pages, their size and their links.
        let list = r
            .document_display_list(
                &format!("{html}<p><a href=\"https://example.com/\" title=\"t\">link</a> <a href=\"#x\">in</a></p><p id=\"x\">x</p>"),
                (4.0, 3.0),
            )
            .unwrap();
        assert!(
            list.starts_with(r#"{"version":1,"faces":[{"kind":"resource","url":"https://example.test/docs/face.ttf","index":0,"family":"Loaded Face"}"#),
            "{list}"
        );
        assert!(list.contains(r#""title":null,"pages":[{"width":384,"height":288,"ops":["#), "{list}");
        assert!(
            list.contains(r#","uri":"https://example.com/","tooltip":"t"}"#) && list.contains(r#""page":0,"top":"#),
            "{list}"
        );
        let error = r
            .document_display_list(&format!("{html}<p><a href=\"javascript:x\">x</a></p>"), (4.0, 3.0))
            .unwrap_err();
        assert_eq!(error, "HTML document: <a href>: link 'javascript:x' is not an http, https or mailto URL");
    }

    #[test]
    fn refuses_what_is_not_loaded_or_not_readable() {
        let mut r = loading();
        let refused = |r: &mut Renderer, html: &str| r.render_document(html, (4.0, 3.0)).unwrap_err();
        // A loaded image passes the pixel limits a data URI does: this header claims 10000 x 10000 pixels.
        let mut huge = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        huge.extend(10_000u32.to_be_bytes());
        huge.extend(10_000u32.to_be_bytes());
        huge.extend([8, 2, 0, 0, 0]);
        r.add_resource(Image, "https://example.test/docs/huge.png", huge.clone());
        r.add_resource(Image, "https://example.test/docs/text.png", b"not an image".to_vec());
        assert!(refused(&mut r, r#"<img src="huge.png">"#).contains("over the limit of 67108864 pixels per image"));
        assert!(refused(&mut r, r#"<div style="background: url(huge.png)">x</div>"#).contains("over the limit"));
        // Sniffed, not trusted: the bytes say what they are.
        assert!(refused(&mut r, r#"<img src="text.png">"#).contains("is not a PNG, JPEG, GIF, WebP or SVG image"));
        // A font that is not one, a format Blitz skips, a stylesheet or font in a data: URL, another kind of link.
        r.add_resource(Font, "https://example.test/docs/bad.ttf", b"OTTO and nothing".to_vec());
        let face = |src: &str| format!("<style>@font-face {{ font-family: F; src: {src} }}</style><p style=\"font-family: F\">x</p>");
        assert!(refused(&mut r, &face("url(bad.ttf)")).contains("the font https://example.test/docs/bad.ttf is not a TrueType or OpenType font"));
        assert!(refused(&mut r, &face("url(f.woff2) format('woff2')")).contains("@font-face \"F\" is not loaded"));
        assert!(refused(&mut r, &face("local(Arial)")).contains("@font-face \"F\" is not loaded"));
        assert!(refused(&mut r, r#"<link rel="stylesheet" href="data:text/css,p{}">"#).contains("a stylesheet in a data: URL is not loaded"));
        assert!(refused(&mut r, r#"<link rel="icon" href="i.png">"#).contains("<link rel=\"icon\"> is not drawn"));
        assert!(refused(&mut r, r#"<div style="border: 4px solid; border-image: url(huge.png) 30">x</div>"#).contains("'border-image'"));
        // An imported stylesheet's `@page` rule is not read.
        r.add_resource(Stylesheet, "https://example.test/docs/a.css", b"@import 'b.css';".to_vec());
        r.add_resource(Stylesheet, "https://example.test/docs/b.css", b"@page { size: 5in 5in }".to_vec());
        assert!(
            refused(&mut r, r#"<link rel="stylesheet" href="a.css"><p>x</p>"#).contains("the @page rule of the stylesheet https://example.test/docs/b.css")
        );
        // Without a base URL a relative URL resolves to nothing, so nothing is listed and the element is refused.
        r.set_resources(None, true).unwrap();
        assert!(r.document_resources(r#"<img src="a.png">"#, (4.0, 3.0)).unwrap().is_empty());
        assert!(refused(&mut r, r#"<img src="a.png">"#).contains("<img src=\"a.png\"> is not loaded: its URL does not resolve"));
        assert!(refused(&mut r, r#"<link rel="stylesheet" href="a.css">"#).contains("<link href=\"a.css\"> is not loaded"));
        let e = refused(&mut r, "<style>@import 'a.css';</style>");
        assert!(e.contains("an @import is not loaded: its URL does not resolve"), "{e}");
    }
}
