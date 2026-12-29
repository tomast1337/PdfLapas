//! Font family fallback stacks, and the run faces a render could not use.

use std::collections::{BTreeSet, HashMap};

use parley::FontWeight;
use parley::setting::{FontVariation, Tag};
use skrifa::raw::FileRef;
use skrifa::raw::TableProvider;
use skrifa::raw::tables::stat::{AxisValue, AxisValueTableFlags};
use skrifa::string::StringId;
use skrifa::{FontRef, MetadataProvider};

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
        if self.has_family(face) || self.has_family(metric_alias(face)) || self.legacy_family(face).is_some() {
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
        let face = self.legacy_family(face).map_or_else(|| face.to_owned(), |(family, _)| family);
        family_stack(&face, fallback_faces, lang, |family| self.has_family(family))
    }

    /// The weight a run of `face` is laid out at: bold, else the weight of the face whose legacy family `face` is.
    pub(crate) fn run_weight(&mut self, face: &str, bold: bool) -> FontWeight {
        match self.legacy_family(face) {
            _ if bold => FontWeight::BOLD,
            Some((_, weight)) => weight,
            None => FontWeight::NORMAL,
        }
    }

    /// The family and weight of the face whose legacy family (name ID 1) `face` is, when no font has `face` as its family.
    fn legacy_family(&mut self, face: &str) -> Option<(String, FontWeight)> {
        if self.has_family(face) {
            return None;
        }
        self.legacy_families.get(&face.to_ascii_lowercase()).cloned()
    }

    /// Whether a registered font has the family `name` (case-insensitive, as parley matches it).
    fn has_family(&mut self, name: &str) -> bool {
        self.fonts.collection.family_id(&name.replace('"', "")).is_some()
    }
}

const WGHT: Tag = Tag::new(b"wght");
/// The `wght` of a family's Bold, the instance a bold run takes.
const BOLD_WEIGHT: f32 = 700.0;
const REGULAR_WEIGHT: f32 = 400.0;

/// A variable font's named instance (fvar) under the family Windows, so PowerPoint, lists it by: the font's typographic
/// family followed by the STAT names of its location in STAT's axis order, but for an elidable one (Regular) and Bold,
/// the bold of the family without it ("Segoe UI Variable Display Semibold", "Segoe UI Variable Display" at 400 and
/// 700). `packages/pptxgenjs/src/fontMetrics.ts`'s readVariableInstances names them alike for the metrics.
pub(crate) struct NamedInstance {
    pub(crate) family: String,
    pub(crate) weight: f32,
    /// Its location in user coordinates, an entry per fvar axis.
    pub(crate) variations: Vec<FontVariation>,
}

/// A normalized location's coordinates (F2Dot14 bits) without its trailing default ones: the key a named instance's
/// location and a shaped run's are compared by.
pub(crate) fn coords_key(coords: impl Iterator<Item = i16>) -> Vec<i16> {
    let mut key: Vec<i16> = coords.collect();
    while key.last() == Some(&0) {
        key.pop();
    }
    key
}

/// The location a run of `face` is shaped at when `face` is a named instance's family (`Renderer::font_instances`):
/// its Bold's for a bold run, else its other one's.
pub(crate) fn instance_variations<'a>(instances: &'a HashMap<String, Vec<NamedInstance>>, face: &str, bold: bool) -> Option<&'a [FontVariation]> {
    let family = instances.get(&face.to_ascii_lowercase())?;
    family
        .iter()
        .find(|instance| (instance.weight == BOLD_WEIGHT) == bold)
        .or(family.first())
        .map(|instance| instance.variations.as_slice())
}

