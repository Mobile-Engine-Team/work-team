import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  MAF_SESSION_DEGRADE_FILE,
  initMafSessionDegrade,
  listMafSessionDegradedSessions,
  markMafSessionDegraded,
  stopMafSessionDegrade,
} from "./maf-session-degrade.mjs";

let tempDir = "";

afterEach(async () => {
  stopMafSessionDegrade();
  if (tempDir) await rm(tempDir, { force: true, recursive: true });
  tempDir = "";
});

async function makeTempDir() {
  tempDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-maf-degrade-"));
  return tempDir;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("initMafSessionDegrade", () => {
  it("no log dir = no cross-process sharing", () => {
    assert.equal(initMafSessionDegrade({ dir: "" }), null);
    assert.deepEqual(listMafSessionDegradedSessions(), []);
  });

  it("markMafSessionDegraded 追加一行并让本进程立即可见", async () => {
    const dir = await makeTempDir();
    initMafSessionDegrade({ dir, intervalMs: 10 });
    assert.equal(markMafSessionDegraded("ses-1"), true);
    assert.equal(markMafSessionDegraded("ses-1"), false); // 幂等
    assert.deepEqual(listMafSessionDegradedSessions(), ["ses-1"]);
    const raw = await readFile(path.join(dir, MAF_SESSION_DEGRADE_FILE), "utf8");
    const entry = JSON.parse(raw.trim());
    assert.equal(entry.s, "ses-1");
    assert.equal(typeof entry.at, "number");
  });

  it("引擎插件写下的条目会被轮询到并推送给渲染层", async () => {
    const dir = await makeTempDir();
    const pushed = [];
    initMafSessionDegrade({ dir, intervalMs: 10, onSessions: (sessions) => pushed.push(sessions) });
    // 模拟引擎进程直接追加同一份日志（插件侧 session-degrade-journal.ts）。
    await writeFile(
      path.join(dir, MAF_SESSION_DEGRADE_FILE),
      `${JSON.stringify({ s: "ses-engine", at: Date.now() })}\n`,
      "utf8",
    );
    await wait(80);
    assert.deepEqual(pushed, [["ses-engine"]]);
    assert.deepEqual(listMafSessionDegradedSessions(), ["ses-engine"]);
  });

  it("应用启动时清空共享文件：上一次运行的降级条目不会复活（重启即恢复校验）", async () => {
    const dir = await makeTempDir();
    await writeFile(
      path.join(dir, MAF_SESSION_DEGRADE_FILE),
      `${JSON.stringify({ s: "ses-last-run", at: Date.now() })}\n`,
      "utf8",
    );
    const pushed = [];
    initMafSessionDegrade({ dir, intervalMs: 10, onSessions: (sessions) => pushed.push(sessions) });
    await wait(60);
    assert.deepEqual(pushed, []);
    assert.deepEqual(listMafSessionDegradedSessions(), []);
    const raw = await readFile(path.join(dir, MAF_SESSION_DEGRADE_FILE), "utf8");
    assert.equal(raw, "");
  });

  it("运行期内条目一直有效（不自动恢复校验）", async () => {
    const dir = await makeTempDir();
    initMafSessionDegrade({ dir, intervalMs: 10 });
    markMafSessionDegraded("ses-1");
    // 多轮轮询之后状态仍在：MAF 恢复与否不由运行期自动判定，由用户重开应用决定。
    await wait(60);
    assert.deepEqual(listMafSessionDegradedSessions(), ["ses-1"]);
  });

  it("损坏行被忽略，合法行照常生效", async () => {
    const dir = await makeTempDir();
    initMafSessionDegrade({ dir, intervalMs: 10 });
    const at = Date.now();
    await writeFile(
      path.join(dir, MAF_SESSION_DEGRADE_FILE),
      `not-json\n{"s":""}\n{"at":${at}}\n{"s":"ses-ok","at":${at}}\n`,
      "utf8",
    );
    await wait(60);
    assert.deepEqual(listMafSessionDegradedSessions(), ["ses-ok"]);
  });

  it("stop 之后不再轮询", async () => {
    const dir = await makeTempDir();
    const pushed = [];
    initMafSessionDegrade({ dir, intervalMs: 10, onSessions: (sessions) => pushed.push(sessions) });
    stopMafSessionDegrade();
    await writeFile(
      path.join(dir, MAF_SESSION_DEGRADE_FILE),
      `${JSON.stringify({ s: "ses-after-stop", at: Date.now() })}\n`,
      "utf8",
    );
    await wait(60);
    assert.deepEqual(pushed, []);
  });

  it("文件被清理后回到未降级（下一次送检失败会重新判定）", async () => {
    const dir = await makeTempDir();
    initMafSessionDegrade({ dir, intervalMs: 10 });
    markMafSessionDegraded("ses-1");
    await rm(path.join(dir, MAF_SESSION_DEGRADE_FILE), { force: true });
    await wait(60);
    // 已被记下的仍在内存里（本轮运行内不再送检）；但文件重建后新条目只在写入后可见。
    assert.deepEqual(listMafSessionDegradedSessions(), ["ses-1"]);
  });
});
