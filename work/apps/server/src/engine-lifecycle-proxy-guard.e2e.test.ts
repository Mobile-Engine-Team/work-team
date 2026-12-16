import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { closeEngineEventHubsForTests } from "./engine-event-hub.js";
import { connectedTestEngineEventResponse } from "./test-http-event-stream.js";
import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

/**
 * 通用代理必须拒绝会释放/重载目录实例、或改写引擎配置的端点：释放完成屏障要求同一目录
 * 只有一个释放方（见 docs/designs/cold-hot-session-port.md §2.2），客户端只能经服务端
 * 配置写入与 /workspace/:id/engine/reload。
 */

type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };
const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];

afterEach(async () => {
  closeEngineEventHubsForTests();
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "engine-lifecycle-guard-"));
  roots.push(root);
  const requests: string[] = [];
  const engine = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/global/event") return connectedTestEngineEventResponse();
      requests.push(`${request.method} ${url.pathname}`);
      return Response.json({});
    },
  });
  stops.push(() => engine.stop(true));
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
      baseUrl: `http://127.0.0.1:${engine.port}`,
    }],
    authorizedRoots: [root],
    readOnly: true,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = await startServer(config) as Served;
  stops.push(() => server.stop(true));
  return { base: `http://127.0.0.1:${server.port}`, requests };
}

const auth = { Authorization: "Bearer owt_test_token", "Content-Type": "application/json" };

test("两种代理挂载都拒绝会释放或重载实例、改写引擎配置的端点，且不触达引擎", async () => {
  const f = await fixture();
  const blocked: Array<[string, string]> = [
    ["POST", "/instance/dispose"],
    ["PATCH", "/config"],
    ["PATCH", "/global/config"],
    ["POST", "/global/dispose"],
    ["POST", "/global/upgrade"],
    ["POST", "/project/git/init"],
    ["POST", "/experimental/worktree"],
    ["DELETE", "/experimental/worktree"],
    ["POST", "/experimental/worktree/reset"],
    ["POST", "//instance//dispose/"],
    ["POST", "/%69nstance/dispose"],
  ];
  for (const prefix of [`${f.base}/w/ws_1/opencode`, `${f.base}/opencode`]) {
    for (const [method, path] of blocked) {
      const response = await fetch(`${prefix}${path}?directory=${encodeURIComponent("/x")}`, {
        method,
        headers: auth,
        body: method === "DELETE" ? undefined : "{}",
      });
      expect({ method, path, status: response.status }).toEqual({ method, path, status: 403 });
      expect((await response.json()).causeCode).toBe("engine_lifecycle_proxy_forbidden");
    }
  }
  expect(f.requests).toEqual([]);
});

test("只读配置查询与其他方法仍按原代理转发", async () => {
  const f = await fixture();
  expect((await fetch(`${f.base}/w/ws_1/opencode/config`, { headers: auth })).status).toBe(200);
  expect((await fetch(`${f.base}/opencode/global/config`, { headers: auth })).status).toBe(200);
  expect(f.requests).toEqual(["GET /config", "GET /global/config"]);
});
