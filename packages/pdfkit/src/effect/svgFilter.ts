// SVG filter primitives (Filter Effects 1) on an element rasterized into its filter region: the subset PDFKit draws
// (feGaussianBlur, feOffset, feFlood, feComposite, feMerge, feDropShadow, feColorMatrix, feComponentTransfer,
// feMorphology, feBlend, feTile, feConvolveMatrix, feDisplacementMap, feTurbulence, feDiffuseLighting and
// feSpecularLighting), each clipped to its subregion. Images are four premultiplied planes (red, green, blue, alpha in
// [0, 1]) in the filter's colour space, linearRGB unless `color-interpolation-filters` says sRGB, as Chromium filters.
// The blur is the shadows' box-blur Gaussian (filter.ts).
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
    | { readonly kind: "drop-shadow"; readonly input: FilterInput; readonly dx: number; readonly dy: number; readonly sx: number; readonly sy: number; readonly color: Color; readonly shadowOnly: boolean }
    /** `input` blended over `input2` with a separable blend mode. */
    | { readonly kind: "blend"; readonly input: FilterInput; readonly input2: FilterInput; readonly mode: BlendMode }
    /** `input`'s subregion repeated across the primitive's. */
    | { readonly kind: "tile"; readonly input: FilterInput }
    /** A kernel (row-major, `orderX` x `orderY`) convolved over device pixels, as Chromium's. */
    | {
          readonly kind: "convolve";
          readonly input: FilterInput;
          readonly orderX: number;
          readonly orderY: number;
          readonly kernel: readonly number[];
          readonly divisor: number;
          readonly bias: number;
          readonly targetX: number;
          readonly targetY: number;
          readonly edgeMode: "duplicate" | "wrap" | "none";
          readonly preserveAlpha: boolean;
      }
    /** `input` displaced by `input2`'s channels (indices into red, green, blue, alpha), unpremultiplied, times `scale`. */
    | { readonly kind: "displacement"; readonly input: FilterInput; readonly input2: FilterInput; readonly scale: number; readonly xChannel: number; readonly yChannel: number }
    /** Perlin turbulence (Filter Effects 1, 9.19's reference code), at user-space points. */
    | { readonly kind: "turbulence"; readonly fractal: boolean; readonly fx: number; readonly fy: number; readonly octaves: number; readonly seed: number; readonly stitch: boolean }
    /** Diffuse or specular light on `input`'s alpha as a height map, a pixel a user unit as Chromium lights it. */
    | { readonly kind: "lighting"; readonly input: FilterInput; readonly specular: boolean; readonly surfaceScale: number; readonly constant: number; readonly exponent: number; readonly color: Color; readonly light: Light };

/** feBlend's separable modes (Compositing and Blending 1). */
export type BlendMode = "normal" | "multiply" | "screen" | "overlay" | "darken" | "lighten" | "color-dodge" | "color-burn" | "hard-light" | "soft-light" | "difference" | "exclusion";

/** A light source; positions in user units. */
export type Light =
    | { readonly kind: "distant"; readonly azimuth: number; readonly elevation: number }
    | { readonly kind: "point"; readonly x: number; readonly y: number; readonly z: number }
    | { readonly kind: "spot"; readonly x: number; readonly y: number; readonly z: number; readonly at: readonly [number, number, number]; readonly exponent: number; readonly cone: number | undefined };

/** A primitive's x, y, width and height as given (user units); those left out come from its default subregion. */
export type Subregion = { readonly x: number | undefined; readonly y: number | undefined; readonly width: number | undefined; readonly height: number | undefined };

/** A `<filter>`: its region (user units, or fractions of the element's bounding box) and primitives, inputs resolved. */
export type SvgFilter = {
    readonly region: { readonly boundingBox: boolean; readonly x: number; readonly y: number; readonly width: number; readonly height: number };
    readonly linearRgb: boolean;
    readonly primitives: readonly FilterPrimitive[];
    /** Each primitive's subregion. */
    readonly subregions: readonly Subregion[];
};

/** Where the filter region's samples lie: its user-space origin, and samples per device pixel of Chromium's print. */
export type FilterSpace = { readonly x: number; readonly y: number; readonly pixel: number; readonly subregions: readonly Subregion[] };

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

