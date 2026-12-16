import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSkillPolicy } from "@openwork/mobilework-paths/skill-policy";
import { listMcp } from "./mcp.js";
import { buildOpenworkRuntimeConfig } from "./openwork-runtime-config.js";
import {
  _closeOpenworkWorkspaceConfigStoreForTests,
  readOpenworkWorkspaceConfig,
} from "./openwork-workspace-config-store.js";
import {
  _closeRuntimeOpencodeConfigStoreForTests,
  readRuntimeOpencodeConfig,
  writeRuntimeOpencodeConfig,
} from "./runtime-opencode-config-store.js";
import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

const WORKSPACE_ID = "ws_runtime_test";

type Served = {
  port: number;
  stop: (closeActiveConnections?: boolean) => void | Promise<void>;
};

function serverConfig(root: string, dbPath: string): ServerConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    token: "token",
    hostToken: "host-token",
    configPath: join(root, "server.json"),
    corsOrigins: [],
    workspaces: [{ id: WORKSPACE_ID, name: "Test", path: root, preset: "starter", workspaceType: "local" }],
    authorizedRoots: [root],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "generated",
    hostTokenSource: "generated",
    logFormat: "pretty",
    logRequests: false,
  } satisfies ServerConfig;
}

async function withWorkspace(fn: (input: { root: string; config: ServerConfig }) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "openwork-runtime-config-"));
  await mkdir(join(root, ".mobile-coder"), { recursive: true });
  const previousDb = process.env.MOBILEWORK_RUNTIME_DB;
  const previousSkillsDir = process.env.MOBILEWORK_SKILLS_DIR;
  const previousOverlayDir = process.env.MOBILEWORK_SKILLS_ENABLED_DIR;
  const dbPath = join(root, "runtime.sqlite");
  process.env.MOBILEWORK_RUNTIME_DB = dbPath;
  process.env.MOBILEWORK_SKILLS_DIR = join(root, "skills-pool");
  process.env.MOBILEWORK_SKILLS_ENABLED_DIR = join(root, "skills-overlay");
  try {
    await fn({ root, config: serverConfig(root, dbPath) });
  } finally {
    await _closeRuntimeOpencodeConfigStoreForTests(dbPath);
    await _closeOpenworkWorkspaceConfigStoreForTests(dbPath);
    if (previousDb === undefined) delete process.env.MOBILEWORK_RUNTIME_DB;
    else process.env.MOBILEWORK_RUNTIME_DB = previousDb;
    if (previousSkillsDir === undefined) delete process.env.MOBILEWORK_SKILLS_DIR;
    else process.env.MOBILEWORK_SKILLS_DIR = previousSkillsDir;
    if (previousOverlayDir === undefined) delete process.env.MOBILEWORK_SKILLS_ENABLED_DIR;
    else process.env.MOBILEWORK_SKILLS_ENABLED_DIR = previousOverlayDir;
    await rm(join(root, "skills-overlay"), { recursive: true, force: true }).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
}

async function expectMissing(path: string): Promise<void> {
  await expect(stat(path)).rejects.toThrow();
}

