import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer, runRecoveryCoordinatorForTest } from "./server.js";
import { runRecoveryKey } from "./run-recovery.js";
import { contextUsageStore, closeContextUsageStore } from "./context-usage-store.js";
import { SESSION_SUBDIR_MAP_FILE } from "./session-subdir-map.js";
import type { ServerConfig } from "./types.js";

/**
 * 会话删除的三项收口：
 * 1. 同一会话并发删除共享一次结果（不重复请求引擎、不产生无谓的 not-found 报错）；
 * 2. 删除成功后解绑 `sessionId → dirId` 映射，**只解绑**——目录与产物保留（是否随会话
 *    删除产物属产品决策），避免残留目录继续进入列表扇出与重载目标枚举；
 * 3. 已成功删除过的会话再删（错峰重删，例如 UI 与自动化各删一次）：直接返回成功，
 *    不再打引擎拿 not-found（那会被转成 502，前端弹窗不关、列表不刷新）。
 */


type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

async function fixture(deleteStatus = 200) {
  const root = await mkdtemp(join(tmpdir(), "openwork-session-delete-"));
  roots.push(root);
  const dirId = "2026-09-04-14-00-00";
  await mkdir(join(root, dirId), { recursive: true });
  writeFileSync(join(root, dirId, "outbox.txt"), "产物", "utf8");
  await writeFile(
    join(root, SESSION_SUBDIR_MAP_FILE),
    JSON.stringify({ version: 1, sessions: { ses_del: dirId }, pending: [] }),
  );

  const deleteCalls: string[] = [];
  const engine = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === "DELETE" && url.pathname.startsWith("/session/")) {
        deleteCalls.push(url.pathname);
        // 删除稍慢一点，让并发请求有重叠窗口。
        await new Promise((resolve) => setTimeout(resolve, 60));
        return Response.json({ ok: deleteStatus === 200 }, { status: deleteStatus });
      }
      return Response.json([]);
    },
  });
  stops.push(() => engine.stop(true));

  const config: ServerConfig = {
    configPath: join(root, "server.json"),
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    corsOrigins: ["*"],
    workspaces: [{
      id: "ws_1",
      name: "Workspace",
      path: root,
      preset: "starter",
      workspaceType: "local",
      baseUrl: `http://127.0.0.1:${engine.port}`,
    }],
    authorizedRoots: [root],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = await startServer(config) as Served;
  stops.push(() => server.stop(true));
  const usageStore = await contextUsageStore(config);
  stops.push(() => closeContextUsageStore(config));
  return { base: `http://127.0.0.1:${server.port}`, root, dirId, deleteCalls, usageStore, config };
}

const auth = { Authorization: "Bearer owt_test_token" };
const readMappings = async (root: string) =>
  JSON.parse(await readFile(join(root, SESSION_SUBDIR_MAP_FILE), "utf8")) as { sessions: Record<string, string> };

