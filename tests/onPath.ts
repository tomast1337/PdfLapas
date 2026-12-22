import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

/** Throws when PDFLAPAS_TESTS_REQUIRED is set (by CI, which installs every free tool and font the tests use), so a missing one fails instead of skipping. */
export function failIfRequired(missing: string): void {
    if (process.env.PDFLAPAS_TESTS_REQUIRED) {
        throw new Error(`PDFLAPAS_TESTS_REQUIRED is set, but ${missing} is missing`);
    }
}

/** Whether a command-line tool (pdftotext, magick, ...) is on PATH, so a test that runs it can skip without it. */
export function onPath(tool: string): boolean {
    for (const directory of (process.env.PATH ?? "").split(delimiter)) {
        if (directory !== "" && existsSync(join(directory, process.platform === "win32" ? `${tool}.exe` : tool))) {
            return true;
        }
    }

    failIfRequired(tool);

    return false;
}
