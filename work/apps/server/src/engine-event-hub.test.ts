import { afterEach, expect, test } from "bun:test";
import { closeEngineEventHubsForTests, getEngineEventHub } from "./engine-event-hub.js";

afterEach(closeEngineEventHubsForTests);

function fixture(deferHandshake = false, responseReady?: Promise<void>) {
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const calls: Array<{ url: string; auth: string | null }> = [];
  const frame = (index: number, directory: string, payload: unknown) => {
    streams[index]?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ directory, payload })}\n\n`));
  };
  const fetchImpl: typeof fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = input instanceof Request ? input.url : input.toString();
    calls.push({ url, auth: new Headers(init?.headers).get("Authorization") });
    await responseReady;
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        streams.push(controller);
        if (!deferHandshake) controller.enqueue(new TextEncoder().encode('data: {"payload":{"type":"server.connected","properties":{}}}\n\n'));
      },
    }), { headers: { "content-type": "text/event-stream" } });
  }, { preconnect: () => {} });
  const hub = getEngineEventHub({ baseUrl: "http://127.0.0.1:1", headers: { Authorization: "Bearer isolated-hub-token" }, fetchImpl });
  return { hub, calls, streams, frame };
}

test("HTTP头已到但握手帧未到时ensureConnected仍复用原连接", async () => {
  const f = fixture(true);
  const unsubscribe = f.hub.subscribe(() => {});
  await until(() => f.calls.length === 1);
  await Bun.sleep(0);
  const connected = f.hub.ensureConnected(AbortSignal.timeout(2_000));
  await Bun.sleep(0);
  const beforeHandshake = f.calls.length;
  for (let i = 0; i < f.streams.length; i += 1) f.frame(i, "global", { type: "server.connected", properties: {} });
  await connected;
  unsubscribe();
  expect(beforeHandshake).toBe(1);
});

async function until(check: () => boolean) {
  const deadline = Date.now() + 2_000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("共享hub没有完成预期状态迁移");
    await Bun.sleep(5);
  }
}

test("后台订阅与dispose等待共享连接，只交付调度所需投影，listener异常不阻断屏障", async () => {
  const f = fixture();
  const received: unknown[] = [];
  const unsubscribe = f.hub.subscribe((event) => { if (event.type !== "server.connected") received.push(event); });
  const unsubscribeBroken = f.hub.subscribe(() => { throw new Error("isolated-listener-error"); });
  await f.hub.ensureConnected(AbortSignal.timeout(2_000));
  expect(f.calls).toEqual([{ url: "http://127.0.0.1:1/global/event", auth: "Bearer isolated-hub-token" }]);
  f.frame(0, "/workspace/task", { type: "session.idle", properties: { sessionID: "ses_source", prompt: "不得传播正文", token: "不得传播密钥" } });
  await until(() => received.length === 1);
  expect(received).toEqual([{ type: "session.idle", directory: "/workspace/task", sessionID: "ses_source" }]);
  const disposed = f.hub.waitForInstanceDisposed({ directory: "/workspace/task", signal: AbortSignal.timeout(2_000) });
  await Bun.sleep(0);
  f.frame(0, "/workspace/task", { type: "server.instance.disposed", properties: { directory: "/workspace/task" } });
  await disposed;
  expect(f.calls).toHaveLength(1);
  unsubscribe();
  unsubscribeBroken();
  f.frame(0, "/workspace/task", { type: "session.idle", properties: { sessionID: "ses_after_unsubscribe" } });
  await Bun.sleep(0);
  expect(received).toHaveLength(2);
});

test("后台连接断开按既有退避重连，订阅不重复；解除订阅后不持续重连", async () => {
  const f = fixture();
  const received: string[] = [];
  const unsubscribe = f.hub.subscribe((event) => { if (event.type === "session.idle" && event.sessionID) received.push(event.sessionID); });
  await f.hub.ensureConnected(AbortSignal.timeout(2_000));
  f.streams[0]?.close();
  await until(() => f.calls.length === 2);
  await f.hub.ensureConnected(AbortSignal.timeout(2_000));
  f.frame(1, "/workspace/task", { type: "session.idle", properties: { sessionID: "ses_once" } });
  await until(() => received.length === 1);
  expect(received).toEqual(["ses_once"]);
  unsubscribe();
  f.streams[1]?.close();
  await Bun.sleep(300);
  expect(f.calls).toHaveLength(2);
});


test("共享连接响应头未到时取消等待，不阻塞退出或取消其他订阅", async () => {
  let ready = () => {};
  const responseReady = new Promise<void>(resolve => { ready = resolve; });
  const f = fixture(false, responseReady);
  const unsubscribe = f.hub.subscribe(() => {});
  const lifetime = new AbortController();
  const waiting = f.hub.ensureConnected(lifetime.signal);
  lifetime.abort(new Error("service stopped"));
  await expect(waiting).rejects.toThrow("service stopped");
  ready();
  await f.hub.ensureConnected(AbortSignal.timeout(1_000));
  expect(f.calls).toHaveLength(1);
  unsubscribe();
});
