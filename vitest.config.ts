// `npm test` (Vitest, on Node). The tests import the package sources; nothing needs a build.
import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";
import { SOURCE_HOOKS, sourcePaths } from "./scripts/sourcePaths.ts";

const aliases: { find: RegExp; replacement: string }[] = [];

// `@pdflapas/*` resolves to its source through the tsconfig paths, as for tsc and the scripts. Exact matches only, so
// `@pdflapas/pptxgenjs` does not also rewrite `@pdflapas/pptxgenjs/html`.
for (const [specifier, source] of sourcePaths()) {
    aliases.push({ find: new RegExp(`^${specifier.replaceAll("/", "\\/")}$`), replacement: source });
}

export default defineConfig({
    resolve: { alias: aliases },
    test: {
        include: ["tests/**/*.test.{ts,tsx}"],
        // tests/bun/ covers @pdflapas/native's bun:ffi binding and runs under Bun only (`bun test tests/bun`).
        exclude: ["tests/bun/**", "**/node_modules/**"],
        setupFiles: ["tests/matchers.ts"],
        // One process per file. A pool's worker threads, and the CLIs the tests spawn, load the sources outside Vite, so
        // each process registers the source hooks for them.
        pool: "forks",
        execArgv: ["--import", SOURCE_HOOKS],
        // The heavy files take 1-2 GB each, so at most 6 run at once (the full suite is given 16 GB locally, systemd-run -p
        // MemoryMax=16G). Each also keeps about 4 cores busy (Chromium, worker pools, V8 compiling WASM in the background),
        // and the timed tests (#671) assume it gets them: a 4-core CI runner runs one file at a time, as bun test did.
        maxWorkers: Math.max(1, Math.min(6, Math.floor(availableParallelism() / 4))),
    },
});
