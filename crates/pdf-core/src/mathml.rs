//! MathML Core layout of each `<math>`, as Chromium lays it out with a font without an OpenType MATH table (its
//! fallback constants, third_party/blink/renderer/core/layout/mathml): its tokens are measured as Blitz sets them, the
//! formula laid out here, and every element then given an absolute box where Chromium puts it, so the walk draws it
//! as boxes and text. Fraction bars, radical overbars and the radical sign are extra `<span>`s.

use std::collections::{HashMap, HashSet};

use blitz_dom::{BaseDocument, LocalName, NodeData, NodeId, QualName, UserAgentStylesheet, local_name, ns};
use blitz_html::HtmlDocument;
use parley::PositionedLayoutItem;
use skrifa::{FontRef, MetadataProvider};
use style::values::computed::font::SingleFontFamily;

use crate::text::outline::{Ink, glyph_ink};

/// Chromium's MathML user agent rules (`mathml.css`) that matter before layout here; the rest is in `prepare`.
const USER_AGENT_CSS: &str = "math{direction:ltr;text-indent:0;letter-spacing:normal;line-height:normal;word-spacing:normal;font-family:math;font-size:inherit;font-style:normal;font-weight:normal}\
mi,mn,mo,mtext,ms,mspace{display:inline-block;white-space:nowrap}\
mi{text-transform:math-auto}\
semantics>:not(:first-child){display:none}\
mphantom{visibility:hidden}";
/// The font size scale of one script level (CSS Fonts 4 `font-size: math` without a MATH table).
const SCRIPT_SCALE: f32 = 0.71;
/// An operator's spacing unit, em.
const MATH_UNIT: f32 = 1.0 / 18.0;

/// What a MathML element lays out as.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Token,
    Space,
    Row,
    Semantics,
    Fraction,
    Radical { index: bool },
    Scripts { sub: bool, sup: bool },
    UnderOver { under: bool, over: bool },
    Table,
    TableRow,
    Cell,
}

/// A laid-out box: its width and its extent above and below its baseline, px.
#[derive(Clone, Copy, Default)]
struct Extent {
    width: f32,
    ascent: f32,
    descent: f32,
}

/// A measured token: its box's width, the ink above and below its baseline, and where that baseline is below its top.
#[derive(Clone, Copy)]
struct Token {
    extent: Extent,
    baseline: f32,
}

/// The font values layout reads from an element's first available font, px.
#[derive(Clone, Copy)]
struct Font {
    size: f32,
    x_height: f32,
    rule: f32,
}

impl Font {
    fn axis(&self) -> f32 {
        self.x_height / 2.0
    }
}

/// An operator's dictionary entry (MathML Core, operator dictionary categories): its spacing in math units and flags.
#[derive(Clone, Copy)]
struct Operator {
    lspace: u8,
    rspace: u8,
    stretchy: bool,
    large: bool,
    movable_limits: bool,
}

/// One `<math>` formula being laid out.
struct Layout<'d> {
    document: &'d BaseDocument,
    kinds: &'d HashMap<NodeId, Kind>,
    display: &'d HashMap<NodeId, bool>,
    extras: &'d HashMap<NodeId, Extra>,
    /// The spans of `extras`, which are not MathML children.
    skip: HashSet<NodeId>,
    /// Each element's box and where it goes in its parent's, px from the parent box's top left.
    boxes: HashMap<NodeId, ((f32, f32), Extent)>,
    /// How far below its box's baseline a stretched or large operator's text sits.
    shifts: HashMap<NodeId, f32>,
    /// Each bar to draw: its span and its rectangle in its element's box.
    bars: Vec<(NodeId, [f32; 4])>,
    fonts: HashMap<NodeId, Font>,
}

/// The spans an element draws with: a bar, and a radical's sign.
#[derive(Clone, Copy)]
struct Extra {
    bar: NodeId,
    surd: Option<NodeId>,
}

fn kind(name: &str) -> Option<Kind> {
    Some(match name {
        "mi" | "mn" | "mo" | "mtext" | "ms" => Kind::Token,
        "mspace" => Kind::Space,
        "math" | "mrow" | "mstyle" | "mphantom" => Kind::Row,
        "msqrt" => Kind::Radical { index: false },
        "semantics" => Kind::Semantics,
        "mfrac" => Kind::Fraction,
        "mroot" => Kind::Radical { index: true },
        "msub" => Kind::Scripts { sub: true, sup: false },
        "msup" => Kind::Scripts { sub: false, sup: true },
        "msubsup" => Kind::Scripts { sub: true, sup: true },
        "munder" => Kind::UnderOver { under: true, over: false },
        "mover" => Kind::UnderOver { under: false, over: true },
        "munderover" => Kind::UnderOver { under: true, over: true },
        "mtable" => Kind::Table,
        "mtr" => Kind::TableRow,
        "mtd" => Kind::Cell,
        _ => return None,
    })
}

/// Why a formula is not drawn: its element `name` and what that is or has.
fn not_drawn(name: &str, why: &str) -> String {
    format!("its <{name}> {why}")
}

/// The element children of `id`, without `skip`; an error names text outside a token.
fn children(document: &BaseDocument, id: NodeId, skip: &HashSet<NodeId>) -> Result<Vec<NodeId>, String> {
    let node = document.get_node(id).ok_or("internal: a MathML node is missing")?;
    let mut out = Vec::new();
    for &child in &node.children {
        let Some(c) = document.get_node(child) else { continue };
        match &c.data {
            NodeData::Element(_) if !skip.contains(&child) => out.push(child),
            NodeData::Text(text) if !text.content.trim().is_empty() => {
                return Err(not_drawn(&name(document, id), "holds text outside a token element"));
            }
            _ => {}
        }
    }
    Ok(out)
}

