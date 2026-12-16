import { afterEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";
import type { WorkdirOwnershipStore } from "./workdir-ownership.js";
import { accountScopedPathEnvForRoot, globalMobileworkConfigPath } from "@openwork/mobilework-paths";
import { contextUsageStore, closeContextUsageStore } from "./context-usage-store.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture() {
  const outputs = resolve("outputs");
  await fs.mkdir(outputs, { recursive: true });
  const root = await fs.mkdtemp(join(outputs, "workspace-lifecycle-"));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const oldPath = join(root, "old");
  const target = join(root, "target");
  await fs.mkdir(oldPath);
  await fs.writeFile(join(oldPath, "user.txt"), "用户文件");
  const owners = new Set([oldPath]);
  const ownership: WorkdirOwnershipStore = {
    accountId: () => "account-A",
    assertClaimable: async () => {},
    claim: async (path) => { owners.add(path); },
    release: async (path) => { owners.delete(path); },
    transfer: async () => { throw new Error("移动不能提前转走原目录保护"); },
  };
  const configPath = join(root, "server.json");
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "client", hostToken: "host", corsOrigins: ["*"],
    workspaces: [{ id: "ws", name: "工作区", preset: "starter", path: oldPath, workspaceType: "local" }],
    authorizedRoots: [oldPath], defaultWorkspaceBootstrap: { state: "completed" },
    readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli",
    logFormat: "pretty", logRequests: false, configPath, workspaceOwnership: ownership,
  };
  await fs.writeFile(configPath, JSON.stringify({ workspaces: config.workspaces, defaultWorkspaceBootstrap: config.defaultWorkspaceBootstrap }));
  const env = accountScopedPathEnvForRoot(join(root, "account"));
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const server = await startServer(config).finally(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  cleanups.push(async () => server.stop());
  const request = (path: string, method = "POST", body?: unknown) => fetch(`http://127.0.0.1:${server.port}${path}`, {
    method, headers: { "X-OpenWork-Host-Token": "host", Authorization: "Bearer client", "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { root, oldPath, target, owners, ownership, config, configPath, server, request, env };
}

test("同路径服务重启使用新存储资格，并发关闭不重复关闭数据库", async () => {
  const f = await fixture();
  const old = await contextUsageStore(f.config);
  const counts = { system: 1, tools: 2, skills: 3, mcp: 4, messages: 5, other: 0 };
  const observation = { counts, overheadCounts: counts, baseBytes: 15, systemMessageCount: 1, messageId: "m", providerId: "p", modelId: "model", startedAt: 1 };
  await old.saveObservation("before", observation);
  await Promise.all([closeContextUsageStore(f.config), f.server.stop()]);
  await expect(old.saveObservation("late", observation)).rejects.toMatchObject({ code: "execution_identity_stale" });
  const config = { ...f.config, workspaces: [...f.config.workspaces] };
  const server = await startServer(config);
  cleanups.push(async () => server.stop());
  const current = await contextUsageStore(config);
  expect(current).not.toBe(old);
  expect(current.read("before")?.observation?.baseBytes).toBe(15);
  await current.saveObservation("after", { ...observation, startedAt: 2 });
  expect(current.read("after")?.observation?.startedAt).toBe(2);
  expect(current.read("late")).toBeNull();
});

test("未读完请求体不阻塞关闭，关闭后的旧请求不能落盘", async () => {
  const f = await fixture();
  const entered = Promise.withResolvers<void>();
  const body = Promise.withResolvers<void>();
  const original = Request.prototype.json;
  const json = spyOn(Request.prototype, "json").mockImplementation(async function (this: Request) {
    const result = await original.call(this);
    if (this.url.endsWith("/opencode-config")) { entered.resolve(); await body.promise; }
    return result;
  });
  cleanups.push(async () => { body.resolve(); json.mockRestore(); });
  const request = f.request("/workspace/ws/opencode-config", "POST", { scope: "global", content: "old" }).catch(() => null);
  await entered.promise;
  await f.server.stop();
  body.resolve();
  await request;
  expect(await fs.stat(globalMobileworkConfigPath(f.env.MOBILE_CODER_CONFIG_DIR)).then(() => true, () => false)).toBe(false);
});

test("旧身份在请求体读完前撤销时返回 409，不能进入文件写入组", async () => {
  const f = await fixture();
  let current = true;
  f.config.assertExecutionCurrent = () => { if (!current) throw new Error("旧身份"); };
  const entered = Promise.withResolvers<void>();
  const body = Promise.withResolvers<void>();
  const original = Request.prototype.json;
  const json = spyOn(Request.prototype, "json").mockImplementation(async function (this: Request) {
    const result = await original.call(this);
    if (this.url.endsWith("/opencode-config")) { entered.resolve(); await body.promise; }
    return result;
  });
  cleanups.push(async () => { body.resolve(); json.mockRestore(); });
  const request = f.request("/workspace/ws/opencode-config", "POST", { scope: "global", content: "old" });
  await entered.promise;
  current = false;
  body.resolve();
  const response = await request;
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ errorId: "executionIdentityStale", code: "MW101013001", causeCode: "execution_identity_stale", retryable: false, action: "REFRESH", traceId: expect.any(String) });
  expect(await fs.stat(globalMobileworkConfigPath(f.env.MOBILE_CODER_CONFIG_DIR)).then(() => true, () => false)).toBe(false);
});

test("已开始的配置文件组完整收尾，关闭等待它且路径不跟随进程环境变化", async () => {
  const f = await fixture();
  const target = globalMobileworkConfigPath(f.env.MOBILE_CODER_CONFIG_DIR);
  const entered = Promise.withResolvers<void>();
  const writing = Promise.withResolvers<void>();
  let current = true;
  f.config.assertExecutionCurrent = () => { if (!current) throw new Error("旧身份"); };
  const original = fs.writeFile;
  const write = spyOn(fs, "writeFile").mockImplementation(async (path, data, options) => {
    if (path === target) { entered.resolve(); await writing.promise; }
    return original(path, data, options);
  });
  cleanups.push(async () => { writing.resolve(); write.mockRestore(); });
  const request = f.request("/workspace/ws/opencode-config", "POST", { scope: "global", content: "original-account" }).catch(() => null);
  await entered.promise;
  current = false;
  let stopped = false;
  const close = Promise.resolve(f.server.stop()).then(() => { stopped = true; });
  await Promise.resolve();
  expect(stopped).toBe(false);
  writing.resolve();
  await Promise.all([request, close]);
  expect(await fs.readFile(target, "utf8")).toBe("original-account\n");
  const audit = await fs.readFile(join(f.env.MOBILEWORK_DATA_DIR, "audit", "ws.jsonl"), "utf8");
  expect(audit).toContain("config.global.write");
});

test("两台服务的专家元数据缓存与写入队列按固定账号路径隔离", async () => {
  const a = await fixture();
  const b = await fixture();
  expect((await a.request("/expert-meta", "POST", { agentId: "agent-A", assetId: "A", assetName: "A" })).status).toBe(200);
  expect((await b.request("/expert-meta", "POST", { agentId: "agent-B", assetId: "B", assetName: "B" })).status).toBe(200);
  const read = async (env: typeof a.env) => JSON.parse(await fs.readFile(join(env.MOBILEWORK_EXPERTS_DIR, "expert-meta.json"), "utf8"));
  expect(Object.keys((await read(a.env)).experts)).toEqual(["agent-A"]);
  expect(Object.keys((await read(b.env)).experts)).toEqual(["agent-B"]);
});

test("移动持久化和逆向移动同时失败，两条数据路径保持受保护，停止继续回滚", async () => {
  const f = await fixture();
  const original = fs.rename;
  const rename = spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to === f.configPath || (from === f.target && to === f.oldPath)) throw new Error("注入文件占用");
    if (from === f.oldPath && to === f.target) expect([...f.owners].sort()).toEqual([f.oldPath, f.target].sort());
    return original(from, to);
  });
  cleanups.push(async () => rename.mockRestore());
  const response = await f.request("/workspaces/ws/path", "PATCH", { newPath: f.target });
  expect(response.status).toBe(500);
  expect(f.config.workspaces[0].path).toBe(f.oldPath);
  expect(await fs.readFile(join(f.target, "user.txt"), "utf8")).toBe("用户文件");
  expect([...f.owners].sort()).toEqual([f.oldPath, f.target].sort());
  rename.mockRestore();
  await f.server.stop();
  expect(await fs.readFile(join(f.oldPath, "user.txt"), "utf8")).toBe("用户文件");
  expect([...f.owners]).toEqual([f.oldPath]);
});

