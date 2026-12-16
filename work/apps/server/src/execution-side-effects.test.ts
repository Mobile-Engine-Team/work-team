import { afterEach, expect, spyOn, test } from "bun:test";
import { EnvService, type EnvRecord } from "./env-file.js";
import { ApiError } from "./errors.js";
import type { ServerConfig } from "./types.js";
import { initializeServerFileScope, setServerFileRunner } from "./server-file-scope.js";
import { callOpenAiImageGenerationExtensionAction } from "./extensions/openai-image-generation.js";
import { disposeOpencodeInstanceAndWait } from "./opencode-instance-dispose.js";
import { closeEngineEventHubsForTests } from "./engine-event-hub.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  closeEngineEventHubsForTests();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function imageFixture() {
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "client", hostToken: "host", corsOrigins: ["*"],
    configPath: "/review-account/server.json", defaultWorkspaceBootstrap: { state: "completed" },
    workspaces: [{ id: "ws", name: "工作区", path: "/review-workspace", preset: "starter", workspaceType: "local" }],
    authorizedRoots: ["/review-workspace"], readOnly: false, startedAt: 0,
    tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false,
  };
  let current = true;
  config.assertExecutionCurrent = () => { if (!current) throw new Error("已撤销身份"); };
  initializeServerFileScope(config, { OPENAI_API_KEY: "review-account-A" });
  let writes = 0;
  setServerFileRunner(config, async () => { writes++; throw new Error("本用例不应落盘"); }, () => {});
  const env = new EnvService({ path: "/review-unused-env.json" });
  const reading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<EnvRecord[]>();
  const list = spyOn(env, "list").mockImplementation(() => { reading.resolve(); return release.promise; });
  cleanups.push(() => { release.resolve([]); list.mockRestore(); });
  const authorizations: Array<string | null> = [];
  const transport = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (_input: RequestInfo | URL, init?: RequestInit) => {
    authorizations.push(new Headers(init?.headers).get("authorization"));
    return Response.json({ error: { message: "测试在生成前结束" } }, { status: 503 });
  }, { preconnect: fetch.preconnect }));
  cleanups.push(() => transport.mockRestore());
  return { config, reading: reading.promise, release: () => release.resolve([]), authorizations,
    revoke: () => { current = false; }, writes: () => writes,
    generate: () => callOpenAiImageGenerationExtensionAction(config, env, "image_generate", { prompt: "旧请求" }, { directory: "/review-workspace" }),
  };
}

test("图片动作读取密钥期间换号，旧请求不能发往外部服务", async () => {
  const h = imageFixture();
  const result = h.generate().catch(error => error);
  await h.reading;
  h.revoke();
  h.release();
  expect(await result).toMatchObject({ code: "execution_identity_stale" });
  expect(h.authorizations).toEqual([]);
  expect(h.writes()).toBe(0);
});

test("图片动作读取密钥期间工作区改址，不能发送或在旧位置落盘", async () => {
  const h = imageFixture();
  const result = h.generate().catch(error => error);
  await h.reading;
  h.config.workspaces = h.config.workspaces.map(workspace => ({ ...workspace, path: "/review-workspace-moved" }));
  h.release();
  expect(await result).toMatchObject({ code: "workspace_changed" });
  expect(h.authorizations).toEqual([]);
  expect(h.writes()).toBe(0);
});

test("图片动作保留服务创建时的密钥来源，不跟随进程环境变化", async () => {
  const h = imageFixture();
  const before = process.env.OPENAI_API_KEY;
  cleanups.push(() => { if (before === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = before; });
  const result = h.generate().catch(error => error);
  await h.reading;
  process.env.OPENAI_API_KEY = "review-account-B";
  h.release();
  expect(await result).toMatchObject({ code: "openai_image_generation_failed", status: 503 });
  expect(h.authorizations).toEqual(["Bearer review-account-A"]);
  expect(h.writes()).toBe(0);
});

function disposalTransport() {
  const connected = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
  const posts: string[] = [];
  const encoder = new TextEncoder();
  const emit = (stream: ReadableStreamDefaultController<Uint8Array>, type: string) => stream.enqueue(encoder.encode(
    `data: ${JSON.stringify({ directory: "/review-dir", payload: { type, properties: {} } })}\n\n`,
  ));
  const transport = Object.assign(async (input: RequestInfo | URL) => {
    const request = input instanceof Request ? input : new Request(input);
    const url = new URL(request.url);
    if (url.pathname === "/global/event") {
      return new Response(new ReadableStream<Uint8Array>({ start: controller => connected.resolve(controller) }),
        { headers: { "content-type": "text/event-stream" } });
    }
    if (url.pathname === "/instance/dispose") {
      posts.push(url.pathname);
      return Response.json({ ok: true });
    }
    throw new Error(`意外请求 ${url.pathname}`);
  }, { preconnect: fetch.preconnect });
  return { transport, connected: connected.promise, posts, emit };
}

test("释放实例等待共享订阅握手期间失效，不发出 dispose 且保留原错误", async () => {
  const h = disposalTransport();
  let current = true;
  const stale = new ApiError(409, "workspace_changed", "原工作区已变化");
  const pending = disposeOpencodeInstanceAndWait({
    baseUrl: "http://dispose-handshake-review.test", directory: "/review-dir", headers: {},
    fetchImpl: h.transport, budgetMs: 1000,
    assertCurrent: () => { if (!current) throw stale; },
  }).catch(error => error);
  const stream = await h.connected;
  current = false;
  h.emit(stream, "server.connected");
  expect(await pending).toBe(stale);
  expect(h.posts).toEqual([]);
});

test("释放实例独占队列中的失效调用不发送，也不污染共享订阅后续合法调用", async () => {
  const h = disposalTransport();
  const target = { baseUrl: "http://dispose-queue-review.test", directory: "/review-dir", headers: {}, fetchImpl: h.transport, budgetMs: 1000 };
  const first = disposeOpencodeInstanceAndWait(target);
  const stream = await h.connected;
  h.emit(stream, "server.connected");
  for (let n = 0; n < 100 && h.posts.length === 0; n++) await Bun.sleep(1);
  expect(h.posts).toHaveLength(1);
  const stale = new ApiError(409, "workspace_changed", "原工作区已变化");
  const queued = disposeOpencodeInstanceAndWait({ ...target, assertCurrent: () => { throw stale; } }).catch(error => error);
  h.emit(stream, "server.instance.disposed");
  await first;
  expect(await queued).toBe(stale);
  expect(h.posts).toHaveLength(1);
  const next = disposeOpencodeInstanceAndWait(target);
  for (let n = 0; n < 100 && h.posts.length < 2; n++) await Bun.sleep(1);
  expect(h.posts).toHaveLength(2);
  h.emit(stream, "server.instance.disposed");
  await next;
});
