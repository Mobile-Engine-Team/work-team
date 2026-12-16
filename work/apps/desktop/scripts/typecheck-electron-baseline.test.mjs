// 棘轮闸门自身的回归测试：判定逻辑一旦失效，已登记豁免就会变成「什么都不挡」。
import assert from "node:assert/strict";
import test from "node:test";

import { TOLERATED, evaluateBaseline, parseTypecheckErrors } from "./typecheck-electron-baseline.mjs";

const OUTPUT = [
  "../desktop/electron/browser/identity.test.mjs(83,51): error TS2345: Argument of type 'x' is not assignable.",
  "../desktop/electron/browser/identity.test.mjs(93,51): error TS2345: Argument of type 'x' is not assignable.",
  "../desktop/electron/ipc/browser.test.mjs(42,3): error TS18048: 'observer' is possibly 'undefined'.",
  "",
  "Found 3 errors in 2 files.",
].join("\n");

const TOLERATED_FIXTURE = new Map([
  ["electron/browser/identity.test.mjs", { count: 2, owner: "浏览器团队" }],
  ["electron/ipc/browser.test.mjs", { count: 1, owner: "浏览器团队" }],
]);

test("按 apps/desktop 归一路径后逐文件汇总错误", () => {
  const parsed = parseTypecheckErrors(OUTPUT);
  assert.equal(parsed.size, 2);
  assert.equal(parsed.get("electron/browser/identity.test.mjs"), 2);
  assert.equal(parsed.get("electron/ipc/browser.test.mjs"), 1);
});

test("无错误时返回空表", () => {
  assert.equal(parseTypecheckErrors("").size, 0);
});

test("全部命中已登记条数：放行", () => {
  const verdict = evaluateBaseline(parseTypecheckErrors(OUTPUT), TOLERATED_FIXTURE);
  assert.equal(verdict.failed, false);
  assert.equal(verdict.actualTotal, 3);
  assert.equal(verdict.toleratedTotal, 3);
  assert.equal(verdict.canTighten, false);
});

test("未登记文件出现错误：失败（我们的域一个都不许漏）", () => {
  const errors = parseTypecheckErrors(
    "electron/runtime.mjs(10,3): error TS2322: Type 'string' is not assignable to type 'number'.",
  );
  const verdict = evaluateBaseline(errors, TOLERATED_FIXTURE);
  assert.equal(verdict.failed, true);
  assert.deepEqual(verdict.unexpected, [{ file: "electron/runtime.mjs", count: 1 }]);
});

test("已登记文件条数上涨：失败并带出归属", () => {
  const errors = parseTypecheckErrors(`${OUTPUT}\n../desktop/electron/ipc/browser.test.mjs(88,14): error TS2339: nope.`);
  const verdict = evaluateBaseline(errors, TOLERATED_FIXTURE);
  assert.equal(verdict.failed, true);
  assert.equal(verdict.grown.length, 1);
  assert.equal(verdict.grown[0].owner, "浏览器团队");
});

test("条数下降：通过并提示收紧", () => {
  const errors = parseTypecheckErrors(
    "../desktop/electron/browser/identity.test.mjs(83,51): error TS2345: x.",
  );
  const verdict = evaluateBaseline(errors, TOLERATED_FIXTURE);
  assert.equal(verdict.failed, false);
  assert.equal(verdict.canTighten, true);
});

test("真实白名单只登记浏览器团队 9 条，每条都有归属", () => {
  const total = [...TOLERATED.values()].reduce((sum, item) => sum + item.count, 0);
  assert.equal(total, 9);
  assert.equal(TOLERATED.size, 2);
  for (const [file, item] of TOLERATED) {
    assert.match(file, /^(electron\/browser\/|electron\/ipc\/browser\.)/);
    assert.equal(item.owner, "浏览器团队");
  }
});
