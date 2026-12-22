// Builds every workspace package into packages/<name>/dist, in dependency order: each package's
// declarations resolve its @pdflapas/* dependencies from their already-built dist, as consumers will.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const projectRoot = resolve(import.meta.dirname, "..");
const packagesDirectory = resolve(projectRoot, "packages");

/** Source entrypoints (relative to the package's src/) per package, in dependency order. */
const PACKAGES = [
    { name: "model", entrypoints: ["index"] },
    { name: "puppeteer", entrypoints: ["index"] },
    // Before pptxgenjs: its Node entry's default renderer.
    { name: "wasm", entrypoints: ["browser", "node", "nodeWorker"] },
    { name: "pptxgenjs", entrypoints: ["index", "html", "modelHtml", "core/browser", "core/node"] },
    // After pptxgenjs: its command line (the package's bins, #789) imports it, an optional peer dependency.
    { name: "diff", entrypoints: ["index", "cli/diffDecks", "cli/blackline", "cli/snapshot"] },
    { name: "pdfkit", entrypoints: ["browser", "node", "nodeWorker"] },
    { name: "react", entrypoints: ["index"] },
    // bun.ts imports bun:ffi, so its declarations build with Bun's types.
    { name: "native", entrypoints: ["index", "bun", "node"], types: ["node", "bun"] },
] as { name: string; entrypoints: string[]; types?: string[] }[];

/** Bundles only the "bun" export condition loads: they may import bun:* modules. */
const BUN_ONLY = ["native/dist/bun.js"];

