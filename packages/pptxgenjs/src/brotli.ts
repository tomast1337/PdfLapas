// A Brotli (RFC 7932) compressor for embedFonts' WOFF2 (#845), in plain TypeScript so the browser build needs no Node
// module and every runtime writes the same bytes. It finds matches with hash chains and one step of lazy matching, then
// writes each meta-block with one Huffman code per alphabet: no block splitting, context modelling or static
// dictionary, which a quality-9 encoder adds for 5 to 15% more on font tables.

// A meta-block holds at most 2^24 bytes (MNIBBLES 6); the window is 2^18 to 2^24 bytes, the reach of a distance.
const MAX_METABLOCK = 1 << 24;
// Meta-blocks start as chunks of at least 2 KB and merge while one set of codes costs less; a used symbol's code
// length takes about 5 bits of the meta-block header.
const CHUNK = 1 << 11;
const HEADER_BITS_PER_SYMBOL = 5;
const MIN_WINDOW_BITS = 18;
const MAX_WINDOW_BITS = 24;
const WINDOW_GAP = 16;
// Matches: at least 4 bytes, found through a 2^17-entry hash of the next 4 bytes and up to 48 earlier positions each.
const MIN_MATCH = 4;
const HASH_BITS = 17;
const HASH_MULTIPLIER = 0x1e35a7bd;
const MAX_CHAIN = 48;
// The distance the ring buffer starts with as the last one (RFC 7932 4).
const INITIAL_LAST_DISTANCE = 4;
// Alphabets: literals, insert-and-copy commands, distances (16 ring codes and 48 direct codes for 24-bit windows).
const LITERALS = 256;
const COMMANDS = 704;
const DISTANCES = 64;
const LITERAL_BITS = 8;
const COMMAND_BITS = 10;
const DISTANCE_BITS = 6;
const DIRECT_DISTANCE = 16;
const MAX_CODE_LENGTH = 15;
const MAX_CODE_LENGTH_CODE_LENGTH = 5;
// RFC 7932 5: the insert and copy length codes, their base lengths and extra bits.
const INSERT_BASE: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 8, 10, 14, 18, 26, 34, 50, 66, 98, 130, 194, 322, 578, 1090, 2114, 6210, 22594];
const INSERT_EXTRA: readonly number[] = [0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 12, 14, 24];
const COPY_BASE: readonly number[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 18, 22, 30, 38, 54, 70, 102, 134, 198, 326, 582, 1094, 2118];
const COPY_EXTRA: readonly number[] = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 24];
// The longest copy one command writes: copy code 23's base and 24 extra bits.
const MAX_COPY = 2118 + (1 << 24) - 1;
// RFC 7932 3.5: the order code length code lengths are stored in, and the fixed code each of those lengths (0 to 5)
// is written with, as (bit count, bits in stream order).
const CODE_LENGTH_ORDER: readonly number[] = [1, 2, 3, 4, 0, 5, 17, 6, 16, 7, 8, 9, 10, 11, 12, 13, 14, 15];
const CODE_LENGTH_CODE_BITS: readonly number[] = [2, 4, 3, 2, 2, 4];
const CODE_LENGTH_CODE_VALUES: readonly number[] = [0, 7, 3, 2, 1, 15];
const CODE_LENGTH_CODES = 18;
// Code length codes 16 (repeat the previous non-zero length, 2 extra bits) and 17 (repeat zero, 3 extra bits); the
// previous length starts as 8.
const REPEAT_PREVIOUS = 16;
const REPEAT_ZERO = 17;
const INITIAL_REPEATED_LENGTH = 8;

/** One insert-and-copy command: `insert` literals, then `copy` bytes from `distance` back; the last may copy nothing. */
type Command = { insert: number; copy: number; symbol: number; distanceSymbol: number; distanceExtra: number; distanceExtraBits: number };

/** Commands `first` to `end` (exclusive) as one meta-block of `bytes` bytes, with the symbol counts of each alphabet. */
type Block = { first: number; end: number; bytes: number; literals: Uint32Array; commands: Uint32Array; distances: Uint32Array };

