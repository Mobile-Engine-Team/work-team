import { SKILL_ENTRY_NAME, findSkillEntry, skillEntryName, normalizeSkillEntry } from "./skill-entry.mjs";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  symlink,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export {
  MOBILEWORK_DIR_NAME,
  MOBILE_CODER_PROJECT_DIR_NAME,
  MOBILE_CODER_CONFIG_BASENAME,
  MOBILE_CODER_CONFIG_BASENAMES,
  MOBILE_CODER_DATA_DIR_NAME,
  MOBILEWORK_WORKSPACE_CONFIG_BASENAME,
  MOBILEWORK_USERS_DIR_NAME,
  MIGRATION_MARKER_FILE,
  WORKDIR_OWNERSHIP_FILE,
  REPORT_TOKEN_FILE,
  MOBILEWORK_CONFIG_BASENAME,
  MOBILEWORK_CONFIG_BASENAMES,
  LEGACY_OPENCODE_CONFIG_BASENAMES,
  GLOBAL_ENGINE_CONFIG_BASENAME,
  MOBILEWORK_ENGINE_CONFIG_DIR_NAME,
  MOBILEWORK_MCP_IMPORT_PATH_PREFIX,
  MOBILEWORK_EXPERTS_DIR_NAME,
  EXPERT_PACKAGE_KINDS,
  EXPERT_CATALOG_FILE,
  EXPERT_INSTALL_MARKER_FILE,
  EXPERT_META_FILE,
  TOOL_META_FILE,
  PRESET_VERSIONS_FILE,
  PRESET_SKILL_PENDING_APPLY_FILE,
  GLOBAL_AGENTS_DIR_NAME,
  OFFICIAL_PROVIDERS_FILE,
  OFFICIAL_PROVIDERS_PATH_ENV,
  sanitizeEngineToolToken,
  formatModelRef,
  RETIRED_MOBILEWORK_SKILL_IDS,
  mobileworkRetiredSkillExclusions,
} from "./constants.mjs";

import {
  MOBILEWORK_DIR_NAME,
  MOBILE_CODER_PROJECT_DIR_NAME,
  MOBILE_CODER_CONFIG_BASENAME,
  MOBILE_CODER_CONFIG_BASENAMES,
  MOBILE_CODER_DATA_DIR_NAME,
  MOBILEWORK_WORKSPACE_CONFIG_BASENAME,
  MOBILEWORK_USERS_DIR_NAME,
  WORKDIR_OWNERSHIP_FILE,
  MIGRATION_MARKER_FILE,
  REPORT_TOKEN_FILE,
  MOBILEWORK_CONFIG_BASENAME,
  MOBILEWORK_CONFIG_BASENAMES,
  LEGACY_OPENCODE_CONFIG_BASENAMES,
  GLOBAL_ENGINE_CONFIG_BASENAME,
  MOBILEWORK_ENGINE_CONFIG_DIR_NAME,
  MOBILEWORK_EXPERTS_DIR_NAME,
  EXPERT_PACKAGE_KINDS,
  EXPERT_CATALOG_FILE,
  EXPERT_INSTALL_MARKER_FILE,
  EXPERT_META_FILE,
  TOOL_META_FILE,
  PRESET_VERSIONS_FILE,
  PRESET_SKILL_PENDING_APPLY_FILE,
  GLOBAL_AGENTS_DIR_NAME,
  mobileworkRetiredSkillExclusions,
} from "./constants.mjs";

/** 工作区引擎目录。专家源包的内部格式不由此函数决定。 */
export function mobileCoderProjectDir(workspaceRoot) {
  return path.join(String(workspaceRoot ?? "").trim(), MOBILE_CODER_PROJECT_DIR_NAME);
}

/** 工作区应用元数据，与引擎配置分开存放。 */
export function mobileworkWorkspaceConfigPath(workspaceRoot) {
  return path.join(String(workspaceRoot ?? "").trim(), MOBILEWORK_DIR_NAME, MOBILEWORK_WORKSPACE_CONFIG_BASENAME);
}

/** 新安装只读取原生引擎目录，不回读旧目录、不搬运用户文件。 */
export function mobileworkConfigCandidates(workspaceRoot) {
  if (!String(workspaceRoot ?? "").trim()) return [];
  return MOBILE_CODER_CONFIG_BASENAMES.map(name => path.join(mobileCoderProjectDir(workspaceRoot), name));
}

/** 优先使用已存在的原生配置，否则返回默认 JSONC 路径。 */
export function mobileworkConfigPath(workspaceRoot) {
  const candidates = mobileworkConfigCandidates(workspaceRoot);
  return candidates.find(candidate => existsSync(candidate))
    ?? path.join(mobileCoderProjectDir(workspaceRoot), MOBILE_CODER_CONFIG_BASENAME);
}

/**
 * 工作区根的 MobileWork 显式标记文件（判「这是一个 MobileWork 工作区根」的唯一磁盘事实）。
 *
 * 不能用裸 `.opencode` 目录存在性当工作区标记：专家团工作流（deeptrading /
 * deepinspect 等）会在会话产物目录里写 `.opencode/scripts/*.mjs`，`.opencode` 只是
 * 专家源包及旧产物的内部目录。曾以裸 `.opencode` 判「已删子工作空间孤儿」导致这类会话从
 * 侧边栏消失（2026-09-22 事故，根因 ede860e18）。标记文件只在
 * `ensureWorkspaceFiles`（注册/启动自愈）与自动化工作区预留时写入。
 */
export const MOBILEWORK_WORKSPACE_MARKER_FILE = ".mobilework-workspace";

/** 工作区标记文件的绝对路径：`<workspaceRoot>/.mobilework-workspace`。 */
export function mobileworkWorkspaceMarkerPath(workspaceRoot) {
  const root = String(workspaceRoot ?? "").trim();
  if (!root) return MOBILEWORK_WORKSPACE_MARKER_FILE;
  return path.join(path.resolve(root), MOBILEWORK_WORKSPACE_MARKER_FILE);
}

/**
 * 账号全局配置保持既有发布格式，默认写 opencode.jsonc。
 * 宿主的 syncGlobalLegacyConfig 将 config.json / opencode.json{,c} 投影为
 * 引擎原生文件，专家包发布链沿用此契约；工作区则直接读写原生配置。
 * 历史 mobilework.* 仅保留原有显式全局读取入口，不新增迁移。
 */
export function globalMobileworkConfigPath(configDir) {
  const dir = String(configDir ?? "").trim();
  if (!dir) return GLOBAL_ENGINE_CONFIG_BASENAME;
  for (const name of LEGACY_OPENCODE_CONFIG_BASENAMES) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  for (const name of MOBILEWORK_CONFIG_BASENAMES) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return path.join(dir, GLOBAL_ENGINE_CONFIG_BASENAME);
}

/** 配置监听识别工作区原生文件名及全局发布链的既有文件名。 */
export function isMobileworkConfigFileName(name) {
  const base = String(name ?? "").trim();
  if (!base) return false;
  return (
    MOBILE_CODER_CONFIG_BASENAMES.includes(base) ||
    MOBILEWORK_CONFIG_BASENAMES.includes(base) ||
    LEGACY_OPENCODE_CONFIG_BASENAMES.includes(base)
  );
}

function resolveHome(env = process.env) {
  const fromEnv = String(env.HOME ?? env.USERPROFILE ?? "").trim();
  return fromEnv || os.homedir();
}

/**
 * Resolve the config directory the managed engine scans for agents/tools/plugins
 * and `{skill,skills}` 根下递归的 `SKILL.md`。
 *
 * 托管应用总会注入 `MOBILE_CODER_CONFIG_DIR`（渠道 + 账号根）。独立 server / 工具的
 * 兜底是 MobileWork 自己的数据根 `<data-root>/skills-activated`，**不再回落到
 * `~/.config/opencode`**：那是用户机器上其它 opencode 安装的目录，MobileWork 不应
 * 向其中写入技能/代理投影。
 */
export function resolveOpencodeConfigDir(env = process.env) {
  const explicit = String(env.MOBILE_CODER_CONFIG_DIR ?? "").trim();
  if (explicit) return path.resolve(explicit);
  return path.join(mobileworkRoot(resolveHome(env), env), MOBILEWORK_ENGINE_CONFIG_DIR_NAME);
}

/**
 * Engine host root (渠道数据根). The desktop host contract injects its absolute
 * path as `MOBILEWORK_HOST_ROOT` (see `desktopPathHostEnv`), so plugins no longer
 * have to derive it from HOME or from the opencode config dir path — both break
 * on channel directory renames and on the dev HOME redirect. Contract for the
 * vendor-owned VenusGuard plugin: docs/designs/venusguard-host-root-contract.md.
 *
 * Fallback (older hosts / standalone server): first `.mobilework*` channel
 * segment of the resolved opencode config dir, then `mobileworkRoot()`. Mirrors
 * the legacy plugin derivation; the handshake file (`venusguard-runtime.json`)
 * lives under the returned root.
 */
