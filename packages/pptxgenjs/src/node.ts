// Node runtime adapters: jsdom, filesystem image paths, installed font metrics and advances, the default WASM renderer, opt-in Puppeteer and file writes.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { type FileHandle, open, realpath, writeFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { PresentationRenderer } from "@pdflapas/model";
import { createWasmRenderer, loadSystemFonts, type WasmRenderer } from "@pdflapas/wasm";
import { JSDOM } from "jsdom";
import type { FontFileResult, FontMetricsResult, GlyphAdvancesResult, UnreadableFont } from "./defaults";
import { type FontVariation, readFontWinMetrics, readGlyphAdvances, readVariableInstances } from "./fontMetrics";
import { dataUri, IMAGE_SOURCE_LIMITS, type ImageSourceOptions, imageResolver, imageTooLargeError, MIME_TYPES, resolveRemoteImageSource } from "./normalize/image";
import { resolveFileName } from "./output";
import { parseModel } from "./modelSchema";
import { type HtmlPresentationDocument, type ModelToHtmlOptions, trustedModelToHtml } from "./render/document";
import { modelFontFaces } from "./render/fontFace";
import { checkedRenderer, type ModelToPdfOptions as CoreModelToPdfOptions, trustedModelToPdf } from "./render/pdf";
import type { PageSizeInput } from "./pageLayouts";
import type { PptxWriteFileProps } from "./pptx";
import { PuppeteerGen as CorePuppeteerGen, type PuppeteerGenOptions as CorePuppeteerGenOptions } from "./PuppeteerGen";
import { POWERPOINT_FACES } from "./target";

export function createNodeDocument(): Document {
    return new JSDOM("<!DOCTYPE html><html><head></head><body></body></html>").window.document;
}

/** The image media type of `path` by its extension; `source` names it in the error. */
function imageMime(path: string, source: string): string {
    const mime = MIME_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";

    if (!mime.startsWith("image/")) {
        throw new Error(`Unsupported image type '${mime}': ${source}; an image path must end in .png, .jpg, .jpeg, .gif, .svg or .webp`);
    }

    return mime;
}

/**
 * Data URIs and http(s) URLs as in the core, plus file paths and file: URLs relative to the working directory,
 * or to `options.baseDir`, which then confines them. Errors name the path as given, not where it resolves, so
 * a service that passes them on does not disclose its directory layout.
 */
export async function resolveImageSource(source: string, options: ImageSourceOptions = {}): Promise<string> {
    if (/^(data:|https?:\/\/)/i.test(source)) {
        return resolveRemoteImageSource(source, options);
    }

    if (options.allowLocalPaths === false) {
        throw new Error(`Local image paths are not allowed (PuppeteerGen option imageSources.allowLocalPaths is false): ${source}; use a data URI${options.allowRemote === false ? "" : " or an http(s) URL"}`);
    }

    const path = source.startsWith("file:") ? fileURLToPath(source) : resolve(options.baseDir ?? process.cwd(), source);

    imageMime(path, source);
    // `path` with symlinks followed, or the error naming `source` when it cannot be read.
    let real: string;

    try {
        real = await realpath(path);
    } catch (error) {
        // `as`: fs errors are ErrnoExceptions
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            throw new Error(`Image file not found: ${source}`, { cause: error });
        }

        throw new Error(`Unable to read image file: ${source}`, { cause: error });
    }

    // The extension of the file actually read counts too: a symlink named like an image may point at anything.
    const mime = imageMime(real, source);

    if (options.baseDir !== undefined) {
        const base = await realpath(options.baseDir).catch((error: unknown) => {
            throw new Error(`PuppeteerGen option imageSources.baseDir is not a readable directory: ${options.baseDir}`, { cause: error });
        });
        const inside = relative(base, real);

        if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
            throw new Error(`Image path is outside imageSources.baseDir: ${source} (symlinks followed); move the image into the directory or use a data URI`);
        }
    }

    let file: FileHandle;

    try {
        file = await open(real);
    } catch (error) {
        throw new Error(`Unable to read image file: ${source}`, { cause: error });
    }

    try {
        // The size is checked on the opened file, so it cannot be swapped for a larger one before the read.
        const info = await file.stat();

        if (!info.isFile()) {
            throw new Error(`Image path is not a file: ${source}`);
        }

        const maxBytes = options.maxBytes ?? IMAGE_SOURCE_LIMITS.maxBytes;

        if (info.size > maxBytes) {
            throw imageTooLargeError(source, info.size, maxBytes);
        }

        return dataUri(await file.readFile(), mime);
    } finally {
        await file.close();
    }
}

