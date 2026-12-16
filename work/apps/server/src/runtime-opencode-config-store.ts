import { dirname, resolve } from "node:path";
import { serverRuntimeDbPath as runtimeDbPath, withServerFiles } from "./server-file-scope.js";
import type { OpenCodeSkillPermission, ServerConfig } from "./types.js";
import { ensureDir } from "./utils.js";

export type RuntimeOpencodeConfig = {
  default_agent?: string;
  plugin?: string[];
  disabled_providers?: string[];
  mcp?: Record<string, Record<string, unknown>>;
  skills?: {
    paths: string[];
  };
  permission?: {
    external_directory?: Record<string, unknown>;
    skill?: Record<string, OpenCodeSkillPermission>;
  };
  provider?: Record<string, unknown>;
  /** 工作区已选模型（"providerID/modelID"）：渲染层在对话窗口选模型时同步写入。 */
  model?: string;
  /** OpenCode shell executable override (e.g. Windows UTF-8 PowerShell wrapper). */
  shell?: string;
  /**
   * 上下文压缩预算。用户显式配置整体优先于 MobileWork 的默认值
   * （见 openwork-runtime-config.ts 的 compaction 段）。
   */
  compaction?: {
    auto?: boolean;
    prune?: boolean;
    tail_turns?: number;
    preserve_recent_tokens?: number;
    reserved?: number;
  };
};

