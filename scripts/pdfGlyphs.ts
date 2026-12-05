// Reads every glyph a PDF draws from its pages' content streams (#515): its text, origin, advance and font size, in
// pt from the page's top left, as compare-pdfs.ts needs them to join letter-spaced words and to find the baseline of
// glyphs cairo draws as paths. It interprets the text operators of ISO 32000-1 section 9.4 with the fonts' widths and
// ToUnicode CMaps, and follows form XObjects; it draws nothing.
import { inflateSync } from "node:zlib";

/** A glyph origin on the baseline, with the glyph's text (one character, or "" without a mapping) and its size in pt. */
export type Glyph = {
    text: string;
    x: number;
    y: number;
    /** The glyph's own advance, without character or word spacing. */
    width: number;
    size: number;
    /** Glyphs drawn between one BT and its ET share this number. */
    textObject: number;
};

type Value = number | boolean | null | { name: string } | { bytes: string } | { ref: number } | { op: string } | Value[] | Dict;
type Dict = Map<string, Value>;
type Matrix = [number, number, number, number, number, number];
type Font = { twoByte: boolean; widths: Map<number, number>; defaultWidth: number; unicode: Map<number, string>; scale: number };
type Stream = { dict: Dict; data: string };
type Document = { text: string; offsets: Map<number, number>; packed: Map<number, string>; fonts: Map<number, Font> };
type TextState = { ctm: Matrix; font: Font | undefined; size: number; charSpacing: number; wordSpacing: number; scale: number; leading: number; rise: number };

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const OBJECT_HEADER = /(?:^|[\r\n])(\d+)\s+\d+\s+obj\b/g;
const ROOT = /\/Root\s+(\d+)\s+\d+\s+R/g;
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const INTEGER = /^\d+$/;
const REFERENCE_TAIL = /^\s+\d+\s+R(?=[\0\t\n\f\r ()<>[\]{}/%]|$)/;
/** Characters after an object number that can hold its generation and R. */
const REFERENCE_LOOKAHEAD = 24;
const OCTAL = /^[0-7]{1,3}/;
const NAME_ESCAPE = /#([0-9A-Fa-f]{2})/g;
const WHITESPACE_RUN = /\s+/g;
const UTF16_UNIT = /.{4}/g;
const WHITESPACE = /[\0\t\n\f\r ]/;
const DELIMITER = /[\0\t\n\f\r ()<>[\]{}/%]/;
const SPACE = /^\s+$/u;
const BFCHAR_BLOCK = /beginbfchar([\s\S]*?)endbfchar/g;
const BFRANGE_BLOCK = /beginbfrange([\s\S]*?)endbfrange/g;
const BFCHAR_ENTRY = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g;
const BFRANGE_ENTRY = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g;
const HEX_STRING = /<([0-9A-Fa-f]*)>/g;
const ESCAPES: Readonly<Record<string, string>> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
/** Glyph space units per text space unit of every font but Type3 (ISO 32000-1 9.2.4). */
const GLYPH_UNITS = 1000;
/** Page tree nodes and form XObjects nest at most this deep: deeper is a cycle. */
const NESTING_DEPTH = 16;

