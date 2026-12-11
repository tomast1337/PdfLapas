/**
 * The words of `pdftotext -bbox` output, at their boxes' bottom-left corners in 96 dpi px. The bottom, not the top:
 * pdftotext sizes a box by its font's ascent, which Chromium and krilla write differently for the same face. A box may
 * start above the page (krilla writes colour emoji with a tall ascent), so coordinates can be negative.
 */
export function readWords(xhtml: string): { text: string; x: number; y: number }[] {
    const out: { text: string; x: number; y: number }[] = [];

    for (const match of xhtml.matchAll(/<word xMin="(-?[\d.]+)" yMin="-?[\d.]+" xMax="-?[\d.]+" yMax="(-?[\d.]+)">([^<]*)<\/word>/g)) {
        out.push({ text: match[3] ?? "", x: (Number(match[1]) * 96) / 72, y: (Number(match[2]) * 96) / 72 });
    }

    return out;
}
