//! Font family fallback stacks, and the run faces a render could not use.

use std::collections::BTreeSet;

use skrifa::raw::FileRef;
use skrifa::raw::TableProvider;

use crate::Renderer;
use crate::model::{ObjectStyle, Presentation, SlideObject, TextBox};
use crate::svg::Item;

/// The faces tried after the requested one and its metric alias: DejaVu Sans, the docker image's
/// default sans-serif, which also covers Arabic/Greek/Cyrillic, then Liberation Sans, so Latin text
/// keeps a Latin face on systems without DejaVu Sans (or Carlito/Caladea) instead of falling to the
/// CJK face, and only then Noto Sans CJK JP for Han/Kana/Hangul.
pub(crate) const FALLBACK_FAMILIES: [&str; 3] = ["DejaVu Sans", "Liberation Sans", "Noto Sans CJK JP"];

/// The units per em OpenType allows in `head` (16 to 16384).
const UNITS_PER_EM: std::ops::RangeInclusive<u16> = 16..=16384;

/// Whether every face in the font file `data` has a `head` table whose units per em OpenType allows.
/// A damaged file with 0 units per em gives infinite glyph advances, and krilla unwraps the box of
/// such a run, a panic that aborts the wasm instance (GHSA-fmx3-qwqc-h37c, found by fuzzing add_font).
pub(crate) fn usable_font_file(data: &[u8]) -> bool {
    FileRef::new(data).is_ok_and(|file| {
        file.fonts()
            .all(|font| font.is_ok_and(|font| font.head().is_ok_and(|head| UNITS_PER_EM.contains(&head.units_per_em()))))
    })
}

/// Each face and the metric-compatible face the docker image's fontconfig (30-metric-aliases.conf) picks for it.
pub(crate) const METRIC_ALIASES: [(&str, &str); 10] = [
    ("Calibri", "Carlito"),
    ("Calibri Light", "Carlito"),
    ("Cambria", "Caladea"),
    ("Arial", "Liberation Sans"),
    ("Helvetica", "Liberation Sans"),
    ("Arial Narrow", "Liberation Sans Narrow"),
    ("Times New Roman", "Liberation Serif"),
    ("Times", "Liberation Serif"),
    ("Courier New", "Liberation Mono"),
    ("Courier", "Liberation Mono"),
];

/// The metric-compatible face `METRIC_ALIASES` gives `face`, or `face` itself.
fn metric_alias(face: &str) -> &str {
    METRIC_ALIASES
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(face))
        .map_or(face, |(_, alias)| alias)
}

/// The Noto Sans CJK face Chromium on Linux takes, ahead of `FALLBACK_FAMILIES`, for a character the run's face
/// lacks, by the run's `lang`. Blink asks fontconfig once per character with the run's locale:
/// `FontCache::PlatformFallbackFontForCharacter` (blink/renderer/platform/fonts/linux/font_cache_linux.cc) passes
/// `FontDescription::LocaleOrDefault()` to `gfx::GetFallbackFontForChar` (ui/gfx/font_fallback_linux.cc), which
/// sets `FC_LANG`, runs `FcConfigSubstitute` and takes the first face of `FcFontSort` that has the character.
/// The run's own family is not in that pattern, so the fallback is sans-serif whatever the face. The docker
/// image's fonts-noto-cjk rules (/etc/fonts/conf.d/70-fonts-noto-cjk.conf) prepend one face per `lang`, compared
/// whole and case-insensitively, so `ko-KR`, `ja-JP` or `zh-Hant` match none. Measured with chrome-headless-shell
/// in that image (pdffonts): a listed `lang` draws Han, Kana, Hangul and even `☆` (which DejaVu Sans has) in its
/// face; any other `lang` keeps the default order, where Han, Kana and Hangul land on Noto Sans CJK JP.
pub(crate) const CJK_FALLBACK_BY_LANG: [(&str, &str); 5] = [
    ("ja", "Noto Sans CJK JP"),
    ("ko", "Noto Sans CJK KR"),
    ("zh-cn", "Noto Sans CJK SC"),
    ("zh-tw", "Noto Sans CJK TC"),
    ("zh-hk", "Noto Sans CJK HK"),
];

