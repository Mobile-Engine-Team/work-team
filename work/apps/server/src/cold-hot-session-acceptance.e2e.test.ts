import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createInstancePreparation, type InstancePreparation } from "./instance-preparation.js";
import { initializeOpencodeInstanceAndWait } from "./opencode-instance-initialize.js";
import { startServer } from "./server.js";
import {
  hasOpencodeDirectoryBeenTouched,
  resetTouchedOpencodeDirectories,
} from "./opencode-touched-directories.js";
import { withEngineInstanceDisposeEvents } from "./test-engine-instance-events.js";
import { TokenService } from "./tokens.js";
import type { ServerConfig } from "./types.js";

/**
 * 冷热会话端到端验收（把 11 片的交互串成一条链路回归）：打开页面不唤醒冷目录 → 首次真实请求
 * 只初始化一次 → 并发请求合并 → 重载等到确切目录释放完成 → 重载后的请求重新初始化（不复用
 * 正在清理的旧实例）→ 多目录释放不线性累加 → 越界目录 403 → /status 计数与事实一致。
 *
 * 与各片单测的分工：单测钉住各自机制，本文件钉住**机制之间的交互**（历史上出问题的地方）。
 */


type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];
const priorTokenStore = process.env.MOBILEWORK_TOKEN_STORE;

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
  resetTouchedOpencodeDirectories();
  if (priorTokenStore === undefined) delete process.env.MOBILEWORK_TOKEN_STORE;
  else process.env.MOBILEWORK_TOKEN_STORE = priorTokenStore;
});

type EngineRequest = { method: string; pathname: string; directory: string | null };

function startEngine(options: {
  pathDelayMs?: number;
  statusMap?: Record<string, { type: string }>;
  /** 无目录应答（/permission|question/:id/reply）按目标目录回的状态码；缺省 200。 */
  replyStatus?: (directory: string | null) => number;
  /** `/path`（协调器的初始化探针）返回的状态码；≥400 用来造「初始化持续失败 ⇒ fail-open」。 */
  pathStatus?: number;
} = {}) {
  const requests: EngineRequest[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: withEngineInstanceDisposeEvents(async (request) => {
      const url = new URL(request.url);
      requests.push({
        method: request.method,
        pathname: url.pathname,
        directory: url.searchParams.get("directory") ?? request.headers.get("x-opencode-directory"),
      });
      if (url.pathname === "/session/status") {
        return Response.json(options.statusMap ?? {});
      }
      if (url.pathname === "/path") {
        if (options.pathDelayMs) await new Promise((resolve) => setTimeout(resolve, options.pathDelayMs));
        if (options.pathStatus && options.pathStatus >= 400) {
          return Response.json({ error: "path probe failed" }, { status: options.pathStatus });
        }
        return Response.json({ directory: url.searchParams.get("directory") });
      }
      if (url.pathname === "/instance/dispose") return Response.json({ ok: true });
      if (/^\/(permission|question)\/[^/]+\/reply$/.test(url.pathname)) {
        const directory = url.searchParams.get("directory") ?? request.headers.get("x-opencode-directory");
        const status = options.replyStatus?.(directory) ?? 200;
        // 与引擎同形状的 not-found：只有这个 404 才让扇出去试下一个目录。
        if (status === 404) {
          return Response.json({ _tag: "PermissionNotFoundError", requestID: "prm_1" }, { status: 404 });
        }
        return Response.json(true, { status });
      }
      return Response.json([]);
    }, { disposedDelayMs: options.pathDelayMs ?? 0 }),
  });
  stops.push(() => server.stop(true));
  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    requests,
    count: (pathname: string) => requests.filter((request) => request.pathname === pathname).length,
  };
}

