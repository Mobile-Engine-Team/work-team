import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { mobileworkWorkspaceMarkerPath } from "@openwork/mobilework-paths";
import { internalSessionMetadata } from "@openwork/maf-shield/internal-session";

import { createInstancePreparation } from "./instance-preparation.js";
import { hasOpencodeDirectoryBeenTouched, resetTouchedOpencodeDirectories } from "./opencode-touched-directories.js";
import { sessionInfoSchema, type SessionInfoReadModel } from "./session-read-model.js";
import { SessionSubdirStore } from "./session-subdir-map.js";
import { connectedTestEngineEventResponse } from "./test-http-event-stream.js";
import { startServer } from "./server.js";
import { closeEngineEventHubsForTests } from "./engine-event-hub.js";
import { TokenService } from "./tokens.js";
import type { ServerConfig } from "./types.js";

const cleanups: Array<() => void | Promise<void>> = [];
let savedEntry: string | undefined;
beforeEach(() => {
  savedEntry = process.env.MOBILEWORK_MC_SDK_ENTRY;
  process.env.MOBILEWORK_MC_SDK_ENTRY = "fixture-coder-entry";
  resetTouchedOpencodeDirectories();
});
afterEach(async () => {
  closeEngineEventHubsForTests();
  while (cleanups.length) await cleanups.pop()?.();
  if (savedEntry === undefined) delete process.env.MOBILEWORK_MC_SDK_ENTRY;
  else process.env.MOBILEWORK_MC_SDK_ENTRY = savedEntry;
  resetTouchedOpencodeDirectories();
});

function engine() {
  const requests: Array<{ url: string; headers: Headers }> = [];
  const state: { sessions: SessionInfoReadModel[]; status: number; malformed?: "json" | "shape" } = { sessions: [], status: 200 };
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/global/event") return connectedTestEngineEventResponse();
      // 业务请求与后台事件连接分别处理，列表仍只能查询一次元数据。
      requests.push({ url: request.url, headers: new Headers(request.headers) });
      if (url.pathname !== "/global/session/search" && url.pathname !== "/session") {
        return Response.json({ unexpected: url.pathname }, { status: 500 });
      }
      if (state.status !== 200) return Response.json({ error: "fixture upstream failure" }, { status: state.status });
      if (state.malformed === "json") return new Response("not-json");
      if (state.malformed === "shape") return Response.json({ sessions: [] });
      const term = url.searchParams.get("search")?.toLowerCase();
      const items = state.sessions.filter(session =>
        (url.searchParams.get("roots") !== "true" || !session.parentID)
        && (term === undefined || session.title?.toLowerCase().includes(term)),
      );
      return Response.json(items);
    },
  });
  cleanups.push(() => server.stop(true));
  return { requests, state, baseUrl: `http://127.0.0.1:${server.port}` };
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "coder-list-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const parent = join(root, "父工作区");
  const child = join(parent, "子工作区");
  const other = join(root, "other");
  for (const path of [parent, child, other]) await mkdir(path, { recursive: true });
  const upstream = engine();
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "owt_list_fixture", hostToken: "owt_host_fixture",
    corsOrigins: ["*"],
    configPath: join(root, "config", "server.json"),
    opencodeBaseUrl: upstream.baseUrl,
    opencodeUsername: "engine-user", opencodePassword: "engine-password",
    workspaces: [
      { id: "parent", name: "父", path: parent, preset: "starter", workspaceType: "local", isDefault: true },
      { id: "child", name: "子", path: child, preset: "starter", workspaceType: "local" },
      { id: "other", name: "其它", path: other, preset: "starter", workspaceType: "local" },
    ],
    authorizedRoots: [root], readOnly: false, startedAt: Date.now(),
    tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false,
  };
  const viewer = await new TokenService(config).create("viewer");
  const initialized: string[] = [];
  const coordinator = createInstancePreparation({
    engineGeneration: () => 1,
    realpath: async directory => directory,
    initialize: async target => { initialized.push(target.directory); },
  });
  const server = await startServer(config, { instancePreparation: coordinator });
  cleanups.push(async () => { await coordinator.dispose(); await server.stop(); });
  upstream.requests.length = 0;
  const base = `http://127.0.0.1:${server.port}`;
  const get = (path = "/workspace/parent/sessions", token = config.token) =>
    fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return { root, parent, child, other, upstream, config, initialized, coordinator, get, viewerToken: viewer.token };
}

