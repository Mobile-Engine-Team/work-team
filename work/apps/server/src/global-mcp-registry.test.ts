import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildOpenworkRuntimeConfigObject } from "./openwork-runtime-config.js";
import { listMcp } from "./mcp.js";
import {
  writeRuntimeOpencodeConfig,
} from "./runtime-opencode-config-store.js";
import type { ServerConfig } from "./types.js";

const WORKSPACE_ID = "ws_global_mcp";

function serverConfig(root: string, globalMcpServersPath?: string): ServerConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    token: "token",
    hostToken: "host-token",
    configPath: join(root, "server.json"),
    ...(globalMcpServersPath ? { globalMcpServersPath } : {}),
    corsOrigins: [],
    workspaces: [
      { id: WORKSPACE_ID, name: "Test", path: root, preset: "starter", workspaceType: "local" },
    ],
    authorizedRoots: [root],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "generated",
    hostTokenSource: "generated",
    logFormat: "pretty",
    logRequests: false,
  } satisfies ServerConfig;
}

async function withWorkspace(
  run: (config: ServerConfig, root: string) => Promise<void>,
  globalMcpServersPath?: string,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "mw-global-mcp-"));
  const previousDb = process.env.MOBILEWORK_RUNTIME_DB;
  process.env.MOBILEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  try {
    await run(serverConfig(root, globalMcpServersPath), root);
  } finally {
    if (previousDb === undefined) delete process.env.MOBILEWORK_RUNTIME_DB;
    else process.env.MOBILEWORK_RUNTIME_DB = previousDb;
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function writeRegistry(
  root: string,
  registry: Record<string, unknown>,
): Promise<string> {
  const file = join(root, "mcp-servers.json");
  await writeFile(file, JSON.stringify(registry), "utf8");
  return file;
}

/**
 * 防回归契约:全局注册表的 MCP **不得**进入 inline runtime config。
 * MOBILE_CODER_CONFIG_CONTENT 是引擎 spawn 时的快照,/instance/dispose 只重读
 * MOBILE_CODER_CONFIG 文件与逐目录 jsonc——放 CONTENT 会把注册表钉死在 boot 时刻,
 * 运行中连接的工具 reload 也进不了引擎(与 provider 刻意不进 CONTENT 同理)。
 * 生效通道是桌面端 mcp-servers.mjs 投影到各工作区 jsonc 的活文件。
 */
describe("global MCP registry vs runtime config (snapshot hazard)", () => {
  test("registry entries stay out of MOBILE_CODER_CONFIG_CONTENT mcp", async () => {
    await withWorkspace(async (config, root) => {
      const registryPath = await writeRegistry(root, {
        _schema: 1,
        servers: {
          notion: { server: { type: "remote", url: "https://mcp.example/x", enabled: true } },
        },
      });
      const withPath = { ...config, globalMcpServersPath: registryPath } as ServerConfig;
      const built = await buildOpenworkRuntimeConfigObject(withPath, WORKSPACE_ID);
      const mcp = built.mcp as Record<string, unknown>;
      expect(mcp.notion).toBeUndefined();
      expect(Object.keys(mcp)).toEqual([]);

      // runtime sqlite 条目照常注入(既有行为不变)。
      await writeRuntimeOpencodeConfig(withPath, WORKSPACE_ID, (current) => ({
        ...current,
        mcp: { runtimeTool: { type: "remote", url: "https://runtime.example/r" } },
      }));
      const withRuntime = await buildOpenworkRuntimeConfigObject(withPath, WORKSPACE_ID);
      expect((withRuntime.mcp as Record<string, unknown>).runtimeTool).toBeDefined();
    });
  });

  test("listMcp surfaces registry entries as config.registry (runtime same-name wins)", async () => {
    await withWorkspace(async (config, root) => {
      const registryPath = await writeRegistry(root, {
        _schema: 1,
        servers: {
          notion: { server: { type: "remote", url: "https://mcp.example/x", enabled: true } },
        },
      });
      const withPath = { ...config, globalMcpServersPath: registryPath } as ServerConfig;
      await writeRuntimeOpencodeConfig(withPath, WORKSPACE_ID, (current) => ({
        ...current,
        mcp: { notion: { type: "remote", url: "https://runtime.example/override" } },
      }));

      const items = await listMcp(withPath, WORKSPACE_ID, root);
      const notion = items.find((item) => item.name === "notion");
      // runtime sqlite 同名条目优先(与注入合并方向一致的展示语义)。
      expect(notion?.source).toBe("config.remote");
      // 无冲突时注册表条目以 config.registry 出现(此处注册表 notion 被 runtime
      // 覆盖,补一个仅注册表的条目验证)。
      const withExtra = {
        ...withPath,
        globalMcpServersPath: await writeRegistry(root, {
          _schema: 1,
          servers: {
            ...(JSON.parse(await readFileText(registryPath)).servers as object),
            jira: { server: { type: "remote", url: "https://mcp.example/j", enabled: true } },
          },
        }),
      } as ServerConfig;
      const extraItems = await listMcp(withExtra, WORKSPACE_ID, root);
      expect(extraItems.find((item) => item.name === "jira")?.source).toBe("config.registry");
    });
  });

  test("corrupt registry fails open for listMcp (empty, no throw)", async () => {
    await withWorkspace(async (config, root) => {
      const registryPath = join(root, "mcp-servers.json");
      await writeFile(registryPath, "{ truncated", "utf8");
      const withPath = { ...config, globalMcpServersPath: registryPath } as ServerConfig;
      const items = await listMcp(withPath, WORKSPACE_ID, root);
      expect(items.filter((item) => item.source === "config.registry")).toEqual([]);
    });
  });
});

async function readFileText(file: string): Promise<string> {
  const { readFile: read } = await import("node:fs/promises");
  return read(file, "utf8");
}
