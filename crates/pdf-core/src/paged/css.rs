//! The CSS a paginated document needs that Blitz does not read: the `@page` rule's page size and margins, and the
//! fragmentation properties, which Stylo parses only in its Gecko build. The page rule is read from the text of the
//! document's `<style>` elements; the fragmentation properties are renamed to custom properties before Blitz styles
//! the document, so they cascade (selectors, specificity, inline styles) like any other declaration.

/// The largest page side: 200 in, the largest PDF page (ISO 32000-1 annex C, 14,400 units).
pub(crate) const MAX_PAGE_SIDE: f64 = 200.0 * PX_PER_IN;
/// px per unit of the CSS absolute lengths (CSS Values 4 §6.2).
const PX_PER_IN: f64 = 96.0;
const PX_PER_CM: f64 = PX_PER_IN / 2.54;
const PX_PER_PT: f64 = PX_PER_IN / 72.0;

/// The fragmentation properties renamed to custom properties, and the name each gets (a legacy `page-break-*` alias
/// shares its property's, so the two cascade together; `paged::side_break` reads `always` as `page`). `page` too, which
/// as a custom property inherits: its used value, the nearest ancestor's name for `auto` (CSS Paged Media 3 §6.1).
pub(crate) const RENAMED: [(&str, &str); 9] = [
    ("page-break-before", "--pdflapas-break-before"),
    ("page-break-after", "--pdflapas-break-after"),
    ("page-break-inside", "--pdflapas-break-inside"),
    ("break-before", "--pdflapas-break-before"),
    ("break-after", "--pdflapas-break-after"),
    ("break-inside", "--pdflapas-break-inside"),
    ("orphans", "--pdflapas-orphans"),
    ("widows", "--pdflapas-widows"),
    ("page", "--pdflapas-page"),
];

/// A user-agent rule that sets the renamed `break-*` properties back to nothing on every element, so they do not
/// inherit as custom properties do (`orphans` and `widows` inherit, as CSS says). An author declaration wins over it.
pub(crate) const BREAK_RESET: &str = "*{--pdflapas-break-before:initial;--pdflapas-break-after:initial;--pdflapas-break-inside:initial}";

/// Whether `text` names a viewport-percentage length (`vw`, `vh`, `vi`, `vb`, `vmin`, `vmax`, each also with an `s`, `l`
/// or `d` prefix) after a digit, in any case: the search `printZoom` in @pdflapas/puppeteer's printWorkarounds.ts makes
/// (`/\d[sld]?v(?:[whib]|min|max)\b/i`), past each data: URL's base64 payload, whose letters and digits spell
/// lookalikes such as `8dvb/` (#958). Puppeteer prints such a document unzoomed (#913).
pub(crate) fn names_viewport_unit(text: &[u8]) -> bool {
    const BASE64: &[u8] = b";base64,";
    let lower = |at: usize| text.get(at).map(u8::to_ascii_lowercase);
    let mut index = 0;
    while let Some(byte) = text.get(index) {
        if text.get(index..index + BASE64.len()).is_some_and(|t| t.eq_ignore_ascii_case(BASE64)) {
            index += BASE64.len();
            while text.get(index).is_some_and(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=')) {
                index += 1;
            }
            continue;
        }
        index += 1;
        if !byte.is_ascii_digit() {
            continue;
        }
        let mut at = index;
        if matches!(lower(at), Some(b's' | b'l' | b'd')) {
            at += 1;
        }
        if lower(at) != Some(b'v') {
            continue;
        }
        at += 1;
        for unit in [&b"w"[..], b"h", b"i", b"b", b"min", b"max"] {
            let end = at + unit.len();
            let named = text.get(at..end).is_some_and(|t| t.eq_ignore_ascii_case(unit));
            if named && !text.get(end).is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_') {
                return true;
            }
        }
    }
    false
}

/// Declarations or a stylesheet with each fragmentation property renamed to its custom property, or `None` when
/// `css` sets none. A name counts where a declaration starts: at the start of `css`, or after `{` or `;` and any
/// white space or comments.
pub(crate) fn rename_break_properties(css: &str) -> Option<String> {
    let mut out = String::new();
    let mut copied = 0;
    let mut declaration_start = true;
    let mut chars = css.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        match c {
            '{' | ';' => declaration_start = true,
            '/' if css.get(at..).is_some_and(|rest| rest.starts_with("/*")) => {
                // A comment keeps the place a declaration may start.
                let end = css.get(at + 2..).and_then(|rest| rest.find("*/")).map_or(css.len(), |end| at + 2 + end + 2);
                while chars.peek().is_some_and(|&(next, _)| next < end) {
                    chars.next();
                }
            }
            c if c.is_whitespace() => {}
            _ => {
                if declaration_start {
                    let rest = css.get(at..).unwrap_or_default();
                    for (name, renamed) in RENAMED {
                        let matches = rest.get(..name.len()).is_some_and(|head| head.eq_ignore_ascii_case(name))
                            && rest.get(name.len()..).is_some_and(|tail| tail.trim_start().starts_with(':'));
                        if matches {
                            out += css.get(copied..at).unwrap_or_default();
                            out += renamed;
                            copied = at + name.len();
                            break;
                        }
                    }
                }
                declaration_start = false;
            }
        }
    }
    if copied == 0 {
        return None;
    }
    out += css.get(copied..).unwrap_or_default();
    Some(out)
}

