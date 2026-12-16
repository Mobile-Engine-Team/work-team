import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 避免 C2 的 DB 读模型在本机真实 opencode.db 上劫持读路径（flag 在每次调用现读，
// 先于一进程内已缓存的读模型实例生效）。DB 读模型有专属测试。

import { startServer } from "./server.js";
import { withEngineInstanceDisposeEvents } from "./test-engine-instance-events.js";
import type { ServerConfig } from "./types.js";

/**
 * C4 e2e：reload 单飞（并发合并为一次真实 dispose）+ dispose 失败聚合
 * （子目录失败不中断、根失败整体失败）。
 */

type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

async function createWorkspaceRoot() {
  const root = await mkdtemp(join(tmpdir(), "openwork-engine-reload-"));
  roots.push(root);
  return root;
}

type FakeEngine = {
  baseUrl: string;
  disposeCalls: Array<string | null>;
};

function startFakeOpencode(options?: {
  disposeDelayMs?: number;
  shouldFailDispose?: (directory: string | null) => boolean;
}): FakeEngine {
  const disposeCalls: Array<string | null> = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    // 释放屏障要等 `server.instance.disposed` 事件，模拟引擎必须补发（真实 1.16.2 行为）。
    fetch: withEngineInstanceDisposeEvents(async (request) => {
      const url = new URL(request.url);
      if (request.method === "POST" && url.pathname === "/instance/dispose") {
        const directory = url.searchParams.get("directory");
        disposeCalls.push(directory);
        if (options?.disposeDelayMs) {
          await new Promise((resolve) => setTimeout(resolve, options.disposeDelayMs));
        }
        if (options?.shouldFailDispose?.(directory)) {
          return new Response("dispose boom", { status: 500 });
        }
        return Response.json({ ok: true });
      }
      if (url.pathname === "/session") return Response.json([]);
      return Response.json({});
    }),
  });
  stops.push(() => server.stop(true));
  return { baseUrl: `http://127.0.0.1:${server.port}`, disposeCalls };
}

async function startOpenworkServer(workspaceRoot: string, opencodeBaseUrl: string) {
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    corsOrigins: ["*"],
    workspaces: [{
      id: "ws_1",
      name: "Workspace",
      path: workspaceRoot,
      preset: "starter",
      workspaceType: "local",
      baseUrl: opencodeBaseUrl,
    }],
    authorizedRoots: [workspaceRoot],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = await startServer(config) as Served;
  stops.push(() => server.stop(true));
  return { base: `http://127.0.0.1:${server.port}`, token: config.token as string };
}

