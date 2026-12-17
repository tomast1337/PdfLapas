import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

/** Whether a command-line tool (pdftotext, magick, ...) is on PATH, so a test that runs it can skip without it. */
export function onPath(tool: string): boolean {
    for (const directory of (process.env.PATH ?? "").split(delimiter)) {
        if (directory !== "" && existsSync(join(directory, process.platform === "win32" ? `${tool}.exe` : tool))) {
            return true;
        }
    }

    return false;
}
