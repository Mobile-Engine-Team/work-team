// 运行时生命周期回归：仅替换内嵌服务创建与网络应答，执行真实管理队列。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRuntimeManager } from "./runtime.mjs";
import { createDesktopPathContext } from "./desktop-path-context.mjs";
import { bindAccountScopedPaths, setCommittedAccountReader } from "./account-scoped-env.mjs";

const outputs = fileURLToPath(new URL("../outputs/", import.meta.url));
const tick = () => new Promise(resolve => setImmediate(resolve));
const gate = () => Promise.withResolvers();
const identity = (accountId, generation = 1) => Object.freeze({ accountId, authSessionId: accountId.repeat(32).slice(0, 32), identityGeneration: generation });
async function until(predicate, message) {
  const deadline = Date.now() + 8_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`探针等待超时：${message}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function fixture(t) {
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;
  await mkdir(outputs, { recursive: true });
  const root = await mkdtemp(path.join(outputs, "runtime-manager-review-"));
  // 路径与进程扫描均限制在这份临时桌面根；不启动真实引擎或访问外部服务。
  for (const key of Object.keys(process.env)) {
    if (/^(MOBILEWORK_|MOBILE_CODER_|MC_SDK_|OPENCODE_|XDG_|MAF_|MW_)/.test(key)) delete process.env[key];
  }
  const home = path.join(root, "home");
  const userData = path.join(root, "electron");
  const desktopRoot = path.join(root, "desktop");
  const paths = createDesktopPathContext({ systemHomeDir: home, userDataDir: userData, dev: false });
  await mkdir(home, { recursive: true });
  const harness = {
    root, paths, current: identity("a"), handles: [], snapshots: [], bootGates: [],
    compatible: true, stopFailures: 0, stopCalls: 0, restartCalls: 0, restartGate: null,
  };
  setCommittedAccountReader(() => harness.current?.accountId ?? null);
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "runtime-review.invalid", `不允许未知出网：${url.origin}`);
    if (url.pathname === "/tokens") return Response.json({ token: "review-owner" });
    if (url.pathname === "/workspaces") return Response.json({ items: [] });
    throw new Error(`未声明的探针端点：${url.pathname}`);
  };
  const manager = createRuntimeManager({
    app: { isPackaged: false, getPath(name) {
      if (name === "home") return home;
      if (name === "userData") return userData;
      if (name === "exe") return path.join(desktopRoot, "MobileWork-review");
      throw new Error(`未知 app 路径：${name}`);
    } },
    desktopRoot, desktopPaths: paths,
    readIdentity: () => harness.current,
    onRuntimeState: value => harness.snapshots.push(value),
    loadEmbeddedServer: async () => ({
      startEmbeddedServer: async options => {
        const index = harness.handles.length;
        // 与内嵌服务一致：CLI 未播种时读取已存在的登记表；空登记只有 HTTP 服务。
        let storedConfig;
        try { storedConfig = JSON.parse(await readFile(options.configPath, "utf8")); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
        const config = storedConfig ?? { defaultWorkspaceBootstrap: { state: "pending" }, workspaces: [] };
        if (options.workspaces.length) {
          config.workspaces = options.workspaces.map((folder, item) => ({ id: `ws-${item}`, path: folder, name: "审查工作区", workspaceType: "local" }));
          config.defaultWorkspaceBootstrap = { state: "completed" };
        }
        const hasManagedEngine = Boolean(options.manageOpencode && !options.opencodeBaseUrl && config.workspaces[0]?.path);
        const state = { options, index, stopCalls: 0, restartCalls: 0, closed: false };
        const ready = () => options.onManagedEngineReady({
          baseUrl: `http://engine-review.invalid:${43000 + index}`,
          username: "review", password: "review", execution: null,
        });
        const handle = {
          url: `http://runtime-review.invalid:${42000 + index}`, port: 42000 + index,
          config: { officeConverterBin: null }, contextUsagePersistence: null,
          managedOpencodeExecution: null,
          hasManagedEngine,
          async canReuseManagedEngine() { return harness.compatible; },
          async stop() {
            state.stopCalls++; harness.stopCalls++;
            if (harness.stopFailures > 0) { harness.stopFailures--; throw new Error("探针关闭失败"); }
            state.closed = true;
          },
          async restartEngine() {
            state.restartCalls++; harness.restartCalls++;
            const waiting = harness.restartGate;
            if (waiting) await waiting.promise;
            if (hasManagedEngine) ready();
          },
        };
        state.handle = handle;
        harness.handles.push(state);
        options.registerCleanup(handle.stop);
        await mkdir(path.dirname(options.configPath), { recursive: true });
        await writeFile(options.configPath, JSON.stringify(config));
        const waiting = harness.bootGates[index];
        // 有意不监听 AbortSignal：验证管理器必须接管迟到返回的资源。
        if (waiting) await waiting.promise;
        if (hasManagedEngine) ready();
        return handle;
      },
    }),
  });
  harness.manager = manager;
  harness.workspace = path.join(root, "workspace-j");
  harness.options = { opencodeBinPath: process.execPath, workspacePaths: [harness.workspace] };
  harness.start = () => manager.ensureRuntime(harness.workspace, harness.options);
  t.after(async () => {
    harness.stopFailures = 0;
    for (const pending of harness.bootGates) pending?.resolve();
    harness.restartGate?.resolve();
    try { await manager.dispose(); }
    finally {
      globalThis.fetch = originalFetch;
      setCommittedAccountReader(null); bindAccountScopedPaths(null);
      for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
      Object.assign(process.env, originalEnv);
      await rm(root, { recursive: true, force: true });
    }
  });
  return harness;
}

