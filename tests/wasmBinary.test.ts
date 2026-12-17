import { test } from "vitest";
import { resolve } from "node:path";
import { checkWasmBinary } from "../scripts/release";
import { existsSync } from "node:fs";

// A binary built from older Rust sources fails unrelated WASM tests in ways that take long to trace;
// this names the cause. Without a binary the WASM tests skip, so this does too.
const wasmBuilt = existsSync(resolve(import.meta.dirname, "../packages/wasm/src/pdf_wasm_bg.wasm"));

test.skipIf(!wasmBuilt)("the local WASM binary is the one the committed sources build", async () => {
    await checkWasmBinary();
});