function session(id: string, directory: string | null, updated: number, extra: Partial<SessionInfoReadModel> = {}): SessionInfoReadModel {
  return { id, directory, title: `任务 ${id}`, time: { created: updated, updated }, ...extra };
}
async function items(response: Response) {
  expect(response.status).toBe(200);
  const value: unknown = await response.json();
  return z.object({ items: z.array(sessionInfoSchema) }).parse(value).items;
}

describe("MobileCoder 工作区轻量会话列表", () => {
  test("100 个已登记任务目录只查一次全局元数据，不初始化、不触达、不读取消息", async () => {
    const f = await fixture();
    const store = new SessionSubdirStore(f.parent);
    for (let index = 0; index < 100; index++) {
      const directory = store.allocateTimestampDir();
      store.bind(`ses_${index}`, directory);
      f.upstream.state.sessions.push(session(`ses_${index}`, join(f.parent, directory), index + 1));
    }
    const filesBefore = await readdir(f.parent);
    const listed = await items(await f.get());
    expect(listed).toHaveLength(100);
    expect(listed[0]?.id).toBe("ses_99");
    expect(f.upstream.requests).toHaveLength(1);
    const request = f.upstream.requests[0];
    expect(new URL(request.url).pathname).toBe("/global/session/search");
    expect(new URL(request.url).search).toBe("");
    expect(request.headers.has("x-opencode-directory")).toBe(false);
    expect(request.headers.has("x-mobile-coder-directory")).toBe(false);
    expect(request.headers.get("authorization")).toBe(`Basic ${Buffer.from("engine-user:engine-password").toString("base64")}`);
    expect(f.initialized).toEqual([]);
    expect(await f.coordinator.liveDirectories([f.parent, ...listed.flatMap(item => item.directory ? [item.directory] : [])])).toEqual(new Set());
    for (const entry of f.upstream.state.sessions) expect(hasOpencodeDirectoryBeenTouched(entry.directory)).toBe(false);
    expect(hasOpencodeDirectoryBeenTouched(f.parent)).toBe(false);
    // 即使服务端可写，读列表也不得补写配置并触发重载。
    expect(existsSync(join(f.parent, "opencode.json"))).toBe(false);
    expect(await readdir(f.parent)).toEqual(filesBefore);
  });

  test("最长工作区归属、孤儿空间与符号链接沿用同一过滤规则，默认切换不丢历史", async () => {
    const f = await fixture();
    const orphan = join(f.parent, "已删除空间");
    await mkdir(orphan);
    await writeFile(mobileworkWorkspaceMarkerPath(orphan), "{}");
    const alias = join(f.root, "child-alias");
    await symlink(f.child, alias, "dir");
    f.upstream.state.sessions = [
      session("root", f.parent, 1), session("task", join(f.parent, "2026-10-27-10-00-00"), 2),
      session("child", f.child, 3), session("linked", alias, 4),
      session("orphan", join(orphan, "task"), 5), session("outside", `${f.parent}-other`, 6),
      session("missing-directory", null, 7),
    ];
    expect((await items(await f.get())).map(item => item.id)).toEqual(["task", "root"]);
    expect((await items(await f.get("/workspace/child/sessions"))).map(item => item.id)).toEqual(["linked", "child"]);
    for (const workspace of f.config.workspaces) workspace.isDefault = workspace.id === "other";
    expect((await items(await f.get("/workspace/rem_parent/sessions"))).map(item => item.id)).toEqual(["task", "root"]);
    expect(f.upstream.requests.every(request => new URL(request.url).pathname === "/global/session/search")).toBe(true);
  });

  test("搜索、主会话与隐藏过滤后再排序去重分页，保留元数据且不向引擎传 start/limit", async () => {
    const f = await fixture();
    f.config.isSessionHiddenFromClients = id => id === "hidden";
    const tagged = { metadata: { marker: "retained" } };
    f.upstream.state.sessions = [
      session("a", f.parent, 10, tagged), session("b", f.parent, 20), session("b", f.parent, 5),
      session("other", f.other, 90), session("hidden", f.parent, 80),
      session("memory", f.parent, 70, { metadata: internalSessionMetadata("memory") }),
      session("sub", f.parent, 60, { parentID: "a" }), session("no-match", f.parent, 50, { title: "别的内容" }),
    ];
    const page = await items(await f.get("/workspace/parent/sessions?roots=true&search=%20任务%20&start=1&limit=1"));
    expect(page.map(item => item.id)).toEqual(["a"]);
    expect(page[0]?.metadata).toEqual(tagged.metadata);
    const query = new URL(f.upstream.requests[0].url).searchParams;
    expect(query.get("search")).toBe("任务");
    expect(query.get("roots")).toBe("true");
    expect(query.has("start")).toBe(false);
    expect(query.has("limit")).toBe(false);
    expect((await items(await f.get("/workspace/parent/sessions?roots=false&search=任务"))).map(item => item.id)).toEqual(["sub", "b", "a"]);
    expect(new URL(f.upstream.requests[1].url).searchParams.has("roots")).toBe(false);
    expect(await items(await f.get("/workspace/parent/sessions?start=100"))).toEqual([]);
  });

  test("鉴权、未授权工作区、未知工作区与非法分页在引擎请求之前拒绝，viewer 可读", async () => {
    const f = await fixture();
    expect((await f.get(undefined, "wrong-token")).status).toBe(401);
    expect((await f.get("/workspace/missing/sessions")).status).toBe(404);
    for (const query of ["start=-1", "limit=0", "roots=invalid"]) {
      expect((await f.get(`/workspace/parent/sessions?${query}`)).status).toBe(400);
    }
    f.config.authorizedRoots = [f.other];
    expect((await f.get()).status).toBe(403);
    expect(f.upstream.requests).toHaveLength(0);
    f.config.authorizedRoots = [f.root];
    expect(await items(await f.get(undefined, f.viewerToken))).toEqual([]);
  });

  test("每个工作区使用自己的引擎连接与凭据，不复用其它连接的列表", async () => {
    const f = await fixture();
    const alternate = engine();
    const workspace = f.config.workspaces.find(workspace => workspace.id === "other");
    if (!workspace) throw new Error("fixture workspace missing");
    workspace.baseUrl = alternate.baseUrl;
    workspace.opencodeUsername = "other-user";
    workspace.opencodePassword = "other-password";
    alternate.state.sessions = [session("alternate", f.other, 10), session("not-owned", f.parent, 20)];
    expect((await items(await f.get("/workspace/other/sessions"))).map(item => item.id)).toEqual(["alternate"]);
    expect(f.upstream.requests).toHaveLength(0);
    expect(alternate.requests[0]?.headers.get("authorization")).toBe(`Basic ${Buffer.from("other-user:other-password").toString("base64")}`);
  });

  test.each([[404, 502, "session_list_unavailable"], [500, 503, "workspace_instances_starting"], [401, 502, "opencode_request_failed"]])(
    "上游 %i 返回 %i，不伪装空列表或回退逐目录查询",
    async (upstreamStatus, status, code) => {
      const f = await fixture();
      f.upstream.state.status = upstreamStatus;
      const response = await f.get();
      expect(response.status).toBe(status);
      const body: unknown = await response.json();
      expect(z.object({ causeCode: z.string() }).parse(body).causeCode).toBe(code);
      expect(f.upstream.requests.map(request => new URL(request.url).pathname)).toEqual(["/global/session/search"]);
      expect(f.initialized).toEqual([]);
    },
  );

  test("无效 JSON 或列表形状明确失败，随后正常刷新可以恢复", async () => {
    const f = await fixture();
    f.upstream.state.malformed = "json";
    expect((await f.get()).status).toBe(502);
    f.upstream.state.malformed = "shape";
    expect((await f.get()).status).toBe(502);
    delete f.upstream.state.malformed;
    f.upstream.state.sessions = [session("recovered", f.parent, 1)];
    expect((await items(await f.get())).map(item => item.id)).toEqual(["recovered"]);
    expect(f.upstream.requests).toHaveLength(3);
  });

  test("远程工作区保持当前项目列表路径，不因本机引擎类型改为跨项目查询", async () => {
    const f = await fixture();
    const workspace = f.config.workspaces.find(workspace => workspace.id === "other");
    if (!workspace) throw new Error("fixture workspace missing");
    workspace.workspaceType = "remote";
    expect(await items(await f.get("/workspace/other/sessions"))).toEqual([]);
    expect(f.upstream.requests.map(request => new URL(request.url).pathname)).toEqual(["/session"]);
  });
});
