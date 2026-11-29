/**
 * Default home data-root dir name for standalone/tooling consumers. The desktop
 * injects channel-specific names via the `MOBILEWORK_DIR_NAME` env (identity
 * SSOT: apps/desktop/electron/app-identity.cjs; public branch:
 * `.mobilework_public`, `.mobilework_public_uat`, `.mobilework_public_dev`).
 * The per-workspace runtime dir stays `.mobilework` in every channel.
 */
export const MOBILEWORK_DIR_NAME = ".mobilework";

/** 工作区引擎配置与资源目录；与应用自有数据目录分开。 */
export const MOBILE_CODER_PROJECT_DIR_NAME = ".mobile-coder";
export const MOBILE_CODER_CONFIG_BASENAME = "mobile-coder.jsonc";
// MobileCoder 同目录先读 JSONC、后读 JSON，因此已有 JSON 的写入优先级更高。
export const MOBILE_CODER_CONFIG_BASENAMES = Object.freeze(["mobile-coder.json", "mobile-coder.jsonc"]);
/** 引擎原生 XDG 数据子目录。 */
export const MOBILE_CODER_DATA_DIR_NAME = "mobile-coder";
export const MOBILEWORK_WORKSPACE_CONFIG_BASENAME = "workspace.json";

/**
 * Workspace-relative path prefix marking files dropped under the MobileWork
 * root（如 `.mobilework/inbox/<sessionId>/…` 附件落盘标记，相对模型 CWD）。
 * Derived from MOBILEWORK_DIR_NAME — 消费方不得再写字面量：draftToParts 的
 * 附件文本标记特判与产物「添加到对话框」免匹配特判共用同一事实。
 */
export const MOBILEWORK_REL_PATH_PREFIX = `${MOBILEWORK_DIR_NAME}/`;

/**
 * Subdir under the MobileWork root holding per-account data roots
 * (`users/<accountId>`). 账号作用域数据（会话、技能、专家、引擎状态、工作区
 * 登记表……）的公共父目录，见 docs/designs/windows-multi-account-isolation.md §4。
 */
export const MOBILEWORK_USERS_DIR_NAME = "users";

/** Written by `scripts/migrate-mobilework-data.mjs` after a successful migration. */
export const MIGRATION_MARKER_FILE = ".migration-v1.done";

/**
 * 机器级工作目录属主账本文件名（`~/.mobilework/workdir-ownership.json`）。
 * 账本不分账号：跨账号授权互斥（A 占用的目录 B 不可再授权、公共父目录
 * 不可授权）必须看到所有账号的条目才能判定，见
 * docs/designs/windows-multi-account-isolation.md §5。
 */
export const WORKDIR_OWNERSHIP_FILE = "workdir-ownership.json";

/** Token file for reporting — shared by Electron main (store.mjs) and server (token-resolver.ts). */
export const REPORT_TOKEN_FILE = "report-token.json";

/** Preferred workspace/project OpenCode config basename (JSONC). */
export const MOBILEWORK_CONFIG_BASENAME = "mobilework.jsonc";

/** Host-owned engine config dir name under the MobileWork data root. */

/**
 * 宿主注入给引擎的额外配置目录名（`MOBILE_CODER_CONFIG_DIR`）。
 *
 * 该目录承载全局 agents/tools/插件 seed 与技能发现投影；刻意不放在引擎自己的
 * `xdg/config/mobile-coder` 下，也不使用 `opencode` 命名。
 */
export const MOBILEWORK_ENGINE_CONFIG_DIR_NAME = "skills-activated";

/** Preferred config basenames, highest priority first. */
export const MOBILEWORK_CONFIG_BASENAMES = Object.freeze([
  "mobilework.jsonc",
  "mobilework.json",
]);

/**
 * Global config basename the opencode engine actually reads.
 *
 * The engine loads only `config.json` / `opencode.json` / `opencode.jsonc` from its
 * global config dir — `mobilework.jsonc` is not among them.
 */
export const GLOBAL_ENGINE_CONFIG_BASENAME = "opencode.jsonc";

/** Legacy OpenCode config basenames kept for migration/read compatibility. */
export const LEGACY_OPENCODE_CONFIG_BASENAMES = Object.freeze([
  "opencode.jsonc",
  "opencode.json",
]);

/** Cloud/plugin MCP import path prefix written into extension registries. */
export const MOBILEWORK_MCP_IMPORT_PATH_PREFIX = "mobilework.jsonc#mcp.";

/** Subdir under the MobileWork root holding expert/team packages (one dir per package). */
export const MOBILEWORK_EXPERTS_DIR_NAME = "experts";

/** Package sources, each its own subdir under `experts/`. See docs/prd/unified-expert-store-global-agents.md §5.1. */
export const EXPERT_PACKAGE_KINDS = Object.freeze([
  "installed",
  "personal",
  "preset",
]);

/** Derived index under `experts/` — rebuildable from the package dirs, never the source of truth. */
export const EXPERT_CATALOG_FILE = ".catalog-cache.json";

/** Written inside a package dir while it is being installed; a leftover marker means the install crashed. */
export const EXPERT_INSTALL_MARKER_FILE = ".installing";

