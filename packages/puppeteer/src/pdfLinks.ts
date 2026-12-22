import { linkUrlCheck } from "@pdflapas/model";
import { appendObjects, type PdfObject, pdfText, type PdfUpdate, type PdfUpdateFailure, readTrailer } from "./pdfUpdate";

/**
 * Chromium canonicalizes a link's URL before it writes the PDF `/URI` (`https://example.com` gets a "/", hosts are
 * lowercased, default ports and dot segments dropped, IDN hosts punycoded, spaces and non-ASCII percent-encoded),
 * while PowerPoint's export and the WASM renderer write the URL as given. So the page prints external link `index`
 * as `${LINK_PLACEHOLDER}${index}`, which canonicalization leaves alone, and `withLinkUris` writes the URLs back.
 * `.invalid` is reserved (RFC 2606): no real link looks like one.
 */
export const LINK_PLACEHOLDER = "https://pdflapas.invalid/";

const PLACEHOLDER_URI = /\/URI\s*\(https:\/\/pdflapas\.invalid\/(\d+)\)/g;
const PLACEHOLDER_HOST = "pdflapas.invalid";
const ANY_URI = /\/URI\s*\(((?:\\[^]|[^\\)])*)\)/g;
const LITERAL_ESCAPE = /\\([^])/g;
const OBJECT_HEADER = /(\d+) (\d+) obj$/;
const LITERAL_ESCAPES = /[\\()\r\n]/g;
const ESCAPED: Readonly<Record<string, string>> = { "\\": "\\\\", "(": "\\(", ")": "\\)", "\r": "\\r", "\n": "\\n" };

/**
 * `pdf` with an incremental update that sets each placeholder link annotation's `/URI` to `uris[index]`, the URL as
 * the deck gives it. Chromium writes each link annotation as its own object with the action inline and no object
 * streams; a PDF in another shape fails, so no placeholder reaches a reader. Without links, gives `pdf` itself.
 * Any other `/URI` comes from a link the placeholders did not reach (an SVG `xlink:href`, a frame's document) and
 * fails unless its scheme is one a link may open.
 */
export function withLinkUris(pdf: Uint8Array, uris: readonly string[]): PdfUpdate {
    const text = pdfText(pdf);

    if (text.includes("/ObjStm")) {
        return linkError("it has object streams, where its link annotations cannot be found");
    }

    for (const match of text.matchAll(ANY_URI)) {
        const uri = Buffer.from((match[1] ?? "").replace(LITERAL_ESCAPE, "$1"), "latin1").toString("utf8");
        const checked = linkUrlCheck(uri, "an object inside an SVG image or a frame");

        if (!uri.startsWith(LINK_PLACEHOLDER) && checked.kind === "invalid") {
            return { kind: "failed", message: checked.message };
        }
    }

    if (uris.length === 0) {
        return { kind: "pdf", pdf };
    }

    // The offset of " obj" in each object holding a placeholder.
    const starts = new Set<number>();
    let placeholders = 0;

    for (const match of text.matchAll(PLACEHOLDER_URI)) {
        const start = text.lastIndexOf(" obj", match.index);

        if (start < 0 || text.indexOf("endobj", start) < match.index) {
            return linkError(`the link annotation at byte ${match.index} is not inside an object`);
        }

        starts.add(start);
        placeholders++;
    }

    // A link clipped off its page has no annotation, so fewer placeholders than links is fine; one elsewhere is not.
    if (text.split(PLACEHOLDER_HOST).length - 1 !== placeholders) {
        return linkError("it has a link placeholder outside a /URI action");
    }

    const objects: PdfObject[] = [];

    for (const start of starts) {
        const header = OBJECT_HEADER.exec(text.slice(text.lastIndexOf("\n", start) + 1, start + " obj".length));

        if (!header) {
            return linkError(`the object at byte ${start} has no "n g obj" header line`);
        }

        const body = text.slice(start + " obj".length, text.indexOf("endobj", start)).trim();

        for (const [, index] of body.matchAll(PLACEHOLDER_URI)) {
            if (uris[Number(index)] === undefined) {
                return linkError(`its link placeholder ${index} names no link of the document`);
            }
        }

        const withUris = body.replace(PLACEHOLDER_URI, (_, index: string) => {
            // Each index was checked above.
            const uri = uris[Number(index)] ?? "";

            // The URL as a PDF literal string of its UTF-8 bytes, as the WASM renderer writes it (ISO 32000-1 7.3.4.2).
            const literal = Buffer.from(uri, "utf8")
                .toString("latin1")
                .replace(LITERAL_ESCAPES, char => ESCAPED[char] ?? char);

            return `/URI (${literal})`;
        });

        objects.push({ number: Number(header[1]), generation: Number(header[2]), body: withUris });
    }

    if (!objects.length) {
        return { kind: "pdf", pdf };
    }

    const read = readTrailer(text);

    if (read.kind === "unexpected-shape") {
        return linkError(read.problem);
    }

    return { kind: "pdf", pdf: appendObjects(pdf, read.trailer, objects) };
}

function linkError(problem: string): PdfUpdateFailure {
    return { kind: "failed", message: `Cannot write the PDF link URLs: Chromium's PDF is not in the shape expected (${problem}). Report it with the Chromium version.` };
}
