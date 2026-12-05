// Draws one slide container: its background, then each object in paint order with the common box
// (docs/HTML_PROFILE.md "Slide objects"): position, size, rotation, flips, opacity, fill and line.
import { assertLinkUrl, degreesToRadians } from "@pdflapas/model";
import { color, type Parsed, px, readStyle, type Style, take, takePx } from "./css";
import { attribute, children, type Element, hasAttribute, hasClass } from "./dom";
import { type Effect, shadowEffect } from "./effect/index";
import { drawImage } from "./image";
import { captureFill, captureStroke, dash, fill, type Paint, stroke } from "./paint";
import { PDF_MITER_LIMIT } from "./path";
import { drawShapeSvg } from "./shape";
import { drawSvgChart } from "./svgImage";
import { drawTable } from "./table";
import { drawLayout, type Frame, layoutBox, turnBox } from "./text/draw";
import { readTextBox, reportUnread } from "./text/read";

const TRANSFORM_PART = /(rotate|scaleX|scaleY)\(([^)]*)\)/g;
const DROP_SHADOW = /^drop-shadow\((.*)\)$/;
/** pdf-core's warning for an inner shadow it does not draw (on anything but a picture). */
const INNER_SHADOW_NOT_DRAWN = "inner shadow not rendered";
/** Object-box properties the renderer does not need to draw: `toHtml()` states them for Chromium's layout. */
const BOX_LAYOUT: ReadonlySet<string> = new Set(["transform-origin", "position", "overflow", "box-sizing", "white-space", "overflow-wrap"]);
/** What a component's box may state (pdf-core's profile/component.rs): its size and its paint. */
const COMPONENT_BOX: ReadonlySet<string> = new Set(["width", "height", "background", "background-color"]);

export type SlideContext = {
    readonly paint: (object: string) => Omit<Paint, "opacity">;
    readonly report: (what: string) => void;
};

type Box = {
    readonly rotation: number;
    readonly flipH: boolean;
    readonly flipV: boolean;
    readonly opacity: number;
} & Frame;

/** The box's own fill and line (objects without SVG geometry). A text box's line is centred on its edge, as in DrawingML. */
function drawBoxPaint(element: Element, style: Style, paint: Paint, frame: Frame): void {
    const background = color(take(style, "background-color", ""));
    const borderStyle = take(style, "border-style", "none");
    const borderWidth = takePx(style, "border-width", 0);
    const borderColor = color(take(style, "border-color", ""));
    const dashArray = attribute(element, "data-line-dash-array", "");
    const doc = paint.doc;
    const trace = (pen: PDFKit.PDFDocument) => pen.rect(frame.x, frame.y, frame.width, frame.height);

    if (background.kind === "parsed" && background.value.alpha > 0) {
        fill(paint, background.value);
        trace(doc).fill();
        captureFill(paint, background.value.alpha, trace);
    }

    if (borderStyle === "none" || borderColor.kind === "invalid" || borderWidth <= 0) {
        return;
    }

    if (borderStyle !== "solid" && borderStyle !== "dashed") {
        paint.report(`border-style '${borderStyle}' is drawn solid`);
    }

    doc.save();
    stroke(paint, borderColor.value, borderWidth);
    const dashes = borderStyle === "dashed" && dashArray ? dashArray.split(/[\s,]+/).map(Number) : [];

    if (dash(doc, dashes)) {
        trace(doc).stroke();
        captureStroke(paint, borderColor.value.alpha, { width: borderWidth, cap: "butt", join: "miter", miterLimit: PDF_MITER_LIMIT, dashes }, trace);
    }

    doc.restore();
}

/** A component box's `width` or `height`: px, % of its parent's, or 0. */
function componentLength(value: string, parent: number): Parsed<number> {
    const percent = /^(\d*\.?\d+)%$/.exec(value)?.[1];

    if (percent !== undefined) {
        return { kind: "parsed", value: (Number(percent) / 100) * parent };
    }

    return value === "0" ? { kind: "parsed", value: 0 } : px(value);
}