/** The inputs `primitive` reads. */
function inputsOf(primitive: FilterPrimitive): readonly FilterInput[] {
    if (primitive.kind === "flood" || primitive.kind === "turbulence") {
        return [];
    }

    if (primitive.kind === "merge") {
        return primitive.inputs;
    }

    return primitive.kind === "composite" || primitive.kind === "blend" || primitive.kind === "displacement" ? [primitive.input, primitive.input2] : [primitive.input];
}

/** Whether `primitives` read the element's colours (SourceGraphic), not only its alpha. */
export function readsSourceColors(primitives: readonly FilterPrimitive[]): boolean {
    for (const primitive of primitives) {
        for (const input of inputsOf(primitive)) {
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
 * unit (its origin and device pixels as `space` says), and returns the last result (transparent when there is none,
 * as an empty `<filter>` draws nothing). Each result is clipped to its primitive's subregion. Inputs are never changed.
 */
export function runFilter(primitives: readonly FilterPrimitive[], linearRgb: boolean, source: Planes, w: number, h: number, scale: number, space: FilterSpace = { x: 0, y: 0, pixel: 1, subregions: [] }): Planes {
    const n = w * h;
    const zero = new Float32Array(n);
    const results: Planes[] = [];
    // Each result's subregion, [x0, y0, x1, y1] in samples.
    const regions: (readonly [number, number, number, number])[] = [];
    const full = [0, 0, w, h] as const;
    const read = (input: FilterInput): Planes => (input.kind === "source-graphic" ? source : input.kind === "source-alpha" ? [zero, zero, zero, source[3]] : (results[input.index] ?? [zero, zero, zero, zero]));
    const regionOf = (input: FilterInput) => (input.kind === "result" ? (regions[input.index] ?? full) : full);
    // Device pixels, in samples, that Chromium's convolution steps by.
    const stride = Math.max(Math.round(space.pixel), 1);
    const planes4 = (): [Float32Array, Float32Array, Float32Array, Float32Array] => [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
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

    for (const [at, primitive] of primitives.entries()) {
        // The default subregion: the union of the inputs', or the filter region for none or the element's drawing.
        const inputs = inputsOf(primitive);
        // feTile's is the filter region, which it tiles.
        let region: readonly [number, number, number, number] = inputs.length && primitive.kind !== "tile" ? [w, h, 0, 0] : full;

        for (const input of primitive.kind === "tile" ? [] : inputs) {
            const [x0, y0, x1, y1] = regionOf(input);

            region = input.kind === "result" ? [Math.min(region[0], x0), Math.min(region[1], y0), Math.max(region[2], x1), Math.max(region[3], y1)] : full;
            if (region === full) {
                break;
            }
        }

        const given = space.subregions[at];

        if (given) {
            const [x0, y0] = [given.x === undefined ? region[0] : (given.x - space.x) * scale, given.y === undefined ? region[1] : (given.y - space.y) * scale];
            const [x1, y1] = [given.width === undefined ? x0 + region[2] - region[0] : x0 + given.width * scale, given.height === undefined ? y0 + region[3] - region[1] : y0 + given.height * scale];

            region = [Math.max(Math.round(x0), 0), Math.max(Math.round(y0), 0), Math.min(Math.round(x1), w), Math.min(Math.round(y1), h)];
        }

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
        } else if (primitive.kind === "blend") {
            const [top, bottom] = [read(primitive.input), read(primitive.input2)];
            const mode = primitive.mode;
            const out = planes4();
            // Compositing and Blending 1's separable B(backdrop, source), on unpremultiplied channels.
            const blend = (cb: number, cs: number): number => {
                const hard = (b: number, s: number) => (s <= 0.5 ? b * 2 * s : b + (2 * s - 1) - b * (2 * s - 1));

                if (mode === "multiply") {
                    return cb * cs;
                }

                if (mode === "screen") {
                    return cb + cs - cb * cs;
                }

                if (mode === "overlay") {
                    return hard(cs, cb);
                }

                if (mode === "darken") {
                    return Math.min(cb, cs);
                }

                if (mode === "lighten") {
                    return Math.max(cb, cs);
                }

                if (mode === "color-dodge") {
                    return cb <= 0 ? 0 : cs >= 1 ? 1 : Math.min(1, cb / (1 - cs));
                }

                if (mode === "color-burn") {
                    return cb >= 1 ? 1 : cs <= 0 ? 0 : 1 - Math.min(1, (1 - cb) / cs);
                }

                if (mode === "hard-light") {
                    return hard(cb, cs);
                }

                if (mode === "soft-light") {
                    const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);

                    return cs <= 0.5 ? cb - (1 - 2 * cs) * cb * (1 - cb) : cb + (2 * cs - 1) * (d - cb);
                }

                if (mode === "difference") {
                    return Math.abs(cb - cs);
                }

                return mode === "exclusion" ? cb + cs - 2 * cb * cs : cs;
            };

            for (let index = 0; index < n; index++) {
                const [as, ab] = [top[3][index] ?? 0, bottom[3][index] ?? 0];

                out[3][index] = as + ab - as * ab;
                for (const channel of [0, 1, 2] as const) {
                    const [cs, cb] = [top[channel][index] ?? 0, bottom[channel][index] ?? 0];
                    const mixed = as > 0 && ab > 0 ? as * ab * blend(cb / ab, cs / as) : 0;

                    out[channel][index] = cs * (1 - ab) + cb * (1 - as) + mixed;
                }
            }

            last = out;
        } else if (primitive.kind === "tile") {
            const image = read(primitive.input);
            const [tx0, ty0, tx1, ty1] = regionOf(primitive.input);
            const [tw, th] = [tx1 - tx0, ty1 - ty0];
            const out = planes4();

            for (let y = region[1]; tw > 0 && th > 0 && y < region[3]; y++) {
                for (let x = region[0]; x < region[2]; x++) {
                    const from = (ty0 + ((((y - ty0) % th) + th) % th)) * w + tx0 + ((((x - tx0) % tw) + tw) % tw);

                    for (const channel of CHANNELS) {
                        out[channel][y * w + x] = image[channel][from] ?? 0;
                    }
                }
            }

            last = out;
        } else if (primitive.kind === "convolve") {
            const image = read(primitive.input);
            const { orderX, orderY, kernel, divisor, bias, targetX, targetY, edgeMode, preserveAlpha } = primitive;
            const out = planes4();
            const rgba = new Float64Array(4);

            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    rgba.fill(0);
                    for (let i = 0; i < orderY; i++) {
                        for (let j = 0; j < orderX; j++) {
                            let [sx, sy] = [x + (j - targetX) * stride, y + (i - targetY) * stride];

                            if (edgeMode === "duplicate") {
                                [sx, sy] = [Math.min(Math.max(sx, 0), w - 1), Math.min(Math.max(sy, 0), h - 1)];
                            } else if (edgeMode === "wrap") {
                                [sx, sy] = [((sx % w) + w) % w, ((sy % h) + h) % h];
                            } else if (sx < 0 || sy < 0 || sx >= w || sy >= h) {
                                continue;
                            }

                            const k = kernel[(orderY - 1 - i) * orderX + (orderX - 1 - j)] ?? 0;
                            const alpha = image[3][sy * w + sx] ?? 0;

                            for (const channel of CHANNELS) {
                                const value = image[channel][sy * w + sx] ?? 0;

                                // preserveAlpha convolves unpremultiplied colours.
                                rgba[channel] = (rgba[channel] ?? 0) + k * (preserveAlpha && channel < 3 ? (alpha > 0 ? value / alpha : 0) : value);
                            }
                        }
                    }

                    const alpha = preserveAlpha ? (image[3][y * w + x] ?? 0) : Math.min(Math.max((rgba[3] ?? 0) / divisor + bias, 0), 1);

                    out[3][y * w + x] = alpha;
                    for (const channel of [0, 1, 2] as const) {
                        const value = (rgba[channel] ?? 0) / divisor + bias;

                        out[channel][y * w + x] = preserveAlpha ? Math.min(Math.max(value, 0), 1) * alpha : Math.min(Math.max(value, 0), alpha);
                    }
                }
            }

            last = out;
        } else if (primitive.kind === "displacement") {
            const [image, map] = [read(primitive.input), read(primitive.input2)];
            const out = planes4();
            const amount = primitive.scale * scale;

            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const index = y * w + x;
                    const alpha = map[3][index] ?? 0;
                    // The map's channels unpremultiplied; alpha is itself.
                    const channel = (which: number) => (which === 3 ? alpha : alpha > 0 ? (map[which as 0 | 1 | 2][index] ?? 0) / alpha : 0);
                    const [sx, sy] = [Math.round(x + amount * (channel(primitive.xChannel) - 0.5)), Math.round(y + amount * (channel(primitive.yChannel) - 0.5))];

                    if (sx >= 0 && sy >= 0 && sx < w && sy < h) {
                        for (const plane of CHANNELS) {
                            out[plane][index] = image[plane][sy * w + sx] ?? 0;
                        }
                    }
                }
            }

            last = out;
        } else if (primitive.kind === "turbulence") {
            // The stitching tile: the primitive's subregion in user units.
            const tile = [space.x + region[0] / scale, space.y + region[1] / scale, (region[2] - region[0]) / scale, (region[3] - region[1]) / scale] as const;
            const out = planes4();
            const noise = turbulence(primitive, tile);

            for (let y = region[1]; y < region[3]; y++) {
                for (let x = region[0]; x < region[2]; x++) {
                    const point = [space.x + (x + 0.5) / scale, space.y + (y + 0.5) / scale] as const;
                    const alpha = Math.min(Math.max(noise(3, point), 0), 1);

                    out[3][y * w + x] = alpha;
                    for (const channel of [0, 1, 2] as const) {
                        out[channel][y * w + x] = Math.min(Math.max(noise(channel, point), 0), 1) * alpha;
                    }
                }
            }

            last = out;
        } else if (primitive.kind === "lighting") {
            const height = read(primitive.input)[3];
            const { surfaceScale, constant, exponent, light, specular } = primitive;
            const color = [filterChannel(primitive.color.rgb[0], linearRgb), filterChannel(primitive.color.rgb[1], linearRgb), filterChannel(primitive.color.rgb[2], linearRgb)] as const;
            const out = planes4();
            // Chromium lights the element in its user space, a pixel a user unit: positions and slopes in those.
            const s = Math.max(Math.round(scale), 1);
            const toPixels = (ux: number, uy: number, uz: number) => [((ux - space.x) * scale) / s, ((uy - space.y) * scale) / s, (uz * scale) / s] as const;
            const position = light.kind === "distant" ? undefined : toPixels(light.x, light.y, light.z);
            const target = light.kind === "spot" ? toPixels(...light.at) : undefined;
            const sample = (x: number, y: number) => height[Math.min(Math.max(y, 0), h - 1) * w + Math.min(Math.max(x, 0), w - 1)] ?? 0;
            const unit = (x: number, y: number, z: number) => {
                const length = Math.hypot(x, y, z) || 1;

                return [x / length, y / length, z / length] as const;
            };
            const toLight =
                light.kind === "distant"
                    ? unit(Math.cos((light.azimuth * Math.PI) / 180) * Math.cos((light.elevation * Math.PI) / 180), Math.sin((light.azimuth * Math.PI) / 180) * Math.cos((light.elevation * Math.PI) / 180), Math.sin((light.elevation * Math.PI) / 180))
                    : undefined;
            const spot = position && target ? unit(target[0] - position[0], target[1] - position[1], target[2] - position[2]) : undefined;

            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    // Sobel over those pixels: the surface's slope.
                    const nx = -surfaceScale * 0.25 * (sample(x + s, y - s) + 2 * sample(x + s, y) + sample(x + s, y + s) - sample(x - s, y - s) - 2 * sample(x - s, y) - sample(x - s, y + s));
                    const ny = -surfaceScale * 0.25 * (sample(x - s, y + s) + 2 * sample(x, y + s) + sample(x + s, y + s) - sample(x - s, y - s) - 2 * sample(x, y - s) - sample(x + s, y - s));
                    const normal = unit(nx, ny, 1);
                    const z = surfaceScale * sample(x, y);
                    const l = toLight ?? unit((position?.[0] ?? 0) - x / s, (position?.[1] ?? 0) - y / s, (position?.[2] ?? 0) - z);
                    let strength = 1;

                    if (light.kind === "spot" && spot) {
                        const cos = -(l[0] * spot[0] + l[1] * spot[1] + l[2] * spot[2]);

                        strength = cos <= 0 || (light.cone !== undefined && cos < Math.cos((light.cone * Math.PI) / 180)) ? 0 : cos ** light.exponent;
                    }

                    const halfway = unit(l[0], l[1], l[2] + 1);
                    const dot = specular ? normal[0] * halfway[0] + normal[1] * halfway[1] + normal[2] * halfway[2] : normal[0] * l[0] + normal[1] * l[1] + normal[2] * l[2];
                    const factor = constant * (specular ? Math.max(dot, 0) ** exponent : Math.max(dot, 0)) * strength;
                    const [r, g, b] = [Math.min(factor * color[0], 1), Math.min(factor * color[1], 1), Math.min(factor * color[2], 1)];

                    // A specular light's alpha is its brightest channel, its colours premultiplied by it already.
                    [out[0][y * w + x], out[1][y * w + x], out[2][y * w + x], out[3][y * w + x]] = [r, g, b, specular ? Math.max(r, g, b) : 1];
                }
            }

            last = out;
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

        // Nothing outside the subregion.
        if (region[0] > 0 || region[1] > 0 || region[2] < w || region[3] < h) {
            const clipped = planes4();

            for (let y = Math.max(region[1], 0); y < Math.min(region[3], h); y++) {
                for (const channel of CHANNELS) {
                    clipped[channel].set(last[channel].subarray(y * w + Math.max(region[0], 0), y * w + Math.min(region[2], w)), y * w + Math.max(region[0], 0));
                }
            }

            last = clipped;
        }

        results.push(last);
        regions.push(region);
    }

    return last;
}

