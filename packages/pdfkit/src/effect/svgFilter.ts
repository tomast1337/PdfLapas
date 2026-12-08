// SVG filter primitives (Filter Effects 1) on an element rasterized into its filter region: the subset PDFKit draws
// (feGaussianBlur, feOffset, feFlood, feComposite, feMerge, feDropShadow, feColorMatrix, feComponentTransfer,
// feMorphology). Images are four premultiplied planes (red,
// green, blue, alpha in [0, 1]) in the filter's colour space, linearRGB unless `color-interpolation-filters` says sRGB,
// as Chromium filters. The blur is the shadows' box-blur Gaussian (filter.ts).
import type { Color } from "#src/css";
import { gaussianBlur } from "./filter";

/** A primitive's `in`: the element's drawing, its alpha alone, or an earlier primitive's result by index. */
export type FilterInput = { readonly kind: "source-graphic" } | { readonly kind: "source-alpha" } | { readonly kind: "result"; readonly index: number };

/** One channel's `feFunc*` of an feComponentTransfer, on a value in [0, 1]. */
export type TransferFunction =
    | { readonly kind: "identity" }
    | { readonly kind: "table"; readonly values: readonly number[] }
    | { readonly kind: "discrete"; readonly values: readonly number[] }
    | { readonly kind: "linear"; readonly slope: number; readonly intercept: number }
    | { readonly kind: "gamma"; readonly amplitude: number; readonly exponent: number; readonly offset: number };

/** Lengths are in the element's user units. */
export type FilterPrimitive =
    | { readonly kind: "blur"; readonly input: FilterInput; readonly sx: number; readonly sy: number }
    | { readonly kind: "offset"; readonly input: FilterInput; readonly dx: number; readonly dy: number }
    | { readonly kind: "flood"; readonly color: Color }
    | { readonly kind: "composite"; readonly input: FilterInput; readonly input2: FilterInput; readonly operator: "over" | "in" | "out" | "atop" | "xor" | "arithmetic"; readonly k: readonly [number, number, number, number] }
    | { readonly kind: "merge"; readonly inputs: readonly FilterInput[] }
    /** A 4 x 5 matrix, row-major, on unpremultiplied red, green, blue, alpha and 1 (every feColorMatrix type is one). */
    | { readonly kind: "color-matrix"; readonly input: FilterInput; readonly matrix: readonly number[] }
    /** Red, green, blue and alpha functions, on unpremultiplied values. */
    | { readonly kind: "component-transfer"; readonly input: FilterInput; readonly functions: readonly [TransferFunction, TransferFunction, TransferFunction, TransferFunction] }
    /** Each channel's minimum (erode) or maximum (dilate) over a `2 rx` x `2 ry` rectangle around each sample. */
    | { readonly kind: "morphology"; readonly input: FilterInput; readonly dilate: boolean; readonly rx: number; readonly ry: number }
    /** `input` blurred, offset and flooded with `color`; with the input over it unless `shadowOnly`. */
    | { readonly kind: "drop-shadow"; readonly input: FilterInput; readonly dx: number; readonly dy: number; readonly sx: number; readonly sy: number; readonly color: Color; readonly shadowOnly: boolean };

/** A `<filter>`: its region (user units, or fractions of the element's bounding box) and primitives, inputs resolved. */
export type SvgFilter = {
    readonly region: { readonly boundingBox: boolean; readonly x: number; readonly y: number; readonly width: number; readonly height: number };
    readonly linearRgb: boolean;
    readonly primitives: readonly FilterPrimitive[];
};

/** Red, green, blue and alpha planes of one image, premultiplied. */
export type Planes = readonly [Float32Array, Float32Array, Float32Array, Float32Array];

const CHANNEL_MAX = 255;
const CHANNELS = [0, 1, 2, 3] as const;

/**
 * `primitives` less the element's drawing the last one paints unchanged on top (a drop shadow's element, a merge
 * ending in SourceGraphic, SourceGraphic over something): what the filter draws under the element, which stays vector.
 */