fn name(document: &BaseDocument, id: NodeId) -> String {
    document
        .get_node(id)
        .and_then(|n| n.element_data())
        .map(|e| e.name.local.to_string())
        .unwrap_or_default()
}

fn attr<'a>(document: &'a BaseDocument, id: NodeId, attribute: &str) -> Option<&'a str> {
    document.get_node(id)?.attr(LocalName::from(attribute)).map(str::trim)
}

/// A MathML length attribute in px: a CSS length in em, ex, px, pt, pc, in, cm or mm, or 0.
fn length(value: &str, font: Font) -> Option<f32> {
    let value = value.trim().to_ascii_lowercase();
    let split = value.find(|c: char| c.is_ascii_alphabetic() || c == '%').unwrap_or(value.len());
    let (number, unit) = value.split_at(split);
    let number: f32 = number.parse().ok()?;
    let px = match unit {
        "em" => font.size,
        "ex" => font.x_height,
        "px" => 1.0,
        "pt" => 4.0 / 3.0,
        "pc" => 16.0,
        "in" => 96.0,
        "cm" => 96.0 / 2.54,
        "mm" => 96.0 / 25.4,
        "" if number == 0.0 => 0.0,
        _ => return None,
    };
    Some(number * px)
}

/// The dictionary entry of operator `text` in `form` (prefix, infix, postfix), with the fallback to the other forms;
/// the common operators of Chromium's dictionary (`mathml_operator_dictionary.cc`), default spacing for the rest.
// shortcut: a subset of the dictionary; add an operator's category when a formula's spacing differs from Chromium's.
fn operator(text: &str, form: u8) -> Operator {
    let entry = |lspace, rspace| Operator {
        lspace,
        rspace,
        stretchy: false,
        large: false,
        movable_limits: false,
    };
    let mut chars = text.chars();
    let (Some(c), None) = (chars.next(), chars.next()) else {
        return entry(5, 5);
    };
    match c {
        '+' | '-' | '\u{2212}' | '\u{B1}' | '\u{2213}' if form == 0 => entry(0, 0),
        '+' | '-' | '\u{2212}' | '\u{B1}' | '\u{2213}' | '\u{F7}' | '/' | '\u{222A}' | '\u{2229}' | '\u{2227}' | '\u{2228}' => entry(4, 4),
        '\u{D7}' | '\u{B7}' | '\u{2217}' | '.' | '\u{2218}' | '\u{22C5}' | '\u{22C6}' => entry(3, 3),
        '\u{AC}' | '\u{2200}' | '\u{2203}' | '\u{2204}' | '\u{2207}' | '!' | '\u{2032}' | '\u{2033}' | '\\' | '\u{2061}'..='\u{2064}' => entry(0, 0),
        '\u{2202}' | '\u{221A}' => entry(3, 0),
        ',' | ';' | ':' => entry(0, 3),
        '|' if form == 1 => entry(5, 5),
        '(' | ')' | '[' | ']' | '{' | '}' | '|' | '\u{2016}' | '\u{27E8}' | '\u{27E9}' | '\u{2308}'..='\u{230B}' => Operator { stretchy: true, ..entry(0, 0) },
        '\u{222B}'..='\u{2233}' => Operator { large: true, ..entry(3, 3) },
        '\u{2211}' | '\u{220F}' | '\u{2210}' | '\u{22C0}'..='\u{22C3}' | '\u{2A00}'..='\u{2A06}' => Operator {
            large: true,
            movable_limits: true,
            ..entry(3, 3)
        },
        _ => entry(5, 5),
    }
}

