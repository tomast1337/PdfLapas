import { afterAll, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { closeBrowser } from "../packages/puppeteer/src/browser";
import { PuppeteerPdfRenderer } from "../packages/puppeteer/src/puppeteerPdf";
import { withLinkUris } from "../packages/puppeteer/src/pdfLinks";
import { onPath } from "./onPath";

const hasQpdf = onPath("qpdf");
const PNG = "image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
// Each one Chromium canonicalizes differently from what the deck gives (but the parentheses, which test escaping).
const URLS = [
    "https://example.com",
    "https://EXAMPLE.com/Path",
    "HTTPS://example.com/x",
    "https://example.com:443/a",
    "http://example.com:80",
    "https://bücher.example/x",
    "https://example.com/a b",
    "https://example.com?q=1",
    "https://example.com#frag",
    "https://example.com/%7euser/%41",
    "https://example.com/a/../b/./c",
    "https://example.com/ü?q=ü",
    "https://example.com/a(b)\\c",
    "mailto:Team@Example.com",
    "mailto:a@b.com?subject=Hi there",
];

afterAll(closeBrowser);

describe.skipIf(!hasQpdf)("Chromium PDF link URLs", () => {
    test("are the URLs the deck gives on text runs, shapes and images, not Chromium's canonical forms", async () => {
        const pres = new PuppeteerGen(undefined, { renderer: "puppeteer" });
        const text = pres.addSlide();
        const shapes = pres.addSlide();
        const images = pres.addSlide();

        for (const [index, url] of URLS.entries()) {
            const y = 0.1 + index * 0.35;

            text.addText([{ text: `Link ${index}`, options: { hyperlink: { url } } }], { x: 0.5, y, w: 2, h: 0.3 });
            shapes.addShape("rect", { x: 0.5, y, w: 2, h: 0.3, fill: { color: "0088CC" }, hyperlink: { url } });
            images.addImage({ data: PNG, x: 0.5, y, w: 0.3, h: 0.3, hyperlink: { url } });
        }

        const pdf = await pres.toPdf();

        // The /URI strings of the PDF's link annotations, as qpdf resolves its incremental updates (and finds no error in it), decoded from UTF-8.
        const directory = await mkdtemp(join(tmpdir(), "pdflapas-links-"));

        try {
            const path = join(directory, "deck.pdf");

            await writeFile(path, pdf);
            const qdf = spawnSync("qpdf", ["--qdf", "--object-streams=disable", path, "-"]);

            if (qdf.status !== 0) {
                throw new Error(`qpdf failed: ${qdf.stderr}`);
            }

            const qdfText = qdf.stdout.toString("latin1");
            const uris = Array.from(qdfText.matchAll(/\/URI \(((?:\\.|[^\\)])*)\)/g), match => Buffer.from((match[1] ?? "").replace(/\\(.)/g, "$1"), "latin1").toString("utf8"));

            expect(uris.sort()).toEqual([...URLS, ...URLS, ...URLS].sort());
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }, 60_000);
});

describe("links the placeholders do not reach (#1108)", () => {
    test("an SVG xlink:href or a frame's link to a file: URL throws, an https one prints", async () => {
        const pres = new PuppeteerGen(undefined, { renderer: "puppeteer" });

        pres.addSlide().addText([{ text: "top link", options: { hyperlink: { url: "https://ok.example/" } } }], { x: 0.5, y: 0.5, w: 2, h: 0.3 });
        const document = await pres.toHtml();
        const renderer = new PuppeteerPdfRenderer();
        const inSlide = (markup: string) => ({ ...document, html: document.html.replace(/(<div[^>]*class="slide-container"[^>]*>)/, `$1${markup}`) });
        const svg = (href: string) => `<svg width="300" height="60" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="${href}"><text x="5" y="20">svg link</text></a></svg>`;
        const frame = (href: string) => `<iframe style="width:300px;height:60px;border:0" srcdoc="<a href='${href}'>iframe link</a>"></iframe>`;
        const refused = "Cannot link an object inside an SVG image or a frame to 'file:///etc/";

        await expect(renderer.render(inSlide(svg("file:///etc/passwd")))).rejects.toThrow(refused);
        await expect(renderer.render(inSlide(frame("file:///etc/hosts")))).rejects.toThrow(refused);
        const pdf = Buffer.from(await renderer.render(inSlide(svg("https://svg.example/")))).toString("latin1");

        expect(pdf).toContain("/URI (https://svg.example/)");
    }, 60_000);
});

describe("withLinkUris", () => {
    test("returns a PDF without link annotations as it is, and fails on a placeholder that names no link", () => {
        const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<</A <</S /URI /URI (https://pdflapas.invalid/3)>>>>\nendobj\n", "latin1");

        expect(withLinkUris(pdf, [])).toEqual({ kind: "pdf", pdf });
        // Every link clipped off its page: no annotation to rewrite.
        const clipped = Buffer.from("%PDF-1.4\n", "latin1");

        expect(withLinkUris(clipped, ["https://example.com"])).toEqual({ kind: "pdf", pdf: clipped });
        expect(withLinkUris(pdf, ["https://example.com"])).toEqual({ kind: "failed", message: expect.stringContaining("its link placeholder 3 names no link of the document") });
        // A link annotation no placeholder replaced keeps the scheme rule, with or without placeholders beside it.
        const other = (uri: string) => Buffer.from(`%PDF-1.4\n1 0 obj\n<</A <</S /URI /URI (${uri})>>>>\nendobj\n`, "latin1");

        expect(withLinkUris(other("file:///etc/passwd"), [])).toEqual({ kind: "failed", message: expect.stringContaining("Cannot link an object inside an SVG image or a frame to 'file:///etc/passwd'") });
        expect(withLinkUris(other("javascript:alert\\(1\\)"), ["https://example.com"])).toEqual({ kind: "failed", message: expect.stringContaining("to 'javascript:alert(1)'") });
        expect(withLinkUris(other("https://example.com/"), [])).toEqual({ kind: "pdf", pdf: other("https://example.com/") });
    });
});
