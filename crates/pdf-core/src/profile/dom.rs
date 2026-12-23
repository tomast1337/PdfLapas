//! The element tree of a profile document: a small strict tokenizer for the markup `toHtml()`
//! serializes (`outerHTML`), not a general HTML parser.
//!
//! It accepts what the HTML serializer writes and fails on anything a browser would have to repair:
//! end tags must close the open element, every element is closed, `/>` only ends void and SVG
//! elements, attributes are not repeated and character references are the ones the serializer
//! emits plus numeric ones. Text and attribute values stay borrowed and undecoded until a reader
//! asks for them, so opaque subtrees (charts, components) are only scanned for their end.

use std::borrow::Cow;

/// Attribute names and raw (undecoded) values, in source order.
type Attrs<'a> = Vec<(&'a str, &'a str)>;

/// HTML elements without content or end tag.
const VOID_ELEMENTS: [&str; 13] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr",
];
/// Elements whose content is text up to their end tag (raw text and escapable raw text). Not `<noscript>`: Blitz
/// parses with scripting off, so html5ever builds its content as elements (#1134).
const RAW_TEXT_ELEMENTS: [&str; 8] = ["style", "script", "textarea", "title", "xmp", "iframe", "noembed", "noframes"];
/// Longest character reference name read before the `;` (`&#x10FFFF;` is 9 bytes after `&`).
const MAX_REFERENCE_LEN: usize = 10;
/// Deepest element nesting a parse reads: `MAX_ELEMENT_DEPTH` in `packages/model/src/elementDepth.ts`,
/// so every backend refuses the same HTML (`tests/wasm.test.ts` keeps the two equal).
pub(crate) const MAX_ELEMENT_DEPTH: usize = 256;

/// Why `parse` refused its input.
#[derive(Debug)]
pub(crate) enum DomError {
    /// Elements nest deeper than `MAX_ELEMENT_DEPTH`.
    TooDeep,
    Malformed(String),
}

impl From<String> for DomError {
    fn from(message: String) -> Self {
        DomError::Malformed(message)
    }
}

impl std::fmt::Display for DomError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            // The text the TypeScript parses throw (`completeProfileHtml`, PDFKit).
            DomError::TooDeep => write!(f, "elements nest deeper than {MAX_ELEMENT_DEPTH} levels (toHtml() nests about a dozen)"),
            DomError::Malformed(message) => f.write_str(message),
        }
    }
}

pub(crate) struct Element<'a> {
    pub(crate) name: &'a str,
    /// Names and raw (undecoded) values, in source order.
    attrs: Attrs<'a>,
    pub(crate) children: Vec<Node>,
    /// The element's markup in the input, from its start tag to its end tag (`Dom::outer_html`).
    outer: std::ops::Range<usize>,
}

#[derive(Clone, Copy)]
pub(crate) enum Node {
    /// Index into `Dom::elements`.
    Element(usize),
    /// Index into `Dom::texts`.
    Text(usize),
}

/// The parsed document. `children` are the top-level nodes (the doctype is dropped).
pub(crate) struct Dom<'a> {
    html: &'a str,
    elements: Vec<Element<'a>>,
    texts: Vec<&'a str>,
    pub(crate) children: Vec<Node>,
}

impl<'a> Element<'a> {
    pub(crate) fn attrs(&self) -> impl Iterator<Item = &'a str> + '_ {
        self.attrs.iter().map(|(name, _)| *name)
    }

    /// The decoded value of attribute `name`.
    pub(crate) fn attr(&self, name: &str) -> Result<Option<Cow<'a, str>>, String> {
        self.attrs
            .iter()
            .find(|(n, _)| *n == name)
            .map(|(_, raw)| decode(raw).map_err(|e| format!("attribute '{name}': {e}")))
            .transpose()
    }

    pub(crate) fn has_attr(&self, name: &str) -> bool {
        self.attrs.iter().any(|(n, _)| *n == name)
    }

    /// Whether the `class` attribute lists `class`.
    pub(crate) fn has_class(&self, class: &str) -> bool {
        self.attrs
            .iter()
            .find(|(n, _)| *n == "class")
            .is_some_and(|(_, value)| value.split_ascii_whitespace().any(|c| c == class))
    }
}

