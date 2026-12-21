/**
 * The schemes a link in the PDF may open, in every renderer. PptxGenJS writes any `url` into the slide relationships;
 * a PDF link that runs `javascript:` or opens `file:` is a hazard in a shared document, so other schemes are refused.
 * crates/pdf-core/src/link.rs applies the same rule.
 */
export const LINK_URL_SCHEME = /^(?:https?|mailto):/i;

/** `ok` when `href` is an http, https or mailto URL, else `invalid` with the renderer's error; `where` names the object holding the link. */
export function linkUrlCheck(href: string, where: string): { readonly kind: "ok" } | { readonly kind: "invalid"; readonly message: string } {
    if (!LINK_URL_SCHEME.test(href)) {
        return { kind: "invalid", message: `Cannot link ${where} to '${href}': a link must be an http:, https: or mailto: URL, or a slide link (PdfLapas HTML profile)` };
    }

    return { kind: "ok" };
}
