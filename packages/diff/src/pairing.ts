// Which slide, or which object of a slide, in one deck is which in the other: content first, position second.

/**
 * Two items whose shared words make up at least this share of their words (Dice's coefficient) are one item edited; so
 * are a deleted and an inserted piece of text, one move (withTextMoves), their shared words counted in order.
 */
export const SIMILARITY_THRESHOLD = 0.5;

/** An object removed from one slide and added to another is one object moved there when they share this share of words. */
export const CROSS_SLIDE_SIMILARITY = 0.8;

/**
 * An added slide sharing at least this share of its words and objects with a slide of the first deck (Dice's
 * coefficient) is a copy of it, edited (copySource). Above SIMILARITY_THRESHOLD, so two slides of one template that
 * share their layout and a few words stay apart.
 */
export const COPY_SIMILARITY = 0.6;

/** Deleted and inserted text that share this many words or more may be one move (textMoved); fewer stay an edit. */
export const MOVED_TEXT_WORDS = 3;

/**
 * The integer scores that align the items left in a gap between pairs kept in order (`pairItems`): any two items of a
 * group score PAIR_SCORE, so a rewritten item still pairs by its place, plus their word Dice's coefficient times
 * DICE_SCALE and a bonus for each thing they share; PAIR_SCORE is small, so one similar pair beats two unrelated ones.
 * Integers, so equal totals are exactly equal and the tie-break decides.
 */
export const PAIR_SCORE = 100;
export const DICE_SCALE = 1000;
/** The same frame: an object drawn where the other was. */
export const FRAME_BONUS = 500;
/** The same value apart from frame and name: an object moved or renamed only. */
export const LOOK_BONUS = 500;
/** The same title (its first text object's words): a slide whose body was rewritten. */
export const TITLE_BONUS = 500;
/** The same `objectName`: small, as PptxGenJS names objects by their index when the caller does not. */
export const NAME_BONUS = 100;

/** What an item is compared by. */
export type PairingItem = {
    /** Items of different groups (object kinds) never pair. */
    group: string;
    /** Its core spec id: items of one group with equal ids pair before anything else (#1064). Absent: none. */
    id?: string;
    /** The whole item: equal means unchanged. */
    exact: string;
    /** What it holds without where or how it is drawn: equal means moved or restyled only. */
    content: string;
    /** Its words, counted, for pairing an edited item. */
    tokens: ReadonlyMap<string, number>;
    tokenCount: number;
    /** Where it is drawn; an object with the same frame as one of the same group in the other deck replaced it. Absent: not paired by place. */
    frame?: string;
    /** The whole item but its frame and name (FRAME_BONUS, LOOK_BONUS). */
    look?: string;
    /** Its name (NAME_BONUS). */
    name?: string;
    /** A slide's title (TITLE_BONUS). */
    title?: string;
};

/** Pairs as [index in a, index in b], in order of b, and the indices nobody paired. */
export type Pairing = { pairs: [number, number][]; removed: number[]; added: number[] };

/** The share of their words two items have in common (Dice's coefficient), 0 when either has none. */
function dice(x: PairingItem, y: PairingItem): number {
    if (x.tokenCount === 0 || y.tokenCount === 0) {
        return 0;
    }

    let shared = 0;

    for (const [token, count] of x.tokens) {
        shared += Math.min(count, y.tokens.get(token) ?? 0);
    }

    return (2 * shared) / (x.tokenCount + y.tokenCount);
}

/** How well `x` and `y` match, an integer: PAIR_SCORE, their Dice's coefficient times DICE_SCALE, and the bonuses they earn. */
function score(x: PairingItem, y: PairingItem): number {
    const same = (field: "frame" | "look" | "name" | "title", bonus: number): number => (x[field] !== undefined && x[field] === y[field] ? bonus : 0);

    return PAIR_SCORE + Math.round(DICE_SCALE * dice(x, y)) + same("frame", FRAME_BONUS) + same("look", LOOK_BONUS) + same("name", NAME_BONUS) + same("title", TITLE_BONUS);
}

