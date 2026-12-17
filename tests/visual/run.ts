import { execFile } from "node:child_process";

/**
 * Runs `command` (LibreOffice, Poppler, ImageMagick) and returns its stdout and stderr; an exit code outside `ok` throws
 * with its output. `magick compare` exits with 1 when the images differ, so the comparisons accept it.
 */
export async function run(command: string[], ok = [0]): Promise<string> {
    const [file = "", ...args] = command;
    // A raster's pdftotext or a deck's pdfinfo can print more than execFile's default 1 MiB.
    const { code, stdout, stderr } = await new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
        execFile(file, args, { maxBuffer: Infinity }, (error, stdout, stderr) => {
            resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, stdout, stderr: error !== null && stderr === "" ? error.message : stderr });
        });
    });

    if (!ok.includes(code)) {
        throw new Error(`${command.join(" ")} failed (${code})\n${stderr || stdout}`);
    }

    return `${stdout}\n${stderr}`;
}
