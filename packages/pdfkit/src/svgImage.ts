// Draws an SVG picture (`data:image/svg+xml`) as Chromium draws one, from pdf-core's subset (profile/svg.rs `image`)
// on: `g`, `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `use` and `text` with its `tspan`s,
// with SVG's inherited fill and stroke (colours, gradients from `<defs>` with their transforms, spreads and `href`s,
// on fills, strokes and text, opacities, width, caps, joins, miter limit, dashes, fill rule) and font, `opacity`,
// `transform` and `clip-path` (shapes and text), sized into the picture box by its viewBox and preserveAspectRatio as
// Chromium sizes an `<img>`, `image` from a data: URI, `mask` as a PDF soft mask, and `filter` (the primitives of
// effect/svgFilter.ts) rasterized, as PDF has no filter operators. Anything else in the file is reported, not dropped.
import { MAX_ELEMENT_DEPTH } from "@pdflapas/model";
import { type Color, color as cssColor, readStyle, type Style, take } from "./css";
import { attribute, children, descendants, type Drawn, type Element, hasAttribute, isElement, parseTree } from "./dom";
import type { Texture } from "./effect/index";
import { type FilterInput, type FilterPrimitive, type Light, readsSourceColors, type Subregion, type SvgFilter, type TransferFunction, underSource } from "./effect/svgFilter";
import { alphaOf, colorsOf, DATA_URI, dataUriBytes } from "./imageData";
import { opacityGroup, softMask } from "./internals";
import { captureFill, captureStroke, dash, fill, glyphOutline, type Paint, pictureOf, stroke } from "./paint";
import { apply, flatten, IDENTITY, invert, type Matrix, multiply, PDF_MITER_LIMIT, record, replay, type Segment, strokeOutline } from "./path";
import { drawLayout, type Frame } from "./text/draw";
import { type BoxLayout, layoutText } from "./text/layout";
import { BROWSER_SYNTHESIS, type Run } from "./text/read";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
/** Elements that describe the file and draw nothing. */
const INERT_ELEMENTS: ReadonlySet<string> = new Set(["title", "desc", "metadata"]);
const SHAPES: ReadonlySet<string> = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon"]);
/** Attributes that never change what is drawn. */
// zrender's hit testing and series markers in a chart's SVG (ECharts) and accessibility (MathJax's `role` and
// `focusable`), as pdf-core's INERT_ATTRS; `aria-*` and `data-*` too (INERT_PREFIX).
const INERT_ATTRIBUTES: ReadonlySet<string> = new Set(["id", "class", "version", "xmlns", "xmlns:xlink", "baseProfile", "pointer-events", "ecmeta_series_index", "ecmeta_data_index", "ecmeta_ssr_type", "ecmeta_silent", "role", "focusable"]);
const INERT_PREFIX = /^(?:aria|data)-/;
const ROOT_ATTRIBUTES: ReadonlySet<string> = new Set(["width", "height", "viewBox", "preserveAspectRatio", "x", "y"]);
/** An inline `<svg>`'s place in its line, which the HTML layout gives its box; it draws nothing inside. */
const ROOT_CSS: ReadonlySet<string> = new Set(["vertical-align"]);
/** SVG's inherited paint properties, as attributes or `style` declarations; `color` is what `currentColor` names. */
const PAINT_PROPERTIES: ReadonlySet<string> = new Set(["fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray", "color"]);
/** SVG's inherited font properties, as attributes or `style` declarations; a `<text>` reads them. */
const FONT_PROPERTIES: ReadonlySet<string> = new Set(["font-family", "font-size", "font-weight", "font-style"]);
const TEXT_ATTRIBUTES: ReadonlySet<string> = new Set(["x", "y", "dx", "dy", "transform", "opacity", "clip-path", "mask", "filter", "text-anchor", "dominant-baseline", "paint-order", "xml:space"]);
const TSPAN_ATTRIBUTES: ReadonlySet<string> = new Set(["x", "y", "dx", "dy"]);
const SHAPE_ATTRIBUTES: ReadonlySet<string> = new Set(["transform", "opacity", "clip-path", "mask", "filter"]);
const GROUP_ATTRIBUTES: ReadonlySet<string> = new Set(["transform", "opacity", "clip-path", "mask", "filter"]);
const IMAGE_ATTRIBUTES: ReadonlySet<string> = new Set(["href", "xlink:href", "x", "y", "width", "height", "preserveAspectRatio", "transform", "opacity", "clip-path", "mask", "filter"]);
const USE_ATTRIBUTES: ReadonlySet<string> = new Set(["href", "xlink:href", "x", "y", "transform", "opacity", "clip-path", "mask", "filter"]);
const MASK_ATTRIBUTES: ReadonlySet<string> = new Set(["maskUnits", "maskContentUnits", "x", "y", "width", "height", "mask-type"]);
const CLIP_PATH_ATTRIBUTES: ReadonlySet<string> = new Set(["transform", "clipPathUnits"]);
const FILTER_ATTRIBUTES: ReadonlySet<string> = new Set(["x", "y", "width", "height", "filterUnits", "primitiveUnits", "color-interpolation-filters"]);
/** Each filter primitive's attributes (and presentation properties) the renderer reads, besides `result`. */
const PRIMITIVE_ATTRIBUTES: Readonly<Record<string, ReadonlySet<string>>> = {
    // Chromium blurs every edgeMode as `none`, so it is read and left at that.
    feGaussianBlur: new Set(["in", "stdDeviation", "edgeMode", "result"]),
    feOffset: new Set(["in", "dx", "dy", "result"]),
    feFlood: new Set(["flood-color", "flood-opacity", "result"]),
    feComposite: new Set(["in", "in2", "operator", "k1", "k2", "k3", "k4", "result"]),
    feMerge: new Set(["result"]),
    feDropShadow: new Set(["in", "dx", "dy", "stdDeviation", "flood-color", "flood-opacity", "result"]),
    feColorMatrix: new Set(["in", "type", "values", "result"]),
    feComponentTransfer: new Set(["in", "result"]),
    feMorphology: new Set(["in", "operator", "radius", "result"]),
    feBlend: new Set(["in", "in2", "mode", "result"]),
    feTile: new Set(["in", "result"]),
    feConvolveMatrix: new Set(["in", "order", "kernelMatrix", "divisor", "bias", "targetX", "targetY", "edgeMode", "preserveAlpha", "result"]),
    feDisplacementMap: new Set(["in", "in2", "scale", "xChannelSelector", "yChannelSelector", "result"]),
    feTurbulence: new Set(["baseFrequency", "numOctaves", "seed", "stitchTiles", "type", "result"]),
    feDiffuseLighting: new Set(["in", "surfaceScale", "diffuseConstant", "lighting-color", "result"]),
    feSpecularLighting: new Set(["in", "surfaceScale", "specularConstant", "specularExponent", "lighting-color", "result"]),
};
/** A primitive's subregion attributes, which every primitive reads. */
const SUBREGION_ATTRIBUTES: ReadonlySet<string> = new Set(["x", "y", "width", "height"]);
/** Each light source's attributes. */
const LIGHT_ATTRIBUTES: Readonly<Record<string, ReadonlySet<string>>> = {
    feDistantLight: new Set(["azimuth", "elevation"]),
    fePointLight: new Set(["x", "y", "z"]),
    feSpotLight: new Set(["x", "y", "z", "pointsAtX", "pointsAtY", "pointsAtZ", "specularExponent", "limitingConeAngle"]),
};
const BLEND_MODES: ReadonlySet<string> = new Set(["normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "hard-light", "soft-light", "difference", "exclusion"]);
/** feDisplacementMap's channel selectors, as indices into red, green, blue and alpha. */
const CHANNEL_SELECTORS = ["R", "G", "B", "A"] as const;
/** An feComponentTransfer's functions, in channel order, and what each reads. */
const TRANSFER_FUNCTIONS = ["feFuncR", "feFuncG", "feFuncB", "feFuncA"] as const;
const TRANSFER_ATTRIBUTES: ReadonlySet<string> = new Set(["type", "tableValues", "slope", "intercept", "amplitude", "exponent", "offset"]);
/** Luminance weights of feColorMatrix's saturate, hueRotate and luminanceToAlpha (Filter Effects 1). */
const LUMINANCE = [0.2125, 0.7154, 0.0721] as const;
/** parse5's SVG tag-name table predates feDropShadow, so the HTML parser lowercases it. */
const DROP_SHADOW_TAGS: ReadonlySet<string> = new Set(["feDropShadow", "fedropshadow"]);
const COMPOSITE_OPERATORS: ReadonlySet<string> = new Set(["over", "in", "out", "atop", "xor", "arithmetic"]);
/** How deep `<use>` elements may draw one another: deeper is a loop, or as costly as one. */
const MAX_USE_DEPTH = 16;
/** How an SVG `<text>` run is laid out: one unwrapped line, its baseline at the pen. */
const TEXT_BOX = { padding: [0, 0, 0, 0], anchor: "flex-start", wrap: false, fit: { kind: "none" }, mirrored: false, direction: "horizontal" } as const;
const TEXT_PARAGRAPH = { align: "left", rtl: false, lineHeight: 0, baseline: 0, markBaseline: 0, breakBaseline: 0, spaceBefore: 0, spaceAfter: 0, tabSize: 0, tabStops: [], indent: 0, textIndent: 0 } as const;
/** An `href` to an element of the same file: `#id`. */
const URL_FRAGMENT = /^#(.+)$/;
/** A paint server reference: `url(#id)`, the id quoted or not. */
const URL_REFERENCE = /^url\(\s*["']?#([^"')\s]+)["']?\s*\)$/;
const BOLD_WEIGHT = 600;
/** Gradient attributes, `stop` ones and their defaults (SVG's initial vector and circle, in the bounding box). */
const GRADIENT_ATTRIBUTES: Readonly<Record<string, ReadonlySet<string>>> = {
    linearGradient: new Set(["x1", "y1", "x2", "y2", "gradientUnits", "gradientTransform", "spreadMethod", "href", "xlink:href"]),
    radialGradient: new Set(["cx", "cy", "r", "fx", "fy", "gradientUnits", "gradientTransform", "spreadMethod", "href", "xlink:href"]),
};
/** The attributes a gradient takes from the one its `href` names, whatever its kind. */
const SHARED_GRADIENT_ATTRIBUTES: ReadonlySet<string> = new Set(["gradientUnits", "gradientTransform", "spreadMethod"]);
/** How many `href` steps a gradient follows for what it does not say: a longer chain is a loop, or as good as one. */
const MAX_GRADIENT_HREFS = 16;
/** How many times `spreadMethod="reflect"` or `"repeat"` draws a gradient's stops across what it paints; padded past them (reported). */
const MAX_SPREAD_REPEATS = 64;
/** Slack, in vector lengths, for a corner that floating point puts a hair past a whole repeat. */
const SPREAD_EPSILON = 1e-9;
const SPREADS: ReadonlySet<string> = new Set(["pad", "reflect", "repeat"]);
const STOP_PROPERTIES: ReadonlySet<string> = new Set(["offset", "stop-color", "stop-opacity"]);
const GEOMETRY: Readonly<Record<string, readonly string[]>> = {
    path: ["d"],
    rect: ["x", "y", "width", "height", "rx", "ry"],
    circle: ["cx", "cy", "r"],
    ellipse: ["cx", "cy", "rx", "ry"],
    line: ["x1", "y1", "x2", "y2"],
    polyline: ["points"],
    polygon: ["points"],
};
const CAPS: ReadonlySet<string> = new Set(["butt", "round", "square"]);
const JOINS: ReadonlySet<string> = new Set(["miter", "round", "bevel"]);
/** SVG's initial `stroke-miterlimit`. */
const SVG_MITER_LIMIT = 4;
const SVG_NUMBER = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?(?:px)?$/i;
const TRANSFORM = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
const ALIGN = /^x(Min|Mid|Max)Y(Min|Mid|Max)$/;
const AXIS: Readonly<Record<string, number>> = { Min: 0, Mid: 0.5, Max: 1 };
const CHANNEL_MAX = 255;
/** Flattening tolerance (user units) for telling a path with area from bare lines. */
const AREA_TOLERANCE = 1;
/**
 * Points one render flattens SVG image shapes into for that test. Each is an array (about 100 bytes), and a curve of
 * large user units makes up to a thousand: a 539 KB path made 8.7 million, 0.9 s and +850 MB (#448). A detailed
 * picture of 100 000 curves makes a few hundred thousand.
 */
const MAX_RENDER_SVG_POINTS = 1_000_000;
/**
 * SVG image elements one render draws or measures, a `<use>` instance counting each time: `<use>` nested in groups of
 * ten draws 10^depth copies, so a 1 KB picture took seconds per level (#1023). A detailed picture has a few thousand.
 */
const MAX_RENDER_SVG_ELEMENTS = 100_000;
const RGB_CHANNELS = 3;
/** Texels across a gradient's box (its longer side) for a filter reading its colours: finer than a filter's blur shows. */
const GRADIENT_TEXELS = 256;
/** The colour a texture paints in, which only weighs it. */
const OPAQUE: Color = { rgb: [0, 0, 0], alpha: 1 };
/** Flattened steps across a shape's extent its bounding box is read from. */
const BOX_STEPS = 1000;
/** CSS's default object size (px), which sizes a replaced element that gives no size of its own. */
const DEFAULT_OBJECT_SIZE = [300, 150] as const;
/** Flattening tolerance (user units) for the outline a synthetic bold strokes around text's glyphs. */
const TEXT_TOLERANCE = 0.05;

/** SVG's inherited properties, as an element's parent resolves them (SVG's initial values at the root). */
type Inherited = {
    readonly fill: Color | undefined;
    /** A `url(#id)` fill: the id of a gradient in `<defs>`, which takes the place of `fill`. */
    readonly fillGradient: string | undefined;
    /** The families of `font-family`, first to last; empty when none is given. */
    readonly fontFamilies: readonly string[];
    readonly fontSize: number | undefined;
    readonly bold: boolean;
    readonly italic: boolean;
    readonly fillOpacity: number;
    readonly evenOdd: boolean;
    readonly stroke: Color | undefined;
    /** A `url(#id)` stroke: the id of a gradient in `<defs>`, which takes the place of `stroke`. */
    readonly strokeGradient: string | undefined;
    readonly strokeWidth: number;
    readonly strokeOpacity: number;
    readonly cap: "butt" | "round" | "square";
    readonly join: "miter" | "round" | "bevel";
    readonly miterLimit: number;
    readonly dashes: readonly number[];
    /** `color`, the paint `currentColor` names. */
    readonly color: Color;
};

const INITIAL: Inherited = {
    fill: { rgb: [0, 0, 0], alpha: 1 },
    fillGradient: undefined,
    fontFamilies: [],
    fontSize: undefined,
    bold: false,
    italic: false,
    fillOpacity: 1,
    evenOdd: false,
    stroke: undefined,
    strokeGradient: undefined,
    strokeWidth: 1,
    strokeOpacity: 1,
    cap: "butt",
    join: "miter",
    miterLimit: SVG_MITER_LIMIT,
    dashes: [],
    color: { rgb: [0, 0, 0], alpha: 1 },
};

/** PDFKit's colour-name table (the CSS names), which its documents expose; pdfkit is pinned to an exact version. */
type NamedColors = {
    // eslint-disable-next-line pdflapas/no-nullable-return -- PDFKit's own signature, not one of ours
    _normalizeColor(value: string): number[] | null;
};

/** An SVG number (`fallback` when absent), or a value that is not one. */
type SvgNumber = { readonly kind: "number"; readonly value: number } | { readonly kind: "invalid" };

function svgNumber(value: string | undefined, fallback: number): SvgNumber {
    if (value === undefined) {
        return { kind: "number", value: fallback };
    }

    const trimmed = value.trim();

    return SVG_NUMBER.test(trimmed) ? { kind: "number", value: Number.parseFloat(trimmed) } : { kind: "invalid" };
}

/** A list of SVG numbers, or a list with an entry that is not one. */
type NumberList = { readonly kind: "numbers"; readonly numbers: number[] } | { readonly kind: "invalid" };

function numberList(value: string): NumberList {
    const parts = value
        .trim()
        .split(/[\s,]+/)
        .filter(Boolean);
    const numbers: number[] = [];

    for (const part of parts) {
        const parsed = svgNumber(part, 0);

        if (parsed.kind === "invalid") {
            return { kind: "invalid" };
        }

        numbers.push(parsed.value);
    }

    return { kind: "numbers", numbers };
}

/** The picture's mapping `[sx, sy, tx, ty]` from user units to the box, or none when its size is not positive (reported). */
type Mapping = { readonly kind: "map"; readonly map: [number, number, number, number] } | { readonly kind: "empty" };

function stretch(view: number[], box: Frame, report: (what: string) => void): Mapping {
    const [vx = 0, vy = 0, vw = Number.NaN, vh = Number.NaN] = view;

    if (!(vw > 0 && vh > 0)) {
        report("an SVG image's size is not two positive numbers; the picture is not drawn");

        return { kind: "empty" };
    }

    const [sx, sy] = [box.width / vw, box.height / vh];

    return { kind: "map", map: [sx, sy, box.x - vx * sx, box.y - vy * sy] };
}

type Trace = (pen: PDFKit.PDFDocument) => void;

/** The SVG reader for one picture: the document to draw on and where its problems are reported. */
type Reader = {
    readonly paint: Paint;
    readonly report: (what: string) => void;
    /** The `<defs>` gradients and clip paths by id (readDefinitions). */
    readonly gradients: Map<string, Gradient>;
    readonly clips: Map<string, ClipPath>;
    /** Every element of the picture with an id, which a `<use>` may name (the first of an id wins, as in browsers). */
    readonly elements: Map<string, Element>;
    /** The elements the `<use>` elements being drawn name, outermost first: one named again is a cycle. */
    readonly using: Set<Element>;
    /** Each `<filter>` read so far (readFilter), so its problems are reported once. */
    readonly filters: Map<Element, FilterValue>;
    /** Whether an element being drawn is filtered, and whether its filter reads colours, not only alpha. */
    filtering: "none" | "alpha" | "colors";
    /** Invalid once a picture inside does not decode: nothing more is drawn, and the picture ends in it. */
    failed: Drawn;
};

/** A `<clipPath>`'s outlines in the referencing element's user space, or in its bounding box (`clipPathUnits="objectBoundingBox"`). */
type ClipPath = { readonly paths: readonly (readonly Segment[])[]; readonly boundingBox: boolean };

/** `segments` mapped by `matrix`: an affine map takes a cubic's control points to the mapped cubic's. */
function mapSegments(segments: readonly Segment[], matrix: Matrix): Segment[] {
    const mapped: Segment[] = [];

    for (const segment of segments) {
        if (segment[0] === "Z") {
            mapped.push(segment);
        } else if (segment[0] === "C") {
            mapped.push(["C", ...apply(matrix, segment[1], segment[2]), ...apply(matrix, segment[3], segment[4]), ...apply(matrix, segment[5], segment[6])]);
        } else {
            mapped.push([segment[0], ...apply(matrix, segment[1], segment[2])]);
        }
    }

    return mapped;
}

/** A `filter` the renderer draws (and whether it reads the element's colours), or one it does not (reported). */
type FilterValue = { readonly kind: "filter"; readonly filter: SvgFilter; readonly colors: boolean } | { readonly kind: "none" };

/**
 * A `linearGradient` (x1 y1 x2 y2) or `radialGradient` (fx fy 0 cx cy r, PDFKit's order), in the painted element's
 * bounding box (`objectBoundingBox`, SVG's default) or its user space, mapped by its `gradientTransform` first, and
 * spread past its vector as `spreadMethod` says.
 */
type Gradient = {
    readonly kind: "linear" | "radial";
    readonly vector: readonly number[];
    readonly boundingBox: boolean;
    readonly transform: Matrix;
    readonly spread: "pad" | "reflect" | "repeat";
    readonly stops: readonly { readonly offset: number; readonly color: Color }[];
};

/** A `fill` or `stroke` value: a colour, `none`, a gradient's id, or one the renderer does not read (reported). */
type PaintColor = { readonly kind: "color"; readonly color: Color } | { readonly kind: "none" } | { readonly kind: "gradient"; readonly id: string } | { readonly kind: "invalid" };

function paintColor(reader: Reader, value: string, name: string): PaintColor {
    if (value === "none") {
        return { kind: "none" };
    }

    const reference = URL_REFERENCE.exec(value)?.[1];

    // SVG paints an element whose paint server is missing with nothing (without a fallback colour).
    if (reference !== undefined) {
        if ((name === "fill" || name === "stroke") && reader.gradients.has(reference)) {
            return { kind: "gradient", id: reference };
        }

        reader.report(`${name} '${value}' in an SVG image is not drawn (${name === "fill" || name === "stroke" ? "no gradient in <defs> has that id" : "it takes a colour only"})`);

        return { kind: "none" };
    }

    const parsed = cssColor(value);

    if (parsed.kind === "parsed") {
        return { kind: "color", color: parsed.value };
    }

    // A colour name, from PDFKit's table.
    if (/^[a-z]+$/i.test(value)) {
        const rgb = (reader.paint.doc as unknown as NamedColors)._normalizeColor(value.toLowerCase()); // `as`: every PDFKit 0.20 document has _normalizeColor

        if (rgb && rgb.length === RGB_CHANNELS) {
            const [r = 0, g = 0, b = 0] = rgb.map(channel => Math.round(channel * CHANNEL_MAX));

            return { kind: "color", color: { rgb: [r, g, b], alpha: value.toLowerCase() === "transparent" ? 0 : 1 } };
        }
    }

    reader.report(`${name} '${value}' in an SVG image is not drawn (not a colour the renderer reads)`);

    return { kind: "invalid" };
}

/** The properties `element` passes to its children: its own over its parent's. */
function inherit(reader: Reader, element: Element, css: Style, parent: Inherited): Inherited {
    // A property from the `style` declarations, or else from the attribute of that name.
    const read = (name: string) => (css.has(name) || hasAttribute(element, name) ? take(css, name, attribute(element, name, "")) : undefined);
    const unit = (name: string, value: number) => {
        // Read once: `read` takes the declaration, so a second read would give the attribute's value instead.
        const given = read(name);
        const parsed = svgNumber(given, value);

        if (parsed.kind === "invalid") {
            reader.report(`${name} '${given ?? ""}' in an SVG image is not a number; inherited instead`);
        }

        return Math.min(Math.max(parsed.kind === "number" ? parsed.value : value, 0), 1);
    };
    // `currentColor` is the element's own `color`, read first.
    // shortcut: it is resolved where it is declared, so a descendant's own `color` does not change an inherited
    // `fill="currentColor"` as it does in a browser; keep the keyword if an SVG ever relies on that.
    const colorValue = read("color");
    const colorPaint = colorValue === undefined || colorValue.toLowerCase() === "currentcolor" ? undefined : paintColor(reader, colorValue, "color");

    if (colorPaint?.kind === "none") {
        reader.report("color 'none' in an SVG image is not a colour; inherited instead");
    }

    const current = colorPaint?.kind === "color" ? colorPaint.color : parent.color;
    const paintOf = (value: string, name: string): PaintColor => (value.toLowerCase() === "currentcolor" ? { kind: "color", color: current } : paintColor(reader, value, name));
    const fillValue = read("fill");
    const strokeValue = read("stroke");
    const fillPaint = fillValue === undefined ? undefined : paintOf(fillValue, "fill");
    const strokePaint = strokeValue === undefined ? undefined : paintOf(strokeValue, "stroke");
    const keyword = <T extends string>(name: string, allowed: ReadonlySet<string>, inherited: T): T => {
        const value = read(name);

        if (value === undefined) {
            return inherited;
        }

        if (allowed.has(value)) {
            return value as T;
        } // `as`: checked against the allowed keywords of T

        reader.report(`${name} '${value}' in an SVG image is not drawn`);

        return inherited;
    };
    const dashValue = read("stroke-dasharray");
    const dashList = dashValue === undefined || dashValue === "none" ? undefined : numberList(dashValue);
    const dashes = dashValue === undefined ? parent.dashes : dashList === undefined ? [] : dashList.kind === "numbers" ? dashList.numbers : undefined;

    if (!dashes) {
        reader.report(`stroke-dasharray '${dashValue ?? ""}' in an SVG image is not drawn`);
    }

    const width = svgNumber(read("stroke-width"), parent.strokeWidth);
    const miter = svgNumber(read("stroke-miterlimit"), parent.miterLimit);

    if (width.kind === "invalid" || miter.kind === "invalid") {
        reader.report("a stroke-width or stroke-miterlimit in an SVG image is not a number; inherited instead");
    }

    const rule = read("fill-rule");
    const familyValue = read("font-family");
    const sizeValue = read("font-size");
    const size = sizeValue === undefined ? undefined : svgNumber(sizeValue, Number.NaN);
    const weight = read("font-weight");
    const style = read("font-style");
    // A CSS family list: names apart by commas, quoted or bare.
    const families: string[] = [];

    for (const family of familyValue?.split(",") ?? []) {
        const name = family.trim().replace(/^(["'])(.*)\1$/, "$2");

        if (name) {
            families.push(name);
        }
    }

    if (size?.kind === "invalid" || (size?.kind === "number" && !(size.value >= 0))) {
        reader.report(`font-size '${sizeValue ?? ""}' in an SVG image is not a length; inherited instead`);
    }

    if (rule !== undefined && rule !== "nonzero" && rule !== "evenodd") {
        reader.report(`fill-rule '${rule}' in an SVG image is not drawn`);
    }

    return {
        fill: fillPaint === undefined || fillPaint.kind === "invalid" ? parent.fill : fillPaint.kind === "color" ? fillPaint.color : undefined,
        fillGradient: fillPaint === undefined || fillPaint.kind === "invalid" ? parent.fillGradient : fillPaint.kind === "gradient" ? fillPaint.id : undefined,
        fontFamilies: families.length ? families : parent.fontFamilies,
        fontSize: size?.kind === "number" && size.value >= 0 ? size.value : parent.fontSize,
        bold: weight === undefined ? parent.bold : weight === "bold" || weight === "bolder" || Number(weight) >= BOLD_WEIGHT,
        italic: style === undefined ? parent.italic : style === "italic" || style === "oblique",
        fillOpacity: unit("fill-opacity", parent.fillOpacity),
        evenOdd: rule === undefined ? parent.evenOdd : rule === "evenodd",
        stroke: strokePaint === undefined || strokePaint.kind === "invalid" ? parent.stroke : strokePaint.kind === "color" ? strokePaint.color : undefined,
        strokeGradient: strokePaint === undefined || strokePaint.kind === "invalid" ? parent.strokeGradient : strokePaint.kind === "gradient" ? strokePaint.id : undefined,
        strokeWidth: Math.max(width.kind === "number" ? width.value : parent.strokeWidth, 0),
        strokeOpacity: unit("stroke-opacity", parent.strokeOpacity),
        cap: keyword("stroke-linecap", CAPS, parent.cap),
        join: keyword("stroke-linejoin", JOINS, parent.join),
        miterLimit: miter.kind === "number" ? miter.value : parent.miterLimit,
        dashes: dashes ?? parent.dashes,
        color: current,
    };
}

/** Reports the attributes and `style` declarations of `element` outside `allowed`; `css` keeps only those left. */
function reportOthers(reader: Reader, element: Element, css: Style, allowed: readonly ReadonlySet<string>[]): void {
    const known = (name: string) => allowed.some(set => set.has(name));

    for (const { name: local, prefix } of element.attrs) {
        // parse5 splits a foreign element's `xmlns:xlink` and `xml:space` into a prefix and a name.
        const name = prefix ? `${prefix}:${local}` : local;

        if (name !== "style" && !INERT_ATTRIBUTES.has(name) && !INERT_PREFIX.test(name) && !name.startsWith("xmlns:") && !known(name)) {
            reader.report(`attribute '${name}' on <${element.tagName}> in an SVG image is not drawn`);
        }
    }

    for (const [name, value] of css) {
        if (!known(name)) {
            reader.report(`CSS property '${name}: ${value}' on <${element.tagName}> in an SVG image is not drawn`);
        }
    }
}

/** The matrix of `value` (SVG's transform list, its first entry applied last), reporting the parts the renderer does not read. */
function transformMatrix(reader: Reader, value: string): Matrix {
    let matrix = IDENTITY;
    let consumed = "";

    for (const [whole, name, args] of value.matchAll(TRANSFORM)) {
        consumed += whole;
        const list = numberList(args ?? "");
        const n = list.kind === "numbers" ? list.numbers : [];
        const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = n;
        let entry: Matrix | undefined;

        if (name === "matrix" && n.length === 6) {
            entry = [a, b, c, d, e, f];
        } else if (name === "translate" && (n.length === 1 || n.length === 2)) {
            entry = [1, 0, 0, 1, a, b];
        } else if (name === "scale" && (n.length === 1 || n.length === 2)) {
            entry = [a, 0, 0, n.length === 2 ? b : a, 0, 0];
        } else if (name === "rotate" && (n.length === 1 || n.length === 3)) {
            const angle = (a * Math.PI) / 180;
            const [cos, sin] = [Math.cos(angle), Math.sin(angle)];

            // About (b, c): moved there, turned, moved back.
            entry = [cos, sin, -sin, cos, b - cos * b + sin * c, c - sin * b - cos * c];
        } else if (name === "skewX" && n.length === 1) {
            entry = [1, 0, Math.tan((a * Math.PI) / 180), 1, 0, 0];
        } else if (name === "skewY" && n.length === 1) {
            entry = [1, Math.tan((a * Math.PI) / 180), 0, 1, 0, 0];
        } else {
            reader.report(`transform '${whole}' in an SVG image is not drawn`);
        }

        if (entry) {
            matrix = multiply(entry, matrix);
        }
    }

    if (consumed.replace(/[\s,]/g, "") !== value.replace(/[\s,]/g, "")) {
        reader.report(`transform '${value}' in an SVG image is not entirely read`);
    }

    return matrix;
}

/** Applies `transform` (SVG's transform list) to the document. */
function applyTransform(reader: Reader, value: string): void {
    if (value) {
        reader.paint.doc.transform(...transformMatrix(reader, value));
    }
}

/** An element's `opacity`, which fades it and its content as one group. */
function opacityOf(element: Element, css: Style): number {
    const opacity = svgNumber(take(css, "opacity", attribute(element, "opacity", "1")), 1);

    return Math.min(Math.max(opacity.kind === "number" ? opacity.value : 1, 0), 1);
}

/** The path a shape element traces in its user space, or nothing to draw (an empty or broken geometry, reported). */
type ShapeTrace = { readonly kind: "trace"; readonly trace: Trace } | { readonly kind: "none" };

function shapeTrace(reader: Reader, element: Element): ShapeTrace {
    // The path the shape traces; not drawn when its geometry is broken (reported).
    const geometryNumbers: number[] = [];
    let broken = false;

    for (const name of GEOMETRY[element.tagName] ?? []) {
        if (name === "d" || name === "points") {
            continue;
        }

        const parsed = svgNumber(attribute(element, name, "0"), 0);

        if (parsed.kind === "number") {
            geometryNumbers.push(parsed.value);
        } else {
            broken = true;
        }
    }

    if (broken) {
        reader.report(`<${element.tagName}> in an SVG image has a geometry attribute that is not a number; not drawn`);

        return { kind: "none" };
    }

    const [n0 = 0, n1 = 0, n2 = 0, n3 = 0] = geometryNumbers;

    if (element.tagName === "path") {
        if (!hasAttribute(element, "d")) {
            return { kind: "none" };
        }

        const d = attribute(element, "d", "");

        // Replayed, so quadratics are drawn as the curves they are (see `record`).
        const segments = record(reader.paint.doc, pen => pen.path(d));

        return { kind: "trace", trace: pen => replay(pen, segments) };
    } else if (element.tagName === "rect") {
        // SVG: a missing rx or ry takes the other; both are capped at half the side.
        const rxNumber = svgNumber(attribute(element, "rx", attribute(element, "ry", "0")), 0);
        const rx = Math.min(rxNumber.kind === "number" ? rxNumber.value : 0, n2 / 2);
        const ryNumber = svgNumber(attribute(element, "ry", attribute(element, "rx", "0")), 0);
        const ry = Math.min(ryNumber.kind === "number" ? ryNumber.value : 0, n3 / 2);

        if (!(n2 > 0 && n3 > 0)) {
            return { kind: "none" };
        }

        if (rx !== ry) {
            reader.report("a <rect> with unequal rx and ry in an SVG image is drawn with rx");
        }

        return { kind: "trace", trace: pen => (rx > 0 ? pen.roundedRect(n0, n1, n2, n3, rx) : pen.rect(n0, n1, n2, n3)) };
    } else if (element.tagName === "circle") {
        if (!(n2 > 0)) {
            return { kind: "none" };
        }

        return { kind: "trace", trace: pen => pen.circle(n0, n1, n2) };
    } else if (element.tagName === "ellipse") {
        if (!(n2 > 0 && n3 > 0)) {
            return { kind: "none" };
        }

        return { kind: "trace", trace: pen => pen.ellipse(n0, n1, n2, n3) };
    } else if (element.tagName === "line") {
        return { kind: "trace", trace: pen => pen.moveTo(n0, n1).lineTo(n2, n3) };
    } else {
        const list = numberList(attribute(element, "points", ""));

        if (list.kind === "invalid" || list.numbers.length % 2) {
            reader.report(`<${element.tagName}> points in an SVG image are not pairs of numbers; not drawn`);

            return { kind: "none" };
        }

        const points = list.numbers;

        return {
            kind: "trace",
            trace: pen => {
                for (let index = 0; index + 1 < points.length; index += 2) {
                    const [x = 0, y = 0] = [points[index], points[index + 1]];

                    if (index === 0) {
                        pen.moveTo(x, y);
                    } else {
                        pen.lineTo(x, y);
                    }
                }

                if (element.tagName === "polygon") {
                    pen.closePath();
                }
            },
        };
    }
}

/** PDFKit 0.20's gradient as it runs: `stop` takes RGB channels, `setTransform` maps its vector (@types/pdfkit 0.17 lists neither). */
type PdfkitGradient = {
    stop(offset: number, color: number[], opacity: number): PdfkitGradient;
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number): PdfkitGradient;
};

/** An SVG number or percentage (a fraction): `fallback` when absent, reported and `fallback` when neither. */
function fraction(reader: Reader, element: Element, name: string, fallback: number): number {
    const value = attribute(element, name, "");

    if (!value) {
        return fallback;
    }

    const percent = value.endsWith("%");
    const parsed = svgNumber(percent ? value.slice(0, -1) : value, fallback);

    if (parsed.kind === "invalid") {
        reader.report(`attribute '${name}' '${value}' on <${element.tagName}> in an SVG image is not a number; ${fallback} instead`);

        return fallback;
    }

    return percent ? parsed.value / 100 : parsed.value;
}

/**
 * Reads the gradients and clip paths of every `<defs>` in `root` and its groups, before anything is drawn, as
 * pdf-core's `definitions` does: a reference may come before its definition. A gradient takes what it does not say
 * from the gradient its `href` names, as SVG says: its stops when it has none, its vector from one of its kind, and
 * its units, transform and spread.
 */
function readDefinitions(reader: Reader, root: Element, inherited: Inherited): void {
    const gradients = new Map<string, Element>();

    for (const element of descendants([root])) {
        const id = attribute(element, "id", "");

        if (id && !reader.elements.has(id)) {
            reader.elements.set(id, element);
        }
    }

    const walk = (parent: Element) => {
        for (const child of children(parent)) {
            if (child.tagName === "g") {
                walk(child);
                continue;
            }

            if (child.tagName !== "defs") {
                continue;
            }

            for (const definition of children(child)) {
                const id = attribute(definition, "id", "");

                if (definition.tagName === "clipPath") {
                    reader.clips.set(id, readClipPath(reader, definition, inherited));
                } else if (GRADIENT_ATTRIBUTES[definition.tagName]) {
                    gradients.set(id, definition);
                } else if (!SHAPES.has(definition.tagName) && !["g", "text", "use", "symbol", "image", "mask", "filter"].includes(definition.tagName)) {
                    reader.report(`<${definition.tagName}> in the <defs> of an SVG image is not drawn`);
                }
            }
        }
    };

    walk(root);
    for (const [id, definition] of gradients) {
        const css = readStyle(definition);
        // The gradient and those its `href` names in turn, nearest first.
        const chain = [definition];

        for (let link = definition; chain.length <= MAX_GRADIENT_HREFS;) {
            const target = URL_FRAGMENT.exec(attribute(link, "href", ""))?.[1];
            const next = target === undefined ? undefined : gradients.get(target);

            if (!next || chain.includes(next)) {
                break;
            }

            chain.push(next);
            link = next;
        }

        // The nearest of the chain that sets `name`, of the gradient's kind unless every kind shares it.
        const holder = (name: string) => chain.find(element => hasAttribute(element, name) && (element.tagName === definition.tagName || SHARED_GRADIENT_ATTRIBUTES.has(name))) ?? definition;
        const number = (name: string, fallback: number) => fraction(reader, holder(name), name, fallback);

        reportOthers(reader, definition, css, [GRADIENT_ATTRIBUTES[definition.tagName] ?? new Set()]);
        const units = attribute(holder("gradientUnits"), "gradientUnits", "objectBoundingBox");
        const spread = attribute(holder("spreadMethod"), "spreadMethod", "pad");

        if (units !== "objectBoundingBox" && units !== "userSpaceOnUse") {
            reader.report(`gradientUnits '${units}' in an SVG image is not drawn; objectBoundingBox instead`);
        }

        if (!SPREADS.has(spread)) {
            reader.report(`spreadMethod '${spread}' in an SVG image is not drawn; pad instead`);
        }

        // SVG's initial vector runs left to right over the bounding box; a radial one's focus is its centre.
        const [cx, cy] = [number("cx", 0.5), number("cy", 0.5)];
        const vector = definition.tagName === "linearGradient" ? [number("x1", 0), number("y1", 0), number("x2", 1), number("y2", 0)] : [number("fx", cx), number("fy", cy), 0, cx, cy, number("r", 0.5)];
        const stopsFrom = chain.find(element => children(element).length > 0) ?? definition;
        const stops: { offset: number; color: Color }[] = [];
        let last = 0;

        for (const stop of children(stopsFrom)) {
            const stopCss = readStyle(stop);
            const read = (name: string, absent: string) => take(stopCss, name, attribute(stop, name, absent));

            if (stop.tagName !== "stop") {
                reader.report(`<${stop.tagName}> in a <${stopsFrom.tagName}> of an SVG image is not drawn`);
                continue;
            }

            const stopColor = paintColor(reader, read("stop-color", "black"), "stop-color");
            const opacity = svgNumber(read("stop-opacity", "1"), 1);
            const color = stopColor.kind === "color" ? stopColor.color : { rgb: [0, 0, 0] as const, alpha: 1 };

            reportOthers(reader, stop, stopCss, [STOP_PROPERTIES]);
            // As in SVG, an offset below the previous one is raised to it.
            last = Math.min(Math.max(fraction(reader, stop, "offset", 0), last), 1);
            stops.push({ offset: last, color: { ...color, alpha: color.alpha * Math.min(Math.max(opacity.kind === "number" ? opacity.value : 1, 0), 1) } });
        }

        const [first] = stops;

        // SVG paints a gradient without stops with nothing, and one with a single stop in its colour.
        if (!first) {
            reader.report(`<${definition.tagName} id="${id}"> in an SVG image has no <stop>; what it fills is not drawn`);
            continue;
        }

        reader.gradients.set(id, {
            kind: definition.tagName === "linearGradient" ? "linear" : "radial",
            vector,
            boundingBox: units !== "userSpaceOnUse",
            transform: transformMatrix(reader, attribute(holder("gradientTransform"), "gradientTransform", "")),
            spread: spread === "reflect" || spread === "repeat" ? spread : "pad",
            stops: stops.length > 1 ? stops : [first, { ...first, offset: 1 }],
        });
    }
}

/**
 * A `<clipPath>`'s shapes and text, each in the referencing element's user space after its own and the clip path's
 * transforms (then mapped into its bounding box in objectBoundingBox units): only their geometry matters, not their
 * paint. Its text inherits its font from the picture's root.
 */
function readClipPath(reader: Reader, definition: Element, inherited: Inherited): ClipPath {
    const paths: Segment[][] = [];
    const css = readStyle(definition);
    const style = inherit(reader, definition, css, inherited);
    const units = attribute(definition, "clipPathUnits", "userSpaceOnUse");
    const outer = transformMatrix(reader, attribute(definition, "transform", ""));

    reportOthers(reader, definition, css, [CLIP_PATH_ATTRIBUTES, PAINT_PROPERTIES, FONT_PROPERTIES]);
    if (units !== "userSpaceOnUse" && units !== "objectBoundingBox") {
        reader.report(`clipPathUnits '${units}' in an SVG image is not drawn; userSpaceOnUse instead`);
    }

    for (const shape of children(definition)) {
        const shapeCss = readStyle(shape);
        const matrix = multiply(transformMatrix(reader, attribute(shape, "transform", "")), outer);
        let segments: Segment[];

        if (SHAPES.has(shape.tagName)) {
            reportOthers(reader, shape, shapeCss, [new Set(GEOMETRY[shape.tagName]), new Set(["transform"]), PAINT_PROPERTIES]);
            const traced = shapeTrace(reader, shape);

            if (traced.kind === "none") {
                continue;
            }

            segments = record(reader.paint.doc, traced.trace);
        } else if (shape.tagName === "text") {
            const text = layoutSvgText(reader, shape, inherit(reader, shape, shapeCss, style), shapeCss);

            if (text.kind === "none") {
                continue;
            }

            segments = textOutline(text);
        } else {
            reader.report(`<${shape.tagName}> in a <clipPath> of an SVG image is not drawn`);
            continue;
        }

        paths.push(mapSegments(segments, matrix));
    }

    return { paths, boundingBox: units === "objectBoundingBox" };
}

/**
 * The `<filter>` `element` as the renderer draws it, read once per picture: its region and its primitives with their
 * inputs resolved (a missing `in` or one naming no earlier `result` is the previous result, SourceGraphic first).
 * A filter with anything outside the subset is reported and not drawn; what it filters is drawn without it.
 */
function readFilter(reader: Reader, element: Element): FilterValue {
    const known = reader.filters.get(element);

    if (known) {
        return known;
    }

    const id = attribute(element, "id", "");
    const css = readStyle(element);
    const space = take(css, "color-interpolation-filters", attribute(element, "color-interpolation-filters", "auto"));
    const units = attribute(element, "filterUnits", "objectBoundingBox");
    const primitiveUnits = attribute(element, "primitiveUnits", "userSpaceOnUse");
    const primitives: FilterPrimitive[] = [];
    const subregions: Subregion[] = [];
    const results = new Map<string, number>();
    let problem = "";

    reportOthers(reader, element, css, [FILTER_ATTRIBUTES]);
    if ((units !== "objectBoundingBox" && units !== "userSpaceOnUse") || primitiveUnits !== "userSpaceOnUse" || !["auto", "linearRGB", "sRGB"].includes(space)) {
        problem = `filterUnits '${units}', primitiveUnits '${primitiveUnits}' or color-interpolation-filters '${space}'`;
    }

    // The region: in the element's bounding box, SVG's default -10% 120% a side; in user space, numbers.
    const boundingBox = units !== "userSpaceOnUse";
    const side = (name: string, fallback: number) => {
        const value = attribute(element, name, "");

        if (boundingBox) {
            return fraction(reader, element, name, fallback);
        }

        const number = svgNumber(value, Number.NaN);

        return number.kind === "number" ? number.value : Number.NaN;
    };
    const region = { boundingBox, x: side("x", -0.1), y: side("y", -0.1), width: side("width", 1.2), height: side("height", 1.2) };

    if (!problem && ![region.x, region.y, region.width, region.height].every(Number.isFinite)) {
        problem = "a region in userSpaceOnUse without a numeric x, y, width and height";
    }

    for (const node of children(element)) {
        if (problem) {
            break;
        }

        const nodeCss = readStyle(node);
        const allowed = PRIMITIVE_ATTRIBUTES[DROP_SHADOW_TAGS.has(node.tagName) ? "feDropShadow" : node.tagName];
        const previous: FilterInput = primitives.length ? { kind: "result", index: primitives.length - 1 } : { kind: "source-graphic" };
        // An input by keyword or `result` name; BackgroundImage, FillPaint and the like are outside the subset.
        const input = (from: Element, name: string): FilterInput => {
            const value = attribute(from, name, "");
            const index = results.get(value);

            if (value === "SourceGraphic") {
                return { kind: "source-graphic" };
            }

            if (value === "SourceAlpha") {
                return { kind: "source-alpha" };
            }

            if (index !== undefined) {
                return { kind: "result", index };
            }

            if (["BackgroundImage", "BackgroundAlpha", "FillPaint", "StrokePaint"].includes(value)) {
                problem = `in '${value}'`;
            }

            return previous;
        };
        const number = (name: string, fallback: number) => {
            const parsed = svgNumber(attribute(node, name, String(fallback)), fallback);

            if (parsed.kind === "invalid") {
                problem = `${name} '${attribute(node, name, "")}' on <${node.tagName}>, not a number`;
            }

            return parsed.kind === "number" ? parsed.value : fallback;
        };
        // stdDeviation: one deviation for both axes, or one for each.
        const deviation = (fallback: number): readonly [number, number] => {
            const list = numberList(attribute(node, "stdDeviation", String(fallback)));
            const [sx, sy = sx] = list.kind === "numbers" ? list.numbers : [];

            if (list.kind === "invalid" || sx === undefined || sy === undefined || list.numbers.length > 2) {
                problem = `stdDeviation '${attribute(node, "stdDeviation", "")}' on <${node.tagName}>, not one or two numbers`;

                return [0, 0];
            }

            return [sx, sy];
        };
        const flood = (): Color => {
            const color = paintColor(reader, take(nodeCss, "flood-color", attribute(node, "flood-color", "black")), "flood-color");
            const opacity = svgNumber(take(nodeCss, "flood-opacity", attribute(node, "flood-opacity", "1")), 1);

            if (color.kind !== "color" || opacity.kind === "invalid") {
                problem = `a flood-color or flood-opacity on <${node.tagName}> that is not a colour or a number`;

                return { rgb: [0, 0, 0], alpha: 0 };
            }

            return { ...color.color, alpha: color.color.alpha * Math.min(Math.max(opacity.value, 0), 1) };
        };

        if (INERT_ELEMENTS.has(node.tagName)) {
            continue;
        }

        if (!allowed) {
            problem = `<${node.tagName}>`;
            break;
        }

        const nodeSpace = take(nodeCss, "color-interpolation-filters", attribute(node, "color-interpolation-filters", space));

        if ((nodeSpace === "sRGB") !== (space === "sRGB")) {
            reader.report(`color-interpolation-filters '${nodeSpace}' on <${node.tagName}> in an SVG image is not drawn; the filter's '${space}' instead`);
        }

        reportOthers(reader, node, nodeCss, [allowed, SUBREGION_ATTRIBUTES, new Set(["color-interpolation-filters"])]);
        let primitive: FilterPrimitive;
        // A side given as a number; one left out comes from the default subregion.
        const side = (name: string) => (hasAttribute(node, name) ? number(name, 0) : undefined);

        subregions.push({ x: side("x"), y: side("y"), width: side("width"), height: side("height") });

        if (node.tagName === "feGaussianBlur") {
            const [sx, sy] = deviation(0);

            primitive = { kind: "blur", input: input(node, "in"), sx, sy };
        } else if (node.tagName === "feOffset") {
            primitive = { kind: "offset", input: input(node, "in"), dx: number("dx", 0), dy: number("dy", 0) };
        } else if (node.tagName === "feFlood") {
            primitive = { kind: "flood", color: flood() };
        } else if (node.tagName === "feComposite") {
            const operator = attribute(node, "operator", "over");

            if (!COMPOSITE_OPERATORS.has(operator)) {
                problem = `operator '${operator}' on <feComposite>`;
            }

            primitive = {
                kind: "composite",
                input: input(node, "in"),
                input2: input(node, "in2"),
                // `as`: checked against COMPOSITE_OPERATORS above; a problem stops the filter.
                operator: operator as "over",
                k: [number("k1", 0), number("k2", 0), number("k3", 0), number("k4", 0)],
            };
        } else if (node.tagName === "feMerge") {
            const inputs: FilterInput[] = [];

            for (const mergeNode of children(node)) {
                if (mergeNode.tagName !== "feMergeNode") {
                    problem = `<${mergeNode.tagName}> in <feMerge>`;
                    break;
                }

                reportOthers(reader, mergeNode, readStyle(mergeNode), [new Set(["in"])]);
                inputs.push(input(mergeNode, "in"));
            }

            primitive = { kind: "merge", inputs };
        } else if (node.tagName === "feColorMatrix") {
            // Every type as its 4 x 5 matrix (Filter Effects 1, 9.6).
            const type = attribute(node, "type", "matrix");
            const given = attribute(node, "values", "");
            const list = numberList(given);
            const values = list.kind === "numbers" ? list.numbers : [];
            const [r, g, b] = [0.213, 0.715, 0.072];
            let matrix = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];

            if (list.kind === "invalid" || (type === "matrix" && given && values.length !== 20) || ((type === "saturate" || type === "hueRotate") && values.length > 1)) {
                problem = `values '${given}' on <feColorMatrix type="${type}">`;
            } else if (type === "matrix" && given) {
                matrix = [...values];
            } else if (type === "saturate") {
                const s = values[0] ?? 1;

                matrix = [r + (1 - r) * s, g - g * s, b - b * s, 0, 0, r - r * s, g + (1 - g) * s, b - b * s, 0, 0, r - r * s, g - g * s, b + (1 - b) * s, 0, 0, 0, 0, 0, 1, 0];
            } else if (type === "hueRotate") {
                const angle = ((values[0] ?? 0) * Math.PI) / 180;
                const [cos, sin] = [Math.cos(angle), Math.sin(angle)];

                matrix = [
                    ...[r + cos * (1 - r) - sin * r, g - cos * g - sin * g, b - cos * b + sin * (1 - b), 0, 0],
                    ...[r - cos * r + sin * 0.143, g + cos * (1 - g) + sin * 0.14, b - cos * b - sin * 0.283, 0, 0],
                    ...[r - cos * r - sin * (1 - r), g - cos * g + sin * g, b + cos * (1 - b) + sin * b, 0, 0],
                    ...[0, 0, 0, 1, 0],
                ];
            } else if (type === "luminanceToAlpha") {
                matrix = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...LUMINANCE, 0, 0];
            } else if (type !== "matrix") {
                problem = `type '${type}' on <feColorMatrix>`;
            }

            primitive = { kind: "color-matrix", input: input(node, "in"), matrix };
        } else if (node.tagName === "feComponentTransfer") {
            const functions: TransferFunction[] = [{ kind: "identity" }, { kind: "identity" }, { kind: "identity" }, { kind: "identity" }];

            for (const func of children(node)) {
                const channel = TRANSFER_FUNCTIONS.findIndex(name => name === func.tagName);
                const type = attribute(func, "type", "identity");
                const parameter = (name: string, fallback: number) => {
                    const parsed = svgNumber(attribute(func, name, String(fallback)), fallback);

                    if (parsed.kind === "invalid") {
                        problem = `${name} '${attribute(func, name, "")}' on <${func.tagName}>, not a number`;
                    }

                    return parsed.kind === "number" ? parsed.value : fallback;
                };
                const table = numberList(attribute(func, "tableValues", ""));
                const values = table.kind === "numbers" ? table.numbers : [];
                let transfer: TransferFunction = { kind: "identity" };

                if (channel < 0) {
                    problem = `<${func.tagName}> in <feComponentTransfer>`;
                    break;
                }

                reportOthers(reader, func, readStyle(func), [TRANSFER_ATTRIBUTES]);
                if ((type === "table" || type === "discrete") && table.kind === "invalid") {
                    problem = `tableValues on <${func.tagName}>, not numbers`;
                } else if (type === "table" || type === "discrete") {
                    transfer = { kind: type, values };
                } else if (type === "linear") {
                    transfer = { kind: "linear", slope: parameter("slope", 1), intercept: parameter("intercept", 0) };
                } else if (type === "gamma") {
                    transfer = { kind: "gamma", amplitude: parameter("amplitude", 1), exponent: parameter("exponent", 1), offset: parameter("offset", 0) };
                } else if (type !== "identity") {
                    problem = `type '${type}' on <${func.tagName}>`;
                    break;
                }

                // The last function for a channel wins, as in Chromium.
                functions[channel] = transfer;
            }

            const [fr, fg, fb, fa] = functions;

            primitive = { kind: "component-transfer", input: input(node, "in"), functions: [fr ?? { kind: "identity" }, fg ?? { kind: "identity" }, fb ?? { kind: "identity" }, fa ?? { kind: "identity" }] };
        } else if (node.tagName === "feMorphology") {
            const operator = attribute(node, "operator", "erode");
            const list = numberList(attribute(node, "radius", "0"));
            const [rx, ry = rx] = list.kind === "numbers" ? list.numbers : [];

            if ((operator !== "erode" && operator !== "dilate") || rx === undefined || ry === undefined || rx < 0 || ry < 0 || (list.kind === "numbers" && list.numbers.length > 2)) {
                problem = `operator '${operator}' or radius '${attribute(node, "radius", "")}' on <feMorphology>`;
            }

            primitive = { kind: "morphology", input: input(node, "in"), dilate: operator === "dilate", rx: rx ?? 0, ry: ry ?? 0 };
        } else if (node.tagName === "feBlend") {
            const mode = attribute(node, "mode", "normal");

            if (!BLEND_MODES.has(mode)) {
                problem = `mode '${mode}' on <feBlend>`;
            }

            // `as`: checked against BLEND_MODES above; a problem stops the filter.
            primitive = { kind: "blend", input: input(node, "in"), input2: input(node, "in2"), mode: mode as "normal" };
        } else if (node.tagName === "feTile") {
            primitive = { kind: "tile", input: input(node, "in") };
        } else if (node.tagName === "feConvolveMatrix") {
            const order = numberList(attribute(node, "order", "3"));
            const [orderX = 0, orderY = orderX] = order.kind === "numbers" ? order.numbers : [];
            const kernel = numberList(attribute(node, "kernelMatrix", ""));
            const values = kernel.kind === "numbers" ? kernel.numbers : [];
            let sum = 0;

            for (const value of values) {
                sum += value;
            }

            const divisor = number("divisor", sum === 0 ? 1 : sum);
            const [targetX, targetY] = [number("targetX", Math.floor(orderX / 2)), number("targetY", Math.floor(orderY / 2))];
            const edgeMode = attribute(node, "edgeMode", "duplicate");
            const preserveAlpha = attribute(node, "preserveAlpha", "false");

            // Chromium draws nothing for a kernel that does not fit its order, or a zero divisor.
            if (!Number.isInteger(orderX) || !Number.isInteger(orderY) || orderX < 1 || orderY < 1 || order.kind === "invalid" || values.length !== orderX * orderY || divisor === 0) {
                problem = `order '${attribute(node, "order", "")}', kernelMatrix or divisor on <feConvolveMatrix>`;
            } else if (!["duplicate", "wrap", "none"].includes(edgeMode) || !["true", "false"].includes(preserveAlpha) || !Number.isInteger(targetX) || !Number.isInteger(targetY) || targetX < 0 || targetY < 0 || targetX >= orderX || targetY >= orderY) {
                problem = `edgeMode '${edgeMode}', preserveAlpha '${preserveAlpha}' or a target outside the kernel on <feConvolveMatrix>`;
            }

            primitive = {
                kind: "convolve",
                input: input(node, "in"),
                orderX,
                orderY,
                kernel: values,
                divisor,
                bias: number("bias", 0),
                targetX,
                targetY,
                // `as`: checked above; a problem stops the filter.
                edgeMode: edgeMode as "duplicate",
                preserveAlpha: preserveAlpha === "true",
            };
        } else if (node.tagName === "feDisplacementMap") {
            const [x, y] = [attribute(node, "xChannelSelector", "A"), attribute(node, "yChannelSelector", "A")];
            const [xChannel, yChannel] = [CHANNEL_SELECTORS.findIndex(name => name === x), CHANNEL_SELECTORS.findIndex(name => name === y)];

            if (xChannel < 0 || yChannel < 0) {
                problem = `xChannelSelector '${x}' or yChannelSelector '${y}' on <feDisplacementMap>`;
            }

            primitive = { kind: "displacement", input: input(node, "in"), input2: input(node, "in2"), scale: number("scale", 0), xChannel, yChannel };
        } else if (node.tagName === "feTurbulence") {
            const frequency = numberList(attribute(node, "baseFrequency", "0"));
            const [fx = -1, fy = fx] = frequency.kind === "numbers" ? frequency.numbers : [];
            const [type, stitch] = [attribute(node, "type", "turbulence"), attribute(node, "stitchTiles", "noStitch")];
            const octaves = number("numOctaves", 1);

            if (fx < 0 || fy < 0 || (frequency.kind === "numbers" && frequency.numbers.length > 2) || !["turbulence", "fractalNoise"].includes(type) || !["stitch", "noStitch"].includes(stitch) || !Number.isInteger(octaves)) {
                problem = `baseFrequency, numOctaves, type '${type}' or stitchTiles '${stitch}' on <feTurbulence>`;
            }

            primitive = { kind: "turbulence", fractal: type === "fractalNoise", fx, fy, octaves: Math.max(octaves, 0), seed: number("seed", 0), stitch: stitch === "stitch" };
        } else if (node.tagName === "feDiffuseLighting" || node.tagName === "feSpecularLighting") {
            const specular = node.tagName === "feSpecularLighting";
            const color = paintColor(reader, take(nodeCss, "lighting-color", attribute(node, "lighting-color", "white")), "lighting-color");
            const sources = children(node).filter(source => !INERT_ELEMENTS.has(source.tagName));
            const source = sources[0];
            const lightAttributes = source ? LIGHT_ATTRIBUTES[source.tagName] : undefined;
            // A light's number, as the primitive's.
            const lightNumber = (name: string, fallback: number) => {
                const parsed = svgNumber(source ? attribute(source, name, String(fallback)) : undefined, fallback);

                if (parsed.kind === "invalid") {
                    problem = `${name} on <${source?.tagName ?? "light"}>, not a number`;
                }

                return parsed.kind === "number" ? parsed.value : fallback;
            };
            let light: Light = { kind: "distant", azimuth: 0, elevation: 0 };

            if (!source || !lightAttributes || sources.length > 1 || color.kind !== "color") {
                problem = `<${node.tagName}> without one light source or with a lighting-color that is not a colour`;
            } else {
                reportOthers(reader, source, readStyle(source), [lightAttributes]);
            }

            if (source?.tagName === "feDistantLight") {
                light = { kind: "distant", azimuth: lightNumber("azimuth", 0), elevation: lightNumber("elevation", 0) };
            } else if (source?.tagName === "fePointLight") {
                light = { kind: "point", x: lightNumber("x", 0), y: lightNumber("y", 0), z: lightNumber("z", 0) };
            } else if (source?.tagName === "feSpotLight") {
                const cone = hasAttribute(source, "limitingConeAngle") ? lightNumber("limitingConeAngle", 0) : undefined;

                light = {
                    kind: "spot",
                    x: lightNumber("x", 0),
                    y: lightNumber("y", 0),
                    z: lightNumber("z", 0),
                    at: [lightNumber("pointsAtX", 0), lightNumber("pointsAtY", 0), lightNumber("pointsAtZ", 0)],
                    exponent: lightNumber("specularExponent", 1),
                    cone,
                };
            }

            primitive = {
                kind: "lighting",
                input: input(node, "in"),
                specular,
                surfaceScale: number("surfaceScale", 1),
                constant: number(specular ? "specularConstant" : "diffuseConstant", 1),
                exponent: specular ? number("specularExponent", 1) : 1,
                color: color.kind === "color" ? color.color : { rgb: [255, 255, 255], alpha: 1 },
                light,
            };
        } else {
            const [sx, sy] = deviation(2);

            primitive = { kind: "drop-shadow", input: input(node, "in"), dx: number("dx", 2), dy: number("dy", 2), sx, sy, color: flood(), shadowOnly: false };
        }

        const result = attribute(node, "result", "");

        primitives.push(primitive);
        if (result) {
            results.set(result, primitives.length - 1);
        }
    }

    let value: FilterValue = { kind: "none" };

    if (problem) {
        reader.report(`<filter id="${id}"> in an SVG image is not drawn (${problem} is outside the subset); what it filters is drawn without it`);
    } else {
        value = { kind: "filter", filter: { region, linearRgb: space !== "sRGB", primitives, subregions }, colors: readsSourceColors(underSource(primitives).primitives) };
    }

    reader.filters.set(element, value);

    return value;
}

/**
 * `gradient` over `box` ([minX, minY, maxX, maxY] in user units, which an objectBoundingBox gradient spans) grown by
 * `margin` a side, faded by `opacity`, as a texture of its colours: what a filter around it reads. Colours interpolate
 * between stops in sRGB, unpremultiplied, as Chromium's.
 */
function gradientTexture(gradient: Gradient, box: readonly [number, number, number, number], margin: number, opacity: number): Texture {
    const [minX, minY, maxX, maxY] = box;
    const space = multiply(gradient.transform, gradient.boundingBox ? [maxX - minX, 0, 0, maxY - minY, minX, minY] : IDENTITY);
    const inverse = invert(space);
    const [x0, y0] = [minX - margin, minY - margin];
    const k = GRADIENT_TEXELS / Math.max(maxX - minX + 2 * margin, maxY - minY + 2 * margin, Number.MIN_VALUE);
    const [w, h] = [Math.max(Math.ceil((maxX - minX + 2 * margin) * k), 1), Math.max(Math.ceil((maxY - minY + 2 * margin) * k), 1)];
    const [alpha, rgb] = [new Uint8Array(w * h), new Uint8Array(w * h * 3)];
    const [v0 = 0, v1 = 0, v2 = 0, v3 = 0, v4 = 0, v5 = 0] = gradient.vector;
    const stops = gradient.stops;

    for (let index = 0; inverse.kind === "inverse" && index < w * h; index++) {
        const [gx, gy] = apply(inverse.matrix, x0 + ((index % w) + 0.5) / k, y0 + (Math.floor(index / w) + 0.5) / k);
        let t = 0;

        if (gradient.kind === "linear") {
            const [dx, dy] = [v2 - v0, v3 - v1];

            t = ((gx - v0) * dx + (gy - v1) * dy) / (dx * dx + dy * dy || 1);
        } else {
            // The circle through the point among those from the focus (t 0) to the end circle (t 1): |q - t e| = t r.
            const [ex, ey, qx, qy] = [v3 - v0, v4 - v1, gx - v0, gy - v1];
            const [a, b, c] = [ex * ex + ey * ey - v5 * v5, qx * ex + qy * ey, qx * qx + qy * qy];
            const root = Math.sqrt(Math.max(b * b - a * c, 0));

            t = Math.abs(a) < Number.EPSILON ? c / (2 * b || 1) : Math.max((b + root) / a, (b - root) / a);
        }

        if (gradient.spread === "repeat") {
            t -= Math.floor(t);
        } else if (gradient.spread === "reflect") {
            t = Math.abs(t - 2 * Math.floor(t / 2));
            t = t > 1 ? 2 - t : t;
        }

        t = Math.min(Math.max(t, 0), 1);
        let [from, to] = [stops[0], stops.at(-1)];

        for (const stop of stops) {
            if (stop.offset <= t) {
                from = stop;
            } else {
                to = stop;
                break;
            }
        }

        if (!from || !to) {
            continue;
        }

        const span = to.offset - from.offset;
        const f = span > 0 ? Math.min(Math.max((t - from.offset) / span, 0), 1) : 0;

        alpha[index] = Math.round((from.color.alpha + (to.color.alpha - from.color.alpha) * f) * opacity * CHANNEL_MAX);
        for (let channel = 0; channel < RGB_CHANNELS; channel++) {
            const [p, q] = [from.color.rgb[channel] ?? 0, to.color.rgb[channel] ?? 0];

            rgb[index * 3 + channel] = Math.round(p + (q - p) * f);
        }
    }

    return { alpha: { width: w, height: h, data: alpha }, rgb, toPixels: [k, 0, 0, k, -x0 * k, -y0 * k] };
}

/**
 * Sets `gradient` as the document's fill (or stroke) for what spans `box` ([minX, minY, maxX, maxY] in user units),
 * faded by `opacity`: its vector in that box or user space, then its `gradientTransform`. `reflect` and `repeat`
 * lay its stops out again from the first to the last repeat that reaches the box (PDF shadings only pad).
 */
function useGradient(reader: Reader, gradient: Gradient, box: readonly [number, number, number, number], opacity: number, target: "fill" | "stroke"): void {
    const doc = reader.paint.doc;
    const [minX, minY, maxX, maxY] = box;
    const space = multiply(gradient.transform, gradient.boundingBox ? [maxX - minX, 0, 0, maxY - minY, minX, minY] : IDENTITY);
    let vector = gradient.vector;
    let stops = gradient.stops;
    const inverse = invert(space);

    if (gradient.spread !== "pad" && inverse.kind === "inverse") {
        // How far along the vector (in its lengths) the box's corners lie: the repeats that reach them.
        const corners = [apply(inverse.matrix, minX, minY), apply(inverse.matrix, maxX, minY), apply(inverse.matrix, minX, maxY), apply(inverse.matrix, maxX, maxY)];
        const [x1 = 0, y1 = 0, x2 = 0, y2 = 0, , r = 0] = vector;
        let [from, to] = [0, 1];

        for (const [x, y] of corners) {
            if (gradient.kind === "linear") {
                const length = (x2 - x1) ** 2 + (y2 - y1) ** 2;
                const at = length > 0 ? ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / length : 0;

                [from, to] = [Math.min(from, Math.floor(at + SPREAD_EPSILON)), Math.max(to, Math.ceil(at - SPREAD_EPSILON))];
            } else {
                // A radial gradient's circles grow from the focus (x1, y1) to the end circle (x2 = cx, y2 = cy, r):
                // a point is inside circle t once t passes its distance from the focus over r less the focus's offset.
                const [cx = 0, cy = 0] = [vector[3], vector[4]];
                const room = r - Math.hypot(cx - x1, cy - y1);

                to = room > 0 ? Math.max(to, Math.ceil(Math.hypot(x - x1, y - y1) / room - SPREAD_EPSILON)) : to;
            }
        }

        if (to - from > MAX_SPREAD_REPEATS) {
            reader.report(`spreadMethod '${gradient.spread}' in an SVG image past ${MAX_SPREAD_REPEATS} repeats of its gradient is padded`);
            [from, to] = [Math.max(from, -MAX_SPREAD_REPEATS / 2), Math.min(to, from + MAX_SPREAD_REPEATS)];
        }

        const spread: { offset: number; color: Color }[] = [];

        for (let repeat = from; repeat < to; repeat++) {
            const mirrored = gradient.spread === "reflect" && Math.abs(repeat % 2) === 1;

            for (let index = 0; index < gradient.stops.length; index++) {
                const stop = mirrored ? gradient.stops[gradient.stops.length - 1 - index] : gradient.stops[index];

                if (stop) {
                    spread.push({ offset: (repeat - from + (mirrored ? 1 - stop.offset : stop.offset)) / (to - from), color: stop.color });
                }
            }
        }

        stops = spread;
        vector = gradient.kind === "linear" ? [x1 + from * (x2 - x1), y1 + from * (y2 - y1), x1 + to * (x2 - x1), y1 + to * (y2 - y1)] : [x1, y1, 0, x1 + to * ((vector[3] ?? 0) - x1), y1 + to * ((vector[4] ?? 0) - y1), to * r];
    }

    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = vector;
    // `as`: PDFKit 0.20's gradients have the stop and setTransform PdfkitGradient lists.
    const pdfGradient = (gradient.kind === "linear" ? doc.linearGradient(a, b, c, d) : doc.radialGradient(a, b, c, d, e, f)) as unknown as PdfkitGradient;

    pdfGradient.setTransform(...space);
    for (const stop of stops) {
        pdfGradient.stop(stop.offset, [...stop.color.rgb], stop.color.alpha * opacity * reader.paint.opacity);
    }

    // `as`: the same object, typed as @types/pdfkit names it.
    if (target === "fill") {
        doc.fillColor(pdfGradient as unknown as PDFKit.PDFGradient);
    } else {
        doc.strokeColor(pdfGradient as unknown as PDFKit.PDFGradient);
    }
}

/**
 * Widens `box` ([x0, y0, x1, y1]) by the bounding box of what `element` draws, mapped by `matrix`: SVG's getBBox, its
 * shapes' geometry (strokes left out), its text's glyph cells and its images' viewports, through its children's
 * transforms and `<use>`s but not its own transform.
 */
function boundingBox(reader: Reader, element: Element, inherited: Inherited, matrix: Matrix, box: [number, number, number, number]): void {
    const budget = reader.paint.budget;

    budget.svgElements += 1;
    if (budget.svgElements > MAX_RENDER_SVG_ELEMENTS) {
        reader.report(`SVG image elements past ${MAX_RENDER_SVG_ELEMENTS} per render, each <use> copy counted, are not drawn`);

        return;
    }

    const css = readStyle(element);
    const own = inherit(reader, element, css, inherited);
    const add = (x: number, y: number) => {
        const [px, py] = apply(matrix, x, y);

        [box[0], box[1], box[2], box[3]] = [Math.min(box[0], px), Math.min(box[1], py), Math.max(box[2], px), Math.max(box[3], py)];
    };
    const inner = (child: Element, from: Inherited, outer: Matrix) => boundingBox(reader, child, from, multiply(transformMatrix(reader, attribute(child, "transform", "")), outer), box);

    if (SHAPES.has(element.tagName)) {
        const shape = shapeTrace(reader, element);

        if (shape.kind === "none") {
            return;
        }

        const segments = mapSegments(record(reader.paint.doc, shape.trace), matrix);
        // Flattened finely for its size: the control points' box overstates a curve's.
        let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];

        for (const segment of segments) {
            for (let index = 1; index + 1 < segment.length; index += 2) {
                const [x, y] = [segment[index] as number, segment[index + 1] as number]; // `as`: odd indices of a segment are coordinates

                [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
            }
        }

        const flat = flatten(segments, IDENTITY, Math.max(x1 - x0, y1 - y0) / BOX_STEPS || 1, MAX_RENDER_SVG_POINTS - budget.svgPoints);

        if (flat.kind === "too-many") {
            reader.report(`filled shapes in SVG images past ${MAX_RENDER_SVG_POINTS} flattened points per render are not drawn`);

            return;
        }

        budget.svgPoints += flat.points;
        for (const { points } of flat.lines) {
            for (const [x, y] of points) {
                [box[0], box[1], box[2], box[3]] = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
            }
        }
    } else if (element.tagName === "text") {
        const text = layoutSvgText(reader, element, own, css);

        if (text.kind === "text") {
            const [x0, y0, x1, y1] = text.box;

            add(x0, y0);
            add(x1, y0);
            add(x0, y1);
            add(x1, y1);
        }
    } else if (element.tagName === "image") {
        const [x, y, width, height] = [svgNumber(attribute(element, "x", "0"), 0), svgNumber(attribute(element, "y", "0"), 0), svgNumber(attribute(element, "width", ""), Number.NaN), svgNumber(attribute(element, "height", ""), Number.NaN)];

        // shortcut: an image sized by its picture adds nothing; size it here as drawElement does when a deck clips one in its own box.
        if (x.kind === "number" && y.kind === "number" && width.kind === "number" && height.kind === "number" && width.value > 0 && height.value > 0) {
            add(x.value, y.value);
            add(x.value + width.value, y.value);
            add(x.value, y.value + height.value);
            add(x.value + width.value, y.value + height.value);
        }
    } else if (element.tagName === "g") {
        for (const child of children(element)) {
            if (SHAPES.has(child.tagName) || ["g", "text", "use", "image"].includes(child.tagName)) {
                inner(child, own, matrix);
            }
        }
    } else if (element.tagName === "use") {
        const target = reader.elements.get(URL_FRAGMENT.exec(attribute(element, "href", attribute(element, "xlink:href", "")))?.[1] ?? "");
        const [x, y] = [svgNumber(attribute(element, "x", "0"), 0), svgNumber(attribute(element, "y", "0"), 0)];

        if (!target || x.kind === "invalid" || y.kind === "invalid" || reader.using.has(target) || reader.using.size >= MAX_USE_DEPTH) {
            return;
        }

        const moved = multiply([1, 0, 0, 1, x.value, y.value], matrix);

        reader.using.add(target);
        if (target.tagName === "symbol") {
            const symbolStyle = inherit(reader, target, readStyle(target), own);

            for (const child of children(target)) {
                inner(child, symbolStyle, moved);
            }
        } else {
            inner(target, own, moved);
        }

        reader.using.delete(target);
    }
}

function drawChildren(reader: Reader, parent: Element, inherited: Inherited): void {
    for (const child of children(parent)) {
        drawElement(reader, child, inherited);
    }
}

/** Draws one element of the picture with what it inherits: a shape, group, text or `<use>`, faded, moved and clipped as it says. */
function drawElement(reader: Reader, child: Element, inherited: Inherited): void {
    const doc = reader.paint.doc;

    if (reader.failed.kind === "invalid") {
        return;
    }

    // `<defs>` draws nothing: readDefinitions has read it; a `<symbol>` draws only where a `<use>` names it, a `<mask>`
    // or `<filter>` where an element names it.
    if (INERT_ELEMENTS.has(child.tagName) || child.tagName === "defs" || child.tagName === "symbol" || child.tagName === "mask" || child.tagName === "filter") {
        return;
    }

    if (!SHAPES.has(child.tagName) && !["g", "text", "use", "image"].includes(child.tagName)) {
        reader.report(`<${child.tagName}> in an SVG image is not drawn`);

        return;
    }

    reader.paint.budget.svgElements += 1;
    if (reader.paint.budget.svgElements > MAX_RENDER_SVG_ELEMENTS) {
        reader.report(`SVG image elements past ${MAX_RENDER_SVG_ELEMENTS} per render, each <use> copy counted, are not drawn`);

        return;
    }

    const css = readStyle(child);
    const own = inherit(reader, child, css, inherited);
    const opacity = opacityOf(child, css);
    const clipValue = take(css, "clip-path", attribute(child, "clip-path", ""));
    const clipId = URL_REFERENCE.exec(clipValue)?.[1];
    const clip = clipId === undefined ? undefined : reader.clips.get(clipId);

    // SVG draws nothing for a reference to a missing clip path.
    if (clipValue && clipValue !== "none" && !clip) {
        reader.report(`clip-path '${clipValue}' in an SVG image names no <clipPath> in <defs>; the <${child.tagName}> is not drawn`);

        return;
    }

    const maskValue = take(css, "mask", attribute(child, "mask", "none"));
    const maskId = URL_REFERENCE.exec(maskValue)?.[1];
    const mask = maskId === undefined ? undefined : reader.elements.get(maskId);
    let region: readonly [number, number, number, number] | undefined;
    // The mask content's mapping from the bounding box (maskContentUnits="objectBoundingBox"), if any.
    let contentMatrix: Matrix | undefined;

    if (maskValue !== "none" && mask?.tagName !== "mask") {
        reader.report(`mask '${maskValue}' in an SVG image names no <mask>; the <${child.tagName}> is not drawn`);

        return;
    }

    const maskUnits = mask ? attribute(mask, "maskUnits", "objectBoundingBox") : "userSpaceOnUse";
    const contentUnits = mask ? attribute(mask, "maskContentUnits", "userSpaceOnUse") : "userSpaceOnUse";
    // The element's bounding box (SVG's getBBox, in its user space), for a clip path or mask in objectBoundingBox
    // units; an element without one is not drawn under them, as in SVG.
    let boxMatrix: Matrix = IDENTITY;

    if (clip?.boundingBox || maskUnits === "objectBoundingBox" || contentUnits === "objectBoundingBox") {
        const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];

        boundingBox(reader, child, inherited, IDENTITY, box);
        const [x0, y0, x1, y1] = box;

        if (!(x1 - x0 > 0 && y1 - y0 > 0)) {
            return;
        }

        boxMatrix = [x1 - x0, 0, 0, y1 - y0, x0, y0];
    }

    if (mask) {
        const sides = [svgNumber(attribute(mask, "x", "0"), 0), svgNumber(attribute(mask, "y", "0"), 0), svgNumber(attribute(mask, "width", "0"), 0), svgNumber(attribute(mask, "height", "0"), 0)];
        const type = take(readStyle(mask), "mask-type", attribute(mask, "mask-type", "luminance"));
        const units: ReadonlySet<string> = new Set(["userSpaceOnUse", "objectBoundingBox"]);

        if (!units.has(contentUnits) || !units.has(maskUnits) || (type !== "luminance" && type !== "alpha") || reader.using.has(mask)) {
            reader.report(`a <mask> in an SVG image with maskContentUnits '${contentUnits}', maskUnits '${maskUnits}', mask-type '${type}' or that masks itself is not drawn; the <${child.tagName}> is not drawn`);

            return;
        }

        if (maskUnits === "userSpaceOnUse") {
            const [x, y, width, height] = sides;

            if (x?.kind !== "number" || y?.kind !== "number" || width?.kind !== "number" || height?.kind !== "number") {
                reader.report(`a <mask> in an SVG image with a non-numeric x, y, width or height is not drawn; the <${child.tagName}> is not drawn`);

                return;
            }

            region = [x.value, y.value, width.value, height.value];
        } else {
            // Fractions of the bounding box, SVG's default region growing it by 10% a side.
            const [w, , , h, x0, y0] = boxMatrix;

            region = [x0 + fraction(reader, mask, "x", -0.1) * w, y0 + fraction(reader, mask, "y", -0.1) * h, fraction(reader, mask, "width", 1.2) * w, fraction(reader, mask, "height", 1.2) * h];
        }

        contentMatrix = contentUnits === "objectBoundingBox" ? boxMatrix : undefined;
    }

    const clipPaths = clip?.boundingBox ? clip.paths.map(path => mapSegments(path, boxMatrix)) : clip?.paths;

    // A filter that names no <filter>, or one outside the subset, is ignored, as browsers ignore it.
    const filterValue = take(css, "filter", attribute(child, "filter", "none"));
    const filterId = URL_REFERENCE.exec(filterValue)?.[1];
    const filterElement = filterId === undefined ? undefined : reader.elements.get(filterId);
    let filter: FilterValue = { kind: "none" };

    if (filterValue !== "none" && filterElement?.tagName !== "filter") {
        reader.report(`filter '${filterValue}' in an SVG image is not a url() naming a <filter>; the <${child.tagName}> is drawn without it`);
    } else if (filterElement) {
        filter = readFilter(reader, filterElement);
    }

    // Inside a filtered element, the filter sees the element clipped, masked and faded as SVG composites it.
    const grouped = reader.filtering !== "none" && (opacity < 1 || clipPaths !== undefined || mask !== undefined);
    const effects = reader.paint.effects;

    // The element in its user space after its transform: masked there, then faded as one group and clipped there,
    // as pdf-core pushes a clip, and filtered inside that (SVG filters first). A masked element is a group, so its
    // mask applies to it as a whole.
    const frame = (draw: () => void) => {
        let maskKind: "luminance" | "alpha" | "none" = "none";

        doc.save();
        applyTransform(reader, attribute(child, "transform", ""));
        if (grouped) {
            effects.openGroup("content");
        }

        if (mask) {
            const maskCss = readStyle(mask);
            const maskStyle = inherit(reader, mask, maskCss, INITIAL);

            maskKind = take(maskCss, "mask-type", attribute(mask, "mask-type", "luminance")) === "alpha" ? "alpha" : "luminance";
            reportOthers(reader, mask, maskCss, [MASK_ATTRIBUTES, PAINT_PROPERTIES, FONT_PROPERTIES]);
            reader.using.add(mask);
            softMask(doc, maskKind, () => {
                if (grouped) {
                    effects.openGroup("mask");
                }

                if (region) {
                    doc.rect(...region).clip();
                    if (grouped) {
                        const [x, y, width, height] = region;

                        effects.clip(doc, [["M", x, y], ["L", x + width, y], ["L", x + width, y + height], ["L", x, y + height], ["Z"]]);
                    }
                }

                if (contentMatrix) {
                    doc.transform(...contentMatrix);
                }

                drawChildren(reader, mask, maskStyle);
                if (grouped) {
                    effects.closeGroup(1, "none");
                }
            });
            reader.using.delete(mask);
        }

        opacityGroup(
            doc,
            opacity,
            () => {
                if (clipPaths) {
                    for (const path of clipPaths) {
                        replay(doc, path);
                    }

                    // An empty clip path clips everything away.
                    if (!clipPaths.length) {
                        doc.rect(0, 0, 0, 0);
                    }

                    doc.clip();
                    if (grouped) {
                        effects.clip(doc, clipPaths.flat());
                    }
                }

                if (filter.kind === "none") {
                    draw();

                    return;
                }

                const outer = reader.filtering;

                // A filter inside another gives it its result, which the outer reads in colour when it reads colours.
                reader.filtering = filter.colors || outer === "colors" ? "colors" : "alpha";
                effects.filter(doc, filter.filter, reader.paint.opacity, outer !== "none", reader.report, draw);
                reader.filtering = outer;
            },
            mask ? "always" : "when-faded",
        );
        if (grouped) {
            effects.closeGroup(opacity, maskKind);
        }

        doc.restore();
    };

    if (SHAPES.has(child.tagName)) {
        const element = child;

        reportOthers(reader, element, css, [new Set(GEOMETRY[element.tagName]), SHAPE_ATTRIBUTES, PAINT_PROPERTIES]);
        if (children(element).length) {
            reader.report(`content inside <${element.tagName}> in an SVG image is not drawn`);
        }

        const fillColor = element.tagName === "line" || !own.fill ? undefined : { ...own.fill, alpha: own.fill.alpha * own.fillOpacity };
        const gradient = element.tagName === "line" || own.fillGradient === undefined ? undefined : reader.gradients.get(own.fillGradient);
        const strokeGradient = own.strokeGradient === undefined || !(own.strokeWidth > 0) ? undefined : reader.gradients.get(own.strokeGradient);
        // A gradient stroke draws with the stroke's settings; its colour is the gradient's.
        const strokeColor = own.stroke && own.strokeWidth > 0 ? { ...own.stroke, alpha: own.stroke.alpha * own.strokeOpacity } : strokeGradient ? { rgb: [0, 0, 0] as const, alpha: own.strokeOpacity } : undefined;
        const shape = shapeTrace(reader, element);

        if (shape.kind === "none") {
            return;
        }

        const { trace } = shape;
        const stroked = !!strokeColor && strokeColor.alpha > 0;
        // A path without area (open lines, filled black by default) fills nothing: a closed outline of the path
        // must enclose area (shoelace sum of its flattened subpaths).
        let filled = false;
        // The flattened path's bounding box, which a gradient in objectBoundingBox units spans.
        let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];

        if ((fillColor && fillColor.alpha > 0) || gradient || strokeGradient) {
            const budget = reader.paint.budget;
            const flat = flatten(record(doc, trace), IDENTITY, AREA_TOLERANCE, MAX_RENDER_SVG_POINTS - budget.svgPoints);

            if (flat.kind === "too-many") {
                reader.report(`filled shapes in SVG images past ${MAX_RENDER_SVG_POINTS} flattened points per render are not drawn`);

                return;
            }

            budget.svgPoints += flat.points;
            for (const { points } of flat.lines) {
                let sum = 0;

                for (const [index, [x, y]] of points.entries()) {
                    const [nx, ny] = points[(index + 1) % points.length] ?? [x, y];

                    sum = sum + x * ny - nx * y;
                    [minX, minY, maxX, maxY] = [Math.min(minX, x), Math.min(minY, y), Math.max(maxX, x), Math.max(maxY, y)];
                }

                if (Math.abs(sum) > 0) {
                    filled = true;
                }
            }
        }

        // A gradient fill takes only a shape with area, a gradient stroke anything with a bounding box.
        filled &&= (fillColor !== undefined && fillColor.alpha > 0) || gradient !== undefined;
        if (!filled && !stroked) {
            return;
        }

        frame(() => {
            let visible = stroked;

            if (strokeColor && stroked) {
                stroke(reader.paint, strokeColor, own.strokeWidth);
                doc.lineCap(own.cap).lineJoin(own.join).miterLimit(own.miterLimit);
                visible = dash(doc, own.dashes);
                // SVG paints a gradient stroke over the bounding box of the shape's geometry; one without a box (a
                // horizontal line in objectBoundingBox units) paints nothing.
                if (strokeGradient && !(strokeGradient.boundingBox && (maxX - minX <= 0 || maxY - minY <= 0))) {
                    useGradient(reader, strokeGradient, [minX, minY, maxX, maxY], own.strokeOpacity, "stroke");
                } else if (strokeGradient) {
                    visible = false;
                }
            }

            if (gradient && filled) {
                useGradient(reader, gradient, [minX, minY, maxX, maxY], own.fillOpacity, "fill");
            } else if (fillColor && filled) {
                fill(reader.paint, fillColor);
            }

            const rule = own.evenOdd ? "even-odd" : "non-zero";

            if (filled || visible) {
                trace(doc);
                if (filled && visible) {
                    doc.fillAndStroke(rule);
                } else if (filled) {
                    doc.fill(rule);
                } else {
                    doc.stroke();
                }
            }

            // What a filter around the shape reads of it.
            if (reader.filtering !== "none" && filled) {
                captureFill(reader.paint, gradient ? OPAQUE : (fillColor ?? { rgb: [0, 0, 0], alpha: 0 }), trace, gradient && gradientTexture(gradient, [minX, minY, maxX, maxY], 0, own.fillOpacity));
            }

            if (reader.filtering !== "none" && visible && strokeColor) {
                // The texture reaches past the geometry by the stroke's miters.
                const texture = strokeGradient && gradientTexture(strokeGradient, [minX, minY, maxX, maxY], (own.strokeWidth / 2) * Math.max(own.miterLimit, 1), own.strokeOpacity);

                captureStroke(reader.paint, strokeGradient ? OPAQUE : strokeColor, { width: own.strokeWidth, cap: own.cap, join: own.join, miterLimit: own.miterLimit, dashes: own.dashes }, trace, texture);
            }
        });
    } else if (child.tagName === "g") {
        reportOthers(reader, child, css, [GROUP_ATTRIBUTES, PAINT_PROPERTIES, FONT_PROPERTIES]);
        frame(() => drawChildren(reader, child, own));
    } else if (child.tagName === "use") {
        // The element `href` names, drawn at (x, y) with what the `<use>` inherits, as SVG instantiates it.
        const href = attribute(child, "href", attribute(child, "xlink:href", ""));
        const target = reader.elements.get(URL_FRAGMENT.exec(href)?.[1] ?? "");
        const [x, y] = [svgNumber(attribute(child, "x", "0"), 0), svgNumber(attribute(child, "y", "0"), 0)];

        reportOthers(reader, child, css, [USE_ATTRIBUTES, PAINT_PROPERTIES, FONT_PROPERTIES]);
        if (!target || x.kind === "invalid" || y.kind === "invalid") {
            reader.report(`<use href="${href}"> in an SVG image names no element of the picture, or has a non-numeric x or y; nothing is drawn`);

            return;
        }

        // A `<use>` that reaches itself again draws nothing more, as SVG refuses the cycle.
        if (reader.using.has(target) || reader.using.size >= MAX_USE_DEPTH) {
            reader.report(`<use href="${href}"> in an SVG image refers back to itself or nests more than ${MAX_USE_DEPTH} deep; it is not drawn again`);

            return;
        }

        frame(() => {
            doc.translate(x.value, y.value);
            reader.using.add(target);
            if (target.tagName === "symbol") {
                // A symbol draws its content as a group; its own viewBox would size it into the use's width and height.
                const symbolCss = readStyle(target);
                const symbolStyle = inherit(reader, target, symbolCss, own);

                reportOthers(reader, target, symbolCss, [PAINT_PROPERTIES, FONT_PROPERTIES]);
                drawChildren(reader, target, symbolStyle);
            } else {
                drawElement(reader, target, own);
            }

            reader.using.delete(target);
        });
    } else if (child.tagName === "image") {
        // A picture of its own, from a data: URI only (an SVG `<img>` loads nothing else), placed in its viewport by
        // preserveAspectRatio as the root is, and clipped to the viewport.
        const href = attribute(child, "href", attribute(child, "xlink:href", ""));
        const dataUri = DATA_URI.exec(href);
        // A width or height that is absent or `auto` comes from the picture (SVG 2), in px, which are user units.
        const side = (name: string) => (["", "auto"].includes(attribute(child, name, "").trim()) ? ({ kind: "auto" } as const) : svgNumber(attribute(child, name, ""), Number.NaN));
        const [x, y, width, height] = [svgNumber(attribute(child, "x", "0"), 0), svgNumber(attribute(child, "y", "0"), 0), side("width"), side("height")];
        const fitValue = attribute(child, "preserveAspectRatio", "xMidYMid meet");
        const [mode, slice] = fitValue.trim().split(/\s+/);
        const align = ALIGN.exec(mode ?? "");

        reportOthers(reader, child, css, [IMAGE_ATTRIBUTES]);
        if (!dataUri) {
            reader.report("an <image> in an SVG image is drawn from a data: URI only, as in an <img>; this one is not drawn");

            return;
        }

        if (x.kind === "invalid" || y.kind === "invalid" || width.kind === "invalid" || height.kind === "invalid" || (width.kind === "number" && !(width.value > 0)) || (height.kind === "number" && !(height.value > 0))) {
            reader.report("an <image> in an SVG image without a numeric x, y and a positive (or auto) width and height is not drawn");

            return;
        }

        if (mode !== "none" && (!align || (slice !== undefined && slice !== "meet" && slice !== "slice"))) {
            reader.report(`preserveAspectRatio '${fitValue}' on an <image> in an SVG image is not drawn; the image is not drawn`);

            return;
        }

        const decoded = dataUriBytes(dataUri);
        const mime = (dataUri[1] || "unknown").toLowerCase();

        if (decoded.kind === "invalid") {
            reader.report(`an <image> in an SVG image has a data: URI whose payload is not ${decoded.base64 ? "base64" : "percent-encoded (%XX)"}; it is not drawn`);

            return;
        }

        const raster = pictureOf(reader.paint, dataUri[0], decoded.bytes, mime);

        if (raster.kind === "invalid") {
            reader.failed = raster;

            return;
        }

        if (raster.kind === "other" && mime !== "image/svg+xml") {
            reader.report(`an <image> of format '${mime}' in an SVG image is not drawn (not a PNG, JPEG, GIF, WebP or SVG image)`);

            return;
        }

        let picture = { width: 0, height: 0 };

        if (raster.kind !== "other") {
            picture = raster.image;
        } else if (width.kind === "auto" || height.kind === "auto") {
            // A nested SVG's own size, as Chromium sizes an <img> of it (CSS's replaced elements): its root's width and
            // height (user units, px), its aspect ratio from them or its viewBox, and CSS's 300 x 150 default object
            // size for what neither gives.
            const tree = parseTree(new TextDecoder().decode(decoded.bytes), "fragment");
            const root = tree.kind === "tree" ? tree.elements[0] : undefined;
            const own = (name: string) => {
                const parsed = root ? svgNumber(attribute(root, name, "") || undefined, Number.NaN) : ({ kind: "invalid" } as const);

                return parsed.kind === "number" && parsed.value > 0 ? parsed.value : Number.NaN;
            };
            const [iw, ih] = [own("width"), own("height")];
            const view = numberList(root ? attribute(root, "viewBox", "") : "");
            const [, , vw = Number.NaN, vh = Number.NaN] = view.kind === "numbers" && view.numbers.length === 4 ? view.numbers : [];
            const ratio = iw > 0 && ih > 0 ? iw / ih : vw > 0 && vh > 0 ? vw / vh : Number.NaN;
            const [defaultWidth, defaultHeight] = DEFAULT_OBJECT_SIZE;

            if (width.kind === "number") {
                picture = { width: width.value, height: ratio > 0 ? width.value / ratio : ih > 0 ? ih : defaultHeight };
            } else if (height.kind === "number") {
                picture = { width: ratio > 0 ? height.value * ratio : iw > 0 ? iw : defaultWidth, height: height.value };
            } else if (iw > 0 || ih > 0) {
                picture = { width: iw > 0 ? iw : ratio > 0 ? ih * ratio : defaultWidth, height: ih > 0 ? ih : ratio > 0 ? iw / ratio : defaultHeight };
            } else if (ratio > 0) {
                // The ratio fitted into the default size.
                picture = ratio >= defaultWidth / defaultHeight ? { width: defaultWidth, height: defaultWidth / ratio } : { width: defaultHeight * ratio, height: defaultHeight };
            } else {
                picture = { width: defaultWidth, height: defaultHeight };
            }
        }

        // One side auto keeps the picture's aspect ratio.
        const [autoWidth, autoHeight] = [height.kind === "number" ? (picture.width * height.value) / picture.height : picture.width, width.kind === "number" ? (picture.height * width.value) / picture.width : picture.height];
        const viewport = { x: x.value, y: y.value, width: width.kind === "number" ? width.value : autoWidth, height: height.kind === "number" ? height.value : autoHeight };

        frame(() => {
            doc.rect(viewport.x, viewport.y, viewport.width, viewport.height).clip();
            if (raster.kind === "other") {
                // Chromium fits a nested SVG by its own preserveAspectRatio unless the <image>'s is `none`, which
                // stretches it; a filter around it reads what it draws.
                const segments: Segment[] = [["M", viewport.x, viewport.y], ["L", viewport.x + viewport.width, viewport.y], ["L", viewport.x + viewport.width, viewport.y + viewport.height], ["L", viewport.x, viewport.y + viewport.height], ["Z"]];

                if (reader.filtering !== "none") {
                    effects.openGroup("content");
                    effects.clip(doc, segments);
                }

                const inner = drawSvgImage(new TextDecoder().decode(decoded.bytes), reader.paint, viewport, { kind: "image", stretch: mode === "none", filtering: reader.filtering });

                if (inner.kind === "invalid") {
                    reader.failed = inner;
                }

                if (reader.filtering !== "none") {
                    effects.closeGroup(1, "none");
                }

                return;
            }

            const scale = (slice === "slice" ? Math.max : Math.min)(viewport.width / picture.width, viewport.height / picture.height);
            const [sx, sy] = mode === "none" ? [viewport.width / picture.width, viewport.height / picture.height] : [scale, scale];
            const [ax, ay] = [AXIS[align?.[1] ?? "Mid"] ?? 0.5, AXIS[align?.[2] ?? "Mid"] ?? 0.5];
            const [left, top, width, height] = [viewport.x + (viewport.width - picture.width * sx) * ax, viewport.y + (viewport.height - picture.height * sy) * ay, picture.width * sx, picture.height * sy];

            // An image XObject is painted with the fill alpha (ISO 32000-1 11.6.4.4).
            doc.fillOpacity(reader.paint.opacity);
            // `as`: the parsed image PDFKit's image() takes as its source.
            doc.image(picture as unknown as ArrayBuffer, left, top, { width, height });
            // What a filter around the image reads of it: its pixels within the viewport, or their alpha alone.
            if (reader.filtering !== "none") {
                const colors = reader.filtering === "colors" ? colorsOf(raster.bytes, mime) : undefined;

                if (colors?.kind === "invalid") {
                    reader.failed = colors;

                    return;
                }

                const cast = colors ? { kind: "alpha" as const, alpha: colors.alpha } : alphaOf(raster.bytes, mime);

                if (cast.kind === "invalid") {
                    reader.failed = cast;

                    return;
                }

                const toPixels: Matrix = cast.kind === "alpha" ? [cast.alpha.width / width, 0, 0, cast.alpha.height / height, (-left * cast.alpha.width) / width, (-top * cast.alpha.height) / height] : IDENTITY;
                const texture: Texture | undefined = cast.kind === "alpha" ? { alpha: cast.alpha, toPixels, ...(colors ? { rgb: colors.rgb } : {}) } : undefined;
                const [l, t] = [Math.max(left, viewport.x), Math.max(top, viewport.y)];
                const [r, b] = [Math.min(left + width, viewport.x + viewport.width), Math.min(top + height, viewport.y + viewport.height)];

                captureFill(reader.paint, OPAQUE, pen => pen.rect(l, t, r - l, b - t), texture);
            }
        });
    } else {
        const order = attribute(child, "paint-order", "normal");
        const text = layoutSvgText(reader, child, own, css);

        if (!["normal", "stroke"].includes(order)) {
            reader.report(`a <text> in an SVG image with paint-order '${order}' is not drawn`);

            return;
        }

        if (text.kind === "none") {
            return;
        }

        frame(() => {
            for (const piece of text.pieces) {
                const { run, style } = piece;
                const outline = style.stroke && style.strokeWidth > 0 ? { width: style.strokeWidth, color: { ...style.stroke, alpha: style.stroke.alpha * style.strokeOpacity } } : undefined;
                const gradient = style.fillGradient === undefined ? undefined : reader.gradients.get(style.fillGradient);
                const strokeGradient = style.strokeGradient === undefined || !(style.strokeWidth > 0) ? undefined : reader.gradients.get(style.strokeGradient);

                if (gradient || strokeGradient) {
                    // A gradient paints the glyph outlines as a path, over the whole text's glyph cells (its
                    // objectBoundingBox); paint-order: stroke draws the outline under the fill.
                    const segments = textOutline({ pieces: [piece] });
                    const paints: ("fill" | "stroke")[] = order === "stroke" ? ["stroke", "fill"] : ["fill", "stroke"];

                    for (const target of paints) {
                        if (target === "fill" && gradient) {
                            useGradient(reader, gradient, text.box, style.fillOpacity, "fill");
                        } else if (target === "fill" && run.color.alpha > 0) {
                            fill(reader.paint, run.color);
                        } else if (target === "stroke" && (strokeGradient || outline)) {
                            stroke(reader.paint, outline?.color ?? { rgb: [0, 0, 0], alpha: 1 }, style.strokeWidth);
                            if (strokeGradient) {
                                useGradient(reader, strokeGradient, text.box, style.strokeOpacity, "stroke");
                            }
                        } else {
                            continue;
                        }

                        replay(doc, segments);
                        if (target === "fill") {
                            doc.fill("non-zero");
                            // What a filter around the text reads of it: the fill, as drawLayout captures plain text.
                            if (reader.filtering !== "none") {
                                captureFill(reader.paint, gradient ? OPAQUE : run.color, pen => replay(pen, segments), gradient && gradientTexture(gradient, text.box, 0, style.fillOpacity));
                            }
                        } else {
                            doc.stroke();
                        }
                    }

                    continue;
                }

                // paint-order: stroke draws the outline under the fill: the outline alone first, then the fill.
                const passes = order === "stroke" && outline ? [{ ...run, color: { ...run.color, alpha: 0 }, outline }, run] : [{ ...run, ...(outline ? { outline } : {}) }];

                for (const pass of passes) {
                    const drawn = drawLayout(reader.paint, pass === run ? piece.layout : layoutRun(reader, pass), piece.x, piece.y);

                    if (drawn.kind === "invalid") {
                        reader.failed = drawn;

                        return;
                    }
                }
            }
        });
    }
}