/** The glyphs of each page of `pdf`, in the order its content streams draw them. */
export function readGlyphs(pdf: Uint8Array): Glyph[][] {
    const text = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength).toString("latin1");
    const document: Document = { text, offsets: new Map(), packed: new Map(), fonts: new Map() };

    // A later definition of an object (an incremental update) wins, as the newest cross-reference section says.
    for (const match of text.matchAll(OBJECT_HEADER)) {
        document.offsets.set(Number(match[1]), match.index + match[0].length);
    }

    // Objects packed in object streams (ISO 32000-1 7.5.7), for the ones not written directly.
    for (const offset of [...document.offsets.values()]) {
        const dict = nextValue({ text, at: offset });
        const stream = dict.kind === "value" && dict.value instanceof Map && nameOf(dict.value.get("Type")) === "ObjStm" ? streamAt(document, offset) : { kind: "none" as const };

        if (stream.kind !== "stream") {
            continue;
        }

        const { data } = stream.stream;
        const first = Number(stream.stream.dict.get("First"));
        const header = data.slice(0, first).trim().split(WHITESPACE_RUN).map(Number);

        for (let index = 0; index + 1 < header.length; index += 2) {
            const number = header[index] ?? 0;
            const start = first + (header[index + 1] ?? 0);
            const end = index + 3 < header.length ? first + (header[index + 3] ?? 0) : data.length;

            if (!document.offsets.has(number)) {
                document.packed.set(number, data.slice(start, end));
            }
        }
    }

    const root = resolve(document, { ref: Number([...text.matchAll(ROOT)].at(-1)?.[1] ?? -1) });
    const pages: Glyph[][] = [];
    let textObject = 0;

    // Walks the page tree in order; a page inherits Resources and MediaBox from its ancestors.
    const visit = (node: Value, inherited: { resources: Value; mediaBox: Value }, depth: number): void => {
        const dict = resolve(document, node);

        if (!(dict instanceof Map) || depth > NESTING_DEPTH) {
            return;
        }

        const own = { resources: dict.get("Resources") ?? inherited.resources, mediaBox: dict.get("MediaBox") ?? inherited.mediaBox };
        const kids = resolve(document, dict.get("Kids") ?? null);

        if (Array.isArray(kids)) {
            for (const kid of kids) {
                visit(kid, own, depth + 1);
            }

            return;
        }

        const box = resolve(document, own.mediaBox);
        const [left = 0, , , top = 0] = Array.isArray(box) ? box.map(value => Number(resolve(document, value))) : [];
        const contents = resolve(document, dict.get("Contents") ?? null);
        let content = "";

        for (const part of Array.isArray(contents) ? contents : [dict.get("Contents") ?? null]) {
            const stream = streamOf(document, part);

            content += stream.kind === "stream" ? `${stream.stream.data}\n` : "";
        }

        const glyphs: Glyph[] = [];
        const counter = { textObject };

        interpret(document, content, own.resources, { ctm: IDENTITY, font: undefined, size: 0, charSpacing: 0, wordSpacing: 0, scale: 1, leading: 0, rise: 0 }, glyphs, counter, 0);
        textObject = counter.textObject;

        // The origins in pt from the page's top left, as pdftotext and cairo's SVG give positions.
        for (const glyph of glyphs) {
            glyph.x -= left;
            glyph.y = top - glyph.y;
        }

        pages.push(glyphs);
    };

    if (root instanceof Map) {
        visit(root.get("Pages") ?? null, { resources: null, mediaBox: null }, 0);
    }

    return pages;
}

