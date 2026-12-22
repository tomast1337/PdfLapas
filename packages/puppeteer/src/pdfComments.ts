import { appendObjects, object, objectOffsets, type PdfObject, pdfText, type PdfUpdate, type PdfUpdateFailure, readTrailer } from "./pdfUpdate";

/**
 * One line of an object's `data-pdf-comment` (docs/HTML_PROFILE.md, Slide objects): its page (the slide container's
 * place in the document, from 0) and the object's box as fractions of the page, from its top left corner.
 */
export type PdfComment = {
    readonly page: number;
    readonly text: string;
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
};

const REF_NUMBER = /(\d+)\s+\d+\s+R/;
const REFS = /(\d+)\s+\d+\s+R/g;
const PAGES_REF = /\/Pages\s+(\d+)\s+\d+\s+R/;
const KIDS = /\/Kids\s*\[([^\]]*)\]/;
const PAGE_TYPE = /\/Type\s*\/Page(?![A-Za-z])/;
const MEDIA_BOX = /\/MediaBox\s*\[\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*\]/;
const ANNOTS = /\/Annots\s*\[([^\]]*)\]/;
const DICTIONARY_END = />>\s*$/;

/**
 * `pdf` with an incremental update that gives each comment a text annotation (a sticky note, ISO 32000-1 12.5.6.4)
 * over its object's box on its page, the line as its `/Contents`. Chromium writes no annotation from HTML, so this
 * step does. The page tree and each page's `/MediaBox` and `/Annots` array are read as Chromium writes them; a PDF in
 * another shape fails, so no comment is dropped. Without comments, gives `pdf` itself.
 */
export function withPdfComments(pdf: Uint8Array, comments: readonly PdfComment[]): PdfUpdate {
    if (comments.length === 0) {
        return { kind: "pdf", pdf };
    }

    const text = pdfText(pdf);
    const read = readTrailer(text);

    if (read.kind === "unexpected-shape") {
        return commentError(read.problem);
    }

    const trailer = read.trailer;
    const offsetsRead = objectOffsets(text);

    if (offsetsRead.kind === "unexpected-shape") {
        return commentError(offsetsRead.problem);
    }

    const offsets = offsetsRead.offsets;
    const catalog = object(text, offsets, Number(REF_NUMBER.exec(trailer.root)?.[1]));

    if (catalog.kind === "unexpected-shape") {
        return commentError(catalog.problem);
    }

    const pagesRoot = PAGES_REF.exec(catalog.dictionary)?.[1];

    if (pagesRoot === undefined) {
        return commentError("its catalog has no /Pages");
    }

    // The page objects in page order: the page tree walked depth first, each node's kids in order.
    const pages: number[] = [];
    const nodes = [Number(pagesRoot)];

    for (let node = nodes.pop(); node !== undefined; node = nodes.pop()) {
        const nodeObject = object(text, offsets, node);

        if (nodeObject.kind === "unexpected-shape") {
            return commentError(nodeObject.problem);
        }

        const dictionary = nodeObject.dictionary;
        const kids = KIDS.exec(dictionary)?.[1];

        if (kids !== undefined) {
            nodes.push(...Array.from(kids.matchAll(REFS), kid => Number(kid[1])).reverse());
        } else if (PAGE_TYPE.test(dictionary)) {
            pages.push(node);
        } else {
            return commentError(`page tree node ${node} is neither /Pages with /Kids nor a /Page`);
        }
    }

    if (comments.some(comment => comment.page >= pages.length)) {
        return commentError(`it has ${pages.length} pages, fewer than the document's slides with comments`);
    }

    const objects: PdfObject[] = [];
    let next = trailer.size;

    for (const [index, page] of pages.entries()) {
        const onPage = comments.filter(comment => comment.page === index);

        if (onPage.length === 0) {
            continue;
        }

        const pageObject = object(text, offsets, page);

        if (pageObject.kind === "unexpected-shape") {
            return commentError(pageObject.problem);
        }

        const dictionary = pageObject.dictionary;
        const box = MEDIA_BOX.exec(dictionary);

        if (!box) {
            return commentError(`page ${index + 1} has no /MediaBox of its own`);
        }

        const [x0, y0, x1, y1] = box.slice(1).map(Number);

        if (x0 === undefined || y0 === undefined || x1 === undefined || y1 === undefined) {
            return commentError(`page ${index + 1}'s /MediaBox is not four numbers`);
        }

        const references: string[] = [];

        for (const comment of onPage) {
            const x = (fraction: number) => coordinate(x0 + fraction * (x1 - x0));
            const y = (fraction: number) => coordinate(y1 - fraction * (y1 - y0));

            // The text as a UTF-16BE string with its byte order mark (ISO 32000-1 7.9.2.2), in hex: any character, no escapes.
            const contents = Buffer.from(comment.text, "utf16le").swap16().toString("hex").toUpperCase();

            objects.push({
                number: next,
                generation: 0,
                body: `<</Type /Annot /Subtype /Text /Rect [${x(comment.left)} ${y(comment.bottom)} ${x(comment.right)} ${y(comment.top)}] /Contents <FEFF${contents}> /Name /Comment /P ${page} 0 R>>`,
            });
            references.push(`${next} 0 R`);
            next++;
        }

        const annots = ANNOTS.exec(dictionary);

        if (!annots && dictionary.includes("/Annots")) {
            return commentError(`page ${index + 1}'s /Annots is not an array of references`);
        }

        const body = annots ? dictionary.replace(ANNOTS, `/Annots [${annots[1]?.trim() ?? ""} ${references.join(" ")}]`) : dictionary.replace(DICTIONARY_END, ` /Annots [${references.join(" ")}]>>`);

        objects.push({ number: page, generation: 0, body });
    }

    return { kind: "pdf", pdf: appendObjects(pdf, trailer, objects) };
}

/** A PDF coordinate in pt, rounded to 1/100 pt so the bytes do not carry float noise. */
function coordinate(value: number): string {
    return String(Math.round(value * 100) / 100);
}

function commentError(problem: string): PdfUpdateFailure {
    return { kind: "failed", message: `Cannot write the PDF comments: Chromium's PDF is not in the shape expected (${problem}). Report it with the Chromium version.` };
}
