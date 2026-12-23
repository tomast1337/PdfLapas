//! Text boxes, paragraphs, bullets and runs (`render/text.ts`), for text objects and table cells.

use super::allow;
use std::ops::Range;

use super::dom::{Dom, Element, Node, decode};
use super::object::link;
use super::style::{Style, font_families, integer, keyword, number, px, shadow, size_px, split_top_level};
use crate::color::parse_color;
use crate::model::{
    Bullet, ColumnCellBox, Decoration, DecorationPiece, DecorationShape, EmBand, Keycap, KeycapBase, LineBox, LineExtents, LineStartFace, LineStartFaces,
    MAX_TEXT_FIT_STEPS, Outline, Paragraph, ParagraphAlign, Run, Shadow, ShadowKind, Shrink, ShrinkLevel, ShrinkLine, Synthesis, TabAlign, TabStop, TextBox,
    TextDirection, TextFit, VerticalAlign, WordSpacing, ZigzagLine,
};

/// Attributes of the element that holds a text box.
pub(crate) const BOX_ATTRS: &[&str] = &[
    "data-text-fit",
    "data-text-fit-scales",
    "data-text-fit-tolerance",
    "data-text-direction",
    "data-decoration-shift",
];
/// CSS a text box adds to its element (`renderText`).
pub(crate) const BOX_CSS: &[&str] = &[
    "padding",
    "align-items",
    "white-space",
    "overflow-wrap",
    "direction",
    "border-radius",
    "overflow",
];
const CONTENT_CSS: &[&str] = &["width", "writing-mode", "text-orientation", "height", "transform", "align-content"];
const PARAGRAPH_ATTRS: &[&str] = &[
    "data-spec-id",
    "data-line-baseline",
    "data-mark-baseline",
    "data-break-baseline",
    "data-baseline-grid",
    "data-mark-line-height",
    "data-cell-room",
    "data-wrap-shift",
    "data-text-fit-line",
    "data-tab-stops",
    "data-bullet-level",
    "data-bullet-type",
    "data-bullet-indent",
    "data-bullet-start",
    "data-bullet-number-type",
    "data-line-start-faces",
    "data-line-start-extents",
    "data-line-extents",
    "data-mark-extent",
    "data-break-extent",
    "data-line-baselines",
];
// With a bullet, `padding-left` (`padding-inline-start` in stacked columns) and `text-indent` are its indent, derived
// from the values read here; without one, `padding-left` is the paragraph's margin.
const PARAGRAPH_CSS: &[&str] = &[
    "text-align",
    "text-align-last",
    "text-justify",
    "direction",
    "margin-top",
    "margin-bottom",
    "margin-block-start",
    "margin-block-end",
    "position",
    "left",
    "line-height",
    "tab-size",
    "padding-left",
    "padding-inline-start",
    "text-indent",
];
/// U+002D, which the face has, then U+2060 WORD JOINER: a U+2011 in a run with `data-non-breaking-hyphen="hyphen-minus"`.
const HYPHEN_MINUS_NO_BREAK: &str = "-\u{2060}";
/// U+2010, from the first face that has it, then U+2060 WORD JOINER: a U+2011 in a run with
/// `data-non-breaking-hyphen="hyphen"`.
const HYPHEN_NO_BREAK: &str = "\u{2010}\u{2060}";
// `inline-size`, `letter-spacing` and `white-space` only in stacked columns, where the marker steps cells down its column.
const BULLET_CSS: &[&str] = &[
    "display",
    "width",
    "inline-size",
    "font-family",
    "font-size",
    "color",
    "letter-spacing",
    "white-space",
];
const RUN_ATTRS: &[&str] = &[
    "lang",
    "href",
    "title",
    "data-slide",
    "data-double-strike",
    "data-underline-style",
    "data-underline",
    "data-underline-line-band",
    "data-underline-east-asian",
    "data-underline-east-asian-start",
    "data-strike",
    "data-strike-band",
    "data-strike-trim",
    "data-strike-grid",
    "data-highlight-band",
    "data-decoration-left",
    "data-italic-pivot",
    "data-italic-pivot-offset",
    "data-vertical-align",
    "data-synthetic-bold",
    "data-synthetic-italic",
    "data-non-breaking-hyphen",
    "data-text-shadow",
    "data-shadow-inset",
    "data-empty",
    "data-soft-break-before",
    "data-line-baseline",
];
const RUN_CSS: &[&str] = &[
    "font-family",
    "font-size",
    "color",
    "font-weight",
    "font-style",
    "text-decoration-line",
    "text-decoration-style",
    "text-decoration-color",
    "text-decoration-thickness",
    "text-underline-position",
    "text-underline-offset",
    "text-decoration-skip-ink",
    "position",
    "top",
    "left",
    "letter-spacing",
    "font-kerning",
    "background-color",
    "-webkit-text-stroke",
    "text-shadow",
    "line-height",
];
/// The value each underline geometry property takes without an em band: the face's `post` band, over the descenders.
const UNDERLINE_FROM_FONT: [(&str, &str); 3] = [
    ("text-decoration-thickness", "from-font"),
    ("text-underline-position", "from-font"),
    ("text-decoration-skip-ink", "none"),
];
/// CSS of a word span inside a run (`wordCharacterSpacing`).
const WORD_CSS: &[&str] = &["letter-spacing"];
/// Attributes of a word span: a word of several pieces in one span (`devicePieces`).
const WORD_ATTRS: &[&str] = &["data-pieces"];
const KEYCAP_SVG_ATTRS: &[&str] = &["viewBox"];
const KEYCAP_SVG_CSS: &[&str] = &["width", "height", "margin", "writing-mode", "transform", "letter-spacing"];
const KEYCAP_RECT_ATTRS: &[&str] = &["x", "y", "width", "height", "fill", "stroke", "stroke-width"];
const KEYCAP_TEXT_ATTRS: &[&str] = &["x", "y", "font-family", "font-weight", "font-size", "text-anchor", "fill"];
/// What an empty run holds so it still owns a line box (`data-empty` marks it).
const EMPTY_RUN_TEXT: &str = "\u{200B}";
/// The no-break space after a bullet marker.
const MARKER_SPACE: char = '\u{a0}';

/// `value` if it is one of `allowed`, else an error naming `what`.
fn one_of<'v>(what: &str, value: &'v str, allowed: &[&str]) -> Result<&'v str, String> {
    if allowed.contains(&value) {
        Ok(value)
    } else {
        Err(format!("{what}: '{value}' is not one of {}", allowed.join(", ")))
    }
}

/// The text box on `element` (declarations in `style`), with its `.text-content` child `content`.
pub(crate) fn text_box(dom: &Dom<'_>, element: &Element<'_>, style: &Style<'_>, content: &Element<'_>) -> Result<TextBox, String> {
    let padding = style.require("padding")?;
    let margin: Vec<f32> = padding.split_ascii_whitespace().map(px).collect::<Result<_, _>>()?;
    let [top, right, bottom, left]: [f32; 4] = margin
        .try_into()
        .map_err(|_| format!("CSS property 'padding': '{padding}' is not four px lengths"))?;
    let vertical_align = keyword(
        "CSS property 'align-items'",
        style.require("align-items")?,
        &[
            ("flex-start", VerticalAlign::Top),
            ("center", VerticalAlign::Middle),
            ("flex-end", VerticalAlign::Bottom),
        ],
    )?;
    let wrap = one_of("CSS property 'white-space'", style.require("white-space")?, &["pre-wrap", "pre"])? == "pre-wrap";
    let fit = element.attr("data-text-fit")?.ok_or("attribute 'data-text-fit' is missing")?;
    let direction = element.attr("data-text-direction")?.ok_or("attribute 'data-text-direction' is missing")?;
    let decoration_shift = match element.attr("data-decoration-shift")? {
        None => [0.0; 2],
        Some(value) => match value.split_ascii_whitespace().map(px).collect::<Result<Vec<f32>, _>>()?[..] {
            [x, y] => [x, y],
            _ => return Err(format!("attribute 'data-decoration-shift': '{value}' is not two px lengths")),
        },
    };

    if content.name != "div" || !content.has_class("text-content") {
        return Err(format!("expected div.text-content, found <{}>", content.name));
    }
    let content_style = Style::of(content)?;
    allow(content, &content_style, &[], &[CONTENT_CSS])?;
    // Stacked columns that run past the bottom padding (#765): `calc(100% + <n>px)`, a bottom inset n px below 0.
    let overrun = match content_style.get("height") {
        None | Some("100%") => 0.0,
        Some(value) => match value.strip_prefix("calc(100% + ").and_then(|length| length.strip_suffix(')')) {
            Some(length) => size_px(length)?,
            None => return Err(format!("CSS property 'height' on .text-content: '{value}' is not 100% or calc(100% + <n>px)")),
        },
    };
    let mirrored = match content_style.get("transform") {
        None => false,
        Some("scaleX(-1)") => true,
        Some(other) => return Err(format!("CSS property 'transform' on .text-content: '{other}' is not scaleX(-1)")),
    };
    // Chromium's anchor across a turned box's lines; pdf-core anchors from `align-items` and the direction, letting
    // lines wider than the box overflow it either way (`unsafe`, which the profile states on a centred or bottom
    // anchor; plain `center` and `end` read the same).
    if let Some(value) = content_style.get("align-content") {
        one_of(
            "CSS property 'align-content' on .text-content",
            value,
            &["start", "center", "end", "unsafe center", "unsafe end"],
        )?;
    }
    let paragraphs = dom
        .elements_of(&content.children)?
        .into_iter()
        .enumerate()
        .map(|(i, p)| paragraph(dom, p).map_err(|e| format!("paragraph {}: {e}", i + 1)))
        .collect::<Result<Vec<Paragraph>, _>>()?;
    if direction.starts_with("stacked") && paragraphs.iter().any(|p| p.runs.iter().any(|r| r.highlight_band.is_some())) {
        return Err(format!(
            "attribute 'data-highlight-band' on a run of a {direction} box: only a horizontal, vertical, vertical270, eastAsianVertical or mongolianVertical line takes it"
        ));
    }
    Ok(TextBox {
        paragraphs,
        margin: [top, right, bottom - overrun, left],
        vertical_align,
        wrap,
        fit: match &*fit {
            "shrink" => TextFit::Shrink(shrink(element)?),
            "resize" => TextFit::Resize,
            // Anything else is refused with the values it may take.
            _ => keyword("attribute 'data-text-fit'", &fit, &[("none", ()), ("resize", ())]).map(|()| TextFit::None)?,
        },
        direction: keyword(
            "attribute 'data-text-direction'",
            &direction,
            &[
                ("horizontal", TextDirection::Horizontal),
                ("vertical", TextDirection::Vertical),
                ("vertical270", TextDirection::Vertical270),
                ("eastAsianVertical", TextDirection::EastAsianVertical),
                ("mongolianVertical", TextDirection::MongolianVertical),
                ("stacked", TextDirection::Stacked),
                ("stackedColumns", TextDirection::StackedColumns),
                ("stackedColumnsRightToLeft", TextDirection::StackedColumnsRightToLeft),
            ],
        )?,
        mirrored,
        decoration_shift,
    })
}

/// The rule of a `data-text-fit="shrink"` box: its two required `data-text-fit-*` attributes, in the bounds the PDFKit
/// renderer checks, with its message.
fn shrink(element: &Element<'_>) -> Result<Shrink, String> {
    let scales = element.attr("data-text-fit-scales")?.unwrap_or_default();
    let tolerance = number_attr(element, "data-text-fit-tolerance")?;
    let mut levels = Vec::new();
    let mut valid = tolerance >= 0.0;
    for level in scales.split(',') {
        let mut parts = level.split_whitespace().map(number);
        match (parts.next(), parts.next(), parts.next()) {
            (Some(Ok(font)), Some(Ok(spacing)), None) if font > 0.0 && font <= 1.0 && spacing > 0.0 && spacing <= 1.0 => {
                levels.push(ShrinkLevel { font, spacing });
            }
            _ => valid = false,
        }
        // Each level lays the box out again.
        if !valid || levels.len() > MAX_TEXT_FIT_STEPS as usize {
            return Err(format!(
                "a shrink box needs data-text-fit-scales, 1 to {MAX_TEXT_FIT_STEPS} comma-separated pairs of a font and a spacing scale above 0 and at most 1, and data-text-fit-tolerance not negative, got {scales:?} and {tolerance}; toHtml() writes LibreOffice's 12 levels and 0.5"
            ));
        }
    }
    Ok(Shrink { levels, tolerance })
}

/// A required number attribute.
fn number_attr(element: &Element<'_>, name: &str) -> Result<f32, String> {
    let value = element.attr(name)?.ok_or_else(|| format!("attribute '{name}' is missing"))?;
    number(&value).map_err(|e| format!("attribute '{name}': {e}"))
}

