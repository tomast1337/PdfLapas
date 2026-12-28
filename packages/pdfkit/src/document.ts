// One render: parses the profile HTML once, writes one PDFKit page per slide container and collects what the
// renderer could not draw and the faces it had no font for.
import {
    CSS_PX_PER_INCH,
    type DisplayListComponent,
    type HtmlPresentationDocument,
    htmlDocument,
    inches,
    inchesToPoints,
    MAX_ELEMENT_DEPTH,
    type MissingFont,
    PDF_PRODUCER,
    POINTS_PER_INCH,
    checkProfileVersion,
    PROFILE_META_PREFIX,
    readComponentDisplayList,
    readDocumentDisplayList,
    type DocumentRenderOptions,
} from "@pdflapas/model";
import PDFDocument from "pdfkit";
import { componentBoxes, drawOps, type ListFace } from "./component";
import { attribute, children, descendants, type Element, hasAttribute, hasClass, type Invalid, parseTree, textContent } from "./dom";
import { type Face, parseFonts, withEmbeddedFaces } from "./fonts";
import { type ComponentLists, drawSlide } from "./slide";
import { Effects } from "./effect/index";
import { embedImagesInOrder } from "./internals";
import type { Paint, Picture, RasterCache, RenderBudget } from "./paint";
import { createShaper } from "./text/shaper";

/**
 * Lays the deck's components out with @pdflapas/wasm: the display list's JSON, or why it cannot (the package is not
 * installed). Called only for a deck with a component PDFKit cannot draw as boxes.
 */
export type ComponentLayout = (document: HtmlPresentationDocument) => Promise<{ readonly kind: "json"; readonly json: string } | { readonly kind: "unavailable"; readonly reason: string }>;

/**
 * Lays a paginated document out with @pdflapas/wasm, its URLs loaded through `options`: the display list's JSON with
 * what WASM could not draw and the faces it had no font for, or why it cannot (the package is not installed).
 */
export type DocumentLayout = (
    document: HtmlPresentationDocument,
    options: DocumentRenderOptions,
) => Promise<{ readonly kind: "json"; readonly json: string; readonly warnings: readonly string[]; readonly missingFonts: readonly MissingFont[] } | { readonly kind: "unavailable"; readonly reason: string }>;

export type RenderResult = {
    readonly kind: "pdf";
    readonly pdf: Uint8Array;
    readonly warnings: string[];
    readonly missingFonts: MissingFont[];
};

const SLIDE_ID = /^slide-(\d+)$/;
/**
 * The date PDFKit derives the file ID from when the deck sets none (the Unix epoch): PDFKit dates every document at
 * construction, so the date of the render would make every PDF differ. The Info dictionary then drops it, as the
 * other renderers write no date the deck does not set.
 */
