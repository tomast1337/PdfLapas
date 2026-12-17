import { expect, test } from "vitest";
import { resolve } from "node:path";
import { ESLint } from "eslint";

const ROOT = resolve(import.meta.dirname, "..");

test("each lint rule reports its one violation in the fixture", async () => {
    // ignore: false lints the fixture, which `npm run lint` skips. The flag is the lint script's: Node loads
    // eslint.config.ts itself (type stripping) instead of through jiti.
    const eslint = new ESLint({ cwd: ROOT, ignore: false, flags: ["unstable_native_nodejs_ts_config"] });
    const [result] = await eslint.lintFiles(["tests/lintFixture/violations.ts"]);
    const errors = result?.messages.map(message => `${message.line} ${message.ruleId}`);

    expect(errors).toEqual([
        "4 curly",
        "12 @stylistic/brace-style",
        "21 @stylistic/padding-line-between-statements",
        "25 pdflapas/no-for-each",
        "29 pdflapas/no-reduce",
        "33 pdflapas/no-array-chain",
        "36 pdflapas/no-nullable-return",
        "40 @typescript-eslint/consistent-type-definitions",
    ]);
});
