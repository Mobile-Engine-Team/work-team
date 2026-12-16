/**
 * `[oc-proxy]` 打点（Phase 0 现场可观测性）的接线测试。
 *
 * 代理的 message 读路径（`GET /session/:id/message[/:messageId]`）在「总耗时 ≥1000ms
 * 或响应 ≥1MB」时打一条 `[oc-proxy]` 警告日志（读引擎/结算/序列化耗时与字节数），
 * 用于区分「引擎慢」还是「载荷大」。这里用 ≥1MB 的确定性条件触发（不依赖真实耗时），
 * 并钉住小载荷不打点的负向口径。
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

const roots: string[] = [];
const stops: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

function messagePayload(textLength: number) {
  return [{
    info: { id: "msg_big", sessionID: "ses_big", role: "assistant", time: { created: 1, completed: 2 } },
    parts: [{ id: "prt_big", messageID: "msg_big", sessionID: "ses_big", type: "text", text: "x".repeat(textLength) }],
  }];
}

async function boot() {
  const root = await mkdtemp(join(tmpdir(), "openwork-oc-proxy-log-"));
  roots.push(root);
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/session/ses_big/message") return Response.json(messagePayload(1_100_000));
      if (pathname === "/session/ses_small/message") return Response.json(messagePayload(10));
      return Response.json({});
    },
  });
  stops.push(() => upstream.stop(true));
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_oc_proxy_client",
    hostToken: "owt_oc_proxy_host",
    corsOrigins: ["*"],
    workspaces: [{
      id: "ws_1",
      name: "Workspace",
      path: root,
      preset: "starter",
      workspaceType: "local",
      baseUrl: `http://127.0.0.1:${upstream.port}`,
    }],
    authorizedRoots: [root],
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
  return { auth, base: `http://127.0.0.1:${server.port}/workspace/ws_1/opencode` };
}

describe("[oc-proxy] message 读路径打点", () => {
  test("响应 ≥1MB：打一条 [oc-proxy] 警告（path/readMs/settleMs/totalMs/bytes），响应原样送达", async () => {
    const { auth, base } = await boot();
    const warnings: string[] = [];
    const spy = spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    });
    try {
      const response = await fetch(`${base}/session/ses_big/message`, { headers: auth });
      expect(response.status).toBe(200);
      const body = (await response.json()) as Array<{ parts: Array<{ text: string }> }>;
      expect(body[0]!.parts[0]!.text).toHaveLength(1_100_000);
      const ocProxy = warnings.filter((line) => line.startsWith("[oc-proxy] "));
      expect(ocProxy).toHaveLength(1);
      const entry = JSON.parse(ocProxy[0]!.slice("[oc-proxy] ".length)) as Record<string, unknown>;
      expect(entry.path).toBe("/session/ses_big/message");
      expect(typeof entry.readMs).toBe("number");
      expect(typeof entry.settleMs).toBe("number");
      expect(typeof entry.totalMs).toBe("number");
      expect(entry.bytes as number).toBeGreaterThanOrEqual(1_000_000);
    } finally {
      spy.mockRestore();
    }
  });

  test("小载荷且 <1000ms：不打 [oc-proxy] 日志", async () => {
    const { auth, base } = await boot();
    const warnings: string[] = [];
    const spy = spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    });
    try {
      const response = await fetch(`${base}/session/ses_small/message`, { headers: auth });
      expect(response.status).toBe(200);
      expect(warnings.filter((line) => line.startsWith("[oc-proxy] "))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});
