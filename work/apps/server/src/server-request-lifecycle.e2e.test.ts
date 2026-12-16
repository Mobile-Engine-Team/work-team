import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "./server.js";
import { ConfigurationReloadCoordinator } from "./configuration-reload.js";
import { closeEngineEventHubsForTests } from "./engine-event-hub.js";
import type { ServerConfig } from "./types.js";
import { createPromptMessageId, createPromptPartId } from "@openwork/types/prompt-request-id";

const rootMessageId = createPromptMessageId();

const cleanup: Array<() => unknown | Promise<unknown>> = [];
afterEach(async () => {
  closeEngineEventHubsForTests();
  for (const operation of cleanup.splice(0).reverse()) await operation();
});
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
async function until(check: () => boolean) {
  for (let n = 0; n < 400 && !check(); n++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

async function fixture(remote = false, beforeEngineRequest?: (request: Request) => Promise<void>) {
  const outputs = fileURLToPath(new URL("../outputs/", import.meta.url));
  await mkdir(outputs, { recursive: true });
  const root = await mkdtemp(join(outputs, "request-lifecycle-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  const requests: Array<{ path: string; auth: string | null; directory: string }> = [];
  const prompts: Array<Record<string, unknown>> = [];
  const messages: Array<{ info: Record<string, unknown>; parts: unknown[] }> = [];
  let busy = false;
  const emit = (event: unknown) => {
    for (const stream of streams) stream.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
  };
  const engine = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    await beforeEngineRequest?.(request);
    const url = new URL(request.url);
    const directory = url.searchParams.get("directory") ?? request.headers.get("x-opencode-directory") ?? "";
    requests.push({ path: url.pathname, auth: request.headers.get("authorization"), directory });
    if (url.pathname === "/event" || url.pathname === "/global/event") {
      let own: ReadableStreamDefaultController<Uint8Array>;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          own = controller;
          if (url.pathname === "/event") streams.add(controller);
          const event = { type: "server.connected", properties: {} };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(url.pathname === "/event" ? event : { payload: event })}\n\n`));
        },
        cancel() { streams.delete(own); },
      }), { headers: { "content-type": "text/event-stream" } });
    }
    if (url.pathname.endsWith("/prompt_async")) {
      const body: Record<string, unknown> = await request.json();
      prompts.push(body);
      messages.push({ info: { id: body.messageID, sessionID: "ses_test", role: "user", time: { created: 1 }, agent: "build", model: { providerID: "provider", modelID: "model" } }, parts: [] });
      busy = true;
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith("/message")) return Response.json(messages);
    if (url.pathname.includes("/message/")) {
      const message = messages.find(item => item.info.id === url.pathname.split("/").at(-1));
      return message ? Response.json(message) : Response.json({ error: "not_found" }, { status: 404 });
    }
    if (url.pathname.endsWith("/abort")) { busy = false; return Response.json(true); }
    if (url.pathname === "/session/status") return Response.json({ ses_test: { type: busy ? "busy" : "idle" } });
    if (url.pathname === "/global/health") return Response.json({ healthy: true, version: "test" });
    return Response.json([]);
  } });
  cleanup.push(() => engine.stop(true));
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "client", hostToken: "host", corsOrigins: ["*"],
    configPath: join(root, "server.json"), defaultWorkspaceBootstrap: { state: "completed" },
    workspaces: [{ id: "ws", name: "工作区", path: root, preset: "starter", workspaceType: remote ? "remote" : "local", remoteType: "opencode", baseUrl: `http://127.0.0.1:${engine.port}`, opencodeUsername: "user", opencodePassword: "old" }],
    authorizedRoots: [root], readOnly: false, startedAt: Date.now(), tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false,
  };
  const server = await startServer(config);
  cleanup.push(() => server.stop());
  const request = (path: string, method = "POST", body?: unknown) => fetch(`http://127.0.0.1:${server.port}${path}`, {
    method, headers: { Authorization: "Bearer client", "X-OpenWork-Host-Token": "host", "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { root, config, server, requests, prompts, messages, request,
    length() {
      const info = { id: "msg_length", sessionID: "ses_test", role: "assistant", parentID: rootMessageId, time: { created: 2, completed: 3 }, finish: "length", tokens: { output: 100 } };
      messages.push({ info, parts: [{ type: "text", text: "已完成部分" }] });
      emit({ type: "message.updated", properties: { info } });
      busy = false;
      emit({ type: "session.status", properties: { sessionID: "ses_test", status: { type: "idle" } } });
    },
  };
}

test("服务封口后，续跑关闭仍可向固定旧会话发出停止", async () => {
  const f = await fixture();
  const response = await f.request("/workspace/ws/opencode/session/ses_test/prompt_async", "POST", { messageID: rootMessageId, parts: [{ id: createPromptPartId(), type: "text", text: "开始" }] });
  expect(response.status).toBe(204);
  f.length();
  await until(() => f.prompts.length === 2);
  await f.server.stop();
  const aborts = f.requests.filter(request => request.path.endsWith("/abort"));
  expect(aborts).toHaveLength(1);
  expect(aborts[0]).toMatchObject({ path: "/session/ses_test/abort", auth: `Basic ${Buffer.from("user:old").toString("base64")}`, directory: f.root });
});

test("远程工作区改凭据时，读请求体期间的旧请求不能向旧目标发送", async () => {
  const f = await fixture(true);
  const entered = gate(), release = gate();
  const original = Request.prototype.arrayBuffer;
  const read = spyOn(Request.prototype, "arrayBuffer").mockImplementation(async function(this: Request) {
    if (this.url.includes("/workspace/ws/opencode/session/ses_test/prompt_async")) {
      entered.resolve();
      await release.promise;
    }
    return original.call(this);
  });
  try {
    const pending = f.request("/workspace/ws/opencode/session/ses_test/prompt_async", "POST", { parts: [] });
    await entered.promise;
    const update = await f.request("/workspaces/ws/remote", "PATCH", { opencodePassword: "new" });
    expect(update.status).toBe(200);
    release.resolve();
    const response = await pending;
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ causeCode: "workspace_changed" });
    expect(f.prompts).toHaveLength(0);
  } finally { release.resolve(); read.mockRestore(); }
});

test("同地址凭据重启返回受理编号，旧请求不能借用新引擎代次下单", async () => {
  const f = await fixture();
  let generation = 1;
  let completed = false;
  const completion = gate();
  f.config.engineControl = {
    generation: () => generation, availability: () => "ready", attempts: () => ({ used: 0, max: 5 }), lastError: () => null,
    restart: async () => {
      generation++;
      void completion.promise.then(() => { completed = true; });
      return "restart-operation";
    },
  };
  const entered = gate(), release = gate();
  const original = Request.prototype.arrayBuffer;
  const read = spyOn(Request.prototype, "arrayBuffer").mockImplementation(async function(this: Request) {
    if (this.url.includes("/workspace/ws/opencode/session/ses_test/prompt_async")) { entered.resolve(); await release.promise; }
    return original.call(this);
  });
  try {
    const pending = f.request("/workspace/ws/opencode/session/ses_test/prompt_async", "POST", { messageID: rootMessageId, parts: [{ id: createPromptPartId(), type: "text", text: "旧操作" }] });
    await entered.promise;
    const accepted = await f.request("/engine/runtime/restart");
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toMatchObject({ operationId: "restart-operation" });
    expect(completed).toBe(false);
    release.resolve();
    const response = await pending;
    expect(response.status).toBe(409);
    expect(f.prompts).toHaveLength(0);
    expect(f.requests.some(request => request.path === "/event")).toBe(false);
  } finally { release.resolve(); completion.resolve(); read.mockRestore(); }
});

for (const change of ["关闭", "身份撤销"] as const) {
  test(`重载等待配置读取时${change}，不能迟到释放实例`, async () => {
    const reading = gate(), release = gate();
    const f = await fixture(false, async request => {
      if (new URL(request.url).pathname === "/config") { reading.resolve(); await release.promise; }
    });
    const coordinate = spyOn(ConfigurationReloadCoordinator.prototype, "coordinate");
    const read = f.request("/workspace/ws/opencode/config", "GET").catch(() => null);
    try {
      await reading.promise;
      const pending = f.request("/workspace/ws/engine/reload?force=true", "POST", {}).catch(() => null);
      await until(() => coordinate.mock.calls.length > 0);
      if (change === "关闭") await f.server.stop();
      else f.config.assertExecutionCurrent = () => { throw new Error("原身份已撤销"); };
      release.resolve();
      await read;
      const response = await pending;
      if (change === "身份撤销") {
        expect(response?.status).toBe(409);
        expect(await response?.json()).toMatchObject({ causeCode: "execution_identity_stale" });
      }
      expect(f.requests.filter(request => request.path === "/instance/dispose")).toHaveLength(0);
    } finally { release.resolve(); coordinate.mockRestore(); }
  });
}


async function registeredRemoteFixture() {
  const f = await fixture(true);
  const source = f.config.workspaces[0];
  const connection = { baseUrl: source.baseUrl, remoteType: "opencode", directory: f.root };
  expect((await f.request("/workspaces/remote", "POST", connection)).status).toBe(201);
  const workspaceId = f.config.workspaces[0].id;
  expect((await f.request(`/workspaces/${workspaceId}/remote`, "PATCH", {
    opencodeUsername: "user", opencodePassword: "old",
  })).status).toBe(200);
  return { ...f, workspaceId, connection };
}

async function pausePromptBody(
  f: Awaited<ReturnType<typeof fixture>>,
  workspaceId: string,
  change: () => Promise<void>,
) {
  const entered = gate(), release = gate();
  const original = Request.prototype.arrayBuffer;
  const path = `/workspace/${workspaceId}/opencode/session/ses_test/prompt_async`;
  const read = spyOn(Request.prototype, "arrayBuffer").mockImplementation(async function(this: Request) {
    if (this.url.includes(path)) { entered.resolve(); await release.promise; }
    return original.call(this);
  });
  const pending = f.request(path, "POST", {
    messageID: rootMessageId,
    parts: [{ id: createPromptPartId(), type: "text", text: "原登记的在途请求" }],
  });
  try {
    await entered.promise;
    await change();
    release.resolve();
    return await pending;
  } finally { release.resolve(); read.mockRestore(); await pending.catch(() => undefined); }
}

for (const change of ["凭据改回", "删除后重建"] as const) {
  test(`${change}不能让已撤销的引擎请求重新取得资格`, async () => {
    const f = await registeredRemoteFixture();
    const response = await pausePromptBody(f, f.workspaceId, async () => {
      if (change === "凭据改回") {
        expect((await f.request(`/workspaces/${f.workspaceId}/remote`, "PATCH", { opencodePassword: "new" })).status).toBe(200);
      } else {
        expect((await f.request(`/workspaces/${f.workspaceId}`, "DELETE")).status).toBe(200);
        expect((await f.request("/workspaces/remote", "POST", f.connection)).status).toBe(201);
      }
      expect((await f.request(`/workspaces/${f.workspaceId}/remote`, "PATCH", {
        opencodeUsername: "user", opencodePassword: "old",
      })).status).toBe(200);
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ causeCode: "workspace_changed" });
    expect(f.prompts).toHaveLength(0);
  });
}

for (const change of ["等价配置重发", "显示名修改", "激活顺序修改"] as const) {
  test(`${change}保留已经取得的登记资格`, async () => {
    const f = await registeredRemoteFixture();
    const response = await pausePromptBody(f, f.workspaceId, async () => {
      const changed = change === "等价配置重发"
        ? await f.request(`/workspaces/${f.workspaceId}/remote`, "PATCH", { opencodeUsername: "user", opencodePassword: "old" })
        : change === "显示名修改"
          ? await f.request(`/workspaces/${f.workspaceId}/display-name`, "PATCH", { displayName: "新显示名" })
          : await f.request(`/workspaces/${f.workspaceId}/activate?persist=true`, "POST", {});
      expect(changed.status).toBe(200);
    });
    expect(response.status).toBe(204);
    expect(f.prompts).toHaveLength(1);
  });
}

test("默认工作区切换不撤销原本地工作区的在途请求", async () => {
  const f = await fixture();
  const original = f.config.workspaces[0];
  f.config.opencodeBaseUrl = original.baseUrl;
  f.config.opencodeUsername = original.opencodeUsername;
  f.config.opencodePassword = original.opencodePassword;
  expect((await f.request("/workspaces/local", "POST", { folderPath: join(f.root, "other"), name: "另一个工作区" })).status).toBe(201);
  const otherId = f.config.workspaces[0].id;
  expect((await f.request("/workspaces/ws/default", "PATCH", {})).status).toBe(200);
  const response = await pausePromptBody(f, "ws", async () => {
    expect((await f.request(`/workspaces/${otherId}/default`, "PATCH", {})).status).toBe(200);
  });
  expect(response.status).toBe(204);
  expect(f.prompts).toHaveLength(1);
});


for (const scope of ["工作区", "账号全局"] as const) {
  test(`配置正文读取期间删除重建：${scope}配置遵循原作用域`, async () => {
    const f = await registeredRemoteFixture();
    const path = scope === "工作区" ? `/workspace/${f.workspaceId}/runtime-model` : "/runtime-model/default";
    const entered = gate(), release = gate();
    const original = Request.prototype.json;
    let paused = false;
    const read = spyOn(Request.prototype, "json").mockImplementation(async function(this: Request) {
      const body = await original.call(this);
      if (!paused && this.url.endsWith(path)) { paused = true; entered.resolve(); await release.promise; }
      return body;
    });
    const pending = f.request(path, "PUT", { model: "provider/late-model" });
    try {
      await entered.promise;
      expect((await f.request(`/workspaces/${f.workspaceId}`, "DELETE")).status).toBe(200);
      expect((await f.request("/workspaces/remote", "POST", f.connection)).status).toBe(201);
      expect((await f.request(`/workspaces/${f.workspaceId}/remote`, "PATCH", {
        opencodeUsername: "user", opencodePassword: "old",
      })).status).toBe(200);
      release.resolve();
      const response = await pending;
      const { readRuntimeOpencodeConfig } = await import("./runtime-opencode-config-store.js");
      if (scope === "工作区") {
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ causeCode: "workspace_changed" });
        expect((await readRuntimeOpencodeConfig(f.config, f.workspaceId)).model).toBeUndefined();
      } else {
        expect(response.status).toBe(200);
        expect((await readRuntimeOpencodeConfig(f.config, "__default__")).model).toBe("provider/late-model");
      }
    } finally { release.resolve(); read.mockRestore(); await pending.catch(() => undefined); }
  });
}

test("工作区配置入口对未登记编号保留404，不取得随后同编号登记的资格", async () => {
  const f = await registeredRemoteFixture();
  expect((await f.request(`/workspaces/${f.workspaceId}`, "DELETE")).status).toBe(200);
  const response = await f.request(`/workspace/${f.workspaceId}/runtime-model`, "PUT", { model: "provider/late-model" });
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ causeCode: "workspace_not_found" });
});


