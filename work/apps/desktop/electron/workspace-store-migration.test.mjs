import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createWorkspaceStore } from "./workspace-store.mjs";

async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mobilework-ws-migrate-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function createStore(userDataDir) {
  return createWorkspaceStore({
    desktopPaths: {
      userDataDir,
      systemHomeDir: userDataDir,
      runtime: { xdgConfigHome: path.join(userDataDir, "xdg") },
      persistent: { skillsDir: path.join(userDataDir, "skills"), dataDirName: ".mobilework" },
    },
    execResult: (ok, stdout = "", stderr = "") => ({ ok, stdout, stderr, status: ok ? 0 : 1 }),
    getRuntimeManager: () => null,
  });
}

function captureWarn() {
  const messages = [];
  const original = console.warn;
  console.warn = (...args) => messages.push(args.map(String).join(" "));
  return {
    messages,
    restore() {
      console.warn = original;
    },
  };
}

const LEGACY_REMOTE = {
  id: "rem_alpha",
  name: "Alpha Remote",
  path: "/remote/alpha",
  workspaceType: "remote",
  remoteType: "opencode",
  baseUrl: "https://alpha.example.test",
  directory: "/remote/alpha",
};

describe("migrateLegacyWorkspaceRegistryToServerIfNeeded", () => {
  it("no legacy registry → skipped, no file created", async () => {
    await withTempDir(async (dir) => {
      const store = createStore(dir);
      const serverJson = path.join(dir, "server.json");
      const result = await store.migrateLegacyWorkspaceRegistryToServerIfNeeded(serverJson);
      assert.deepEqual(result, { migrated: 0, skipped: "no-legacy-registry" });
      assert.equal(existsSync(serverJson), false);
    });
  });

  it("moves legacy remote entries into server.json, idempotent, renames registry aside", async () => {
    await withTempDir(async (dir) => {
      const store = createStore(dir);
      const registryPath = path.join(dir, "openwork-workspaces.json");
      await writeFile(registryPath, `${JSON.stringify({ selectedId: "rem_alpha", workspaces: [LEGACY_REMOTE] }, null, 2)}\n`, "utf8");
      const serverJson = path.join(dir, "server.json");
      await writeFile(serverJson, '{"workspaces": []}\n', "utf8");

      const first = await store.migrateLegacyWorkspaceRegistryToServerIfNeeded(serverJson);
      assert.deepEqual(first, { migrated: 1, skipped: null });

      const written = JSON.parse(await readFile(serverJson, "utf8"));
      assert.equal(written.workspaces.length, 1);
      assert.equal(written.workspaces[0].id, "rem_alpha");
      assert.equal(written.workspaces[0].workspaceType, "remote");
      assert.equal(existsSync(registryPath), false);
      assert.equal(existsSync(`${registryPath}.migrated`), true);

      // 幂等:再次运行无新增、无错误。
      const second = await store.migrateLegacyWorkspaceRegistryToServerIfNeeded(serverJson);
      assert.deepEqual(second, { migrated: 0, skipped: "no-legacy-registry" });
      const after = JSON.parse(await readFile(serverJson, "utf8"));
      assert.equal(after.workspaces.length, 1);
    });
  });

  it("does not duplicate entries the server already knows (by id)", async () => {
    await withTempDir(async (dir) => {
      const store = createStore(dir);
      const registryPath = path.join(dir, "openwork-workspaces.json");
      await writeFile(registryPath, `${JSON.stringify({ workspaces: [LEGACY_REMOTE] }, null, 2)}\n`, "utf8");
      const serverJson = path.join(dir, "server.json");
      await writeFile(serverJson, `${JSON.stringify({ workspaces: [{ id: "rem_alpha", path: "/remote/alpha", workspaceType: "remote" }] }, null, 2)}\n`, "utf8");

      const result = await store.migrateLegacyWorkspaceRegistryToServerIfNeeded(serverJson);
      assert.deepEqual(result, { migrated: 0, skipped: null });
      const written = JSON.parse(await readFile(serverJson, "utf8"));
      assert.equal(written.workspaces.length, 1);
    });
  });

  it("corrupt legacy registry warns (B3) and is treated as empty", async () => {
    await withTempDir(async (dir) => {
      const store = createStore(dir);
      const registryPath = path.join(dir, "openwork-workspaces.json");
      await writeFile(registryPath, "{ not json", "utf8");
      const cap = captureWarn();
      try {
        const result = await store.migrateLegacyWorkspaceRegistryToServerIfNeeded(path.join(dir, "server.json"));
        assert.deepEqual(result, { migrated: 0, skipped: "no-remote-entries" });
        assert.ok(cap.messages.some((message) => message.includes("corrupt")), cap.messages.join(" | "));
      } finally {
        cap.restore();
      }
    });
  });

  it("falls back to Tauri-era workspace-state.json when the shared file is missing", async () => {
    await withTempDir(async (dir) => {
      const store = createStore(dir);
      const tauriPath = path.join(dir, "workspace-state.json");
      await writeFile(tauriPath, `${JSON.stringify({ workspaces: [LEGACY_REMOTE] }, null, 2)}\n`, "utf8");
      const serverJson = path.join(dir, "server.json");

      const result = await store.migrateLegacyWorkspaceRegistryToServerIfNeeded(serverJson);
      assert.deepEqual(result, { migrated: 1, skipped: null });
      const written = JSON.parse(await readFile(serverJson, "utf8"));
      assert.equal(written.workspaces.length, 1);
      assert.equal(existsSync(`${tauriPath}.migrated`), true);
    });
  });
});
