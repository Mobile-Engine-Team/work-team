export const MOBILEWORK_DIR_NAME: ".mobilework";
export const MOBILE_CODER_PROJECT_DIR_NAME: ".mobile-coder";
export const MOBILE_CODER_CONFIG_BASENAME: "mobile-coder.jsonc";
export const MOBILE_CODER_CONFIG_BASENAMES: readonly ["mobile-coder.json", "mobile-coder.jsonc"];
export const MOBILE_CODER_DATA_DIR_NAME: "mobile-coder";
export const MOBILEWORK_WORKSPACE_CONFIG_BASENAME: "workspace.json";
export const MOBILEWORK_REL_PATH_PREFIX: ".mobilework/";
/** Per-account data roots' parent (`users/`) under the MobileWork root. */
export const MOBILEWORK_USERS_DIR_NAME: "users";
export const MIGRATION_MARKER_FILE: ".migration-v1.done";
/** Machine-wide workdir ownership ledger file name under the MobileWork root. */
export const WORKDIR_OWNERSHIP_FILE: "workdir-ownership.json";
export const REPORT_TOKEN_FILE: "report-token.json";

export const MOBILEWORK_CONFIG_BASENAME: "mobilework.jsonc";
export const MOBILEWORK_CONFIG_BASENAMES: readonly ["mobilework.jsonc", "mobilework.json"];
export const GLOBAL_ENGINE_CONFIG_BASENAME: "opencode.jsonc";
export const MOBILEWORK_ENGINE_CONFIG_DIR_NAME: "skills-activated";
export const LEGACY_OPENCODE_CONFIG_BASENAMES: readonly ["opencode.jsonc", "opencode.json"];
export const MOBILEWORK_MCP_IMPORT_PATH_PREFIX: "mobilework.jsonc#mcp.";

export const MOBILEWORK_EXPERTS_DIR_NAME: "experts";
export const EXPERT_PACKAGE_KINDS: readonly ["installed", "personal", "preset"];
export type ExpertPackageKind = (typeof EXPERT_PACKAGE_KINDS)[number];
export const EXPERT_CATALOG_FILE: ".catalog-cache.json";
export const EXPERT_INSTALL_MARKER_FILE: ".installing";
export const EXPERT_META_FILE: "expert-meta.json";
export const TOOL_META_FILE: "tool-meta.json";
export const PRESET_VERSIONS_FILE: "preset-versions.json";
export const GLOBAL_AGENTS_DIR_NAME: "agents";
export const NPMMIRROR_REGISTRY: "https://registry.npmmirror.com";
export const OPENCODE_PLUGIN_SEED_DIR_ENV: "MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR";

export const AUTO_PROVIDER_ID: "mw-auto";
export const AUTO_MODEL_ID: "auto";
export const AUTO_TARGET_MODEL_ID: "moma/coding-auto";
export const AUTO_MODEL_REF: Readonly<{
  providerID: typeof AUTO_PROVIDER_ID;
  modelID: typeof AUTO_MODEL_ID;
}>;
/** 智能推荐固定路由目标（MoMA moma/coding-auto）的 provider id：代理请求体改写与 model-raw 捕获元数据使用；x-model-name 头与上报载荷自 2026-09-06 起均原样报引擎身份 mw-auto/auto，不映射。 */
export const AUTO_TARGET_PROVIDER_ID: "moma-coding-auto";
export function isAutoModelRef(
  model: { providerID?: unknown; modelID?: unknown } | null | undefined,
): boolean;
/** 引擎可见模型身份的 `<providerID>/<modelID>` 引用（如 `mw-auto/auto`），上报接口 modelId 与 UI 模型键的统一格式。 */
export function formatModelRef(
  model: { providerID?: unknown; modelID?: unknown } | null | undefined,
): string;
export function sanitizeEngineToolToken(value: string): string;

/** 官方模型（网关目录下发的模型）provider id 集合：远程官方模型与由其派生的内置入口；用户自建模型不计入。 */
export function officialModelProviderIds(
  models:
    | readonly { id?: unknown; builtin?: unknown; officialRemote?: unknown }[]
    | null
    | undefined,
): Set<string>;

export const OFFICIAL_PROVIDERS_FILE: "official-providers.json";
export const OFFICIAL_PROVIDERS_PATH_ENV: "MOBILEWORK_OFFICIAL_PROVIDERS_PATH";
export const OFFICIAL_PROVIDERS_SCHEMA: 1;
/** 宿主声明「会话执行在 session worker 进程」的 env 名（写侧 managed-opencode、读侧上报插件共用）。 */
export const ENGINE_SESSION_WORKERS_ENV: "MOBILEWORK_ENGINE_SESSION_WORKERS";
export function serializeOfficialProvidersFile(ids: Iterable<string>, refreshedAt: string): string;
/** 解析交接文件；返回 null 表示文件不可用（非法 JSON / schema 不符 / ids 形状不对），与空数组（合法地没有官方模型）区分。 */
export function parseOfficialProvidersFile(raw: string): string[] | null;

export const MOBILEWORK_SHELL_SCHEME: "mobilework-shell";
export const MOBILEWORK_SHELL_HOST: "app";
export const MOBILEWORK_SHELL_INDEX_PATH: "/index.html";
export const MOBILEWORK_SHELL_DOCUMENT_URL: "mobilework-shell://app/index.html";
/** 已从产品删除的托管技能：只用于清除旧安装，禁止重新进入引擎。 */
export const RETIRED_MOBILEWORK_SKILL_IDS: readonly string[];
export function mobileworkRetiredSkillExclusions(): string[];
