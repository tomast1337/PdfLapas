// Where `@pdflapas/*` resolves when Node runs the sources: the root tsconfig.json paths, read by Vitest
// (vitest.config.ts) and by scripts/sourceHooks.ts, so the tests and scripts need no build.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "..");

/** For `node --import`: a child process that runs a TypeScript source (a CLI, a pool's worker) needs these hooks. */
export const SOURCE_HOOKS = pathToFileURL(resolve(ROOT, "scripts/sourceHooks.ts")).href;

/** Each `@pdflapas/*` specifier and the absolute path of its source entry under Node. */
export function sourcePaths(): Map<string, string> {
    // tsconfig.json has line comments and no "//" inside strings.
    const { compilerOptions } = JSON.parse(readFileSync(resolve(ROOT, "tsconfig.json"), "utf8").replace(/\/\/.*$/gm, "")) as { compilerOptions: { paths: Record<string, string[]> } };
    const paths = new Map<string, string>();

    for (const [specifier, [target]] of Object.entries(compilerOptions.paths)) {
        if (target === undefined) {
            continue;
        }

        // The paths name the source of a runtime-split package's "bun" condition (@pdflapas/native's bun:ffi binding),
        // which Node cannot load; Node takes the "node" condition's source beside it.
        paths.set(specifier, resolve(ROOT, target.replace(/\/bun\.ts$/, "/node.ts")));
    }

    return paths;
}