/** `run` laid out unwrapped by the text box layout, each character in the first face of its family list that has it. */
function layoutRun(reader: Reader, run: Run): BoxLayout {
    return layoutText({ ...TEXT_BOX, paragraphs: [{ ...TEXT_PARAGRAPH, lineStartFaces: new Map(), runs: [run] }] }, 0, reader.paint.shaper, missing => reader.paint.missingFace(missing.face.family, reader.paint.shaper.chain(run.face)));
}

/** One run of an SVG `<text>` placed for drawing: its text in one style from its pen at (x, y), its baseline's start. */
type TextPiece = { readonly run: Run; readonly style: Inherited; readonly layout: BoxLayout; readonly x: number; readonly y: number };

/** A `<text>` laid out: its pieces and their glyph cells' bounding box, or nothing to draw (reported, or empty). */
type SvgText = { readonly kind: "text"; readonly pieces: readonly TextPiece[]; readonly box: readonly [number, number, number, number] } | { readonly kind: "none" };

/**
 * Lays out a `<text>` and its `<tspan>`s as Chromium does: white space collapsed across them (unless `xml:space`
 * preserves it), each character at the x, y, dx and dy lists of the nearest element that gives one, a new chunk at
 * each absolute x or y, anchored as a whole by `text-anchor`, on the alphabetic or central baseline. Each run of one
 * style is laid out unwrapped by the text box layout, each character in the first face of its family list that has it.
 */