/** Reporting's global `agentId → assetId/assetName` map under `experts/`. See `mobileworkExpertMetaPath`. */
export const EXPERT_META_FILE = "expert-meta.json";

/** Reporting's global `mcpServerName → assetId/assetName` map under `experts/`. See `mobileworkToolMetaPath`. */
export const TOOL_META_FILE = "tool-meta.json";

/**
 * 内置 preset 动态更新的版本记录：`~/.mobilework/preset-versions.json`
 * （docs/prd/builtin-preset-dynamic-update.md §3.3）。键为 assetId，
 * 记录本机已安装的云包版本与检查状态；与打包只读的 manifest 双文件分离。
 */
export const PRESET_VERSIONS_FILE = "preset-versions.json";

/**
 * 系统技能云更新通道（组 C）的「待应用」状态文件：
 * `~/.mobilework/preset-skill-pending-apply.json`。记录已预下载到主进程缓存、
 * 等待 engineStart 前幂等应用的必装技能包（避免运行中重写被监听目录）。
 */
export const PRESET_SKILL_PENDING_APPLY_FILE = "preset-skill-pending-apply.json";

/**
 * Global agents pool directory name, resolved under the opencode config dir.
 * The engine scans `{agent,agents}/**\/*.md` per config directory, so
 * `<opencodeConfigDir>/agents/` is discovered without changing MOBILE_CODER_CONFIG_DIR.
 */
export const GLOBAL_AGENTS_DIR_NAME = "agents";

/** 原生工作区与账号配置目录共用的依赖镜像；用户已有 .npmrc 不覆盖。 */
export const NPMMIRROR_REGISTRY = "https://registry.npmmirror.com";

/** 桌面端注入，指向打包进 resources 的预置依赖目录（见 ensureOpencodePluginSeed）。 */
export const OPENCODE_PLUGIN_SEED_DIR_ENV = "MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR";

/** Stable engine-visible identity for the MobileWork automatic model choice. */
export const AUTO_PROVIDER_ID = "mw-auto";
export const AUTO_MODEL_ID = "auto";
export const AUTO_TARGET_MODEL_ID = "moma/coding-auto";
export const AUTO_MODEL_REF = Object.freeze({
  providerID: AUTO_PROVIDER_ID,
  modelID: AUTO_MODEL_ID,
});

/**
 * Provider id the 智能推荐 fixed-target proxy routes to: the desktop's local
 * signing proxy rewrites every `mw-auto/auto` request body to model `moma/coding-auto`
 * (model-proxy.rewriteAutoRequestBody) and addresses this provider's gateway.
 * Since 2026-09-06 BOTH the CMCC reporting payload AND the proxy's outbound
 * x-model-name tracing header report the engine-visible `mw-auto/auto`
 * identity as-is (neither resolves auto to this provider); only the request
 * body rewrite and the model-raw capture metadata still carry the actual
 * routed target.
 *
 * `AUTO_TARGET_PROVIDER_ID` deliberately duplicates the desktop's moma-coding-auto
 * provider id (official-models.mjs LEGACY_OFFICIAL_MODEL_IDENTITIES) — mobilework-paths is a leaf
 * package and cannot import the desktop's catalog, and the two sides are
 * different facts (gateway catalog vs. auto resolution). Sync mechanism: when
 * either side changes, the other must be checked in the same change. When auto
 * routing becomes dynamic this static id must be replaced by a runtime
 * resolution channel (see docs/fix-records/2026-08-27-report-auto-resolved-model.md).
 */
export const AUTO_TARGET_PROVIDER_ID = "moma-coding-auto";

export function isAutoModelRef(model) {
  return Boolean(
    model &&
      model.providerID === AUTO_PROVIDER_ID &&
      model.modelID === AUTO_MODEL_ID,
  );
}

/**
 * 官方模型（网关目录下发的模型）provider id 集合，唯一派生入口。
 *
 * 官方模型 = 目录下发的远程官方模型（`officialRemote`）与由它派生的内置入口
 * （`builtin`，即智能推荐与目录不可用时的本地兜底）。刻意**不是**"任何走网关
 * 的模型"：用户自建但配了网关鉴权的模型不计入。
 *
 * 消费方：模型选择器的官方去重（渲染层）与上报 `modelSource` 判定（引擎插件，
 * 经 {@link serializeOfficialProvidersFile} 交接）。两侧共用本函数，避免再出现
 * 一份静态 id 清单——2026-09 实测静态清单漏掉网关新增的 `moma-glm52-w4a8` /
 * `juzhi-glm52-w4a8`，把它们误报成 outer。
 */
export function officialModelProviderIds(models) {
  return new Set(
    (Array.isArray(models) ? models : [])
      .filter((model) => model?.builtin === true && model?.officialRemote === true)
      .map((model) => String(model?.id ?? "").trim())
      .filter(Boolean),
  );
}

