import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createInstancePreparation, type InstancePreparation } from "./instance-preparation.js";
import { initializeOpencodeInstanceAndWait } from "./opencode-instance-initialize.js";
import { startServer } from "./server.js";
import { withEngineInstanceDisposeEvents } from "./test-engine-instance-events.js";
import { resetTouchedOpencodeDirectories } from "./opencode-touched-directories.js";
import type { ServerConfig } from "./types.js";

/**
 * 代理接入实例准备协调器：受管本地工作区的上游发送先经协调器——同一目录单飞合并，
 * 不再出现「多个页面各自把同一个冷目录初始化一遍」。协调器缺省、受理失败、初始化失败
 * 一律放行原请求（fail-open），不新增失败面。
 */


type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
  resetTouchedOpencodeDirectories();
});

function startMockEngine(options: { pathStatus?: number; pathDelayMs?: number; pathGate?: Promise<void> } = {}) {
  const requests: Array<{ method: string; pathname: string; directory: string | null; directoryHeader: string | null }> = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    // 释放屏障要等确切目录的 disposed 事件，模拟引擎按真实 1.16.2 补发。
    fetch: withEngineInstanceDisposeEvents(async (request) => {
      const url = new URL(request.url);
      requests.push({
        method: request.method,
        pathname: url.pathname,
        directory: url.searchParams.get("directory") ?? request.headers.get("x-opencode-directory"),
        directoryHeader: request.headers.get("x-opencode-directory"),
      });
      if (url.pathname === "/path") {
        if (options.pathGate) await options.pathGate;
        if (options.pathDelayMs) await new Promise((resolve) => setTimeout(resolve, options.pathDelayMs));
        if (options.pathStatus && options.pathStatus >= 400) {
          return new Response("path boom", { status: options.pathStatus });
        }
        return Response.json({ directory: url.searchParams.get("directory") });
      }
      return Response.json([]);
    }),
  });
  stops.push(() => server.stop(true));
  return { baseUrl: `http://127.0.0.1:${server.port}`, requests };
}

function createCoordinator(engineBaseUrl: string): InstancePreparation {
  return createInstancePreparation({
    engineGeneration: () => 1,
    realpath: async (directory) => directory,
    initialize: (target, signal) =>
      initializeOpencodeInstanceAndWait({
        baseUrl: engineBaseUrl,
        directory: target.directory,
        headers: target.authHeader ? { Authorization: target.authHeader } : {},
        signal,
      }),
  });
}

async function fixture(input: { workspaceType?: "local" | "remote"; withCoordinator?: boolean; pathStatus?: number; pathDelayMs?: number; pathGate?: Promise<void>; workspaceSubdirectory?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), "instance-preparation-proxy-"));
  roots.push(root);
  // 工作区路径可以带非 ASCII 目录名（现场：Linux 数据盘 `数据盘1/2、mobilework`）。真实盘上
  // 这种路径必须建出来，否则 realpath/引擎目录比较会走另一条分支。
  const workspacePath = input.workspaceSubdirectory ? join(root, input.workspaceSubdirectory) : root;
  if (input.workspaceSubdirectory) await mkdir(workspacePath, { recursive: true });
  const engine = startMockEngine({
    ...(input.pathStatus ? { pathStatus: input.pathStatus } : {}),
    ...(input.pathDelayMs ? { pathDelayMs: input.pathDelayMs } : {}),
    ...(input.pathGate ? { pathGate: input.pathGate } : {}),
  });
  const workspaceType = input.workspaceType ?? "local";
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    corsOrigins: ["*"],
    workspaces: [{
      id: "ws_1",
      name: "Workspace",
      path: workspacePath,
      preset: "starter",
      workspaceType,
      baseUrl: engine.baseUrl,
    }],
    authorizedRoots: [root],
    readOnly: true,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const coordinator = input.withCoordinator === false ? undefined : createCoordinator(engine.baseUrl);
  const server = await startServer(config, coordinator ? { instancePreparation: coordinator } : {}) as Served;
  stops.push(async () => {
    await coordinator?.dispose();
    await server.stop(true);
  });
  return { base: `http://127.0.0.1:${server.port}`, engine, workspaceRoot: workspacePath };
}