// fc-match's output: the matched file, its face index and its family names (comma-separated), one per line.
const FC_MATCH_FORMAT = "%{file}\\n%{index}\\n%{family}";
// fc-match builds fontconfig's cache on a cold start, which can take seconds.
const FC_MATCH_TIMEOUT_MS = 10_000;
// fontconfig's face index keeps a variable font's named instance in its upper 16 bits; the face is the lower 16.
const FC_FACE_INDEX_MASK = 0xffff;
// The weight of a family's Bold, which `:bold` asks for.
const BOLD_WEIGHT = 700;
// Characters fontconfig's pattern syntax reads (family list, size, properties), escaped to stay part of the name.
const FC_PATTERN_SPECIAL = /[\\\-:,]/g;
// fc-list's family names, one font per line, separated by commas (a comma inside a name is escaped).
const FC_LIST_SEPARATOR = /(?<!\\),/;
const FC_LIST_ESCAPE = /\\(.)/g;

/**
 * The lower-case family names of the installed fonts, listed once per process with fc-list (empty without
 * fontconfig): a face that is not installed then costs a set lookup, not an fc-match spawn, so a deck naming many
 * made-up faces neither blocks the event loop per name nor grows the caches below. Global for the reasons
 * installedFontMetrics is; set on the first lookup, never released. A font installed later is seen by a new process.
 */
let installedFamilies: ReadonlySet<string> | undefined;

