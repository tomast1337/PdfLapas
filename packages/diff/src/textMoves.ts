// Moved text (#804, #816): a deleted text op and an inserted one, in any text box or table cell of the deck, that share
// enough words are one move, reported as a textMoved change; the words only one of them has stay an edit inside it. The
// text of a whole removed or added text object is searched too (#832).
import type { DeckChange, TextMoveEnd, TextOp } from "./change";
import { myersDiff } from "./myers";
import { MOVED_TEXT_WORDS, SIMILARITY_THRESHOLD } from "./pairing";

const WORD_OR_SPACE = /\s+|\S+/gu;
/** The key of every whitespace token: a move's spacing may differ at its two places. */
const SPACE_KEY = "\u0000space";

/** One end of a possible move: a deleted or inserted text op of a textChanged change, a table cell's, or a whole object's. */
type End<Format> = {
    change: Extract<DeckChange<Format>, { kind: "textChanged" | "tableCellChanged" | "objectAdded" | "objectRemoved" }>;
    /** The ops the op is in: the change's, or its cell's textChanged. */
    ops: readonly TextOp<Format>[];
    op: number;
    cell?: { row: number; column: number };
    /** Its words and whitespace, and each one's key (SPACE_KEY for whitespace). */
    tokens: string[];
    keys: string[];
    words: number;
    /** How many times each word key occurs. */
    counts: Map<string, number>;
    /** Its place among the ends of its kind, in change order. */
    order: number;
};

/** Whether ops `x` and `y` of one ops list are a replacement in place: nothing but other edits and spaces between them. */
function inPlace<Format>(x: End<Format>, y: End<Format>): boolean {
    if (x.ops !== y.ops) {
        return false;
    }

    for (let index = Math.min(x.op, y.op) + 1; index < Math.max(x.op, y.op); index++) {
        const between = x.ops[index];

        if (between?.op === "equal" && (between.kind !== "text" || between.text.trim() !== "")) {
            return false;
        }
    }

    return true;
}

/**
 * `changes` with their moved text marked: each move a textMoved change just before the textChanged or tableCellChanged
 * that inserts it, or just after the objectAdded whose text it is, and its deleted and inserted ops split so that the
 * words both ends have carry its id (`move`) and the words one end alone has (an edit made with the move) stay plain
 * deletions or insertions inside it. A deleted and an
 * inserted op are one move when they are not a replacement in place and their words have MOVED_TEXT_WORDS or more in
 * common, in order: first those with the same words, deletes and inserts in change order; then those whose shared words
 * reach SIMILARITY_THRESHOLD of all their words (moved and edited, or part of one moved), best first, then in change
 * order. Each op is in one move at most. An objectAdded or objectRemoved keeps its `ops` only when some of its text
 * moved. The ops are copies; `changes` is not modified.
 */