async function fixture(options: {
  pathDelayMs?: number;
  sessionIds?: string[];
  statusMap?: Record<string, { type: string }>;
  replyStatus?: (directory: string | null) => number;
  pathStatus?: number;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "cold-hot-acceptance-"));
  roots.push(root);
  const engine = startEngine({
    ...(options.pathDelayMs ? { pathDelayMs: options.pathDelayMs } : {}),
    ...(options.statusMap ? { statusMap: options.statusMap } : {}),
    ...(options.replyStatus ? { replyStatus: options.replyStatus } : {}),
    ...(options.pathStatus ? { pathStatus: options.pathStatus } : {}),
  });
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
  const preparation: InstancePreparation = createInstancePreparation({
    engineGeneration: () => 1,
    realpath: async (directory) => directory,
    initialize: (target, signal) =>
      initializeOpencodeInstanceAndWait({
        baseUrl: engine.baseUrl,
        directory: target.directory,
        headers: target.authHeader ? { Authorization: target.authHeader } : {},
        signal,
      }),
  });
  // 令牌库落在本用例的临时目录里：owner token 只写这个临时库，不能污染开发机的配置目录。
  // 直接经 TokenService 签发（而不是 POST /tokens）：本套件的工作区是 readOnly，token 管理路由
  // 会被 ensureWritable 拒绝，而 owner 档位与只读工作区无关。
  process.env.MOBILEWORK_TOKEN_STORE = join(root, "tokens.json");
  const ownerToken = (await new TokenService(config).create("owner", { label: "cold-hot acceptance" })).token;
  const server = await startServer(config, { instancePreparation: preparation }) as Served;
  stops.push(async () => {
    await preparation.dispose();
    await server.stop(true);
  });
  const base = `http://127.0.0.1:${server.port}`;
  return { base, engine, root, preparation, ownerToken };
}

const auth = { Authorization: "Bearer owt_test_token" };

async function diagnostics(base: string) {
  const body = await (await fetch(`${base}/status`, { headers: auth })).json() as {
    instancePreparation: null | {
      engineGeneration: number | null;
      counts: { initialized: number; failed: number; disposed: number; skippedDispose: number; entries: number; warming: number; background: number };
      entries: Array<{ directory: string; state: string }>;
    };
  };
  return body.instancePreparation;
}

/**
 * 造一个「会话子目录」并让**协调器**持有它的就绪事实（等价于该会话此前已被真实使用过），
 * 但不经过代理、因此不标记工作区根触达。无目录应答的候选集合正是按协调器就绪事实选的
 * （见 server.ts 的 prepared），所以这是让子目录成为候选的最直接方式。
 */
async function prepareSessionSubdirectory(
  f: Awaited<ReturnType<typeof fixture>>,
  subdirId: string,
  sessionId = "ses_1",
): Promise<string> {
  const subdir = join(f.root, subdirId);
  await mkdir(subdir, { recursive: true });
  await writeFile(
    join(f.root, ".mobilework-sessions.json"),
    JSON.stringify({ version: 1, sessions: { [sessionId]: subdirId }, pending: [] }),
  );
  const lease = await f.preparation.acquire(
    { connectionId: f.engine.baseUrl, authHeader: null, directory: subdir },
    { priority: "execution" },
  );
  await lease.ready;
  lease.release();
  return subdir;
}

const replyDirectories = (requests: readonly EngineRequest[], from: number) =>
  requests.slice(from)
    .filter((request) => /\/reply$/.test(request.pathname))
    .map((request) => request.directory);