function auth(token: string) {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

async function markRootTouched(base: string, token: string): Promise<void> {
  // 经 /opencode 代理发一次真实请求，传输层才会把根目录标记为 touched
  // （touched 的目录才会进入 dispose 目标）。
  const response = await fetch(`${base}/workspace/ws_1/opencode/session`, { headers: auth(token) });
  expect(response.status).toBe(200);
}

async function postReload(base: string, token: string): Promise<Response> {
  return fetch(`${base}/workspace/ws_1/engine/reload?force=true`, {
    method: "POST",
    headers: auth(token),
    body: "{}",
  });
}

describe("engine reload single-flight + dispose 容错", () => {
  test("并发 reload 合并为一次真实 dispose（单飞）", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const engine = startFakeOpencode({ disposeDelayMs: 300 });
    const { base, token } = await startOpenworkServer(workspaceRoot, engine.baseUrl);
    await markRootTouched(base, token);

    const responses = await Promise.all([postReload(base, token), postReload(base, token), postReload(base, token)]);
    for (const response of responses) {
      expect(response.status).toBe(200);
      const body = await response.json() as { reloaded: boolean };
      expect(body.reloaded).toBe(true);
    }
    expect(engine.disposeCalls.length).toBe(1);
  });

  test("force 不被在飞的「没真重载」请求吞掉（前一个失败后照样真释放）", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    // 第一次 dispose 失败：那个非 force reload 最终 500（= 没有真重载），但它在飞期间
    // 恰好与用户的「立即终止并生效」撞上（deferred runner / 对账触发的补做很常见）。
    let failFirstDispose = true;
    const engine = startFakeOpencode({
      disposeDelayMs: 100,
      shouldFailDispose: () => {
        const fail = failFirstDispose;
        failFirstDispose = false;
        return fail;
      },
    });
    const { base, token } = await startOpenworkServer(workspaceRoot, engine.baseUrl);
    await markRootTouched(base, token);

    const doomed = fetch(`${base}/workspace/ws_1/engine/reload`, {
      method: "POST",
      headers: auth(token),
      body: "{}",
    });
    await new Promise((resolve) => setTimeout(resolve, 30));

    // 旧实现会直接复用那个在飞 Promise：force 跟着一起 500、一个实例都没真释放。
    const forced = await postReload(base, token);
    expect(engine.disposeCalls.length).toBe(2);
    expect(await forced.json()).toMatchObject({ reloaded: true });
    expect((await doomed).status).toBeGreaterThanOrEqual(500);
  });

  test("force 复用在飞的真重载结果，不重复释放实例", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const engine = startFakeOpencode({ disposeDelayMs: 150 });
    const { base, token } = await startOpenworkServer(workspaceRoot, engine.baseUrl);
    await markRootTouched(base, token);

    const running = fetch(`${base}/workspace/ws_1/engine/reload`, {
      method: "POST",
      headers: auth(token),
      body: "{}",
    });
    await new Promise((resolve) => setTimeout(resolve, 30));

    const forced = await postReload(base, token);
    expect(await forced.json()).toMatchObject({ reloaded: true });
    expect(await (await running).json()).toMatchObject({ reloaded: true });
    // 工作区空闲 → 非 force 那一次就是真重载；force 复用它，不再多释放一轮。
    expect(engine.disposeCalls.length).toBe(1);
  });

  test("reload 后 touched 解除：紧接着的第二次 reload 零 dispose（无再启动风暴回路）", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const engine = startFakeOpencode({});
    const { base, token } = await startOpenworkServer(workspaceRoot, engine.baseUrl);
    await markRootTouched(base, token);

    const first = await postReload(base, token);
    expect(first.status).toBe(200);
    expect(engine.disposeCalls.length).toBe(1);

    // dispose 成功即解除 touched——第二次 reload 无任何 dispose 目标；
    // activity 探测（touchedOnly）同样不会再把实例重新拉起。
    const second = await postReload(base, token);
    expect(second.status).toBe(200);
    expect(engine.disposeCalls.length).toBe(1);
  });

  test("根实例 dispose 失败 = 整体失败", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const engine = startFakeOpencode({ shouldFailDispose: () => true });
    const { base, token } = await startOpenworkServer(workspaceRoot, engine.baseUrl);
    await markRootTouched(base, token);

    const response = await postReload(base, token);
    expect(response.status).toBe(502);
  });

  test("会话子目录 dispose 失败不中断 reload（聚合告警、整体成功）", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const subdirId = "2026-09-04-10-17-18";
    // 映射一个会话子目录，并经 fanout 列表把它标记为 touched。
    await writeFile(
      join(workspaceRoot, ".mobilework-sessions.json"),
      JSON.stringify({ version: 1, sessions: { ses_test_subdir: subdirId }, pending: [] }),
    );
    const subdirAbsolute = join(workspaceRoot, subdirId);
    await mkdir(subdirAbsolute, { recursive: true });
    // 启动会收起空任务目录；保留真实产物，才能验证仍存在的子实例释放。
    await writeFile(join(subdirAbsolute, "产物.md"), "子目录重载回归产物\n");
    const engine = startFakeOpencode({
      shouldFailDispose: (directory) => directory !== null && directory.includes(subdirId),
    });
    const { base, token } = await startOpenworkServer(workspaceRoot, engine.baseUrl);
    // fanout 列表（测试环境无 opencode.db → 自动走 fanout）逐一 touch 根与子目录。
    const list = await fetch(`${base}/workspace/ws_1/sessions`, { headers: auth(token) });
    expect(list.status).toBe(200);

    const response = await postReload(base, token);
    expect(response.status).toBe(200);
    const body = await response.json() as { reloaded: boolean };
    expect(body.reloaded).toBe(true);
    // 根 + 子目录都被尝试过；子目录的失败没有中断整轮。
    expect(engine.disposeCalls.length).toBe(2);
    expect(engine.disposeCalls.some((dir) => dir !== null && dir.includes(subdirId))).toBe(true);
  });

  test("多个已触达子目录的释放不线性累加（重载耗时不被目录数放大）", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const subdirIds = [
      "2026-09-04-11-00-01",
      "2026-09-04-11-00-02",
      "2026-09-04-11-00-03",
      "2026-09-04-11-00-04",
      "2026-09-04-11-00-05",
      "2026-09-04-11-00-06",
    ];
    await writeFile(
      join(workspaceRoot, ".mobilework-sessions.json"),
      JSON.stringify({
        version: 1,
        sessions: Object.fromEntries(subdirIds.map((id, index) => [`ses_batch_${index}`, id])),
        pending: [],
      }),
    );
    for (const id of subdirIds) {
      await mkdir(join(workspaceRoot, id), { recursive: true });
      await writeFile(join(workspaceRoot, id, "产物.md"), "子目录并发重载回归产物\n");
    }

    const disposeDelayMs = 150;
    const engine = startFakeOpencode({ disposeDelayMs });
    const { base, token } = await startOpenworkServer(workspaceRoot, engine.baseUrl);
    const list = await fetch(`${base}/workspace/ws_1/sessions`, { headers: auth(token) });
    expect(list.status).toBe(200);

    const started = Date.now();
    const response = await postReload(base, token);
    const elapsed = Date.now() - started;
    expect(response.status).toBe(200);
    // 根 + 6 个子目录全部进入释放目标。
    expect(engine.disposeCalls.length).toBe(subdirIds.length + 1);

    // 每个目录的释放 = 响应 150ms + 事件（模拟引擎同步补发）。顺序执行约 7×150=1050ms；
    // 根单独先做、其余 6 个按并发上限 4 分 2 批，合计约 150 + 2×150 = 450ms。
    // 取 900ms 判定「没有随目录数线性累加」，同时对调度抖动留足余量。
    expect(elapsed).toBeLessThan(900);
  });
});
