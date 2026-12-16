// IPC coverage for `models:innerProviderIds`: the inner/outer judgment set for the
// points feature shares the reporting modelSource derivation (same priority:
// env override > official catalog projection > fallback). The set carries provider
// ids only — never credentials.

import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { registerMobileWorkIpc } from "./ipc.mjs";
import { _resetConfigDir, _resetRemoteOfficialModelsForTest, _setConfigDir, listModels } from "./store.mjs";

function captureInvoke() {
  const state = {};
  registerMobileWorkIpc(
    {
      handle(_channel, handler) {
        state.invoke = handler;
      },
    },
    {},
  );
  if (typeof state.invoke !== "function") throw new Error("IPC handler was not registered");
  return state.invoke;
}

let savedEnv = {};
let tempDir = "";

beforeEach(async () => {
  savedEnv = { value: process.env.MW_INNER_PROVIDER_IDS };
  delete process.env.MW_INNER_PROVIDER_IDS;
  tempDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-ipc-model-source-"));
  _setConfigDir(tempDir);
});

afterEach(async () => {
  if (savedEnv.value === undefined) delete process.env.MW_INNER_PROVIDER_IDS;
  else process.env.MW_INNER_PROVIDER_IDS = savedEnv.value;
  _resetConfigDir();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

describe("models:innerProviderIds", () => {
  it("冷启动先拉一次目录再回答：不把「还没加载」当成「只有 auto 是官方模型」", async () => {
    _resetRemoteOfficialModelsForTest();
    assert.deepEqual(await listModels(), []);
    const invoke = captureInvoke();
    const result = await invoke(null, "models:innerProviderIds", {});
    assert.equal(result.ok, true);
    assert.deepEqual([...result.ids].sort(), ["moma-coding-auto", "mw-auto"]);
    // 判定请求把目录拉起来了（测试环境无登录态 → 本地兜底投影），模型列表里出现 auto。
    // 没有这一步时 remoteOfficialModels 仍为空、列表保持空数组，带前缀的官方模型
    // 会在整个进程生命周期内被判成外部模型。
    assert.ok((await listModels()).some((model) => model.id === "mw-auto"));
  });

  it("返回非空集合（无目录时落兜底，绝不把「读不到」读成空集）", async () => {
    const invoke = captureInvoke();
    const result = await invoke(null, "models:innerProviderIds", {});
    assert.equal(result.ok, true);
    assert.ok(Array.isArray(result.ids));
    assert.ok(result.ids.length > 0);
    // 兜底集合：内置智能推荐入口与它的固定路由目标（与上报插件同一份）。
    assert.deepEqual([...result.ids].sort(), ["moma-coding-auto", "mw-auto"]);
  });

  it("env 覆盖整体替换目录集合（含通配条目原样透传）", async () => {
    process.env.MW_INNER_PROVIDER_IDS = "moma-jiutian-* , official-x";
    const invoke = captureInvoke();
    const result = await invoke(null, "models:innerProviderIds", {});
    assert.deepEqual(result.ids, ["moma-jiutian-*", "official-x"]);
  });

  it("env 只有空项视为未覆盖，回落目录派生/兜底", async () => {
    process.env.MW_INNER_PROVIDER_IDS = " , ,";
    const invoke = captureInvoke();
    const result = await invoke(null, "models:innerProviderIds", {});
    assert.deepEqual([...result.ids].sort(), ["moma-coding-auto", "mw-auto"]);
  });
});
