import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createHttpServer } from "node:http";
import type { Socket } from "node:net";

import { SESSION_DIRECTORY_SOURCE_HEADER } from "@openwork/maf-shield/internal-session";

import { resolveReusedSessionDirectory, startServer } from "./server.js";
import { SESSION_SUBDIR_MAP_FILE, SessionSubdirStore } from "./session-subdir-map.js";
import { createInstancePreparation } from "./instance-preparation.js";
import { closeEngineEventHubsForTests } from "./engine-event-hub.js";
import type { ServerConfig } from "./types.js";

/**
 * 默认/本地工作区的会话创建会先在工作区根原子预留一个时间目录（**并落盘 `pending` 创建票据**），
 * 再由引擎在其中的实例里建会话。
 *
 * - 引擎**明确拒绝**（非 2xx）：就地结算——清票据 + 回收仍为空的目录；
 * - 响应丢失（引擎连接中断/读响应体失败）与进程退出：结果未知，票据保留，目录不删，
 *   等下次启动按「目录内有无会话行」补结算；
 * - **内部会话**（`H4-01d(b)`）：带目录来源头 + 内部会话 metadata 时复用来源会话目录，
 *   不分配目录、不落票据（见本文件末尾的专项）。
 *
 * 不清票据的话 `pruneMissingDirs` 永远清不掉它（目录还在），于是 `hasMappings()` 恒为真、
 * 该目录永久进入 `listDirs`/`listMappedDirs` 的扇出。
 */


type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  closeEngineEventHubsForTests();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

async function fixture(createReply: "ok" | "rejected" | "invalid_receipt" | "body_lost" | "connection_lost", beforeDispose?: () => Promise<Response | void>, beforeInitialize?: () => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "openwork-create-reserved-"));
  roots.push(root);
  const createDirs: string[] = [];
  const createDirectoryExists: boolean[] = [];
  const requests: Array<{ path: string; method: string; directory: string; exists: boolean }> = [];
  const statuses: Record<string, { type: string }> = {};
  const permissions: unknown[] = [];
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const emit = (directory: string, payload: unknown) => {
    for (const stream of streams) {
      try { stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ directory, payload })}\n\n`)); }
      catch { streams.delete(stream); }
    }
  };
  const engine = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      const directory = url.searchParams.get("directory") ?? request.headers.get("x-opencode-directory") ?? "";
      requests.push({ path: url.pathname, method: request.method, directory, exists: existsSync(directory) });
      if (url.pathname === "/global/event") {
        let own: ReadableStreamDefaultController<Uint8Array> | undefined;
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) { own = controller; streams.add(controller); controller.enqueue(new TextEncoder().encode('data: {"payload":{"type":"server.connected","properties":{}}}\n\n')); },
          cancel() { if (own) streams.delete(own); },
        }), { headers: { "content-type": "text/event-stream" } });
      }
      if (url.pathname === "/instance/dispose" && request.method === "POST") {
        const failure = await beforeDispose?.();
        if (failure) return failure;
        queueMicrotask(() => emit(directory, { type: "server.instance.disposed", properties: { directory } }));
        return Response.json(true);
      }
      if (url.pathname === "/session/status") return Response.json(statuses);
      if (url.pathname === "/permission") return Response.json(permissions);
      if (url.pathname.endsWith("/prompt_async")) return new Response(null, { status: 204 });
      if (request.method === "POST" && url.pathname === "/session") {
        const createDirectory = url.searchParams.get("directory") ?? request.headers.get("x-opencode-directory") ?? "";
        createDirs.push(createDirectory);
        createDirectoryExists.push(existsSync(createDirectory));
        if (createReply === "rejected") return new Response("create rejected", { status: 400 });
        // 「回执不合法」模拟：状态行 200 到了，但拿不到会话 ID（响应体被截断/代理丢帧的等价物）。
        if (createReply === "invalid_receipt") return new Response("", { status: 200 });
        return Response.json({ id: "ses_new" });
      }
      return Response.json([]);
    },
  });
  stops.push(() => engine.stop(true));
  let engineBase = `http://127.0.0.1:${engine.port}`;
  // 用真实 socket 中断模拟丢失，避免 Bun.serve 把流错误转换成完整的 200 回执。
  if (createReply === "body_lost" || createReply === "connection_lost") {
    const sockets = new Set<Socket>();
    const broken = createHttpServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/global/event") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write('data: {"payload":{"type":"server.connected","properties":{}}}\n\n');
        return;
      }
      if (url.pathname === "/session" && request.method === "POST") {
        if (createReply === "connection_lost") { request.socket.destroy(); return; }
        response.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
        response.write('{"id":"ses_unknown"');
        setTimeout(() => response.destroy(), 30);
        return;
      }
      response.end("[]");
    });
    broken.on("connection", socket => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    await new Promise<void>(resolve => broken.listen(0, "127.0.0.1", resolve));
    const address = broken.address();
    if (!address || typeof address === "string") throw new Error("隔离故障服务未监听");
    engineBase = `http://127.0.0.1:${address.port}`;
    stops.push(() => {
      for (const socket of sockets) socket.destroy();
      broken.close();
    });
  }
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
      baseUrl: engineBase,
    }],
    authorizedRoots: [root],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const preparation = beforeInitialize ? createInstancePreparation({ engineGeneration: () => 1, realpath: async directory => directory, initialize: beforeInitialize }) : undefined;
  if (preparation) stops.push(() => preparation.dispose());
  const server = await startServer(config, preparation ? { instancePreparation: preparation } : {}) as Served;
  stops.push(() => server.stop(true));
  return { base: `http://127.0.0.1:${server.port}`, root, config, statuses, permissions, preparation, stop: () => server.stop(true), createDirs, createDirectoryExists, requests, emitIdle: (directory: string, sessionID: string) => emit(directory, { type: "session.idle", properties: { sessionID } }), connected: () => streams.size > 0 };
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("隔离引擎的已声明事件未完成");
    await Bun.sleep(5);
  }
}

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

