// The CSS fidelity corpus (#872): small synthetic HTML fixtures, one CSS feature each, grouped by feature. compare.ts
// draws each one as the markup of one component (so the component path of every renderer is what is measured) with
// Chromium, the reference, and with WASM and PDFKit, and scores them against Chromium. Placeholder text only, in Arial
// (Liberation Sans in the pinned image) unless the fixture is about fonts.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const CSS_GROUPS = {
    block: "Block and inline formatting",
    flexbox: "Flexbox",
    grid: "Grid",
    tables: "Tables",
    positioning: "Positioning",
    boxes: "Boxes",
    replaced: "Replaced content",
    fonts: "Fonts",
    cascade: "Selectors and cascade",
} as const;

export type CssGroup = keyof typeof CSS_GROUPS;
export type CssFixture = { readonly group: CssGroup; readonly name: string; readonly title: string; readonly html: string };

/** Every fixture's component box, in inches; the markup gets 368 x 200 px inside the root's 8 px padding. */
export const CSS_FIXTURE_BOX = { x: 0.5, y: 0.5, w: 4, h: 2.25 } as const;

/** The root every fixture's markup sits in: the box's size, a padding, and the default face and size. */
export const wrapFixture = (html: string) => `<div style="height:100%;box-sizing:border-box;padding:8px;font-family:Arial;font-size:14px;color:#222222">${html}</div>`;

const photo = `data:image/jpeg;base64,${readFileSync(join(import.meta.dirname, "../wasm/images/tall.jpg")).toString("base64")}`;
const cell = "background:#DDEBF7;padding:4px 6px";
const swatch = (style: string) => `<div style="width:76px;height:56px;${style}"></div>`;

