import { MAX_ELEMENT_DEPTH } from "./elementDepth";

/**
 * What the profile reader needs from a document: the attributes of each `<meta>` and the text of each `<style>`, in
 * document order. A tokenizer-level scan after the HTML standard (13.2.5): it skips comments, `<!...>` and `<?...>`
 * bogus comments, CDATA sections in `<svg>` and `<math>`, and the text of raw-text elements (`<script>`, `<style>`,
 * `<textarea>`, ...), so markup inside those is not read as a tag. It builds no tree; the renderers validate the document.
 */
export type HtmlScan = {
    readonly metas: ReadonlyArray<ReadonlyMap<string, string>>;
    readonly styles: readonly string[];
};

/** Elements whose content is text up to their end tag (raw text and escapable raw text, with scripting enabled). */
const RAW_TEXT_ELEMENTS: readonly string[] = Object.freeze(["iframe", "noembed", "noframes", "noscript", "script", "style", "textarea", "title", "xmp"]);
/** Foreign content, where `<![CDATA[` opens a CDATA section and `<style>` and `<script>` hold markup. */
const FOREIGN_ELEMENTS: ReadonlySet<string> = new Set(["math", "svg"]);
// The sticky (y) and global (g) patterns below are shared: every use sets `lastIndex` first.
/** The end tag that closes each raw-text element. */
const RAW_TEXT_END: ReadonlyMap<string, RegExp> = new Map(RAW_TEXT_ELEMENTS.map(name => [name, new RegExp(`</${name}(?=[\\t\\n\\f\\r />]|$)`, "gi")]));
const COMMENT_END = /--!?>/g;
const TAG_NAME = /[a-z][^\t\n\f\r />]*/iy;
/**
 * One attribute, or the tag's `>` (group 1), after the whitespace and `/` before it. A name may start with `=`; a quoted
 * value runs to its closing quote (or the end), an unquoted one to whitespace or `>`. No match: the input ended.
 */