/// The 16 page-margin boxes (CSS Paged Media 3 §5.1), clockwise from the top left corner: each one's name, and its
/// `text-align` and vertical alignment (as `justify-content` of a flex column) when it sets none (§5.3.1).
pub(crate) const MARGIN_BOXES: [(&str, &str, &str); 16] = [
    ("top-left-corner", "right", "center"),
    ("top-left", "left", "center"),
    ("top-center", "center", "center"),
    ("top-right", "right", "center"),
    ("top-right-corner", "left", "center"),
    ("right-top", "center", "flex-start"),
    ("right-middle", "center", "center"),
    ("right-bottom", "center", "flex-end"),
    ("bottom-right-corner", "left", "center"),
    ("bottom-right", "right", "center"),
    ("bottom-center", "center", "center"),
    ("bottom-left", "left", "center"),
    ("bottom-left-corner", "right", "center"),
    ("left-bottom", "center", "flex-end"),
    ("left-middle", "center", "center"),
    ("left-top", "center", "flex-start"),
];

/// The inherited properties the page context takes (`@page { font: 10px Arial }`), which its margin boxes inherit.
const CONTEXT_PROPERTIES: [&str; 7] = ["color", "font", "font-family", "font-size", "font-style", "font-weight", "line-height"];
/// The properties a margin box takes besides `content` and `vertical-align` (and the `border-*`, `padding-*` longhands).
const BOX_PROPERTIES: [&str; 11] = [
    "color",
    "font",
    "font-family",
    "font-size",
    "font-style",
    "font-weight",
    "line-height",
    "text-align",
    "background",
    "background-color",
    "padding",
];

/// One `@page` rule with one selector: which pages it matches, and its declarations and margin boxes in source order.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PageRule {
    /// The page name it matches (`@page wide`), none for every page.
    name: Option<String>,
    first: bool,
    blank: bool,
    left: bool,
    right: bool,
    declarations: Vec<(String, String)>,
    /// Each margin box rule: its place in `MARGIN_BOXES`, and its declarations.
    boxes: Vec<(usize, Vec<(String, String)>)>,
}

impl PageRule {
    /// Whether the rule applies to page `index` (from 0) of the name `name` ("" for an unnamed page). The first page
    /// is a right page, as Chromium prints a left-to-right document, and `:first` the document's first page; no page is
    /// blank, as Chromium adds no page for a `left` or `right` break.
    fn matches(&self, index: usize, name: &str) -> bool {
        let left = index % 2 == 1;
        self.name.as_deref().is_none_or(|n| n == name) && !self.blank && (!self.first || index == 0) && (!self.left || left) && (!self.right || !left)
    }

    /// The selector's specificity (CSS Paged Media 3 §3.4): the page name, then `:first` and `:blank`, then `:left`
    /// and `:right`, as Chromium cascades them.
    fn specificity(&self) -> (u8, u8, u8) {
        (
            u8::from(self.name.is_some()),
            u8::from(self.first) + u8::from(self.blank),
            u8::from(self.left) + u8::from(self.right),
        )
    }
}

/// A part of a margin box's `content`.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Content {
    Text(String),
    /// `counter(page)`.
    Page,
    /// `counter(pages)`.
    Pages,
}

/// A margin box a page generates: its place in `MARGIN_BOXES`, its `content`, its other declarations as a style
/// attribute's text, and its vertical alignment as `justify-content` when it sets one.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct MarginBox {
    pub(crate) index: usize,
    pub(crate) content: Vec<Content>,
    pub(crate) style: String,
    pub(crate) justify: Option<&'static str>,
}

/// A page's box: its size and margins (top, right, bottom, left) in px, its page counter, the declarations its
/// margin boxes inherit and the margin boxes it generates.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PageSetup {
    pub(crate) width: f64,
    pub(crate) height: f64,
    pub(crate) margins: [f64; 4],
    /// `counter-reset: page <n>`: the page shows n and the pages after it count on from the page before it, as
    /// Chromium numbers them.
    pub(crate) reset: Option<i64>,
    /// What the page adds to the page counter: 1 unless `counter-increment` names `page`.
    pub(crate) increment: i64,
    /// The page context's inherited declarations (`font`, `color`), as a style attribute's text.
    pub(crate) context: String,
    pub(crate) boxes: Vec<MarginBox>,
}

