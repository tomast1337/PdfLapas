//! Mutated HTML and CSS through the paginated path (`render_document`, and `document_display_list`, which
//! `@pdflapas/pdfkit` draws from) of one shared `Renderer` without a loader, as a server renders `{ html }`
//! documents: html5ever, Stylo, Taffy, page boxes, fragments and margin boxes. Any panic, stack overflow or
//! timeout is a bug; an `Err` is the expected answer to a document it does not draw.
//! Seeds: none committed, the dictionary `render_document.dict` (docs/FUZZING.md).
#![no_main]

use std::cell::RefCell;

use libfuzzer_sys::fuzz_target;
use pdf_core::Renderer;

/// The page size a document without an `@page` size takes, in inches.
const PAGE: (f32, f32) = (8.5, 11.0);

thread_local! {
    // One renderer for every input, loaded once with the faces in FUZZ_FONTS (colon-separated paths), as
    // `render_html.rs` does; no loader, so nothing is fetched.
    static RENDERER: RefCell<Renderer> = RefCell::new({
        let mut renderer = Renderer::new();
        for path in std::env::var("FUZZ_FONTS").unwrap_or_default().split(':').filter(|p| !p.is_empty()) {
            let bytes = std::fs::read(path).unwrap_or_else(|e| panic!("FUZZ_FONTS: cannot read {path}: {e}"));
            renderer.add_font(bytes);
        }
        renderer.set_resources(None, false).unwrap_or_else(|e| panic!("set_resources: {e}"));
        renderer
    });
}

fuzz_target!(|data: &[u8]| {
    if let Ok(html) = std::str::from_utf8(data) {
        RENDERER.with_borrow_mut(|renderer| {
            let _ = renderer.render_document(html, PAGE);
            let _ = renderer.document_display_list(html, PAGE);
        });
    }
});