/** Appends bits least significant first, as Brotli reads them. */
type BitWriter = { bytes: Uint8Array; length: number; bits: number; count: number };

function writeBits(writer: BitWriter, count: number, value: number): void {
    // At most 24 bits at a time over at most 7 pending ones: the sum stays a positive 31-bit integer.
    writer.bits |= value << writer.count;
    writer.count += count;

    while (writer.count >= 8) {
        if (writer.length === writer.bytes.length) {
            const grown = new Uint8Array(writer.bytes.length * 2);

            grown.set(writer.bytes);
            writer.bytes = grown;
        }

        writer.bytes[writer.length++] = writer.bits & 0xff;
        writer.bits >>>= 8;
        writer.count -= 8;
    }
}

/** The index of the largest of `bases` not above `length`. */
function lengthCode(bases: readonly number[], length: number): number {
    let code = bases.length - 1;

    while ((bases[code] ?? 0) > length) {
        code--;
    }

    return code;
}

/**
 * Huffman code lengths of `counts`, none above `limit`, 0 for an unused symbol. Ties break by symbol, so the same
 * counts give the same code; a code too deep is built again from counts raised to a floor that doubles.
 */
function codeLengths(counts: ArrayLike<number>, limit: number): Uint8Array {
    const lengths = new Uint8Array(counts.length);
    const symbols: number[] = [];

    for (let symbol = 0; symbol < counts.length; symbol++) {
        if ((counts[symbol] ?? 0) > 0) {
            symbols.push(symbol);
        }
    }

    if (symbols.length === 1) {
        lengths[symbols[0] ?? 0] = 1;
    }

    if (symbols.length < 2) {
        return lengths;
    }

    for (let floor = 1; ; floor *= 2) {
        const leaves = symbols.map(symbol => ({ symbol, weight: Math.max(counts[symbol] ?? 0, floor) }));

        leaves.sort((a, b) => a.weight - b.weight || a.symbol - b.symbol);
        // Two queues: leaves by weight, then the internal nodes in the order they were made, which is also by weight.
        // Node n < leaves.length is leaf n; node leaves.length + k is internal node k, whose children come before it.
        const weights: number[] = [];
        const children: number[] = [];
        let [leaf, internal] = [0, 0];

        for (let merge = 0; merge < leaves.length - 1; merge++) {
            let weight = 0;

            for (let pick = 0; pick < 2; pick++) {
                const leafWeight = leaf < leaves.length ? (leaves[leaf]?.weight ?? Infinity) : Infinity;
                const internalWeight = internal < weights.length ? (weights[internal] ?? Infinity) : Infinity;

                if (leafWeight <= internalWeight) {
                    children.push(leaf++);
                    weight += leafWeight;
                } else {
                    children.push(leaves.length + internal++);
                    weight += internalWeight;
                }
            }

            weights.push(weight);
        }

        const depths = new Uint8Array(leaves.length + weights.length);
        let deepest = 0;

        for (let node = weights.length - 1; node >= 0; node--) {
            const depth = (depths[leaves.length + node] ?? 0) + 1;

            for (const child of [children[node * 2] ?? 0, children[node * 2 + 1] ?? 0]) {
                depths[child] = depth;
            }

            deepest = Math.max(deepest, depth);
        }

        if (deepest <= limit) {
            for (const [index, entry] of leaves.entries()) {
                lengths[entry.symbol] = depths[index] ?? 0;
            }

            return lengths;
        }
    }
}

/** The canonical code of each symbol (RFC 7932 3.2), bit-reversed so writeBits() puts its first bit first. */
function canonicalCodes(lengths: Uint8Array): Uint32Array {
    const counts = new Uint32Array(MAX_CODE_LENGTH + 2);
    const next = new Uint32Array(MAX_CODE_LENGTH + 2);
    const codes = new Uint32Array(lengths.length);

    for (const length of lengths) {
        counts[length] = (counts[length] ?? 0) + 1;
    }

    counts[0] = 0;

    for (let length = 1; length <= MAX_CODE_LENGTH; length++) {
        next[length + 1] = ((next[length] ?? 0) + (counts[length] ?? 0)) << 1;
    }

    for (let symbol = 0; symbol < lengths.length; symbol++) {
        const length = lengths[symbol] ?? 0;

        if (length === 0) {
            continue;
        }

        const code = next[length] ?? 0;
        let reversed = 0;

        next[length] = code + 1;

        for (let bit = 0; bit < length; bit++) {
            reversed |= ((code >>> bit) & 1) << (length - 1 - bit);
        }

        codes[symbol] = reversed;
    }

    return codes;
}

