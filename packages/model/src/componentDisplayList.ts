// The component display list (#871): the laid-out drawing operations @pdflapas/wasm exports for a deck's components
// (crates/pdf-core/src/display_list.rs writes it), which PDFKit draws. Read and checked here, where it enters
// TypeScript: everything past readComponentDisplayList() may trust its shape.
import { MAX_ELEMENT_DEPTH } from "./elementDepth";

/** The format version this reader takes; the writer's `display_list::VERSION`. */
export const COMPONENT_DISPLAY_LIST_VERSION = 1;

/** An RGB colour (0-255 each) and its alpha (0-1). */
export type DisplayListColor = readonly [number, number, number, number];

/** A face a text run names by its index in `ComponentDisplayList.faces`. */
export type DisplayListFace =
    /** Face `index` (0 unless a TTC) of the renderer's font file `file`, counted in the order the fonts were given; `family` is the family it was found under. */
    | { readonly kind: "file"; readonly file: number; readonly index: number; readonly family: string }
    /** The `font`th `@font-face` font of the deck's `<style id="pdflapas-fonts">`, of the family `family`. */
    | { readonly kind: "embedded"; readonly font: number; readonly family: string };

/** A glyph: id, advance to the next pen, x and y offset from its pen (px, right and down), and the UTF-16 range of the run's text it shows. */
export type DisplayListGlyph = readonly [id: number, advance: number, dx: number, dy: number, start: number, end: number];

/** One drawing operation, in paint order; lengths in px from the component box's top-left corner. */
export type DisplayListOp =
    /** `path` (SVG path data: M, L, C, Q and Z, absolute) filled. */
    | { readonly kind: "fill"; readonly path: string; readonly evenOdd: boolean; readonly color: DisplayListColor }
    /** `ops` drawn as one group at `opacity`. */
    | { readonly kind: "opacity"; readonly opacity: number; readonly ops: readonly DisplayListOp[] }
    /** `ops` clipped to `path` (nonzero). */
    | { readonly kind: "clip"; readonly path: string; readonly ops: readonly DisplayListOp[] }
    /**
     * A shaped run: `glyphs` in face `face` at `size` px from the pen at `x` on the baseline at `y`. `embolden` is the
     * width of a stroke around the glyphs (synthetic bold, 0 for none); `skew` the shear to the right per px above
     * the baseline (synthetic italic, 0 for none).
     */
    | {
          readonly kind: "text";
          readonly face: number;
          readonly size: number;
          readonly x: number;
          readonly y: number;
          readonly color: DisplayListColor;
          readonly text: string;
          readonly glyphs: readonly DisplayListGlyph[];
          readonly embolden: number;
          readonly skew: number;
      }
    /**
     * The picture of `src`, a base64 data URI (PNG, JPEG, GIF, WebP or SVG), drawn over the rectangle at `x, y`, `width`
     * by `height`: a component's `<img>`, or its inline `<svg>` as an SVG image.
     */
    | { readonly kind: "image"; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly src: string };

/** One component: its box in slide px and its operations, clipped to the box. */
export type DisplayListComponent = { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly ops: readonly DisplayListOp[] };

/** Every component of a deck, in document order, and the faces their runs are drawn in. */
export type ComponentDisplayList = { readonly version: typeof COMPONENT_DISPLAY_LIST_VERSION; readonly faces: readonly DisplayListFace[]; readonly components: readonly DisplayListComponent[] };

export type ReadComponentDisplayList = { readonly kind: "list"; readonly list: ComponentDisplayList } | { readonly kind: "invalid"; readonly reason: string };

const NUMBER = String.raw`-?\d+(?:\.\d+)?`;
const POINT = `${NUMBER},${NUMBER}`;
/** kurbo's `BezPath::to_svg`: absolute commands, each point `x,y`, one space between commands and between points. */
const PATH = new RegExp(`^(?:(?:[ML]${POINT}|Q${POINT} ${POINT}|C${POINT} ${POINT} ${POINT}|Z)(?: |$))*$`);
/** An element pushes at most an opacity group and a clip. */
const MAX_OP_DEPTH = 2 * MAX_ELEMENT_DEPTH;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isFinite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isIndex = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
const isColor = (value: unknown): value is DisplayListColor => {
    if (!Array.isArray(value) || value.length !== 4) {
        return false;
    }

    const [r, g, b, a] = value as unknown[];

    for (const channel of [r, g, b]) {
        if (!isIndex(channel) || channel > 255) {
            return false;
        }
    }

    return isFinite(a) && a >= 0 && a <= 1;
};

