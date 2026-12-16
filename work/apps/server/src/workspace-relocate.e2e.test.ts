import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "./server.js";
import { resetTouchedOpencodeDirectories } from "./opencode-touched-directories.js";
import { withEngineInstanceDisposeEvents } from "./test-engine-instance-events.js";
import type { ServerConfig } from "./types.js";

// 避免 C2 的 DB 读模型在本机真实 opencode.db 上劫持读路径（flag 在每次调用现读）。

type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
  // The touched-directory registry is module-global; keep tests isolated.
  resetTouchedOpencodeDirectories();
});

const hostAuth = (token: string) => ({ "X-OpenWork-Host-Token": token, "content-type": "application/json" });
const clientAuth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

function startMockOpencode() {
  const requests: Array<{ pathname: string; search: string }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // 释放屏障要等 `server.instance.disposed` 事件，模拟引擎必须补发（真实 1.16.2 行为）。
    fetch: withEngineInstanceDisposeEvents((request) => {
      const url = new URL(request.url);
      requests.push({ pathname: url.pathname, search: url.search });
      if (url.pathname === "/instance/dispose") return Response.json({ disposed: true });
      return Response.json({ code: "not_found", message: "Not found" }, { status: 404 });
    }),
  }) as Served;
  stops.push(() => server.stop(true));
  return { server, requests };
}

async function startServerAt(workspaceRoot: string, opencodeBaseUrl: string) {
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    corsOrigins: ["*"],
    workspaces: [
      {
        id: "ws_1",
        name: "Default",
        path: workspaceRoot,
        preset: "starter",
        isDefault: true,
        workspaceType: "local",
        baseUrl: opencodeBaseUrl,
      },
    ],
    authorizedRoots: [workspaceRoot],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = (await startServer(config)) as Served;
  stops.push(() => server.stop(true));
  return { server, hostToken: config.hostToken, clientToken: config.token };
}

describe("workspace relocate (PATCH /workspaces/:id/path)", () => {
  test("moves files, keeps id, updates path + authorizedRoots, disposes old dir", async () => {
    const oldRoot = await mkdtemp(join(tmpdir(), "ow-reloc-old-"));
    roots.push(oldRoot);
    await mkdir(join(oldRoot, ".mobile-coder"), { recursive: true });
    // per-session-subdir mapping + a subdir with a file — must ride along with the move.
    await writeFile(join(oldRoot, ".mobilework-sessions.json"), JSON.stringify({ ses_x: "sub_1" }), "utf8");
    await mkdir(join(oldRoot, "sub_1"), { recursive: true });
    await writeFile(join(oldRoot, "sub_1", "note.txt"), "hello", "utf8");

    const parent = await mkdtemp(join(tmpdir(), "ow-reloc-new-"));
    roots.push(parent);
    const target = join(parent, "moved"); // does not exist yet, same volume as oldRoot (tmpdir)

    const mock = startMockOpencode();
    const ow = await startServerAt(oldRoot, `http://127.0.0.1:${mock.server.port}`);
    const base = `http://127.0.0.1:${ow.server.port}`;

    // Touch the old directory first: only a directory with a live opencode
    // instance gets disposed on relocate (untouched dirs are skipped — there
    // is nothing to tear down and dispose would boot the instance first).
    const sessionsResponse = await fetch(`${base}/workspace/ws_1/sessions?limit=1`, {
      headers: clientAuth(ow.clientToken),
    });
    expect(sessionsResponse.status).toBe(200);

    const res = await fetch(`${base}/workspaces/ws_1/path`, {
      method: "PATCH",
      headers: hostAuth(ow.hostToken),
      body: JSON.stringify({ newPath: target }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { workspaces: Array<Record<string, unknown>> };
    const ws = body.workspaces.find((w) => w.id === "ws_1");
    expect(ws).toBeDefined();
    expect(ws?.path).toBe(target);
    expect(ws?.isDefault).toBe(true);

    // Files (incl. subdir + mapping file) moved; old folder gone.
    expect(await pathExists(join(target, ".mobilework-sessions.json"))).toBe(true);
    expect(await readFile(join(target, "sub_1", "note.txt"), "utf8")).toBe("hello");
    expect(await pathExists(oldRoot)).toBe(false);

    // Old dir's opencode instance disposed before the move.
    const disposed = mock.requests.find((r) => r.pathname === "/instance/dispose");
    expect(disposed).toBeDefined();
    expect(disposed?.search).toContain(encodeURIComponent(oldRoot));
  });

  test("rejects a non-empty target with 409 and leaves the source intact", async () => {
    const oldRoot = await mkdtemp(join(tmpdir(), "ow-reloc-old2-"));
    roots.push(oldRoot);
    const target = await mkdtemp(join(tmpdir(), "ow-reloc-occupied-"));
    roots.push(target);
    await writeFile(join(target, "occupied.txt"), "x", "utf8");

    const mock = startMockOpencode();
    const ow = await startServerAt(oldRoot, `http://127.0.0.1:${mock.server.port}`);

    const res = await fetch(`http://127.0.0.1:${ow.server.port}/workspaces/ws_1/path`, {
      method: "PATCH",
      headers: hostAuth(ow.hostToken),
      body: JSON.stringify({ newPath: target }),
    });
    expect(res.status).toBe(409);
    expect(await pathExists(oldRoot)).toBe(true);
  });
});
