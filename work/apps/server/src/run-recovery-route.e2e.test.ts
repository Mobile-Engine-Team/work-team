import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

const roots: string[] = [];
const stops: Array<() => void | Promise<void>> = [];
const priorDataDir = process.env.MOBILEWORK_DATA_DIR;
const priorTokenStore = process.env.MOBILEWORK_TOKEN_STORE;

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
      server.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "openwork-run-recovery-route-env-"));
  roots.push(root);
  process.env.MOBILEWORK_DATA_DIR = join(root, "data");
  process.env.MOBILEWORK_TOKEN_STORE = join(root, "tokens.json");
});

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
  if (priorDataDir === undefined) delete process.env.MOBILEWORK_DATA_DIR;
  else process.env.MOBILEWORK_DATA_DIR = priorDataDir;
  if (priorTokenStore === undefined) delete process.env.MOBILEWORK_TOKEN_STORE;
  else process.env.MOBILEWORK_TOKEN_STORE = priorTokenStore;
});

async function boot(readOnly = false) {
  const workspace = await mkdtemp(join(tmpdir(), "openwork-run-recovery-route-workspace-"));
  roots.push(workspace);
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: await freePort(),
    configPath: join(workspace, "server.json"),
    token: "owt_run_recovery_client",
    hostToken: "owt_run_recovery_host",
    corsOrigins: ["*"],
    workspaces: [{ id: "ws_1", name: "Workspace", path: workspace, preset: "starter", workspaceType: "local" }],
    authorizedRoots: [workspace],
    readOnly,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = await startServer(config);
  stops.push(() => server.stop());
  return { base: `http://127.0.0.1:${server.port}`, token: config.token };
}

describe("run recovery control route", () => {
  test("requires authentication and returns not-found for an unknown stable run", async () => {
    const { base, token } = await boot();
    const path = "/workspace/ws_1/run-recovery/session-a/msg_018bcfe568001234567890ABCD/retry-now";
    expect((await fetch(`${base}${path}`, { method: "POST" })).status).toBe(401);
    expect((await fetch(`${base}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    })).status).toBe(404);
    expect((await fetch(`${base}/w/ws_1/run-recovery/session-a/msg_018bcfe568001234567890ABCD/stop`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    })).status).toBe(404);
    expect((await fetch(`${base}/w/ws_1/run-recovery/session-a/msg_018bcfe568001234567890ABCD/force-retry`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    })).status).toBe(404);
  });

  test("does not execute recovery controls on a read-only server", async () => {
    const { base, token } = await boot(true);
    const response = await fetch(
      `${base}/workspace/ws_1/run-recovery/session-a/msg_018bcfe568001234567890ABCD/force-retry`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      },
    );
    expect(response.status).toBe(403);
  });
});