function layoutSvgText(reader: Reader, element: Element, own: Inherited, css: Style): SvgText {
    const anchor = attribute(element, "text-anchor", "start");
    const baseline = attribute(element, "dominant-baseline", "auto");
    const space = element.attrs.find(({ name, prefix }) => (prefix ? `${prefix}:${name}` : name) === "xml:space")?.value ?? "default";
    const chars: { char: string; style: Inherited; x?: number; y?: number; dx: number; dy: number }[] = [];
    // Each element's characters, parents before their children, so a child's positions replace its parent's.
    const ranges: { element: Element; start: number; end: number }[] = [];
    let valid = true;
    const collect = (parent: Element, style: Inherited) => {
        const range = { element: parent, start: chars.length, end: chars.length };

        ranges.push(range);
        for (const node of parent.childNodes) {
            if (!isElement(node)) {
                // CSS white space: `preserve` keeps every space (a newline or tab is one), the default collapses runs
                // across elements and trims both ends.
                for (const char of "value" in node ? node.value : "") {
                    const blank = /[ \t\n\r\f]/.test(char);

                    if (space !== "preserve" && blank && (!chars.length || chars.at(-1)?.char === " ")) {
                        continue;
                    }

                    chars.push({ char: blank ? " " : char, style, dx: 0, dy: 0 });
                }

                continue;
            }

            if (node.tagName !== "tspan") {
                reader.report(`<${node.tagName}> inside a <text> in an SVG image is not drawn`);
                continue;
            }

            const spanCss = readStyle(node);
            const spanStyle = inherit(reader, node, spanCss, style);

            reportOthers(reader, node, spanCss, [TSPAN_ATTRIBUTES, PAINT_PROPERTIES, FONT_PROPERTIES]);
            collect(node, spanStyle);
        }

        range.end = chars.length;
    };

    reportOthers(reader, element, css, [TEXT_ATTRIBUTES, PAINT_PROPERTIES, FONT_PROPERTIES]);
    collect(element, own);
    if (space !== "preserve" && chars.at(-1)?.char === " ") {
        chars.pop();
    }

    for (const { element: holder, start, end } of ranges) {
        for (const name of ["x", "y", "dx", "dy"] as const) {
            const value = attribute(holder, name, "");
            const list = numberList(value);

            if (list.kind === "invalid") {
                valid = false;
                continue;
            }

            for (const [index, number] of list.numbers.entries()) {
                const char = chars[start + index];

                if (start + index < Math.min(end, chars.length) && char) {
                    char[name] = number;
                }
            }
        }
    }

    if (!["start", "middle", "end"].includes(anchor) || !["auto", "alphabetic", "central"].includes(baseline) || !valid) {
        reader.report(`a <text> in an SVG image with text-anchor '${anchor}', dominant-baseline '${baseline}' or a non-numeric x, y, dx or dy is not drawn`);

        return { kind: "none" };
    }

    const pieces: TextPiece[] = [];
    let [penX, penY] = [0, 0];
    // The current chunk's first piece, and the run of characters of one style and place being gathered.
    let chunkStart = 0;
    let gathering: { text: string; style: Inherited; x: number; y: number } | undefined;
    const close = () => {
        const { style } = gathering ?? {};

        if (!gathering || !style) {
            return;
        }

        const [family, ...fallbacks] = style.fontFamilies;

        if (family === undefined || style.fontSize === undefined) {
            reader.report("a <text> in an SVG image without a font-family and font-size is not drawn");
        } else if (style.fontSize > 0) {
            const color = style.fill ? { ...style.fill, alpha: style.fill.alpha * style.fillOpacity } : { rgb: [0, 0, 0] as const, alpha: 0 };
            const run = {
                text: gathering.text,
                face: { family, fallbacks, bold: style.bold, italic: style.italic },
                size: style.fontSize,
                color,
                letterSpacing: 0,
                kerning: true,
                shift: 0,
                softBreakBefore: false,
                // Chromium synthesizes a style the face lacks, as pdf-core draws SVG text.
                synthesis: BROWSER_SYNTHESIS,
            };
            const layout = layoutRun(reader, run);
            const primary = reader.paint.shaper.chain(run.face).faces[0];
            // Chromium's central baseline: half the primary face's ascent and descent below the given y.
            const central = baseline === "central" && primary ? ((primary.font.ascent + primary.font.descent) / primary.font.unitsPerEm / 2) * run.size : 0;
            let advance = 0;

            // Its advance: where its last fragment ends, trailing spaces included (they do not hang between runs).
            for (const line of layout.lines) {
                for (const fragment of line.fragments) {
                    advance = Math.max(advance, fragment.x + fragment.width);
                }
            }

            pieces.push({ run, style, layout, x: gathering.x, y: gathering.y + central });
            penX = gathering.x + advance;
        }

        gathering = undefined;
    };
    // Moves the finished chunk by its anchor, and the pen with it.
    const anchorChunk = () => {
        const first = pieces[chunkStart];

        if (first && anchor !== "start") {
            const shift = ((penX - first.x) * (anchor === "middle" ? 1 : 2)) / 2;

            for (let index = chunkStart; index < pieces.length; index++) {
                const piece = pieces[index];

                if (piece) {
                    pieces[index] = { ...piece, x: piece.x - shift };
                }
            }

            penX -= shift;
        }

        chunkStart = pieces.length;
    };

    for (const [index, char] of chars.entries()) {
        const chunk = index === 0 || char.x !== undefined || char.y !== undefined;

        if (chunk || char.dx || char.dy || char.style !== gathering?.style) {
            close();
        }

        if (chunk) {
            anchorChunk();
            [penX, penY] = [char.x ?? penX, char.y ?? penY];
        }

        [penX, penY] = [penX + char.dx, penY + char.dy];
        gathering ??= { text: "", style: char.style, x: penX, y: penY };
        gathering.text += char.char;
    }

    close();
    anchorChunk();
    // The glyph cells' box, which a gradient in objectBoundingBox units spans.
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];

    for (const { layout, x, y } of pieces) {
        for (const line of layout.lines) {
            for (const { face, size, x: at, width } of line.fragments) {
                const scale = size / face.font.unitsPerEm;

                [minX, maxX] = [Math.min(minX, x + at), Math.max(maxX, x + at + width)];
                [minY, maxY] = [Math.min(minY, y + line.baseline - face.font.ascent * scale), Math.max(maxY, y + line.baseline - face.font.descent * scale)];
            }
        }
    }

    return pieces.length ? { kind: "text", pieces, box: [minX, minY, maxX, maxY] } : { kind: "none" };
}