fn paragraph(dom: &Dom<'_>, element: &Element<'_>) -> Result<Paragraph, String> {
    if element.name != "div" || !element.has_class("text-paragraph") {
        return Err(format!("expected div.text-paragraph, found <{}>", element.name));
    }
    let style = Style::of(element)?;
    allow(element, &style, &[PARAGRAPH_ATTRS], &[PARAGRAPH_CSS])?;
    let mut children = dom.elements_of(&element.children)?.into_iter().peekable();
    let bullet = match element.attr("data-bullet-type")? {
        Some(kind) => {
            one_of("attribute 'data-bullet-type'", &kind, &["bullet", "number"])?;
            let marker = children
                .next_if(|c| c.has_class("text-bullet"))
                .ok_or("a paragraph with data-bullet-type must start with span.text-bullet")?;
            Some(bullet(dom, element, marker)?)
        }
        None => None,
    };
    let run_elements: Vec<_> = children.filter(|c| c.name != "br").collect();
    let runs: Vec<Run> = run_elements
        .iter()
        .enumerate()
        .map(|(i, r)| run(dom, r).map_err(|e| format!("run {}: {e}", i + 1)))
        .collect::<Result<_, _>>()?;
    let line_start_faces = match element.attr("data-line-start-faces")? {
        Some(value) => {
            let extents = element.attr("data-line-start-extents")?;
            line_start_faces(dom, &value, extents.as_deref(), &runs, &run_elements).map_err(|e| format!("attribute 'data-line-start-faces': {e}"))?
        }
        None => Vec::new(),
    };
    let line_extents = match element.attr("data-line-extents")? {
        Some(value) => Some(line_extents(dom, element, &value, &runs, &run_elements)?),
        None => None,
    };
    let tab_stops = match element.attr("data-tab-stops")? {
        Some(stops) => stops.split(',').map(tab_stop).collect::<Result<_, _>>()?,
        None => Vec::new(),
    };
    // The layout justifies a line at its spaces only, which is `inter-word`.
    // shortcut: `auto` (absent) is drawn as `inter-word` too, where Chromium also widens Han characters; draw it so
    // when a target that needs it renders through this crate.
    if let Some(justify) = style.get("text-justify") {
        one_of("CSS property 'text-justify'", justify, &["inter-word"])?;
    }
    let justify_last = style
        .get("text-align-last")
        .map(|last| one_of("CSS property 'text-align-last'", last, &["justify"]))
        .transpose()?
        .is_some();
    // The layout justifies the last line of a justified paragraph only; Chromium would justify this one (#1135).
    if justify_last && style.require("text-align")? != "justify" {
        return Err("CSS property 'text-align-last': 'justify' needs 'text-align: justify'".into());
    }
    let baseline = number_attr(element, "data-line-baseline")?;
    let height = style.require_px("line-height")?;
    let line_baseline = |name: &str| match element.attr(name)? {
        Some(value) => number(&value).map_err(|e| format!("attribute '{name}': {e}")),
        None => Ok(baseline),
    };
    Ok(Paragraph {
        runs,
        align: keyword(
            "CSS property 'text-align'",
            style.require("text-align")?,
            &[
                ("left", ParagraphAlign::Left),
                ("center", ParagraphAlign::Center),
                ("right", ParagraphAlign::Right),
                ("justify", ParagraphAlign::Justify),
            ],
        )?,
        justify_last,
        rtl: one_of("CSS property 'direction'", style.require("direction")?, &["ltr", "rtl"])? == "rtl",
        line_box: LineBox {
            height,
            baseline,
            mark_baseline: line_baseline("data-mark-baseline")?,
            break_baseline: line_baseline("data-break-baseline")?,
            mark_height: match element.attr("data-mark-line-height")? {
                Some(value) => number(&value)
                    .and_then(|v| if v >= 0.0 { Ok(v) } else { Err(format!("'{value}' is negative")) })
                    .map_err(|e| format!("attribute 'data-mark-line-height': {e}"))?,
                None => height,
            },
            cell_room: match element.attr("data-cell-room")? {
                Some(value) => number(&value).map_err(|e| format!("attribute 'data-cell-room': {e}"))?,
                None => 0.0,
            },
            column_shift: match style.get("position") {
                Some("relative") => style.require_px("left")?,
                Some(other) => return Err(format!("CSS property 'position': '{other}' is not 'relative'")),
                None => 0.0,
            },
            wrap_shift: match element.attr("data-wrap-shift")? {
                Some(value) => number(&value).map_err(|e| format!("attribute 'data-wrap-shift': {e}"))?,
                None => 0.0,
            },
            shrink: match element.attr("data-text-fit-line")?.as_deref().map(str::trim) {
                None => ShrinkLine::Top(1.0),
                Some("fixed") => ShrinkLine::Fixed,
                Some("bottom") => ShrinkLine::Bottom,
                Some(value) => match value.strip_prefix("top ").map(|share| number(share.trim())) {
                    Some(Ok(share)) if share > 0.0 && share <= 1.0 => ShrinkLine::Top(share),
                    _ => {
                        return Err(format!(
                            "attribute 'data-text-fit-line': '{value}' is not 'fixed', 'bottom' or 'top' and a share above 0 and at most 1"
                        ));
                    }
                },
            },
            baseline_grid: match element.attr("data-baseline-grid")? {
                Some(grid) => px(&grid)
                    .ok()
                    .filter(|g| *g > 0.0)
                    .ok_or_else(|| format!("attribute 'data-baseline-grid': '{grid}' is not a px length above 0"))?,
                None => 0.0,
            },
        },
        // Stacked in columns the spaces are logical, before the first column and after the last in the columns' order.
        space_before: match style.px("margin-block-start")? {
            Some(space) => space,
            None => style.require_px("margin-top")?,
        },
        space_after: match style.px("margin-block-end")? {
            Some(space) => space,
            None => style.require_px("margin-bottom")?,
        },
        tab_stops,
        default_tab_stop: style.require_px("tab-size")?,
        // With a bullet, `padding-left` is derived from `data-bullet-indent`.
        margin_left: match bullet {
            Some(_) => 0.0,
            None => style.px("padding-left")?.unwrap_or(0.0),
        },
        bullet,
        line_start_faces,
        line_extents,
    })
}

/// Each code point of a paragraph's text (its runs' text, a keycap run's counting none): its run, its byte in the run's
/// text and its length there. A U+2011 drawn as two characters (`data-non-breaking-hyphen`) is one code point.
fn code_points(dom: &Dom<'_>, runs: &[Run], elements: &[&Element<'_>]) -> Result<Vec<(usize, usize, usize)>, String> {
    let mut points: Vec<(usize, usize, usize)> = Vec::new();
    for (index, (run, element)) in runs.iter().zip(elements).enumerate() {
        if run.keycap.is_some() || run.text.is_empty() {
            continue;
        }
        let hyphen = match element.attr("data-non-breaking-hyphen")?.as_deref() {
            Some("hyphen-minus") => Some(HYPHEN_MINUS_NO_BREAK.len()),
            Some(_) => Some(HYPHEN_NO_BREAK.len()),
            None => None,
        };
        let mut byte = 0;
        for node in &element.children {
            let text = match *node {
                Node::Text(id) => decode(dom.raw_text(id)?)?.into_owned(),
                Node::Element(id) => dom.text_of(dom.element(id)?)?,
            };
            for c in text.chars() {
                let len = match hyphen {
                    Some(len) if c == '\u{2011}' => len,
                    _ => c.len_utf8(),
                };
                points.push((index, byte, len));
                byte += len;
            }
        }
    }
    Ok(points)
}

/// `data-line-extents` (HTML profile, Text): `<length> <ascent> <descent>` stretches of the paragraph's code points
/// separated by `, `, by run and byte of the run's text; with `data-mark-extent` and `data-break-extent`, each
/// `<ascent> <descent>`, and `data-line-baselines`, `<ascent> <descent> <baseline>` entries separated by `, `.
fn line_extents(dom: &Dom<'_>, element: &Element<'_>, value: &str, runs: &[Run], elements: &[&Element<'_>]) -> Result<LineExtents, String> {
    let numbers = |name: &str, entry: &str, count: usize| -> Result<Vec<f32>, String> {
        let values = entry
            .split(' ')
            .map(number)
            .collect::<Result<Vec<_>, _>>()
            .ok()
            .filter(|v| v.len() == count && v.iter().all(|n| *n >= 0.0));
        values.ok_or_else(|| format!("attribute '{name}': '{entry}' is not {count} numbers at least 0 separated by spaces"))
    };
    let pair = |name: &str| -> Result<Option<(f32, f32)>, String> {
        match element.attr(name)? {
            Some(value) => match numbers(name, &value, 2)?.as_slice() {
                &[ascent, descent] => Ok(Some((ascent, descent))),
                _ => Err(format!("attribute '{name}': '{value}' is not two numbers")),
            },
            None => Ok(None),
        }
    };
    let points = code_points(dom, runs, elements)?;
    let mut stretches: Vec<(usize, Range<usize>, (f32, f32))> = Vec::new();
    let mut at = 0usize;
    for entry in value.split(", ") {
        let &[length, ascent, descent] = numbers("data-line-extents", entry, 3)?.as_slice() else {
            return Err(format!("attribute 'data-line-extents': '{entry}' is not three numbers"));
        };
        if length < 1.0 || length.fract() != 0.0 {
            return Err(format!("attribute 'data-line-extents': '{entry}' does not start with a length of 1 or more"));
        }
        let end = at
            .checked_add(length as usize)
            .ok_or_else(|| format!("attribute 'data-line-extents': '{entry}' is too long"))?;
        let covered = points
            .get(at..end)
            .ok_or_else(|| format!("attribute 'data-line-extents': code points {at} to {end} are past the paragraph's text"))?;
        // One stretch per run the code points lie in.
        for &(run, byte, len) in covered {
            match stretches.last_mut() {
                Some((last, bytes, reach)) if *last == run && *reach == (ascent, descent) && bytes.end == byte => bytes.end = byte + len,
                _ => stretches.push((run, byte..byte + len, (ascent, descent))),
            }
        }
        at = end;
    }
    let baselines = match element.attr("data-line-baselines")? {
        Some(value) => value
            .split(", ")
            .map(|entry| match numbers("data-line-baselines", entry, 3)?.as_slice() {
                &[ascent, descent, baseline] => Ok(((ascent, descent), baseline)),
                _ => Err(format!("attribute 'data-line-baselines': '{entry}' is not three numbers")),
            })
            .collect::<Result<Vec<_>, _>>()?,
        None => return Err("attribute 'data-line-extents' without 'data-line-baselines'".to_owned()),
    };
    Ok(LineExtents {
        stretches,
        mark: pair("data-mark-extent")?,
        soft_break: pair("data-break-extent")?,
        baselines,
    })
}

/// `data-line-start-faces` (HTML profile, Text): entries separated by `, `, each a line start's code point in the
/// paragraph's text (its runs' text, a keycap run's counting none), then one or more `<length> "<face>"`, each with an
/// optional ` <left>px <top>px` shift, by run and byte of the run's text (code_points); with `data-line-start-extents`
/// (`extents`), `<ascent> <descent>` for each pair in order, separated by `, `.
fn line_start_faces(dom: &Dom<'_>, value: &str, extents: Option<&str>, runs: &[Run], elements: &[&Element<'_>]) -> Result<Vec<LineStartFaces>, String> {
    let points = code_points(dom, runs, elements)?;
    let invalid = || format!("'{value}' is not a list of '<code point> <length> \"<face>\"…' entries separated by ', '");
    let mut extents = match extents {
        Some(extents) => Some(
            extents
                .split(", ")
                .map(|entry| match entry.split(' ').map(number).collect::<Result<Vec<_>, _>>().as_deref() {
                    Ok(&[ascent, descent]) if ascent >= 0.0 && descent >= 0.0 => Ok((ascent, descent)),
                    _ => Err(format!(
                        "'data-line-start-extents': '{entry}' is not two numbers at least 0 separated by a space"
                    )),
                })
                .collect::<Result<Vec<_>, _>>()?
                .into_iter(),
        ),
        None => None,
    };
    let mut entries = Vec::new();
    let mut rest = value;
    while !rest.is_empty() {
        let (start, after) = rest.split_once(' ').ok_or_else(invalid)?;
        let start = integer(start)? as usize;
        let &(run, byte, _) = points.get(start).ok_or_else(|| format!("code point {start} is past the paragraph's text"))?;
        let mut faces = Vec::new();
        let mut at = start;
        rest = after;
        loop {
            let (length, after) = rest.split_once(' ').ok_or_else(invalid)?;
            let length = integer(length)? as usize;
            if length == 0 {
                return Err(invalid());
            }
            // The face: a CSS string with `\\` and `\"` escapes, as font-family writes it.
            let mut chars = after.strip_prefix('"').ok_or_else(invalid)?.chars();
            let mut face = String::new();
            loop {
                match chars.next().ok_or_else(invalid)? {
                    '"' => break,
                    '\\' => face.push(chars.next().ok_or_else(invalid)?),
                    c => face.push(c),
                }
            }
            rest = chars.as_str();
            // Its optional shift, ` <left>px <top>px`.
            let mut shift = (0.0, 0.0);
            let mut tokens = rest.strip_prefix(' ').unwrap_or_default().splitn(3, [' ', ',']);
            if let (Some(left), Some(top)) = (
                tokens.next().and_then(|t| t.strip_suffix("px")),
                tokens.next().and_then(|t| t.strip_suffix("px")),
            ) {
                let number = |t: &str| t.parse::<f32>().ok().filter(|v| v.is_finite()).ok_or_else(invalid);
                shift = (number(left)?, number(top)?);
                rest = rest.get(1 + left.len() + 2 + 1 + top.len() + 2..).ok_or_else(invalid)?;
            }
            let end = at.checked_add(length).ok_or_else(invalid)?;
            let covered = points
                .get(at..end)
                .ok_or_else(|| format!("code points {at} to {end} are past the paragraph's text"))?;
            let extent = match extents.as_mut() {
                Some(extents) => Some(extents.next().ok_or("'data-line-start-extents' has fewer entries than it has faces")?),
                None => None,
            };
            // One face per run the code points lie in.
            for &(run, byte, len) in covered {
                match faces.last_mut() {
                    Some(LineStartFace {
                        run: last,
                        bytes,
                        face: same,
                        extent: reach,
                        ..
                    }) if *last == run && *same == face && *reach == extent && bytes.end == byte => bytes.end = byte + len,
                    _ => faces.push(LineStartFace {
                        run,
                        bytes: byte..byte + len,
                        face: face.clone(),
                        shift,
                        extent,
                    }),
                }
            }
            at = end;
            if rest.is_empty() {
                break;
            }
            if let Some(next) = rest.strip_prefix(", ") {
                rest = next;
                break;
            }
            rest = rest.strip_prefix(' ').ok_or_else(invalid)?;
        }
        entries.push(LineStartFaces { run, byte, faces });
    }
    if extents.is_some_and(|mut extents| extents.next().is_some()) {
        return Err("'data-line-start-extents' has more entries than it has faces".to_owned());
    }
    Ok(entries)
}