describe("会话删除", () => {
  test("引擎删除失败时保留已有上下文分类", async () => {
    const f = await fixture(500);
    const snapshot = { fingerprint: "hash", usage: { used: 100, capacity: 1000, source: "usage", messageId: "msg1", breakdown: [{ source: "skills", chars: 100, percent: 100 }] } };
    await f.usageStore.saveSnapshot("ses_del", snapshot);
    const response = await fetch(`${f.base}/workspace/ws_1/sessions/ses_del`, { method: "DELETE", headers: auth });
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(f.usageStore.isDeleted("ses_del")).toBe(false);
    expect(f.usageStore.read("ses_del")?.snapshot?.usage.used).toBe(100);
  });
  test("常规删除和代理删除均清除分类，迟到写入不能恢复", async () => {
    for (const endpoint of ["sessions/ses_del", "opencode/session/ses_del"]) {
      const f = await fixture();
      const observation = {
        counts: { system: 10, tools: 20, mcp: 0, skills: 30, messages: 40, other: 0 },
        overheadCounts: { system: 10, tools: 20, mcp: 0, skills: 30, messages: 0, other: 0 },
        baseBytes: 100, systemMessageCount: 1, messageId: "msg1", providerId: "p", modelId: "m", startedAt: 1,
      };
      await f.usageStore.saveObservation("ses_del", observation);
      const response = await fetch(`${f.base}/workspace/ws_1/${endpoint}`, { method: "DELETE", headers: auth });
      expect(response.status).toBe(200);
      expect(f.usageStore.read("ses_del")).toBeNull();
      expect(f.usageStore.isDeleted("ses_del")).toBe(true);
      await f.usageStore.saveObservation("ses_del", { ...observation, startedAt: 2 });
      expect(f.usageStore.read("ses_del")).toBeNull();
    }
  });
  test("并发删除同一会话：只请求引擎一次，两次都返回成功", async () => {
    const f = await fixture();
    const responses = await Promise.all([
      fetch(`${f.base}/workspace/ws_1/sessions/ses_del`, { method: "DELETE", headers: auth }),
      fetch(`${f.base}/workspace/ws_1/sessions/ses_del`, { method: "DELETE", headers: auth }),
      fetch(`${f.base}/workspace/ws_1/sessions/ses_del`, { method: "DELETE", headers: auth }),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true });
    }
    expect(f.deleteCalls).toEqual(["/session/ses_del"]);
  });

  test("删除成功后解绑映射，但保留目录与产物", async () => {
    const f = await fixture();
    expect((await readMappings(f.root)).sessions.ses_del).toBe(f.dirId);

    const response = await fetch(`${f.base}/workspace/ws_1/sessions/ses_del`, { method: "DELETE", headers: auth });
    expect(response.status).toBe(200);
    expect((await readMappings(f.root)).sessions.ses_del).toBeUndefined();
    // 只解绑：目录与产物保留。
    expect(existsSync(join(f.root, f.dirId))).toBe(true);
    expect(existsSync(join(f.root, f.dirId, "outbox.txt"))).toBe(true);
  });

  test.each([200, 500])("两条删除入口按删除结果收尾 run 台账（引擎 %s）", async (deleteStatus) => {
    for (const endpoint of ["sessions/ses_del", "opencode/session/ses_del"]) {
      const f = await fixture(deleteStatus);
      const coordinator = runRecoveryCoordinatorForTest(f.config);
      if (!coordinator) throw new Error("run recovery coordinator not initialized");
      const context = { workspaceId: "ws_1", sessionId: "ses_del", messageId: "msg_1" };
      // 受理时快照可信；删除后引擎只能给出失败/空快照（trustworthy:false），
      // `hasActiveRuns` 会一直算活跃。
      let sessionDeleted = false;
      await coordinator.run({
        key: runRecoveryKey(context),
        context,
        inspect: async () => {
          if (sessionDeleted) throw new Error("Session not found");
          return {
            trustworthy: true,
            messageExists: false,
            messageCompleted: false,
            assistantStarted: false,
            assistantCompleted: false,
            assistantErrored: false,
            assistantProducedOutput: false,
            interruptedTool: false,
            incompleteAssistant: false,
            activeTool: false,
            sessionStatus: "idle" as const,
            pendingPermission: false,
            pendingQuestion: false,
          };
        },
        send: async () => new Response(null, { status: 204 }),
      });
      sessionDeleted = deleteStatus === 200;
      expect(await coordinator.hasActiveRuns(new Set(["ws_1"]))).toBe(true);

      const response = await fetch(`${f.base}/workspace/ws_1/${endpoint}`, { method: "DELETE", headers: auth });
      expect(response.ok).toBe(deleteStatus === 200);
      // 删除成功结束恢复；删除失败保留原运行，不把失败误记为终止。
      expect(await coordinator.hasActiveRuns(new Set(["ws_1"]))).toBe(deleteStatus !== 200);
    }
  });

  test("错峰重删同一会话：第二次直接成功且不再打引擎", async () => {
    const f = await fixture();

    const first = await fetch(`${f.base}/workspace/ws_1/sessions/ses_del`, { method: "DELETE", headers: auth });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });
    // 等单飞条目 settle 并清掉，确保走的是「已删记忆」而不是并发共享。
    await new Promise((resolve) => setTimeout(resolve, 20));

    const second = await fetch(`${f.base}/workspace/ws_1/sessions/ses_del`, { method: "DELETE", headers: auth });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: true, deduplicated: true });
    expect(f.deleteCalls).toEqual(["/session/ses_del"]);
  });

  test("删除失败不写记忆：重试仍会真正打引擎", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-session-delete-retry-"));
    roots.push(root);
    await writeFile(
      join(root, SESSION_SUBDIR_MAP_FILE),
      JSON.stringify({ version: 1, sessions: { ses_del: "2026-09-04-16-00-00" }, pending: [] }),
    );
    let attempts = 0;
    const engine = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        const url = new URL(request.url);
        if (request.method === "DELETE" && url.pathname.startsWith("/session/")) {
          attempts += 1;
          return attempts === 1 ? new Response("boom", { status: 500 }) : Response.json({ ok: true });
        }
        return Response.json([]);
      },
    });
    stops.push(() => engine.stop(true));
    const config: ServerConfig = {
      host: "127.0.0.1",
      port: 0,
      token: "owt_test_token",
      hostToken: "owt_host_token",
      corsOrigins: ["*"],
      workspaces: [{
        id: "ws_retry",
        name: "Workspace",
        path: root,
        preset: "starter",
        workspaceType: "local",
        baseUrl: `http://127.0.0.1:${engine.port}`,
      }],
      authorizedRoots: [root],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "cli",
      hostTokenSource: "cli",
      logFormat: "pretty",
      logRequests: false,
    };
    const server = await startServer(config) as Served;
    stops.push(() => server.stop(true));
    const base = `http://127.0.0.1:${server.port}`;

    const failed = await fetch(`${base}/workspace/ws_retry/sessions/ses_del`, { method: "DELETE", headers: auth });
    expect(failed.status).toBeGreaterThanOrEqual(500);
    const retried = await fetch(`${base}/workspace/ws_retry/sessions/ses_del`, { method: "DELETE", headers: auth });
    expect(retried.status).toBe(200);
    expect(await retried.json()).toEqual({ ok: true });
    expect(attempts).toBe(2);
  });

  test("删除失败（引擎 500）：映射保持不动，映射文件不被写坏", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-session-delete-fail-"));
    roots.push(root);
    const dirId = "2026-09-04-15-00-00";
    await mkdir(join(root, dirId), { recursive: true });
    await writeFile(
      join(root, SESSION_SUBDIR_MAP_FILE),
      JSON.stringify({ version: 1, sessions: { ses_del: dirId }, pending: [] }),
    );
    const engine = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        const url = new URL(request.url);
        if (request.method === "DELETE" && url.pathname.startsWith("/session/")) {
          return new Response("boom", { status: 500 });
        }
        return Response.json([]);
      },
    });
    stops.push(() => engine.stop(true));
    const config: ServerConfig = {
      host: "127.0.0.1",
      port: 0,
      token: "owt_test_token",
      hostToken: "owt_host_token",
      corsOrigins: ["*"],
      workspaces: [{
        id: "ws_1",
        name: "Workspace",
        path: root,
        preset: "starter",
        workspaceType: "local",
        baseUrl: `http://127.0.0.1:${engine.port}`,
      }],
      authorizedRoots: [root],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "cli",
      hostTokenSource: "cli",
      logFormat: "pretty",
      logRequests: false,
    };
    const server = await startServer(config) as Served;
    stops.push(() => server.stop(true));

    const response = await fetch(`http://127.0.0.1:${server.port}/workspace/ws_1/sessions/ses_del`, {
      method: "DELETE",
      headers: auth,
    });
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect((await readMappings(root)).sessions.ses_del).toBe(dirId);
  });
});