const auth = { Authorization: "Bearer owt_test_token", "Content-Type": "application/json" };

type MapFile = { version: 1; sessions: Record<string, string>; pending: string[] };

async function readMap(root: string): Promise<MapFile> {
  return JSON.parse(await readFile(join(root, SESSION_SUBDIR_MAP_FILE), "utf8")) as MapFile;
}

describe("创建预留目录的结算", () => {
  test("引擎明确拒绝创建：空的自建目录被回收，票据清掉", async () => {
    const f = await fixture("rejected");
    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(400);
    expect(f.createDirs.length).toBe(1);
    const allocated = f.createDirs[0];
    expect(allocated.startsWith(f.root)).toBe(true);
    expect(existsSync(allocated)).toBe(false);
    expect(await readMap(f.root)).toEqual({ version: 1, sessions: {}, pending: [] });
  });

  test("创建成功：目录保留、写入会话映射，票据清掉", async () => {
    const f = await fixture("ok");
    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(200);
    const allocated = f.createDirs[0];
    expect(existsSync(allocated)).toBe(true);
    const mapping = await readMap(f.root);
    expect(mapping.sessions.ses_new).toBe(allocated.slice(f.root.length + 1));
    expect(mapping.pending).toEqual([]);
  });

  test("回执不合法（200 但拿不到会话 ID）：目录与票据都保留，交给下次启动补结算", async () => {
    const f = await fixture("invalid_receipt");
    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(200);
    // 结果未知：本次请求拿不到会话 ID，但绝不猜「引擎没建成」——不删目录、不清票据，
    // 下次启动按「目录内有几条会话行」补结算。
    const allocated = f.createDirs[0];
    expect(existsSync(allocated)).toBe(true);
    const mapping = await readMap(f.root);
    expect(mapping.sessions).toEqual({});
    expect(mapping.pending).toEqual([allocated.slice(f.root.length + 1)]);
  });
});

