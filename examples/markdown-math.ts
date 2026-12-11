// Markdown with LaTeX math to HTML, then to a paginated PDF: marked turns the Markdown into HTML, MathJax turns each
// `$...$` and `$$...$$` into an SVG of paths (no math fonts to load), and the renderers split it into A5 pages.
// Run: bun run examples/markdown-math.ts after `bun run build:wasm` and `bun run build`
// (writes markdown-math.html, markdown-math-wasm.pdf, markdown-math-pdfkit.pdf and markdown-math-puppeteer.pdf).
import { writeFile } from "node:fs/promises";
import { MathJaxNewcmFont } from "@mathjax/mathjax-newcm-font/js/svg.js";
import { liteAdaptor } from "@mathjax/src/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "@mathjax/src/js/handlers/html.js";
import "@mathjax/src/js/input/tex/ams/AmsConfiguration.js";
import { TeX } from "@mathjax/src/js/input/tex.js";
import { mathjax } from "@mathjax/src/js/mathjax.js";
import { SVG } from "@mathjax/src/js/output/svg.js";
import "@mathjax/src/js/util/asyncLoad/esm.js";
import { createPdfkitRenderer, loadSystemFonts as loadPdfkitFonts } from "@pdflapas/pdfkit";
import { closeBrowser, PuppeteerPdfRenderer } from "@pdflapas/puppeteer";
import { createWasmRenderer, loadSystemFonts } from "@pdflapas/wasm";
import { Marked } from "marked";

const markdown = `# Lorem ipsum notes

Lorem ipsum dolor sit amet, with an inline fraction $\\frac{a}{b}$ and a power $x^{2} + y^{2} = r^{2}$ in the
same line as the prose. Consectetur adipiscing elit, sed do eiusmod tempor.

## Sums and matrices

The sum of the first $n$ integers:

$$\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}$$

A matrix and its determinant:

$$A = \\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}, \\qquad \\det A = ad - bc$$

An aligned derivation:

$$\\begin{aligned} (x + 1)^{2} &= (x + 1)(x + 1) \\\\ &= x^{2} + 2x + 1 \\end{aligned}$$

## Lists, tables and code

- Alpha: $\\alpha \\in [0, 1]$
- Bravo: $\\sqrt{\\beta}$
- Charlie, plain text

| Symbol | Name  | Value        |
| ------ | ----- | ------------ |
| $\\pi$  | Pi    | 3.14159      |
| $e$    | Euler | 2.71828      |

\`\`\`ts
const area = (r: number) => Math.PI * r * r;
\`\`\`

> Dolor sit amet: a blockquote with $\\int_{0}^{1} x \\, dx = \\tfrac{1}{2}$ inside.
`;

const FONT_PX = 15;
const EX_PX = FONT_PX / 2;
const INK = "#222";

// MathJax without a browser: TeX in, SVG out, every glyph a path, so no font is embedded or needed.
const adaptor = liteAdaptor();

RegisterHTMLHandler(adaptor);
const tex = mathjax.document("", {
    InputJax: new TeX({ packages: ["base", "ams"] }),
    OutputJax: new SVG({ fontData: MathJaxNewcmFont, fontCache: "none", linebreaks: { inline: false } }),
});

// `$$...$$` is display math, `$...$` inline. The extension runs inside marked's inline lexer, so a `$` in a code span or
// code block stays text. walkTokens is async because MathJax may load a font range the first time it meets a glyph.
const marked = new Marked({
    async: true,
    extensions: [
        {
            name: "math",
            level: "inline",
            start: src => src.indexOf("$"),
            tokenizer: src => {
                const match = /^\$\$([^$]+)\$\$|^\$([^$\n]+)\$/.exec(src);

                if (!match) {
                    return undefined;
                }

                return { type: "math", raw: match[0], tex: match[1] ?? match[2] ?? "", display: match[1] !== undefined, svg: "" };
            },
            renderer: token => String(token.svg),
        },
    ],
    walkTokens: async token => {
        if (token.type !== "math") {
            return;
        }

        const svg = adaptor.outerHTML(await tex.convertPromise(String(token.tex), { display: Boolean(token.display) }));

        // shortcut: the WASM renderer reads an inline <svg> as an SVG image, which takes px sizes, plain colours and no
        // CSS or metadata attributes; drop this rewrite once it reads MathJax's markup as it is. MathJax sizes in ex at
        // half an em, so 1ex is half the body's font size; its alignment moves to the container, an inline box.
        token.svg = svg
            .replace(/<mjx-container([^>]*)><svg style="vertical-align: ([-\d.]+)ex;"/, (_, attrs: string, ex: string) => `<mjx-container${attrs} style="vertical-align: ${+(Number(ex) * EX_PX).toFixed(3)}px"><svg`)
            .replace(/(width|height)="([\d.]+)ex"/g, (_, name: string, ex: string) => `${name}="${+(Number(ex) * EX_PX).toFixed(3)}px"`)
            .replaceAll("currentColor", INK)
            .replace(/ (?:role|focusable|data-[\w-]+)="[^"]*"/g, "");
    },
});
const body = await marked.parse(markdown);

// A small stylesheet of our own instead of MathJax's: display math centred on its own line, the rest plain document CSS.
const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>Lorem ipsum notes</title>
<style>
@page { size: A5; margin: 15mm }
body { margin: 0; font: ${FONT_PX}px/1.45 "Times New Roman", serif; color: ${INK} }
h1, h2 { font-family: Arial, sans-serif; margin: 1.2em 0 0.4em }
mjx-container[display="true"] { display: block; text-align: center; margin: 0.8em 0 }
table { border-collapse: collapse; margin: 0.8em 0 }
th, td { border: 1px solid #999; padding: 4px 10px; text-align: left }
th { background: #eee }
pre { background: #f4f4f4; padding: 8px 12px; font: 13px/1.4 "Courier New", monospace }
code { font-family: "Courier New", monospace }
blockquote { margin: 0.8em 0; padding: 0 1em; border-left: 3px solid #bbb }
</style>
</head>
<body>
${body}
</body>
</html>
`;
const pageSize = { width: 5.83, height: 8.27, name: "A5" };

await writeFile("markdown-math.html", html);

const wasm = await createWasmRenderer({ fonts: await loadSystemFonts() });

await writeFile("markdown-math-wasm.pdf", await wasm.render({ html, pageSize }));

// PDFKit paginates through @pdflapas/wasm's layout and draws each page itself.
const pdfkit = await createPdfkitRenderer({ fonts: await loadPdfkitFonts() });

await writeFile("markdown-math-pdfkit.pdf", await pdfkit.render({ html, pageSize }));

// Chromium, for comparison.
await writeFile("markdown-math-puppeteer.pdf", await new PuppeteerPdfRenderer().render({ html, pageSize }));
await closeBrowser();
console.log("Wrote markdown-math.html, markdown-math-wasm.pdf, markdown-math-pdfkit.pdf and markdown-math-puppeteer.pdf");