export function withTextMoves<Format>(changes: readonly DeckChange<Format>[]): DeckChange<Format>[] {
    const deletes: End<Format>[] = [];
    const inserts: End<Format>[] = [];

    for (const change of changes) {
        if (change.kind !== "textChanged" && change.kind !== "tableCellChanged" && change.kind !== "objectAdded" && change.kind !== "objectRemoved") {
            continue;
        }

        const lists: { ops: readonly TextOp<Format>[]; cell?: { row: number; column: number } }[] = [];

        if (change.kind === "textChanged") {
            lists.push({ ops: change.ops });
        } else if (change.kind === "objectAdded" || change.kind === "objectRemoved") {
            if (change.ops !== undefined) {
                lists.push({ ops: change.ops });
            }
        } else {
            for (const cellChange of change.changes) {
                if (cellChange.kind === "textChanged") {
                    lists.push({ ops: cellChange.ops, cell: { row: change.row, column: change.column } });
                }
            }
        }

        for (const { ops, cell } of lists) {
            for (const [op, textOp] of ops.entries()) {
                if (textOp.kind !== "text" || textOp.op === "equal") {
                    continue;
                }

                const tokens: string[] = [];
                const keys: string[] = [];
                const counts = new Map<string, number>();
                let words = 0;

                for (const match of textOp.text.matchAll(WORD_OR_SPACE)) {
                    const space = match[0].trim() === "";

                    tokens.push(match[0]);
                    keys.push(space ? SPACE_KEY : match[0]);
                    words += space ? 0 : 1;
                    if (!space) {
                        counts.set(match[0], (counts.get(match[0]) ?? 0) + 1);
                    }
                }

                if (words < MOVED_TEXT_WORDS) {
                    continue;
                }

                const list = textOp.op === "delete" ? deletes : inserts;

                list.push({ change, ops, op, ...(cell === undefined ? {} : { cell }), tokens, keys, words, counts, order: list.length });
            }
        }
    }

    // The words of an end, whitespace collapsed: what equal words compare by.
    const wordsOf = (end: End<Format>): string => {
        const words: string[] = [];

        for (const [index, key] of end.keys.entries()) {
            if (key !== SPACE_KEY) {
                words.push(end.tokens[index] ?? "");
            }
        }

        return words.join(" ");
    };
    const matches: { from: End<Format>; to: End<Format> }[] = [];
    const taken = new Set<End<Format>>();

    // The same words: each insert, in change order, takes the first waiting delete not in place.
    const waiting = new Map<string, End<Format>[]>();

    for (const end of deletes) {
        waiting.set(wordsOf(end), [...(waiting.get(wordsOf(end)) ?? []), end]);
    }

    for (const to of inserts) {
        const queue = waiting.get(wordsOf(to)) ?? [];
        const at = queue.findIndex(from => !inPlace(from, to));
        const from = queue[at];

        if (from !== undefined) {
            queue.splice(at, 1);
            matches.push({ from, to });
            taken.add(from);
            taken.add(to);
        }
    }

    // Shared words: the pairs left whose words in common, in order (Myers' equal steps), reach the thresholds.
    const candidates: { from: End<Format>; to: End<Format>; similarity: number }[] = [];
    // The inserts left by word, so a delete visits only the inserts it shares a word with (#1089).
    const insertsByWord = new Map<string, { to: End<Format>; count: number }[]>();

    for (const to of inserts) {
        if (taken.has(to)) {
            continue;
        }

        for (const [word, count] of to.counts) {
            const list = insertsByWord.get(word) ?? [];

            list.push({ to, count });
            insertsByWord.set(word, list);
        }
    }

    for (const from of deletes) {
        if (taken.has(from)) {
            continue;
        }

        // Words shared in order are at most the words both have, counted with repeats: a pair that count leaves under the
        // thresholds is not diffed.
        const bounds = new Map<End<Format>, number>();

        for (const [word, count] of from.counts) {
            for (const { to, count: other } of insertsByWord.get(word) ?? []) {
                bounds.set(to, (bounds.get(to) ?? 0) + Math.min(count, other));
            }
        }

        for (const [to, bound] of bounds) {
            if (bound < MOVED_TEXT_WORDS || (2 * bound) / (from.words + to.words) < SIMILARITY_THRESHOLD || inPlace(from, to)) {
                continue;
            }

            let shared = 0;

            for (const step of myersDiff(from.keys, to.keys)) {
                if (step.kind === "equal" && from.keys[step.a] !== SPACE_KEY) {
                    shared++;
                }
            }

            const similarity = (2 * shared) / (from.words + to.words);

            if (shared >= MOVED_TEXT_WORDS && similarity >= SIMILARITY_THRESHOLD) {
                candidates.push({ from, to, similarity });
            }
        }
    }

    candidates.sort((x, y) => y.similarity - x.similarity || x.to.order - y.to.order || x.from.order - y.from.order);
    for (const { from, to } of candidates) {
        if (!taken.has(from) && !taken.has(to)) {
            matches.push({ from, to });
            taken.add(from);
            taken.add(to);
        }
    }

    // Move ids in the order of their inserts, as the changes list them.
    matches.sort((x, y) => x.to.order - y.to.order);
    // Each matched op's pieces: its tokens split where they change between shared with the other end ("moved"), edited
    // inside the move ("within") and outside it ("plain"), whitespace going with the token before it (the first word at
    // the start).
    type Piece = { text: string; part: "moved" | "within" | "plain" };
    // By ops list, then op index: the move and the pieces that op becomes.
    const replaced = new Map<readonly TextOp<Format>[], Map<number, { move: number; pieces: Piece[] }>>();
    // Each move's text at each end: from its first shared word to its last, and past them to the op's own start or end
    // where both ends have words there (a word replaced at the edge of the moved text is an edit inside it, while words
    // only one end has there are text it left behind or text added beside it).
    const spans: { from: string; to: string }[] = [];

    for (const [move, { from, to }] of matches.entries()) {
        const sharedFrom: boolean[] = [];
        const sharedTo: boolean[] = [];

        for (const step of myersDiff(from.keys, to.keys)) {
            if (step.kind === "equal" && from.keys[step.a] !== SPACE_KEY) {
                sharedFrom[step.a] = true;
                sharedTo[step.b] = true;
            }
        }

        // Whether an end has a word among its keys from `start` to before `stop`.
        const hasWord = (end: End<Format>, start: number, stop: number): boolean => end.keys.slice(start, stop).some(key => key !== SPACE_KEY);
        const firstShared = (shared: readonly boolean[]): number => shared.findIndex(flag => flag === true);
        // A sparse array's length is one past its last shared word.
        const startAtEdge = hasWord(from, 0, firstShared(sharedFrom)) && hasWord(to, 0, firstShared(sharedTo));
        const endAtEdge = hasWord(from, sharedFrom.length, from.keys.length) && hasWord(to, sharedTo.length, to.keys.length);
        const span: { from: string; to: string } = { from: "", to: "" };

        for (const [side, end, shared] of [
            ["from", from, sharedFrom],
            ["to", to, sharedTo],
        ] as const) {
            const first = startAtEdge ? 0 : firstShared(shared);
            const last = endAtEdge ? end.keys.length - 1 : shared.length - 1;
            const words: string[] = [];
            const pieces: Piece[] = [];
            let previous: Piece["part"] | undefined;

            for (const [index, token] of end.tokens.entries()) {
                const word = end.keys[index] !== SPACE_KEY;
                const inside = index >= first && index <= last;
                // Leading whitespace goes with the first word.
                const at = word || previous !== undefined ? index : end.keys.findIndex(key => key !== SPACE_KEY);
                const part = !word && previous !== undefined ? previous : shared[at] === true ? "moved" : at >= first && at <= last ? "within" : "plain";

                if (word && inside) {
                    words.push(token);
                }

                const piece = pieces[pieces.length - 1];

                if (piece !== undefined && piece.part === part) {
                    piece.text += token;
                } else {
                    pieces.push({ text: token, part });
                }

                previous = part;
            }

            span[side] = words.join(" ");
            const byOp = replaced.get(end.ops) ?? new Map<number, { move: number; pieces: Piece[] }>();

            byOp.set(end.op, { move, pieces });
            replaced.set(end.ops, byOp);
        }

        spans.push(span);
    }

    // The ops lists rebuilt, and where each move's first moved piece landed in its two lists.
    const rebuilt = new Map<readonly TextOp<Format>[], TextOp<Format>[]>();
    const firstOp = new Map<string, number>();

    for (const [ops, byOp] of replaced) {
        const result: TextOp<Format>[] = [];

        for (const [index, textOp] of ops.entries()) {
            const split = byOp.get(index);

            if (split === undefined || textOp.kind !== "text") {
                result.push(textOp);
                continue;
            }

            for (const piece of split.pieces) {
                if (piece.part === "moved" && !firstOp.has(`${split.move}:${textOp.op}`)) {
                    firstOp.set(`${split.move}:${textOp.op}`, result.length);
                }

                const { move, within, ...plain } = textOp;

                result.push(piece.part === "plain" ? { ...plain, text: piece.text } : { ...plain, text: piece.text, ...(piece.part === "moved" ? { move: split.move } : { within: split.move }) });
            }
        }

        rebuilt.set(ops, result);
    }

    // The textMoved changes, by the change that inserts them.
    const movesBefore = new Map<DeckChange<Format>, DeckChange<Format>[]>();

    for (const [move, { from, to }] of matches.entries()) {
        const span = spans[move];
        const end = (side: End<Format>, op: "delete" | "insert"): TextMoveEnd => {
            const at = { slide: side.change.slide, op: firstOp.get(`${move}:${op}`) ?? side.op, ...(side.cell === undefined ? {} : { cell: side.cell }) };

            return side.change.kind === "objectAdded" || side.change.kind === "objectRemoved"
                ? { ...at, whole: side.change.kind === "objectAdded" ? "added" : "removed", object: side.change.object, objectKind: side.change.objectKind, name: side.change.name }
                : { ...at, object: side.change.object };
        };
        const text = span?.to ?? "";
        const before = span?.from ?? text;
        const textMoved: DeckChange<Format> = { kind: "textMoved", move, text, ...(before === text ? {} : { before }), ...end(to, "insert"), from: end(from, "delete") };

        movesBefore.set(to.change, [...(movesBefore.get(to.change) ?? []), textMoved]);
    }

    const result: DeckChange<Format>[] = [];

    for (const change of changes) {
        const moves = movesBefore.get(change) ?? [];

        if (change.kind === "objectAdded" || change.kind === "objectRemoved") {
            // A whole object's text stays on it only when it holds a move's end: what the blacklines draw the move with.
            const { ops, ...object } = change;
            const marked = ops === undefined ? undefined : rebuilt.get(ops);

            result.push(marked === undefined ? object : { ...object, ops: marked }, ...moves);
            continue;
        }

        result.push(...moves);
        if (change.kind === "textChanged") {
            result.push({ ...change, ops: rebuilt.get(change.ops) ?? change.ops });
        } else if (change.kind === "tableCellChanged") {
            result.push({ ...change, changes: change.changes.map(cellChange => (cellChange.kind === "textChanged" ? { ...cellChange, ops: rebuilt.get(cellChange.ops) ?? cellChange.ops } : cellChange)) });
        } else {
            result.push(change);
        }
    }

    return result;
}

/**
 * Whether `change` is only moved text: a textChanged, or a tableCellChanged of text alone, whose every edit is a move's
 * text or an edit inside a move. Its textMoved change says all of it, so the change lists leave it out; the blacklines
 * still draw its ops.
 */
export function movedOnly<Format>(change: DeckChange<Format>): boolean {
    const lists: (readonly TextOp<Format>[])[] = [];

    if (change.kind === "textChanged") {
        lists.push(change.ops);
    } else if (change.kind === "tableCellChanged") {
        for (const cellChange of change.changes) {
            if (cellChange.kind !== "textChanged") {
                return false;
            }

            lists.push(cellChange.ops);
        }
    } else {
        return false;
    }

    for (const ops of lists) {
        for (const op of ops) {
            if (op.op !== "equal" && (op.kind !== "text" || (op.move === undefined && op.within === undefined))) {
                return false;
            }
        }
    }

    return true;
}