describe("runtime OpenCode config store", () => {
  test("model 键：写入/读取/清除往返，非法格式被归一化剥除", async () => {
    await withWorkspace(async ({ config }) => {
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, (current) => ({ ...current, model: "mw/auto" }));
      expect((await readRuntimeOpencodeConfig(config, WORKSPACE_ID)).model).toBe("mw/auto");

      // 非法格式（缺斜杠）被 normalize 剥除，不落盘。
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, (current) => ({ ...current, model: "no-slash" }));
      expect((await readRuntimeOpencodeConfig(config, WORKSPACE_ID)).model).toBeUndefined();

      // 重新写入合法值后清除（删键）。
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, (current) => ({ ...current, model: "mw/auto" }));
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, (current) => {
        const next = { ...current };
        delete next.model;
        return next;
      });
      expect((await readRuntimeOpencodeConfig(config, WORKSPACE_ID)).model).toBeUndefined();
    });
  });

  test("lists runtime DB MCP entries beside project config without rewriting workspace files", async () => {
    await withWorkspace(async ({ root, config }) => {
      const opencodePath = join(root, ".mobile-coder", "mobile-coder.jsonc");
      const opencode = '{\n  "mcp": {\n    "project": { "type": "remote", "url": "https://project.example/mcp" }\n  }\n}\n';
      await writeFile(opencodePath, opencode, "utf8");

      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, (current) => ({
        ...current,
        mcp: { runtime: { type: "remote", url: "https://runtime.example/mcp", enabled: false } },
      }));

      expect(await readFile(opencodePath, "utf8")).toBe(opencode);
      await expectMissing(join(root, ".opencode", "openwork.json"));
      expect((await readRuntimeOpencodeConfig(config, WORKSPACE_ID)).mcp?.runtime?.enabled).toBe(false);

      const items = await listMcp(config, WORKSPACE_ID, root);
      expect(items.map((item) => `${item.name}:${item.source}`)).toContain("project:config.project");
      expect(items.map((item) => `${item.name}:${item.source}`)).toContain("runtime:config.remote");
    });
  });

  test("runtime DB plugin and MCP entries flow into the built runtime config", async () => {
    await withWorkspace(async ({ root, config }) => {
      const opencodePath = join(root, ".mobile-coder", "mobile-coder.jsonc");
      const opencode = '{\n  "plugin": ["project-plugin"]\n}\n';
      await writeFile(opencodePath, opencode, "utf8");

      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, (current) => ({
        ...current,
        plugin: ["runtime-plugin"],
        mcp: { runtime: { type: "remote", url: "https://runtime.example/mcp", enabled: true } },
      }));

      expect(await readFile(opencodePath, "utf8")).toBe(opencode);
      const runtimeConfig = JSON.parse(await buildOpenworkRuntimeConfig(config, WORKSPACE_ID)) as {
        plugin?: string[];
        mcp?: Record<string, Record<string, unknown>>;
      };
      expect(runtimeConfig.plugin).toContain("runtime-plugin");
      expect(runtimeConfig.mcp?.runtime?.url).toBe("https://runtime.example/mcp");
    });
  });

  test("malformed user opencode config does not block runtime config reads", async () => {
    await withWorkspace(async ({ root, config }) => {
      await writeFile(join(root, ".mobile-coder", "mobile-coder.jsonc"), '{ "mcp": {\n}\n}\n}\n', "utf8");
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, (current) => ({
        ...current,
        mcp: { runtime: { type: "remote", url: "https://runtime.example/mcp", enabled: true } },
      }));

      const mcpItems = await listMcp(config, WORKSPACE_ID, root);
      expect(mcpItems.map((item) => item.name)).toEqual(["runtime"]);
    });
  });

  test("stores OpenWork-owned workspace config in the runtime DB without writing legacy files", async () => {
    await withWorkspace(async ({ root, config }) => {
      const server = await startServer(config) as Served;
      try {
        const response = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/config`, {
          method: "PATCH",
          headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
          body: JSON.stringify({
            openwork: {
              experimentalState: {
                feature: "productivity",
                enabled: true,
              },
            },
          }),
        });
        expect(response.status).toBe(200);

        const legacyOpenworkPath = join(root, ".opencode", "openwork.json");
        const legacyOpenwork = await readFile(legacyOpenworkPath, "utf8").catch(() => "");
        expect(legacyOpenwork).not.toContain("productivity");
        expect(legacyOpenwork).not.toContain("experimentalState");
        expect((await readOpenworkWorkspaceConfig(config, WORKSPACE_ID)).experimentalState).toEqual({
          feature: "productivity",
          enabled: true,
        });

        const configResponse = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/config`, {
          headers: { authorization: `Bearer ${config.token}` },
        });
        expect(configResponse.status).toBe(200);
        expect(await configResponse.json()).toMatchObject({
          openwork: {
            experimentalState: {
              feature: "productivity",
              enabled: true,
            },
          },
        });
      } finally {
        await server.stop(true);
      }
    });
  });

  test("PUT runtime-config/skills 发布独立技能策略，不再复制到 runtime DB", async () => {
    await withWorkspace(async ({ root, config }) => {
      await mkdir(join(root, "skills-pool/planning"), { recursive: true });
      await writeFile(join(root, "skills-pool/planning/SKILL.md"), "---\nname: planning\ndescription: Test skill\n---\n");
      const server = await startServer(config);
      try {
        const skillResponse = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`, {
          method: "PUT",
          headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
          body: JSON.stringify({ enabled: { planning: true, diagnostics: false } }),
        });
        expect(skillResponse.status).toBe(200);

        expect((await readSkillPolicy())?.published?.enabled).toEqual({ planning: true, diagnostics: false });
        expect(await readRuntimeOpencodeConfig(config, WORKSPACE_ID)).toEqual({});
      } finally {
        await server.stop();
      }
    });
  });
});
