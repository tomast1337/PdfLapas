//! Text measurement (`measureText`, #1063): each text box of a profile document laid out exactly as `render_html` lays
//! it out (`fit_text`), its lines reported instead of drawn.

use std::fmt::Write;

use parley::PositionedLayoutItem;

use crate::Renderer;
use crate::display_list::{finite_json, json_string};
use crate::model::{SlideObject, TextDirection, TextFit, VerticalAlign};
use crate::text::layout::{BoxLayout, EMPTY_PARAGRAPH_TEXT};
use crate::text::tabs::{RTL_TAB_MARK, TAB_PLACEHOLDER};

impl Renderer {
    /// Every text box of a PdfLapas HTML profile document, in slide and object order, laid out as `render_html` lays it
    /// out, as JSON: `{"boxes":[{"name","horizontal","height","lines":[{"paragraph","text","x","width","baseline","top",
    /// "bottom"}]}]}`. Lengths are px from the box's top-left corner, its insets included; `height` is the box height
    /// that holds every line (fit `resize`'s). A line's `top` and `bottom` bound the slot it takes down its paragraph,
    /// `x` and `width` its glyphs without the spaces it ends in. A box whose lines do not run left to right across it
    /// (vertical or stacked text) reports `"horizontal":false` and no lines.
    pub fn measure_text(&mut self, html: &str) -> Result<String, String> {
        self.with_components(html, |r, model, _| {
            r.find_missing_fonts(model);
            let mut out = String::from(r#"{"boxes":["#);
            let mut layout = std::mem::take(&mut r.text_layout);
            let mut first = true;
            for object in model.slides.iter().flat_map(|slide| &slide.objects) {
                let SlideObject::Text(object) = object else { continue };
                let Some(text) = &object.text else { continue };
                let g = &object.style.geometry;
                let (w, h) = (g.width.unwrap_or(0.0), g.height.unwrap_or(0.0));
                r.fit_text(text, w, h, &mut layout);
                let [top, _, bottom, left] = text.margin;
                let content = layout.height + top + bottom;
                let horizontal = text.direction == TextDirection::Horizontal;
                if !first {
                    out.push(',');
                }
                first = false;
                out.push_str(r#"{"name":"#);
                json_string(&mut out, object.style.object_name.as_deref().unwrap_or(""));
                let _ = write!(out, r#","horizontal":{horizontal},"height":{content},"lines":["#);
                if horizontal {
                    // draw_text's anchor: the lines move down the inset box by the vertical alignment.
                    let grown = if text.fit == TextFit::Resize { h.max(content) } else { h };
                    let v0 = top
                        + match text.vertical_align {
                            VerticalAlign::Top => 0.0,
                            VerticalAlign::Middle => (grown - content) / 2.0,
                            VerticalAlign::Bottom => grown - content,
                        };
                    lines_json(&mut out, &layout, left, v0);
                }
                out.push_str("]}");
            }
            r.text_layout = layout;
            out.push_str("]}");
            finite_json(out)
        })
    }
}

/// Each line of `layout` as JSON objects, the box's inset box at `left`, `v0`.
fn lines_json(out: &mut String, layout: &BoxLayout, left: f32, v0: f32) {
    let mut first = true;
    for (p, para) in layout.paras.iter().enumerate() {
        let baselines = layout.baselines.get(para.baselines.clone()).unwrap_or_default();
        for (index, (line, baseline)) in para.layout.lines().zip(baselines).enumerate() {
            // The glyphs' extent along the line, as draw_layout places them, less the spaces the line ends in: they hang
            // past its right end, or its left one in a right-to-left paragraph, so each cluster is placed on its own.
            let range = line.text_range();
            let content_end = range.start + para.text.get(range).unwrap_or_default().trim_end_matches([' ', '\u{3000}', '\t', '\n']).len();
            let (mut start, mut end, mut blank) = (f32::INFINITY, f32::NEG_INFINITY, f32::INFINITY);
            for item in line.items() {
                match item {
                    PositionedLayoutItem::GlyphRun(glyph_run) => {
                        let mut pen = glyph_run.offset();
                        blank = blank.min(pen);
                        for cluster in glyph_run.run().visual_clusters() {
                            let advance = cluster.advance();
                            if cluster.text_range().start < content_end {
                                start = start.min(pen);
                                end = end.max(pen + advance);
                            }
                            pen += advance;
                        }
                    }
                    PositionedLayoutItem::InlineBox(b) => {
                        start = start.min(b.x);
                        end = end.max(b.x + b.width);
                    }
                }
            }
            // A line of spaces alone starts where they do, and has no width.
            let (x, width) = if start.is_finite() {
                (start, (end - start).max(0.0))
            } else {
                (if blank.is_finite() { blank } else { 0.0 }, 0.0)
            };
            let mut text = String::new();
            for c in para.text.get(line.text_range()).unwrap_or_default().chars() {
                match c {
                    TAB_PLACEHOLDER => text.push('\t'),
                    '\n' | RTL_TAB_MARK => {}
                    _ => text.push(c),
                }
            }
            if text == EMPTY_PARAGRAPH_TEXT {
                text.clear();
            }
            let slot = v0 + para.y + index as f32 * para.line_height;
            if !first {
                out.push(',');
            }
            first = false;
            let _ = write!(out, r#"{{"paragraph":{p},"text":"#);
            json_string(out, &text);
            let _ = write!(
                out,
                r#","x":{},"width":{width},"baseline":{},"top":{slot},"bottom":{}}}"#,
                left + para.x + x,
                v0 + para.y + baseline,
                slot + para.line_height
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::Renderer;
    use crate::profile::tests::{TEXT, document};

    // "Hi & bye" at 24px Arial in a 288px box, wrapped after "& " when the inset box is 30px narrower than the text: one line,
    // then two, each in a 28.8px slot, its baseline 24px down it, the lines centred in the 96px box's 86.4px inset box.
    #[test]
    fn measures_each_line_of_each_text_box() {
        let Some(liberation) = crate::tests::liberation_sans() else {
            return;
        };
        let mut r = Renderer::new();
        r.add_font(liberation);
        let json = r.measure_text(&document(TEXT)).unwrap();
        let root: serde_json::Value = serde_json::from_str(&json).unwrap();
        let boxes = root["boxes"].as_array().unwrap();
        assert_eq!(boxes.len(), 1);
        assert_eq!(boxes[0]["name"], "Title");
        assert_eq!(boxes[0]["horizontal"], true);
        let lines = boxes[0]["lines"].as_array().unwrap();
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0]["text"], "Hi & bye");
        let top = lines[0]["top"].as_f64().unwrap();
        assert!((top - 4.8 - (86.4 - 28.8) / 2.0).abs() < 1e-3, "{top}");
        assert!((lines[0]["baseline"].as_f64().unwrap() - top - 24.0).abs() < 1e-3);
        assert!((lines[0]["bottom"].as_f64().unwrap() - top - 28.8).abs() < 1e-3);
        assert!((lines[0]["x"].as_f64().unwrap() - 9.6).abs() < 1e-3);
        let width = lines[0]["width"].as_f64().unwrap();
        assert!(width > 60.0 && width < 268.8, "{width}");

        let narrow = document(&TEXT.replace("width: 288px", &format!("width: {}px", width + 19.2 - 30.0)));
        let root: serde_json::Value = serde_json::from_str(&r.measure_text(&narrow).unwrap()).unwrap();
        let lines = root["boxes"][0]["lines"].as_array().unwrap();
        let texts: Vec<&str> = lines.iter().map(|line| line["text"].as_str().unwrap()).collect();
        assert_eq!(texts, ["Hi & ", "bye"]);
        let first = lines[0]["top"].as_f64().unwrap();
        assert!((first - 4.8 - (86.4 - 57.6) / 2.0).abs() < 1e-3, "{first}");
        assert!((lines[1]["top"].as_f64().unwrap() - first - 28.8).abs() < 1e-3);
        let height = root["boxes"][0]["height"].as_f64().unwrap();
        assert!((height - 2.0 * 28.8 - 9.6).abs() < 1e-3, "{height}");
        assert!(r.missing_fonts().is_empty());
    }
}
