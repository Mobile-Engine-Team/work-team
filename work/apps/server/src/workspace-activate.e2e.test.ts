import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "./server.js";
import { resetTouchedOpencodeDirectories } from "./opencode-touched-directories.js";
import { withEngineInstanceDisposeEvents } from "./test-engine-instance-events.js";
import type { ServerConfig } from "./types.js";

// 避免 C2 的 DB 读模型在本机真实 opencode.db 上劫持读路径（flag 在每次调用现读）。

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
  // The touched-directory registry is module-global; keep tests isolated.
  resetTouchedOpencodeDirectories();
});

async function createWorkspaceRoot() {
  const root = await mkdtemp(join(tmpdir(), "openwork-activate-"));
  await mkdir(join(root, ".opencode"), { recursive: true });
  roots.push(root);
  return root;
}

function hostAuth(token: string) {
  return { "X-OpenWork-Host-Token": token };
}

function clientAuth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

function workspaceIdsFromConfig(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  if (!("workspaces" in value) || !Array.isArray(value.workspaces)) return [];
  return value.workspaces.flatMap((workspace) =>
    workspace && typeof workspace === "object" && !Array.isArray(workspace) && "id" in workspace && typeof workspace.id === "string"
      ? [workspace.id]
      : [],
  );
}

function workspacesFromConfig(value: unknown): Array<Record<string, unknown>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  if (!("workspaces" in value) || !Array.isArray(value.workspaces)) return [];
  return value.workspaces.filter(
    (workspace): workspace is Record<string, unknown> =>
      Boolean(workspace) && typeof workspace === "object" && !Array.isArray(workspace),
  );
}

function authorizedRootsFromConfig(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  if (!("authorizedRoots" in value) || !Array.isArray(value.authorizedRoots)) return [];
  return value.authorizedRoots.filter((root): root is string => typeof root === "string");
}

async function readPersistedWorkspaceIds(configPath: string) {
  return workspaceIdsFromConfig(JSON.parse(await readFile(configPath, "utf8")));
}

async function readPersistedConfig(configPath: string): Promise<unknown> {
  return JSON.parse(await readFile(configPath, "utf8"));
}

function startMockOpencode(options?: { busy?: boolean; defaultDirectory?: string }) {
  const requests: Array<{ pathname: string; search: string }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // 释放屏障要等 `server.instance.disposed` 事件，模拟引擎必须补发（真实 1.16.2 行为）；
    // defaultDirectory 供「释放请求不带 directory」的默认实例场景使用（引擎自报 /path）。
    fetch: withEngineInstanceDisposeEvents((request) => {
      const url = new URL(request.url);
      requests.push({ pathname: url.pathname, search: url.search });

      if (url.pathname === "/instance/dispose") {
        return Response.json({ disposed: true });
      }

      if (url.pathname === "/session") {
        return Response.json([]);
      }

      if (url.pathname === "/session/status") {
        return Response.json(options?.busy ? { ses_1: { type: "busy" } } : {});
      }

      if (url.pathname === "/permission" || url.pathname === "/question") {
        return Response.json([]);
      }

      return Response.json({ code: "not_found", message: "Not found" }, { status: 404 });
    }, options?.defaultDirectory ? { defaultDirectory: options.defaultDirectory } : {}),
  }) as Served;
  stops.push(() => server.stop(true));
  return { server, requests };
}

function startMockRemoteOpenwork() {
  const requests: Array<{ pathname: string; authorization: string | null }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      requests.push({ pathname: url.pathname, authorization: request.headers.get("authorization") });

      if (url.pathname === "/workspaces") {
        return Response.json({
          activeId: "ws_remote",
          items: [
            { id: "ws_remote", name: "Remote Project", path: "/remote/project" },
            { id: "ws_other", name: "Other", path: "/remote/other" },
          ],
        });
      }

      return Response.json({ code: "not_found", message: "Not found" }, { status: 404 });
    },
  }) as Served;
  stops.push(() => server.stop(true));
  return { server, requests };
}