test("部分复制及删除都失败时，残留目录保留属主和清理归属", async () => {
  const f = await fixture();
  const originalRename = fs.rename;
  const originalRm = fs.rm;
  const rename = spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (from === f.oldPath && to === f.target) throw Object.assign(new Error("跨卷"), { code: "EXDEV" });
    return originalRename(from, to);
  });
  const cp = spyOn(fs, "cp").mockImplementation(async (_from, to) => {
    await fs.mkdir(to, { recursive: true });
    await fs.writeFile(join(String(to), "partial.txt"), "未完成");
    throw new Error("复制失败");
  });
  const rm = spyOn(fs, "rm").mockImplementation(async (path, options) => {
    if (path === f.target) throw new Error("目标占用");
    return originalRm(path, options);
  });
  const restore = () => { rename.mockRestore(); cp.mockRestore(); rm.mockRestore(); };
  cleanups.push(async () => restore());
  const response = await f.request("/workspaces/ws/path", "PATCH", { newPath: f.target });
  expect(response.status).toBe(500);
  expect(await fs.readFile(join(f.oldPath, "user.txt"), "utf8")).toBe("用户文件");
  expect(await fs.readFile(join(f.target, "partial.txt"), "utf8")).toBe("未完成");
  expect(f.owners.has(f.target)).toBe(true);
  restore();
  await f.server.stop();
  expect(await fs.stat(f.target).then(() => true, () => false)).toBe(false);
  expect([...f.owners]).toEqual([f.oldPath]);
});

