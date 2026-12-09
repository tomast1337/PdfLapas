//! Component objects (`render/component.ts`): the common box around the markup a component
//! definition rendered.
//!
//! The box is read here; its markup is kept verbatim and laid out with the render's fonts by
//! `crate::component` (Blitz), which fails on what it does not draw, naming the element and property.

use super::allow;
use super::dom::{Dom, Element};
use super::object::{BOX_ATTRS, BOX_CSS, BoxPaint, object_style};
use super::style::Style;
use crate::model::{ComponentMarkup, SvgObject};
use crate::svg::{Fit, Svg};

const COMPONENT_ATTRS: &[&str] = &["data-component-type", "data-component-version"];

/// A `.slide-component` object: the common box (`position: absolute; overflow: hidden`) and its markup.
pub(crate) fn object(dom: &Dom<'_>, element: &Element<'_>) -> Result<SvgObject, String> {
    let style = Style::of(element)?;
    allow(element, &style, &[BOX_ATTRS, COMPONENT_ATTRS], &[BOX_CSS, &["position", "overflow"]])?;
    if style.get("position") != Some("absolute") || style.get("overflow") != Some("hidden") {
        return Err("a component object must have 'position: absolute' and 'overflow: hidden'".into());
    }
    let object_style = object_style(element, &style, BoxPaint::OnBox)?;
    if object_style.geometry.width.is_none() || object_style.geometry.height.is_none() {
        return Err("a component object must have a px width and height".into());
    }
    let kind = element.attr("data-component-type")?.ok_or("attribute 'data-component-type' is missing")?;
    let version = element.attr("data-component-version")?.ok_or("attribute 'data-component-version' is missing")?;
    Ok(SvgObject {
        style: object_style,
        svg: Svg {
            view_box: None,
            fit: Fit::CENTER_MEET,
            size: None,
            items: Vec::new(),
            gradients: Vec::new(),
            clips: Vec::new(),
        },
        component: Some(ComponentMarkup {
            label: format!("component '{kind}' v{version}"),
            html: dom.outer_html(element)?.to_owned(),
            ops: Vec::new(),
        }),
    })
}

#[cfg(test)]
mod tests {
    use crate::model::SlideObject;
    use crate::profile::parse;
    use crate::profile::tests::{PROGRESS, document};

    #[test]
    fn keeps_the_host_and_its_markup_verbatim() {
        let Some(SlideObject::Svg(object)) = parse(&document(PROGRESS)).unwrap().slides.pop().and_then(|mut s| s.objects.pop()) else {
            panic!("no component")
        };
        let component = object.component.unwrap();
        assert_eq!(
            (component.label.as_str(), component.html.as_str()),
            ("component 'fixture/progress' v1", PROGRESS)
        );
        assert!(object.svg.items.is_empty());
    }

    #[test]
    fn rejects_component_boxes_outside_the_profile() {
        for (from, to) in [
            ("position: absolute; ", ""),
            ("overflow: hidden;", "overflow: visible;"),
            ("height: 48px; ", ""),
            (r#" data-component-type="fixture/progress""#, ""),
            ("transform-origin: center;", "transform-origin: center; padding: 1px;"),
            ("data-object-name", "data-props"),
        ] {
            assert!(PROGRESS.contains(from), "{from}");
            let error = parse(&document(&PROGRESS.replacen(from, to, 1))).err().unwrap_or_default();
            assert!(error.starts_with("slide 1: object "), "{to}: {error}");
        }
    }
}
