// Myers' O(ND) difference algorithm ("An O(ND) Difference Algorithm and Its Variations", 1986) over two sequences of
// keys: the shortest edit script, D deletions and insertions, between them.

/** One step of an edit script: an element both sequences keep, one only the first has, or one only the second has. */
export type EditStep = { kind: "equal"; a: number; b: number } | { kind: "delete"; a: number } | { kind: "insert"; b: number };

/**
 * The shortest edit script turning `a` into `b`, in order, elements compared with `===`. Deterministic: of equally
 * short scripts it takes the one the forward greedy search reaches first, which deletes before it inserts at a change.
 */
export function myersDiff(a: readonly string[], b: readonly string[]): EditStep[] {
    const n = a.length;
    const m = b.length;
    const max = n + m;
    // v[k + max]: the furthest x reached on diagonal k (k = x - y) in the current round.
    const v = new Int32Array(2 * max + 2);
    // trace[d]: v over diagonals -d..d before round d, which the walk back reads (O(D²) memory, not O(D·(N+M))).
    const trace: Int32Array[] = [];
    let rounds = -1;

    for (let d = 0; d <= max && rounds < 0; d++) {
        trace.push(v.slice(max - d, max + d + 1));
        for (let k = -d; k <= d; k += 2) {
            const down = k === -d || (k !== d && (v[k - 1 + max] ?? 0) < (v[k + 1 + max] ?? 0));
            let x = down ? (v[k + 1 + max] ?? 0) : (v[k - 1 + max] ?? 0) + 1;
            let y = x - k;

            while (x < n && y < m && a[x] === b[y]) {
                x++;
                y++;
            }

            v[k + max] = x;
            if (x >= n && y >= m) {
                rounds = d;
                break;
            }
        }
    }

    // Walk back from (n, m): each round ends in a diagonal run of equal elements after one deletion or insertion.
    const steps: EditStep[] = [];
    let x = n;
    let y = m;

    for (let d = rounds; d > 0; d--) {
        const before = trace[d];

        if (before === undefined) {
            throw new Error(`myersDiff: no trace for round ${d}, which the search above recorded`);
        }

        const k = x - y;
        const down = k === -d || (k !== d && (before[k - 1 + d] ?? 0) < (before[k + 1 + d] ?? 0));
        const previousK = down ? k + 1 : k - 1;
        const previousX = before[previousK + d] ?? 0;
        const previousY = previousX - previousK;

        while (x > previousX && y > previousY) {
            x--;
            y--;
            steps.push({ kind: "equal", a: x, b: y });
        }

        if (down) {
            y--;
            steps.push({ kind: "insert", b: y });
        } else {
            x--;
            steps.push({ kind: "delete", a: x });
        }
    }

    // Round 0 is the common prefix.
    while (x > 0 && y > 0) {
        x--;
        y--;
        steps.push({ kind: "equal", a: x, b: y });
    }

    return steps.reverse();
}

/**
 * Pairs the elements of two sequences: those the edit script keeps, then, inside each stretch of changes, the deleted
 * and inserted elements one to one in order (a changed element facing its replacement). Pairs in order of `b`.
 */
export function pairInOrder(a: readonly string[], b: readonly string[]): [number, number][] {
    const pairs: [number, number][] = [];
    let deleted: number[] = [];
    let inserted: number[] = [];

    for (const step of [...myersDiff(a, b), { kind: "end" } as const]) {
        if (step.kind === "delete") {
            deleted.push(step.a);
            continue;
        }

        if (step.kind === "insert") {
            inserted.push(step.b);
            continue;
        }

        for (let index = 0; index < Math.min(deleted.length, inserted.length); index++) {
            pairs.push([deleted[index] ?? 0, inserted[index] ?? 0]);
        }

        deleted = [];
        inserted = [];
        if (step.kind === "equal") {
            pairs.push([step.a, step.b]);
        }
    }

    return pairs;
}
