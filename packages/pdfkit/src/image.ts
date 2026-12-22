// Draws a picture (docs/HTML_PROFILE.md "Image"): the `img` inside its clipping frame, at the box its style gives
// (`100%` for stretch, the scaled box for contain, cover and crop). PNG and JPEG go to PDFKit as they are; GIF and
// WebP are decoded (their first frame, as Chromium prints them) and embedded as PNG; SVG is drawn as vector paths
// (svgImage.ts). The picture's area is its shadow's silhouette, as in pdf-core's image.rs; with `filter: drop-shadow()`
// weighed by the raster picture's alpha.
import { length, readStyle, take } from "./css";
import { attribute, children, type Drawn, type Element, hasClass } from "./dom";
import type { Texture } from "./effect";
import { opacityGroup } from "./internals";
import { captureFill, type Paint, pictureOf } from "./paint";
import { alphaOf, DATA_URI, dataUriBytes } from "./imageData";
import { drawSvgImage } from "./svgImage";
import type { Frame } from "./text/draw";
import { reportUnread } from "./text/read";

const ROUNDED = "50%";
/** `img` properties that only restate the frame layout `toHtml()` writes for Chromium. */
const IMG_LAYOUT: ReadonlySet<string> = new Set(["display", "position"]);
const FRAME_LAYOUT: ReadonlySet<string> = new Set(["width", "height", "overflow", "position"]);

export function drawImage(element: Element, objectStyle: Map<string, string>, paint: Paint, box: Frame): Drawn {
    const rounded = take(objectStyle, "border-radius", "") === ROUNDED;
    // The outer shadow slide.ts casts from the box's `filter: drop-shadow()`: from the picture's alpha, not its box.
    const shadowFromAlpha = take(objectStyle, "filter", "") !== "";
    const frame = children(element).find(child => hasClass(child, "slide-image-frame"));
    const img = frame && children(frame).find(child => hasClass(child, "slide-image-content"));

    if (!frame || !img) {
        return { kind: "invalid", message: "invalid PdfLapas HTML: an image has no .slide-image-frame > img.slide-image-content" };
    }

    const frameStyle = readStyle(frame);

    frameStyle.delete("border-radius");
    reportUnread(frame, frameStyle, [], paint.report, FRAME_LAYOUT);
    const style = readStyle(img);
    const opacity = Number(take(style, "opacity", "1"));

    if (!Number.isFinite(opacity)) {
        return { kind: "invalid", message: `invalid PdfLapas HTML: an image's opacity is ${opacity}, expected a finite number` };
    }

    const offsetX = length(take(style, "left", ""), box.width);
    const offsetY = length(take(style, "top", ""), box.height);
    const x = offsetX.kind === "parsed" ? offsetX.value : 0;
    const y = offsetY.kind === "parsed" ? offsetY.value : 0;
    const imgWidth = length(take(style, "width", ""), box.width);
    const imgHeight = length(take(style, "height", ""), box.height);
    // `object-fit: fill` maps the image onto the img box the profile sizes for every sizing mode; there object-position does nothing.
    const fit = take(style, "object-fit", "none");

    if (fit !== "fill") {
        paint.report(`object-fit '${fit}' is drawn as 'fill'`);
    } else {
        style.delete("object-position");
    }

    reportUnread(img, style, ["data-image-sizing"], paint.report, IMG_LAYOUT);
    const src = attribute(img, "src", "");
    const dataUri = DATA_URI.exec(src);

    if (!dataUri) {
        return { kind: "invalid", message: "invalid PdfLapas HTML: an image's src is not a data: URI (toHtml() inlines every image)" };
    }

    const decoded = dataUriBytes(dataUri);

    if (decoded.kind === "invalid") {
        return {
            kind: "invalid",
            message: `invalid PdfLapas HTML: image '${attribute(element, "data-object-name", "")}' has a data: URI whose payload is not ${decoded.base64 ? "base64" : "percent-encoded (%XX)"}; encode the image bytes as base64 after ';base64,'`,
            cause: decoded.error,
        };
    }

    const bytes = decoded.bytes;

    if (imgWidth.kind === "invalid" || imgHeight.kind === "invalid") {
        return { kind: "invalid", message: "invalid PdfLapas HTML: an image's img has no width and height in px or %" };
    }

    const [width, height] = [imgWidth.value, imgHeight.value];

    const mime = dataUri[1] || "unknown";
    const raster = pictureOf(paint, src, bytes, mime);

    if (raster.kind === "invalid") {
        return raster;
    }

    const svg = raster.kind === "other" && mime.toLowerCase() === "image/svg+xml";

    if (raster.kind === "other" && !svg) {
        paint.report(`image format '${mime}' is not drawn (not a PNG, JPEG, GIF, WebP or SVG image)`);

        return { kind: "drawn" };
    }

    const doc = paint.doc;
    const [left, top] = [box.x + x, box.y + y];
    // Contained and cropped pictures may not fill the box: the silhouette is what is drawn, and with a `drop-shadow()`
    // only where the picture's alpha is, weighed by it, as PowerPoint and LibreOffice cast it.
    // shortcut: an SVG picture casts its rectangle, as in pdf-core; capture what it draws, clipped to the frame, if a
    // deck shadows a cut-out SVG.
    const [l, t] = [Math.max(box.x, left), Math.max(box.y, top)];
    const [r, b] = [Math.min(box.x + box.width, left + width), Math.min(box.y + box.height, top + height)];
    let texture: Texture | undefined;

    const cast = raster.kind === "raster" && shadowFromAlpha && paint.effects.capturing() ? alphaOf(raster.bytes, mime) : undefined;

    if (cast?.kind === "invalid") {
        return cast;
    }

    if (cast?.kind === "alpha") {
        // User space onto the picture's pixels: it is drawn at (left, top), width by height px.
        const [sx, sy] = [cast.alpha.width / width, cast.alpha.height / height];

        texture = { alpha: cast.alpha, toPixels: [sx, 0, 0, sy, -left * sx, -top * sy] };
    }

    captureFill(paint, { rgb: [0, 0, 0], alpha: opacity }, pen => (rounded ? pen.ellipse(box.x + box.width / 2, box.y + box.height / 2, box.width / 2, box.height / 2) : pen.rect(l, t, r - l, b - t)), texture);
    doc.save();
    if (rounded) {
        doc.ellipse(box.x + box.width / 2, box.y + box.height / 2, box.width / 2, box.height / 2).clip();
    } else {
        doc.rect(box.x, box.y, box.width, box.height).clip();
    }

    let drawn: Drawn = { kind: "drawn" };

    if (raster.kind === "raster") {
        // An image XObject is painted with the fill alpha (ISO 32000-1 11.6.4.4).
        doc.fillOpacity(opacity * paint.opacity);
        // `as`: the parsed image PDFKit's image() takes as its source.
        doc.image(raster.image as unknown as ArrayBuffer, left, top, { width, height });
    } else {
        // The picture's area was captured above: what the SVG draws casts no shadow of its own.
        // The picture fades as one, as Chromium composites an `<img>`.
        paint.effects.pause();
        drawn = opacityGroup(doc, opacity * paint.opacity, () => drawSvgImage(new TextDecoder().decode(bytes), { ...paint, opacity: 1 }, { x: left, y: top, width, height }));
        paint.effects.resume();
    }

    doc.restore();

    return drawn;
}
