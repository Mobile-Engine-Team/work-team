export {
  MOBILE_CODER_PROJECT_DIR_NAME,
  MOBILE_CODER_CONFIG_BASENAME,
  MOBILE_CODER_CONFIG_BASENAMES,
  MOBILE_CODER_DATA_DIR_NAME,
  MOBILEWORK_WORKSPACE_CONFIG_BASENAME,
} from "./constants.js";
export {
  MOBILEWORK_DIR_NAME,
  MIGRATION_MARKER_FILE,
  REPORT_TOKEN_FILE,
  MOBILEWORK_CONFIG_BASENAME,
  MOBILEWORK_CONFIG_BASENAMES,
  LEGACY_OPENCODE_CONFIG_BASENAMES,
  GLOBAL_ENGINE_CONFIG_BASENAME,
  MOBILEWORK_MCP_IMPORT_PATH_PREFIX,
  MOBILEWORK_ENGINE_CONFIG_DIR_NAME,
  MOBILEWORK_EXPERTS_DIR_NAME,
  EXPERT_PACKAGE_KINDS,
  EXPERT_CATALOG_FILE,
  EXPERT_INSTALL_MARKER_FILE,
  EXPERT_META_FILE,
  TOOL_META_FILE,
  PRESET_VERSIONS_FILE,
  GLOBAL_AGENTS_DIR_NAME,
  OFFICIAL_PROVIDERS_FILE,
  OFFICIAL_PROVIDERS_PATH_ENV,
  sanitizeEngineToolToken,
  formatModelRef,
} from "./constants";
export type { ExpertPackageKind } from "./constants";

import type { ExpertPackageKind } from "./constants";

export type MobileworkXdgPaths = {
  xdgConfigHome: string;
  xdgDataHome: string;
  xdgCacheHome: string;
  xdgStateHome: string;
  opencodeConfigDir: string;
};

export type MobileworkXdgProcessEnv = {
  XDG_CONFIG_HOME: string;
  XDG_DATA_HOME: string;
  XDG_CACHE_HOME: string;
  XDG_STATE_HOME: string;
  MOBILE_CODER_CONFIG_DIR: string;
};

export type LegacyMigrationMove = {
  label: string;
  from: string;
  to: string;
  kind: "file" | "directory";
};

export type LegacyPathEnv = {
  APPDATA?: string;
  LOCALAPPDATA?: string;
  XDG_CONFIG_HOME?: string;
  XDG_DATA_HOME?: string;
  XDG_CACHE_HOME?: string;
  XDG_STATE_HOME?: string;
};

export function resolveMobileworkDirName(env?: NodeJS.ProcessEnv): string;
/**
 * Engine host root (the channel data root). Prefers the absolute
 * `MOBILEWORK_HOST_ROOT` injected by the desktop host contract; falls back to the
 * first `.mobilework*` channel segment of the resolved opencode config dir, then
 * to `mobileworkRoot()`. Handshake file (`venusguard-runtime.json`) lives there —
 * keep aligned with the plugin's `getHostRoot()` derivation.
 *
 * Vendor contract: docs/designs/venusguard-host-root-contract.md.
 */
export function mobileworkEngineHostRoot(env?: NodeJS.ProcessEnv): string;
export function mobileworkRoot(homeDir?: string, env?: NodeJS.ProcessEnv): string;
/**
 * 工作区目录 → 文件系统安全的 slug（数据上报 outbox / abort-marks 的目录名）。
 * 插件侧与桌面主进程共用同一实现，禁止再写第二份算法。
 */
export function workspaceSlug(directory: string): string;
/** 数据上报插件落盘根（outbox / abort-marks 的父目录）；MOBILEWORK_DATA_DIR 可覆盖。 */
export function pluginReportingRoot(env?: NodeJS.ProcessEnv): string;
/**
 * 网关调用元数据捕获目录（pluginReportingRoot 下 model-raw/）：桌面
 * model-proxy 写、上报插件读并消费；两侧共用同一推导，禁止各自 join 叶名。
 * 目录名沿用历史命名 model-raw（曾存模型原始报文；TO C 版接口移除 raw 上报
 * 后只存调用元数据，改名目录会孤儿化存量未消费件）。
 */