async function registeredFileWorkspaceFixture() {
  const f = await fixture();
  expect((await f.request("/workspaces/ws", "DELETE")).status).toBe(200);
  const create = await f.request("/workspaces/local", "POST", { folderPath: f.root, name: "文件会话空间" });
  expect(create.status).toBe(201);
  const workspaceId = f.config.workspaces[0].id;
  const reregister = async () => {
    expect((await f.request(`/workspaces/${workspaceId}`, "DELETE")).status).toBe(200);
    expect((await f.request("/workspaces/local", "POST", { folderPath: f.root, name: "重新登记" })).status).toBe(201);
    expect(f.config.workspaces[0].id).toBe(workspaceId);
  };
  const open = async () => {
    const response = await f.request(`/workspace/${workspaceId}/files/sessions`, "POST", { write: true });
    expect(response.status).toBe(200);
    const body = await response.json();
    return String(body.session.id);
  };
  return { ...f, workspaceId, reregister, open };
}

test("文件会话资格保留激活和默认变更，删除重建永久撤销旧票据，新票据继续写入", async () => {
  const f = await registeredFileWorkspaceFixture();
  const old = await f.open();
  expect((await f.request(`/workspaces/${f.workspaceId}/default`, "PATCH", {})).status).toBe(200);
  expect((await f.request(`/workspaces/${f.workspaceId}/activate`, "POST", { persist: true })).status).toBe(200);
  expect((await f.request(`/files/sessions/${old}/renew`, "POST", {})).status).toBe(200);
  await f.reregister();
  const write = (id: string, path: string) => f.request(`/files/sessions/${id}/write-batch`, "POST", {
    writes: [{ path, contentBase64: Buffer.from("新登记内容").toString("base64") }],
  });
  const denied = await write(old, "old-ticket.txt");
  expect(denied.status).toBe(409);
  expect(await denied.json()).toMatchObject({ causeCode: "workspace_changed" });
  expect(await stat(join(f.root, "old-ticket.txt")).then(() => true, () => false)).toBe(false);
  const fresh = await f.open();
  const allowed = await write(fresh, "new-ticket.txt");
  expect(allowed.status).toBe(200);
  expect(await allowed.json()).toMatchObject({ items: [{ ok: true, path: "new-ticket.txt" }] });
  expect(await readFile(join(f.root, "new-ticket.txt"), "utf8")).toBe("新登记内容");
});

for (const phase of ["创建票据", "批量写入"] as const) {
  test(`文件会话${phase}读取正文期间删除重建，旧请求不能借新登记继续`, async () => {
    const f = await registeredFileWorkspaceFixture();
    const ticket = phase === "批量写入" ? await f.open() : null;
    const path = ticket ? `/files/sessions/${ticket}/write-batch` : `/workspace/${f.workspaceId}/files/sessions`;
    const body = ticket ? { writes: [{ path: "late-ticket.txt", contentBase64: Buffer.from("迟到文件").toString("base64") }] } : { write: true };
    const entered = gate(), release = gate();
    const original = Request.prototype.json;
    const json = spyOn(Request.prototype, "json").mockImplementation(async function(this: Request) {
      if (this.url.endsWith(path)) { entered.resolve(); await release.promise; }
      return original.call(this);
    });
    const pending = f.request(path, "POST", body);
    try {
      await entered.promise;
      await f.reregister();
      release.resolve();
      const response = await pending;
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ causeCode: "workspace_changed" });
      expect(await stat(join(f.root, "late-ticket.txt")).then(() => true, () => false)).toBe(false);
    } finally { release.resolve(); json.mockRestore(); await pending.catch(() => undefined); }
  });
}
