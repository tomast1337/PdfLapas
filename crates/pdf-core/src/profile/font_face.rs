//! `<style id="pdflapas-fonts">`: the `@font-face` rules `toHtml()` writes with `embedFonts: "subset"`
//! (docs/HTML_PROFILE.md, "Embedded fonts"), each a font as a base64 `data:` URI.

use super::style::{split_top_level, top_level};
use crate::image::data_uri_bytes;
use crate::model::EmbeddedFont;

/// The rule's `font-weight` range (CSS Fonts 4).
const WEIGHTS: std::ops::RangeInclusive<u16> = 1..=1000;
/// The media types a rule's `src` may have: TrueType or CFF outlines.
const FONT_TYPES: [&str; 2] = ["font/ttf", "font/otf"];
/// A CSS escape holds at most six hex digits.
const MAX_ESCAPE_DIGITS: usize = 6;

/// The fonts of the `@font-face` rules in `css`, in order.
pub(crate) fn read_font_faces(css: &str) -> Result<Vec<EmbeddedFont>, String> {
    let mut fonts = Vec::new();
    let mut rest = css.trim_ascii();
    while !rest.is_empty() {
        let body = rest
            .strip_prefix("@font-face")
            .map(str::trim_ascii_start)
            .and_then(|r| r.strip_prefix('{'))
            .ok_or("<style id=\"pdflapas-fonts\"> holds something other than @font-face { … } rules")?;
        let end = top_level(body, '}').next().ok_or("an @font-face rule is not closed by '}'")?;
        fonts.push(font_face(body.get(..end).unwrap_or_default())?);
        rest = body.get(end + 1..).unwrap_or_default().trim_ascii_start();
    }
    Ok(fonts)
}

/// One rule's font: `font-family`, `font-style`, `font-weight` and `src`, each once, nothing else.
fn font_face(body: &str) -> Result<EmbeddedFont, String> {
    let (mut family, mut italic, mut weight, mut data) = (None, None, None, None);
    for declaration in split_top_level(body, ';').into_iter().filter(|d| !d.is_empty()) {
        let (name, value) = declaration
            .split_once(':')
            .map(|(name, value)| (name.trim_ascii(), value.trim_ascii()))
            .ok_or_else(|| format!("@font-face declaration '{declaration}' has no ':'"))?;
        let repeated = || format!("@font-face has more than one {name}");
        match name {
            "font-family" if family.is_none() => family = Some(css_string(value)?),
            "font-style" if italic.is_none() => {
                italic = Some(match value {
                    "normal" => false,
                    "italic" => true,
                    _ => return Err(format!("@font-face font-style '{value}' is not normal or italic")),
                });
            }
            "font-weight" if weight.is_none() => {
                weight = Some(
                    value
                        .parse::<u16>()
                        .ok()
                        .filter(|w| WEIGHTS.contains(w))
                        .ok_or_else(|| format!("@font-face font-weight '{value}' is not a whole number from 1 to 1000"))?,
                );
            }
            "src" if data.is_none() => data = Some(value),
            "font-family" | "font-style" | "font-weight" | "src" => return Err(repeated()),
            _ => return Err(format!("@font-face property '{name}' is not in the profile")),
        }
    }
    let family = family.ok_or("an @font-face rule has no font-family")?;
    let fail = |what: &str| format!("@font-face for \"{family}\": {what}");
    let src = data.ok_or_else(|| fail("no src"))?;
    let uri = src
        .strip_prefix("url(")
        .and_then(|s| s.strip_suffix(')'))
        .ok_or_else(|| fail("src is not url(data:…)"))?;
    let (mime, bytes) = data_uri_bytes(uri).map_err(|e| fail(&e))?;
    if !FONT_TYPES.iter().any(|t| t.eq_ignore_ascii_case(mime)) {
        return Err(fail(&format!("src type '{mime}' is not font/ttf or font/otf")));
    }
    Ok(EmbeddedFont {
        italic: italic.ok_or_else(|| fail("no font-style"))?,
        weight: f32::from(weight.ok_or_else(|| fail("no font-weight"))?),
        family,
        data: bytes,
    })
}

/// A quoted CSS string's value: `\` escapes the next character, or up to six hex digits and one
/// space after them name a code point (`toHtml()` writes `<` as `\3c `).
fn css_string(text: &str) -> Result<String, String> {
    let invalid = || format!("@font-face font-family '{text}' is not one quoted family");
    let inner = text.strip_prefix('"').and_then(|t| t.strip_suffix('"')).ok_or_else(invalid)?;
    let mut out = String::new();
    let mut chars = inner.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' => return Err(invalid()),
            '\\' => {
                let mut hex = String::new();
                while hex.len() < MAX_ESCAPE_DIGITS
                    && let Some(digit) = chars.next_if(char::is_ascii_hexdigit)
                {
                    hex.push(digit);
                }
                if hex.is_empty() {
                    out.push(chars.next().ok_or_else(invalid)?);
                } else {
                    chars.next_if_eq(&' ');
                    let code = u32::from_str_radix(&hex, 16).map_err(|_| invalid())?;
                    out.push(char::from_u32(code).filter(|&c| c != '\0').unwrap_or(char::REPLACEMENT_CHARACTER));
                }
            }
            c => out.push(c),
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TTF: &str = "data:font/ttf;base64,AAEAAA==";

    #[test]
    fn reads_rules_in_order() -> Result<(), String> {
        let css = format!(
            "@font-face {{ font-family: \"A\\\\b \\3c x\\\"\"; font-style: italic; font-weight: 700; src: url({TTF}); }}\n@font-face {{ font-family: \"C\"; font-style: normal; font-weight: 400; src: url({}); }}",
            TTF.replace("ttf", "otf")
        );
        let fonts = read_font_faces(&css)?;
        let got: Vec<_> = fonts.iter().map(|f| (f.family.as_str(), f.italic, f.weight, f.data.as_slice())).collect();
        assert_eq!(got, [("A\\b <x\"", true, 700.0, &[0, 1, 0, 0][..]), ("C", false, 400.0, &[0, 1, 0, 0][..])]);
        assert!(read_font_faces("")?.is_empty());
        Ok(())
    }

    #[test]
    fn rejects_anything_outside_the_profile() {
        let rule = |body: &str| read_font_faces(&format!("@font-face {{ {body} }}"));
        let base = format!("font-family: \"A\"; font-style: normal; font-weight: 400; src: url({TTF});");
        assert!(rule(&base).is_ok());
        for (body, error) in [
            (base.replace("400", "0"), "not a whole number"),
            (base.replace("normal", "oblique"), "not normal or italic"),
            (base.replace(TTF, "https://example.test/a.ttf"), "not a data URI"),
            (base.replace("font/ttf", "font/woff2"), "is not font/ttf or font/otf"),
            (base.replace("url(", "local("), "src is not url"),
            (format!("{base} font-display: swap;"), "not in the profile"),
            (format!("{base} font-weight: 700;"), "more than one font-weight"),
            (base.replace("font-style: normal;", ""), "no font-style"),
            (base.replace("\"A\"", "A"), "one quoted family"),
        ] {
            let message = rule(&body).err().unwrap_or_default();
            assert!(message.contains(error), "{body}: {message}");
        }
        assert!(read_font_faces("body { color: red }").is_err());
        assert!(read_font_faces("@font-face { font-family: \"A\"").is_err());
    }
}