/// `font`'s named instances (NamedInstance), one per family and weight; none for a static font or one without STAT.
pub(crate) fn named_instances(font: &FontRef) -> Vec<NamedInstance> {
    let (Ok(fvar), Ok(stat)) = (font.fvar(), font.stat()) else {
        return Vec::new();
    };
    let (Ok(axes), Ok(records), Ok(design)) = (fvar.axes(), fvar.instances(), stat.design_axes()) else {
        return Vec::new();
    };
    let string = |id: StringId| font.localized_strings(id).english_or_first().map(|name| name.to_string());
    let Some(base) = string(StringId::TYPOGRAPHIC_FAMILY_NAME).or_else(|| string(StringId::FAMILY_NAME)) else {
        return Vec::new();
    };
    // STAT's axis values of formats 1 to 3: the axis, its order in names, the name ("" when elidable), the nominal
    // value and the range it covers (a format 2 range, else the value).
    let mut values: Vec<(Tag, u16, String, f32, f32, f32)> = Vec::new();
    if let Some(Ok(array)) = stat.offset_to_axis_values() {
        for value in array.axis_values().iter().flatten() {
            let (axis, flags, name, at, min, max) = match &value {
                AxisValue::Format1(v) => (v.axis_index(), v.flags(), v.value_name_id(), v.value(), v.value(), v.value()),
                AxisValue::Format2(v) => (
                    v.axis_index(),
                    v.flags(),
                    v.value_name_id(),
                    v.nominal_value(),
                    v.range_min_value(),
                    v.range_max_value(),
                ),
                AxisValue::Format3(v) => (v.axis_index(), v.flags(), v.value_name_id(), v.value(), v.value(), v.value()),
                AxisValue::Format4(_) => continue,
            };
            let Some(record) = design.get(usize::from(axis)) else {
                continue;
            };
            let name = if flags.contains(AxisValueTableFlags::ELIDABLE_AXIS_VALUE_NAME) {
                None
            } else {
                string(name)
            };
            values.push((
                Tag::new(&record.axis_tag().to_be_bytes()),
                record.axis_ordering(),
                name.unwrap_or_default(),
                at.to_f32(),
                min.to_f32(),
                max.to_f32(),
            ));
        }
    }
    values.sort_by_key(|value| value.1);
    let mut instances: Vec<NamedInstance> = Vec::new();
    for record in records.iter().flatten() {
        let variations: Vec<FontVariation> = axes
            .iter()
            .zip(record.coordinates)
            .map(|(axis, at)| FontVariation::new(Tag::new(&axis.axis_tag().to_be_bytes()), at.get().to_f32()))
            .collect();
        let weight = variations.iter().find(|v| v.tag == WGHT).map_or(REGULAR_WEIGHT, |v| v.value);
        // Per axis the value whose range holds the instance with the nearest nominal value: (axis, name, distance).
        let mut named: Vec<(Tag, &str, f32)> = Vec::new();
        for (tag, _, name, at, min, max) in &values {
            let Some(here) = variations.iter().find(|v| v.tag == *tag).map(|v| v.value) else {
                continue;
            };
            if here < *min || here > *max {
                continue;
            }
            let name = if *tag == WGHT && weight == BOLD_WEIGHT { "" } else { name.as_str() };
            let distance = (here - at).abs();
            match named.iter_mut().find(|seen| seen.0 == *tag) {
                Some(seen) if distance < seen.2 => *seen = (*tag, name, distance),
                Some(_) => {}
                None => named.push((*tag, name, distance)),
            }
        }
        let mut family = base.clone();
        for (_, name, _) in &named {
            if !name.is_empty() {
                family.push(' ');
                family.push_str(name);
            }
        }
        if family.len() > base.len() && !instances.iter().any(|seen| seen.family == family && seen.weight == weight) {
            instances.push(NamedInstance { family, weight, variations });
        }
    }
    instances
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

    /// `font` with `tables` added or replacing its own of the same tag, its table directory rebuilt (checksums 0).
    fn with_tables(font: &[u8], tables: &[(&[u8; 4], Vec<u8>)]) -> Vec<u8> {
        let count = usize::from(u16::from_be_bytes([font[4], font[5]]));
        let mut all: Vec<([u8; 4], Vec<u8>)> = tables.iter().map(|(tag, bytes)| (**tag, bytes.clone())).collect();
        for record in (0..count).map(|i| 12 + 16 * i) {
            let tag: [u8; 4] = font[record..record + 4].try_into().expect("a tag");
            let field = |at: usize| u32::from_be_bytes(font[record + at..record + at + 4].try_into().expect("a field")) as usize;
            if !all.iter().any(|(seen, _)| *seen == tag) {
                all.push((tag, font[field(8)..field(8) + field(12)].to_vec()));
            }
        }
        all.sort_by_key(|(tag, _)| *tag);
        let mut out = font[..4].to_vec();
        out.extend((all.len() as u16).to_be_bytes());
        out.extend([0u8; 6]);
        let mut offset = 12 + 16 * all.len();
        let mut data = Vec::new();
        for (tag, bytes) in &all {
            out.extend(tag);
            out.extend([0u8; 4]);
            out.extend((offset as u32).to_be_bytes());
            out.extend((bytes.len() as u32).to_be_bytes());
            data.extend(bytes);
            data.resize(data.len().next_multiple_of(4), 0);
            offset = 12 + 16 * all.len() + data.len();
        }
        out.extend(data);
        out
    }

    /// Big-endian 16-bit words.
    fn words(values: &[i32]) -> Vec<u8> {
        values.iter().flat_map(|&v| (v as u16).to_be_bytes()).collect()
    }

    #[test]
    fn shapes_and_draws_a_named_instance_family_at_its_location() {
        let Some(sans) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: named instances not checked");
        };
        // Liberation Sans made variable in name only: axes opsz 6-12-36 and wght 100-400-900 (no gvar), instances
        // Display Regular, Semibold and Bold at opsz 36; STAT names opsz 18 and up Display, wght 600 Semibold and 700
        // Bold, 400 Regular (elidable). Windows lists them as "Lorem Sans Display" (Regular and Bold) and "Lorem Sans
        // Display Semibold".
        let fixed = |v: i32| [v, 0];
        let mut fvar = vec![1, 0, 16, 2, 2, 20, 3, 12, 0x6f70, 0x737a];
        fvar.extend(fixed(6).iter().chain(&fixed(12)).chain(&fixed(36)));
        fvar.extend([0, 256, 0x7767, 0x6874]);
        fvar.extend(fixed(100).iter().chain(&fixed(400)).chain(&fixed(900)));
        fvar.extend([0, 257]);
        for wght in [400, 600, 700] {
            fvar.extend([258, 0]);
            fvar.extend(fixed(36).iter().chain(&fixed(wght)));
        }
        let mut stat = vec![1, 1, 8, 2, 0, 20, 4, 0, 36, 2, 0x6f70, 0x737a, 256, 0, 0x7767, 0x6874, 257, 1, 8, 28, 40, 52];
        stat.extend([2, 0, 0, 261]);
        stat.extend(fixed(36).iter().chain(&fixed(18)).chain(&fixed(36)));
        for (flags, name, wght) in [(2, 2, 400), (0, 262, 600), (0, 263, 700)] {
            stat.extend([1, 1, flags, name]);
            stat.extend(fixed(wght));
        }
        let names = [
            (1, "Lorem Sans"),
            (2, "Regular"),
            (16, "Lorem Sans"),
            (261, "Display"),
            (262, "Semibold"),
            (263, "Bold"),
        ];
        let mut name = vec![0, names.len() as i32, 6 + 12 * names.len() as i32];
        let mut text: Vec<i32> = Vec::new();
        for (id, value) in names {
            name.extend([3, 1, 0x409, id, 2 * value.len() as i32, 2 * text.len() as i32]);
            text.extend(value.encode_utf16().map(i32::from));
        }
        name.extend(text);
        let variable = with_tables(&sans, &[(b"fvar", words(&fvar)), (b"STAT", words(&stat)), (b"name", words(&name))]);
        let instances = named_instances(&FontRef::new(&variable).expect("a font"));
        let listed: Vec<(&str, f32)> = instances.iter().map(|i| (i.family.as_str(), i.weight)).collect();
        assert_eq!(
            listed,
            [
                ("Lorem Sans Display", 400.0),
                ("Lorem Sans Display Semibold", 600.0),
                ("Lorem Sans Display", 700.0)
            ]
        );

        let mut r = Renderer::new();
        r.add_font(sans);
        r.add_font(variable);
        // The run's normalized location: opsz at its max (1.0), wght at 0, 0.6 (700) or 0.4 (600), in F2Dot14.
        for (face, bold, coords) in [
            ("Lorem Sans Display", false, vec![0x4000]),
            ("Lorem Sans Display", true, vec![0x4000, 9831]),
            ("lorem sans display semibold", false, vec![0x4000, 6554]),
        ] {
            let mut run = build::run("x", face, 30.0);
            run.bold = bold;
            let mut layout = BoxLayout::default();
            r.fit_text(&build::text_box(vec![build::paragraph(vec![run], 36.0, 30.0)]), 400.0, 100.0, &mut layout);
            let line = layout.paras[0].layout.lines().next().expect("one line");
            let Some(parley::PositionedLayoutItem::GlyphRun(glyph_run)) = line.items().next() else {
                panic!("the line starts with a glyph run");
            };
            let shaped: Vec<i16> = glyph_run.run().normalized_coords().iter().map(|c| c.to_bits()).collect();
            assert_eq!(coords_key(shaped.iter().copied()), coords, "{face} bold {bold}");
            // Drawn at the instance's location, not the default one.
            let font = glyph_run.run().font().clone();
            assert!(r.instance_locations.contains_key(&(font.data.id(), coords.clone())), "{face} bold {bold}");
            assert!(r.pdf_font(&font, &shaped).is_some());
            assert!(r.pdf_fonts.keys().any(|(_, _, key)| *key == coords), "{face} bold {bold}");
        }
    }

    /// The family of the face `r` draws the first glyph of `run` in.
    fn first_glyph_family(r: &mut Renderer, run: Run) -> Option<String> {
        let mut layout = BoxLayout::default();
        r.fit_text(&build::text_box(vec![build::paragraph(vec![run], 36.0, 30.0)]), 400.0, 100.0, &mut layout);
        first_family(&layout.paras[0].layout)
    }

    /// The legacy family (name ID 1) of the face `layout` draws its first glyph in.
    fn first_family(layout: &parley::Layout<crate::text::layout::Brush>) -> Option<String> {
        let line = layout.lines().next().expect("one line");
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
        let renamed = renamed(&sans, &[(1u16, "Lorem Sans Light"), (4, "Lorem Sans Light Book"), (16, "Lorem Sans")]);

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

    /// `font` (a TrueType file) with a name table of `names` (name ID, English name) in place of its own, which goes at
    /// the end of the file, its table record pointing there.
    fn renamed(font: &[u8], names: &[(u16, &str)]) -> Vec<u8> {
        let mut renamed = font.to_vec();
        let mut table = vec![0u8, 0];
        table.extend((names.len() as u16).to_be_bytes());
        table.extend((6 + 12 * names.len() as u16).to_be_bytes());
        let mut strings = Vec::new();
        for &(id, name) in names {
            let utf16: Vec<u8> = name.encode_utf16().flat_map(u16::to_be_bytes).collect();
            for field in [3, 1, 0x409, id, utf16.len() as u16, strings.len() as u16] {
                table.extend(field.to_be_bytes());
            }
            strings.extend(utf16);
        }
        table.extend(strings);
        renamed.resize(renamed.len().next_multiple_of(4), 0);
        let record = table_record(font, b"name");
        let offset = renamed.len() as u32;
        renamed[record + 8..record + 12].copy_from_slice(&offset.to_be_bytes());
        renamed[record + 12..record + 16].copy_from_slice(&(table.len() as u32).to_be_bytes());
        renamed.extend(table);
        renamed
    }

    /// Where the table record of `tag` starts in `font`, a TrueType file.
    fn table_record(font: &[u8], tag: &[u8; 4]) -> usize {
        let tables = usize::from(u16::from_be_bytes([font[4], font[5]]));
        (0..tables).map(|i| 12 + 16 * i).find(|&at| &font[at..at + 4] == tag).expect("the table")
    }

    // #942: PowerPoint finds "Yu Gothic Light" and "Yu Gothic Medium", faces of collection files whose typographic family
    // is Yu Gothic. A collection's legacy family resolves to its typographic family at the face's weight: here a
    // collection of Liberation Sans as "Lorem Sans Light" (typographic "Lorem Sans", weight 300) and as itself.
    #[test]
    fn finds_a_collection_face_by_its_legacy_family_at_its_weight() {
        let Some(sans) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: collection legacy families not checked");
        };
        let collection = collection(&[light(&sans), sans.clone()]);

        let mut r = Renderer::new();
        assert_eq!(r.add_font(collection), 2);
        let run = build::run("x", "Lorem Sans Light", 30.0);
        assert_eq!(first_glyph_family(&mut r, run).as_deref(), Some("Lorem Sans Light"));
        assert_eq!(r.run_weight("lorem sans light", false), FontWeight::new(300.0));
        assert_eq!(r.run_weight("Lorem Sans Light", true), FontWeight::BOLD);
        assert_eq!(r.run_weight("Liberation Sans", false), FontWeight::NORMAL);
        let text = build::text_box(vec![build::paragraph(vec![build::run("x", "Lorem Sans Light", 30.0)], 36.0, 30.0)]);
        r.find_missing_fonts(&build::deck(vec![build::text_object(build::style(0.0, 0.0, 100.0, 50.0), text)]));
        assert_eq!(r.missing_fonts, vec![]);
    }

    // A chart's text names a legacy family as a text run does: "Lorem Sans Light" lays out in the Light face of Lorem
    // Sans, not in its Regular.
    #[test]
    fn lays_out_a_chart_line_of_a_legacy_family_at_its_weight() {
        let Some(sans) = liberation_sans() else {
            return eprintln!("Liberation Sans not installed: chart legacy families not checked");
        };
        let mut r = Renderer::new();
        let regular = renamed(&sans, &[(1u16, "Lorem Sans"), (2, "Regular")]);
        assert_eq!(r.add_font(collection(&[light(&sans), regular])), 2);
        let layout = r.layout_line("x", "Lorem Sans Light", 30.0, FontWeight::NORMAL, parley::FontStyle::Normal);
        assert_eq!(first_family(&layout).as_deref(), Some("Lorem Sans Light"));
    }

    /// Liberation Sans `sans` as "Lorem Sans Light", the weight 300 face of the typographic family "Lorem Sans".
    fn light(sans: &[u8]) -> Vec<u8> {
        let mut light = renamed(sans, &[(1u16, "Lorem Sans Light"), (2, "Regular"), (16, "Lorem Sans"), (17, "Light")]);
        let os2 = u32::from_be_bytes(light[table_record(&light, b"OS/2") + 8..][..4].try_into().expect("an offset")) as usize;
        light[os2 + 4..os2 + 6].copy_from_slice(&300u16.to_be_bytes());
        light
    }

    /// A collection file of two `faces` (TrueType files): its header, then each face with its table offsets moved to
    /// where it starts.
    fn collection(faces: &[Vec<u8>; 2]) -> Vec<u8> {
        let mut collection = b"ttcf\0\x01\0\0\0\0\0\x02".to_vec();
        let first = 20;
        let second = first + faces[0].len().next_multiple_of(4);
        collection.extend((first as u32).to_be_bytes());
        collection.extend((second as u32).to_be_bytes());
        for (face, start) in [(&faces[0], first), (&faces[1], second)] {
            let mut face = face.clone();
            for table in 0..usize::from(u16::from_be_bytes([face[4], face[5]])) {
                let at = 12 + 16 * table + 8;
                let offset = u32::from_be_bytes(face[at..at + 4].try_into().expect("an offset")) + start as u32;
                face[at..at + 4].copy_from_slice(&offset.to_be_bytes());
            }
            face.resize(face.len().next_multiple_of(4), 0);
            collection.extend(face);
        }
        collection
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