/** Draws the object `element` in its box, transformed, with its link. */
function drawBox(element: Element, style: Style, paint: Paint, box: Box): void {
    const doc = paint.doc;
    const report = paint.report;

    doc.save();
    // The box `transform` (rotation, flips) about the box centre, as CSS `transform-origin: center` applies it.
    if (box.rotation || box.flipH || box.flipV) {
        const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];

        doc.translate(cx, cy);
        if (box.rotation) {
            doc.rotate(box.rotation);
        }

        if (box.flipH || box.flipV) {
            doc.scale(box.flipH ? -1 : 1, box.flipV ? -1 : 1);
        }

        doc.translate(-cx, -cy);
    }

    if (hasClass(element, "slide-text")) {
        const text = readTextBox(element, style, paint.report);
        const svg = children(element).find(child => hasClass(child, "shape-svg"));
        const first = text.kind === "text" ? turnBox(text.box, box) : undefined;
        const laid = first ? layoutBox(paint, first.box, first.frame) : undefined;
        // `fit: resize` grows the box (its fill, line and shape) to the text. A turned box grows down by its lines' extent
        // across it, as pdf-core grows it, its lines still wrapped at the stored height: only where the frame sits moves.
        let grown = box.height;

        if (laid && first && text.kind === "text" && first.box.direction === "horizontal") {
            grown = Math.max(box.height, laid.height);
        } else if (laid && text.kind === "text" && text.box.fit.kind === "resize") {
            grown = Math.max(box.height, laid.layout.height + text.box.padding[0] + text.box.padding[2]);
        }

        const frame = { ...box, height: grown };
        const turned = text.kind === "text" && grown !== box.height && first?.box.direction !== "horizontal" ? turnBox(text.box, frame) : first;

        drawBoxPaint(element, style, paint, frame);
        if (svg) {
            drawShapeSvg(svg, paint, frame);
        }

        if (laid && turned && text.kind === "text") {
            const [, right, , left] = text.box.padding;
            const transformed = text.box.mirrored || turned.box.direction !== "horizontal";

            if (transformed) {
                doc.save();
            }

            // The mirrored text area flips about its middle, as `.text-content` `transform: scaleX(-1)` does.
            if (text.box.mirrored) {
                doc.transform(-1, 0, 0, 1, 2 * box.x + left + box.width - right, 0);
            }

            if (turned.box.direction !== "horizontal") {
                const [a, b, c, d, e, f] = turned.matrix;

                doc.transform(a, b, c, d, e, f);
            }

            drawLayout(paint, laid.layout, turned.frame.x + turned.box.padding[3], laid.top);
            if (transformed) {
                doc.restore();
            }
        }
    } else if (hasClass(element, "slide-shape")) {
        const svg = children(element).find(child => hasClass(child, "shape-svg"));

        if (!svg) {
            throw new Error("invalid PdfLapas HTML: a shape has no svg.shape-svg");
        }

        drawBoxPaint(element, style, paint, box);
        drawShapeSvg(svg, paint, box);
    } else if (hasClass(element, "slide-image")) {
        drawImage(element, style, paint, box);
        drawBoxPaint(element, style, paint, box);
    } else if (hasClass(element, "slide-chart")) {
        const [svg, ...rest] = children(element);

        if (!svg || rest.length) {
            throw new Error("invalid PdfLapas HTML: a chart object must hold one <svg>");
        }

        drawBoxPaint(element, style, paint, box);
        drawSvgChart(svg, paint, box);
    } else if (hasClass(element, "slide-component")) {
        drawBoxPaint(element, style, paint, box);
        // Nested sized boxes, each at its parent's top-left, filled and clipped to the component box, as pdf-core draws
        // component markup; anything needing CSS flow layout (text, siblings, padding) is reported, not drawn.
        doc.save();
        doc.rect(box.x, box.y, box.width, box.height).clip();
        let parent = { width: box.width, height: box.height };

        for (let level = children(element); level.length;) {
            const [child, second] = level;

            if (!child || second || child.tagName !== "div" || hasAttribute(child, "class")) {
                report(`component markup other than nested <div> boxes styled inline (<${second?.tagName ?? child?.tagName ?? ""}>) is not drawn`);
                break;
            }

            const childStyle = readStyle(child);
            const size = { width: componentLength(take(childStyle, "width", ""), parent.width), height: componentLength(take(childStyle, "height", ""), parent.height) };
            const paintValue = take(childStyle, "background-color", take(childStyle, "background", ""));
            const background = paintValue ? color(paintValue) : undefined;

            reportUnread(child, childStyle, [], report);
            if (size.width.kind === "invalid" || size.height.kind === "invalid" || background?.kind === "invalid") {
                report(`a component box's width, height or background is not a px or % length and a colour; it is not drawn`);
                break;
            }

            if (background && background.value.alpha > 0) {
                fill(paint, background.value);
                doc.rect(box.x, box.y, size.width.value, size.height.value).fill();
            }

            parent = { width: size.width.value, height: size.height.value };
            level = children(child);
        }

        doc.restore();
    } else if (hasClass(element, "slide-table-container")) {
        drawBoxPaint(element, style, paint, box);
        drawTable(element, paint, box);
    } else {
        report(`<${element.tagName} class="${attribute(element, "class", "")}"> is not a slide object the renderer draws`);
    }

    // A slide link carries href="#slide-N" too: data-slide decides, as in pdf-core.
    if (hasAttribute(element, "data-slide") && element.tagName === "a") {
        doc.goTo(box.x, box.y, box.width, box.height, `slide-${attribute(element, "data-slide", "")}`);
    } else if (hasAttribute(element, "href") && element.tagName === "a") {
        const href = attribute(element, "href", "");

        assertLinkUrl(href, `'${attribute(element, "data-object-name", "unnamed object")}'`);
        doc.link(box.x, box.y, box.width, box.height, href);
    }

    doc.restore();

    // Each comment line as a sticky note over the box before its turn (Chromium covers the turned box's bounds).
    if (hasAttribute(element, "data-pdf-comment")) {
        for (const line of attribute(element, "data-pdf-comment", "").split("\n")) {
            doc.note(box.x, box.y, box.width, box.height, line);
        }
    }
}