/// The descriptors and properties the `@page` rules matching one page set, in cascade order.
#[derive(Default)]
struct Cascade {
    size: Option<(f64, f64)>,
    orientation: Option<bool>,
    margins: [f64; 4],
    reset: Option<i64>,
    increment: Option<i64>,
    context: Vec<(String, String)>,
    boxes: [Vec<(String, String)>; 16],
}

/// The `@page` rules of a document whose stylesheets are `css` (the text of its `<style>` elements, in order), one per
/// selector, in source order. A descriptor or a margin box property the renderer does not read, or a value it does
/// not, is an error naming it.
// shortcut: an `@page` rule inside a conditional rule (`@media screen { @page {...} }`) is read as if it applied, and
// `!important` is ignored; evaluate them if a document needs it.
pub(crate) fn page_rules(css: &str) -> Result<Vec<PageRule>, String> {
    let mut rules = Vec::new();
    let css = without_comments(css);
    let mut rest = css.as_str();
    while let Some(at) = find_ignoring_case(rest, "@page") {
        let after = rest.get(at + "@page".len()..).unwrap_or_default();
        // `@pagefoo` is another at-rule.
        if after.chars().next().is_some_and(|c| c.is_alphanumeric() || c == '-' || c == '_') {
            rest = after;
            continue;
        }
        let open = find_unquoted(after, &['{']).ok_or("an @page rule has no block")?;
        let selectors = after.get(..open).unwrap_or_default().trim();
        let body = after.get(open + 1..).unwrap_or_default();
        let close = block_end(body).ok_or("an @page rule's block is not closed")?;
        // The rule's declarations and margin boxes, each checked by applying it to a page of its own.
        let mut declarations = Vec::new();
        let mut boxes = Vec::new();
        let mut check = Cascade::default();
        let mut block = body.get(..close).unwrap_or_default();
        loop {
            block = block.trim_start_matches(|c: char| c.is_whitespace() || c == ';');
            if block.is_empty() {
                break;
            }
            if let Some(at_rule) = block.strip_prefix('@') {
                let open = find_unquoted(at_rule, &['{']).ok_or_else(|| format!("'@{}' in @page has no block", at_rule.trim()))?;
                let name = at_rule.get(..open).unwrap_or_default().trim().to_ascii_lowercase();
                let index = MARGIN_BOXES
                    .iter()
                    .position(|(n, ..)| *n == name)
                    .ok_or_else(|| format!("'@{name}' in @page is not a page-margin box (@top-left-corner ... @left-top) the WASM renderer draws"))?;
                let inner = at_rule.get(open + 1..).unwrap_or_default();
                let end = block_end(inner).ok_or_else(|| format!("the @{name} block in @page is not closed"))?;
                let mut own = Vec::new();
                for (property, value) in declarations_of(inner.get(..end).unwrap_or_default(), &format!("@{name}"))? {
                    let known = CONTEXT_PROPERTIES.contains(&property.as_str())
                        || BOX_PROPERTIES.contains(&property.as_str())
                        || property.starts_with("border")
                        || property.starts_with("padding-");
                    match property.as_str() {
                        "content" => {
                            content(&value).map_err(|e| format!("'content: {value}' in the page margin box '@{name}' {e}"))?;
                        }
                        "vertical-align" => {
                            justify(&value)
                                .ok_or_else(|| format!("'vertical-align: {value}' in the page margin box '@{name}' is not top, middle or bottom"))?;
                        }
                        _ if known => {}
                        _ => {
                            return Err(format!(
                                "CSS property '{property}' in the page margin box '@{name}' is not drawn by the WASM renderer: render this document with Puppeteer"
                            ));
                        }
                    }
                    own.push((property, value));
                }
                boxes.push((index, own));
                block = inner.get(end + 1..).unwrap_or_default();
                continue;
            }
            let end = find_unquoted(block, &[';']).unwrap_or(block.len());
            for (name, value) in declarations_of(block.get(..end).unwrap_or_default(), "@page")? {
                apply(&mut check, &name, &value)?;
                declarations.push((name, value));
            }
            block = block.get(end..).unwrap_or_default();
        }
        let list: Vec<&str> = if selectors.is_empty() { vec![""] } else { selectors.split(',').collect() };
        for text in list {
            let text = text.trim();
            // A page name, then its pseudo-classes: `wide:first`.
            let (name, pseudos) = text.split_at(text.find(':').unwrap_or(text.len()));
            let name = name.trim();
            if !name.is_empty() && !name.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_') {
                return Err(format!("'@page {text}': '{name}' is not a page name"));
            }
            let mut rule = PageRule {
                name: (!name.is_empty()).then(|| name.to_owned()),
                first: false,
                blank: false,
                left: false,
                right: false,
                declarations: declarations.clone(),
                boxes: boxes.clone(),
            };
            for pseudo in pseudos.split(':').skip(1) {
                match pseudo.trim().to_ascii_lowercase().as_str() {
                    "first" => rule.first = true,
                    "blank" => rule.blank = true,
                    "left" => rule.left = true,
                    "right" => rule.right = true,
                    _ => return Err(format!("'@page {text}': ':{}' is not a page selector", pseudo.trim())),
                }
            }
            rules.push(rule);
        }
        rest = body.get(close + 1..).unwrap_or_default();
    }
    Ok(rules)
}

