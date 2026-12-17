// Lets Node run the TypeScript sources as Vitest and tsc read them, for the scripts and visual suites:
//   node --import ./scripts/sourceHooks.ts tests/visual/compare.ts
// Node strips types on its own, but the sources also use what only a bundler resolves: extensionless and directory
// imports, `@pdflapas/*` through the tsconfig paths, JSON imports without `with { type: "json" }`, parameter
// properties and JSX. esbuild (the build's bundler) compiles each .ts/.tsx file; nothing is bundled or written.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { transformSync } from "esbuild";
import { sourcePaths } from "./sourcePaths.ts";

const PACKAGE_SOURCES = sourcePaths();
// Tried in order after a path or #src/ specifier fails as written, as the bundler resolution of tsconfig.json does.
const EXTENSIONS = [".ts", ".tsx", "/index.ts", "/index.tsx"];

registerHooks({
    resolve(specifier, context, nextResolve) {
        const source = PACKAGE_SOURCES.get(specifier);

        if (source !== undefined) {
            return { url: pathToFileURL(source).href, shortCircuit: true };
        }

        try {
            return nextResolve(specifier, context);
        } catch (error) {
            if (!/^(\.{0,2}\/|#src\/|file:)/.test(specifier)) {
                throw error;
            }

            for (const extension of EXTENSIONS) {
                try {
                    return nextResolve(`${specifier}${extension}`, context);
                } catch {
                    // The next extension.
                }
            }

            throw error;
        }
    },
    load(url, context, nextLoad) {
        if (!url.startsWith("file:") || url.includes("/node_modules/")) {
            return nextLoad(url, context);
        }

        if (/\.json$/.test(url) && context.importAttributes.type === undefined) {
            return { format: "module", source: `export default ${readFileSync(fileURLToPath(url), "utf8")};`, shortCircuit: true };
        }

        const match = /\.(ts|tsx|mts)$/.exec(url);

        if (match === null) {
            return nextLoad(url, context);
        }

        const sourcefile = fileURLToPath(url);
        const { code } = transformSync(readFileSync(sourcefile, "utf8"), { loader: match[1] === "tsx" ? "tsx" : "ts", format: "esm", jsx: "automatic", target: "node22", sourcefile, sourcemap: "inline" });

        return { format: "module", source: code, shortCircuit: true };
    },
});