impl<'a> Dom<'a> {
    pub(crate) fn element(&self, id: usize) -> Result<&Element<'a>, String> {
        self.elements.get(id).ok_or_else(|| format!("internal: no element #{id}"))
    }

    /// The markup of `element` as the input has it, start tag to end tag: a component's host, which Blitz lays out.
    pub(crate) fn outer_html(&self, element: &Element<'a>) -> Result<&'a str, String> {
        self.html.get(element.outer.clone()).ok_or_else(|| "internal: element source range".into())
    }

    /// The raw text of a text node.
    pub(crate) fn raw_text(&self, id: usize) -> Result<&'a str, String> {
        self.texts.get(id).copied().ok_or_else(|| format!("internal: no text #{id}"))
    }

    /// The element children of `nodes`; whitespace-only text between them is formatting and is
    /// skipped, any other text is an error.
    pub(crate) fn elements_of(&self, nodes: &[Node]) -> Result<Vec<&Element<'a>>, String> {
        let mut out = Vec::with_capacity(nodes.len());
        for node in nodes {
            match *node {
                Node::Element(id) => out.push(self.element(id)?),
                Node::Text(id) => {
                    let text = self.raw_text(id)?;
                    if !text.trim_ascii().is_empty() {
                        return Err(format!("unexpected text '{}'", preview(text)));
                    }
                }
            }
        }
        Ok(out)
    }

    /// The decoded text of an element that holds only text.
    pub(crate) fn text_of(&self, element: &Element<'a>) -> Result<String, String> {
        let mut out = String::new();
        for node in &element.children {
            match *node {
                Node::Text(id) => out += &decode(self.raw_text(id)?)?,
                Node::Element(id) => return Err(format!("unexpected <{}> inside <{}>", self.element(id)?.name, element.name)),
            }
        }
        Ok(out)
    }
}

/// The first characters of `text`, for error messages.
pub(crate) fn preview(text: &str) -> String {
    const PREVIEW_CHARS: usize = 40;
    let mut chars = text.chars();
    let head: String = chars.by_ref().take(PREVIEW_CHARS).collect();
    if chars.next().is_some() { format!("{head}…") } else { head }
}

/// Decodes the character references the HTML serializer writes (`&amp;`, `&lt;`, `&gt;`, `&quot;`,
/// `&nbsp;`), `&apos;` and numeric ones. Any other `&` is an error.
pub(crate) fn decode(raw: &str) -> Result<Cow<'_, str>, String> {
    let Some(first) = raw.find('&') else { return Ok(Cow::Borrowed(raw)) };
    let (head, mut rest) = raw.split_at_checked(first).ok_or("internal: reference offset")?;
    let mut out = String::with_capacity(raw.len());
    out += head;
    while let Some(after) = rest.strip_prefix('&') {
        // By byte: the window can end inside a character after the reference ("&nbsp;b" then U+2009).
        let end = after
            .bytes()
            .take(MAX_REFERENCE_LEN + 1)
            .position(|b| b == b';')
            .ok_or_else(|| format!("unterminated character reference '&{}'", preview(after)))?;
        let (name, tail) = after.split_at_checked(end).ok_or("internal: reference end")?;
        out.push(reference(name)?);
        rest = tail.strip_prefix(';').ok_or("internal: reference ';'")?;
        let next = rest.find('&').unwrap_or(rest.len());
        let (text, tail) = rest.split_at_checked(next).ok_or("internal: reference offset")?;
        out += text;
        rest = tail;
    }
    Ok(Cow::Owned(out))
}

fn reference(name: &str) -> Result<char, String> {
    let code = match name {
        "amp" => return Ok('&'),
        "lt" => return Ok('<'),
        "gt" => return Ok('>'),
        "quot" => return Ok('"'),
        "apos" => return Ok('\''),
        "nbsp" => return Ok('\u{a0}'),
        _ => match name.strip_prefix('#') {
            Some(hex) if hex.starts_with(['x', 'X']) => hex.get(1..).and_then(|h| u32::from_str_radix(h, 16).ok()),
            Some(decimal) => decimal.parse::<u32>().ok(),
            None => None,
        },
    };
    code.filter(|c| *c != 0)
        .and_then(char::from_u32)
        .ok_or_else(|| format!("unknown character reference '&{name};'"))
}

/// Walks the input once; `rest` is what is left to read.
struct Tokenizer<'a> {
    input: &'a str,
    rest: &'a str,
}

impl<'a> Tokenizer<'a> {
    fn error(&self, message: impl std::fmt::Display) -> String {
        format!("malformed HTML at byte {}: {message}", self.input.len() - self.rest.len())
    }