/** Runs one content stream, pushing the glyphs it draws (in user space, y up) onto `glyphs`. */
function interpret(document: Document, content: string, resourcesValue: Value, initial: TextState, glyphs: Glyph[], counter: { textObject: number }, depth: number): void {
    const resources = resolve(document, resourcesValue);
    // q and Q save and restore the whole graphics state, text state included (ISO 32000-1 8.4.2, 9.3.1).
    const stack: TextState[] = [];
    const operands: Value[] = [];
    const cursor = { text: content, at: 0 };
    let state = initial;
    let tm = IDENTITY;
    let tlm = IDENTITY;
    const resource = (kind: string, name: Value): Value => {
        const group = resources instanceof Map ? resolve(document, resources.get(kind) ?? null) : null;

        return group instanceof Map && typeof name === "object" && name !== null && "name" in name ? (group.get(name.name) ?? null) : null;
    };
    const moveTo = (tx: number, ty: number): void => {
        tlm = multiply([1, 0, 0, 1, tx, ty], tlm);
        tm = tlm;
    };
    const show = (string: Value): void => {
        const font = state.font;

        if (!font || typeof string !== "object" || string === null || !("bytes" in string)) {
            return;
        }

        const { bytes } = string;
        const step = font.twoByte ? 2 : 1;

        for (let at = 0; at + step <= bytes.length; at += step) {
            const code = font.twoByte ? bytes.charCodeAt(at) * 256 + bytes.charCodeAt(at + 1) : bytes.charCodeAt(at);
            const advance = (font.widths.get(code) ?? font.defaultWidth) * font.scale;
            const m = multiply(tm, state.ctm);

            glyphs.push({
                text: font.unicode.get(code) ?? (font.twoByte ? "" : String.fromCharCode(code)),
                x: m[2] * state.rise + m[4],
                y: m[3] * state.rise + m[5],
                width: advance * state.size * state.scale * Math.hypot(m[0], m[1]),
                size: state.size * Math.hypot(m[2], m[3]),
                textObject: counter.textObject,
            });
            // Word spacing applies to the single-byte code 32 only (ISO 32000-1 9.3.3).
            tm = multiply([1, 0, 0, 1, (advance * state.size + state.charSpacing + (!font.twoByte && code === 32 ? state.wordSpacing : 0)) * state.scale, 0], tm);
        }
    };

    for (let token = nextValue(cursor); token.kind === "value"; token = nextValue(cursor)) {
        const value = token.value;

        if (typeof value !== "object" || value === null || !("op" in value)) {
            operands.push(value);
            continue;
        }

        const n = operands.map(Number);

        switch (value.op) {
            case "q":
                stack.push(state);
                break;
            case "Q":
                state = stack.pop() ?? state;
                break;
            case "cm":
                state = { ...state, ctm: multiply(matrix(n), state.ctm) };
                break;
            case "BT":
                tm = IDENTITY;
                tlm = IDENTITY;
                break;
            case "ET":
                counter.textObject++;
                break;
            case "Tf": {
                const font = fontOf(document, resource("Font", operands[0] ?? null));

                state = { ...state, font: font.kind === "font" ? font.font : undefined, size: n[1] ?? 0 };
                break;
            }
            case "Tc":
                state = { ...state, charSpacing: n[0] ?? 0 };
                break;
            case "Tw":
                state = { ...state, wordSpacing: n[0] ?? 0 };
                break;
            case "Tz":
                state = { ...state, scale: (n[0] ?? 100) / 100 };
                break;
            case "TL":
                state = { ...state, leading: n[0] ?? 0 };
                break;
            case "Ts":
                state = { ...state, rise: n[0] ?? 0 };
                break;
            case "Td":
                moveTo(n[0] ?? 0, n[1] ?? 0);
                break;
            case "TD":
                state = { ...state, leading: -(n[1] ?? 0) };
                moveTo(n[0] ?? 0, n[1] ?? 0);
                break;
            case "Tm":
                tlm = matrix(n);
                tm = tlm;
                break;
            case "T*":
                moveTo(0, -state.leading);
                break;
            case "Tj":
                show(operands[0] ?? null);
                break;
            case "'":
                moveTo(0, -state.leading);
                show(operands[0] ?? null);
                break;
            case '"':
                state = { ...state, wordSpacing: n[0] ?? 0, charSpacing: n[1] ?? 0 };
                moveTo(0, -state.leading);
                show(operands[2] ?? null);
                break;
            case "TJ":
                for (const item of Array.isArray(operands[0]) ? operands[0] : []) {
                    if (typeof item === "number") {
                        tm = multiply([1, 0, 0, 1, (-item / GLYPH_UNITS) * state.size * state.scale, 0], tm);
                    } else {
                        show(item);
                    }
                }

                break;
            case "Do": {
                const form = streamOf(document, resource("XObject", operands[0] ?? null));

                if (form.kind === "stream" && nameOf(form.stream.dict.get("Subtype")) === "Form" && depth < NESTING_DEPTH) {
                    const own = resolve(document, form.stream.dict.get("Matrix") ?? null);

                    // A form runs in the graphics state of its Do, its Matrix applied (ISO 32000-1 8.10.1).
                    interpret(document, form.stream.data, form.stream.dict.get("Resources") ?? resourcesValue, { ...state, ctm: multiply(Array.isArray(own) ? matrix(own.map(Number)) : IDENTITY, state.ctm) }, glyphs, counter, depth + 1);
                }

                break;
            }
            case "BI": {
                // An inline image's data is binary: skip to its EI.
                const end = content.indexOf("EI", content.indexOf("ID", cursor.at));

                cursor.at = end < 0 ? content.length : end + "EI".length;
                break;
            }
        }

        operands.length = 0;
    }
}