export const CSS_FIXTURES: readonly CssFixture[] = [
    // Block and inline formatting.
    {
        group: "block",
        name: "block-margin-padding",
        title: "margins and padding on nested blocks",
        html: `<div style="background:#F2F2F2;padding:10px 20px"><div style="margin:6px 30px;padding:8px;background:#DDEBF7">Lorem ipsum</div><div style="margin-left:60px;padding:4px 12px 16px;background:#FCE4D6">Dolor sit amet</div></div>`,
    },
    {
        group: "block",
        name: "block-collapsing-margins",
        title: "sibling and parent-child margin collapsing",
        html: `<div style="background:#F2F2F2"><p style="margin:20px 0;background:#DDEBF7">Lorem ipsum</p><p style="margin:12px 0;background:#FCE4D6">Dolor sit amet</p><div style="margin-top:16px"><p style="margin-top:24px;background:#E2EFDA">Consectetur</p></div></div>`,
    },
    {
        group: "block",
        name: "block-line-height",
        title: "line-height as a number, a length and normal",
        html: `<p style="margin:0 0 6px;line-height:1;background:#DDEBF7">Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor.</p><p style="margin:0 0 6px;line-height:1.6;background:#FCE4D6">Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor.</p><p style="margin:0;line-height:24px;background:#E2EFDA">Ut enim ad minim veniam</p>`,
    },
    {
        group: "block",
        name: "inline-mixed-spans",
        title: "bold, italic, sized and coloured spans wrapping in one paragraph",
        html: `<p style="margin:0;line-height:1.4">Lorem <b>ipsum</b> <i>dolor</i> <span style="font-size:20px">sit amet</span>, <span style="color:#C00000">consectetur</span> adipiscing <b><i>elit</i></b>, sed <span style="font-size:10px">do eiusmod</span> tempor <span style="background:#FFF2CC">incididunt</span> ut labore et dolore magna aliqua.</p>`,
    },
    {
        group: "block",
        name: "white-space",
        title: "white-space: normal, nowrap, pre and pre-wrap",
        html: `<div style="width:220px"><div style="background:#F2F2F2">Lorem   ipsum    dolor sit amet consectetur</div><div style="white-space:nowrap;background:#DDEBF7">Lorem ipsum dolor sit amet consectetur</div><div style="white-space:pre;background:#FCE4D6">Lorem   ipsum
  dolor sit</div><div style="white-space:pre-wrap;background:#E2EFDA">Lorem   ipsum    dolor sit amet consectetur</div></div>`,
    },
    {
        group: "block",
        name: "text-align",
        title: "text-align: left, center and right",
        html: `<p style="margin:0 0 8px;text-align:left;background:#F2F2F2">Lorem ipsum dolor</p><p style="margin:0 0 8px;text-align:center;background:#DDEBF7">Lorem ipsum dolor</p><p style="margin:0;text-align:right;background:#FCE4D6">Lorem ipsum dolor</p>`,
    },
    {
        group: "block",
        name: "text-align-justify",
        title: "text-align: justify over several lines",
        html: `<p style="margin:0;text-align:justify;width:300px">Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation.</p>`,
    },
    {
        group: "block",
        name: "text-align-justify-spans",
        title: "text-align: justify across styled spans, a forced break and text-align-last",
        html: `<p style="margin:0 0 8px;text-align:justify;width:300px">Lorem <b>ipsum dolor</b> sit amet, <span style="color:#C00000;letter-spacing:1px">consectetur adipiscing</span> elit, sed <i>do eiusmod</i> tempor<br>incididunt ut labore <span style="word-spacing:4px">et dolore magna</span> aliqua. Ut enim ad minim veniam, quis nostrud.</p><p style="margin:0;text-align:justify;text-align-last:justify;width:300px">Lorem ipsum dolor sit amet</p>`,
    },
    {
        group: "block",
        name: "letter-spacing",
        title: "letter-spacing, positive and negative",
        html: `<p style="margin:0 0 8px;letter-spacing:3px">Lorem ipsum dolor</p><p style="margin:0 0 8px;letter-spacing:0.2em">Lorem ipsum dolor</p><p style="margin:0;letter-spacing:-1px">Lorem ipsum dolor</p>`,
    },
    {
        group: "block",
        name: "word-spacing",
        title: "word-spacing",
        html: `<p style="margin:0 0 8px;word-spacing:12px">Lorem ipsum dolor sit amet</p><p style="margin:0;word-spacing:-2px">Lorem ipsum dolor sit amet</p>`,
    },
    {
        group: "block",
        name: "text-decoration-lines",
        title: "underline, overline and line-through, a link, and a decoration across a line break",
        html: `<p style="margin:0 0 6px;font-size:16px"><u>Lorem gypsy</u> <span style="text-decoration:overline">ipsum</span> <s>dolor</s> <a href="https://example.com/">sit amet</a></p><p style="margin:0 0 6px;font-size:22px"><span style="text-decoration:underline overline">Quod</span> <del>erat</del></p><p style="margin:0;width:180px;font-size:14px"><span style="text-decoration:underline">Lorem ipsum dolor sit amet, consectetur adipiscing elit</span></p>`,
    },
    {
        group: "block",
        name: "text-decoration-styles",
        title: "text-decoration-color, -style, -thickness and text-underline-offset, and ink skipped by descenders",
        html: `<div style="font-size:18px;line-height:1.6"><span style="text-decoration:underline double #C00000">Lorem double</span> <span style="text-decoration:underline dotted #4472C4">ipsum dotted</span><br><span style="text-decoration:underline dashed #70AD47">dolor dashed</span> <span style="text-decoration:underline wavy #ED7D31">sit wavy</span><br><span style="text-decoration:underline;text-decoration-thickness:3px;text-underline-offset:4px">amet offset</span> <span style="text-decoration:underline overline">jumpy quag</span> <span style="text-decoration:line-through 2px #C00000">elit</span></div>`,
    },
    {
        group: "block",
        name: "list-markers",
        title: "<ul> disc, circle and square, <ol> decimal, alpha and roman, outside and inside",
        html: `<div style="display:flex;gap:6px;font-size:14px"><ul style="margin:0;padding-left:22px"><li>Lorem</li><li style="list-style-type:circle">Ipsum</li><li style="list-style-type:square;color:#C00000">Dolor</li><li style="list-style-position:inside">Sit</li></ul><ol style="margin:0;padding-left:28px"><li>Lorem</li><li>Ipsum</li><li style="list-style-type:lower-alpha">Dolor</li><li style="list-style-type:upper-roman;font-size:18px">Sit</li></ol><ol style="margin:0;padding-left:28px;list-style-position:inside"><li>Lorem</li><li style="list-style-type:upper-alpha">Ipsum</li><li style="list-style-type:lower-roman">Dolor amet</li><li style="list-style:none">Sit</li></ol></div>`,
    },
    {
        group: "block",
        name: "list-numbering",
        title: "<ol start>, <li value>, reversed and nested lists, and an item that wraps",
        html: `<div style="display:flex;gap:10px;font-size:14px"><ol start="7" style="margin:0;padding-left:30px"><li>Lorem</li><li value="12">Ipsum</li><li>Dolor</li></ol><ol reversed style="margin:0;padding-left:30px"><li>Lorem</li><li>Ipsum</li><li>Dolor</li></ol><ul style="margin:0;padding-left:20px;width:120px"><li>Lorem ipsum dolor sit amet elit<ul style="padding-left:18px"><li>Ipsum</li><li>Dolor</li></ul></li><li><p style="margin:0">Sit amet</p></li></ul></div>`,
    },
    // Flexbox.
    {
        group: "flexbox",
        name: "flex-direction",
        title: "flex-direction: row, row-reverse and column",
        html: `<div style="display:flex;gap:4px;margin-bottom:8px"><span style="${cell}">Lorem</span><span style="${cell}">Ipsum</span><span style="${cell}">Dolor</span></div><div style="display:flex;flex-direction:row-reverse;gap:4px;margin-bottom:8px"><span style="${cell}">Lorem</span><span style="${cell}">Ipsum</span><span style="${cell}">Dolor</span></div><div style="display:flex;flex-direction:column;gap:2px;width:100px"><span style="${cell}">Lorem</span><span style="${cell}">Ipsum</span></div>`,
    },
    {
        group: "flexbox",
        name: "flex-wrap",
        title: "flex-wrap with fixed-width items",
        html: `<div style="display:flex;flex-wrap:wrap;gap:6px;width:260px">${["Lorem", "Ipsum", "Dolor", "Sit", "Amet", "Elit", "Sed", "Tempor"].map(word => `<span style="width:70px;${cell}">${word}</span>`).join("")}</div>`,
    },
    {
        group: "flexbox",
        name: "flex-grow-shrink",
        title: "flex-grow, flex-shrink and flex-basis",
        html: `<div style="display:flex;margin-bottom:8px;background:#F2F2F2"><span style="flex-grow:1;${cell}">grow 1</span><span style="flex-grow:3;background:#FCE4D6;padding:4px 6px">grow 3</span></div><div style="display:flex;width:300px;background:#F2F2F2"><span style="flex:0 1 200px;${cell}">shrink 1</span><span style="flex:0 3 200px;background:#FCE4D6;padding:4px 6px">shrink 3</span></div>`,
    },
    {
        group: "flexbox",
        name: "flex-alignment",
        title: "justify-content and align-items",
        html: `<div style="display:flex;justify-content:space-between;align-items:center;height:60px;background:#F2F2F2;margin-bottom:8px"><span style="${cell}">Lorem</span><span style="font-size:24px;${cell}">Ipsum</span><span style="${cell}">Dolor</span></div><div style="display:flex;justify-content:center;align-items:flex-end;height:60px;background:#F2F2F2"><span style="${cell}">Sit</span><span style="height:40px;${cell}">Amet</span></div>`,
    },
    {
        group: "flexbox",
        name: "flex-gap",
        title: "row-gap and column-gap",
        html: `<div style="display:flex;flex-wrap:wrap;row-gap:16px;column-gap:4px;width:220px">${["Lorem", "Ipsum", "Dolor", "Sit", "Amet", "Elit"].map(word => `<span style="width:60px;${cell}">${word}</span>`).join("")}</div>`,
    },
    {
        group: "flexbox",
        name: "flex-order",
        title: "order",
        html: `<div style="display:flex;gap:6px"><span style="order:3;${cell}">first</span><span style="order:1;${cell}">second</span><span style="order:2;${cell}">third</span><span style="order:-1;${cell}">fourth</span></div>`,
    },
    // Grid.
    {
        group: "grid",
        name: "grid-tracks",
        title: "fixed, fr and auto tracks",
        html: `<div style="display:grid;grid-template-columns:80px 1fr 2fr;grid-template-rows:auto 40px;gap:4px">${["Lorem", "Ipsum", "Dolor", "Sit", "Amet", "Elit"].map(word => `<div style="${cell}">${word}</div>`).join("")}</div>`,
    },
    {
        group: "grid",
        name: "grid-areas",
        title: "grid-template-areas",
        html: `<div style="display:grid;grid-template-columns:90px 1fr;grid-template-rows:32px 90px 32px;grid-template-areas:'head head' 'side main' 'foot foot';gap:4px"><div style="grid-area:head;${cell}">Head</div><div style="grid-area:side;background:#FCE4D6;padding:4px">Side</div><div style="grid-area:main;background:#E2EFDA;padding:4px">Main</div><div style="grid-area:foot;${cell}">Foot</div></div>`,
    },
    {
        group: "grid",
        name: "grid-spans",
        title: "column and row spans",
        html: `<div style="display:grid;grid-template-columns:repeat(3,1fr);grid-auto-rows:36px;gap:4px"><div style="grid-column:span 2;${cell}">span 2</div><div style="grid-row:span 2;background:#FCE4D6;padding:4px">rows 2</div><div style="${cell}">Lorem</div><div style="${cell}">Ipsum</div><div style="grid-column:1 / -1;background:#E2EFDA;padding:4px">full row</div></div>`,
    },
    {
        group: "grid",
        name: "grid-auto-placement",
        title: "auto placement by row, by column and dense",
        html: `<div style="display:grid;grid-template-columns:repeat(4,1fr);grid-auto-flow:row dense;gap:4px;margin-bottom:8px"><div style="grid-column:span 3;${cell}">Lorem</div><div style="grid-column:span 2;${cell}">Ipsum</div><div style="${cell}">Dolor</div><div style="${cell}">Sit</div></div><div style="display:grid;grid-template-rows:repeat(2,28px);grid-auto-flow:column;gap:4px">${["Lorem", "Ipsum", "Dolor", "Sit", "Amet"].map(word => `<div style="${cell}">${word}</div>`).join("")}</div>`,
    },
    {
        group: "grid",
        name: "grid-gap",
        title: "different row and column gaps",
        html: `<div style="display:grid;grid-template-columns:repeat(3,80px);row-gap:20px;column-gap:6px">${["Lorem", "Ipsum", "Dolor", "Sit", "Amet", "Elit"].map(word => `<div style="${cell}">${word}</div>`).join("")}</div>`,
    },
    // Tables.
    {
        group: "tables",
        name: "table-auto-layout",
        title: "table-layout: auto sizing columns by content",
        html: `<table style="border-spacing:0"><tr><td style="${cell}">Lorem</td><td style="background:#FCE4D6;padding:4px 6px">Ipsum dolor sit amet</td></tr><tr><td style="${cell}">Consectetur adipiscing</td><td style="background:#FCE4D6;padding:4px 6px">Elit</td></tr></table>`,
    },
    {
        group: "tables",
        name: "table-fixed-layout",
        title: "table-layout: fixed with column widths",
        html: `<table style="table-layout:fixed;width:300px;border-spacing:0"><colgroup><col style="width:60px"><col></colgroup><tr><td style="${cell}">Lorem</td><td style="background:#FCE4D6;padding:4px 6px">Ipsum dolor sit amet, consectetur adipiscing elit</td></tr></table>`,
    },
    {
        group: "tables",
        name: "table-spans",
        title: "colspan and rowspan",
        html: `<table style="border-spacing:2px"><tr><td colspan="2" style="${cell}">colspan 2</td><td rowspan="2" style="background:#FCE4D6;padding:4px 6px">rowspan 2</td></tr><tr><td style="${cell}">Lorem</td><td style="${cell}">Ipsum</td></tr><tr><td style="${cell}">Dolor</td><td colspan="2" style="background:#E2EFDA;padding:4px 6px">colspan 2</td></tr></table>`,
    },
    {
        group: "tables",
        name: "table-border-separate",
        title: "border-collapse: separate with border-spacing",
        html: `<table style="border-collapse:separate;border-spacing:6px 4px;border:2px solid #4472C4"><tr><td style="border:1px solid #333333;padding:4px">Lorem</td><td style="border:1px solid #333333;padding:4px">Ipsum</td></tr><tr><td style="border:1px solid #333333;padding:4px">Dolor</td><td style="border:1px solid #333333;padding:4px">Sit amet</td></tr></table>`,
    },
    {
        group: "tables",
        name: "table-border-collapse",
        title: "border-collapse: collapse with mixed widths",
        html: `<table style="border-collapse:collapse"><tr><th style="border:3px solid #4472C4;padding:4px">Lorem</th><th style="border:1px solid #333333;padding:4px">Ipsum</th></tr><tr><td style="border:1px solid #333333;padding:4px">Dolor</td><td style="border:1px solid #333333;padding:4px">Sit amet</td></tr></table>`,
    },
    {
        group: "tables",
        name: "table-row-groups",
        title: "thead and tbody with zebra row backgrounds and row borders, collapsed",
        html: `<style>.fx-zebra tbody tr:nth-child(even){background:#F2F2F2}.fx-zebra tr{border-bottom:1px solid #A6A6A6}.fx-zebra td,.fx-zebra th{padding:3px 6px;text-align:left}</style><table class="fx-zebra" style="border-collapse:collapse;width:300px"><thead style="background:#4472C4;color:#FFFFFF"><tr style="border-bottom:2px solid #17365D"><th>Lorem</th><th>Ipsum</th><th>Dolor</th></tr></thead><tbody><tr><td>Sit</td><td>Amet</td><td>Elit</td></tr><tr><td>Sed</td><td>Do</td><td>Tempor</td></tr><tr><td>Magna</td><td>Aliqua</td><td>Enim</td></tr><tr><td>Minim</td><td>Veniam</td><td>Nostrud</td></tr></tbody></table>`,
    },
    {
        group: "tables",
        name: "table-vertical-align",
        title: "vertical-align top, middle and bottom in cells of a tall row",
        html: `<table style="border-spacing:4px"><tr style="height:70px"><td style="${cell};vertical-align:top">Lorem</td><td style="${cell}">Ipsum</td><td style="${cell};vertical-align:bottom">Dolor</td><td style="background:#FCE4D6;padding:4px 6px;width:90px">Sit amet, consectetur adipiscing elit</td></tr></table>`,
    },
    // Positioning.
    {
        group: "positioning",
        name: "position-relative",
        title: "position: relative offsets",
        html: `<div style="${cell};width:120px">Lorem</div><div style="position:relative;left:40px;top:10px;width:120px;background:#FCE4D6;padding:4px 6px">Ipsum</div><div style="position:relative;right:-20px;bottom:6px;width:120px;background:#E2EFDA;padding:4px 6px">Dolor</div>`,
    },
    {
        group: "positioning",
        name: "position-absolute",
        title: "position: absolute inside a positioned box",
        html: `<div style="position:relative;height:180px;background:#F2F2F2"><div style="position:absolute;top:10px;left:10px;${cell}">top left</div><div style="position:absolute;right:10px;bottom:10px;background:#FCE4D6;padding:4px 6px">bottom right</div><div style="position:absolute;left:30%;top:40%;width:100px;height:40px;background:#E2EFDA"></div></div>`,
    },
    {
        group: "positioning",
        name: "z-index",
        title: "z-index stacking against source order",
        html: `<div style="position:relative;height:160px"><div style="position:absolute;left:10px;top:10px;width:120px;height:80px;background:#4472C4;z-index:3"></div><div style="position:absolute;left:60px;top:40px;width:120px;height:80px;background:#ED7D31;z-index:1"></div><div style="position:absolute;left:110px;top:70px;width:120px;height:80px;background:#70AD47;z-index:2"></div></div>`,
    },
    {
        group: "positioning",
        name: "overflow-clip",
        title: "overflow: hidden clipping text and boxes",
        html: `<div style="overflow:hidden;width:160px;height:60px;background:#F2F2F2;margin-bottom:8px">Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt.</div><div style="position:relative;overflow:hidden;width:160px;height:60px;background:#F2F2F2"><div style="position:absolute;left:100px;top:20px;width:120px;height:80px;background:#4472C4"></div></div>`,
    },
    {
        group: "positioning",
        name: "overflow-radius-clip",
        title: "overflow: hidden with border-radius",
        html: `<div style="overflow:hidden;width:160px;height:120px;border-radius:30px;background:#F2F2F2"><div style="width:200px;height:60px;background:#4472C4"></div><div style="width:200px;height:60px;background:#ED7D31"></div></div>`,
    },
    {
        group: "positioning",
        name: "float-wrap",
        title: "float left and right boxes and an image with text wrapping around them",
        html: `<div style="width:340px;font-size:13px;line-height:1.3"><div style="float:left;width:70px;height:50px;background:#4472C4;margin:0 8px 4px 0"></div><img src="${photo}" style="float:right;width:60px;height:80px;margin:0 0 4px 8px" alt="">Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.</div>`,
    },
    {
        group: "positioning",
        name: "float-clear",
        title: "floats side by side and clear: both",
        html: `<div style="width:340px;font-size:13px"><div style="float:left;width:60px;height:40px;background:#4472C4"></div><div style="float:left;width:60px;height:60px;background:#ED7D31;margin-left:6px"></div><div style="float:right;width:80px;height:30px;background:#70AD47"></div><p style="margin:0">Lorem ipsum dolor sit amet</p><p style="clear:both;margin:0;background:#F2F2F2">Consectetur adipiscing elit, after the floats</p></div>`,
    },
    // Boxes.
    {
        group: "boxes",
        name: "border-widths",
        title: "a different solid border width and colour per side",
        html: `<div style="display:flex;gap:12px">${swatch("border-style:solid;border-width:1px 4px 8px 2px;border-color:#4472C4 #ED7D31 #70AD47 #333333")}${swatch("border:6px solid #4472C4")}${swatch("border-top:10px solid #ED7D31")}</div>`,
    },
    {
        group: "boxes",
        name: "border-styles",
        title: "dashed, dotted and double borders",
        html: `<div style="display:flex;gap:12px">${swatch("border:3px dashed #4472C4")}${swatch("border:3px dotted #ED7D31")}${swatch("border:6px double #70AD47")}</div>`,
    },
    {
        group: "boxes",
        name: "border-radius",
        title: "uniform, per-corner and elliptical radii",
        html: `<div style="display:flex;gap:12px">${swatch("border-radius:12px;background:#4472C4")}${swatch("border-radius:0 20px 4px 30px;background:#ED7D31;border:2px solid #333333")}${swatch("border-radius:50%;background:#70AD47")}${swatch("border-radius:30px / 12px;background:#FFC000")}</div>`,
    },
    {
        group: "boxes",
        name: "box-shadow",
        title: "outer and inset box-shadow",
        html: `<div style="display:flex;gap:20px;padding:10px">${swatch("background:#FFFFFF;box-shadow:4px 4px 6px #888888")}${swatch("background:#DDEBF7;box-shadow:inset 0 0 8px #4472C4")}</div>`,
    },
    {
        group: "boxes",
        name: "linear-gradient",
        title: "linear-gradient backgrounds",
        html: `<div style="display:flex;gap:12px">${swatch("background:linear-gradient(#4472C4, #FFFFFF)")}${swatch("background:linear-gradient(90deg, #ED7D31, #FFC000 50%, #70AD47)")}</div>`,
    },
    {
        group: "boxes",
        name: "radial-gradient",
        title: "radial-gradient backgrounds",
        html: `<div style="display:flex;gap:12px">${swatch("background:radial-gradient(#FFFFFF, #4472C4)")}${swatch("background:radial-gradient(circle at 30% 30%, #FFC000, #ED7D31 60%, #333333)")}</div>`,
    },
    {
        group: "boxes",
        name: "opacity",
        title: "opacity on overlapping boxes and text",
        html: `<div style="position:relative;height:120px"><div style="position:absolute;left:0;top:0;width:140px;height:80px;background:#4472C4"></div><div style="position:absolute;left:60px;top:30px;width:140px;height:80px;background:#ED7D31;opacity:0.5"></div><div style="position:absolute;left:220px;top:30px;opacity:0.4;font-size:20px">Lorem</div></div>`,
    },
    {
        group: "boxes",
        name: "transform",
        title: "rotate, scale and translate",
        html: `<div style="display:flex;gap:30px;padding:20px">${swatch("background:#4472C4;transform:rotate(15deg)")}${swatch("background:#ED7D31;transform:scale(0.6)")}${swatch("background:#70AD47;transform:translate(10px, 20px)")}</div>`,
    },
    {
        group: "boxes",
        name: "transform-text",
        title: "text in rotated, scaled and nested transformed boxes",
        html: `<div style="display:flex;gap:30px;padding:20px;font-size:16px"><div style="padding:6px;background:#DDEBF7;transform:rotate(-8deg)">Lorem ipsum</div><div style="padding:6px;border:2px solid #4472C4;transform:scale(1.3);transform-origin:0 0">dolor</div><div style="transform:translate(10px, 10px)"><div style="padding:6px;background:#FFF2CC;transform:rotate(90deg)">sit amet</div></div></div>`,
    },
    {
        group: "boxes",
        name: "box-shadow-multiple",
        title: "several box-shadows with spread, offsets and rounded corners",
        html: `<div style="display:flex;gap:30px;padding:16px">${swatch("background:#FFFFFF;border-radius:10px;box-shadow:0 0 0 3px #4472C4, 6px 6px 10px 2px rgba(0,0,0,0.4)")}${swatch("background:#FFFFFF;box-shadow:inset 6px 6px 8px -2px #ED7D31, inset -4px -4px 0 #70AD47")}${swatch("border:3px dashed #333333;box-shadow:-5px 4px 4px #888888")}</div>`,
    },
    {
        group: "boxes",
        name: "hr-inset-outset",
        title: "<hr> as the browser draws it, a coloured and a thick <hr>, and inset and outset borders",
        html: `<div style="font-size:13px">Lorem<hr>ipsum<hr style="color:#C00000;width:200px;margin-left:0">dolor<hr style="border-width:3px">sit<hr style="border:2px inset #4472C4"></div><div style="display:flex;gap:16px;margin-top:6px">${swatch("border:6px inset #4472C4")}${swatch("border:6px outset #ED7D31")}${swatch("border:4px inset #000000")}</div>`,
    },
    // Replaced content.
    {
        group: "replaced",
        name: "img-object-fit",
        title: "<img> (data URI) with object-fit fill, contain and cover",
        html: `<div style="display:flex;gap:8px">${["fill", "contain", "cover"].map(fit => `<img src="${photo}" style="width:100px;height:70px;object-fit:${fit};background:#F2F2F2" alt="">`).join("")}</div>`,
    },
    {
        group: "replaced",
        name: "img-object-position-radius",
        title: "<img> with object-position, object-fit none and scale-down, and a rounded, padded, bordered box",
        html: `<div style="display:flex;gap:8px;align-items:flex-start"><img src="${photo}" style="width:100px;height:70px;object-fit:cover;object-position:left top" alt=""><img src="${photo}" style="width:100px;height:70px;object-fit:none;object-position:20% 80%;background:#F2F2F2" alt=""><img src="${photo}" style="width:100px;height:70px;object-fit:scale-down;background:#F2F2F2" alt=""><img src="${photo}" style="width:120px;height:80px;object-fit:cover;padding:4px;border:3px solid #4472C4;border-radius:16px;background:#FCE4D6" alt=""></div>`,
    },
    {
        group: "replaced",
        name: "inline-svg",
        title: "inline <svg> with shapes and text",
        html: `<svg width="240" height="120" viewBox="0 0 240 120"><rect x="4" y="4" width="100" height="60" rx="8" fill="#4472C4"/><circle cx="160" cy="50" r="40" fill="#ED7D31" stroke="#333333" stroke-width="3"/><path d="M10 110 L120 80 L230 110" fill="none" stroke="#70AD47" stroke-width="4"/><text x="20" y="40" font-family="Arial" font-size="16" fill="#FFFFFF">Lorem</text></svg>`,
    },
    // Fonts.
    {
        group: "fonts",
        name: "font-weight-style",
        title: "weights 400 to 900, italic and oblique",
        html: `<div style="font-size:16px;line-height:1.4"><span style="font-weight:400">Lorem 400</span> <span style="font-weight:600">Ipsum 600</span> <span style="font-weight:700">Dolor 700</span> <span style="font-weight:900">Sit 900</span><br><i>Amet italic</i> <span style="font-style:oblique">elit oblique</span> <b><i>sed bold italic</i></b></div>`,
    },
    {
        group: "fonts",
        name: "font-generic-families",
        title: "serif, sans-serif and monospace generic families",
        html: `<p style="margin:0 0 6px;font-family:serif;font-size:16px">Lorem ipsum serif</p><p style="margin:0 0 6px;font-family:sans-serif;font-size:16px">Lorem ipsum sans-serif</p><p style="margin:0;font-family:monospace;font-size:16px">Lorem ipsum monospace</p>`,
    },
    {
        group: "fonts",
        name: "font-named-families",
        title: "named faces: Times New Roman and Courier New",
        html: `<p style="margin:0 0 6px;font-family:'Times New Roman';font-size:16px">Lorem ipsum dolor</p><p style="margin:0;font-family:'Courier New';font-size:16px">Lorem ipsum dolor</p>`,
    },
    {
        group: "fonts",
        name: "font-fallback",
        title: "a missing face falling back along the font-family list",
        html: `<p style="margin:0 0 6px;font-family:'Fixture Missing Face', 'Times New Roman', serif;font-size:16px">Lorem ipsum dolor</p><p style="margin:0;font-family:'Fixture Missing Face', Arial;font-size:16px">Lorem ipsum dolor</p>`,
    },
    {
        group: "fonts",
        name: "font-face",
        title: "@font-face naming a local face",
        html: `<style>@font-face{font-family:"Fixture Face";src:local("Liberation Serif")}</style><p style="margin:0;font-family:'Fixture Face';font-size:18px">Lorem ipsum dolor</p>`,
    },
    {
        group: "fonts",
        name: "font-cjk",
        title: "CJK text in Noto Sans CJK and by fallback",
        html: `<p style="margin:0 0 6px;font-family:'Noto Sans CJK JP';font-size:18px">日本語のテキスト</p><p style="margin:0;font-size:18px">Lorem 中文字体 ipsum</p>`,
    },
    {
        group: "fonts",
        name: "font-emoji",
        title: "colour emoji by fallback",
        html: `<p style="margin:0;font-size:20px">Lorem 🙂 ipsum 🚀 dolor ✅</p>`,
    },
    // Selectors and cascade.
    {
        group: "cascade",
        name: "class-selectors",
        title: "classes and compound class selectors",
        html: `<style>.fx-a{background:#DDEBF7;padding:4px}.fx-b{color:#C00000}.fx-a.fx-b{font-weight:bold}</style><div class="fx-a">Lorem</div><div class="fx-b">Ipsum</div><div class="fx-a fx-b">Dolor</div>`,
    },
    {
        group: "cascade",
        name: "combinator-selectors",
        title: "descendant, child, sibling and pseudo-class selectors in <style>",
        html: `<style>.fx-list div{padding:2px 4px}.fx-list > div:first-child{background:#DDEBF7}.fx-list div + div{border-top:1px solid #333333}.fx-list div:nth-child(3){color:#C00000}.fx-list div:last-child{font-weight:bold}</style><div class="fx-list"><div>Lorem</div><div>Ipsum</div><div>Dolor</div><div>Sit</div></div>`,
    },
    {
        group: "cascade",
        name: "specificity",
        title: "id over class over element, !important and source order",
        html: `<style>#fx-id{color:#4472C4}.fx-c{color:#C00000}p{color:#70AD47;margin:0 0 6px}.fx-d{color:#4472C4}.fx-d{color:#ED7D31}.fx-e{color:#70AD47 !important}</style><p id="fx-id" class="fx-c">Lorem id</p><p class="fx-c">Ipsum class</p><p>Dolor element</p><p class="fx-d">Sit order</p><p class="fx-e" style="color:#C00000">Amet important</p>`,
    },
    {
        group: "cascade",
        name: "inheritance",
        title: "inherited and non-inherited properties, inherit and initial",
        html: `<div style="color:#4472C4;font-size:18px;font-weight:bold;border:2px solid #333333;padding:6px"><div>Lorem <span>ipsum</span></div><div style="border:inherit;margin-top:6px;padding:4px">dolor</div><div style="font-weight:initial;color:initial">sit amet</div></div>`,
    },
    {
        group: "cascade",
        name: "custom-properties",
        title: "CSS custom properties with var() and fallbacks",
        html: `<style>.fx-root{--accent:#4472C4;--gap:10px}.fx-root .fx-x{--accent:#ED7D31}</style><div class="fx-root" style="display:flex;gap:var(--gap)"><div style="background:var(--accent);color:#FFFFFF;padding:6px">Lorem</div><div class="fx-x" style="background:var(--accent);color:#FFFFFF;padding:6px">Ipsum</div><div style="background:var(--missing, #70AD47);color:#FFFFFF;padding:6px">Dolor</div></div>`,
    },
];
