//! `<style id="pdflapas-fonts">`: the `@font-face` rules `toHtml()` writes with `embedFonts: "subset"`
//! (docs/HTML_PROFILE.md, "Embedded fonts"), each a font as a base64 `data:` URI.

use super::style::{split_top_level, top_level};
use crate::image::data_uri_bytes;
use crate::model::EmbeddedFont;

/// The rule's `font-weight` range (CSS Fonts 4).
const WEIGHTS: std::ops::RangeInclusive<u16> = 1..=1000;
/// The media types a rule's `src` may have: TrueType or CFF outlines, or either as WOFF 1.0 or WOFF 2.0 (what
/// `toHtml()` writes).
const FONT_TYPES: [&str; 4] = ["font/ttf", "font/otf", "font/woff", "font/woff2"];
const WOFF_TYPE: &str = "font/woff";
const WOFF2_TYPE: &str = "font/woff2";
/// WOFF 1.0: a 44-byte header (signature `wOFF`, flavor at 4, numTables at 12, totalSfntSize at 16), then 20-byte
/// table records (tag, offset, compLength, origLength, origChecksum).
const WOFF_SIGNATURE: &[u8; 4] = b"wOFF";
const WOFF_HEADER_SIZE: usize = 44;
const WOFF_RECORD_SIZE: usize = 20;
/// sfnt: a 12-byte header, then 16-byte table records (tag, checksum, offset, length).
const SFNT_HEADER_SIZE: usize = 12;
const SFNT_RECORD_SIZE: usize = 16;
/// The largest font a WOFF may unpack to, so a small `data:` URI cannot claim gigabytes: above any single face.
const MAX_WOFF_SFNT_SIZE: usize = 128 << 20;
/// The most bytes a document's fonts unpack to together: every WOFF table record may point at one small deflate stream,
/// so twenty rules of a few hundred KB claimed gigabytes (#1023). `toHtml()` subsets the fonts it embeds to a few MB.
const MAX_DOCUMENT_FONT_SIZE: usize = 256 << 20;
/// A CSS escape holds at most six hex digits.
const MAX_ESCAPE_DIGITS: usize = 6;