/// The box of page `index` (from 0), of the page name `name` ("" for an unnamed page), the `rules` give: `fallback`
/// (px) unless one sets `size`, margins 0 (the Puppeteer renderer's) unless one sets them. The rules cascade by
/// specificity, then source order.
pub(crate) fn page_setup(rules: &[PageRule], fallback: (f64, f64), index: usize, name: &str) -> Result<PageSetup, String> {
    let mut matching: Vec<&PageRule> = rules.iter().filter(|r| r.matches(index, name)).collect();
    matching.sort_by_key(|r| r.specificity());
    let mut cascade = Cascade::default();
    for rule in matching {
        for (name, value) in &rule.declarations {
            apply(&mut cascade, name, value)?;
        }
        for (place, declarations) in &rule.boxes {
            if let Some(own) = cascade.boxes.get_mut(*place) {
                for (name, value) in declarations {
                    set(own, name, value);
                }
            }
        }
    }
    let (mut width, mut height) = cascade.size.unwrap_or(fallback);
    if let Some(landscape) = cascade.orientation
        && landscape != (width > height)
    {
        (width, height) = (height, width);
    }
    if width > MAX_PAGE_SIDE || height > MAX_PAGE_SIDE {
        return Err(format!(
            "the {}x{} px page is larger than a PDF page can be (200 in a side)",
            width.round(),
            height.round()
        ));
    }
    let margins = cascade.margins;
    if margins[1] + margins[3] >= width || margins[0] + margins[2] >= height {
        return Err(format!("the @page margins leave no room on the {}x{} px page", width.round(), height.round()));
    }
    let mut boxes = Vec::new();
    for (index, declarations) in cascade.boxes.iter().enumerate() {
        let mut parts = None;
        let mut justified = None;
        let mut style = String::new();
        for (name, value) in declarations {
            match name.as_str() {
                // Checked by `page_rules`.
                "content" => parts = content(value)?,
                "vertical-align" => justified = justify(value),
                _ => style += &format!("{name}:{value};"),
            }
        }
        // A box whose `content` is `none`, `normal` or unset is not generated.
        if let Some(content) = parts {
            boxes.push(MarginBox {
                index,
                content,
                style,
                justify: justified,
            });
        }
    }
    let mut context = String::new();
    for (name, value) in &cascade.context {
        context += &format!("{name}:{value};");
    }
    Ok(PageSetup {
        width,
        height,
        margins,
        reset: cascade.reset,
        increment: cascade.increment.unwrap_or(1),
        context,
        boxes,
    })
}

/// Sets `name` in `declarations` to `value`, last, so a shorthand set later overrides a longhand set earlier.
fn set(declarations: &mut Vec<(String, String)>, name: &str, value: &str) {
    declarations.retain(|(n, _)| n != name);
    declarations.push((name.to_owned(), value.to_owned()));
}