const options = { concurrency: false, timeout: 30_000 };

test("同一 ensure 单飞，完成回执与最后发布的终态快照一致", options, async t => {
  const h = await fixture(t);
  h.bootGates[0] = gate();
  const first = h.start(), second = h.start();
  assert.equal(first, second, "同一意图应返回同一在途 promise");
  await until(() => h.handles.length === 1, "首个内嵌服务进入");
  assert.equal(h.handles.length, 1);
  h.bootGates[0].resolve();
  const result = await first;
  assert.equal(result.operation, null);
  assert.equal(result.lastOperation.status, "succeeded");
  assert.equal(result.engineAvailability, "ready");
  assert.deepEqual(result, h.snapshots.at(-1));
  assert.deepEqual(result, await h.manager.runtimeStatus());
});

test("创建、重启与停止串行，真实失败不会堵住下一次操作", options, async t => {
  const h = await fixture(t);
  h.bootGates[0] = gate(); h.restartGate = gate();
  const first = h.start();
  await until(() => h.handles.length === 1, "创建进入");
  const restarting = h.manager.engineRestart();
  const failedRestart = assert.rejects(restarting, /探针重启失败/);
  await tick(); assert.equal(h.restartCalls, 0);
  h.bootGates[0].resolve(); await first;
  await until(() => h.restartCalls === 1, "重启开始");
  const stopping = h.manager.engineStop();
  await tick(); assert.equal(h.stopCalls, 0, "停止不能越过在途重启");
  h.restartGate.reject(new Error("探针重启失败"));
  await failedRestart; await stopping;
  assert.equal(h.stopCalls, 1);
  assert.equal((await h.manager.runtimeStatus()).lastOperation.status, "succeeded");
});

test("创建中撤销立即取消，迟到服务仍被关闭且不发布可用连接", options, async t => {
  const h = await fixture(t);
  h.bootGates[0] = gate();
  const starting = h.start();
  const rejected = assert.rejects(starting, { causeCode: "execution_identity_stale" });
  await until(() => h.handles.length === 1, "创建进入");
  h.current = null;
  const closing = h.manager.revokeIdentity();
  assert.equal(h.handles[0].options.signal.aborted, true);
  const afterRevoke = h.snapshots.length;
  h.bootGates[0].resolve();
  await rejected; await closing;
  assert.equal(h.handles[0].closed, true);
  for (const snapshot of h.snapshots.slice(afterRevoke)) {
    assert.equal(snapshot.openworkServer.running, false);
    assert.equal(snapshot.openworkServer.baseUrl, null);
    assert.equal(snapshot.engine.baseUrl, null);
  }
});