const FIXED_DATE = new Date(0);
/** The profile's date: UTC to the second or millisecond, as `Date.prototype.toISOString()` writes it. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export async function renderHtml(html: string, faces: readonly Face[], layOut: ComponentLayout, rasters: RasterCache = { entries: new Map(), bytes: 0 }): Promise<RenderResult | Invalid> {
    const { pageSize } = htmlDocument(html);
    const tree = parseTree(html, "document");

    if (tree.kind === "too-deep") {
        return { kind: "invalid", message: `invalid PdfLapas HTML: elements nest deeper than ${MAX_ELEMENT_DEPTH} levels (toHtml() nests about a dozen)` };
    }

    const root = tree.elements.find(element => element.tagName === "html");
    const [head, body] = [root && children(root).find(element => element.tagName === "head"), root && children(root).find(element => element.tagName === "body")];
    const profile = head && children(head).find(element => element.tagName === "meta" && attribute(element, "name", "") === `${PROFILE_META_PREFIX}profile`);

    checkProfileVersion(profile && hasAttribute(profile, "content") ? { kind: "content", content: attribute(profile, "content", "") } : { kind: "none" });
    const slides = body ? children(body).filter(element => hasClass(element, "slide-container")) : [];
    const size = [inchesToPoints(inches(pageSize.width)), inchesToPoints(inches(pageSize.height))];
    // The document properties (docs/HTML_PROFILE.md "Document properties").
    let properties: PDFKit.DocumentInfo = {};

    if (head) {
        // A meta's content; an absent one reads as empty, which states nothing either.
        const meta = (name: string) => {
            const element = children(head).find(child => child.tagName === "meta" && attribute(child, "name", "") === name);

            return element ? attribute(element, "content", "") : "";
        };
        const title = children(head).find(element => element.tagName === "title");
        const text = {
            Author: meta("author"),
            Subject: meta("description"),
            Keywords: meta("keywords"),
            Creator: meta(`${PROFILE_META_PREFIX}creator`),
            Producer: meta(`${PROFILE_META_PREFIX}producer`),
            Company: meta(`${PROFILE_META_PREFIX}company`),
            Revision: meta(`${PROFILE_META_PREFIX}revision`),
        };
        const profileDates: (Date | undefined)[] = [];

        for (const value of [meta(`${PROFILE_META_PREFIX}creation-date`), meta(`${PROFILE_META_PREFIX}modification-date`)]) {
            if (!value) {
                profileDates.push(undefined);
                continue;
            }

            const date = new Date(value);

            if (!ISO_DATE.test(value) || Number.isNaN(date.getTime())) {
                return { kind: "invalid", message: `Cannot write the PDF dates: ${JSON.stringify(value)} is not a UTC date such as 2026-11-19T12:34:56.000Z (Date.prototype.toISOString()).` };
            }

            // PDF dates are to the second (D:YYYYMMDDHHmmSSZ), as in the other renderers.
            profileDates.push(new Date(Math.floor(date.getTime() / 1000) * 1000));
        }

        const [created, modified] = profileDates;
        // A date alone is both, as krilla (one date) writes it in the WASM renderer.
        const dates = created || modified ? { CreationDate: created ?? modified, ModDate: modified ?? created } : {};

        properties = {
            ...(title ? { Title: textContent(title).trim().replace(/\s+/g, " ") } : {}),
            // `as`: ISO 32000-1 14.3.3 allows other keys (Company, Revision) in the Info dictionary; PDFKit writes them, its types list the standard ones.
            ...(Object.fromEntries(Object.entries(text).filter(([, value]) => value)) as PDFKit.DocumentInfo),
            ...dates,
        };
    }

    const doc = createDocument(size, properties);

    const warnings = new Set<string>();
    const missing = new Map<string, { objects: Set<string>; used: string | undefined }>();
    const fontStyle = head && children(head).find(element => element.tagName === "style" && attribute(element, "id", "") === "pdflapas-fonts");
    const embedded = fontStyle ? withEmbeddedFaces(textContent(fontStyle), faces) : { kind: "faces" as const, faces };

    if (embedded.kind === "invalid") {
        return embedded;
    }

    const drawn = embedded.faces;
    const shaper = createShaper(drawn);
    const componentElements: Element[] = [];

    for (const slide of slides) {
        for (const element of children(slide)) {
            if (hasClass(element, "slide-component")) {
                componentElements.push(element);
            }
        }
    }

    let components: ComponentLists = { kind: "none" };

    // Which markup is boxes does not depend on the size they are laid out in.
    if (componentElements.some(element => componentBoxes(element, { width: 0, height: 0 }).kind === "layout")) {
        const laidOut = await layOut({ html, pageSize });

        if (laidOut.kind === "unavailable") {
            components = laidOut;
        } else {
            const read = readComponentDisplayList(laidOut.json);

            // The WASM module this package was built with writes what it reads: anything else is a mismatched install.
            if (read.kind === "invalid") {
                return { kind: "invalid", message: `@pdflapas/wasm returned a component display list @pdflapas/pdfkit cannot read (${read.reason}); install the versions released together` };
            }

            if (read.list.components.length !== componentElements.length) {
                return { kind: "invalid", message: `@pdflapas/wasm laid out ${read.list.components.length} components, the document has ${componentElements.length}` };
            }

            const byElement = new Map<Element, DisplayListComponent>();
            const listFaces: ListFace[] = [];

            for (const [index, element] of componentElements.entries()) {
                byElement.set(element, read.list.components[index]!);
            }

            // A face PDFKit dropped (one without outlines) has no match: its runs are reported.
            for (const listFace of read.list.faces) {
                const face = drawn.find(({ source }) => (listFace.kind === "file" ? source.kind === "file" && source.file === listFace.file && source.index === listFace.index : source.kind === "embedded" && source.font === listFace.font));

                listFaces.push(face ? { kind: "face", face } : { kind: "none", family: listFace.family });
            }

            components = { kind: "lists", components: byElement, faces: listFaces };
        }
    }

    const registered = new Set<string>();
    const pictures = new Map<string, Picture>();
    const effects = new Effects();
    const budget: RenderBudget = { decorationPieces: 0, svgPoints: 0, svgElements: 0 };
    const numbers = slides.map((slide, index) => Number(SLIDE_ID.exec(attribute(slide, "id", ""))?.[1] ?? index + 1));
    const paged = new Set(numbers);

    for (const element of descendants(slides)) {
        const target = attribute(element, "data-slide", "");

        if (hasAttribute(element, "data-slide") && !numbers.includes(Number(target))) {
            warnings.add(`a link to slide ${target}, which has no page, is not drawn`);
        }
    }

    for (const [index, slide] of slides.entries()) {
        const number = numbers[index] ?? index + 1;

        doc.addPage({ size, margin: 0 });
        doc.addNamedDestination(`slide-${number}`);
        doc.scale(POINTS_PER_INCH / CSS_PX_PER_INCH);
        const report = (what: string) => warnings.add(`slide ${number}: ${what}`);

        const drawn = drawSlide(
            slide,
            {
                report,
                components,
                paint: object => ({
                    doc,
                    shaper,
                    registered,
                    pictures,
                    effects,
                    budget,
                    slides: paged,
                    rasters,
                    report,
                    missingFace: (face, chain) => {
                        // The family the text was drawn in: the chain's first face, the first fallback family the caller supplied.
                        const entry = missing.get(face) ?? { objects: new Set<string>(), used: chain.faces[0]?.font.familyName ?? undefined };

                        entry.objects.add(`slide ${number} '${object}'`);
                        missing.set(face, entry);
                    },
                }),
            },
            { width: pageSize.width * CSS_PX_PER_INCH, height: pageSize.height * CSS_PX_PER_INCH },
        );

        if (drawn.kind === "invalid") {
            return drawn;
        }
    }

    return {
        kind: "pdf",
        pdf: await finish(doc),
        warnings: [...warnings],
        missingFonts: [...missing].map(([face, { objects, used }]) => ({ face, objects: [...objects].sort(), ...(used ? { usedFace: used } : {}) })),
    };
}

/** A PDFKit document with no page yet and the Info dictionary of `properties`. */
function createDocument(size: number[], properties: PDFKit.DocumentInfo): PDFKit.PDFDocument {
    const info = { Creator: PDF_PRODUCER, Producer: PDF_PRODUCER, ...properties };
    const doc = new PDFDocument({
        autoFirstPage: false,
        size,
        margin: 0,
        // `as`: PDFKit 0.20 takes `font: null` to skip its default Helvetica, a standard font its browser build does not
        // ship (every face here comes from the caller); @types/pdfkit 0.17 predates it.
        font: null as unknown as string,
        info: { CreationDate: FIXED_DATE, ...info },
    });

    // Without a date of the deck's the Info dictionary has none: PDFKit writes the enumerable entries of `doc.info`,
    // and still reads CreationDate for its XMP packet (unwritten in PDF 1.3), so the date stays, hidden from the loop.
    if (!info.CreationDate) {
        Object.defineProperty(doc.info, "CreationDate", { value: FIXED_DATE, enumerable: false });
    }

    embedImagesInOrder(doc);

    return doc;
}