/** Draws the slide container `slide` on the current page. */
export function drawSlide(slide: Element, context: SlideContext, size: { width: number; height: number }): void {
    const slideStyle = readStyle(slide);
    const background = color(take(slideStyle, "background-color", ""));

    slideStyle.delete("--slide-text-color"); // every run states its own color; this custom property only feeds the stylesheet
    const slidePaint: Paint = { ...context.paint("slide"), report: context.report, opacity: 1 };

    if (background.kind === "parsed" && background.value.alpha > 0) {
        fill(slidePaint, background.value);
        slidePaint.doc.rect(0, 0, size.width, size.height).fill();
    }

    reportUnread(slide, slideStyle, ["data-hidden"], context.report);
    // Each `.slide-element`, in paint order.
    for (const [index, element] of children(slide).entries()) {
        const name = attribute(element, "data-object-name", `#${index}`);
        const style = readStyle(element);
        const report = (what: string) => context.report(`object '${name}': ${what}`);
        // The object's box.
        const left = px(take(style, "left", ""));
        const top = px(take(style, "top", ""));

        if (left.kind === "invalid" || top.kind === "invalid") {
            throw new Error("invalid PdfLapas HTML: a slide object has no left and top in px");
        }

        // `height`, else `min-height` (a box that grows to its text), else 0.
        const height = takePx(style, "height", takePx(style, "min-height", 0));
        let [rotation, flipH, flipV] = [0, false, false];

        for (const [, part, value] of take(style, "transform", "").matchAll(TRANSFORM_PART)) {
            if (part === "rotate") {
                rotation = Number.parseFloat(value ?? "0");
            } else if (part === "scaleX") {
                flipH = value === "-1";
            } else if (part === "scaleY") {
                flipV = value === "-1";
            }
        }

        const opacity = Number(take(style, "opacity", "1"));

        // `1e999` overflows: drawn, it would be no rotation and full opacity, a picture the HTML does not state.
        if (!Number.isFinite(rotation) || !Number.isFinite(opacity)) {
            throw new Error(`invalid PdfLapas HTML: object '${name}' has a rotation of ${rotation} deg and an opacity of ${opacity}; both must be finite numbers`);
        }

        const box: Box = { x: left.value, y: top.value, width: takePx(style, "width", 0), height, rotation, flipH, flipV, opacity };
        // The object's shadow: `box-shadow` on the box (`inset`, a picture's inner shadow), or `filter: drop-shadow()`
        // on a shape's svg or on a picture's box (cast by its alpha: drawImage takes the filter to know).
        // pdf-core draws an inner shadow on pictures only and reports it on anything else.
        const hasBoxShadow = style.has("box-shadow");
        const boxShadow = take(style, "box-shadow", "");
        const svg = children(element).find(child => hasClass(child, "shape-svg"));
        const svgStyle = svg ? readStyle(svg) : new Map<string, string>();
        const image = hasClass(element, "slide-image");
        const hasFilter = image ? style.has("filter") : svgStyle.has("filter");
        const filter = image ? (style.get("filter") ?? "") : take(svgStyle, "filter", "");

        svgStyle.delete("overflow"); // `visible`, so Chromium does not clip the strokes and heads past the viewBox
        for (const [property, value] of svgStyle) {
            report(`CSS property '${property}: ${value}' on <svg> is not drawn`);
        }

        const inner = boxShadow.startsWith("inset ");
        let shadow: Effect | undefined;

        if (svg && hasAttribute(svg, "data-shadow-inset")) {
            report(INNER_SHADOW_NOT_DRAWN);
        } else if (inner && !hasClass(element, "slide-image")) {
            report(INNER_SHADOW_NOT_DRAWN);
        } else {
            const drop = DROP_SHADOW.exec(filter)?.[1];

            if (hasFilter && drop === undefined) {
                report(`filter '${filter}' on ${image ? "a picture" : "a shape"} is not drawn`);
            }

            const value = hasBoxShadow ? (inner ? boxShadow.slice("inset ".length) : boxShadow) : drop;
            const effect = value === undefined ? undefined : shadowEffect(value, inner);

            if (effect?.kind === "invalid") {
                report(effect.report);
            } else if (effect?.kind === "effect") {
                // The offset is in the box's space, as CSS reads it: flipped, then rotated onto the slide, where the
                // shadow is drawn outside the box's transform. The HTML turns an outer shadow's back (rotWithShape="0").
                const x = box.flipH ? -effect.effect.dx : effect.effect.dx;
                const y = box.flipV ? -effect.effect.dy : effect.effect.dy;
                const turn = degreesToRadians(box.rotation);

                // A `drop-shadow()` blur (a picture's or a shape's) is the Gaussian's standard deviation, as CSS reads it:
                // half `box-shadow`'s.
                const sigma = hasBoxShadow ? effect.effect.sigma : effect.effect.sigma * 2;

                shadow = { ...effect.effect, sigma, dx: x * Math.cos(turn) - y * Math.sin(turn), dy: x * Math.sin(turn) + y * Math.cos(turn) };
            }
        }

        const paint: Paint = { ...context.paint(name), report, opacity: box.opacity };

        if (shadow) {
            paint.effects.under(paint.doc, shadow, false, box.opacity, report, () => drawBox(element, style, paint, box));
        } else {
            drawBox(element, style, paint, box);
        }

        reportUnread(
            element,
            style,
            [
                "data-object-name",
                "data-shape",
                "data-text-fit",
                "data-text-fit-step",
                "data-text-fit-max-steps",
                "data-text-fit-tolerance",
                "data-text-direction",
                "data-slide",
                "data-image-sizing",
                "data-line-dash-array",
                "data-line-begin-arrow",
                "data-line-end-arrow",
                "data-pdf-comment",
                "data-component-type",
                "data-component-version",
            ],
            report,
            BOX_LAYOUT,
        );
    }
}