async function startOpenworkServer(input: {
  workspaceRoot: string;
  opencodeBaseUrl: string;
  readOnly?: boolean;
}) {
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
    readOnly: input.readOnly ?? false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = await startServer(config) as Served;
  stops.push(() => server.stop(true));
  return { server, hostToken: config.hostToken, clientToken: config.token };
}

async function startOpenworkServerWithWorkspaces(input: {
  configPath: string;
  workspaces: ServerConfig["workspaces"];
  authorizedRoots: string[];
  opencodeBaseUrl?: string;
  opencodeUsername?: string;
  opencodePassword?: string;
  readOnly?: boolean;
}) {
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    configPath: input.configPath,
    corsOrigins: ["*"],
    workspaces: input.workspaces,
    authorizedRoots: input.authorizedRoots,
    opencodeBaseUrl: input.opencodeBaseUrl,
    opencodeUsername: input.opencodeUsername,
    opencodePassword: input.opencodePassword,
    readOnly: input.readOnly ?? false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = await startServer(config) as Served;
  stops.push(() => server.stop(true));
  return { server, hostToken: config.hostToken };
}

describe("workspace activation", () => {
  test("reloads the bound OpenCode engine on activate when the directory was touched", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const mock = startMockOpencode();
    const openwork = await startOpenworkServer({
      workspaceRoot,
      opencodeBaseUrl: `http://127.0.0.1:${mock.server.port}`,
    });

    const base = `http://127.0.0.1:${openwork.server.port}`;
    // Touch the directory first (any opencode-bound call): only then does the
    // engine hold a per-directory instance worth disposing on activate.
    const sessionsResponse = await fetch(`${base}/workspace/ws_1/sessions?limit=1`, {
      headers: clientAuth(openwork.clientToken),
    });
    expect(sessionsResponse.status).toBe(200);

    const response = await fetch(`${base}/workspaces/ws_1/activate`, {
      method: "POST",
      headers: hostAuth(openwork.hostToken),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.activeId).toBe("ws_1");

    const reloadRequest = mock.requests.find(
      (request) => request.pathname === "/instance/dispose",
    );
    expect(reloadRequest).toBeDefined();
    expect(reloadRequest?.search).toContain(
      `directory=${encodeURIComponent(workspaceRoot)}`,
    );
  });

  test("skips the engine dispose on activate when the directory was never touched", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const mock = startMockOpencode();
    const openwork = await startOpenworkServer({
      workspaceRoot,
      opencodeBaseUrl: `http://127.0.0.1:${mock.server.port}`,
    });

    // No opencode-bound request since (simulated) engine start: the directory
    // has no live instance, and opencode's dispose route would BOOT one first
    // (60-120s+ cold start) just to tear it down — so it must be skipped.
    const base = `http://127.0.0.1:${openwork.server.port}`;
    const response = await fetch(`${base}/workspaces/ws_1/activate`, {
      method: "POST",
      headers: hostAuth(openwork.hostToken),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.activeId).toBe("ws_1");
    expect(
      mock.requests.some((request) => request.pathname === "/instance/dispose"),
    ).toBe(false);
  });

  test("activity observation does not make a cold directory eligible for reload", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const mock = startMockOpencode();
    const openwork = await startOpenworkServer({
      workspaceRoot,
      opencodeBaseUrl: `http://127.0.0.1:${mock.server.port}`,
    });

    const base = `http://127.0.0.1:${openwork.server.port}`;
    const activityResponse = await fetch(`${base}/workspace/ws_1/activity-summary`, {
      headers: clientAuth(openwork.clientToken),
    });
    expect(activityResponse.status).toBe(200);
    expect(mock.requests.length).toBeGreaterThan(0);
    const requestsAfterObservation = mock.requests.length;

    const activateResponse = await fetch(`${base}/workspaces/ws_1/activate`, {
      method: "POST",
      headers: hostAuth(openwork.hostToken),
    });
    expect(activateResponse.status).toBe(200);
    expect(mock.requests).toHaveLength(requestsAfterObservation);
    expect(
      mock.requests.some((request) => request.pathname === "/instance/dispose"),
    ).toBe(false);
  });

  test("defers the engine reload on activate when a touched directory reports busy", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const mock = startMockOpencode({ busy: true });
    const openwork = await startOpenworkServer({
      workspaceRoot,
      opencodeBaseUrl: `http://127.0.0.1:${mock.server.port}`,
    });

    const base = `http://127.0.0.1:${openwork.server.port}`;
    // Touch the directory so the busy preflight has a live candidate to query.
    const sessionsResponse = await fetch(`${base}/workspace/ws_1/sessions?limit=1`, {
      headers: clientAuth(openwork.clientToken),
    });
    expect(sessionsResponse.status).toBe(200);

    const response = await fetch(`${base}/workspaces/ws_1/activate`, {
      method: "POST",
      headers: hostAuth(openwork.hostToken),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.activeId).toBe("ws_1");
    expect(body.reloaded).toBe(false);
    expect(body.deferred).toBe(true);
    expect(
      mock.requests.some((request) => request.pathname === "/instance/dispose"),
    ).toBe(false);
  });

  test("skips the dispose again after an engine restart resets touched tracking", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const mock = startMockOpencode();
    const openwork = await startOpenworkServer({
      workspaceRoot,
      opencodeBaseUrl: `http://127.0.0.1:${mock.server.port}`,
    });

    const base = `http://127.0.0.1:${openwork.server.port}`;
    const sessionsResponse = await fetch(`${base}/workspace/ws_1/sessions?limit=1`, {
      headers: clientAuth(openwork.clientToken),
    });
    expect(sessionsResponse.status).toBe(200);

    const firstActivate = await fetch(`${base}/workspaces/ws_1/activate`, {
      method: "POST",
      headers: hostAuth(openwork.hostToken),
    });
    expect(firstActivate.status).toBe(200);
    expect(
      mock.requests.filter((request) => request.pathname === "/instance/dispose"),
    ).toHaveLength(1);

    // Engine restart: createManagedOpencodeServer resets the touched registry
    // once the new engine reports ready (resetTouchedOpencodeDirectories).
    resetTouchedOpencodeDirectories();

    const secondActivate = await fetch(`${base}/workspaces/ws_1/activate`, {
      method: "POST",
      headers: hostAuth(openwork.hostToken),
    });
    expect(secondActivate.status).toBe(200);
    expect(
      mock.requests.filter((request) => request.pathname === "/instance/dispose"),
    ).toHaveLength(1);
  });

  test("does not infer an external engine authority or write during readonly activation", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const root = await createWorkspaceRoot();
    const stableSkillsDir = join(root, "stable-home", ".mobilework", "skills");
    const opencodeConfigDir = join(root, "opencode-config");
    const hiddenConfigPath = join(workspaceRoot, ".opencode", "opencode.jsonc");
    const previousConfigDir = process.env.MOBILE_CODER_CONFIG_DIR;
    const previousSkillsDir = process.env.MOBILEWORK_SKILLS_DIR;
    process.env.MOBILE_CODER_CONFIG_DIR = opencodeConfigDir;
    process.env.MOBILEWORK_SKILLS_DIR = stableSkillsDir;
    const original =
      `{\n  "skills": { "paths": [${JSON.stringify(stableSkillsDir)}] }\n}\n`;
    await writeFile(hiddenConfigPath, original, "utf8");
    const mock = startMockOpencode();
    const openwork = await startOpenworkServer({
      workspaceRoot,
      opencodeBaseUrl: `http://127.0.0.1:${mock.server.port}`,
      readOnly: true,
    });

    try {
      const response = await fetch(
        `http://127.0.0.1:${openwork.server.port}/workspaces/ws_1/activate`,
        {
          method: "POST",
          headers: hostAuth(openwork.hostToken),
        },
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.skillDiscovery).toBeUndefined();
      expect(await readFile(hiddenConfigPath, "utf8")).toBe(original);
      expect(existsSync(opencodeConfigDir)).toBe(false);
    } finally {
      if (previousConfigDir === undefined) delete process.env.MOBILE_CODER_CONFIG_DIR;
      else process.env.MOBILE_CODER_CONFIG_DIR = previousConfigDir;
      if (previousSkillsDir === undefined) delete process.env.MOBILEWORK_SKILLS_DIR;
      else process.env.MOBILEWORK_SKILLS_DIR = previousSkillsDir;
    }
  });

  test("persists activation order only when requested", async () => {
    const firstRoot = await createWorkspaceRoot();
    const secondRoot = await createWorkspaceRoot();
    const configPath = join(firstRoot, "server.json");
    const workspaces: ServerConfig["workspaces"] = [
      {
        id: "ws_1",
        name: "One",
        path: firstRoot,
        preset: "starter",
        workspaceType: "local",
      },
      {
        id: "ws_2",
        name: "Two",
        path: secondRoot,
        preset: "starter",
        workspaceType: "local",
      },
    ];
    await writeFile(
      configPath,
      `${JSON.stringify({ workspaces, authorizedRoots: [firstRoot, secondRoot] }, null, 2)}\n`,
      "utf8",
    );
    const openwork = await startOpenworkServerWithWorkspaces({
      configPath,
      workspaces,
      authorizedRoots: [firstRoot, secondRoot],
    });

    const base = `http://127.0.0.1:${openwork.server.port}`;
    const persistedResponse = await fetch(`${base}/workspaces/ws_2/activate?persist=true`, {
      method: "POST",
      headers: hostAuth(openwork.hostToken),
    });
    expect(persistedResponse.status).toBe(200);
    const persistedBody = await persistedResponse.json();
    expect(persistedBody.activeId).toBe("ws_2");
    expect(persistedBody.persisted).toBe(true);
    expect(await readPersistedWorkspaceIds(configPath)).toEqual(["ws_2", "ws_1"]);

    const volatileResponse = await fetch(`${base}/workspaces/ws_1/activate`, {
      method: "POST",
      headers: hostAuth(openwork.hostToken),
    });
    expect(volatileResponse.status).toBe(200);
    const volatileBody = await volatileResponse.json();
    expect(volatileBody.activeId).toBe("ws_1");
    expect(volatileBody.persisted).toBe(false);
    expect(await readPersistedWorkspaceIds(configPath)).toEqual(["ws_2", "ws_1"]);

    const bodyPersistedResponse = await fetch(`${base}/workspaces/ws_1/activate`, {
      method: "POST",
      headers: { ...hostAuth(openwork.hostToken), "Content-Type": "application/json" },
      body: JSON.stringify({ persist: true }),
    });
    expect(bodyPersistedResponse.status).toBe(200);
    const bodyPersistedBody = await bodyPersistedResponse.json();
    expect(bodyPersistedBody.activeId).toBe("ws_1");
    expect(bodyPersistedBody.persisted).toBe(true);
    expect(await readPersistedWorkspaceIds(configPath)).toEqual(["ws_1", "ws_2"]);
  });
});

