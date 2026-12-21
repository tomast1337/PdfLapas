//! wasm-bindgen binding. JS surface:
//! `new Renderer()`, `addFont(bytes): number`, `renderHtml(html): Uint8Array`,
//! `renderDocument(html, widthIn, heightIn): Uint8Array`, `setResources(baseUrl?, loader)`,
//! `addResource(kind, url, bytes)`, `documentResources(html, widthIn, heightIn): string[]`, `componentDisplayList(html): string`,
//! `documentDisplayList(html, widthIn, heightIn): string`,
//! `warnings(): string[]`, `missingFonts(): MissingFont[]`.
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct Renderer(pdf_core::Renderer);

/// A run face no registered font provides (`pdf_core::MissingFont`).
#[wasm_bindgen(getter_with_clone)]
pub struct MissingFont {
    #[wasm_bindgen(readonly)]
    pub face: String,
    /// The fallback face Latin text was drawn in, when one is registered.
    #[wasm_bindgen(readonly)]
    pub used: Option<String>,
    /// `slide <n> '<object name>'` of each object asking for the face, sorted.
    #[wasm_bindgen(readonly)]
    pub objects: Vec<String>,
}

#[wasm_bindgen]
impl Renderer {
    #[wasm_bindgen(constructor)]
    #[allow(clippy::new_without_default)]
    pub fn new() -> Renderer {
        Renderer(pdf_core::Renderer::new())
    }

    #[wasm_bindgen(js_name = addFont)]
    pub fn add_font(&mut self, data: Vec<u8>) -> u32 {
        self.0.add_font(data)
    }

    /// Renders a PdfLapas HTML profile document (`toHtml().html`).
    #[wasm_bindgen(js_name = renderHtml)]
    pub fn render_html(&mut self, html: &str) -> Result<Vec<u8>, JsError> {
        self.0.render_html(html).map_err(|e| JsError::new(&e))
    }

    /// Renders an HTML document that is not a profile document, split into pages: `width` by `height` inches unless its
    /// `@page` rule sets a size (docs/BACKENDS.md "Paginated HTML documents (WASM)").
    #[wasm_bindgen(js_name = renderDocument)]
    pub fn render_document(&mut self, html: &str, width: f32, height: f32) -> Result<Vec<u8>, JsError> {
        self.0.render_document(html, (width, height)).map_err(|e| JsError::new(&e))
    }

    /// Starts the resources of the next `renderDocument`s over: relative URLs resolve against `base_url`, an absolute
    /// URL; with `loader` the URLs a document names are drawn from the bytes `addResource` adds, without it a document
    /// loads no file or URL.
    #[wasm_bindgen(js_name = setResources)]
    pub fn set_resources(&mut self, base_url: Option<String>, loader: bool) -> Result<(), JsError> {
        self.0.set_resources(base_url.as_deref(), loader).map_err(|e| JsError::new(&e))
    }

    /// Adds the bytes loaded for the resource `kind` (`image`, `stylesheet` or `font`) at `url`, an absolute URL
    /// `documentResources` listed.
    #[wasm_bindgen(js_name = addResource)]
    pub fn add_resource(&mut self, kind: &str, url: &str, bytes: Vec<u8>) -> Result<(), JsError> {
        let kind = pdf_core::ResourceKind::parse(kind).ok_or_else(|| JsError::new(&format!("'{kind}' is not a resource kind")))?;
        self.0.add_resource(kind, url, bytes);
        Ok(())
    }

    /// The resources an HTML document names that `addResource` has not added, each `"<kind> <url>"` with its absolute
    /// URL, in the order to load them; empty without a loader.
    #[wasm_bindgen(js_name = documentResources)]
    pub fn document_resources(&mut self, html: &str, width: f32, height: f32) -> Result<Vec<String>, JsError> {
        let resources = self.0.document_resources(html, (width, height)).map_err(|e| JsError::new(&e))?;
        Ok(resources.into_iter().map(|(kind, url)| format!("{} {url}", kind.name())).collect())
    }

    /// The display list of every component of a PdfLapas HTML profile document, as JSON (docs/COMPONENTS.md
    /// "Display list"): what `@pdflapas/pdfkit` draws components from.
    #[wasm_bindgen(js_name = componentDisplayList)]
    pub fn component_display_list(&mut self, html: &str) -> Result<String, JsError> {
        self.0.component_display_list(html).map_err(|e| JsError::new(&e))
    }

    /// The display list of an HTML document's pages, laid out as `renderDocument` lays them out, as JSON
    /// (docs/COMPONENTS.md "Display list"): what `@pdflapas/pdfkit` draws a paginated document from.
    #[wasm_bindgen(js_name = documentDisplayList)]
    pub fn document_display_list(&mut self, html: &str, width: f32, height: f32) -> Result<String, JsError> {
        self.0.document_display_list(html, (width, height)).map_err(|e| JsError::new(&e))
    }

    /// Every text box of a PdfLapas HTML profile document laid out as `renderHtml` lays it out, its lines reported
    /// instead of drawn, as JSON (`measureText`, docs/CORE.md "Measuring text").
    #[wasm_bindgen(js_name = measureText)]
    pub fn measure_text(&mut self, html: &str) -> Result<String, JsError> {
        self.0.measure_text(html).map_err(|e| JsError::new(&e))
    }

    pub fn warnings(&self) -> Vec<String> {
        self.0.warnings()
    }

    /// The run faces of the last render no registered font provides.
    #[wasm_bindgen(js_name = missingFonts)]
    pub fn missing_fonts(&self) -> Vec<MissingFont> {
        self.0
            .missing_fonts()
            .iter()
            .map(|missing| MissingFont {
                face: missing.face.clone(),
                used: missing.used.clone(),
                objects: missing.objects.iter().cloned().collect(),
            })
            .collect()
    }
}