function isInstalledFamily(fontFace: string): boolean {
    if (installedFamilies === undefined) {
        try {
            // A line per font file: the default 1 MiB output buffer is too small for large font collections.
            const output = execFileSync("fc-list", ["--format", "%{family}\\n"], { encoding: "utf8", timeout: FC_MATCH_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
            const families = new Set<string>();

            for (const line of output.split("\n")) {
                for (const family of line.split(FC_LIST_SEPARATOR)) {
                    families.add(family.replace(FC_LIST_ESCAPE, "$1").trim().toLowerCase());
                }
            }

            installedFamilies = families;
        } catch {
            // No fontconfig (macOS and Windows without it) or it failed: FONT_WIN_METRICS applies.
            installedFamilies = new Set();
        }
    }

    return installedFamilies.has(fontFace.toLowerCase());
}

/** Most words a named instance's style adds to its family's name: Segoe UI Variable's add two ("Display Semibold"). */
const MAX_INSTANCE_STYLE_WORDS = 4;

/**
 * The installed families a named instance's face starts with, longest first ("Segoe UI Variable" of "Segoe UI
 * Variable Display Semibold"): Windows lists a variable font's named instances as families of their own
 * (readVariableInstances), fontconfig as styles of the font's family.
 */
function instanceFamilies(fontFace: string): string[] {
    const words = fontFace.split(" ");
    const families: string[] = [];

    // An instance's style is a word or two ("Display Semibold"); trying every prefix made a face of 10k words cost
    // 0.5 s per lookup (#1023).
    for (let count = words.length - 1; count > 0 && count >= words.length - MAX_INSTANCE_STYLE_WORDS; count--) {
        const family = words.slice(0, count).join(" ");

        if (isInstalledFamily(family)) {
            families.push(family);
        }
    }

    return families;
}

/** Whether fontconfig has `fontFace` as a family, or as the family of a named instance's face (instanceFamilies). */
function isInstalledFace(fontFace: string): boolean {
    return isInstalledFamily(fontFace) || instanceFamilies(fontFace).length > 0;
}

/**
 * Installed fonts' metrics by lower-case face name, unknown when the face is not installed, unreadable when its file cannot be read. Global because the
 * installed fonts are the process's environment, not a deck's, and each lookup spawns fc-match and reads a font file:
 * every presentation in the process shares it. Owned by resolveInstalledFontMetrics(); never released, and bounded by
 * the installed families: only a face fc-list names gets an entry. A font installed later is seen by a new process.
 */
const installedFontMetrics = new Map<string, FontMetricsResult | UnreadableFont>();

/**
 * Installed fonts' advances by weight, style and lower-case face name, unknown when the face is not installed, unreadable when its file cannot be read. Global
 * for the reasons installedFontMetrics is, owned by resolveInstalledGlyphAdvances(); never released (one entry of a few
 * thousand advances per installed face, weight and style the process has used).
 */
const installedGlyphAdvances = new Map<string, GlyphAdvancesResult | UnreadableFont>();

/**
 * Which file fontconfig resolves each face to, by weight, style and lower-case face name. Global for the reasons
 * installedFontMetrics is, owned by resolveInstalledFontFile(), which spawns fc-match once per entry; never released, and
 * bounded by the installed families as installedFontMetrics is.
 */
const installedFontFiles = new Map<string, ReturnType<typeof installedFontFile>>();

/**
 * The font fontconfig resolves `fontFace` to, in the weight and style `properties` asks for (`:bold:italic`), when its
 * family is `fontFace` itself (not a substitute), or a variable font with `fontFace` as a named instance's family, at
 * that instance's location (its Bold for `:bold`); "missing" otherwise.
 */
function installedFontFile(fontFace: string, properties = ""): { kind: "installed"; file: string; index: number; variation: FontVariation } | { kind: "missing" } {
    if (!isInstalledFamily(fontFace)) {
        const [family] = instanceFamilies(fontFace);
        const font = family === undefined ? { kind: "missing" as const } : installedFontFile(family);

        if (font.kind === "missing") {
            return font;
        }

        const bold = properties.includes(":bold");
        let instances;

        try {
            instances = readVariableInstances(readFileSync(font.file), font.index).filter(instance => instance.family.toLowerCase() === fontFace.toLowerCase());
        } catch {
            // An unreadable file or font has no instances to find.
            return { kind: "missing" };
        }

        // shortcut: italic is not looked for, as no measured variable font has an ital or slnt axis; add one when one does.
        const instance = instances.find(({ weight }) => (weight === BOLD_WEIGHT) === bold) ?? instances[0];

        return instance === undefined ? { kind: "missing" } : { ...font, variation: instance.variation };
    }

    let output: string;

    try {
        output = execFileSync("fc-match", ["-f", FC_MATCH_FORMAT, `${fontFace.replace(FC_PATTERN_SPECIAL, "\\$&")}${properties}`], { encoding: "utf8", timeout: FC_MATCH_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
        // No fontconfig (macOS and Windows without it) or it failed: FONT_WIN_METRICS applies.
        return { kind: "missing" };
    }

    const [file, index, families = ""] = output.split("\n");
    const face = fontFace.toLowerCase();

    // fc-match always answers with some font; only a font of the face's own family is the face.
    if (!file || !families.split(",").some(family => family.toLowerCase() === face)) {
        return { kind: "missing" };
    }

    return { kind: "installed", file, index: Number(index) & FC_FACE_INDEX_MASK, variation: {} };
}

/**
 * The default `resolveFontMetrics` of the Node entry: head.unitsPerEm and OS/2 usWinAscent and usWinDescent of the
 * regular font fontconfig resolves `fontFace` to, as Chromium does on Linux. Unknown when fontconfig is missing or has
 * no font of that family (a substitute does not count); `unreadable`, naming the file, when the font file cannot be read.
 * Cached per process, so a file is parsed once.
 */
export function resolveInstalledFontMetrics(fontFace: string): FontMetricsResult | UnreadableFont {
    const key = fontFace.toLowerCase();

    if (!isInstalledFace(fontFace)) {
        return { kind: "unknown" };
    }

    const cached = installedFontMetrics.get(key);

    if (cached !== undefined) {
        return cached;
    }

    const font = installedFontFile(fontFace);
    let metrics: FontMetricsResult | UnreadableFont = { kind: "unknown" };

    if (font.kind === "installed") {
        try {
            metrics = { kind: "metrics", metrics: readFontWinMetrics(readFileSync(font.file), font.index) };
        } catch (error) {
            metrics = { kind: "unreadable", face: fontFace, path: font.file, reason: error instanceof Error ? error.message.replaceAll(font.file, "the font file") : String(error) };
        }
    }

    installedFontMetrics.set(key, metrics);

    return metrics;
}

/**
 * The default `resolveGlyphAdvances` of the Node entry: the advances of the font fontconfig resolves `fontFace` to in
 * that weight and style, the font Chromium draws it with on Linux. Unknown when fontconfig is missing or has no font
 * of that family; `unreadable`, naming the file, when the font file cannot be read. Cached per process, so a file is
 * parsed once per weight and style.
 */
export function resolveInstalledGlyphAdvances(fontFace: string, bold: boolean, italic: boolean): GlyphAdvancesResult | UnreadableFont {
    const properties = `${bold ? ":bold" : ""}${italic ? ":italic" : ""}`;
    const key = `${properties}:${fontFace.toLowerCase()}`;

    if (!isInstalledFace(fontFace)) {
        return { kind: "unknown" };
    }

    const cached = installedGlyphAdvances.get(key);

    if (cached !== undefined) {
        return cached;
    }

    const font = installedFontFile(fontFace, properties);
    let advances: GlyphAdvancesResult | UnreadableFont = { kind: "unknown" };

    if (font.kind === "installed") {
        try {
            advances = { kind: "advances", advances: readGlyphAdvances(readFileSync(font.file), font.index, font.variation) };
        } catch (error) {
            advances = { kind: "unreadable", face: fontFace, path: font.file, reason: error instanceof Error ? error.message.replaceAll(font.file, "the font file") : String(error) };
        }
    }

    installedGlyphAdvances.set(key, advances);

    return advances;
}

/**
 * The default `resolveFontFile` of the Node entry, for `embedFonts`: the bytes of the font fontconfig resolves `fontFace`
 * to in that weight and style, the one Chromium draws it with on Linux and resolveInstalledGlyphAdvances() reads.
 * Unknown when fontconfig is missing or has no font of that family; `unreadable`, naming the file, when it cannot be read.
 */
export function resolveInstalledFontFile(fontFace: string, bold: boolean, italic: boolean): FontFileResult | UnreadableFont {
    const properties = `${bold ? ":bold" : ""}${italic ? ":italic" : ""}`;
    const key = `${properties}:${fontFace.toLowerCase()}`;

    if (!isInstalledFace(fontFace)) {
        return { kind: "unknown" };
    }

    // The file is read on every call, so the caller owns its bytes; only fc-match's answer is cached.
    let font = installedFontFiles.get(key);

    if (font === undefined) {
        font = installedFontFile(fontFace, properties);
        installedFontFiles.set(key, font);
    }

    // shortcut: a named instance's face is not embedded, as an embedded font carries no location and would be drawn at
    // the variable font's default one; embed an instance when the HTML profile can say its location.
    if (font.kind === "missing" || Object.keys(font.variation).length > 0) {
        return { kind: "unknown" };
    }

    try {
        return { kind: "font", bytes: readFileSync(font.file), index: font.index };
    } catch (error) {
        return { kind: "unreadable", face: fontFace, path: font.file, reason: error instanceof Error ? error.message.replaceAll(font.file, "the font file") : String(error) };
    }
}

/** Which faces checkPowerPointFonts() found installed, as named in POWERPOINT_FACES or `faces`. */
export type PowerPointFontCheck = {
    readonly present: readonly string[];
    readonly missing: readonly string[];
};

/**
 * Which of the faces the PowerPoint target needs (POWERPOINT_FACES), then of the deck's own `faces`, fontconfig has
 * installed: the families fc-list names, compared without case, as the font resolvers above see them. A missing face is
 * drawn in a substitute fontconfig picks without a warning. Never throws: without fontconfig every face is missing,
 * and the caller decides whether to warn or stop. `installedFamilies` replaces fc-list's listing.
 */
export function checkPowerPointFonts(options: { readonly faces?: readonly string[]; readonly installedFamilies?: Iterable<string> } = {}): PowerPointFontCheck {
    let installed: Set<string> | undefined;

    if (options.installedFamilies !== undefined) {
        installed = new Set();

        for (const family of options.installedFamilies) {
            installed.add(family.toLowerCase());
        }
    }

    // Each face once, by its first spelling, compared without case.
    const seen = new Set<string>();
    const present: string[] = [];
    const missing: string[] = [];

    for (const face of [...POWERPOINT_FACES.map(({ name }) => name), ...(options.faces ?? [])]) {
        const lower = face.toLowerCase();

        if (seen.has(lower)) {
            continue;
        }

        seen.add(lower);
        if (installed ? installed.has(lower) : isInstalledFace(face)) {
            present.push(face);
        } else {
            missing.push(face);
        }
    }

    return { present, missing };
}

// The module a pooled renderer's workers build the HTML with: modelHtml.ts beside the sources, modelHtml.js in dist/.
const MODEL_HTML_MODULE = new URL(`./modelHtml${extname(fileURLToPath(import.meta.url))}`, import.meta.url).href;

/**
 * modelToHtml() with the Node entry's defaults, those of toHtml(): file paths and file: URLs resolve (confined by
 * `imageSources.baseDir`, refused with `allowLocalPaths: false`), and components get a jsdom document. The model is
 * checked first (InvalidModelError) and not modified.
 */
export async function modelToHtml(model: unknown, options: ModelToHtmlOptions = {}): Promise<HtmlPresentationDocument> {
    const parsed = parseModel(model);
    const fontFaces = modelFontFaces(parsed, { embedFonts: options.embedFonts, resolveFontFile: options.resolveFontFile === undefined ? resolveInstalledFontFile : options.resolveFontFile });
    const resolver = imageResolver(options, resolveImageSource);

    if (resolver.kind === "invalid") {
        throw resolver.error;
    }

    return trustedModelToHtml(parsed, {
        components: options.components,
        resolveImage: resolver.resolve,
        createDocument: options.createDocument ?? createNodeDocument,
        fontFaces,
        maxTotalImageBytes: options.imageSources?.maxTotalBytes,
    });
}

/**
 * The renderer toPdf() and modelToPdf() draw with when given none: one WasmRenderer with loadSystemFonts()'s fonts,
 * created on the first such render. Global because the module and the system fonts are the process's, not a deck's: every
 * presentation shares them, so they load once (AGENTS.md Performance). closeDefaultRenderer() releases it; the next
 * render creates it again.
 */
let defaultWasmRenderer: Promise<WasmRenderer> | undefined;

/** The default WASM renderer, created on first use; throws, naming the fix, when it cannot start. */
async function startedDefaultRenderer(): Promise<WasmRenderer> {
    const creating = (defaultWasmRenderer ??= loadSystemFonts().then(fonts => createWasmRenderer({ fonts })));

    try {
        return await creating;
    } catch (error) {
        // A font installed later is found by the next render.
        if (defaultWasmRenderer === creating) {
            defaultWasmRenderer = undefined;
        }

        throw new Error(`The default WASM renderer could not start: ${error instanceof Error ? error.message : String(error)}. Pass { renderer }: createWasmRenderer({ fonts }) from @pdflapas/wasm with your fonts, or "puppeteer"`, { cause: error });
    }
}

const DEFAULT_RENDERER: PresentationRenderer = {
    async render(document) {
        const renderer = await startedDefaultRenderer();

        try {
            return await renderer.render(document);
        } catch (error) {
            // The WASM renderer's hint names its own option, which this renderer does not take.
            const hint = '(pass { onUnsupported: "warn" } to render anyway)';

            if (error instanceof Error && error.message.includes(hint)) {
                throw new Error(error.message.replace(hint, '(pass { renderer }: createWasmRenderer({ fonts, onUnsupported: "warn" }) from @pdflapas/wasm to render anyway, or "puppeteer")'), { cause: error });
            }

            throw error;
        }
    },
    async measureText(document) {
        return (await startedDefaultRenderer()).measureText(document);
    },
};

/** Frees the default WASM renderer's memory, fonts included; a later toPdf() without a renderer creates it again. Renders in flight may fail. */
export async function closeDefaultRenderer(): Promise<void> {
    const closing = defaultWasmRenderer;

    defaultWasmRenderer = undefined;
    (await closing?.catch(() => undefined))?.close();
}

const PUPPETEER_MISSING =
    'renderer "puppeteer" needs the optional packages @pdflapas/puppeteer and puppeteer: add @pdflapas/puppeteer from the release zip (its INSTALL.md) and puppeteer to your dependencies, or leave renderer out for the default WASM renderer';

/** Chromium through @pdflapas/puppeteer, an optional peer dependency loaded on the first render: `renderer: "puppeteer"`. */
const PUPPETEER_RENDERER: PresentationRenderer = {
    async render(document) {
        const puppeteer = await import("@pdflapas/puppeteer").catch((error: unknown) => {
            throw new Error(`${PUPPETEER_MISSING} (${error instanceof Error ? error.message : String(error)})`, { cause: error });
        });

        // Renderers with the same options share one Chromium (withBrowser), so one per render costs nothing.
        return new puppeteer.PuppeteerPdfRenderer().render(document);
    },
};

/**
 * Closes the Chromium that Puppeteer renders share, now instead of after a second idle. Does nothing when the optional
 * @pdflapas/puppeteer is not installed: no Chromium was started.
 * @deprecated Still supported, but prefer the default WASM renderer, which starts no browser; `closeDefaultRenderer()`
 * frees its memory. Needed only with `renderer: "puppeteer"`. See docs/MIGRATION.md.
 */
export async function closeBrowser(): Promise<void> {
    const puppeteer = await import("@pdflapas/puppeteer").catch(() => undefined);

    await puppeteer?.closeBrowser();
}

/** A renderer option of the Node entry: a renderer, "puppeteer" for Chromium (optional peer dependency), or the default WASM renderer. */
function nodeRenderer(renderer: PresentationRenderer | "puppeteer" | undefined): PresentationRenderer {
    if (renderer === undefined) {
        return DEFAULT_RENDERER;
    }

    return renderer === "puppeteer" ? PUPPETEER_RENDERER : renderer;
}

/** modelToPdf()'s options in the Node entry: `renderer` may also be "puppeteer", and defaults to the shared WASM renderer. */
export type ModelToPdfOptions = Omit<CoreModelToPdfOptions, "renderer"> & {
    /**
     * Draws the HTML: a PresentationRenderer, or "puppeteer" (needs @pdflapas/puppeteer and puppeteer installed). Default: the shared WASM renderer.
     * The "puppeteer" value is deprecated but still supported: prefer the default, or `createWasmRenderer({ fonts })`
     * from `@pdflapas/wasm`. Chromium is kept for what WASM refuses (component CSS it names as unsupported, `@font-face`
     * fonts in a component, PDF comments, tagged PDFs). See docs/MIGRATION.md.
     */
    renderer?: PresentationRenderer | "puppeteer";
};

/**
 * modelToPdf() with the Node entry's defaults, those of toPdf(): the shared WASM renderer unless `renderer` is given, and
 * the image paths and document of modelToHtml() above. The same model and options give the PDF of the same HTML.
 */
export async function modelToPdf(model: unknown, options: ModelToPdfOptions = {}): Promise<Uint8Array> {
    const renderer = checkedRenderer("modelToPdf()", nodeRenderer(options.renderer), "pass { renderer } in its options");

    const parsed = parseModel(model);
    const resolver = imageResolver(options, resolveImageSource);

    if (resolver.kind === "invalid") {
        throw resolver.error;
    }

    return trustedModelToPdf(parsed, {
        renderer,
        components: options.components,
        resolveImage: resolver.resolve,
        createDocument: options.createDocument ?? createNodeDocument,
        htmlModule: MODEL_HTML_MODULE,
        maxTotalImageBytes: options.imageSources?.maxTotalBytes,
        fontFaces: modelFontFaces(parsed, { embedFonts: options.embedFonts, resolveFontFile: options.resolveFontFile === undefined ? resolveInstalledFontFile : options.resolveFontFile }),
    });
}

/** PuppeteerGen's options in the Node entry: `renderer` may also be "puppeteer", and defaults to the shared WASM renderer. */
export type PuppeteerGenOptions = Omit<CorePuppeteerGenOptions, "renderer"> & {
    /**
     * Draws the HTML: a PresentationRenderer, or "puppeteer" (needs @pdflapas/puppeteer and puppeteer installed). Default: the shared WASM renderer.
     * The "puppeteer" value is deprecated but still supported: prefer the default, or `createWasmRenderer({ fonts })`
     * from `@pdflapas/wasm`. Chromium is kept for what WASM refuses (component CSS it names as unsupported, `@font-face`
     * fonts in a component, PDF comments, tagged PDFs). See docs/MIGRATION.md.
     */
    renderer?: PresentationRenderer | "puppeteer";
};

export class PuppeteerGen extends CorePuppeteerGen {
    constructor(pageSize?: PageSizeInput, options: PuppeteerGenOptions = {}) {
        const { imageSources: _applied, ...rest } = options;
        const renderer = nodeRenderer(options.renderer);
        const resolver = imageResolver(options, resolveImageSource);

        if (resolver.kind === "invalid") {
            throw resolver.error;
        }

        super(pageSize, {
            ...rest,
            renderer,
            resolveImage: resolver.resolve,
            createDocument: options.createDocument ?? createNodeDocument,
            resolveFontMetrics: options.resolveFontMetrics === undefined ? resolveInstalledFontMetrics : options.resolveFontMetrics,
            resolveGlyphAdvances: options.resolveGlyphAdvances === undefined ? resolveInstalledGlyphAdvances : options.resolveGlyphAdvances,
            resolveFontFile: options.resolveFontFile === undefined ? resolveInstalledFontFile : options.resolveFontFile,
        });
        this.htmlModule = MODEL_HTML_MODULE;
        this.maxTotalImageBytes = options.imageSources?.maxTotalBytes;
    }

    /** PptxGenJS `writeFile()`: writes the PDF to disk and returns the file name it used. */
    override async writeFile(props?: PptxWriteFileProps | string): Promise<string> {
        const fileName = resolveFileName(props);

        await writeFile(fileName, await this.toPdf());

        return fileName;
    }
}

/** PuppeteerGen with the LibreOffice rendering target, the default: the PDF matches LibreOffice's export of the .pptx. */
export class PuppeteerGenLibreOffice extends PuppeteerGen {
    constructor(pageSize?: PageSizeInput, options: Omit<PuppeteerGenOptions, "target"> = {}) {
        super(pageSize, { ...options, target: "libreoffice" });
    }
}

/** PuppeteerGen with the PowerPoint rendering target: the PDF matches PowerPoint's rendering of the .pptx (text under 12pt is not kerned). */
export class PuppeteerGenPowerPoint extends PuppeteerGen {
    constructor(pageSize?: PageSizeInput, options: Omit<PuppeteerGenOptions, "target"> = {}) {
        super(pageSize, { ...options, target: "powerpoint" });
    }
}