/**
 * Pairs the items of `a` and `b`, each pass over what earlier ones left:
 *
 * 0. equal `id`, so an item that keeps its id is the same item wherever it moved and however it changed;
 * 1. equal `exact` (unchanged), first come, first served in index order;
 * 2. equal `content` (moved or restyled), each item of `b` taking the waiting one it scores best with (`score`), the
 *    first on a tie;
 * 3. the pairs so far that keep their order (`inOrderRun`) split both lists into gaps; items in different gaps whose
 *    shared words reach SIMILARITY_THRESHOLD pair, best first, then nearest in index, then lowest indices (moved and
 *    edited);
 * 4. inside each gap, the items left align in order by the greatest total `score` (any two of a group may pair, so a
 *    rewritten item still pairs by its place), the earliest pairs on a tie;
 * 5. items left whose shared words reach SIMILARITY_THRESHOLD pair, as in 3 (swapped inside a gap);
 * 6. items left with an equal `frame` (replaced in place), first come.
 *
 * Deterministic: integer scores and explicit tie-breaks, so the same items give the same pairs.
 */
export function pairItems(a: readonly PairingItem[], b: readonly PairingItem[]): Pairing {
    // partnerOfA[i]: the b index paired with a[i], or -1.
    const partnerOfA: number[] = new Array<number>(a.length).fill(-1);
    const partnerOfB: number[] = new Array<number>(b.length).fill(-1);
    const pair = (i: number, j: number): void => {
        partnerOfA[i] = j;
        partnerOfB[j] = i;
    };

    // Pairs the unpaired items with equal `field` (and group): each item of b takes the best-scoring waiting one, the
    // first on a tie; `scored` false takes the first.
    const pairEqual = (field: "id" | "exact" | "content" | "frame", scored: boolean): void => {
        const waiting = new Map<string, number[]>();

        for (const [i, item] of a.entries()) {
            const key = item[field];

            if (partnerOfA[i] === -1 && key !== undefined) {
                const queue = waiting.get(`${item.group}\u0000${key}`) ?? [];

                queue.push(i);
                waiting.set(`${item.group}\u0000${key}`, queue);
            }
        }

        for (const [j, item] of b.entries()) {
            const key = item[field];
            const queue = key === undefined || partnerOfB[j] !== -1 ? undefined : waiting.get(`${item.group}\u0000${key}`);
            let chosen = -1;
            let best = -1;

            for (const [position, i] of (queue ?? []).entries()) {
                const value = scored ? score(a[i] ?? item, item) : 0;

                if (value > best) {
                    best = value;
                    chosen = position;
                }

                if (!scored) {
                    break;
                }
            }

            const i = chosen === -1 ? undefined : queue?.splice(chosen, 1)[0];

            if (i !== undefined) {
                pair(i, j);
            }
        }
    };

    // Pairs unpaired items of one group whose shared words reach SIMILARITY_THRESHOLD, best first, when `allowed`.
    const pairSimilar = (allowed: (i: number, j: number) => boolean): void => {
        const candidates: { i: number; j: number; similarity: number }[] = [];

        for (const [i, itemA] of a.entries()) {
            for (const [j, itemB] of b.entries()) {
                if (partnerOfA[i] !== -1 || partnerOfB[j] !== -1 || itemA.group !== itemB.group || !allowed(i, j)) {
                    continue;
                }

                const similarity = dice(itemA, itemB);

                if (similarity >= SIMILARITY_THRESHOLD) {
                    candidates.push({ i, j, similarity });
                }
            }
        }

        candidates.sort((x, y) => y.similarity - x.similarity || Math.abs(x.i - x.j) - Math.abs(y.i - y.j) || x.i - y.i || x.j - y.j);
        for (const { i, j } of candidates) {
            if (partnerOfA[i] === -1 && partnerOfB[j] === -1) {
                pair(i, j);
            }
        }
    };

    pairEqual("id", false);
    pairEqual("exact", false);
    pairEqual("content", true);
    // The gaps: gapOfA[i] counts the in-order pairs before a[i], so two items in one gap have equal counts.
    const settled: [number, number][] = [];

    for (const [j, i] of partnerOfB.entries()) {
        if (i !== -1) {
            settled.push([i, j]);
        }
    }

    const anchorsA = new Set(inOrderRun(settled));
    const anchors: [number, number][] = [];

    for (const [i, j] of settled) {
        if (anchorsA.has(i)) {
            anchors.push([i, j]);
        }
    }

    // The anchors increase in both lists, so one walk along each list counts them.
    const gapOfA: number[] = [];
    const gapOfB: number[] = [];

    for (const [side, gaps, length] of [
        [0, gapOfA, a.length],
        [1, gapOfB, b.length],
    ] as const) {
        let passed = 0;

        for (let index = 0; index < length; index++) {
            while ((anchors[passed]?.[side] ?? length) < index) {
                passed++;
            }

            gaps.push(passed);
        }
    }

    pairSimilar((i, j) => gapOfA[i] !== gapOfB[j]);
    // Each gap's unpaired items aligned in order by the greatest total score: best[x][y] over a's items from x and b's
    // from y, filled from the end so the walk from the start takes the earliest pairs on a tie.
    for (let gap = 0; gap <= anchors.length; gap++) {
        const inGapA: number[] = [];
        const inGapB: number[] = [];

        for (const [i, partner] of partnerOfA.entries()) {
            if (partner === -1 && gapOfA[i] === gap) {
                inGapA.push(i);
            }
        }

        for (const [j, partner] of partnerOfB.entries()) {
            if (partner === -1 && gapOfB[j] === gap) {
                inGapB.push(j);
            }
        }

        if (inGapA.length === 0 || inGapB.length === 0) {
            continue;
        }

        const width = inGapB.length + 1;
        const best = new Array<number>((inGapA.length + 1) * width).fill(0);
        const pairScore = (x: number, y: number): number => {
            const itemA = a[inGapA[x] ?? -1];
            const itemB = b[inGapB[y] ?? -1];

            return itemA === undefined || itemB === undefined || itemA.group !== itemB.group ? -1 : score(itemA, itemB);
        };

        for (let x = inGapA.length - 1; x >= 0; x--) {
            for (let y = inGapB.length - 1; y >= 0; y--) {
                const together = pairScore(x, y);

                best[x * width + y] = Math.max(together < 0 ? 0 : together + (best[(x + 1) * width + y + 1] ?? 0), best[(x + 1) * width + y] ?? 0, best[x * width + y + 1] ?? 0);
            }
        }

        // The walk: pair when pairing reaches the best total, else skip a's item, else b's.
        let x = 0;
        let y = 0;

        while (x < inGapA.length && y < inGapB.length) {
            const together = pairScore(x, y);
            const here = best[x * width + y] ?? 0;

            if (together >= 0 && together + (best[(x + 1) * width + y + 1] ?? 0) === here) {
                pair(inGapA[x] ?? 0, inGapB[y] ?? 0);
                x++;
                y++;
            } else if ((best[(x + 1) * width + y] ?? 0) === here) {
                x++;
            } else {
                y++;
            }
        }
    }

    pairSimilar(() => true);
    pairEqual("frame", false);
    const pairs: [number, number][] = [];
    const removed: number[] = [];
    const added: number[] = [];

    for (const [j, i] of partnerOfB.entries()) {
        if (i === -1) {
            added.push(j);
        } else {
            pairs.push([i, j]);
        }
    }

    for (const [i, j] of partnerOfA.entries()) {
        if (j === -1) {
            removed.push(i);
        }
    }

    return { pairs, removed, added };
}

