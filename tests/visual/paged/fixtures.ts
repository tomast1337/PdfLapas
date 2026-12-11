// The paginated HTML suite's documents (#873): whole HTML documents, not profile documents, that Chromium prints and
// the WASM renderer splits into pages. Synthetic content in Arial (Liberation Sans in the visual image). The page size
// comes from each document's @page rule; PAGED_FALLBACK is the `pageSize` both renderers get.
//
// Margin boxes inherit from the root, so the documents with them set their font on <html>. Chromium adds no blank page
// for a left or right break, so no page matches @page :blank; the Rust tests cover it.

/** The `pageSize` both renderers get, in inches: US Letter, for a document whose @page rule sets no size. */
export const PAGED_FALLBACK = { width: 8.5, height: 11 } as const;

/** Where a fixture's `files` are served from: relative URLs in its documents resolve against it. */
export const PAGED_BASE_URL = "https://fixtures.invalid/paged/";

/**
 * A file a fixture's document names: CSS or SVG text, a file of the repository, or a system font of the visual image by
 * its file name (no font file is added to the repository).
 */
export type PagedFile = string | { path: URL } | { systemFont: string };

/** `files`: what the document's relative URLs name, by their path under PAGED_BASE_URL. */
export type PagedFixture = { name: string; html: string; files?: Readonly<Record<string, PagedFile>> };

const image = (name: string): PagedFile => ({ path: new URL(`../wasm/images/${name}`, import.meta.url) });

/** The PNG `name` of tests/visual/wasm/images as a data: URL, which no loader resolves. */
const dataUrl = async (name: string) => `data:image/png;base64,${Buffer.from(await Bun.file(new URL(`../wasm/images/${name}`, import.meta.url)).bytes()).toString("base64")}`;

const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima"];

/** `count` words of filler, the same on every call. */
function filler(count: number, offset = 0): string {
    const out: string[] = [];

    for (let i = 0; i < count; i++) {
        out.push(words[(i + offset) % words.length] ?? "");
    }

    return out.join(" ");
}

/** A document on 4in x 3in pages, Arial 14px on 18px lines, with `css` and `body`. */
function small(css: string, body: string): string {
    return `<!DOCTYPE html><html><head><title>Paged fixture</title><style>@page { size: 4in 3in; margin: 0 } body { margin: 16px; font: 14px/18px Arial, sans-serif } a { text-decoration: none } ${css}</style></head><body>${body}</body></html>`;
}

/** An inline and a block <img> of `src`, each pushed whole to the top of the next page by the page's end. */
const imageTops = (src: string) =>
    small(
        "p { margin: 0 0 8px } img { width: 80px; height: 40px } .spacer { height: 230px } .block { display: block; width: 160px; height: 80px; margin-bottom: 8px }",
        `<div class="spacer"></div><p>Lorem <img src="${src}" alt=""> ipsum</p><p>${filler(10)}</p><div class="spacer"></div><img class="block" src="${src}" alt=""><p>${filler(10, 2)}</p>`,
    );

const rows = (count: number) => {
    let out = "";

    for (let row = 1; row <= count; row++) {
        out += `<tr><td>Row ${row}</td><td>${filler(2, row)}</td><td>${row * 7}</td></tr>`;
    }

    return out;
};

