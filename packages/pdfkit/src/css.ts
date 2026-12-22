// Inline `style` attributes as the profile writes them (docs/HTML_PROFILE.md "Conventions"): `property: value;` pairs,
// lengths in px, colors in the model's spelling. Each reader takes the properties it draws out of the map, so what is
// left is what the renderer does not draw, and is reported instead of being ignored.
import { attribute, type Element, type Read } from "./dom";

export type Style = Map<string, string>;

/** An sRGB color with its alpha, as PDFKit takes it: 0-255 channels, alpha 0-1. */
export type Color = {
    readonly rgb: readonly [number, number, number];
    readonly alpha: number;
};

const HEX_COLOR = /^#([\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i;
const RGB_COLOR = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i;
const PX_LENGTH = /^(-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?)px$/i;
const EM_LENGTH = /^(-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?)em$/i;
const PERCENT_LENGTH = /^(-?(?:\d+(?:\.\d+)?|\.\d+))%$/;
const FULL_ALPHA = 255;
const SHORT_HEX_LENGTH = 3;
const TRANSPARENT: Color = { rgb: [0, 0, 0], alpha: 0 };

export function readStyle(element: Element): Style {
    const style: Style = new Map();
    const text = attribute(element, "style", "");
    // The declarations: the list split at the `;` outside quotes and parentheses (`font-family: "a;b"`, `rgba(...)`).
    const parts: string[] = [];
    let [start, depth, quote] = [0, 0, ""];

    for (let index = 0; index < text.length; index++) {
        const char = text.charAt(index);

        if (quote) {
            if (char === "\\") {
                index++;
            } else if (char === quote) {
                quote = "";
            }
        } else if (char === '"' || char === "'") {
            quote = char;
        } else if (char === "(") {
            depth++;
        } else if (char === ")") {
            depth = Math.max(0, depth - 1);
        } else if (char === ";" && depth === 0) {
            parts.push(text.slice(start, index));
            start = index + 1;
        }
    }

    parts.push(text.slice(start));

    for (const declaration of parts) {
        const colon = declaration.indexOf(":");

        if (colon < 0) {
            continue;
        }

        style.set(declaration.slice(0, colon).trim().toLowerCase(), declaration.slice(colon + 1).trim());
    }

    return style;
}

/** A value read in the form its reader takes, or `invalid` when it is in any other. */
export type Parsed<T> = { readonly kind: "parsed"; readonly value: T } | { readonly kind: "invalid" };

/** The property's value, or `absent` when the style does not declare it; removed from `style` so it does not count as unread. */
export function take(style: Style, property: string, absent: string): string {
    const value = style.get(property) ?? absent;

    style.delete(property);

    return value;
}

/**
 * The property as a px length, taken from `style`; `otherwise` when it is absent or not a px length. A px length too
 * large for a number (`1e999px`) is an invalid document, not the default.
 */
export function takePx(style: Style, property: string, otherwise: number): Read<number> {
    const value = take(style, property, "");
    const length = px(value);

    if (length.kind === "invalid" && PX_LENGTH.test(value)) {
        return { kind: "invalid", message: `invalid PdfLapas HTML: ${property} '${value}' is not a finite px length` };
    }

    return { kind: "read", value: length.kind === "parsed" ? length.value : otherwise };
}

/** A finite `<n>px` length (or a bare `0`). */
export function px(value: string): Parsed<number> {
    if (value === "0") {
        return { kind: "parsed", value: 0 };
    }

    return finite(PX_LENGTH.exec(value)?.[1]);
}

/** A finite `<n>em` length. */
export function em(value: string): Parsed<number> {
    return finite(EM_LENGTH.exec(value)?.[1]);
}

/** The number a length's digits spell, invalid when there are none or it overflows to Infinity (`1e999`). */
function finite(digits: string | undefined): Parsed<number> {
    const value = Number(digits);

    return digits !== undefined && Number.isFinite(value) ? { kind: "parsed", value } : { kind: "invalid" };
}

/** A px length, or a percentage of `base`. */
export function length(value: string, base: number): Parsed<number> {
    const percent = PERCENT_LENGTH.exec(value)?.[1];

    return percent === undefined ? px(value) : { kind: "parsed", value: (Number(percent) / 100) * base };
}

/** The four px lengths of a `padding: <top> <right> <bottom> <left>` value. */
export function sides(value: string): Parsed<[number, number, number, number]> {
    const parts: number[] = [];

    for (const part of value.split(/\s+/)) {
        const side = px(part);

        if (side.kind === "invalid") {
            return { kind: "invalid" };
        }

        parts.push(side.value);
    }

    const [top, right, bottom, left] = parts;

    return parts.length === 4 && top !== undefined && right !== undefined && bottom !== undefined && left !== undefined ? { kind: "parsed", value: [top, right, bottom, left] } : { kind: "invalid" };
}

/** `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()` or `transparent`: the forms the profile writes. */
export function color(value: string): Parsed<Color> {
    if (value === "transparent" || value === "none") {
        return { kind: "parsed", value: TRANSPARENT };
    }

    const hex = HEX_COLOR.exec(value)?.[1];

    if (hex !== undefined) {
        const full = hex.length === SHORT_HEX_LENGTH ? [...hex].map(digit => digit + digit).join("") : hex;
        const channel = (index: number) => Number.parseInt(full.slice(index * 2, index * 2 + 2), 16);

        return { kind: "parsed", value: { rgb: [channel(0), channel(1), channel(2)], alpha: full.length > 6 ? channel(3) / FULL_ALPHA : 1 } };
    }

    const rgb = RGB_COLOR.exec(value);

    if (!rgb) {
        return { kind: "invalid" };
    }

    return { kind: "parsed", value: { rgb: [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])], alpha: rgb[4] === undefined ? 1 : Number(rgb[4]) } };
}

const CSS_STRING = /"((?:[^"\\]|\\.)*)"/y;
const FAMILY_SEPARATOR = ", ";

/**
 * The families of a profile `font-family`: one or more CSS strings separated by `, ` (`"Calibri", "Arial"`), without
 * their quotes and escapes. Invalid for anything else, a bare name included: those are the print step's.
 */
export function cssStrings(value: string): Parsed<string[]> {
    const families: string[] = [];
    let index = 0;

    while (index < value.length) {
        if (families.length) {
            if (!value.startsWith(FAMILY_SEPARATOR, index)) {
                return { kind: "invalid" };
            }

            index += FAMILY_SEPARATOR.length;
        }

        CSS_STRING.lastIndex = index;
        const quoted = CSS_STRING.exec(value)?.[1];

        if (quoted === undefined) {
            return { kind: "invalid" };
        }

        families.push(quoted.replace(/\\(.)/g, "$1"));
        index = CSS_STRING.lastIndex;
    }

    return families.length ? { kind: "parsed", value: families } : { kind: "invalid" };
}
