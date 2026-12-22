// The installed fonts' advances, for the tests that measure against them and skip themselves without the font.
import { spawnSync } from "node:child_process";
import { basename } from "node:path";
import type { GlyphAdvances } from "../packages/pptxgenjs/src/defaults";
import { resolveInstalledGlyphAdvances } from "../packages/pptxgenjs/src/node";
import { failIfRequired } from "./onPath";

/**
 * The free faces CI installs, which PDFLAPAS_TESTS_REQUIRED turns from a skip into a failure when missing. The tests
 * that need SimSun, Calibri, Microsoft JhengHei, MS Gothic or Yu Gothic, which are proprietary, always skip without them.
 */
const FREE_FACES = new Set(["Arial", "Times New Roman", "Courier New", "Liberation Sans"]);

/** The advances of the font fontconfig resolves `fontFace` to; `undefined` when it is not installed, which skips the test. */
// eslint-disable-next-line pdflapas/no-nullable-return -- a test fixture: `test.skipIf(!font)` reads undefined as "not installed", the only other outcome.
export function installedAdvances(fontFace: string, bold = false, italic = false): GlyphAdvances | undefined {
    const found = resolveInstalledGlyphAdvances(fontFace, bold, italic);

    if (found.kind === "advances") {
        return found.advances;
    }

    if (FREE_FACES.has(fontFace)) {
        failIfRequired(fontFace);
    }

    return undefined;
}

/** The file fontconfig matches `family` to, when it is `fileName` and not a fallback face; "" otherwise, which `existsSync` reads as not installed. */
export function installedFontFile(family: string, fileName: string): string {
    const file = spawnSync("fc-match", ["-f", "%{file}", family]).stdout?.toString() ?? "";

    if (basename(file) === fileName) {
        return file;
    }

    if (FREE_FACES.has(family)) {
        failIfRequired(family);
    }

    return "";
}
