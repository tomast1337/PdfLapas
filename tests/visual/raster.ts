import { readdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { run } from "./run";
import { SUPERSAMPLE_DPI } from "./thresholds";

/** Every deck suite's slide, 10 x 5.625 in, on the 96 dpi grid. */
// shortcut: a deck of another size would be cut or padded to this one; read each page's size (as the paged suite does)
// once a deck suite renders another layout.
const SLIDE_PX = { w: 960, h: 540 } as const;

/**
 * Rasterises pages 1 to `last` (all without it) of a deck's `pdf` to `<prefix>-<n>.png`, pdftoppm's names, on the 96 dpi
 * grid as tests/visual/paged/compare.ts does: drawn at SUPERSAMPLE_DPI, cut or padded to the slide's size at
 * SUPERSAMPLE_DPI and area-averaged onto it (thresholds.ts).
 */
export async function rasterizeSlides(pdf: string, prefix: string, last?: number): Promise<void> {
    const range = last === undefined ? [] : ["-f", "1", "-l", String(last)];
    const source = `${Math.round((SLIDE_PX.w * SUPERSAMPLE_DPI) / 96)}x${Math.round((SLIDE_PX.h * SUPERSAMPLE_DPI) / 96)}`;
    const page = new RegExp(`^${basename(prefix)}-\\d+\\.ppm$`);

    await run(["pdftoppm", "-r", String(SUPERSAMPLE_DPI), ...range, pdf, prefix]);
    for (const file of readdirSync(dirname(prefix))) {
        if (!page.test(file)) {
            continue;
        }

        const ppm = join(dirname(prefix), file);

        await run(["magick", ppm, "-background", "white", "-extent", source, "-scale", `${SLIDE_PX.w}x${SLIDE_PX.h}!`, ppm.replace(/\.ppm$/, ".png")]);
        rmSync(ppm);
    }
}