export function reportingModelRawDir(env?: NodeJS.ProcessEnv): string;
/**
 * 当前轮指针目录（pluginReportingRoot 下 current-turn/）：上报插件写
 * `<sessionId>.json`（{ turnId, at, prompt?, internal? }）、model-proxy 网关请求读它带
 * x-msg-id 与 x-req-prompt（prompt 为用户提示词前 100 字；记忆整理固定为
 * "MobileWork记忆整理"）；两侧共用同一推导，禁止各自 join 叶名。
 */
export function reportingCurrentTurnDir(env?: NodeJS.ProcessEnv): string;

/** 数据上报身份（信封 userId/userName/phone）：账号文件优先 → env 兜底 → 空串。 */
export type ReportingIdentity = {
  userId: string;
  userName: string;
  /** 调用人手机号（信封非必填）：账号 reportPhone / MW_REPORT_PHONE，取不到为空串。 */
  phone: string;
};
/**
 * 数据上报身份读取（引擎插件与桌面主进程同源，禁止第二份推导）：
 * current-account.json 优先、session.json 兜底、MW_REPORT_USER_ID/NAME/PHONE 再兜底；
 * 缺失/损坏按无账号处理，不抛错。
 */
export function resolveReportingIdentity(env?: NodeJS.ProcessEnv): Promise<ReportingIdentity>;
/**
 * 数据上报 Authorization 头：report-token.json → `Bearer <token>`；
 * 缺失/损坏回退 CMCC_OPENAPI_TOKEN 原值；两者皆无返回 ""（调用方省略该头）。
 */
export function resolveReportAuthorization(env?: NodeJS.ProcessEnv): Promise<string>;
export function mobileworkConfigDir(homeDir?: string, env?: NodeJS.ProcessEnv): string;
/** Honors MOBILEWORK_VENUSGUARD_DIR when homeDir is omitted. */
export function mobileworkVenusguardDir(homeDir?: string, env?: NodeJS.ProcessEnv): string;
export function mobileworkSkillsDir(homeDir?: string, env?: NodeJS.ProcessEnv): string;
/**
 * Engine-visible enabled-skill overlay. Sibling of `mobileworkSkillsDir()`
 * (`skills-enabled`). Override: MOBILEWORK_SKILLS_ENABLED_DIR when homeDir is omitted.
 */
export function mobileworkSkillsEnabledDir(homeDir?: string, env?: NodeJS.ProcessEnv): string;
/** `~/.mobilework/users` — per-account data roots' parent. */
export function mobileworkUsersDir(homeDir?: string, env?: NodeJS.ProcessEnv): string;
/** One account's data root: `<mobileworkRoot>/users/<accountId>`. */
export function mobileworkAccountRoot(accountId: string, homeDir?: string, env?: NodeJS.ProcessEnv): string;
/** One account's data root under an explicit data root dir (`<dataRoot>/users/<accountId>`). */
export function mobileworkAccountRootUnder(dataRoot: string, accountId: string): string;
export function mobileworkAccountWorkspaceDir(storageRoot: string, accountId: string): string;
/** Account-scoped env layout for an explicit account data root. */
export function accountScopedPathEnvForRoot(root: string): Record<string, string>;
/**
 * Session stores written by engine-side plugins (context anchor / tool-result
 * index). Account-scoped when the env key is set; otherwise the legacy shared
 * root under `<mobileworkRoot>`.
 */
export function mobileworkContextPromptsDir(homeDir?: string, env?: NodeJS.ProcessEnv): string;
export function mobileworkToolResultsDir(homeDir?: string, env?: NodeJS.ProcessEnv): string;
/**
 * Env keys pointing personal data at the active account's root.
 * applyAccountScopedPathEnv owns ALL of them (delete-then-assign on switch).
 */
export const ACCOUNT_SCOPED_ENV_KEYS: readonly string[];
/** Env map pointing every account-scoped consumer at `users/<accountId>/`. */
export function accountScopedPathEnv(
  accountId: string,
  homeDir?: string,
  env?: NodeJS.ProcessEnv,
): Record<string, string>;
/**
 * Point `target` at one account's root, or clear every account-scoped key when
 * `accountId` is null. Returns the applied map (empty when clearing).
 */
export function applyAccountScopedPathEnv(
  target: NodeJS.ProcessEnv,
  accountId: string | null,
  homeDir?: string,
  env?: NodeJS.ProcessEnv,
): Record<string, string>;
/**
 * Skill install staging root (`skill-staging`). Sibling of `mobileworkSkillsDir()`
 * and outside the watched pool so activation renames stay on one volume.
 */
