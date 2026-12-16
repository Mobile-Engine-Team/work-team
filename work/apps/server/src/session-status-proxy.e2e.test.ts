/**
 * `/session/status` 代理扇出的接线集成测试。
 *
 * 回归的事实：默认（草稿）工作区每个会话跑在自己的 session 子目录实例上，而
 * status 是按实例隔离的内存态。渲染层对账用不带 directory 的裸调读全量状态，
 * 若代理只问工作区根实例，正在运行的会话不会出现在返回表里，渲染层
 * `data[sessionId] ?? idleStatus` 就把它读成空闲 → 假的「执行已中断」。
 *
 * 这里锁死四条口径：裸调只在「可能有活实例」的目录上扇出合并（touched 事实；
 * 冷目录没有实例 ⇒ 不可能有运行中的会话，查它只会把工作区冷启动）、显式带
 * directory 的调用原样透传不扇出、非默认工作区在 root 被触达后退化为单查 root、
 * 任一实例失败整体失败（绝不回残缺表）。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createInstancePreparation } from "./instance-preparation.js";
import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

const roots: string[] = [];
const stops: Array<() => void | Promise<void>> = [];
const priorDataDir = process.env.MOBILEWORK_DATA_DIR;
const priorTokenStore = process.env.MOBILEWORK_TOKEN_STORE;

/** 上游收到的每一次请求（路径 + 解析出的 directory），用于断言扇出范围。 */
type UpstreamHit = { path: string; directory: string | null };
let hits: UpstreamHit[] = [];
/** 每个测试用 directory → status 表（或 Response）控制上游行为。 */
let statusHandler: (directory: string | null) => Response = () => Response.json({});

async function freePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Could not allocate a free port"));
        return;
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

/**
 * 上游取 directory 的口径与 opencode workspace-routing 一致：`?directory=` 优先，
 * 其次 `x-opencode-directory` 头（两侧都可能被 encodeURIComponent 编码）。
 */
function readDirectory(request: Request): string | null {
  const query = new URL(request.url).searchParams.get("directory");
  const raw = query ?? request.headers.get("x-opencode-directory");
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function statusHits(): Array<string | null> {
  return hits.filter((hit) => hit.path === "/session/status").map((hit) => hit.directory);
}

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "openwork-status-proxy-env-"));
  roots.push(root);
  process.env.MOBILEWORK_DATA_DIR = join(root, "data");
  process.env.MOBILEWORK_TOKEN_STORE = join(root, "tokens.json");
  hits = [];
  statusHandler = () => Response.json({});
});

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
  if (priorDataDir === undefined) delete process.env.MOBILEWORK_DATA_DIR;
  else process.env.MOBILEWORK_DATA_DIR = priorDataDir;
  if (priorTokenStore === undefined) delete process.env.MOBILEWORK_TOKEN_STORE;
  else process.env.MOBILEWORK_TOKEN_STORE = priorTokenStore;
});

async function boot(input?: { withCoordinator?: boolean }) {
  const defaultDir = await mkdtemp(join(tmpdir(), "openwork-status-proxy-default-"));
  const otherDir = await mkdtemp(join(tmpdir(), "openwork-status-proxy-other-"));
  roots.push(defaultDir, otherDir);

  // 历史会话（扁平化前的随机目录形态）：映射文件直写模拟。status 扇出对目录
  // 形态不可知——随机 dirId / 复合 / 扁平映射值都按 join 解析后原样扇出。
  const dirId = "dir_status_proxy";
  await mkdir(join(defaultDir, dirId), { recursive: true });
  await writeFile(
    join(defaultDir, ".mobilework-sessions.json"),
    JSON.stringify({ version: 1, sessions: { ses_running: dirId }, pending: [] }),
    "utf8",
  );
  const sessionDir = join(defaultDir, dirId);

  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const pathname = new URL(request.url).pathname;
      const directory = readDirectory(request);
      hits.push({ path: pathname, directory });
      if (pathname === "/session/status") return statusHandler(directory);
      if (pathname === "/session/ses_running") return Response.json({ id: "ses_running" });
      return new Response("not found", { status: 404 });
    },
  });
  stops.push(() => upstream.stop(true));
  const baseUrl = `http://127.0.0.1:${upstream.port}`;

  // 协调器在场的测试：initialize 不打真实引擎（扇出候选只认 liveDirectories 登记的
  // 联系事实，初始化结果不影响本测试断言）。
  const preparation = input?.withCoordinator
    ? createInstancePreparation({
      engineGeneration: () => 1,
      realpath: async (directory) => directory,
      initialize: () => Promise.resolve(),
    })
    : undefined;

  const config: ServerConfig = {
    host: "127.0.0.1",
    port: await freePort(),
    configPath: join(defaultDir, "server.json"),
    token: "owt_status_proxy_client",
    hostToken: "owt_status_proxy_host",
    corsOrigins: ["*"],
    workspaces: [
      {
        id: "ws_default",
        name: "Default",
        path: defaultDir,
        preset: "starter",
        workspaceType: "local",
        isDefault: true,
        baseUrl,
      },
      {
        id: "ws_other",
        name: "Other",
        path: otherDir,
        preset: "starter",
        workspaceType: "local",
        baseUrl,
      },
    ],
    authorizedRoots: [defaultDir, otherDir],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = await startServer(config, preparation ? { instancePreparation: preparation } : {});
  stops.push(() => server.stop());
  const auth = { authorization: `Bearer ${config.token}` };
  const mount = (workspaceId: string) =>
    `http://127.0.0.1:${server.port}/workspace/${workspaceId}/opencode`;

  /**
   * 只有 touched 的目录才进扇出（冷目录没有 live 实例，探它只会白白冷启一个完整
   * 实例）。这里走真实路径把它们变热：打开一次该会话，代理早标记会把客户端请求的
   * 根目录标记为 touched、晚标记再补上解析出的会话子目录——与线上「用户正在这个
   * 会话里跑任务」的前提一致。
   */
  const openRunningSession = async () => {
    const response = await fetch(`${mount("ws_default")}/session/ses_running`, { headers: auth });
    expect(response.status).toBe(200);
    expect(hits.at(-1)?.directory).toBe(sessionDir);
  };

  return { auth, defaultDir, otherDir, sessionDir, mount, openRunningSession, preparation };
}

