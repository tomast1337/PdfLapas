// Word-level text diff of two paragraph lists: Myers' diff on word and whitespace tokens that carry their run's
// formatting, and the paragraph properties of paragraphs both versions have.
import type { DiffOptions, RunTextField, TextOp } from "./change";
import { myersDiff, pairInOrder } from "./myers";
import { canonicalJson, diffValues, type PropertyChange } from "./value";

/** A word (a stretch without whitespace) or a stretch of whitespace, its own token so a changed space shows. */
const WORD_OR_SPACE = /\s+|\S+/gu;

const WORD = /\S+/gu;
/** The key of every whitespace token and line break when whitespace is ignored: they all compare equal. */
const WHITESPACE_KEY = "\u0000space";

/**
 * What the text diff reads of a run: its text and line break, and as its formatting every other field but the
 * RunTextField ones. A model run (NormalizedTextRun) is one; diffHtml reads one from each run element.
 */
export type DiffRun = {
    readonly text: string;
    readonly softBreakBefore?: boolean;
    readonly wordCharacterSpacing?: unknown;
    readonly spaceCharacterSpacing?: unknown;
    readonly columnCell?: unknown;
};

/** A paragraph's runs; its other fields but `lineStartFaces` and `lineExtents` (derived from the text) are its properties. */
export type DiffParagraph<Run extends DiffRun> = { readonly runs: readonly Run[]; readonly lineStartFaces?: unknown; readonly lineExtents?: unknown };

/** A run's formatting: what the text diff keeps of it in a TextOp. */
export type RunFormat<Run extends DiffRun> = Omit<Run, RunTextField>;

type Token<Run extends DiffRun> = { key: string; kind: "text"; text: string; format: RunFormat<Run>; formatId: number } | { key: string; kind: "lineBreak" | "paragraphBreak" };

/** The words of some paragraphs, in reading order, without formatting: what two text objects are compared by to pair them. */
export function textWords(paragraphs: readonly DiffParagraph<DiffRun>[]): string[] {
    const words: string[] = [];

    for (const paragraph of paragraphs) {
        for (const run of paragraph.runs) {
            for (const match of run.text.matchAll(WORD)) {
                words.push(match[0]);
            }
        }
    }

    return words;
}

/** The paragraphs' tokens; `formats` numbers each distinct run formatting, shared by both sides so equal ids mean equal formatting. */
function tokenize<Run extends DiffRun>(paragraphs: readonly DiffParagraph<Run>[], formats: Map<string, number>, ignoreWhitespace: boolean): Token<Run>[] {
    const tokens: Token<Run>[] = [];

    for (const [index, paragraph] of paragraphs.entries()) {
        if (index > 0) {
            tokens.push({ key: "\u0000paragraph", kind: "paragraphBreak" });
        }

        for (const run of paragraph.runs) {
            if (run.softBreakBefore) {
                tokens.push({ key: ignoreWhitespace ? WHITESPACE_KEY : "\u0000line", kind: "lineBreak" });
            }

            const { text, wordCharacterSpacing, spaceCharacterSpacing, columnCell, softBreakBefore, ...format } = run;
            const formatKey = canonicalJson(format);
            const formatId = formats.get(formatKey) ?? formats.size;

            formats.set(formatKey, formatId);
            for (const match of text.matchAll(WORD_OR_SPACE)) {
                tokens.push({ key: ignoreWhitespace && match[0].trim() === "" ? WHITESPACE_KEY : `${formatId}\u0000${match[0]}`, kind: "text", text: match[0], format, formatId });
            }
        }
    }

    return tokens;
}

/**
 * The word-level operations from paragraphs `a` to `b`, consecutive text of one operation and one formatting merged,
 * whether any is not `equal`, and the paragraph properties (not the runs, nor the text-derived `lineStartFaces`) that
 * changed in the paragraphs both have, under `path` (`text` gives `text.paragraphs[1].align`). Paragraphs pair by their
 * text where it is equal, then in order inside a stretch of changed ones.
 */
export function diffParagraphs<Run extends DiffRun>(a: readonly DiffParagraph<Run>[], b: readonly DiffParagraph<Run>[], path: string, options: DiffOptions): { ops: TextOp<RunFormat<Run>>[]; changed: boolean; styles: PropertyChange[] } {
    const formats = new Map<string, number>();
    const ignoreWhitespace = options.ignoreWhitespace === true;
    const before = tokenize(a, formats, ignoreWhitespace);
    const after = tokenize(b, formats, ignoreWhitespace);
    const beforeKeys: string[] = [];
    const afterKeys: string[] = [];

    for (const token of before) {
        beforeKeys.push(token.key);
    }

    for (const token of after) {
        afterKeys.push(token.key);
    }

    const ops: TextOp<RunFormat<Run>>[] = [];
    let changed = false;
    // The formatting id of the last op when it is text, to merge the next token into it.
    let lastFormat = -1;

    for (const step of myersDiff(beforeKeys, afterKeys)) {
        // Equal tokens are the same but for ignored whitespace, which is drawn as the second version has it.
        const token = step.kind === "insert" || (step.kind === "equal" && ignoreWhitespace) ? after[step.b] : before[step.a];

        if (token === undefined) {
            throw new Error(`diffParagraphs: the edit script names token ${step.kind === "insert" ? step.b : step.a}, which does not exist`);
        }

        changed ||= step.kind !== "equal";
        const last = ops[ops.length - 1];

        if (token.kind !== "text") {
            ops.push({ op: step.kind, kind: token.kind });
            lastFormat = -1;
        } else if (last !== undefined && last.kind === "text" && last.op === step.kind && lastFormat === token.formatId) {
            ops[ops.length - 1] = { ...last, text: `${last.text}${token.text}` };
        } else {
            ops.push({ op: step.kind, kind: "text", text: token.text, format: token.format });
            lastFormat = token.formatId;
        }
    }

    const styles: PropertyChange[] = [];
    const beforeTexts: string[] = [];
    const afterTexts: string[] = [];

    for (const paragraph of a) {
        beforeTexts.push(textWords([paragraph]).join(" "));
    }

    for (const paragraph of b) {
        afterTexts.push(textWords([paragraph]).join(" "));
    }

    for (const [index, afterIndex] of pairInOrder(beforeTexts, afterTexts)) {
        const paragraphA = a[index];
        const paragraphB = b[afterIndex];

        if (paragraphA !== undefined && paragraphB !== undefined) {
            const { runs: runsA, lineStartFaces: facesA, lineExtents: extentsA, ...propertiesA } = paragraphA;
            const { runs: runsB, lineStartFaces: facesB, lineExtents: extentsB, ...propertiesB } = paragraphB;

            diffValues(`${path}.paragraphs[${afterIndex}]`, propertiesA, propertiesB, styles);
        }
    }

    return { ops, changed, styles };
}
