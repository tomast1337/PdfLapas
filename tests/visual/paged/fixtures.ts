// The paginated HTML suite's documents (#873): whole HTML documents, not profile documents, that Chromium prints and
// the WASM renderer splits into pages. Synthetic content in Arial (Liberation Sans in the visual image). The page size
// comes from each document's @page rule; PAGED_FALLBACK is the `pageSize` both renderers get.
//
// Every @page margin is 0: the Puppeteer renderer prints with preferCSSPageSize and margin 0, and Chromium then drops
// an @page rule that sets a margin (both its size and its margin), so a document with @page margins prints on the
// fallback page with none. The Rust tests cover @page margins.

/** The `pageSize` both renderers get, in inches: US Letter, for a document whose @page rule sets no size. */
export const PAGED_FALLBACK = { width: 8.5, height: 11 } as const;

export type PagedFixture = { name: string; html: string };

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
        name: "links/across-pages",
        html: small(
            ".box { display: block; height: 340px; background: #eef } h2 { font: bold 16px Arial; margin: 0 }",
            `<p><a href="#target">To the target</a> and <a href="https://example.com/a">an outside link</a>.</p><a class="box" href="https://example.com/b">A link box taller than a page</a><h2 id="target">Target</h2><p>${filler(20)}</p>`,
        ),
    },
];