/** The widths and character mapping of a font dictionary, read once per document. */
function fontOf(document: Document, value: Value): { kind: "font"; font: Font } | { kind: "none" } {
    const ref = typeof value === "object" && value !== null && "ref" in value ? value.ref : -1;
    const cached = document.fonts.get(ref);

    if (cached) {
        return { kind: "font", font: cached };
    }

    const dict = resolve(document, value);

    if (!(dict instanceof Map)) {
        return { kind: "none" };
    }

    const subtype = nameOf(dict.get("Subtype"));
    const widths = new Map<number, number>();
    const fontMatrix = resolve(document, dict.get("FontMatrix") ?? null);
    // Type3 widths are in glyph space, which its FontMatrix maps to text space (ISO 32000-1 9.6.5).
    const scale = subtype === "Type3" && Array.isArray(fontMatrix) ? Number(resolve(document, fontMatrix[0] ?? null)) : 1 / GLYPH_UNITS;
    let defaultWidth = 0;

    if (subtype === "Type0") {
        // A CIDFont's W array lists `first [w1 w2 ...]` or `first last w` (ISO 32000-1 9.7.4.3).
        const descendants = resolve(document, dict.get("DescendantFonts") ?? null);
        const cidFont = resolve(document, Array.isArray(descendants) ? (descendants[0] ?? null) : null);
        const w = cidFont instanceof Map ? resolve(document, cidFont.get("W") ?? null) : null;
        const list = Array.isArray(w) ? w.map(item => resolve(document, item)) : [];

        defaultWidth = cidFont instanceof Map ? Number(resolve(document, cidFont.get("DW") ?? GLYPH_UNITS)) : GLYPH_UNITS;

        for (let index = 0; index < list.length;) {
            const first = Number(list[index]);
            const next = list[index + 1];

            if (Array.isArray(next)) {
                for (const [offset, width] of next.entries()) {
                    widths.set(first + offset, Number(resolve(document, width)));
                }

                index += 2;
            } else {
                for (let code = first; code <= Number(next); code++) {
                    widths.set(code, Number(list[index + 2]));
                }

                index += 3;
            }
        }
    } else {
        const firstChar = Number(resolve(document, dict.get("FirstChar") ?? 0));
        const list = resolve(document, dict.get("Widths") ?? null);
        const descriptor = resolve(document, dict.get("FontDescriptor") ?? null);

        defaultWidth = descriptor instanceof Map ? Number(resolve(document, descriptor.get("MissingWidth") ?? 0)) : 0;

        for (const [offset, width] of (Array.isArray(list) ? list : []).entries()) {
            widths.set(firstChar + offset, Number(resolve(document, width)));
        }
    }

    const unicode = new Map<number, string>();
    const cmap = streamOf(document, dict.get("ToUnicode") ?? null);
    const utf16 = (hex: string): string => String.fromCharCode(...(hex.match(UTF16_UNIT) ?? []).map(unit => parseInt(unit, 16)));

    // shortcut: a Type0 font's codes are read as two bytes, as Identity-H gives them; read the Encoding CMap's
    // codespace ranges if a producer writes one-byte or mixed codes.
    if (cmap.kind === "stream") {
        for (const [, block = ""] of cmap.stream.data.matchAll(BFCHAR_BLOCK)) {
            for (const [, source = "", target = ""] of block.matchAll(BFCHAR_ENTRY)) {
                unicode.set(parseInt(source, 16), utf16(target));
            }
        }

        for (const [, block = ""] of cmap.stream.data.matchAll(BFRANGE_BLOCK)) {
            for (const [, low = "", high = "", start, list] of block.matchAll(BFRANGE_ENTRY)) {
                const targets = list === undefined ? [] : [...list.matchAll(HEX_STRING)];

                for (let code = parseInt(low, 16); code <= parseInt(high, 16); code++) {
                    const offset = code - parseInt(low, 16);
                    const target = start === undefined ? (targets[offset]?.[1] ?? "") : (parseInt(start, 16) + offset).toString(16).padStart(start.length, "0");

                    unicode.set(code, utf16(target));
                }
            }
        }
    }

    // shortcut: a simple font with no ToUnicode CMap reads its codes as Latin-1, close to WinAnsiEncoding; read its
    // Encoding and glyph names if a producer omits the CMap for text a report has to read.
    const font: Font = { twoByte: subtype === "Type0", widths, defaultWidth, unicode, scale };

    if (ref >= 0) {
        document.fonts.set(ref, font);
    }

    return { kind: "font", font };
}