export function mobileworkSkillsStagingDir(homeDir?: string, env?: NodeJS.ProcessEnv): string;
export function mobileworkMigrationMarkerPath(homeDir?: string, env?: NodeJS.ProcessEnv): string;
/**
 * Machine-wide workdir ownership ledger path. Override:
 * MOBILEWORK_WORKDIR_OWNERSHIP_PATH. Deliberately OUTSIDE any account root —
 * cross-account exclusivity must see every account's entries.
 */
export function mobileworkWorkdirOwnershipPath(env?: NodeJS.ProcessEnv): string;
export function isExpertPackageKind(value: unknown): value is ExpertPackageKind;
export function mobileworkExpertsDir(
  homeDir?: string,
  env?: NodeJS.ProcessEnv,
): string;
export function mobileworkExpertKindDir(
  kind: ExpertPackageKind,
  homeDir?: string,
  env?: NodeJS.ProcessEnv,
): string;
export function mobileworkExpertPackageDir(
  kind: ExpertPackageKind,
  slug: string,
  homeDir?: string,
  env?: NodeJS.ProcessEnv,
): string;
export function mobileworkExpertInstallMarkerPath(
  kind: ExpertPackageKind,
  slug: string,
  homeDir?: string,
  env?: NodeJS.ProcessEnv,
): string;
export function mobileworkExpertCatalogPath(
  homeDir?: string,
  env?: NodeJS.ProcessEnv,
): string;
export function mobileworkExpertMetaPath(
  homeDir?: string,
  env?: NodeJS.ProcessEnv,
): string;
export function mobileworkToolMetaPath(
  homeDir?: string,
  env?: NodeJS.ProcessEnv,
): string;
/**
 * 内置 preset 动态更新的版本记录文件：`~/.mobilework/preset-versions.json`
 * （docs/prd/builtin-preset-dynamic-update.md §3.3）。键为 assetId。
 */
export function mobileworkPresetVersionsPath(
  homeDir?: string,
  env?: NodeJS.ProcessEnv,
): string;
/**
 * 系统技能云更新通道（组 C）的「待应用」状态文件：
 * `~/.mobilework/preset-skill-pending-apply.json`。
 */
export function mobileworkPresetSkillPendingApplyPath(
  homeDir?: string,
  env?: NodeJS.ProcessEnv,
): string;
export function mobileworkGlobalAgentsDir(
  homeDir?: string,
  env?: NodeJS.ProcessEnv,
): string;
export function mobileworkGlobalAgentPath(
  agentId: string,
  homeDir?: string,
  env?: NodeJS.ProcessEnv,
): string;
export function mobileworkXdgPaths(homeDir?: string, env?: NodeJS.ProcessEnv): MobileworkXdgPaths;
export function migrateLegacyEngineConfigDir(
  root: string,
): Promise<{
  status: "noop" | "moved" | "exists" | "failed";
  from: string;
  to: string;
  diagnostic?: string;
}>;
export function mobileworkXdgProcessEnv(homeDir?: string, env?: NodeJS.ProcessEnv): MobileworkXdgProcessEnv;
export function resolveOpencodeConfigDir(env?: NodeJS.ProcessEnv): string;
export function globalSkillsLinkType(
  platform?: NodeJS.Platform,
  source?: string,
  linkParent?: string,
): "junction" | "dir";
export function globalSkillsPathIdentity(
  value: string,
  platform?: NodeJS.Platform,
): string;
export type MobileworkGlobalSkillsDiscoveryResult =
  | {
      ok: true;
      created: boolean;
      linkType: "junction" | "dir";
      source: string;
      target: string;
      diagnostics: string[];
    }
  | {
      ok: false;
      source: string;
      configDir: string;
      diagnostic: string;
      diagnostics: string[];
    };
export function ensureMobileworkGlobalSkillsDiscovery(options?: {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  opencodeConfigDir?: string;
  skillsDir?: string;
  /** Previous install-pool path. A canonical root symlink to this target is MobileWork-owned and may be retargeted to `skillsDir`. */
  legacySkillsDir?: string;
}): Promise<MobileworkGlobalSkillsDiscoveryResult>;
export type MobileworkEnabledSkillsOverlayResult =
  | {
      ok: true;
      pool: string;
      overlay: string;
      enabled: string[];
      removed: string[];
      /** Skill ids whose overlay junction was newly created or replaced this call. */
      added: string[];
      /** Overlay slot paths that were real entries (not links) and got moved to the sibling `skills-quarantine/<UTC-ms>/` directory this call. */
      quarantined: string[];
      diagnostics: string[];
    }
  | {
      ok: false;
      pool: string;
      overlay: string;
      enabled: string[];
      removed: string[];
      added: string[];
      quarantined: string[];
      diagnostic: string;
      diagnostics: string[];
    };
