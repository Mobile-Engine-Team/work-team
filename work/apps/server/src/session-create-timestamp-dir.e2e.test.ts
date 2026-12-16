/**
 * session.create 的任务产物时间目录分配（需求：新任务按创建时间建
 * `YYYY-MM-DD-HH-mm-ss` 目录存产物）接线测试。
 *
 * 三类 local 工作区走真实代理链路（server → 上游 stub），引擎 CWD 均为时间目录
 * （产物落点），目录形态统一**扁平**：
 * - 映射值 = 时间目录名（无随机容器），上游收到的 directory、模型 CWD 与产物
 *   目录三者合一 = `<工作区根>/<ts>`；
 * - 打开已有会话：按映射解析（含历史随机 / 复合形态的回归）。
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "./server.js";
import { isTimestampDirId, SessionSubdirStore } from "./session-subdir-map.js";
import type { ServerConfig, WorkspaceInfo } from "./types.js";

type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };
type UpstreamHit = { path: string; directory: string | null };

const roots: string[] = [];
const stops: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

async function boot() {
  const defaultDir = await mkdtemp(join(tmpdir(), "mw-ts-create-default-"));
  const sharedDir = await mkdtemp(join(tmpdir(), "mw-ts-create-shared-"));
  roots.push(defaultDir, sharedDir);

  const hits: UpstreamHit[] = [];
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      const directory = url.searchParams.get("directory") ?? request.headers.get("x-opencode-directory");
      hits.push({ path: url.pathname, directory });
      // session.create 的响应形状：{ id }（代理据此 bind sessionId → dirId）。
      return Response.json({ id: "ses_new" });
    },
  }) as Served;
  stops.push(() => upstream.stop(true));
  const baseUrl = `http://127.0.0.1:${upstream.port}`;

  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    configPath: join(defaultDir, "server.json"),
    opencodeBaseUrl: baseUrl,
    token: "owt_ts_create_client",
    hostToken: "owt_ts_create_host",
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
        id: "ws_shared",
        name: "Shared",
        path: sharedDir,
        preset: "starter",
        workspaceType: "local",
        baseUrl,
      },
    ],
    authorizedRoots: [defaultDir, sharedDir],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = (await startServer(config)) as Served;
  stops.push(() => server.stop());
  const auth = { authorization: `Bearer ${config.token}`, "content-type": "application/json" };
  const mount = (workspaceId: string) => `http://127.0.0.1:${server.port}/workspace/${workspaceId}/opencode`;

  // 模拟渲染层/automation-runner 的 session.create：SDK 把工作区根作为 ?directory= 发送。
  const createSession = (workspaceId: string, root: string) =>
    fetch(`${mount(workspaceId)}/session?directory=${encodeURIComponent(root)}`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ title: "新任务" }),
    });
  const openSession = (workspaceId: string, sessionId: string) =>
    fetch(`${mount(workspaceId)}/session/${sessionId}`, { headers: auth });

  const allocate = async (jobId: string, workspaceId?: string) => {
    const response = await fetch(`http://127.0.0.1:${server.port}/workspaces/automation`, {
      method: "POST", headers: { ...auth, "X-OpenWork-Host-Token": config.hostToken },
      body: JSON.stringify({ accountId: "test-account", jobId, name: "自动化验收", workspaceId, createdAt: 1788582600000 }),
    });
    expect(response.status).toBe(200);
    const result: { workspace: WorkspaceInfo; autoWorkspaceId?: string } = await response.json();
    return result;
  };
  return { auth, defaultDir, sharedDir, hits, createSession, openSession, allocate };
}

describe("session.create 任务产物时间目录分配", () => {
  test("自动化分配接口幂等、持久化归属，并把默认/自动任务的会话放入专属空间时间目录", async () => {
    const { defaultDir, sharedDir, hits, createSession, allocate } = await boot();
    const [first, concurrent] = await Promise.all([allocate("auto"), allocate("auto")]);
    expect(first.workspace.id).toBe(concurrent.workspace.id);
    const selectedDefault = await allocate("selected", "ws_default");
    expect(selectedDefault.workspace.path).not.toBe(first.workspace.path);
    for (const result of [first, selectedDefault]) {
      expect(result.workspace.path.startsWith(join(defaultDir, "automation-"))).toBe(true);
      expect(result.autoWorkspaceId).toBe(result.workspace.id);
      const response = await createSession(result.workspace.id, result.workspace.path);
      expect({ status: response.status, body: await response.text() }).toMatchObject({ status: 200 });
      const dirId = new SessionSubdirStore(result.workspace.path).resolveDir("ses_new");
      expect(dirId).toBeTruthy();
      expect(isTimestampDirId(dirId!)).toBe(true);
      expect(hits.at(-1)?.directory).toBe(join(result.workspace.path, dirId!));
    }
    const ordinary = await allocate("ordinary", "ws_shared");
    expect(ordinary.workspace.path).toBe(sharedDir);
    expect(ordinary.autoWorkspaceId).toBeUndefined();
    const persisted: { workspaces: WorkspaceInfo[] } = JSON.parse(await readFile(join(defaultDir, "server.json"), "utf8"));
    expect(persisted.workspaces.find((workspace) => workspace.id === first.workspace.id)?.automationKey).toBeTruthy();
    expect(new SessionSubdirStore(defaultDir).listDirs()).toEqual([]);
  });

  test("默认空间：映射 = 时间目录名（扁平，无随机容器），引擎 CWD（上游 directory）即时间目录", async () => {
    const { defaultDir, hits, createSession } = await boot();
    const response = await createSession("ws_default", defaultDir);
    expect(response.status).toBe(200);

    const store = new SessionSubdirStore(defaultDir);
    const dirId = store.resolveDir("ses_new");
    expect(dirId).toBeTruthy();
    // 扁平形态：映射值本身就是时间目录名，根下不再出现随机容器层。
    expect(isTimestampDirId(dirId!)).toBe(true);
    expect(existsSync(join(defaultDir, dirId!))).toBe(true);

    // 引擎 CWD = 时间目录本身 → 模型产物落在其中（本需求的落点）。
    expect(hits.at(-1)?.directory).toBe(join(defaultDir, dirId!));
    // 会话目录口径（listDirs/扇出）只认这一个时间目录。
    expect(store.listDirs()).toEqual([dirId!]);
  });

  test("共享根 local 工作区：时间目录即 dirId，上游 directory = 工作区根下的时间目录", async () => {
    const { sharedDir, hits, createSession } = await boot();
    const response = await createSession("ws_shared", sharedDir);
    expect(response.status).toBe(200);

    const store = new SessionSubdirStore(sharedDir);
    const dirId = store.resolveDir("ses_new");
    expect(dirId).toBeTruthy();
    expect(isTimestampDirId(dirId!)).toBe(true);

    const sessionDir = join(sharedDir, dirId!);
    expect(hits.at(-1)?.directory).toBe(sessionDir);
    expect(existsSync(sessionDir)).toBe(true);
    // 用户目录里的既有内容不进映射（不被当会话目录扇出）。
    expect(store.listMappedDirs()).toEqual([dirId!]);
  });

  test("打开已有会话：扁平会话按映射解析；历史复合映射会话（扁平化前数据）解析回复合路径", async () => {
    const { defaultDir, sharedDir, hits, createSession, openSession } = await boot();
    await createSession("ws_default", defaultDir);
    await createSession("ws_shared", sharedDir);

    const defaultDirId = new SessionSubdirStore(defaultDir).resolveDir("ses_new")!;
    const sharedDirId = new SessionSubdirStore(sharedDir).resolveDir("ses_new")!;

    await openSession("ws_shared", "ses_new");
    expect(hits.at(-1)?.directory).toBe(join(sharedDir, sharedDirId));

    await openSession("ws_default", "ses_new");
    expect(hits.at(-1)?.directory).toBe(join(defaultDir, defaultDirId));

    // 历史复合映射（扁平化前默认空间形态）：映射优先（DB 自愈兜底在前），
    // 照旧解析到复合路径，老会话不受扁平化影响。
    const composite = "c0/2026-08-31-18-05-33";
    await mkdir(join(defaultDir, composite), { recursive: true });
    const mapPath = join(defaultDir, ".mobilework-sessions.json");
    const map = JSON.parse(await readFile(mapPath, "utf8")) as { sessions: Record<string, string> };
    map.sessions.ses_legacy_composite = composite;
    await writeFile(mapPath, JSON.stringify(map), "utf8");
    await openSession("ws_default", "ses_legacy_composite");
    expect(hits.at(-1)?.directory).toBe(join(defaultDir, composite));
  });
});