    /// Splits off the first `len` bytes of `rest`.
    fn take(&mut self, len: usize) -> Result<&'a str, String> {
        let (head, tail) = self.rest.split_at_checked(len).ok_or_else(|| self.error("split inside a character"))?;
        self.rest = tail;
        Ok(head)
    }

    fn take_while(&mut self, keep: impl Fn(char) -> bool) -> Result<&'a str, String> {
        let len = self.rest.find(|c: char| !keep(c)).unwrap_or(self.rest.len());
        self.take(len)
    }

    fn eat(&mut self, prefix: &str) -> bool {
        match self.rest.strip_prefix(prefix) {
            Some(tail) => {
                self.rest = tail;
                true
            }
            None => false,
        }
    }

    fn expect(&mut self, prefix: &str) -> Result<(), String> {
        if self.eat(prefix) {
            Ok(())
        } else {
            Err(self.error(format!("expected '{prefix}'")))
        }
    }

    /// Reads up to `end` and past it.
    fn until(&mut self, end: &str, what: &str) -> Result<&'a str, String> {
        let at = self.rest.find(end).ok_or_else(|| self.error(format!("unterminated {what}")))?;
        let body = self.take(at)?;
        self.take(end.len())?;
        Ok(body)
    }

    fn skip_space(&mut self) -> Result<(), String> {
        self.take_while(|c| c.is_ascii_whitespace()).map(drop)
    }

    fn name(&mut self, what: &str) -> Result<&'a str, String> {
        let name = self.take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':' | '.'))?;
        if name.is_empty() {
            Err(self.error(format!("expected {what} name")))
        } else {
            Ok(name)
        }
    }

    /// The attributes of a start tag and whether it ended with `/>`.
    fn attributes(&mut self) -> Result<(Attrs<'a>, bool), String> {
        let mut attrs: Attrs<'a> = Vec::new();
        loop {
            self.skip_space()?;
            if self.eat(">") {
                return Ok((attrs, false));
            }
            if self.eat("/>") {
                return Ok((attrs, true));
            }
            let name = self.name("attribute")?;
            let value = if self.eat("=") {
                if self.eat("\"") {
                    self.until("\"", "attribute value")?
                } else if self.eat("'") {
                    self.until("'", "attribute value")?
                } else {
                    let value = self.take_while(|c| !c.is_ascii_whitespace() && !matches!(c, '>' | '"' | '\'' | '<' | '=' | '`'))?;
                    if value.is_empty() {
                        return Err(self.error(format!("attribute '{name}' has no value")));
                    }
                    value
                }
            } else {
                ""
            };
            if attrs.iter().any(|(n, _)| n.eq_ignore_ascii_case(name)) {
                return Err(self.error(format!("repeated attribute '{name}'")));
            }
            attrs.push((name, value));
        }
    }

    /// Reads raw text up to `</name` (any case), leaving `rest` on that end tag.
    fn raw_text(&mut self, name: &str) -> Result<&'a str, String> {
        let at = self
            .rest
            .match_indices("</")
            .find(|(i, _)| {
                self.rest
                    .get(i + 2..i + 2 + name.len())
                    .is_some_and(|candidate| candidate.eq_ignore_ascii_case(name))
            })
            .map(|(i, _)| i)
            .ok_or_else(|| self.error(format!("<{name}> is not closed")))?;
        self.take(at)
    }
}

/// Parses `html` into its element tree. Its top-level elements are at depth 1.
pub(crate) fn parse(html: &str) -> Result<Dom<'_>, DomError> {
    let mut t = Tokenizer { input: html, rest: html };
    let mut dom = Dom {
        html,
        elements: Vec::new(),
        texts: Vec::new(),
        children: Vec::new(),
    };
    // Open elements, innermost last.
    let mut open: Vec<usize> = Vec::new();
    // How many open elements are `svg` or `math`: `/>` closes any element inside one, and no element in one holds raw
    // text, as in foreign content.
    let mut svg_depth = 0usize;
    let foreign = |name: &str| name.eq_ignore_ascii_case("svg") || name.eq_ignore_ascii_case("math");
    // How many open elements are HTML `<template>`s: parse5 puts a template's content in a fragment
    // below it, one level more, and the TypeScript depth check counts it.
    let mut templates = 0usize;
    let mut doctype_allowed = true;
    while !t.rest.is_empty() {
        let text_len = t.rest.find('<').unwrap_or(t.rest.len());
        if text_len > 0 {
            let text = t.take(text_len)?;
            let node = Node::Text(dom.texts.len());
            push(&mut dom, &open, node)?;
            dom.texts.push(text);
            doctype_allowed = false;
            continue;
        }
        if t.eat("<!--") {
            // As html5ever reads it (#1110): `<!-->` and `<!--->` end at once, else the first `-->` or `--!>` does.
            if !t.eat(">") && !t.eat("->") {
                // Each `--` in turn, overlapping (`--->`): linear however many comments follow.
                let mut end = t.rest.find("--");
                while let Some(i) = end {
                    let after = t.rest.get(i + 2..).unwrap_or_default();
                    if after.starts_with('>') || after.starts_with("!>") {
                        break;
                    }
                    end = t.rest.get(i + 1..).and_then(|rest| rest.find("--")).map(|j| i + 1 + j);
                }
                t.take(end.ok_or_else(|| t.error("unterminated comment"))?)?;
                if !t.eat("-->") {
                    t.expect("--!>")?;
                }
            }
        } else if t.rest.get(..2) == Some("<!") {
            let doctype = t.until(">", "doctype")?;
            if !doctype_allowed || !doctype.eq_ignore_ascii_case("<!DOCTYPE html") {
                return Err(t.error(format!("unexpected '{}>'", preview(doctype))).into());
            }
        } else if t.eat("</") {
            let name = t.name("end tag")?;
            t.skip_space()?;
            t.expect(">")?;
            let id = open.pop().ok_or_else(|| t.error(format!("</{name}> closes nothing")))?;
            let end = html.len() - t.rest.len();
            let element = dom.elements.get_mut(id).ok_or_else(|| format!("internal: no element #{id}"))?;
            element.outer.end = end;
            let element = &*element;
            if !element.name.eq_ignore_ascii_case(name) {
                return Err(t.error(format!("</{name}> closes <{}>", element.name)).into());
            }
            if foreign(element.name) {
                svg_depth = svg_depth.saturating_sub(1);
            }
            // Strict nesting closes a template opened outside an <svg> while no <svg> is open.
            if svg_depth == 0 && element.name.eq_ignore_ascii_case("template") {
                templates = templates.saturating_sub(1);
            }
        } else {
            let start = html.len() - t.rest.len();
            t.expect("<")?;
            let name = t.name("tag")?;
            let (attrs, self_closing) = t.attributes()?;
            if open.len() + templates >= MAX_ELEMENT_DEPTH {
                return Err(DomError::TooDeep);
            }
            let id = dom.elements.len();
            push(&mut dom, &open, Node::Element(id))?;
            let end = html.len() - t.rest.len();
            dom.elements.push(Element {
                name,
                attrs,
                children: Vec::new(),
                outer: start..end,
            });
            let void = VOID_ELEMENTS.iter().any(|v| v.eq_ignore_ascii_case(name));
            if self_closing && !void && svg_depth == 0 && !foreign(name) {
                return Err(t.error(format!("<{name}/>: only void and SVG elements may close themselves")).into());
            }
            if void || self_closing {
                // Nothing to open.
            } else if RAW_TEXT_ELEMENTS.iter().any(|r| r.eq_ignore_ascii_case(name)) && svg_depth == 0 {
                let text = t.raw_text(name)?;
                if let Some(element) = dom.elements.get_mut(id) {
                    element.children.push(Node::Text(dom.texts.len()));
                }
                dom.texts.push(text);
                open.push(id);
            } else {
                if foreign(name) {
                    svg_depth += 1;
                } else if svg_depth == 0 && name.eq_ignore_ascii_case("template") {
                    templates += 1;
                }
                open.push(id);
            }
        }
        doctype_allowed = false;
    }
    match open.last() {
        Some(id) => Err(t.error(format!("<{}> is not closed", dom.element(*id)?.name)).into()),
        None => Ok(dom),
    }
}