/**
 * The glyph outlines of laid-out text, in its user space, as drawLayout draws them: a bold or italic the face lacks is
 * synthesized, leaned about the baseline and grown by its stroke (the stroke's outline, turned the way the glyphs'
 * outer contours run, so the nonzero rule fills their union).
 */
function textOutline(text: { readonly pieces: readonly TextPiece[] }): Segment[] {
    const segments: Segment[] = [];

    for (const { layout, x, y } of text.pieces) {
        for (const line of layout.lines) {
            for (const fragment of line.fragments) {
                const { run, face, size } = fragment;
                const baseline = y + line.baseline + fragment.glyphsAt.down;
                const shear = run.face.italic && !face.italic ? run.synthesis.italicShear : 0;
                const glyphs = glyphOutline(face, size, fragment.text, x + fragment.x + fragment.glyphsAt.along, baseline, { features: fragment.features, letterSpacing: run.letterSpacing });
                const start = segments.length;

                for (const segment of glyphs) {
                    if (segment[0] === "Z" || !shear) {
                        segments.push(segment);
                    } else if (segment[0] === "C") {
                        const [, x1, y1, x2, y2, x3, y3] = segment;

                        segments.push(["C", x1 - shear * (y1 - baseline), y1, x2 - shear * (y2 - baseline), y2, x3 - shear * (y3 - baseline), y3]);
                    } else {
                        segments.push([segment[0], segment[1] - shear * (segment[2] - baseline), segment[2]]);
                    }
                }

                const width = run.face.bold && !face.bold ? size * run.synthesis.boldStroke : 0;
                const flat = width > 0 ? flatten(segments.slice(start), IDENTITY, TEXT_TOLERANCE, MAX_RENDER_SVG_POINTS) : undefined;

                if (flat?.kind !== "lines") {
                    continue;
                }

                // The glyphs' signed area: their outer contours set its sign.
                let area = 0;

                for (const { points } of flat.lines) {
                    for (const [index, [px, py]] of points.entries()) {
                        const [nx, ny] = points[(index + 1) % points.length] ?? [px, py];

                        area += px * ny - nx * py;
                    }
                }

                for (const polygon of strokeOutline(flat.lines, { width, cap: "butt", join: "miter", miterLimit: PDF_MITER_LIMIT })) {
                    const turned = area < 0 ? polygon.toReversed() : polygon;

                    for (const [index, [px, py]] of turned.entries()) {
                        segments.push([index ? "L" : "M", px, py]);
                    }

                    segments.push(["Z"]);
                }
            }
        }
    }

    return segments;
}