export function underSource(primitives: readonly FilterPrimitive[]): { readonly primitives: readonly FilterPrimitive[]; readonly sourceOnTop: boolean } {
    const last = primitives.at(-1);
    const rest = primitives.slice(0, -1);

    if (last?.kind === "merge" && last.inputs.at(-1)?.kind === "source-graphic") {
        return { primitives: [...rest, { kind: "merge", inputs: last.inputs.slice(0, -1) }], sourceOnTop: true };
    }

    if (last?.kind === "drop-shadow" && last.input.kind === "source-graphic" && !last.shadowOnly) {
        return { primitives: [...rest, { ...last, shadowOnly: true }], sourceOnTop: true };
    }

    if (last?.kind === "composite" && last.operator === "over" && last.input.kind === "source-graphic") {
        return { primitives: [...rest, { kind: "merge", inputs: [last.input2] }], sourceOnTop: true };
    }

    return { primitives, sourceOnTop: false };
}

/** Whether `primitives` read the element's colours (SourceGraphic), not only its alpha. */
export function readsSourceColors(primitives: readonly FilterPrimitive[]): boolean {
    for (const primitive of primitives) {
        const inputs = primitive.kind === "flood" ? [] : primitive.kind === "merge" ? primitive.inputs : primitive.kind === "composite" ? [primitive.input, primitive.input2] : [primitive.input];

        for (const input of inputs) {
            // A drop shadow reads only its input's alpha when it does not paint the input.
            if (input.kind === "source-graphic" && !(primitive.kind === "drop-shadow" && primitive.shadowOnly)) {
                return true;
            }
        }
    }

    return false;
}

/** A colour channel (0 to 255) in the filter's colour space, in [0, 1]. */
export function filterChannel(value: number, linearRgb: boolean): number {
    const c = value / CHANNEL_MAX;

    return linearRgb ? (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) : c;
}

/** A channel in the filter's colour space back to an sRGB byte. */
export function outputChannel(value: number, linearRgb: boolean): number {
    const c = Math.min(Math.max(value, 0), 1);

    return Math.round((linearRgb ? (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) : c) * CHANNEL_MAX);
}

/**
 * Runs `primitives` on `source`, the element rasterized into the `w` x `h` filter region at `scale` samples per user
 * unit, and returns the last result (transparent when there is none, as an empty `<filter>` draws nothing). Inputs
 * are never changed.
 */
