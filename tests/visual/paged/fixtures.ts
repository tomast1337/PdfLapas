// The paginated HTML suite's documents (#873): whole HTML documents, not profile documents, that Chromium prints and
// the WASM renderer splits into pages. Synthetic content in Arial (Liberation Sans in the visual image). The page size
// comes from each document's @page rule; PAGED_FALLBACK is the `pageSize` both renderers get.
//
// Margin boxes inherit from the root, so the documents with them set their font on <html>. Chromium adds no blank page
// for a left or right break, so no page matches @page :blank; the Rust tests cover it.

import { KATEX_CSS, KATEX_DISPLAY, KATEX_INLINE } from "./katex";
import { readFile } from "node:fs/promises";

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
const dataUrl = async (name: string) => `data:image/png;base64,${Buffer.from(new Uint8Array(await readFile(new URL(`../wasm/images/${name}`, import.meta.url)))).toString("base64")}`;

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

/** MathJax 4's SVG of \frac{a}{b} inline and \sum_{k=1}^{n} k displayed, as it writes them: sizes in `ex`, `currentColor`, `vertical-align` on the root and its `role`, `focusable` and `data-*` attributes. */
const MATH_INLINE = `<mjx-container class="MathJax" jax="SVG" overflow="overflow"><svg style="vertical-align: -0.798ex;" xmlns="http://www.w3.org/2000/svg" width="1.842ex" height="2.397ex" role="img" focusable="false" viewBox="0 -706.5 814.1 1059.3"><g stroke="currentColor" fill="currentColor" stroke-width="0" transform="scale(1,-1)"><g data-mml-node="math" data-latex="\\frac{a}{b}"><g data-mml-node="mfrac" data-latex="\\frac{a}{b}"><g data-mml-node="mi" transform="translate(220,394) scale(0.707)" data-latex="a"><path data-c="1D44E" d="M498 144C498 153 493 158 482 158C474 158 468 151 465 137C445 58 421 18 394 18C377 18 368 32 368 60C368 73 372 97 381 132L438 357C443 376 445 387 445 392C445 412 434 422 412 422C391 422 377 410 370 387C349 424 319 442 281 442C216 442 159 409 109 343C63 281 40 217 40 150C40 63 91-11 175-11C218-11 260 12 300 58C311 20 345-11 392-11C461-11 482 70 498 144M341 374C350 353 355 339 355 330C355 326 354 321 353 314L304 122C301 111 294 99 285 87C248 41 212 18 177 18C138 18 118 48 118 107C118 131 124 167 136 215C157 300 187 357 224 388C244 405 263 413 282 413C309 413 329 400 341 374Z"></path></g><g data-mml-node="mi" transform="translate(255.4,-345) scale(0.707)" data-latex="b"><path data-c="1D44F" d="M281 445C245 445 209 428 174 394L243 679C241 688 238 694 226 694C193 694 120 685 107 684C92 682 84 675 84 660C84 650 93 645 112 645C131 645 157 646 157 632C157 628 152 608 143 571L63 249C52 207 47 173 47 148C47 62 93-11 175-11C240-11 297 22 347 89C392 151 415 216 415 283C415 370 364 445 281 445M279 415C318 415 337 385 337 326C337 299 331 263 319 218C297 133 268 75 233 44C213 27 194 19 175 19C134 19 114 51 114 115C114 137 119 170 129 214L151 304C154 319 159 330 165 338C204 389 242 415 279 415Z"></path></g><rect width="574.1" height="60" x="120" y="220"></rect></g></g></g></svg></mjx-container>`;
const MATH_DISPLAY = `<mjx-container class="MathJax" jax="SVG" overflow="overflow" display="true"><svg style="vertical-align: -2.75ex;" xmlns="http://www.w3.org/2000/svg" width="4.823ex" height="6.285ex" role="img" focusable="false" viewBox="0 -1562.5 2131.7 2778.1"><g stroke="currentColor" fill="currentColor" stroke-width="0" transform="scale(1,-1)"><g data-mml-node="math" data-latex="\\sum_{k=1}^{n} k"><g data-mml-node="munderover" data-latex="\\sum_{k=1}^{n}"><g data-mml-node="mo" data-latex="\\sum"><path data-c="2211" d="M1265-450L1389-124L1355-124C1336-174 1304-216 1258-250C1145-334 1000-356 791-356L200-356L700 232C707 239 710 246 710 251L244 894L781 894C970 894 1127 870 1230 804C1290 766 1332 719 1356 663L1389 663L1265 950L88 950C70 950 60 947 57 941C56 938 56 926 56 905L581 187L68-415C61-423 57-430 57-435C57-445 67-450 88-450Z"></path></g><g data-mml-node="TeXAtom" transform="translate(86,-1107.7) scale(0.707)" data-latex="{k=1}" data-mjx-texclass="ORD"><g data-mml-node="mi" data-latex="k"><path data-c="1D458" d="M409 353C409 327 423 314 450 314C485 314 508 345 508 379C508 418 476 445 437 445C392 445 344 415 291 356C250 311 217 282 190 269L291 679C289 688 287 694 274 694C242 694 166 685 154 684C139 682 132 675 132 660C132 650 141 645 159 645C178 645 204 646 204 632L59 43C56 32 55 25 55 21C55 0 66-11 87-11C104-11 117-3 124 12C129 21 147 92 179 226C231 221 286 196 286 146C286 131 279 101 279 91C279 34 316-11 373-11C431-11 470 41 490 145C490 154 485 159 475 159C466 159 460 152 457 138C435 59 408 19 375 19C357 19 348 33 348 61C348 77 360 131 360 147C360 204 314 239 221 253C244 269 270 292 298 322C326 352 346 371 359 382C386 404 412 415 435 415C445 415 453 413 459 409C432 404 409 379 409 353Z"></path></g><g data-mml-node="mo" data-latex="=" transform="translate(521,0)"><path data-c="3D" d="M698 367L80 367C64 367 56 359 56 344C56 329 64 321 80 321L698 321C714 321 722 329 722 344C722 356 711 367 698 367M698 179L80 179C64 179 56 171 56 156C56 141 64 133 80 133L698 133C714 133 722 141 722 156C722 169 711 179 698 179Z"></path></g><g data-mml-node="mn" data-latex="1" transform="translate(1299,0)"><path data-c="31" d="M269 666C228 624 168 603 89 603L89 564C141 564 184 572 217 588L217 82C217 64 213 52 204 47C195 42 170 39 130 39L95 39L95 0C120 2 174 3 257 3C340 3 394 2 419 0L419 39L384 39C343 39 318 42 310 47C302 52 297 64 297 82L297 636C297 660 295 666 269 666Z"></path></g></g><g data-mml-node="TeXAtom" transform="translate(509.9,1150) scale(0.707)" data-latex="{n}" data-mjx-texclass="ORD"><g data-mml-node="mi" data-latex="n"><path data-c="1D45B" d="M537 137C514 58 481 18 440 18C427 18 420 28 420 47C420 61 426 84 438 115C478 224 498 296 498 333C498 403 451 442 381 442C322 442 271 416 230 363C222 407 187 442 136 442C80 442 58 390 44 345C34 313 29 294 29 287C29 278 34 273 45 273C50 273 53 274 56 276C61 285 64 292 65 299C83 375 106 413 133 413C151 413 160 399 160 371C160 358 155 331 144 290L87 63C84 50 78 24 78 19C78-1 89-11 111-11C130-11 144-1 151 19C153 24 159 49 170 92L191 181L221 295C232 318 249 341 270 365C299 397 335 413 378 413C411 413 427 391 427 348C427 310 406 234 363 120C356 102 353 87 353 74C353 25 390-11 438-11C482-11 517 14 542 64C561 104 571 131 571 144C571 153 566 158 555 158C552 158 537 149 537 137Z"></path></g></g></g><g data-mml-node="mi" data-latex="k" transform="translate(1610.7,0)"><path data-c="1D458" d="M409 353C409 327 423 314 450 314C485 314 508 345 508 379C508 418 476 445 437 445C392 445 344 415 291 356C250 311 217 282 190 269L291 679C289 688 287 694 274 694C242 694 166 685 154 684C139 682 132 675 132 660C132 650 141 645 159 645C178 645 204 646 204 632L59 43C56 32 55 25 55 21C55 0 66-11 87-11C104-11 117-3 124 12C129 21 147 92 179 226C231 221 286 196 286 146C286 131 279 101 279 91C279 34 316-11 373-11C431-11 470 41 490 145C490 154 485 159 475 159C466 159 460 152 457 138C435 59 408 19 375 19C357 19 348 33 348 61C348 77 360 131 360 147C360 204 314 239 221 253C244 269 270 292 298 322C326 352 346 371 359 382C386 404 412 415 435 415C445 415 453 413 459 409C432 404 409 379 409 353Z"></path></g></g></g></svg></mjx-container>`;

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
    // vw in a later run of a wider named page: the first page's width, the run's lines at their own (#914).
    {
        name: "named/vw-wider",
        html: small(
            `@page wide { size: 6in 3in } .wide { page: wide } p { margin: 0 0 8px } .box { width: 50vw; background: #e3f0e3; border: 2px solid #3c763d; box-sizing: border-box; margin: 0 0 8px }`,
            `<div class="box">${filler(4)}</div><section class="wide"><div class="box">${filler(6, 1)}</div><p>${filler(20, 2)}</p></section>`,
        ),
    },
    // Per-character fallback as Chromium takes it (#880): the fallback face's regular font, emboldened or slanted, under
    // bold and italic, and Han in the face of its language, Simplified Chinese for zh, zh-CN and zh-Hans.
    {
        name: "fonts/fallback",
        html: small(
            "p { margin: 0 0 4px } .sys { font-family: system-ui } [lang] { font: 22px/26px Arial }",
            `<p><b>Lorem 漢字骨直</b> <i>ipsum 漢字骨直</i> <b>dolor ☆</b></p><p lang="zh-CN">骨直角次 简体</p><p lang="zh">骨直角次</p><p lang="zh-Hans">骨直角次</p><p lang="zh-Hant">骨直角次</p><p lang="ko-KR">骨直角次 한국어</p><p class="sys"><b>Sit 漢字</b></p>`,
        ),
    },
    // MathJax's SVG output for Markdown math, unchanged, as examples/markdown-math.ts prints it: an inline fraction on
    // the baseline, a display sum centred, and a table after them, in the body's colour.
    {
        name: "math/mathjax-svg",
        html: small(
            `body { color: #222 } mjx-container[display="true"] { display: block; text-align: center; margin: 8px 0 } p { margin: 0 0 8px } table { border-collapse: collapse } th, td { border: 1px solid #999; padding: 2px 8px } th { background: #eee }`,
            `<p>Lorem ipsum ${MATH_INLINE} dolor sit amet.</p>${MATH_DISPLAY}<table><tr><th>Symbol</th><th>Value</th></tr><tr><td>Alpha</td><td>3.14159</td></tr><tr><td>Bravo</td><td>2.71828</td></tr></table>`,
        ),
    },
    // MathML Core in a font without a MATH table (Liberation Serif, mathematical italic from DejaVu Serif): fractions,
    // scripts, radicals and limits on the text's baseline.
    {
        name: "math/mathml-inline",
        html: small(
            "p { margin: 0 0 8px }",
            `<p>Lorem <math><mfrac><mi>a</mi><mi>b</mi></mfrac></math> ipsum <math><msup><mi>x</mi><mn>2</mn></msup><mo>+</mo><msub><mi>y</mi><mi>i</mi></msub></math> dolor <math><msqrt><mi>x</mi><mo>+</mo><mn>1</mn></msqrt></math> sit.</p><p>Amet <math><mroot><mi>x</mi><mn>3</mn></mroot></math> and <math><mover><mi>x</mi><mo>&#x2192;</mo></mover><mo>&#x2264;</mo><munder><mi>lim</mi><mi>n</mi></munder></math> or <math><mtext>if</mtext><mspace width="1em"></mspace><msubsup><mi>z</mi><mi>j</mi><mn>2</mn></msubsup></math> end.</p>`,
        ),
    },
    // Display MathML centred: limits over and under a sum, a fraction in display style with parentheses, a matrix.
    {
        name: "math/mathml-display",
        html: small(
            "p { margin: 0 0 8px }",
            `<p>Lorem ipsum dolor sit amet.</p><math display="block"><munderover><mo>&#x2211;</mo><mrow><mi>k</mi><mo>=</mo><mn>1</mn></mrow><mi>n</mi></munderover><mi>k</mi><mo>=</mo><mfrac><mrow><mi>n</mi><mo stretchy="false">(</mo><mi>n</mi><mo>+</mo><mn>1</mn><mo stretchy="false">)</mo></mrow><mn>2</mn></mfrac></math><p>Consectetur adipiscing.</p><math display="block"><mrow><mo>(</mo><mtable><mtr><mtd><mi>a</mi></mtd><mtd><mi>b</mi></mtd></mtr><mtr><mtd><mi>c</mi></mtd><mtd><mi>d</mi></mtd></mtr></mtable><mo>)</mo></mrow></math>`,
        ),
    },
    // KaTeX's HTML output with its stylesheet and fonts (katex.ts): inline tables of positioned cells for its vertical lists.
    {
        name: "math/katex-html",
        html: small(`p { margin: 0 0 8px } ${KATEX_CSS}`, `<p>Lorem ${KATEX_INLINE} sit.</p>${KATEX_DISPLAY}<p>Amet consectetur.</p>`),
        files: {
            "katex/KaTeX_Main-Regular.ttf": { path: new URL("katex/KaTeX_Main-Regular.ttf", import.meta.url) },
            "katex/KaTeX_Math-Italic.ttf": { path: new URL("katex/KaTeX_Math-Italic.ttf", import.meta.url) },
            "katex/KaTeX_Size2-Regular.ttf": { path: new URL("katex/KaTeX_Size2-Regular.ttf", import.meta.url) },
        },
    },
];