/// The fonts of the `@font-face` rules in `css`, in order.
pub(crate) fn read_font_faces(css: &str) -> Result<Vec<EmbeddedFont>, String> {
    let mut fonts = Vec::new();
    let mut total = 0_usize;
    let mut rest = css.trim_ascii();
    while !rest.is_empty() {
        let body = rest
            .strip_prefix("@font-face")
            .map(str::trim_ascii_start)
            .and_then(|r| r.strip_prefix('{'))
            .ok_or("<style id=\"pdflapas-fonts\"> holds something other than @font-face { … } rules")?;
        let end = top_level(body, '}').next().ok_or("an @font-face rule is not closed by '}'")?;
        let font = font_face(body.get(..end).unwrap_or_default())?;
        total = total.saturating_add(font.data.len());
        if total > MAX_DOCUMENT_FONT_SIZE {
            return Err(format!("the @font-face fonts unpack to more than {MAX_DOCUMENT_FONT_SIZE} bytes together"));
        }
        fonts.push(font);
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
        return Err(fail(&format!("src type '{mime}' is not font/ttf, font/otf, font/woff or font/woff2")));
    }
    let data = if mime.eq_ignore_ascii_case(WOFF_TYPE) {
        sfnt_from_woff(&bytes).map_err(|e| fail(&e))?
    } else if mime.eq_ignore_ascii_case(WOFF2_TYPE) {
        // wuff bounds the font it unpacks (128 MB, and 100 times the WOFF2's size) before it allocates.
        wuff::decompress_woff2(&bytes).map_err(|e| fail(&format!("the font/woff2 data is not a WOFF2 font ({e})")))?
    } else {
        bytes
    };
    Ok(EmbeddedFont {
        italic: italic.ok_or_else(|| fail("no font-style"))?,
        weight: f32::from(weight.ok_or_else(|| fail("no font-weight"))?),
        family,
        data,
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

/// The sfnt a WOFF 1.0 font holds: each table inflated (zlib) or copied, 4-byte aligned behind a new table directory.
fn sfnt_from_woff(woff: &[u8]) -> Result<Vec<u8>, String> {
    let bytes = |at: usize, n: usize| woff.get(at..at.checked_add(n)?);
    let u16_at = |at: usize| bytes(at, 2).and_then(|b| b.try_into().ok()).map(u16::from_be_bytes);
    let u32_at = |at: usize| bytes(at, 4).and_then(|b| b.try_into().ok()).map(u32::from_be_bytes);
    let truncated = || "the WOFF font is truncated".to_string();
    if bytes(0, 4) != Some(&WOFF_SIGNATURE[..]) {
        return Err("the font/woff data is not a WOFF font".into());
    }
    let flavor = u32_at(4).ok_or_else(truncated)?;
    let count = usize::from(u16_at(12).ok_or_else(truncated)?);
    let mut sfnt = Vec::new();
    sfnt.extend_from_slice(&flavor.to_be_bytes());
    // searchRange is 16 times the largest power of two not above numTables; entrySelector its log2.
    let selector = u16::try_from(count.max(1).ilog2()).unwrap_or_default();
    let count16 = u16::try_from(count).unwrap_or_default();
    for field in [count16, 16 << selector, selector, count16.wrapping_mul(16).wrapping_sub(16 << selector)] {
        sfnt.extend_from_slice(&field.to_be_bytes());
    }
    // Tables that share compressed bytes would inflate the same bytes again for each (#1030): the spec forbids it.
    let mut spans = Vec::with_capacity(count);
    for index in 0..count {
        let record = WOFF_HEADER_SIZE + WOFF_RECORD_SIZE * index;
        let (offset, compressed) = (u32_at(record + 4).ok_or_else(truncated)?, u32_at(record + 8).ok_or_else(truncated)?);
        spans.push((u64::from(offset), u64::from(offset) + u64::from(compressed)));
    }
    spans.sort_unstable();
    if spans.windows(2).any(|pair| matches!(pair, [(_, end), (start, _)] if start < end)) {
        return Err("the WOFF font's tables overlap".into());
    }
    let mut at = SFNT_HEADER_SIZE + SFNT_RECORD_SIZE * count;
    sfnt.resize(at, 0);
    for index in 0..count {
        let record = WOFF_HEADER_SIZE + WOFF_RECORD_SIZE * index;
        let tag = bytes(record, 4).ok_or_else(truncated)?;
        let [offset, compressed, length, checksum] = [4, 8, 12, 16].map(|field| u32_at(record + field).map(|v| v as usize));
        let (offset, compressed, length) = (offset.ok_or_else(truncated)?, compressed.ok_or_else(truncated)?, length.ok_or_else(truncated)?);
        let data = bytes(offset, compressed).ok_or_else(truncated)?;
        if at.saturating_add(length) > MAX_WOFF_SFNT_SIZE {
            return Err(format!("the WOFF font unpacks to more than {MAX_WOFF_SFNT_SIZE} bytes"));
        }
        if compressed == length {
            sfnt.extend_from_slice(data);
        } else {
            let table = fdeflate::decompress_to_vec_bounded(data, length)
                .ok()
                .filter(|table| table.len() == length)
                .ok_or_else(|| format!("WOFF table '{}' does not inflate to its {length} bytes", String::from_utf8_lossy(tag)))?;
            sfnt.extend_from_slice(&table);
        }
        sfnt.resize(sfnt.len().next_multiple_of(4), 0);
        let entry = SFNT_HEADER_SIZE + SFNT_RECORD_SIZE * index;
        let fields = [
            u32::from_be_bytes(tag.try_into().map_err(|_| truncated())?),
            checksum.ok_or_else(truncated)? as u32,
            at as u32,
            length as u32,
        ];
        for (slot, field) in sfnt
            .get_mut(entry..entry + SFNT_RECORD_SIZE)
            .ok_or_else(truncated)?
            .chunks_exact_mut(4)
            .zip(fields)
        {
            slot.copy_from_slice(&field.to_be_bytes());
        }
        at = sfnt.len();
    }
    Ok(sfnt)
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

    /// A WOFF of two tables: `abcd` x 4 deflated (zlib, 14 bytes) and `xyz` stored, each 4-byte aligned.
    fn woff(tables: &[(&[u8; 4], &[u8], u32)]) -> Vec<u8> {
        let mut out = b"wOFF\0\x01\0\0".to_vec();
        out.resize(WOFF_HEADER_SIZE, 0);
        out[12..14].copy_from_slice(&(tables.len() as u16).to_be_bytes());
        let mut at = WOFF_HEADER_SIZE + WOFF_RECORD_SIZE * tables.len();
        let mut data = Vec::new();
        for (tag, bytes, length) in tables {
            out.extend_from_slice(*tag);
            for field in [at as u32, bytes.len() as u32, *length, 0x1234_5678] {
                out.extend_from_slice(&field.to_be_bytes());
            }
            data.extend_from_slice(bytes);
            data.resize(data.len().next_multiple_of(4), 0);
            at = WOFF_HEADER_SIZE + WOFF_RECORD_SIZE * tables.len() + data.len();
        }
        out.extend_from_slice(&data);
        out
    }

    #[test]
    fn unpacks_a_woff_font_into_its_sfnt() -> Result<(), String> {
        const DEFLATED: [u8; 14] = [120, 218, 75, 76, 74, 78, 73, 68, 194, 0, 52, 80, 6, 41];
        let sfnt = sfnt_from_woff(&woff(&[(b"abcd", &DEFLATED, 16), (b"xyz ", b"xyz", 3)]))?;
        let mut want = b"\0\x01\0\0\0\x02\0\x20\0\x01\0\0".to_vec();
        want.extend_from_slice(b"abcd\x12\x34\x56\x78\0\0\0\x2c\0\0\0\x10xyz \x12\x34\x56\x78\0\0\0\x3c\0\0\0\x03");
        want.extend_from_slice(&b"abcd".repeat(4));
        want.extend_from_slice(b"xyz\0");
        assert_eq!(sfnt, want);
        // A table that inflates to other than its length, a record past the end, a claim past the limit, and two
        // records naming the same deflated bytes.
        let mut overlapping = woff(&[(b"abcd", &DEFLATED, 16), (b"efgh", &DEFLATED, 16)]);
        let first = overlapping[WOFF_HEADER_SIZE + 4..WOFF_HEADER_SIZE + 8].to_vec();
        overlapping[WOFF_HEADER_SIZE + WOFF_RECORD_SIZE + 4..WOFF_HEADER_SIZE + WOFF_RECORD_SIZE + 8].copy_from_slice(&first);
        for (bad, error) in [
            (woff(&[(b"abcd", &DEFLATED, 15)]), "does not inflate"),
            (woff(&[(b"abcd", &DEFLATED, 17)]), "does not inflate"),
            (woff(&[(b"abcd", &DEFLATED, 16)])[..50].to_vec(), "truncated"),
            (woff(&[(b"abcd", &DEFLATED, u32::MAX)]), "unpacks to more than"),
            (overlapping, "tables overlap"),
        ] {
            let message = sfnt_from_woff(&bad).err().unwrap_or_default();
            assert!(message.contains(error), "{error}: {message}");
        }
        Ok(())
    }

    #[test]
    fn refuses_fonts_that_unpack_past_the_document_total() {
        // Three WOFF tables of 40 MiB of zeros, a few KB deflated, unpack each font to 120 MiB: two fit, three do not.
        let zeros = fdeflate::compress_to_vec(&vec![0; 40 << 20]);
        let woff = woff(&[(b"aaaa", &zeros, 40 << 20), (b"bbbb", &zeros, 40 << 20), (b"cccc", &zeros, 40 << 20)]);
        let rule = format!(
            "@font-face {{ font-family: \"A\"; font-style: normal; font-weight: 400; src: url(data:font/woff;base64,{}); }}",
            base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &woff)
        );
        assert_eq!(read_font_faces(&rule.repeat(2)).map(|fonts| fonts.len()), Ok(2));
        let message = read_font_faces(&rule.repeat(3)).err().unwrap_or_default();
        assert_eq!(
            message,
            format!("the @font-face fonts unpack to more than {MAX_DOCUMENT_FONT_SIZE} bytes together")
        );
    }

    #[test]
    fn unpacks_a_woff2_font_into_its_sfnt() -> Result<(), String> {
        // `abcd` x 4 then `xyz`, the two tables back to back, as one Brotli stream (font mode).
        const BROTLI: [u8; 19] = [27, 18, 0, 248, 5, 118, 192, 198, 218, 225, 12, 84, 24, 154, 4, 0, 32, 103, 119];
        // Header: signature, flavor, length, numTables, reserved, totalSfntSize, totalCompressedSize, version 1.0,
        // empty metadata and private blocks; then per table flags 63 (the tag follows), the tag and its UIntBase128
        // length; then the stream, padded to 4 bytes.
        let mut woff2 = b"wOF2\0\x01\0\0\0\0\0\x50\0\x02\0\0\0\0\0\x40\0\0\0\x13\0\x01\0\0".to_vec();
        woff2.resize(48, 0);
        woff2.extend_from_slice(b"\x3fabcd\x10\x3fxyz \x03");
        woff2.extend_from_slice(&BROTLI);
        woff2.resize(woff2.len().next_multiple_of(4), 0);
        let css = format!(
            "@font-face {{ font-family: \"A\"; font-style: normal; font-weight: 400; src: url(data:font/woff2;base64,{}); }}",
            base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &woff2)
        );
        let sfnt = read_font_faces(&css)?.remove(0).data;
        let mut want = b"\0\x01\0\0\0\x02\0\x20\0\x01\0\0".to_vec();
        want.extend_from_slice(b"abcd\x85\x89\x8d\x90\0\0\0\x2c\0\0\0\x10xyz \x78\x79\x7a\0\0\0\0\x3c\0\0\0\x03");
        want.extend_from_slice(&b"abcd".repeat(4));
        want.extend_from_slice(b"xyz\0");
        assert_eq!(sfnt, want);
        // No prefix of it is read as a font, and none panics.
        for end in 0..woff2.len() - 3 {
            let truncated = css.replace(
                &base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &woff2),
                &base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &woff2[..end]),
            );
            assert!(read_font_faces(&truncated).is_err(), "{end} bytes");
        }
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
            (base.replace("font/ttf", "font/woff3"), "is not font/ttf, font/otf, font/woff or font/woff2"),
            (base.replace("font/ttf", "font/woff"), "is not a WOFF font"),
            (base.replace("font/ttf", "font/woff2"), "is not a WOFF2 font"),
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
