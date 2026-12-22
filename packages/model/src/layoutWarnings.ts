// Layout that is clearly broken, found on the model so every producer and renderer gets the same answer (#1062):
// text taller than its box, objects that overlap, objects past the page's edge. The rules are in docs/SNAPSHOTS.md.
import type { MeasuredTextBox } from "./renderer";
import type { NormalizedPresentation, NormalizedSlideObject } from "./types";
import { CSS_PX_PER_INCH, POINTS_PER_INCH } from "./units";

/** What a layout warning reports (docs/SNAPSHOTS.md "Layout warnings"). */
export type LayoutWarningCode = "textOverflow" | "overlap" | "offPage";

/** Every LayoutWarningCode, in the order the docs list them. */
export const LAYOUT_WARNING_CODES: readonly LayoutWarningCode[] = Object.freeze(["textOverflow", "overlap", "offPage"]);

/**
 * One layout problem: `page` is the slide's number (1-based, hidden slides counted, as slide numbers count them),
 * `object` the object's index in that slide's `objects` (0-based, paint order), `by` the other object of an `overlap`,
 * painted before it. `id` is the object's core spec id (#1064); absent when it has none.
 */
export type LayoutWarning = { readonly code: LayoutWarningCode; readonly page: number; readonly object: number; readonly id?: string; readonly by?: number };

/** How far past a line a box must reach before it counts, in px: 1pt, so rounding and the page grid never report. */
const TOLERANCE = CSS_PX_PER_INCH / POINTS_PER_INCH;

type Box = { x: number; y: number; w: number; h: number };

/** The object's frame in px, as an upright box: a rotated frame's bounding box. */
function frameBox(object: NormalizedSlideObject): Box {
    const { x, y, width, height } = object.style.geometry;
    let w = width ?? 0;
    let h = height ?? 0;

    // A table without a frame size is as wide as its columns and at least as tall as its rows' set heights.
    if (object.kind === "table" && width === undefined) {
        w = object.table.width;
    }

    if (object.kind === "table" && height === undefined) {
        let rows = 0;

        for (const row of object.table.rows) {
            rows += row.height ?? 0;
        }

        h = object.table.height ?? rows;
    }

    const radians = (object.style.transform.rotation * Math.PI) / 180;
    const cos = Math.abs(Math.cos(radians));
    const sin = Math.abs(Math.sin(radians));
    const turnedW = w * cos + h * sin;
    const turnedH = w * sin + h * cos;

    return { x: x + (w - turnedW) / 2, y: y + (h - turnedH) / 2, w: turnedW, h: turnedH };
}

/** Whether any run of the text box holds more than spaces. */
function hasText(object: NormalizedSlideObject): boolean {
    if (object.kind !== "text") {
        return false;
    }

    for (const paragraph of object.text.paragraphs) {
        for (const run of paragraph.runs) {
            if (run.text.trim() !== "") {
                return true;
            }
        }
    }

    return false;
}

/**
 * The layout warnings of a model, slide by slide in paint order (docs/SNAPSHOTS.md "Layout warnings"). Hidden slides are
 * not checked. Without `measured`, lengths are the model's: a box that only wrapping makes overflow is not reported (see
 * `textOverflow`). `measured` is PresentationRenderer.measureText() of the model's HTML document: its boxes, one per text
 * object of the shown slides in order, give `textOverflow` the renderer's wrapped lines. Boxes of another document (a
 * count that differs) are not used.
 */