test("关闭失败保留原资源，新建不能覆盖未关闭 owner，重试继续关闭", options, async t => {
  const h = await fixture(t);
  await h.start();
  const old = h.handles[0];
  h.current = null; h.stopFailures = 2;
  await assert.rejects(h.manager.revokeIdentity(), /运行资源清理未完成/);
  assert.equal(old.closed, false);
  h.current = identity("b", 2);
  await assert.rejects(h.start(), /运行资源清理未完成/);
  assert.equal(h.handles.length, 1, "未关闭前不能创建替代资源");
  assert.equal(old.stopCalls, 2);
  await h.manager.revokeIdentity();
  assert.equal(old.closed, true); assert.equal(old.stopCalls, 3);
  await h.start();
  assert.equal(h.handles.length, 2);
});

test("202 受理同实例共享 operationId，真实失败可见，新实例不共享旧操作", options, async t => {
  const h = await fixture(t);
  await h.start();
  const first = h.handles[0]; h.restartGate = gate();
  const accept = () => first.options.acceptEngineRestart(() => first.handle.restartEngine());
  const firstId = accept(), sameId = accept();
  assert.equal(firstId, sameId); assert.equal(typeof firstId, "string");
  await until(() => h.restartCalls === 1, "受理的重启进入");
  h.restartGate.reject(new Error("探针重启失败"));
  await until(() => h.snapshots.at(-1)?.lastOperation?.id === firstId && h.snapshots.at(-1)?.operation === null, "重启终态");
  assert.equal(h.snapshots.at(-1).lastOperation.status, "failed");
  assert.match(h.snapshots.at(-1).lastOperation.error.message, /探针重启失败/);
  h.restartGate = null;
  await h.manager.openworkServerRestart({ remoteAccessEnabled: false });
  const second = h.handles[1];
  assert.throws(accept, { causeCode: "execution_identity_stale" });
  const secondId = second.options.acceptEngineRestart(() => second.handle.restartEngine());
  assert.notEqual(secondId, firstId);
  await until(() => h.snapshots.at(-1)?.lastOperation?.id === secondId && h.snapshots.at(-1)?.operation === null, "新实例重启终态");
  assert.equal(h.snapshots.at(-1).lastOperation.status, "succeeded");
  assert.equal(second.restartCalls, 1);
});

test("等价配置跨工作区复用，不兼容和恢复中保留原服务并明确拒绝", options, async t => {
  const h = await fixture(t);
  const first = await h.start();
  const target = path.join(h.root, "workspace-d");
  const next = await h.manager.ensureRuntime(target, h.options);
  assert.equal(next.serverInstanceId, first.serverInstanceId);
  assert.equal(h.handles.length, 1); assert.equal(h.stopCalls, 0);
  h.compatible = false;
  await assert.rejects(h.manager.ensureRuntime(target, h.options), { causeCode: "runtime_restart_required", runtimeRetained: true });
  assert.equal(h.handles.length, 1); assert.equal(h.stopCalls, 0);
  h.compatible = true;
  h.handles[0].options.onManagedEngineDown();
  await assert.rejects(h.manager.ensureRuntime(target, h.options), { causeCode: "runtime_recovering", runtimeRetained: true });
  assert.equal(h.handles.length, 1); assert.equal(h.stopCalls, 0);
  assert.equal((await h.manager.runtimeStatus()).openworkServer.running, true);
});

