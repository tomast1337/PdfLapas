// Builds the release zip: every public @pdflapas/* package as a tarball, their SHA256SUMS and an INSTALL.md with the
// package.json snippet that installs them from the zip. The project publishes no package to a registry (#458): a user
// unzips the release into their repository and npm installs the tarballs by `file:` path. See CONTRIBUTING.md, "Releases".
//
//   npm run release:zip            dry run: builds, packs, verifies, writes release/pdflapas-<version>.zip and installs it
//                                  in an empty npm consumer that renders a slide; uploads nothing
//   npm run release:zip -- --upload   the same, then attaches the zip to the v<version> GitHub release (the Release workflow)
//   --tag v<version>-rc.<n>        names the zip and the GitHub release after a release candidate of <version>, which
//                                  GitHub marks as a prerelease; the tarballs keep <version>
//
// Private packages are not released. @pdflapas/native's platform packages, once public, carry the library CI built for
// them: the Release workflow puts each one, checked against its build's checksum, in its package before this runs.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const PROJECT_ROOT = resolve(import.meta.dirname, "..");
const PACKAGES_DIR = resolve(PROJECT_ROOT, "packages");
const RELEASE_DIR = resolve(PROJECT_ROOT, "release");
const SCOPE = "@pdflapas/";
const WASM_PACKAGE = "@pdflapas/wasm";
const WASM_BINARY = "pdf_wasm_bg.wasm";
const WASM_SOURCE_DIR = resolve(PACKAGES_DIR, "wasm/src");
/** npm packs every file under this directory of the tarball. */
const TARBALL_ROOT = "package/";
const SHA256_HEX = /^[0-9a-f]{64}$/;
/** spawnSync's output cap: the packed WASM binary is read whole from tar. */
const MAX_OUTPUT = 256 * 1024 * 1024;

/** @pdflapas/native's platform packages, whose library only CI builds for every OS and CPU. */
export const NATIVE_PLATFORM = /^@pdflapas\/native-(linux|darwin|win32)-/;
const DEPENDENCY_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"] as const;
/** Where INSTALL.md tells users to unzip the release, relative to their package.json. */
const VENDOR_DIR = "vendor/pdflapas";
/** The discard port: nothing listens, so any @pdflapas/* lookup on a registry fails at once. */
const UNREACHABLE_REGISTRY = "http://127.0.0.1:9/";

export type Manifest = {
    readonly name: string;
    readonly version: string;
    readonly private?: boolean;
    /** Set on @pdflapas/native's platform packages: npm installs one only on its OS. */
    readonly os?: readonly string[];
    readonly main?: string;
    readonly types?: string;
    readonly exports?: unknown;
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly peerDependencies?: Readonly<Record<string, string>>;
    readonly optionalDependencies?: Readonly<Record<string, string>>;
};

export type WorkspacePackage = {
    readonly directory: string;
    readonly manifest: Manifest;
};

export type ReleaseOptions = {
    readonly upload: boolean;
    /** The tag to release under; `v<version>` when not given. */
    readonly tag: string | undefined;
};

/** The tag a release goes out under, and whether GitHub marks it as a prerelease. */
export type ReleaseTag = {
    readonly tag: string;
    /** What the zip and INSTALL.md are named after: the tag without its `v`. */
    readonly name: string;
    readonly prerelease: boolean;
};

/** What a user's package.json needs: every package by its tarball in `overrides`, and all but the platform packages in `dependencies`. */
export type InstallSnippet = {
    readonly dependencies: Readonly<Record<string, string>>;
    readonly overrides: Readonly<Record<string, string>>;
};

// ---- Pure checks (tests/release.test.ts) ----

export function parseOptions(argv: string[]): ReleaseOptions {
    const { values } = parseArgs({ args: argv, options: { upload: { type: "boolean", default: false }, tag: { type: "string" } }, strict: true, allowPositionals: false });

    return { upload: values.upload, tag: values.tag };
}

/**
 * `v<version>`, or a release candidate `v<version>-rc.<n>` of a release version: the candidate tests the upload and the
 * zip without a version bump, and its tarballs carry `<version>`. A version that is itself a prerelease (`1.0.0-rc.1`
 * in every package.json) takes only its own tag.
 */