/**
 * Draws the SVG file `text` into `box` (px) with `paint`; problems name the picture through `paint.report`. An SVG
 * `<image>` (`nested`) draws its picture `stretch`ed when its preserveAspectRatio is `none`, and captured for the filter
 * around it.
 */
export function drawSvgImage(text: string, paint: Paint, box: Frame, nested: { readonly kind: "picture" } | { readonly kind: "image"; readonly stretch: boolean; readonly filtering: Reader["filtering"] } = { kind: "picture" }): Drawn {
    const report = (what: string) => paint.report(what);
    const tree = parseTree(text, "fragment");

    if (tree.kind === "too-deep") {
        report(`an SVG image's elements nest deeper than ${MAX_ELEMENT_DEPTH} levels; the picture is not drawn`);

        return { kind: "drawn" };
    }

    const [svg, ...rest] = tree.elements;

    if (!svg || rest.length) {
        report("an SVG image must hold one root <svg> element; the picture is not drawn");

        return { kind: "drawn" };
    }

    if (svg.tagName !== "svg") {
        report(`an SVG image's root element is <${svg.tagName}>, not <svg>; the picture is not drawn`);

        return { kind: "drawn" };
    }

    if (attribute(svg, "xmlns", "") !== SVG_NAMESPACE) {
        report(`an SVG image's <svg> must have xmlns="${SVG_NAMESPACE}" (browsers draw nothing without it); the picture is not drawn`);

        return { kind: "drawn" };
    }

    const reader: Reader = { paint, report, gradients: new Map(), clips: new Map(), elements: new Map(), using: new Set(), filters: new Map(), filtering: nested.kind === "image" ? nested.filtering : "none", failed: { kind: "drawn" } };
    const css = readStyle(svg);
    const inherited = inherit(reader, svg, css, INITIAL);

    reportOthers(reader, svg, css, [ROOT_ATTRIBUTES, PAINT_PROPERTIES, FONT_PROPERTIES, ROOT_CSS]);
    readDefinitions(reader, svg, inherited);
    // The SVG image's mapping from its user units to the picture box (`x`, `y`, `width`, `height` px).
    const viewBox = attribute(svg, "viewBox", "");
    const fitValue = attribute(svg, "preserveAspectRatio", "xMidYMid meet");
    let map: [number, number, number, number];

    if (!hasAttribute(svg, "viewBox")) {
        // Chromium scales an SVG without a viewBox from its width and height, like a raster picture; without them, or
        // in an SVG <image>, which lays it out at its viewport's size, its user units are px.
        if (nested.kind === "image" || (!hasAttribute(svg, "width") && !hasAttribute(svg, "height"))) {
            map = [1, 1, box.x, box.y];
        } else {
            // A missing side is CSS's default object size's; one that is not a number is not drawn.
            const [width, height] = [svgNumber(attribute(svg, "width", String(DEFAULT_OBJECT_SIZE[0])), Number.NaN), svgNumber(attribute(svg, "height", String(DEFAULT_OBJECT_SIZE[1])), Number.NaN)];
            const view = [0, 0, width.kind === "number" ? width.value : Number.NaN, height.kind === "number" ? height.value : Number.NaN];

            if (hasAttribute(svg, "preserveAspectRatio")) {
                report("preserveAspectRatio on an SVG image without a viewBox is not drawn (it is stretched)");
            }

            const stretched = stretch(view, box, report);

            if (stretched.kind === "empty") {
                return { kind: "drawn" };
            }

            map = stretched.map;
        }
    } else {
        const list = numberList(viewBox);
        const view = list.kind === "numbers" ? list.numbers : undefined;
        const [, , vw = Number.NaN, vh = Number.NaN] = view ?? [];

        if (!view || view.length !== 4 || !(vw > 0 && vh > 0)) {
            report(`an SVG image's viewBox '${viewBox}' is not four numbers with a positive size; the picture is not drawn`);

            return { kind: "drawn" };
        }

        const [mode, slice] = fitValue.trim().split(/\s+/);

        if (mode === "none" || (nested.kind === "image" && nested.stretch)) {
            const stretched = stretch(view, box, report);

            if (stretched.kind === "empty") {
                return { kind: "drawn" };
            }

            map = stretched.map;
        } else {
            const align = ALIGN.exec(mode ?? "");

            if (!align || (slice !== undefined && slice !== "meet" && slice !== "slice")) {
                report(`preserveAspectRatio '${fitValue}' on an SVG image is not drawn; the picture is not drawn`);

                return { kind: "drawn" };
            }

            const scale = (slice === "slice" ? Math.max : Math.min)(box.width / vw, box.height / vh);
            const [ax, ay] = [AXIS[align[1] ?? "Mid"] ?? 0.5, AXIS[align[2] ?? "Mid"] ?? 0.5];
            const [vx = 0, vy = 0] = view;

            map = [scale, scale, box.x + (box.width - vw * scale) * ax - vx * scale, box.y + (box.height - vh * scale) * ay - vy * scale];
        }
    }

    const [sx, sy, tx, ty] = map;
    const doc = paint.doc;

    doc.save();
    doc.transform(sx, 0, 0, sy, tx, ty);
    drawChildren(reader, svg, inherited);
    doc.restore();

    return reader.failed;
}

