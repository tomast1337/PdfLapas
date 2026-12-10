//! The CSS a paginated document needs that Blitz does not read: the `@page` rule's page size and margins, and the
//! fragmentation properties, which Stylo parses only in its Gecko build. The page rule is read from the text of the
//! document's `<style>` elements; the fragmentation properties are renamed to custom properties before Blitz styles
//! the document, so they cascade (selectors, specificity, inline styles) like any other declaration.

/// The largest page side: 200 in, the largest PDF page (ISO 32000-1 annex C, 14,400 units).
const MAX_PAGE_SIDE: f64 = 200.0 * PX_PER_IN;
/// px per unit of the CSS absolute lengths (CSS Values 4 §6.2).
const PX_PER_IN: f64 = 96.0;
const PX_PER_CM: f64 = PX_PER_IN / 2.54;
const PX_PER_PT: f64 = PX_PER_IN / 72.0;

/// The fragmentation properties renamed to custom properties, and the name each gets (a legacy `page-break-*` alias
/// shares its property's, so the two cascade together; `paged::BreakValue` reads `always` as `page`).
pub(crate) const RENAMED: [(&str, &str); 8] = [
    ("page-break-before", "--pdflapas-break-before"),
    ("page-break-after", "--pdflapas-break-after"),
    ("page-break-inside", "--pdflapas-break-inside"),
    ("break-before", "--pdflapas-break-before"),
    ("break-after", "--pdflapas-break-after"),
    ("break-inside", "--pdflapas-break-inside"),
    ("orphans", "--pdflapas-orphans"),
    ("widows", "--pdflapas-widows"),
];

/// A user-agent rule that sets the renamed `break-*` properties back to nothing on every element, so they do not
/// inherit as custom properties do (`orphans` and `widows` inherit, as CSS says). An author declaration wins over it.
pub(crate) const BREAK_RESET: &str = "*{--pdflapas-break-before:initial;--pdflapas-break-after:initial;--pdflapas-break-inside:initial}";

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

/// The page box `@page` gives: its size and margins (top, right, bottom, left), in px.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct PageSetup {
    pub(crate) width: f64,
    pub(crate) height: f64,
    pub(crate) margins: [f64; 4],
}

