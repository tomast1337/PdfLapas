// Myers' O(ND) difference algorithm ("An O(ND) Difference Algorithm and Its Variations", 1986) over two sequences of
// keys: the shortest edit script, D deletions and insertions, between them.

/** One step of an edit script: an element both sequences keep, one only the first has, or one only the second has. */
export type EditStep = { kind: "equal"; a: number; b: number } | { kind: "delete"; a: number } | { kind: "insert"; b: number };

/**
 * Rounds (deletions plus insertions) the search runs before it gives up on the shortest script: the trace grows with
 * their square, so two 10k-word texts rewritten end to end took 1.7 GB (#1023). 4,096 rounds keep it under 70 MB.
 */
// shortcut: past the bound the script keeps only the common prefix and suffix, which over-reports a large rewrite;
// switch to linear-space divide-and-conquer Myers if such diffs need to be minimal.
const MAX_EDIT_ROUNDS = 4096;

/**
 * The shortest edit script turning `a` into `b`, in order, elements compared with `===`. Deterministic: of equally
 * short scripts it takes the one the forward greedy search reaches first, which deletes before it inserts at a change.
 * Past `MAX_EDIT_ROUNDS` changes, the common prefix and suffix are kept and everything between them is deleted, then
 * inserted.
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

    for (let d = 0; d <= max && d <= MAX_EDIT_ROUNDS && rounds < 0; d++) {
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

    if (rounds < 0) {
        const script: EditStep[] = [];
        let prefix = 0;
        let suffix = 0;

        while (prefix < n && prefix < m && a[prefix] === b[prefix]) {
            prefix++;
        }

        while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) {
            suffix++;
        }

        for (let index = 0; index < prefix; index++) {
            script.push({ kind: "equal", a: index, b: index });
        }

        for (let index = prefix; index < n - suffix; index++) {
            script.push({ kind: "delete", a: index });
        }

        for (let index = prefix; index < m - suffix; index++) {
            script.push({ kind: "insert", b: index });
        }

        for (let index = suffix; index > 0; index--) {
            script.push({ kind: "equal", a: n - index, b: m - index });
        }

        return script;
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