/**
 * The pairs that keep their order in both lists: the longest run of `pairs` ([index in a, index in b]) increasing in
 * both, as the set of their `a` indices. Of equally long runs it keeps the one whose items moved least (the sum of
 * |rank in a - rank in b| over the run, ranks counted among the paired items so an insertion before them does not
 * count; then the sum of |index in a - index in b|), then the one ending at, and coming from, the smaller `b` index.
 * O(n²), for slides of a deck, objects of a slide or rows of a table.
 */
export function inOrderRun(pairs: readonly (readonly [number, number])[]): Set<number> {
    // Rank of each pair in b's order, then the pairs in a's order.
    const ranked: { a: number; b: number; rankB: number }[] = [];

    for (const [rankB, [i, j]] of [...pairs].sort((x, y) => x[1] - y[1]).entries()) {
        ranked.push({ a: i, b: j, rankB });
    }

    ranked.sort((x, y) => x.a - y.a);
    // One integer per pair: the rank displacement, then the index displacement, which no sum of the latter reaches.
    let largest = 0;

    for (const pair of ranked) {
        largest = Math.max(largest, pair.a, pair.b);
    }

    const scale = (ranked.length + 1) * (largest + 1);
    // For the best run ending at each pair: its length, its total displacement and the pair before it (-1: none).
    const length: number[] = [];
    const displacement: number[] = [];
    const previous: number[] = [];
    let best = -1;

    for (const [k, pair] of ranked.entries()) {
        const own = Math.abs(k - pair.rankB) * scale + Math.abs(pair.a - pair.b);

        length.push(1);
        displacement.push(own);
        previous.push(-1);
        for (let l = 0; l < k; l++) {
            const before = ranked[l];
            const lengthL = (length[l] ?? 0) + 1;
            const displacementL = (displacement[l] ?? 0) + own;
            const current = previous[k] ?? -1;

            if (before === undefined || before.b >= pair.b) {
                continue;
            }

            if (lengthL > (length[k] ?? 0) || (lengthL === length[k] && (displacementL < (displacement[k] ?? 0) || (displacementL === displacement[k] && current !== -1 && before.b < (ranked[current]?.b ?? 0))))) {
                length[k] = lengthL;
                displacement[k] = displacementL;
                previous[k] = l;
            }
        }

        const bestPair = ranked[best];

        if (bestPair === undefined || (length[k] ?? 0) > (length[best] ?? 0) || (length[k] === length[best] && ((displacement[k] ?? 0) < (displacement[best] ?? 0) || (displacement[k] === displacement[best] && pair.b < bestPair.b)))) {
            best = k;
        }
    }

    const kept = new Set<number>();

    for (let k = best; k !== -1; k = previous[k] ?? -1) {
        const pair = ranked[k];

        if (pair !== undefined) {
            kept.add(pair.a);
        }
    }

    return kept;
}