/// Requested face first, then its metric alias, then the run's fallback faces from the HTML (each target's chain,
/// which names the faces a character the run's face lacks is drawn in), each followed by its metric alias, then the
/// CJK face of the run's `lang` (`CJK_FALLBACK_BY_LANG`), then `FALLBACK_FAMILIES`, for HTML without a chain. A
/// face's alias is left out where `registered` says the face has a font: fontconfig gives Chromium the alias only for
/// a face it has no font for, so an installed Arial's missing U+2010 goes down the chain (Cambria Math), not to
/// Liberation Sans. Parley skips a fallback face without a font, as Chromium does. Emoji clusters additionally fall
/// through to the registered `emoji` generic family (see `add_font`).
pub(crate) fn family_stack(face: &str, fallback_faces: &[String], lang: Option<&str>, mut registered: impl FnMut(&str) -> bool) -> String {
    let quote = |s: &str| format!("\"{}\"", s.replace('"', ""));
    let mut with_alias = |family: &str| match metric_alias(family) {
        alias if alias == family || registered(family) => format!("{}, ", quote(family)),
        alias => format!("{}, {}, ", quote(family), quote(alias)),
    };
    let head = with_alias(face);
    let chain: String = fallback_faces.iter().map(|family| with_alias(family)).collect();
    let [dejavu, liberation, cjk] = FALLBACK_FAMILIES.map(quote);
    let by_lang = lang
        .and_then(|lang| CJK_FALLBACK_BY_LANG.iter().find(|(tag, _)| tag.eq_ignore_ascii_case(lang)))
        .map_or(String::new(), |(_, family)| format!("{}, ", quote(family)));
    format!("{head}{chain}{by_lang}{dejavu}, {liberation}, {cjk}")
}

/// A run face the renderer had no font for, neither the face nor its metric alias: its text was
/// drawn in a fallback face, so it can wrap differently from the deck's own font.
#[derive(Debug, PartialEq)]
pub struct MissingFont {
    pub face: String,
    /// The first registered face of `FALLBACK_FAMILIES`, the one Latin text was drawn in; `None`
    /// when no fallback is registered either (another registered face was used).
    pub used: Option<String>,
    /// `slide <n> '<object name>'` (or `#<index>` for an unnamed object) of each object asking for it.
    pub objects: BTreeSet<String>,
}

impl Renderer {
    /// Records the faces of `model`'s text runs (text boxes, shapes, table cells) and chart SVG
    /// `<text>` that no registered font provides: a lookup or two per run, once per document before drawing.
    pub(crate) fn find_missing_fonts(&mut self, model: &Presentation) {
        for (slide, position) in model.slides.iter().zip(1..) {
            let number = slide.number.unwrap_or(position);
            for (index, object) in slide.objects.iter().enumerate() {
                match object {
                    SlideObject::Text(o) => {
                        if let Some(text) = &o.text {
                            self.find_missing_in(text, number, index, &o.style);
                        }
                    }
                    SlideObject::Table(o) => {
                        for cell in o.table.rows.iter().flat_map(|row| &row.cells) {
                            self.find_missing_in(&cell.text, number, index, &o.style);
                        }
                    }
                    // A component's SVG is empty: its text is laid out by Blitz, not here.
                    SlideObject::Svg(o) => {
                        for item in &o.svg.items {
                            if let Item::Text(text) = item {
                                self.find_missing_face(&text.font_family, number, index, &o.style);
                            }
                        }
                    }
                    SlideObject::Shape(_) | SlideObject::Image(_) => {}
                }
            }
        }
    }