describe("/session/status 代理扇出", () => {
  test("默认工作区裸调：扇出 root + touched 子目录，子目录的 busy 出现在合并表里", async () => {
    const { auth, defaultDir, sessionDir, mount, openRunningSession } = await boot();
    await openRunningSession();

    // 根实例对这个会话一无所知（本 bug 的现场）：真值只在子目录实例内存里。
    statusHandler = (directory) =>
      directory === sessionDir
        ? Response.json({ ses_running: { type: "busy" } })
        : Response.json({});

    const response = await fetch(`${mount("ws_default")}/session/status`, { headers: auth });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ses_running: { type: "busy" } });
    expect(statusHits().sort()).toEqual([defaultDir, sessionDir].sort());
  });

  test("显式带 directory 的 status 原样透传，不扇出", async () => {
    const { auth, sessionDir, mount, openRunningSession } = await boot();
    await openRunningSession();
    statusHandler = (directory) =>
      directory === sessionDir
        ? Response.json({ ses_running: { type: "busy" } })
        : Response.json({});

    const url = `${mount("ws_default")}/session/status?directory=${encodeURIComponent(sessionDir)}`;
    const response = await fetch(url, { headers: auth });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ses_running: { type: "busy" } });
    // 单查:调用方已经指明了实例,代理不得再替它决定去哪些实例问。
    expect(statusHits()).toEqual([sessionDir]);
  });

  test("非默认工作区：冷根不查询；root 被触达后仍单查 root（与扇出前一致）", async () => {
    const { auth, otherDir, mount } = await boot();
    statusHandler = () => Response.json({ ses_other: { type: "busy" } });

    // 冷根：没有实例 ⇒ 不可能有运行中的会话，因此不查上游、返回空表。
    const cold = await fetch(`${mount("ws_other")}/session/status`, { headers: auth });
    expect(cold.status).toBe(200);
    expect(await cold.json()).toEqual({});
    expect(statusHits()).toEqual([]);

    // root 被触达过（例如用户在这个工作区里打开过会话/发过请求）→ 照旧单查 root。
    // ws_other 没有会话映射，这个请求会路由到它的工作区根实例。
    const touched = await fetch(`${mount("ws_other")}/session/ses_running`, { headers: auth });
    expect(touched.status).toBe(200);
    const warm = await fetch(`${mount("ws_other")}/session/status`, { headers: auth });
    expect(warm.status).toBe(200);
    expect(await warm.json()).toEqual({ ses_other: { type: "busy" } });
    expect(statusHits()).toEqual([otherDir]);
  });

  test("任一实例查询失败 → 整体 502，绝不返回缺了会话的部分表", async () => {
    const { auth, sessionDir, mount, openRunningSession } = await boot();
    await openRunningSession();
    statusHandler = (directory) =>
      directory === sessionDir
        ? new Response("engine down", { status: 500 })
        : Response.json({});

    const response = await fetch(`${mount("ws_default")}/session/status`, { headers: auth });
    expect(response.status).toBe(502);
    // 渲染层看到非 2xx → reconcileSession 返回 null → withheld（不裁决、不挂横幅），
    // 这是安全侧；一个「成功但少了正在运行那条」的响应会被当权威事实缓存。
    expect(await response.text()).not.toContain("ses_running");
  });

  test("协调器在场：只扇出 live 目录（就绪 ∪ 引擎联系），touched 但未联系的 root 不查、root 排最后", async () => {
    const { auth, defaultDir, sessionDir, mount, openRunningSession, preparation } = await boot({ withCoordinator: true });
    if (!preparation) throw new Error("coordinator should exist");
    // touched 事实照旧存在（用户打开过会话），但协调器口径下它不再是扇出依据。
    await openRunningSession();

    // 只登记会话子目录的引擎联系：root 虽 touched 但不在 live 集合 → 不查 root。
    preparation.noteEngineContact(sessionDir);
    statusHandler = (directory) =>
      directory === sessionDir
        ? Response.json({ ses_running: { type: "busy" } })
        : Response.json({});
    const liveOnly = await fetch(`${mount("ws_default")}/session/status`, { headers: auth });
    expect(liveOnly.status).toBe(200);
    expect(await liveOnly.json()).toEqual({ ses_running: { type: "busy" } });
    expect(statusHits()).toEqual([sessionDir]);

    // root 也登记过联系后：两个都查，且 root 排最后（子目录实例优先出结果）。
    preparation.noteEngineContact(defaultDir);
    hits = [];
    statusHandler = () => Response.json({});
    const withRoot = await fetch(`${mount("ws_default")}/session/status`, { headers: auth });
    expect(withRoot.status).toBe(200);
    expect(statusHits()).toEqual([sessionDir, defaultDir]);
  });
});
