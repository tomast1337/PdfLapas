// The shrink rule of a `data-text-fit="shrink"` box (docs/HTML_PROFILE.md "Text"). Each level lays the whole box out
// again, so a reader bounds the levels a caller's HTML may ask for: 100 000 steps of 20 KB of text took minutes (#448).

/**
 * Most shrink levels (`data-text-fit-scales`) every renderer reads (pdf-core's copy in crates/pdf-core/src/model.rs);
 * `toHtml()` writes LibreOffice's 12 (PPTX_DEFAULTS.text.shrink.levels).
 */
export const MAX_TEXT_FIT_STEPS = 20;