/// The run's `text-decoration-style` (solid when omitted), or `data-underline-style` when a double strike
/// took the CSS property.
/// `text-underline-offset` and `text-decoration-thickness` in em, without `text-underline-position`: a band in place of
/// the face's `post` band (the model's `underlineBand`); None without an offset.
fn underline_band(style: &Style<'_>) -> Result<Option<EmBand>, String> {
    let Some(offset) = style.get("text-underline-offset") else {
        return Ok(None);
    };
    let em = |value: Option<&str>| value?.strip_suffix("em").and_then(|n| number(n).ok());
    match (
        em(Some(offset)),
        em(style.get("text-decoration-thickness")),
        style.get("text-underline-position"),
    ) {
        (Some(top), Some(size), None) if size > 0.0 => Ok(Some(EmBand { offset: -top, size })),
        _ => Err(format!(
            "CSS property 'text-underline-offset': '{offset}' must be '<n>em', with 'text-decoration-thickness' a positive '<n>em' and no 'text-underline-position'"
        )),
    }
}

/// Checks the style; Chromium reads it, `data-underline` says what every renderer draws.
fn underline_style(element: &Element<'_>, style: &Style<'_>) -> Result<(), String> {
    let attr = element.attr("data-underline-style")?;
    let (what, value) = match attr.as_deref() {
        Some(value) => ("attribute 'data-underline-style'", value),
        None => ("CSS property 'text-decoration-style'", style.get("text-decoration-style").unwrap_or("solid")),
    };
    one_of(what, value, &["solid", "double", "dotted", "dashed", "wavy"])?;
    Ok(())
}

/// Smallest dash, half-wave or zigzag height a decoration piece takes, in thicknesses, and smallest stroke or zigzag line,
/// in px: below them a segment would take more pieces than are worth drawing.
const MIN_DECORATION_LENGTH: f32 = 0.01;

/// `data-underline` or `data-strike` (`what` names it): `line(...)`, `wave(...)` and `zigzag(...)` separated by spaces.
fn decoration_pieces(what: &str, value: &str) -> Result<Vec<DecorationPiece>, String> {
    let invalid = |why: &str| format!("{what}: '{value}' {why}");
    let grammar = "is not pieces 'line(<top> <height> [<on> <off> ...])', 'wave(<centre> <amplitude> <half> <w>px)' or 'zigzag(<top> <height> <w>px|<w>)' separated by spaces";
    let length = |n: f32, name: &str| {
        if n >= MIN_DECORATION_LENGTH {
            Ok(n)
        } else {
            Err(invalid(&format!("has {name} {n}, below {MIN_DECORATION_LENGTH}")))
        }
    };
    let mut pieces = Vec::new();
    let mut rest = value.trim_ascii();
    while !rest.is_empty() {
        let (name, after) = rest.split_once('(').ok_or_else(|| invalid(grammar))?;
        let (args, after) = after.split_once(')').ok_or_else(|| invalid(grammar))?;
        if !after.is_empty() && !after.starts_with(' ') {
            return Err(invalid(grammar));
        }
        rest = after.trim_ascii_start();
        // The stroke, last, is in px; the zigzag line in px or, unitless, in thicknesses.
        let px = args.strip_suffix("px").filter(|a| !a.ends_with(' '));
        let (args, line_px) = match (name, px) {
            ("wave", Some(px)) | ("zigzag", Some(px)) => (px, true),
            ("wave", None) => return Err(invalid(grammar)),
            _ => (args, false),
        };
        let mut numbers = Vec::new();
        for word in args.split_ascii_whitespace() {
            numbers.push(number(word).map_err(|e| format!("{what}: {e}"))?);
        }
        pieces.push(match (name, numbers.as_slice()) {
            ("line", [top, height, dashes @ ..]) if dashes.len().is_multiple_of(2) => {
                for &dash in dashes {
                    length(dash, "a dash")?;
                }
                DecorationPiece::Line {
                    top: *top,
                    height: length(*height, "a height")?,
                    dashes: dashes.to_vec(),
                }
            }
            ("wave", &[centre, amplitude, half, stroke]) if amplitude >= 0.0 => DecorationPiece::Wave {
                centre,
                amplitude,
                half: length(half, "a half-wave")?,
                stroke: length(stroke, "a stroke")?,
            },
            ("zigzag", &[top, height, line]) => DecorationPiece::Zigzag {
                top,
                height: length(height, "a height")?,
                line: if line_px {
                    ZigzagLine::Px(length(line, "a line")?)
                } else {
                    ZigzagLine::Thicknesses(length(line, "a line")?)
                },
            },
            _ => return Err(invalid(grammar)),
        });
    }
    if pieces.is_empty() {
        return Err(invalid("names no piece"));
    }
    Ok(pieces)
}

/// `data-strike-band` or `data-highlight-band` (`attr`): `<O>em <T>em`, the band's top O below the baseline (above when
/// negative) and its thickness T.
fn em_band(attr: &str, value: &str) -> Result<EmBand, String> {
    let em = |n: &str| n.strip_suffix("em").and_then(|n| number(n).ok());
    match value.split_once(' ').map(|(top, size)| (em(top), em(size))) {
        Some((Some(top), Some(size))) if size > 0.0 => Ok(EmBand { offset: -top, size }),
        _ => Err(format!("attribute '{attr}': '{value}' is not '<n>em <positive n>em'")),
    }
}

/// `<position>:<alignment>` in `data-tab-stops`.
fn tab_stop(stop: &str) -> Result<TabStop, String> {
    let invalid = || format!("attribute 'data-tab-stops': '{stop}' is not '<position>:<left|right|center|decimal>'");
    let (position, alignment) = stop.split_once(':').ok_or_else(invalid)?;
    Ok(TabStop {
        position: number(position).map_err(|e| format!("attribute 'data-tab-stops': {e}"))?,
        alignment: match alignment {
            "left" => TabAlign::Left,
            "right" => TabAlign::Right,
            "center" => TabAlign::Center,
            "decimal" => TabAlign::Decimal,
            _ => return Err(invalid()),
        },
    })
}

/// The marker is the `.text-bullet` text before its no-break space; indent and level are the
/// paragraph's `data-bullet-*`, and in stacked columns its `inline-size` and `letter-spacing` where the text starts after
/// it and how far each of its characters' cells reaches past the glyph's advance.
fn bullet(dom: &Dom<'_>, paragraph: &Element<'_>, marker: &Element<'_>) -> Result<Bullet, String> {
    let style = Style::of(marker)?;
    allow(marker, &style, &[], &[BULLET_CSS])?;
    // A copy of the first run's face: checked like the run's, not read.
    if let Some(family) = style.get("font-family") {
        font_families(family).map_err(|e| format!("span.text-bullet: CSS property 'font-family': {e}"))?;
    }
    let text = dom.text_of(marker)?;
    let level = paragraph.attr("data-bullet-level")?.ok_or("attribute 'data-bullet-level' is missing")?;
    Ok(Bullet {
        marker: text
            .strip_suffix(MARKER_SPACE)
            .ok_or("span.text-bullet must end with a no-break space")?
            .to_owned(),
        indent: number_attr(paragraph, "data-bullet-indent")?,
        level: integer(&level).map_err(|e| format!("attribute 'data-bullet-level': {e}"))?,
        text_start: style.px("inline-size")?,
        letter_spacing: style.px("letter-spacing")?.unwrap_or(0.0),
    })
}

fn run(dom: &Dom<'_>, element: &Element<'_>) -> Result<Run, String> {
    if !matches!(element.name, "span" | "a") || !element.has_class("text-run") {
        return Err(format!("expected span.text-run or a.text-run, found <{}>", element.name));
    }
    let style = Style::of(element)?;
    allow(element, &style, &[RUN_ATTRS], &[RUN_CSS])?;
    // U+2011 drawn with U+002D or U+2010, as the HTML says: parley picks a face by the character, so it would draw
    // U+2011 in a fallback face where the run's face lacks it. The word joiner keeps its no-break.
    let hyphen = match element.attr("data-non-breaking-hyphen")?.as_deref() {
        None => None,
        Some("hyphen-minus") => Some(HYPHEN_MINUS_NO_BREAK),
        Some("hyphen") => Some(HYPHEN_NO_BREAK),
        Some(other) => return Err(format!("attribute 'data-non-breaking-hyphen': '{other}' is not hyphen-minus or hyphen")),
    };
    let character_spacing = style.px("letter-spacing")?.unwrap_or(0.0);
    let (content, word_spacing, keycap) = run_text(dom, element, hyphen, character_spacing)?;
    let mut families = font_families(style.require("font-family")?)
        .map_err(|e| format!("CSS property 'font-family': {e}"))?
        .into_iter();
    let font_face = families.next().ok_or("CSS property 'font-family' names no family")?;
    let text = if element.has_attr("data-empty") {
        if content != EMPTY_RUN_TEXT || !word_spacing.is_empty() {
            return Err("a run with data-empty must hold only U+200B".into());
        }
        String::new()
    } else {
        content
    };
    let lines = style.get("text-decoration-line").unwrap_or_default();
    if let Some(line) = lines.split_ascii_whitespace().find(|l| !matches!(*l, "underline" | "line-through")) {
        return Err(format!("CSS property 'text-decoration-line': '{line}' is not underline or line-through"));
    }
    let underline_band = underline_band(&style)?;
    // Without an em band the underline is drawn around the face's post band, over the descenders; these say so for
    // Chromium.
    for (property, value) in UNDERLINE_FROM_FONT {
        if underline_band.is_some() && property == "text-decoration-thickness" {
            continue;
        }
        if let Some(given) = style.get(property) {
            one_of(&format!("CSS property '{property}'"), given, &[value])?;
        }
    }
    underline_style(element, &style)?;
    let underlined = lines.split_ascii_whitespace().any(|l| l == "underline");
    let struck = lines.split_ascii_whitespace().any(|l| l == "line-through") || element.has_attr("data-double-strike");
    for (attr, needs) in [
        ("data-underline", underlined),
        ("data-underline-line-band", underlined),
        ("data-underline-east-asian", underlined),
        ("data-underline-east-asian-start", underlined),
        ("data-strike", struck),
        ("data-strike-band", struck),
        ("data-strike-trim", struck),
        ("data-strike-grid", struck),
    ] {
        if !needs && element.has_attr(attr) {
            return Err(format!(
                "attribute '{attr}' decorates nothing: the run has no {}",
                if attr.starts_with("data-underline") {
                    "underline"
                } else {
                    "line-through or data-double-strike"
                }
            ));
        }
    }
    let shape = |attr: &str, band: Option<EmBand>| -> Result<DecorationShape, String> {
        Ok(DecorationShape {
            band,
            pieces: match element.attr(attr)? {
                Some(pieces) => decoration_pieces(&format!("attribute '{attr}'"), &pieces)?,
                None => DecorationShape::solid().pieces,
            },
        })
    };
    let strike_band = element
        .attr("data-strike-band")?
        .as_deref()
        .map(|band| em_band("data-strike-band", band))
        .transpose()?;
    let highlight = style.color("background-color")?;
    let highlight_band = element
        .attr("data-highlight-band")?
        .as_deref()
        .map(|band| em_band("data-highlight-band", band))
        .transpose()?;
    if highlight_band.is_some() && highlight.is_none() {
        return Err("attribute 'data-highlight-band' bands no highlight: the run has no background-color".into());
    }
    let outline = match style.get("-webkit-text-stroke") {
        Some(stroke) => {
            let (width, color) = stroke
                .split_once(' ')
                .ok_or_else(|| format!("CSS property '-webkit-text-stroke': '{stroke}' is not '<width>px <color>'"))?;
            Some(Outline {
                width: size_px(width).map_err(|e| format!("CSS property '-webkit-text-stroke': {e}"))?,
                color: parse_color(color).map_err(|e| format!("CSS property '-webkit-text-stroke': {e}"))?,
            })
        }
        None => None,
    };
    let line_grid = element.attr("data-underline-line-band")?;
    let strike_grid = element.attr("data-strike-grid")?;
    Ok(Run {
        text,
        font_face,
        fallback_faces: families.collect(),
        language: element.attr("lang")?.map(String::from),
        font_size: style.require_size_px("font-size")?,
        color: style.require_color("color")?,
        bold: one_of("CSS property 'font-weight'", style.require("font-weight")?, &["bold", "normal"])? == "bold",
        italic: one_of("CSS property 'font-style'", style.require("font-style")?, &["italic", "normal"])? == "italic",
        decoration: Decoration {
            underline: underlined.then(|| shape("data-underline", underline_band)).transpose()?,
            underline_color: style.color("text-decoration-color")?,
            underline_line_band: element.has_attr("data-underline-line-band"),
            underline_line_grid: match line_grid.as_deref() {
                None | Some("") => None,
                Some(grid) => Some(
                    px(grid)
                        .ok()
                        .filter(|g| *g > 0.0)
                        .ok_or_else(|| format!("attribute 'data-underline-line-band': '{grid}' is neither empty nor a px length above 0"))?,
                ),
            },
            underline_east_asian: (underlined && element.has_attr("data-underline-east-asian"))
                .then(|| shape("data-underline-east-asian", underline_band))
                .transpose()?,
            underline_east_asian_start: element.has_attr("data-underline-east-asian-start"),
            strike: struck.then(|| shape("data-strike", strike_band)).transpose()?,
            strike_trim: element.has_attr("data-strike-trim"),
            strike_grid: strike_grid
                .map(|grid| {
                    px(&grid)
                        .ok()
                        .filter(|g| *g > 0.0)
                        .ok_or_else(|| format!("attribute 'data-strike-grid': '{grid}' is not a px length above 0"))
                })
                .transpose()?,
        },
        // `top` is the negated offset, omitted at 0.
        baseline_offset: style.px("top")?.map_or(0.0, |top| -top),
        left: style.px("left")?.unwrap_or(0.0),
        decoration_left: element
            .attr("data-decoration-left")?
            .as_deref()
            .map(|left| px(left).map_err(|e| format!("attribute 'data-decoration-left': {e}")))
            .transpose()?,
        italic_pivot_edge: match element.attr("data-italic-pivot")?.as_deref() {
            Some("edge") => {
                // Chromium's offset of the glyph in its inline-block (#797); this renderer places the glyph by its
                // faces' metrics, so it only checks it.
                if let Some(offset) = element.attr("data-italic-pivot-offset")? {
                    px(&offset).map_err(|e| format!("attribute 'data-italic-pivot-offset': {e}"))?;
                }

                true
            }
            Some(other) => return Err(format!("attribute 'data-italic-pivot': expected \"edge\", got {other:?}")),
            None => false,
        },
        character_spacing,
        word_spacing,
        // Omitted when kerned; the profile writes only `none`, CSS's other keywords kern.
        kerning: style
            .get("font-kerning")
            .map(|k| one_of("CSS property 'font-kerning'", k, &["none", "normal", "auto"]))
            .transpose()?
            != Some("none"),
        synthesis: synthesis(element)?,
        highlight,
        highlight_band,
        outline,
        glow: glow(element, &style)?,
        link: link(element)?,
        soft_break_before: element.has_attr("data-soft-break-before"),
        keycap,
        // Stacked in columns: the run's cell across a column, its line height and baseline given together.
        column_cell: match (style.px("line-height")?, element.attr("data-line-baseline")?) {
            (Some(height), Some(_)) if height >= 0.0 => Some(ColumnCellBox {
                height,
                baseline: number_attr(element, "data-line-baseline")?,
            }),
            (None, None) => None,
            _ => return Err("a run's line-height must be a non-negative px value given with data-line-baseline, its cell across a stacked column".into()),
        },
    })
}

