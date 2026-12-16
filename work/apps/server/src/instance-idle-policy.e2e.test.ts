import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInstancePreparation } from "./instance-preparation.js";
import { createInstanceIdlePolicy } from "./test-instance-idle-policy.js";
import { SessionSubdirStore } from "./session-subdir-map.js";
import { startServer, resolveWorkspaceSessionSubdirectories } from "./server.js";
import { withEngineInstanceDisposeEvents } from "./test-engine-instance-events.js";
import { closeEngineEventHubsForTests } from "./engine-event-hub.js";
import { hasOpencodeDirectoryBeenTouched, markOpencodeDirectoryTouched, resetTouchedOpencodeDirectories } from "./opencode-touched-directories.js";
import type { ServerConfig } from "./types.js";
import { TokenService } from "./tokens.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  closeEngineEventHubsForTests();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  resetTouchedOpencodeDirectories();
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "idle-policy-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const previousPolicy = process.env.MOBILEWORK_SKILL_POLICY_PATH;
  process.env.MOBILEWORK_SKILL_POLICY_PATH = join(root, "skill-policy.json");
  cleanups.push(async () => {
    if (previousPolicy === undefined) delete process.env.MOBILEWORK_SKILL_POLICY_PATH;
    else process.env.MOBILEWORK_SKILL_POLICY_PATH = previousPolicy;
  });
  const store = new SessionSubdirStore(root), dirId = store.allocateTimestampDir();
  store.bind("session-idle", dirId);
  const directory = join(root, dirId);
  let status: unknown = {}, permissions: unknown = [], questions: unknown = [], statusCode = 200, now = 0;
  const requests: Array<{ path: string; directory: string | null }> = [];
  const engine = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: withEngineInstanceDisposeEvents(request => {
    const url = new URL(request.url);
    requests.push({ path: url.pathname, directory: url.searchParams.get("directory") });
    if (url.pathname === "/session/status") return Response.json(status, { status: statusCode });
    if (url.pathname === "/permission") return Response.json(permissions);
    if (url.pathname === "/question") return Response.json(questions);
    if (url.pathname === "/path") return Response.json({ directory: url.searchParams.get("directory") });
    if (url.pathname.endsWith("/prompt_async")) { status = { "session-idle": { type: "busy" } }; return new Response(null, { status: 204 }); }
    if (url.pathname.endsWith("/reply")) { permissions = []; return Response.json(true); }
    return Response.json(true);
  }, { disposedDelayMs: 30 }) });
  cleanups.push(async () => { engine.stop(true); });
  const baseUrl = `http://127.0.0.1:${engine.port}`;
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "idle-test", hostToken: "idle-host", corsOrigins: ["*"],
    configPath: join(root, "config", "server.json"),
    workspaces: [{ id: "ws", name: "测试", path: root, preset: "starter", workspaceType: "local", baseUrl, isDefault: true }],
    authorizedRoots: [root], readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false,
  };
  const policy = createInstanceIdlePolicy(config, resolveWorkspaceSessionSubdirectories);
  const preparation = createInstancePreparation({
    engineGeneration: () => 1, realpath: async value => value, now: () => now, initialize: async () => {},
    idle: { ...policy, idleMs: 100 },
  });
  const token = (await new TokenService(config).create("owner", { label: "空闲回收测试" })).token;
  const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const host = await startServer(config, { instancePreparation: preparation });
  cleanups.push(async () => { await preparation.dispose(); await host.stop(); });
  const target = { connectionId: baseUrl, authHeader: null, directory, engineGeneration: 1 };
  const warm = async (value = directory) => {
    const lease = await preparation.acquire({ ...target, directory: value }, { priority: "execution" });
    await lease.ready; lease.release(); markOpencodeDirectoryTouched(value);
  };
  const get = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${host.port}/workspace/ws${path}`, { ...init, headers: auth });
  return { root, directory, target, config, preparation, policy, requests, warm, get,
    set: (value: { status?: unknown; permissions?: unknown; questions?: unknown; statusCode?: number; now?: number }) => {
      if (value.status !== undefined) status = value.status;
      if (value.permissions !== undefined) permissions = value.permissions;
      if (value.questions !== undefined) questions = value.questions;
      if (value.statusCode !== undefined) statusCode = value.statusCode;
      if (value.now !== undefined) now = value.now;
    } };
}

test("只选择已登记本地任务目录；工作区根、远端和未登记目录不回收", async () => {
  const f = await fixture();
  expect(f.policy.isEligible(f.target)).toBe(true);
  expect(f.policy.isEligible({ ...f.target, directory: f.root })).toBe(false);
  expect(f.policy.isEligible({ ...f.target, directory: join(f.root, "arbitrary") })).toBe(false);
  expect(f.policy.isEligible({ ...f.target, connectionId: "http://other" })).toBe(false);
  f.config.workspaces.push({ ...f.config.workspaces[0], id: "nested", path: f.directory });
  expect(f.policy.isEligible(f.target)).toBe(false);
});

test.each([
  { status: { root: { type: "busy" } } }, { status: { child: { type: "retry" } } },
  { permissions: [{ sessionID: "child", id: "p" }] }, { questions: [{ sessionID: "child", id: "q" }] },
  { status: { root: { type: "future-state" } } }, { status: [] }, { permissions: [{}] },
  { questions: {} }, { statusCode: 503 },
])("运行、待应答或不可确认的快照均保留实例：%j", async state => {
  const f = await fixture(); await f.warm(); f.set({ ...state, now: 100 });
  await f.preparation.reclaimIdle();
  expect(f.requests.some(request => request.path === "/instance/dispose")).toBe(false);
  expect(hasOpencodeDirectoryBeenTouched(f.directory)).toBe(true);
});

test("异步发送已返回仍受 busy 保护；审批应答后真正空闲才释放", async () => {
  const f = await fixture(); await f.warm();
  const sent = await f.get("/opencode/session/session-idle/prompt_async", { method: "POST", body: JSON.stringify({ parts: [] }) });
  expect({ status: sent.status, body: await sent.text() }).toEqual({ status: 204, body: "" }); f.set({ now: 100 }); await f.preparation.reclaimIdle();
  expect(f.requests.filter(request => request.path === "/instance/dispose")).toHaveLength(0);
  f.set({ status: {}, permissions: [{ sessionID: "session-idle", id: "p" }] });
  await f.preparation.reclaimIdle(); expect(f.preparation.getSnapshot()).toHaveLength(1);
  const replied = await f.get("/opencode/permission/p/reply", { method: "POST", body: JSON.stringify({ reply: "once" }) });
  expect(replied.status).toBe(200); await f.preparation.reclaimIdle();
  expect(f.preparation.getSnapshot()).toHaveLength(1);
  f.set({ now: 200 }); await f.preparation.reclaimIdle(); expect(f.preparation.getSnapshot()).toEqual([]);
});

test("释放事件确认前保留 touched，确认后活动轮询和过期应答不重建实例", async () => {
  const f = await fixture(); await f.warm(); f.set({ now: 100 });
  const sweep = f.preparation.reclaimIdle();
  // 等到释放请求已真正发出，事件由夹具延迟发送。
  while (!f.requests.some(request => request.path === "/instance/dispose")) await new Promise(resolve => setTimeout(resolve, 1));
  expect(hasOpencodeDirectoryBeenTouched(f.directory)).toBe(true);
  await sweep; expect(hasOpencodeDirectoryBeenTouched(f.directory)).toBe(false);
  const count = f.requests.length;
  expect((await f.get("/activity-summary")).status).toBe(200);
  expect((await f.get("/opencode/session/status")).status).toBe(200);
  expect((await f.get("/opencode/permission")).status).toBe(200);
  const reply = await f.get("/opencode/permission/expired/reply", { method: "POST", body: JSON.stringify({ reply: "once" }) });
  expect({ status: reply.status, body: await reply.json() }).toEqual({ status: 404, body: { _tag: "PermissionNotFoundError", message: "Permission request not found" } }); expect(f.requests.length).toBe(count);
});
