import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { build } from "esbuild";
import { NATIVE_PLATFORM, readPackages } from "./release.ts";

const projectRoot = resolve(import.meta.dirname, "..");
// Where the WASM consumer writes the two PDFs of a byte mismatch; CI uploads it when the job fails.
const mismatchDirectory = resolve(projectRoot, ".test-package");
const temporaryRoot = await mkdtemp(join(tmpdir(), "pdflapas-consumer-"));
const rootMetadata = JSON.parse(await readFile(resolve(projectRoot, "package.json"), "utf8")) as { devDependencies: Record<string, string> };
// Bun is an optional runtime: each consumer also runs under it when it is installed, as in CI's packed-package jobs.
const hasBun = spawnSync("bun", ["--version"]).status === 0;

async function run(command: string[], cwd: string): Promise<void> {
    const child = spawn(command[0]!, command.slice(1), { cwd, stdio: "inherit" });
    const [exitCode] = await once(child, "close");

    if (exitCode !== 0) {
        throw new Error(`${command.join(" ")} failed with exit code ${exitCode}`);
    }
}

async function output(command: string[], cwd: string): Promise<string> {
    const child = spawn(command[0]!, command.slice(1), { cwd, stdio: ["ignore", "pipe", "inherit"] });
    const chunks: Buffer[] = [];

    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    const [exitCode] = await once(child, "close");
    const text = Buffer.concat(chunks).toString("utf8");

    if (exitCode !== 0) {
        throw new Error(`${command.join(" ")} failed`);
    }

    return text;
}

const tarballs: Record<string, string> = {};