describe("冷热会话端到端验收", () => {
  test("冷读不唤醒 → 首次请求只初始化一次 → 重载等释放完成 → 重载后重新初始化", async () => {
    const f = await fixture({ pathDelayMs: 40 });

    // 1) 冷目录上的只读轮询：直接按协议形状应答，零引擎请求、零初始化。
    for (const pathname of ["/mcp", "/permission", "/question"]) {
      const response = await fetch(`${f.base}/workspace/ws_1/opencode${pathname}`, { headers: auth });
      expect(await response.json()).toEqual(pathname === "/mcp" ? {} : []);
    }
    expect(f.engine.requests).toEqual([]);
    expect((await diagnostics(f.base))?.counts).toMatchObject({ initialized: 0, entries: 0 });

    // 2) 首次真实请求：只初始化一次，随后请求复用同一实例（不再打 /path）。
    await fetch(`${f.base}/workspace/ws_1/opencode/session`, { headers: auth });
    expect(f.engine.count("/path")).toBe(1);
    await fetch(`${f.base}/workspace/ws_1/opencode/session`, { headers: auth });
    expect(f.engine.count("/path")).toBe(1);
    expect((await diagnostics(f.base))?.counts).toMatchObject({ initialized: 1, entries: 1, warming: 0 });
    expect((await diagnostics(f.base))?.entries[0]).toMatchObject({ state: "ready", directory: f.root });

    // 3) 并发请求在同一个冷目录上仍然只初始化一次（单飞）。
    const concurrent = await fixture({ pathDelayMs: 30 });
    await Promise.all([1, 2, 3, 4].map(() => fetch(`${concurrent.base}/workspace/ws_1/opencode/session`, { headers: auth })));
    expect(concurrent.engine.count("/path")).toBe(1);
    expect(concurrent.engine.count("/session")).toBe(4);

    // 4) 重载：等到确切目录的 disposed 事件才返回；计数与事实一致。
    const reload = await fetch(`${f.base}/workspace/ws_1/engine/reload?force=true`, {
      method: "POST",
      headers: auth,
      body: "{}",
    });
    expect(reload.status).toBe(200);
    // 重载前只有一次 /path（第二次请求复用已就绪实例），释放必须排在它之后。
    const order = f.engine.requests.map((request) => request.pathname).filter((pathname) => pathname === "/path" || pathname === "/instance/dispose");
    expect(order).toEqual(["/path", "/instance/dispose"]);
    expect((await diagnostics(f.base))?.counts).toMatchObject({ initialized: 1, disposed: 1, entries: 0 });

    // 5) 重载后的请求重新初始化（不复用正在清理/已清理的旧实例）。
    await fetch(`${f.base}/workspace/ws_1/opencode/session`, { headers: auth });
    expect(f.engine.count("/path")).toBe(2);
    expect((await diagnostics(f.base))?.counts).toMatchObject({ initialized: 2, disposed: 1, entries: 1 });
  });

  test("多目录释放不线性累加，且越界目录被拒绝", async () => {
    const subdirIds = ["2026-09-04-13-00-01", "2026-09-04-13-00-02", "2026-09-04-13-00-03", "2026-09-04-13-00-04", "2026-09-04-13-00-05", "2026-09-04-13-00-06"];
    const f = await fixture({ pathDelayMs: 100 });
    await writeFile(
      join(f.root, ".mobilework-sessions.json"),
      JSON.stringify({ version: 1, sessions: Object.fromEntries(subdirIds.map((id, index) => [`ses_${index}`, id])), pending: [] }),
    );
    for (const id of subdirIds) await mkdir(join(f.root, id), { recursive: true });
    // fanout 列表（诊断回退模式）经服务端内部引擎客户端把根与 6 个子目录标记为 touched，
    // 并把它们各自初始化——这条路径不经代理，所以协调器不认识它们（entries 为空）。
    // 重载仍必须释放这些目录（否则旧配置实例会在重载后继续服务）。
    expect((await fetch(`${f.base}/workspace/ws_1/sessions`, { headers: auth })).status).toBe(200);
    expect((await diagnostics(f.base))?.counts.entries).toBe(0);

    const started = Date.now();
    const reload = await fetch(`${f.base}/workspace/ws_1/engine/reload?force=true`, { method: "POST", headers: auth, body: "{}" });
    const elapsed = Date.now() - started;
    expect(reload.status).toBe(200);
    // 单目录 = 响应 100ms + 事件 100ms；顺序执行约 7×200=1400ms，根先做 + 其余按上限 4 并行约 600ms。
    expect(elapsed).toBeLessThan(1200);
    // 根 + 6 个子目录都被释放（协调器不认识它们，按旧行为照旧释放）。
    expect(f.engine.count("/instance/dispose")).toBe(subdirIds.length + 1);
    expect((await diagnostics(f.base))?.counts).toMatchObject({ disposed: subdirIds.length + 1, entries: 0 });

    // 越界目录：403 且不触达引擎（不得返回冷应答的空结果）。
    const before = f.engine.requests.length;
    const forbidden = await fetch(`${f.base}/workspace/ws_1/opencode/mcp?directory=${encodeURIComponent("/etc")}`, { headers: auth });
    expect(forbidden.status).toBe(403);
    expect(f.engine.requests.length).toBe(before);
  });
});

