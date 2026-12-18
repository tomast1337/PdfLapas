import { type HtmlScan, scanHtml } from "./htmlScan";
import type { HtmlPresentationDocument } from "./renderer";
import { inches } from "./units";

/** The PdfLapas HTML profile version (docs/HTML_PROFILE.md) a document follows, in `<meta name="pdflapas-profile">`. */
export const HTML_PROFILE_VERSION = 2;
/** `PageSize.name` of a document whose `<meta name="pdflapas-page-size">` names none. */
export const CUSTOM_PAGE_SIZE_NAME = "Custom";

/** The prefix of the profile's `<meta>` names (`pdflapas-profile`, `pdflapas-page-size`, ...). */
export const PROFILE_META_PREFIX = "pdflapas-";
const PROFILE_META = `<meta name="${PROFILE_META_PREFIX}profile" content="${HTML_PROFILE_VERSION}">`;
/** An `@page` rule's start, tried at each `@page` in turn (sticky). */
const PAGE_RULE_START = /@page\s*\{/y;
/** The size in a rule's body; no `:` in the numbers, so a run of `size:size:...` is not rescanned from each one. */
const PAGE_SIZE = /\bsize:\s*([^\s;}:]+)in\s+([^\s;}:]+)in\s*[;}]/;
const CSS_COMMENT = /\/\*[\s\S]*?\*\//g;

/**
 * Whether a renderer reads `html` as a profile document rather than as any HTML document to paginate: whether it
 * mentions `pdflapas-profile`, the name of the profile's version `<meta>`. A document that mentions it elsewhere is
 * read as a profile document, and its error says what is missing.
 */
// shortcut: a substring test, not a parse, so a deck render scans nothing more; scan the <meta> elements if a document
// ever needs that name in its text.
export function isProfileDocument(html: string): boolean {
    return html.includes(`${PROFILE_META_PREFIX}profile`);
}

/** The `content` of a `<meta>`; none when there is no such `<meta>` or it has no `content`. */
export type MetaContent = { kind: "content"; content: string } | { kind: "none" };

/** The `content` of the first `<meta name="<name>">`. */
function metaContent(scan: HtmlScan, name: string): MetaContent {
    const content = scan.metas.find(attributes => attributes.get("name") === name)?.get("content");

    return content === undefined ? { kind: "none" } : { kind: "content", content };
}

/**
 * The renderer input for a complete profile document: checks the version and reads the page size from the
 * `@page` rule, with the name `<meta name="pdflapas-page-size">` gives. Fills nothing: a producer completes its own
 * defaults first (PptxGenJS: `pptxHtmlDocument`). Throws when `html` is empty, has no
 * `<meta name="pdflapas-profile" content="2">`, is of another version or has no `@page { size: <w>in <h>in }`.
 */
export function htmlDocument(html: string): HtmlPresentationDocument {
    if (typeof html !== "string" || !html.trim()) {
        throw new Error(`invalid PdfLapas HTML: expected a non-empty HTML string, got ${typeof html === "string" ? "an empty string" : typeof html}`);
    }

    const scan = scanHtml(html);

    checkProfileVersion(metaContent(scan, `${PROFILE_META_PREFIX}profile`));
    // The size of the first `@page` rule in the document's `<style>` elements, outside CSS comments.
    // Each rule's body is cut at its first `}` and searched once, so `@page{` repeated without one is not rescanned
    // from every start (#1023).
    let match: RegExpExecArray | null = null;

    for (const css of scan.styles) {
        const text = css.replace(CSS_COMMENT, "");
        let at = text.indexOf("@page");

        while (!match && at >= 0) {
            PAGE_RULE_START.lastIndex = at;
            if (!PAGE_RULE_START.test(text)) {
                at = text.indexOf("@page", at + 1);
                continue;
            }

            const close = text.indexOf("}", at);

            match = PAGE_SIZE.exec(close < 0 ? text.slice(at) : text.slice(at, close + 1));
            // A later `@page` before this rule's `}`, or with no `}` after it, has only a part of this body to search.
            at = close < 0 ? -1 : text.indexOf("@page", close + 1);
        }

        if (match) {
            break;
        }
    }

    const width = Number(match?.[1]);
    const height = Number(match?.[2]);

    if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) {
        throw new Error("invalid PdfLapas HTML: the stylesheet's @page rule has no 'size: <width>in <height>in'; write the page size in inches, as <style>@page { size: 10in 5.625in; margin: 0 }</style> in <head>");
    }

    const pageSizeName = metaContent(scan, `${PROFILE_META_PREFIX}page-size`);

    return { html, pageSize: { width: inches(width), height: inches(height), name: pageSizeName.kind === "content" ? pageSizeName.content : CUSTOM_PAGE_SIZE_NAME } };
}

/**
 * Checks the profile version a document declares, `version` being the `content` of its
 * `<meta name="pdflapas-profile">` as the caller's parser reads it. Throws when the document declares no profile
 * version, or another one than `HTML_PROFILE_VERSION`.
 */
export function checkProfileVersion(version: MetaContent): void {
    if (version.kind === "none") {
        throw new Error(`invalid PdfLapas HTML: not a PdfLapas profile document: add ${PROFILE_META} to <head>. Every renderer prints any other HTML through renderer.render({ html, pageSize }).`);
    }

    if (version.content !== String(HTML_PROFILE_VERSION)) {
        throw new Error(`invalid PdfLapas HTML: profile version '${version.content}' in <meta name="${PROFILE_META_PREFIX}profile"> is not supported (this library reads ${PROFILE_META})`);
    }
}
