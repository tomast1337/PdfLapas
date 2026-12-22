// Snapshots and structured layout warnings for regression checks (#1062, docs/SNAPSHOTS.md).
import { describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { layoutWarnings } from "../packages/model/src/index";
import { blacklineSideBySide, sideBySideComponents } from "../packages/diff/src/index";
import { compareSnapshots, LayoutError, modelToHtml, parseModel, PuppeteerGen, snapshot } from "../packages/pptxgenjs/src/index";
import { shape, snapshot as specSnapshot, text, toHtml as specHtml, toModel, type DocumentSpec } from "../packages/pptxgenjs/src/core/node";
import { createPdfkitRenderer, loadSystemFonts } from "../packages/pdfkit/src/node";
import { SOURCE_HOOKS } from "../scripts/sourcePaths";

/** A 16:9 deck (10 x 5.625in) with one slide, filled by `fill`. */
function deck(fill: (slide: ReturnType<PuppeteerGen["addSlide"]>) => void, options: ConstructorParameters<typeof PuppeteerGen>[1] = {}): PuppeteerGen {
    const pres = new PuppeteerGen(undefined, options);

    fill(pres.addSlide());

    return pres;
}

describe("layoutWarnings()", () => {
    test("textOverflow: a box whose own lines are taller than its text area, and not one that fits, shrinks or only wraps", () => {
        // 18pt lines are 0.3in; a 1in box with 0.05in insets holds three.
        const pres = deck(slide => {
            slide.addText("one\ntwo\nthree\nfour\nfive", { x: 0.5, y: 0.5, w: 2, h: 1 });
            slide.addText("one\ntwo", { x: 3, y: 0.5, w: 2, h: 1 });
            slide.addText("one\ntwo\nthree\nfour\nfive", { x: 5.5, y: 0.5, w: 2, h: 1, fit: "shrink" });
            slide.addText("a long line that wraps many times in a narrow box ".repeat(4), { x: 8, y: 0.5, w: 1, h: 1 });
            // Empty lines below the last text draw nothing.
            slide.addText("one\n\n\n\n", { x: 0.5, y: 3, w: 2, h: 1 });
        });

        expect(pres.layoutWarnings()).toEqual([{ code: "textOverflow", page: 1, object: 0 }]);
    });

    test("measuredLayoutWarnings(): textOverflow counts the renderer's wrapped lines, on both targets; layoutWarnings() does not", async () => {
        const wrapping = "a long line that wraps many times in a narrow box ".repeat(4);

        for (const target of ["libreoffice", "powerpoint"] as const) {
            const pres = deck(
                slide => {
                    slide.addText(wrapping, { x: 0.5, y: 0.5, w: 1, h: 1 });
                    // Wrapped, and fits with room for a line or two more (faces differ between machines): at the top, in the middle
                    // and at the bottom of its box.
                    slide.addText("two wrapped lines of text", { x: 2, y: 0.5, w: 1.5, h: 2 });
                    slide.addText("two wrapped lines of text", { x: 4, y: 0.5, w: 1.5, h: 2, valign: "middle" });
                    slide.addText("two wrapped lines of text", { x: 6, y: 0.5, w: 1.5, h: 2, valign: "bottom" });
                    slide.addText(wrapping, { x: 8, y: 0.5, w: 1, h: 1, valign: "middle" });
                },
                { target },
            );

            expect(pres.layoutWarnings()).toEqual([]);
            expect(await pres.measuredLayoutWarnings()).toEqual([
                { code: "textOverflow", page: 1, object: 0 },
                { code: "textOverflow", page: 1, object: 4 },
            ]);
        }
    });

    test("measured textOverflow leaves out a box its target shrinks, and hidden slides", async () => {
        const fill = (slide: ReturnType<PuppeteerGen["addSlide"]>) => slide.addText("a long line that wraps many times in a narrow box ".repeat(4), { x: 0.5, y: 0.5, w: 1, h: 1, fit: "shrink" });
        const hidden = deck(slide => slide.addText("one\ntwo\nthree\nfour\nfive", { x: 0.5, y: 0.5, w: 2, h: 1 }));

        hidden.addSlide().hidden = true;
        hidden.addSlide().addText("a long line that wraps many times in a narrow box ".repeat(4), { x: 0.5, y: 0.5, w: 1, h: 1 });

        expect(await deck(fill).measuredLayoutWarnings()).toEqual([]);
        // PowerPoint draws a bare <a:normAutofit/> box at full size, so there it overflows.
        expect(await deck(fill, { target: "powerpoint" }).measuredLayoutWarnings()).toEqual([{ code: "textOverflow", page: 1, object: 0 }]);
        // The hidden slide's box is not in the HTML: the third slide's box is still measured as its own.
        expect(await hidden.measuredLayoutWarnings()).toEqual([
            { code: "textOverflow", page: 1, object: 0 },
            { code: "textOverflow", page: 3, object: 0 },
        ]);
    });

    test("measured textOverflow: layoutErrors fails toHtml() and toPdf() on it; a renderer that cannot measure gives the lower bound", async () => {
        const fill = (slide: ReturnType<PuppeteerGen["addSlide"]>) => slide.addText("a long line that wraps many times in a narrow box ".repeat(4), { x: 0.5, y: 0.5, w: 1, h: 1 });
        const failing = deck(fill, { layoutErrors: ["textOverflow"] });

        await expect(failing.toHtml()).rejects.toMatchObject({ name: "LayoutError", warnings: [{ code: "textOverflow", page: 1, object: 0 }] });
        await expect(failing.toPdf()).rejects.toThrow(LayoutError);

        const renderer = await createPdfkitRenderer({ fonts: await loadSystemFonts() });
        const pdfkit = deck(fill, { renderer, layoutErrors: ["textOverflow"] });

        expect(await pdfkit.measuredLayoutWarnings()).toEqual([]);
        expect((await pdfkit.toHtml()).html).toContain("wraps");
        expect(await snapshot(pdfkit)).toMatchObject({ layoutWarnings: [] });
    });

    test("offPage: a frame past an edge of the page, not one that touches it", () => {
        const pres = deck(slide => {
            slide.addShape("rect", { x: 9, y: 1, w: 2, h: 1 });
            slide.addShape("rect", { x: 7, y: 1, w: 2, h: 1 });
            slide.addShape("rect", { x: 1, y: -0.5, w: 1, h: 1 });
            // Turned a quarter, a 3 x 0.5in frame at y 2.5 reaches 1.25in above and below its centre.
            slide.addShape("rect", { x: 3, y: 4.5, w: 3, h: 0.5, rotate: 90 });
        });

        expect(pres.layoutWarnings()).toEqual([
            { code: "offPage", page: 1, object: 0 },
            { code: "offPage", page: 1, object: 2 },
            { code: "offPage", page: 1, object: 3 },
        ]);
    });

    test("overlap: two frames sharing more than 1pt each way, with the object painted later and the one under it", () => {
        const pres = deck(slide => {
            slide.addText("First", { x: 1, y: 1, w: 3, h: 1 });
            slide.addText("Second", { x: 3, y: 1.5, w: 3, h: 1 });
            // Touching edges and a sliver under 1pt are not an overlap.
            slide.addText("Beside", { x: 6, y: 1.5, w: 2, h: 1 });
            slide.addText("Below", { x: 1, y: 2.5 + 0.01, w: 3, h: 1 });
        });

        expect(pres.layoutWarnings()).toEqual([{ code: "overlap", page: 1, object: 1, by: 0 }]);
    });

    test("overlap leaves out backgrounds, content placed on a shape or picture, lines, empty boxes and allowOverlap objects", () => {
        const pres = deck(slide => {
            // A full-slide shape is a background.
            slide.addShape("rect", { x: 0, y: 0, w: "100%", h: "100%", fill: { color: "EEEEEE" } });
            // A panel and the text and icon placed on it.
            slide.addShape("roundRect", { x: 1, y: 1, w: 4, h: 2, fill: { color: "2E75B6" } });
            slide.addText("On the panel", { x: 1.2, y: 1.2, w: 3, h: 0.5 });
            slide.addShape("ellipse", { x: 4, y: 2, w: 0.5, h: 0.5 });
            // A diagonal line across the panel: its frame is not what it draws.
            slide.addShape("line", { x: 0.5, y: 0.5, w: 5, h: 3 });
            // An empty text box draws nothing.
            slide.addText("", { x: 2, y: 2, w: 2, h: 1 });
            // A badge meant to stick out over the panel's corner.
            slide.addText("New", { x: 4.5, y: 0.8, w: 1, h: 0.5, allowOverlap: true });
        });

        expect(pres.layoutWarnings()).toEqual([]);
    });

    test("a text box reaching out of the shape under it overlaps it; a shape over text is not placed on it", () => {
        const pres = deck(slide => {
            slide.addShape("rect", { x: 1, y: 1, w: 2, h: 1 });
            slide.addText("Sticks out", { x: 2, y: 1.2, w: 2, h: 0.5 });
            slide.addText("Under", { x: 5, y: 1, w: 3, h: 2 });
            slide.addShape("rect", { x: 5.5, y: 1.5, w: 1, h: 1 });
        });

        expect(pres.layoutWarnings()).toEqual([
            { code: "overlap", page: 1, object: 1, by: 0 },
            { code: "overlap", page: 1, object: 3, by: 2 },
        ]);
    });

    test("hidden slides are not checked, and pages count them", () => {
        const pres = new PuppeteerGen();
        const hidden = pres.addSlide();

        hidden.addShape("rect", { x: 9, y: 1, w: 2, h: 1 });
        hidden.hidden = true;
        pres.addSlide().addShape("rect", { x: 9, y: 1, w: 2, h: 1 });

        expect(pres.layoutWarnings()).toEqual([{ code: "offPage", page: 2, object: 0 }]);
    });

    test("they add no warnings() line and change nothing drawn: allowOverlap stays out of the HTML", async () => {
        const plain = deck(slide => {
            slide.addText("First", { x: 1, y: 1, w: 3, h: 1 });
            slide.addText("Second", { x: 3, y: 1.5, w: 3, h: 1 });
        });
        const allowed = deck(slide => {
            slide.addText("First", { x: 1, y: 1, w: 3, h: 1 });
            slide.addText("Second", { x: 3, y: 1.5, w: 3, h: 1, allowOverlap: true });
        });

        expect((await allowed.toHtml()).html).toBe((await plain.toHtml()).html);
        expect(plain.warnings()).toEqual([]);
        expect(plain.layoutWarnings()).toHaveLength(1);
        expect(allowed.layoutWarnings()).toEqual([]);
        // The flag is model data: it survives JSON and parseModel(), so a stored model gives the same warnings.
        expect(layoutWarnings(parseModel(JSON.parse(JSON.stringify(allowed.getModel()))))).toEqual([]);
    });

    test("allowOverlap on every object kind of the PptxGenJS API", () => {
        const pres = deck(slide => {
            slide.addText("Text", { x: 1, y: 1, w: 3, h: 1 });
            slide.addShape("rect", { x: 1, y: 1, w: 3, h: 1, allowOverlap: true });
            slide.addImage({ data: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", x: 1, y: 1, w: 3, h: 1, allowOverlap: true });
            slide.addTable([[{ text: "Cell" }]], { x: 1, y: 1, w: 3, h: 1, allowOverlap: true });
            slide.addChart("bar", [{ name: "S", labels: ["A"], values: [1] }], { x: 1, y: 1, w: 3, h: 1, allowOverlap: true });
            slide.addChartEx({ renderer: "svg", svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>' }, { x: 1, y: 1, w: 3, h: 1, allowOverlap: true });
        });
        const objects = pres.getModel().slides[0]?.objects ?? [];

        expect(objects.map(object => object.style.allowOverlap)).toEqual([undefined, true, true, true, true, true]);
        expect(pres.layoutWarnings()).toEqual([]);
        expect(() => deck(slide => slide.addText("Text", { x: 1, y: 1, w: 3, h: 1, allowOverlap: "yes" as unknown as boolean }))).toThrow(/allowOverlap/);
    });

    test("layoutErrors makes the chosen codes errors in toHtml() and toPdf(), and is checked", async () => {
        const fill = (slide: ReturnType<PuppeteerGen["addSlide"]>) => {
            slide.addText("First", { x: 1, y: 1, w: 3, h: 1 });
            slide.addText("Second", { x: 3, y: 1.5, w: 3, h: 1 });
        };
        const failing = deck(fill, { layoutErrors: ["overlap"] });

        await expect(failing.toHtml()).rejects.toThrow(LayoutError);
        await expect(failing.toPdf()).rejects.toThrow("overlap on page 1, object 1 (with object 0)");
        await expect(failing.toHtml()).rejects.toMatchObject({ warnings: [{ code: "overlap", page: 1, object: 1, by: 0 }] });
        // Another code is not an error, and an object meant to overlap is not either.
        expect((await deck(fill, { layoutErrors: ["offPage", "textOverflow"] }).toHtml()).html).toContain("Second");
        expect(() => deck(fill, { layoutErrors: ["overlaps" as "overlap"] })).toThrow(/layoutErrors/);
    });

    test("the core spec: layoutWarnings in every result, allowOverlap on objects, layoutErrors in its options", async () => {
        const spec: DocumentSpec = {
            version: 1,
            pageSize: "16:9",
            pages: [{ objects: [text({ x: 1, y: 1, w: 3, h: 1 }, "First"), text({ x: 3, y: 1.5, w: 3, h: 1 }, "Second"), { ...shape({ x: 2, y: 2, w: 1, h: 1 }, { preset: "rect" }), allowOverlap: true }] }],
        };

        expect(toModel(spec).layoutWarnings).toEqual([{ code: "overlap", page: 1, object: 1, by: 0 }]);
        expect((await specHtml(spec)).layoutWarnings).toEqual([{ code: "overlap", page: 1, object: 1, by: 0 }]);
        await expect(specHtml(spec, { layoutErrors: ["overlap"] })).rejects.toThrow(LayoutError);

        // Wrapping only: toHtml() measures it, the synchronous toModel() does not.
        const wraps: DocumentSpec = { version: 1, pageSize: "16:9", pages: [{ objects: [text({ x: 1, y: 1, w: 1, h: 1 }, "a long line that wraps many times in a narrow box ".repeat(4))] }] };

        expect(toModel(wraps).layoutWarnings).toEqual([]);
        expect((await specHtml(wraps)).layoutWarnings).toEqual([{ code: "textOverflow", page: 1, object: 0 }]);
        expect((await specSnapshot(wraps)).layoutWarnings).toEqual([{ code: "textOverflow", page: 1, object: 0 }]);
    });
});

describe("snapshot()", () => {
    const fill = (title: string) => (slide: ReturnType<PuppeteerGen["addSlide"]>) => {
        slide.addText(title, { x: 1, y: 1, w: 8, h: 1 });
        slide.addShape("rect", { x: 9, y: 4, w: 2, h: 1 });
    };

    test("hashes the model and HTML, counts the PDF's pages and keeps both kinds of warnings", async () => {
        const withHidden = () => {
            const pres = deck(fill("Title"));

            pres.addSlide().hidden = true;

            return pres;
        };
        const result = await snapshot(withHidden());

        expect(result).toEqual({ modelHash: expect.stringMatching(/^[0-9a-f]{64}$/), htmlHash: expect.stringMatching(/^[0-9a-f]{64}$/), pages: 1, warnings: [], layoutWarnings: [{ code: "offPage", page: 1, object: 1 }] });
        expect(await snapshot(withHidden())).toEqual(result);
    });

    test("records textOverflow measured on the renderer's wrapped lines; the hashes do not change with it", async () => {
        const wraps = deck(slide => slide.addText("a long line that wraps many times in a narrow box ".repeat(4), { x: 0.5, y: 0.5, w: 1, h: 1 }));
        const result = await snapshot(wraps);

        expect(result.layoutWarnings).toEqual([{ code: "textOverflow", page: 1, object: 0 }]);
        expect(wraps.layoutWarnings()).toEqual([]);
    });

    test("the same deck gives the same snapshot in a fresh process, a deck and its core spec each", async () => {
        const script = `import { PuppeteerGen, snapshot } from ${JSON.stringify(resolve(import.meta.dirname, "../packages/pptxgenjs/src/index"))};
import { snapshot as specSnapshot } from ${JSON.stringify(resolve(import.meta.dirname, "../packages/pptxgenjs/src/core/node"))};
const pres = new PuppeteerGen();
const slide = pres.addSlide();
slide.addText("Title", { x: 1, y: 1, w: 8, h: 1 });
slide.addShape("rect", { x: 9, y: 4, w: 2, h: 1 });
const spec = { version: 1, pageSize: "16:9", pages: [{ objects: [{ kind: "text", frame: { x: 1, y: 1, w: 8, h: 1 }, content: "Title" }] }] };
process.stdout.write(JSON.stringify([await snapshot(pres), await specSnapshot(spec)]));`;
        const fresh = spawnSync(process.execPath, ["--import", SOURCE_HOOKS, "--input-type=module", "-e", script], { cwd: resolve(import.meta.dirname, "..") });
        const spec: DocumentSpec = { version: 1, pageSize: "16:9", pages: [{ objects: [text({ x: 1, y: 1, w: 8, h: 1 }, "Title")] }] };

        expect(fresh.stderr.toString()).toBe("");
        expect(JSON.parse(fresh.stdout.toString())).toEqual([await snapshot(deck(fill("Title"))), await specSnapshot(spec)]);
    }, 60_000);

    test("compareSnapshots() names each changed, added and removed document and counts them", async () => {
        const before = { same: await snapshot(deck(fill("Title"))), edited: await snapshot(deck(fill("Title"))), gone: await snapshot(deck(fill("Gone"))) };
        const after = { same: before.same, edited: await snapshot(deck(fill("Retitled"))), fresh: await snapshot(deck(fill("New"))) };

        expect(compareSnapshots(before, before)).toEqual({ changes: [], summary: { unchanged: 3, changed: 0, added: 0, removed: 0 } });
        expect(compareSnapshots(before, after)).toEqual({
            changes: [
                { name: "edited", kind: "changed", fields: ["model", "html"] },
                { name: "fresh", kind: "added" },
                { name: "gone", kind: "removed" },
            ],
            summary: { unchanged: 1, changed: 1, added: 1, removed: 1 },
        });
        // A moved object that lands off the page changes the layout warnings too.
        const moved = await snapshot(deck(slide => slide.addText("Title", { x: 1, y: 5, w: 8, h: 1 })));
        const placed = await snapshot(deck(slide => slide.addText("Title", { x: 1, y: 1, w: 8, h: 1 })));

        expect(compareSnapshots({ deck: placed }, { deck: moved }).changes).toEqual([{ name: "deck", kind: "changed", fields: ["model", "html", "layoutWarnings"] }]);
    });

    test("compareSnapshots() does not depend on key order, as a store such as Postgres jsonb reorders keys", () => {
        const base = { modelHash: "m", htmlHash: "h", pages: 1, warnings: [] };
        const stored = { ...base, layoutWarnings: [{ by: 0, id: "a", code: "overlap" as const, page: 1, object: 2 }] };
        const now = { ...base, layoutWarnings: [{ code: "overlap" as const, page: 1, object: 2, id: "a", by: 0 }] };

        expect(compareSnapshots({ d: stored }, { d: now }).changes).toEqual([]);
    });
});

describe("snapshots without the command line", () => {
    test("a snapshot and model kept in any store compare and draw a side-by-side report, as docs/SNAPSHOTS.md shows", async () => {
        const store = new Map<string, string>();
        const build = (title: string) => deck(slide => slide.addText(title, { x: 1, y: 1, w: 8, h: 1 }));
        const before = build("Before");

        store.set("report", JSON.stringify({ snapshot: await snapshot(before), model: before.getModel() }));

        const stored = JSON.parse(store.get("report") ?? "");
        const after = build("After");
        const { changes } = compareSnapshots({ report: stored.snapshot }, { report: await snapshot(after) });

        expect(changes).toEqual([{ name: "report", kind: "changed", fields: ["model", "html"] }]);

        const { html } = await modelToHtml(blacklineSideBySide(parseModel(stored.model), after.getModel()), { components: sideBySideComponents() });

        expect(html).toContain("Before");
        expect(html).toContain("After");
        expect(compareSnapshots({ report: stored.snapshot }, { report: await snapshot(build("Before")) }).changes).toEqual([]);
    });
});

describe("snapshot CLI", () => {
    const script = resolve(import.meta.dirname, "../packages/diff/src/cli/snapshot.ts");

    test("write, then check: 0 unchanged, 1 with a report on a change, 2 on a usage error or a broken document", async () => {
        const directory = await mkdtemp(join(tmpdir(), "snapshot-cli-"));

        try {
            const documents = join(directory, "documents.ts");
            const snapshots = join(directory, "snapshots");
            const report = join(directory, "report");

            // A deck, a spec and { spec, options }, one built lazily; TITLE changes the deck.
            await writeFile(
                documents,
                `import { PuppeteerGen } from ${JSON.stringify(resolve(import.meta.dirname, "../packages/pptxgenjs/src/index"))};
export default {
    deck: () => {
        const pres = new PuppeteerGen();
        pres.addSlide().addText(process.env.TITLE ?? "Title", { x: 1, y: 1, w: 8, h: 1 });
        return pres;
    },
    spec: { version: 1, pageSize: "16:9", pages: [{ objects: [{ kind: "text", frame: { x: 1, y: 1, w: 8, h: 1 }, content: "Spec" }] }] },
    "with options": { spec: { version: 1, pageSize: "4:3", pages: [{ objects: [] }] }, options: { target: "libreoffice" } },
};
`,
            );
            const run = (env: Record<string, string>, ...args: string[]) => {
                const child = spawnSync(process.execPath, ["--import", SOURCE_HOOKS, script, ...args], { env: { ...process.env, ...env } });

                return { exitCode: child.status, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
            };

            expect(run({}, "write", documents, snapshots, "--models")).toEqual({ exitCode: 0, stdout: `Wrote 3 snapshots to ${join(snapshots, "snapshot.json")}\n`, stderr: "" });
            const file = await readFile(join(snapshots, "snapshot.json"), "utf8");

            expect(Object.keys(JSON.parse(file).documents)).toEqual(["deck", "spec", "with options"]);
            expect((await readdir(join(snapshots, "models"))).sort()).toEqual(["deck.json", "spec.json", "with%20options.json"]);
            expect(run({}, "check", documents, snapshots)).toEqual({ exitCode: 0, stdout: "3 unchanged, 0 changed, 0 added, 0 removed\n", stderr: "" });
            // Writing again gives the same bytes.
            expect(run({}, "write", documents, snapshots, "--models").exitCode).toBe(0);
            expect(await readFile(join(snapshots, "snapshot.json"), "utf8")).toBe(file);

            expect(run({ TITLE: "Retitled" }, "check", documents, snapshots, "--report", report)).toEqual({ exitCode: 1, stdout: "changed deck: model, html\n2 unchanged, 1 changed, 0 added, 0 removed\n", stderr: "" });
            expect(await readdir(report)).toEqual(["deck.html"]);
            const html = await readFile(join(report, "deck.html"), "utf8");

            expect(html).toContain("Retitled");
            expect(html).toContain('href="#slide-1"');
            expect(JSON.parse(run({ TITLE: "Retitled" }, "check", documents, snapshots, "--json").stdout).summary).toEqual({ unchanged: 2, changed: 1, added: 0, removed: 0 });

            // Without stored models the check stands and says why there is no report.
            expect(run({}, "write", documents, snapshots).exitCode).toBe(0);
            const unreported = run({ TITLE: "Retitled" }, "check", documents, snapshots, "--report", report);

            expect(unreported.exitCode).toBe(1);
            expect(unreported.stderr).toContain("no report for deck");

            expect(run({}, "check", documents).exitCode).toBe(2);
            expect(run({}, "write", documents, snapshots, "--report", report).exitCode).toBe(2);
            expect(run({}, "check", join(directory, "missing.ts"), snapshots).exitCode).toBe(2);
            expect(run({}, "check", documents, join(directory, "none")).exitCode).toBe(2);
            await writeFile(documents, "export default { broken: { version: 2 } };\n");
            const broken = run({}, "check", documents, snapshots);

            expect(broken.exitCode).toBe(2);
            expect(broken.stderr).toContain("broken:");
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }, 120_000);
});