const auth = { Authorization: "Bearer owt_test_token" };

describe("代理接入实例准备协调器", () => {
  test("非 ASCII 工作区路径：真实 HTTP 代理链路里 /path 也能初始化（回归：ByteString 头值）", async () => {
    // 现场（2026-09-28）：`/media/Admin/数据盘1/2、mobilework/zidonghua` 的目录头原样进 fetch
    // ⇒ 构造 Headers 抛 TypeError ⇒ 初始化失败、技能永不生效。这里让真实 HTTP 服务端 + 真实
    // HTTP 客户端跑完代理链路（touched/归属/协调器/引擎请求），断言引擎确实收到了这次 /path。
    const f = await fixture({ workspaceSubdirectory: "数据盘1/2、mobilework/zidonghua" });
    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session`, { headers: auth });
    expect(response.status).toBe(200);
    const pathRequests = f.engine.requests.filter((request) => request.pathname === "/path");
    expect(pathRequests.length).toBe(1);
    expect(pathRequests[0]?.directory).toBe(f.workspaceRoot);
    expect(pathRequests[0]?.directoryHeader).toBe(encodeURIComponent(f.workspaceRoot));
  });

  test("并发请求同一冷目录只初始化一次（单飞），请求本身全部转发", async () => {
    const f = await fixture({ pathDelayMs: 40 });
    const responses = await Promise.all([1, 2, 3].map(() =>
      fetch(`${f.base}/workspace/ws_1/opencode/session`, { headers: auth }),
    ));
    for (const response of responses) expect(response.status).toBe(200);
    expect(f.engine.requests.filter((request) => request.pathname === "/path").length).toBe(1);
    expect(f.engine.requests.filter((request) => request.pathname === "/session").length).toBe(3);
  });

  test("目录已就绪后的后续请求不再打 /path", async () => {
    const f = await fixture();
    await fetch(`${f.base}/workspace/ws_1/opencode/session`, { headers: auth });
    await fetch(`${f.base}/workspace/ws_1/opencode/config`, { headers: auth });
    expect(f.engine.requests.filter((request) => request.pathname === "/path").length).toBe(1);
    expect(f.engine.requests.filter((request) => request.pathname === "/config").length).toBe(1);
  });

  test("初始化失败按原路径转发（fail-open）：请求照常成功", async () => {
    const f = await fixture({ pathStatus: 500 });
    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session`, { headers: auth });
    expect(response.status).toBe(200);
    expect(f.engine.requests.filter((request) => request.pathname === "/path").length).toBe(1);
    expect(f.engine.requests.filter((request) => request.pathname === "/session").length).toBe(1);
  });

  test("远端工作区不经协调器：零 /path 请求", async () => {
    const f = await fixture({ workspaceType: "remote" });
    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session`, { headers: auth });
    expect(response.status).toBe(200);
    expect(f.engine.requests.filter((request) => request.pathname === "/path").length).toBe(0);
  });

  test("未注入协调器时代理行为与引入前一致：零 /path 请求", async () => {
    const f = await fixture({ withCoordinator: false });
    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session`, { headers: auth });
    expect(response.status).toBe(200);
    expect(f.engine.requests.filter((request) => request.pathname === "/path").length).toBe(0);
  });

});

describe("重载与初始化互斥（协调器在场）", () => {
  test("重载等该目录初始化收尾后才释放，期间的新请求不会重新初始化", async () => {
    let releasePath = () => {};
    const pathGate = new Promise<void>((resolve) => { releasePath = resolve; });
    const f = await fixture({ pathGate });

    // 冷目录上的第一个请求：协调器受理并开始初始化（/path 被闸住）。
    const coldRequest = fetch(`${f.base}/workspace/ws_1/opencode/session`, { headers: auth });
    while (!f.engine.requests.some((request) => request.pathname === "/path")) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const reload = fetch(`${f.base}/workspace/ws_1/engine/reload?force=true`, { method: "POST", headers: auth, body: "{}" });
    await new Promise((resolve) => setTimeout(resolve, 60));
    // 初始化还没结束：释放请求不得发出。
    expect(f.engine.requests.some((request) => request.pathname === "/instance/dispose")).toBe(false);

    releasePath();
    expect((await coldRequest).status).toBe(200);
    expect((await reload).status).toBe(200);
    const order = f.engine.requests.map((request) => request.pathname).filter((pathname) => pathname === "/path" || pathname === "/instance/dispose");
    expect(order).toEqual(["/path", "/instance/dispose"]);
  });
});