/** Parses and checks the JSON `componentDisplayList()` returned; names the first thing that is not in the format. */
export function readComponentDisplayList(json: string): ReadComponentDisplayList {
    let root: unknown;

    try {
        root = JSON.parse(json);
    } catch (error) {
        return { kind: "invalid", reason: `not JSON (${error instanceof Error ? error.message : String(error)})` };
    }

    if (!isRecord(root)) {
        return { kind: "invalid", reason: "not an object" };
    }

    if (root.version !== COMPONENT_DISPLAY_LIST_VERSION) {
        return { kind: "invalid", reason: `version ${JSON.stringify(root.version)}, expected ${COMPONENT_DISPLAY_LIST_VERSION}` };
    }

    if (!Array.isArray(root.faces) || !Array.isArray(root.components)) {
        return { kind: "invalid", reason: "faces or components is not an array" };
    }

    const faces: DisplayListFace[] = [];

    for (const [index, face] of root.faces.entries()) {
        if (!isRecord(face) || typeof face.family !== "string") {
            return { kind: "invalid", reason: `face ${index} has no family` };
        }

        if (face.kind === "file" && isIndex(face.file) && isIndex(face.index)) {
            faces.push({ kind: "file", file: face.file, index: face.index, family: face.family });
        } else if (face.kind === "embedded" && isIndex(face.font)) {
            faces.push({ kind: "embedded", font: face.font, family: face.family });
        } else {
            return { kind: "invalid", reason: `face ${index} is neither a font file's face nor an embedded font` };
        }
    }

    // Each op and its nested ops, depth first, rebuilt from checked fields only.
    const ops = (value: unknown, where: string, depth: number): { kind: "ops"; ops: DisplayListOp[] } | { kind: "invalid"; reason: string } => {
        if (!Array.isArray(value)) {
            return { kind: "invalid", reason: `${where}: ops is not an array` };
        }

        if (depth > MAX_OP_DEPTH) {
            return { kind: "invalid", reason: `${where}: groups nest deeper than ${MAX_OP_DEPTH}` };
        }

        const out: DisplayListOp[] = [];

        for (const [index, op] of value.entries()) {
            const at = `${where} op ${index}`;

            if (!isRecord(op)) {
                return { kind: "invalid", reason: `${at} is not an object` };
            }

            if (op.kind === "fill" || op.kind === "clip") {
                if (typeof op.path !== "string" || !PATH.test(op.path)) {
                    return { kind: "invalid", reason: `${at}: path is not absolute SVG path data` };
                }
            }

            if (op.kind === "fill") {
                const fill = op.color;

                if (!isColor(fill) || typeof op.evenOdd !== "boolean") {
                    return { kind: "invalid", reason: `${at}: a fill needs a colour and evenOdd` };
                }

                out.push({ kind: "fill", path: op.path as string, evenOdd: op.evenOdd, color: [fill[0], fill[1], fill[2], fill[3]] });
            } else if (op.kind === "opacity" || op.kind === "clip") {
                const inner = ops(op.ops, at, depth + 1);

                if (inner.kind === "invalid") {
                    return inner;
                }

                if (op.kind === "clip") {
                    out.push({ kind: "clip", path: op.path as string, ops: inner.ops });
                } else if (isFinite(op.opacity) && op.opacity >= 0 && op.opacity <= 1) {
                    out.push({ kind: "opacity", opacity: op.opacity, ops: inner.ops });
                } else {
                    return { kind: "invalid", reason: `${at}: opacity is not between 0 and 1` };
                }
            } else if (op.kind === "text") {
                const { color, text, glyphs } = op;

                if (!isIndex(op.face) || op.face >= faces.length || !isFinite(op.size) || op.size <= 0 || !isFinite(op.x) || !isFinite(op.y) || !isFinite(op.embolden) || op.embolden < 0 || !isFinite(op.skew)) {
                    return { kind: "invalid", reason: `${at}: a text run needs a listed face, a size, a pen, embolden and skew` };
                }

                if (!isColor(color) || typeof text !== "string" || !Array.isArray(glyphs)) {
                    return { kind: "invalid", reason: `${at}: a text run needs a colour, its text and its glyphs` };
                }

                const checked: DisplayListGlyph[] = [];

                for (const glyph of glyphs as unknown[]) {
                    if (!Array.isArray(glyph) || glyph.length !== 6) {
                        return { kind: "invalid", reason: `${at}: a glyph is not [id, advance, dx, dy, start, end]` };
                    }

                    const [id, advance, dx, dy, start, end] = glyph as unknown[];

                    if (!isIndex(id) || !isFinite(advance) || !isFinite(dx) || !isFinite(dy) || !isIndex(start) || !isIndex(end) || start > end || end > text.length) {
                        return { kind: "invalid", reason: `${at}: glyph ${checked.length} is not [id, advance, dx, dy, start, end] within the run's text` };
                    }

                    checked.push([id, advance, dx, dy, start, end]);
                }

                out.push({ kind: "text", face: op.face, size: op.size, x: op.x, y: op.y, color: [color[0], color[1], color[2], color[3]], text, glyphs: checked, embolden: op.embolden, skew: op.skew });
            } else if (op.kind === "image") {
                const { x, y, width, height, src } = op;

                if (!isFinite(x) || !isFinite(y) || !isFinite(width) || width < 0 || !isFinite(height) || height < 0 || typeof src !== "string" || !src.startsWith("data:")) {
                    return { kind: "invalid", reason: `${at}: an image needs a rectangle and a data: URI` };
                }

                out.push({ kind: "image", x, y, width, height, src });
            } else {
                return { kind: "invalid", reason: `${at}: unknown kind ${JSON.stringify(op.kind)}` };
            }
        }

        return { kind: "ops", ops: out };
    };
    const components: DisplayListComponent[] = [];

    for (const [index, component] of root.components.entries()) {
        if (!isRecord(component) || !isFinite(component.x) || !isFinite(component.y) || !isFinite(component.width) || !isFinite(component.height)) {
            return { kind: "invalid", reason: `component ${index} has no box` };
        }

        const checked = ops(component.ops, `component ${index}`, 0);

        if (checked.kind === "invalid") {
            return checked;
        }

        components.push({ x: component.x, y: component.y, width: component.width, height: component.height, ops: checked.ops });
    }

    return { kind: "list", list: { version: COMPONENT_DISPLAY_LIST_VERSION, faces, components } };
}
