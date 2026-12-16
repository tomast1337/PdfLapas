import type { TextInput } from "./text";
import { RENDERING_TARGETS, type RenderingTarget } from "#src/target/index";

/**
 * A presentation's slots of stacking by glyph ink (StackedInk.carrySlots, #740): the slot the next text box takes, and
 * which slots a box whose text held U+FE0F or U+20E3 marked. Created afresh each time the deck is laid out, which takes
 * the slots slide by slide in file order (PuppeteerSlide.toModel, #747).
 */
export type InkCarry = { next: number; readonly marked: boolean[] };

/**
 * What a shape is to the ring: `none` takes no slot (a text box without text, a table, a picture), `plain` takes one,
 * `trigger` takes one and marks it (its text holds U+FE0F or U+20E3).
 */
export type InkSlotText = "none" | "plain" | "trigger";

/** U+FE0F VARIATION SELECTOR-16 or U+20E3 COMBINING ENCLOSING KEYCAP: text PowerPoint stacks by ink. */
const INK_TRIGGER = /[️⃣]/u;

/** What a text box of `input` is to the ring: one without a character takes no slot (#747). */
export function inkSlotText(input: TextInput): InkSlotText {
    let text = "";

    if (Array.isArray(input)) {
        for (const run of input) {
            text += String(run.text ?? "");
        }
    } else {
        text = String(input ?? "");
    }

    if (text === "") {
        return "none";
    }

    return INK_TRIGGER.test(text) ? "trigger" : "plain";
}

/**
 * Whether the shape the slide writes next stacks by ink, where the target stacks it so: its text holds U+FE0F or
 * U+20E3, or an earlier box's did that took the slot it takes. Takes the slot, and marks it for the boxes after when
 * the text holds one.
 */
export function takeInkSlot(carry: InkCarry, text: InkSlotText, target: RenderingTarget): boolean {
    const { stackedText } = RENDERING_TARGETS[target];

    if (text === "none" || stackedText.kind !== "columns" || !stackedText.ink) {
        return false;
    }

    const slot = carry.next;
    const byInk = carry.marked[slot] === true || text === "trigger";

    carry.marked[slot] = byInk;
    carry.next = (slot + 1) % stackedText.ink.carrySlots;

    return byInk;
}
