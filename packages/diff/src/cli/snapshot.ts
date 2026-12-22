#!/usr/bin/env node
// Snapshot check (#1062): which documents of a batch changed after a commit, and how (docs/SNAPSHOTS.md).
//
//   snapshot write documents.ts snapshots/ [--models]
//   snapshot check documents.ts snapshots/ [--report report/] [--json]
//
// `documents.ts` (any module Node imports) exports, as `default` or `documents`, an object of documents by name, or a
// function returning one. A document is a PuppeteerGen deck, a core DocumentSpec, `{ spec, options }` with CoreOptions,
// or a function returning one of those (built only when its turn comes). `write` writes snapshots/snapshot.json, with
// --models also each document's model JSON in snapshots/models/ (replacing the folder), which `check --report` needs.
// `check` compares the documents with snapshot.json and prints one line per added, removed or changed document; with
// --json the compareSnapshots() result. --report writes, for each changed document with a stored model, the
// side-by-side blackline (before | after, then the change summary) as report/<name>.html.
//
// Exits 0 when written or unchanged, 1 when `check` found a change, 2 on a usage error, a module or snapshot file that
// cannot be read, or a document that fails to build. Needs @pdflapas/pptxgenjs, an optional peer dependency.
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { blacklineSideBySide, sideBySideComponents } from "#src/index";

const USAGE = "usage: snapshot write documents.ts snapshots/ [--models] | snapshot check documents.ts snapshots/ [--report report/] [--json]";

let options: { values: { models?: boolean; report?: string; json?: boolean }; positionals: string[] };

try {
    options = parseArgs({ options: { models: { type: "boolean" }, report: { type: "string" }, json: { type: "boolean" } }, allowPositionals: true });
} catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    process.exit(2);
}

const [mode, moduleFile, directory] = options.positionals;
const write = mode === "write";

if (options.positionals.length !== 3 || moduleFile === undefined || directory === undefined || (mode !== "write" && mode !== "check") || (write && (options.values.report !== undefined || options.values.json)) || (!write && options.values.models)) {
    console.error(USAGE);
    process.exit(2);
}

let pptxgenjs: typeof import("@pdflapas/pptxgenjs");
let core: typeof import("@pdflapas/pptxgenjs/core");

try {
    pptxgenjs = await import("@pdflapas/pptxgenjs");
    core = await import("@pdflapas/pptxgenjs/core");
} catch (error) {
    console.error(`snapshot needs @pdflapas/pptxgenjs: install it (${error instanceof Error ? error.message : String(error)})`);
    process.exit(2);
}

type Spec = import("@pdflapas/pptxgenjs/core").DocumentSpec;
type CoreOptions = import("@pdflapas/pptxgenjs/core").CoreOptions;
type Document = import("@pdflapas/pptxgenjs").PuppeteerGen | Spec | { spec: Spec; options?: CoreOptions };

let documents: Record<string, unknown>;

try {
    const module: Record<string, unknown> = await import(pathToFileURL(resolve(moduleFile)).href);
    let exported = module.default ?? module.documents;

    if (typeof exported === "function") {
        exported = await exported();
    }

    if (typeof exported !== "object" || exported === null || Array.isArray(exported)) {
        throw new TypeError("export the documents by name as `default` or `documents`: an object, or a function returning one");
    }

    // `as`: checked above to be a plain object; each value is checked when its document is built.
    documents = exported as Record<string, unknown>;
} catch (error) {
    console.error(`${moduleFile}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
}

const snapshotFile = join(directory, "snapshot.json");
const modelsDirectory = join(directory, "models");
// `write --models` fills this folder and puts it in place of `models` once every document is built, so a failed write
// leaves the previous snapshot whole.
const nextModels = join(directory, "models.next");
const modelFile = (folder: string, name: string) => join(folder, `${encodeURIComponent(name)}.json`);
const keepModels = write && options.values.models === true;
const report = options.values.report;
let before: import("@pdflapas/pptxgenjs").SnapshotSet = {};

if (!write) {
    try {
        const stored: unknown = JSON.parse(await readFile(snapshotFile, "utf8"));

        if (typeof stored !== "object" || stored === null || !("version" in stored) || stored.version !== 1 || !("documents" in stored) || typeof stored.documents !== "object" || stored.documents === null) {
            throw new TypeError('not a snapshot file: expected { "version": 1, "documents": { ... } }; write one with `snapshot write`');
        }

        // `as`: a snapshot file holds what `write` wrote; a document whose fields differ is reported as changed.
        before = stored.documents as import("@pdflapas/pptxgenjs").SnapshotSet;
    } catch (error) {
        console.error(`${snapshotFile}: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(2);
    }
}