export function releaseTag(version: string, tag: string | undefined): ReleaseTag {
    const expected = `v${version}`;
    const chosen = tag ?? expected;
    const candidatePrefix = `${expected}-rc.`;
    const candidate = !version.includes("-") && chosen.startsWith(candidatePrefix) && /^[1-9][0-9]*$/.test(chosen.slice(candidatePrefix.length));

    if (chosen !== expected && !candidate) {
        throw new Error(`Tag ${chosen} does not match the packages' version ${version}: tag ${expected}${version.includes("-") ? "" : ` or ${expected}-rc.<n>`} (CONTRIBUTING.md, "Releases")`);
    }

    return { tag: chosen, name: chosen.slice(1), prerelease: chosen.includes("-") };
}

export function parseManifest(text: string, where: string): Manifest {
    const value: unknown = JSON.parse(text);

    if (typeof value !== "object" || value === null || !("name" in value) || !("version" in value) || typeof value.name !== "string" || typeof value.version !== "string") {
        throw new Error(`${where} is not a package manifest with a string name and version`);
    }

    // Checked above: the fields this script reads are a name and version; the rest is read defensively.
    return value as Manifest;
}

/** The one version every released package shares; the Release workflow checks the same against the tag. */
export function releaseVersion(manifests: readonly Manifest[]): string {
    const versions = new Set(manifests.map(manifest => manifest.version));
    const [version] = versions;

    if (versions.size !== 1 || version === undefined) {
        const listed = manifests.map(manifest => `${manifest.name}@${manifest.version}`).join(", ");

        throw new Error(`Every released package must have the same version, found ${listed}. Bump them together (CONTRIBUTING.md, "Releases").`);
    }

    return version;
}

export function workspaceDependencies(manifest: Manifest): [string, string][] {
    const dependencies: [string, string][] = [];

    for (const field of DEPENDENCY_FIELDS) {
        for (const dependency of Object.entries(manifest[field] ?? {})) {
            if (dependency[0].startsWith(SCOPE)) {
                dependencies.push(dependency);
            }
        }
    }

    return dependencies;
}

/** The packages in batches from their @pdflapas/* dependencies: each batch depends only on earlier ones. */
export function releaseOrder(manifests: readonly Manifest[]): Manifest[][] {
    const names = new Set(manifests.map(manifest => manifest.name));

    for (const manifest of manifests) {
        const unknown: string[] = [];

        for (const [name] of workspaceDependencies(manifest)) {
            if (!names.has(name)) {
                unknown.push(name);
            }
        }

        if (unknown.length) {
            throw new Error(`${manifest.name} depends on ${unknown.join(", ")}, which is not in the release (unpublished or missing)`);
        }
    }

    const done = new Set<string>();
    const batches: Manifest[][] = [];
    let remaining = [...manifests];

    while (remaining.length) {
        const ready: Manifest[] = [];
        const waiting: Manifest[] = [];

        for (const manifest of remaining) {
            (workspaceDependencies(manifest).every(([name]) => done.has(name)) ? ready : waiting).push(manifest);
        }

        if (!ready.length) {
            throw new Error(`Dependency cycle between ${remaining.map(manifest => manifest.name).join(", ")}`);
        }

        ready.sort((a, b) => a.name.localeCompare(b.name));
        for (const manifest of ready) {
            done.add(manifest.name);
        }

        batches.push(ready);
        remaining = waiting;
    }

    return batches;
}

/** Every file path `main`, `types` and `exports` name, as a tarball entry. */
export function entryPointFiles(manifest: Manifest): string[] {
    const targets = (value: unknown): string[] => {
        if (typeof value === "string") {
            return [value];
        }

        if (typeof value === "object" && value !== null) {
            return Object.values(value).flatMap(targets);
        }

        return [];
    };
    const paths = [manifest.main, manifest.types, ...targets(manifest.exports)].filter(path => path !== undefined);

    return [...new Set(paths.map(path => `${TARBALL_ROOT}${path.replace(/^\.\//, "")}`))];
}

/**
 * What is wrong with a packed tarball: its manifest, its entry points, its LICENSE and README, for @pdflapas/wasm the binary and, when
 * `nativeLibraryRequired` (an upload), a native platform package's library. A dry run packs this host's library only.
 */