export function mobileworkEngineHostRoot(env = process.env) {
  const explicitRoot = String(env.MOBILEWORK_HOST_ROOT ?? "").trim();
  if (explicitRoot && path.isAbsolute(explicitRoot)) return path.resolve(explicitRoot);
  const configDir = resolveOpencodeConfigDir(env).replaceAll("\\", "/");
  // Match the full channel name: `.mobilework`, `.mobilework_uat`, `.mobilework_dev`.
  // A bare `.mobilework` match would truncate the rest and resolve the wrong root.
  const match = configDir.match(/^(.*?\/\.mobilework(?:_uat|_dev)?)(?:\/|$)/i);
  if (match) return match[1];
  return mobileworkRoot(resolveHome(env), env);
}

function isWindowsUncPath(value) {
  const normalized = String(value ?? "")
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replaceAll("/", "\\");
  return normalized.startsWith("\\\\");
}

export function globalSkillsLinkType(
  platform = process.platform,
  source = "",
  linkParent = "",
) {
  if (platform !== "win32") return "dir";
  return isWindowsUncPath(source) || isWindowsUncPath(linkParent)
    ? "dir"
    : "junction";
}

export function globalSkillsPathIdentity(value, platform = process.platform) {
  const flavor = platform === "win32" ? path.win32 : path.posix;
  let normalized = flavor.resolve(value);
  if (platform !== "win32") return normalized;
  normalized = normalized
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\/i, "");
  return normalized.toLowerCase();
}

/**
 * Expose the stable MobileWork skill pool through OpenCode's global discovery
 * tree without touching project `skills.paths`.
 *
 * Existing canonical roots and slots are always user-owned. Reuse a link that
 * already resolves to the stable pool. When a canonical root is absent, claim
 * that root itself with one symlink/junction and verify its current target
 * before reporting success.
 *
 * We intentionally do not create a new nested slot inside an existing native
 * root. Node does not expose an openat/symlinkat-style API that can anchor the
 * write to the directory inode we inspected, so a concurrent root replacement
 * could otherwise redirect the new entry into a user-owned directory.
 */
