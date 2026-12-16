import { minimatch } from "minimatch";
import type { McpItem, ServerConfig } from "./types.js";
import { readJsoncFile } from "./jsonc.js";
import { globalMobileworkConfigPath, resolveOpencodeConfigDir, mobileworkConfigPath } from "@openwork/mobilework-paths";
import { readRuntimeOpencodeConfig, runtimeMcpMap } from "./runtime-opencode-config-store.js";
import { readGlobalMcpServersForWorkspace } from "./openwork-runtime-config.js";

function globalOpenCodeConfigPath(): string {
  return globalMobileworkConfigPath(resolveOpencodeConfigDir());
}

function getMcpConfig(config: Record<string, unknown>): Record<string, Record<string, unknown>> {
  const mcp = config.mcp;
  if (!mcp || typeof mcp !== "object") return {};
  return mcp as Record<string, Record<string, unknown>>;
}

function getDeniedToolPatterns(config: Record<string, unknown>): string[] {
  const tools = config.tools;
  if (!tools || typeof tools !== "object") return [];
  const deny = (tools as { deny?: unknown }).deny;
  if (!Array.isArray(deny)) return [];
  return deny.filter((item) => typeof item === "string") as string[];
}

function isMcpDisabledByTools(config: Record<string, unknown>, name: string): boolean {
  const patterns = getDeniedToolPatterns(config);
  if (patterns.length === 0) return false;
  const candidates = [`mcp.${name}`, `mcp.${name}.*`, `mcp:${name}`, `mcp:${name}:*`, "mcp.*", "mcp:*"];
  return patterns.some((pattern) => candidates.some((candidate) => minimatch(candidate, pattern)));
}

export async function listMcp(serverConfig: ServerConfig, workspaceId: string, workspaceRoot: string): Promise<McpItem[]> {
  const { data: config } = await readJsoncFile(mobileworkConfigPath(workspaceRoot), {} as Record<string, unknown>, { allowInvalid: true });
  const { data: globalConfig } = await readJsoncFile(globalOpenCodeConfigPath(), {} as Record<string, unknown>, { allowInvalid: true });

  const projectMcpMap = getMcpConfig(config);
  const globalMcpMap = getMcpConfig(globalConfig);
  const runtimeConfig = await readRuntimeOpencodeConfig(serverConfig, workspaceId);
  const runtimeMap = runtimeMcpMap(runtimeConfig);

  const items: McpItem[] = [];

  // MCP connector 全局注册表(机器级,桌面端工具页的写入落点)。与注入优先级一致:
  // 注册表条目被 workspace runtime 条目同名覆盖;收编后 project/global jsonc 层
  // 恒为空,同名仅存在于迁移窗口。
  const registryMap = await readGlobalMcpServersForWorkspace(serverConfig, workspaceId);

  // Global MCPs first; project-level entries override global ones with the same name.
  for (const [name, entry] of Object.entries(globalMcpMap)) {
    if (Object.prototype.hasOwnProperty.call(projectMcpMap, name)) continue;
    items.push({
      name,
      config: entry,
      source: "config.global",
      disabledByTools:
        (isMcpDisabledByTools(globalConfig, name) || isMcpDisabledByTools(config, name)) || undefined,
    });
  }

  // Project MCPs (highest priority).
  for (const [name, entry] of Object.entries(projectMcpMap)) {
    if (Object.prototype.hasOwnProperty.call(runtimeMap, name)) continue;
    items.push({
      name,
      config: entry,
      source: "config.project",
      disabledByTools: isMcpDisabledByTools(config, name) || undefined,
    });
  }

  // Registry MCPs:被 project/runtime 同名条目覆盖(与注入合并方向一致)。
  for (const [name, entry] of Object.entries(registryMap)) {
    if (Object.prototype.hasOwnProperty.call(projectMcpMap, name)) continue;
    if (Object.prototype.hasOwnProperty.call(runtimeMap, name)) continue;
    items.push({
      name,
      config: entry,
      source: "config.registry",
      disabledByTools: isMcpDisabledByTools(config, name) || undefined,
    });
  }

  // OpenWork-owned MCPs are stored by the server and injected at runtime.
  for (const [name, entry] of Object.entries(runtimeMap)) {
    items.push({
      name,
      config: entry,
      source: "config.remote",
      disabledByTools: isMcpDisabledByTools(config, name) || undefined,
    });
  }

  return items;
}
