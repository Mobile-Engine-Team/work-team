import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import path from "node:path";

const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
const start = main.indexOf("async function bootRuntimeForSelectedWorkspace() {");
const end = main.indexOf("\nfunction ensureRuntimeBootstrap()", start);
assert.ok(start >= 0 && end > start);
const bootSource = main.slice(start, end);

test("登录启动与预热共用的入口等待模型投影；模型未就绪时不创建引擎实例", async () => {
  const ready = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const calls = [];
  const workspace = { id: "test-workspace", path: "/test-workspace" };
  const boot = runInNewContext(`(${bootSource})`, {
    startupHousekeepingPromise: Promise.resolve(),
    modelServicesReady: ready.promise,
    applySkillIdentityEnv: async () => { calls.push("identity"); },
    readBootWorkspaceSource: async () => ({ workspaces: [workspace], selectedId: workspace.id }),
    mwProjectCanonicalModelsForBoot: async () => { calls.push("projection"); },
    runtimeManager: {
      engineStart: async () => { calls.push("engine"); return {}; },
      openworkServerInfo: async () => ({}),
    },
    assertOpenworkServerReady: value => value,
  });
  const run = boot().finally(() => entered.resolve());
  // 让入口现有的 await 链完成；模型准备仍由本测试控制，不能提前启动。
  await Promise.race([entered.promise, new Promise(resolve => setImmediate(resolve))]);
  assert.deepEqual(calls, []);
  calls.push("model-services-ready");
  ready.resolve();
  const result = await run;
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ["model-services-ready", "identity", "projection", "engine"]);
});

test("云端目录尚未返回时本地服务就绪，允许引擎启动；远端失败不撤销就绪", async () => {
  const start = main.indexOf("    modelServicesReady = (async () => {");
  const end = main.indexOf("    // 引擎预热:", start);
  assert.ok(start > 0 && end > start);
  const remote = Promise.withResolvers();
  const calls = [];
  const warnings = [];
  const noop = async () => {};
  const context = {
    path, process: { env: {} },
    console: { log() {}, warn: (...args) => warnings.push(args) },
    desktopPaths: { runtime: {}, persistent: { rootDir: "/test" } },
    startupHousekeepingPromise: Promise.resolve(),
    browserAutomationGateway: { start: noop }, startUiControlServer: noop,
    startModelProxy: async () => { calls.push("proxy"); },
    setGatewayTokenResolver() {}, mwSetOfficialModelAuthResolver() {}, mwOidc: {},
    hydrateFromStore: noop, mwListModels: noop, startVlBackendCredentialSync() {}, registerVlBackendProxyEntry() {},
    searchCredentials: { prefetch: noop }, mafCredentials: { prefetch: noop }, modelPolicies: { prefetchAll: noop },
    listRegisteredLocalWorkspacePaths: async () => [], mwSyncBuiltinModelProjections: async () => ({}),
    cleanupExpertWorkspaceLegacy: async () => ({}),
    mwProjectCanonicalModelsForBoot: async () => { calls.push("local-models"); },
    isPresetModelEnabled: () => false, startMcpProxy: async () => { calls.push("mcp"); },
    setMcpServersWorkspaceListProvider() {}, absorbLegacyWorkspaceMcp: async () => ({ workspaces: [], absorbedNames: [] }),
    syncMcpServersToWorkspaces: async () => ({ workspaces: [] }),
    mwRefreshOfficialModels: () => { calls.push("remote-start"); return remote.promise; },
  };
  const ready = runInNewContext(`let modelServicesReady; ${main.slice(start, end)} modelServicesReady`, context);
  await ready;
  assert.deepEqual(calls, ["proxy", "local-models", "mcp", "remote-start"]);
  assert.deepEqual(warnings, []);
  remote.reject(new Error("offline"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0]), /official catalog refresh failed/);
});
