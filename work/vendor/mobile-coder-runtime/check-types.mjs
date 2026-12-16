import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseTypecheckErrors, evaluateBaseline, TOLERATED } from "../../apps/app/scripts/typecheck-src-baseline.mjs";

// Windows 不能直接 spawn tsc.cmd；保留原闸门判据，直接调用已安装的编译器。
const appRoot = fileURLToPath(new URL("../../apps/app/", import.meta.url));
const require = createRequire(new URL("../../apps/app/package.json", import.meta.url));
const compiler = require.resolve("typescript/bin/tsc");
const source = spawnSync(process.execPath, [compiler, "-p", "tsconfig.json", "--noEmit", "--pretty", "false"], { cwd: appRoot, encoding: "utf8" });
assert.ifError(source.error);
const verdict = evaluateBaseline(parseTypecheckErrors(source.stdout + source.stderr), TOLERATED);
console.log(JSON.stringify(verdict, null, 2));
assert.equal(verdict.failed, false, "Source typecheck introduced errors outside the existing baseline");
const tests = spawnSync(process.execPath, [compiler, "-p", "tsconfig.test.json", "--noEmit", "--pretty", "false"], { cwd: appRoot, encoding: "utf8" });
assert.ifError(tests.error);
if (tests.status !== 0) console.error(tests.stdout + tests.stderr);
assert.equal(tests.status, 0, "Test typecheck failed");
console.log("PASS: original source baseline gate and test typecheck");