/// A run's text and the byte range of each word wrapped in a `<span>` of its own `letter-spacing`
/// (`wordCharacterSpacing`), with that spacing. A word span holds text only and has no other attribute or CSS. A run
/// whose only child is a keycap `<svg>` is that keycap: its text is the base character, U+FE0F and U+20E3, or U+20E3
/// alone without a base (layout draws neither, as the keycap is an inline box).
fn run_text(dom: &Dom<'_>, run: &Element<'_>, hyphen: Option<&str>, letter_spacing: f32) -> Result<(String, Vec<WordSpacing>, Option<Keycap>), String> {
    if let [Node::Element(id)] = run.children[..] {
        let svg = dom.element(id)?;
        if svg.name == "svg" {
            let keycap = keycap(dom, svg, letter_spacing).map_err(|e| format!("keycap: {e}"))?;
            let text = match &keycap.base {
                Some(base) => format!("{}\u{FE0F}\u{20E3}", base.character),
                None => "\u{20E3}".to_owned(),
            };
            return Ok((text, Vec::new(), Some(keycap)));
        }
    }
    let mut text = String::new();
    let mut words = Vec::new();
    let push = |text: &mut String, piece: &str| match hyphen {
        Some(hyphen) => text.push_str(&piece.replace('\u{2011}', hyphen)),
        None => text.push_str(piece),
    };
    for node in &run.children {
        match *node {
            Node::Text(id) => push(&mut text, &decode(dom.raw_text(id)?)?),
            Node::Element(id) => {
                let word = dom.element(id)?;
                if word.name != "span" {
                    return Err(format!("unexpected <{}> inside <{}>: a run holds text and word spans", word.name, run.name));
                }
                let style = Style::of(word)?;
                allow(word, &style, &[WORD_ATTRS], &[WORD_CSS]).map_err(|e| format!("word span: {e}"))?;
                if word.has_attr("class") {
                    return Err("word span: attribute 'class' is not in the profile; a word span has only a letter-spacing style".into());
                }
                let spacing = style.px("letter-spacing")?.ok_or("word span: CSS property 'letter-spacing' is missing")?;
                let word_text = dom.text_of(word).map_err(|e| format!("word span: {e}"))?;
                let Some(pieces) = word.attr("data-pieces")? else {
                    let start = text.len();
                    push(&mut text, &word_text);
                    words.push((start..text.len(), spacing));
                    continue;
                };
                // A word of several pieces in one span: each `<code points>:<letter-spacing>` piece is a range of its own, as
                // a word span per piece would be; the span's own letter-spacing is their mean, unread.
                let mut rest: &str = &word_text;
                for piece in pieces.split(' ') {
                    let (count, piece_spacing) = piece
                        .split_once(':')
                        .ok_or_else(|| format!("word span: attribute 'data-pieces': '{piece}' is not <code points>:<letter-spacing>"))?;
                    let count = integer(count).map_err(|e| format!("word span: attribute 'data-pieces': {e}"))?;
                    let piece_spacing = number(piece_spacing).map_err(|e| format!("word span: attribute 'data-pieces': {e}"))?;
                    if count == 0 {
                        return Err(format!("word span: attribute 'data-pieces' '{pieces}' has a piece of no code points"));
                    }
                    // The byte offset after the piece's code points: each code point's start, then the end of the text.
                    let end = rest
                        .char_indices()
                        .map(|(at, _)| at)
                        .chain(std::iter::once(rest.len()))
                        .nth(count as usize)
                        .ok_or_else(|| format!("word span: attribute 'data-pieces' '{pieces}' counts more code points than its text '{word_text}' has"))?;
                    let (taken, left) = rest.split_at(end);
                    let start = text.len();
                    push(&mut text, taken);
                    words.push((start..text.len(), piece_spacing));
                    rest = left;
                }
                if !rest.is_empty() {
                    return Err(format!("word span: attribute 'data-pieces' '{pieces}' covers less than its text '{word_text}'"));
                }
            }
        }
    }
    Ok((text, words, None))
}

/// A keycap's `<svg class="keycap">` (HTML profile, Text): its geometry and base character, which a keycap's U+20E3
/// alone, stacked by ink, has none of. Every length the element states twice (the viewBox and the CSS size, the ring's
/// corner and size) must agree, and its margins must be one of the forms a keycap lies on its line in; in a stacked
/// column the bottom one is the run's `letter_spacing`.
fn keycap(dom: &Dom<'_>, svg: &Element<'_>, letter_spacing: f32) -> Result<Keycap, String> {
    let em = |what: &str, value: &str| -> Result<f32, String> {
        let length = value.strip_suffix("em").ok_or_else(|| format!("{what}: '{value}' is not a length in em"))?;
        number(length).map_err(|e| format!("{what}: {e}"))
    };
    let numbers = |element: &Element<'_>, name: &str| -> Result<f32, String> { number_attr(element, name).map_err(|e| format!("<{}> {e}", element.name)) };
    let attr_is = |element: &Element<'_>, name: &str, value: &str| -> Result<(), String> {
        match element.attr(name)?.as_deref() {
            Some(given) if given == value => Ok(()),
            given => Err(format!("<{}> attribute '{name}' must be '{value}', found {given:?}", element.name)),
        }
    };
    // The HTML writes each length from the same f64 sums, so they agree to f32 rounding.
    let close = |stated: f32, derived: f32| (stated - derived).abs() <= 1e-5 * stated.abs().max(1.0);
    let agree = |what: &str, stated: f32, derived: f32| -> Result<(), String> {
        if close(stated, derived) {
            Ok(())
        } else {
            Err(format!("{what} is {stated}, the other lengths make it {derived}"))
        }
    };

    if !svg.has_class("keycap") || svg.attr("class")?.as_deref() != Some("keycap") {
        return Err("expected <svg class=\"keycap\"> as the run's only child".into());
    }
    let style = Style::of(svg)?;
    allow(svg, &style, &[KEYCAP_SVG_ATTRS], &[KEYCAP_SVG_CSS])?;
    let view_box = svg.attr("viewBox")?.ok_or("attribute 'viewBox' is missing")?;
    let [x, y, advance, height] = match view_box.split_ascii_whitespace().map(number).collect::<Result<Vec<_>, _>>()?[..] {
        [x, y, w, h] if w >= 0.0 && h > 0.0 => [x, y, w, h],
        _ => return Err(format!("attribute 'viewBox': '{view_box}' is not '0 <-top> <advance> <height>'")),
    };
    let children = dom.elements_of(&svg.children)?;
    let (rect, text) = match children[..] {
        [rect] => (rect, None),
        [rect, text] => (rect, Some(text)),
        _ => return Err("an <svg class=\"keycap\"> holds a <rect> and a <text>, or stacked by ink a <rect> alone".into()),
    };
    if rect.name != "rect" || text.is_some_and(|text| text.name != "text") {
        return Err(format!(
            "an <svg class=\"keycap\"> holds a <rect> and a <text>, or stacked by ink a <rect> alone, found <{}>{}",
            rect.name,
            text.map_or(String::new(), |text| format!(" and <{}>", text.name))
        ));
    }
    for (element, attrs) in [(Some(rect), KEYCAP_RECT_ATTRS), (text, KEYCAP_TEXT_ATTRS)] {
        let Some(element) = element else { continue };
        let style = Style::of(element)?;
        allow(element, &style, &[attrs], &[])?;
        if element.has_attr("class") {
            return Err(format!("<{}> attribute 'class' is not in the profile", element.name));
        }
    }
    attr_is(rect, "fill", "none")?;
    attr_is(rect, "stroke", "currentColor")?;
    let stroke = numbers(rect, "stroke-width")?;
    let size = height;
    let top = -y;
    let descent = size - top;
    agree("the viewBox's x", x, 0.0)?;
    agree("CSS property 'width'", em("CSS property 'width'", style.require("width")?)?, advance)?;
    agree("CSS property 'height'", em("CSS property 'height'", style.require("height")?)?, height)?;
    // How the keycap lies on its line (HTML profile, Keycaps). The box's direction turns or stacks it in layout, so
    // only the form is checked here.
    let margin = style.require("margin")?;
    let lies = (style.get("transform"), style.get("writing-mode"), style.get("letter-spacing"));
    let margin_em = |value: &str| em("CSS property 'margin'", value);
    match (&margin.split_ascii_whitespace().collect::<Vec<_>>()[..], lies) {
        // On a horizontal line: no height. A keycap without a base lies only in a stacked column.
        ([above, "0", below], (None, None, None)) if text.is_some() => {
            agree("the top margin", margin_em(above)?, -top)?;
            agree("the bottom margin", margin_em(below)?, -descent)?;
        }
        // Turned with a vertical line's glyphs: its advance down the line and no width across it, the baseline at
        // the under side's margin or the line's middle at the box's.
        ([above, right, below, left], (Some(turn), Some("horizontal-tb"), None)) if text.is_some() => {
            let (under, over) = match turn {
                "rotate(90deg)" => (left, right),
                "rotate(-90deg)" => (right, left),
                _ => return Err(format!("CSS property 'transform': '{turn}' is not rotate(90deg) or rotate(-90deg)")),
            };
            agree("the top margin", margin_em(above)?, (advance - size) / 2.0)?;
            agree("the bottom margin", margin_em(below)?, (advance - size) / 2.0)?;
            let under = margin_em(under)?;
            if !close(under, size / 2.0 - descent - advance / 2.0) && !close(under, -advance / 2.0) {
                return Err(format!(
                    "the margin under the turned keycap is {under}em, neither its baseline's {}em nor its middle's {}em",
                    size / 2.0 - descent - advance / 2.0,
                    -advance / 2.0
                ));
            }
            agree("the margin over the turned keycap", margin_em(over)?, -advance - under)?;
        }
        // Upright in a stacked column: its size down the column, then the run's letter-spacing, centred across it.
        (["0", right, below, left], (None, Some("horizontal-tb"), Some("0"))) => {
            agree("the right margin", margin_em(right)?, -advance / 2.0)?;
            agree("the left margin", margin_em(left)?, -advance / 2.0)?;
            agree(
                "the bottom margin",
                px(below).map_err(|e| format!("CSS property 'margin': {e}"))?,
                letter_spacing,
            )?;
        }
        _ => {
            return Err(format!(
                "CSS property 'margin': '{margin}' with 'transform', 'writing-mode' and 'letter-spacing' {lies:?} is not a horizontal, turned or stacked keycap's, and one without a base is stacked (HTML profile, Keycaps)"
            ));
        }
    }

    if !(stroke > 0.0 && stroke < size) {
        return Err(format!("<rect> attribute 'stroke-width': {stroke} is not between 0 and the ring's size {size}"));
    }
    let left = numbers(rect, "x")? - stroke / 2.0;
    agree("<rect> attribute 'y'", numbers(rect, "y")?, stroke / 2.0 - top)?;
    agree("<rect> attribute 'width'", numbers(rect, "width")?, size - stroke)?;
    agree("<rect> attribute 'height'", numbers(rect, "height")?, size - stroke)?;

    let Some(text) = text else {
        return Ok(Keycap {
            advance,
            left,
            descent,
            size,
            stroke,
            base: None,
        });
    };
    attr_is(text, "text-anchor", "middle")?;
    attr_is(text, "fill", "currentColor")?;
    agree("<text> attribute 'x'", numbers(text, "x")?, left + size / 2.0)?;
    let family = text.attr("font-family")?.ok_or("<text> attribute 'font-family' is missing")?;
    let face = match font_families(&family).map_err(|e| format!("<text> attribute 'font-family': {e}"))?.as_slice() {
        [face] => face.clone(),
        _ => return Err(format!("<text> attribute 'font-family': '{family}' must name one family")),
    };
    let weight = numbers(text, "font-weight")?;
    if !(1.0..=1000.0).contains(&weight) {
        return Err(format!("<text> attribute 'font-weight': {weight} is not between 1 and 1000"));
    }
    let base_size = numbers(text, "font-size")?;
    if base_size <= 0.0 {
        return Err(format!("<text> attribute 'font-size': {base_size} is not positive"));
    }
    let content = dom.text_of(text)?;
    let mut chars = content.chars();
    let character = match (chars.next(), chars.next()) {
        (Some(base @ ('0'..='9' | '#' | '*')), None) => base,
        _ => return Err(format!("<text> must hold one of 0-9, # or *, found '{content}'")),
    };

    Ok(Keycap {
        advance,
        left,
        descent,
        size,
        stroke,
        base: Some(KeycapBase {
            character,
            face,
            weight,
            size: base_size,
            rise: -numbers(text, "y")?,
        }),
    })
}