    /// `find_missing_fonts` for one text box of object `index` on slide `slide`.
    fn find_missing_in(&mut self, text: &TextBox, slide: u32, index: usize, style: &ObjectStyle) {
        for run in text.paragraphs.iter().flat_map(|paragraph| &paragraph.runs) {
            self.find_missing_face(&run.font_face, slide, index, style);
        }
    }

    /// Records `face` against object `index` on slide `slide` when no registered font, nor its metric alias, provides it.
    fn find_missing_face(&mut self, face: &str, slide: u32, index: usize, style: &ObjectStyle) {
        if self.has_family(face) || self.has_family(metric_alias(face)) {
            return;
        }
        let object = match &style.object_name {
            Some(name) => format!("slide {slide} '{name}'"),
            None => format!("slide {slide} #{index}"),
        };
        if let Some(missing) = self.missing_fonts.iter_mut().find(|missing| missing.face == face) {
            missing.objects.insert(object);
            return;
        }
        let used = FALLBACK_FAMILIES.into_iter().find(|family| self.has_family(family)).map(String::from);
        self.missing_fonts.push(MissingFont {
            face: face.to_owned(),
            used,
            objects: BTreeSet::from([object]),
        });
    }

    /// `family_stack` with the faces registered here.
    pub(crate) fn run_family_stack(&mut self, face: &str, fallback_faces: &[String], lang: Option<&str>) -> String {
        family_stack(face, fallback_faces, lang, |family| self.has_family(family))
    }

    /// Whether a registered font has the family `name` (case-insensitive, as parley matches it).
    fn has_family(&mut self, name: &str) -> bool {
        self.fonts.collection.family_id(&name.replace('"', "")).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Run, build};
    use crate::tests::{liberation_sans, noto_sans_cjk};
    use crate::text::layout::BoxLayout;
    use skrifa::{FontRef, MetadataProvider, string::StringId};

    #[test]
    fn maps_office_fonts_to_metric_aliases_then_latin_then_cjk() {
        for (face, alias) in [
            ("Arial", "Liberation Sans"),
            ("Times New Roman", "Liberation Serif"),
            ("Courier New", "Liberation Mono"),
            ("Calibri", "Carlito"),
            ("calibri light", "Carlito"),
            ("Cambria", "Caladea"),
        ] {
            assert_eq!(
                family_stack(face, &[], None, |_| false),
                format!("\"{face}\", \"{alias}\", \"DejaVu Sans\", \"Liberation Sans\", \"Noto Sans CJK JP\"")
            );
        }
        // A face without an alias is named once.
        assert_eq!(
            family_stack("Georgia", &[], None, |_| false),
            "\"Georgia\", \"DejaVu Sans\", \"Liberation Sans\", \"Noto Sans CJK JP\""
        );
    }

    #[test]
    fn strips_quotes_from_face_names() {
        assert!(family_stack("A\"rial", &[], None, |_| false).starts_with("\"Arial\", "));
    }

    #[test]
    fn puts_the_cjk_face_of_the_run_lang_before_the_latin_fallbacks() {
        let tail = "\"DejaVu Sans\", \"Liberation Sans\", \"Noto Sans CJK JP\"";
        for (lang, cjk) in [
            (Some("zh-CN"), "\"Noto Sans CJK SC\", "),
            (Some("zh-tw"), "\"Noto Sans CJK TC\", "),
            (Some("ZH-HK"), "\"Noto Sans CJK HK\", "),
            (Some("ja"), "\"Noto Sans CJK JP\", "),
            (Some("ko"), "\"Noto Sans CJK KR\", "),
            // No fontconfig rule names these: Chromium keeps the default order.
            (Some("ko-KR"), ""),
            (Some("zh-Hant"), ""),
            (Some("en-US"), ""),
            (None, ""),
        ] {
            assert_eq!(
                family_stack("Arial", &[], lang, |_| false),
                format!("\"Arial\", \"Liberation Sans\", {cjk}{tail}"),
                "{lang:?}"
            );
        }
    }

