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
        // The heavy files (Chromium, WASM decks, worker pools) take 1-2 GB each: 6 at a time stay under the 16 GB the
        // full suite is given locally (systemd-run -p MemoryMax=16G) and fit a CI runner's cores.
        maxWorkers: Math.min(6, availableParallelism()),
    },
});
