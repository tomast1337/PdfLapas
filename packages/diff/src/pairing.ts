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
