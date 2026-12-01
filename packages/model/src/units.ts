// The units the model is expressed in: page sizes in inches, geometry and text sizes in CSS pixels, chart sizes in points.
// Named here so every producer and renderer converts with the same numbers.
export const CSS_PX_PER_INCH = 96;
export const POINTS_PER_INCH = 72;
export const MILLIMETERS_PER_INCH = 25.4;
/** Blink's LayoutUnit, 1/64 CSS px. */
export const LAYOUT_UNITS_PER_PX = 64;
/**
 * The grid the HTML profile's line breaker measures widths on (docs/HTML_PROFILE.md): Blink's LayoutUnit at the print
 * step's zoom of 8 (packages/puppeteer/src/printWorkarounds.ts `PRINT_ZOOM`), 1/512 CSS px.
 */
export const BREAK_UNITS_PER_PX = 512;

// Type-only brands: a `Px` is still a number at runtime and in JSON, but a `Pt` or plain number cannot stand in for it.
declare const unit: unique symbol;
/** CSS pixels, 96 per inch. */
export type Px = number & { readonly [unit]: "px" };
/** Points, 72 per inch. */
export type Pt = number & { readonly [unit]: "pt" };
/** Inches. */
export type Inches = number & { readonly [unit]: "in" };

// The only casts: every branded value is made by one of these.
export const px = (value: number): Px => value as Px;
export const pt = (value: number): Pt => value as Pt;
export const inches = (value: number): Inches => value as Inches;

// The conversions take a brand and return another, so a value in one unit cannot be converted as if it were in another.

/** Converts inches to CSS pixels. */
export function inchesToPixels(value: Inches): Px {
    return px(value * CSS_PX_PER_INCH);
}

/** Converts CSS pixels to inches. */
export function pixelsToInches(pixels: Px): Inches {
    return inches(pixels / CSS_PX_PER_INCH);
}

/** Converts inches to points. */
export function inchesToPoints(value: Inches): Pt {
    return pt(value * POINTS_PER_INCH);
}

/** Converts points to inches. */
export function pointsToInches(points: Pt): Inches {
    return inches(points / POINTS_PER_INCH);
}

/** Converts points to CSS pixels. */
export function pointsToPixels(points: Pt): Px {
    return px(points * (CSS_PX_PER_INCH / POINTS_PER_INCH));
}

/** Converts CSS pixels to points. */
export function pixelsToPoints(pixels: Px): Pt {
    return pt(pixels * (POINTS_PER_INCH / CSS_PX_PER_INCH));
}

/** Converts millimetres to CSS pixels. */
export function millimetersToPixels(millimeters: number): Px {
    return inchesToPixels(inches(millimeters / MILLIMETERS_PER_INCH));
}

/** Converts a percentage to pixels of a container `containerSize` pixels long. */
export function percentageToPixels(percentage: number, containerSize: Px): Px {
    return px((percentage / 100) * containerSize);
}

/** Writes a pixel length as a CSS value (`12px`). */
export function cssPx(value: Px): string {
    return `${value}px`;
}

/** Converts degrees to radians. */
export function degreesToRadians(degrees: number): number {
    return (degrees * Math.PI) / 180;
}

/** Converts radians to degrees. */
export function radiansToDegrees(radians: number): number {
    return (radians * 180) / Math.PI;
}
