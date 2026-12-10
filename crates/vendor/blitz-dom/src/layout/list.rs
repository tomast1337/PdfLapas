use blitz_traits::node_id::NodeId;
use markup5ever::local_name;
use style::computed_values::list_style_type::T as ListStyleType;
use style::{
    computed_values::list_style_position::T as ListStylePosition, counter_style::CounterStyle,
};
use stylo_taffy::CopyStyleGetters;

use crate::{
    BaseDocument,
    node::{ListItemLayout, ListItemLayoutPosition, Marker},
    stylo_to_parley,
};

/// Numbers the list items among the children of `node_id` (and their list-item descendants): `ordinal` is the next
/// item's number, `step` 1 or -1 (a reversed list). An item's `value` attribute sets its own number, and the next
/// items count on from it (HTML's "li" element).
pub(super) fn collect_list_item_children(
    doc: &mut BaseDocument,
    ordinal: &mut i64,
    step: i64,
    node_id: NodeId,
) {
    let children = doc.nodes[node_id].children.clone();
    for child in children.into_iter() {
        if let Some(layout) = node_list_item_child(doc, child, ordinal) {
            let node = &mut doc.nodes[child];
            node.element_data_mut().unwrap().list_item_data = Some(Box::new(layout));
            *ordinal = ordinal.saturating_add(step);
            collect_list_item_children(doc, ordinal, step, child);
        } else {
            // Unset marker in case it was previously set
            let node = &mut doc.nodes[child];
            if let Some(element_data) = node.element_data_mut() {
                element_data.list_item_data = None;
            }
        }
    }
}

// Return a child node which is of display: list-item
/// Device px per CSS px in Puppeteer's print (pdflapas' `PRINT_ZOOM`): Chromium rounds marker geometry to whole
/// device px, so 1/8 CSS px.
pub(crate) const PRINT_ZOOM: f32 = 8.0;

fn node_list_item_child(
    doc: &mut BaseDocument,
    child_id: NodeId,
    ordinal: &mut i64,
) -> Option<ListItemLayout> {
    let node = &doc.nodes[child_id];

    // We only care about elements with display: list-item (li's have this automatically)
    if !node
        .primary_styles()
        .is_some_and(|style| style.get_box().display.is_list_item())
    {
        return None;
    }

    //Break on container elements when already in a list
    if node
        .element_data()
        .map(|element_data| {
            matches!(
                element_data.name.local,
                local_name!("ol") | local_name!("ul"),
            )
        })
        .unwrap_or(false)
    {
        return None;
    };

    if let Some(value) = node
        .element_data()
        .filter(|element_data| element_data.name.local == local_name!("li"))
        .and_then(|element_data| element_data.attr_parsed::<i64>(local_name!("value")))
    {
        *ordinal = value;
    }

    let styles = node.primary_styles().unwrap();
    let list_style_type = styles.get_list_style_type();
    let list_style_position = styles.clone_list_style_position();
    let marker = marker_for_style(list_style_type, *ordinal)?;

    let mut parley_style = stylo_to_parley::style(child_id, &styles);
    // The UA stylesheet gives `::marker` `white-space: pre` (CSS Lists 3
    // §3.1). Without it the tree builder collapses the trailing space of
    // "1. " away and an outside marker ends flush against the item text.
    parley_style.white_space_collapse = parley::WhiteSpaceCollapse::Preserve;
    // It also gives it `font-variant-numeric: tabular-nums`, with which Chromium sets the digits of "11. " unkerned
    // (measured: Liberation Sans kerns the ones of the item's own "11", and Chromium still kerns "IV."); HarfBuzz keeps
    // kerning digits with `tnum`, so `kern` goes off for a number.
    let mut features = match &parley_style.font_features {
        parley::FontFeatures::List(list) => list.to_vec(),
        _ => Vec::new(),
    };
    features.push(parley::FontFeature { tag: parley::setting::Tag::from_bytes(*b"tnum"), value: 1 });
    if let Marker::String(text) = &marker
        && text.chars().all(|c| c.is_ascii_digit() || matches!(c, '.' | ' ' | '-'))
    {
        features.push(parley::FontFeature { tag: parley::setting::Tag::from_bytes(*b"kern"), value: 0 });
    }
    parley_style.font_features = parley::FontFeatures::List(std::borrow::Cow::Owned(features));
    let inside = list_style_position == ListStylePosition::Inside;
    // A bullet is drawn as a shape (disc, circle, square) in the item's own font metrics, as Chromium paints it: an
    // outside marker's layout gives the caller that font's ascent and the first line's baseline; an inside one
    // reserves its width in the item's first line (`inside_marker_spacing`) with a no-break space.
    let text = match (&marker, inside) {
        (Marker::String(_), true) => return Some(ListItemLayout {
            marker,
            position: ListItemLayoutPosition::Inside,
            inside_marker_spacing: 0.0,
            content_box_subpixel_offset: taffy::Point::ZERO,
        }),
        (Marker::Char(_), true) => "\u{a0}".to_owned(),
        (Marker::Char(char), false) => char.to_string(),
        (Marker::String(str), false) => str.clone(),
    };

    // Create a parley tree builder
    let mut font_ctx = doc.font_ctx.lock().unwrap();
    let mut builder =
        doc.layout_ctx
            .tree_builder(&mut font_ctx, doc.viewport.scale(), true, &parley_style);
    builder.push_text(&text);
    let mut layout = builder.build().0;
    let width = layout.calculate_content_widths().max;
    layout.break_all_lines(Some(width));

    if inside {
        // Chromium starts an inside bullet's item text the bullet's width (half of two thirds of the font's ascent,
        // in whole device px, as blink's ListMarker sizes it) plus the font size plus 1 device px after the line
        // start, at the print zoom Puppeteer prints with (`PRINT_ZOOM` device px a CSS px): the no-break space
        // takes its own advance plus this letter spacing.
        let scale = doc.viewport.scale();
        let ascent = layout
            .lines()
            .next()
            .and_then(|line| line.runs().next())
            .map_or(0.0_f32, |run| run.font_metrics().ascent / scale);
        let ascent = (ascent * PRINT_ZOOM).round() as i64;
        let bullet = (ascent * 2 / 3 + 1) / 2;
        let spacing = (bullet + 1) as f32 / PRINT_ZOOM + parley_style.font_size - width / scale;
        return Some(ListItemLayout {
            marker,
            position: ListItemLayoutPosition::Inside,
            inside_marker_spacing: spacing,
            content_box_subpixel_offset: taffy::Point::ZERO,
        });
    }

    Some(ListItemLayout {
        marker,
        position: ListItemLayoutPosition::Outside(Box::new(layout)),
        inside_marker_spacing: 0.0,
        content_box_subpixel_offset: taffy::Point::ZERO,
    })
}