export function tarballProblems(source: Manifest, packedManifestText: string, files: readonly string[], packedWasmSha256: string | undefined, committedWasmSha256: string, nativeLibraryRequired: boolean): string[] {
    const packed = parseManifest(packedManifestText, `${source.name}'s packed package.json`);
    const problems: string[] = [];

    if (packed.name !== source.name || packed.version !== source.version) {
        problems.push(`packed as ${packed.name}@${packed.version}, expected ${source.name}@${source.version}`);
    }

    if (packedManifestText.includes("workspace:")) {
        problems.push(`its package.json still has a workspace: specifier`);
    }

    for (const [name, version] of workspaceDependencies(packed)) {
        if (version !== source.version) {
            problems.push(`depends on ${name}@${version}, expected exactly ${source.version}`);
        }
    }

    for (const file of entryPointFiles(packed)) {
        if (!files.includes(file)) {
            problems.push(`is missing ${file}, which its package.json points at (was it built?)`);
        }
    }

    // MIT asks for the notice in every copy; scripts/build.ts copies both into each package.
    for (const file of ["LICENSE", "README.md"]) {
        if (!files.includes(`${TARBALL_ROOT}${file}`)) {
            problems.push(`was packed without ${file} (was it built?)`);
        }
    }

    if (source.name === WASM_PACKAGE && packedWasmSha256 !== committedWasmSha256) {
        problems.push(`carries ${packedWasmSha256 === undefined ? "no" : `a different (${packedWasmSha256})`} dist/${WASM_BINARY}, expected sha256 ${committedWasmSha256}`);
    }

    // bun:ffi's suffix on the package's OS.
    const nativeLibrary = `pdflapas_native.${source.name.includes("-win32-") ? "dll" : source.name.includes("-darwin-") ? "dylib" : "so"}`;

    if (nativeLibraryRequired && NATIVE_PLATFORM.test(source.name) && !files.includes(`${TARBALL_ROOT}${nativeLibrary}`)) {
        problems.push(`carries no ${nativeLibrary}; upload from the Release workflow, which puts CI's library in the package`);
    }

    return problems.map(problem => `${source.name} ${problem}`);
}

export function parseCommittedHash(text: string): string {
    const [hash] = text.trim().split(/\s+/);

    if (hash === undefined || !SHA256_HEX.test(hash)) {
        throw new Error(`packages/wasm/src/${WASM_BINARY}.sha256 does not start with a sha256 hex digest`);
    }

    return hash;
}

export function tarballName(manifest: Manifest): string {
    return `${manifest.name.replace(/^@/, "").replace("/", "-")}-${manifest.version}.tgz`;
}

/**
 * Every package in `overrides` too: they depend on each other by version, and without an override npm asks the
 * registry for those versions, where they are not published. The platform packages stay out of `dependencies`: npm
 * refuses a direct dependency for another OS or CPU (EBADPLATFORM), and @pdflapas/native picks this host's one as an
 * optional dependency.
 */
export function installSnippet(manifests: readonly Manifest[]): InstallSnippet {
    const overrides: Record<string, string> = {};
    const dependencies: Record<string, string> = {};

    for (const manifest of manifests) {
        const spec = `file:${VENDOR_DIR}/${tarballName(manifest)}`;

        overrides[manifest.name] = spec;
        if (manifest.os === undefined) {
            dependencies[manifest.name] = spec;
        }
    }

    return { dependencies, overrides };
}

// ---- Commands ----

type Captured = {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
};