describe("挂载路径前缀的判定（回归：分类必须用归一化路径）", () => {
  test("裸 /opencode 挂载同样冷应答；/global/health 转发但不标记目录触达", async () => {
    const f = await fixture();

    // 裸挂载（桌面预热与探活走这条）：冷读仍按协议形状应答，零引擎请求。
    const cold = await fetch(`${f.base}/opencode/mcp`, { headers: auth });
    expect(await cold.json()).toEqual({});
    expect(f.engine.requests).toEqual([]);

    // /global/health 必须真实打到引擎（引擎挂了不能误判就绪），但不建实例、不标记触达。
    const health = await fetch(`${f.base}/opencode/global/health`, { headers: auth });
    expect(health.status).toBe(200);
    expect(f.engine.count("/global/health")).toBe(1);

    // 因此紧随其后的冷读仍然是冷应答（若 health 被误标记为触达，这里就会转发给引擎）。
    const stillCold = await fetch(`${f.base}/opencode/permission`, { headers: auth });
    expect(await stillCold.json()).toEqual([]);
    expect(f.engine.count("/mcp")).toBe(0);
    expect(f.engine.count("/permission")).toBe(0);

    // 带工作区前缀的挂载（渲染层走这条）同样冷应答。
    const mounted = await fetch(`${f.base}/workspace/ws_1/opencode/question`, { headers: auth });
    expect(await mounted.json()).toEqual([]);
    expect(f.engine.count("/question")).toBe(0);
    expect((await diagnostics(f.base))?.counts).toMatchObject({ initialized: 0, entries: 0 });
  });
});

describe("冷工作区上的重载/激活预检（回归：busy 预检不得唤醒冷目录）", () => {
  test("冷工作区不带 force 的重载：busy 预检与释放目标都为空 → 零引擎请求、零初始化", async () => {
    const f = await fixture();

    // 不带 force：先走 busy 预检（活动读只扫 touched 目录），再走释放目标枚举（同样只认 touched）。
    // 冷目录两次都会被跳过——查询它只是为了决定能否 dispose 旧实例，而冷目录没有实例。
    const response = await fetch(`${f.base}/workspace/ws_1/engine/reload`, { method: "POST", headers: auth, body: "{}" });
    expect(response.status).toBe(200);
    // 未 deferred 时响应不带 deferred 字段（只有 deferred:true 才带）。
    expect(await response.json()).toMatchObject({ ok: true, reloaded: true });
    expect(f.engine.requests).toEqual([]);
    expect((await diagnostics(f.base))?.counts).toMatchObject({ initialized: 0, entries: 0, disposed: 0, skippedDispose: 0 });
  });

  test("先热起来再重载：busy 预检与释放都按 touched 目录进行", async () => {
    const f = await fixture();
    await fetch(`${f.base}/workspace/ws_1/opencode/session`, { headers: auth });
    expect(f.engine.count("/path")).toBe(1);

    const response = await fetch(`${f.base}/workspace/ws_1/engine/reload`, { method: "POST", headers: auth, body: "{}" });
    expect(response.status).toBe(200);
    // 预检读该目录的活跃态（markTouched:false 的观察客户端），随后释放它。
    expect(f.engine.count("/session/status")).toBe(1);
    expect(f.engine.count("/instance/dispose")).toBe(1);
    expect((await diagnostics(f.base))?.counts).toMatchObject({ initialized: 1, disposed: 1, entries: 0 });
  });
});