/// Lays out each `<math>` of a styled `document` and gives its elements their boxes, then styles and lays it out
/// again; each formula it does not draw is left as it is, by its `<math>` with why. Without a `<math>` it does nothing.
pub(crate) fn lay_out(document: &mut HtmlDocument) -> Result<HashMap<NodeId, String>, String> {
    let all = document.query_selector_all("math").map_err(|_| "internal: the math selector does not parse")?;
    // Each outermost `<math>`: a nested one lays out as a row.
    let roots: Vec<NodeId> = all
        .iter()
        .copied()
        .filter(|&id| {
            let mut parent = document.get_node(id).and_then(|n| n.parent);
            while let Some(p) = parent {
                if all.contains(&p) {
                    return false;
                }
                parent = document.get_node(p).and_then(|n| n.parent);
            }
            true
        })
        .collect();
    if roots.is_empty() {
        return Ok(HashMap::new());
    }

    // Each element's kind, math style (display or compact) and font scale, and the spans it draws with.
    let mut kinds: HashMap<NodeId, Kind> = HashMap::new();
    let mut display: HashMap<NodeId, bool> = HashMap::new();
    let mut scales: Vec<(NodeId, f32, Option<&str>)> = Vec::new();
    let mut needs: Vec<(NodeId, bool)> = Vec::new();
    let mut hidden: Vec<NodeId> = Vec::new();
    let none = HashSet::new();
    // A formula with what is not drawn is left out, refused with why.
    let mut refused: HashMap<NodeId, String> = HashMap::new();
    for &root in &roots {
        let marks = (scales.len(), needs.len(), hidden.len());
        let mut stack = vec![(root, attr(document, root, "display").is_some_and(|d| d.eq_ignore_ascii_case("block")), 0)];
        let outcome: Result<(), String> = 'root: {
            while let Some((id, is_display, depth)) = stack.pop() {
                let element = name(document, id);
                let Some(node) = document.get_node(id) else {
                    break 'root Err("internal: a MathML node is missing".into());
                };
                if node.element_data().is_some_and(|e| e.name.ns != ns!(mathml)) {
                    break 'root Err(not_drawn(&element, "is an HTML element outside a token element"));
                }
                let Some(kind) = kind(&element) else {
                    break 'root Err(not_drawn(&element, "is a MathML element outside MathML Core's common layouts"));
                };
                // A table and its parts compact their content (`mtable { math-style: compact }`).
                let is_display = is_display && kind != Kind::Table;
                kinds.insert(id, kind);
                display.insert(id, is_display);
                if kind == Kind::Token {
                    if element == "mi" && attr(document, id, "mathvariant").is_some_and(|v| v.eq_ignore_ascii_case("normal")) {
                        scales.push((id, 1.0, Some("text-transform:none")));
                    }
                    continue;
                }
                if kind == Kind::Space {
                    continue;
                }
                let list = match children(document, id, &none) {
                    Ok(list) => list,
                    Err(e) => break 'root Err(e),
                };
                let count = list.len();
                let wanted = match kind {
                    Kind::Fraction | Kind::Radical { index: true } => Some(2),
                    Kind::Scripts { sub, sup } | Kind::UnderOver { under: sub, over: sup } => Some(1 + usize::from(sub) + usize::from(sup)),
                    _ => None,
                };
                if wanted.is_some_and(|w| w != count) || (kind == Kind::Semantics && count == 0) {
                    break 'root Err(not_drawn(&element, "has the wrong number of children"));
                }
                if kind == Kind::Fraction {
                    needs.push((id, false));
                }
                if element == "msqrt" || element == "mroot" {
                    needs.push((id, true));
                }
                for (i, &child) in list.iter().enumerate() {
                    let child_name = name(document, child);
                    match kind {
                        Kind::Table if child_name != "mtr" => break 'root Err(not_drawn(&child_name, "is a table row other than <mtr>")),
                        Kind::TableRow if child_name != "mtd" => break 'root Err(not_drawn(&child_name, "is a table cell other than <mtd>")),
                        Kind::Semantics if i > 0 => {
                            hidden.push(child);
                            continue;
                        }
                        _ => {}
                    }
                    // `math-depth` and `math-style` (`mathml.css`): a fraction's children add a level in compact style, a
                    // script two under a root's index, one under each other script; all of them are compact.
                    let accent = |attribute: &str| attr(document, id, attribute).is_some_and(|a| a.eq_ignore_ascii_case("true"));
                    let (mut levels, mut child_display, mut scale) = match kind {
                        Kind::Fraction => (i32::from(!is_display), false, true),
                        Kind::Radical { index: true } if i == 1 => (2, false, true),
                        Kind::Scripts { .. } if i > 0 => (1, false, true),
                        Kind::UnderOver { under, over } if i > 0 => {
                            let is_accent = if under && (i == 1) { accent("accentunder") } else { over && accent("accent") };
                            (1, false, !is_accent)
                        }
                        _ => (0, is_display, true),
                    };
                    if let Some(value) = attr(document, child, "displaystyle") {
                        child_display = value.eq_ignore_ascii_case("true");
                    }
                    if let Some(value) = attr(document, child, "scriptlevel") {
                        let parsed = value.trim_start_matches('+').parse::<i32>().ok();
                        match (parsed, value.starts_with(['+', '-'])) {
                            (Some(n), true) => levels += n,
                            (Some(n), false) => levels = n - depth,
                            (None, _) => {}
                        }
                        scale = true;
                    }
                    if levels != 0 && scale {
                        scales.push((child, SCRIPT_SCALE.powi(levels), None));
                    }
                    stack.push((child, child_display, depth + levels));
                }
            }
            Ok(())
        };
        if let Err(why) = outcome {
            scales.truncate(marks.0);
            needs.truncate(marks.1);
            hidden.truncate(marks.2);
            refused.insert(root, why);
        }
    }
    let roots: Vec<NodeId> = roots.into_iter().filter(|r| !refused.contains_key(r)).collect();

    // The user agent rules, each scale as a font size relative to its parent's before the author's, and the spans.
    document.add_user_agent_stylesheet(UserAgentStylesheet::parse(USER_AGENT_CSS));
    let style_name = QualName::new(None, ns!(), local_name!("style"));
    let mut prefixes: HashMap<NodeId, String> = HashMap::new();
    for (id, scale, extra) in scales {
        let prefix = prefixes.entry(id).or_default();
        if scale != 1.0 {
            *prefix += &format!("font-size:{scale}em;");
        }
        if let Some(extra) = extra {
            *prefix += extra;
            prefix.push(';');
        }
    }
    let originals: HashMap<NodeId, String> = kinds
        .keys()
        .map(|&id| (id, attr(document, id, "style").unwrap_or_default().to_owned()))
        .collect();
    let mut extras: HashMap<NodeId, Extra> = HashMap::new();
    {
        let mut mutator = document.mutate();
        for (id, prefix) in &prefixes {
            mutator.set_attribute(*id, style_name.clone(), &format!("{prefix}{}", originals.get(id).map_or("", String::as_str)));
        }
        for &id in &hidden {
            mutator.set_attribute(id, style_name.clone(), "display:none");
        }
        let span = || QualName::new(None, ns!(html), local_name!("span"));
        for (id, radical) in needs {
            let bar = mutator.create_element(span(), Vec::new());
            mutator.set_attribute(bar, style_name.clone(), "position:absolute;display:none");
            let surd = radical.then(|| {
                let surd = mutator.create_element(span(), Vec::new());
                mutator.set_attribute(
                    surd,
                    style_name.clone(),
                    "display:inline-block;white-space:nowrap;font-style:normal;text-transform:none",
                );
                let sign = mutator.create_text_node("\u{221A}");
                mutator.append_children(surd, &[sign]);
                surd
            });
            mutator.append_children(id, &[bar]);
            if let Some(surd) = surd {
                mutator.append_children(id, &[surd]);
            }
            extras.insert(id, Extra { bar, surd });
        }
    }
    document.resolve(0.0);

    let skip: HashSet<NodeId> = extras.values().flat_map(|e| [Some(e.bar), e.surd]).flatten().collect();
    let mut layout = Layout {
        document,
        kinds: &kinds,
        display: &display,
        extras: &extras,
        skip,
        boxes: HashMap::new(),
        shifts: HashMap::new(),
        bars: Vec::new(),
        fonts: HashMap::new(),
    };
    let mut placed: Vec<(NodeId, Extent)> = Vec::new();
    for &root in &roots {
        match layout.lay_out(root, true) {
            Ok(extent) => placed.push((root, extent)),
            Err(why) => {
                refused.insert(root, why);
            }
        }
    }
    let Layout { boxes, shifts, bars, skip, .. } = layout;

    // Each element's box: the formula's as an inline-block on its baseline, or a centred block; the rest absolute.
    let mut styles: Vec<(NodeId, String)> = Vec::new();
    for (root, extent) in placed {
        let height = extent.ascent + extent.descent;
        let place = if display.get(&root).copied().unwrap_or(false) {
            format!(
                "display:block;position:relative;width:{}px;height:{height}px;margin-left:auto;margin-right:auto",
                extent.width
            )
        } else {
            format!(
                "display:inline-block;position:relative;width:{}px;height:{height}px;vertical-align:{}px",
                extent.width, -extent.descent
            )
        };
        styles.push((root, place));
    }
    for (&id, &((x, y), extent)) in &boxes {
        let place = if kinds.get(&id) == Some(&Kind::Token) || (skip.contains(&id) && !kinds.contains_key(&id)) {
            // Its text's baseline on the box's, where the token's (or radical sign's) own box puts it.
            let baseline = token(document, id).map_or(0.0, |t| t.baseline);
            let top = y + extent.ascent - baseline + shifts.get(&id).copied().unwrap_or(0.0);
            format!("display:block;position:absolute;left:{x}px;top:{top}px;margin:0;white-space:nowrap")
        } else {
            format!(
                "display:block;position:absolute;left:{x}px;top:{y}px;width:{}px;height:{}px;margin:0",
                extent.width,
                extent.ascent + extent.descent
            )
        };
        styles.push((id, place));
    }
    for (bar, [x, y, w, h]) in bars {
        styles.push((
            bar,
            format!("display:block;position:absolute;left:{x}px;top:{y}px;width:{w}px;height:{h}px;background:currentColor"),
        ));
    }
    {
        let mut mutator = document.mutate();
        for (id, place) in styles {
            let prefix = prefixes.get(&id).map(String::as_str).unwrap_or_default();
            let original = originals.get(&id).map(String::as_str).unwrap_or_default();
            let value = if original.is_empty() {
                format!("{prefix}{place}")
            } else {
                format!("{prefix}{original};{place}")
            };
            mutator.set_attribute(id, style_name.clone(), &value);
        }
    }
    document.resolve(0.0);
    Ok(refused)
}