try {
    await run([process.execPath, resolve(projectRoot, "scripts/build.ts")], projectRoot);
    // Every public package the release zip holds but the native platform ones, which are packed below.
    for (const { directory: packageDirectory, manifest } of await readPackages()) {
        if (NATIVE_PLATFORM.test(manifest.name)) {
            continue;
        }

        // Built once above, so skip each package's prepack build.
        await run(["npm", "pack", "--ignore-scripts", "--silent", "--pack-destination", temporaryRoot], packageDirectory);
        const tarball = join(temporaryRoot, `${manifest.name.replace(/^@/, "").replace("/", "-")}-${manifest.version}.tgz`);

        tarballs[manifest.name] = tarball;
        // Each @pdflapas/* dependency must name the shared version in the published manifest.
        const packed = JSON.parse(await output(["tar", "-xzOf", tarball, "package/package.json"], temporaryRoot)) as Record<string, unknown>;
        const workspaceDependencies = Object.entries({ ...(packed.dependencies as object), ...(packed.peerDependencies as object) }).filter(([dependency]) => dependency.startsWith("@pdflapas/"));

        if (JSON.stringify(packed).includes("workspace:") || workspaceDependencies.some(([, version]) => version !== manifest.version)) {
            throw new Error(`${manifest.name} was packed with unresolved workspace dependencies: ${JSON.stringify(workspaceDependencies)}`);
        }

        const files = (await output(["tar", "-tzf", tarball], temporaryRoot)).split("\n");

        if (!files.some(file => file.startsWith("package/dist/") && file.endsWith(".d.ts"))) {
            throw new Error(`${manifest.name} was packed without its dist`);
        }

        // Consumers never build Rust: the tarball must carry the prebuilt binary (npm run build:wasm, or CI's "WASM build" job).
        if (manifest.name === "@pdflapas/wasm" && !files.includes("package/dist/pdf_wasm_bg.wasm")) {
            throw new Error("@pdflapas/wasm was packed without dist/pdf_wasm_bg.wasm (run npm run build:wasm first)");
        }

        // The WASM binary and the native library link MPL-2.0 crates: their notice ships with them (scripts/build.ts).
        if ((manifest.name === "@pdflapas/wasm" || manifest.name === "@pdflapas/native") && !files.includes("package/dist/THIRD_PARTY_NOTICES.md")) {
            throw new Error(`${manifest.name} was packed without dist/THIRD_PARTY_NOTICES.md`);
        }

        if (manifest.name === "@pdflapas/pptxgenjs" && !files.includes("package/dist/pptxgenjs.d.ts")) {
            throw new Error("@pdflapas/pptxgenjs was packed without the vendored pptxgenjs types");
        }

        console.log(`packed ${manifest.name}@${manifest.version} (${workspaceDependencies.map(entry => entry.join("@")).join(", ") || "no workspace dependencies"})`);
    }

    // @pdflapas/native's platform packages hold only a library, built for this host by npm run build:native and by CI's
    // "Native build" jobs for all of them. Packed with or without it, so the consumer installs @pdflapas/native from tarballs.
    const native = JSON.parse(await readFile(resolve(projectRoot, "packages/native/package.json"), "utf8")) as { version: string; optionalDependencies: Record<string, string> };

    for (const name of Object.keys(native.optionalDependencies)) {
        const packageDirectory = resolve(projectRoot, "packages", name.replace("@pdflapas/", ""));
        const manifest = JSON.parse(await readFile(join(packageDirectory, "package.json"), "utf8")) as { name: string; version: string };

        if (manifest.name !== name || manifest.version !== native.version) {
            throw new Error(`packages/${name.replace("@pdflapas/", "")} is ${manifest.name}@${manifest.version}, expected ${name}@${native.version}`);
        }

        await run(["npm", "pack", "--ignore-scripts", "--silent", "--pack-destination", temporaryRoot], packageDirectory);
        const tarball = join(temporaryRoot, `${name.replace(/^@/, "").replace("/", "-")}-${manifest.version}.tgz`);
        const files = (await output(["tar", "-tzf", tarball], temporaryRoot)).split("\n");

        if (!files.includes("package/THIRD_PARTY_NOTICES.md")) {
            throw new Error(`${name} was packed without THIRD_PARTY_NOTICES.md`);
        }

        tarballs[name] = tarball;
        console.log(`packed ${name}@${manifest.version} (${files.some(file => file.startsWith("package/pdflapas_native.")) ? "with" : "without"} its library)`);
    }

    // A clean consumer installs the packed tarballs and typechecks and runs each public entry under Node.js (and Bun when installed).
    const consumerDirectory = join(temporaryRoot, "pdflapas-consumer");
    const dependencies = ["@pdflapas/pptxgenjs", "@pdflapas/diff", "@pdflapas/wasm", "@pdflapas/pdfkit", "@pdflapas/react", "@pdflapas/native"];
    // Import specifiers of the four public entries the consumer checks below import.
    const names = { main: "@pdflapas/pptxgenjs", html: "@pdflapas/pptxgenjs/html", wasm: "@pdflapas/wasm", react: "@pdflapas/react" };

    await mkdir(consumerDirectory);
    await writeFile(
        join(consumerDirectory, "package.json"),
        JSON.stringify(
            {
                name: "puppeteer-gen-package-consumer",
                private: true,
                type: "module",
                dependencies: Object.fromEntries(dependencies.map(name => [name, `file:${relative(consumerDirectory, tarballs[name]!)}`])),
                // The @pdflapas/* versions are not on npm yet: resolve them all from the packed tarballs. The paths are
                // relative, as npm saves a later `npm install <name>@file:` spec, so the overrides match it (EOVERRIDE).
                overrides: Object.fromEntries(Object.entries(tarballs).map(([name, tarball]) => [name, `file:${relative(consumerDirectory, tarball)}`])),
            },
            null,
            2,
        ),
    );
    await run(["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund"], consumerDirectory);

    try {
        await access(join(consumerDirectory, "node_modules/pptxgenjs"));
        throw new Error("The packed replacement unexpectedly installed pptxgenjs");
    } catch (error) {
        if (error instanceof Error && error.message.includes("unexpectedly installed")) {
            throw error;
        }
    }

    // Optional peers: React for @pdflapas/react, Puppeteer for renderer: "puppeteer" (#65). The default renderer is WASM.
    for (const optional of ["react", "react-dom", "@pdflapas/puppeteer", "puppeteer", "puppeteer-core"]) {
        if (existsSync(join(consumerDirectory, "node_modules", optional, "package.json"))) {
            throw new Error(`Core-only installation unexpectedly installed ${optional}`);
        }
    }

    const consumerSource = `
import PuppeteerGen, {
    closeBrowser,
    closeDefaultRenderer,
    InvalidModelError,
    modelToHtml,
    modelToPdf,
    PAGE_SIZES,
    parseModel,
    PuppeteerGenLibreOffice,
    PuppeteerGenPowerPoint,
    type PuppeteerSlide,
    type PptxSlide,
    type PptxTextPropsOptions,
} from "${names.main}";
import { blacklineModel, blacklineSideBySide, changeLine, diffDecks, diffHtml, sideBySideComponents } from "@pdflapas/diff";
import { CoreValidationError, expandSpec, flow, layoutSpec, measureText, table, text, toModel as coreToModel, toPdf as coreToPdf, type TextMeasurement } from "@pdflapas/pptxgenjs/core";

const options: PptxTextPropsOptions = {
    x: 1, y: 1, w: 3, h: 1,
    fontSize: 24,
    bold: true,
};
const presentation = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape);
const slide: PuppeteerSlide = presentation.addSlide();
const compatibleSlide: PptxSlide = slide;
slide.addText("Standalone package", options);
slide.addChart("bar", [{ name: "Series", labels: ["A", "B"], values: [2, 4] }], {
    x: 1, y: 2, w: 3, h: 2,
});
compatibleSlide.addText("Compatible slide type", { x: 4, y: 1, w: 3, h: 1 });
const { html } = await presentation.toHtml();
if (html.split('class="slide-element slide-text"').length - 1 !== 2) {
    throw new Error("Built package did not render consumer text boxes");
}
if (html.split('class="slide-element slide-chart"').length - 1 !== 1) {
    throw new Error("Built package did not render the consumer chart");
}
if (typeof modelToHtml !== "function") throw new Error("Built package does not export modelToHtml");
const stored = JSON.parse(JSON.stringify(presentation.getModel()));
if ((await modelToHtml(parseModel(stored))).html !== html) throw new Error("Built package: modelToHtml(parseModel(getModel() JSON)) is not toHtml()");
const drawn: string[] = [];
await modelToPdf(stored, { renderer: { render: async document => (drawn.push(document.html), new Uint8Array()) } });
if (drawn[0] !== html) throw new Error("Built package: modelToPdf(getModel() JSON) did not draw toHtml() with the given renderer");
stored.slides[0].background = "red;background:url(x)";
if (!(await modelToHtml(stored).then(() => false, error => error instanceof InvalidModelError))) throw new Error("Built package: modelToHtml accepted a color that adds CSS declarations");
const edited = parseModel(JSON.parse(JSON.stringify(presentation.getModel())));
(edited.slides[0]!.objects[0]!.style.geometry as { x: number }).x += 10;
if (diffDecks(presentation.getModel(), presentation.getModel()).length !== 0 || diffDecks(presentation.getModel(), edited)[0]?.kind !== "objectMoved") throw new Error("Built @pdflapas/diff did not diff the consumer deck");
if (diffHtml(html, html).length !== 0 || diffHtml(html, await modelToHtml(edited))[0]?.kind !== "objectMoved") throw new Error("Built @pdflapas/diff did not diff the consumer deck's HTML");
if (!(await modelToHtml(blacklineModel(presentation.getModel(), edited))).html.includes("Blackline outline")) throw new Error("Built @pdflapas/diff did not outline the moved object in the blackline");
const moved = diffDecks(presentation.getModel(), edited)[0];
const sideBySide = blacklineSideBySide(presentation.getModel(), edited);
if (moved === undefined || !JSON.stringify(sideBySide).includes(JSON.stringify(changeLine(moved))) || !(await modelToHtml(sideBySide, { components: sideBySideComponents() })).html.includes('href="#slide-1"')) throw new Error("Built @pdflapas/diff did not list the moved object in the side-by-side summary");
class ConsumerDeck extends PuppeteerGenPowerPoint {}
for (const [Target, unkerned] of [[ConsumerDeck, true], [PuppeteerGenLibreOffice, false]] as const) {
    const deck = new Proxy(new Target(), {});
    if (!(deck instanceof PuppeteerGen)) throw new Error("A target class is not a PuppeteerGen");
    deck.addSlide().addText("Target", { x: 1, y: 1, w: 3, h: 1, fontSize: 10 });
    if ((await deck.toHtml()).html.includes("font-kerning: none") !== unkerned) throw new Error(\`\${Target.name} wrote the wrong font-kerning\`);
}
// Without the optional Puppeteer packages: the default renders, "puppeteer" names what to install, closeBrowser() is a no-op.
const pdf = await presentation.toPdf();
if (new TextDecoder("latin1").decode(pdf.subarray(0, 5)) !== "%PDF-") throw new Error("The default renderer did not draw the consumer deck");
const missing = await new PuppeteerGen(undefined, { renderer: "puppeteer" }).toPdf().then(() => "", (error: Error) => error.message);
if (!missing.startsWith('renderer "puppeteer" needs the optional packages @pdflapas/puppeteer and puppeteer: add @pdflapas/puppeteer from the release zip (its INSTALL.md) and puppeteer to your dependencies')) throw new Error(\`renderer "puppeteer" without Puppeteer: \${missing}\`);
// The experimental core subpath (#459): its Node condition draws with the main entry's shared default renderer.
const coreSpec = { version: 1, pageSize: "16:9", pages: [{ objects: [text({ x: 1, y: 1, w: 3, h: 1 }, "Core spec"), table({ x: 1, y: 2, w: 4 }, [["A", "B"], [{ content: "C", colspan: 2 }]])] }] } as const;
if (coreToModel(coreSpec).value.slides[0]?.objects.map(object => object.kind).join() !== "text,table") throw new Error("Built core subpath did not lay out a text box and a table");
if (new TextDecoder("latin1").decode((await coreToPdf(coreSpec)).value.subarray(0, 5)) !== "%PDF-") throw new Error("Built core subpath did not draw with the default renderer");
if (!(await Promise.resolve().then(() => coreToModel({ ...coreSpec, version: 2 } as never)).then(() => false, error => error instanceof CoreValidationError))) throw new Error("Built core subpath accepted spec version 2");
// measureText (#1063) through the shared default renderer: the lines of a box too narrow for one, and on PuppeteerGen.
const measured: TextMeasurement = await measureText("Core spec measured in the packed package", { width: 1.5, style: { font: "Arial", size: 18 } });
if (measured.lines.length < 2 || measured.lines.map(line => line.text).join("") !== "Core spec measured in the packed package" || !(measured.height > 0)) throw new Error(\`Built core subpath measured \${JSON.stringify(measured)}\`);
if ((await new PuppeteerGen().measureText("Measured", { w: 3, fontFace: "Arial" })).lines.length !== 1) throw new Error("Built PuppeteerGen.measureText() did not measure one line");
// Templates and data binding (#1066): a page on a template whose slot is filled from data.
const templated = { version: 1, pageSize: "16:9", templates: { plain: { objects: [{ kind: "slot", name: "body" }] } }, pages: [{ id: "first", template: "plain", slots: { body: [{ kind: "text", id: "title", frame: { x: 1, y: 1, w: 3, h: 1 }, content: [{ runs: [{ text: { bind: "title" } }] }] }] } }] } as const;
const expanded = expandSpec(templated, { data: { title: "Bound" } }).pages[0]?.objects[0];
if (expanded?.kind !== "text" || expanded.id !== "title" || JSON.stringify(expanded.content) !== '[{"runs":[{"text":"Bound"}]}]') throw new Error("Built core subpath did not expand a template and a binding");
if (coreToModel(templated, { data: { title: "Bound" } }).value.slides[0]?.objects[0]?.kind !== "text") throw new Error("Built core subpath did not draw an expanded document");
// Flowing text (#1065): long text over two columns and a continuation page, measured by the shared default renderer.
const flowing = { version: 1, pageSize: "16:9", pages: [{ objects: [flow({ x: 0.5, y: 0.5, w: 6, h: 1 }, "Flowing text in the packed package. ".repeat(40), { id: "story", columns: 2, gap: 0.5, style: { font: "Arial" }, continue: {} })] }] } as const;
const laid = await layoutSpec(flowing);
if (laid.spec.pages.length < 2 || laid.flows[0]?.boxes[1]?.id !== "story/1/2" || laid.flows[0]?.overflow.length !== 0) throw new Error(\`Built core subpath laid out \${JSON.stringify(laid.flows)}\`);
if (new TextDecoder("latin1").decode((await coreToPdf(flowing)).value.subarray(0, 5)) !== "%PDF-") throw new Error("Built core subpath did not draw a flow");
await closeBrowser();
await closeDefaultRenderer();
console.log("standalone package consumer passed");
`;
    const consumerSourcePath = join(consumerDirectory, "consumer.ts");

    await writeFile(consumerSourcePath, consumerSource);
    // The public API with plain PptxGenJS literals against the built declarations: no internal brand leaks (#277).
    const apiTypes = await readFile(resolve(projectRoot, "tests/publicApiTypes.ts"), "utf8");
    const apiTypesEntries: Record<string, string> = { "@pdflapas/pptxgenjs": names.main, "@pdflapas/pptxgenjs/html": names.html, "@pdflapas/wasm": names.wasm };

    await writeFile(
        join(consumerDirectory, "api-types-consumer.ts"),
        apiTypes.replace(/from "([^"]+)"/g, (statement, specifier: string) => `from "${apiTypesEntries[specifier] ?? specifier}"`),
    );
    // The PDFKit renderer (#316), typechecked with the others (#354): its node condition loads system fonts, and it draws a shadow through its dependencies.
    const pdfkitConsumerSource = `
import PuppeteerGen, { PAGE_SIZES } from "${names.main}";
import { createPdfkitRenderer, createPdfkitRendererPool, loadSystemFonts } from "@pdflapas/pdfkit";

const fonts = await loadSystemFonts();
const renderer = await createPdfkitRenderer({ fonts });
const presentation = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { renderer });
presentation.addSlide().addText("PDFKit package consumer", { x: 1, y: 1, w: 4, h: 1, fontFace: "Calibri" });
presentation.addSlide().addShape("rect", { x: 1, y: 1, w: 2, h: 1, fill: { color: "0088CC" }, shadow: { type: "outer", blur: 4, offset: 3, angle: 45, color: "000000", opacity: 0.5 } });
const bytes = await presentation.toPdf();
const pdf = new TextDecoder("latin1").decode(bytes);
if (!pdf.startsWith("%PDF-") || pdf.match(/\\/Type\\s*\\/Page\\b(?!s)/g)?.length !== 2 || !pdf.includes("/SMask")) throw new Error("PDFKit entry did not render a two-page PDF with a shadow");
// The pool's worker is a separate file in dist/: it must start from the package and render the same bytes.
const pool = await createPdfkitRendererPool({ fonts, workers: 1 });
const pooled = await pool.render(await presentation.toHtml());
await pool.close();
if (pooled.length !== bytes.length || pooled.some((byte, index) => byte !== bytes[index])) throw new Error("createPdfkitRendererPool() rendered other bytes than createPdfkitRenderer()");
console.log(\`PDFKit package consumer generated a PDF under \${"Bun" in globalThis ? "Bun" : "Node.js"}\`);
`;
    const pdfkitConsumerPath = join(consumerDirectory, "pdfkit-consumer.ts");

    await writeFile(pdfkitConsumerPath, pdfkitConsumerSource);
    await writeFile(
        join(consumerDirectory, "tsconfig.json"),
        JSON.stringify(
            {
                compilerOptions: {
                    lib: ["ESNext", "DOM"],
                    target: "ESNext",
                    module: "Preserve",
                    moduleResolution: "bundler",
                    strict: true,
                    skipLibCheck: false,
                    types: [],
                    noEmit: true,
                },
                files: ["consumer.ts", "api-types-consumer.ts", "pdfkit-consumer.ts"],
            },
            null,
            2,
        ),
    );
    await run([resolve(projectRoot, "node_modules/.bin/tsc"), "-p", "tsconfig.json"], consumerDirectory);
    await run(["node", consumerSourcePath], consumerDirectory);

    if (hasBun) {
        await run(["bun", "run", consumerSourcePath], consumerDirectory);
    }

    const nodeConsumerSource = `
import { execFileSync, spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import PuppeteerGen, { compareSnapshots, PAGE_SIZES, PuppeteerGenPowerPoint, snapshot } from "${names.main}";
import { snapshot as specSnapshot } from "@pdflapas/pptxgenjs/core";

if (typeof globalThis.Bun !== "undefined") {
    throw new Error("Node compatibility test unexpectedly ran under Bun");
}
const presentation = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape);
const slide = presentation.addSlide();
slide.addText("Node package consumer", { x: 1, y: 1, w: 3, h: 1 });
const imagePath = join(process.cwd(), "node-consumer.svg");
await writeFile(imagePath, '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="blue"/></svg>');
slide.addImage({ path: imagePath, x: 5, y: 1, w: 1, h: 1 });
slide.addChart("bar", [{ name: "Series", labels: ["A", "B"], values: [2, 4] }], {
    x: 1, y: 2, w: 3, h: 2,
});
const rendered = (await presentation.toHtml()).html;
if (rendered.split('class="slide-element slide-text"').length - 1 !== 1) {
    throw new Error("Packed package did not render text under Node.js");
}
if (rendered.split('class="slide-element slide-chart"').length - 1 !== 1) {
    throw new Error("Packed package did not render a chart under Node.js");
}
const pdfPath = join(process.cwd(), "node-consumer.pdf");
await presentation.writeFile({ fileName: pdfPath });
const pdf = await readFile(pdfPath);
if (pdf.subarray(0, 4).toString() !== "%PDF") {
    throw new Error("Packed package did not generate a PDF under Node.js");
}
const html = await presentation.toHtml();
if (!html.html.includes('src="data:image/svg+xml;base64,') || html.html.includes("data-source-path")) {
    throw new Error("Packed package toHtml() did not inline the file image under Node.js");
}
if (Buffer.from(await presentation.toPdf()).subarray(0, 4).toString() !== "%PDF") {
    throw new Error("Packed package toPdf() did not return PDF bytes under Node.js");
}
// The PowerPoint target reads an installed face's metrics through fontconfig: Liberation Sans 18pt puts the
// baseline 28.8 x 1854/2288 px below the line top, a face that is not installed 24 px. The HTML keeps it exact and
// names PowerPoint's 1/600 in baseline grid (0.16 px) the renderers round each line onto (#826).
let liberationSans = false;
try {
    liberationSans = execFileSync("fc-match", ["-f", "%{family}", "Liberation Sans"], { encoding: "utf8" }).split(",").includes("Liberation Sans");
} catch {}
const powerPoint = new PuppeteerGenPowerPoint();
powerPoint.addSlide().addText("Installed font", { x: 1, y: 1, w: 3, h: 1, fontFace: "Liberation Sans", fontSize: 18 });
const powerPointHtml = (await powerPoint.toHtml()).html;
const baseline = Number(powerPointHtml.match(/data-line-baseline="([^"]*)"/)?.[1]);
if (Math.abs(baseline - (liberationSans ? (28.8 * 1854) / 2288 : 24)) > 1e-3 || !/data-baseline-grid="0\\.16px"/.test(powerPointHtml)) {
    throw new Error(\`Packed package PowerPoint target placed the Liberation Sans baseline at \${baseline} (installed: \${liberationSans}) under Node.js\`);
}
// The bins of @pdflapas/diff (#789) under Node.js, with @pdflapas/pptxgenjs as the optional peer that reads models and draws.
const before = join(process.cwd(), "before.json");
const after = join(process.cwd(), "after.json");
// The image path is relative: pdflapas-blackline resolves it against the model file's directory, not its working directory.
const diffDeck = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape);
const diffSlide = diffDeck.addSlide();
diffSlide.addText("Lorem ipsum", { x: 1, y: 1, w: 3, h: 1 });
diffSlide.addImage({ path: "node-consumer.svg", x: 5, y: 1, w: 1, h: 1 });
const edited = diffDeck.getModel();
edited.slides[0].objects[0].style.geometry.x += 10;
await writeFile(before, JSON.stringify(diffDeck.getModel()));
await writeFile(after, JSON.stringify(edited));
const bin = (name, ...args) => spawnSync("node", [join(process.cwd(), "node_modules/.bin", name), ...args], { encoding: "utf8", cwd: tmpdir() });
const same = bin("pdflapas-diff", before, before);
const moved = bin("pdflapas-diff", before, after);
if (same.status !== 0 || same.stdout !== "The decks are identical.\\n" || moved.status !== 1 || !moved.stdout.includes("moved") || bin("pdflapas-diff", before).status !== 2) {
    throw new Error(\`pdflapas-diff under Node.js: \${JSON.stringify([same, moved])}\`);
}
const blacklinePath = join(process.cwd(), "blackline.pdf");
const blackline = bin("pdflapas-blackline", before, after, "--out", blacklinePath);
if (blackline.status !== 0 || (await readFile(blacklinePath)).subarray(0, 4).toString() !== "%PDF") {
    throw new Error(\`pdflapas-blackline under Node.js: \${blackline.stderr}\`);
}
// Snapshots (#1062): the same deck twice is unchanged, a spec is snapshotted, and the built snapshot command line
// writes and checks a batch through its pdflapas-snapshot bin.
const snapshotDeck = () => {
    const deck = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape);
    deck.addSlide().addText("Snapshot", { x: 1, y: 1, w: 3, h: 1 });
    return deck;
};
const specSnap = await specSnapshot({ version: 1, pageSize: "16:9", pages: [{ objects: [] }] });
if (compareSnapshots({ deck: await snapshot(snapshotDeck()) }, { deck: await snapshot(snapshotDeck()) }).changes.length !== 0 || specSnap.pages !== 1) {
    throw new Error("Packed @pdflapas/pptxgenjs snapshots differ for the same deck under Node.js");
}
const documentsPath = join(process.cwd(), "documents.mjs");
await writeFile(documentsPath, 'import PuppeteerGen from "@pdflapas/pptxgenjs";\\nexport default { deck: () => { const deck = new PuppeteerGen(); deck.addSlide().addText(process.env.TITLE ?? "Title", { x: 1, y: 1, w: 3, h: 1 }); return deck; } };\\n');
const snapshotCli = (env, ...args) => spawnSync("node", [join(process.cwd(), "node_modules/.bin/pdflapas-snapshot"), ...args], { encoding: "utf8", cwd: process.cwd(), env: { ...process.env, ...env } });
const snapshotsPath = join(process.cwd(), "snapshots");
const written = snapshotCli({}, "write", documentsPath, snapshotsPath, "--models");
const unchanged = snapshotCli({}, "check", documentsPath, snapshotsPath);
const changed = snapshotCli({ TITLE: "Retitled" }, "check", documentsPath, snapshotsPath, "--report", join(process.cwd(), "report"));
if (written.status !== 0 || unchanged.status !== 0 || changed.status !== 1 || !(await readFile(join(process.cwd(), "report", "deck.html"), "utf8")).includes("Retitled")) {
    throw new Error(\`snapshot command line under Node.js: \${JSON.stringify([written, unchanged, changed])}\`);
}
console.log("Node.js package consumer generated a PDF and ran the diff bins");
`;
    const nodeConsumerSourcePath = join(consumerDirectory, "consumer.mjs");

    await writeFile(nodeConsumerSourcePath, nodeConsumerSource);
    await run(["node", nodeConsumerSourcePath], consumerDirectory);

    // The /html entry must stay browser-safe at the package level, and run against a caller-supplied DOM.
    const htmlConsumerSource = `
import PuppeteerGen, { PAGE_SIZES, type HtmlPresentationDocument, type PresentationRenderer } from "${names.html}";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

export async function check(createDocument: () => Document): Promise<void> {
    const received: HtmlPresentationDocument[] = [];
    const renderer: PresentationRenderer = { render: async document => (received.push(document), new Uint8Array([37, 80, 68, 70])) };
    const presentation = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { createDocument, renderer });
    presentation.addSlide().addText("HTML entry", { x: 1, y: 1, w: 3, h: 1 }).addImage({ data: PNG, x: 1, y: 2, w: 1, h: 1 });
    const html = await presentation.toHtml();
    if (!html.html.includes("HTML entry") || !html.html.includes("@page") || !html.html.includes(PNG)) throw new Error("html entry toHtml() output is incomplete");
    if ((await presentation.toPdf()).length !== 4 || received[0]?.html !== html.html) throw new Error("html entry did not delegate to the renderer");
    const failures = await Promise.all([
        new PuppeteerGen(undefined, { createDocument }).toPdf().then(() => "", (error: Error) => error.message),
        presentation.writeFile({ fileName: "deck.pdf" }).then(() => "", (error: Error) => error.message),
    ]);
    if (!failures[0]?.includes("requires a renderer") || !failures[1]?.includes("Node entry")) throw new Error(\`html entry errors were not explicit: \${failures.join(" | ")}\`);
}
`;

    await writeFile(join(consumerDirectory, "html-consumer.ts"), htmlConsumerSource);
    const browserBundle = await build({ entryPoints: [join(consumerDirectory, "html-consumer.ts")], bundle: true, platform: "browser", format: "esm", metafile: true, write: false, logLevel: "silent" }).catch((error: unknown) => {
        throw new Error("The packed html entry failed to bundle for the browser", { cause: error });
    });
    const browserInputs = Object.keys(browserBundle.metafile.inputs);
    const nodeOnlyInputs = browserInputs.filter(path => /(^|\/)node_modules\/(puppeteer(-core)?|@puppeteer\/[^/]+|jsdom)\/|^node:/.test(path));

    if (nodeOnlyInputs.length) {
        throw new Error(`The packed html entry pulled Node-only modules into a browser bundle: ${nodeOnlyInputs.join(", ")}`);
    }

    const htmlRunnerSource = `
import { JSDOM } from "jsdom";
import { check } from "./html-consumer.ts";
await check(() => new JSDOM("<!DOCTYPE html><html><head></head><body></body></html>").window.document);
console.log("html entry package consumer passed");
`;
    const htmlRunnerPath = join(consumerDirectory, "html-runner.mts");

    await writeFile(htmlRunnerPath, htmlRunnerSource);
    const htmlConfig = JSON.parse(await readFile(join(consumerDirectory, "tsconfig.json"), "utf8"));

    htmlConfig.files.push("html-consumer.ts");
    await writeFile(join(consumerDirectory, "tsconfig.json"), JSON.stringify(htmlConfig, null, 2));
    await run([resolve(projectRoot, "node_modules/.bin/tsc"), "-p", "tsconfig.json"], consumerDirectory);
    await run(["node", htmlRunnerPath], consumerDirectory);

    if (hasBun) {
        await run(["bun", "run", htmlRunnerPath], consumerDirectory);
    }

    // The ./wasm entry: its browser condition must stay browser-safe, and it renders under Node and Bun.
    const wasmConsumerSource = `
import PuppeteerGen, { PAGE_SIZES } from "${names.main}";
import { createWasmRenderer, createWasmRendererPool, loadSystemFonts } from "${names.wasm}";

// On a mismatch, both PDFs go to CI's "Upload mismatching PDFs" step, and the error names the first differing byte (#1147).
async function expectSameBytes(name: string, file: string, actual: Uint8Array, expected: Uint8Array): Promise<void> {
    let offset = 0;

    while (offset < actual.length && offset < expected.length && actual[offset] === expected[offset]) {
        offset++;
    }

    if (offset === actual.length && offset === expected.length) {
        return;
    }

    // The consumer compiles without Node's types: name the module as a string, and its two functions here.
    const { mkdir, writeFile } = (await import("node:fs/promises" as string)) as { mkdir(path: string, options: { recursive: true }): Promise<unknown>; writeFile(path: string, data: Uint8Array): Promise<void> };
    const directory = ${JSON.stringify(mismatchDirectory)};
    const prefix = \`\${directory}/\${file}-\${"Bun" in globalThis ? "bun" : "node"}\`;

    await mkdir(directory, { recursive: true });
    await writeFile(\`\${prefix}-actual.pdf\`, actual);
    await writeFile(\`\${prefix}-expected.pdf\`, expected);
    throw new Error(\`\${name} rendered other bytes than createWasmRenderer(): \${actual.length} bytes against \${expected.length}, first difference at offset \${offset}; both PDFs are in \${directory}\`);
}

const fonts = await loadSystemFonts();
const renderer = await createWasmRenderer({ fonts });
const presentation = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { renderer });
presentation.addSlide().addText("WASM package consumer", { x: 1, y: 1, w: 4, h: 1, fontFace: "Calibri" });
presentation.addSlide().addShape("roundRect", { x: 1, y: 1, w: 2, h: 1, fill: { color: "0088CC" } });
const bytes = await presentation.toPdf();
const pdf = new TextDecoder("latin1").decode(bytes);
if (!pdf.startsWith("%PDF-") || pdf.match(/\\/Type\\s*\\/Page\\b(?!s)/g)?.length !== 2) throw new Error("WASM entry did not render a two-page PDF");
// The pool's worker is a separate file in dist/: it must start from the package and render the same bytes.
const pool = await createWasmRendererPool({ fonts, workers: 1 });
const pooled = await pool.render(await presentation.toHtml());
if (pool.renderModelHtml !== undefined) throw new Error("a default createWasmRendererPool() exposes renderModelHtml(), so its workers would load the HTML builder");
await expectSameBytes("createWasmRendererPool()", "pool", pooled, bytes);
await pool.close();
// With buildHtmlInWorkers, toPdf() through the pool builds the HTML in the worker with the main package's dist/modelHtml.js (#614).
const htmlPool = await createWasmRendererPool({ fonts, workers: 1, buildHtmlInWorkers: true });
const renderModelHtml = htmlPool.renderModelHtml;
if (renderModelHtml === undefined) throw new Error("createWasmRendererPool({ buildHtmlInWorkers: true }) has no renderModelHtml()");
const inWorker = await new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { renderer: { render: htmlPool.render.bind(htmlPool), renderModelHtml: request => { if (!request.htmlModule.endsWith("/dist/modelHtml.js")) throw new Error(\`toPdf() named \${request.htmlModule}, not the package's dist/modelHtml.js\`); return renderModelHtml(request); } } });
inWorker.addSlide().addText("WASM package consumer", { x: 1, y: 1, w: 4, h: 1, fontFace: "Calibri" });
inWorker.addSlide().addShape("roundRect", { x: 1, y: 1, w: 2, h: 1, fill: { color: "0088CC" } });
const workerBytes = await inWorker.toPdf();
await htmlPool.close();
await expectSameBytes("toPdf() through the pool", "pool-worker-html", workerBytes, bytes);
console.log(\`WASM package consumer generated a PDF under \${"Bun" in globalThis ? "Bun" : "Node.js"}\`);
`;
    const wasmConsumerPath = join(consumerDirectory, "wasm-consumer.ts");

    await writeFile(wasmConsumerPath, wasmConsumerSource);
    const wasmBrowserPath = join(consumerDirectory, "wasm-browser.ts");

    await writeFile(wasmBrowserPath, `export { createWasmRenderer } from "${names.wasm}";\n`);
    const wasmBrowserBundle = await build({ entryPoints: [wasmBrowserPath], bundle: true, platform: "browser", format: "esm", metafile: true, write: false, logLevel: "silent" }).catch((error: unknown) => {
        throw new Error("The packed wasm entry failed to bundle for the browser", { cause: error });
    });
    const wasmInputs = Object.keys(wasmBrowserBundle.metafile.inputs);

    if (!wasmInputs.some(path => path.endsWith("@pdflapas/wasm/dist/browser.js")) || wasmInputs.some(path => /(^|\/)node_modules\/(puppeteer(-core)?|@puppeteer\/[^/]+|jsdom)\/|^node:/.test(path))) {
        throw new Error(`The packed wasm entry's browser condition is not browser-safe: ${wasmInputs.join(", ")}`);
    }

    const wasmConfig = JSON.parse(await readFile(join(consumerDirectory, "tsconfig.json"), "utf8"));

    wasmConfig.files.push("wasm-consumer.ts");
    await writeFile(join(consumerDirectory, "tsconfig.json"), JSON.stringify(wasmConfig, null, 2));
    await run([resolve(projectRoot, "node_modules/.bin/tsc"), "-p", "tsconfig.json"], consumerDirectory);
    await run(["node", wasmConsumerPath], consumerDirectory);

    if (hasBun) {
        await run(["bun", "run", wasmConsumerPath], consumerDirectory);
    }

    await run(["node", pdfkitConsumerPath], consumerDirectory);

    if (hasBun) {
        await run(["bun", "run", pdfkitConsumerPath], consumerDirectory);
    }

    // The native prototype: Bun (bun:ffi) and Node (koffi) render the WASM bytes when this host's platform package
    // carries the library (npm run build:native before packing), else name the missing library.
    const nativeConsumerSource = `
import PuppeteerGen, { PAGE_SIZES } from "${names.main}";
import { createNativeRenderer, createNativeRendererPool } from "@pdflapas/native";
import { createWasmRenderer, loadSystemFonts } from "${names.wasm}";

const fonts = await loadSystemFonts();
const presentation = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape);
presentation.addSlide().addText("Native package consumer", { x: 1, y: 1, w: 4, h: 1, fontFace: "Calibri" });
const document = await presentation.toHtml();
const native = await createNativeRenderer({ fonts }).then(renderer => renderer, (error: Error) => error);
if (native instanceof Error) {
    if (!/^@pdflapas\\/native-[a-z0-9-]+\\/pdflapas_native\\.(so|dylib|dll), the library of @pdflapas\\/native for .* is not installed/.test(native.message)) throw native;
} else {
    const pool = await createNativeRendererPool({ fonts, threads: 2 });
    const [a, b, c] = [await native.render(document), await (await createWasmRenderer({ fonts })).render(document), await pool.render(document)];
    await pool.close();
    for (const other of [a, c]) {
        if (other.length !== b.length || other.some((byte, index) => byte !== b[index])) throw new Error("@pdflapas/native rendered other bytes than @pdflapas/wasm");
    }
}
console.log(\`native package consumer passed under \${"Bun" in globalThis ? "Bun" : "Node.js"}\${native instanceof Error ? \`: \${native.message}\` : ", byte-identical to WASM"}\`);
`;
    const nativeConsumerPath = join(consumerDirectory, "native-consumer.ts");

    await writeFile(nativeConsumerPath, nativeConsumerSource);
    const nativeConfig = JSON.parse(await readFile(join(consumerDirectory, "tsconfig.json"), "utf8"));

    nativeConfig.files.push("native-consumer.ts");
    await writeFile(join(consumerDirectory, "tsconfig.json"), JSON.stringify(nativeConfig, null, 2));
    await run([resolve(projectRoot, "node_modules/.bin/tsc"), "-p", "tsconfig.json"], consumerDirectory);
    await run(["node", nativeConsumerPath], consumerDirectory);

    if (hasBun) {
        await run(["bun", "run", nativeConsumerPath], consumerDirectory);
    }

    // Puppeteer opted into (#65): the optional peers installed beside the core, Chromium fetched for that version. The
    // "edit the HTML, print with Puppeteer" path: toHtml() into PuppeteerPdfRenderer.render(), and renderer: "puppeteer".
    const puppeteerManifest = JSON.parse(await readFile(resolve(projectRoot, "packages/puppeteer/package.json"), "utf8")) as { dependencies: Record<string, string> };

    await run(["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund", `@pdflapas/puppeteer@file:${relative(consumerDirectory, tarballs["@pdflapas/puppeteer"]!)}`, `puppeteer@${puppeteerManifest.dependencies.puppeteer}`], consumerDirectory);
    // --ignore-scripts skips Puppeteer's browser download, and the consumer resolves the newest puppeteer in that range
    // (not our lockfile's), so fetch the browser that version renders with.
    await run(["npx", "puppeteer", "browsers", "install", "chrome-headless-shell"], consumerDirectory);
    const puppeteerConsumerSource = `
import PuppeteerGen, { closeBrowser, modelToPdf, PAGE_SIZES, pptxHtmlDocument } from "${names.main}";
import { PuppeteerPdfRenderer, printHtml } from "@pdflapas/puppeteer";

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, index) => byte === b[index]);
const presentation = new PuppeteerGen(PAGE_SIZES.SCREEN_16X9.landscape, { renderer: "puppeteer" });
presentation.addSlide().addText("Draft", { x: 1, y: 1, w: 4, h: 1 });
const document = await presentation.toHtml();
const printed = await new PuppeteerPdfRenderer().render(document);
if (new TextDecoder("latin1").decode(printed.subarray(0, 5)) !== "%PDF-") throw new Error("PuppeteerPdfRenderer did not print toHtml()");
if (!same(await presentation.toPdf(), printed) || !same(await modelToPdf(presentation.getModel(), { renderer: "puppeteer" }), printed)) throw new Error('renderer: "puppeteer" printed other bytes than PuppeteerPdfRenderer');
const edited = pptxHtmlDocument(document.html.replace(">Draft</span>", ">Final</span>"));
if (!edited.html.includes(">Final</span>") || same(await new PuppeteerPdfRenderer().render(edited), printed)) throw new Error("PuppeteerPdfRenderer did not print the edited HTML");
if (!printHtml(document.html).includes(">Draft</span>")) throw new Error("printHtml() lost the deck's text");
await closeBrowser();
console.log(\`Puppeteer package consumer printed toHtml() and edited HTML under \${"Bun" in globalThis ? "Bun" : "Node.js"}\`);
`;
    const puppeteerConsumerPath = join(consumerDirectory, "puppeteer-consumer.ts");

    await writeFile(puppeteerConsumerPath, puppeteerConsumerSource);
    const puppeteerConfig = JSON.parse(await readFile(join(consumerDirectory, "tsconfig.json"), "utf8"));

    puppeteerConfig.files.push("puppeteer-consumer.ts");
    await writeFile(join(consumerDirectory, "tsconfig.json"), JSON.stringify(puppeteerConfig, null, 2));
    await run([resolve(projectRoot, "node_modules/.bin/tsc"), "-p", "tsconfig.json"], consumerDirectory);
    await run(["node", puppeteerConsumerPath], consumerDirectory);

    if (hasBun) {
        await run(["bun", "run", puppeteerConsumerPath], consumerDirectory);
    }

    // Install React only after the core consumer has been typechecked and run without it.
    await run(["npm", "install", "--save-dev", "--ignore-scripts", "--no-audit", "--no-fund", ...["react", "react-dom", "@types/react", "@types/react-dom"].map(name => `${name}@${rootMetadata.devDependencies[name]}`)], consumerDirectory);
    const reactConsumerSource = `
import { createElement, useId } from "react";
import PuppeteerGen from "${names.main}";
import { registerReactComponent } from "${names.react}";

function Card({ label }: { label: string }) {
    const id = useId();
    return createElement("section", { id }, label);
}
const p = new PuppeteerGen();
registerReactComponent(p, "card", 1, Card, {
    parseProps(props) {
        if (typeof props.label !== "string") throw new Error("Invalid label");
        return { label: props.label };
    },
});
const slide = p.addSlide();
slide.addComponent({ type: "card", version: 1, props: { label: "React consumer" } }, { x: 1, y: 1, w: 3, h: 1 });
slide.addComponent({ type: "card", version: 1, props: { label: "Second" } }, { x: 1, y: 2, w: 3, h: 1 });
const cards = [...(await p.toHtml()).html.matchAll(/<section id="([^"]+)">([^<]*)<[/]section>/g)];
if (cards[0]?.[2] !== "React consumer" || cards[0][1] === cards[1]?.[1]) throw new Error("React adapter consumer failed");
console.log("React adapter package consumer passed");
`;
    const reactConsumerPath = join(consumerDirectory, "react-consumer.ts");

    await writeFile(reactConsumerPath, reactConsumerSource);
    const config = JSON.parse(await readFile(join(consumerDirectory, "tsconfig.json"), "utf8"));

    config.files.push("react-consumer.ts");
    await writeFile(join(consumerDirectory, "tsconfig.json"), JSON.stringify(config, null, 2));
    await run([resolve(projectRoot, "node_modules/.bin/tsc"), "-p", "tsconfig.json"], consumerDirectory);
    await run(["node", reactConsumerPath], consumerDirectory);

    if (hasBun) {
        await run(["bun", "run", reactConsumerPath], consumerDirectory);
    }

    // The same consumers under Node's own resolution (nodenext), which needs file extensions in every
    // relative import of the shipped declarations (#226), plus a CommonJS file that requires each entry.
    // The main entry's declarations reach @pdflapas/model and @pdflapas/wasm, and skipLibCheck is off.
    const requireConsumerSource = `
import Main = require("${names.main}");
import Html = require("${names.html}");
import Wasm = require("${names.wasm}");
import React = require("${names.react}");
export const entries: unknown[] = [Main.default, Html.default, Wasm.createWasmRenderer, React.registerReactComponent];
`;

    await writeFile(join(consumerDirectory, "require-consumer.cts"), requireConsumerSource);
    await writeFile(join(consumerDirectory, "tsconfig.nodenext.json"), JSON.stringify({ extends: "./tsconfig.json", compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext" }, files: [...config.files, "require-consumer.cts"] }, null, 2));
    await run([resolve(projectRoot, "node_modules/.bin/tsc"), "-p", "tsconfig.nodenext.json"], consumerDirectory);
} finally {
    await rm(temporaryRoot, { recursive: true, force: true });
}
