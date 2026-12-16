import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { mobileworkPresetSkillPendingApplyPath } from "@openwork/mobilework-paths";

import {
  applyPendingRequiredSkillPackages,
  clearRequiredSkillPackageApply,
  markRequiredSkillPackagePendingApply,
  readPendingRequiredSkillApplies,
} from "./required-skill-asset-sync.mjs";

/** 建好 `<home>/.mobilework` 目录并返回待应用状态文件路径。 */
async function prepareStateFile(home) {
  await mkdir(path.dirname(mobileworkPresetSkillPendingApplyPath(home)), { recursive: true });
  return mobileworkPresetSkillPendingApplyPath(home);
}

async function tempHome(t, prefix) {
  const home = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

// ---- 状态文件读写 ---------------------------------------------------------------

test("readPendingRequiredSkillApplies: 文件缺失返回空数组", async (t) => {
  const home = await tempHome(t, "pending-apply-missing-");
  assert.deepEqual(await readPendingRequiredSkillApplies({ homeDir: home }), []);
});

test("readPendingRequiredSkillApplies: 损坏 JSON 告警并返回空数组", async (t) => {
  const home = await tempHome(t, "pending-apply-corrupt-");
  await writeFile(await prepareStateFile(home), "{ not json", "utf8");
  assert.deepEqual(await readPendingRequiredSkillApplies({ homeDir: home }), []);
});

test("readPendingRequiredSkillApplies: 丢弃非法条目、保留合法条目", async (t) => {
  const home = await tempHome(t, "pending-apply-mixed-");
  await writeFile(
    await prepareStateFile(home),
    JSON.stringify([
      { skillId: " mindmap ", assetId: " A1 ", version: "1.2.0", markedAt: 100 },
      { skillId: "", assetId: "A2", version: "1.0.0", markedAt: 1 }, // skillId 空 → 丢弃
      { skillId: "wiki-query", assetId: "", version: "1.0.0", markedAt: 1 }, // assetId 空 → 丢弃
      { skillId: "cmit-browser", assetId: "A3", version: 1, markedAt: 1 }, // version 非字符串 → 丢弃
      { skillId: "lx-flow-exec", assetId: "A4", version: "1.0.0", markedAt: NaN }, // markedAt 非有限 → 丢弃
    ]),
    "utf8",
  );
  assert.deepEqual(await readPendingRequiredSkillApplies({ homeDir: home }), [
    { skillId: "mindmap", assetId: "A1", version: "1.2.0", markedAt: 100 },
  ]);
});

test("markRequiredSkillPackagePendingApply: 按 skillId upsert 并写盘", async (t) => {
  const home = await tempHome(t, "pending-apply-mark-");
  await markRequiredSkillPackagePendingApply(
    { skillId: "mindmap", assetId: "A1", version: "1.0.0", markedAt: 10 },
    { homeDir: home },
  );
  await markRequiredSkillPackagePendingApply(
    { skillId: "mindmap", assetId: "A1", version: "1.3.0", markedAt: 20 },
    { homeDir: home },
  );
  await markRequiredSkillPackagePendingApply(
    { skillId: "wiki-query", assetId: "A2", version: "2.0.0", markedAt: 30 },
    { homeDir: home },
  );
  const entries = await readPendingRequiredSkillApplies({ homeDir: home });
  assert.deepEqual(
    entries.sort((left, right) => left.skillId.localeCompare(right.skillId)),
    [
      { skillId: "mindmap", assetId: "A1", version: "1.3.0", markedAt: 20 },
      { skillId: "wiki-query", assetId: "A2", version: "2.0.0", markedAt: 30 },
    ],
  );
});

test("markRequiredSkillPackagePendingApply: 非法输入（缺 assetId）抛错", async (t) => {
  const home = await tempHome(t, "pending-apply-invalid-");
  await assert.rejects(
    () => markRequiredSkillPackagePendingApply({ skillId: "mindmap", assetId: "" }, { homeDir: home }),
    /pending apply requires/,
  );
});

test("markRequiredSkillPackagePendingApply: 并发标记保留两个技能", async (t) => {
  const home = await tempHome(t, "pending-apply-race-");
  await Promise.all([
    markRequiredSkillPackagePendingApply(
      { skillId: "mindmap", assetId: "A1", version: "1.0.0", markedAt: 1 },
      { homeDir: home },
    ),
    markRequiredSkillPackagePendingApply(
      { skillId: "wiki-query", assetId: "A2", version: "1.0.0", markedAt: 2 },
      { homeDir: home },
    ),
  ]);
  const entries = await readPendingRequiredSkillApplies({ homeDir: home });
  assert.deepEqual(entries.map((entry) => entry.skillId).sort(), ["mindmap", "wiki-query"]);
});

test("clearRequiredSkillPackageApply: 移除指定技能，不存在则无操作", async (t) => {
  const home = await tempHome(t, "pending-apply-clear-");
  await markRequiredSkillPackagePendingApply(
    { skillId: "mindmap", assetId: "A1", version: "1.0.0", markedAt: 1 },
    { homeDir: home },
  );
  await clearRequiredSkillPackageApply("mindmap", { homeDir: home });
  await clearRequiredSkillPackageApply("nonexistent", { homeDir: home });
  assert.deepEqual(await readPendingRequiredSkillApplies({ homeDir: home }), []);
});

// ---- engineStart 前应用 ----------------------------------------------------------

test("applyPendingRequiredSkillPackages: 缓存命中 → 安装、写记录、清项", async (t) => {
  const home = await tempHome(t, "pending-apply-run-");
  await markRequiredSkillPackagePendingApply(
    { skillId: "mindmap", assetId: "A1", version: "1.3.0", markedAt: 10 },
    { homeDir: home },
  );

  const installed = [];
  const records = [];
  const result = await applyPendingRequiredSkillPackages({
    homeDir: home,
    projectDir: "/skills",
    readCachedZip: async ({ assetId, version }) =>
      assetId === "A1" && version === "1.3.0" ? Buffer.from("zip") : null,
    installSkillZip: async (projectDir, bytes, options) => {
      installed.push({ projectDir, bytes: bytes.toString(), ...options });
      return { ok: true };
    },
    writeRecord: async (assetId, record) => {
      records.push({ assetId, record });
    },
    now: () => 777,
  });

  assert.deepEqual(result, { ok: true, applied: ["mindmap"], failed: [] });
  assert.deepEqual(installed, [{ projectDir: "/skills", bytes: "zip", id: "mindmap", overwrite: true }]);
  assert.deepEqual(records, [
    { assetId: "A1", record: { version: "1.3.0", checkedAt: 777, failCount: 0 } },
  ]);
  assert.deepEqual(await readPendingRequiredSkillApplies({ homeDir: home }), []);
});

test("applyPendingRequiredSkillPackages: 缓存未命中 → 保留待应用项、不写记录", async (t) => {
  const home = await tempHome(t, "pending-apply-nocache-");
  await markRequiredSkillPackagePendingApply(
    { skillId: "wiki-query", assetId: "A2", version: "1.0.0", markedAt: 10 },
    { homeDir: home },
  );

  let installedCount = 0;
  const result = await applyPendingRequiredSkillPackages({
    homeDir: home,
    projectDir: "/skills",
    readCachedZip: async () => null,
    installSkillZip: async () => {
      installedCount += 1;
      return { ok: true };
    },
    writeRecord: async () => {},
  });

  assert.deepEqual(result, { ok: false, applied: [], failed: ["wiki-query"] });
  assert.equal(installedCount, 0);
  assert.deepEqual(
    (await readPendingRequiredSkillApplies({ homeDir: home })).map((entry) => entry.skillId),
    ["wiki-query"],
  );
});

test("applyPendingRequiredSkillPackages: 安装失败 → 保留待应用项", async (t) => {
  const home = await tempHome(t, "pending-apply-fail-");
  await markRequiredSkillPackagePendingApply(
    { skillId: "cmit-browser", assetId: "A3", version: "1.0.0", markedAt: 10 },
    { homeDir: home },
  );

  const result = await applyPendingRequiredSkillPackages({
    homeDir: home,
    projectDir: "/skills",
    readCachedZip: async () => Buffer.from("zip"),
    installSkillZip: async () => ({ ok: false, error: "bad zip" }),
    writeRecord: async () => {
      throw new Error("should not be called");
    },
  });

  assert.deepEqual(result, { ok: false, applied: [], failed: ["cmit-browser"] });
  assert.deepEqual(
    (await readPendingRequiredSkillApplies({ homeDir: home })).map((entry) => entry.skillId),
    ["cmit-browser"],
  );
});

test("applyPendingRequiredSkillPackages: 无待应用项 → 空结果且不写文件", async (t) => {
  const home = await tempHome(t, "pending-apply-empty-");
  const result = await applyPendingRequiredSkillPackages({ homeDir: home, projectDir: "/skills" });
  assert.deepEqual(result, { ok: true, applied: [], failed: [] });
  await assert.rejects(() => readFile(mobileworkPresetSkillPendingApplyPath(home), "utf8"));
});
