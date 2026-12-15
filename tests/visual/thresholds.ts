// Visual parity limits (normalized RMSE, AGENTS.md "Testing requirements"), shared by the Puppeteer and
// WASM comparisons and the fixture's crop regions.

/** Whole-slide limit. `VISUAL_DIFF_THRESHOLD` overrides it for tests/visual/compare.ts. */
export const PAGE_THRESHOLD = 0.12;

/** Target for feature-level crops, so small regressions cannot hide in large blank regions. */
export const CROP_TARGET = 0.08;

/**
 * Slack on a WASM crop's baseline.json entry. The pinned image makes scores repeatable to the last digit;
 * 0.002 absorbs the 4-decimal rounding of baseline.json plus a few antialiased pixels, well below one
 * misplaced glyph in a crop (~0.01).
 */
export const BASELINE_EPSILON = 0.002;

// CSS fidelity suite (tests/visual/css/compare.ts, #872): one pair of limits for every fixture, against Chromium, set
// from what the components that draw today score against Chromium (htmlComponents deck, #875 and #876) and not tuned
// per fixture. Those score RMSE 0.0104 (acme/metric), 0.0520 (test/badge, a quarter-pixel shift of small bold text)
// and 0.0386 (flexbox card), with their words at most 0.92 px from Chromium's.
//
// The CSS, paged and deck suites score on the same 96 dpi grid, but from a SUPERSAMPLE_DPI raster area-averaged onto it
// (#956; the deck suites through raster.ts). Identical geometry then scores 0 where plain 96 dpi read it as 0.02 to
// 0.08, and a real quarter-pixel text shift still scores like test/badge (paged resources/font-face, text 0.25 to
// 0.375 px high: 0.0765), so the limits keep their meaning: a fraction of a pixel misplaced, not where a rasteriser
// rounds an edge.

/**
 * Every visual suite rasterises at this resolution and area-averages onto the 96 dpi grid (#956). Chromium's print
 * PDF scales CSS px by 0.23999999, so its whole and half px fall a hair below the grid: at 96 dpi poppler floors those
 * glyph origins and rounds those stroke edges one pixel away from an exact PDF's. 385 is coprime with 96, so a whole px
 * meets its grid once an inch and a half px never, and the average shrinks what is left to a quarter pixel.
 */
export const SUPERSAMPLE_DPI = 385;

/** A fixture's crop passes at or below this RMSE against Chromium's: the worst drawn component (0.052) plus headroom. */
export const CSS_FIXTURE_RMSE = 0.06;

/** Largest distance in px between a word and Chromium's (bottom-left corners): the worst drawn component's 0.92 px, rounded up. */
export const CSS_FIXTURE_TEXT_DELTA = 1;