/** `value` with an indirect reference replaced by the object it names (null for a missing one). */
function resolve(document: Document, value: Value): Value {
    if (typeof value !== "object" || value === null || !("ref" in value)) {
        return value;
    }

    const offset = document.offsets.get(value.ref);
    const cursor = offset === undefined ? { text: document.packed.get(value.ref) ?? "", at: 0 } : { text: document.text, at: offset };
    const parsed = nextValue(cursor);

    return parsed.kind === "value" ? parsed.value : null;
}

function streamOf(document: Document, value: Value): { kind: "stream"; stream: Stream } | { kind: "none" } {
    if (typeof value === "object" && value !== null && "ref" in value) {
        const offset = document.offsets.get(value.ref);

        return offset === undefined ? { kind: "none" } : streamAt(document, offset);
    }

    return { kind: "none" };
}

/** The stream whose dictionary starts at `offset`, its data decoded when it has no filter or FlateDecode. */
function streamAt(document: Document, offset: number): { kind: "stream"; stream: Stream } | { kind: "none" } {
    const cursor = { text: document.text, at: offset };
    const parsed = nextValue(cursor);
    const keyword = document.text.indexOf("stream", cursor.at);

    if (parsed.kind !== "value" || !(parsed.value instanceof Map) || keyword < 0 || document.text.slice(cursor.at, keyword).trim() !== "") {
        return { kind: "none" };
    }

    const dict = parsed.value;
    // The data starts after the keyword's end of line (CRLF or LF, ISO 32000-1 7.3.8.1).
    const start = keyword + "stream".length + (document.text.startsWith("\r\n", keyword + "stream".length) ? 2 : 1);
    const length = resolve(document, dict.get("Length") ?? null);
    const end = typeof length === "number" ? start + length : document.text.indexOf("endstream", start);
    const raw = document.text.slice(start, end);
    const filter = resolve(document, dict.get("Filter") ?? null);
    const filters = (Array.isArray(filter) ? filter : filter === null ? [] : [filter]).map(nameOf);

    if (filters.length === 0) {
        return { kind: "stream", stream: { dict, data: raw } };
    }

    // shortcut: only FlateDecode without a predictor, which content streams, CMaps and object streams use in the
    // PDFs PdfLapas, Chromium, PowerPoint and LibreOffice write; decode other filters if a producer uses them there.
    if (filters.length !== 1 || filters[0] !== "FlateDecode" || dict.has("DecodeParms")) {
        return { kind: "none" };
    }

    try {
        return { kind: "stream", stream: { dict, data: inflateSync(Buffer.from(raw, "latin1")).toString("latin1") } };
    } catch {
        return { kind: "none" };
    }
}

function nameOf(value: Value | undefined): string {
    return typeof value === "object" && value !== null && "name" in value ? value.name : "";
}

function matrix(numbers: number[]): Matrix {
    const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = numbers;

    return [a, b, c, d, e, f];
}

/** `m1` then `m2`: the row-vector product m1 x m2 of ISO 32000-1 8.3.4. */
function multiply(m1: Matrix, m2: Matrix): Matrix {
    const [a, b, c, d, e, f] = m1;
    const [pa, pb, pc, pd, pe, pf] = m2;

    return [a * pa + b * pc, a * pb + b * pd, c * pa + d * pc, c * pb + d * pd, e * pa + f * pc + pe, e * pb + f * pd + pf];
}

/**
 * The next object at `cursor` (ISO 32000-1 7.3), advancing it: a number, name, string, array, dictionary, `n g R`
 * reference, or in a content stream an operator. "end" past the last token or at a closing bracket.
 */
