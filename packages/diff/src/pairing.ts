// Which slide, or which object of a slide, in one deck is which in the other: content first, position second.

/** Two items whose shared words make up at least this share of their words (Dice's coefficient) are one item edited. */
export const SIMILARITY_THRESHOLD = 0.5;

/** What an item is compared by. */
export type PairingItem = {
    /** Items of different groups (object kinds) never pair. */
    group: string;
    /** The whole item: equal means unchanged. */
    exact: string;
    /** What it holds without where or how it is drawn: equal means moved or restyled only. */
    content: string;
    /** Its words, counted, for pairing an edited item. */
    tokens: ReadonlyMap<string, number>;
    tokenCount: number;
    /** Where it is drawn; an object with the same frame as one of the same group in the other deck replaced it. Absent: not paired by place. */
    frame?: string;
};

/** Pairs as [index in a, index in b], in order of b, and the indices nobody paired. */
export type Pairing = { pairs: [number, number][]; removed: number[]; added: number[] };

/**
 * Pairs the items of `a` and `b`, each pass over what earlier ones left: equal `exact`, equal `content`, then shared
 * tokens at or above SIMILARITY_THRESHOLD (best first, then nearest in index, then lowest indices), then an equal
 * `frame`, then position: items left between the same two pairs, in order. Equal keys pair first come, first served
 * in index order. Deterministic: the same items give the same pairs.
 */
export function pairItems(a: readonly PairingItem[], b: readonly PairingItem[]): Pairing {
    // partnerOfA[i]: the b index paired with a[i], or -1.
    const partnerOfA: number[] = new Array<number>(a.length).fill(-1);
    const partnerOfB: number[] = new Array<number>(b.length).fill(-1);

    // Pairs the unpaired items with equal `field` (and group), first come, first served in index order.
    const pairEqual = (field: "exact" | "content" | "frame"): void => {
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
            const i = key === undefined || partnerOfB[j] !== -1 ? undefined : waiting.get(`${item.group}\u0000${key}`)?.shift();

            if (i !== undefined) {
                partnerOfA[i] = j;
                partnerOfB[j] = i;
            }
        }
    };

    pairEqual("exact");
    pairEqual("content");
    // Edited items: every unpaired pair of one group scored by shared tokens, the best taken first.
    const candidates: { i: number; j: number; score: number }[] = [];

    for (const [i, itemA] of a.entries()) {
        for (const [j, itemB] of b.entries()) {
            if (partnerOfA[i] !== -1 || partnerOfB[j] !== -1 || itemA.group !== itemB.group || itemA.tokenCount === 0 || itemB.tokenCount === 0) {
                continue;
            }

            let shared = 0;

            for (const [token, count] of itemA.tokens) {
                shared += Math.min(count, itemB.tokens.get(token) ?? 0);
            }

            const score = (2 * shared) / (itemA.tokenCount + itemB.tokenCount);

            if (score >= SIMILARITY_THRESHOLD) {
                candidates.push({ i, j, score });
            }
        }
    }

    candidates.sort((x, y) => y.score - x.score || Math.abs(x.i - x.j) - Math.abs(y.i - y.j) || x.i - y.i || x.j - y.j);
    for (const { i, j } of candidates) {
        if (partnerOfA[i] === -1 && partnerOfB[j] === -1) {
            partnerOfA[i] = j;
            partnerOfB[j] = i;
        }
    }

    pairEqual("frame");
    // Position: what is left between the same two pairs (in order in both) pairs one to one in order, within a group.
    const bounds: [number, number][] = [];

    for (const [j, i] of partnerOfB.entries()) {
        if (i > (bounds[bounds.length - 1]?.[0] ?? -1)) {
            bounds.push([i, j]);
        }
    }

    let previousA = -1;
    let previousB = -1;

    for (const [nextA, nextB] of [...bounds, [a.length, b.length] as [number, number]]) {
        for (let j = previousB + 1; j < nextB; j++) {
            for (let i = previousA + 1; i < nextA && partnerOfB[j] === -1; i++) {
                if (partnerOfA[i] === -1 && a[i]?.group === b[j]?.group) {
                    partnerOfA[i] = j;
                    partnerOfB[j] = i;
                }
            }
        }

        previousA = nextA;
        previousB = nextB;
    }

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
