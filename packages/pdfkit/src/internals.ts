// The PDFKit internals the renderer needs past its public API: the current transform, the page's content stream and
// resources (to move drawn content under an effect, or into a transparency group), objects built by hand (an effect's
// raw mask, a form XObject), and the current font's glyph encoding (to write a line's runs as one text object). pdfkit
// is pinned to an exact version in package.json, so these fields cannot move under the renderer.
import { apply, invert, type Matrix } from "./path";

/** Decimals of the transform a form XObject starts with, as PDFKit writes numbers. */
const FORM_DIGITS = 6;

type PdfReference = {
    write(data: Uint8Array): void;
    end(data?: Uint8Array): void;
};

/** A glyph's place from fontkit's layout, in thousandths of an em, as PDFKit's font `encode` returns it. */
type GlyphPosition = {
    readonly xAdvance: number;
    readonly xOffset: number;
    readonly yOffset: number;
    readonly advanceWidth: number;
};

/** One PDFKit font of the document (an EmbeddedFont). */
export type PdfkitFont = {
    readonly id: string;
    ref(): unknown;
    encode(text: string, features: Record<string, boolean>): [string[], GlyphPosition[]];
    /** What `encode` does per glyph, for glyphs shaped elsewhere (a component display list): the subset's glyph id, its width in thousandths of an em, and its text for ToUnicode. */
    readonly subset: { includeGlyph(id: number): number };
    readonly widths: (number | undefined)[];
    readonly unicode: (readonly number[] | undefined)[];
    /** Thousandths of an em per font unit. */
    readonly scale: number;
    /** The ascent and descent its PDF font descriptor holds, in thousandths of an em (fontkit's hhea ones). */
    ascender: number;
    descender: number;
};

type PdfkitInternals = {
    readonly _ctm: number[];
    /** The current font (PDFKit's EmbeddedFont): `encode` adds the glyphs to its subset and ToUnicode map, and returns their hex codes. */
    readonly _font: PdfkitFont;
    /** The document's fonts by the name `font()` was given and by PostScript name; `font()` returns the one cached under its name. */
    readonly _fontFamilies: Record<string, PdfkitFont | undefined>;
    /** Fonts opened so far: the next one is `F${count + 1}`. */
    _fontCount: number;
    readonly _fontSize: number;
    readonly page: {
        readonly width: number;
        readonly height: number;
        readonly fonts: Record<string, unknown>;
        readonly content: { readonly buffer: Uint8Array[] };
        readonly resources: PdfReference;
        readonly xobjects: Record<string, unknown>;
        readonly ext_gstates: Record<string, unknown>;
    };
    ref(data: Record<string, unknown>): PdfReference;
    addContent(data: string): void;
};

export function internals(doc: PDFKit.PDFDocument): PdfkitInternals {
    return doc as unknown as PdfkitInternals; // `as`: the fields above exist on every PDFKit 0.20 document
}

export function currentTransform(doc: PDFKit.PDFDocument): Matrix {
    const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = internals(doc)._ctm;

    return [a, b, c, d, e, f];
}

/**
 * A form XObject of `drawn`, page content written while the transform was `ctm`, to be painted in the page's default
 * space: it starts by setting `ctm` again, so the patterns PDFKit places in default space (its gradients) stay where
 * they were drawn, as they would not in a form painted in user space. It shares the page's resources.
 */
function contentForm(doc: PDFKit.PDFDocument, drawn: readonly Uint8Array[], ctm: Matrix, group: Record<string, unknown>): PdfReference {
    const pdf = internals(doc);
    const form = pdf.ref({ Type: "XObject", Subtype: "Form", BBox: [0, 0, pdf.page.width, pdf.page.height], Group: group, Resources: pdf.page.resources });

    form.write(new TextEncoder().encode(`${ctm.map(value => Number(value.toFixed(FORM_DIGITS))).join(" ")} cm\n`));
    for (const chunk of drawn) {
        form.write(chunk);
    }

    form.end();

    return form;
}

/**
 * Runs `draw` into a transparency group painted with `opacity`, so overlapping fills and strokes inside fade as one
 * (SVG's and CSS's `opacity`; pdf-core's `push_opacity`), or into one at any opacity with `always`, for a soft mask to
 * apply to as a whole. The drawn content moves out of the page into a form XObject.
 */