function nextValue(cursor: { text: string; at: number }): { kind: "value"; value: Value } | { kind: "end" } {
    const { text } = cursor;

    // Whitespace and comments.
    while (cursor.at < text.length) {
        if (WHITESPACE.test(text.charAt(cursor.at))) {
            cursor.at++;
        } else if (text.charAt(cursor.at) === "%") {
            while (cursor.at < text.length && text.charAt(cursor.at) !== "\n" && text.charAt(cursor.at) !== "\r") {
                cursor.at++;
            }
        } else {
            break;
        }
    }

    if (cursor.at >= text.length) {
        return { kind: "end" };
    }

    const char = text.charAt(cursor.at);

    if (char === "]" || char === "}" || (char === ">" && text.charAt(cursor.at + 1) === ">")) {
        cursor.at += char === ">" ? 2 : 1;

        return { kind: "end" };
    }

    if (char === "(") {
        let value = "";
        let depth = 1;

        cursor.at++;
        while (cursor.at < text.length) {
            const next = text.charAt(cursor.at++);

            if (next === "\\") {
                const escaped = text.charAt(cursor.at++);
                const octal = OCTAL.exec(text.slice(cursor.at - 1, cursor.at + 2))?.[0];

                if (octal) {
                    value += String.fromCharCode(parseInt(octal, 8) & 0xff);
                    cursor.at += octal.length - 1;
                } else if (escaped === "\r" || escaped === "\n") {
                    cursor.at += escaped === "\r" && text.charAt(cursor.at) === "\n" ? 1 : 0;
                } else {
                    value += ESCAPES[escaped] ?? escaped;
                }

                continue;
            }

            depth += next === "(" ? 1 : next === ")" ? -1 : 0;
            if (depth === 0) {
                break;
            }

            value += next;
        }

        return { kind: "value", value: { bytes: value } };
    }

    if (char === "<" && text.charAt(cursor.at + 1) === "<") {
        const dict: Dict = new Map();

        cursor.at += 2;
        for (let key = nextValue(cursor); key.kind === "value"; key = nextValue(cursor)) {
            const value = nextValue(cursor);

            if (value.kind === "end") {
                break;
            }

            dict.set(nameOf(key.value), value.value);
        }

        return { kind: "value", value: dict };
    }

    if (char === "<") {
        const end = text.indexOf(">", cursor.at);
        const hex = text.slice(cursor.at + 1, end < 0 ? text.length : end).replace(WHITESPACE_RUN, "");
        let value = "";

        for (let at = 0; at < hex.length; at += 2) {
            value += String.fromCharCode(parseInt(hex.slice(at, at + 2).padEnd(2, "0"), 16));
        }

        cursor.at = end < 0 ? text.length : end + 1;

        return { kind: "value", value: { bytes: value } };
    }

    if (char === "[" || char === "{") {
        const items: Value[] = [];

        cursor.at++;
        for (let item = nextValue(cursor); item.kind === "value"; item = nextValue(cursor)) {
            items.push(item.value);
        }

        return { kind: "value", value: items };
    }

    const start = char === "/" ? cursor.at + 1 : cursor.at;

    cursor.at = start;
    while (cursor.at < text.length && !DELIMITER.test(text.charAt(cursor.at))) {
        cursor.at++;
    }

    // A delimiter that starts no token (a stray ")" or ">") is skipped as one character.
    cursor.at = Math.max(cursor.at, start + (char === "/" ? 0 : 1));
    const word = text.slice(start, cursor.at);

    if (char === "/") {
        return { kind: "value", value: { name: word.replace(NAME_ESCAPE, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))) } };
    }

    if (NUMBER.test(word)) {
        // `n g R`: look ahead for the generation and R.
        const reference = REFERENCE_TAIL.exec(text.slice(cursor.at, cursor.at + REFERENCE_LOOKAHEAD));

        if (reference && INTEGER.test(word)) {
            cursor.at += reference[0].length;

            return { kind: "value", value: { ref: Number(word) } };
        }

        return { kind: "value", value: Number(word) };
    }

    return { kind: "value", value: word === "true" ? true : word === "false" ? false : word === "null" ? null : { op: word } };
}

/** A glyph is a word break when its text is whitespace. */
export function isSpace(glyph: Glyph): boolean {
    return SPACE.test(glyph.text);
}