/// A token's box as Blitz laid it out: its width, the ink of its text around its first baseline (or its box's extent
/// around it when it holds elements), and that baseline's depth below its top.
fn token(document: &BaseDocument, id: NodeId) -> Option<Token> {
    let node = document.get_node(id)?;
    let layout = node.unrounded_layout();
    let width = layout.size.width;
    let Some(text) = node.element_data().and_then(|e| e.inline_layout_data.as_deref()) else {
        return Some(Token {
            extent: Extent { width, ..Extent::default() },
            baseline: 0.0,
        });
    };
    let top = layout.padding.top + layout.border.top + text.block_offset;
    let line = text.layout.lines().next()?;
    let baseline = line.metrics().baseline;
    let text_only = node
        .children
        .iter()
        .all(|&c| document.get_node(c).is_some_and(|c| matches!(c.data, NodeData::Text(_))));
    if !text_only {
        return Some(Token {
            extent: Extent {
                width,
                ascent: top + baseline,
                descent: layout.size.height - top - baseline,
            },
            baseline: top + baseline,
        });
    }
    // Chromium's token layout: the ink box of the text around its baseline.
    let (mut ascent, mut descent) = (f32::NEG_INFINITY, f32::NEG_INFINITY);
    for line in text.layout.lines() {
        for item in line.items() {
            let PositionedLayoutItem::GlyphRun(run) = item else { continue };
            let glyphs = run.run();
            let font = glyphs.font();
            let Ok(face) = FontRef::from_index(font.data.as_ref(), font.index) else {
                continue;
            };
            let outlines = face.outline_glyphs();
            for g in run.positioned_glyphs() {
                if let Ink::Box(ink) = glyph_ink(&outlines, glyphs.font_size(), g.id) {
                    ascent = ascent.max(baseline - g.y - ink.y0 as f32);
                    descent = descent.max(g.y + ink.y1 as f32 - baseline);
                }
            }
        }
    }
    if ascent == f32::NEG_INFINITY {
        (ascent, descent) = (0.0, 0.0);
    }
    Some(Token {
        extent: Extent { width, ascent, descent },
        baseline: top + baseline,
    })
}