/// Applies the `@page` declaration `name: value` to `cascade`, or fails naming it when the renderer does not read it.
fn apply(cascade: &mut Cascade, name: &str, value: &str) -> Result<(), String> {
    let invalid = || format!("'{name}: {value}' in @page is not a value the WASM renderer reads");
    let words: Vec<&str> = value.split_whitespace().collect();
    match name {
        "size" => {
            let lower: Vec<String> = words.iter().map(|w| w.to_ascii_lowercase()).collect();
            let turn = |word: &str| match word {
                "portrait" => Some(false),
                "landscape" => Some(true),
                _ => None,
            };
            let (size, orientation) = match lower.iter().map(String::as_str).collect::<Vec<_>>()[..] {
                ["auto"] => (None, None),
                [word] if turn(word).is_some() => (None, turn(word)),
                [word] if paper(word).is_some() => (paper(word), None),
                [a, b] if paper(a).is_some() && turn(b).is_some() => (paper(a), turn(b)),
                [a, b] if paper(b).is_some() && turn(a).is_some() => (paper(b), turn(a)),
                [side] => {
                    let side = length(side).filter(|l| *l > 0.0).ok_or_else(invalid)?;
                    (Some((side, side)), None)
                }
                [w, h] => {
                    let (Some(w), Some(h)) = (length(w), length(h)) else { return Err(invalid()) };
                    if w <= 0.0 || h <= 0.0 {
                        return Err(invalid());
                    }
                    (Some((w, h)), None)
                }
                _ => return Err(invalid()),
            };
            cascade.size = size;
            cascade.orientation = orientation;
        }
        "margin" => {
            let lengths: Option<Vec<f64>> = words.iter().map(|w| length(w)).collect();
            cascade.margins = match lengths.ok_or_else(invalid)?[..] {
                [all] => [all; 4],
                [vertical, horizontal] => [vertical, horizontal, vertical, horizontal],
                [top, horizontal, bottom] => [top, horizontal, bottom, horizontal],
                [top, right, bottom, left] => [top, right, bottom, left],
                _ => return Err(invalid()),
            };
        }
        "margin-top" | "margin-right" | "margin-bottom" | "margin-left" => {
            let side = ["margin-top", "margin-right", "margin-bottom", "margin-left"]
                .iter()
                .position(|n| *n == name)
                .unwrap_or_default();
            let [one] = words[..] else { return Err(invalid()) };
            if let Some(margin) = cascade.margins.get_mut(side) {
                *margin = length(one).ok_or_else(invalid)?;
            }
        }
        "counter-reset" | "counter-increment" => {
            let reset = name == "counter-reset";
            let count = match words[..] {
                [none] if none.eq_ignore_ascii_case("none") => None,
                [page] if page.eq_ignore_ascii_case("page") => Some(i64::from(!reset)),
                [page, n] if page.eq_ignore_ascii_case("page") => Some(n.parse::<i64>().map_err(|_| invalid())?),
                _ => {
                    return Err(format!(
                        "'{name}: {value}' in @page is not drawn by the WASM renderer (the page counter only): render this document with Puppeteer"
                    ));
                }
            };
            if reset {
                cascade.reset = count;
            } else {
                cascade.increment = count;
            }
        }
        _ if CONTEXT_PROPERTIES.contains(&name) => set(&mut cascade.context, name, value),
        _ => {
            return Err(format!(
                "CSS property '{name}' in @page is not drawn by the WASM renderer (size, margin, the page counter, font and color): render this document with Puppeteer"
            ));
        }
    }
    Ok(())
}

/// The declarations of a block's text (`place` names the block for an error), names lower case, values trimmed of
/// `!important`.
fn declarations_of(block: &str, place: &str) -> Result<Vec<(String, String)>, String> {
    let mut out = Vec::new();
    let mut rest = block;
    while !rest.trim().is_empty() {
        let end = find_unquoted(rest, &[';']).unwrap_or(rest.len());
        let declaration = rest.get(..end).unwrap_or_default().trim();
        rest = rest.get(end + 1..).unwrap_or_default();
        if declaration.is_empty() {
            continue;
        }
        let Some((name, value)) = declaration.split_once(':') else {
            return Err(format!("'{declaration}' in {place} is not a declaration"));
        };
        let value = value.trim();
        let cut = value.len().saturating_sub("!important".len());
        let important = value.get(cut..).is_some_and(|t| t.eq_ignore_ascii_case("!important"));
        let value = if important { value.get(..cut).unwrap_or(value).trim() } else { value };
        out.push((name.trim().to_ascii_lowercase(), value.to_owned()));
    }
    Ok(out)
}

/// A margin box's `content`: its parts, or `None` for `none` and `normal` (no box). The error says what it reads.
fn content(value: &str) -> Result<Option<Vec<Content>>, String> {
    if value.eq_ignore_ascii_case("none") || value.eq_ignore_ascii_case("normal") {
        return Ok(None);
    }
    let unread = "is not drawn by the WASM renderer (strings, counter(page) and counter(pages)): render this document with Puppeteer";
    let mut parts = Vec::new();
    let mut rest = value.trim_start();
    while !rest.is_empty() {
        if let Some(quote) = rest.chars().next().filter(|c| *c == '"' || *c == '\'') {
            // A string: up to its closing quote, backslash escapes resolved (CSS Syntax 3 §4.3.7).
            let mut text = String::new();
            let mut chars = rest.char_indices().skip(1).peekable();
            let mut end = None;
            while let Some((at, c)) = chars.next() {
                if c == quote {
                    end = Some(at + c.len_utf8());
                    break;
                }
                if c != '\\' {
                    text.push(c);
                    continue;
                }
                let mut hex = String::new();
                while hex.len() < 6
                    && let Some(&(_, d)) = chars.peek()
                    && d.is_ascii_hexdigit()
                {
                    hex.push(d);
                    chars.next();
                }
                if hex.is_empty() {
                    // An escaped newline is no character; any other escaped character is itself.
                    if let Some((_, next)) = chars.next()
                        && next != '\n'
                    {
                        text.push(next);
                    }
                    continue;
                }
                if chars.peek().is_some_and(|&(_, w)| w == ' ') {
                    chars.next();
                }
                text.push(u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32).unwrap_or('\u{fffd}'));
            }
            let end = end.ok_or("has a string that is not closed")?;
            parts.push(Content::Text(text));
            rest = rest.get(end..).unwrap_or_default().trim_start();
            continue;
        }
        let call = rest.get(..8).is_some_and(|head| head.eq_ignore_ascii_case("counter("));
        let close = rest.find(')').filter(|_| call).ok_or(unread)?;
        let arguments: Vec<String> = rest
            .get(8..close)
            .unwrap_or_default()
            .split(',')
            .map(|a| a.trim().to_ascii_lowercase())
            .collect();
        parts.push(match arguments.iter().map(String::as_str).collect::<Vec<_>>()[..] {
            ["page"] | ["page", "decimal"] => Content::Page,
            ["pages"] | ["pages", "decimal"] => Content::Pages,
            _ => return Err(unread.to_owned()),
        });
        rest = rest.get(close + 1..).unwrap_or_default().trim_start();
    }
    Ok(Some(parts))
}

