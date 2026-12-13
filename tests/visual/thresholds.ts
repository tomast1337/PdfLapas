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

// Crop exceptions above CROP_TARGET (tests/visual/fixture.ts). Do not raise one to pass a regression.
// Scores measured in the pinned image (`bun run test:visual:docker`); each limit is the score plus at
// least BASELINE_EPSILON, capped at PAGE_THRESHOLD.

/**
 * text-line-hairline, 0.0856: a text box line without width, which PptxGenJS writes without `w` (a
 * hairline). Its box spans px [528, 912) x [120, 192). LibreOffice draws the 1 px hairline inside the box
 * on rows 120 and 191; ours is centred on the edges, which pdftoppm rounds to rows 119 and 191, so the
 * top line is one pixel row higher. The text matches (baseline within 0.05 px). The same box with a 2pt
 * line, where the strokes overlap, scores under CROP_TARGET.
 *
 * text-line-feed-tail-run, 0.0800 (0.1626 before the line-feed tail fix): six dense 8pt Arial lines under a 16pt
 * head. Every line band matches LibreOffice's to one pixel row: ink rows 109-129 (head), 158-167, 171-180 (ours
 * 170-179), 183-192, 196-205, 222-231, 235-244 (ours 234-243), so the 12.8 px pitch rounds one row up on two
 * lines; the rest is LibreOffice's and Chromium's different sub-pixel glyph advances at 8pt along each line.
 */
export const TEXT_LINE_SNAP_CROP_THRESHOLDS: Readonly<Record<string, number>> = {
    "text-line-hairline": 0.088,
    "text-line-feed-tail-run": 0.082,
};

// CSS fidelity suite (tests/visual/css/compare.ts, #872): one pair of limits for every fixture, against Chromium, set
// from what the components that draw today score against Chromium (htmlComponents deck, #875 and #876) and not tuned
// per fixture. Those score RMSE 0.0104 (acme/metric), 0.0520 (test/badge, a quarter-pixel shift of small bold text)
// and 0.0386 (flexbox card), with their words at most 0.92 px from Chromium's.
//
// The CSS and paged suites score on the same 96 dpi grid, but from a SUPERSAMPLE_DPI raster area-averaged onto it
// (#956). Identical geometry then scores 0 where plain 96 dpi read it as 0.02 to 0.08, and a real quarter-pixel text
// shift still scores like test/badge (paged resources/font-face, text 0.25 to 0.375 px high: 0.0765), so the limits
// keep their meaning: a fraction of a pixel misplaced, not where a rasteriser rounds an edge.

/**
 * The CSS and paged suites rasterise at this resolution and area-average onto the 96 dpi grid (#956). Chromium's print
 * PDF scales CSS px by 0.23999999, so its whole and half px fall a hair below the grid: at 96 dpi poppler floors those
 * glyph origins and rounds those stroke edges one pixel away from an exact PDF's. 385 is coprime with 96, so a whole px
 * meets its grid once an inch and a half px never, and the average shrinks what is left to a quarter pixel.
 */
export const SUPERSAMPLE_DPI = 385;

/** A fixture's crop passes at or below this RMSE against Chromium's: the worst drawn component (0.052) plus headroom. */
export const CSS_FIXTURE_RMSE = 0.06;

/** Largest distance in px between a word and Chromium's (bottom-left corners): the worst drawn component's 0.92 px, rounded up. */
export const CSS_FIXTURE_TEXT_DELTA = 1;
