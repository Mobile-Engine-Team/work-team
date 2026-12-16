import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connectedTestEngineEventResponse } from "./test-http-event-stream.js";
import { startServer } from "./server.js";
import { closeEngineEventHubsForTests } from "./engine-event-hub.js";
import type { ServerConfig } from "./types.js";

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];
const realSetTimeout = globalThis.setTimeout;
const auth = { Authorization: "Bearer owt_test_token", "Content-Type": "application/json" };

afterEach(async () => {
  closeEngineEventHubsForTests();
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

async function fixture(status = 200) {
  const root = await mkdtemp(join(tmpdir(), "manual-compaction-timeout-"));
  roots.push(root);
  const requests: Array<{ method: string; path: string; body: string }> = [];
  const engine = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      if (new URL(request.url).pathname === "/global/event") return connectedTestEngineEventResponse();
      requests.push({ method: request.method, path: new URL(request.url).pathname, body: await request.text() });
      await new Promise<void>((resolve) => realSetTimeout(resolve, 80));
      return Response.json({ ok: status === 200 }, { status });
    },
  });
  stops.push(() => engine.stop(true));
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0,
    token: "owt_test_token", hostToken: "owt_host_token",
    corsOrigins: ["*"],
    workspaces: [{ id: "ws_1", name: "Workspace", path: root, preset: "starter", workspaceType: "local", baseUrl: `http://127.0.0.1:${engine.port}` }],
    authorizedRoots: [root], readOnly: true, startedAt: Date.now(),
    tokenSource: "cli", hostTokenSource: "cli", logFormat: "pretty", logRequests: false,
  };
  const server = await startServer(config);
  stops.push(() => server.stop());
  return { base: `http://127.0.0.1:${server.port}`, requests };
}

function shortenProxyTimeout() {
  // 只加速普通代理的两分钟守卫；模拟引擎保留真实延迟，避免测试等待两分钟。
  const accelerated = new Proxy(realSetTimeout, {
    apply(target, receiver, args) {
      if (args[1] === 120_000) args[1] = 10;
      return Reflect.apply(target, receiver, args);
    },
  });
  return spyOn(globalThis, "setTimeout").mockImplementation(accelerated);
}

test("手动压缩超过普通代理预算仍等待真实结果，两种代理挂载均透传请求", async () => {
  const f = await fixture();
  const body = JSON.stringify({ providerID: "mw-auto", modelID: "auto", auto: false });
  const timer = shortenProxyTimeout();
  try {
    for (const prefix of ["/w/ws_1/opencode", "/opencode"]) {
      const response = await fetch(`${f.base}${prefix}/session/ses_test/summarize`, { method: "POST", headers: auth, body });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
    }
    expect(f.requests).toEqual([
      { method: "POST", path: "/session/ses_test/summarize", body },
      { method: "POST", path: "/session/ses_test/summarize", body },
    ]);
  } finally {
    timer.mockRestore();
  }
});

test("普通查询及非压缩方法和子路径继续受到代理超时保护", async () => {
  const f = await fixture();
  const timer = shortenProxyTimeout();
  try {
    for (const [method, path] of [
      ["GET", "/config"],
      ["GET", "/session/ses_test/summarize"],
      ["POST", "/session/ses_test/summarize/extra"],
    ]) {
      const response = await fetch(`${f.base}/w/ws_1/opencode${path}`, { method, headers: auth });
      expect(response.status).toBe(504);
      expect((await response.json()).causeCode).toBe("opencode_upstream_timeout");
    }
  } finally {
    timer.mockRestore();
  }
});

test("压缩超过普通代理预算后的引擎失败原样返回，不伪造完成", async () => {
  const f = await fixture(502);
  const timer = shortenProxyTimeout();
  try {
    const response = await fetch(`${f.base}/w/ws_1/opencode/session/ses_test/summarize`, {
      method: "POST", headers: auth, body: "{}",
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ ok: false });
  } finally {
    timer.mockRestore();
  }
});