/** 官方模型 provider id 交接文件：桌面刷新目录后落盘，引擎内插件读它判 `modelSource`。 */
export const OFFICIAL_PROVIDERS_FILE = "official-providers.json";
/** 交接文件绝对路径的 host env（`desktopPathHostEnv` 下发）；插件不自行推导路径。 */
export const OFFICIAL_PROVIDERS_PATH_ENV = "MOBILEWORK_OFFICIAL_PROVIDERS_PATH";
/** 交接文件 schema 版本：读写两侧共用，单边改格式必被解析侧拒绝而非静默误读。 */
export const OFFICIAL_PROVIDERS_SCHEMA = 1;

/**
 * 宿主声明：本引擎把会话执行放在 session worker 进程（桌面拉 mobile-coder 引擎时
 * 注入 `=1`）。写侧在 `managed-opencode`、读侧在上报插件——名称读写共用这一份，
 * 免去两侧各写一遍字符串后悄悄漂移。插件据此只在属主 worker 发上报，主进程副本
 * 只做镜像（背景见 docs/designs/mobilework-reporting-plugin.md）。
 */
export const ENGINE_SESSION_WORKERS_ENV = "MOBILEWORK_ENGINE_SESSION_WORKERS";

/** 交接文件内容（`{ schema, refreshedAt, ids[] }`）的唯一序列化入口。 */
export function serializeOfficialProvidersFile(ids, refreshedAt) {
  return `${JSON.stringify(
    { schema: OFFICIAL_PROVIDERS_SCHEMA, refreshedAt, ids: [...ids] },
    null,
    2,
  )}\n`;
}

/**
 * 解析交接文件。返回 `null` 表示文件不可用（非法 JSON / schema 不符 / ids 形状
 * 不对），与 `[]`（合法的"当前没有官方模型"）区分开：损坏不得被读成"没有官方
 * 模型"，调用方据此走兜底。
 */
export function parseOfficialProvidersFile(raw) {
  let parsed;
  try {
    parsed = JSON.parse(String(raw ?? ""));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || parsed.schema !== OFFICIAL_PROVIDERS_SCHEMA) return null;
  if (!Array.isArray(parsed.ids)) return null;
  return parsed.ids.map((id) => String(id ?? "").trim()).filter(Boolean);
}

/**
 * The MobileWork model ref — the engine-visible model identity rendered as
 * `<providerID>/<modelID>` (e.g. `mw-auto/auto`). This is the canonical
 * identity/key format across the UI, and the format the CMCC reporting
 * interface expects for `modelCallDetailList[].modelId` (the bare engine
 * `modelID` alone is ambiguous across providers). A missing side degrades to
 * the other bare id, never to a half-empty `x/` string.
 */
export function formatModelRef(model) {
  const providerID = typeof model?.providerID === "string" ? model.providerID : "";
  const modelID = typeof model?.modelID === "string" ? model.modelID : "";
  return providerID && modelID ? `${providerID}/${modelID}` : modelID || providerID;
}

/**
 * Same sanitize the opencode engine applies to each segment of an MCP tool id
 * (`sanitize(serverName) + "_" + sanitize(toolName)`, McpCatalog.toolName):
 * `[^a-zA-Z0-9_-]` → `"_"`. Single source shared by the renderer's tool
 * selection denylist and the server's reporting mapper, so the engine naming
 * rule never drifts between the two consumers.
 *
 * Lives in constants.mjs (import-free, browser-safe) rather than index.mjs:
 * the renderer imports it directly, and index.mjs pulls in `node:*` builtins
 * that must never reach a client bundle. Re-exported from index.mjs for the
 * Node-side consumers (server reporter).
 */
export function sanitizeEngineToolToken(value) {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/**
 * 打包渲染层的壳文档协议（Electron 主进程注册为 standard + codeCache）。
 *
 * 文档与资源都从该协议加载：file:// 文档默认不写 V8 code cache（实测 Code Cache
 * 目录只有索引、没有条目），standard + codeCache 协议才能让打包后的 9MB 入口
 * bundle 在冷启动时复用编译产物。副作用是渲染层 origin 变化，需一次性迁移旧
 * file:// origin 的 localStorage（见 apps/desktop 的壳存储迁移）。
 */
export const MOBILEWORK_SHELL_SCHEME = "mobilework-shell";
/** 协议请求的固定 host；路径相对 app-dist 根。 */
export const MOBILEWORK_SHELL_HOST = "app";
/** 壳文档在 app-dist 根下的固定路径。 */
export const MOBILEWORK_SHELL_INDEX_PATH = "/index.html";
/** 打包壳文档 URL；主进程、安全策略与 preload 共用一个事实源。 */
export const MOBILEWORK_SHELL_DOCUMENT_URL =
  `${MOBILEWORK_SHELL_SCHEME}://${MOBILEWORK_SHELL_HOST}${MOBILEWORK_SHELL_INDEX_PATH}`;

/** 已从产品删除的托管技能：只用于清除旧安装，禁止重新进入引擎。 */
export const RETIRED_MOBILEWORK_SKILL_IDS = Object.freeze([
  "blueprint",
  "canvas",
  "widget",
  "automation",
  "binding",
  "widgetdesign",
]);

export function mobileworkRetiredSkillExclusions() {
  return [...RETIRED_MOBILEWORK_SKILL_IDS];
}