/// `data-synthetic-bold` and `data-synthetic-italic`, each the browser's when omitted.
fn synthesis(element: &Element<'_>) -> Result<Synthesis, String> {
    let attr = |name: &str| -> Result<Option<f32>, String> {
        element
            .attr(name)?
            .map(|v| number(&v).map_err(|e| format!("attribute '{name}': {e}")))
            .transpose()
    };
    let browser = Synthesis::default();
    let bold_stroke_em = attr("data-synthetic-bold")?.unwrap_or(browser.bold_stroke_em);
    if bold_stroke_em < 0.0 {
        return Err(format!("attribute 'data-synthetic-bold': {bold_stroke_em} is negative"));
    }
    Ok(Synthesis {
        bold_stroke_em,
        italic_shear: attr("data-synthetic-italic")?.unwrap_or(browser.italic_shear),
    })
}

/// The `text-shadow` entry that `data-text-shadow` names `glow`. The run's shadow entry is not
/// read: the renderer draws only the object's shadow (`model::Run`).
fn glow(element: &Element<'_>, style: &Style<'_>) -> Result<Option<Shadow>, String> {
    let entries = style.get("text-shadow").map(|s| split_top_level(s, ',')).unwrap_or_default();
    let names = element.attr("data-text-shadow")?.unwrap_or_default();
    let names: Vec<&str> = names.split_ascii_whitespace().collect();
    if names.len() != entries.len() || names.iter().any(|n| !matches!(*n, "glow" | "shadow")) {
        return Err(format!(
            "data-text-shadow '{}' must name each text-shadow entry 'glow' or 'shadow'",
            names.join(" ")
        ));
    }
    names
        .iter()
        .zip(entries)
        .find(|(name, _)| **name == "glow")
        .map(|(_, entry)| shadow(entry, ShadowKind::Outer).map_err(|e| format!("CSS property 'text-shadow': {e}")))
        .transpose()
}

#[cfg(test)]
mod tests {
    use crate::color::Rgba;
    use crate::model::{
        DecorationPiece, DecorationShape, EmBand, ParagraphAlign, Shrink, ShrinkLevel, ShrinkLine, SlideObject, Synthesis, TabAlign, TextFit, TextObject,
        VerticalAlign, ZigzagLine,
    };
    use crate::profile::parse;
    use crate::profile::tests::document;

    const RUN_STYLE: &str =
        "font-family: &quot;Calibri&quot;; font-size: 16px; color: #000000; font-weight: normal; font-style: normal; text-decoration-style: solid;";
    const PARAGRAPH_STYLE: &str = "text-align: left; direction: ltr; margin-top: 1px; margin-bottom: 2px; line-height: 19.2px; tab-size: 96px;";

