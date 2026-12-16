import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { startServer } from "./server.js";
import { workspaceIdForPath } from "./workspaces.js";
import { resetTouchedOpencodeDirectories } from "./opencode-touched-directories.js";
import { withEngineInstanceDisposeEvents } from "./test-engine-instance-events.js";
import type { ServerConfig, WorkspaceInfo } from "./types.js";


type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) {
    const root = roots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
  resetTouchedOpencodeDirectories();
});

const hostAuth = (token: string) => ({ "X-OpenWork-Host-Token": token, "content-type": "application/json" });

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

function startMockOpencode() {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: withEngineInstanceDisposeEvents(() => Response.json({ code: "not_found", message: "Not found" }, { status: 404 })),
  }) as Served;
  stops.push(() => server.stop(true));
  return server;
}

async function startServerWith(workspaces: WorkspaceInfo[], authorizedRoots: string[]) {
  const mock = startMockOpencode();
  const baseUrl = `http://127.0.0.1:${mock.port}`;
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    corsOrigins: ["*"],
    workspaces: workspaces.map((workspace) => ({ ...workspace, baseUrl })),
    authorizedRoots,
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = (await startServer(config)) as Served;
  stops.push(() => server.stop(true));
  return { server, hostToken: config.hostToken };
}

describe("default-storage workspace folder follows rename and delete", () => {
  test("renaming a default-storage child frees the old folder name", async () => {
    const storageDir = await mkdtemp(join(tmpdir(), "ow-defstore-"));
    roots.push(storageDir);
    const oldPath = join(storageDir, "Mobile work03");
    const outsidePath = await mkdtemp(join(tmpdir(), "ow-outside-"));
    roots.push(outsidePath);
    const autoPath = join(storageDir, "automation-1");
    await mkdir(oldPath, { recursive: true });
    await mkdir(autoPath, { recursive: true });
    await writeFile(join(oldPath, "note.txt"), "keep", "utf8");
    await writeFile(join(autoPath, "auto.txt"), "auto", "utf8");
    await writeFile(join(outsidePath, "outside.txt"), "out", "utf8");

    const { server, hostToken } = await startServerWith(
      [
        { id: "ws_default", name: "Default", path: storageDir, preset: "starter", isDefault: true, workspaceType: "local" },
        { id: "ws_child", name: "Mobile work03", path: oldPath, preset: "starter", workspaceType: "local", displayName: "Mobile work03" },
        { id: "ws_auto", name: "automation-1", path: autoPath, preset: "starter", workspaceType: "local", automationKey: "job-1" },
        { id: "ws_outside", name: "Outside", path: outsidePath, preset: "starter", workspaceType: "local" },
      ],
      [storageDir, oldPath, autoPath, outsidePath],
    );
    const base = `http://127.0.0.1:${server.port}`;

    const rename = await fetch(`${base}/workspaces/ws_child/display-name`, {
      method: "PATCH",
      headers: hostAuth(hostToken),
      body: JSON.stringify({ displayName: "Mobile work02" }),
    });
    expect(rename.status).toBe(200);
    const renamed = (await rename.json()) as { workspaces: Array<{ id: string; path: string; displayName?: string; name?: string }> };
    const nextPath = resolve(join(storageDir, "Mobile work02"));
    const child = renamed.workspaces.find((workspace) => workspace.path === nextPath);
    expect(child?.id).toBe(workspaceIdForPath(nextPath));
    expect(child?.id).not.toBe("ws_child");
    expect(child?.displayName).toBe("Mobile work02");
    expect(child?.name).toBe("Mobile work02");
    expect(await pathExists(join(nextPath, "note.txt"))).toBe(true);
    expect(await pathExists(oldPath)).toBe(false);

    const recreated = await fetch(`${base}/workspaces/local`, {
      method: "POST",
      headers: hostAuth(hostToken),
      body: JSON.stringify({ folderPath: oldPath, name: "Mobile work03", preset: "starter" }),
    });
    expect(recreated.status).toBe(201);
    expect(await pathExists(oldPath)).toBe(true);
    const recreatedBody = (await recreated.json()) as { workspaces: Array<{ id: string; path: string }> };
    const oldResolved = resolve(oldPath);
    expect(recreatedBody.workspaces.some((workspace) => workspace.path === nextPath && workspace.id === child?.id)).toBe(true);
    expect(recreatedBody.workspaces.some((workspace) => workspace.path === oldResolved && workspace.id === workspaceIdForPath(oldResolved))).toBe(true);

    const autoRename = await fetch(`${base}/workspaces/ws_auto/display-name`, {
      method: "PATCH",
      headers: hostAuth(hostToken),
      body: JSON.stringify({ displayName: "自动化任务" }),
    });
    expect(autoRename.status).toBe(200);
    const autoBody = (await autoRename.json()) as { workspaces: Array<{ id: string; path: string; displayName?: string }> };
    expect(autoBody.workspaces.find((workspace) => workspace.id === "ws_auto")?.path).toBe(resolve(autoPath));
    expect(await pathExists(join(autoPath, "auto.txt"))).toBe(true);

    const outsideRename = await fetch(`${base}/workspaces/ws_outside/display-name`, {
      method: "PATCH",
      headers: hostAuth(hostToken),
      body: JSON.stringify({ displayName: "别的名字" }),
    });
    expect(outsideRename.status).toBe(200);
    expect(await pathExists(join(outsidePath, "outside.txt"))).toBe(true);
  });

  test("deleting a workspace unregisters it and leaves the folder on disk", async () => {
    const storageDir = await mkdtemp(join(tmpdir(), "ow-defdel-"));
    roots.push(storageDir);
    const childPath = join(storageDir, "Mobile work01");
    const outsidePath = await mkdtemp(join(tmpdir(), "ow-outdel-"));
    roots.push(outsidePath);
    await mkdir(childPath, { recursive: true });
    await writeFile(join(childPath, "note.txt"), "gone", "utf8");
    await writeFile(join(outsidePath, "outside.txt"), "stay", "utf8");

    const { server, hostToken } = await startServerWith(
      [
        { id: "ws_default", name: "Default", path: storageDir, preset: "starter", isDefault: true, workspaceType: "local" },
        { id: "ws_child", name: "Mobile work01", path: childPath, preset: "starter", workspaceType: "local" },
        { id: "ws_outside", name: "Outside", path: outsidePath, preset: "starter", workspaceType: "local" },
      ],
      [storageDir, childPath, outsidePath],
    );
    const base = `http://127.0.0.1:${server.port}`;

    const deletedChild = await fetch(`${base}/workspaces/ws_child`, {
      method: "DELETE",
      headers: hostAuth(hostToken),
    });
    expect(deletedChild.status).toBe(200);
    const deletedBody = (await deletedChild.json()) as { workspaces: Array<{ id: string }> };
    expect(deletedBody.workspaces.some((workspace) => workspace.id === "ws_child")).toBe(false);
    expect(await pathExists(join(childPath, "note.txt"))).toBe(true);
    expect(await pathExists(storageDir)).toBe(true);

    const deletedOutside = await fetch(`${base}/workspaces/ws_outside`, {
      method: "DELETE",
      headers: hostAuth(hostToken),
    });
    expect(deletedOutside.status).toBe(200);
    expect(await pathExists(join(outsidePath, "outside.txt"))).toBe(true);

    const deletedDefault = await fetch(`${base}/workspaces/ws_default`, {
      method: "DELETE",
      headers: hostAuth(hostToken),
    });
    expect(deletedDefault.status).toBe(200);
    expect(await pathExists(storageDir)).toBe(true);
  });
});
