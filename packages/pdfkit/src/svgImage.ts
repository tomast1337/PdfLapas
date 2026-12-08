// Draws an SVG picture (`data:image/svg+xml`) as Chromium draws one, from pdf-core's subset (profile/svg.rs `image`)
// on: `g`, `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `use` and `text` with its `tspan`s,
// with SVG's inherited fill and stroke (colours, gradients from `<defs>` with their transforms, spreads and `href`s,
// on fills, strokes and text, opacities, width, caps, joins, miter limit, dashes, fill rule) and font, `opacity`,
// `transform` and `clip-path` (shapes and text), sized into the picture box by its viewBox and preserveAspectRatio as
// Chromium sizes an `<img>`, `image` from a data: URI, `mask` as a PDF soft mask, and `filter` (the primitives of
// effect/svgFilter.ts) rasterized, as PDF has no filter operators. Anything else in the file is reported, not dropped.
import { MAX_ELEMENT_DEPTH } from "@pdflapas/model";
import { type Color, color as cssColor, readStyle, type Style, take } from "./css";
import { attribute, children, descendants, type Element, hasAttribute, isElement, parseTree } from "./dom";
import type { Texture } from "./effect/index";
import { type FilterInput, type FilterPrimitive, readsSourceColors, type SvgFilter, type TransferFunction, underSource } from "./effect/svgFilter";
import { alphaOf, DATA_URI, dataUriBytes, rasterOf } from "./imageData";
import { opacityGroup, softMask } from "./internals";
import { captureFill, captureStroke, dash, fill, glyphOutline, type Paint, stroke } from "./paint";
import { apply, flatten, IDENTITY, invert, type Matrix, multiply, record, replay, type Segment } from "./path";
import { drawLayout, type Frame } from "./text/draw";
import { type BoxLayout, layoutText } from "./text/layout";
import type { Run } from "./text/read";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
/** Elements that describe the file and draw nothing. */
const INERT_ELEMENTS: ReadonlySet<string> = new Set(["title", "desc", "metadata"]);
const SHAPES: ReadonlySet<string> = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon"]);
/** Attributes that never change what is drawn. */
// zrender's hit testing and series markers in a chart's SVG (ECharts), as pdf-core's INERT_ATTRS.
const INERT_ATTRIBUTES: ReadonlySet<string> = new Set(["id", "class", "version", "xmlns", "xmlns:xlink", "baseProfile", "pointer-events", "ecmeta_series_index", "ecmeta_data_index", "ecmeta_ssr_type", "ecmeta_silent", "data-series", "data-category"]);
const ROOT_ATTRIBUTES: ReadonlySet<string> = new Set(["width", "height", "viewBox", "preserveAspectRatio", "x", "y"]);
/** SVG's inherited paint properties, as attributes or `style` declarations. */
const PAINT_PROPERTIES: ReadonlySet<string> = new Set(["fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray"]);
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
    feGaussianBlur: new Set(["in", "stdDeviation", "result"]),
    feOffset: new Set(["in", "dx", "dy", "result"]),
    feFlood: new Set(["flood-color", "flood-opacity", "result"]),
    feComposite: new Set(["in", "in2", "operator", "k1", "k2", "k3", "k4", "result"]),
    feMerge: new Set(["result"]),
    feDropShadow: new Set(["in", "dx", "dy", "stdDeviation", "flood-color", "flood-opacity", "result"]),
    feColorMatrix: new Set(["in", "type", "values", "result"]),
    feComponentTransfer: new Set(["in", "result"]),
    feMorphology: new Set(["in", "operator", "radius", "result"]),
};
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
const SVG_NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(?:px)?$/i;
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
const RGB_CHANNELS = 3;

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
    readonly clips: Map<string, readonly Trace[]>;
    /** Every element of the picture with an id, which a `<use>` may name (the first of an id wins, as in browsers). */
    readonly elements: Map<string, Element>;
    /** The elements the `<use>` elements being drawn name, outermost first: one named again is a cycle. */
    readonly using: Set<Element>;
    /** Each `<filter>` read so far (readFilter), so its problems are reported once. */
    readonly filters: Map<Element, FilterValue>;
    /** Whether an element being drawn is filtered, and whether its filter reads colours, not only alpha. */
    filtering: "none" | "alpha" | "colors";
};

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
    const fillValue = read("fill");
    const strokeValue = read("stroke");
    const fillPaint = fillValue === undefined ? undefined : paintColor(reader, fillValue, "fill");
    const strokePaint = strokeValue === undefined ? undefined : paintColor(reader, strokeValue, "stroke");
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
    };
}

