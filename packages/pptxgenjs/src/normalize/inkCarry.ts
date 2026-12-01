import type { TextInput } from "./text";
import { RENDERING_TARGETS, type RenderingTarget } from "#src/target/index";

/**
 * A presentation's slots of stacking by glyph ink (StackedInk.carrySlots, #740): the slot the next text box takes, and
 * which slots a box whose text held U+FE0F or U+20E3 marked. Created by the presentation, which passes it to its slides;
 * each text box takes a slot as it is added (takeInkSlot).
 */
export type InkCarry = { next: number; readonly marked: boolean[] };

/** U+FE0F VARIATION SELECTOR-16 or U+20E3 COMBINING ENCLOSING KEYCAP: text PowerPoint stacks by ink. */
const INK_TRIGGER = /[️⃣]/u;

/**
 * Whether the box of `input` the presentation adds next stacks by ink, where the target stacks it so: its text holds
 * U+FE0F or U+20E3, or an earlier box's did that took the slot it takes. Takes the slot, and marks it for the boxes
 * after when the text holds one.
 */
export function takeInkSlot(carry: InkCarry, input: TextInput, target: RenderingTarget): boolean {
    const { stackedText } = RENDERING_TARGETS[target];

    if (stackedText.kind !== "columns" || !stackedText.ink) {
        return false;
    }

    let own = false;

    if (Array.isArray(input)) {
        for (const run of input) {
            own ||= INK_TRIGGER.test(String(run.text ?? ""));
        }
    } else {
        own = INK_TRIGGER.test(String(input));
    }

    const slot = carry.next;
    const carried = carry.marked[slot] === true;

    carry.marked[slot] = carried || own;
    carry.next = (slot + 1) % stackedText.ink.carrySlots;

    return carried || own;
}