/** Perlin lattice size (Filter Effects 1, 9.19). */
const LATTICE = 0x100;
const PERLIN_N = 0x1000;
const RAND_M = 2147483647;
const RAND_A = 16807;
const RAND_Q = 127773;
const RAND_R = 2836;

/**
 * feTurbulence's noise per channel at a user-space point: Filter Effects 1's reference code, its lattice seeded by
 * `seed`, stitched across `tile` (x, y, width, height) when asked.
 */
function turbulence(primitive: Extract<FilterPrimitive, { kind: "turbulence" }>, tile: readonly [number, number, number, number]): (channel: number, point: readonly [number, number]) => number {
    const random = (value: number) => {
        const result = RAND_A * (value % RAND_Q) - RAND_R * Math.floor(value / RAND_Q);

        return result <= 0 ? result + RAND_M : result;
    };
    let seed = Math.round(primitive.seed);

    seed = seed <= 0 ? -(seed % (RAND_M - 1)) + 1 : seed;
    seed = Math.min(seed, RAND_M - 1);
    const lattice = new Int32Array(LATTICE + LATTICE + 2);
    const gradients: Float64Array[] = [];

    for (let k = 0; k < 4; k++) {
        const gradient = new Float64Array((LATTICE + LATTICE + 2) * 2);

        for (let i = 0; i < LATTICE; i++) {
            lattice[i] = i;
            for (let j = 0; j < 2; j++) {
                seed = random(seed);
                gradient[i * 2 + j] = ((seed % (LATTICE + LATTICE)) - LATTICE) / LATTICE;
            }

            const length = Math.hypot(gradient[i * 2] ?? 0, gradient[i * 2 + 1] ?? 0);

            gradient[i * 2] = (gradient[i * 2] ?? 0) / length;
            gradient[i * 2 + 1] = (gradient[i * 2 + 1] ?? 0) / length;
        }

        gradients.push(gradient);
    }

    for (let i = LATTICE - 1; i > 0; i--) {
        const k = lattice[i] ?? 0;

        seed = random(seed);
        const j = seed % LATTICE;

        lattice[i] = lattice[j] ?? 0;
        lattice[j] = k;
    }

    for (let i = 0; i < LATTICE + 2; i++) {
        lattice[LATTICE + i] = lattice[i] ?? 0;
        for (const gradient of gradients) {
            gradient[(LATTICE + i) * 2] = gradient[i * 2] ?? 0;
            gradient[(LATTICE + i) * 2 + 1] = gradient[i * 2 + 1] ?? 0;
        }
    }

    let [fx, fy] = [primitive.fx, primitive.fy];
    const [tileX, tileY, tileWidth, tileHeight] = tile;

    // Stitching moves each base frequency to the nearer one that fits whole lattice cells into the tile.
    if (primitive.stitch && fx !== 0 && tileWidth > 0) {
        const [low, high] = [Math.floor(tileWidth * fx) / tileWidth, Math.ceil(tileWidth * fx) / tileWidth];

        fx = fx / low < high / fx ? low : high;
    }

    if (primitive.stitch && fy !== 0 && tileHeight > 0) {
        const [low, high] = [Math.floor(tileHeight * fy) / tileHeight, Math.ceil(tileHeight * fy) / tileHeight];

        fy = fy / low < high / fy ? low : high;
    }

    const noise = (gradient: Float64Array, vx: number, vy: number, stitch: readonly [number, number, number, number] | undefined) => {
        const [tx, ty] = [vx + PERLIN_N, vy + PERLIN_N];
        let [bx0, by0] = [Math.trunc(tx) & (LATTICE - 1), Math.trunc(ty) & (LATTICE - 1)];
        let [bx1, by1] = [(bx0 + 1) & (LATTICE - 1), (by0 + 1) & (LATTICE - 1)];
        const [rx0, ry0] = [tx - Math.trunc(tx), ty - Math.trunc(ty)];
        const [rx1, ry1] = [rx0 - 1, ry0 - 1];

        if (stitch) {
            const [width, height, wrapX, wrapY] = stitch;

            [bx0, bx1, by0, by1] = [bx0 >= wrapX ? bx0 - width : bx0, bx1 >= wrapX ? bx1 - width : bx1, by0 >= wrapY ? by0 - height : by0, by1 >= wrapY ? by1 - height : by1];
            [bx0, bx1, by0, by1] = [bx0 & (LATTICE - 1), bx1 & (LATTICE - 1), by0 & (LATTICE - 1), by1 & (LATTICE - 1)];
        }

        const [i, j] = [lattice[bx0] ?? 0, lattice[bx1] ?? 0];
        const [b00, b10, b01, b11] = [lattice[i + by0] ?? 0, lattice[j + by0] ?? 0, lattice[i + by1] ?? 0, lattice[j + by1] ?? 0];
        const [sx, sy] = [rx0 * rx0 * (3 - 2 * rx0), ry0 * ry0 * (3 - 2 * ry0)];
        const dot = (b: number, rx: number, ry: number) => rx * (gradient[b * 2] ?? 0) + ry * (gradient[b * 2 + 1] ?? 0);
        const a = dot(b00, rx0, ry0) + sx * (dot(b10, rx1, ry0) - dot(b00, rx0, ry0));
        const b = dot(b01, rx0, ry1) + sx * (dot(b11, rx1, ry1) - dot(b01, rx0, ry1));

        return a + sy * (b - a);
    };

    return (channel, point) => {
        const gradient = gradients[channel] ?? new Float64Array(0);
        let stitch: [number, number, number, number] | undefined;

        if (primitive.stitch) {
            const [width, height] = [Math.trunc(tileWidth * fx + 0.5), Math.trunc(tileHeight * fy + 0.5)];

            stitch = [width, height, Math.trunc(tileX * fx + PERLIN_N + width), Math.trunc(tileY * fy + PERLIN_N + height)];
        }

        let [sum, vx, vy, ratio] = [0, point[0] * fx, point[1] * fy, 1];

        for (let octave = 0; octave < primitive.octaves; octave++) {
            const value = noise(gradient, vx, vy, stitch);

            sum += (primitive.fractal ? value : Math.abs(value)) / ratio;
            [vx, vy, ratio] = [vx * 2, vy * 2, ratio * 2];
            if (stitch) {
                stitch = [stitch[0] * 2, stitch[1] * 2, 2 * stitch[2] - PERLIN_N, 2 * stitch[3] - PERLIN_N];
            }
        }

        return primitive.fractal ? (sum + 1) / 2 : sum;
    };
}