/// A margin box's `vertical-align` as the `justify-content` of a flex column.
fn justify(value: &str) -> Option<&'static str> {
    match value.to_ascii_lowercase().as_str() {
        "top" => Some("flex-start"),
        "middle" => Some("center"),
        "bottom" => Some("flex-end"),
        _ => None,
    }
}

/// Where the first of `targets` outside a CSS string is in `css`.
fn find_unquoted(css: &str, targets: &[char]) -> Option<usize> {
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for (at, c) in css.char_indices() {
        if escaped {
            escaped = false;
        } else if c == '\\' {
            escaped = true;
        } else if let Some(q) = quote {
            if c == q {
                quote = None;
            }
        } else if c == '"' || c == '\'' {
            quote = Some(c);
        } else if targets.contains(&c) {
            return Some(at);
        }
    }
    None
}

/// Where the block whose text starts `body` (after its `{`) closes: its `}`, nested blocks and strings skipped.
fn block_end(body: &str) -> Option<usize> {
    let mut depth = 0usize;
    let mut at = 0;
    loop {
        let found = at + find_unquoted(body.get(at..)?, &['{', '}'])?;
        if body.get(found..)?.starts_with('{') {
            depth += 1;
        } else if depth == 0 {
            return Some(found);
        } else {
            depth -= 1;
        }
        at = found + 1;
    }
}
/// `css` without its comments.
fn without_comments(css: &str) -> String {
    let mut out = String::with_capacity(css.len());
    let mut rest = css;
    while let Some(start) = rest.find("/*") {
        out += rest.get(..start).unwrap_or_default();
        rest = rest
            .get(start + 2..)
            .and_then(|after| after.find("*/").and_then(|end| after.get(end + 2..)))
            .unwrap_or_default();
    }
    out + rest
}

/// Where `needle` (ASCII, lower case) first occurs in `haystack`, ignoring ASCII case.
fn find_ignoring_case(haystack: &str, needle: &str) -> Option<usize> {
    haystack
        .char_indices()
        .map(|(at, _)| at)
        .find(|&at| haystack.get(at..at + needle.len()).is_some_and(|s| s.eq_ignore_ascii_case(needle)))
}

/// A CSS absolute length (`0` alone too) in px.
fn length(word: &str) -> Option<f64> {
    let word = word.to_ascii_lowercase();
    if word == "0" {
        return Some(0.0);
    }
    let units = [
        ("px", 1.0),
        ("in", PX_PER_IN),
        ("cm", PX_PER_CM),
        ("mm", PX_PER_CM / 10.0),
        ("q", PX_PER_CM / 40.0),
        ("pt", PX_PER_PT),
        ("pc", PX_PER_PT * 12.0),
    ];
    let (number, per) = units.iter().find_map(|(unit, per)| word.strip_suffix(unit).map(|number| (number, *per)))?;
    let value: f64 = number.parse().ok()?;
    value.is_finite().then_some(value * per)
}