/** Writes the prefix code of `counts` (RFC 7932 3.4 and 3.5) and returns its lengths and codes; a lone symbol costs 0 bits. */
function writePrefixCode(writer: BitWriter, counts: Uint32Array, alphabetBits: number): { lengths: Uint8Array; codes: Uint32Array } {
    const lengths = codeLengths(counts, MAX_CODE_LENGTH);
    let last = -1;
    let used = 0;

    for (let symbol = 0; symbol < lengths.length; symbol++) {
        if ((lengths[symbol] ?? 0) > 0) {
            last = symbol;
            used++;
        }
    }

    if (used < 2) {
        // A simple prefix code (HSKIP 1) of one symbol, which the decoder reads without bits.
        writeBits(writer, 2, 1);
        writeBits(writer, 2, 0);
        writeBits(writer, alphabetBits, Math.max(last, 0));

        return { lengths: new Uint8Array(lengths.length), codes: new Uint32Array(lengths.length) };
    }

    // A complex prefix code: each symbol's length up to the last used one, runs of zeros as repeat code 17 and runs of
    // the previous length as 16, coded with a code of its own whose lengths come first. Consecutive repeat codes of one
    // kind multiply (RFC 7932 3.5), so a run is written as base-8 (17) or base-4 (16) digits, most significant first.
    const tokens: { code: number; extra: number }[] = [];
    let previous = INITIAL_REPEATED_LENGTH;

    for (let symbol = 0; symbol <= last;) {
        const value = lengths[symbol] ?? 0;
        let run = 1;

        while (symbol + run <= last && lengths[symbol + run] === value) {
            run++;
        }

        symbol += run;

        if (value !== 0 && value !== previous) {
            tokens.push({ code: value, extra: 0 });
            previous = value;
            run--;
        }

        const [repeatCode, digitBits] = value === 0 ? [REPEAT_ZERO, 3] : [REPEAT_PREVIOUS, 2];

        // A run one past what one code of each digit count reaches is shortened by a literal, as Brotli's encoder does.
        if (run === (value === 0 ? 11 : 7)) {
            tokens.push({ code: value, extra: 0 });
            run--;
        }

        if (run < 3) {
            for (let index = 0; index < run; index++) {
                tokens.push({ code: value, extra: 0 });
            }

            continue;
        }

        const digits: { code: number; extra: number }[] = [];

        for (let rest = run - 3; ; rest--) {
            digits.push({ code: repeatCode, extra: rest & ((1 << digitBits) - 1) });
            rest >>>= digitBits;

            if (rest === 0) {
                break;
            }
        }

        for (let index = digits.length - 1; index >= 0; index--) {
            tokens.push(digits[index] ?? { code: 0, extra: 0 });
        }
    }

    const histogram = new Uint32Array(CODE_LENGTH_CODES);

    for (const token of tokens) {
        histogram[token.code] = (histogram[token.code] ?? 0) + 1;
    }

    const lengthLengths = codeLengths(histogram, MAX_CODE_LENGTH_CODE_LENGTH);
    let distinct = 0;

    for (const count of histogram) {
        distinct += count > 0 ? 1 : 0;
    }

    // The decoder stops reading code length code lengths once they form a complete code, so the trailing zeros are
    // left out; one lone code is no complete code, so then all 18 are written and its tokens take no bits.
    const lone = distinct === 1;
    let stored = CODE_LENGTH_CODES;

    while (!lone && stored > 0 && (lengthLengths[CODE_LENGTH_ORDER[stored - 1] ?? 0] ?? 0) === 0) {
        stored--;
    }

    writeBits(writer, 2, 0);

    for (let index = 0; index < stored; index++) {
        const length = lengthLengths[CODE_LENGTH_ORDER[index] ?? 0] ?? 0;

        writeBits(writer, CODE_LENGTH_CODE_BITS[length] ?? 0, CODE_LENGTH_CODE_VALUES[length] ?? 0);
    }

    const lengthCodes = canonicalCodes(lengthLengths);

    for (const token of tokens) {
        if (!lone) {
            writeBits(writer, lengthLengths[token.code] ?? 0, lengthCodes[token.code] ?? 0);
        }

        if (token.code === REPEAT_PREVIOUS || token.code === REPEAT_ZERO) {
            writeBits(writer, token.code === REPEAT_ZERO ? 3 : 2, token.extra);
        }
    }

    return { lengths, codes: canonicalCodes(lengths) };
}