export function opacityGroup(doc: PDFKit.PDFDocument, opacity: number, draw: () => void, group: "when-faded" | "always" = "when-faded"): void {
    if (opacity >= 1 && group === "when-faded") {
        draw();

        return;
    }

    const pdf = internals(doc);
    const content = pdf.page.content.buffer;
    const start = content.length;
    const ctm = currentTransform(doc);

    draw();
    const drawn = content.splice(start);
    const inverse = invert(ctm);

    // Nothing drawn, or a degenerate transform that shows nothing.
    if (!drawn.length || inverse.kind === "singular") {
        return;
    }

    const form = contentForm(doc, drawn, ctm, { Type: "Group", S: "Transparency" });
    // Names only grow on a page, so the count names a new one.
    const name = `FG${Object.keys(pdf.page.xobjects).length + 1}`;

    pdf.page.xobjects[name] = form;
    doc.save();
    doc.transform(...inverse.matrix);
    // A group XObject is painted with the fill alpha (ISO 32000-1 11.6.4.4).
    doc.fillOpacity(opacity);
    pdf.addContent(`/${name} Do`);
    doc.restore();
}

/**
 * Draws `draw` as the soft mask of what is painted next in this graphics state (SVG's `<mask>`): its luminance, or
 * its alpha, over a black backdrop, so where it draws nothing hides. The mask is drawn in the current user space.
 */
export function softMask(doc: PDFKit.PDFDocument, kind: "luminance" | "alpha", draw: () => void): void {
    const pdf = internals(doc);
    const content = pdf.page.content.buffer;
    const start = content.length;
    const ctm = currentTransform(doc);

    doc.save();
    draw();
    doc.restore();
    const drawn = content.splice(start);
    const inverse = invert(ctm);

    // A degenerate transform shows nothing to mask.
    if (inverse.kind === "singular") {
        return;
    }

    const form = contentForm(doc, drawn, ctm, { Type: "Group", S: "Transparency", CS: "DeviceRGB" });
    const state = pdf.ref({ Type: "ExtGState", SMask: { Type: "Mask", S: kind === "luminance" ? "Luminosity" : "Alpha", G: form } });

    state.end();
    // Names only grow on a page, so the count names a new one.
    const name = `SM${Object.keys(pdf.page.ext_gstates).length + 1}`;

    pdf.page.ext_gstates[name] = state;
    // A soft mask is placed by the transform when it is set, and q/Q would drop it again: the default space is set by
    // transforms, then the user space back.
    doc.transform(...inverse.matrix);
    pdf.addContent(`/${name} gs`);
    doc.transform(...ctm);
}

/** The part of a PDFKit image the ordering below wraps: a PNG keeps its png-js decoder in `image`, a JPEG has none. */
type OpenedImage = { image?: { decodePixels?: (use: (pixels: Uint8Array) => void) => void } };

/**
 * Makes `doc` write its pictures' objects in drawing order (#424). PDFKit embeds a PNG with an alpha channel, indexed
 * transparency or interlacing in the callback of an asynchronous inflate, and creates the soft mask's object and
 * writes the image there, so object numbers and offsets followed whichever inflate ended first. The inflates still run
 * concurrently; only their callbacks wait for those of the pictures drawn before. A failing callback fails the render.
 */
export function embedImagesInOrder(doc: PDFKit.PDFDocument): void {
    // `as`: openImage(src) is PDFKit 0.20's image loader (doc.image calls it), missing from @types/pdfkit 0.17.
    const pdf = doc as unknown as { openImage(src: unknown): OpenedImage };
    const open = pdf.openImage.bind(doc);
    let previous = Promise.resolve();

    pdf.openImage = src => {
        const opened = open(src);
        const png = opened.image;
        const decode = png?.decodePixels?.bind(png);

        if (png && decode) {
            png.decodePixels = use => {
                const pixels = new Promise<Uint8Array>(resolve => decode(resolve));
                const before = previous;

                previous = (async () => {
                    await before;
                    try {
                        use(await pixels);
                    } catch (error) {
                        doc.emit("error", error);
                    }
                })();
            };
        }

        return opened;
    };
}