impl Layout<'_> {
    /// The first available font of `id`'s `font-family` (serif without one), as Chromium's primary font.
    fn font(&mut self, id: NodeId) -> Font {
        if let Some(&font) = self.fonts.get(&id) {
            return font;
        }
        let styles = self.document.get_node(id).and_then(|n| n.primary_styles());
        let size = styles.as_ref().map_or(16.0, |s| s.get_font().font_size.computed_size().px());
        let mut found = None;
        if let (Some(styles), Ok(mut context)) = (styles, self.document.font_ctx().lock()) {
            let mut families: Vec<parley::fontique::FamilyId> = Vec::new();
            for family in styles.get_font().font_family.families.iter() {
                match family {
                    SingleFontFamily::FamilyName(name) => families.extend(context.collection.family_id(name.name.as_ref())),
                    SingleFontFamily::Generic(generic) => {
                        let generic = match generic {
                            style::values::computed::font::GenericFontFamily::SansSerif => parley::GenericFamily::SansSerif,
                            style::values::computed::font::GenericFontFamily::Monospace => parley::GenericFamily::Monospace,
                            _ => parley::GenericFamily::Serif,
                        };
                        families.extend(context.collection.generic_families(generic));
                    }
                }
            }
            families.extend(context.collection.generic_families(parley::GenericFamily::Serif));
            let context = &mut *context;
            for family in families {
                let Some(info) = context.collection.family(family) else { continue };
                let Some(blob) = info
                    .default_font()
                    .and_then(|f| f.load(Some(&mut context.source_cache)).map(|b| (b, f.index())))
                else {
                    continue;
                };
                let Ok(face) = FontRef::from_index(blob.0.as_ref(), blob.1) else { continue };
                let metrics = face.metrics(skrifa::instance::Size::new(size), skrifa::instance::LocationRef::default());
                found = Some(Font {
                    size,
                    x_height: metrics.x_height.unwrap_or(metrics.ascent * 0.56),
                    rule: metrics.underline.map_or(0.0, |u| u.thickness),
                });
                break;
            }
        }
        let font = found.unwrap_or(Font {
            size,
            x_height: size / 2.0,
            rule: size / 18.0,
        });
        self.fonts.insert(id, font);
        font
    }

    fn place(&mut self, id: NodeId, at: (f32, f32), extent: Extent) {
        self.boxes.insert(id, (at, extent));
    }

    /// Lays out `id` and returns its box; its children's boxes are placed in it.
    fn lay_out(&mut self, id: NodeId, root: bool) -> Result<Extent, String> {
        let kind = self.kinds[&id];
        let is_display = self.display[&id];
        let list = || children(self.document, id, &self.skip);
        Ok(match kind {
            Kind::Token => {
                let mut extent = token(self.document, id).map_or(Extent::default(), |t| t.extent);
                // A large operator in display style is centred on the axis.
                if is_display && name(self.document, id) == "mo" && self.operator(id).large {
                    let axis = self.font(id).axis();
                    let delta = ((extent.ascent - extent.descent) - 2.0 * axis) / 2.0;
                    extent.ascent -= delta;
                    extent.descent += delta;
                    self.shifts.insert(id, delta);
                }
                extent
            }
            Kind::Space => {
                let font = self.font(id);
                let get = |a: &str| attr(self.document, id, a).and_then(|v| length(v, font)).unwrap_or(0.0).max(0.0);
                Extent {
                    width: get("width"),
                    ascent: get("height"),
                    descent: get("depth"),
                }
            }
            Kind::Row | Kind::Cell => {
                let list = list()?;
                self.row(id, &list, root)?
            }
            Kind::Semantics => {
                let first = *list()?.first().ok_or("internal: a <semantics> without children")?;
                self.row(id, &[first], false)?
            }
            Kind::Fraction => self.fraction(id, &list()?, is_display)?,
            Kind::Radical { index } => {
                let list = list()?;
                self.radical(id, &list, index, is_display)?
            }
            Kind::Scripts { sub, sup } => self.scripts(id, &list()?, sub, sup)?,
            Kind::UnderOver { under, over } => {
                let list = list()?;
                // An operator with movable limits under or over in compact style takes them as scripts.
                let base_movable = list.first().and_then(|&b| self.core_operator(b)).is_some_and(|op| {
                    let entry = self.operator(op);
                    attr(self.document, op, "movablelimits").map_or(entry.movable_limits, |v| v.eq_ignore_ascii_case("true"))
                });
                if base_movable && !is_display {
                    self.scripts(id, &list, under, over)?
                } else {
                    self.under_over(id, &list, under, over)?
                }
            }
            Kind::Table => self.table(id)?,
            Kind::TableRow => return Err("internal: a table row outside its table".into()),
        })
    }

    /// `id`'s dictionary entry, its form from its place among its siblings (MathML Core, `form`).
    fn operator(&self, id: NodeId) -> Operator {
        let text = self.document.get_node(id).map(|n| n.text_content()).unwrap_or_default();
        let form = match attr(self.document, id, "form").map(str::to_ascii_lowercase).as_deref() {
            Some("prefix") => 0,
            Some("infix") => 1,
            Some("postfix") => 2,
            _ => {
                let parent = self.document.get_node(id).and_then(|n| n.parent);
                let siblings = parent.and_then(|p| children(self.document, p, &self.skip).ok()).unwrap_or_default();
                let at = siblings.iter().position(|&s| s == id).unwrap_or(0);
                match (at == 0, at + 1 == siblings.len()) {
                    (true, false) => 0,
                    (false, true) => 2,
                    _ => 1,
                }
            }
        };
        let mut entry = operator(text.trim(), form);
        let flag = |a: &str| attr(self.document, id, a).map(|v| v.eq_ignore_ascii_case("true"));
        if let Some(stretchy) = flag("stretchy") {
            entry.stretchy = stretchy;
        }
        if let Some(large) = flag("largeop") {
            entry.large = large;
        }
        entry
    }

    /// The `<mo>` an embellished operator is: itself, or the base of a script, under-over or fraction around it.
    // shortcut: a row is not an embellished operator here; follow MathML Core's space-like rule if a formula needs it.
    fn core_operator(&self, id: NodeId) -> Option<NodeId> {
        match (self.kinds.get(&id)?, name(self.document, id).as_str()) {
            (Kind::Token, "mo") => Some(id),
            (Kind::Scripts { .. } | Kind::UnderOver { .. } | Kind::Fraction, _) => {
                let first = *children(self.document, id, &self.skip).ok()?.first()?;
                self.core_operator(first)
            }
            _ => None,
        }
    }

    /// A row: its children side by side on one baseline, each operator with its spacing, each stretchy one centred on
    /// the axis around the others' extent (its glyph unstretched without a MATH table).
    fn row(&mut self, id: NodeId, list: &[NodeId], root: bool) -> Result<Extent, String> {
        let mut extents = Vec::with_capacity(list.len());
        let (mut stretch_ascent, mut stretch_descent) = (0.0f32, 0.0f32);
        let mut stretchy = Vec::new();
        for &child in list {
            let extent = self.lay_out(child, false)?;
            let is_stretchy = self.kinds.get(&child) == Some(&Kind::Token) && name(self.document, child) == "mo" && self.operator(child).stretchy;
            stretchy.push(is_stretchy);
            if !is_stretchy {
                stretch_ascent = stretch_ascent.max(extent.ascent);
                stretch_descent = stretch_descent.max(extent.descent);
            }
            extents.push(extent);
        }
        for ((&child, extent), is_stretchy) in list.iter().zip(&mut extents).zip(stretchy) {
            if !is_stretchy {
                continue;
            }
            let axis = self.font(child).axis();
            let half = (stretch_ascent - axis).max(stretch_descent + axis);
            let (mut target_ascent, mut target_descent) = (half + axis, half - axis);
            let target = target_ascent + target_descent;
            let min = extent.ascent + extent.descent;
            if target <= 0.0 {
                target_ascent = min / 2.0 + axis;
                target_descent = min - target_ascent;
            } else if target < min {
                target_ascent = (target_ascent - axis).max(0.0) * min / target + axis;
                target_descent = min - target_ascent;
            }
            let delta = ((extent.ascent - extent.descent) - (target_ascent - target_descent)) / 2.0;
            extent.ascent -= delta;
            extent.descent += delta;
            self.shifts.insert(child, delta);
        }
        let spaced = root || self.core_operator(id).is_none();
        let (mut x, mut ascent, mut descent) = (0.0f32, 0.0f32, 0.0f32);
        let mut starts = Vec::with_capacity(list.len());
        for (&child, extent) in list.iter().zip(&extents) {
            let op = spaced.then(|| self.core_operator(child)).flatten();
            let (lspace, rspace) = match op {
                Some(op) => {
                    let entry = self.operator(op);
                    let font = self.font(op);
                    let space = |a: &str, units: u8| {
                        attr(self.document, op, a)
                            .and_then(|v| length(v, font))
                            .unwrap_or(f32::from(units) * MATH_UNIT * font.size)
                    };
                    (space("lspace", entry.lspace), space("rspace", entry.rspace))
                }
                None => (0.0, 0.0),
            };
            x += lspace;
            starts.push(x);
            x += extent.width + rspace;
            ascent = ascent.max(extent.ascent);
            descent = descent.max(extent.descent);
        }
        for ((&child, extent), start) in list.iter().zip(&extents).zip(starts) {
            self.place(child, (start, ascent - extent.ascent), *extent);
        }
        Ok(Extent { width: x, ascent, descent })
    }

    fn fraction(&mut self, id: NodeId, list: &[NodeId], is_display: bool) -> Result<Extent, String> {
        let &[numerator_id, denominator_id] = list else {
            return Err("internal: a fraction without two children".into());
        };
        let font = self.font(id);
        let numerator = self.lay_out(numerator_id, false)?;
        let denominator = self.lay_out(denominator_id, false)?;
        let thickness = match attr(self.document, id, "linethickness") {
            Some(value) => length(value, font)
                .ok_or_else(|| not_drawn("mfrac", "has a linethickness other than a length"))?
                .max(0.0),
            None => font.rule,
        };
        let axis = font.axis();
        let (mut up, mut down);
        if thickness > 0.0 {
            let gap = if is_display { 3.0 } else { 1.0 } * font.rule;
            up = (axis + thickness / 2.0 + gap + numerator.descent).max(0.0);
            down = (thickness / 2.0 + gap + denominator.ascent - axis).max(0.0);
        } else {
            let gap_min = if is_display { 7.0 } else { 3.0 } * font.rule;
            (up, down) = (0.0, 0.0);
            let gap = down - denominator.ascent + up - numerator.descent;
            if gap < gap_min {
                let diff = gap_min - gap;
                up += diff / 2.0;
                down += diff - diff / 2.0;
            }
        }
        let ascent = (up + numerator.ascent).max(-down + denominator.ascent).max(0.0);
        let descent = (-up + numerator.descent).max(down + denominator.descent).max(0.0);
        // `mfrac { padding-inline: 1px }`, around the bar too.
        let inner = numerator.width.max(denominator.width);
        self.place(numerator_id, (1.0 + (inner - numerator.width) / 2.0, ascent - up - numerator.ascent), numerator);
        self.place(
            denominator_id,
            (1.0 + (inner - denominator.width) / 2.0, ascent + down - denominator.ascent),
            denominator,
        );
        if thickness > 0.0 {
            let bar = self.extras.get(&id).ok_or("internal: a fraction without its bar")?.bar;
            self.bars.push((bar, [1.0, ascent - axis - thickness / 2.0, inner, thickness]));
        }
        Ok(Extent {
            width: inner + 2.0,
            ascent,
            descent,
        })
    }

    fn radical(&mut self, id: NodeId, list: &[NodeId], has_index: bool, is_display: bool) -> Result<Extent, String> {
        let font = self.font(id);
        let rule = font.rule;
        let gap = if is_display { rule + font.x_height / 4.0 } else { 5.0 * rule / 4.0 };
        let extra = rule;
        // An `<msqrt>`'s children are its base, a row; an `<mroot>`'s first child.
        let parts = match (has_index, list) {
            (true, &[base, index]) => Some((base, index)),
            (true, _) => return Err("internal: a root without two children".into()),
            (false, _) => None,
        };
        let base = match parts {
            Some((base, _)) => self.lay_out(base, false)?,
            None => self.row(id, list, false)?,
        };
        let (mut index, mut kern_before, mut kern_after) = (Extent::default(), 0.0, 0.0);
        if let Some((_, index_id)) = parts {
            index = self.lay_out(index_id, false)?;
            kern_before = 5.0 * font.size * MATH_UNIT;
            kern_after = (-10.0 * font.size * MATH_UNIT).max(-index.width);
        }
        let Extra { bar, surd } = *self.extras.get(&id).ok_or("internal: a radical without its bar")?;
        let surd_id = surd.ok_or("internal: a radical without its sign")?;
        let sign = token(self.document, surd_id).map_or(Extent::default(), |t| t.extent);
        let sign_height = sign.ascent + sign.descent;
        let raise = 0.6 * sign_height;
        let mut ascent = base.ascent + gap + rule + extra;
        let mut descent = base.descent.max(sign_height + extra - ascent);
        if has_index {
            ascent = ascent.max(-descent + raise + index.descent + index.ascent);
            descent = descent.max(descent - raise + index.descent + index.ascent);
        }
        let operator_x = index.width + kern_before + kern_after;
        let base_x = operator_x + sign.width;
        // The base's own box: an `<msqrt>`'s children were placed in a row at its top.
        if let Some((base_id, index_id)) = parts {
            self.place(base_id, (base_x, ascent - base.ascent), base);
            self.place(index_id, (kern_before, ascent + descent - raise - index.descent - index.ascent), index);
        } else {
            for &child in list {
                if let Some(((x, y), extent)) = self.boxes.get(&child).copied() {
                    self.place(child, (x + base_x, y + ascent - base.ascent), extent);
                }
            }
        }
        // The sign's ink top on the bar's middle, the bar over the base.
        let bar_middle = ascent - gap - base.ascent;
        self.place(surd_id, (operator_x, bar_middle), sign);
        self.bars.push((bar, [base_x, bar_middle - rule / 2.0, base.width, rule]));
        Ok(Extent {
            width: base_x + base.width,
            ascent,
            descent,
        })
    }

    fn scripts(&mut self, id: NodeId, list: &[NodeId], has_sub: bool, has_sup: bool) -> Result<Extent, String> {
        let font = self.font(id);
        let xh = font.x_height;
        // The base, then the subscript, the superscript or both, in that order.
        let (&base_id, rest) = list.split_first().ok_or("internal: scripts without a base")?;
        let (sub_id, sup_id) = (rest.first().filter(|_| has_sub).copied(), rest.last().filter(|_| has_sup).copied());
        let base = self.lay_out(base_id, false)?;
        let sub = match sub_id {
            Some(sub_id) => Some(self.lay_out(sub_id, false)?),
            None => None,
        };
        let sup = match sup_id {
            Some(sup_id) => Some(self.lay_out(sup_id, false)?),
            None => None,
        };
        let (sub_shift_down, sup_shift_up, sub_drop_min, sup_drop_max, gap_min, sup_bottom_min, sub_top_max, sup_bottom_max_with_sub) =
            (xh / 3.0, xh, xh / 2.0, xh / 2.0, font.size / 5.0, xh / 4.0, 4.0 * xh / 5.0, 4.0 * xh / 5.0);
        let mut sub_shift = sub_shift_down.max(base.descent + sub_drop_min);
        let mut sup_shift = sup_shift_up.max(base.ascent - sup_drop_max);
        let (mut top, mut bottom) = (0.0f32, 0.0f32);
        match (sub, sup) {
            (Some(sub), None) => {
                bottom = sub.descent;
                sub_shift = sub_shift.max(sub.ascent - sub_top_max);
            }
            (None, Some(sup)) => {
                top = sup.ascent;
                sup_shift = sup_shift.max(sup_bottom_min + sup.descent);
            }
            (Some(sub), Some(sup)) => {
                top = sup.ascent;
                bottom = sub.descent;
                sub_shift = sub_shift.max(sub.ascent - sub_top_max);
                sup_shift = sup_shift.max(sup_bottom_min + sup.descent);
                let mut gap = (sub_shift - sub.ascent) + (sup_shift - sup.descent);
                if gap < gap_min {
                    let delta = sup_bottom_max_with_sub - (sup_shift - sup.descent);
                    if delta > 0.0 {
                        let delta = delta.min(gap_min - gap);
                        sup_shift += delta;
                        gap += delta;
                    }
                    if gap < gap_min {
                        sub_shift += gap_min - gap;
                    }
                }
            }
            (None, None) => {}
        }
        if sub.is_none() {
            sub_shift = 0.0;
        }
        if sup.is_none() {
            sup_shift = 0.0;
        }
        let ascent = base.ascent.max(top + sup_shift).max(0.0);
        let descent = base.descent.max(bottom + sub_shift).max(0.0);
        self.place(base_id, (0.0, ascent - base.ascent), base);
        let x = base.width;
        if let (Some(sub_id), Some(sub)) = (sub_id, sub) {
            self.place(sub_id, (x, ascent + sub_shift - sub.ascent), sub);
        }
        if let (Some(sup_id), Some(sup)) = (sup_id, sup) {
            self.place(sup_id, (x, ascent - sup_shift - sup.ascent), sup);
        }
        let scripts = sub.map_or(0.0, |s| s.width).max(sup.map_or(0.0, |s| s.width));
        Ok(Extent {
            width: x + scripts + font.size / 5.0,
            ascent,
            descent,
        })
    }

    fn under_over(&mut self, id: NodeId, list: &[NodeId], has_under: bool, has_over: bool) -> Result<Extent, String> {
        // The base, then the underscript, the overscript or both, in that order.
        let (&base_id, rest) = list.split_first().ok_or("internal: an under-over without a base")?;
        let (under_id, over_id) = (rest.first().filter(|_| has_under).copied(), rest.last().filter(|_| has_over).copied());
        let font = self.font(id);
        let large = self.core_operator(base_id).is_some_and(|op| self.operator(op).large);
        let rule = if large { 0.0 } else { font.rule };
        let (gap, extra) = (3.0 * rule, rule);
        let accent = |attribute: &str| attr(self.document, id, attribute).is_some_and(|a| a.eq_ignore_ascii_case("true"));
        let accent_base_height = font.x_height / 2.0;
        let base = self.lay_out(base_id, false)?;
        let under = match under_id {
            Some(under_id) => Some((under_id, self.lay_out(under_id, false)?)),
            None => None,
        };
        let over = match over_id {
            Some(over_id) => Some((over_id, self.lay_out(over_id, false)?)),
            None => None,
        };
        let width = base.width.max(under.map_or(0.0, |u| u.1.width)).max(over.map_or(0.0, |o| o.1.width));
        let mut ascent = 0.0f32;
        if let Some((over_id, over)) = over {
            ascent += extra;
            self.place(over_id, ((width - over.width) / 2.0, ascent), over);
            ascent += over.ascent + over.descent;
            if large {
                // A large operator's limits without a MATH table: no gap.
            } else if accent("accent") {
                ascent += (accent_base_height - base.ascent).max(0.0);
            } else {
                ascent += gap;
            }
        }
        self.place(base_id, ((width - base.width) / 2.0, ascent), base);
        let ascent = (ascent + base.ascent).max(0.0);
        let mut descent = base.descent;
        if let Some((under_id, under)) = under {
            if !accent("accentunder") {
                descent += gap;
            }
            self.place(under_id, ((width - under.width) / 2.0, ascent + descent), under);
            descent += under.ascent + under.descent + extra;
        }
        Ok(Extent {
            width,
            ascent,
            descent: descent.max(0.0),
        })
    }

    /// A table: cells padded 0.5ex 0.4em, centred, aligned on their baselines in each row; its middle on the axis.
    fn table(&mut self, id: NodeId) -> Result<Extent, String> {
        let rows = children(self.document, id, &self.skip)?;
        let mut cells: Vec<Vec<(NodeId, Extent, f32, f32)>> = Vec::with_capacity(rows.len());
        let mut columns: Vec<f32> = Vec::new();
        for &row in &rows {
            let mut list = Vec::new();
            for (i, cell) in children(self.document, row, &self.skip)?.into_iter().enumerate() {
                let extent = self.lay_out(cell, false)?;
                let font = self.font(cell);
                let (pad_x, pad_y) = (0.4 * font.size, 0.5 * font.x_height);
                let wanted = extent.width + 2.0 * pad_x;
                match columns.get_mut(i) {
                    Some(column) => *column = column.max(wanted),
                    None => columns.push(wanted),
                }
                list.push((cell, extent, pad_x, pad_y));
            }
            cells.push(list);
        }
        let mut y = 0.0f32;
        let width: f32 = columns.iter().sum();
        for (&row, list) in rows.iter().zip(&cells) {
            let baseline = list.iter().map(|(_, e, _, p)| p + e.ascent).fold(0.0f32, f32::max);
            let height = baseline + list.iter().map(|(_, e, _, p)| p + e.descent).fold(0.0f32, f32::max);
            let mut x = 0.0f32;
            for (&(cell, extent, _, _), &column) in list.iter().zip(&columns) {
                // The cell's row of content, moved to the cell's centre and the row's baseline.
                let shift = ((column - extent.width) / 2.0, baseline - extent.ascent);
                for child in children(self.document, cell, &self.skip)? {
                    if let Some(((cx, cy), e)) = self.boxes.get(&child).copied() {
                        self.place(child, (cx + shift.0, cy + shift.1), e);
                    }
                }
                self.place(
                    cell,
                    (x, 0.0),
                    Extent {
                        width: column,
                        ascent: height,
                        descent: 0.0,
                    },
                );
                x += column;
            }
            self.place(
                row,
                (0.0, y),
                Extent {
                    width,
                    ascent: height,
                    descent: 0.0,
                },
            );
            y += height;
        }
        let ascent = y / 2.0 + self.font(id).axis();
        Ok(Extent {
            width,
            ascent,
            descent: y - ascent,
        })
    }
}