/**
 * About the bits a meta-block of these counts takes: each alphabet's entropy, plus its prefix code's header at about
 * HEADER_BITS_PER_SYMBOL a used symbol, which is what splitting saves or costs.
 */
function blockCost(block: Block): number {
    let bits = 0;

    for (const counts of [block.literals, block.commands, block.distances]) {
        let total = 0;

        for (const count of counts) {
            total += count;
        }

        for (const count of counts) {
            if (count > 0) {
                bits += count * Math.log2(total / count) + HEADER_BITS_PER_SYMBOL;
            }
        }
    }

    return bits;
}

/** `data` as one Brotli stream: the same bytes for the same input. */
export function brotliCompress(data: Uint8Array): Uint8Array {
    let windowBits = MIN_WINDOW_BITS;

    while (windowBits < MAX_WINDOW_BITS && (1 << windowBits) - WINDOW_GAP < data.length) {
        windowBits++;
    }

    const maxDistance = (1 << windowBits) - WINDOW_GAP;
    const writer: BitWriter = { bytes: new Uint8Array(Math.max(1024, data.length >>> 2)), length: 0, bits: 0, count: 0 };
    const head = new Int32Array(1 << HASH_BITS).fill(-1);
    const previous = new Int32Array(data.length);
    let last = INITIAL_LAST_DISTANCE;
    let inserted = 0;

    // WBITS: 1, then WBITS - 17 in 3 bits.
    writeBits(writer, 1, 1);
    writeBits(writer, 3, windowBits - 17);

    for (let start = 0; start < data.length; start += MAX_METABLOCK) {
        const end = Math.min(data.length, start + MAX_METABLOCK);
        const commands: Command[] = [];
        let literalStart = start;
        let position = start;

        // The longest earlier match at `at` within the window and the meta-block, the last distance first.
        const match = (at: number): { length: number; distance: number } => {
            const limit = Math.min(end - at, MAX_COPY);
            let best = { length: 0, distance: 0 };

            if (limit < MIN_MATCH) {
                return best;
            }

            const lengthAt = (from: number): number => {
                let length = 0;

                while (length < limit && data[from + length] === data[at + length]) {
                    length++;
                }

                return length;
            };

            if (last <= at && last <= maxDistance) {
                const length = lengthAt(at - last);

                if (length >= MIN_MATCH) {
                    best = { length, distance: last };
                }
            }

            const key = Math.imul((data[at] ?? 0) | ((data[at + 1] ?? 0) << 8) | ((data[at + 2] ?? 0) << 16) | ((data[at + 3] ?? 0) << 24), HASH_MULTIPLIER) >>> (32 - HASH_BITS);
            let candidate = head[key] ?? -1;

            for (let tries = 0; tries < MAX_CHAIN && candidate >= 0 && at - candidate <= maxDistance && best.length < limit; tries++) {
                if (data[candidate + best.length] === data[at + best.length]) {
                    const length = lengthAt(candidate);

                    if (length > best.length) {
                        best = { length, distance: at - candidate };
                    }
                }

                candidate = previous[candidate] ?? -1;
            }

            return best.length >= MIN_MATCH ? best : { length: 0, distance: 0 };
        };

        // Every position up to `to` enters the hash chains, once.
        const insertUpTo = (to: number): void => {
            for (; inserted < to && inserted + MIN_MATCH <= data.length; inserted++) {
                const key = Math.imul((data[inserted] ?? 0) | ((data[inserted + 1] ?? 0) << 8) | ((data[inserted + 2] ?? 0) << 16) | ((data[inserted + 3] ?? 0) << 24), HASH_MULTIPLIER) >>> (32 - HASH_BITS);

                previous[inserted] = head[key] ?? -1;
                head[key] = inserted;
            }

            inserted = Math.max(inserted, to);
        };

        while (position < end) {
            insertUpTo(position);
            const found = match(position);

            if (found.length === 0) {
                position++;
                continue;
            }

            // Lazy matching: a longer match one byte on takes this byte as a literal instead.
            insertUpTo(position + 1);
            const next = position + 1 < end ? match(position + 1) : { length: 0, distance: 0 };

            if (next.length > found.length + 1) {
                position++;
                continue;
            }

            const insert = position - literalStart;
            const insertCode = lengthCode(INSERT_BASE, insert);
            const copyCode = lengthCode(COPY_BASE, found.length);
            // The last distance again is distance code 0: no distance at all in the commands that imply it (0 to 127).
            const repeat = found.distance === last;
            const implicit = repeat && insertCode < 8 && copyCode < 16;
            let cell: number;

            if (implicit) {
                cell = copyCode < 8 ? 0 : 64;
            } else if (insertCode < 8) {
                cell = copyCode < 8 ? 128 : copyCode < 16 ? 192 : 384;
            } else if (insertCode < 16) {
                cell = copyCode < 8 ? 256 : copyCode < 16 ? 320 : 512;
            } else {
                cell = copyCode < 8 ? 448 : copyCode < 16 ? 576 : 640;
            }

            let distance = { symbol: -1, extra: 0, bits: 0 };

            if (repeat && !implicit) {
                distance = { symbol: 0, extra: 0, bits: 0 };
            } else if (!repeat) {
                // A direct distance d (NPOSTFIX 0, NDIRECT 0): d + 3 is 1, a prefix bit, then `bits` extra bits.
                const value = found.distance + 3;
                const bits = 31 - Math.clz32(value) - 1;
                const prefix = (value >>> bits) & 1;

                distance = { symbol: DIRECT_DISTANCE + 2 * (bits - 1) + prefix, extra: value - ((2 + prefix) << bits), bits };
                last = found.distance;
            }

            commands.push({ insert, copy: found.length, symbol: cell + ((insertCode & 7) << 3) + (copyCode & 7), distanceSymbol: distance.symbol, distanceExtra: distance.extra, distanceExtraBits: distance.bits });
            position += found.length;
            literalStart = position;
        }

        if (literalStart < end) {
            // The meta-block ends after these literals: the copy length is not read past them, nor a distance.
            const insertCode = lengthCode(INSERT_BASE, end - literalStart);

            commands.push({ insert: end - literalStart, copy: 0, symbol: (insertCode < 8 ? 0 : insertCode < 16 ? 256 : 448) + ((insertCode & 7) << 3), distanceSymbol: -1, distanceExtra: 0, distanceExtraBits: 0 });
        }

        // Meta-blocks: the commands in chunks of at least CHUNK bytes, each merged into the one before while one set of
        // prefix codes for both is estimated to cost less than two; font tables differ too much for one code.
        const blocks: Block[] = [];
        let at = start;

        for (let first = 0; first < commands.length;) {
            const block: Block = { first, end: first, bytes: 0, literals: new Uint32Array(LITERALS), commands: new Uint32Array(COMMANDS), distances: new Uint32Array(DISTANCES) };

            while (block.end < commands.length && block.bytes < CHUNK) {
                const command = commands[block.end++] ?? { insert: 0, copy: 0, symbol: 0, distanceSymbol: -1, distanceExtra: 0, distanceExtraBits: 0 };

                block.commands[command.symbol] = (block.commands[command.symbol] ?? 0) + 1;

                for (let index = 0; index < command.insert; index++) {
                    const literal = data[at + index] ?? 0;

                    block.literals[literal] = (block.literals[literal] ?? 0) + 1;
                }

                if (command.distanceSymbol >= 0) {
                    block.distances[command.distanceSymbol] = (block.distances[command.distanceSymbol] ?? 0) + 1;
                }

                at += command.insert + command.copy;
                block.bytes += command.insert + command.copy;
            }

            first = block.end;
            const previousBlock = blocks[blocks.length - 1];

            if (previousBlock !== undefined) {
                const merged: Block = { ...previousBlock, end: block.end, bytes: previousBlock.bytes + block.bytes, literals: previousBlock.literals.slice(), commands: previousBlock.commands.slice(), distances: previousBlock.distances.slice() };

                for (const [into, from] of [
                    [merged.literals, block.literals],
                    [merged.commands, block.commands],
                    [merged.distances, block.distances],
                ] as const) {
                    for (let symbol = 0; symbol < into.length; symbol++) {
                        into[symbol] = (into[symbol] ?? 0) + (from[symbol] ?? 0);
                    }
                }

                if (blockCost(merged) <= blockCost(previousBlock) + blockCost(block)) {
                    blocks[blocks.length - 1] = merged;
                    continue;
                }
            }

            blocks.push(block);
        }

        at = start;

        for (const block of blocks) {
            // Meta-block header: ISLAST 0, MNIBBLES (4 to 6, the fewest that hold MLEN - 1), MLEN - 1, ISUNCOMPRESSED 0,
            // one block type per alphabet, NPOSTFIX 0, NDIRECT 0, the literal context mode, one literal and one distance tree.
            const length = block.bytes - 1;
            const nibbles = length < 1 << 16 ? 4 : length < 1 << 20 ? 5 : 6;

            writeBits(writer, 1, 0);
            writeBits(writer, 2, nibbles - 4);
            writeBits(writer, nibbles * 4, length);
            writeBits(writer, 1, 0);

            for (const field of [1, 1, 1, 2, 4, 2, 1, 1]) {
                writeBits(writer, field, 0);
            }

            const literalCode = writePrefixCode(writer, block.literals, LITERAL_BITS);
            const commandCode = writePrefixCode(writer, block.commands, COMMAND_BITS);
            const distanceCode = writePrefixCode(writer, block.distances, DISTANCE_BITS);

            for (let index = block.first; index < block.end; index++) {
                const command = commands[index] ?? { insert: 0, copy: 0, symbol: 0, distanceSymbol: -1, distanceExtra: 0, distanceExtraBits: 0 };
                const insertCode = lengthCode(INSERT_BASE, command.insert);
                const copyCode = command.copy === 0 ? 0 : lengthCode(COPY_BASE, command.copy);

                writeBits(writer, commandCode.lengths[command.symbol] ?? 0, commandCode.codes[command.symbol] ?? 0);
                writeBits(writer, INSERT_EXTRA[insertCode] ?? 0, command.insert - (INSERT_BASE[insertCode] ?? 0));
                writeBits(writer, COPY_EXTRA[copyCode] ?? 0, command.copy === 0 ? 0 : command.copy - (COPY_BASE[copyCode] ?? 0));

                for (let offset = 0; offset < command.insert; offset++) {
                    const literal = data[at + offset] ?? 0;

                    writeBits(writer, literalCode.lengths[literal] ?? 0, literalCode.codes[literal] ?? 0);
                }

                if (command.distanceSymbol >= 0) {
                    writeBits(writer, distanceCode.lengths[command.distanceSymbol] ?? 0, distanceCode.codes[command.distanceSymbol] ?? 0);
                    writeBits(writer, command.distanceExtraBits, command.distanceExtra);
                }

                at += command.insert + command.copy;
            }
        }
    }

    // The last meta-block: ISLAST 1, ISLASTEMPTY 1, then the stream ends on a byte boundary.
    writeBits(writer, 2, 3);
    writeBits(writer, (8 - writer.count) & 7, 0);

    return writer.bytes.slice(0, writer.length);
}
