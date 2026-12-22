import { describe, expect, test } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { entryPointFiles, installSnippet, type Manifest, parseCommittedHash, parseOptions, releaseOrder, releaseTag, releaseVersion, tarballName, tarballProblems } from "../scripts/release";

const PACKAGES_DIR = resolve(import.meta.dirname, "../packages");
const HASH = "a".repeat(64);
const OTHER_HASH = "b".repeat(64);

const model: Manifest = { name: "@pdflapas/model", version: "1.2.3", exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } } };
const wasm: Manifest = { name: "@pdflapas/wasm", version: "1.2.3", main: "./dist/browser.js", exports: { ".": { node: "./dist/node.js", default: "./dist/browser.js" } }, dependencies: { "@pdflapas/model": "workspace:*" } };
const files = ["package/package.json", "package/LICENSE", "package/README.md", "package/dist/browser.js", "package/dist/node.js", "package/dist/pdf_wasm_bg.wasm"];
const packedWasm = (dependencies: Record<string, string>) => JSON.stringify({ ...wasm, dependencies });

describe("release:zip", () => {
    test("releases the workspace's public packages in dependency order", async () => {
        // The workspace's manifests, but the ones marked private.
        const directories = (await readdir(PACKAGES_DIR, { withFileTypes: true })).filter(entry => entry.isDirectory());
        const manifests = await Promise.all(directories.map(entry => readFile(join(PACKAGES_DIR, entry.name, "package.json"), "utf8").then(text => JSON.parse(text) as Manifest)));
        const order = releaseOrder(manifests.filter(manifest => manifest.private !== true)).map(batch => batch.map(manifest => manifest.name));

        // @pdflapas/diff after its command line's optional peer, @pdflapas/pptxgenjs (#789); @pdflapas/pdfkit after its
        // component layout's, @pdflapas/wasm (#871).
        // @pdflapas/native after its platform packages (#458).
        expect(order).toEqual([
            [
                "@pdflapas/model",
                "@pdflapas/native-darwin-arm64",
                "@pdflapas/native-darwin-x64",
                "@pdflapas/native-linux-arm64-gnu",
                "@pdflapas/native-linux-arm64-musl",
                "@pdflapas/native-linux-x64-gnu",
                "@pdflapas/native-linux-x64-musl",
                "@pdflapas/native-win32-x64-msvc",
            ],
            ["@pdflapas/native", "@pdflapas/puppeteer", "@pdflapas/wasm"],
            ["@pdflapas/pdfkit", "@pdflapas/pptxgenjs"],
            ["@pdflapas/diff", "@pdflapas/react"],
        ]);
    });

    test("orders @pdflapas/native's platform packages before it (#458)", async () => {
        const native = JSON.parse(await readFile(join(PACKAGES_DIR, "native/package.json"), "utf8")) as Manifest;
        const platforms: Manifest[] = [];

        for (const name of Object.keys(native.optionalDependencies ?? {})) {
            platforms.push(JSON.parse(await readFile(join(PACKAGES_DIR, name.replace("@pdflapas/", ""), "package.json"), "utf8")) as Manifest);
        }

        const order = releaseOrder([native, ...platforms, model]).map(batch => batch.map(manifest => manifest.name));

        expect(order).toEqual([
            [
                "@pdflapas/model",
                "@pdflapas/native-darwin-arm64",
                "@pdflapas/native-darwin-x64",
                "@pdflapas/native-linux-arm64-gnu",
                "@pdflapas/native-linux-arm64-musl",
                "@pdflapas/native-linux-x64-gnu",
                "@pdflapas/native-linux-x64-musl",
                "@pdflapas/native-win32-x64-msvc",
            ],
            ["@pdflapas/native"],
        ]);
    });

    test("needs a platform tarball to carry its library on upload, not in a dry run", () => {
        const platform: Manifest = { name: "@pdflapas/native-linux-x64-gnu", version: "1.2.3" };

        expect(tarballProblems(platform, JSON.stringify(platform), ["package/package.json", "package/LICENSE", "package/README.md", "package/pdflapas_native.so"], undefined, HASH, true)).toEqual([]);
        expect(tarballProblems(platform, JSON.stringify(platform), ["package/package.json", "package/LICENSE", "package/README.md"], undefined, HASH, false)).toEqual([]);
        expect(tarballProblems(platform, JSON.stringify(platform), ["package/package.json", "package/LICENSE", "package/README.md"], undefined, HASH, true)).toEqual([
            "@pdflapas/native-linux-x64-gnu carries no pdflapas_native.so; upload from the Release workflow, which puts CI's library in the package",
        ]);
        // Each OS's library name, bun:ffi's suffix.
        for (const [name, library] of [
            ["@pdflapas/native-darwin-arm64", "pdflapas_native.dylib"],
            ["@pdflapas/native-win32-x64-msvc", "pdflapas_native.dll"],
        ] as const) {
            const other: Manifest = { name, version: "1.2.3" };

            expect(tarballProblems(other, JSON.stringify(other), ["package/package.json", "package/LICENSE", "package/README.md", `package/${library}`], undefined, HASH, true)).toEqual([]);
            expect(tarballProblems(other, JSON.stringify(other), ["package/package.json", "package/LICENSE", "package/README.md", "package/pdflapas_native.so"], undefined, HASH, true)).toEqual([
                `${name} carries no ${library}; upload from the Release workflow, which puts CI's library in the package`,
            ]);
        }
    });

    test("refuses a cycle and a dependency on a package it does not release", () => {
        const a: Manifest = { name: "@pdflapas/a", version: "1.0.0", dependencies: { "@pdflapas/b": "workspace:*" } };
        const b: Manifest = { name: "@pdflapas/b", version: "1.0.0", peerDependencies: { "@pdflapas/a": "workspace:*" } };

        expect(() => releaseOrder([a, b])).toThrow("Dependency cycle");
        expect(() => releaseOrder([a])).toThrow("@pdflapas/a depends on @pdflapas/b, which is not in the release");
    });

    test("requires one shared version", () => {
        expect(releaseVersion([model, wasm])).toBe("1.2.3");
        expect(() => releaseVersion([model, { ...wasm, version: "1.2.4" }])).toThrow("@pdflapas/model@1.2.3, @pdflapas/wasm@1.2.4");
    });

    test("gives every workspace package the same version (lockstep)", async () => {
        const directories = (await readdir(PACKAGES_DIR, { withFileTypes: true })).filter(entry => entry.isDirectory());
        const manifests = await Promise.all(directories.map(entry => readFile(join(PACKAGES_DIR, entry.name, "package.json"), "utf8").then(text => JSON.parse(text) as Manifest)));

        expect(() => releaseVersion(manifests)).not.toThrow();
    });

    test("defaults to a dry run and validates its flags", () => {
        expect(parseOptions([])).toEqual({ upload: false, tag: undefined });
        expect(parseOptions(["--upload", "--tag", "v1.2.3-rc.1"])).toEqual({ upload: true, tag: "v1.2.3-rc.1" });
        expect(() => parseOptions(["--yes"])).toThrow();
        expect(() => parseOptions(["--tag"])).toThrow();
    });

    test("releases under v<version>, or a release candidate of it as a prerelease", () => {
        expect(releaseTag("1.2.3", undefined)).toEqual({ tag: "v1.2.3", name: "1.2.3", prerelease: false });
        expect(releaseTag("1.2.3", "v1.2.3")).toEqual({ tag: "v1.2.3", name: "1.2.3", prerelease: false });
        expect(releaseTag("1.2.3", "v1.2.3-rc.1")).toEqual({ tag: "v1.2.3-rc.1", name: "1.2.3-rc.1", prerelease: true });
        expect(releaseTag("1.2.3", "v1.2.3-rc.12")).toEqual({ tag: "v1.2.3-rc.12", name: "1.2.3-rc.12", prerelease: true });
        // A prerelease version in the manifests releases only under its own tag.
        expect(releaseTag("1.2.3-rc.1", undefined)).toEqual({ tag: "v1.2.3-rc.1", name: "1.2.3-rc.1", prerelease: true });
        expect(() => releaseTag("1.2.3-rc.1", "v1.2.3-rc.1-rc.1")).toThrow("Tag v1.2.3-rc.1-rc.1 does not match the packages' version 1.2.3-rc.1: tag v1.2.3-rc.1 (");

        for (const tag of ["v1.2.4", "1.2.3", "v1.2.3-rc", "v1.2.3-rc.0", "v1.2.3-rc.01", "v1.2.3-beta.1", "v1.2.3-rc.1x", "v1.2.30"]) {
            expect(() => releaseTag("1.2.3", tag)).toThrow(`Tag ${tag} does not match the packages' version 1.2.3: tag v1.2.3 or v1.2.3-rc.<n>`);
        }
    });

    test("maps every package to its vendored tarball in overrides, and all but the platform packages in dependencies", () => {
        const platform: Manifest = { name: "@pdflapas/native-linux-x64-gnu", version: "1.2.3", os: ["linux"] };
        const snippet = installSnippet([model, wasm, platform]);
        const specs = { "@pdflapas/model": "file:vendor/pdflapas/pdflapas-model-1.2.3.tgz", "@pdflapas/wasm": "file:vendor/pdflapas/pdflapas-wasm-1.2.3.tgz" };

        expect(snippet).toEqual({ dependencies: specs, overrides: { ...specs, "@pdflapas/native-linux-x64-gnu": "file:vendor/pdflapas/pdflapas-native-linux-x64-gnu-1.2.3.tgz" } });
    });

    test("lists every entry point a manifest names, once", () => {
        expect(entryPointFiles(wasm)).toEqual(["package/dist/browser.js", "package/dist/node.js"]);
    });

    test("accepts a tarball with pinned dependencies, its entry points and the committed binary", () => {
        expect(tarballProblems(wasm, packedWasm({ "@pdflapas/model": "1.2.3" }), files, HASH, HASH, false)).toEqual([]);
    });

    test("rejects workspace specifiers, other versions, missing entry points, LICENSE or README and a wrong binary", () => {
        expect(tarballProblems(wasm, packedWasm({ "@pdflapas/model": "workspace:*" }), files, HASH, HASH, false)).toEqual([
            "@pdflapas/wasm its package.json still has a workspace: specifier",
            "@pdflapas/wasm depends on @pdflapas/model@workspace:*, expected exactly 1.2.3",
        ]);
        expect(tarballProblems(wasm, packedWasm({ "@pdflapas/model": "^1.2.3" }), files, HASH, HASH, false)).toEqual(["@pdflapas/wasm depends on @pdflapas/model@^1.2.3, expected exactly 1.2.3"]);
        expect(tarballProblems(wasm, packedWasm({ "@pdflapas/model": "1.2.3" }), ["package/dist/browser.js"], undefined, HASH, false)).toEqual([
            "@pdflapas/wasm is missing package/dist/node.js, which its package.json points at (was it built?)",
            "@pdflapas/wasm was packed without LICENSE (was it built?)",
            "@pdflapas/wasm was packed without README.md (was it built?)",
            `@pdflapas/wasm carries no dist/pdf_wasm_bg.wasm, expected sha256 ${HASH}`,
        ]);
        expect(tarballProblems(wasm, packedWasm({ "@pdflapas/model": "1.2.3" }), files, OTHER_HASH, HASH, false)).toEqual([`@pdflapas/wasm carries a different (${OTHER_HASH}) dist/pdf_wasm_bg.wasm, expected sha256 ${HASH}`]);
        expect(tarballProblems(model, JSON.stringify({ ...model, version: "1.2.2" }), ["package/LICENSE", "package/README.md", "package/dist/index.d.ts", "package/dist/index.js"], undefined, HASH, false)).toEqual([
            "@pdflapas/model packed as @pdflapas/model@1.2.2, expected @pdflapas/model@1.2.3",
        ]);
    });

    test("reads the committed wasm hash and names tarballs the way npm pack does", async () => {
        expect(parseCommittedHash(`${HASH}  pdf_wasm_bg.wasm\n`)).toBe(HASH);
        expect(() => parseCommittedHash("nope")).toThrow("sha256");
        expect(parseCommittedHash(await readFile(join(PACKAGES_DIR, "wasm/src/pdf_wasm_bg.wasm.sha256"), "utf8"))).toMatch(/^[0-9a-f]{64}$/);
        expect(tarballName(wasm)).toBe("pdflapas-wasm-1.2.3.tgz");
    });
});