/** Ends `doc` and returns the PDF bytes PDFKit streams out. */
async function finish(doc: PDFKit.PDFDocument): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    const done = new Promise<void>((resolve, reject) => {
        doc.on("data", (chunk: Uint8Array) => chunks.push(chunk));
        doc.on("end", () => resolve());
        doc.on("error", reject);
    });

    doc.end();
    await done;
    let byteLength = 0;

    for (const chunk of chunks) {
        byteLength += chunk.byteLength;
    }

    const pdf = new Uint8Array(byteLength);
    let offset = 0;

    for (const chunk of chunks) {
        pdf.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return pdf;
}

/**
 * A paginated (not profile) HTML document (docs/BACKENDS.md "Paginated HTML documents"): laid out into pages by
 * @pdflapas/wasm, as its render() lays them out, and each page drawn from the display list. The fonts its loader
 * loads are drawn as PDFKit draws any face: parsed with fontkit and embedded as subsets.
 */
export async function renderDocument(document: HtmlPresentationDocument, options: DocumentRenderOptions, faces: readonly Face[], layOutDocument: DocumentLayout, rasters: RasterCache = { entries: new Map(), bytes: 0 }): Promise<RenderResult | Invalid> {
    const { loadResource } = options;
    // The bytes the loader returns, by URL: what a resource face names.
    const loaded = new Map<string, Uint8Array>();
    const laidOut = await layOutDocument(
        document,
        typeof loadResource !== "function"
            ? options
            : {
                  ...options,
                  loadResource: async (url, kind) => {
                      const bytes = await loadResource(url, kind);

                      if (bytes instanceof Uint8Array) {
                          // A copy, as the renderer keeps one: the caller may reuse its buffer.
                          loaded.set(url, bytes.slice());
                      }

                      return bytes;
                  },
              },
    );

    if (laidOut.kind === "unavailable") {
        return { kind: "invalid", message: "The PDFKit renderer draws a paginated (not profile) HTML document as @pdflapas/wasm lays it out: install @pdflapas/wasm" };
    }

    const read = readDocumentDisplayList(laidOut.json);

    // The WASM module this package was built with writes what it reads: anything else is a mismatched install.
    if (read.kind === "invalid") {
        return { kind: "invalid", message: `@pdflapas/wasm returned a document display list @pdflapas/pdfkit cannot read (${read.reason}); install the versions released together` };
    }

    const { list } = read;
    const listFaces: ListFace[] = [];
    const resourceFaces = new Map<string, readonly Face[]>();
    const warnings = new Set(laidOut.warnings);

    for (const listFace of list.faces) {
        let face: Face | undefined;

        if (listFace.kind === "resource") {
            let parsed = resourceFaces.get(listFace.url);

            if (parsed === undefined) {
                const resource = parseFonts([loaded.get(listFace.url) ?? new Uint8Array()]);

                // A face PDFKit cannot draw (a bitmap colour font): its runs are reported.
                parsed = resource.kind === "faces" ? resource.faces.map((each, index) => ({ ...each, key: `R${resourceFaces.size}_${index}` })) : [];

                resourceFaces.set(listFace.url, parsed);
            }

            face = parsed.find(({ source }) => source.kind === "file" && source.index === listFace.index);
        } else {
            face = faces.find(({ source }) => listFace.kind === "file" && source.kind === "file" && source.file === listFace.file && source.index === listFace.index);
        }

        listFaces.push(face ? { kind: "face", face } : { kind: "none", family: listFace.family });
    }

    const doc = createDocument([0, 0], list.title === undefined ? {} : { Title: list.title });
    const paint: Paint = {
        doc,
        shaper: createShaper(faces),
        report: what => warnings.add(what),
        missingFace: () => undefined,
        opacity: 1,
        registered: new Set(),
        pictures: new Map(),
        effects: new Effects(),
        budget: { decorationPieces: 0, svgPoints: 0, svgElements: 0 },
        slides: new Set(),
        rasters,
    };
    const destinations = new Map<number, Set<number>>();

    for (const page of list.pages) {
        for (const { target } of page.links) {
            if (target.kind === "page") {
                destinations.set(target.page, (destinations.get(target.page) ?? new Set()).add(target.top));
            }
        }
    }

    for (const [index, page] of list.pages.entries()) {
        const scale = POINTS_PER_INCH / CSS_PX_PER_INCH;

        doc.addPage({ size: [page.width * scale, page.height * scale], margin: 0 });
        for (const top of destinations.get(index) ?? []) {
            doc.addNamedDestination(`page-${index}-${top}`, "XYZ", null, top * scale, null);
        }

        doc.scale(scale);
        const drawn = drawOps(paint, page.ops, listFaces);

        if (drawn.kind === "invalid") {
            return drawn;
        }

        for (const { x, y, width, height, target, tooltip } of page.links) {
            // `new String`: PDFKit writes a JavaScript string in a dictionary as a name, a String object as a string.
            const options = tooltip === undefined ? {} : { Contents: new String(tooltip) as unknown as string };

            if (target.kind === "uri") {
                doc.link(x, y, width, height, target.uri, options);
            } else {
                doc.goTo(x, y, width, height, `page-${target.page}-${target.top}`, options);
            }
        }
    }

    return { kind: "pdf", pdf: await finish(doc), warnings: [...warnings], missingFonts: [...laidOut.missingFonts] };
}
