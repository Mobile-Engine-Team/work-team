/**
 * 工作区事件流代理的接线集成测试：
 * - local 工作区（含无子目录映射的普通 local 工作区）恒走 /global/event 聚合
 *   过滤回 /event 形态（server.ts proxyLocalWorkspaceEventStream）——会话一律
 *   创建在时间子目录里，根作用域 /event 看不到子目录会话事件；
 * - remote 工作区走裸 /event 透传 + reporting tap。
 * 同一事件序列经两条链代理后，下游收到的载荷与顺序必须等价；错误路径
 * （上游非 200、上游断开）两条链都不得悬挂。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "./server.js";
import { closeEngineEventHubsForTests, getEngineEventHub } from "./engine-event-hub.js";
import { connectedTestEngineEventResponse, openTestHttpEventStream } from "./test-http-event-stream.js";
import type { ServerConfig } from "./types.js";

const roots: string[] = [];
const stops: Array<() => void | Promise<void>> = [];
const priorDataDir = process.env.MOBILEWORK_DATA_DIR;
const priorTokenStore = process.env.MOBILEWORK_TOKEN_STORE;

/** 每个测试用可变 handler 控制上游行为（帧序列 / 非 200 / 断开方式）。 */
let globalEventHandler: (() => Response) | null = null;
let eventHandler: (() => Response) | null = null;
/** 裸 /event 上游被咨询的次数——local 工作区必须恒为 0（路由回归判据）。 */
let eventHandlerCalls = 0;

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
      server.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

function sseResponse(frames: string[], then: "close" | "error" = "close"): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const frame of frames) controller.enqueue(encoder.encode(`${frame}\n\n`));
      if (then === "close") {
        controller.close();
      } else {
        // 先让已入队的帧与响应头发出去，再模拟连接重置——否则上游在 header
        // 阶段就失败，走的是非 200 路径而非「流中途断开」。
        setTimeout(() => {
          try {
            controller.error(new Error("upstream connection reset"));
          } catch {
            // Bun 的 ReadableStream 在 setTimeout 中调用 controller.error()
            // 时可能将错误传播为未捕获异常。静默吞掉即可——流的消费者会通过
            // reader.read() 的 reject 或 done=true 感知到连接终止。
          }
        }, 10);
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function holdOpenSseResponse(frame: string): { response: Response; closed: Promise<void> } {
  let resolveClosed = () => {};
  const closed = new Promise<void>((resolve) => { resolveClosed = resolve; });
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(`${frame}\n\n`));
    },
    cancel() {
      resolveClosed();
    },
  });
  return {
    response: new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }),
    closed,
  };
}

/** 读取下游 SSE 直到流结束，返回完整帧列表（不含帧间空行）。 */
async function collectSseFrames(response: Response): Promise<string[]> {
  const body = response.body;
  if (!body) throw new Error("expected a readable body");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const frames: string[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop() ?? "";
    frames.push(...parts.filter((part) => part !== ""));
  }
  return frames;
}

/** 提取每帧 `data:` 的 JSON 载荷（下游比对的最小等价单元）。 */
function payloadsOf(frames: string[]): unknown[] {
  return frames.map((frame) => {
    const dataLine = frame.split("\n").find((line) => line.startsWith("data:"));
    if (!dataLine) throw new Error(`frame without data line: ${frame}`);
    return JSON.parse(dataLine.slice("data:".length).trim());
  });
}

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "openwork-event-proxy-env-"));
  roots.push(root);
  process.env.MOBILEWORK_DATA_DIR = join(root, "data");
  process.env.MOBILEWORK_TOKEN_STORE = join(root, "tokens.json");
  globalEventHandler = null;
  eventHandler = null;
  eventHandlerCalls = 0;
});

afterEach(async () => {
  closeEngineEventHubsForTests();
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
  if (priorDataDir === undefined) delete process.env.MOBILEWORK_DATA_DIR;
  else process.env.MOBILEWORK_DATA_DIR = priorDataDir;
  if (priorTokenStore === undefined) delete process.env.MOBILEWORK_TOKEN_STORE;
  else process.env.MOBILEWORK_TOKEN_STORE = priorTokenStore;
});