/// The marker of the list item numbered `ordinal` for a list style type. A number an alphabetic or roman style
/// cannot write (below 1, or past 3999 in roman) falls back to decimal, as CSS Counter Styles 3 says.
fn marker_for_style(list_style_type: &ListStyleType, ordinal: i64) -> Option<Marker> {
    Some(match &list_style_type.0 {
        CounterStyle::None => return None,
        CounterStyle::Name(name) => match &*name.0 {
            "lower-alpha" | "lower-latin" if ordinal >= 1 => {
                let mut marker = String::new();
                build_alpha_marker((ordinal - 1) as usize, &mut marker);
                Marker::String(format!("{marker}. "))
            }
            "upper-alpha" | "upper-latin" if ordinal >= 1 => {
                let mut marker = String::new();
                build_alpha_marker((ordinal - 1) as usize, &mut marker);
                Marker::String(format!("{}. ", marker.to_ascii_uppercase()))
            }
            "lower-roman" if (1..=3999).contains(&ordinal) => {
                Marker::String(format!("{}. ", roman(ordinal)))
            }
            "upper-roman" if (1..=3999).contains(&ordinal) => {
                Marker::String(format!("{}. ", roman(ordinal).to_ascii_uppercase()))
            }
            "cjk-decimal" if ordinal >= 0 => Marker::String(cjk_decimal_marker(ordinal as usize)),
            "decimal" | "lower-alpha" | "lower-latin" | "upper-alpha" | "upper-latin"
            | "lower-roman" | "upper-roman" | "cjk-decimal" => {
                Marker::String(format!("{ordinal}. "))
            }
            "disc" => Marker::Char('•'),
            "circle" => Marker::Char('◦'),
            "square" => Marker::Char('▪'),
            "disclosure-open" => Marker::Char('▾'),
            "disclosure-closed" => Marker::Char('▸'),
            _ => Marker::Char('□'),
        },
        CounterStyle::String(atom_string) => Marker::String(atom_string.as_ref().to_string()),
        CounterStyle::Symbols { symbols, .. } => {
            // Use symbols from counter-style definition
            let syms = &symbols.0;
            let len = syms.len();
            if len == 0 {
                Marker::Char('•')
            } else {
                // Cycle through symbols based on the ordinal: 1st, 2nd, 1st, 2nd, etc.
                let idx = (ordinal - 1).rem_euclid(len as i64) as usize;
                // Symbol is String or Ident variant, extract the string value
                let sym = &syms[idx];
                let marker_str = match sym {
                    style::counter_style::Symbol::String(s) => s.to_string(),
                    style::counter_style::Symbol::Ident(id) => id.0.to_string(),
                };
                Marker::String(marker_str)
            }
        }
    })
}