export async function ensureMobileworkGlobalSkillsDiscovery(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const source = path.resolve(
    options.skillsDir ?? mobileworkSkillsDir(undefined, env),
  );
  const legacySkillsDir = options.legacySkillsDir
    ? path.resolve(options.legacySkillsDir)
    : "";
  const configDir = path.resolve(
    options.opencodeConfigDir ?? resolveOpencodeConfigDir(env),
  );
  const roots = ["skills", "skill"].map((name) => path.join(configDir, name));
  const diagnostics = [];
  try {
    await mkdir(source, { recursive: true });
    await mkdir(configDir, { recursive: true });
  } catch (error) {
    const diagnostic =
      `Unable to prepare MobileWork global skills discovery without modifying user data: ` +
      `${error instanceof Error ? error.message : String(error)}`;
    return { ok: false, source, configDir, diagnostic, diagnostics: [diagnostic] };
  }
  const linkType = globalSkillsLinkType(platform, source, configDir);
  let sourceRealPath;
  try {
    sourceRealPath = await realpath(source);
  } catch (error) {
    const diagnostic =
      `Unable to resolve the MobileWork skill pool; OpenCode may start without shared skills: ` +
      `${source} (${error instanceof Error ? error.message : String(error)})`;
    return { ok: false, source, configDir, diagnostic, diagnostics: [diagnostic] };
  }
  const sourceHash = createHash("sha256")
    .update(globalSkillsPathIdentity(sourceRealPath, platform))
    .digest("hex")
    .slice(0, 12);
  const slots = ["mobilework", `mobilework-${sourceHash}`];
  let legacyRealPath = null;
  if (
    legacySkillsDir &&
    globalSkillsPathIdentity(legacySkillsDir, platform) !==
      globalSkillsPathIdentity(source, platform)
  ) {
    try {
      legacyRealPath = await realpath(legacySkillsDir);
    } catch {
      legacyRealPath = null;
    }
  }

  const inspectTarget = async (target) => {
    let targetStat;
    try {
      targetStat = await lstat(target);
    } catch (error) {
      if (error?.code === "ENOENT") return "missing";
      diagnostics.push(
        `Cannot inspect occupied MobileWork slot; left unchanged: ${target} (${error instanceof Error ? error.message : String(error)})`,
      );
      return "occupied";
    }
    if (!targetStat.isSymbolicLink()) {
      diagnostics.push(`Occupied MobileWork slot left unchanged: ${target}`);
      return "occupied";
    }
    try {
      const targetRealPath = await realpath(target);
      if (
        globalSkillsPathIdentity(sourceRealPath, platform) ===
        globalSkillsPathIdentity(targetRealPath, platform)
      ) {
        return "matching";
      }
      diagnostics.push(
        `Wrong-target MobileWork link left unchanged: ${target} -> ${targetRealPath}`,
      );
    } catch (error) {
      diagnostics.push(
        `Broken MobileWork link left unchanged: ${target} (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    return "occupied";
  };

  const inspectRoot = async (root) => {
    try {
      const rootStat = await lstat(root);
      if (rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        try {
          const rootRealPath = await realpath(root);
          if (
            globalSkillsPathIdentity(sourceRealPath, platform) ===
            globalSkillsPathIdentity(rootRealPath, platform)
          ) {
            return "matching";
          }
          if (
            legacyRealPath &&
            rootStat.isSymbolicLink() &&
            globalSkillsPathIdentity(legacyRealPath, platform) ===
              globalSkillsPathIdentity(rootRealPath, platform)
          ) {
            return "legacy-pool";
          }
        } catch {
          // Broken roots remain user-owned and are reported below.
        }
      }
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        diagnostics.push(`Non-native OpenCode global skills root left unchanged: ${root}`);
        return "unavailable";
      }
      return "native";
    } catch (error) {
      if (error?.code === "ENOENT") return "missing";
      diagnostics.push(
        `Cannot inspect OpenCode global skills root; left unchanged: ${root} (${error instanceof Error ? error.message : String(error)})`,
      );
      return "unavailable";
    }
  };

  // Previous releases projected the install pool itself. Retarget only that
  // MobileWork-owned link so disable overlays become the discovery root.
  if (legacyRealPath) {
    for (const root of roots) {
      if ((await inspectRoot(root)) !== "legacy-pool") continue;
      try {
        await rm(root);
        await symlink(source, root, linkType);
        if ((await inspectRoot(root)) === "matching") {
          return {
            ok: true,
            created: true,
            linkType,
            source,
            target: root,
            diagnostics,
          };
        }
        diagnostics.push(
          `Legacy MobileWork skills root changed before verification; restoring previous target: ${root}`,
        );
        await rm(root).catch(() => {});
        await symlink(legacySkillsDir, root, linkType);
      } catch (error) {
        diagnostics.push(
          `Cannot retarget legacy MobileWork skills root; left unchanged: ${root} (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    }
  }

  // Reuse an existing correct link before creating anything. This avoids a
  // second projection when an earlier release had to use an alternate slot.
  for (const root of roots) {
    const rootState = await inspectRoot(root);
    if (rootState === "matching") {
      return {
        ok: true,
        created: false,
        linkType,
        source,
        target: root,
        diagnostics,
      };
    }
    if (rootState !== "native") continue;
    for (const slot of slots) {
      const target = path.join(root, slot);
      if ((await inspectTarget(target)) === "matching") {
        return {
          ok: true,
          created: false,
          linkType,
          source,
          target,
          diagnostics,
        };
      }
    }
  }

  for (const root of roots) {
    const rootState = await inspectRoot(root);
    if (rootState === "matching") {
      return {
        ok: true,
        created: false,
        linkType,
        source,
        target: root,
        diagnostics,
      };
    }
    if (rootState !== "missing") continue;
    try {
      await symlink(source, root, linkType);
      // A successful syscall does not prove that the current pathname is still
      // ours: another actor can replace it before this continuation. Only a
      // fresh realpath identity check may authorize callers to rely on global
      // discovery (and any legacy compatibility work that follows).
      if ((await inspectRoot(root)) === "matching") {
        return {
          ok: true,
          created: true,
          linkType,
          source,
          target: root,
          diagnostics,
        };
      }
      diagnostics.push(
        `OpenCode global skills root changed before verification; current item left unchanged: ${root}`,
      );
    } catch (error) {
      if (error?.code === "EEXIST") {
        if ((await inspectRoot(root)) === "matching") {
          return {
            ok: true,
            created: false,
            linkType,
            source,
            target: root,
            diagnostics,
          };
        }
        continue;
      }
      diagnostics.push(
        `Cannot create OpenCode global skills root link; no occupied item changed: ${root} (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  const diagnostic =
    `No safe OpenCode global skills slot is available under ${configDir}. ` +
    `Existing files, directories, and links were left unchanged. ${diagnostics.join(" ")}`;
  return { ok: false, source, configDir, diagnostic, diagnostics };
}

const SKILL_PACKAGE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isSkillPackageId(value) {
  const id = String(value ?? "").trim();
  return id.length > 0 && id.length <= 64 && SKILL_PACKAGE_ID_PATTERN.test(id);
}

/**
 * 安装池扫描的深度上限。分类目录正常不会超过两三层；这个上限只用于防御病态目录树
 * （自引用链接、超深嵌套），不构成「最多支持几层分类」的产品约束。
 */
export const SKILL_PACKAGE_SCAN_MAX_DEPTH = 16;

/**
 * 安装池里的技能包清单：**布局层的唯一事实来源**。
 *
 * 与引擎的发现语义对齐（2026-09-29 用钉住的 v1.16.2 实测 `/skill`）：从池根开始
 * **递归任意深度**，任何目录只要含 `SKILL.md` 就是一个技能包。返回每个包的
 * `id`（目录名）与**真实路径**（用于在 `skills-enabled` 里建链接）。
 *
 * 为什么必须共用：技能列表（`apps/server/src/skills.ts` 的 `listSkillsInDir`）与引擎投影/门禁
 * （`syncMobileworkEnabledSkillsOverlay`）此前各扫各的 —— 列表往下扫一层、门禁只认顶层，
 * 于是 `<池>/<分类>/<技能>` 成了「列表看得见、覆盖层没有」的幽灵 id，`publish` 的 missing
 * 检查抛 409，01.08 起直接把发送挡住（见 docs/fix-records/2026-09-29-skill-gate-hard-error-blocks-send.md）。
 *
 * 约定：
 * - 只收合法 id（`^[a-z0-9]+(?:-[a-z0-9]+)*$`，与策略/注册表同一 id 空间）；隐藏目录与安装
 *   临时目录（`.mobilework-skill-creator.mobilework-XXXX`）因此天然被排除，也不再往里递归；
 * - **命中 `SKILL.md` 的目录即叶子，不再往里递归**：技能内部误放的 `SKILL.md`（引擎会把它
 *   当成一个额外技能）不该在安装池里变出 `docs` 这类假技能；
 * - 符号链接目录照常跟随（池里可能有链接进来的包目录），用 realpath 记录已访问集合防环；
 * - 同名 id 在多处出现时取**层数最浅**者（同层按相对路径字典序），其余记 diagnostic；
 * - 读不动的目录跳过并记 diagnostic，不抛错：一个坏目录不该让整池不可用。
 *
 * @param {string} poolDir 安装池（`~/.mobilework/skills`）
 * @param {{ maxDepth?: number, platform?: string, diagnostics?: string[] }} [options]
 * @returns {Promise<Array<{ id: string, dir: string, depth: number }>>}
 */
export async function listSkillPackages(poolDir, options = {}) {
  const root = path.resolve(poolDir);
  const platform = options.platform ?? process.platform;
  const maxDepth =
    Number.isInteger(options.maxDepth) && options.maxDepth >= 0
      ? options.maxDepth
      : SKILL_PACKAGE_SCAN_MAX_DEPTH;
  const diagnostics = options.diagnostics;
  const note = (message) => {
    if (Array.isArray(diagnostics)) diagnostics.push(message);
  };
  /** @type {Map<string, Array<{ dir: string, depth: number, relative: string }>>} */
  const candidates = new Map();
  const visited = new Set();

  const walk = async (dir, depth, relative) => {
    if (depth > maxDepth) return;
    let identity;
    try {
      identity = globalSkillsPathIdentity(await realpath(dir), platform);
    } catch (error) {
      if (error?.code === "ENOENT") return;
      note(
        `Cannot resolve skill directory; skipped: ${dir} (${error instanceof Error ? error.message : String(error)})`,
      );
      return;
    }
    if (visited.has(identity)) return;
    visited.add(identity);

    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      note(
        `Cannot read skill directory; skipped: ${dir} (${error instanceof Error ? error.message : String(error)})`,
      );
      return;
    }

    // 池根本身不是技能包；再往下的目录只要含 SKILL.md 即叶子（不再递归）。
    let entryName = null;
    try {
      entryName = skillEntryName(entries.filter(entry => entry.isFile()).map(entry => entry.name));
    } catch (error) {
      note(`Invalid skill entry: ${dir} (${error instanceof Error ? error.message : String(error)})`);
    }
    if (depth > 0 && entryName !== null) {
      const id = path.basename(dir).trim();
      if (isSkillPackageId(id)) {
        const list = candidates.get(id) ?? [];
        list.push({ dir, depth, relative });
        candidates.set(id, list);
      }
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name.startsWith(".")) continue;
      await walk(
        path.join(dir, entry.name),
        depth + 1,
        relative ? `${relative}/${entry.name}` : entry.name,
      );
    }
  };

  await walk(root, 0, "");

  const packages = [];
  for (const [id, list] of candidates) {
    const sorted = [...list].sort((left, right) =>
      left.depth !== right.depth
        ? left.depth - right.depth
        : left.relative < right.relative
          ? -1
          : left.relative > right.relative
            ? 1
            : 0,
    );
    const [winner, ...duplicates] = sorted;
    if (duplicates.length > 0) {
      note(
        `Duplicate skill package id "${id}" resolved to the shallowest path: ${winner.relative}` +
          ` (ignored: ${duplicates.map((entry) => entry.relative).join(", ")})`,
      );
    }
    packages.push({ id, dir: winner.dir, depth: winner.depth });
  }
  packages.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  return packages;
}

/** 只读派生覆盖层的占用与可用事实；链接名不代表目标仍正确或入口已规范化。 */
export async function inspectMobileworkEnabledSkillsOverlay(options = {}) {
  const pool = options.skillsDir ?? mobileworkSkillsDir();
  const overlay = options.overlayDir ?? mobileworkSkillsEnabledDir();
  const platform = options.platform ?? process.platform;
  const packages = new Map((await listSkillPackages(pool, { platform })).map(item => [item.id, item.dir]));
  let entries;
  try { entries = await readdir(overlay, { withFileTypes: true }); }
  catch (error) {
    if (error?.code !== "ENOENT") throw error;
    entries = [];
  }
  const present = entries.filter(entry => isSkillPackageId(entry.name)).map(entry => entry.name);
  const ready = [];
  for (const entry of entries) {
    const source = packages.get(entry.name);
    if (source && entry.isSymbolicLink()) {
      try {
        const destination = path.join(overlay, entry.name);
        const [actual, expected, skillEntry] = await Promise.all([realpath(destination), realpath(source), findSkillEntry(destination)]);
        if (globalSkillsPathIdentity(actual, platform) === globalSkillsPathIdentity(expected, platform)
          && skillEntry === path.join(destination, SKILL_ENTRY_NAME)) ready.push(entry.name);
      } catch (error) {
        if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
      }
    }
  }
  return { present, ready };
}

/**
 * Project only enabled skill packages into the engine-visible overlay.
 *
 * `enabledIds === undefined` seeds every pool package when the overlay has no
 * managed links yet (first boot / upgrade). An explicit array — including `[]` —
 * is the account snapshot and is applied exactly.
 *
 * 已退役技能在最终 desired 上再剔一层：存量 overlay 链接会被清扫移除。
 *
 * 被真实目录/文件占用（非符号链接）的槽位移入 overlay 同级的
 * `skills-quarantine/<UTC毫秒时间戳>/` 隔离后收敛；移动失败才保持原状并记
 * diagnostic（ok:false）。
 */
export async function syncMobileworkEnabledSkillsOverlay(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const pool = path.resolve(options.skillsDir ?? mobileworkSkillsDir(undefined, env));
  const overlay = path.resolve(
    options.overlayDir ?? mobileworkSkillsEnabledDir(undefined, env),
  );
  const diagnostics = [];
  // 占用槽位隔离的时间戳在函数开头取一次：同一次 sync 的多个占用项共用
  // skills-quarantine/<UTC毫秒>/ 这一个时间戳目录。
  const quarantineStamp = Date.now().toString();
  if (globalSkillsPathIdentity(pool, platform) === globalSkillsPathIdentity(overlay, platform)) {
    const diagnostic = `Skills overlay must not be the install pool: ${overlay}`;
    return {
      ok: false,
      pool,
      overlay,
      enabled: [],
      removed: [],
      added: [],
      quarantined: [],
      diagnostic,
      diagnostics: [diagnostic],
    };
  }

  try {
    await mkdir(pool, { recursive: true });
    await mkdir(overlay, { recursive: true });
  } catch (error) {
    const diagnostic =
      `Unable to prepare MobileWork skills overlay: ` +
      `${error instanceof Error ? error.message : String(error)}`;
    return { ok: false, pool, overlay, enabled: [], removed: [], added: [], quarantined: [], diagnostic, diagnostics: [diagnostic] };
  }

  const packages = await listSkillPackages(pool, { platform, diagnostics });
  const poolIds = packages.map((entry) => entry.id);
  const poolSet = new Set(poolIds);
  // id → 包的真实路径：分类布局（`<池>/<分类>/<技能>`）靠它建链接，不能再假设 `<池>/<id>`。
  const poolDirById = new Map(packages.map((entry) => [entry.id, entry.dir]));
  const linkType = globalSkillsLinkType(platform, pool, overlay);

  let overlayEntries;
  try {
    overlayEntries = await readdir(overlay, { withFileTypes: true });
  } catch (error) {
    const diagnostic =
      `Unable to read MobileWork skills overlay: ` +
      `${error instanceof Error ? error.message : String(error)}`;
    return { ok: false, pool, overlay, enabled: [], removed: [], added: [], quarantined: [], diagnostic, diagnostics: [diagnostic] };
  }

  let desired;
  if (options.enabledIds === undefined) {
    const managed = [];
    for (const entry of overlayEntries) {
      if (!isSkillPackageId(entry.name) || !poolSet.has(entry.name)) continue;
      try {
        if ((await lstat(path.join(overlay, entry.name))).isSymbolicLink()) {
          managed.push(entry.name);
        }
      } catch {
        continue;
      }
    }
    desired = managed.length > 0 ? managed : poolIds;
  } else {
    desired = [...new Set(options.enabledIds)]
      .filter((id) => isSkillPackageId(id) && poolSet.has(id));
  }
  // 已退役技能从最终 desired 剔除，下方清扫会移除存量 overlay 链接。
  const exclusions = new Set(mobileworkRetiredSkillExclusions());
  if (exclusions.size > 0) {
    desired = desired.filter((id) => !exclusions.has(id));
  }
  for (const id of desired) await normalizeSkillEntry(poolDirById.get(id));
  const desiredSet = new Set(desired);
  const removed = [];
  // Newly created/repaired overlay links; callers refresh directory instances.
  const added = [];
  // 真实目录/文件占用槽位（智能体在符号链接路径下 mkdir 穿透落成）不再拒改：
  // 移到 overlay 同级的 skills-quarantine/<UTC时间戳>/<原文件名> 后收敛。隔离
  // 目录必须在 overlay 之外，避免被当成尚未移除的覆盖层条目，或进入引擎发现范围。
  const quarantined = [];
  const quarantineOccupiedSlot = async (overlayPath) => {
    const targetDir = path.join(path.dirname(overlay), "skills-quarantine", quarantineStamp);
    await mkdir(targetDir, { recursive: true });
    await rename(overlayPath, path.join(targetDir, path.basename(overlayPath)));
  };

  // Windows junction 的移除必须走 rmdir（RemoveDirectory）：Bun 的 fs.rm 对
  // junction 直接 EFAULT（实证 bun 1.3.14），Node 虽无此问题但 rmdir 同样正确；
  // POSIX 符号链接是文件语义，rmdir 报 ENOTDIR 时回退 rm。
  const removeOverlayLink = async (overlayPath) => {
    try {
      await rmdir(overlayPath);
    } catch (error) {
      if (error?.code !== "ENOTDIR" && error?.code !== "EINVAL") throw error;
      await rm(overlayPath, { force: true });
    }
  };

  for (const entry of overlayEntries) {
    if (!isSkillPackageId(entry.name) || desiredSet.has(entry.name)) continue;
    const overlayPath = path.join(overlay, entry.name);
    try {
      const stat = await lstat(overlayPath);
      if (!stat.isSymbolicLink()) {
        try {
          await quarantineOccupiedSlot(overlayPath);
          quarantined.push(overlayPath);
        } catch (error) {
          diagnostics.push(
            `Cannot quarantine occupied skills overlay slot: ${overlayPath} (${error instanceof Error ? error.message : String(error)})`,
          );
        }
        continue;
      }
      await removeOverlayLink(overlayPath);
      removed.push(entry.name);
    } catch (error) {
      diagnostics.push(
        `Cannot remove disabled skill from overlay: ${overlayPath} (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  for (const id of desired) {
    const overlayPath = path.join(overlay, id);
    // 分类布局时包不在 <池>/<id>：按扫描出来的真实路径建链接（池里没有该 id 时退回旧假设，
    // 由下面的 symlink 失败照常记 diagnostic）。
    const poolPath = poolDirById.get(id) ?? path.join(pool, id);
    try {
      let overlayStat;
      try {
        overlayStat = await lstat(overlayPath);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
        overlayStat = null;
      }
      if (overlayStat) {
        if (!overlayStat.isSymbolicLink()) {
          try {
            await quarantineOccupiedSlot(overlayPath);
            quarantined.push(overlayPath);
          } catch (error) {
            diagnostics.push(
              `Cannot quarantine occupied skills overlay slot: ${overlayPath} (${error instanceof Error ? error.message : String(error)})`,
            );
            continue;
          }
        } else {
          try {
            const overlayReal = await realpath(overlayPath);
            const poolReal = await realpath(poolPath);
            if (
              globalSkillsPathIdentity(overlayReal, platform) ===
              globalSkillsPathIdentity(poolReal, platform)
            ) {
              continue;
            }
          } catch {
            // Broken or mismatched link: replace below.
          }
          await removeOverlayLink(overlayPath);
        }
      }
      await symlink(poolPath, overlayPath, linkType);
      added.push(id);
    } catch (error) {
      diagnostics.push(
        `Cannot expose enabled skill in overlay: ${overlayPath} (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  const failed = diagnostics.length > 0;
  return {
    ok: !failed,
    pool,
    overlay,
    enabled: desired,
    removed,
    added,
    quarantined,
    ...(failed
      ? { diagnostic: diagnostics.join(" ") }
      : {}),
    diagnostics,
  };
}

export async function prepareMobileworkEnabledSkillsDiscovery(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const pool = path.resolve(options.skillsDir ?? mobileworkSkillsDir(undefined, env));
  const overlay = path.resolve(
    options.overlayDir ?? (
      options.skillsDir
        ? path.join(path.dirname(pool), "skills-enabled")
        : mobileworkSkillsEnabledDir(undefined, env)
    ),
  );
  // A published empty set is intentional. Never bootstrap it back to the pool.
  const policyModule = await import("./skill-policy.mjs");
  const policy = options.enabledIds === undefined && !options.skillsDir
    ? await policyModule.readSkillPolicy(policyModule.mobileworkSkillPolicyPath(env))
    : null;
  const enabledIds = options.enabledIds ?? (policy?.published
    ? Object.entries(policy.published.enabled).filter(([, enabled]) => enabled).map(([id]) => id)
    : undefined);
  const sync = await syncMobileworkEnabledSkillsOverlay({
    env,
    platform,
    skillsDir: pool,
    overlayDir: overlay,
    enabledIds,
  });
  const discovery = await ensureMobileworkGlobalSkillsDiscovery({
    env,
    platform,
    opencodeConfigDir: options.opencodeConfigDir,
    skillsDir: overlay,
    legacySkillsDir: pool,
  });
  const diagnostics = [...(sync.diagnostics ?? []), ...(discovery.diagnostics ?? [])];
  if (!discovery.ok) {
    return {
      ...discovery,
      diagnostics,
      diagnostic: [sync.diagnostic, discovery.diagnostic].filter(Boolean).join(" "),
    };
  }
  return {
    ...discovery,
    diagnostics,
  };
}

/**
 * Home-root directory name for persistent MobileWork data. The shipped desktop
 * identity injects the channel-specific name via `MOBILEWORK_DIR_NAME`
 * (public branch: `cmcc/.mobilework` / `cmcc/.mobilework_uat` /
 * `cmcc/.mobilework_dev`); without the env this falls back to the package
 * default `.mobilework` for standalone/tooling use. Distinct from per-workspace
 * `WORKSPACE_RUNTIME_DIR` (inbox/outbox), which stays `.mobilework` in every env.
 *
 * Override: `MOBILEWORK_DIR_NAME`, a relative path separated by `/`. Empty,
 * absolute or traversing values fall back to the default so a hostile env
 * cannot escape the home directory.
 */
export function resolveMobileworkDirName(env = process.env) {
  const fromEnv = String(env.MOBILEWORK_DIR_NAME ?? "").trim();
  const invalidSegment = fromEnv.split("/").some((segment) => !segment || segment === "." || segment === "..");
  if (invalidSegment || /[\\:\0]/.test(fromEnv)) return MOBILEWORK_DIR_NAME;
  return fromEnv;
}

export function mobileworkRoot(homeDir = os.homedir(), env = process.env) {
  return path.join(homeDir, resolveMobileworkDirName(env));
}

/* ------------------------------------------------------------------ *
 * 账号数据根（多账号隔离）：所有「按 MobileWork 账号隔离」的数据落在
 * `<mobileworkRoot>/users/<accountId>/` 下；桌面主进程在登录/登出/换号时
 * 通过 applyAccountScopedPathEnv 把一组 env 指向活跃账号根，服务端与引擎
 * 继承后自然分根。键清单与 env 映射必须同源（ACCOUNT_SCOPED_ENV_KEYS 与
 * accountScopedPathEnv 的键集合由测试强制一致）。
 * ------------------------------------------------------------------ */

/** `~/.mobilework/users` — per-account data roots' parent. */
export function mobileworkUsersDir(homeDir = os.homedir(), env = process.env) {
  return path.join(mobileworkRoot(homeDir, env), MOBILEWORK_USERS_DIR_NAME);
}

/** One account's data root: `<mobileworkRoot>/users/<accountId>`. */
export function mobileworkAccountRoot(accountId, homeDir = os.homedir(), env = process.env) {
  return path.join(mobileworkUsersDir(homeDir, env), assertPathSegment(accountId, "account id"));
}

/**
 * The env keys that point personal data at the active account's root.
 *
 * applyAccountScopedPathEnv owns ALL of them: it deletes every key before
 * assigning, so switching accounts can never leave the previous account's
 * roots behind (stale XDG/OPENCODE values would leak one account's data into
 * the next account's server/engine processes).
 */
export const ACCOUNT_SCOPED_ENV_KEYS = Object.freeze([
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "MOBILE_CODER_CONFIG_DIR",
  "MC_SDK_ENGINE_STATE_ROOT",
  // 引擎/沙箱审计与诊断日志根：沙箱审计记录按账号隔离，不能落在共享 <userData>/logs/engine。
  "MOBILE_CODER_LOG_ROOT",
  "MOBILEWORK_SERVER_CONFIG",
  "MOBILEWORK_DATA_DIR",
  "MOBILEWORK_SKILLS_DIR",
  "MOBILEWORK_SKILLS_ENABLED_DIR",
  "MOBILEWORK_SKILL_POLICY_PATH",
  "MOBILEWORK_EXPERTS_DIR",
  "MOBILEWORK_MY_EXPERTS_DIR",
  // 引擎内插件的会话存储（上下文锚点/工具结果索引）：都按会话写入，属账号个人数据，
  // 必须随账号分根；共享根缺省仍是 <mobileworkRoot> 下的同名目录（standalone server）。
  "MOBILEWORK_CONTEXT_PROMPTS_DIR",
  "MOBILEWORK_TOOL_RESULTS_DIR",
]);

/** One account's data root under an explicit data root dir (`<dataRoot>/users/<accountId>`). */
export function mobileworkAccountRootUnder(dataRoot, accountId) {
  return path.join(
    path.resolve(dataRoot),
    MOBILEWORK_USERS_DIR_NAME,
    assertPathSegment(accountId, "account id"),
  );
}

/** 默认工作区位于共享存储根内的账号独立子目录，使用完整账号 id 防止短前缀碰撞。 */
export function mobileworkAccountWorkspaceDir(storageRoot, accountId) {
  return path.join(storageRoot, `user-${assertPathSegment(accountId, "account id")}`);
}

/**
 * Account-scoped env layout for an explicit account data root. The desktop
 * runtime derives roots from its path context (`paths.runtime.rootDir`，dev
 * 虚拟 home / prod 持久根) rather than env-HOME, so it consumes this entry
 * instead of re-deriving the home.
 */
export function accountScopedPathEnvForRoot(root) {
  return {
    ...xdgProcessEnvForRoot(root),
    MC_SDK_ENGINE_STATE_ROOT: path.join(root, "engine-state"),
    MOBILE_CODER_LOG_ROOT: path.join(root, "engine-logs"),
    MOBILEWORK_SERVER_CONFIG: path.join(root, "config", "server.json"),
    MOBILEWORK_DATA_DIR: path.join(root, "server-data"),
    MOBILEWORK_SKILLS_DIR: path.join(root, "skills"),
    MOBILEWORK_SKILLS_ENABLED_DIR: path.join(root, "skills-enabled"),
    MOBILEWORK_SKILL_POLICY_PATH: path.join(root, "skill-policy.json"),
    MOBILEWORK_EXPERTS_DIR: path.join(root, "experts"),
    MOBILEWORK_MY_EXPERTS_DIR: path.join(root, "experts", "personal"),
    MOBILEWORK_CONTEXT_PROMPTS_DIR: path.join(root, "context-prompts"),
    MOBILEWORK_TOOL_RESULTS_DIR: path.join(root, "tool-results-v1"),
  };
}

/**
 * 引擎内插件的会话存储根——两个都在会话生命周期内写盘，属账号个人数据。
 *
 * 账号态由桌面把 env 指向 `<账号根>/...`（见 accountScopedPathEnvForRoot）；
 * env 缺席时（standalone server、旧调用点）保持原共享根行为。不要在各插件里
 * 再拼一遍 `mobileworkRoot()`——落点只有这一处。
 */
export function mobileworkContextPromptsDir(homeDir, env = process.env) {
  if (homeDir === undefined) {
    const override = String(env.MOBILEWORK_CONTEXT_PROMPTS_DIR ?? "").trim();
    if (override) return path.resolve(override);
  }
  const envHome = String(env.HOME ?? env.USERPROFILE ?? "").trim();
  return path.join(mobileworkRoot(homeDir ?? (envHome || os.homedir()), env), "context-prompts");
}

/** 工具结果索引根：与 {@link mobileworkContextPromptsDir} 同一套账号分根口径。 */
export function mobileworkToolResultsDir(homeDir, env = process.env) {
  if (homeDir === undefined) {
    const override = String(env.MOBILEWORK_TOOL_RESULTS_DIR ?? "").trim();
    if (override) return path.resolve(override);
  }
  const envHome = String(env.HOME ?? env.USERPROFILE ?? "").trim();
  return path.join(mobileworkRoot(homeDir ?? (envHome || os.homedir()), env), "tool-results-v1");
}

/**
 * Env map pointing every account-scoped consumer at `users/<accountId>/`.
 *
 * Notes on two multi-consumer keys:
 * - MOBILEWORK_DATA_DIR also drives plugin-reporting（上报 outbox，随活跃账号
 *   隔离是期望语义）。
 * - MOBILE_CODER_CONFIG_DIR / XDG_* 与 mobileworkXdgProcessEnv 共用同一布局
 *   函数（xdgProcessEnvForRoot），共享根与账号根不会长成两种目录形状。
 */
export function accountScopedPathEnv(accountId, homeDir = os.homedir(), env = process.env) {
  return accountScopedPathEnvForRoot(mobileworkAccountRoot(accountId, homeDir, env));
}

/**
 * Point `target`（进程 env 或测试替身）at one account's root, or — when
 * `accountId` is null — clear every account-scoped key (logged-out state).
 * Returns the applied map (empty when clearing). Deleting first, then
 * assigning, is the isolation contract: a key set by a previous account must
 * never survive a switch.
 */
export function applyAccountScopedPathEnv(target, accountId, homeDir = os.homedir(), env = process.env) {
  for (const key of ACCOUNT_SCOPED_ENV_KEYS) delete target[key];
  if (!accountId) return {};
  const applied = accountScopedPathEnv(accountId, homeDir, env);
  Object.assign(target, applied);
  return applied;
}

/**
 * 工作区目录 → 文件系统安全的 slug（数据上报 outbox / abort-marks 的目录名）。
 * 插件侧与桌面主进程共用同一实现（@openwork/mobilework-paths），两处各自拼
 * `plugin-reporting/` 下的子路径时必须落在同一目录，禁止再写第二份算法。
 */
export function workspaceSlug(directory) {
  const slug = String(directory).replace(/[^a-zA-Z0-9._-]/g, "-");
  return slug || "workspace";
}

/* ------------------------------------------------------------------ *
 * 数据上报共享读取（身份 / Authorization）：引擎插件与桌面主进程（拦截
 * 轮信封）同源，禁止再写第二份文件读取与字段推导。
 * ------------------------------------------------------------------ */

/** `{ account }` 快照里可作上报身份的记录；缺 id/username 视为无账号。 */
function readAccountLike(data) {
  if (typeof data !== "object" || data === null || !("account" in data)) return null;
  const account = data.account;
  if (typeof account !== "object" || account === null) return null;
  if (typeof account.id !== "string" && typeof account.username !== "string") return null;
  return account;
}

/**
 * 数据上报身份（信封 userId/userName/phone）：current-account.json 优先（随登录/
 * 登出/切换实时更新），session.json 兜底，MW_REPORT_USER_ID/NAME/PHONE env 再兜底，
 * 最后空串。缺失/损坏一律按无账号处理（上报链路不得抛错），尝试下一个来源。
 * phone 取账号的 reportPhone（OIDC /gm/user/mw/info 的 phoneNumber），取不到为
 * 空串（接口侧非必填，信封空串不写字段）。
 */
export async function resolveReportingIdentity(env = process.env) {
  const home = resolveHome(env);
  const accountPaths = [
    String(env.MOBILEWORK_CURRENT_ACCOUNT_PATH ?? "").trim() ||
      path.join(mobileworkRoot(home, env), "current-account.json"),
    String(env.MOBILEWORK_SESSION_PATH ?? "").trim() ||
      path.join(mobileworkRoot(home, env), "session.json"),
  ];
  for (const filePath of accountPaths) {
    try {
      const account = readAccountLike(JSON.parse(await readFile(filePath, "utf8")));
      if (!account) continue;
      const userId = String(account.reportUserId || account.username || account.id || "").trim();
      const userName = String(account.reportUserName || account.displayName || userId).trim();
      const phone = String(account.reportPhone ?? "").trim();
      return { userId, userName, phone };
    } catch {
      // 缺失/损坏按无账号处理（上报链路不得抛错）。
    }
  }
  const userId = String(env.MW_REPORT_USER_ID ?? "").trim();
  const userName = String(env.MW_REPORT_USER_NAME ?? "").trim() || userId;
  const phone = String(env.MW_REPORT_PHONE ?? "").trim();
  return { userId, userName, phone };
}

/**
 * 数据上报 Authorization 头：report-token.json 的 OIDC access token →
 * `Bearer <token>`（随读随新，OIDC 刷新后下次请求即带新 token）；文件缺失/
 * 损坏回退 CMCC_OPENAPI_TOKEN 原值透传（可能自带 "Bearer " 前缀，不二次加）；
 * 两者皆无返回 ""，调用方据此省略该头。
 */
export async function resolveReportAuthorization(env = process.env) {
  const override = String(env.MOBILEWORK_REPORT_TOKEN_PATH ?? "").trim();
  const tokenPath =
    override || path.join(mobileworkRoot(resolveHome(env), env), REPORT_TOKEN_FILE);
  try {
    const data = JSON.parse(await readFile(tokenPath, "utf8"));
    const token = String(data?.token ?? "").trim();
    if (token.length > 0) return `Bearer ${token}`;
  } catch {
    // 文件缺失/损坏按无 token 处理，回退静态 env。
  }
  return String(env.CMCC_OPENAPI_TOKEN ?? "").trim();
}

/**
 * 数据上报插件落盘根（outbox / abort-marks 的父目录）。
 * MOBILEWORK_DATA_DIR 可覆盖（测试/重定向），展开 `~/` 前缀；引擎插件与桌面
 * 主进程共用同一推导，保证跨进程写读落在同一条路径上。
 */
export function pluginReportingRoot(env = process.env) {
  const override = String(env.MOBILEWORK_DATA_DIR ?? "").trim();
  if (override) {
    const expanded = override.startsWith("~/")
      ? path.join(os.homedir(), override.slice(2))
      : override;
    return path.join(expanded, "plugin-reporting");
  }
  const home = String(env.HOME ?? env.USERPROFILE ?? "").trim() || os.homedir();
  return path.join(mobileworkRoot(home, env), "plugin-reporting");
}

/**
 * 网关调用元数据捕获目录：桌面 model-proxy 写（modelCallId/上报身份/网关
 * usage/起止时间；曾存模型原始报文，TO C 版接口移除 raw 上报后不再采集
 * 报文文本）、上报插件按会话读并消费，推导同 pluginReportingRoot（跨进程
 * 同路径 SSOT，两侧禁止各自 join 叶名）。目录名沿用 model-raw 历史命名。
 */
export function reportingModelRawDir(env = process.env) {
  return path.join(pluginReportingRoot(env), "model-raw");
}

/**
 * 当前轮指针目录：上报插件在用户帧/用户文本到达时写
 * `current-turn/<sessionId>.json`（{ turnId, at, prompt?, internal? }），model-proxy
 * 网关请求读它给网关带 x-msg-id 与 x-req-prompt（prompt 为用户提示词前
 * 100 字；记忆整理固定为「MobileWork记忆整理」）。跨进程同路径 SSOT 同
 * model-raw（两侧禁止各自 join 叶名）；关上报时目录不存在，代理读取自然
 * 落空（fail-closed，无需独立门控）。
 */
export function reportingCurrentTurnDir(env = process.env) {
  return path.join(pluginReportingRoot(env), "current-turn");
}

export function mobileworkConfigDir(homeDir = os.homedir(), env = process.env) {
  return path.join(mobileworkRoot(homeDir, env), "config");
}

/** VenusGuard 端侧安全插件目录(用户可写,插件运行期在其中写 data/ 审计库)。 */
export function mobileworkVenusguardDir(homeDir, env = process.env) {
  if (homeDir === undefined) {
    const override = String(env.MOBILEWORK_VENUSGUARD_DIR ?? "").trim();
    if (override) return path.resolve(override);
  }
  return path.join(mobileworkRoot(homeDir ?? os.homedir(), env), "venusguard");
}

export function mobileworkSkillsDir(homeDir, env = process.env) {
  if (homeDir === undefined) {
    const override = String(env.MOBILEWORK_SKILLS_DIR ?? "").trim();
    if (override) return path.resolve(override);
  }
  const envHome = String(env.HOME ?? env.USERPROFILE ?? "").trim();
  return path.join(mobileworkRoot(homeDir ?? (envHome || os.homedir()), env), "skills");
}

/**
 * Engine-visible subset of the install pool. OpenCode global discovery points
 * here; `mobileworkSkillsDir()` stays the on-disk install pool so disable can
 * hide a skill without deleting its files.
 *
 * Override: MOBILEWORK_SKILLS_ENABLED_DIR (same pattern as MOBILEWORK_SKILLS_DIR).
 * Default is a sibling of the install pool: `<pool-parent>/skills-enabled`.
 */
export function mobileworkSkillsEnabledDir(homeDir, env = process.env) {
  if (homeDir === undefined) {
    const override = String(env.MOBILEWORK_SKILLS_ENABLED_DIR ?? "").trim();
    if (override) return path.resolve(override);
  }
  return path.join(path.dirname(mobileworkSkillsDir(homeDir, env)), "skills-enabled");
}

/**
 * 技能安装暂存区：`<安装池父目录>/skill-staging`。
 *
 * 与 `mobileworkSkillsEnabledDir()` 同构派生，因此恒与安装池同卷 —— 覆盖安装靠
 * `rename` 的原子性上台，跨卷会报 EXDEV（`renameWithRetry` 只重试
 * EPERM/EACCES/EBUSY）。必须在池外：池内的暂存目录会被 openwork-server 的目录
 * watcher 递归 watch、被 `computeReloadFingerprint` 整池 `readFile` 求哈希，
 * Windows 上这些句柄会让 `rename(incoming → destination)` 持续失败，最终报
 * skill_locked（MW105013906）。
 *
 * MOBILEWORK_SKILLS_DIR 改池位置时本目录随之移动，不单独设 env。
 */
export function mobileworkSkillsStagingDir(homeDir, env = process.env) {
  return path.join(path.dirname(mobileworkSkillsDir(homeDir, env)), "skill-staging");
}

export function mobileworkMigrationMarkerPath(homeDir = os.homedir(), env = process.env) {
  return path.join(mobileworkRoot(homeDir, env), MIGRATION_MARKER_FILE);
}

/**
 * 机器级工作目录属主账本路径。Override: MOBILEWORK_WORKDIR_OWNERSHIP_PATH
 * （server 侧测试重定向）。默认与 mobileworkRoot 同根：账本必须在账号数据
 * 根之外，否则每个账号只能看到自己的条目，跨账号互斥无从判定。
 */
export function mobileworkWorkdirOwnershipPath(env = process.env) {
  const override = String(env.MOBILEWORK_WORKDIR_OWNERSHIP_PATH ?? "").trim();
  if (override) return path.resolve(override);
  return path.join(mobileworkRoot(resolveHome(env), env), WORKDIR_OWNERSHIP_FILE);
}

/** True if `value` is one of the three expert package sources. */
export function isExpertPackageKind(value) {
  return EXPERT_PACKAGE_KINDS.includes(value);
}

/**
 * Reject slugs / agent ids that could escape the directory they name.
 *
 * Package slugs and agent ids come from `expert.json` inside downloaded zips, and
 * the publish model copies files into a flat global pool — an unchecked `..` or a
 * separator would write outside `experts/` or the agents pool.
 */
function assertPathSegment(value, label) {
  const segment = String(value ?? "").trim();
  if (!segment) throw new Error(`${label} must be a non-empty string`);
  if (segment === "." || segment === "..") {
    throw new Error(`${label} must not be "." or ".."`);
  }
  if (/[/\\]/.test(segment)) {
    throw new Error(`${label} must not contain a path separator: ${segment}`);
  }
  if (segment.includes("\0")) {
    throw new Error(`${label} must not contain a null byte`);
  }
  return segment;
}

/**
 * Root of the unified expert package store: `~/.mobilework/experts`.
 *
 * Override: MOBILEWORK_EXPERTS_DIR (same pattern as mobileworkSkillsDir's
 * MOBILEWORK_SKILLS_DIR) — honored only when `homeDir` is omitted; an explicit
 * `homeDir` always derives the store from that home. Home itself is resolved
 * from `env.HOME`/`env.USERPROFILE` before `os.homedir()` so a child process
 * spawned with a redirected HOME lands in the same store as its parent.
 */
export function mobileworkExpertsDir(homeDir, env = process.env) {
  if (homeDir === undefined) {
    const override = String(env.MOBILEWORK_EXPERTS_DIR ?? "").trim();
    if (override) return path.resolve(override);
  }
  const envHome = String(env.HOME ?? env.USERPROFILE ?? "").trim();
  return path.join(
    mobileworkRoot(homeDir ?? (envHome || os.homedir()), env),
    MOBILEWORK_EXPERTS_DIR_NAME,
  );
}

/** One source's package dir, e.g. `~/.mobilework/experts/installed`. */
export function mobileworkExpertKindDir(kind, homeDir, env = process.env) {
  if (!isExpertPackageKind(kind)) {
    throw new Error(
      `Unknown expert package kind: ${String(kind)} (expected ${EXPERT_PACKAGE_KINDS.join(" | ")})`,
    );
  }
  return path.join(mobileworkExpertsDir(homeDir, env), kind);
}

/** A single package's truth-source dir, e.g. `~/.mobilework/experts/installed/<slug>`. */
export function mobileworkExpertPackageDir(kind, slug, homeDir, env = process.env) {
  return path.join(
    mobileworkExpertKindDir(kind, homeDir, env),
    assertPathSegment(slug, "expert slug"),
  );
}

/** Install-in-progress marker inside a package dir; a leftover means the install crashed. */
export function mobileworkExpertInstallMarkerPath(kind, slug, homeDir, env = process.env) {
  return path.join(
    mobileworkExpertPackageDir(kind, slug, homeDir, env),
    EXPERT_INSTALL_MARKER_FILE,
  );
}

/** Derived catalog index. Rebuildable by scanning package dirs — never the source of truth. */
export function mobileworkExpertCatalogPath(homeDir, env = process.env) {
  return path.join(mobileworkExpertsDir(homeDir, env), EXPERT_CATALOG_FILE);
}

/**
 * Reporting's `agentId → assetId/assetName` map: `~/.mobilework/experts/expert-meta.json`.
 *
 * Lives next to the unified store (not per workspace) because the mapping IS
 * global: agents are published into ONE flat pool under `mobileworkGlobalAgentsDir`
 * and installs reject duplicate agent ids across packages, so an agent id means
 * the same asset in every workspace. The pre-store location
 * (`<workspaceRoot>/.mobilework-engine/expert-meta.json`) forked one copy per
 * workspace of that single fact; `expert-legacy-cleanup.mjs` folds the old
 * copies in and deletes them.
 */
export function mobileworkExpertMetaPath(homeDir, env = process.env) {
  return path.join(mobileworkExpertsDir(homeDir, env), EXPERT_META_FILE);
}

/**
 * Reporting's `mcpServerName → assetId/assetName` map: `tool-meta.json` next to
 * expert-meta.json. Keyed by the connector id, which the renderer writes as the
 * MCP server name in opencode.jsonc — so the engine tool id
 * `sanitize(serverName)_sanitize(toolName)` maps back to the connector asset.
 */
export function mobileworkToolMetaPath(homeDir, env = process.env) {
  return path.join(mobileworkExpertsDir(homeDir, env), TOOL_META_FILE);
}

/**
 * 内置 preset 动态更新的版本记录文件：`~/.mobilework/preset-versions.json`
 * （docs/prd/builtin-preset-dynamic-update.md §3.3）。键为 assetId —— 同一
 * preset 在 uat/prod 下键不同，记录天然隔离；与打包只读的 preset manifest
 * （静态 version 声明）双文件分离。
 */
export function mobileworkPresetVersionsPath(homeDir, env = process.env) {
  return path.join(mobileworkRoot(homeDir, env), PRESET_VERSIONS_FILE);
}

/**
 * 系统技能云更新通道（组 C）的「待应用」状态文件：
 * `~/.mobilework/preset-skill-pending-apply.json`。记录已预下载到主进程缓存、
 * 等待 engineStart 前幂等应用的必装技能包。
 */
export function mobileworkPresetSkillPendingApplyPath(homeDir, env = process.env) {
  return path.join(mobileworkRoot(homeDir, env), PRESET_SKILL_PENDING_APPLY_FILE);
}

/**
 * Global agents pool: `<opencodeConfigDir>/agents`.
 *
 * Deliberately under the EXISTING `opencodeConfigDir` — the engine scans
 * `{agent,agents}/**\/*.md` for every config directory it resolves, and
 * MOBILE_CODER_CONFIG_DIR is one of them, so no env change is needed. Moving
 * MOBILE_CODER_CONFIG_DIR up a level would relocate the plugin dependency seed
 * (see runtime.mjs `ensureOpencodeInstallHardening`) and make the engine
 * re-install plugins over the network. See PRD §5.5.
 *
 * Override: MOBILE_CODER_CONFIG_DIR (same pattern as mobileworkSkillsDir's
 * MOBILEWORK_SKILLS_DIR) — honored only when `homeDir` is omitted; an explicit
 * `homeDir` always derives the pool from that home. The desktop injects
 * MOBILE_CODER_CONFIG_DIR into the main process env (prod:
 * `~/.mobilework/skills-activated`; dev: the isolated
 * `<userData>/mobilework-dev-data/skills-activated`, which lives OUTSIDE the
 * redirected dev HOME), so env-based resolution tracks the directory the
 * engine actually scans in both modes.
 */
export function mobileworkGlobalAgentsDir(homeDir, env = process.env) {
  if (homeDir === undefined) {
    const override = String(env.MOBILE_CODER_CONFIG_DIR ?? "").trim();
    if (override) {
      return path.join(path.resolve(override), GLOBAL_AGENTS_DIR_NAME);
    }
  }
  return path.join(
    mobileworkXdgPaths(homeDir ?? os.homedir(), env).opencodeConfigDir,
    GLOBAL_AGENTS_DIR_NAME,
  );
}

/** Published agent file in the flat global pool: `<agentsDir>/<agentId>.md`. */
export function mobileworkGlobalAgentPath(agentId, homeDir, env = process.env) {
  const id = assertPathSegment(agentId, "agent id");
  return path.join(mobileworkGlobalAgentsDir(homeDir, env), `${id}.md`);
}

export function mobileworkXdgPaths(homeDir = os.homedir(), env = process.env) {
  const xdgRoot = path.join(mobileworkRoot(homeDir, env), "xdg");
  const xdgConfigHome = path.join(xdgRoot, "config");
  return {
    xdgConfigHome,
    xdgDataHome: path.join(xdgRoot, "data"),
    xdgCacheHome: path.join(xdgRoot, "cache"),
    xdgStateHome: path.join(xdgRoot, "state"),
    // 引擎配置目录不再用 `skills-activated` 命名；保留字段名兼容既有调用方。
    opencodeConfigDir: path.join(mobileworkRoot(homeDir, env), MOBILEWORK_ENGINE_CONFIG_DIR_NAME),
  };
}

/**
 * Electron userData directory.
 * Override: MOBILEWORK_ELECTRON_USERDATA (full dir).
 * Default: ~/.mobilework/electron (dev: electron-dev).
 *
 * `options.homeDir`（主进程传 `app.getPath("home")`）优先于 env 推导的 home：
 * 桌面主进程自身落盘必须锚定系统真实 home——env.HOME 只用于父进程向**子进程**
 * 重定向 home（dev 虚拟 home，见 runtime.mjs），若主进程也读它，用户机器上一个
 * 残留的 HOME 环境变量就会把 userData 与 systemHomeDir 派生的数据根劈到两个
 * "home" 下（fix-record 2026-08-20-electron-userdata-home-env-split）。
 */
export function resolveElectronUserDataDir(env = process.env, options = {}) {
  const override = String(env.MOBILEWORK_ELECTRON_USERDATA ?? "").trim();
  if (override) return path.resolve(override);
  const home = String(options.homeDir ?? "").trim() || resolveHome(env);
  const dirName = String(options.dirName ?? "").trim() || resolveMobileworkDirName(env);
  const segment = options.dev ? "electron-dev" : "electron";
  return path.join(home, dirName, segment);
}

export function resolveServerConfigPath(env = process.env) {
  const override = String(env.MOBILEWORK_SERVER_CONFIG ?? "").trim();
  if (override) return path.resolve(override);
  return path.join(mobileworkConfigDir(resolveHome(env), env), "server.json");
}

export function resolveEnvStorePath(env = process.env) {
  const override = String(env.MOBILEWORK_ENV_STORE ?? "").trim();
  if (override) return path.resolve(override);
  return path.join(mobileworkConfigDir(resolveHome(env), env), "env.json");
}

/** Fallback config directory when only a dirname is needed (no explicit server.json path). */
export function resolveMobileworkConfigDirFallback(env = process.env) {
  return mobileworkConfigDir(resolveHome(env), env);
}

function pushMove(moves, label, from, to, kind) {
  moves.push({ label, from, to, kind });
}

function legacyConfigHome(home, platform, env) {
  const fromEnv = String(env.XDG_CONFIG_HOME ?? "").trim();
  if (fromEnv) return fromEnv;
  if (platform === "win32") {
    const appData = String(env.APPDATA ?? "").trim();
    return appData || path.join(home, "AppData", "Roaming");
  }
  return path.join(home, ".config");
}

function legacyDataHome(home, platform, env) {
  const fromEnv = String(env.XDG_DATA_HOME ?? "").trim();
  if (fromEnv) return fromEnv;
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support");
  }
  return path.join(home, ".local", "share");
}

function legacyCacheHome(home, platform, env) {
  const fromEnv = String(env.XDG_CACHE_HOME ?? "").trim();
  if (fromEnv) return fromEnv;
  if (platform === "darwin") {
    return path.join(home, "Library", "Caches");
  }
  return path.join(home, ".cache");
}

function legacyStateHome(home, platform, env) {
  const fromEnv = String(env.XDG_STATE_HOME ?? "").trim();
  if (fromEnv) return fromEnv;
  return path.join(home, ".local", "state");
}

/**
 * Legacy → unified layout moves for `scripts/migrate-mobilework-data.mjs`.
 * Skips no-op pairs where `from === to`.
 */
export function legacyMigrationMoves(homeDir, platform, env = {}) {
  const moves = [];
  const root = mobileworkRoot(homeDir, env);
  const configDir = mobileworkConfigDir(homeDir, env);
  const xdg = mobileworkXdgPaths(homeDir, env);
  const configHome = legacyConfigHome(homeDir, platform, env);
  const dataHome = legacyDataHome(homeDir, platform, env);
  const cacheHome = legacyCacheHome(homeDir, platform, env);
  const stateHome = legacyStateHome(homeDir, platform, env);

  const configFiles = [
    ["server.json", "server.json"],
    ["env.json", "env.json"],
    ["sandbox-mount-allowlist.json", "sandbox-mount-allowlist.json"],
  ];

  if (platform === "win32") {
    const appData = String(env.APPDATA ?? "").trim() || path.join(homeDir, "AppData", "Roaming");
    for (const [name, targetName] of configFiles) {
      pushMove(
        moves,
        `Windows APPDATA mobilework ${name}`,
        path.join(appData, "mobilework", name),
        path.join(configDir, targetName),
        "file",
      );
    }
    pushMove(
      moves,
      "Electron userData (production)",
      path.join(appData, "com.mobilework.app"),
      path.join(root, "electron"),
      "directory",
    );
    pushMove(
      moves,
      "Electron userData (dev)",
      path.join(appData, "com.mobilework.app.dev"),
      path.join(root, "electron-dev"),
      "directory",
    );
    pushMove(
      moves,
      "OpenCode config (APPDATA fallback)",
      path.join(appData, "opencode"),
      xdg.opencodeConfigDir,
      "directory",
    );
  } else if (platform === "darwin") {
    const appSupport = path.join(homeDir, "Library", "Application Support");
    pushMove(
      moves,
      "Electron userData (production)",
      path.join(appSupport, "com.mobilework.app"),
      path.join(root, "electron"),
      "directory",
    );
    pushMove(
      moves,
      "Electron userData (dev)",
      path.join(appSupport, "com.mobilework.app.dev"),
      path.join(root, "electron-dev"),
      "directory",
    );
  } else {
    pushMove(
      moves,
      "Electron userData (production)",
      path.join(configHome, "com.mobilework.app"),
      path.join(root, "electron"),
      "directory",
    );
    pushMove(
      moves,
      "Electron userData (dev)",
      path.join(configHome, "com.mobilework.app.dev"),
      path.join(root, "electron-dev"),
      "directory",
    );
  }

  for (const [name, targetName] of configFiles) {
    pushMove(
      moves,
      `Legacy config mobilework ${name}`,
      path.join(configHome, "mobilework", name),
      path.join(configDir, targetName),
      "file",
    );
  }

  pushMove(
    moves,
    "OpenCode config",
    path.join(configHome, "opencode"),
    xdg.opencodeConfigDir,
    "directory",
  );
  pushMove(
    moves,
    "OpenCode data",
    path.join(dataHome, "opencode"),
    path.join(xdg.xdgDataHome, "opencode"),
    "directory",
  );
  pushMove(
    moves,
    "OpenCode cache",
    path.join(cacheHome, "opencode"),
    path.join(xdg.xdgCacheHome, "opencode"),
    "directory",
  );
  pushMove(
    moves,
    "OpenCode state",
    path.join(stateHome, "opencode"),
    path.join(xdg.xdgStateHome, "opencode"),
    "directory",
  );

  return moves.filter((move) => path.resolve(move.from) !== path.resolve(move.to));
}

/**
 * 旧版本把宿主引擎配置目录放在 `<root>/skills-activated`；v2 改名到
 * `<root>/skills-activated`。启动时 best-effort 迁移（仅当新目录不存在时 rename），
 * 保留全局 agents/tools/插件 seed/发现投影等既有数据。
 *
 * @param {string} root 渠道/账号数据根（例如 `~/cmcc/.mobilework` 或 `…/users/<id>`）
 * @returns {Promise<{ status: "noop" | "moved" | "exists" | "failed", from: string, to: string, diagnostic?: string }>}
 */
export async function migrateLegacyEngineConfigDir(root) {
  const from = path.join(String(root ?? ""), "xdg", "config", "opencode");
  const to = path.join(String(root ?? ""), MOBILEWORK_ENGINE_CONFIG_DIR_NAME);
  if (!root) return { status: "noop", from: "", to: "" };
  try {
    if (!existsSync(from)) return { status: "noop", from, to };
    if (existsSync(to)) return { status: "exists", from, to };
    await mkdir(path.dirname(to), { recursive: true });
    await rename(from, to);
    return { status: "moved", from, to };
  } catch (error) {
    return {
      status: "failed",
      from,
      to,
      diagnostic: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Shared `<root>/xdg/...` layout behind both the shared-root and account-root env maps. */
function xdgProcessEnvForRoot(root) {
  return {
    XDG_CONFIG_HOME: path.join(root, "xdg", "config"),
    XDG_DATA_HOME: path.join(root, "xdg", "data"),
    XDG_CACHE_HOME: path.join(root, "xdg", "cache"),
    XDG_STATE_HOME: path.join(root, "xdg", "state"),
    MOBILE_CODER_CONFIG_DIR: path.join(root, MOBILEWORK_ENGINE_CONFIG_DIR_NAME),
  };
}

export function mobileworkXdgProcessEnv(homeDir = os.homedir(), env = process.env) {
  return xdgProcessEnvForRoot(mobileworkRoot(homeDir, env));
}