async function boot() {
  const defaultDir = await mkdtemp(join(tmpdir(), "openwork-event-proxy-default-"));
  const otherDir = await mkdtemp(join(tmpdir(), "openwork-event-proxy-other-"));
  const plainLocalDir = await mkdtemp(join(tmpdir(), "openwork-event-proxy-plain-"));
  roots.push(defaultDir, otherDir, plainLocalDir);

  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/global/event") return globalEventHandler ? globalEventHandler() : connectedTestEngineEventResponse();
      if (pathname === "/event" && eventHandler) {
        eventHandlerCalls += 1;
        return eventHandler();
      }
      return new Response("not found", { status: 404 });
    },
  });
  stops.push(() => upstream.stop(true));
  const baseUrl = `http://127.0.0.1:${upstream.port}`;

  const config: ServerConfig = {
    host: "127.0.0.1",
    port: await freePort(),
    configPath: join(defaultDir, "server.json"),
    token: "owt_event_proxy_client",
    hostToken: "owt_event_proxy_host",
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
        workspaceType: "remote",
        baseUrl,
      },
      {
        // 无任何子目录映射的普通 local 工作区：回归钉死「流建连于首个会话之前
        // 也必须走聚合链」——按创建时间建子目录是全 local 工作区的静态行为，
        // 不得以映射文件是否已存在为路由依据。
        id: "ws_plain_local",
        name: "PlainLocal",
        path: plainLocalDir,
        preset: "starter",
        workspaceType: "local",
        baseUrl,
      },
    ],
    authorizedRoots: [defaultDir, otherDir, plainLocalDir],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = await startServer(config);
  await getEngineEventHub({ baseUrl, headers: {} }).ensureConnected(AbortSignal.timeout(1_000));
  stops.push(() => server.stop());
  const auth = { authorization: `Bearer ${config.token}` };
  return {
    auth,
    defaultDir,
    otherDir,
    plainLocalDir,
    defaultEventUrl: `http://127.0.0.1:${server.port}/workspace/ws_default/opencode/event`,
    otherEventUrl: `http://127.0.0.1:${server.port}/workspace/ws_other/opencode/event`,
    plainLocalEventUrl: `http://127.0.0.1:${server.port}/workspace/ws_plain_local/opencode/event`,
  };
}

