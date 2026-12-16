import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const mainSource = await readFile(new URL("../main.mjs", import.meta.url), "utf8");
// 内嵌浏览器面板与 shell 导航守卫已分别拆到 browser-panel.mjs 与
// security/shell-recovery.mjs,两条 raw one-way channel 随之迁出;扫描合并源码。
const browserPanelSource = await readFile(new URL("../browser-panel.mjs", import.meta.url), "utf8");
const shellRecoverySource = await readFile(new URL("./shell-recovery.mjs", import.meta.url), "utf8");
const allMainProcessSource = [mainSource, browserPanelSource, shellRecoverySource].join("\n");

test("all privileged IPC handles use the trusted shell facade", () => {
  assert.doesNotMatch(mainSource, /\bipcMain\.handle\s*\(/);
  assert.match(mainSource, /registerMigrationIpc\(\{ app, ipcMain: shellIpcMain \}\)/);
  assert.match(mainSource, /registerMobileWorkIpc\(shellIpcMain,/);
  assert.match(mainSource, /registerSeedanceIpc\(shellIpcMain, \{ capture: captureExecutionIdentity, assertCurrent: assertExecutionIdentityCurrent \}\)/);
  assert.match(mainSource, /registerUpdateIpc\(\{\s*ipcMain: shellIpcMain,/);
});

test("raw one-way IPC is limited to the two explicit low-privilege channels", () => {
  const channels = [...allMainProcessSource.matchAll(/\bipcMain\.on\(\"([^\"]+)\"/g)]
    .map((match) => match[1]);
  assert.deepEqual(channels, [
    "mobilework:menu-overlay:dismiss",
    "mobilework:security:untrusted-shell-document",
  ]);
});