const RELATIVE_SPECIFIER = /(\bfrom\s*|\bimport\(\s*)(["'])(\.{1,2}\/[^"']*)\2/g;

/** Bundles that must load in a browser: no puppeteer, jsdom or node:* imports. */
const BROWSER_SAFE = ["model/dist/index.js", "diff/dist/index.js", "pptxgenjs/dist/html.js", "pptxgenjs/dist/modelHtml.js", "pptxgenjs/dist/core/browser.js", "wasm/dist/browser.js", "pdfkit/dist/browser.js"];

async function declarationFiles(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = await Promise.all(
        entries.map(entry => {
            const path = resolve(directory, entry.name);

            return entry.isDirectory() ? declarationFiles(path) : path.endsWith(".d.ts") ? [path] : [];
        }),
    );

    return files.flat();
}

const configDirectory = await mkdtemp(join(tmpdir(), "pdflapas-build-"));

try {
    for (const { name, entrypoints, types } of PACKAGES) {
        const packageDirectory = resolve(packagesDirectory, name);
        const outputDirectory = resolve(packageDirectory, "dist");

        if (outputDirectory === packageDirectory) {
            throw new Error("Refusing to clean a package root");
        }

        await rm(outputDirectory, { recursive: true, force: true });

        // Throws with esbuild's own messages when the bundle fails.
        const bundle = await build({
            entryPoints: entrypoints.map(entry => resolve(packageDirectory, `src/${entry}.ts`)),
            outdir: outputDirectory,
            platform: "node",
            format: "esm",
            bundle: true,
            // Dependencies, including the other @pdflapas packages, stay imports.
            packages: "external",
            // The root tsconfig maps @pdflapas/* to sources for development; never inline them. bun:* is the runtime's own.
            external: ["@pdflapas/*", "bun:*"],
            // `packages: "external"` also keeps "#src/..." subpath imports external; resolve them through the package's
            // imports map, to its own sources, so they are inlined.
            plugins: [
                {
                    name: "inline-src-imports",
                    setup: build => {
                        build.onResolve({ filter: /^#src\// }, ({ path, importer }) => {
                            const resolved = createRequire(importer).resolve(path);
                            const mainEntry = resolve(packageDirectory, "src/index.ts");

                            // Another entry that imports the main one (pptxgenjs/core/node) imports its bundle, so module
                            // state such as the shared default renderer is not duplicated. dist/ mirrors src/.
                            if (resolved === mainEntry && entrypoints.includes("index")) {
                                return { path: relative(dirname(importer), mainEntry).replaceAll("\\", "/").replace(/\.ts$/, ".js"), external: true };
                            }

                            return { path: resolved };
                        });
                    },
                },
            ],
            // A separate dist/*.js.map, packed with the bundle: an inline map was ~85% of every file, read on each load
            // (#1101). `node --enable-source-maps` and bundlers still follow the sourceMappingURL comment.
            sourcemap: "linked",
            minify: true,
            metafile: true,
            logLevel: "warning",
        });

        // No `paths` here: @pdflapas/* imports resolve through node_modules to the dist declarations built above.
        const config = join(configDirectory, `${name}.json`);

        await writeFile(
            config,
            JSON.stringify({
                extends: resolve(projectRoot, "tsconfig.build.json"),
                compilerOptions: { ...(types ? { types } : {}), paths: {}, outDir: outputDirectory, rootDir: resolve(packageDirectory, "src"), typeRoots: [resolve(projectRoot, "node_modules/@types")] },
                include: [resolve(packageDirectory, "src/**/*.ts")],
            }),
        );
        const declarations = spawnSync(process.execPath, [resolve(projectRoot, "node_modules/typescript/bin/tsc"), "-p", config], { cwd: projectRoot, stdio: "inherit" });

        if (declarations.status !== 0) {
            throw new Error(`Type declaration build failed for ${name}`);
        }

        console.log(`Built ${Object.keys(bundle.metafile.outputs).length} JavaScript artifact(s) and TypeScript declarations in packages/${name}/dist/`);
    }
} finally {
    await rm(configDirectory, { recursive: true, force: true });
}

// The compatibility layer ships the pinned PptxGenJS declarations its public types are written against.
const pptxDirectory = resolve(packagesDirectory, "pptxgenjs/dist");
const pptxTypeSource = resolve(projectRoot, "node_modules/pptxgenjs/types/index.d.ts");
const pptxTypeTarget = resolve(pptxDirectory, "pptxgenjs.d.ts");
const pptxTypes = await readFile(pptxTypeSource, "utf8");

if (!pptxTypes.includes("Type definitions for pptxgenjs 4.0.1")) {
    throw new Error("Expected the pinned pptxgenjs@4.0.1 type declarations");
}

await copyFile(pptxTypeSource, pptxTypeTarget);
await mkdir(resolve(pptxDirectory, "THIRD_PARTY_LICENSES"), { recursive: true });
await copyFile(resolve(projectRoot, "node_modules/pptxgenjs/LICENSE"), resolve(pptxDirectory, "THIRD_PARTY_LICENSES/PptxGenJS.txt"));

for (const declarationFile of await declarationFiles(pptxDirectory)) {
    if (declarationFile === pptxTypeTarget) {
        continue;
    }

    const source = await readFile(declarationFile, "utf8");
    const relativeTypePath = relative(dirname(declarationFile), pptxTypeTarget)
        .replaceAll("\\", "/")
        .replace(/\.d\.ts$/, ".js");
    const importPath = relativeTypePath.startsWith(".") ? relativeTypePath : `./${relativeTypePath}`;
    const standalone = source.replace(/(["'])pptxgenjs\1/g, `"${importPath}"`);

    await writeFile(declarationFile, standalone);
}

const builtEntrypoint = resolve(pptxDirectory, "index.js");
const bundledSource = await readFile(builtEntrypoint, "utf8");

if (/from\s+["']pptxgenjs["']|require\(["']pptxgenjs["']\)/.test(bundledSource)) {
    throw new Error("The runtime bundle must not import pptxgenjs; it is a type-only development oracle");
}

if (/from\s+["']react(?:-dom)?(?:\/[^"']*)?["']|import\(["']react(?:-dom)?/.test(bundledSource)) {
    throw new Error("The core bundle must not import the optional React adapter");
}

for (const { name, entrypoints } of PACKAGES) {
    for (const entry of entrypoints) {
        const source = await readFile(resolve(packagesDirectory, name, `dist/${entry}.js`), "utf8");

        if (/\bBun\s*\./.test(source)) {
            throw new Error(`packages/${name}/dist/${entry}.js must not depend on Bun APIs; published packages support Node.js`);
        }

        // Every bare import must be a declared dependency, so consumers install it (and workspace packages were not inlined).
        const { dependencies = {}, peerDependencies = {} } = JSON.parse(await readFile(resolve(packagesDirectory, name, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
        // A specifier starts with a name character, so minified data such as `["from",y,b]` is not read as an import.
        const imported = [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([@\w][\w@./:-]*)["']/g)].map(match => match[1]!.match(/^(?:@[^/]+\/)?[^/]+/)![0]);
        // Only an entry the package maps to the "bun" condition may import a bun:* module (@pdflapas/native's bun:ffi).
        const runtime = BUN_ONLY.includes(`${name}/dist/${entry}.js`) ? /^(node|bun):/ : /^node:/;
        const undeclared = [...new Set(imported)].filter(specifier => !runtime.test(specifier) && !(specifier in dependencies) && !(specifier in peerDependencies));

        if (undeclared.length) {
            throw new Error(`packages/${name}/dist/${entry}.js imports undeclared dependencies: ${undeclared.join(", ")}`);
        }
    }
}

for (const browserSafe of BROWSER_SAFE) {
    const source = await readFile(resolve(packagesDirectory, browserSafe), "utf8");

    if (/from\s*["'](?:puppeteer|jsdom|node:|@pdflapas\/puppeteer)|import\(["'](?:puppeteer|jsdom|node:|@pdflapas\/puppeteer)|require\(["'](?:puppeteer|jsdom|node:|@pdflapas\/puppeteer)/.test(source)) {
        throw new Error(`The browser-safe ${browserSafe} bundle must not import puppeteer, jsdom or node:* modules`);
    }
}

// The WASM loaders resolve the binary next to themselves (dist/). scripts/test-package.ts fails a tarball without it.
const wasmBinary = resolve(packagesDirectory, "wasm/src/pdf_wasm_bg.wasm");

if (existsSync(wasmBinary)) {
    await copyFile(wasmBinary, resolve(packagesDirectory, "wasm/dist/pdf_wasm_bg.wasm"));
} else {
    console.warn("packages/wasm/src/pdf_wasm_bg.wasm is not built (npm run build:wasm); @pdflapas/wasm will not work");
}

// The WASM binary and the native library link MPL-2.0 crates (Stylo and its Servo crates): every package that ships
// either ships their notice. scripts/test-package.ts fails a tarball without it.
for (const directory of ["wasm/dist", "native/dist", "native-linux-x64-gnu", "native-linux-arm64-gnu", "native-linux-x64-musl", "native-linux-arm64-musl", "native-darwin-arm64", "native-darwin-x64", "native-win32-x64-msvc"]) {
    await copyFile(resolve(projectRoot, "THIRD_PARTY_NOTICES.md"), resolve(packagesDirectory, directory, "THIRD_PARTY_NOTICES.md"));
}

// MIT asks for the notice in every copy: each package gets the root LICENSE and a short README, which npm packs from
// the package root whatever its `files` says. scripts/release.ts fails a tarball without them.
for (const entry of await readdir(packagesDirectory, { withFileTypes: true })) {
    const directory = resolve(packagesDirectory, entry.name);

    if (!entry.isDirectory() || !existsSync(resolve(directory, "package.json"))) {
        continue;
    }

    const { name, description, repository } = JSON.parse(await readFile(resolve(directory, "package.json"), "utf8")) as { name: string; description: string; repository: { url: string } };
    const home = repository.url.replace(/^git\+/, "").replace(/\.git$/, "");

    await copyFile(resolve(projectRoot, "LICENSE"), resolve(directory, "LICENSE"));
    await writeFile(resolve(directory, "README.md"), `# ${name}\n\n${description}.\n\nPart of PdfLapas: ${home}. Install it from a release zip as the release's INSTALL.md says.\n\nMIT licensed; see LICENSE.\n`);
}

for (const { name } of PACKAGES) {
    for (const declarationFile of await declarationFiles(resolve(packagesDirectory, name, "dist"))) {
        // The vendored PptxGenJS declarations are copied verbatim; their only relative paths are in comments.
        if (declarationFile !== pptxTypeTarget) {
            // tsc keeps the sources' extensionless relative imports in the declarations it emits, and Node's own resolution
            // (`moduleResolution: "nodenext"`) needs the file named (#226). The sources stay extensionless; the shipped
            // declarations name `./x.js`, or `./x/index.js` for a folder, whichever was emitted.
            const declaration = await readFile(declarationFile, "utf8");
            const resolved = new Map<string, string>();

            for (const [, , , specifier] of declaration.matchAll(RELATIVE_SPECIFIER)) {
                if (!specifier || resolved.has(specifier) || specifier.endsWith(".js")) {
                    continue;
                }

                const base = resolve(dirname(declarationFile), specifier);

                if (existsSync(`${base}.d.ts`)) {
                    resolved.set(specifier, `${specifier}.js`);
                } else if (existsSync(join(base, "index.d.ts"))) {
                    resolved.set(specifier, `${specifier}/index.js`);
                } else {
                    throw new Error(`${declarationFile} imports ${specifier}, which has no emitted declaration`);
                }
            }

            const withExtensions = declaration.replace(RELATIVE_SPECIFIER, (match, prefix: string, quote: string, specifier: string) => {
                const target = resolved.get(specifier);

                return target ? `${prefix}${quote}${target}${quote}` : match;
            });

            await writeFile(declarationFile, withExtensions);
        }

        const source = await readFile(declarationFile, "utf8");

        if (/from\s+["']pptxgenjs["']|import\(["']pptxgenjs["']\)/.test(source)) {
            throw new Error(`Generated declaration still depends on pptxgenjs: ${declarationFile}`);
        }
    }
}

const entrypoint = await import(`${pathToFileURL(builtEntrypoint).href}?build-smoke=${Date.now()}`);

if (typeof entrypoint.default !== "function" || entrypoint.default !== entrypoint.PuppeteerGen) {
    throw new Error("Built entrypoint does not expose PuppeteerGen as its named and default export");
}

if (!entrypoint.PAGE_SIZES || !entrypoint.PPTX_DEFAULTS_VERSION || typeof entrypoint.closeDefaultRenderer !== "function") {
    throw new Error("Built entrypoint is missing public constants");
}

const htmlEntrypoint = await import(`${pathToFileURL(resolve(pptxDirectory, "html.js")).href}?build-smoke=${Date.now()}`);

if (typeof htmlEntrypoint.default !== "function" || htmlEntrypoint.default === entrypoint.default || "closeBrowser" in htmlEntrypoint) {
    throw new Error("Built html entrypoint must expose the core PuppeteerGen without Node adapters");
}