describe("workspace event stream proxy（local 聚合链 vs remote 透传链）", () => {
  test("同一事件序列经两条链代理后载荷与顺序等价；local 链过滤他工作区事件并解包", async () => {
    const { auth, defaultDir, otherDir, plainLocalDir, defaultEventUrl, otherEventUrl, plainLocalEventUrl } = await boot();

    const p1 = { type: "message.updated", properties: { sessionID: "ses_1", n: 1 } };
    const p2 = { type: "session.idle", properties: { sessionID: "ses_1" } };
    const pPlain = { type: "message.updated", properties: { sessionID: "ses_plain" } };
    const pForeign = { type: "message.updated", properties: { sessionID: "ses_foreign" } };

    // local 链上游：/global/event 聚合帧（{ directory, payload } 信封），含
    // 他工作区目录的帧——必须在代理处被过滤，不得泄漏给下游。
    globalEventHandler = () => sseResponse([
      `data: ${JSON.stringify({ directory: join(defaultDir, "dir_abc"), payload: p1 })}`,
      `data: ${JSON.stringify({ directory: defaultDir, payload: p2 })}`,
      `data: ${JSON.stringify({ directory: join(plainLocalDir, "2026-09-04-10-00-00"), payload: pPlain })}`,
      `data: ${JSON.stringify({ directory: otherDir, payload: pForeign })}`,
    ]);
    // remote 链上游：裸 /event 帧（data 即 payload）。
    eventHandler = () => sseResponse([
      `data: ${JSON.stringify(p1)}`,
      `data: ${JSON.stringify(p2)}`,
    ]);

    const defaultResponse = await fetch(defaultEventUrl, { headers: auth });
    expect(defaultResponse.status).toBe(200);
    const defaultPayloads = payloadsOf(await collectSseFrames(defaultResponse));

    const plainLocalResponse = await fetch(plainLocalEventUrl, { headers: auth });
    expect(plainLocalResponse.status).toBe(200);
    const plainLocalPayloads = payloadsOf(await collectSseFrames(plainLocalResponse));

    const otherResponse = await fetch(otherEventUrl, { headers: auth });
    expect(otherResponse.status).toBe(200);
    const otherPayloads = payloadsOf(await collectSseFrames(otherResponse));

    // local 链：信封被解包为裸 payload，他工作区事件被过滤，顺序保持。
    expect(defaultPayloads).toEqual([p1, p2]);
    expect(plainLocalPayloads).toEqual([pPlain]);
    // remote 链下游等价。
    expect(otherPayloads).toEqual([p1, p2]);
    expect(defaultPayloads).toEqual(otherPayloads);
    // 裸 /event 上游只被 remote 链咨询。
    expect(eventHandlerCalls).toBe(1);
  });

  test("回归：无子目录映射的 local 工作区，流建连于首个会话之前也能收到后来的时间子目录事件", async () => {
    // 「会话已完成但一直思考中」的根因：路由曾以映射文件是否存在判定走不走
    // 聚合链，首个会话创建前建连的流被永久钉在根作用域 /event（看不到子目录
    // 会话的 session.status idle）。本测试的工作区全程无映射文件——聚合路由
    // 必须只依据 workspaceType === "local" 这一静态事实。
    const { auth, plainLocalDir, plainLocalEventUrl } = await boot();

    const pDone = { type: "session.status", properties: { sessionID: "ses_new", status: { type: "idle" } } };
    globalEventHandler = () => sseResponse([
      `data: ${JSON.stringify({ directory: join(plainLocalDir, "2026-09-04-10-01-00"), payload: pDone })}`,
    ]);
    eventHandler = () => sseResponse([`data: ${JSON.stringify({ type: "server.connected" })}`]);

    const response = await fetch(plainLocalEventUrl, { headers: auth });
    expect(response.status).toBe(200);
    expect(payloadsOf(await collectSseFrames(response))).toEqual([pDone]);
    // 走的是聚合链：裸 /event 上游一次都不得被咨询（旧路由会打到这里）。
    expect(eventHandlerCalls).toBe(0);
  });

  test("上游非 200：两条链都透传状态码，不伪装成事件流", async () => {
    const { auth, defaultEventUrl, otherEventUrl, plainLocalEventUrl } = await boot();
    globalEventHandler = () => new Response("engine down", { status: 503 });
    eventHandler = () => new Response("engine down", { status: 503 });

    const defaultResponse = await fetch(defaultEventUrl, { headers: auth });
    expect(defaultResponse.status).toBe(503);
    expect(defaultResponse.headers.get("content-type")).not.toContain("text/event-stream");

    const plainLocalResponse = await fetch(plainLocalEventUrl, { headers: auth });
    expect(plainLocalResponse.status).toBe(503);

    const otherResponse = await fetch(otherEventUrl, { headers: auth });
    expect(otherResponse.status).toBe(503);
  });

  test("上游中途断开：已收事件保留，下游流终止不悬挂", async () => {
    const { auth, defaultDir, defaultEventUrl, otherEventUrl } = await boot();
    const p1 = { type: "message.updated", properties: { sessionID: "ses_1" } };

    // 温和断开（FIN）：local 链与 remote 链各发一帧后关闭。
    globalEventHandler = () => sseResponse([
      `data: ${JSON.stringify({ directory: defaultDir, payload: p1 })}`,
    ]);
    eventHandler = () => sseResponse([`data: ${JSON.stringify(p1)}`]);

    const defaultResponse = await fetch(defaultEventUrl, { headers: auth });
    expect(payloadsOf(await collectSseFrames(defaultResponse))).toEqual([p1]);
    const otherResponse = await fetch(otherEventUrl, { headers: auth });
    expect(payloadsOf(await collectSseFrames(otherResponse))).toEqual([p1]);

    // 异常断开（连接重置）：已发出一帧后上游流报错，下游必须终止（reject 或
    // 结束），不得悬挂。
    globalEventHandler = () => sseResponse([
      `data: ${JSON.stringify({ directory: defaultDir, payload: p1 })}`,
    ], "error");
    const abortedResponse = await fetch(defaultEventUrl, { headers: auth });
    expect(abortedResponse.status).toBe(200);
    let settled = false;
    try {
      await collectSseFrames(abortedResponse);
      settled = true;
    } catch {
      settled = true;
    }
    expect(settled).toBe(true);
  });

  test("下游断开：local 与 remote 链都取消对应的上游事件流", async () => {
    const { auth, defaultDir, defaultEventUrl, otherEventUrl } = await boot();
    const payload = { type: "server.connected" };

    const defaultUpstream = holdOpenSseResponse(`data: ${JSON.stringify({
      directory: defaultDir,
      payload,
    })}`);
    globalEventHandler = () => defaultUpstream.response;
    const defaultEvents = await openTestHttpEventStream(defaultEventUrl, auth);
    expect(new TextDecoder().decode(await defaultEvents.read())).toContain("server.connected");
    defaultEvents.close();
    await defaultUpstream.closed;

    const otherUpstream = holdOpenSseResponse(`data: ${JSON.stringify(payload)}`);
    eventHandler = () => otherUpstream.response;
    const otherEvents = await openTestHttpEventStream(otherEventUrl, auth);
    expect(new TextDecoder().decode(await otherEvents.read())).toContain("server.connected");
    otherEvents.close();
    await otherUpstream.closed;
  });

  test("未认证请求两条链都 401", async () => {
    const { defaultEventUrl, otherEventUrl, plainLocalEventUrl } = await boot();
    expect((await fetch(defaultEventUrl)).status).toBe(401);
    expect((await fetch(otherEventUrl)).status).toBe(401);
    expect((await fetch(plainLocalEventUrl)).status).toBe(401);
  });
});