const ATTRIBUTE = /[\t\n\f\r /]*(?:(>)|([^\t\n\f\r />][^\t\n\f\r />=]*)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"?|'([^']*)'?|([^\t\n\f\r >]*)))?)/y;
// shortcut: decodes numeric character references, the five XML named ones and `&nbsp;`, which is what profile writers
// emit (the WASM reader accepts the same); other named references stay as written. Use a full entity table when a
// producer needs one.
const CHARACTER_REFERENCE = /&(?:#(\d+);?|#x([\da-f]+);?|(amp|lt|gt|quot|apos|nbsp);)/gi;
const NAMED_REFERENCES: Readonly<Record<string, string>> = Object.freeze({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" });
const MAX_CODE_POINT = 0x10ffff;
const SURROGATES = { first: 0xd800, last: 0xdfff } as const;
const REPLACEMENT_CHARACTER = "�";
const CDATA_OPEN = "<![CDATA[";
const CDATA_CLOSE = "]]>";

/** `text` with its character references decoded. */
function decodeReferences(text: string): string {
    if (!text.includes("&")) {
        return text;
    }

    return text.replace(CHARACTER_REFERENCE, (_, decimal: string | undefined, hex: string | undefined, referenceName: string | undefined) => {
        if (referenceName) {
            return NAMED_REFERENCES[referenceName.toLowerCase()] ?? `&${referenceName};`;
        }

        const codePoint = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex ?? "", 16);
        const surrogate = codePoint >= SURROGATES.first && codePoint <= SURROGATES.last;

        return codePoint > 0 && codePoint <= MAX_CODE_POINT && !surrogate ? String.fromCodePoint(codePoint) : REPLACEMENT_CHARACTER;
    });
}

/** The index after the next `text` from `start`, or the end of `html`. */
function after(html: string, text: string, start: number): number {
    const index = html.indexOf(text, start);

    return index < 0 ? html.length : index + text.length;
}

/** Where `pattern` next matches from `start`, or none up to the end of `html`. */
function nextMatch(html: string, pattern: RegExp, start: number): { kind: "match"; match: RegExpExecArray } | { kind: "none" } {
    pattern.lastIndex = start;
    const match = pattern.exec(html);

    return match ? { kind: "match", match } : { kind: "none" };
}

export function scanHtml(html: string): HtmlScan {
    const metas: Array<ReadonlyMap<string, string>> = [];
    const styles: string[] = [];
    let foreignDepth = 0;
    let at = 0;

    while (at < html.length) {
        const open = html.indexOf("<", at);

        if (open < 0) {
            break;
        }

        if (html.startsWith("<!--", open)) {
            // A comment ends at "-->" or "--!>"; searching from its "--" also ends "<!-->" and "<!--->".
            const end = nextMatch(html, COMMENT_END, open + 2);

            at = end.kind === "match" ? COMMENT_END.lastIndex : html.length;
            continue;
        }

        if (foreignDepth > 0 && html.startsWith(CDATA_OPEN, open)) {
            at = after(html, CDATA_CLOSE, open + CDATA_OPEN.length);
            continue;
        }

        if (html.startsWith("<!", open) || html.startsWith("<?", open)) {
            at = after(html, ">", open + 2);
            continue;
        }

        const closing = html.charAt(open + 1) === "/";
        const tagName = nextMatch(html, TAG_NAME, open + (closing ? 2 : 1));

        if (tagName.kind === "none") {
            at = open + 1;
            continue;
        }

        const name = tagName.match[0].toLowerCase();
        const attributes = name === "meta" && !closing ? new Map<string, string>() : undefined;
        // Read the tag's attributes from just after its name to its `>`, into `attributes` for a `<meta>` (the first of
        // repeated names wins, as in HTML), and whether the tag ends with `/>`. An unclosed tag runs to the end of `html`.
        let end = html.length;
        let selfClosing = false;

        ATTRIBUTE.lastIndex = TAG_NAME.lastIndex;
        for (let match = ATTRIBUTE.exec(html); match; match = ATTRIBUTE.exec(html)) {
            if (match[1]) {
                end = ATTRIBUTE.lastIndex;
                selfClosing = match[0].endsWith("/>");
                break;
            }

            const attributeName = match[2]?.toLowerCase();

            if (attributes && attributeName !== undefined && !attributes.has(attributeName)) {
                attributes.set(attributeName, decodeReferences(match[3] ?? match[4] ?? match[5] ?? ""));
            }
        }

        at = end;
        if (attributes) {
            metas.push(attributes);
        }

        if (FOREIGN_ELEMENTS.has(name) && !selfClosing) {
            foreignDepth = Math.max(0, foreignDepth + (closing ? -1 : 1));
        }

        const rawTextEnd = closing || foreignDepth > 0 ? undefined : RAW_TEXT_END.get(name);

        if (!rawTextEnd) {
            continue;
        }

        const textEndMatch = nextMatch(html, rawTextEnd, at);
        const textEnd = textEndMatch.kind === "match" ? textEndMatch.match.index : html.length;

        if (name === "style") {
            styles.push(html.slice(at, textEnd));
        }

        at = textEnd;
    }

    return { metas, styles };
}

/** Text in a document, its character references decoded. */
export type HtmlText = { readonly kind: "text"; readonly text: string };

/** An element: its lowercase name, its attributes in source order (lowercase names, values decoded) and its content. */
export type HtmlElement = { readonly kind: "element"; readonly name: string; readonly attributes: ReadonlyMap<string, string>; readonly children: readonly HtmlNode[] };

export type HtmlNode = HtmlElement | HtmlText;

/** The top-level nodes of a document, or why it is not markup a profile reader accepts. */
export type HtmlTree = { readonly kind: "tree"; readonly children: readonly HtmlNode[] } | { readonly kind: "invalid"; readonly problem: string };

/** HTML elements without content or end tag. */
const VOID_ELEMENTS: ReadonlySet<string> = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
/** Raw-text elements whose text still has character references (escapable raw text). */
const ESCAPABLE_RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set(["textarea", "title"]);

/**
 * The element tree of a document, read as strictly as the WASM reader reads a profile document
 * (`crates/pdf-core/src/profile/dom.rs`): every element is closed by its own end tag, `/>` ends only void and SVG
 * elements, and elements nest at most MAX_ELEMENT_DEPTH deep. Comments, the doctype and `<?...>` are skipped; a
 * repeated attribute keeps its first value, as in HTML. Built with an explicit stack, so deep input cannot overflow the
 * call stack. `invalid` names the problem and, for malformed markup, its offset in UTF-16 code units.
 */
export function readHtmlTree(html: string): HtmlTree {
    type OpenElement = { readonly name: string; readonly children: HtmlNode[] };
    const root: OpenElement = { name: "", children: [] };
    const open: OpenElement[] = [root];
    const malformed = (offset: number, problem: string): HtmlTree => ({ kind: "invalid", problem: `malformed HTML at offset ${offset}: ${problem}` });
    let text = "";
    let foreignDepth = 0;
    let at = 0;

    for (;;) {
        const tag = html.indexOf("<", at);

        text += html.slice(at, tag < 0 ? html.length : tag);
        if (tag < 0) {
            break;
        }

        if (html.startsWith("<!--", tag)) {
            const end = nextMatch(html, COMMENT_END, tag + 2);

            if (end.kind === "none") {
                return malformed(tag, "the comment is not closed");
            }

            at = COMMENT_END.lastIndex;
            continue;
        }

        const parent = open[open.length - 1] ?? root;

        if (foreignDepth > 0 && html.startsWith(CDATA_OPEN, tag)) {
            const end = html.indexOf(CDATA_CLOSE, tag + CDATA_OPEN.length);

            if (end < 0) {
                return malformed(tag, "the CDATA section is not closed");
            }

            if (text) {
                parent.children.push({ kind: "text", text: decodeReferences(text) });
                text = "";
            }

            // A CDATA section's text is literal: no character references.
            parent.children.push({ kind: "text", text: html.slice(tag + CDATA_OPEN.length, end) });
            at = end + CDATA_CLOSE.length;
            continue;
        }

        if (html.startsWith("<!", tag) || html.startsWith("<?", tag)) {
            const end = html.indexOf(">", tag + 2);

            if (end < 0) {
                return malformed(tag, `'${html.slice(tag, tag + 2)}' is not closed by '>'`);
            }

            at = end + 1;
            continue;
        }

        const closing = html.charAt(tag + 1) === "/";
        const tagName = nextMatch(html, TAG_NAME, tag + (closing ? 2 : 1));

        if (tagName.kind === "none") {
            text += "<";
            at = tag + 1;
            continue;
        }

        const name = tagName.match[0].toLowerCase();
        const attributes = new Map<string, string>();
        let end = -1;
        let selfClosing = false;

        ATTRIBUTE.lastIndex = TAG_NAME.lastIndex;
        for (let match = ATTRIBUTE.exec(html); match; match = ATTRIBUTE.exec(html)) {
            if (match[1]) {
                end = ATTRIBUTE.lastIndex;
                selfClosing = match[0].endsWith("/>");
                break;
            }

            const attributeName = match[2]?.toLowerCase();

            if (attributeName !== undefined && !attributes.has(attributeName)) {
                attributes.set(attributeName, decodeReferences(match[3] ?? match[4] ?? match[5] ?? ""));
            }
        }

        if (end < 0) {
            return malformed(tag, `<${closing ? "/" : ""}${name}> is not closed by '>'`);
        }

        if (text) {
            parent.children.push({ kind: "text", text: decodeReferences(text) });
            text = "";
        }

        at = end;
        if (closing) {
            const element = open.pop();

            if (element === undefined || element === root) {
                return malformed(tag, `</${name}> closes nothing`);
            }

            if (element.name !== name) {
                return malformed(tag, `</${name}> closes <${element.name}>`);
            }

            if (FOREIGN_ELEMENTS.has(name)) {
                foreignDepth = Math.max(0, foreignDepth - 1);
            }

            continue;
        }

        // `open` holds the root as well: its length is the new element's depth.
        if (open.length > MAX_ELEMENT_DEPTH) {
            return { kind: "invalid", problem: `elements nest deeper than ${MAX_ELEMENT_DEPTH} levels (toHtml() nests about a dozen)` };
        }

        const element: OpenElement = { name, children: [] };

        parent.children.push({ kind: "element", name, attributes, children: element.children });
        if (VOID_ELEMENTS.has(name)) {
            continue;
        }

        if (selfClosing) {
            if (foreignDepth > 0 || FOREIGN_ELEMENTS.has(name)) {
                continue;
            }

            return malformed(tag, `<${name}/>: only void and SVG elements may close themselves`);
        }

        const rawTextEnd = foreignDepth > 0 ? undefined : RAW_TEXT_END.get(name);

        if (rawTextEnd) {
            const textEnd = nextMatch(html, rawTextEnd, at);

            if (textEnd.kind === "none") {
                return malformed(tag, `<${name}> is not closed`);
            }

            const raw = html.slice(at, textEnd.match.index);

            if (raw) {
                element.children.push({ kind: "text", text: ESCAPABLE_RAW_TEXT_ELEMENTS.has(name) ? decodeReferences(raw) : raw });
            }

            at = textEnd.match.index;
        } else if (FOREIGN_ELEMENTS.has(name)) {
            foreignDepth++;
        }

        open.push(element);
    }

    const unclosed = open[open.length - 1];

    if (unclosed !== undefined && unclosed !== root) {
        return malformed(html.length, `<${unclosed.name}> is not closed`);
    }

    if (text) {
        root.children.push({ kind: "text", text: decodeReferences(text) });
    }

    return { kind: "tree", children: root.children };
}
