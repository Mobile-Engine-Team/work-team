import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeOwnedPath } from "@openwork/mobilework-paths/workdir-ownership";
import { resolveServerConfig } from "./config.js";

test("启动导入、历史登记和授权根使用同一属主准入，修复登记但保留文件", async () => {
  const outputs = fileURLToPath(new URL("../../../outputs/", import.meta.url));
  await mkdir(outputs, { recursive: true });
  const root = await mkdtemp(join(outputs, "workspace-isolation-"));
  const storage = join(root, "MobileWork");
  const other = join(storage, "user-a");
  const own = join(storage, "user-b");
  const configPath = join(root, "server.json");
  const ledgerPath = join(root, "ownership.json");
  const env = {
    MOBILEWORK_ACCOUNT_ID: "b",
    MOBILEWORK_WORKSPACE_STORAGE_ROOT: storage,
    MOBILEWORK_WORKDIR_OWNERSHIP_PATH: ledgerPath,
    MOBILEWORK_WORKSPACES: "",
    MOBILEWORK_READONLY: "false",
  };
  const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  try {
    Object.assign(process.env, env);
    await mkdir(other, { recursive: true });
    const sentinel = join(other, "existing.txt");
    await writeFile(sentinel, "用户文件保持原样");
    await writeFile(ledgerPath, JSON.stringify({ version: 1, entries: [
      { path: normalizeOwnedPath(storage), ownerAccountId: "a", claimedAt: 1 },
      { path: normalizeOwnedPath(other), ownerAccountId: "a", claimedAt: 1 },
    ] }));
    await writeFile(configPath, JSON.stringify({
      defaultWorkspaceBootstrap: { state: "completed" },
      token: "preserved-config-value", workspaces: [
        { path: storage, isDefault: true }, { path: other }, { path: own },
        { path: other, workspaceType: "remote", baseUrl: "https://example.test" },
      ], authorizedRoots: [storage, other, own],
    }));
    const restored = await resolveServerConfig({ configPath, workspaces: [] });
    expect(restored.workspaces.map((workspace) => workspace.path)).toEqual([own, other]);
    expect(restored.authorizedRoots).toEqual([own]);
    const persisted = JSON.parse(await readFile(configPath, "utf8"));
    expect(persisted.workspaces.map((workspace: { path: string }) => workspace.path)).toEqual([own, other]);
    expect(persisted.authorizedRoots).toEqual([own]);
    expect(persisted.token).toBe("preserved-config-value");

    for (const path of [storage, other]) {
      const imported = await resolveServerConfig({ configPath, workspaces: [path], opencodeDirectory: path });
      expect(imported.workspaces).toEqual([]);
      expect(imported.opencodeDirectory).toBeUndefined();
      process.env.MOBILEWORK_WORKSPACES = path;
      const fromEnv = await resolveServerConfig({ configPath, workspaces: [] });
      expect(fromEnv.workspaces).toEqual([]);
      process.env.MOBILEWORK_WORKSPACES = "";
    }
    const accepted = await resolveServerConfig({ configPath, workspaces: [own] });
    expect(accepted.workspaces[0]?.path).toBe(own);
    const ledger = JSON.parse(await readFile(ledgerPath, "utf8"));
    expect(ledger.entries.some((entry: { path: string; ownerAccountId: string }) =>
      entry.path === normalizeOwnedPath(own) && entry.ownerAccountId === "b")).toBe(true);
    expect(await readFile(sentinel, "utf8")).toBe("用户文件保持原样");
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
});