    #[test]
    fn draws_han_in_the_face_of_the_run_lang() {
        let (Some(sans), Some(cjk)) = (liberation_sans(), noto_sans_cjk()) else {
            return eprintln!("Liberation Sans or Noto Sans CJK not installed: lang fallback not checked");
        };
        let mut r = Renderer::new();
        r.add_font(sans);
        r.add_font(cjk);
        for (lang, family) in [
            (Some("zh-CN"), "Noto Sans CJK SC"),
            (Some("zh-TW"), "Noto Sans CJK TC"),
            (Some("ko"), "Noto Sans CJK KR"),
            (None, "Noto Sans CJK JP"),
        ] {
            let run = Run {
                language: lang.map(String::from),
                ..build::run("中", "Arial", 30.0)
            };
            assert_eq!(first_glyph_family(&mut r, run).as_deref(), Some(family), "{lang:?}");
        }
    }

    /// The family of the face `r` draws the first glyph of `run` in.
    fn first_glyph_family(r: &mut Renderer, run: Run) -> Option<String> {
        let mut layout = BoxLayout::default();
        r.fit_text(&build::text_box(vec![build::paragraph(vec![run], 36.0, 30.0)]), 400.0, 100.0, &mut layout);
        let line = layout.paras[0].layout.lines().next().expect("one line");
        let Some(parley::PositionedLayoutItem::GlyphRun(glyph_run)) = line.items().next() else {
            panic!("the line starts with a glyph run");
        };
        let font = glyph_run.run().font();
        FontRef::from_index(font.data.as_ref(), font.index)
            .ok()
            .and_then(|f| f.localized_strings(StringId::FAMILY_NAME).english_or_first())
            .map(|name| name.to_string())
    }

    #[test]
    fn finds_a_face_by_its_legacy_family_and_full_name() {
        let Some(sans) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: sub-family names not checked");
        };
        // Liberation Sans renamed as a Light weight of a family, as Calibri Light is: typographic family (name ID 16)
        // "Lorem Sans", legacy family (1) "Lorem Sans Light", full name (4) "Lorem Sans Light Book". The new name
        // table goes at the end of the file and its table record points there.
        let mut renamed = sans.clone();
        let names = [(1u16, "Lorem Sans Light"), (4, "Lorem Sans Light Book"), (16, "Lorem Sans")];
        let mut table = vec![0u8, 0];
        table.extend((names.len() as u16).to_be_bytes());
        table.extend((6 + 12 * names.len() as u16).to_be_bytes());
        let mut strings = Vec::new();
        for (id, name) in names {
            let utf16: Vec<u8> = name.encode_utf16().flat_map(u16::to_be_bytes).collect();
            for field in [3, 1, 0x409, id, utf16.len() as u16, strings.len() as u16] {
                table.extend(field.to_be_bytes());
            }
            strings.extend(utf16);
        }
        table.extend(strings);
        renamed.resize(renamed.len().next_multiple_of(4), 0);
        let tables = usize::from(u16::from_be_bytes([sans[4], sans[5]]));
        let record = (0..tables).map(|i| 12 + 16 * i).find(|&at| &sans[at..at + 4] == b"name").expect("a name table");
        let offset = renamed.len() as u32;
        renamed[record + 8..record + 12].copy_from_slice(&offset.to_be_bytes());
        renamed[record + 12..record + 16].copy_from_slice(&(table.len() as u32).to_be_bytes());
        renamed.extend(table);