describe("状态观察只观察可能有活实例的目录（H3-05c-2 状态部分）", () => {
  test("冷工作区的状态裸调：不查询、不标记、不初始化，按空表应答", async () => {
    const f = await fixture();
    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session/status`, { headers: auth });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect(f.engine.requests).toEqual([]);
    expect((await diagnostics(f.base))?.counts).toMatchObject({ initialized: 0, entries: 0 });

    // 状态轮询不标记触达：紧随其后的冷读仍然是冷应答（若被标记就会转发给引擎）。
    const stillCold = await fetch(`${f.base}/workspace/ws_1/opencode/mcp`, { headers: auth });
    expect(await stillCold.json()).toEqual({});
    expect(f.engine.count("/mcp")).toBe(0);
  });

  test("目录被触达后状态裸调照旧查询该目录（真正的 busy 仍报得出来）", async () => {
    const f = await fixture();
    // 先让工作区根变热（用户在该工作区里打开会话/发请求）。
    await fetch(`${f.base}/workspace/ws_1/opencode/session`, { headers: auth });
    expect(f.engine.count("/path")).toBe(1);

    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session/status`, { headers: auth });
    expect(response.status).toBe(200);
    expect(f.engine.count("/session/status")).toBe(1);
    expect(f.engine.requests.at(-1)?.directory).toBe(f.root);
  });
});

describe("会话操作准入护栏（H2-03…H2-06 单用户等价·第一半）", () => {
  test("会话请求带 ?workspace= 直接 400：零引擎请求、目录零触达/零初始化", async () => {
    const f = await fixture();

    // creation 与 execution（本半已收口的两类）都必须在标记触达之前被拒。
    for (const request of [
      { method: "POST", pathname: "/session", body: JSON.stringify({ title: "t" }) },
      { method: "POST", pathname: "/session/ses_1/message", body: JSON.stringify({ parts: [] }) },
      { method: "POST", pathname: "/session/ses_1/prompt_async", body: JSON.stringify({ parts: [] }) },
    ]) {
      const response = await fetch(`${f.base}/workspace/ws_1/opencode${request.pathname}?workspace=ws_other`, {
        method: request.method,
        headers: { ...auth, "content-type": "application/json" },
        body: request.body,
      });
      expect(response.status).toBe(400);
      expect((await response.json()).causeCode).toBe("invalid_query");
    }

    // 假引擎零请求：护栏早于转发，也就早于任何 markOpencodeDirectoryTouched。
    expect(f.engine.requests).toEqual([]);
    // 目录没有被标记触达：不出现在 instancePreparation.entries（既未初始化也未记账）。
    const status = await diagnostics(f.base);
    expect(status?.counts).toMatchObject({ initialized: 0, entries: 0, warming: 0 });
    expect(status?.entries).toEqual([]);
    // 仍是冷目录：紧随其后的冷读照旧按协议形状空应答（若护栏漏标一步触达，这里会转发给引擎）。
    const stillCold = await fetch(`${f.base}/workspace/ws_1/opencode/mcp`, { headers: auth });
    expect(await stillCold.json()).toEqual({});
    expect(f.engine.count("/mcp")).toBe(0);
  });
});

