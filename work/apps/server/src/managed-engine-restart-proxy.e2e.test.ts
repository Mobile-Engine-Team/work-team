/**
 * 托管引擎崩溃重拉窗口的代理信号回归测试。
 *
 * 回归的事实：引擎进程崩溃后 supervisor 会重拉，但重拉窗口内 server 若让上游
 * 连接失败原样穿透，路由层会落成 500 internal_error —— 渲染层可用性 SSOT
 * （app/lib/runtime-availability）把 500 判为业务失败（「运行时已应答」），
 * 可用性不降级；重拉成功后没有 degraded→reachable 的恢复事件，界面永久停在
 * 「无法连接工作区 / 模型不可用」。
 *
 * 这里锁死三条口径：引擎 ready 时正常透传；`engineAvailability()` 返回
 * "restarting" 时统一回 503 workspace_instances_starting 且不触达上游；重拉
 * 成功后立即恢复透传（同一挂载路径，渲染层无需重新解析端点）。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connectedTestEngineEventResponse } from "./test-http-event-stream.js";
import { startServer } from "./server.js";
import { closeEngineEventHubsForTests } from "./engine-event-hub.js";
import type { ServerConfig } from "./types.js";

const roots: string[] = [];
const stops: Array<() => void | Promise<void>> = [];
const priorDataDir = process.env.MOBILEWORK_DATA_DIR;
const priorTokenStore = process.env.MOBILEWORK_TOKEN_STORE;

let engineState: "ready" | "restarting" | "down" = "ready";
let restartCalls = 0;
let upstreamHits = 0;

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

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "openwork-engine-restart-proxy-"));
  roots.push(root);
  process.env.MOBILEWORK_DATA_DIR = join(root, "data");
  process.env.MOBILEWORK_TOKEN_STORE = join(root, "tokens.json");
  engineState = "ready";
  restartCalls = 0;
  upstreamHits = 0;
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
  const workspaceDir = await mkdtemp(join(tmpdir(), "openwork-engine-restart-ws-"));
  roots.push(workspaceDir);

  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/global/event") return connectedTestEngineEventResponse();
      upstreamHits += 1;
      return Response.json({ ok: true });
    },
  });
  stops.push(() => upstream.stop(true));

  const config: ServerConfig = {
    host: "127.0.0.1",
    port: await freePort(),
    configPath: join(workspaceDir, "server.json"),
    token: "owt_engine_restart_client",
    hostToken: "owt_engine_restart_host",
    corsOrigins: ["*"],
    workspaces: [
      {
        id: "ws_engine_restart",
        name: "Engine restart",
        path: workspaceDir,
        preset: "starter",
        workspaceType: "local",
        baseUrl: `http://127.0.0.1:${upstream.port}`,
      },
    ],
    authorizedRoots: [workspaceDir],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
    // supervisor 的唯一事实源：测试里直接切相位，等价于引擎崩溃/重拉完成。
    engineControl: {
      availability: () => engineState,
      attempts: () => ({ used: engineState === "down" ? 5 : 2, max: 5 }),
      lastError: () => (engineState === "down" ? "engine failed to boot" : null),
      restart: async () => {
        restartCalls += 1;
        engineState = "restarting";
      },
    },
  };
  const server = await startServer(config);
  stops.push(() => server.stop());

  const origin = `http://127.0.0.1:${server.port}`;
  return {
    engineConfigUrl: `${origin}/workspace/ws_engine_restart/opencode/config`,
    engineRuntimeUrl: `${origin}/engine/runtime`,
    engineRestartUrl: `${origin}/engine/runtime/restart`,
    auth: { authorization: `Bearer ${config.token}` },
    setEngineState: (state: "ready" | "restarting" | "down") => {
      engineState = state;
    },
    restartCalls: () => restartCalls,
  };
}

describe("managed engine restart window", () => {
  test("proxies engine-bound requests while the engine is ready", async () => {
    const { engineConfigUrl, auth } = await boot();

    const response = await fetch(engineConfigUrl, { headers: auth });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(upstreamHits).toBe(1);
  });

  test("returns 503 workspace_instances_starting while restarting, without touching upstream", async () => {
    const { engineConfigUrl, auth, setEngineState } = await boot();
    setEngineState("restarting");

    const response = await fetch(engineConfigUrl, { headers: auth });
    const body = await response.json() as { causeCode?: string; retryable?: unknown };

    expect(response.status).toBe(503);
    expect(body.causeCode).toBe("workspace_instances_starting");
    expect(upstreamHits).toBe(0);
  });

  test("keeps returning 503 after the restart cap is reached (down)", async () => {
    const { engineConfigUrl, auth, setEngineState } = await boot();
    setEngineState("down");

    const response = await fetch(engineConfigUrl, { headers: auth });

    expect(response.status).toBe(503);
    expect((await response.json() as { causeCode?: string }).causeCode)
      .toBe("workspace_instances_starting");
    expect(upstreamHits).toBe(0);
  });

  test("proxies again once the restarted engine is ready", async () => {
    const { engineConfigUrl, auth, setEngineState } = await boot();
    setEngineState("restarting");
    expect((await fetch(engineConfigUrl, { headers: auth })).status).toBe(503);

    setEngineState("ready");
    const response = await fetch(engineConfigUrl, { headers: auth });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(upstreamHits).toBe(1);
  });

  test("reports the managed engine runtime state for the UI entry", async () => {
    const { engineRuntimeUrl, auth, setEngineState } = await boot();

    expect(await (await fetch(engineRuntimeUrl, { headers: auth })).json()).toEqual({
      managed: true,
      state: "ready",
      attempts: { used: 2, max: 5 },
      lastError: null,
    });

    setEngineState("down");
    const down = await (await fetch(engineRuntimeUrl, { headers: auth })).json() as {
      state: string;
      attempts: { used: number; max: number };
      lastError: string | null;
    };
    expect(down.state).toBe("down");
    expect(down.attempts).toEqual({ used: 5, max: 5 });
    expect(down.lastError).toBe("engine failed to boot");
  });

  test("manual restart asks the supervisor to restart and reports progress", async () => {
    const { engineRestartUrl, auth, restartCalls, setEngineState } = await boot();
    setEngineState("down");

    const response = await fetch(engineRestartUrl, { method: "POST", headers: auth });

    expect(response.status).toBe(202);
    expect(restartCalls()).toBe(1);
    expect((await response.json() as { state?: string }).state).toBe("restarting");
    // 手动重启不搬运流量：由 supervisor 真正拉起后 state 才会回到 ready。
    expect(upstreamHits).toBe(0);
  });

  test("manual restart is rejected when no managed engine is configured", async () => {
    const workspaceDir = await mkdtemp(join(tmpdir(), "openwork-engine-restart-unmanaged-"));
    roots.push(workspaceDir);
    const config: ServerConfig = {
      host: "127.0.0.1",
      port: await freePort(),
      configPath: join(workspaceDir, "server.json"),
      token: "owt_engine_unmanaged",
      hostToken: "owt_engine_unmanaged_host",
      corsOrigins: ["*"],
      workspaces: [
        {
          id: "ws_unmanaged",
          name: "Unmanaged",
          path: workspaceDir,
          preset: "starter",
          workspaceType: "local",
          baseUrl: "http://127.0.0.1:1",
        },
      ],
      authorizedRoots: [workspaceDir],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "cli",
      hostTokenSource: "cli",
      logFormat: "pretty",
      logRequests: false,
    };
    const server = await startServer(config);
    stops.push(() => server.stop());
    const auth = { authorization: `Bearer ${config.token}` };

    const status = await (await fetch(`http://127.0.0.1:${server.port}/engine/runtime`, { headers: auth })).json();
    expect(status).toEqual({
      managed: false,
      state: "ready",
      attempts: { used: 0, max: 0 },
      lastError: null,
    });

    const response = await fetch(`http://127.0.0.1:${server.port}/engine/runtime/restart`, {
      method: "POST",
      headers: auth,
    });
    expect(response.status).toBe(400);
    expect((await response.json() as { causeCode?: string }).causeCode)
      .toBe("engine_restart_unavailable");
  });
});