        let mut r = Renderer::new();
        r.add_font(sans);
        assert_eq!(r.add_font(renamed), 1);
        for face in ["Lorem Sans", "Lorem Sans Light", "lorem sans light book"] {
            let run = build::run("x", face, 30.0);
            assert_eq!(first_glyph_family(&mut r, run).as_deref(), Some("Lorem Sans Light"), "{face}");
        }
        let text = |face: &str| build::text_box(vec![build::paragraph(vec![build::run("x", face, 30.0)], 36.0, 30.0)]);
        let style = || build::style(0.0, 0.0, 100.0, 50.0);
        r.find_missing_fonts(&build::deck(vec![
            build::text_object(style(), text("Lorem Sans Light")),
            build::text_object(style(), text("Lorem Sans Light Book")),
        ]));
        assert_eq!(r.missing_fonts, vec![]);
    }

    #[test]
    fn puts_the_run_fallback_faces_after_its_face_with_their_aliases() {
        let chain = ["Arial", "Cambria Math"].map(String::from);
        assert_eq!(
            family_stack("Calibri", &chain, Some("zh-CN"), |_| false),
            r#""Calibri", "Carlito", "Arial", "Liberation Sans", "Cambria Math", "Noto Sans CJK SC", "DejaVu Sans", "Liberation Sans", "Noto Sans CJK JP""#
        );
        // An installed face takes no alias: what it lacks goes down the chain, as in Chromium.
        let chain = ["Cambria Math"].map(String::from);
        assert_eq!(
            family_stack("Arial", &chain, None, |family| family == "Arial"),
            r#""Arial", "Cambria Math", "DejaVu Sans", "Liberation Sans", "Noto Sans CJK JP""#
        );
    }

    #[test]
    fn draws_a_character_in_the_first_fallback_face_that_has_a_font() {
        let (Some(sans), Some(cjk)) = (liberation_sans(), noto_sans_cjk()) else {
            return eprintln!("Liberation Sans or Noto Sans CJK not installed: fallback faces not checked");
        };
        let mut r = Renderer::new();
        r.add_font(sans);
        r.add_font(cjk);
        // No font for Yu Gothic or PMingLiU: the chain falls through to its next face, ahead of the lang's.
        let run = Run {
            fallback_faces: ["Yu Gothic", "PMingLiU", "Noto Sans CJK KR"].map(String::from).to_vec(),
            language: Some("zh-CN".into()),
            ..build::run("中", "Arial", 30.0)
        };
        assert_eq!(first_glyph_family(&mut r, run).as_deref(), Some("Noto Sans CJK KR"));
        // No face of the chain has a font: the renderer's own fallback, as without a chain.
        let run = Run {
            fallback_faces: ["Yu Gothic", "PMingLiU"].map(String::from).to_vec(),
            ..build::run("中", "Arial", 30.0)
        };
        assert_eq!(first_glyph_family(&mut r, run).as_deref(), Some("Noto Sans CJK JP"));
    }

    #[test]
    fn draws_a_cluster_in_a_later_face_that_has_it_as_written_before_decomposing_it() {
        let (Some(sans), Some(cjk)) = (liberation_sans(), noto_sans_cjk()) else {
            return eprintln!("Liberation Sans or Noto Sans CJK not installed: composed clusters not checked");
        };
        let mut r = Renderer::new();
        r.add_font(sans);
        r.add_font(cjk);
        // Liberation Sans lacks ≮ but has < and U+0338; Noto Sans CJK has ≮, as PowerPoint draws it in Cambria Math (#947).
        let fallback_faces = ["Noto Sans CJK KR"].map(String::from).to_vec();
        let run = Run {
            fallback_faces: fallback_faces.clone(),
            ..build::run("\u{226E}", "Arial", 30.0)
        };
        assert_eq!(first_glyph_family(&mut r, run).as_deref(), Some("Noto Sans CJK KR"));
        // Written decomposed, the face maps it as written.
        let run = Run {
            fallback_faces,
            ..build::run("<\u{338}", "Arial", 30.0)
        };
        assert_eq!(first_glyph_family(&mut r, run).as_deref(), Some("Liberation Sans"));
    }

    #[test]
    fn reports_faces_without_a_font_or_alias_by_object() {
        let Some(font) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: missing fonts not checked");
        };
        let mut r = Renderer::new();
        r.add_font(font);
        let text = |face: &str| build::text_box(vec![build::paragraph(vec![build::run("x", face, 30.0)], 36.0, 30.0)]);
        let named = |name: &str| {
            let mut style = build::style(0.0, 0.0, 100.0, 50.0);
            style.object_name = Some(name.into());
            style
        };
        let deck = build::deck(vec![
            build::text_object(named("Title"), text("NoSuchFont")),
            build::text_object(build::style(0.0, 0.0, 100.0, 50.0), text("NoSuchFont")),
            // Arial resolves to its metric alias, Liberation Sans itself is registered.
            build::text_object(named("Body"), text("Arial")),
            build::text_object(named("Body"), text("liberation sans")),
            // No font and no metric alias: reported.
            build::text_object(named("Note"), text("Segoe UI")),
        ]);
        r.find_missing_fonts(&deck);
        assert_eq!(
            r.missing_fonts,
            vec![
                MissingFont {
                    face: "NoSuchFont".into(),
                    used: Some("Liberation Sans".into()),
                    objects: BTreeSet::from(["slide 1 #1".into(), "slide 1 'Title'".into()]),
                },
                MissingFont {
                    face: "Segoe UI".into(),
                    used: Some("Liberation Sans".into()),
                    objects: BTreeSet::from(["slide 1 'Note'".into()]),
                }
            ]
        );
    }

    #[test]
    fn reports_chart_text_faces_without_a_font_or_alias() {
        use crate::profile::svg::tests::chart;
        use crate::profile::tests::document;
        let Some(font) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: missing chart fonts not checked");
        };
        let mut r = Renderer::new();
        r.add_font(font);
        // Arial resolves to its metric alias; NoSuchFont, inherited by two <text>s, is reported once.
        let svg = r#"<text font-family="Arial" font-size="12" x="0" y="10">a</text>