/**
 * The item of `original` that `copy` copies: the first with an equal whole value, else the first with equal content
 * (moved or restyled only), else the one it shares the most words with at COPY_SIMILARITY or more (copied, then
 * edited), the first on a tie. Unlike pairAcross, several copies may name one original.
 */
export function copySource(original: readonly PairingItem[], copy: PairingItem): { kind: "copy"; index: number } | { kind: "none" } {
    let content: number | undefined;
    let similar: number | undefined;
    let best = COPY_SIMILARITY;

    for (const [index, item] of original.entries()) {
        if (item.group !== copy.group) {
            continue;
        }

        if (item.exact === copy.exact) {
            return { kind: "copy", index };
        }

        if (content === undefined && item.content === copy.content) {
            content = index;
        }

        const similarity = dice(item, copy);

        if (similarity > best || (similarity === best && similar === undefined)) {
            best = similarity;
            similar = index;
        }
    }

    const index = content ?? similar;

    return index === undefined ? { kind: "none" } : { kind: "copy", index };
}

/**
 * Pairs items removed from one list with items added to another (objects moved between slides), one to one: equal
 * `id` first, then equal `exact`, then equal `content`, then shared words at or above CROSS_SLIDE_SIMILARITY, best first, then the lower
 * index in `removed`, then in `added`. Items of different groups never pair. Pairs as [index in removed, index in added].
 */
export function pairAcross(removed: readonly PairingItem[], added: readonly PairingItem[]): [number, number][] {
    const candidates: { i: number; j: number; rank: number; similarity: number }[] = [];

    for (const [i, itemA] of removed.entries()) {
        for (const [j, itemB] of added.entries()) {
            const similarity = dice(itemA, itemB);
            const rank = itemA.id !== undefined && itemA.id === itemB.id ? 3 : itemA.exact === itemB.exact ? 2 : itemA.content === itemB.content ? 1 : 0;

            if (itemA.group === itemB.group && (rank > 0 || similarity >= CROSS_SLIDE_SIMILARITY)) {
                candidates.push({ i, j, rank, similarity });
            }
        }
    }

    candidates.sort((x, y) => y.rank - x.rank || y.similarity - x.similarity || x.i - y.i || x.j - y.j);
    const takenA = new Set<number>();
    const takenB = new Set<number>();
    const pairs: [number, number][] = [];

    for (const { i, j } of candidates) {
        if (!takenA.has(i) && !takenB.has(j)) {
            takenA.add(i);
            takenB.add(j);
            pairs.push([i, j]);
        }
    }

    return pairs;
}