export function layoutWarnings(model: NormalizedPresentation, measured?: readonly MeasuredTextBox[]): LayoutWarning[] {
    const warnings: LayoutWarning[] = [];
    const pageW = model.pageSize.width * CSS_PX_PER_INCH;
    const pageH = model.pageSize.height * CSS_PX_PER_INCH;
    let textObjects = 0;

    for (const slide of model.slides) {
        for (const object of slide.objects) {
            textObjects += !slide.hidden && object.kind === "text" ? 1 : 0;
        }
    }

    const measuredBoxes = measured?.length === textObjects ? measured : undefined;
    let textIndex = 0;

    for (const [slideIndex, slide] of model.slides.entries()) {
        if (slide.hidden) {
            continue;
        }

        const page = slideIndex + 1;
        const boxes: Box[] = [];

        for (const object of slide.objects) {
            boxes.push(frameBox(object));
        }

        for (const [index, object] of slide.objects.entries()) {
            const box = boxes[index];
            const id = object.style.id === undefined ? {} : { id: object.style.id };

            if (box === undefined) {
                continue;
            }

            // textOverflow: the box's lines are taller than its text area. Measured, they are the renderer's wrapped lines;
            // else one per paragraph and per soft break with the space between paragraphs, a lower bound that never
            // reports a box that fits. A box the renderer shrinks or grows (`fit`) does not overflow.
            // shortcut: a `wrap: false` line wider than its box is not found; compare measured line widths when decks need it.
            const text = object.kind === "text" ? object.text : undefined;
            const height = object.style.geometry.height;
            const measuredBox = text ? measuredBoxes?.[textIndex++] : undefined;

            if (text && height !== undefined && text.fit === "none" && text.direction === "horizontal") {
                let reach = 0;

                if (measuredBox) {
                    // Where draw_text starts the lines in the box, as measure_text places them: `height` is the measured
                    // content with the insets, aligned in the box.
                    const free = height - measuredBox.height;
                    const start = text.margin[0] + (text.verticalAlign === "middle" ? free / 2 : text.verticalAlign === "bottom" ? free : 0);

                    for (const line of measuredBox.lines) {
                        // Empty lines below the last text draw nothing, so they do not overflow.
                        if (line.text.trim() !== "") {
                            reach = Math.max(reach, line.bottom - start);
                        }
                    }
                } else {
                    let block = 0;
                    let spaceAfter = 0;

                    for (const [paragraphIndex, paragraph] of text.paragraphs.entries()) {
                        let lines = 1;
                        let visible = false;

                        for (const run of paragraph.runs) {
                            lines += run.softBreakBefore ? 1 : 0;
                            visible ||= run.text.trim() !== "";
                        }

                        // Adjacent spaces collapse to the larger, as the renderers lay them out.
                        block += (paragraphIndex ? Math.max(spaceAfter, paragraph.spaceBefore) : 0) + lines * paragraph.lineBox.height;
                        spaceAfter = paragraph.spaceAfter;

                        // Empty lines below the last text draw nothing, so they do not overflow.
                        if (visible) {
                            reach = block;
                        }
                    }
                }

                if (reach > height - text.margin[0] - text.margin[2] + TOLERANCE) {
                    warnings.push({ code: "textOverflow", page, object: index, ...id });
                }
            }

            // offPage: the frame (a rotated one's bounding box) reaches past an edge of the page.
            if (box.x < -TOLERANCE || box.y < -TOLERANCE || box.x + box.w > pageW + TOLERANCE || box.y + box.h > pageH + TOLERANCE) {
                warnings.push({ code: "offPage", page, object: index, ...id });
            }
        }

        // overlap: two frames share more than 1pt each way, unless either is meant to overlap (docs/SNAPSHOTS.md).
        // shortcut: a frame turned by other than a quarter turn is not checked, its bounding box being larger than it; check its corners when decks need it.
        const checked: boolean[] = [];

        for (const [index, object] of slide.objects.entries()) {
            const box = boxes[index];
            const turn = object.style.transform.rotation % 90 === 0;
            const background = box !== undefined && box.x <= TOLERANCE && box.y <= TOLERANCE && box.x + box.w >= pageW - TOLERANCE && box.y + box.h >= pageH - TOLERANCE;
            const line = (object.kind === "shape" || object.kind === "text") && object.shape?.geometry.kind === "line";
            const empty = object.kind === "text" && !hasText(object) && !object.shape && !object.style.fill?.visible && !object.style.line?.visible;

            checked.push(turn && object.style.allowOverlap !== true && !background && !line && !empty);
        }

        for (const [index, object] of slide.objects.entries()) {
            const box = boxes[index];

            if (box === undefined || !checked[index]) {
                continue;
            }

            for (let below = 0; below < index; below++) {
                const under = boxes[below];
                const backdrop = slide.objects[below];

                if (under === undefined || backdrop === undefined || !checked[below]) {
                    continue;
                }

                const across = Math.min(box.x + box.w, under.x + under.w) - Math.max(box.x, under.x);
                const down = Math.min(box.y + box.h, under.y + under.h) - Math.max(box.y, under.y);

                if (across <= TOLERANCE || down <= TOLERANCE) {
                    continue;
                }

                // Placed on: wholly inside a shape, a picture or a filled text box painted before it, as a label on a panel.
                const drawsBox = backdrop.kind === "shape" || backdrop.kind === "image" || (backdrop.kind === "text" && (backdrop.shape !== undefined || backdrop.style.fill?.visible === true));
                const inside = box.x >= under.x - TOLERANCE && box.y >= under.y - TOLERANCE && box.x + box.w <= under.x + under.w + TOLERANCE && box.y + box.h <= under.y + under.h + TOLERANCE;

                if (drawsBox && inside) {
                    continue;
                }

                warnings.push({ code: "overlap", page, object: index, ...(object.style.id === undefined ? {} : { id: object.style.id }), by: below });
            }
        }
    }

    return warnings;
}
