// Matchers the suite used under bun:test that Vitest does not have, so the assertions read as before. Loaded by
// vitest.config.ts (setupFiles).
import { expect } from "vitest";

type CustomMatchers<R = unknown> = {
    toStartWith(prefix: string): R;
    toEndWith(suffix: string): R;
    toContainAnyKeys(keys: readonly PropertyKey[]): R;
};

declare module "vitest" {
    // Vitest's Matchers is an interface: only declaration merging adds matchers to it.
    // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
    interface Matchers<R extends void | Promise<void> = void | Promise<void>, T = unknown> extends CustomMatchers<R> {}
}

expect.extend({
    toStartWith(received: unknown, prefix: string) {
        return {
            pass: typeof received === "string" && received.startsWith(prefix),
            message: () => `expected ${this.utils.printReceived(received)}${this.isNot ? " not" : ""} to start with ${this.utils.printExpected(prefix)}`,
        };
    },
    toEndWith(received: unknown, suffix: string) {
        return {
            pass: typeof received === "string" && received.endsWith(suffix),
            message: () => `expected ${this.utils.printReceived(received)}${this.isNot ? " not" : ""} to end with ${this.utils.printExpected(suffix)}`,
        };
    },
    toContainAnyKeys(received: unknown, keys: readonly PropertyKey[]) {
        let pass = false;

        for (const key of keys) {
            if (typeof received === "object" && received !== null && Object.hasOwn(received, key)) {
                pass = true;
            }
        }

        return {
            pass,
            message: () => `expected ${this.utils.printReceived(received)}${this.isNot ? " not" : ""} to contain any of the keys ${this.utils.printExpected(keys)}`,
        };
    },
});