if (keepModels) {
    await rm(nextModels, { recursive: true, force: true });
    await mkdir(nextModels, { recursive: true });
}

if (report !== undefined) {
    await mkdir(report, { recursive: true });
}

const names = Object.keys(documents).sort();
const current: Record<string, import("@pdflapas/pptxgenjs").DocumentSnapshot> = {};

for (const name of names) {
    try {
        let value = documents[name];

        if (typeof value === "function") {
            value = await value();
        }

        if (typeof value !== "object" || value === null) {
            throw new TypeError("expected a PuppeteerGen deck, a DocumentSpec or { spec, options }");
        }

        // `as`: a deck is told by its getModel(), `{ spec, options }` by its `spec`; anything else is checked as a spec.
        const document = value as Document;
        const deck = "getModel" in document && typeof document.getModel === "function" ? document : undefined;
        const [spec, specOptions]: [Spec, CoreOptions] = "spec" in document ? [document.spec, document.options ?? {}] : [document as Spec, {}];
        const model = () => (deck ? deck.getModel() : core.toModel(spec, specOptions).value);
        const now = deck ? await pptxgenjs.snapshot(deck) : await core.snapshot(spec, specOptions);
        const old = Object.hasOwn(before, name) ? before[name] : undefined;

        current[name] = now;

        if (keepModels) {
            await writeFile(modelFile(nextModels, name), JSON.stringify(model()));
        }

        // The side-by-side blackline of a changed document, from the model `write --models` stored.
        if (report !== undefined && old !== undefined && pptxgenjs.compareSnapshots({ [name]: old }, { [name]: now }).changes.length) {
            try {
                const stored = pptxgenjs.parseModel(JSON.parse(await readFile(modelFile(modelsDirectory, name), "utf8")));
                const { html } = await pptxgenjs.modelToHtml(blacklineSideBySide(stored, model()), { components: sideBySideComponents() });

                await writeFile(join(report, `${encodeURIComponent(name)}.html`), html);
            } catch (error) {
                // No stored model (written without --models), or a model the report cannot draw: the check result stands.
                console.error(`no report for ${name}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    } catch (error) {
        console.error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(2);
    }
}

if (write) {
    await mkdir(directory, { recursive: true });
    await writeFile(snapshotFile, `${JSON.stringify({ version: 1, documents: current }, null, 2)}\n`);
    // Models of an earlier write would no longer match snapshot.json.
    await rm(modelsDirectory, { recursive: true, force: true });

    if (keepModels) {
        await rename(nextModels, modelsDirectory);
    }

    console.log(`Wrote ${names.length} snapshot${names.length === 1 ? "" : "s"} to ${snapshotFile}`);
    process.exit(0);
}

const comparison = pptxgenjs.compareSnapshots(before, current);

if (options.values.json) {
    console.log(JSON.stringify(comparison, null, 2));
} else {
    for (const change of comparison.changes) {
        console.log(change.kind === "changed" ? `changed ${change.name}: ${change.fields.join(", ")}` : `${change.kind} ${change.name}`);
    }

    const { unchanged, changed, added, removed } = comparison.summary;

    console.log(`${unchanged} unchanged, ${changed} changed, ${added} added, ${removed} removed`);
}

// Exits once stdout has taken every line: process.exit() drops what a pipe has not read yet (#1090).
process.stdout.write("", () => process.exit(comparison.changes.length ? 1 : 0));