describe("目标目录归属与租约目录", () => {
  test("客户端指定的越界目录：403，且不触达引擎", async () => {
    const f = await fixture();
    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session?directory=${encodeURIComponent("/etc")}`, { headers: auth });
    expect(response.status).toBe(403);
    expect(f.engine.requests).toEqual([]);
  });

  test("租约按引擎实际目标目录取（客户端指定的会话子目录），不漏真正在用的实例", async () => {
    const f = await fixture();
    const workspaceRoot = f.workspaceRoot;
    const subdir = join(workspaceRoot, "2026-09-04-12-00-00");
    await mkdir(subdir, { recursive: true });
    await writeFile(
      join(workspaceRoot, ".mobilework-sessions.json"),
      JSON.stringify({ version: 1, sessions: {}, pending: [] }),
    );
    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session?directory=${encodeURIComponent(subdir)}`, {
      headers: auth,
    });
    expect(response.status).toBe(200);
    const pathRequests = f.engine.requests.filter((request) => request.pathname === "/path");
    expect(pathRequests.length).toBe(1);
    expect(pathRequests[0].directory).toBe(subdir);
  });
});

describe("/status 的实例准备诊断（验收用）", () => {
  type StatusBody = { instancePreparation: null | { engineGeneration: number | null; counts: { initialized: number; failed: number; disposed: number; skippedDispose: number; entries: number; warming: number }; entries: Array<{ directory: string; state: string }> } };

  test("冷读零初始化：只有 /status 时计数为 0；一次目录请求后 initialized = 1", async () => {
    const f = await fixture();
    const before = await (await fetch(`${f.base}/status`, { headers: auth })).json() as StatusBody;
    expect(before.instancePreparation?.engineGeneration).toBe(1);
    expect(before.instancePreparation?.counts).toMatchObject({ initialized: 0, failed: 0, disposed: 0, skippedDispose: 0, entries: 0, warming: 0 });

    await fetch(`${f.base}/workspace/ws_1/opencode/session`, { headers: auth });
    const after = await (await fetch(`${f.base}/status`, { headers: auth })).json() as StatusBody;
    expect(after.instancePreparation?.counts.initialized).toBe(1);
    expect(after.instancePreparation?.entries.length).toBe(1);
    expect(after.instancePreparation?.entries[0]?.state).toBe("ready");
  });

  test("初始化失败计数与 state=failed；重载后 disposed 计数增加", async () => {
    const f = await fixture({ pathStatus: 500 });
    await fetch(`${f.base}/workspace/ws_1/opencode/session`, { headers: auth });
    const failed = await (await fetch(`${f.base}/status`, { headers: auth })).json() as StatusBody;
    expect(failed.instancePreparation?.counts.failed).toBe(1);
    expect(failed.instancePreparation?.entries[0]?.state).toBe("failed");

    // 该目录从未成功初始化（attempted 仍为 true，因为真的请求过引擎）→ 释放会被执行。
    const reload = await fetch(`${f.base}/workspace/ws_1/engine/reload?force=true`, { method: "POST", headers: auth, body: "{}" });
    expect(reload.status).toBe(200);
    const after = await (await fetch(`${f.base}/status`, { headers: auth })).json() as StatusBody;
    expect(after.instancePreparation?.counts.disposed).toBe(1);
  });

  test("未注入协调器：字段为 null（对既有部署向后兼容）", async () => {
    const f = await fixture({ withCoordinator: false });
    const body = await (await fetch(`${f.base}/status`, { headers: auth })).json() as StatusBody;
    expect(body.instancePreparation).toBeNull();
  });
});