/// The portrait size of a CSS Paged Media 3 page-size keyword, in px.
fn paper(word: &str) -> Option<(f64, f64)> {
    let mm = |w: f64, h: f64| Some((w * PX_PER_CM / 10.0, h * PX_PER_CM / 10.0));
    let inches = |w: f64, h: f64| Some((w * PX_PER_IN, h * PX_PER_IN));
    match word {
        "a5" => mm(148.0, 210.0),
        "a4" => mm(210.0, 297.0),
        "a3" => mm(297.0, 420.0),
        "b5" => mm(176.0, 250.0),
        "b4" => mm(250.0, 353.0),
        "jis-b5" => mm(182.0, 257.0),
        "jis-b4" => mm(257.0, 364.0),
        "letter" => inches(8.5, 11.0),
        "legal" => inches(8.5, 14.0),
        "ledger" => inches(11.0, 17.0),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::{Content, MarginBox, PageSetup, names_viewport_unit, page_rules, page_setup, rename_break_properties};

    const LETTER: (f64, f64) = (816.0, 1056.0);

    /// Page `index`'s box under `css`.
    fn page(css: &str, index: usize) -> Result<PageSetup, String> {
        page_setup(&page_rules(css)?, LETTER, index, "")
    }

    /// The first page's size and margins under `css`.
    fn setup(css: &str) -> Result<(f64, f64, [f64; 4]), String> {
        page(css, 0).map(|p| (p.width, p.height, p.margins))
    }

    #[test]
    fn renames_fragmentation_properties_where_declarations_start() {
        assert_eq!(
            rename_break_properties("p { Break-Before: page; color: red } h1{page-break-after :always}").as_deref(),
            Some("p { --pdflapas-break-before: page; color: red } h1{--pdflapas-break-after :always}")
        );
        assert_eq!(
            rename_break_properties("orphans:3;/* x */ widows: 4").as_deref(),
            Some("--pdflapas-orphans:3;/* x */ --pdflapas-widows: 4")
        );
        // A selector, a value or a longer name is left as it is.
        assert_eq!(rename_break_properties(".break-before:hover { --x-break-after: 1; content: 'widows:' }"), None);
        assert_eq!(rename_break_properties("color: red"), None);
    }

    #[test]
    fn finds_viewport_units_as_puppeteer_does() {
        for named in ["height: 50vh", "width:10VW;", "1svmin", "2dvb)", "3lvmax"] {
            assert!(names_viewport_unit(named.as_bytes()), "{named}");
        }
        for not in [
            "height: 50px",
            "vh",
            "1vwide",
            "2v",
            "3vmi",
            "x-vw: 1",
            "4vh_",
            "url(data:font/ttf;BASE64,PD29sE8dvb/lvb2)",
        ] {
            assert!(!names_viewport_unit(not.as_bytes()), "{not}");
        }
        // The payload ends at its first character outside the base64 alphabet; a unit after it still counts.
        assert!(names_viewport_unit(b"url(data:image/png;base64,AAA8dvb=) 5vh"));
    }

    #[test]
    fn reads_the_page_size_and_margins() {
        let px = |inches: f64| inches * 96.0;
        assert_eq!(setup("").unwrap(), (816.0, 1056.0, [0.0; 4]));
        assert_eq!(setup("@page { size: 4in 3in }").unwrap(), (px(4.0), px(3.0), [0.0; 4]));
        let (width, height, margins) = setup("@page { size: A4 landscape; margin: 1in 10mm !important }").unwrap();
        assert!((width - 1122.52).abs() < 0.01 && (height - 793.7).abs() < 0.01, "{width} {height}");
        assert!((margins[1] - 37.795).abs() < 0.001 && margins[0] == 96.0, "{margins:?}");
        assert_eq!(setup("@page { size: landscape }").unwrap().0, 1056.0);
        assert_eq!(setup("@page { size: 5in }").unwrap().1, px(5.0));
        // Later rules win, a descriptor at a time.
        let both = setup("@page { size: letter; margin: 10px } /* @page :first { } */ @page { margin-left: 20px }").unwrap();
        assert_eq!(both.2, [10.0, 10.0, 10.0, 20.0]);
        assert_eq!(setup("@page{size:A5 portrait}").unwrap().0.round(), 559.0);
    }

    #[test]
    fn cascades_first_over_left_and_right_over_the_plain_rule() {
        let css = "@page :first { margin-top: 30px } @page :left { margin-top: 20px; margin-left: 5px } @page :right { margin-top: 10px } @page { margin: 1px; size: 4in 3in }";
        let tops: Vec<f64> = (0..4).map(|i| page(css, i).unwrap().margins[0]).collect();
        // The first page is a right page; :first wins over :right whatever the order, :right over the plain rule.
        assert_eq!(tops, [30.0, 20.0, 10.0, 20.0]);
        assert_eq!(page(css, 1).unwrap().margins, [20.0, 1.0, 1.0, 5.0]);
        assert_eq!((page(css, 2).unwrap().width, page(css, 2).unwrap().margins[3]), (384.0, 1.0));
        // A size per selector, a selector list, and :blank, which no page is.
        let sizes = "@page :first { size: 5in 3in } @page :left, :right { size: 3in } @page :blank { size: 1in }";
        let widths: Vec<f64> = (0..3).map(|i| page(sizes, i).unwrap().width).collect();
        assert_eq!(widths, [480.0, 288.0, 288.0]);
        // Same specificity: the later rule wins.
        assert_eq!(
            page("@page :first:right { margin: 9px } @page :first { margin: 8px }", 0).unwrap().margins[0],
            9.0
        );
        assert_eq!(page("@page :left:right { margin: 9px }", 0).unwrap().margins[0], 0.0);
    }

    #[test]
    fn cascades_named_pages_over_first_left_and_right() {
        let css = "@page { size: 4in 3in; margin: 1px } @page wide { size: 6in 3in } @page wide:first { margin-top: 80px } @page :first { margin-left: 70px } @page wide:right { margin-left: 50px } @page Wide { size: 1in }";
        let named = |index: usize, name: &str| page_setup(&page_rules(css).unwrap(), LETTER, index, name).unwrap();
        // As Chromium cascades them: the name before :first, :first before :right; names match by case.
        assert_eq!((named(0, "wide").width, named(0, "wide").margins), (576.0, [80.0, 1.0, 1.0, 50.0]));
        assert_eq!(named(1, "wide").margins, [1.0; 4]);
        assert_eq!(named(2, "wide").margins, [1.0, 1.0, 1.0, 50.0]);
        assert_eq!((named(0, "").width, named(0, "").margins[3]), (384.0, 70.0));
        assert_eq!((named(1, "other").width, named(1, "Wide").width), (384.0, 96.0));
        // `size: landscape` alone turns the fallback size, as in Chromium.
        let turned = page_setup(
            &page_rules("@page { size: 4in 3in } @page land { size: landscape }").unwrap(),
            LETTER,
            0,
            "land",
        )
        .unwrap();
        assert_eq!((turned.width, turned.height), (1056.0, 816.0));
    }

    #[test]
    fn reads_margin_boxes_and_the_page_counter() {
        let css = r#"@page { size: 4in 3in; margin: 40px; font: 10px Arial; color: red;
            @top-center { content: "Page " counter(page) ' of ' counter(pages, decimal); color: blue; vertical-align: top }
            @bottom-left { content: '\'a;b}\41 \
c' }
            @bottom-right { content: none }
        }
        @page :first { counter-reset: page 9; @top-center { content: normal } @bottom-right { content: "" } }
        @page :left { counter-increment: page 2 }"#;
        let first = page(css, 0).unwrap();
        assert_eq!((first.reset, first.increment), (Some(9), 1));
        assert_eq!(first.context, "font:10px Arial;color:red;");
        assert_eq!(
            first.boxes,
            [
                MarginBox {
                    index: 9,
                    content: vec![Content::Text(String::new())],
                    style: String::new(),
                    justify: None,
                },
                MarginBox {
                    index: 11,
                    content: vec![Content::Text("'a;b}Ac".into())],
                    style: String::new(),
                    justify: None,
                },
            ]
        );
        let second = page(css, 1).unwrap();
        assert_eq!((second.reset, second.increment), (None, 2));
        assert_eq!(
            second.boxes.first(),
            Some(&MarginBox {
                index: 2,
                content: vec![Content::Text("Page ".into()), Content::Page, Content::Text(" of ".into()), Content::Pages],
                style: "color:blue;".into(),
                justify: Some("flex-start"),
            })
        );
        assert_eq!(page("@page { counter-increment: none }", 0).unwrap().increment, 1);
        assert_eq!(page("@page { counter-reset: page }", 0).unwrap().reset, Some(0));
    }

    #[test]
    fn refuses_what_it_does_not_read() {
        for (css, error) in [
            ("@page wide.x { size: landscape }", "'wide.x' is not a page name"),
            ("@page :nth(2) { margin: 0 }", "':nth(2)' is not a page selector"),
            ("@page { @footnote { content: 'x' } }", "'@footnote' in @page is not a page-margin box"),
            (
                "@page { @top-center { content: attr(title) } }",
                "'content: attr(title)' in the page margin box '@top-center' is not drawn",
            ),
            ("@page { @top-center { content: counter(chapter) } }", "'content: counter(chapter)'"),
            (
                "@page { @top-center { width: 10px } }",
                "CSS property 'width' in the page margin box '@top-center'",
            ),
            ("@page { @top-center { vertical-align: baseline } }", "'vertical-align: baseline'"),
            ("@page { counter-reset: chapter }", "'counter-reset: chapter' in @page is not drawn"),
            ("@page { background: red }", "CSS property 'background' in @page"),
            ("@page { size: 4in landscape }", "'size: 4in landscape'"),
            ("@page { margin: 5% }", "'margin: 5%'"),
            ("@page { size: 1in; margin: 0.5in }", "the @page margins leave no room"),
            ("@page { size: 300in 1in }", "larger than a PDF page can be"),
            ("@page { margin: 0 ", "an @page rule's block is not closed"),
        ] {
            let got = page(css, 0).unwrap_err();
            assert!(got.contains(error), "{css}: {got}");
        }
        // A rule no page matches is checked too.
        assert!(page("@page :left { size: 300in 1in }", 0).is_ok());
        assert!(page("@page :left { color: red; float: left }", 0).is_err());
    }
}