describe("内部会话目录复用（H4-01d(b)）", () => {
  const SOURCE_DIR = "2026-09-17-08-00-00";

  /** 复用判定的纯单测：请求头 + metadata 双层闸门；来源目录由服务端解析。 */
  function reuseConfig(root: string, enginePort: number): ServerConfig {
    return {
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
        baseUrl: `http://127.0.0.1:${enginePort}`,
      }],
      authorizedRoots: [root],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "cli",
      hostTokenSource: "cli",
      logFormat: "pretty",
      logRequests: false,
    };
  }

  function body(metadata: unknown): ArrayBuffer {
    return new TextEncoder().encode(JSON.stringify({ metadata })).buffer as ArrayBuffer;
  }

  test("没有来源头 ⇒ none（普通创建照旧分配新目录）", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-reuse-unit-"));
    roots.push(root);
    const config = reuseConfig(root, 1);
    expect(resolveReusedSessionDirectory({
      config, workspace: config.workspaces[0]!, sourceSessionId: null, body: undefined,
    })).toEqual({ kind: "none" });
  });

  test("有来源头但不是内部会话 ⇒ forbidden（普通会话不得共用产物目录）", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-reuse-unit-"));
    roots.push(root);
    const config = reuseConfig(root, 1);
    for (const metadata of [undefined, {}, { "mobilework.internal": "unknown-kind" }, { title: "x" }]) {
      expect(resolveReusedSessionDirectory({
        config, workspace: config.workspaces[0]!, sourceSessionId: "ses_src", body: body(metadata),
      })).toEqual({ kind: "forbidden" });
    }
  });

  test("内部会话 + 来源会话有映射 ⇒ 复用映射目录；来源解析不出来 ⇒ none（退化分配）", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-reuse-unit-"));
    roots.push(root);
    mkdirSync(join(root, SOURCE_DIR));
    await writeFile(
      join(root, SESSION_SUBDIR_MAP_FILE),
      JSON.stringify({ version: 1, sessions: { ses_src: SOURCE_DIR }, pending: [] }),
    );
    const config = reuseConfig(root, 1);
    const workspace = config.workspaces[0]!;
    const memoryBody = body({ "mobilework.internal": "memory" });
    expect(resolveReusedSessionDirectory({ config, workspace, sourceSessionId: "ses_src", body: memoryBody }))
      .toEqual({ kind: "reuse", directory: join(root, SOURCE_DIR) });
    // 来源会话没有映射（且 fanout 模式下没有 DB 自愈）⇒ 退化为分配新目录，而不是让创建失败。
    expect(resolveReusedSessionDirectory({ config, workspace, sourceSessionId: "ses_unknown", body: memoryBody }))
      .toEqual({ kind: "none" });
  });

  test("端到端：内部会话创建复用来源目录，不新建目录、不落票据", async () => {
    const f = await fixture("ok");
    mkdirSync(join(f.root, SOURCE_DIR));
    await writeFile(
      join(f.root, SESSION_SUBDIR_MAP_FILE),
      JSON.stringify({ version: 1, sessions: { ses_src: SOURCE_DIR }, pending: [] }),
    );

    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session`, {
      method: "POST",
      headers: { ...auth, [SESSION_DIRECTORY_SOURCE_HEADER]: "ses_src" },
      body: JSON.stringify({ metadata: { "mobilework.internal": "memory" } }),
    });
    expect(response.status).toBe(200);
    // 请求打到来源会话的目录（热实例），而不是新分配的日期目录。
    expect(f.createDirs).toEqual([join(f.root, SOURCE_DIR)]);
    // 工作区里没有多出任何时间目录，映射也没有新票据。
    expect((await readdir(f.root)).filter((name) => /^\d{4}-\d{2}-\d{2}/.test(name))).toEqual([SOURCE_DIR]);
    expect(await readMap(f.root)).toEqual({ version: 1, sessions: { ses_src: SOURCE_DIR }, pending: [] });
  });

  test("来源空目录已收起：整理创建前恢复同一目录，仍不分配独立目录或票据", async () => {
    const f = await fixture("ok");
    const store = new SessionSubdirStore(f.root);
    mkdirSync(join(f.root, SOURCE_DIR));
    store.bind("ses_src", SOURCE_DIR);
    expect(store.releaseEmptyBoundDir("ses_src")).toBe(true);
    expect(existsSync(join(f.root, SOURCE_DIR))).toBe(false);

    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session`, {
      method: "POST",
      headers: { ...auth, [SESSION_DIRECTORY_SOURCE_HEADER]: "ses_src" },
      body: JSON.stringify({ metadata: { "mobilework.internal": "memory" } }),
    });
    expect(response.status).toBe(200);
    expect(f.createDirs).toEqual([join(f.root, SOURCE_DIR)]);
    expect(f.createDirectoryExists).toEqual([true]);
    expect((await readdir(f.root)).filter((name) => /^\d{4}-\d{2}-\d{2}/.test(name))).toEqual([SOURCE_DIR]);
    expect(await readMap(f.root)).toEqual({ version: 1, sessions: { ses_src: SOURCE_DIR }, pending: [] });
  });

  test("复用发送再次确保来源目录；成功删除整理才释放保护", async () => {
    const f = await fixture("ok");
    const store = new SessionSubdirStore(f.root);
    mkdirSync(join(f.root, SOURCE_DIR));
    store.bind("ses_src", SOURCE_DIR);
    const create = await fetch(`${f.base}/workspace/ws_1/opencode/session`, { method: "POST", headers: { ...auth, [SESSION_DIRECTORY_SOURCE_HEADER]: "ses_src" }, body: JSON.stringify({ metadata: { "mobilework.internal": "memory" } }) });
    expect(create.status).toBe(200);
    expect(store.releaseEmptyBoundDir("ses_src")).toBe(false);
    await rm(join(f.root, SOURCE_DIR), { recursive: true });
    const send = await fetch(`${f.base}/workspace/ws_1/opencode/session/ses_new/prompt_async`, { method: "POST", headers: auth, body: JSON.stringify({ parts: [] }) });
    expect(send.status).toBe(204);
    expect(f.requests.filter((request) => request.path.endsWith("/prompt_async"))).toEqual([{ path: "/session/ses_new/prompt_async", method: "POST", directory: join(f.root, SOURCE_DIR), exists: true }]);
    expect(store.releaseEmptyBoundDir("ses_src")).toBe(false);
    const deleted = await fetch(`${f.base}/workspace/ws_1/opencode/session/ses_new`, { method: "DELETE", headers: auth });
    expect(deleted.status).toBe(200);
    expect(store.releaseEmptyBoundDir("ses_src")).toBe(true);
    expect(await readMap(f.root)).toEqual({ version: 1, sessions: { ses_src: SOURCE_DIR }, pending: [] });
  });

  test("内部创建被明确拒绝后释放来源保护，空目录仍可收起", async () => {
    const f = await fixture("rejected");
    const store = new SessionSubdirStore(f.root);
    mkdirSync(join(f.root, SOURCE_DIR));
    store.bind("ses_src", SOURCE_DIR);
    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session`, { method: "POST", headers: { ...auth, [SESSION_DIRECTORY_SOURCE_HEADER]: "ses_src" }, body: JSON.stringify({ metadata: { "mobilework.internal": "memory" } }) });
    expect(response.status).toBe(400);
    expect(store.releaseEmptyBoundDir("ses_src")).toBe(true);
    expect(await readMap(f.root)).toEqual({ version: 1, sessions: { ses_src: SOURCE_DIR }, pending: [] });
  });

  const uncertainOutcomes: Array<"invalid_receipt" | "body_lost" | "connection_lost"> = ["invalid_receipt", "body_lost", "connection_lost"];
  for (const outcome of uncertainOutcomes) {
    test(`内部创建${outcome}结果不确定时保留来源保护，来源确定解绑后回收`, async () => {
      const f = await fixture(outcome);
      const store = new SessionSubdirStore(f.root);
      mkdirSync(join(f.root, SOURCE_DIR));
      store.bind("ses_src", SOURCE_DIR);
      const response = await fetch(`${f.base}/workspace/ws_1/opencode/session`, { method: "POST", headers: { ...auth, [SESSION_DIRECTORY_SOURCE_HEADER]: "ses_src" }, body: JSON.stringify({ metadata: { "mobilework.internal": "memory" } }) });
      expect(response.status).toBe(outcome === "invalid_receipt" ? 200 : 500);
      expect(store.releaseEmptyBoundDir("ses_src")).toBe(false);
      expect(existsSync(join(f.root, SOURCE_DIR))).toBe(true);
      expect(store.unbindSession("ses_src")).toBe(SOURCE_DIR);
      store.bind("ses_src", SOURCE_DIR);
      expect(store.releaseEmptyBoundDir("ses_src")).toBe(true);
    });
  }

  test("来源解绑后整理发送明确失败，不重建旧目录或调用引擎", async () => {
    const f = await fixture("ok");
    const store = new SessionSubdirStore(f.root);
    mkdirSync(join(f.root, SOURCE_DIR));
    store.bind("ses_src", SOURCE_DIR);
    const created = await fetch(`${f.base}/workspace/ws_1/opencode/session`, { method: "POST", headers: { ...auth, [SESSION_DIRECTORY_SOURCE_HEADER]: "ses_src" }, body: JSON.stringify({ metadata: { "mobilework.internal": "memory" } }) });
    expect(created.status).toBe(200);
    expect(store.unbindSession("ses_src")).toBe(SOURCE_DIR);
    await rm(join(f.root, SOURCE_DIR), { recursive: true });
    const sent = await fetch(`${f.base}/workspace/ws_1/opencode/session/ses_new/prompt_async`, { method: "POST", headers: auth, body: JSON.stringify({ parts: [] }) });
    expect(sent.status).toBe(404);
    expect((await sent.json()).causeCode).toBe("session_directory_source_unavailable");
    expect(f.requests.filter((request) => request.path.endsWith("/prompt_async"))).toEqual([]);
    expect(existsSync(join(f.root, SOURCE_DIR))).toBe(false);
  });

  test("来源目录归新登记的嵌套工作区所有时，不跨工作区恢复它", async () => {
    const f = await fixture("ok");
    const store = new SessionSubdirStore(f.root);
    mkdirSync(join(f.root, SOURCE_DIR));
    store.bind("ses_src", SOURCE_DIR);
    expect(store.releaseEmptyBoundDir("ses_src")).toBe(true);
    f.config.workspaces.push({ id: "ws_nested", name: "Nested", path: join(f.root, SOURCE_DIR), preset: "starter", workspaceType: "local" });
    expect(resolveReusedSessionDirectory({ config: f.config, workspace: f.config.workspaces[0]!, sourceSessionId: "ses_src", body: body({ "mobilework.internal": "memory" }) })).toEqual({ kind: "none" });
    expect(existsSync(join(f.root, SOURCE_DIR))).toBe(false);
  });

  test("无前台事件流：内部占用期间保留，删除后不依赖额外idle即可收起", async () => {
    const f = await fixture("ok");
    await until(f.connected);
    const store = new SessionSubdirStore(f.root);
    mkdirSync(join(f.root, SOURCE_DIR));
    store.bind("ses_src", SOURCE_DIR);
    const created = await fetch(`${f.base}/workspace/ws_1/opencode/session`, { method: "POST", headers: { ...auth, [SESSION_DIRECTORY_SOURCE_HEADER]: "ses_src" }, body: JSON.stringify({ metadata: { "mobilework.internal": "memory" } }) });
    expect(created.status).toBe(200);
    const ordinary = store.allocateTimestampDir();
    store.bind("ses_ordinary", ordinary);
    f.emitIdle(join(f.root, SOURCE_DIR), "ses_src");
    f.emitIdle(join(f.root, ordinary), "ses_ordinary");
    await until(() => !existsSync(join(f.root, ordinary)));
    expect(existsSync(join(f.root, SOURCE_DIR))).toBe(true);
    expect(f.requests.filter((request) => request.path === "/instance/dispose").map((request) => request.directory)).toEqual([join(f.root, ordinary)]);
    const deleted = await fetch(`${f.base}/workspace/ws_1/opencode/session/ses_new`, { method: "DELETE", headers: auth });
    expect(deleted.status).toBe(200);
    await until(() => !existsSync(join(f.root, SOURCE_DIR)));
    expect(f.requests.filter((request) => request.path === "/global/event")).toHaveLength(1);
  });

  test("内部idle回收尚在排队时删除整理，仍能收起来源空目录", async () => {
    const f = await fixture("ok");
    await until(f.connected);
    const store = new SessionSubdirStore(f.root);
    mkdirSync(join(f.root, SOURCE_DIR));
    store.bind("ses_src", SOURCE_DIR);
    const created = await fetch(`${f.base}/workspace/ws_1/opencode/session`, { method: "POST", headers: { ...auth, [SESSION_DIRECTORY_SOURCE_HEADER]: "ses_src" }, body: JSON.stringify({ metadata: { "mobilework.internal": "memory" } }) });
    expect(created.status).toBe(200);
    f.emitIdle(join(f.root, SOURCE_DIR), "ses_new");
    await Bun.sleep(30);
    const deleted = await fetch(`${f.base}/workspace/ws_1/opencode/session/ses_new`, { method: "DELETE", headers: auth });
    expect(deleted.status).toBe(200);
    await until(() => !existsSync(join(f.root, SOURCE_DIR)));
    expect(f.requests.filter(request => request.path === "/instance/dispose")).toHaveLength(1);
  });

  test("实例释放被拒绝时保留空目录，不把失败当成可删除", async () => {
    const f = await fixture("ok", async () => new Response("busy", { status: 409 }));
    await until(f.connected);
    const store = new SessionSubdirStore(f.root);
    const dir = store.allocateTimestampDir();
    store.bind("ses_source", dir);
    f.emitIdle(join(f.root, dir), "ses_source");
    await until(() => f.requests.some(request => request.path === "/instance/dispose"));
    await Bun.sleep(100);
    expect(existsSync(join(f.root, dir))).toBe(true);
  });

  test("整理删除时来源已重新运行，不释放实例或收起目录", async () => {
    const f = await fixture("ok");
    const store = new SessionSubdirStore(f.root);
    const dir = store.allocateTimestampDir();
    store.bind("ses_src", dir);
    const created = await fetch(`${f.base}/workspace/ws_1/opencode/session`, { method: "POST", headers: { ...auth, [SESSION_DIRECTORY_SOURCE_HEADER]: "ses_src" }, body: JSON.stringify({ metadata: { "mobilework.internal": "memory" } }) });
    expect(created.status).toBe(200);
    f.statuses.ses_src = { type: "busy" };
    const deleted = await fetch(`${f.base}/workspace/ws_1/opencode/session/ses_new`, { method: "DELETE", headers: auth });
    expect(deleted.status).toBe(200);
    await Bun.sleep(550);
    expect(existsSync(join(f.root, dir))).toBe(true);
    expect(f.requests.some(request => request.path === "/instance/dispose")).toBe(false);
  });

  test("释放等待期间来源绑定改到新目录，不删除新目录或旧目录", async () => {
    const disposing = deferred();
    const finish = deferred();
    const f = await fixture("ok", async () => { disposing.resolve(); await finish.promise; });
    await until(f.connected);
    const store = new SessionSubdirStore(f.root);
    const oldDir = store.allocateTimestampDir();
    store.bind("ses_source", oldDir);
    f.emitIdle(join(f.root, oldDir), "ses_source");
    await disposing.promise;
    store.unbindSession("ses_source");
    const newDir = store.allocateTimestampDir();
    store.bind("ses_source", newDir);
    finish.resolve();
    await Bun.sleep(100);
    expect(existsSync(join(f.root, oldDir))).toBe(true);
    expect(existsSync(join(f.root, newDir))).toBe(true);
  });

  test("释放等待期间目录成为新工作区，不再收起该目录", async () => {
    const disposing = deferred();
    const finish = deferred();
    const f = await fixture("ok", async () => { disposing.resolve(); await finish.promise; });
    await until(f.connected);
    const store = new SessionSubdirStore(f.root);
    const dir = store.allocateTimestampDir();
    store.bind("ses_source", dir);
    f.emitIdle(join(f.root, dir), "ses_source");
    await disposing.promise;
    f.config.workspaces.push({ id: "ws_nested", name: "Nested", path: join(f.root, dir), preset: "starter", workspaceType: "local" });
    finish.resolve();
    await Bun.sleep(100);
    expect(existsSync(join(f.root, dir))).toBe(true);
  });

  test("空目录释放同时清除协调器就绪事实，下一次使用重新准备实例", async () => {
    let initialized = 0;
    const f = await fixture("ok", undefined, async () => { initialized += 1; });
    const store = new SessionSubdirStore(f.root);
    const dir = store.allocateTimestampDir();
    store.bind("ses_source", dir);
    const send = () => fetch(`${f.base}/workspace/ws_1/opencode/session/ses_source/prompt_async`, { method: "POST", headers: auth, body: JSON.stringify({ parts: [] }) });
    expect((await send()).status).toBe(204);
    expect(initialized).toBe(1);
    await until(f.connected);
    f.emitIdle(join(f.root, dir), "ses_source");
    await until(() => !existsSync(join(f.root, dir)));
    expect(f.preparation?.getSnapshot()).toEqual([]);
    expect((await send()).status).toBe(204);
    expect(initialized).toBe(2);
  });

  test("初始化期间迟到idle不会拆掉新请求正在准备的实例", async () => {
    const initializing = deferred();
    const finish = deferred();
    const f = await fixture("ok", undefined, async () => { initializing.resolve(); await finish.promise; });
    const store = new SessionSubdirStore(f.root);
    const dir = store.allocateTimestampDir();
    store.bind("ses_source", dir);
    const sending = fetch(`${f.base}/workspace/ws_1/opencode/session/ses_source/prompt_async`, { method: "POST", headers: auth, body: JSON.stringify({ parts: [] }) });
    await initializing.promise;
    await until(f.connected);
    f.emitIdle(join(f.root, dir), "ses_source");
    await Bun.sleep(450);
    expect(f.requests.some(request => request.path === "/instance/dispose")).toBe(false);
    finish.resolve();
    expect((await sending).status).toBe(204);
    expect(f.requests.some(request => request.path === "/instance/dispose")).toBe(false);
    expect(existsSync(join(f.root, dir))).toBe(true);
  });

  test.each([{ sessionID: "ses_child", id: "permission_child" }, {}])("同目录子会话或无法识别的待确认项阻止回收：%j", async pending => {
    const f = await fixture("ok");
    await until(f.connected);
    const store = new SessionSubdirStore(f.root);
    const dir = store.allocateTimestampDir();
    store.bind("ses_source", dir);
    f.permissions.push(pending);
    f.emitIdle(join(f.root, dir), "ses_source");
    await until(() => f.requests.some(request => request.path === "/permission"));
    await Bun.sleep(50);
    expect(f.requests.some(request => request.path === "/instance/dispose")).toBe(false);
    expect(existsSync(join(f.root, dir))).toBe(true);
  });

  test("服务在释放已发送后停止，即使迟到确认也保留目录", async () => {
    const disposing = deferred();
    const finish = deferred();
    const f = await fixture("ok", async () => { disposing.resolve(); await finish.promise; });
    await until(f.connected);
    const store = new SessionSubdirStore(f.root);
    const dir = store.allocateTimestampDir();
    store.bind("ses_source", dir);
    f.emitIdle(join(f.root, dir), "ses_source");
    await disposing.promise;
    await f.stop();
    finish.resolve();
    await Bun.sleep(50);
    expect(existsSync(join(f.root, dir))).toBe(true);
  });

  test("服务停止取消已经排期的空目录回收", async () => {
    const f = await fixture("ok");
    await until(f.connected);
    const store = new SessionSubdirStore(f.root);
    const dir = store.allocateTimestampDir();
    store.bind("ses_source", dir);
    f.emitIdle(join(f.root, dir), "ses_source");
    await Bun.sleep(30);
    await f.stop();
    await Bun.sleep(500);
    expect(existsSync(join(f.root, dir))).toBe(true);
    expect(f.requests.some(request => request.path === "/instance/dispose")).toBe(false);
  });

  test("实例准备期间来源解绑：实际创建前复核，不请求引擎或保留无主占用", async () => {
    const preparing = deferred();
    const ready = deferred();
    const f = await fixture("ok", undefined, async () => { preparing.resolve(); await ready.promise; });
    const store = new SessionSubdirStore(f.root);
    const dir = store.allocateTimestampDir();
    store.bind("ses_src", dir);
    const creating = fetch(`${f.base}/workspace/ws_1/opencode/session`, { method: "POST", headers: { ...auth, [SESSION_DIRECTORY_SOURCE_HEADER]: "ses_src" }, body: JSON.stringify({ metadata: { "mobilework.internal": "memory" } }) });
    await preparing.promise;
    store.unbindSession("ses_src");
    await rm(join(f.root, dir), { recursive: true });
    ready.resolve();
    expect((await creating).status).toBe(404);
    expect(f.createDirs).toEqual([]);
    expect(existsSync(join(f.root, dir))).toBe(false);
    store.bind("ses_src", dir);
    store.ensureBoundDir("ses_src");
    expect(store.releaseEmptyBoundDir("ses_src")).toBe(true);
  });

  test("普通消息等待已开始的释放，再恢复目录发送", async () => {
    const disposing = deferred();
    const finish = deferred();
    const f = await fixture("ok", async () => { disposing.resolve(); await finish.promise; });
    await until(f.connected);
    const store = new SessionSubdirStore(f.root);
    const dir = store.allocateTimestampDir();
    store.bind("ses_src", dir);
    f.emitIdle(join(f.root, dir), "ses_src");
    await disposing.promise;
    const sending = fetch(`${f.base}/workspace/ws_1/opencode/session/ses_src/prompt_async`, { method: "POST", headers: auth, body: JSON.stringify({ parts: [] }) });
    await Bun.sleep(30);
    expect(f.requests.some(request => request.path.endsWith("/prompt_async"))).toBe(false);
    finish.resolve();
    expect((await sending).status).toBe(204);
    expect(f.requests.filter(request => request.path.endsWith("/prompt_async")).map(request => request.exists)).toEqual([true]);
    expect(existsSync(join(f.root, dir))).toBe(true);
  });

  test("idle释放已在途时开始整理：旧释放完成后仍保留真实cwd，新建请求只用来源目录", async () => {
    const disposing = deferred();
    const finishDispose = deferred();
    const f = await fixture("ok", async () => { disposing.resolve(); await finishDispose.promise; });
    await until(f.connected);
    const store = new SessionSubdirStore(f.root);
    mkdirSync(join(f.root, SOURCE_DIR));
    store.bind("ses_src", SOURCE_DIR);
    f.emitIdle(join(f.root, SOURCE_DIR), "ses_src");
    await disposing.promise;
    const creating = fetch(`${f.base}/workspace/ws_1/opencode/session`, { method: "POST", headers: { ...auth, [SESSION_DIRECTORY_SOURCE_HEADER]: "ses_src" }, body: JSON.stringify({ metadata: { "mobilework.internal": "memory" } }) });
    await until(() => store.emptyFlatBoundDirectory("ses_src") === null);
    finishDispose.resolve();
    expect((await creating).status).toBe(200);
    expect(f.createDirs).toEqual([join(f.root, SOURCE_DIR)]);
    expect(f.createDirectoryExists).toEqual([true]);
    expect(existsSync(join(f.root, SOURCE_DIR))).toBe(true);
    expect(await readMap(f.root)).toEqual({ version: 1, sessions: { ses_src: SOURCE_DIR }, pending: [] });
  });

  test("等待旧释放时来源被删除解绑：不得继续创建整理，也不复活旧目录", async () => {
    const disposing = deferred();
    const finishDispose = deferred();
    const f = await fixture("ok", async () => { disposing.resolve(); await finishDispose.promise; });
    await until(f.connected);
    const store = new SessionSubdirStore(f.root);
    mkdirSync(join(f.root, SOURCE_DIR));
    store.bind("ses_src", SOURCE_DIR);
    f.emitIdle(join(f.root, SOURCE_DIR), "ses_src");
    await until(() => f.requests.some((request) => request.path === "/instance/dispose"));
    await disposing.promise;
    const creating = fetch(`${f.base}/workspace/ws_1/opencode/session`, { method: "POST", headers: { ...auth, [SESSION_DIRECTORY_SOURCE_HEADER]: "ses_src" }, body: JSON.stringify({ metadata: { "mobilework.internal": "memory" } }) });
    try {
      await until(() => store.emptyFlatBoundDirectory("ses_src") === null);
      expect(store.unbindSession("ses_src")).toBe(SOURCE_DIR);
      await rm(join(f.root, SOURCE_DIR), { recursive: true });
    } finally { finishDispose.resolve(); }
    const response = await creating;
    expect(response.status).toBe(404);
    expect((await response.json()).causeCode).toBe("session_directory_source_unavailable");
    expect(f.createDirs).toEqual([]);
    expect(existsSync(join(f.root, SOURCE_DIR))).toBe(false);
  });

  test("端到端：带来源头但 metadata 不是内部会话 ⇒ 400，零引擎请求、零目录副作用", async () => {
    const f = await fixture("ok");
    const response = await fetch(`${f.base}/workspace/ws_1/opencode/session`, {
      method: "POST",
      headers: { ...auth, [SESSION_DIRECTORY_SOURCE_HEADER]: "ses_src" },
      body: JSON.stringify({ title: "普通会话" }),
    });
    expect(response.status).toBe(400);
    expect((await response.json()).causeCode).toBe("session_directory_reuse_forbidden");
    // 拒绝早于任何引擎请求，也早于任何目录分配（工作区里不会多出时间目录、不会写映射）。
    expect(f.createDirs).toEqual([]);
    expect((await readdir(f.root)).filter((name) => /^\d{4}-\d{2}-\d{2}/.test(name))).toEqual([]);
    expect(existsSync(join(f.root, SESSION_SUBDIR_MAP_FILE))).toBe(false);
  });
});