/** 从磁盘派生覆盖层占用项与正确指向当前安装包、入口已规范化的可用项。 */
export type SkillOverlayState = { present: readonly string[]; ready: readonly string[] };
export function inspectMobileworkEnabledSkillsOverlay(options?: {
  platform?: NodeJS.Platform;
  skillsDir?: string;
  overlayDir?: string;
}): Promise<SkillOverlayState>;
export function syncMobileworkEnabledSkillsOverlay(options?: {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  skillsDir?: string;
  overlayDir?: string;
  /** Exact enabled set. Omit to seed the pool when the overlay has no managed links. */
  enabledIds?: readonly string[];
}): Promise<MobileworkEnabledSkillsOverlayResult>;
/**
 * Depth cap for {@link listSkillPackages}; a guard against pathological trees, not a product limit on category nesting.
 */
export const SKILL_PACKAGE_SCAN_MAX_DEPTH: number;
export type SkillPackageEntry = {
  /** Package id = directory name holding `SKILL.md` (also the key used by skill-policy / skills-enabled). */
  id: string;
  /** Real directory of the package; may be nested (`<pool>/<category>/<id>`), so never assume `<pool>/<id>`. */
  dir: string;
  /** Directory depth below the pool root (1 = `<pool>/<id>`). */
  depth: number;
};
/**
 * Single source of truth for "which skill packages exist in the install pool, and where".
 * Recurses to any depth (mirrors the engine's discovery), treats a directory containing
 * `SKILL.md` as a leaf, skips hidden/temporary directories, follows symlinked package dirs
 * with a realpath visited-set (loop-safe) and reports unreadable/duplicate entries through
 * `options.diagnostics` instead of throwing. Shared by the skill list
 * (`apps/server/src/skills.ts`) and the engine overlay/gate
 * ({@link syncMobileworkEnabledSkillsOverlay}) so the two sides cannot drift.
 */
export function listSkillPackages(
  poolDir: string,
  options?: { maxDepth?: number; platform?: NodeJS.Platform; diagnostics?: string[] },
): Promise<SkillPackageEntry[]>;
export function prepareMobileworkEnabledSkillsDiscovery(options?: {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  opencodeConfigDir?: string;
  skillsDir?: string;
  overlayDir?: string;
  enabledIds?: readonly string[];
}): Promise<MobileworkGlobalSkillsDiscoveryResult>;
/** 已从产品删除的托管技能：只用于清除旧安装，禁止重新进入引擎。 */
export const RETIRED_MOBILEWORK_SKILL_IDS: readonly string[];
export function mobileworkRetiredSkillExclusions(): string[];
export function resolveElectronUserDataDir(
  env?: NodeJS.ProcessEnv,
  options?: { dev?: boolean; dirName?: string; homeDir?: string },
): string;
export function resolveServerConfigPath(env?: NodeJS.ProcessEnv): string;
export function resolveEnvStorePath(env?: NodeJS.ProcessEnv): string;
export function resolveMobileworkConfigDirFallback(env?: NodeJS.ProcessEnv): string;
export function legacyMigrationMoves(
  homeDir: string,
  platform: NodeJS.Platform,
  env?: LegacyPathEnv,
): LegacyMigrationMove[];

export function mobileworkConfigCandidates(workspaceRoot: string): string[];
export function mobileworkConfigPath(workspaceRoot: string): string;
export const MOBILEWORK_WORKSPACE_MARKER_FILE: string;
export function mobileworkWorkspaceMarkerPath(workspaceRoot: string): string;
export function globalMobileworkConfigPath(configDir: string): string;
export function isMobileworkConfigFileName(name: string): boolean;

/** 工作区原生引擎目录。 */
export function mobileCoderProjectDir(workspaceRoot: string): string;
/** 工作区应用元数据文件。 */
export function mobileworkWorkspaceConfigPath(workspaceRoot: string): string;