test("同端口同实例重签 owner token 必须发布新的服务连接版本", options, async t => {
  const h = await fixture(t);
  const before = await h.start();
  const oldToken = before.openworkServer.ownerToken;
  let issued = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "runtime-review.invalid");
    if (url.pathname === "/tokens") { issued++; return Response.json({ token: "rotated-owner" }); }
    if (url.pathname === "/workspaces") {
      return new Headers(init?.headers).get("Authorization") === `Bearer ${oldToken}`
        ? new Response("Unauthorized", { status: 401 }) : Response.json({ items: [] });
    }
    throw new Error(`未声明的探针端点：${url.pathname}`);
  };
  const after = await h.start();
  assert.equal(issued, 1);
  assert.equal(after.serverInstanceId, before.serverInstanceId);
  assert.equal(after.openworkServer.baseUrl, before.openworkServer.baseUrl);
  assert.equal(after.openworkServer.ownerToken, "rotated-owner");
  assert.ok(after.serverConnectionRevision > before.serverConnectionRevision,
    "凭据变更必须让现有 client 与订阅切换到新连接");
});


test("空服务登记首目录后只创建一次引擎，重复 ensure 不再重建", options, async t => {
  const h = await fixture(t);
  // 只提供可解析的宿主路径，不执行它：复现「有启动参数、没有引擎」的真实区别。
  const binary = path.join(h.root, "mobile-coder-host");
  await writeFile(binary, "");
  process.env.MOBILEWORK_MC_SDK_ENTRY = binary;
  await h.manager.prepareRuntimePaths();
  const opening = h.manager.ensureService();
  assert.equal(opening, h.manager.ensureService());
  await opening;
  const empty = await h.manager.runtimeStatus();
  assert.equal(empty.openworkServer.running, true);
  assert.equal(empty.engineAvailability, "down");
  assert.equal(h.handles[0].handle.hasManagedEngine, false);
  assert.equal(h.handles[0].options.opencodeBin, binary);
  assert.equal(h.handles.length, 1);

  // 默认工作区 bootstrap 已完成登记；下一次服务创建必须从这份文件恢复它。
  const configPath = h.handles[0].options.configPath;
  await writeFile(configPath, JSON.stringify({ defaultWorkspaceBootstrap: { state: "completed" },
    workspaces: [{ id: "default", path: h.workspace, name: "默认工作区", workspaceType: "local" }] }));
  h.bootGates[1] = gate();
  const starting = h.start();
  assert.equal(starting, h.start());
  await Promise.race([starting, until(() => h.handles.length === 2, "首目录引擎进入创建")]);
  assert.equal(h.handles[0].closed, true);
  assert.equal(h.handles[1].handle.hasManagedEngine, true);
  h.bootGates[1].resolve();
  const ready = await starting;
  assert.equal(ready.engineAvailability, "ready");
  assert.notEqual(ready.serverInstanceId, empty.serverInstanceId);
  assert.ok(ready.serverConnectionRevision > empty.serverConnectionRevision);
  await Promise.all([h.start(), h.start()]);
  assert.equal(h.handles.length, 2, "重复 ensure 必须复用首个真实引擎");
  assert.equal(h.stopCalls, 1, "只关闭过没有引擎的初始服务");
});

test("已有主管的引擎 down 保留原服务，恢复通知后直接复用", options, async t => {
  const h = await fixture(t);
  const first = await h.start();
  const handle = h.handles[0];
  assert.equal(handle.handle.hasManagedEngine, true);
  handle.options.onManagedEngineDown();
  await assert.rejects(h.start(), { causeCode: "runtime_recovering", runtimeRetained: true });
  assert.equal(h.handles.length, 1);
  assert.equal(h.stopCalls, 0);
  assert.equal(h.restartCalls, 0);
  handle.options.onManagedEngineReady({ baseUrl: first.engine.baseUrl,
    username: first.engine.opencodeUsername, password: first.engine.opencodePassword, execution: null });
  const recovered = await h.start();
  assert.equal(recovered.engineAvailability, "ready");
  assert.equal(recovered.serverInstanceId, first.serverInstanceId);
  assert.equal(h.handles.length, 1);
  assert.equal(h.stopCalls, 0);
});