export function runFilter(primitives: readonly FilterPrimitive[], linearRgb: boolean, source: Planes, w: number, h: number, scale: number): Planes {
    const n = w * h;
    const zero = new Float32Array(n);
    const results: Planes[] = [];
    const read = (input: FilterInput): Planes => (input.kind === "source-graphic" ? source : input.kind === "source-alpha" ? [zero, zero, zero, source[3]] : (results[input.index] ?? [zero, zero, zero, zero]));
    const blur = (image: Planes, sx: number, sy: number): Planes => {
        const planes: Float32Array[] = [];

        for (const plane of image) {
            // The shared zero plane stays zero blurred.
            const copy = plane === zero ? zero : plane.slice();

            if (copy !== zero) {
                gaussianBlur(copy, w, h, Math.max(sx, 0) * scale, Math.max(sy, 0) * scale);
            }

            planes.push(copy);
        }

        return [planes[0] ?? zero, planes[1] ?? zero, planes[2] ?? zero, planes[3] ?? zero];
    };
    // shortcut: offsets are rounded to whole samples (a quarter px at most); resample if a deck needs finer.
    const offset = (image: Planes, dx: number, dy: number): Planes => {
        const [sx, sy] = [Math.round(dx * scale), Math.round(dy * scale)];
        const planes: Float32Array[] = [];

        for (const plane of image) {
            const moved = new Float32Array(n);

            for (let y = Math.max(0, sy); y < Math.min(h, h + sy); y++) {
                for (let x = Math.max(0, sx); x < Math.min(w, w + sx); x++) {
                    moved[y * w + x] = plane[(y - sy) * w + x - sx] ?? 0;
                }
            }

            planes.push(moved);
        }

        return [planes[0] ?? zero, planes[1] ?? zero, planes[2] ?? zero, planes[3] ?? zero];
    };
    // Porter-Duff: `a` weighed by `wa` plus `b` weighed by `wb`, each from the two alphas at a sample.
    const porterDuff = (a: Planes, b: Planes, weights: (alphaA: number, alphaB: number) => readonly [number, number]): Planes => {
        const out: Planes = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];

        for (let index = 0; index < n; index++) {
            const [wa, wb] = weights(a[3][index] ?? 0, b[3][index] ?? 0);

            for (const channel of CHANNELS) {
                out[channel][index] = (a[channel][index] ?? 0) * wa + (b[channel][index] ?? 0) * wb;
            }
        }

        return out;
    };
    const over = (a: Planes, b: Planes) => porterDuff(a, b, alphaA => [1, 1 - alphaA]);
    // `change` on each sample's unpremultiplied red, green, blue and alpha, written back clamped and premultiplied.
    const perSample = (image: Planes, change: (rgba: Float64Array) => void): Planes => {
        const out: Planes = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
        const rgba = new Float64Array(4);

        for (let index = 0; index < n; index++) {
            // Below half an 8-bit step a sample is transparent, as in Chromium's 8-bit buffers: the rasterizer's
            // float residue there would otherwise unpremultiply to the shape's colour.
            const alpha = (image[3][index] ?? 0) < 0.5 / CHANNEL_MAX ? 0 : (image[3][index] ?? 0);

            for (const channel of CHANNELS) {
                const value = image[channel][index] ?? 0;

                rgba[channel] = channel === 3 ? alpha : alpha > 0 ? value / alpha : 0;
            }

            change(rgba);
            const outAlpha = Math.min(Math.max(rgba[3] ?? 0, 0), 1);

            for (const channel of CHANNELS) {
                out[channel][index] = channel === 3 ? outAlpha : Math.min(Math.max(rgba[channel] ?? 0, 0), 1) * outAlpha;
            }
        }

        return out;
    };
    let last: Planes = [zero, zero, zero, zero];

    for (const primitive of primitives) {
        if (primitive.kind === "blur") {
            last = blur(read(primitive.input), primitive.sx, primitive.sy);
        } else if (primitive.kind === "offset") {
            last = offset(read(primitive.input), primitive.dx, primitive.dy);
        } else if (primitive.kind === "flood") {
            const alpha = primitive.color.alpha;
            const [r, g, b] = primitive.color.rgb;

            last = [new Float32Array(n).fill(filterChannel(r, linearRgb) * alpha), new Float32Array(n).fill(filterChannel(g, linearRgb) * alpha), new Float32Array(n).fill(filterChannel(b, linearRgb) * alpha), new Float32Array(n).fill(alpha)];
        } else if (primitive.kind === "merge") {
            last = [zero, zero, zero, zero];
            for (const input of primitive.inputs) {
                last = over(read(input), last);
            }
        } else if (primitive.kind === "color-matrix") {
            const m = primitive.matrix;
            const source = new Float64Array(4);

            last = perSample(read(primitive.input), rgba => {
                source.set(rgba);
                for (const row of CHANNELS) {
                    let value = m[row * 5 + 4] ?? 0;

                    for (const column of CHANNELS) {
                        value += (m[row * 5 + column] ?? 0) * (source[column] ?? 0);
                    }

                    rgba[row] = value;
                }
            });
        } else if (primitive.kind === "component-transfer") {
            const functions = primitive.functions;

            last = perSample(read(primitive.input), rgba => {
                for (const channel of CHANNELS) {
                    const f = functions[channel];
                    const c = Math.min(Math.max(rgba[channel] ?? 0, 0), 1);

                    if (f.kind === "linear") {
                        rgba[channel] = f.slope * c + f.intercept;
                    } else if (f.kind === "gamma") {
                        rgba[channel] = f.amplitude * c ** f.exponent + f.offset;
                    } else if (f.kind === "discrete" && f.values.length) {
                        rgba[channel] = f.values[Math.min(Math.floor(c * f.values.length), f.values.length - 1)] ?? c;
                    } else if (f.kind === "table" && f.values.length) {
                        // Linear between the n values spread evenly over [0, 1].
                        const steps = f.values.length - 1;
                        const k = Math.min(Math.floor(c * steps), Math.max(steps - 1, 0));
                        const [v0 = c, v1 = v0] = [f.values[k], f.values[k + 1]];

                        rgba[channel] = v0 + (c * steps - k) * (v1 - v0);
                    }
                }
            });
        } else if (primitive.kind === "morphology") {
            // A rectangle is separable: rows, then columns. Samples outside the region are not read (as Skia).
            // shortcut: radius times samples per plane; use van Herk/Gil-Werman's running extremes if a large radius is slow.
            const [rx, ry] = [Math.round(primitive.rx * scale), Math.round(primitive.ry * scale)];
            const pick = primitive.dilate ? Math.max : Math.min;
            const planes: Float32Array[] = [];

            for (const plane of read(primitive.input)) {
                const across = new Float32Array(n);
                const down = new Float32Array(n);

                for (let y = 0; y < h; y++) {
                    for (let x = 0; x < w; x++) {
                        let value = plane[y * w + x] ?? 0;

                        for (let i = Math.max(0, x - rx); i <= Math.min(w - 1, x + rx); i++) {
                            value = pick(value, plane[y * w + i] ?? 0);
                        }

                        across[y * w + x] = value;
                    }
                }

                for (let y = 0; y < h; y++) {
                    for (let x = 0; x < w; x++) {
                        let value = across[y * w + x] ?? 0;

                        for (let j = Math.max(0, y - ry); j <= Math.min(h - 1, y + ry); j++) {
                            value = pick(value, across[j * w + x] ?? 0);
                        }

                        down[y * w + x] = value;
                    }
                }

                planes.push(down);
            }

            last = [planes[0] ?? zero, planes[1] ?? zero, planes[2] ?? zero, planes[3] ?? zero];
        } else if (primitive.kind === "drop-shadow") {
            const input = read(primitive.input);
            const shadow = offset(blur([zero, zero, zero, input[3]], primitive.sx, primitive.sy), primitive.dx, primitive.dy)[3];
            const alpha = primitive.color.alpha;
            const flooded: Planes = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];

            for (const channel of CHANNELS) {
                const value = channel === 3 ? alpha : filterChannel(primitive.color.rgb[channel], linearRgb) * alpha;
                const plane = flooded[channel];

                for (let index = 0; index < n; index++) {
                    plane[index] = value * (shadow[index] ?? 0);
                }
            }

            last = primitive.shadowOnly ? flooded : over(input, flooded);
        } else if (primitive.operator === "arithmetic") {
            const [a, b] = [read(primitive.input), read(primitive.input2)];
            const [k1, k2, k3, k4] = primitive.k;
            const out: Planes = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];

            // Alpha first: premultiplied colour is kept within it.
            for (const channel of [3, 0, 1, 2] as const) {
                for (let index = 0; index < n; index++) {
                    const [i1, i2] = [a[channel][index] ?? 0, b[channel][index] ?? 0];
                    const value = Math.min(Math.max(k1 * i1 * i2 + k2 * i1 + k3 * i2 + k4, 0), 1);

                    out[channel][index] = channel === 3 ? value : Math.min(value, out[3][index] ?? 0);
                }
            }

            last = out;
        } else {
            const weights = {
                over: (alphaA: number) => [1, 1 - alphaA] as const,
                in: (_: number, alphaB: number) => [alphaB, 0] as const,
                out: (_: number, alphaB: number) => [1 - alphaB, 0] as const,
                atop: (alphaA: number, alphaB: number) => [alphaB, 1 - alphaA] as const,
                xor: (alphaA: number, alphaB: number) => [1 - alphaB, 1 - alphaA] as const,
            }[primitive.operator];

            last = porterDuff(read(primitive.input), read(primitive.input2), weights);
        }

        results.push(last);
    }

    return last;
}