/** Reports the attributes and `style` declarations of `element` outside `allowed`; `css` keeps only those left. */
function reportOthers(reader: Reader, element: Element, css: Style, allowed: readonly ReadonlySet<string>[]): void {
    const known = (name: string) => allowed.some(set => set.has(name));

    for (const { name: local, prefix } of element.attrs) {
        // parse5 splits a foreign element's `xmlns:xlink` and `xml:space` into a prefix and a name.
        const name = prefix ? `${prefix}:${local}` : local;

        if (name !== "style" && !INERT_ATTRIBUTES.has(name) && !name.startsWith("xmlns:") && !known(name)) {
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
 * transforms: only their geometry matters, not their paint. Its text inherits its font from the picture's root.
 */
function readClipPath(reader: Reader, definition: Element, inherited: Inherited): Trace[] {
    const traces: Trace[] = [];
    const css = readStyle(definition);
    const style = inherit(reader, definition, css, inherited);
    const units = attribute(definition, "clipPathUnits", "userSpaceOnUse");
    const outer = transformMatrix(reader, attribute(definition, "transform", ""));

    reportOthers(reader, definition, css, [CLIP_PATH_ATTRIBUTES, PAINT_PROPERTIES, FONT_PROPERTIES]);
    if (units !== "userSpaceOnUse") {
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

        // Mapped by the transforms: an affine map takes a cubic's control points to the mapped cubic's.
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

        traces.push(pen => replay(pen, mapped));
    }

    return traces;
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

        reportOthers(reader, node, nodeCss, [allowed, new Set(["color-interpolation-filters"])]);
        let primitive: FilterPrimitive;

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
        value = { kind: "filter", filter: { region, linearRgb: space !== "sRGB", primitives }, colors: readsSourceColors(underSource(primitives).primitives) };
    }

    reader.filters.set(element, value);

    return value;
}

/** A gradient's stops' average colour, faded by `opacity`: what a filter reading colours sees of it (reported). */
function gradientColor(reader: Reader, gradient: Gradient, opacity: number): Color {
    let [r, g, b, a] = [0, 0, 0, 0];

    for (const stop of gradient.stops) {
        [r, g, b, a] = [r + stop.color.rgb[0], g + stop.color.rgb[1], b + stop.color.rgb[2], a + stop.color.alpha];
    }

    if (reader.filtering === "colors") {
        reader.report("a gradient under an SVG filter that reads SourceGraphic is filtered in its stops' average colour");
    }

    const count = gradient.stops.length || 1;

    return { rgb: [Math.round(r / count), Math.round(g / count), Math.round(b / count)], alpha: (a / count) * opacity };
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

function drawChildren(reader: Reader, parent: Element, inherited: Inherited): void {
    for (const child of children(parent)) {
        drawElement(reader, child, inherited);
    }
}

/** Draws one element of the picture with what it inherits: a shape, group, text or `<use>`, faded, moved and clipped as it says. */
function drawElement(reader: Reader, child: Element, inherited: Inherited): void {
    const doc = reader.paint.doc;

    // `<defs>` draws nothing: readDefinitions has read it; a `<symbol>` draws only where a `<use>` names it, a `<mask>`
    // or `<filter>` where an element names it.
    if (INERT_ELEMENTS.has(child.tagName) || child.tagName === "defs" || child.tagName === "symbol" || child.tagName === "mask" || child.tagName === "filter") {
        return;
    }

    if (!SHAPES.has(child.tagName) && !["g", "text", "use", "image"].includes(child.tagName)) {
        reader.report(`<${child.tagName}> in an SVG image is not drawn`);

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

    if (maskValue !== "none" && mask?.tagName !== "mask") {
        reader.report(`mask '${maskValue}' in an SVG image names no <mask>; the <${child.tagName}> is not drawn`);

        return;
    }

    if (mask) {
        const units = attribute(mask, "maskUnits", "objectBoundingBox");
        const contentUnits = attribute(mask, "maskContentUnits", "userSpaceOnUse");
        const sides = [svgNumber(attribute(mask, "x", "0"), 0), svgNumber(attribute(mask, "y", "0"), 0), svgNumber(attribute(mask, "width", "0"), 0), svgNumber(attribute(mask, "height", "0"), 0)];
        const bounded = ["x", "y", "width", "height"].some(name => hasAttribute(mask, name));
        const type = take(readStyle(mask), "mask-type", attribute(mask, "mask-type", "luminance"));

        // shortcut: in objectBoundingBox units (SVG's default) the mask region is not clipped, which matches the
        // default region (the element's box grown by 10% a side) unless mask content reaches past it; clip it to the
        // element's box when a deck sets a region in those units.
        if (contentUnits !== "userSpaceOnUse" || (units === "objectBoundingBox" && bounded) || (type !== "luminance" && type !== "alpha") || reader.using.has(mask)) {
            reader.report(`a <mask> in an SVG image with maskContentUnits '${contentUnits}', a region in maskUnits '${units}', mask-type '${type}' or that masks itself is not drawn; the <${child.tagName}> is not drawn`);

            return;
        }

        if (units === "userSpaceOnUse") {
            const [x, y, width, height] = sides;

            if (x?.kind !== "number" || y?.kind !== "number" || width?.kind !== "number" || height?.kind !== "number") {
                reader.report(`a <mask> in an SVG image with a non-numeric x, y, width or height is not drawn; the <${child.tagName}> is not drawn`);

                return;
            }

            region = [x.value, y.value, width.value, height.value];
        }
    }

    // A filter that names no <filter>, or one outside the subset, is ignored, as browsers ignore it.
    const filterValue = take(css, "filter", attribute(child, "filter", "none"));
    const filterId = URL_REFERENCE.exec(filterValue)?.[1];
    const filterElement = filterId === undefined ? undefined : reader.elements.get(filterId);
    let filter: FilterValue = { kind: "none" };

    if (filterValue !== "none" && filterElement?.tagName !== "filter") {
        reader.report(`filter '${filterValue}' in an SVG image is not a url() naming a <filter>; the <${child.tagName}> is drawn without it`);
    } else if (filterElement && reader.filtering !== "none") {
        // shortcut: a filter's capture does not see what a filter inside it draws; capture the inner result when a deck nests them.
        reader.report(`a filter inside a filtered element of an SVG image is not drawn; the <${child.tagName}> is drawn without it`);
    } else if (filterElement) {
        filter = readFilter(reader, filterElement);
    }

    // shortcut: a filter reads what its content draws, unclipped, unmasked and at full opacity; capture those too when
    // a deck filters a group whose content sets them.
    if (reader.filtering !== "none" && (opacity < 1 || clip || mask)) {
        reader.report(`opacity, clip-path or mask on a <${child.tagName}> inside a filtered element of an SVG image is not seen by the filter`);
    }

    // The element in its user space after its transform: masked there, then faded as one group and clipped there,
    // as pdf-core pushes a clip, and filtered inside that (SVG filters first). A masked element is a group, so its
    // mask applies to it as a whole.
    const frame = (draw: () => void) => {
        doc.save();
        applyTransform(reader, attribute(child, "transform", ""));
        if (mask) {
            const maskCss = readStyle(mask);
            const maskStyle = inherit(reader, mask, maskCss, INITIAL);
            const type = take(maskCss, "mask-type", attribute(mask, "mask-type", "luminance"));

            reportOthers(reader, mask, maskCss, [MASK_ATTRIBUTES, PAINT_PROPERTIES, FONT_PROPERTIES]);
            reader.using.add(mask);
            softMask(doc, type === "alpha" ? "alpha" : "luminance", () => {
                if (region) {
                    doc.rect(...region).clip();
                }

                drawChildren(reader, mask, maskStyle);
            });
            reader.using.delete(mask);
        }

        opacityGroup(
            doc,
            opacity,
            () => {
                if (clip) {
                    for (const trace of clip) {
                        trace(doc);
                    }

                    // An empty clip path clips everything away.
                    if (!clip.length) {
                        doc.rect(0, 0, 0, 0);
                    }

                    doc.clip();
                }

                if (filter.kind === "none") {
                    draw();

                    return;
                }

                const outer = reader.filtering;

                reader.filtering = filter.colors ? "colors" : "alpha";
                reader.paint.effects.filter(doc, filter.filter, reader.paint.opacity, reader.report, draw);
                reader.filtering = outer;
            },
            mask ? "always" : "when-faded",
        );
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
                captureFill(reader.paint, gradient ? gradientColor(reader, gradient, own.fillOpacity) : (fillColor ?? { rgb: [0, 0, 0], alpha: 0 }), trace);
            }

            if (reader.filtering !== "none" && visible && strokeColor) {
                captureStroke(reader.paint, strokeGradient ? gradientColor(reader, strokeGradient, own.strokeOpacity) : strokeColor, { width: own.strokeWidth, cap: own.cap, join: own.join, miterLimit: own.miterLimit, dashes: own.dashes }, trace);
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

        const raster = rasterOf(decoded.bytes, mime);

        if (raster.kind === "other" && mime !== "image/svg+xml") {
            reader.report(`an <image> of format '${mime}' in an SVG image is not drawn (not a PNG, JPEG, GIF, WebP or SVG image)`);

            return;
        }

        // `as`: PDFKit 0.20's openImage returns the parsed image with its pixel size (@types/pdfkit 0.17 omits it);
        // a slice owns a fresh ArrayBuffer of exactly its bytes, which PDFKit takes whole.
        let picture = { width: 0, height: 0 };

        if (raster.kind !== "other") {
            try {
                picture = (doc as unknown as { openImage(src: ArrayBuffer): { width: number; height: number } }).openImage(raster.bytes.slice().buffer as ArrayBuffer);
            } catch (error) {
                // PDFKit's JPEG reader throws a bare string ("Invalid JPEG."), not an Error.
                throw new Error(`cannot decode ${mime} data: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
            }
        } else if (width.kind === "auto" || height.kind === "auto") {
            // shortcut: a nested SVG's own size is not read; read its width, height and viewBox when a deck needs one.
            reader.report("an SVG <image> of an SVG picture without a width and height is not drawn");

            return;
        }

        // One side auto keeps the picture's aspect ratio.
        const [autoWidth, autoHeight] = [height.kind === "number" ? (picture.width * height.value) / picture.height : picture.width, width.kind === "number" ? (picture.height * width.value) / picture.width : picture.height];
        const viewport = { x: x.value, y: y.value, width: width.kind === "number" ? width.value : autoWidth, height: height.kind === "number" ? height.value : autoHeight };

        frame(() => {
            doc.rect(viewport.x, viewport.y, viewport.width, viewport.height).clip();
            if (raster.kind === "other") {
                if (reader.filtering !== "none") {
                    reader.report("an SVG <image> inside a filtered element of an SVG image is not seen by the filter");
                }

                // shortcut: a nested SVG is sized by its own preserveAspectRatio, not the <image>'s; apply the
                // <image>'s when a deck sets one that differs.
                drawSvgImage(new TextDecoder().decode(decoded.bytes), reader.paint, viewport);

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
            // What a filter around the image reads of it: its alpha, within the viewport; not its colours (reported).
            if (reader.filtering !== "none") {
                const cast = alphaOf(raster.bytes, mime);
                const texture: Texture | undefined = cast.kind === "alpha" ? { alpha: cast.alpha, toPixels: [cast.alpha.width / width, 0, 0, cast.alpha.height / height, (-left * cast.alpha.width) / width, (-top * cast.alpha.height) / height] } : undefined;
                const [l, t] = [Math.max(left, viewport.x), Math.max(top, viewport.y)];
                const [r, b] = [Math.min(left + width, viewport.x + viewport.width), Math.min(top + height, viewport.y + viewport.height)];

                if (reader.filtering === "colors") {
                    reader.report("an <image> under an SVG filter that reads SourceGraphic is filtered as black, in its alpha");
                }

                captureFill(reader.paint, { rgb: [0, 0, 0], alpha: 1 }, pen => pen.rect(l, t, r - l, b - t), texture);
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
                                captureFill(reader.paint, gradient ? gradientColor(reader, gradient, style.fillOpacity) : run.color, pen => replay(pen, segments));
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
                    drawLayout(reader.paint, pass === run ? piece.layout : layoutRun(reader, pass), piece.x, piece.y);
                }
            }
        });
    }
}

/** `run` laid out unwrapped by the text box layout, each character in the first face of its family list that has it. */
function layoutRun(reader: Reader, run: Run): BoxLayout {
    return layoutText({ ...TEXT_BOX, paragraphs: [{ ...TEXT_PARAGRAPH, lineStartFaces: new Map(), runs: [run] }] }, 0, 1, reader.paint.shaper, missing => reader.paint.missingFace(missing.face.family, reader.paint.shaper.chain(run.face)));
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
                synthesis: { boldStroke: 0, italicShear: 0 },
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

/** The glyph outlines of laid-out text, in its user space. */
function textOutline(text: { readonly pieces: readonly TextPiece[] }): Segment[] {
    const segments: Segment[] = [];

    // shortcut: a synthetic bold or italic is outlined upright and unstroked; outline it as drawLayout draws it when
    // an SVG names a style its font lacks under a gradient or in a clip path.
    for (const { layout, x, y } of text.pieces) {
        for (const line of layout.lines) {
            for (const fragment of line.fragments) {
                for (const segment of glyphOutline(fragment.face, fragment.size, fragment.text, x + fragment.x + fragment.glyphsAt.along, y + line.baseline + fragment.glyphsAt.down, {
                    features: fragment.features,
                    letterSpacing: fragment.run.letterSpacing,
                })) {
                    segments.push(segment);
                }
            }
        }
    }

    return segments;
}

/** Draws the SVG file `text` into `box` (px) with `paint`; problems name the picture through `paint.report`. */
export function drawSvgImage(text: string, paint: Paint, box: Frame): void {
    const report = (what: string) => paint.report(what);
    const tree = parseTree(text, "fragment");

    if (tree.kind === "too-deep") {
        report(`an SVG image's elements nest deeper than ${MAX_ELEMENT_DEPTH} levels; the picture is not drawn`);

        return;
    }

    const [svg, ...rest] = tree.elements;

    if (!svg || rest.length) {
        report("an SVG image must hold one root <svg> element; the picture is not drawn");

        return;
    }

    if (svg.tagName !== "svg") {
        report(`an SVG image's root element is <${svg.tagName}>, not <svg>; the picture is not drawn`);

        return;
    }

    if (attribute(svg, "xmlns", "") !== SVG_NAMESPACE) {
        report(`an SVG image's <svg> must have xmlns="${SVG_NAMESPACE}" (browsers draw nothing without it); the picture is not drawn`);

        return;
    }

    const reader: Reader = { paint, report, gradients: new Map(), clips: new Map(), elements: new Map(), using: new Set(), filters: new Map(), filtering: "none" };
    const css = readStyle(svg);
    const inherited = inherit(reader, svg, css, INITIAL);

    reportOthers(reader, svg, css, [ROOT_ATTRIBUTES, PAINT_PROPERTIES, FONT_PROPERTIES]);
    readDefinitions(reader, svg, inherited);
    // The SVG image's mapping from its user units to the picture box (`x`, `y`, `width`, `height` px).
    const viewBox = attribute(svg, "viewBox", "");
    const fitValue = attribute(svg, "preserveAspectRatio", "xMidYMid meet");
    let map: [number, number, number, number];

    if (!hasAttribute(svg, "viewBox")) {
        // Chromium scales an SVG without a viewBox from its width and height, like a raster picture; without them its user units are px.
        if (!hasAttribute(svg, "width") && !hasAttribute(svg, "height")) {
            map = [1, 1, box.x, box.y];
        } else {
            // A missing side is not a number either: the picture is then not drawn.
            const [width, height] = [svgNumber(attribute(svg, "width", ""), Number.NaN), svgNumber(attribute(svg, "height", ""), Number.NaN)];
            const view = [0, 0, width.kind === "number" ? width.value : Number.NaN, height.kind === "number" ? height.value : Number.NaN];

            if (hasAttribute(svg, "preserveAspectRatio")) {
                report("preserveAspectRatio on an SVG image without a viewBox is not drawn (it is stretched)");
            }

            const stretched = stretch(view, box, report);

            if (stretched.kind === "empty") {
                return;
            }

            map = stretched.map;
        }
    } else {
        const list = numberList(viewBox);
        const view = list.kind === "numbers" ? list.numbers : undefined;
        const [, , vw = Number.NaN, vh = Number.NaN] = view ?? [];

        if (!view || view.length !== 4 || !(vw > 0 && vh > 0)) {
            report(`an SVG image's viewBox '${viewBox}' is not four numbers with a positive size; the picture is not drawn`);

            return;
        }

        const [mode, slice] = fitValue.trim().split(/\s+/);

        if (mode === "none") {
            const stretched = stretch(view, box, report);

            if (stretched.kind === "empty") {
                return;
            }

            map = stretched.map;
        } else {
            const align = ALIGN.exec(mode ?? "");

            if (!align || (slice !== undefined && slice !== "meet" && slice !== "slice")) {
                report(`preserveAspectRatio '${fitValue}' on an SVG image is not drawn; the picture is not drawn`);

                return;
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
}

/**
 * Draws a chart object's `<svg>` (`.slide-chart`, docs/HTML_PROFILE.md) into its box, clipped to it (`overflow:
 * hidden`): 100% of the box, its viewBox centred and met as Chromium lays it out, read by the same subset as a picture.
 */
export function drawSvgChart(svg: Element, paint: Paint, box: Frame): void {
    const reader: Reader = { paint, report: paint.report, gradients: new Map(), clips: new Map(), elements: new Map(), using: new Set(), filters: new Map(), filtering: "none" };
    const css = readStyle(svg);
    const doc = paint.doc;

    if (svg.tagName !== "svg" || attribute(svg, "width", "") !== "100%" || attribute(svg, "height", "") !== "100%") {
        throw new Error(`invalid PdfLapas HTML: a chart object must hold one <svg width="100%" height="100%">, found <${svg.tagName}>`);
    }

    const inherited = inherit(reader, svg, css, INITIAL);

    reportOthers(reader, svg, css, [new Set(["width", "height", "viewBox", "data-chart-type", "data-bar3d-shape"]), PAINT_PROPERTIES, FONT_PROPERTIES]);
    readDefinitions(reader, svg, inherited);
    const list = numberList(attribute(svg, "viewBox", ""));
    const [vx = 0, vy = 0, vw = 0, vh = 0] = list.kind === "numbers" ? list.numbers : [];

    if (hasAttribute(svg, "viewBox") && (list.kind === "invalid" || list.numbers.length !== 4 || !(vw > 0 && vh > 0))) {
        throw new Error(`invalid PdfLapas HTML: a chart's viewBox '${attribute(svg, "viewBox", "")}' is not four numbers with a positive size`);
    }

    const scale = vw > 0 && vh > 0 ? Math.min(box.width / vw, box.height / vh) : 1;

    doc.save();
    doc.rect(box.x, box.y, box.width, box.height).clip();
    doc.transform(scale, 0, 0, scale, box.x + (vw > 0 ? (box.width - vw * scale) / 2 : 0) - vx * scale, box.y + (vh > 0 ? (box.height - vh * scale) / 2 : 0) - vy * scale);
    drawChildren(reader, svg, inherited);
    doc.restore();
}