/// Appends `node` to the innermost open element, or to the document.
fn push(dom: &mut Dom<'_>, open: &[usize], node: Node) -> Result<(), String> {
    match open.last() {
        Some(id) => dom
            .elements
            .get_mut(*id)
            .map(|parent| parent.children.push(node))
            .ok_or_else(|| format!("internal: no element #{id}")),
        None => {
            dom.children.push(node);
            Ok(())
        }
    }
}

/// Start tags html5ever's "in body" mode treats in ways `nests_too_deep` does not follow: tables, forms, scope markers,
/// select, ruby, foreign content, templates, framesets and `<plaintext>`.
const UNFOLLOWED: [&str; 18] = [
    "applet",
    "button",
    "form",
    "frameset",
    "marquee",
    "math",
    "object",
    "optgroup",
    "option",
    "plaintext",
    "rb",
    "rp",
    "rt",
    "rtc",
    "select",
    "svg",
    "table",
    "template",
];
/// Start tags the "in head" mode takes before the body starts; any other start tag starts it.
const HEAD_TAGS: [&str; 13] = [
    "base", "basefont", "bgsound", "head", "html", "link", "meta", "noframes", "noscript", "script", "style", "template", "title",
];
/// Start tags that close an open `<p>` and are then inserted (html5ever 0.40's "in body" rules).
const P_CLOSERS: [&str; 27] = [
    "address",
    "article",
    "aside",
    "blockquote",
    "center",
    "details",
    "dialog",
    "dir",
    "div",
    "dl",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "header",
    "hgroup",
    "listing",
    "main",
    "menu",
    "nav",
    "ol",
    "p",
    "pre",
    "search",
    "section",
    "summary",
    "ul",
];
/// Start tags that add nothing to the open elements: void elements, and those "in body" ignores.
const LEAVES: [&str; 30] = [
    "area", "base", "basefont", "bgsound", "body", "br", "caption", "col", "colgroup", "embed", "frame", "head", "hr", "html", "image", "img", "input",
    "keygen", "link", "meta", "param", "source", "tbody", "td", "tfoot", "th", "thead", "tr", "track", "wbr",
];
const HEADINGS: [&str; 6] = ["h1", "h2", "h3", "h4", "h5", "h6"];
/// Formatting elements: the adoption agency moves elements when one closes past a special element.
const FORMATTING: [&str; 14] = ["a", "b", "big", "code", "em", "font", "i", "nobr", "s", "small", "strike", "strong", "tt", "u"];
/// html5ever's special elements (`special_tag`), where a generic end tag and a list item stop looking.
const SPECIAL: [&str; 82] = [
    "address",
    "applet",
    "area",
    "article",
    "aside",
    "base",
    "basefont",
    "bgsound",
    "blockquote",
    "body",
    "br",
    "button",
    "caption",
    "center",
    "col",
    "colgroup",
    "dd",
    "details",
    "dir",
    "div",
    "dl",
    "dt",
    "embed",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "frame",
    "frameset",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "head",
    "header",
    "hgroup",
    "hr",
    "html",
    "iframe",
    "img",
    "input",
    "isindex",
    "li",
    "link",
    "listing",
    "main",
    "marquee",
    "menu",
    "meta",
    "nav",
    "noembed",
    "noframes",
    "noscript",
    "object",
    "ol",
    "p",
    "param",
    "plaintext",
    "pre",
    "script",
    "section",
    "select",
    "source",
    "style",
    "summary",
    "table",
    "tbody",
    "td",
    "template",
    "textarea",
    "tfoot",
    "th",
    "thead",
    "title",
    "tr",
    "track",
    "ul",
    "wbr",
    "xmp",
];