/**
 * Draws a chart object's `<svg>` (`.slide-chart`, docs/HTML_PROFILE.md) into its box, clipped to it (`overflow:
 * hidden`): 100% of the box, its viewBox centred and met as Chromium lays it out, read by the same subset as a picture.
 */
export function drawSvgChart(svg: Element, paint: Paint, box: Frame): Drawn {
    const reader: Reader = { paint, report: paint.report, gradients: new Map(), clips: new Map(), elements: new Map(), using: new Set(), filters: new Map(), filtering: "none", failed: { kind: "drawn" } };
    const css = readStyle(svg);
    const doc = paint.doc;

    if (svg.tagName !== "svg" || attribute(svg, "width", "") !== "100%" || attribute(svg, "height", "") !== "100%") {
        return { kind: "invalid", message: `invalid PdfLapas HTML: a chart object must hold one <svg width="100%" height="100%">, found <${svg.tagName}>` };
    }

    const inherited = inherit(reader, svg, css, INITIAL);

    reportOthers(reader, svg, css, [new Set(["width", "height", "viewBox", "data-chart-type", "data-bar3d-shape"]), PAINT_PROPERTIES, FONT_PROPERTIES]);
    readDefinitions(reader, svg, inherited);
    const list = numberList(attribute(svg, "viewBox", ""));
    const [vx = 0, vy = 0, vw = 0, vh = 0] = list.kind === "numbers" ? list.numbers : [];

    if (hasAttribute(svg, "viewBox") && (list.kind === "invalid" || list.numbers.length !== 4 || !(vw > 0 && vh > 0))) {
        return { kind: "invalid", message: `invalid PdfLapas HTML: a chart's viewBox '${attribute(svg, "viewBox", "")}' is not four numbers with a positive size` };
    }

    const scale = vw > 0 && vh > 0 ? Math.min(box.width / vw, box.height / vh) : 1;

    doc.save();
    doc.rect(box.x, box.y, box.width, box.height).clip();
    doc.transform(scale, 0, 0, scale, box.x + (vw > 0 ? (box.width - vw * scale) / 2 : 0) - vx * scale, box.y + (vh > 0 ? (box.height - vh * scale) / 2 : 0) - vy * scale);
    drawChildren(reader, svg, inherited);
    doc.restore();

    return reader.failed;
}