describe("engine reload busy gate for null-directory workspaces", () => {
  // resolveOpencodeDirectory 对无显式 directory 的 remote 工作区返回 null：touched
  // 集合按目录记录，null 目录永远「未 touched」，busy preflight 必须回退查询默认
  // 实例（与 reload 侧「null 目录无条件 dispose 默认实例」对称），否则 busy 保护
  // 对这类工作区整体失效。
  async function startRemoteWorkspaceServer(input: { busy: boolean }) {
    const configRoot = await createWorkspaceRoot();
    const remoteRoot = await createWorkspaceRoot();
    const configPath = join(configRoot, "server.json");
    // 默认实例（无显式 directory）的释放要靠引擎自报 /path 来匹配 disposed 事件。
    const mock = startMockOpencode({ busy: input.busy, defaultDirectory: remoteRoot });
    const workspaces: ServerConfig["workspaces"] = [
      {
        id: "ws_remote",
        name: "Remote",
        path: remoteRoot,
        preset: "remote",
        workspaceType: "remote",
        remoteType: "opencode",
        baseUrl: `http://127.0.0.1:${mock.server.port}`,
      },
    ];
    await writeFile(
      configPath,
      `${JSON.stringify({ workspaces, authorizedRoots: [remoteRoot] }, null, 2)}\n`,
      "utf8",
    );
    const openwork = await startOpenworkServerWithWorkspaces({
      configPath,
      workspaces,
      authorizedRoots: [remoteRoot],
      // readOnly 跳过 resolveWorkspace 的 ensureWorkspaceFiles/bootstrap reload
      // 副作用，让 /instance/dispose 只可能来自被测的 engine/reload 路由。
      readOnly: true,
    });
    return { mock, base: `http://127.0.0.1:${openwork.server.port}` };
  }

  test("defers engine reload when the default instance reports busy", async () => {
    const { mock, base } = await startRemoteWorkspaceServer({ busy: true });

    const response = await fetch(`${base}/workspace/ws_remote/engine/reload`, {
      method: "POST",
      headers: clientAuth("owt_test_token"),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.reloaded).toBe(false);
    expect(body.deferred).toBe(true);
    expect(body.reason).toBe("workspace_busy");
    expect(
      mock.requests.some((request) => request.pathname === "/instance/dispose"),
    ).toBe(false);
  });

  test("disposes the default instance when it reports idle", async () => {
    const { mock, base } = await startRemoteWorkspaceServer({ busy: false });

    const response = await fetch(`${base}/workspace/ws_remote/engine/reload`, {
      method: "POST",
      headers: clientAuth("owt_test_token"),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.reloaded).toBe(true);
    // null 目录：dispose 默认实例，不带 directory 参数。
    const disposeRequest = mock.requests.find(
      (request) => request.pathname === "/instance/dispose",
    );
    expect(disposeRequest).toBeDefined();
    expect(disposeRequest?.search).toBe("");
  });
});

describe("workspace lifecycle registry", () => {
  test("creates server config file when adding a local workspace", async () => {
    const configRoot = await createWorkspaceRoot();
    const workspaceRoot = await createWorkspaceRoot();
    const configPath = join(configRoot, "server.json");
    const openwork = await startOpenworkServerWithWorkspaces({
      configPath,
      workspaces: [],
      authorizedRoots: [],
    });

    const base = `http://127.0.0.1:${openwork.server.port}`;
    const response = await fetch(`${base}/workspaces/local`, {
      method: "POST",
      headers: { ...hostAuth(openwork.hostToken), "Content-Type": "application/json" },
      body: JSON.stringify({ folderPath: workspaceRoot, name: "Persisted Local", preset: "starter" }),
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.persisted).toBe(true);

    const persisted = await readPersistedConfig(configPath);
    const workspaces = workspacesFromConfig(persisted);
    expect(workspaces[0]?.path).toBe(workspaceRoot);
    expect(workspaces[0]?.name).toBe("Persisted Local");
    expect(authorizedRootsFromConfig(persisted)).toEqual([workspaceRoot]);
  });

  test("does not project server process paths into an external engine on local registration", async () => {
    const configRoot = await createWorkspaceRoot();
    const workspaceRoot = await createWorkspaceRoot();
    const configPath = join(configRoot, "server.json");
    const opencodeConfigDir = join(configRoot, "opencode-config");
    const stableSkillsDir = join(configRoot, "stable-home", ".mobilework", "skills");
    const hiddenConfigPath = join(workspaceRoot, ".opencode", "opencode.jsonc");
    const projectConfigPath = join(workspaceRoot, "opencode.jsonc");
    const previousConfigDir = process.env.MOBILE_CODER_CONFIG_DIR;
    const previousSkillsDir = process.env.MOBILEWORK_SKILLS_DIR;
    process.env.MOBILE_CODER_CONFIG_DIR = opencodeConfigDir;
    process.env.MOBILEWORK_SKILLS_DIR = stableSkillsDir;
    const original =
      `{\n  "skills": { "paths": [${JSON.stringify(stableSkillsDir)}] }\n}\n`;
    await writeFile(hiddenConfigPath, original, "utf8");
    await writeFile(
      projectConfigPath,
      '{\n  "skills": { "paths": ["./project-skills"] }\n}\n',
      "utf8",
    );
    const mock = startMockOpencode();
    const openwork = await startOpenworkServerWithWorkspaces({
      configPath,
      workspaces: [],
      authorizedRoots: [],
      opencodeBaseUrl: `http://127.0.0.1:${mock.server.port}`,
    });

    try {
      const response = await fetch(`http://127.0.0.1:${openwork.server.port}/workspaces/local`, {
        method: "POST",
        headers: { ...hostAuth(openwork.hostToken), "Content-Type": "application/json" },
        body: JSON.stringify({ folderPath: workspaceRoot, name: "Migrated Local", preset: "starter" }),
      });
      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.skillDiscovery).toBeUndefined();
      expect(await readFile(hiddenConfigPath, "utf8")).toBe(original);
      expect(await readFile(projectConfigPath, "utf8")).toContain("./project-skills");
      expect(existsSync(opencodeConfigDir)).toBe(false);
      expect(
        mock.requests.some(
          (request) =>
            request.pathname === "/instance/dispose" &&
            request.search.includes(encodeURIComponent(workspaceRoot)),
        ),
      ).toBe(false);
    } finally {
      if (previousConfigDir === undefined) delete process.env.MOBILE_CODER_CONFIG_DIR;
      else process.env.MOBILE_CODER_CONFIG_DIR = previousConfigDir;
      if (previousSkillsDir === undefined) delete process.env.MOBILEWORK_SKILLS_DIR;
      else process.env.MOBILEWORK_SKILLS_DIR = previousSkillsDir;
    }
  });

  test("does not persist transient local OpenCode runtime fields", async () => {
    const configRoot = await createWorkspaceRoot();
    const workspaceRoot = await createWorkspaceRoot();
    const configPath = join(configRoot, "server.json");
    const openwork = await startOpenworkServerWithWorkspaces({
      configPath,
      workspaces: [],
      authorizedRoots: [],
      opencodeBaseUrl: "http://127.0.0.1:49999",
      opencodeUsername: "runtime-user",
      opencodePassword: "runtime-pass",
    });

    const base = `http://127.0.0.1:${openwork.server.port}`;
    const response = await fetch(`${base}/workspaces/local`, {
      method: "POST",
      headers: { ...hostAuth(openwork.hostToken), "Content-Type": "application/json" },
      body: JSON.stringify({ folderPath: workspaceRoot, name: "Runtime Local", preset: "starter" }),
    });
    expect(response.status).toBe(201);

    const persisted = await readPersistedConfig(configPath);
    const workspace = workspacesFromConfig(persisted)[0];
    expect(workspace?.path).toBe(workspaceRoot);
    expect(workspace?.baseUrl).toBeUndefined();
    expect(workspace?.directory).toBeUndefined();
    expect(workspace?.opencodeUsername).toBeUndefined();
    expect(workspace?.opencodePassword).toBeUndefined();
  });

  test("creates and persists remote OpenWork workspace records", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const configPath = join(workspaceRoot, "server.json");
    await writeFile(configPath, `${JSON.stringify({ workspaces: [], authorizedRoots: [] }, null, 2)}\n`, "utf8");
    const remote = startMockRemoteOpenwork();
    const openwork = await startOpenworkServerWithWorkspaces({
      configPath,
      workspaces: [],
      authorizedRoots: [],
    });

    const base = `http://127.0.0.1:${openwork.server.port}`;
    const response = await fetch(`${base}/workspaces/remote`, {
      method: "POST",
      headers: { ...hostAuth(openwork.hostToken), "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: `http://127.0.0.1:${remote.server.port}`,
        openworkHostUrl: `http://127.0.0.1:${remote.server.port}`,
        openworkToken: "remote_token",
        directory: "/remote/project",
        remoteType: "openwork",
        sandboxRunId: "run_1",
      }),
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.activeId).toBe("rem_ws_remote");
    expect(body.workspaces[0].openworkWorkspaceId).toBe("ws_remote");
    expect(body.workspaces[0].openworkWorkspaceName).toBe("Remote Project");
    expect(remote.requests[0]).toEqual({ pathname: "/workspaces", authorization: "Bearer remote_token" });

    const persisted = await readPersistedConfig(configPath);
    const workspaces = workspacesFromConfig(persisted);
    expect(workspaces[0]?.id).toBe("rem_ws_remote");
    expect(workspaces[0]?.workspaceType).toBe("remote");
    expect(workspaces[0]?.remoteType).toBe("openwork");
    expect(workspaces[0]?.sandboxRunId).toBe("run_1");
    expect(authorizedRootsFromConfig(persisted)).toEqual([]);
  });

  test("updates remote connection credentials in the server registry", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const configPath = join(workspaceRoot, "server.json");
    const workspaces: ServerConfig["workspaces"] = [
      {
        id: "rem_ws_remote",
        name: "Remote",
        path: "/remote/old",
        preset: "remote",
        workspaceType: "remote",
        remoteType: "openwork",
        baseUrl: "https://old-worker.example.test",
        openworkHostUrl: "https://old-worker.example.test",
        openworkToken: "old-token",
        openworkWorkspaceId: "ws_remote",
      },
      {
        id: "ws_direct",
        name: "Direct",
        path: "/direct/old",
        preset: "remote",
        workspaceType: "remote",
        remoteType: "opencode",
        baseUrl: "https://old-runtime.example.test",
        opencodeUsername: "old-user",
        opencodePassword: "old-password",
      },
    ];
    await writeFile(
      configPath,
      `${JSON.stringify({ workspaces, authorizedRoots: [] }, null, 2)}\n`,
      "utf8",
    );
    const openwork = await startOpenworkServerWithWorkspaces({
      configPath,
      workspaces,
      authorizedRoots: [],
    });
    const base = `http://127.0.0.1:${openwork.server.port}`;

    const openworkResponse = await fetch(`${base}/workspaces/rem_ws_remote/remote`, {
      method: "PATCH",
      headers: { ...hostAuth(openwork.hostToken), "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: "https://new-worker.example.test/workspace/ws_remote",
        openworkHostUrl: "https://new-worker.example.test/workspace/ws_remote",
        openworkToken: "new-token",
        directory: "/remote/new",
        displayName: "Updated Remote",
        remoteType: "openwork",
      }),
    });
    expect(openworkResponse.status).toBe(200);

    const directResponse = await fetch(`${base}/workspaces/ws_direct/remote`, {
      method: "PATCH",
      headers: { ...hostAuth(openwork.hostToken), "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: "https://runtime.example.test",
        openworkToken: "new-password",
        directory: "/direct/new",
        remoteType: "opencode",
        opencode: {
          baseUrl: "https://runtime.example.test",
          directory: "/direct/new",
          username: "custom-user",
          password: "new-password",
        },
      }),
    });
    expect(directResponse.status).toBe(200);
    const directBody = await directResponse.json();
    expect(
      directBody.workspaces.find((workspace: { id?: string }) => workspace.id === "ws_direct")?.opencode,
    ).toEqual({
      baseUrl: "https://runtime.example.test",
      directory: "/direct/new",
      username: "custom-user",
      password: "new-password",
    });

    const persisted = workspacesFromConfig(await readPersistedConfig(configPath));
    const remote = persisted.find((workspace) => workspace.id === "rem_ws_remote");
    expect(remote).toMatchObject({
      path: "/remote/new",
      directory: "/remote/new",
      baseUrl: "https://new-worker.example.test",
      openworkHostUrl: "https://new-worker.example.test",
      openworkToken: "new-token",
      openworkWorkspaceId: "ws_remote",
      displayName: "Updated Remote",
    });
    const direct = persisted.find((workspace) => workspace.id === "ws_direct");
    expect(direct).toMatchObject({
      path: "/direct/new",
      directory: "/direct/new",
      baseUrl: "https://runtime.example.test",
      opencodeUsername: "custom-user",
      opencodePassword: "new-password",
    });
  });

  test("protects remote connection updates and rejects incompatible records", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const configPath = join(workspaceRoot, "server.json");
    const workspaces: ServerConfig["workspaces"] = [
      {
        id: "ws_local",
        name: "Local",
        path: workspaceRoot,
        preset: "starter",
        workspaceType: "local",
      },
      {
        id: "rem_ws_remote",
        name: "Remote",
        path: "/remote/project",
        preset: "remote",
        workspaceType: "remote",
        remoteType: "openwork",
        baseUrl: "https://worker.example.test",
        openworkHostUrl: "https://worker.example.test",
        openworkWorkspaceId: "ws_remote",
      },
    ];
    await writeFile(
      configPath,
      `${JSON.stringify({ workspaces, authorizedRoots: [workspaceRoot] }, null, 2)}\n`,
      "utf8",
    );
    const openwork = await startOpenworkServerWithWorkspaces({
      configPath,
      workspaces,
      authorizedRoots: [workspaceRoot],
    });
    const base = `http://127.0.0.1:${openwork.server.port}`;
    const body = JSON.stringify({
      baseUrl: "https://runtime.example.test",
      remoteType: "opencode",
    });

    const unauthenticated = await fetch(`${base}/workspaces/rem_ws_remote/remote`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body,
    });
    expect(unauthenticated.status).toBe(401);

    const local = await fetch(`${base}/workspaces/ws_local/remote`, {
      method: "PATCH",
      headers: { ...hostAuth(openwork.hostToken), "Content-Type": "application/json" },
      body,
    });
    expect(local.status).toBe(400);
    expect((await local.json()).causeCode).toBe("invalid_workspace");

    const typeChange = await fetch(`${base}/workspaces/rem_ws_remote/remote`, {
      method: "PATCH",
      headers: { ...hostAuth(openwork.hostToken), "Content-Type": "application/json" },
      body,
    });
    expect(typeChange.status).toBe(400);
    expect((await typeChange.json()).causeCode).toBe("invalid_remote_type");
  });

  test("renames activates and deletes remote records without authorized roots", async () => {
    const workspaceRoot = await createWorkspaceRoot();
    const configPath = join(workspaceRoot, "server.json");
    const workspaces: ServerConfig["workspaces"] = [
      {
        id: "rem_ws_one",
        name: "One",
        path: "/remote/one",
        preset: "remote",
        workspaceType: "remote",
        remoteType: "openwork",
        baseUrl: "http://127.0.0.1:9",
        openworkWorkspaceId: "ws_one",
      },
      {
        id: "rem_ws_two",
        name: "Two",
        path: "/remote/two",
        preset: "remote",
        workspaceType: "remote",
        remoteType: "openwork",
        baseUrl: "http://127.0.0.1:9",
        openworkWorkspaceId: "ws_two",
      },
    ];
    await writeFile(configPath, `${JSON.stringify({ workspaces, authorizedRoots: [] }, null, 2)}\n`, "utf8");
    const openwork = await startOpenworkServerWithWorkspaces({
      configPath,
      workspaces,
      authorizedRoots: [],
    });
    const base = `http://127.0.0.1:${openwork.server.port}`;

    const renameResponse = await fetch(`${base}/workspaces/rem_ws_one/display-name`, {
      method: "PATCH",
      headers: { ...hostAuth(openwork.hostToken), "Content-Type": "application/json" },
      body: JSON.stringify({ displayName: "Renamed One" }),
    });
    expect(renameResponse.status).toBe(200);
    let persisted = await readPersistedConfig(configPath);
    expect(workspacesFromConfig(persisted)[0]?.displayName).toBe("Renamed One");

    const activateResponse = await fetch(`${base}/workspaces/rem_ws_two/activate?persist=true`, {
      method: "POST",
      headers: hostAuth(openwork.hostToken),
    });
    expect(activateResponse.status).toBe(200);
    expect(await readPersistedWorkspaceIds(configPath)).toEqual(["rem_ws_two", "rem_ws_one"]);

    const deleteResponse = await fetch(`${base}/workspaces/rem_ws_one`, {
      method: "DELETE",
      headers: hostAuth(openwork.hostToken),
    });
    expect(deleteResponse.status).toBe(200);
    persisted = await readPersistedConfig(configPath);
    expect(workspaceIdsFromConfig(persisted)).toEqual(["rem_ws_two"]);
    expect(authorizedRootsFromConfig(persisted)).toEqual([]);
  });
});