/// Whether the elements of `html` nest deeper than `MAX_ELEMENT_DEPTH` in the DOM html5ever builds, counted by
/// following its tree construction exactly for the tags of ordinary documents, so html5ever is not handed a deep
/// document it builds in quadratic time (#1030). `None` for a document with a tag it does not follow, or where the
/// adoption agency would move elements: it never counts more than html5ever builds.
pub(crate) fn nests_too_deep(html: &str) -> Option<bool> {
    let bytes = html.as_bytes();
    let is_space = |b: u8| matches!(b, b'\t' | b'\n' | b'\x0c' | b'\r' | b' ');
    let find = |from: usize, needle: &[u8]| -> Option<usize> { bytes.get(from..)?.windows(needle.len()).position(|w| w == needle).map(|at| from + at) };
    let is_in = |names: &[&str], name: &str| names.iter().any(|n| n.eq_ignore_ascii_case(name));
    // The open elements below `<body>`, innermost last: html5ever's stack, as no tag here moves an element.
    let mut open: Vec<&str> = Vec::new();
    // Pops the open elements from `from` up; false if that pops a formatting element above `kept`, which html5ever would
    // reopen (the one an end tag or the adoption agency closes is not).
    let pop = |open: &mut Vec<&str>, from: usize, kept: usize| {
        let reopened = open.get(kept..).is_some_and(|above| above.iter().any(|n| is_in(&FORMATTING, n)));
        open.truncate(from);
        !reopened
    };
    let special_above = |open: &[&str], i: usize| open.get(i + 1..).is_some_and(|above| above.iter().any(|n| is_in(&SPECIAL, n)));
    let mut no_dash_after: Option<usize> = None;
    // Whether the body has started, and whether `</head>` closed the head before it: a `<noscript>` in the head is no
    // element of the body (its content goes to the head, or starts the body), one after `</head>` is.
    let (mut in_body, mut after_head) = (false, false);
    let mut at = 0_usize;
    while let Some(lt) = find(at, b"<") {
        if !in_body && bytes.get(at..lt).is_some_and(|text| text.iter().any(|&b| !is_space(b))) {
            in_body = true;
        }
        at = lt + 1;
        let next = bytes.get(at).copied();
        if bytes.get(at..at + 3) == Some(b"!--") {
            // `<!-->` and `<!--->` end at once; otherwise the first `-->` or `--!>` ends the comment.
            let body = at + 3;
            at = if bytes.get(body) == Some(&b'>') {
                body + 1
            } else if bytes.get(body..body + 2) == Some(b"->") {
                body + 2
            } else {
                // Neither search reads past the other's end, nor again past a `-->` not found: many comments are read
                // in linear time.
                let dash = if no_dash_after.is_some_and(|after| after <= body) {
                    None
                } else {
                    find(body, b"-->")
                };
                if dash.is_none() {
                    no_dash_after = Some(body);
                }
                let bang = bytes
                    .get(..dash.map_or(bytes.len(), |d| d + 3))
                    .and_then(|head| head.get(body..)?.windows(4).position(|w| w == b"--!>").map(|b| body + b));
                match (dash, bang) {
                    (_, Some(b)) => b + 4,
                    (Some(a), None) => a + 3,
                    (None, None) => return Some(false),
                }
            };
            continue;
        }
        let end_tag = next == Some(b'/');
        let name_start = at + usize::from(end_tag);
        if !bytes.get(name_start).is_some_and(u8::is_ascii_alphabetic) {
            // `<!doctype>`, `<![CDATA[`, `<?x>` and `</ x>` are bogus comments up to the next `>`; `a < b` is text.
            if matches!(next, Some(b'!' | b'?' | b'/')) {
                let Some(end) = find(at, b">") else { return Some(false) };
                at = end + 1;
            } else {
                in_body = true;
            }
            continue;
        }
        let mut cursor = name_start;
        while bytes.get(cursor).is_some_and(|&b| !is_space(b) && b != b'/' && b != b'>') {
            cursor += 1;
        }
        let name = html.get(name_start..cursor)?;
        // The attributes, up to the tag's `>`: a quote only opens a value after `=`.
        loop {
            while bytes.get(cursor).is_some_and(|&b| is_space(b) || b == b'/') {
                cursor += 1;
            }
            match bytes.get(cursor) {
                None => return Some(false),
                Some(b'>') => break,
                Some(_) => cursor += 1,
            }
            while bytes.get(cursor).is_some_and(|&b| !is_space(b) && !matches!(b, b'/' | b'>' | b'=')) {
                cursor += 1;
            }
            while bytes.get(cursor).is_some_and(|&b| is_space(b)) {
                cursor += 1;
            }
            if bytes.get(cursor) != Some(&b'=') {
                continue;
            }
            cursor += 1;
            while bytes.get(cursor).is_some_and(|&b| is_space(b)) {
                cursor += 1;
            }
            if let Some(&quote @ (b'"' | b'\'')) = bytes.get(cursor) {
                let Some(end) = find(cursor + 1, &[quote]) else { return Some(false) };
                cursor = end + 1;
            } else {
                while bytes.get(cursor).is_some_and(|&b| !is_space(b) && b != b'>') {
                    cursor += 1;
                }
            }
        }
        at = cursor + 1;
        let is = |names: &[&str]| is_in(names, name);
        let nearest = |open: &[&str], names: &[&str]| open.iter().rposition(|n| is_in(names, n));
        if end_tag {
            if !in_body && is(&["head"]) {
                after_head = true;
            } else if is(&["body", "html", "br"]) {
                in_body = true;
            }
            let target = if is(&["p", "dd", "dt"]) || is(&P_CLOSERS) {
                nearest(&open, &[name])
            } else if is(&["li"]) {
                // List item scope: an `<ol>` or `<ul>` hides the item.
                nearest(&open, &["li", "ol", "ul"]).filter(|&i| open.get(i).is_some_and(|n| n.eq_ignore_ascii_case("li")))
            } else if is(&HEADINGS) {
                nearest(&open, &HEADINGS)
            } else if is(&FORMATTING) {
                // The adoption agency only pops when no special element is open above the formatting element.
                let target = nearest(&open, &[name]);
                if target.is_some_and(|i| special_above(&open, i)) {
                    return None;
                }
                target
            } else {
                // Any other end tag: the nearest open element of its name, unless a special element is nearer.
                nearest(&open, &[name]).filter(|&i| !special_above(&open, i))
            };
            if let Some(i) = target
                && !pop(&mut open, i, i + usize::from(is(&FORMATTING)))
            {
                return None;
            }
            continue;
        }
        if is(&UNFOLLOWED) {
            return None;
        }
        if !in_body {
            if !is(&HEAD_TAGS) || (after_head && is(&["noscript"])) {
                in_body = true;
            } else if is(&["noscript"]) {
                continue;
            }
        }
        // "Close a p element" in button scope: no button-scope boundary is followed, so any open `<p>`.
        if (is(&P_CLOSERS) || is(&HEADINGS) || is(&["hr", "xmp"]))
            && let Some(i) = nearest(&open, &["p"])
            && !pop(&mut open, i, i)
        {
            return None;
        }
        if is(&RAW_TEXT_ELEMENTS) {
            // Its content is text up to its end tag, which the next turn reads.
            let mut from = at;
            let end = loop {
                let Some(end) = find(from, b"</") else { return Some(false) };
                let after = end + 2 + name.len();
                let named = html.get(end + 2..after).is_some_and(|n| n.eq_ignore_ascii_case(name));
                if named && bytes.get(after).is_none_or(|&b| is_space(b) || b == b'/' || b == b'>') {
                    break end;
                }
                from = end + 2;
            };
            // A comment in a script can hide its end tag (script data double escaped).
            if name.eq_ignore_ascii_case("script") && bytes.get(at..end).is_some_and(|text| text.windows(4).any(|w| w == b"<!--")) {
                return None;
            }
            at = end;
            continue;
        }
        if is(&LEAVES) {
            continue;
        }
        if is(&HEADINGS) && open.last().is_some_and(|n| is_in(&HEADINGS, n)) {
            open.pop();
        } else if is(&["li", "dd", "dt"]) {
            // An item closes the open one of its list, unless a special element other than `<address>`, `<div>` or
            // `<p>` is nearer; then it closes a `<p>`.
            let items: &[&str] = if is(&["li"]) { &["li"] } else { &["dd", "dt"] };
            for (i, n) in open.iter().enumerate().rev() {
                if is_in(items, n) {
                    if !pop(&mut open, i, i) {
                        return None;
                    }
                    break;
                }
                if is_in(&SPECIAL, n) && !is_in(&["address", "div", "p"], n) {
                    break;
                }
            }
            if let Some(i) = nearest(&open, &["p"])
                && !pop(&mut open, i, i)
            {
                return None;
            }
        } else if is(&FORMATTING) {
            // A fourth of a kind leaves the list of active formatting elements (Noah's Ark) and closes differently; a
            // second `<a>` or `<nobr>` runs the adoption agency on the open one.
            if open.iter().filter(|n| n.eq_ignore_ascii_case(name)).count() >= 3 {
                return None;
            }
            if is(&["a", "nobr"])
                && let Some(i) = nearest(&open, &[name])
                && (special_above(&open, i) || !pop(&mut open, i, i + 1))
            {
                return None;
            }
        }
        open.push(name);
        if open.len() > MAX_ELEMENT_DEPTH {
            return Some(true);
        }
    }
    Some(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(dom: &Dom<'_>, nodes: &[Node]) -> Vec<String> {
        nodes
            .iter()
            .map(|node| match *node {
                Node::Element(id) => dom.element(id).map(|e| e.name.to_owned()).unwrap_or_default(),
                Node::Text(id) => format!("#{}", dom.raw_text(id).unwrap_or_default()),
            })
            .collect()
    }

    #[test]
    fn builds_the_tree_of_serialized_markup() {
        let html = r#"<!DOCTYPE html><html><head><style>a > b { x: "</b>" }</style></head><body><div class="a b" data-x="1 &amp; 2"><br>t<svg viewBox="0 0 1 1"><path d="M 0 0"/></svg></div></body></html>"#;
        let dom = parse(html).unwrap();
        assert_eq!(names(&dom, &dom.children), ["html"]);
        let Some(Node::Element(html)) = dom.children.first().copied() else {
            panic!("no html")
        };
        let html = dom.element(html).unwrap();
        assert_eq!(names(&dom, &html.children), ["head", "body"]);
        let body = dom.elements_of(&html.children).unwrap()[1];
        let div = dom.elements_of(&body.children).unwrap()[0];
        assert!(div.has_class("b") && !div.has_class("c"));
        assert_eq!(div.attr("data-x").unwrap().as_deref(), Some("1 & 2"));
        assert_eq!(names(&dom, &div.children), ["br", "#t", "svg"]);
        let head = dom.elements_of(&html.children).unwrap()[0];
        let style = dom.elements_of(&head.children).unwrap()[0];
        assert_eq!(dom.text_of(style).unwrap(), r#"a > b { x: "</b>" }"#);
    }

    #[test]
    fn decodes_the_serializers_references_and_rejects_others() {
        assert_eq!(decode("a&nbsp;&lt;b&gt;&quot;&#39;&#x1F600;&apos;").unwrap(), "a\u{a0}<b>\"'\u{1F600}'");
        assert_eq!(decode("a&nbsp;bcdef\u{2009}g").unwrap(), "a\u{a0}bcdef\u{2009}g");
        for bad in ["&copy;", "&#0;", "&#xD800;", "&#99999999999;", "& ", "&amp", "&#x;"] {
            assert!(decode(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn rejects_markup_a_browser_would_repair() {
        for html in [
            "<div>",
            "<div></span>",
            "</div>",
            "<div/>",
            "<div a=1 a=2></div>",
            "<div a=></div>",
            "<div",
            "<div a=\"x></div>",
            "<!-- open",
            "<style>never closed",
            "<!DOCTYPE html><!DOCTYPE html>",
            "x<!DOCTYPE html>",
            "<!ENTITY x>",
            "< div></div>",
            "<div></div  x>",
        ] {
            assert!(parse(html).is_err(), "{html}");
        }
    }

    fn nested(open: &str, depth: usize, close: &str) -> String {
        format!("{}{}", open.repeat(depth), close.repeat(depth))
    }

    #[test]
    fn counts_depth_leniently_without_counting_more_than_a_browser_builds() {
        let start = std::time::Instant::now();
        assert_eq!(nests_too_deep(&format!("</b>{}", "<div>".repeat(100_000))), Some(true));
        assert_eq!(nests_too_deep(&"<!-- x --!><script>x</script>".repeat(100_000)), Some(false));
        assert!(start.elapsed().as_secs() < 5, "{:?}", start.elapsed());
        for deep in [
            "<div>".repeat(257),
            "<ul><li>".repeat(257),
            "<h1><div>".repeat(129),
            "<dl><dt><div>".repeat(129),
            format!("<!-- <p> --><b title=\"<p>\"><p>{}", "<span class=x><p>x</p>".repeat(300)),
            // Blitz parses with scripting off: a `<noscript>` in the body holds elements (#1134).
            format!("<p>x</p><noscript>{}</noscript>", "<div>".repeat(40_000)),
            format!("x{}", "<noscript>".repeat(257)),
            format!("</head>{}", "<noscript>".repeat(257)),
            format!("<noscript>{}", "<div>".repeat(257)),
        ] {
            assert_eq!(nests_too_deep(&deep), Some(true), "{deep}");
        }
        // What a browser closes or reads as text, and what the count does not follow: each repeated far past the
        // limit, none deep in a DOM (the tables and the rest are not followed).
        for shallow in [
            "<div>".repeat(256),
            "<p>x".repeat(1_000),
            "<li>x<li><div>y".repeat(1_000),
            "<ul><li>x<li>y</ul>".repeat(1_000),
            "<dd>x<dt>y".repeat(1_000),
            "<h1>x<h2>y".repeat(1_000),
            "<p><span>x<div>".repeat(200),
            "<a>x</a><b>y</b><span>z</span></div>".repeat(1_000),
            "<br><img src=x><input/><hr><wbr>".repeat(1_000),
            format!("<div><!--{}--></div>", "<div>".repeat(1_000)),
            format!("<script>{}</script><textarea>{}</textarea>", "<div>".repeat(1_000), "<div>".repeat(1_000)),
            format!("<script><!--<script></script>{}</script>", "<div>".repeat(1_000)),
            format!("<div title='<div>{}'>", "<div>".repeat(1_000)),
            format!("<plaintext>{}", "<div>".repeat(1_000)),
            "<table><tr><td><div>x</tr>".repeat(1_000),
            "<div><svg></div></svg>".repeat(1_000),
            "<select><div><span>".repeat(1_000),
            "<html><head><body><form>".repeat(1_000),
            // In the head, a `<noscript>` is no element of the body, and one inside it is ignored.
            "<noscript>".repeat(1_000),
            format!("<noscript>{}", "<div>".repeat(256)),
        ] {
            assert_ne!(nests_too_deep(&shallow), Some(true), "{}", preview(&shallow));
        }
    }

    #[test]
    fn reads_comments_and_foreign_content_as_html5ever_does() {
        let elements = |html: &str| parse(html).map(|dom| dom.elements.len()).map_err(|e| e.to_string());
        // `<!-->` and `<!--->` are whole comments, and `--!>` ends one (#1110).
        assert_eq!(elements("<!--><b></b>"), Ok(1));
        assert_eq!(elements("<!---><b></b>"), Ok(1));
        assert_eq!(elements("<!-- x --!><b></b>"), Ok(1));
        assert_eq!(elements("<!-- x ---><b></b>"), Ok(1));
        assert_eq!(elements("<!-- <b></b> --><i></i>"), Ok(1));
        assert!(elements("<!-- x -- >").is_err());
        // No raw text inside `<math>` or an upper-case `<SVG>`.
        assert_eq!(elements("<math><title><b></b></title></math>"), Ok(3));
        assert_eq!(elements("<SVG><title><b></b></title></SVG>"), Ok(3));
        assert_eq!(elements("<title><b></b></title>"), Ok(1));
    }

    #[test]
    fn deep_nesting_does_not_recurse() {
        let depth = 100_000;
        for html in [nested("<div>", depth, "</div>"), "<div>".repeat(depth)] {
            let error = parse(&html).err().map(|e| e.to_string()).unwrap_or_default();
            assert_eq!(error, "elements nest deeper than 256 levels (toHtml() nests about a dozen)");
        }
    }

    #[test]
    fn reads_up_to_max_element_depth_as_parse5_counts_it() {
        let too_deep = |html: &str| matches!(parse(html), Err(DomError::TooDeep));
        assert!(parse(&nested("<div>", MAX_ELEMENT_DEPTH, "</div>")).is_ok());
        assert!(too_deep(&nested("<div>", MAX_ELEMENT_DEPTH + 1, "</div>")));
        // A void element is a level; text inside the deepest element is not.
        let inner = MAX_ELEMENT_DEPTH - 1;
        assert!(parse(&format!("{}<br>x{}", "<div>".repeat(inner), "</div>".repeat(inner))).is_ok());
        assert!(too_deep(&format!("{}<div><br></div>{}", "<div>".repeat(inner), "</div>".repeat(inner))));
        // A template's content is one level more, outside an <svg> only.
        let around = |open: &str, depth: usize, close: &str| format!("{open}{}{close}", nested("<g>", depth, "</g>"));
        assert!(parse(&around("<template>", MAX_ELEMENT_DEPTH - 2, "</template>")).is_ok());
        assert!(too_deep(&around("<template>", MAX_ELEMENT_DEPTH - 1, "</template>")));
        assert!(parse(&around("<svg><template>", MAX_ELEMENT_DEPTH - 2, "</template></svg>")).is_ok());
        assert!(too_deep(&around("<svg><template>", MAX_ELEMENT_DEPTH - 1, "</template></svg>")));
        // A closed template no longer counts.
        assert!(parse(&format!("<template></template>{}", nested("<div>", MAX_ELEMENT_DEPTH, "</div>"))).is_ok());
    }
}
