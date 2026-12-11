// The PDFKit suite's svgFilters deck (#854): SVG pictures whose filters, clip paths, masks, nested <image>s and
// synthetic text styles PDFKit draws as Chromium draws an SVG in an <img>. Only this suite runs it: the WASM renderer
// reports every SVG filter, so the deck stays out of tests/visual/wasm/decks.ts and its baseline. Each picture is
// 400 x 200 user units on its own slide; the vsChromium crop scores are the ones to read.
import type { Populate } from "../wasm/decks";

const PICTURES = [
    // opacity, clip-path and mask inside a blurred group
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><defs><filter id="b"><feGaussianBlur stdDeviation="3"/></filter><clipPath id="c"><rect x="150" y="20" width="40" height="80"/></clipPath>
<mask id="m"><rect x="250" y="20" width="100" height="40" fill="white"/><rect x="250" y="60" width="100" height="40" fill="#808080"/></mask></defs>
<g filter="url(#b)"><rect x="20" y="20" width="80" height="80" fill="red" opacity="0.5"/><rect x="60" y="60" width="80" height="80" fill="blue" opacity="0.5"/>
<circle cx="170" cy="60" r="40" fill="green" clip-path="url(#c)"/><rect x="250" y="20" width="100" height="80" fill="purple" mask="url(#m)"/></g>
<rect x="20" y="150" width="360" height="30" fill="#ccc"/></svg>`,
    // a blur and an SVG <image> inside a drop-shadowed group
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><defs><filter id="s"><feDropShadow dx="6" dy="6" stdDeviation="2" flood-color="black" flood-opacity="0.6"/></filter><filter id="b"><feGaussianBlur stdDeviation="4"/></filter></defs>
<g filter="url(#s)"><rect x="20" y="20" width="100" height="60" fill="orange" filter="url(#b)"/><rect x="150" y="20" width="60" height="60" fill="teal"/></g>
<g filter="url(#b)"><image href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0MCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDQwIDIwIj48cmVjdCB3aWR0aD0iNDAiIGhlaWdodD0iMjAiIGZpbGw9Im9yYW5nZSIvPjxjaXJjbGUgY3g9IjIwIiBjeT0iMTAiIHI9IjgiIGZpbGw9Im5hdnkiLz48L3N2Zz4=" x="240" y="100" width="120" height="60"/></g></svg>`,
    // gradients and raster pictures under filters that read their colours
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><filter id="b"><feGaussianBlur stdDeviation="2"/></filter>
<filter id="h"><feColorMatrix type="hueRotate" values="90"/></filter></defs>
<rect x="20" y="20" width="160" height="70" fill="url(#g)" filter="url(#b)"/><rect x="20" y="110" width="160" height="70" fill="url(#g)" filter="url(#h)"/>
<image href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRAD/AP8A/6C9p5MAAAAHdElNRQfqDAsPNhz/u3JDAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTEyLTExVDE1OjU0OjI4KzAwOjAwzyZMUAAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMi0xMVQxNTo1NDoyOCswMDowML579OwAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTItMTFUMTU6NTQ6MjgrMDA6MDDpbtUzAAAAQUlEQVRIx2P8z0BbwPKDgWOIW/CdgXOI+2DoWzAaByPAgtFIHngLRuNg4C0YjYMRYMFoJA+8BUM+DhgZGGjbgAcA8kggeVWjJIAAAAAASUVORK5CYII=" x="220" y="20" width="70" height="70" filter="url(#b)"/><image href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRAD/AP8A/6C9p5MAAAAHdElNRQfqDAsPNhz/u3JDAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTEyLTExVDE1OjU0OjI4KzAwOjAwzyZMUAAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMi0xMVQxNTo1NDoyOCswMDowML579OwAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTItMTFUMTU6NTQ6MjgrMDA6MDDpbtUzAAAAQUlEQVRIx2P8z0BbwPKDgWOIW/CdgXOI+2DoWzAaByPAgtFIHngLRuNg4C0YjYMRYMFoJA+8BUM+DhgZGGjbgAcA8kggeVWjJIAAAAAASUVORK5CYII=" x="220" y="110" width="70" height="70" filter="url(#h)"/>
<image href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRAD/AP8A/6C9p5MAAAAHdElNRQfqDAsPNhz/u3JDAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTEyLTExVDE1OjU0OjI4KzAwOjAwzyZMUAAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMi0xMVQxNTo1NDoyOCswMDowML579OwAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTItMTFUMTU6NTQ6MjgrMDA6MDDpbtUzAAABXElEQVRYw+WXQWqDQBSGvwbaZQMeQ7LxDCVCDlD3xUXIDTxCbxBciPvmAAUlZ3AjcwyhXTabLjKKvpqKRF8K/dcz83+894b5B/677sYsdhP3HlgBPrAGPMABKqAAciADShOa02QAbuI+AjvgdQRvBOxNaD6vAnAT9xl4G1MpocCE5jAawJY7Bl6uMK+VAtu+tvQCWPN34GkC81pHYCMhFhcWxxObY8+LByswQc+H1JmJDoCd9o8ZzWst69shW7BTMO/4NBWwg/elBADwYEJzaldgpWje+LUBfGUAXwKslQHWEsBTBvAkgKMM4EiAShmgkgCFMkAhAXJlgFwCZMoAmQQolQHKDoB9pyMl86jOBfIx2isBND4dAPtEBjObB+2g+iMR2bCQzmSeyoB6KZJtOWe4KXW053bUC2AHZDNhJVJ6Ain8gX/BYmi33bxk/BWNOGe/w2+Lbv43vLm+AeZdb/vCWRCwAAAAAElFTkSuQmCC" x="310" y="20" width="70" height="70" filter="url(#h)"/></svg>`,
    // a flood over the geometry's bounding box, strokes left out
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><defs><filter id="f"><feFlood flood-color="khaki"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>
<rect x="40" y="40" width="100" height="100" fill="navy" stroke="red" stroke-width="20" filter="url(#f)"/>
<line x1="200" y1="60" x2="360" y2="140" stroke="green" stroke-width="16" filter="url(#f)"/></svg>`,
    // primitive subregions
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><defs><filter id="f" filterUnits="userSpaceOnUse" x="0" y="0" width="400" height="200"><feFlood flood-color="pink" x="20" y="20" width="100" height="60" result="a"/><feOffset in="SourceGraphic" dx="10" dy="10" x="150" y="0" width="70" result="o"/><feMerge><feMergeNode in="a"/><feMergeNode in="o"/></feMerge></filter>
<filter id="g"><feGaussianBlur stdDeviation="6" y="0" height="0.5"/></filter></defs>
<rect x="140" y="40" width="100" height="100" fill="purple" filter="url(#f)"/><rect x="280" y="40" width="100" height="100" fill="crimson" filter="url(#g)"/></svg>`,
    // feBlend, feTurbulence, feConvolveMatrix, feDiffuseLighting, feTile and feDisplacementMap
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><defs><filter id="bl"><feFlood flood-color="yellow" result="y"/><feBlend in="SourceGraphic" in2="y" mode="multiply"/></filter>
<filter id="tu" x="0" y="0" width="1" height="1"><feTurbulence type="fractalNoise" baseFrequency="0.05" numOctaves="2" seed="3"/></filter>
<filter id="cm"><feConvolveMatrix order="3" kernelMatrix="1 0 0 0 0 0 0 0 -1" edgeMode="duplicate"/></filter>
<filter id="dl"><feGaussianBlur in="SourceAlpha" stdDeviation="3" result="a"/><feDiffuseLighting in="a" surfaceScale="4" lighting-color="white" result="l"><feDistantLight azimuth="45" elevation="45"/></feDiffuseLighting><feComposite in="l" in2="SourceGraphic" operator="arithmetic" k1="1"/></filter>
<filter id="ti" x="0" y="0" width="1" height="1"><feFlood flood-color="green" x="140" y="110" width="10" height="10" result="t"/><feOffset in="SourceGraphic" dx="0" result="t2"/><feFlood flood-color="lime" x="140" y="110" width="5" height="5"/><feMerge result="t"><feMergeNode in="t"/><feMergeNode/></feMerge><feTile in="t"/></filter>
<filter id="dm"><feTurbulence baseFrequency="0.1" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="10" xChannelSelector="R" yChannelSelector="G"/></filter></defs>
<rect x="10" y="10" width="110" height="80" fill="#4080ff" filter="url(#bl)"/><rect x="140" y="10" width="110" height="80" fill="black" filter="url(#tu)"/>
<circle cx="320" cy="50" r="35" fill="teal" filter="url(#cm)"/><circle cx="60" cy="150" r="40" fill="tomato" filter="url(#dl)"/>
<rect x="140" y="110" width="110" height="80" fill="black" filter="url(#ti)"/><rect x="290" y="120" width="70" height="60" fill="navy" filter="url(#dm)"/></svg>`,
    // SVG <image>s of SVG pictures without a width or height
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><image href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0MCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDQwIDIwIj48cmVjdCB3aWR0aD0iNDAiIGhlaWdodD0iMjAiIGZpbGw9Im9yYW5nZSIvPjxjaXJjbGUgY3g9IjIwIiBjeT0iMTAiIHI9IjgiIGZpbGw9Im5hdnkiLz48L3N2Zz4=" x="20" y="20"/><image href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0MCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDQwIDIwIj48cmVjdCB3aWR0aD0iNDAiIGhlaWdodD0iMjAiIGZpbGw9Im9yYW5nZSIvPjxjaXJjbGUgY3g9IjIwIiBjeT0iMTAiIHI9IjgiIGZpbGw9Im5hdnkiLz48L3N2Zz4=" x="100" y="20" width="120" height="120" preserveAspectRatio="xMinYMin meet"/>
<image href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0MCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDQwIDIwIj48cmVjdCB3aWR0aD0iNDAiIGhlaWdodD0iMjAiIGZpbGw9Im9yYW5nZSIvPjxjaXJjbGUgY3g9IjIwIiBjeT0iMTAiIHI9IjgiIGZpbGw9Im5hdnkiLz48L3N2Zz4=" x="240" y="20" width="140" height="160" preserveAspectRatio="none"/><image href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA0MCAyMCI+PHJlY3Qgd2lkdGg9IjQwIiBoZWlnaHQ9IjIwIiBmaWxsPSJ0ZWFsIi8+PC9zdmc+" x="20" y="100" width="60"/></svg>`,
    // SVG <image>s sized by their picture's own width, height and ratio
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><rect width="400" height="200" fill="none" stroke="black"/><image href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA0MCAyMCI+PHJlY3Qgd2lkdGg9IjQwIiBoZWlnaHQ9IjIwIiBmaWxsPSJ0ZWFsIi8+PC9zdmc+" x="10" y="10"/><image href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxyZWN0IHdpZHRoPSI0MCIgaGVpZ2h0PSIyMCIgZmlsbD0iY3JpbXNvbiIvPjwvc3ZnPg==" x="200" y="10"/><image href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzMCIgIHZpZXdCb3g9IjAgMCA0MCAyMCI+PHJlY3Qgd2lkdGg9IjQwIiBoZWlnaHQ9IjIwIiBmaWxsPSJvbGl2ZSIvPjwvc3ZnPg==" x="10" y="150"/><image href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIGhlaWdodD0iMzAiPjxyZWN0IHdpZHRoPSI0MCIgaGVpZ2h0PSIzMCIgZmlsbD0icHVycGxlIi8+PC9zdmc+" x="100" y="150"/><image href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIGhlaWdodD0iMzAiPjxyZWN0IHdpZHRoPSI0MCIgaGVpZ2h0PSIzMCIgZmlsbD0icHVycGxlIi8+PC9zdmc+" x="200" y="150" width="20"/></svg>`,
    // synthetic italic under gradient text and in a text clip path
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><clipPath id="c"><text x="20" y="190" font-family="Noto Sans CJK SC" font-size="40" font-weight="bold" font-style="italic">Clip Lorem</text></clipPath></defs>
<text x="20" y="50" font-family="Noto Sans CJK SC" font-size="40" font-weight="bold" font-style="italic">Lorem ipsum</text>
<text x="20" y="110" font-family="Noto Sans CJK SC" font-size="40" font-weight="bold" font-style="italic" fill="url(#g)">Lorem ipsum</text>
<rect x="0" y="140" width="400" height="60" fill="green" clip-path="url(#c)"/></svg>`,
    // clipPathUnits, mask regions and maskContentUnits in objectBoundingBox units
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><defs><clipPath id="c" clipPathUnits="objectBoundingBox"><circle cx="0.5" cy="0.5" r="0.5"/></clipPath>
<mask id="m" x="0.25" y="0" width="0.5" height="1"><rect x="0" y="0" width="400" height="200" fill="white"/></mask>
<mask id="n" maskContentUnits="objectBoundingBox"><rect x="0" y="0" width="0.5" height="0.5" fill="white"/></mask></defs>
<rect x="20" y="20" width="160" height="100" fill="navy" clip-path="url(#c)"/><rect x="200" y="20" width="180" height="100" fill="crimson" mask="url(#m)"/>
<g mask="url(#n)"><rect x="20" y="130" width="120" height="60" fill="green"/><circle cx="200" cy="160" r="30" fill="orange"/></g></svg>`,
    // feGaussianBlur edgeMode, which Chromium leaves at none
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><defs><filter id="w" x="0" y="0" width="1" height="1"><feGaussianBlur stdDeviation="10" edgeMode="wrap"/></filter><filter id="d" x="0" y="0" width="1" height="1"><feGaussianBlur stdDeviation="10" edgeMode="duplicate"/></filter><filter id="n" x="0" y="0" width="1" height="1"><feGaussianBlur stdDeviation="10"/></filter></defs>
<g filter="url(#w)"><rect x="20" y="20" width="100" height="160" fill="white"/><rect x="20" y="20" width="30" height="160" fill="crimson"/></g>
<g filter="url(#d)"><rect x="150" y="20" width="100" height="160" fill="white"/><rect x="150" y="20" width="30" height="160" fill="crimson"/></g>
<g filter="url(#n)"><rect x="280" y="20" width="100" height="160" fill="white"/><rect x="280" y="20" width="30" height="160" fill="crimson"/></g></svg>`,
];

export const SVG_FILTER_PAGES = PICTURES.length;

export const populateSvgFilterDeck: Populate = presentation => {
    for (const svg of PICTURES) {
        presentation.addSlide().addImage({ data: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, x: 0.5, y: 0.6, w: 8, h: 4 });
    }

    return presentation;
};