    fn text_object(paragraphs: &str) -> Result<TextObject, String> {
        fitted_object(r#"data-text-fit="none""#, paragraphs)
    }

    fn fitted_object(fit: &str, paragraphs: &str) -> Result<TextObject, String> {
        let html = document(&format!(
            r#"<div class="slide-element slide-text" data-object-name="T" {fit} data-text-direction="horizontal" style="left: 0px; top: 0px; width: 100px; height: 50px; padding: 0px 0px 0px 0px; align-items: flex-end; white-space: pre-wrap; overflow-wrap: break-word; direction: ltr; border-radius: 0%;"><div class="text-content" style="width: 100%;">{paragraphs}</div></div>"#
        ));
        match parse(&html)?.slides.pop().and_then(|mut s| s.objects.pop()) {
            Some(SlideObject::Text(object)) => Ok(object),
            _ => Err("not a text object".into()),
        }
    }

    #[test]
    fn reads_a_mirrored_text_content_and_rejects_other_transforms() {
        let content = |style: &str| {
            let html = document(&format!(
                r#"<div class="slide-element slide-text" data-object-name="T" data-text-fit="none" data-text-direction="horizontal" style="left: 0px; top: 0px; width: 100px; height: 50px; padding: 0px 0px 0px 0px; align-items: flex-end; white-space: pre-wrap; overflow-wrap: break-word; direction: ltr; border-radius: 0%;"><div class="text-content" style="{style}"></div></div>"#
            ));
            parse(&html).map(|mut p| match p.slides.pop().and_then(|mut s| s.objects.pop()) {
                Some(SlideObject::Text(object)) => object.text.is_some_and(|t| t.mirrored),
                _ => false,
            })
        };
        assert_eq!(content("width: 100%;"), Ok(false));
        assert_eq!(content("width: 100%; transform: scaleX(-1);"), Ok(true));
        assert!(content("width: 100%; transform: rotate(1deg);").unwrap_err().contains("is not scaleX(-1)"));
    }

    #[test]
    fn reads_a_decoration_shift_and_rejects_one_that_is_not_two_px_lengths() {
        let shift = |attribute: &str| {
            let html = document(&format!(
                r#"<div class="slide-element slide-text" data-object-name="T" data-text-fit="none" data-text-direction="horizontal" {attribute} style="left: 0px; top: 0px; width: 100px; height: 50px; padding: 0px 0px 0px 0px; align-items: flex-end; white-space: pre-wrap; overflow-wrap: break-word; direction: ltr; border-radius: 0%;"><div class="text-content" style="width: 100%;"></div></div>"#
            ));
            parse(&html).map(|mut p| match p.slides.pop().and_then(|mut s| s.objects.pop()) {
                Some(SlideObject::Text(object)) => object.text.map(|t| t.decoration_shift),
                _ => None,
            })
        };
        assert_eq!(shift(""), Ok(Some([0.0, 0.0])));
        assert_eq!(shift(r#"data-decoration-shift="-0.25px -0.5px""#), Ok(Some([-0.25, -0.5])));
        assert!(shift(r#"data-decoration-shift="-0.25px""#).unwrap_err().contains("is not two px lengths"));
        assert!(shift(r#"data-decoration-shift="1em 0px""#).unwrap_err().contains("is not a px length"));
    }

    #[test]
    fn reads_columns_that_run_past_the_bottom_padding_as_a_bottom_inset_below_zero() {
        let margin = |height: &str| {
            let html = document(&format!(
                r#"<div class="slide-element slide-text" data-object-name="T" data-text-fit="none" data-text-direction="stackedColumns" style="left: 0px; top: 0px; width: 100px; height: 50px; padding: 9px 1px 0px 2px; align-items: flex-start; white-space: pre-wrap; overflow-wrap: break-word; direction: ltr; border-radius: 0%;"><div class="text-content" style="width: 100%; writing-mode: vertical-lr; text-orientation: upright; height: {height}; align-content: start;"></div></div>"#
            ));
            parse(&html).map(|mut p| match p.slides.pop().and_then(|mut s| s.objects.pop()) {
                Some(SlideObject::Text(object)) => object.text.map(|t| t.margin),
                _ => None,
            })
        };
        assert_eq!(margin("100%"), Ok(Some([9.0, 1.0, 0.0, 2.0])));
        assert_eq!(margin("calc(100% + 1.5px)"), Ok(Some([9.0, 1.0, -1.5, 2.0])));
        assert!(margin("calc(100% - 1.5px)").unwrap_err().contains("is not 100% or calc(100% + <n>px)"));
        assert!(margin("calc(100% + -1.5px)").is_err());
    }

    #[test]
    fn accepts_the_anchor_of_turned_lines_and_rejects_other_values() {
        let content = |style: &str| {
            parse(&document(&format!(
                r#"<div class="slide-element slide-text" data-object-name="T" data-text-fit="none" data-text-direction="vertical" style="left: 0px; top: 0px; width: 100px; height: 50px; padding: 0px 0px 0px 0px; align-items: flex-end; white-space: pre-wrap; overflow-wrap: break-word; direction: ltr; border-radius: 0%;"><div class="text-content" style="{style}"></div></div>"#
            )))
            .map(|_| ())
        };
        for value in ["start", "center", "end", "unsafe center", "unsafe end"] {
            assert_eq!(
                content(&format!("width: 100%; writing-mode: sideways-rl; height: 100%; align-content: {value};")),
                Ok(())
            );
        }
        assert!(content("width: 100%; align-content: space-between;").unwrap_err().contains("align-content"));
    }

    #[test]
    fn reads_a_stacked_markers_text_start_and_letter_spacing() {
        let html = format!(
            r#"<div class="text-paragraph" data-line-baseline="16" data-bullet-level="0" data-bullet-type="number" data-bullet-indent="36" data-bullet-start="1" style="{PARAGRAPH_STYLE} padding-inline-start: 36px; text-indent: -36px;"><span class="text-bullet" style="display: inline-block; inline-size: 62.5px; letter-spacing: 4.45px; white-space: nowrap;">1.&nbsp;</span><span class="text-run" style="{RUN_STYLE}">a</span></div>"#
        );
        let text = text_object(&html).unwrap().text.expect("text");
        let bullet = text.paragraphs[0].bullet.as_ref().expect("bullet");
        assert_eq!((bullet.text_start, bullet.letter_spacing), (Some(62.5), 4.45));
    }

    #[test]
    fn reads_a_highlight_band_and_rejects_one_without_a_highlight_or_on_a_stacked_line() {
        let paragraph = |attrs: &str, style: &str| {
            format!(
                r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run" {attrs} style="{RUN_STYLE}{style}">a</span></div>"#
            )
        };
        let band = |attrs: &str, style: &str| {
            text_object(&paragraph(attrs, style)).map(|object| {
                let run = &object.text.expect("text").paragraphs[0].runs[0];
                (run.highlight.is_some(), run.highlight_band)
            })
        };
        let yellow = " background-color: #ffff00;";
        assert_eq!(
            band(r#"data-highlight-band="-1.1em 1.365em""#, yellow),
            Ok((true, Some(EmBand { offset: 1.1, size: 1.365 })))
        );
        assert_eq!(band("", yellow), Ok((true, None)));
        assert!(band(r#"data-highlight-band="-1.1em 1.365em""#, "").is_err_and(|e| e.contains("bands no highlight")));
        assert!(band(r#"data-highlight-band="-1.1em 0em""#, yellow).is_err_and(|e| e.contains("attribute 'data-highlight-band': '-1.1em 0em' is not")));
        let stacked = document(&format!(
            r#"<div class="slide-element slide-text" data-object-name="T" data-text-fit="none" data-text-direction="stacked" style="left: 0px; top: 0px; width: 100px; height: 50px; padding: 0px 0px 0px 0px; align-items: flex-end; white-space: pre-wrap; overflow-wrap: break-word; direction: ltr; border-radius: 0%;"><div class="text-content" style="width: 100%;">{}</div></div>"#,
            paragraph(r#"data-highlight-band="-1.1em 1.365em""#, yellow)
        ));
        assert!(parse(&stacked).is_err_and(|e| e.contains("on a run of a stacked box")));
    }

    #[test]
    fn reads_where_an_upright_runs_decorations_go_and_how_its_italic_leans() {
        let run = |attrs: &str| {
            let html = format!(
                r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run" {attrs} style="{RUN_STYLE}">a</span></div>"#
            );
            text_object(&html).map(|object| {
                let run = &object.text.expect("text").paragraphs[0].runs[0];
                (run.decoration_left, run.italic_pivot_edge)
            })
        };
        assert_eq!(
            run(r#"data-decoration-left="-5.25px" data-synthetic-italic="0.3333" data-italic-pivot="edge""#),
            Ok((Some(-5.25), true))
        );
        assert_eq!(run(""), Ok((None, false)));
        assert!(run(r#"data-italic-pivot="baseline""#).is_err_and(|e| e.contains("data-italic-pivot")));
        assert_eq!(
            run(r#"data-synthetic-italic="0.3333" data-italic-pivot="edge" data-italic-pivot-offset="3.84px""#),
            Ok((None, true))
        );
        assert!(
            run(r#"data-synthetic-italic="0.3333" data-italic-pivot="edge" data-italic-pivot-offset="wide""#)
                .is_err_and(|e| e.contains("data-italic-pivot-offset"))
        );
    }

    #[test]
    fn reads_the_grid_a_line_bands_thickness_rounds_to() {
        let grid = |value: &str| {
            let html = format!(
                r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run" data-underline-line-band="{value}" style="{RUN_STYLE} text-decoration-line: underline; text-decoration-thickness: from-font; text-underline-position: from-font; text-decoration-skip-ink: none;">a</span></div>"#
            );
            text_object(&html).map(|object| {
                let run = &object.text.expect("text").paragraphs[0].runs[0];
                (run.decoration.underline_line_band, run.decoration.underline_line_grid)
            })
        };
        assert_eq!(grid(""), Ok((true, None)));
        assert_eq!(grid("0.16px"), Ok((true, Some(0.16))));
        for bad in ["0px", "-0.16px", "0.16", "0.16px down", "down"] {
            assert!(grid(bad).is_err_and(|e| e.contains("data-underline-line-band")), "{bad}");
        }
    }

    #[test]
    fn reads_the_grid_a_strikes_top_lies_on() {
        let grid = |value: &str| {
            let html = format!(
                r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run" data-strike-grid="{value}" style="{RUN_STYLE} text-decoration-line: line-through;">a</span></div>"#
            );
            text_object(&html).map(|object| object.text.expect("text").paragraphs[0].runs[0].decoration.strike_grid)
        };
        assert_eq!(grid("0.16px"), Ok(Some(0.16)));
        for bad in ["", "0px", "-0.16px", "0.16"] {
            assert!(grid(bad).is_err_and(|e| e.contains("data-strike-grid")), "{bad}");
        }
    }

    #[test]
    fn reads_paragraphs_bullets_and_runs() {
        let html = format!(
            r#"<div class="text-paragraph" data-line-baseline="16" data-tab-stops="96:left,192.5:decimal" data-bullet-level="1" data-bullet-type="number" data-bullet-indent="27" data-bullet-start="3" style="{PARAGRAPH_STYLE} padding-left: 13.5px; text-indent: 0px;"><span class="text-bullet" style="display: inline-block; width: 13.5px;">3.&nbsp;</span><span class="text-run" lang="en-US" data-vertical-align="super" data-text-shadow="glow shadow" data-double-strike="" data-underline-style="wavy" data-underline="line(-1 1.5)" data-underline-line-band="" data-strike="line(-0.46 0.64) line(1.46 0.64)" data-strike-band="-0.25em 0.05em" style="{RUN_STYLE} text-decoration-line: underline line-through; text-decoration-color: #00FF00; text-decoration-thickness: from-font; text-underline-position: from-font; text-decoration-skip-ink: none; position: relative; top: -4.5px; letter-spacing: 1.5px; font-kerning: none; background-color: #FFFF00; -webkit-text-stroke: 0.75px rgba(1, 2, 3, 0.5); text-shadow: 0px 0px 6px rgba(255, 0, 0, 0.6), 2px 2px 3px #000000;">a &amp; b</span><br><a class="text-run" href="https://x.test/?a=1&amp;b=2" title="Tip" data-slide="2" data-soft-break-before="" style="{RUN_STYLE}">c</a><span class="text-run" data-empty="" style="{RUN_STYLE}">&#8203;</span></div>"#
        );
        let object = text_object(&html).unwrap();
        let text = object.text.expect("text");
        assert_eq!(text.vertical_align, VerticalAlign::Bottom);
        let [p] = &text.paragraphs[..] else { panic!("one paragraph") };
        assert_eq!(
            (p.line_box.height, p.line_box.baseline, p.space_before, p.space_after, p.default_tab_stop),
            (19.2, 16.0, 1.0, 2.0, 96.0)
        );
        assert_eq!(
            p.tab_stops.iter().map(|t| (t.position, t.alignment)).collect::<Vec<_>>(),
            [(96.0, TabAlign::Left), (192.5, TabAlign::Decimal)]
        );
        let bullet = p.bullet.as_ref().expect("bullet");
        assert_eq!((bullet.marker.as_str(), bullet.indent, bullet.level), ("3.", 27.0, 1));
        let [a, c, empty] = &p.runs[..] else { panic!("three runs") };
        assert_eq!(
            (a.text.as_str(), a.font_face.as_str(), a.baseline_offset, a.character_spacing),
            ("a & b", "Calibri", 4.5, 1.5)
        );
        let line = |top: f32, height: f32| DecorationPiece::Line {
            top,
            height,
            dashes: Vec::new(),
        };
        // A from-font underline: the face's post band, PowerPoint's heavy piece around it.
        assert_eq!(
            a.decoration.underline,
            Some(DecorationShape {
                band: None,
                pieces: vec![line(-1.0, 1.5)]
            })
        );
        assert!(a.decoration.underline_line_band);
        assert_eq!(
            a.decoration.strike,
            Some(DecorationShape {
                band: Some(EmBand { offset: 0.25, size: 0.05 }),
                pieces: vec![line(-0.46, 0.64), line(1.46, 0.64)]
            })
        );
        assert!(c.decoration.underline.is_none() && c.decoration.strike.is_none());
        assert_eq!(
            (a.decoration.underline_color, a.highlight),
            (Some(Rgba(0, 255, 0, 1.0)), Some(Rgba(255, 255, 0, 1.0)))
        );
        assert_eq!(a.outline.as_ref().map(|o| (o.width, o.color)), Some((0.75, Rgba(1, 2, 3, 0.5))));
        let glow = a.glow.as_ref().expect("glow");
        assert_eq!((glow.blur, glow.color), (6.0, Rgba(255, 0, 0, 0.6)));
        assert!(c.soft_break_before && !a.soft_break_before);
        assert!(!a.kerning && c.kerning, "font-kerning: none turns kerning off; omitted, the run is kerned");
        let link = c.link.as_ref().expect("link");
        assert_eq!(
            (link.href.as_str(), link.tooltip.as_deref(), link.slide),
            ("https://x.test/?a=1&b=2", Some("Tip"), Some(2))
        );
        assert_eq!(empty.text, "");
    }

    #[test]
    fn reads_the_mark_and_break_baselines_or_falls_back_to_the_line_baseline() {
        let line_box = |attrs: &str| {
            let html = format!(r#"<div class="text-paragraph" data-line-baseline="16"{attrs} style="{PARAGRAPH_STYLE}"></div>"#);
            text_object(&html).map(|o| {
                o.text
                    .and_then(|t| t.paragraphs.first().map(|p| (p.line_box.mark_baseline, p.line_box.break_baseline)))
            })
        };
        assert_eq!(line_box(r#" data-mark-baseline="15.5" data-break-baseline="15.75""#), Ok(Some((15.5, 15.75))));
        assert_eq!(line_box(""), Ok(Some((16.0, 16.0))));
        let error = line_box(r#" data-mark-baseline="high""#).err().unwrap_or_default();
        assert!(error.contains("attribute 'data-mark-baseline'"), "{error}");
    }

    #[test]
    fn reads_the_baseline_grid_or_none() {
        let grid = |attrs: &str| {
            let html = format!(r#"<div class="text-paragraph" data-line-baseline="16"{attrs} style="{PARAGRAPH_STYLE}"></div>"#);
            text_object(&html).map(|o| o.text.and_then(|t| t.paragraphs.first().map(|p| p.line_box.baseline_grid)))
        };
        assert_eq!(grid(r#" data-baseline-grid="0.16px""#), Ok(Some(0.16)));
        assert_eq!(grid(""), Ok(Some(0.0)));
        for bad in ["0px", "-1px", "0.16", "x"] {
            let error = grid(&format!(r#" data-baseline-grid="{bad}""#)).err().unwrap_or_default();
            assert!(error.contains("attribute 'data-baseline-grid'"), "{bad}: {error}");
        }
    }

    #[test]
    fn reads_how_a_shrink_level_moves_the_line() {
        let fit_line = |attrs: &str| {
            let html = format!(r#"<div class="text-paragraph" data-line-baseline="16"{attrs} style="{PARAGRAPH_STYLE}"></div>"#);
            text_object(&html).map(|o| o.text.and_then(|t| t.paragraphs.first().map(|p| p.line_box.shrink)))
        };
        assert_eq!(fit_line(""), Ok(Some(ShrinkLine::Top(1.0))));
        assert_eq!(fit_line(r#" data-text-fit-line="fixed""#), Ok(Some(ShrinkLine::Fixed)));
        assert_eq!(fit_line(r#" data-text-fit-line="bottom""#), Ok(Some(ShrinkLine::Bottom)));
        assert_eq!(fit_line(r#" data-text-fit-line="top 0.8""#), Ok(Some(ShrinkLine::Top(0.8))));
        for value in ["top", "top0.8", "top 0", "top 1.5", "bottom 1", "middle"] {
            let error = fit_line(&format!(r#" data-text-fit-line="{value}""#)).err().unwrap_or_default();
            assert!(error.contains("attribute 'data-text-fit-line'"), "{value}: {error}");
        }
    }

    #[test]
    fn reads_the_logical_spaces_and_the_column_shift_of_a_paragraph_in_columns() {
        let read = |style: &str| {
            let html = format!(
                r#"<div class="text-paragraph" data-line-baseline="16" style="text-align: left; direction: ltr; {style} line-height: 19.2px; tab-size: 96px;"></div>"#
            );
            text_object(&html).map(|o| {
                o.text
                    .and_then(|t| t.paragraphs.first().map(|p| (p.space_before, p.space_after, p.line_box.column_shift)))
            })
        };
        assert_eq!(
            read("margin-block-start: 3px; margin-block-end: 4px; position: relative; left: -2.5px;"),
            Ok(Some((3.0, 4.0, -2.5)))
        );
        assert_eq!(read("margin-top: 1px; margin-bottom: 2px;"), Ok(Some((1.0, 2.0, 0.0))));
        let error = read("margin-top: 1px; margin-bottom: 2px; position: absolute; left: 1px;")
            .err()
            .unwrap_or_default();
        assert!(error.contains("'position'"), "{error}");
        let wrap = |value: &str| {
            let html = format!(r#"<div class="text-paragraph" data-line-baseline="16" data-wrap-shift="{value}" style="{PARAGRAPH_STYLE}"></div>"#);
            text_object(&html).map(|o| o.text.and_then(|t| t.paragraphs.first().map(|p| p.line_box.wrap_shift)))
        };
        assert_eq!(wrap("-1.5"), Ok(Some(-1.5)));
        let error = wrap("left").err().unwrap_or_default();
        assert!(error.contains("attribute 'data-wrap-shift'"), "{error}");
    }

    #[test]
    fn reads_the_line_start_faces_as_bytes_of_each_run_and_rejects_entries_past_the_text() {
        let faces = |value: &str| {
            let html = format!(
                r#"<div class="text-paragraph" data-line-baseline="16" data-line-start-faces='{value}' style="{PARAGRAPH_STYLE}"><span class="text-run" data-non-breaking-hyphen="hyphen-minus" style="{RUN_STYLE}">这&#8209;是</span><span class="text-run" style="{RUN_STYLE}">是这</span></div>"#
            );
            text_object(&html).map(|o| o.text.map(|mut t| std::mem::take(&mut t.paragraphs[0].line_start_faces)))
        };
        // U+2011 is one code point drawn as "-" and U+2060; the second face runs into the next run.
        let read = faces(r#"2 1 "MS Gothic" 2 "Yu \"Gothic\"", 3 1 "MS Gothic""#).unwrap().expect("text");
        assert_eq!(read.len(), 2);
        assert_eq!((read[0].run, read[0].byte), (0, 7));
        let spans: Vec<_> = read[0].faces.iter().map(|f| (f.run, f.bytes.clone(), f.face.as_str())).collect();
        assert_eq!(spans, [(0, 7..10, "MS Gothic"), (1, 0..6, "Yu \"Gothic\"")]);
        assert_eq!((read[1].run, read[1].byte, read[1].faces[0].bytes.clone()), (1, 0, 0..3));
        // A face's optional shift, px right and down past its run's place.
        let shifted = faces(r#"2 1 "MS Gothic" 6.92px -6.2px 2 "Yu Gothic", 3 1 "MS Gothic" 1e-3px 0px"#)
            .unwrap()
            .expect("text");
        let shifts: Vec<_> = shifted.iter().flat_map(|entry| entry.faces.iter().map(|f| f.shift)).collect();
        assert_eq!(shifts, [(6.92, -6.2), (0.0, 0.0), (0.001, 0.0)]);
        for bad in [
            r#"2 1 "MS Gothic" 6.92px"#,
            r#"2 1 "MS Gothic" 6.92px leftpx"#,
            r#"5 1 "MS Gothic""#,
            r#"4 2 "MS Gothic""#,
            r#"1 0 "MS Gothic""#,
            r#"1 1 MS Gothic"#,
            r#"1 1 "MS Gothic","#,
        ] {
            assert!(faces(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn gives_each_line_start_face_its_extent_and_rejects_a_count_off_the_faces() {
        let faces = |extents: &str| {
            let html = format!(
                r#"<div class="text-paragraph" data-line-baseline="16" data-line-start-faces='0 1 "MS Gothic" 1 "Yu Gothic", 2 1 "MS Gothic"' data-line-start-extents="{extents}" style="{PARAGRAPH_STYLE}"><span class="text-run" style="{RUN_STYLE}">这是</span><span class="text-run" style="{RUN_STYLE}">是这</span></div>"#
            );
            text_object(&html).map(|o| o.text.map(|mut t| std::mem::take(&mut t.paragraphs[0].line_start_faces)))
        };
        let read = faces("19.25 3.15, 18 4, 19.25 3.15").unwrap().expect("text");
        let extents: Vec<_> = read.iter().flat_map(|entry| entry.faces.iter().map(|f| f.extent)).collect();
        assert_eq!(extents, [Some((19.25, 3.15)), Some((18.0, 4.0)), Some((19.25, 3.15))]);
        for bad in [
            "19.25 3.15, 18 4",
            "19.25 3.15, 18 4, 19.25 3.15, 1 1",
            "19.25, 18 4, 19.25 3.15",
            "-1 3, 18 4, 19.25 3.15",
        ] {
            assert!(faces(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn reads_the_line_extents_as_bytes_of_each_run_and_rejects_entries_past_the_text() {
        let extents = |attrs: &str| {
            let html = format!(
                r#"<div class="text-paragraph" data-line-baseline="16"{attrs} style="{PARAGRAPH_STYLE}"><span class="text-run" style="{RUN_STYLE}">ab是</span><span class="text-run" style="{RUN_STYLE}">是c</span></div>"#
            );
            text_object(&html).map(|o| o.text.map(|mut t| t.paragraphs[0].line_extents.take()))
        };
        // The second stretch runs into the next run: one stretch per run.
        let read = extents(r#" data-line-extents="2 18 4, 2 19 3, 1 18 4" data-mark-extent="17 5" data-line-baselines="18 4 18, 19 4 19, 19 5 18.5""#)
            .unwrap()
            .flatten()
            .expect("extents");
        assert_eq!(
            read.stretches,
            [(0, 0..2, (18.0, 4.0)), (0, 2..5, (19.0, 3.0)), (1, 0..3, (19.0, 3.0)), (1, 3..4, (18.0, 4.0))]
        );
        assert_eq!((read.mark, read.soft_break), (Some((17.0, 5.0)), None));
        assert_eq!(read.baselines, [((18.0, 4.0), 18.0), ((19.0, 4.0), 19.0), ((19.0, 5.0), 18.5)]);
        assert!(extents("").unwrap().flatten().is_none());
        for bad in [
            r#" data-line-extents="6 18 4" data-line-baselines="18 4 18""#,
            r#" data-line-extents="0 18 4" data-line-baselines="18 4 18""#,
            r#" data-line-extents="2 18" data-line-baselines="18 4 18""#,
            r#" data-line-extents="2 18 -4" data-line-baselines="18 4 18""#,
            r#" data-line-extents="2 18 4""#,
            r#" data-line-extents="2 18 4" data-line-baselines="18 4""#,
            r#" data-line-extents="2 18 4" data-line-baselines="18 4 18" data-mark-extent="17""#,
        ] {
            assert!(extents(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn reads_decoration_pieces_and_defaults_to_one_line_around_the_face_band() {
        let decoration = |attrs: &str, css: &str| {
            let html = format!(
                r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run"{attrs} style="{RUN_STYLE}{css}">x</span></div>"#
            );
            let text = text_object(&html).unwrap().text.expect("text");
            text.paragraphs
                .into_iter()
                .next()
                .and_then(|p| p.runs.into_iter().next())
                .expect("run")
                .decoration
        };
        let underline = decoration(
            r#" data-underline="line(0 1 4 2 1 2) wave(0.5 2 4 0.037795px) zigzag(-0.5 2 0.16px) zigzag(0 1 0.5)""#,
            " text-decoration-line: underline;",
        );
        assert_eq!(
            underline.underline.map(|u| u.pieces),
            Some(vec![
                DecorationPiece::Line {
                    top: 0.0,
                    height: 1.0,
                    dashes: vec![4.0, 2.0, 1.0, 2.0]
                },
                DecorationPiece::Wave {
                    centre: 0.5,
                    amplitude: 2.0,
                    half: 4.0,
                    stroke: 0.037795
                },
                DecorationPiece::Zigzag {
                    top: -0.5,
                    height: 2.0,
                    line: ZigzagLine::Px(0.16)
                },
                DecorationPiece::Zigzag {
                    top: 0.0,
                    height: 1.0,
                    line: ZigzagLine::Thicknesses(0.5)
                },
            ])
        );
        assert!(underline.strike.is_none());
        // Omitted, each decoration is one line filling the face's band.
        let plain = decoration("", " text-decoration-line: underline line-through;");
        assert_eq!(
            (plain.underline, plain.strike),
            (Some(DecorationShape::solid()), Some(DecorationShape::solid()))
        );
        // A double strike alone strikes the run.
        assert_eq!(decoration(r#" data-double-strike="""#, "").strike, Some(DecorationShape::solid()));
    }

    #[test]
    fn reads_the_fallback_faces_and_draws_u2011_as_hyphen_minus() {
        let style = RUN_STYLE.replace("&quot;Calibri&quot;", "&quot;Calibri&quot;, &quot;Arial&quot;, &quot;Cambria Math&quot;");
        let html = format!(
            r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run" data-non-breaking-hyphen="hyphen-minus" style="{style}">a&#8209;b <span style="letter-spacing: 1px;">c‑d</span></span><span class="text-run" style="{RUN_STYLE}">e‑f</span></div>"#
        );
        let text = text_object(&html).unwrap().text.expect("text");
        let [a, b] = &text.paragraphs[0].runs[..] else { panic!("two runs") };
        assert_eq!(
            (a.font_face.as_str(), &a.fallback_faces[..]),
            ("Calibri", &["Arial".to_string(), "Cambria Math".to_string()][..])
        );
        // The word span's range covers its text as drawn.
        assert_eq!(a.text, "a-\u{2060}b c-\u{2060}d");
        assert_eq!(a.word_spacing, [(7..13, 1.0)]);
        assert_eq!((b.text.as_str(), b.fallback_faces.is_empty()), ("e\u{2011}f", true));
    }

    #[test]
    fn draws_u2011_as_u2010_under_hyphen() {
        let html = format!(
            r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run" data-non-breaking-hyphen="hyphen" style="{RUN_STYLE}">a&#8209;b <span style="letter-spacing: 1px;">c‑d</span></span></div>"#
        );
        let text = text_object(&html).unwrap().text.expect("text");
        let [a] = &text.paragraphs[0].runs[..] else { panic!("one run") };
        assert_eq!(a.text, "a\u{2010}\u{2060}b c\u{2010}\u{2060}d");
        // U+2010 is three bytes in UTF-8, as U+2011 is: the word span keeps its range.
        assert_eq!(a.word_spacing, [(9..17, 1.0)]);
    }

    #[test]
    fn reads_the_synthetic_styles_and_falls_back_to_the_browsers() {
        let html = format!(
            r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run" data-synthetic-bold="0.03333333333333333" data-synthetic-italic="0.3462535606" style="{RUN_STYLE}">a</span><span class="text-run" style="{RUN_STYLE}">b</span></div>"#
        );
        let text = text_object(&html).unwrap().text.expect("text");
        let synthesis: Vec<Synthesis> = text.paragraphs.iter().flat_map(|p| &p.runs).map(|r| r.synthesis).collect();
        let libreoffice = Synthesis {
            bold_stroke_em: 1.0 / 30.0,
            italic_shear: 0.346_253_56,
        };
        // Omitted, the run takes Chromium's: a 1/32 em stroke and a 0.25 shear.
        let chromium = Synthesis {
            bold_stroke_em: 1.0 / 32.0,
            italic_shear: 0.25,
        };
        assert_eq!(synthesis, [libreoffice, chromium]);
        assert_eq!(Synthesis::default(), chromium);
    }

    #[test]
    fn reads_each_word_span_as_a_byte_range_of_the_run_with_its_letter_spacing() {
        let html = format!(
            r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run" style="{RUN_STYLE} letter-spacing: 0.5px;"> <span style="letter-spacing: 1.25px;">a&amp;b</span>	 <span style="letter-spacing: -0.75px;">çd</span></span></div>"#
        );
        let text = text_object(&html).unwrap().text.expect("text");
        let run = text.paragraphs.first().and_then(|p| p.runs.first()).expect("run");
        assert_eq!((run.text.as_str(), run.character_spacing), (" a&b\t çd", 0.5));
        assert_eq!(run.word_spacing, [(1..4, 1.25), (6..9, -0.75)]);
    }

    #[test]
    fn reads_a_word_span_with_data_pieces_as_a_byte_range_per_piece() {
        let run = |pieces: &str| {
            let html = format!(
                r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run" style="{RUN_STYLE}"><span style="letter-spacing: 0.1px;" data-pieces="{pieces}">a&amp;çde</span> f</span></div>"#
            );
            text_object(&html).map(|object| object.text.expect("text").paragraphs.remove(0).runs.remove(0))
        };
        // Code points, a character reference as the one it stands for: "a&" then "çd" (three bytes) then "e".
        let read = run("2:0.25 2:-0.5 1:0").unwrap();
        assert_eq!(read.text, "a&çde f");
        assert_eq!(read.word_spacing, [(0..2, 0.25), (2..5, -0.5), (5..6, 0.0)]);
        // The same as a word span per piece.
        let html = format!(
            r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run" style="{RUN_STYLE}"><span style="letter-spacing: 0.25px;">a&amp;</span><span style="letter-spacing: -0.5px;">çd</span><span style="letter-spacing: 0px;">e</span> f</span></div>"#
        );
        let spans = text_object(&html).unwrap().text.expect("text").paragraphs.remove(0).runs.remove(0);
        assert_eq!((spans.text, spans.word_spacing), (read.text, read.word_spacing));
        for (pieces, error) in [
            ("2:0.25 2:-0.5", "covers less than its text"),
            ("2:0.25 4:-0.5", "counts more code points"),
            ("0:1 5:0", "a piece of no code points"),
            ("2:x 3:0", "'x' is not a number"),
            ("5", "is not <code points>:<letter-spacing>"),
        ] {
            let message = run(pieces).err().unwrap_or_default();
            assert!(message.contains(error), "{pieces}: {message}");
        }
    }

    #[test]
    fn reads_an_underline_band_in_em_in_place_of_the_post_band() {
        let html = format!(
            r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run" style="{RUN_STYLE} text-decoration-line: underline; text-decoration-thickness: 0.072em; text-underline-offset: 0.045em; text-decoration-skip-ink: none;">x</span></div>"#
        );
        let text = text_object(&html).unwrap().text.expect("text");
        let decoration = &text.paragraphs[0].runs[0].decoration;
        assert_eq!(decoration.underline.as_ref().and_then(|u| u.band), Some(EmBand { offset: -0.045, size: 0.072 }));
    }

    #[test]
    fn reads_inter_word_justification() {
        let style = PARAGRAPH_STYLE.replace("text-align: left;", "text-align: justify; text-justify: inter-word;");
        let html = format!(r#"<div class="text-paragraph" data-line-baseline="16" style="{style}"><span class="text-run" style="{RUN_STYLE}">x</span></div>"#);
        let text = text_object(&html).unwrap().text.expect("text");
        assert!(matches!(text.paragraphs[..], [ref p] if p.align == ParagraphAlign::Justify && !p.justify_last));
    }

    #[test]
    fn reads_a_justified_last_line() {
        let html = |last: &str| {
            let style = PARAGRAPH_STYLE.replace("text-align: left;", &format!("text-align: justify; text-align-last: {last};"));
            text_object(&format!(
                r#"<div class="text-paragraph" data-line-baseline="16" style="{style}"><span class="text-run" style="{RUN_STYLE}">x</span></div>"#
            ))
        };
        let text = html("justify").unwrap().text.expect("text");
        assert!(matches!(text.paragraphs[..], [ref p] if p.justify_last));
        assert!(html("left").err().is_some_and(|e| e.contains("CSS property 'text-align-last': 'left'")));
        let left = PARAGRAPH_STYLE.replace("text-align: left;", "text-align: left; text-align-last: justify;");
        let error = text_object(&format!(
            r#"<div class="text-paragraph" data-line-baseline="16" style="{left}"><span class="text-run" style="{RUN_STYLE}">x</span></div>"#
        ))
        .err();
        assert!(error.is_some_and(|e| e.contains("'text-align-last': 'justify' needs 'text-align: justify'")));
    }

    #[test]
    fn reads_padding_left_as_the_margin_of_a_paragraph_without_a_bullet() {
        let margin = |style: &str| {
            let html = format!(r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}{style}"></div>"#);
            text_object(&html).map(|o| o.text.and_then(|t| t.paragraphs.first().map(|p| p.margin_left)))
        };
        assert_eq!(margin(" padding-left: 48px;"), Ok(Some(48.0)));
        assert_eq!(margin(""), Ok(Some(0.0)));
    }

    #[test]
    fn rejects_out_of_profile_text() {
        let run = |attrs: &str, style: &str, text: &str| {
            format!(
                r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run"{attrs} style="{RUN_STYLE}{style}">{text}</span></div>"#
            )
        };
        for (html, wants) in [
            (run("", " font-variant: small-caps;", "x"), "CSS property 'font-variant'"),
            // The line-box strut is the stylesheet's, not the profile's.
            (run("", " line-height: 0;", "x"), "CSS property 'line-height'"),
            (run(" data-empty=\"\"", "", "x"), "U+200B"),
            (run(" data-text-shadow=\"glow\"", "", "x"), "data-text-shadow"),
            (run("", " text-shadow: 1px 1px 1px red;", "x"), "data-text-shadow"),
            (run("", " text-decoration-line: overline;", "x"), "overline"),
            (run("", " font-kerning: off;", "x"), "font-kerning"),
            (
                run("", " text-decoration-thickness: 2px;", "x"),
                "CSS property 'text-decoration-thickness': '2px'",
            ),
            (
                run("", " text-underline-position: under;", "x"),
                "CSS property 'text-underline-position': 'under'",
            ),
            (
                run("", " text-decoration-thickness: 0.07em; text-underline-offset: 2px;", "x"),
                "CSS property 'text-underline-offset': '2px' must be '<n>em'",
            ),
            (run("", " text-underline-offset: 0.1em;", "x"), "'text-decoration-thickness' a positive '<n>em'"),
            (
                run("", " text-decoration-thickness: 0em; text-underline-offset: 0.1em;", "x"),
                "'text-decoration-thickness' a positive '<n>em'",
            ),
            (
                run(
                    "",
                    " text-decoration-thickness: 0.07em; text-underline-offset: 0.1em; text-underline-position: from-font;",
                    "x",
                ),
                "and no 'text-underline-position'",
            ),
            (
                run("", " text-decoration-thickness: 0.07em;", "x"),
                "CSS property 'text-decoration-thickness': '0.07em'",
            ),
            (
                run("", " text-decoration-skip-ink: auto;", "x"),
                "CSS property 'text-decoration-skip-ink': 'auto'",
            ),
            (
                run("", "", "x").replace("text-align: left;", "text-align: justify; text-justify: auto;"),
                "CSS property 'text-justify': 'auto'",
            ),
            (
                run(" data-synthetic-bold=\"-0.1\"", "", "x"),
                "attribute 'data-synthetic-bold': -0.1 is negative",
            ),
            (run(" data-synthetic-italic=\"slanted\"", "", "x"), "attribute 'data-synthetic-italic'"),
            (run(" data-underline-heavy=\"\"", "", "x"), "attribute 'data-underline-heavy'"),
            (run(" data-underline=\"line(0 1)\"", "", "x"), "attribute 'data-underline' decorates nothing"),
            (
                run(" data-strike-band=\"0em 0.1em\"", "", "x"),
                "attribute 'data-strike-band' decorates nothing",
            ),
            (run(" data-strike-trim=\"\"", "", "x"), "attribute 'data-strike-trim' decorates nothing"),
            (run(" data-strike-grid=\"0.16px\"", "", "x"), "attribute 'data-strike-grid' decorates nothing"),
            (
                run(" data-underline=\"line(0 1 4)\"", " text-decoration-line: underline;", "x"),
                "attribute 'data-underline': 'line(0 1 4)' is not pieces",
            ),
            (
                run(" data-underline=\"line(0 1)wave(0 1 1 1px)\"", " text-decoration-line: underline;", "x"),
                "is not pieces",
            ),
            (
                run(" data-underline=\"wave(0 1 1 1)\"", " text-decoration-line: underline;", "x"),
                "is not pieces",
            ),
            (
                run(" data-underline=\"line(0 1 0 1)\"", " text-decoration-line: underline;", "x"),
                "has a dash 0, below 0.01",
            ),
            (
                run(" data-underline=\"zigzag(0 2 0px)\"", " text-decoration-line: underline;", "x"),
                "has a line 0, below 0.01",
            ),
            (
                run(" data-underline=\"zigzag(0 2 0)\"", " text-decoration-line: underline;", "x"),
                "has a line 0, below 0.01",
            ),
            (
                run(" data-underline=\"zigzag(0 2 1 px)\"", " text-decoration-line: underline;", "x"),
                "'px' is not a number",
            ),
            (run(" data-underline=\" \"", " text-decoration-line: underline;", "x"), "names no piece"),
            (
                run(" data-strike-band=\"0.1em\"", " text-decoration-line: line-through;", "x"),
                "attribute 'data-strike-band': '0.1em' is not '<n>em <positive n>em'",
            ),
            (
                run(" data-strike-band=\"0.1em -0.05em\"", " text-decoration-line: line-through;", "x"),
                "attribute 'data-strike-band'",
            ),
            (
                run(" data-non-breaking-hyphen=\"en-dash\"", "", "x"),
                "attribute 'data-non-breaking-hyphen': 'en-dash' is not hyphen-minus or hyphen",
            ),
            (
                run("", "", "x").replace("text-decoration-style: solid", "text-decoration-style: groove"),
                "CSS property 'text-decoration-style': 'groove'",
            ),
            (run(" data-underline-style=\"thick\"", "", "x"), "attribute 'data-underline-style': 'thick'"),
            (run("", "", "<b>x</b>"), "unexpected <b>"),
            (run("", "", "<span>x</span>"), "word span: CSS property 'letter-spacing' is missing"),
            (run("", "", r#"<span style="letter-spacing: 1px; color: red;">x</span>"#), "word span: "),
            (
                run("", "", r#"<span class="w" style="letter-spacing: 1px;">x</span>"#),
                "word span: attribute 'class'",
            ),
            (run("", "", r#"<span style="letter-spacing: 1px;"><b>x</b></span>"#), "word span: "),
            (run(" data-empty=\"\"", "", r#"<span style="letter-spacing: 1px;">&#8203;</span>"#), "U+200B"),
            (run("", "", "a &copy; b"), "character reference"),
            (run(" onclick=\"x\"", "", "x"), "attribute 'onclick'"),
            (run("", " font-size: NaNpx;", "x").replace("font-size: 16px; ", ""), "font-size"),
            (run("", "", "x").replace("data-line-baseline=\"16\"", ""), "data-line-baseline"),
            (
                run("", "", "x").replace("data-line-baseline=\"16\"", "data-tab-stops=\"9:middle\" data-line-baseline=\"16\""),
                "data-tab-stops",
            ),
            (
                run("", "", "x").replace("data-line-baseline=\"16\"", "data-bullet-type=\"bullet\" data-line-baseline=\"16\""),
                "text-bullet",
            ),
            (run("", "", "x").replace("&quot;Calibri&quot;", "Calibri"), "font-family"),
            (
                run("", "", "x").replace("&quot;Calibri&quot;", "&quot;Calibri&quot;, Arial"),
                "not a list of quoted families",
            ),
            ("<div class=\"text-paragraph\">text</div>".into(), "unexpected text"),
        ] {
            let error = text_object(&html).err().unwrap_or_default();
            assert!(error.starts_with("slide 1: object 'T': ") && error.contains(wants), "{wants}: {error}");
        }
    }

    /// The keycap `toHtml()` writes for `1️⃣` on the PowerPoint target at 24pt Arial.
    const KEYCAP: &str = r#"<svg class="keycap" viewBox="0 -0.91259765625 1.375 1.123046875" style="width: 1.375em; height: 1.123046875em; margin: -0.91259765625em 0 -0.21044921875em;"><rect x="0.16015625" y="-0.87744140625" width="1.052734375" height="1.052734375" fill="none" stroke="currentColor" stroke-width="0.0703125"></rect><text x="0.6865234375" y="-0.1123046875" font-family="&quot;Segoe UI&quot;" font-weight="600" font-size="0.702" text-anchor="middle" fill="currentColor">1</text></svg>"#;

    fn keycap_run(svg: &str) -> Result<crate::model::Run, String> {
        let html = format!(
            r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run" style="{RUN_STYLE}">{svg}</span></div>"#
        );
        let mut text = text_object(&html)?.text.ok_or("no text")?;
        text.paragraphs.pop().and_then(|mut p| p.runs.pop()).ok_or_else(|| "no run".into())
    }

    #[test]
    fn reads_a_keycap_and_rejects_one_whose_lengths_disagree() {
        let run = keycap_run(KEYCAP).unwrap();
        assert_eq!(run.text, "1\u{FE0F}\u{20E3}");
        assert_eq!(
            run.keycap,
            Some(crate::model::Keycap {
                advance: 1.375,
                left: 256.0 / 2048.0,
                descent: 431.0 / 2048.0,
                size: 2300.0 / 2048.0,
                stroke: 144.0 / 2048.0,
                base: Some(crate::model::KeycapBase {
                    character: '1',
                    face: "Segoe UI".into(),
                    weight: 600.0,
                    size: 0.702,
                    rise: 230.0 / 2048.0,
                }),
            })
        );
        for (svg, wants) in [
            (KEYCAP.replace(r#"class="keycap""#, r#"class="ring""#), "expected <svg class=\"keycap\">"),
            (KEYCAP.replace("width: 1.375em", "width: 1.5em"), "CSS property 'width' is 1.5"),
            (KEYCAP.replace("margin: -0.91259765625em 0", "margin: -0.9em 0"), "the top margin"),
            (KEYCAP.replace(r#"y="-0.87744140625""#, r#"y="-0.8""#), "<rect> attribute 'y'"),
            (KEYCAP.replace(r#"x="0.6865234375""#, r#"x="0.7""#), "<text> attribute 'x'"),
            (KEYCAP.replace(r#"fill="none""#, r#"fill="red""#), "attribute 'fill' must be 'none'"),
            (KEYCAP.replace(r#"font-weight="600""#, r#"font-weight="bold""#), "font-weight"),
            (KEYCAP.replace(">1</text>", ">12</text>"), "one of 0-9, # or *"),
            (KEYCAP.replace(">1</text>", ">a</text>"), "one of 0-9, # or *"),
            (KEYCAP.replace("<rect ", r#"<rect onclick="x" "#), "attribute 'onclick'"),
            (
                KEYCAP.replace(r#"viewBox="0 -0.91259765625 1.375 1.123046875""#, r#"viewBox="0 -1 1.375""#),
                "attribute 'viewBox'",
            ),
            (format!("x{KEYCAP}"), "unexpected <svg>"),
        ] {
            let error = keycap_run(&svg).err().unwrap_or_default();
            assert!(error.contains(wants), "{wants}: {error}");
        }
    }

    #[test]
    fn reads_a_turned_or_stacked_keycap_and_rejects_margins_of_another_form() {
        const HORIZONTAL: &str = "margin: -0.91259765625em 0 -0.21044921875em;";
        let turned = |margin: &str, turn: &str| {
            KEYCAP.replace(
                HORIZONTAL,
                &format!("margin: {margin}; writing-mode: horizontal-tb; transform: rotate({turn});"),
            )
        };
        // `vertical` and `vertical270` (on the baseline), and `eastAsianVertical` with East Asian text (centred).
        let clockwise = turned("0.1259765625em -1.03857421875em 0.1259765625em -0.33642578125em", "90deg");
        let counter = turned("0.1259765625em -0.33642578125em 0.1259765625em -1.03857421875em", "-90deg");
        let centred = turned("0.1259765625em -0.6875em 0.1259765625em -0.6875em", "90deg");
        let stacked = KEYCAP.replace(
            HORIZONTAL,
            "margin: 0 -0.6875em 4.45px -0.6875em; writing-mode: horizontal-tb; letter-spacing: 0;",
        );
        let stacked_run = |svg: &str, spacing: &str| {
            let html = format!(
                r#"<div class="text-paragraph" data-line-baseline="16" style="{PARAGRAPH_STYLE}"><span class="text-run" style="{RUN_STYLE} letter-spacing: {spacing};">{svg}</span></div>"#
            );
            text_object(&html).map(|object| object.text.and_then(|mut text| text.paragraphs.pop()?.runs.pop()))
        };
        let horizontal = keycap_run(KEYCAP).unwrap().keycap;
        for svg in [&clockwise, &counter, &centred] {
            assert_eq!(keycap_run(svg).unwrap().keycap, horizontal);
        }
        assert_eq!(stacked_run(&stacked, "4.45px").unwrap().and_then(|run| run.keycap), horizontal);
        for (svg, wants) in [
            (
                turned("0.1259765625em -1.03857421875em 0.1259765625em -0.33642578125em", "45deg"),
                "rotate(90deg) or rotate(-90deg)",
            ),
            (turned("0em -1.03857421875em 0.1259765625em -0.33642578125em", "90deg"), "the top margin"),
            (
                turned("0.1259765625em -1em 0.1259765625em -0.375em", "90deg"),
                "the margin under the turned keycap",
            ),
            (
                turned("0.1259765625em -1em 0.1259765625em -0.33642578125em", "90deg"),
                "the margin over the turned keycap",
            ),
            (
                clockwise.replace("writing-mode: horizontal-tb; ", ""),
                "is not a horizontal, turned or stacked keycap's",
            ),
            (
                KEYCAP.replace(HORIZONTAL, "margin: 0 -0.6875em 4.45px -0.6875em;"),
                "is not a horizontal, turned or stacked keycap's",
            ),
            (stacked.replace("4.45px -0.6875em;", "4.45px -0.5em;"), "the left margin"),
        ] {
            let error = keycap_run(&svg).err().unwrap_or_default();
            assert!(error.contains(wants), "{wants}: {error}");
        }
        // The stacked keycap's bottom margin is its run's letter-spacing.
        let error = stacked_run(&stacked, "2px").err().unwrap_or_default();
        assert!(error.contains("the bottom margin is 4.45, the other lengths make it 2"), "{error}");

        // Stacked by ink (`toHtml()` for `1️⃣` at 24pt Arial): its U+20E3 a keycap of its own, a square without a base.
        const MARK: &str = r#"<svg class="keycap" viewBox="0 -0.7001953125 1.375 0.7001953125" style="width: 1.375em; height: 0.7001953125em; margin: 0 -0.6875em 4.45px -0.6875em; writing-mode: horizontal-tb; letter-spacing: 0;"><rect x="0.36767578125" y="-0.669921875" width="0.6396484375" height="0.6396484375" fill="none" stroke="currentColor" stroke-width="0.060546875"></rect></svg>"#;
        let mark = stacked_run(MARK, "4.45px").unwrap().expect("a run");
        assert_eq!(mark.text, "\u{20E3}");
        assert_eq!(
            mark.keycap,
            Some(crate::model::Keycap {
                advance: 1.375,
                left: (1.375 - 1434.0 / 2048.0) / 2.0,
                descent: 0.0,
                size: 1434.0 / 2048.0,
                stroke: 124.0 / 2048.0,
                base: None,
            })
        );
        for (svg, wants) in [
            (MARK.replace(r#"y="-0.669921875""#, r#"y="-0.6""#), "<rect> attribute 'y'"),
            (MARK.replace("</rect>", "</rect><rect></rect>"), "found <rect> and <rect>"),
        ] {
            let error = stacked_run(&svg, "4.45px").err().unwrap_or_default();
            assert!(error.contains(wants), "{wants}: {error}");
        }
        // A keycap without a base lies only in a stacked column.
        let error = keycap_run(&MARK.replace(
            "margin: 0 -0.6875em 4.45px -0.6875em; writing-mode: horizontal-tb; letter-spacing: 0;",
            "margin: -0.7001953125em 0 0em;",
        ))
        .err()
        .unwrap_or_default();
        assert!(error.contains("one without a base is stacked"), "{error}");
    }

    #[test]
    fn reads_the_shrink_rule_and_rejects_a_missing_or_invalid_one() {
        let shrink = |attrs: &str| fitted_object(&format!(r#"data-text-fit="shrink"{attrs}"#), "");
        let text = shrink(r#" data-text-fit-scales="1 0.9, 0.85  0.8" data-text-fit-tolerance="0.25""#)
            .unwrap()
            .text
            .expect("text");
        assert_eq!(
            text.fit,
            TextFit::Shrink(Shrink {
                levels: vec![ShrinkLevel { font: 1.0, spacing: 0.9 }, ShrinkLevel { font: 0.85, spacing: 0.8 }],
                tolerance: 0.25
            })
        );
        let many = vec!["0.9 0.9"; 21].join(", ");
        for (attrs, wants) in [
            (r#" data-text-fit-tolerance="0.25""#.to_owned(), r#"got "" and 0.25"#),
            (
                r#" data-text-fit-scales="1.1 0.9" data-text-fit-tolerance="0.25""#.to_owned(),
                r#"a shrink box needs data-text-fit-scales, 1 to 20 comma-separated pairs of a font and a spacing scale above 0 and at most 1, and data-text-fit-tolerance not negative, got "1.1 0.9" and 0.25; toHtml() writes LibreOffice's 12 levels and 0.5"#,
            ),
            (format!(r#" data-text-fit-scales="{many}" data-text-fit-tolerance="0.25""#), "got \"0.9 0.9, "),
            (
                r#" data-text-fit-scales="1 0.9 0.8" data-text-fit-tolerance="0.25""#.to_owned(),
                r#"got "1 0.9 0.8""#,
            ),
            (
                r#" data-text-fit-scales="1, 0.9 0.8" data-text-fit-tolerance="0.25""#.to_owned(),
                r#"got "1, 0.9 0.8""#,
            ),
            (r#" data-text-fit-scales="1 0" data-text-fit-tolerance="0.25""#.to_owned(), r#"got "1 0""#),
            (r#" data-text-fit-scales="1 0.9""#.to_owned(), "attribute 'data-text-fit-tolerance' is missing"),
            (
                r#" data-text-fit-scales="1 0.9" data-text-fit-tolerance="-1""#.to_owned(),
                r#"got "1 0.9" and -1"#,
            ),
        ] {
            let error = shrink(&attrs).err().unwrap_or_default();
            assert!(error.starts_with("slide 1: object 'T': ") && error.contains(wants), "{wants}: {error}");
        }
    }
}