describe("无目录应答只扇出协调器就绪目录（H3-05c-2 剩余·无目录应答半）", () => {
  test("冷根不被唤醒：只向协调器就绪的子目录发应答，root 不被发送也不被标热", async () => {
    let replyRoot: string | null = null;
    const f = await fixture({ replyStatus: (directory) => (directory === replyRoot ? 404 : 200) });
    replyRoot = f.root;
    const subdir = await prepareSessionSubdirectory(f, "2026-09-04-13-00-01");
    const before = f.engine.requests.length;

    // 渲染层对这些路由不带目录 ⇒ 请求本身指向工作区根；扇出改由协调器就绪事实决定候选。
    // owner token 是服务端对该路由的硬要求（协作者不得自我批准权限），与桌面端一致。
    const reply = await fetch(`${f.base}/workspace/ws_1/opencode/permission/prm_1/reply`, {
      method: "POST",
      headers: { Authorization: `Bearer ${f.ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(reply.status).toBe(200);

    // 命中的目录序列里没有 root：它只是末位兜底，子目录答上了就不会被发送。
    expect(replyDirectories(f.engine.requests, before)).toEqual([subdir]);
    // 因此 root 也没有被标热 —— 切断「应答把 root 焐热 ⇒ 下一次状态轮询冷启 root」的回路。
    expect(hasOpencodeDirectoryBeenTouched(f.root)).toBe(false);
    expect(hasOpencodeDirectoryBeenTouched(subdir)).toBe(true);

    const status = await diagnostics(f.base);
    expect(status?.entries).toMatchObject([{ directory: subdir, state: "ready" }]);

    // root 仍是冷答：裸状态轮询只查 touched 目录，root 不在其中（子目录仍在）。
    await fetch(`${f.base}/workspace/ws_1/opencode/session/status`, { headers: auth });
    expect(
      f.engine.requests
        .filter((request) => request.pathname === "/session/status")
        .map((request) => request.directory),
    ).toEqual([subdir]);
  });

  test("root 只有拿到实例事实才是末位兜底：没有事实就不发（不冷启它）", async () => {
    let replyRoot: string | null = null;
    const f = await fixture({ replyStatus: (directory) => (directory === replyRoot ? 200 : 404) });
    replyRoot = f.root;
    const subdir = await prepareSessionSubdirectory(f, "2026-09-04-13-00-02", "ses_2");

    // 第一次：root 没有任何实例事实 ⇒ 候选只有就绪子目录；子目录 404 后不发 root（发过去就会冷启它，
    // 而冷启也找不回 pending），直接按 not-found 收口。
    const beforeFirst = f.engine.requests.length;
    const first = await fetch(`${f.base}/workspace/ws_1/opencode/permission/prm_2/reply`, {
      method: "POST",
      headers: { Authorization: `Bearer ${f.ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(first.status).toBe(404);
    expect(replyDirectories(f.engine.requests, beforeFirst)).toEqual([subdir]);
    expect(hasOpencodeDirectoryBeenTouched(f.root)).toBe(false);

    // 第二次：root 上的遗留/旁路实例经登记成为候选 ⇒ 子目录 404 后 root 才是末位兜底。
    f.preparation.noteEngineContact(f.root);
    const beforeSecond = f.engine.requests.length;
    const second = await fetch(`${f.base}/workspace/ws_1/opencode/permission/prm_2/reply`, {
      method: "POST",
      headers: { Authorization: `Bearer ${f.ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(second.status).toBe(200);
    expect(replyDirectories(f.engine.requests, beforeSecond)).toEqual([subdir, f.root]);
    // 这一路真的发了 root，所以它被标记触达（非默认工作区的应答行为不变）。
    expect(hasOpencodeDirectoryBeenTouched(f.root)).toBe(true);
  });

  test("没有任何有实例事实的目录：零引擎请求，直接按 not-found 收口（不冷启 root）", async () => {
    const f = await fixture();
    const before = f.engine.requests.length;

    const permission = await fetch(`${f.base}/workspace/ws_1/opencode/permission/prm_cold/reply`, {
      method: "POST",
      headers: { Authorization: `Bearer ${f.ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(permission.status).toBe(404);
    expect(await permission.json()).toMatchObject({ _tag: "PermissionNotFoundError" });

    const question = await fetch(`${f.base}/workspace/ws_1/opencode/question/qst_cold/reply`, {
      method: "POST",
      headers: { Authorization: `Bearer ${f.ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(question.status).toBe(404);
    expect(await question.json()).toMatchObject({ _tag: "QuestionNotFoundError" });

    // 一次引擎请求都没发：冷 root 没有被这两次应答唤醒。
    expect(f.engine.requests.length).toBe(before);
    expect(hasOpencodeDirectoryBeenTouched(f.root)).toBe(false);
  });

  test("协调器之外建立的实例：初始化失败 fail-open 过的目录被登记，应答直接命中它", async () => {
    let targetDirectory: string | null = null;
    const f = await fixture({ pathStatus: 500, replyStatus: (directory) => (directory === targetDirectory ? 200 : 404) });
    const subdir = join(f.root, "2026-09-22-10-00-00");
    await mkdir(subdir, { recursive: true });
    await writeFile(
      join(f.root, ".mobilework-sessions.json"),
      JSON.stringify({ version: 1, sessions: { ses_1: "2026-09-22-10-00-00" }, pending: [] }),
    );
    targetDirectory = subdir;

    // 一次会话请求：协调器受理后初始化失败（/path 500）⇒ fail-open 原样转发，并按新规则登记该目录。
    const session = await fetch(`${f.base}/workspace/ws_1/opencode/session/ses_1/message`, { headers: auth });
    expect(session.status).toBe(200);
    expect(f.engine.count("/path")).toBeGreaterThan(0);

    const before = f.engine.requests.length;
    const reply = await fetch(`${f.base}/workspace/ws_1/opencode/permission/prm_failopen/reply`, {
      method: "POST",
      headers: { Authorization: `Bearer ${f.ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    // 没有任何 ready 事实，但登记过的目录进了候选：应答直接命中它，不再只剩 root 而全 404 丢失。
    expect(reply.status).toBe(200);
    expect(replyDirectories(f.engine.requests, before)).toEqual([subdir]);
  });

  test("客户端带会话目录：协调器没有就绪事实时也直接答到该目录，root 不被唤醒", async () => {
    let targetDirectory: string | null = null;
    const f = await fixture({ replyStatus: (directory) => (directory === targetDirectory ? 200 : 404) });
    // 会话子目录只落映射、不经协调器 —— 等价于现场那条「初始化持续失败 ⇒ readyDirectories 为空」，
    // 此时旧口径的候选只剩 root，应答全 404 被当成「已处理」丢掉。
    const subdir = join(f.root, "2026-09-21-10-00-00");
    await mkdir(subdir, { recursive: true });
    await writeFile(
      join(f.root, ".mobilework-sessions.json"),
      JSON.stringify({ version: 1, sessions: { ses_1: "2026-09-21-10-00-00" }, pending: [] }),
    );
    targetDirectory = subdir;
    const before = f.engine.requests.length;

    // 渲染层把 session-directory-registry 里的会话真实目录带在 reply 上（SDK 的 ?directory=）。
    const reply = await fetch(
      `${f.base}/workspace/ws_1/opencode/permission/prm_1/reply?directory=${encodeURIComponent(subdir)}`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${f.ownerToken}`, "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    expect(reply.status).toBe(200);
    // 只发了定向目录这一路，且 root 既没被探也没被标热。
    expect(replyDirectories(f.engine.requests, before)).toEqual([subdir]);
    expect(hasOpencodeDirectoryBeenTouched(f.root)).toBe(false);
    expect(hasOpencodeDirectoryBeenTouched(subdir)).toBe(true);
  });

  test("定向目录未命中（404）时，兜底只打有实例事实的候选（root 无事实不发）", async () => {
    let replyRoot: string | null = null;
    const f = await fixture({ replyStatus: (directory) => (directory === replyRoot ? 200 : 404) });
    replyRoot = f.root;
    const subdir = await prepareSessionSubdirectory(f, "2026-09-04-13-00-03", "ses_3");
    const before = f.engine.requests.length;

    const reply = await fetch(
      `${f.base}/workspace/ws_1/opencode/permission/prm_3/reply?directory=${encodeURIComponent(subdir)}`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${f.ownerToken}`, "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    // 定向目录同时是就绪子目录，404 之后没有别的可打候选：root 无实例事实 ⇒ 不再兜底（那会冷启它）。
    expect(reply.status).toBe(404);
    expect(replyDirectories(f.engine.requests, before)).toEqual([subdir]);
  });
});

describe("非选中工作区的侧栏活动轮询（H3-05c-2 剩余·活动部分）", () => {
  test("没有任何协调器就绪事实的工作区：活动读不初始化其根实例", async () => {
    const f = await fixture();

    // 取向说明（见 workspace-activity-reader.ts 的显式分支）：「没有任何协调器就绪事实」
    // 时不能把 root 当成「必须查一遍才知道空」——协调器就是本地受管实例的观察来源，它的
    // 空集表示没有能持有忙会话的受管实例，回落到默认实例查询正是 20s 轮询持续冷启工作区根
    // 的那条路。**但这不等于把「无从观察」当成「确认 idle」**：协调器缺省（远端工作区/无
    // 协调器）时 server.ts 的 activityObservationOptions 不注入观察谓词，root 照旧保留，
    // 以免漏报 旁路实例上的忙会话。
    const response = await fetch(`${f.base}/workspace/ws_1/activity-summary`, { headers: auth });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sessions: {} });
    expect(f.engine.requests).toEqual([]);
    expect((await diagnostics(f.base))?.counts).toMatchObject({ initialized: 0, entries: 0 });
  });
});
