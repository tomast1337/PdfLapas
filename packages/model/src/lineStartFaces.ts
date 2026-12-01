// The relayout rule of a paragraph's `data-line-start-faces` (docs/HTML_PROFILE.md "Text"): which characters start a
// line is known only after layout, and drawing them in other faces can move a later break.

/**
 * Most times a renderer lays a paragraph out again with its line start faces (pdf-core's copy in
 * crates/pdf-core/src/text/layout.rs). One is the usual case: the faces barely change advances, so the second layout
 * breaks where the first did. More are needed only when a face's advance moves a break, which starts a line elsewhere;
 * the bound stops a paragraph whose breaks swap back and forth, which keeps the last layout.
 */
export const MAX_LINE_START_RELAYOUTS = 4;