test("目录恢复后释放目标属主失败，不会让原目录失去保护", async () => {
  const f = await fixture();
  const original = fs.rename;
  const rename = spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to === f.configPath) throw new Error("提交失败");
    return original(from, to);
  });
  cleanups.push(async () => rename.mockRestore());
  const release = f.ownership.release;
  f.ownership.release = async (path) => {
    if (path === f.target) throw new Error("账本占用");
    await release(path);
  };
  const response = await f.request("/workspaces/ws/path", "PATCH", { newPath: f.target });
  expect(response.status).toBe(500);
  expect(await fs.readFile(join(f.oldPath, "user.txt"), "utf8")).toBe("用户文件");
  expect([...f.owners].sort()).toEqual([f.oldPath, f.target].sort());
  rename.mockRestore();
  f.ownership.release = release;
  await f.server.stop();
  expect([...f.owners]).toEqual([f.oldPath]);
});

test("删除后的禁止被动重建持久化，显式创建不会解除该规则", async () => {
  const f = await fixture();
  expect((await f.request("/workspaces/ws", "DELETE")).status).toBe(200);
  expect(await fs.readFile(join(f.oldPath, "user.txt"), "utf8")).toBe("用户文件");
  expect(JSON.parse(await fs.readFile(f.configPath, "utf8")).defaultWorkspaceBootstrap).toEqual({ state: "suppressed" });
  const skipped = await f.request("/workspaces/bootstrap", "POST", {});
  expect(await skipped.json()).toEqual({ outcome: "skipped", workspaceId: null, state: "suppressed" });
  expect((await f.request("/workspaces/local", "POST", { folderPath: f.target })).status).toBe(201);
  expect(JSON.parse(await fs.readFile(f.configPath, "utf8")).defaultWorkspaceBootstrap).toEqual({ state: "suppressed" });
  expect(f.config.workspaces).toHaveLength(1);
});

test("尚未完成的默认创建遇到已登记工作区，只提交完成状态而不要求根目录", async () => {
  const f = await fixture();
  f.config.defaultWorkspaceBootstrap = { state: "pending" };
  const response = await f.request("/workspaces/bootstrap", "POST", {});
  expect(await response.json()).toEqual({ outcome: "existing", workspaceId: "ws", state: "completed" });
  expect(f.config.workspaces).toHaveLength(1);
  expect(JSON.parse(await fs.readFile(f.configPath, "utf8")).defaultWorkspaceBootstrap).toEqual({ state: "completed" });
});