/// The page box of a document whose stylesheets are `css` (the text of its `<style>` elements, in order): `fallback`
/// (px) unless an `@page` rule sets `size`, margins 0 (the Puppeteer renderer's) unless one sets them. Later rules win,
/// as in the cascade. A page selector (named pages, `:first`, `:left`), a margin box (`@top-center`) or another
/// descriptor is an error naming it.
// shortcut: an `@page` rule inside a conditional rule (`@media screen { @page {...} }`) is read as if it applied;
// evaluate the condition if a document needs it.
pub(crate) fn page_setup(css: &str, fallback: (f64, f64)) -> Result<PageSetup, String> {
    let mut size: Option<(f64, f64)> = None;
    let mut orientation: Option<bool> = None;
    let mut margins = [0.0; 4];
    let css = without_comments(css);
    let mut rest = css.as_str();
    while let Some(at) = find_ignoring_case(rest, "@page") {
        let after = rest.get(at + "@page".len()..).unwrap_or_default();
        // `@pagefoo` is another at-rule.
        if after.chars().next().is_some_and(|c| c.is_alphanumeric() || c == '-' || c == '_') {
            rest = after;
            continue;
        }
        let open = after.find('{').ok_or("an @page rule has no block")?;
        let selector = after.get(..open).unwrap_or_default().trim();
        if !selector.is_empty() {
            return Err(format!(
                "'@page {selector}' (named pages and page selectors) is not drawn by the WASM renderer: write one '@page {{ ... }}' rule, or render this document with Puppeteer"
            ));
        }
        let body = after.get(open + 1..).unwrap_or_default();
        let close = body.find('}').ok_or("an @page rule's block is not closed")?;
        let block = body.get(..close).unwrap_or_default();
        if let Some(nested) = block.find('@') {
            let name: String = block
                .get(nested..)
                .unwrap_or_default()
                .chars()
                .take_while(|c| !c.is_whitespace() && *c != '{')
                .collect();
            return Err(format!(
                "the page margin box '{name}' in @page (headers, footers and page numbers) is not drawn by the WASM renderer: render this document with Puppeteer"
            ));
        }
        for declaration in block.split(';') {
            let Some((name, value)) = declaration.split_once(':') else {
                if declaration.trim().is_empty() {
                    continue;
                }
                return Err(format!("'{}' in @page is not a declaration", declaration.trim()));
            };
            let name = name.trim().to_ascii_lowercase();
            let value = value.trim().trim_end_matches("!important").trim_end_matches("!IMPORTANT").trim();
            let invalid = || format!("'{name}: {value}' in @page is not a value the WASM renderer reads");
            let words: Vec<&str> = value.split_whitespace().collect();
            match name.as_str() {
                "size" => {
                    let lower: Vec<String> = words.iter().map(|w| w.to_ascii_lowercase()).collect();
                    let turn = |word: &str| match word {
                        "portrait" => Some(false),
                        "landscape" => Some(true),
                        _ => None,
                    };
                    match lower.iter().map(String::as_str).collect::<Vec<_>>()[..] {
                        ["auto"] => {
                            size = None;
                            orientation = None;
                        }
                        [word] if turn(word).is_some() => {
                            size = None;
                            orientation = turn(word);
                        }
                        [word] if paper(word).is_some() => {
                            size = paper(word);
                            orientation = None;
                        }
                        [a, b] if paper(a).is_some() && turn(b).is_some() => {
                            size = paper(a);
                            orientation = turn(b);
                        }
                        [a, b] if paper(b).is_some() && turn(a).is_some() => {
                            size = paper(b);
                            orientation = turn(a);
                        }
                        [side] => {
                            let side = length(side).filter(|l| *l > 0.0).ok_or_else(invalid)?;
                            size = Some((side, side));
                            orientation = None;
                        }
                        [w, h] => {
                            let (Some(w), Some(h)) = (length(w), length(h)) else { return Err(invalid()) };
                            if w <= 0.0 || h <= 0.0 {
                                return Err(invalid());
                            }
                            size = Some((w, h));
                            orientation = None;
                        }
                        _ => return Err(invalid()),
                    }
                }
                "margin" => {
                    let lengths: Option<Vec<f64>> = words.iter().map(|w| length(w)).collect();
                    margins = match lengths.ok_or_else(invalid)?[..] {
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
                    if let Some(margin) = margins.get_mut(side) {
                        *margin = length(one).ok_or_else(invalid)?;
                    }
                }
                _ => {
                    return Err(format!(
                        "CSS property '{name}' in @page is not drawn by the WASM renderer (size and margin only): render this document with Puppeteer"
                    ));
                }
            }
        }
        rest = body.get(close + 1..).unwrap_or_default();
    }
    let (mut width, mut height) = size.unwrap_or(fallback);
    if let Some(landscape) = orientation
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
    if margins[1] + margins[3] >= width || margins[0] + margins[2] >= height {
        return Err(format!("the @page margins leave no room on the {}x{} px page", width.round(), height.round()));
    }
    Ok(PageSetup { width, height, margins })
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
    use super::{PageSetup, page_setup, rename_break_properties};

    const LETTER: (f64, f64) = (816.0, 1056.0);

    fn setup(css: &str) -> Result<PageSetup, String> {
        page_setup(css, LETTER)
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
    fn reads_the_page_size_and_margins() {
        let px = |inches: f64| inches * 96.0;
        assert_eq!(
            setup("").unwrap(),
            PageSetup {
                width: 816.0,
                height: 1056.0,
                margins: [0.0; 4]
            }
        );
        assert_eq!(
            setup("@page { size: 4in 3in }").unwrap(),
            PageSetup {
                width: px(4.0),
                height: px(3.0),
                margins: [0.0; 4]
            }
        );
        let a4 = setup("@page { size: A4 landscape; margin: 1in 10mm }").unwrap();
        assert!((a4.width - 1122.52).abs() < 0.01 && (a4.height - 793.7).abs() < 0.01, "{a4:?}");
        assert!((a4.margins[1] - 37.795).abs() < 0.001 && a4.margins[0] == 96.0, "{a4:?}");
        assert_eq!(setup("@page { size: landscape }").unwrap().width, 1056.0);
        assert_eq!(setup("@page { size: 5in }").unwrap().height, px(5.0));
        // Later rules win, a descriptor at a time.
        let both = setup("@page { size: letter; margin: 10px } /* @page :first { } */ @page { margin-left: 20px }").unwrap();
        assert_eq!(both.margins, [10.0, 10.0, 10.0, 20.0]);
        assert_eq!(setup("@page{size:A5 portrait}").unwrap().width.round(), 559.0);
    }

    #[test]
    fn refuses_what_it_does_not_read() {
        for (css, error) in [
            ("@page :first { margin: 0 }", "'@page :first' (named pages and page selectors)"),
            ("@page wide { size: landscape }", "'@page wide'"),
            ("@page { @top-center { content: counter(page) } }", "the page margin box '@top-center'"),
            ("@page { background: red }", "CSS property 'background' in @page"),
            ("@page { size: 4in landscape }", "'size: 4in landscape'"),
            ("@page { margin: 5% }", "'margin: 5%'"),
            ("@page { size: 1in; margin: 0.5in }", "the @page margins leave no room"),
            ("@page { size: 300in 1in }", "larger than a PDF page can be"),
        ] {
            let got = setup(css).unwrap_err();
            assert!(got.contains(error), "{css}: {got}");
        }
    }
}