type RuntimeOpencodeDb = {
  get: (workspaceId: string) => { configJson: string } | undefined;
  upsert: (value: { workspaceId: string; configJson: string; updatedAt: number }) => void;
  close: () => void;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeSkillPermission(value: unknown): Record<string, OpenCodeSkillPermission> | undefined {
  if (!isRecord(value)) return undefined;
  const skill: Record<string, OpenCodeSkillPermission> = {};
  for (const [id, permission] of Object.entries(value)) {
    if (permission === "allow" || permission === "deny") skill[id] = permission;
  }
  return skill;
}

function normalizeRuntimeOpencodeConfig(value: unknown): RuntimeOpencodeConfig {
  if (!isRecord(value)) return {};
  const defaultAgent = typeof value.default_agent === "string" ? value.default_agent : undefined;
  const plugin = Array.isArray(value.plugin) ? value.plugin.filter((item) => typeof item === "string") : undefined;
  const disabledProviders = Array.isArray(value.disabled_providers)
    ? value.disabled_providers.filter((item) => typeof item === "string")
    : undefined;
  const mcp = isRecord(value.mcp) ? value.mcp as Record<string, Record<string, unknown>> : undefined;
  const skills = isRecord(value.skills) ? value.skills : undefined;
  const paths = skills && Array.isArray(skills.paths)
    ? skills.paths.filter((path) => typeof path === "string" && path.trim().length > 0)
    : undefined;
  // permission 白名单刻意只放 external_directory / skill：专家委派闸门的
  // permission.task deny 基线只存在于全局引擎 config（desktop 侧
  // expert-global-publish 写入），task 键天然进不了 CONTENT，server 主路径
  // 无需剥离逻辑。CONTENT 通道的强制化（剥 expert-owned task 键 + warn）
  // 在 desktop runtime.mjs prepareFallbackManagedOpencodeEnv（PRD
  // unified-expert-store-global-agents §7.4）。若将来这里要放行 task 键，
  // 必须先解决同键覆盖全局 deny 基线的问题（§16 实测 D-c）。
  const permission = isRecord(value.permission) ? value.permission : undefined;
  const externalDirectory = permission && isRecord(permission.external_directory) ? permission.external_directory : undefined;
  const skill = normalizeSkillPermission(permission?.skill);
  const provider = isRecord(value.provider) ? value.provider : undefined;
  // 模型选择（"provider/model"）：纯偏好键，无安全含义，格式粗校验即可。
  const model = typeof value.model === "string" && /^[^\s/]+\/\S+$/.test(value.model.trim())
    ? value.model.trim()
    : undefined;
  const shell = typeof value.shell === "string" && value.shell.trim() ? value.shell.trim() : undefined;
  // compaction 放行进白名单，是为了让「用户显式配置优先于 MobileWork 默认」这条真的成立
  // （openwork-runtime-config.ts 的 MOBILEWORK_COMPACTION 只在这里为空时才注入）。
  // 与 permission 不同，这几个键是纯数值/布尔预算旋钮，没有安全含义，无需逐键设闸。
  const compaction = normalizeCompaction(value.compaction);
  return {
    ...(defaultAgent ? { default_agent: defaultAgent } : {}),
    ...(plugin ? { plugin } : {}),
    ...(disabledProviders ? { disabled_providers: disabledProviders } : {}),
    ...(mcp ? { mcp } : {}),
    ...(paths ? { skills: { paths } } : {}),
    ...(externalDirectory || skill ? {
      permission: {
        ...(externalDirectory ? { external_directory: externalDirectory } : {}),
        ...(skill ? { skill } : {}),
      },
    } : {}),
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(shell ? { shell } : {}),
    ...(compaction ? { compaction } : {}),
  };
}

/**
 * 归一化 compaction 预算：只认引擎 config schema 里的五个键，类型不对的丢掉。
 * 全部键都缺时返回 undefined，使「有没有用户配置」这个判断保持二值。
 */
function normalizeCompaction(value: unknown): RuntimeOpencodeConfig["compaction"] {
  if (!isRecord(value)) return undefined;
  const bool = (key: "auto" | "prune"): boolean | undefined =>
    typeof value[key] === "boolean" ? value[key] : undefined;
  const count = (key: "tail_turns" | "preserve_recent_tokens" | "reserved"): number | undefined =>
    typeof value[key] === "number" && Number.isFinite(value[key]) && value[key] >= 0
      ? value[key]
      : undefined;
  const normalized = {
    ...(bool("auto") !== undefined ? { auto: bool("auto") } : {}),
    ...(bool("prune") !== undefined ? { prune: bool("prune") } : {}),
    ...(count("tail_turns") !== undefined ? { tail_turns: count("tail_turns") } : {}),
    ...(count("preserve_recent_tokens") !== undefined
      ? { preserve_recent_tokens: count("preserve_recent_tokens") }
      : {}),
    ...(count("reserved") !== undefined ? { reserved: count("reserved") } : {}),
  };
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}


async function openRuntimeDb(path: string): Promise<RuntimeOpencodeDb> {
  await ensureDir(dirname(path));
  if (typeof process.versions.bun === "string") {
    const { Database } = await import("bun:sqlite");
    const sqlite = new Database(path, { create: true });
    sqlite.run("CREATE TABLE IF NOT EXISTS runtime_opencode_configs (workspace_id TEXT PRIMARY KEY NOT NULL, config_json TEXT NOT NULL, updated_at INTEGER NOT NULL)");
    const get = sqlite.prepare("SELECT config_json AS configJson FROM runtime_opencode_configs WHERE workspace_id = ?");
    const upsert = sqlite.prepare("INSERT INTO runtime_opencode_configs (workspace_id, config_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(workspace_id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at");
    return {
      get: (workspaceId) => {
        const row = get.get(workspaceId);
        if (!isRecord(row) || typeof row.configJson !== "string") return undefined;
        return { configJson: row.configJson };
      },
      upsert: ({ workspaceId, configJson, updatedAt }) => {
        upsert.run(workspaceId, configJson, updatedAt);
      },
      close: () => {
        get.finalize();
        upsert.finalize();
        sqlite.close(true);
      },
    };
  }
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(path);
  sqlite.exec("CREATE TABLE IF NOT EXISTS runtime_opencode_configs (workspace_id TEXT PRIMARY KEY NOT NULL, config_json TEXT NOT NULL, updated_at INTEGER NOT NULL)");
  const get = sqlite.prepare("SELECT config_json AS configJson FROM runtime_opencode_configs WHERE workspace_id = ?");
  const upsert = sqlite.prepare("INSERT INTO runtime_opencode_configs (workspace_id, config_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(workspace_id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at");
  return {
    get: (workspaceId) => {
      const row = get.get(workspaceId);
      if (!isRecord(row) || typeof row.configJson !== "string") return undefined;
      return { configJson: row.configJson };
    },
    upsert: ({ workspaceId, configJson, updatedAt }) => {
      upsert.run(workspaceId, configJson, updatedAt);
    },
    close: () => sqlite.close(),
  };
}

const dbByPath = new Map<string, Promise<RuntimeOpencodeDb>>();

/** Test seam: close one cached runtime DB so Windows fixtures can remove it. */
export async function _closeRuntimeOpencodeConfigStoreForTests(path: string): Promise<void> {
  const resolvedPath = resolve(path);
  const pending = dbByPath.get(resolvedPath);
  if (!pending) return;
  dbByPath.delete(resolvedPath);
  const db = await pending;
  db.close();
}

async function runtimeDb(config: ServerConfig): Promise<RuntimeOpencodeDb> {
  const path = runtimeDbPath(config);
  const existing = dbByPath.get(path);
  if (existing) return existing;
  const db = openRuntimeDb(path);
  dbByPath.set(path, db);
  return db;
}

export function runtimePluginList(config: RuntimeOpencodeConfig): string[] {
  return Array.isArray(config.plugin) ? config.plugin.filter((item) => typeof item === "string") : [];
}

export function runtimeDisabledProviderList(config: RuntimeOpencodeConfig): string[] {
  return Array.isArray(config.disabled_providers)
    ? config.disabled_providers.filter((item) => typeof item === "string")
    : [];
}

export function runtimeMcpMap(config: RuntimeOpencodeConfig): Record<string, Record<string, unknown>> {
  return isRecord(config.mcp) ? config.mcp as Record<string, Record<string, unknown>> : {};
}

export function runtimeExternalDirectory(config: RuntimeOpencodeConfig): Record<string, unknown> {
  const permission = isRecord(config.permission) ? config.permission : null;
  const externalDirectory = permission && isRecord(permission.external_directory) ? permission.external_directory : null;
  return externalDirectory ?? {};
}

export function runtimeSkillPaths(config: RuntimeOpencodeConfig): string[] {
  return config.skills?.paths ?? [];
}

export function runtimeSkillPermission(config: RuntimeOpencodeConfig): Record<string, OpenCodeSkillPermission> {
  return { ...(config.permission?.skill ?? {}) };
}

export async function readRuntimeOpencodeConfig(config: ServerConfig, workspaceId: string): Promise<RuntimeOpencodeConfig> {
  return withServerFiles(async () => {
  const db = await runtimeDb(config);
  const row = db.get(workspaceId);
  if (!row) return {};
  try {
    return normalizeRuntimeOpencodeConfig(JSON.parse(row.configJson));
  } catch {
    return {};
  }
  });
}

/**
 * 键序无关的规范化 JSON：对象递归按键名排序后序列化。
 *
 * 幂等比较必须用它——同一份逻辑配置由不同写入方（远控 ensure、渲染层技能对账、
 * 设置页）构造时键顺序可能不同，`JSON.stringify` 会把它们判成“变了”，于是每次
 * 相同内容都写库、发 reload 事件（现场：每次手机带技能消息都弹「配置已更新」
 * 并重载引擎，把刚起的 run 杀掉）。落库同样用规范化串，所有写入方收敛到同一形态。
 */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * 幂等写入：规范化结果与现值相同则不动库、不刷新 updatedAt。
 * 返回 `changed` 供调用方据此决定是否触发引擎重载——引擎配置没有热更新，
 * 但「内容没变的写入」不该制造一次无意义的重载（远控重复带技能消息曾因此
 * 每轮触发一次全量 dispose/reload）。
 */
export async function writeRuntimeOpencodeConfig(
  config: ServerConfig,
  workspaceId: string,
  updater: (current: RuntimeOpencodeConfig) => RuntimeOpencodeConfig,
): Promise<{ config: RuntimeOpencodeConfig; changed: boolean }> {
  return withServerFiles(async () => {
  const db = await runtimeDb(config);
  const current = await readRuntimeOpencodeConfig(config, workspaceId);
  const next = normalizeRuntimeOpencodeConfig(updater(current));
  const configJson = stableJson(next);
  if (configJson === stableJson(current)) return { config: next, changed: false };
  db.upsert({ workspaceId, configJson, updatedAt: Date.now() });
  return { config: next, changed: true };
  });
}

export function mergeOpencodeConfigs(
  persisted: Record<string, unknown>,
  runtime: RuntimeOpencodeConfig,
): Record<string, unknown> {
  const persistedPermission = isRecord(persisted.permission) ? persisted.permission : {};
  const persistedExternalDirectory = isRecord(persistedPermission.external_directory)
    ? persistedPermission.external_directory
    : {};
  const runtimeSkillPathsValue = runtimeSkillPaths(runtime);
  const runtimeSkillPermissionValue = runtimeSkillPermission(runtime);
  return {
    ...persisted,
    plugin: [
      ...(Array.isArray(persisted.plugin) ? persisted.plugin.filter((item) => typeof item === "string") : []),
      ...runtimePluginList(runtime),
    ],
    disabled_providers: [
      ...(Array.isArray(persisted.disabled_providers) ? persisted.disabled_providers.filter((item) => typeof item === "string") : []),
      ...runtimeDisabledProviderList(runtime),
    ].filter((item, index, list) => list.indexOf(item) === index),
    mcp: {
      ...(isRecord(persisted.mcp) ? persisted.mcp : {}),
      ...runtimeMcpMap(runtime),
    },
    ...(runtime.skills ? { skills: { paths: runtimeSkillPathsValue } } : {}),
    permission: {
      ...persistedPermission,
      external_directory: {
        ...persistedExternalDirectory,
        ...runtimeExternalDirectory(runtime),
      },
      ...(runtime.permission?.skill ? { skill: runtimeSkillPermissionValue } : {}),
    },
    ...(runtime.provider ? { provider: { ...(isRecord(persisted.provider) ? persisted.provider : {}), ...runtime.provider } } : {}),
    ...(runtime.default_agent ? { default_agent: runtime.default_agent } : {}),
  };
}