<g font-family="NoSuchFont" font-size="12"><text x="0" y="20">b</text><text x="0" y="30">c</text></g>"#;
        r.render_html(&document(&chart(svg))).unwrap();
        assert_eq!(
            r.missing_fonts,
            vec![MissingFont {
                face: "NoSuchFont".into(),
                used: Some("Liberation Sans".into()),
                objects: BTreeSet::from(["slide 1 'Chart 0'".into()]),
            }]
        );
        r.render_html(&document(&chart(&svg.replace("NoSuchFont", "Liberation Sans")))).unwrap();
        assert!(r.missing_fonts.is_empty());
    }

    #[test]
    fn draws_chart_text_in_an_embedded_face_without_reporting_it() {
        use crate::profile::svg::tests::chart;
        use crate::profile::tests::document;
        use base64::Engine;
        let (Some(liberation), Some(cjk)) = (liberation_sans(), noto_sans_cjk()) else {
            return eprintln!("Liberation Sans or Noto Sans CJK not installed: embedded chart fonts not checked");
        };
        let mut r = Renderer::new();
        r.add_font(cjk);
        let plain = document(&chart(r#"<text font-family="Embedded Sans" font-size="12" x="0" y="10">a</text>"#));
        let uri = base64::engine::general_purpose::STANDARD.encode(&liberation);
        let rule = format!(
            r#"<style id="pdflapas-fonts">@font-face {{ font-family: "Embedded Sans"; font-style: normal; font-weight: 400; src: url(data:font/ttf;base64,{uri}); }}</style></head>"#
        );
        let embedded = plain.replacen("</head>", &rule, 1);
        let has_liberation = |pdf: &[u8]| pdf.windows(14).any(|w| w == b"LiberationSans");
        // A render without the rule first: the next one still finds the embedded face, and the one after misses it again.
        for (html, drawn_embedded) in [(&plain, false), (&embedded, true), (&plain, false)] {
            let pdf = r.render_html(html).unwrap();
            assert_eq!(has_liberation(&pdf), drawn_embedded);
            assert_eq!(r.missing_fonts.is_empty(), drawn_embedded);
        }
    }
}
