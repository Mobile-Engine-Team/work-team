import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "./server.js";
import type { ReloadEvent, ServerConfig } from "./types.js";

type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

async function createWorkspaceRoot() {
  const root = await mkdtemp(join(tmpdir(), "openwork-reload-events-"));
  roots.push(root);
  return root;
}

async function startOpenworkServer(workspaceRoot: string, opencodeBaseUrl?: string) {
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    corsOrigins: ["*"],
    workspaces: [{
      id: "ws_1",
      name: "Workspace",
      path: workspaceRoot,
      preset: "starter",
      workspaceType: "local",
      ...(opencodeBaseUrl ? { baseUrl: opencodeBaseUrl } : {}),
    }],
    authorizedRoots: [workspaceRoot],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = await startServer(config) as Served;
  stops.push(() => server.stop(true));
  return { base: `http://127.0.0.1:${server.port}`, token: config.token };
}

function auth(token: string) {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function readEvents(base: string, token: string): Promise<ReloadEvent[]> {
  const response = await fetch(`${base}/workspace/ws_1/events`, { headers: auth(token) });
  expect(response.status).toBe(200);
  const body = await response.json() as { items: ReloadEvent[] };
  return body.items;
}

async function waitForEvents(base: string, token: string): Promise<ReloadEvent[]> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const items = await readEvents(base, token);
    if (items.length > 0) return items;
    await sleep(100);
  }
  return readEvents(base, token);
}

async function waitForEvent(
  base: string,
  token: string,
  predicate: (event: ReloadEvent) => boolean,
): Promise<ReloadEvent | null> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const items = await readEvents(base, token);
    const match = items.find(predicate);
    if (match) return match;
    await sleep(100);
  }
  return (await readEvents(base, token)).find(predicate) ?? null;
}

describe("reload event API", () => {
  test("does not expose internal workspace bootstrap writes as reload events", async () => {
    const root = await createWorkspaceRoot();
    const { base, token } = await startOpenworkServer(root);

    const configResponse = await fetch(`${base}/workspace/ws_1/config`, { headers: auth(token) });
    expect(configResponse.status).toBe(200);
    await expect(readFile(join(root, "mobile-coder.jsonc"), "utf8")).rejects.toThrow();

    await sleep(1200);
    expect(await readEvents(base, token)).toEqual([]);
  });

  test("does not expose same-content rewrites as reload events", async () => {
    const root = await createWorkspaceRoot();
    const configPath = join(root, "mobile-coder.jsonc");
    const content = '{ "plugin": ["demo"] }\n';
    await writeFile(configPath, content, "utf8");
    const { base, token } = await startOpenworkServer(root);

    const configResponse = await fetch(`${base}/workspace/ws_1/config`, { headers: auth(token) });
    expect(configResponse.status).toBe(200);
    await writeFile(configPath, content, "utf8");

    await sleep(1200);
    expect(await readEvents(base, token)).toEqual([]);
  });

  test("exposes runtime config content changes as reload events", async () => {
    const root = await createWorkspaceRoot();
    const configPath = join(root, "mobile-coder.jsonc");
    await writeFile(configPath, '{ "plugin": ["demo"] }\n', "utf8");
    const { base, token } = await startOpenworkServer(root);

    const configResponse = await fetch(`${base}/workspace/ws_1/config`, { headers: auth(token) });
    expect(configResponse.status).toBe(200);
    await sleep(300);
    await readEvents(base, token);
    await writeFile(configPath, '{ "plugin": ["runtime-change"] }\n', "utf8");

    const item = await waitForEvent(
      base,
      token,
      (event) => event.reason === "config" && event.trigger?.name === "mobile-coder.jsonc",
    );
    expect(item).toMatchObject({ reason: "config", trigger: { name: "mobile-coder.jsonc" } });
  });
});

describe("engine reload —— watcher baseline 对齐与事件游标", () => {
  test("reload 前的自写入不再产生 reload 事件,响应带 eventCursor;reload 后的变更仍上抛", async () => {
    const root = await createWorkspaceRoot();
    const configPath = join(root, "mobile-coder.jsonc");
    await writeFile(configPath, '{ "plugin": ["demo"] }\n', "utf8");

    // 最小 opencode 桩:dispose / 任何调用都 200。
    const stub = Bun.serve({
      port: 0,
      fetch: () => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
    });
    stops.push(() => stub.stop(true));

    const { base, token } = await startOpenworkServer(root, `http://127.0.0.1:${stub.port}`);

    // 触发一次 resolveWorkspace,让 watcher baseline 建立。
    const configResponse = await fetch(`${base}/workspace/ws_1/config`, { headers: auth(token) });
    expect(configResponse.status).toBe(200);
    await sleep(300);

    // 模拟 app 自写入(召唤安装等),并在 watcher debounce(750ms)内发起 reload。
    await writeFile(configPath, '{ "plugin": ["self-write"] }\n', "utf8");
    const reloadResponse = await fetch(`${base}/workspace/ws_1/engine/reload?force=true`, {
      method: "POST",
      headers: auth(token),
    });
    expect(reloadResponse.status).toBe(200);
    const reloadBody = await reloadResponse.json() as { reloaded?: boolean; eventCursor?: number };
    expect(reloadBody.reloaded).toBe(true);
    expect(typeof reloadBody.eventCursor).toBe("number");

    // 越过 debounce + 轮询周期:自写入的 config 事件不应再出现(baseline 已对齐)。
    await sleep(1200);
    expect(await readEvents(base, token)).toEqual([]);

    // reload 之后的真实外部变更仍正常产生事件。
    await writeFile(configPath, '{ "plugin": ["external-change"] }\n', "utf8");
    const item = await waitForEvent(base, token, (event) => event.reason === "config");
    expect(item).toMatchObject({ reason: "config" });
  });
});