function capture(command: string[], cwd = PROJECT_ROOT): Captured {
    const child = spawnSync(command[0]!, command.slice(1), { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", maxBuffer: MAX_OUTPUT });

    if (child.error) {
        throw child.error;
    }

    return { exitCode: child.status ?? 1, stdout: child.stdout, stderr: child.stderr };
}

function output(command: string[], cwd = PROJECT_ROOT): string {
    const result = capture(command, cwd);

    if (result.exitCode !== 0) {
        throw new Error(`${command.join(" ")} failed with exit code ${result.exitCode}:\n${result.stderr}`);
    }

    return result.stdout.trimEnd();
}

/** Runs with the terminal attached, so its progress shows. */
function run(command: string[], cwd = PROJECT_ROOT): void {
    const child = spawnSync(command[0]!, command.slice(1), { cwd, stdio: "inherit" });

    if (child.error) {
        throw child.error;
    }

    if (child.status !== 0) {
        throw new Error(`${command.join(" ")} failed with exit code ${child.status}`);
    }
}

function sha256(bytes: Uint8Array): string {
    return createHash("sha256").update(bytes).digest("hex");
}

// ---- Steps ----

export async function readPackages(): Promise<WorkspacePackage[]> {
    const entries = await readdir(PACKAGES_DIR, { withFileTypes: true });
    const packages: WorkspacePackage[] = [];

    for (const entry of entries) {
        if (!entry.isDirectory()) {
            continue;
        }

        const directory = join(PACKAGES_DIR, entry.name);
        const manifest = parseManifest(await readFile(join(directory, "package.json"), "utf8"), `packages/${entry.name}/package.json`);

        if (manifest.private !== true) {
            packages.push({ directory, manifest });
        }
    }

    return packages;
}

/** The built binary must be the one whose hash is committed (`sha256sum -c pdf_wasm_bg.wasm.sha256`). */
export async function checkWasmBinary(): Promise<string> {
    const committed = parseCommittedHash(await readFile(join(WASM_SOURCE_DIR, `${WASM_BINARY}.sha256`), "utf8"));
    const binary = join(WASM_SOURCE_DIR, WASM_BINARY);

    if (!existsSync(binary)) {
        throw new Error(`packages/wasm/src/${WASM_BINARY} is not built; run npm run build:wasm`);
    }

    const actual = sha256(await readFile(binary));

    if (actual !== committed) {
        throw new Error(`packages/wasm/src/${WASM_BINARY} has sha256 ${actual}, the committed hash is ${committed}; rebuild it with npm run build:wasm (or build:wasm:docker)`);
    }

    return committed;
}

/** Throws with every problem of a packed tarball (tarballProblems). */
export function verifyTarball(manifest: Manifest, tarball: string, committedWasmSha256: string, nativeLibraryRequired: boolean): void {
    const files = output(["tar", "-tzf", tarball]).split("\n");
    const packedManifest = output(["tar", "-xzOf", tarball, `${TARBALL_ROOT}package.json`]);
    const wasmEntry = `${TARBALL_ROOT}dist/${WASM_BINARY}`;
    let packedWasmSha256: string | undefined;

    if (files.includes(wasmEntry)) {
        const child = spawnSync("tar", ["-xzOf", tarball, wasmEntry], { stdio: ["ignore", "pipe", "inherit"], maxBuffer: MAX_OUTPUT });

        if (child.status !== 0) {
            throw new Error(`Could not extract ${wasmEntry} from ${tarball} (tar exit code ${child.status})`);
        }

        packedWasmSha256 = sha256(child.stdout);
    }

    const problems = tarballProblems(manifest, packedManifest, files, packedWasmSha256, committedWasmSha256, nativeLibraryRequired);

    if (problems.length) {
        throw new Error(`${tarball} failed verification:\n  ${problems.join("\n  ")}`);
    }
}

if (process.argv[1] === import.meta.filename) {
    try {
        const options = parseOptions(process.argv.slice(2));
        const packages = await readPackages();
        const version = releaseVersion(packages.map(pkg => pkg.manifest));
        const order = releaseOrder(packages.map(pkg => pkg.manifest)).flat();
        const release = releaseTag(version, options.tag);

        // Upload only the tagged release commit, as the Release workflow checks it out.
        if (options.upload) {
            const status = output(["git", "status", "--porcelain", "--untracked-files=no"]);

            if (status) {
                throw new Error(`Tracked files changed; upload only the tagged commit:\n${status}`);
            }

            if (!output(["git", "tag", "--points-at", "HEAD"]).split("\n").includes(release.tag)) {
                throw new Error(`HEAD has no ${release.tag} tag; tag the merged release commit and push the tag (CONTRIBUTING.md, "Releases")`);
            }
        }

        const committedWasmSha256 = await checkWasmBinary();

        run([process.execPath, resolve(PROJECT_ROOT, "scripts/build.ts")]);

        // The zip's files: the tarballs, SHA256SUMS of them, INSTALL.md and LICENSE, flat so they unzip into VENDOR_DIR.
        const bundleDir = join(RELEASE_DIR, `pdflapas-${release.name}`);
        const sums: string[] = [];

        await rm(RELEASE_DIR, { recursive: true, force: true });
        await mkdir(bundleDir, { recursive: true });
        for (const manifest of order) {
            const pkg = packages.find(candidate => candidate.manifest.name === manifest.name);

            if (!pkg) {
                throw new Error(`${manifest.name} vanished from packages/`);
            }

            // Built above, so skip each package's prepack build. The manifests pin each other at the shared version.
            output(["npm", "pack", "--ignore-scripts", "--silent", "--pack-destination", bundleDir], pkg.directory);
            const tarball = join(bundleDir, tarballName(manifest));

            verifyTarball(manifest, tarball, committedWasmSha256, options.upload);
            sums.push(`${sha256(await readFile(tarball))}  ${tarballName(manifest)}`);
        }

        const snippet = installSnippet(order);
        const zipName = `pdflapas-${release.name}.zip`;

        await writeFile(join(bundleDir, "SHA256SUMS"), `${sums.join("\n")}\n`);
        await copyFile(resolve(PROJECT_ROOT, "LICENSE"), join(bundleDir, "LICENSE"));
        await writeFile(
            join(bundleDir, "INSTALL.md"),
            `# PdfLapas ${release.name}

These are the @pdflapas/* packages as npm tarballs. Nothing is installed from a registry.

1. Unzip this release into your repository, next to your package.json, and commit the folder:

    \`\`\`bash
    unzip ${zipName} -d ${VENDOR_DIR}
    (cd ${VENDOR_DIR} && sha256sum -c SHA256SUMS)
    \`\`\`

2. Add this to your package.json. In \`dependencies\` keep only the packages you import (usually
   \`@pdflapas/pptxgenjs\`, plus \`@pdflapas/puppeteer\` and \`puppeteer\` for the Chromium renderer). Keep every entry of
   \`overrides\`: the packages depend on each other by version, and without the overrides npm looks those versions up
   on the registry, where they are not published.

    \`\`\`json
    ${JSON.stringify(snippet, null, 4).replaceAll("\n", "\n    ")}
    \`\`\`

3. Add this line to the \`.npmrc\` next to your package.json (create it if there is none). npm then never looks up a
   \`@pdflapas/*\` package on a registry, where anyone could publish one under that name: a missing or mistyped
   override fails the install instead.

    \`\`\`ini
    @pdflapas:registry=${UNREACHABLE_REGISTRY}
    \`\`\`

4. Run \`npm install\`.

To update, replace ${VENDOR_DIR} with the next release's zip and change the version in every path.
`,
        );

        const zip = join(RELEASE_DIR, zipName);
        const zipFiles = [...order.map(tarballName), "SHA256SUMS", "INSTALL.md", "LICENSE"];

        // Store only: the tarballs are compressed already.
        output(["zip", "-q", "-X", "-0", zip, ...zipFiles], bundleDir);

        // An empty npm project installs the zip as INSTALL.md says, with @pdflapas/* lookups on a registry failing, and
        // renders a slide on Node.js.
        const consumer = await mkdtemp(join(tmpdir(), "pdflapas-release-"));

        try {
            await mkdir(join(consumer, VENDOR_DIR), { recursive: true });
            output(["unzip", "-q", zip, "-d", join(consumer, VENDOR_DIR)]);
            await writeFile(join(consumer, "package.json"), JSON.stringify({ name: "pdflapas-release-consumer", private: true, type: "module", ...snippet }, null, 2));
            await writeFile(join(consumer, ".npmrc"), `@pdflapas:registry=${UNREACHABLE_REGISTRY}\n`);
            await writeFile(
                join(consumer, "render.js"),
                `import PuppeteerGen, { closeDefaultRenderer } from "@pdflapas/pptxgenjs";
const presentation = new PuppeteerGen();
presentation.addSlide().addText("Release zip", { x: 1, y: 1, w: 4, h: 1 });
const pdf = Buffer.from(await presentation.toPdf());
await closeDefaultRenderer();
if (pdf.subarray(0, 4).toString() !== "%PDF") {
    throw new Error("toPdf() from the installed release zip did not return a PDF");
}
console.log(\`rendered \${pdf.length} PDF bytes from the installed release zip\`);
`,
            );
            run(["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund"], consumer);
            run([process.execPath, "render.js"], consumer);
        } finally {
            await rm(consumer, { recursive: true, force: true });
        }

        console.log(`\n${zip} (${(await stat(zip)).size} bytes):`);
        for (const file of zipFiles) {
            console.log(`  ${file}`);
        }

        if (options.upload) {
            // The Release workflow's GITHUB_TOKEN (contents: write) creates the release with the zip when the tag has none
            // yet, or replaces the zip on a rerun. The notes point at the changelog: generated notes of a first release would
            // list every pull request since the start.
            if (capture(["gh", "release", "view", release.tag]).exitCode !== 0) {
                const repository = output(["gh", "repo", "view", "--json", "url", "--jq", ".url"]);
                const notes = `Install: unzip ${zipName} and follow its INSTALL.md. Changes: ${repository}/blob/${release.tag}/CHANGELOG.md`;

                run(["gh", "release", "create", release.tag, zip, "--verify-tag", "--title", release.tag, "--notes", notes, ...(release.prerelease ? ["--prerelease"] : [])]);
            } else {
                run(["gh", "release", "upload", release.tag, zip, "--clobber"]);
            }

            console.log(`\nAttached ${zipName} to the ${release.tag} GitHub release.`);
        } else {
            console.log("\nDry run: nothing was uploaded. The Release workflow attaches the zip on a v* tag (--upload).");
        }
    } catch (error) {
        console.error(`\nrelease:zip stopped: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}
