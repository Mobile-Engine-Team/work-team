import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

type Served = {
  port: number;
  stop: (closeActiveConnections?: boolean) => void | Promise<void>;
};

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];

afterEach(async () => {
  while (stops.length) {
    await stops.pop()?.();
  }
  while (roots.length) {
    await rm(roots.pop()!, { recursive: true, force: true });
  }
});

const FULL_PROVIDER_LIST = {
  all: [
    { id: "anthropic", name: "Anthropic", source: "builtin", models: { "claude-x": { name: "Claude X" } } },
    { id: "openai", name: "OpenAI", source: "builtin", models: { "gpt-x": { name: "GPT X" }, "gpt-y": { name: "GPT Y" } } },
    { id: "my-gateway", name: "My Gateway", source: "custom", models: { "gw-1": { name: "GW 1" } } },
  ],
  connected: ["anthropic", "my-gateway"],
  default: { anthropic: "claude-x" },
};

const upstreamRequests: Array<{ pathname: string; sliceHeader: string | null }> = [];

function startMockOpencode() {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      upstreamRequests.push({
        pathname: url.pathname,
        sliceHeader: request.headers.get("x-mw-provider-slice"),
      });
      if (url.pathname === "/provider") {
        return Response.json(FULL_PROVIDER_LIST);
      }
      return Response.json({ code: "not_found", message: "Not found" }, { status: 404 });
    },
  }) as Served;
  stops.push(() => server.stop(true));
  return server;
}

async function startOpenworkServer(input: { workspaceRoot: string; opencodeBaseUrl: string }) {
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    corsOrigins: ["*"],
    workspaces: [
      {
        id: "ws_1",
        name: "Workspace",
        path: input.workspaceRoot,
        preset: "starter",
        workspaceType: "local",
        baseUrl: input.opencodeBaseUrl,
      },
    ],
    authorizedRoots: [input.workspaceRoot],
    readOnly: true,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = await startServer(config) as Served;
  stops.push(() => server.stop(true));
  return { server, token: config.token };
}

describe("opencode /provider 切片契约（x-mw-provider-slice: connected）", () => {
  test("opt-in：非 connected/custom provider 的 models 被裁，connected/default 原样", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-provider-slice-"));
    await mkdir(join(root, ".mobile-coder"), { recursive: true });
    roots.push(root);
    const mock = startMockOpencode();
    const openwork = await startOpenworkServer({
      workspaceRoot: root,
      opencodeBaseUrl: `http://127.0.0.1:${mock.port}`,
    });

    const response = await fetch(
      `http://127.0.0.1:${openwork.server.port}/workspace/ws_1/opencode/provider`,
      {
        headers: {
          Authorization: `Bearer ${openwork.token}`,
          "x-mw-provider-slice": "connected",
        },
      },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      all: Array<{ id: string; name: string; models?: Record<string, { name: string }> }>;
      connected: string[];
      default: Record<string, string>;
    };
    const byId = new Map(body.all.map((provider) => [provider.id, provider]));
    expect(byId.get("anthropic")?.models).toEqual({ "claude-x": { name: "Claude X" } });
    expect(byId.get("my-gateway")?.models).toEqual({ "gw-1": { name: "GW 1" } });
    expect(byId.get("openai")?.models).toBeUndefined();
    expect(byId.get("openai")?.name).toBe("OpenAI");
    expect(body.connected).toEqual(["anthropic", "my-gateway"]);
    expect(body.default).toEqual({ anthropic: "claude-x" });
    // 契约头不上抛引擎
    expect(upstreamRequests.at(-1)?.sliceHeader).toBeNull();
  });

  test("无 opt-in：全量原样透传", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-provider-slice-"));
    await mkdir(join(root, ".mobile-coder"), { recursive: true });
    roots.push(root);
    const mock = startMockOpencode();
    const openwork = await startOpenworkServer({
      workspaceRoot: root,
      opencodeBaseUrl: `http://127.0.0.1:${mock.port}`,
    });

    const response = await fetch(
      `http://127.0.0.1:${openwork.server.port}/workspace/ws_1/opencode/provider`,
      { headers: { Authorization: `Bearer ${openwork.token}` } },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(FULL_PROVIDER_LIST);
  });
});