/// `ordinal` (1 to 3999) in lower-case roman numerals.
fn roman(mut ordinal: i64) -> String {
    const DIGITS: [(i64, &str); 13] = [
        (1000, "m"),
        (900, "cm"),
        (500, "d"),
        (400, "cd"),
        (100, "c"),
        (90, "xc"),
        (50, "l"),
        (40, "xl"),
        (10, "x"),
        (9, "ix"),
        (5, "v"),
        (4, "iv"),
        (1, "i"),
    ];
    let mut out = String::new();
    for (value, digits) in DIGITS {
        while ordinal >= value {
            out.push_str(digits);
            ordinal -= value;
        }
    }
    out
}

fn cjk_decimal_marker(ordinal: usize) -> String {
    const DIGITS: [char; 10] = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

    let exponent = ordinal.checked_ilog10().unwrap_or(0);
    // The digits and suffix each occupy three UTF-8 bytes.
    let mut marker = String::with_capacity(3 * (exponent as usize + 2));
    let mut divisor = 10usize.pow(exponent);
    while divisor != 0 {
        marker.push(DIGITS[(ordinal / divisor) % 10]);
        divisor /= 10;
    }
    marker.push('、');
    marker
}

const ALPHABET: [char; 26] = [
    'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's',
    't', 'u', 'v', 'w', 'x', 'y', 'z',
];

// Construct alphanumeric marker from index, appending characters when index exceeds powers of 26
fn build_alpha_marker(index: usize, str: &mut String) {
    let rem = index % 26;
    let sym = ALPHABET[rem];
    str.insert(0, sym);
    let rest = (index - rem) as i64 / 26 - 1;
    if rest >= 0 {
        build_alpha_marker(rest as usize, str);
    }
}

#[cfg(test)]
mod tests {
    use crate::node::Marker;
    use style::{
        Atom,
        counter_style::CounterStyle,
        values::{CustomIdent, computed::ListStyleType},
    };

    use super::marker_for_style;

    fn list_style(s: &str) -> ListStyleType {
        ListStyleType(CounterStyle::Name(CustomIdent(Atom::from(s))))
    }

    #[test]
    fn test_marker_for_disc() {
        let result = marker_for_style(&ListStyleType::disc(), 1);
        assert_eq!(result, Some(Marker::Char('•')));
    }

    #[test]
    fn test_marker_for_decimal() {
        let result_1 = marker_for_style(&list_style("decimal"), 1);
        let result_2 = marker_for_style(&list_style("decimal"), 2);
        assert_eq!(result_1, Some(Marker::String("1. ".to_string())));
        assert_eq!(result_2, Some(Marker::String("2. ".to_string())));
    }

    #[test]
    fn test_marker_for_lower_alpha() {
        let result_1 = marker_for_style(&list_style("lower-alpha"), 1);
        let result_2 = marker_for_style(&list_style("lower-alpha"), 2);
        let result_extended_1 = marker_for_style(&list_style("lower-alpha"), 27);
        let result_extended_2 = marker_for_style(&list_style("lower-alpha"), 28);
        assert_eq!(result_1, Some(Marker::String("a. ".to_string())));
        assert_eq!(result_2, Some(Marker::String("b. ".to_string())));
        assert_eq!(result_extended_1, Some(Marker::String("aa. ".to_string())));
        assert_eq!(result_extended_2, Some(Marker::String("ab. ".to_string())));
    }

    #[test]
    fn test_marker_for_upper_alpha() {
        let result_1 = marker_for_style(&list_style("upper-alpha"), 1);
        let result_2 = marker_for_style(&list_style("upper-alpha"), 2);
        let result_extended_1 = marker_for_style(&list_style("upper-alpha"), 27);
        let result_extended_2 = marker_for_style(&list_style("upper-alpha"), 28);
        assert_eq!(result_1, Some(Marker::String("A. ".to_string())));
        assert_eq!(result_2, Some(Marker::String("B. ".to_string())));
        assert_eq!(result_extended_1, Some(Marker::String("AA. ".to_string())));
        assert_eq!(result_extended_2, Some(Marker::String("AB. ".to_string())));
    }

    #[test]
    fn test_marker_for_roman_and_fallbacks() {
        let lower = marker_for_style(&list_style("lower-roman"), 1994);
        let upper = marker_for_style(&list_style("upper-roman"), 4);
        let past = marker_for_style(&list_style("upper-roman"), 4000);
        let zero = marker_for_style(&list_style("lower-alpha"), 0);
        let negative = marker_for_style(&list_style("decimal"), -2);
        assert_eq!(lower, Some(Marker::String("mcmxciv. ".to_string())));
        assert_eq!(upper, Some(Marker::String("IV. ".to_string())));
        assert_eq!(past, Some(Marker::String("4000. ".to_string())));
        assert_eq!(zero, Some(Marker::String("0. ".to_string())));
        assert_eq!(negative, Some(Marker::String("-2. ".to_string())));
    }
}