export const PAGED_FIXTURES: readonly PagedFixture[] = [
    // tests/htmlEntry.test.ts's documents, which only Puppeteer printed before (Arial for its serif heading).
    {
        name: "entry/any-html",
        html: `<!DOCTYPE html><html><head><style>@page { size: 4in 3in; margin: 0 } h1 { font: bold 40px Arial; color: rebeccapurple }</style></head><body><h1>Custom HTML</h1><p style="display: grid">Anything Chromium prints.</p></body></html>`,
    },
    { name: "entry/empty-page", html: `<!DOCTYPE html><html><head><style>@page { size: 8.2646in 11.695in; margin: 0 }</style></head><body></body></html>` },
    {
        name: "flow/blocks",
        html: small("h2 { font: bold 18px/22px Arial; margin: 12px 0 6px } p { margin: 0 0 10px }", `<h2>First section</h2><p>${filler(40)}</p><h2>Second section</h2><p>${filler(55, 3)}</p><h2>Third section</h2><p>${filler(30, 5)}</p>`),
    },
    {
        name: "flow/fallback-page",
        html: `<!DOCTYPE html><html><head><style>body { margin: 48px; font: 16px/20px Arial } p { margin: 0 0 12px }</style></head><body><p>${filler(400)}</p><p>${filler(400, 4)}</p><p>${filler(300, 7)}</p></body></html>`,
    },
    {
        name: "flow/orphans-widows",
        html: small("p { margin: 0 } .spacer { height: 190px }", `<div class="spacer"></div><p style="orphans: 3; widows: 3">${filler(60)}</p><div class="spacer"></div><p>${filler(40, 2)}</p>`),
    },
    {
        name: "break/properties",
        html: small(
            "section { margin: 0 0 8px } .page { break-before: page } .legacy { page-break-after: always } .keep { break-inside: avoid; background: #e8eef8; padding: 6px }",
            `<section>${filler(12)}</section><section class="page">${filler(10, 1)}</section><section class="legacy">${filler(8, 2)}</section><section>${filler(30, 3)}</section><section class="keep">${filler(45, 4)}</section>`,
        ),
    },
    {
        name: "break/tall-box",
        html: small(".tall { height: 500px; background: #f3e9d2; border: 2px solid #8a6d3b } p { margin: 0 0 8px }", `<p>${filler(10)}</p><div class="tall">${filler(6, 2)}</div><p>${filler(10, 5)}</p>`),
    },
    {
        name: "break/background-stretch",
        html: small(".panel { background: #e3f0e3; border: 2px solid #3c763d; padding: 8px } p { margin: 0 0 8px }", `<p>${filler(20)}</p><div class="panel"><p>${filler(40, 1)}</p><p>${filler(40, 6)}</p></div><p>${filler(12, 3)}</p>`),
    },
    {
        name: "break/left-right",
        html: small(
            "h2 { font: bold 16px Arial; margin: 0 0 6px } .right { break-before: right } .left { break-before: left }",
            `<h2>Opening</h2><p>${filler(15)}</p><h2 class="right">On a right page</h2><p>${filler(15, 2)}</p><h2 class="right">Another right page</h2><p>${filler(10, 4)}</p><h2 class="left">On a left page</h2>`,
        ),
    },
    {
        name: "table/thead-repeat",
        html: small(
            "table { border-collapse: collapse; width: 100% } th, td { border: 1px solid #555; padding: 2px 4px; text-align: left } thead th { background: #dde }",
            `<table><thead><tr><th>Name</th><th>Words</th><th>Value</th></tr></thead><tbody>${rows(24)}</tbody><tfoot><tr><td>Total</td><td></td><td>2100</td></tr></tfoot></table>`,
        ),
    },
    {
        name: "page/size-keyword",
        html: `<!DOCTYPE html><html><head><style>@page { size: A5 landscape; margin: 0 } body { margin: 24px; font: 15px/20px Arial }</style></head><body><p>${filler(300)}</p></body></html>`,
    },
    {
        name: "page/margins",
        html: small("@page { margin: 0.4in 0.3in 0.25in 0.5in } p { margin: 0 0 8px }", `<p>${filler(50)}</p><p>${filler(50, 3)}</p>`),
    },
    {
        name: "page/first-left-right",
        html: small(
            "@page :first { margin-top: 1in } @page :left { margin: 0.25in 0.5in 0.25in 0.25in } @page :right { margin: 0.25in 0.25in 0.25in 0.5in } body { margin: 0 } p { margin: 0 0 8px }",
            `<p>${filler(60)}</p><p>${filler(60, 2)}</p><p>${filler(60, 5)}</p>`,
        ),
    },
    {
        name: "page/first-size",
        html: small("@page :first { size: 5in 3in; margin: 0.25in }", `<p>${filler(30)}</p>`),
    },
    {
        name: "margin/header-footer",
        html: small(
            `html { font: 11px Arial } @page { margin: 44px 28px; @top-left { content: "Lorem ipsum report" } @top-right { content: "Draft" } @bottom-center { content: "Page " counter(page) " of " counter(pages) } } body { margin: 0 } p { margin: 0 0 8px }`,
            `<p>${filler(60)}</p><p>${filler(60, 4)}</p>`,
        ),
    },
    {
        name: "margin/all-boxes",
        html: small(
            `html { font: 10px Arial } @page { margin: 0.5in; @top-left-corner { content: "TLC" } @top-left { content: "TL" } @top-center { content: "TC" } @top-right { content: "TR" } @top-right-corner { content: "TRC" } @right-top { content: "RT" } @right-middle { content: "RM" } @right-bottom { content: "RB" } @bottom-right-corner { content: "BRC" } @bottom-right { content: "BR" } @bottom-center { content: "BC" } @bottom-left { content: "BL" } @bottom-left-corner { content: "BLC" } @left-bottom { content: "LB" } @left-middle { content: "LM" } @left-top { content: "LT" } } body { margin: 0 }`,
            `<p>${filler(20)}</p>`,
        ),
    },
    {
        name: "margin/sizing",
        html: small(
            `html { font: 12px/16px Arial } @page { margin: 48px 28px; @top-left { content: "${filler(9)}" } @top-center { content: "Center" } @top-right { content: "R" } @bottom-left { content: "${filler(8, 3)}" } @bottom-right { content: "${filler(3, 6)}" } } body { margin: 0 }`,
            `<p>${filler(20)}</p>`,
        ),
    },
    {
        name: "margin/styles",
        html: small(
            `html { font: 10px Arial; color: #333 } @page { margin: 0.5in; color: #1a4d80; @top-center { content: "Boxed header"; font: bold 12px Arial; background: #fdf3c4; border: 2px solid #b08a1e; padding: 0 6px; text-align: left; vertical-align: top } @bottom-right { content: "Bottom"; color: #8a1e1e; vertical-align: bottom } @left-middle { content: "Side"; background: #e3f0e3 } } body { margin: 0 }`,
            `<p>${filler(20)}</p>`,
        ),
    },
    {
        name: "margin/counters",
        html: small(
            `html { font: 11px Arial } @page { margin: 0.25in 0.25in 0.4in; @bottom-center { content: "Page " counter(page) } } @page :first { counter-increment: page 3 } @page :left { counter-reset: page 7 } body { margin: 0 } .page { break-before: page }`,
            `<p>${filler(10)}</p><p class="page">${filler(10, 1)}</p><p class="page">${filler(10, 2)}</p><p class="page">${filler(10, 3)}</p>`,
        ),
    },
    {
        name: "links/across-pages",
        html: small(
            ".box { display: block; height: 340px; background: #eef } h2 { font: bold 16px Arial; margin: 0 }",
            `<p><a href="#target">To the target</a> and <a href="https://example.com/a">an outside link</a>.</p><a class="box" href="https://example.com/b">A link box taller than a page</a><h2 id="target">Target</h2><p>${filler(20)}</p>`,
        ),
    },
    {
        name: "links/break-overhang",
        // A link's glyphs overhang its 14px lines, so its last line on a page reaches past the break (#903).
        html: small("p { margin: 0; font: 14px/14px Arial }", `<p><a href="https://example.com/a">${filler(300, 1)}</a></p>`),
    },
    {
        name: "inline/decorated-links",
        html: small(
            "a { text-decoration: underline } .over { text-decoration: overline line-through #c00 }",
            `<p style="height: 150px; margin: 0">${filler(12)}</p><p>${filler(6)} <a href="https://example.com/a">${filler(30, 3)}</a> ${filler(4)}</p><p class="over">${filler(20, 5)}</p>`,
        ),
    },
    {
        name: "inline/long-lists",
        html: small(
            "ol, ul { margin: 0 0 8px }",
            `<ol start="3">${Array.from({ length: 14 }, (_, i) => `<li>${filler(3, i)}</li>`).join("")}</ol><ul>${Array.from({ length: 10 }, (_, i) => `<li${i % 3 === 1 ? ' style="list-style-type: square"' : ""}>${filler(8, i)}</li>`).join("")}</ul><ol reversed style="list-style-type: upper-roman">${Array.from({ length: 6 }, (_, i) => `<li>${filler(2, i)}</li>`).join("")}</ol>`,
        ),
    },
    {
        name: "inline/floats",
        html: small(
            ".l { float: left; width: 70px; height: 90px; background: #4472c4; margin: 0 8px 4px 0 } .r { float: right; width: 60px; height: 60px; background: #ed7d31; margin: 0 0 4px 8px }",
            `<p>${filler(14)}</p><p style="margin-top: 40px"><span class="l"></span>${filler(40, 2)}</p><p><span class="r"></span>${filler(30, 4)}</p><p style="clear: both">${filler(12, 6)}</p>`,
        ),
    },
    {
        name: "flex/row-tall",
        html: small(
            ".row { display: flex; gap: 10px } .row > div { flex: 1; background: #eef3fb; border: 3px solid #4472c4; padding: 6px; border-radius: 6px } p { margin: 0 0 8px }",
            `<p>${filler(30)}</p><div class="row"><div><p>${filler(80, 1)}</p><p>${filler(60, 4)}</p></div><div><p>${filler(30, 2)}</p></div></div><p>${filler(14, 5)}</p>`,
        ),
    },
    {
        name: "flex/column",
        html: small(
            ".col { display: flex; flex-direction: column; gap: 10px } .col > div { background: #fdf0e6; border: 2px solid #ed7d31; padding: 4px } p { margin: 0 0 8px }",
            `<p>${filler(30)}</p><div class="col"><div>${filler(60, 1)}</div><div>${filler(50, 3)}</div><div style="break-inside: avoid">${filler(25, 5)}</div></div>`,
        ),
    },
    {
        name: "grid/tall-row",
        html: small(
            ".g { display: grid; grid-template-columns: 2fr 1fr; gap: 8px } .g > div { background: #eef6ee; border: 2px solid #3c763d; padding: 4px } p { margin: 0 0 8px }",
            `<p>${filler(25)}</p><div class="g"><div>${filler(120, 1)}</div><div>${filler(20, 2)}</div><div>${filler(15, 3)}</div><div>${filler(25, 4)}</div></div><p>${filler(12, 6)}</p>`,
        ),
    },
    {
        name: "table/tall-cell",
        html: small(
            "table { border-collapse: collapse; width: 100% } th, td { border: 1px solid #555; padding: 2px 4px; text-align: left; vertical-align: top } thead th { background: #dde }",
            `<p>${filler(20)}</p><table><thead><tr><th>Name</th><th>Notes</th></tr></thead><tbody><tr><td>First</td><td>${filler(150, 1)}</td></tr><tr><td>Second</td><td>${filler(10, 2)}</td></tr></tbody></table>`,
        ),
    },
    {
        name: "break/clone-slice",
        html: small(
            ".b { border: 4px solid #4472c4; padding: 8px; border-radius: 8px; background: #eef3fb; box-shadow: 3px 3px 6px #999; margin-bottom: 12px } .c { box-decoration-break: clone }",
            `<p>${filler(25)}</p><div class="b c">${filler(130, 1)}</div><div class="b">${filler(130, 3)}</div>`,
        ),
    },
    {
        name: "break/gradient",
        html: small(
            ".b { border: 2px solid #333; padding: 8px; margin-bottom: 12px; background: linear-gradient(#fde9d9, #c6dbef) } .c { box-decoration-break: clone }",
            `<p>${filler(25)}</p><div class="b">${filler(130, 1)}</div><div class="b c">${filler(130, 3)}</div>`,
        ),
    },
    // An image pushed to the top of a page (#902), from a data: URL.
    { name: "break/img-top", html: imageTops(await dataUrl("sample.png")) },
    // URLs the WASM renderer loads through `loadResource` (compare.ts serves `files`); Chromium gets the same bytes as
    // data: URLs.
    {
        name: "resources/img",
        html: small(
            "p { margin: 0 0 8px } img { display: block; width: 160px; height: 80px; margin-bottom: 8px }",
            `<p>${filler(10)}</p><img src="img/sample.png" alt=""><p>${filler(20, 2)}</p><img src="img/badge.png" alt="" style="width: 40px; height: 40px">`,
        ),
        files: { "img/sample.png": image("sample.png"), "img/badge.png": image("badge.png") },
    },
    // An image pushed to the top of a page (#902), through the loader.
    { name: "resources/img-top", html: imageTops("img/sample.png"), files: { "img/sample.png": image("sample.png") } },
    {
        name: "resources/background",
        html: small(
            "p { margin: 0 0 8px } .b { height: 60px; margin-bottom: 8px; border: 2px solid #333; padding: 6px } .tiles { background: url(img/badge.png) } .once { background: #eee url(img/badge.png) no-repeat; border-radius: 12px } .row { background-image: url('img/badge.png'); background-repeat: repeat-x }",
            `<p>${filler(12)}</p><div class="b tiles">${filler(6)}</div><div class="b once">${filler(6, 1)}</div><div class="b row">${filler(6, 2)}</div>`,
        ),
        files: { "img/badge.png": image("badge.png") },
    },
    {
        name: "resources/stylesheet-import",
        html: `<!DOCTYPE html><html><head><title>Paged fixture</title><link rel="stylesheet" href="css/main.css"></head><body><h2>First</h2><p>${filler(40)}</p><div class="logo"></div><h2>Second</h2><p>${filler(30, 2)}</p></body></html>`,
        files: {
            "css/main.css": `@import "parts/breaks.css"; @page { size: 4in 3in; margin: 0 } body { margin: 16px; font: 14px/18px Arial, sans-serif } h2 { font: bold 18px/22px Arial; margin: 0 0 6px } p { margin: 0 0 8px } .logo { width: 60px; height: 60px; background: url(../img/badge.png) no-repeat; background-color: #eee }`,
            "css/parts/breaks.css": "h2 { break-before: page; color: #4472c4 } h2:first-child { break-before: auto }",
            "img/badge.png": image("badge.png"),
        },
    },
    {
        name: "resources/font-face",
        html: small(
            `@font-face { font-family: "Fixture Mono"; src: url(fonts/mono.ttf) format("truetype") } .mono { font-family: "Fixture Mono", monospace } p { margin: 0 0 8px }`,
            `<p>${filler(15)}</p><p class="mono">${filler(30, 1)}</p><p>${filler(10, 2)}</p><p class="mono">${filler(20, 3)}</p>`,
        ),
        // Liberation Mono (SIL Open Font License), installed in the visual image.
        files: { "fonts/mono.ttf": { systemFont: "LiberationMono-Regular.ttf" } },
    },
    // position: fixed repeats on every page at its place in the page area; the body's margins keep the flow clear of it.
    {
        name: "fixed/header-footer",
        html: small(
            `body { margin: 40px 16px 36px } p { margin: 0 0 8px } .head, .foot { position: fixed; left: 0; right: 0; padding: 4px 16px; font: bold 12px/16px Arial } .head { top: 0; background: #dde6f4; border-bottom: 2px solid #4472c4 } .foot { bottom: 0; text-align: right; color: #555 }`,
            `<div class="head">Fixed header</div><div class="foot">Fixed footer <a href="https://example.com/a">link</a></div><p>${filler(40)}</p><p>${filler(50, 3)}</p><p>${filler(30, 5)}</p>`,
        ),
    },
    // Fixed boxes in stacking order (#904): under the flow at a negative z-index, under a box of a higher one.
    {
        name: "fixed/z-index",
        html: small(
            `body { margin: 24px 16px } p { margin: 0 0 8px; background: #fff8dc } .under { position: fixed; top: 40px; left: 40px; width: 200px; height: 160px; background: #4472c4; z-index: -1 } .mid { position: fixed; top: 60px; right: 16px; width: 100px; height: 80px; background: #3c763d; z-index: 1 } .top { position: relative; z-index: 2; background: #ed7d31; height: 40px; margin: 0 0 8px 200px }`,
            `<div class="under"></div><div class="mid"></div><p>${filler(30)}</p><div class="top"></div><p>${filler(60, 2)}</p><p>${filler(80, 4)}</p>`,
        ),
    },
    // Named pages: each name's @page rule sets its size, one of them turned to landscape by keyword.
    {
        name: "named/sizes",
        html: small(
            `@page wide { size: 6in 3in } @page turned { size: A5 landscape } p { margin: 0 0 8px } .wide { page: wide } .turned { page: turned }`,
            `<p>${filler(20)}</p><section class="wide"><p>${filler(45, 1)}</p></section><section class="turned"><p>${filler(25, 2)}</p></section><p>${filler(15, 3)}</p>`,
        ),
    },
    // A named page's margins and margin boxes, over the unnamed page's, and :first for the document's first page only.
    {
        name: "named/margins",
        html: `<!DOCTYPE html><html style="font: 14px/18px Arial, sans-serif"><head><title>Paged fixture</title><style>@page { size: 4in 3in; margin: 24px 16px; @bottom-center { content: counter(page) } } @page :first { margin-top: 48px } @page note { margin: 48px 64px; @top-center { content: "Note"; color: #4472c4 } } body { margin: 0 } p { margin: 0 0 8px } aside { page: note; background: #f3f3f3 }</style></head><body><p>${filler(20)}</p><aside><p>${filler(40, 1)}</p></aside><p>${filler(25, 2)}</p></body></html>`,
    },
    // A change of page name breaks even with no @page rule for the names and break-before: avoid.
    {
        name: "named/forced-break",
        html: small(
            `p { margin: 0 0 8px } .a { page: chapter-a } .b { page: chapter-b; break-before: avoid } .flex { display: flex; gap: 8px } .flex p { flex: 1 }`,
            `<p class="a">${filler(8)}</p><p class="a">${filler(6, 1)}</p><p class="b">${filler(8, 2)}</p><div class="flex a"><p>${filler(4, 3)}</p><p>${filler(4, 4)}</p></div><p>${filler(5, 5)}</p>`,
        ),
    },
    // A page-name change between table rows, between the items of a flex line and between those of a grid row (#905).
    {
        name: "named/table-rows",
        html: small(
            `table { border-collapse: collapse } td { border: 1px solid #555; padding: 2px 4px } .b { page: chapter-b }`,
            `<p>${filler(8)}</p><table><tr><td>Row 1</td><td>${filler(3)}</td></tr><tr class="b"><td>Row 2</td><td>${filler(3, 1)}</td></tr><tr class="b"><td>Row 3</td><td>${filler(3, 2)}</td></tr></table><p class="b">${filler(5, 3)}</p>`,
        ),
    },
    {
        name: "named/flex-grid-items",
        html: small(
            `p { margin: 0 0 8px } .flex { display: flex; gap: 8px } .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px } .flex > p, .grid > p { flex: 1; background: #eef3fb } .b { page: chapter-b } .c { page: chapter-c }`,
            `<p>${filler(8)}</p><div class="flex"><p>${filler(4, 1)}</p><p class="b">${filler(4, 2)}</p></div><div class="grid"><p class="b">${filler(4, 3)}</p><p class="c">${filler(4, 4)}</p><p class="c">${filler(4, 5)}</p></div>`,
        ),
    },
    // vh in a later run of a named page of another height (#906).
    {
        name: "named/vh",
        html: small(
            `@page tall { size: 4in 5in } .tall { page: tall } .box { height: 50vh; background: #e3f0e3; border: 2px solid #3c763d; box-sizing: border-box; margin: 0 0 8px }`,
            `<div class="box">${filler(4)}</div><section class="tall"><div class="box">${filler(4, 1)}</div><p>${filler(6, 2)}</p></section>`,
        ),
    },
];
