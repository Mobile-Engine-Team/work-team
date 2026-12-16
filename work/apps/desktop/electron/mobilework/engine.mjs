import { findSkillEntry } from "@openwork/mobilework-paths/skill-entry";
// MobileWork skills + connectors engine integration (Phase 3 / 4).
//
// Writes real artifacts the opencode engine consumes:
//   - SKILL.md under ~/.mobilework/skills/<id>/SKILL.md.
//   - MCP server entries merged into the workspace mobilework.jsonc so a
//     connector becomes a live MCP server.

import { existsSync } from "node:fs";
import { mkdir, writeFile, readFile, rm, readdir, cp, mkdtemp, lstat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyEdits, modify, parse as parseJsonc } from "jsonc-parser";
import {
  EXPERT_INSTALL_MARKER_FILE,
  mobileworkExpertPackageDir,
} from "@openwork/mobilework-paths";
import { AUTO_MODEL_ID, AUTO_PROVIDER_ID, AUTO_TARGET_MODEL_ID } from "@openwork/mobilework-paths/constants";
import { ensureMobileworkConfig } from "@openwork/mobilework-paths/config";
import { normalizeMobileWorkExtensionFailure } from "@openwork/types/extension-errors";

import { expertPackageDir, teamPackageDir, skillPackageDir } from "./presets.mjs";
import { upsertProxyProvider, proxyBaseUrl } from "./model-proxy.mjs";
import { modelLimitKey, resolveModelLimit } from "./model-limits.mjs";
import { upsertMcpProxyEntry, removeMcpProxyEntry, isSupportedProtocol } from "./mcp-proxy.mjs";
import { removeMcpServer, resolveWorkspaceIdByPath, upsertMcpServer } from "./mcp-servers.mjs";
import { inspectMyExpertPackage, myExpertPackageDir, readPackageAvatar } from "./my-experts.mjs";
import {
  publishMyExpertPackage,
  syncMyExpertPackage as syncMyExpertProjection,
} from "./expert-projection.mjs";
import { createExpertManagerTransactionService } from "./expert-manager-transaction.mjs";
import {
  readExpertCatalogOrRebuild,
  readExpertPackageManifest,
  upsertExpertCatalogEntry,
} from "./expert-catalog.mjs";
import { syncExpertPackageToStore, unpublishExpertPackageFromStore } from "./expert-global-publish.mjs";
import {
  applyModelProjectionTransaction,
  enqueueModelProjection,
  purgeModelProjections,
  reconcileModelProjection,
  upsertModelProjection,
} from "./model-projection.mjs";
import {
  installSkillDirectory,
  marketSkillSuffixId,
  preflightSkillDirectory,
  removeSharedSkill,
  rewriteSkillFrontmatterName,
  sharedSkillRoot,
  toSkillInstallError,
  toSkillInstallResult,
  validateImportedSkillDirectory,
  validateSkillDirectory,
  writeSharedSkillFile,
} from "./skill-filesystem.mjs";
import { EXPERT_MANAGER_SKILL_ID, internalSystemSkillMutationDenied } from "./system-skill-policy.mjs";
import {
  LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS,
  LEGACY_SKILL_CREATOR_SKILL_ID,
  LEGACY_SKILL_MANAGER_SKILL_ID,
  MOBILEWORK_SKILL_CREATOR_SKILL_ID,
} from "./mobilework-skill-creator-policy.mjs";
import { extractZipToDirectory } from "./zip-extract.mjs";

export { EXPERT_MANAGER_SKILL_ID } from "./system-skill-policy.mjs";
export {
  LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS,
  LEGACY_SKILL_CREATOR_SKILL_ID,
  LEGACY_SKILL_MANAGER_SKILL_ID,
  MOBILEWORK_SKILL_CREATOR_SKILL_ID,
} from "./mobilework-skill-creator-policy.mjs";
const expertManagerEnsures = new Map();
const expertManagerTransactions = createExpertManagerTransactionService();
export const EXPERT_MANAGER_REQUIRED_FILES = Object.freeze([
  "SKILL.md",
  "scripts/cli_contract.py",
  "scripts/create_expert.py",
  "scripts/drift_backup.py",
  "scripts/install_expert.py",
  "scripts/install_state.py",
  "scripts/manager-contract.json",
  "scripts/manager_contract.py",
  "scripts/output_sanitizer.py",
  "scripts/package_contract.py",
  "scripts/package_snapshot.py",
  "scripts/plugin_contract.py",
  "scripts/projection_contract.py",
  "scripts/safe_input.py",
  "scripts/posix_noreplace.py",
  "scripts/secure_transaction.py",
  "scripts/windows_file_ops.py",
  "scripts/workspace_lock.py",
  "references/expert-json-spec.md",
]);
const EXPERT_MANAGER_ERROR_MESSAGES = Object.freeze({
  "package-missing": "专家管理器安装包缺失，请重新安装 MobileWork。",
  "preflight-failed": "专家管理器安装包校验失败，请重新安装 MobileWork。",
  "copy-failed": "专家管理器文件复制失败，请检查磁盘空间和目录权限后重试。",
  "swap-failed": "专家管理器目录替换失败，原版本已保留，请重试。",
  "recovery-failed": "专家管理器恢复失败，旧版本已保留在恢复目录中。",
});

function expertManagerFailure(errorCode, error, recoveryPath) {
  return {
    ok: false,
    errorCode,
    error: EXPERT_MANAGER_ERROR_MESSAGES[errorCode] ?? "专家管理组件准备失败，请重试。",
    ...(recoveryPath ? { recoveryPath } : {}),
    ...(error instanceof Error ? { detail: error.message } : {}),
  };
}

function expertManagerInstallErrorCode(error) {
  const code = error && typeof error === "object" && "code" in error ? error.code : null;
  return typeof code === "string" && Object.hasOwn(EXPERT_MANAGER_ERROR_MESSAGES, code)
    ? code
    : "preflight-failed";
}

function slug(name) {
  return (
    String(name)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || "skill"
  );
}

/** Split content into { front, body } when it opens with a frontmatter block; null when it does not. */
function splitFrontmatter(content) {
  const match = String(content ?? "").match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  return { front: match[1], body: content.slice(match[0].length) };
}

/** Reassemble frontmatter + body (body starts right after the closing delimiter). */
function joinFrontmatter(front, body) {
  return `---\n${front}\n---${body}`;
}

/** Keep frontmatter `name` aligned with the on-disk folder id (kebab-case). */
function patchSkillContentName(content, skillId) {
  const parts = splitFrontmatter(content);
  if (!parts) return content;
  const nameLine = /^name:\s*.+$/m;
  const patchedFront = nameLine.test(parts.front)
    ? parts.front.replace(nameLine, `name: ${skillId}`)
    : `name: ${skillId}\n${parts.front}`;
  return joinFrontmatter(patchedFront, parts.body);
}

/**
 * Create a SKILL.md from a preset id + display metadata.
 *
 * @returns {Promise<{ ok: true, path: string, id: string, error?: undefined } | import("./skill-filesystem.mjs").SkillOperationFailure | { ok: false, error: string, id?: undefined, path?: undefined }>}
 */
export async function createSkill(projectDir, { id, name, description, allowedTools }, options = {}) {
  if (!projectDir) return { ok: false, error: "缺少工作目录" };
  const skillId = slug(id || name);
  const denied = internalSystemSkillMutationDenied(skillId);
  if (denied) return denied;
  const displayName = String(name || skillId).trim() || skillId;
  const tools = Array.isArray(allowedTools) && allowedTools.length ? allowedTools.join(", ") : "write, edit";
  const md = `---
name: ${skillId}
description: ${description || displayName}
allowed-tools: ${tools}
---

# ${displayName}

${description || ""}

## 使用说明

当用户需要「${displayName}」相关能力时调用本技能。
`;
  const file = path.join(sharedSkillRoot(), skillId, "SKILL.md");
  const result = await writeSharedSkillFile(file, md, options);
  return result.ok === true ? { ...result, id: skillId } : result;
}

/** Replace existing `key:` lines inside the frontmatter block only; the body and keys not listed stay verbatim. */
function patchFrontmatterFields(content, fields) {
  const parts = splitFrontmatter(content);
  if (!parts) return content;
  let front = parts.front;
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const linePattern = new RegExp(`^${key}:\\s*.*$`, "m");
    if (!linePattern.test(front)) continue;
    // Frontmatter values are single-line: collapse newlines so a multi-line
    // description cannot inject stray top-level YAML keys into the block.
    const line = String(value).replace(/\r?\n+/g, " ").trim();
    front = front.replace(linePattern, () => `${key}: ${line}`);
  }
  return joinFrontmatter(front, parts.body);
}

/**
 * Patch editable metadata of an existing shared SKILL.md in place.
 *
 * Editing must never regenerate the file: the body (usage notes, command
 * blocks) and every frontmatter key not listed here (e.g. custom `metadata`)
 * are preserved verbatim. `allowed-tools` is replaced only when the line
 * already exists and the caller supplied a non-empty list — editing never
 * injects the create-time "write, edit" default.
 */
/**
 * @param {string} projectDir
 * @param {{ id: string, description: string, allowedTools?: string[] }} input
 * @param {{ overwrite?: boolean }} [options]
 */
export async function updateSkillMetadata(projectDir, { id, description, allowedTools }, options = {}) {
  if (!projectDir) return { ok: false, error: "缺少工作目录" };
  const skillId = slug(id);
  const denied = internalSystemSkillMutationDenied(skillId);
  if (denied) return denied;
  const file = path.join(sharedSkillRoot(), skillId, "SKILL.md");
  let current;
  try {
    current = await readFile(file, "utf8");
  } catch {
    return normalizeMobileWorkExtensionFailure({
      ok: false,
      errorCode: "skill_not_found",
      id: skillId,
      error: `Skill not found: ${skillId}`,
    });
  }
  const patched = patchFrontmatterFields(current, {
    description,
    ...(Array.isArray(allowedTools) && allowedTools.length ? { "allowed-tools": allowedTools.join(", ") } : {}),
  });
  if (patched === current) return { ok: true, path: file, id: skillId };
  const result = await writeSharedSkillFile(file, patched, { ...options, overwrite: true });
  return result.ok === true ? { ...result, id: skillId } : result;
}

export async function listSkillFiles(projectDir) {
  if (!projectDir) return [];
  try {
    const entries = await readdir(sharedSkillRoot(), { withFileTypes: true });
    // 点目录是安装暂存/历史残件，不是技能包（技能发现 listSkillPackages 同样跳过）。
    return entries
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Write a complete, pre-authored SKILL.md (preset skill) into the workspace.
 *
 * @returns {Promise<{ ok: true, path: string, id: string, error?: undefined } | import("./skill-filesystem.mjs").SkillOperationFailure | { ok: false, error: string, id?: undefined, path?: undefined }>}
 */
export async function writeSkillFile(projectDir, id, content, options = {}) {
  if (!projectDir) return { ok: false, error: "缺少工作目录" };
  if (!content) return { ok: false, error: "缺少技能内容" };
  const skillId = slug(id);
  const denied = internalSystemSkillMutationDenied(skillId);
  if (denied) return denied;
  const patched = patchSkillContentName(content, skillId);
  const file = path.join(sharedSkillRoot(), skillId, "SKILL.md");
  const result = await writeSharedSkillFile(file, patched.endsWith("\n") ? patched : `${patched}\n`, options);
  return result.ok === true ? { ...result, id: skillId } : result;
}

export async function removeSkill(projectDir, id) {
  if (!projectDir) return { ok: false, error: "缺少工作目录" };
  const skillId = slug(id);
  const dir = path.join(sharedSkillRoot(), skillId);
  await removeSharedSkill(dir);
  return { ok: true };
}

/**
 * Install a bundled multi-file skill package into the shared user directory.
 *
 * @returns {Promise<import("./skill-filesystem.mjs").SkillInstallPublicResult | { ok: false, errorCode: string, error: string, id?: string, action?: undefined }>}
 */
export async function installSkillPackage(projectDir, id, options = {}) {
  if (!projectDir) {
    return { ok: false, errorCode: "io_error", error: "缺少工作目录" };
  }
  const safe = slug(id);
  const denied = internalSystemSkillMutationDenied(safe);
  if (denied) {
    return { ok: false, errorCode: "skill_locked", id: safe, error: denied.error };
  }
  const src = skillPackageDir(id);
  if (!src) {
    return {
      ok: false,
      errorCode: "invalid_skill",
      id: safe,
      error: "技能内置包缺失，请重新安装 MobileWork。",
    };
  }
  const dst = path.join(sharedSkillRoot(), safe);
  try {
    const result = await installSkillDirectory(src, dst, options);
    return toSkillInstallResult(safe, result);
  } catch (error) {
    return toSkillInstallError(error, safe);
  }
}

/**
 * Inspect a user-manageable bundled skill without modifying the installed copy.
 * `valid` means the existing directory is a loadable skill; `aligned` means it
 * is byte-for-byte equal to the bundled package.
 */
export async function inspectSkillPackage(projectDir, id) {
  if (!projectDir) return { ok: false, errorCode: "io_error", error: "缺少工作目录" };
  const safe = slug(id);
  const denied = internalSystemSkillMutationDenied(safe);
  if (denied) {
    return { ok: false, errorCode: "skill_locked", id: safe, error: denied.error };
  }
  const src = skillPackageDir(id);
  if (!src) {
    return {
      ok: false,
      errorCode: "invalid_skill",
      id: safe,
      error: "技能内置包缺失，请重新安装 MobileWork。",
    };
  }
  const dst = path.join(sharedSkillRoot(), safe);
  if (!existsSync(dst)) {
    return { ok: true, id: safe, installed: false, valid: false, aligned: false };
  }
  try {
    const info = await lstat(dst);
    if (!info.isDirectory()) {
      return { ok: true, id: safe, installed: true, valid: false, aligned: false };
    }
    await validateImportedSkillDirectory(dst, safe);
    const plan = await preflightSkillDirectory(src, dst);
    return {
      ok: true,
      id: safe,
      installed: true,
      valid: true,
      aligned: plan.ok && plan.action === "skip",
    };
  } catch {
    return { ok: true, id: safe, installed: true, valid: false, aligned: false };
  }
}

async function inspectInstalledSkillDirectory(id, bundledId = id) {
  const bundled = skillPackageDir(bundledId);
  if (!bundled) {
    return {
      installed: false,
      valid: false,
      aligned: false,
      errorCode: "package-missing",
    };
  }
  const destination = path.join(sharedSkillRoot(), id);
  if (!existsSync(destination)) {
    return { installed: false, valid: false, aligned: false };
  }
  try {
    const info = await lstat(destination);
    if (!info.isDirectory()) {
      return { installed: true, valid: false, aligned: false };
    }
    await validateImportedSkillDirectory(destination, id);
    const plan = await preflightSkillDirectory(bundled, destination);
    return {
      installed: true,
      valid: true,
      aligned: plan.ok && plan.action === "skip",
    };
  } catch {
    return { installed: true, valid: false, aligned: false };
  }
}

export async function inspectMobileWorkSkillCreatorMigration() {
  try {
    const [canonical, previousCanonical, originalLegacy] = await Promise.all([
      inspectInstalledSkillDirectory(MOBILEWORK_SKILL_CREATOR_SKILL_ID),
      inspectInstalledSkillDirectory(
        LEGACY_SKILL_MANAGER_SKILL_ID,
        LEGACY_SKILL_MANAGER_SKILL_ID,
      ),
      inspectInstalledSkillDirectory(
        LEGACY_SKILL_CREATOR_SKILL_ID,
        LEGACY_SKILL_CREATOR_SKILL_ID,
      ),
    ]);
    const legacyId = previousCanonical.installed
      ? LEGACY_SKILL_MANAGER_SKILL_ID
      : originalLegacy.installed
        ? LEGACY_SKILL_CREATOR_SKILL_ID
        : undefined;
    const legacy = legacyId === LEGACY_SKILL_MANAGER_SKILL_ID
      ? previousCanonical
      : originalLegacy;
    const state = canonical.installed
      ? legacy.installed
        ? "both"
        : "canonical-only"
      : legacy.installed
        ? legacy.valid
          ? legacy.aligned
            ? "legacy-aligned"
            : "legacy-modified"
          : "legacy-invalid"
        : "none";
    return {
      ok: true,
      state,
      canonical,
      legacy,
      legacyId,
      previousCanonical,
      originalLegacy,
    };
  } catch (error) {
    return {
      ok: false,
      state: "inspection-failed",
      error: error instanceof Error ? error.message : "MobileWork 技能创建器迁移检查失败。",
    };
  }
}

async function rewriteLegacyMobileWorkSkillCreatorFiles(root, current = root) {
  const entries = await readdir(current, { withFileTypes: true });
  for (const entry of entries) {
    const target = path.join(current, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`技能目录不能包含符号链接：${path.relative(root, target)}`);
    }
    if (entry.isDirectory()) {
      await rewriteLegacyMobileWorkSkillCreatorFiles(root, target);
      continue;
    }
    if (!entry.isFile()) continue;
    const bytes = await readFile(target);
    if (bytes.includes(0)) continue;
    const content = bytes.toString("utf8");
    const rewritten = [...LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS]
      .reverse()
      .reduce(
        (value, legacyId) => value.replaceAll(legacyId, MOBILEWORK_SKILL_CREATOR_SKILL_ID),
        content,
      )
      .replaceAll("MobileWork 技能管理器", "MobileWork 技能创建器")
      .replace(/(?<!MobileWork )技能创建器/g, "MobileWork 技能创建器")
      .replace(/(?<!MobileWork )技能管理器/g, "MobileWork 技能创建器");
    if (rewritten !== content) await writeFile(target, rewritten, "utf8");
  }
}

async function installBundledMobileWorkSkillCreator(options = {}) {
  const source = skillPackageDir(MOBILEWORK_SKILL_CREATOR_SKILL_ID);
  if (!source) {
    return {
      ok: false,
      id: MOBILEWORK_SKILL_CREATOR_SKILL_ID,
      errorCode: "invalid_skill",
      error: "MobileWork 技能创建器内置包缺失，请重新安装 MobileWork。",
    };
  }
  const destination = path.join(sharedSkillRoot(), MOBILEWORK_SKILL_CREATOR_SKILL_ID);
  try {
    const result = await installSkillDirectory(source, destination, options);
    return toSkillInstallResult(MOBILEWORK_SKILL_CREATOR_SKILL_ID, result);
  } catch (error) {
    return toSkillInstallError(error, MOBILEWORK_SKILL_CREATOR_SKILL_ID);
  }
}

export async function migrateLegacyMobileWorkSkillCreator(mode = "bundled") {
  if (mode === "bundled") {
    return installBundledMobileWorkSkillCreator({ overwrite: true });
  }
  if (mode !== "existing") {
    return {
      ok: false,
      id: MOBILEWORK_SKILL_CREATOR_SKILL_ID,
      errorCode: "invalid_skill",
      error: "未知的 MobileWork 技能创建器迁移方式。",
    };
  }

  const migration = await inspectMobileWorkSkillCreatorMigration();
  const legacyId = migration.legacyId;
  const inspection = migration.legacy;
  const legacy = legacyId ? path.join(sharedSkillRoot(), legacyId) : "";
  if (!migration.ok || !inspection?.installed || !inspection.valid) {
    return {
      ok: false,
      id: MOBILEWORK_SKILL_CREATOR_SKILL_ID,
      errorCode: "invalid_skill",
      error: `旧版 ${legacyId ?? "技能创建器"} 不完整，无法迁移现有版本。`,
    };
  }

  let staging;
  try {
    staging = await mkdtemp(path.join(os.tmpdir(), "mobilework-skill-creator-migration-"));
    const source = path.join(staging, MOBILEWORK_SKILL_CREATOR_SKILL_ID);
    await cp(legacy, source, { recursive: true });
    await rewriteLegacyMobileWorkSkillCreatorFiles(source);
    await validateImportedSkillDirectory(source, MOBILEWORK_SKILL_CREATOR_SKILL_ID);
    const destination = path.join(sharedSkillRoot(), MOBILEWORK_SKILL_CREATOR_SKILL_ID);
    const result = await installSkillDirectory(source, destination, { overwrite: true });
    return toSkillInstallResult(MOBILEWORK_SKILL_CREATOR_SKILL_ID, result);
  } catch (error) {
    return toSkillInstallError(error, MOBILEWORK_SKILL_CREATOR_SKILL_ID);
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function migrateMobileWorkSkillCreatorAtStartup() {
  const inspection = await inspectMobileWorkSkillCreatorMigration();
  if (!inspection.ok) return inspection;
  if (inspection.canonical.installed) {
    if (!inspection.canonical.valid) {
      return {
        ok: true,
        state: inspection.state,
        action: "needs-canonical-repair",
      };
    }
    if (inspection.canonical.aligned) {
      return {
        ok: true,
        state: inspection.state,
        action: inspection.legacy.installed ? "canonical-preferred" : "unchanged",
      };
    }
  }
  if (!inspection.canonical.installed && inspection.legacy.installed && inspection.state === "legacy-modified") {
    return { ok: true, state: inspection.state, action: "needs-user-choice" };
  }
  const migrated = await installBundledMobileWorkSkillCreator({ overwrite: inspection.canonical.installed });
  if (!migrated.ok) {
    return {
      ...migrated,
      state: inspection.state,
      action: "migration-failed",
    };
  }
  return {
    ok: true,
    state: inspection.state,
    action: "installed-canonical",
  };
}

/**
 * Install or repair MobileWork's bundled expert-manager skill on demand.
 * The operation is workspace-independent and does not accept a caller-provided id.
 */
async function performExpertManagerEnsure(options) {
  const src = skillPackageDir(EXPERT_MANAGER_SKILL_ID);
  if (!src) return expertManagerFailure("package-missing");
  const dst = path.join(sharedSkillRoot(), EXPERT_MANAGER_SKILL_ID);
  try {
    // No forceReplace: reuse the byte-for-byte comparison so an already-aligned
    // install is a no-op ("skip") instead of a full staging copy + atomic swap
    // on every expert operation and every desktop boot. Version upgrades still
    // differ from the bundled preset and fall through to a real "replace".
    const result = await installSkillDirectory(src, dst, {
      ...options,
      overwrite: true,
      requiredFiles: EXPERT_MANAGER_REQUIRED_FILES,
    });
    if (!result.ok) return expertManagerFailure("preflight-failed");
    const action = result.action === "install"
      ? "installed"
      : result.action === "skip"
        ? "unchanged"
        : "replaced";
    return { ok: true, id: EXPERT_MANAGER_SKILL_ID, path: dst, action };
  } catch (error) {
    const errorCode = expertManagerInstallErrorCode(error);
    const recoveryPath = error && typeof error === "object" && "recoveryPath" in error
      ? String(error.recoveryPath)
      : undefined;
    return expertManagerFailure(errorCode, error, recoveryPath);
  }
}

export async function inspectExpertManagerSkill(options = {}) {
  const src = skillPackageDir(EXPERT_MANAGER_SKILL_ID);
  if (!src) return expertManagerFailure("package-missing");
  const dst = path.join(sharedSkillRoot(), EXPERT_MANAGER_SKILL_ID);
  try {
    await validateSkillDirectory(src, EXPERT_MANAGER_REQUIRED_FILES);
    const plan = await preflightSkillDirectory(src, dst, { ...options, overwrite: true });
    if (!plan.ok) {
      return {
        ok: true,
        id: EXPERT_MANAGER_SKILL_ID,
        path: dst,
        installed: true,
        healthy: false,
        errorCode: "preflight-failed",
      };
    }
    return {
      ok: true,
      id: EXPERT_MANAGER_SKILL_ID,
      path: dst,
      installed: plan.action !== "install",
      healthy: plan.action === "skip",
    };
  } catch (error) {
    return expertManagerFailure(expertManagerInstallErrorCode(error), error);
  }
}

export function ensureExpertManagerSkill(options = {}) {
  const root = sharedSkillRoot();
  const existing = expertManagerEnsures.get(root);
  if (existing) return existing;
  const pending = performExpertManagerEnsure(options).finally(() => {
    if (expertManagerEnsures.get(root) === pending) expertManagerEnsures.delete(root);
  });
  expertManagerEnsures.set(root, pending);
  return pending;
}

/**
 * Install a user-level multi-file skill package into the shared user directory. Looks first
 * in the local user skill dirs (~/.agents/skills/<id>), then falls back to the
 * bundled preset (resources/presets/skills/<id>) so the expert-manager
 * entrypoint works out of the box without the user pre-seeding the skill.
 *
 * @returns {Promise<{ ok: true, path: string, action: string, id: string, error?: undefined } | import("./skill-filesystem.mjs").SkillOperationFailure | { ok: false, error: string, id?: undefined, path?: undefined, action?: undefined }>}
 */
export async function installUserSkillPackage(projectDir, id, options = {}) {
  if (!projectDir) return { ok: false, error: "缺少工作目录" };
  const safe = slug(id);
  const denied = internalSystemSkillMutationDenied(safe);
  if (denied) return denied;
  const candidateRoots = [
    options.sourceRoot,
    process.env.MOBILEWORK_USER_SKILLS_DIR,
  ].filter(Boolean);
  const src =
    candidateRoots.map((root) => path.join(root, safe)).find((candidate) => existsSync(candidate)) ??
    skillPackageDir(safe);
  if (!src) {
    const searched = [...candidateRoots.map((root) => path.join(root, safe)), `预置包 skills/${safe}`].join(", ");
    return { ok: false, error: `未找到本机技能包：${searched}` };
  }
  const dst = path.join(sharedSkillRoot(), safe);
  const result = await installSkillDirectory(src, dst, options);
  return result.ok === true ? { ...result, id: safe } : result;
}

/**
 * Resolve the directory that contains SKILL.md inside an extracted skill zip.
 * Supports flat packages and a single top-level skill folder.
 * @param {string} extractDir
 * @param {string} [preferredId]
 */
async function resolveSkillPackageRoot(extractDir, preferredId) {
  if (await findSkillEntry(extractDir)) return extractDir;

  const preferred = String(preferredId ?? "").trim();
  const entries = await readdir(extractDir, { withFileTypes: true });
  const skillDirs = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(extractDir, entry.name);
    if (await findSkillEntry(candidate)) skillDirs.push(candidate);
    const nested = path.join(candidate, ".opencode", "skills");
    if (existsSync(nested)) {
      const nestedEntries = await readdir(nested, { withFileTypes: true });
      for (const nestedEntry of nestedEntries) {
        if (!nestedEntry.isDirectory()) continue;
        const nestedCandidate = path.join(nested, nestedEntry.name);
        if (await findSkillEntry(nestedCandidate)) skillDirs.push(nestedCandidate);
      }
    }
  }

  if (skillDirs.length === 0) return null;
  if (preferred) {
    const matched = skillDirs.find((dir) => path.basename(dir) === preferred);
    if (matched) return matched;
  }
  if (skillDirs.length === 1) return skillDirs[0];
  return null;
}

/**
 * Install a multi-file skill package from zip bytes returned by the asset
 * platform install-package API into ~/.mobilework/skills/<id>/.
 */
export async function installSkillZipPackage(projectDir, zipBytes, options = {}) {
  if (!projectDir) return { ok: false, errorCode: "io_error", error: "缺少工作目录" };
  if (!zipBytes || !(zipBytes.byteLength > 0 || zipBytes.length > 0)) {
    return { ok: false, errorCode: "invalid_zip", error: "缺少技能安装包数据" };
  }

  const requestedId = options.id ? String(options.id).trim() : undefined;
  let staging;
  try {
    staging = await mkdtemp(path.join(os.tmpdir(), "mobilework-skill-zip-"));
  } catch (error) {
    return toSkillInstallError(error, requestedId);
  }
  let extracted = false;
  try {
    await extractZipToDirectory(zipBytes, staging);
    extracted = true;
    const source = await resolveSkillPackageRoot(staging, options.id);
    if (!source) {
      return {
        ok: false,
        errorCode: "invalid_skill",
        ...(requestedId ? { id: requestedId } : {}),
        error: "安装包中未找到 SKILL.md",
      };
    }
    // ZIP wrapper names are transport metadata (for example a display name,
    // normalized asset name, or versioned archive filename). Only an explicit
    // caller id participates in the strict identity check; otherwise the
    // validated SKILL.md frontmatter is the canonical installed id.
    const { id: skillId } = await validateImportedSkillDirectory(source, requestedId);
    const denied = internalSystemSkillMutationDenied(skillId);
    if (denied) {
      return {
        ok: false,
        errorCode: "invalid_skill",
        id: skillId,
        error: denied.error,
      };
    }
    const destination = path.join(sharedSkillRoot(), skillId);
    // 市场安装与本地同名技能共存：调用方显式携带 marketMarker 即声明「按副本安装」，
    // 改写包内 SKILL.md name 为 `skillId-<hash8>`（hash8 = assetId 的 SHA-256 前 8 位）
    // 并落到后缀目录。后缀目录归市场流程所有：同内容幂等 skip，版本更新 replace 覆盖，
    // 原目录连碰都不碰。不能依赖 skill_already_exists 触发：用户上架后从市场装回内容
    // 一致时预检判幂等 skip，冲突根本不会出现。
    if (options.marketMarker) {
      const suffixId = marketSkillSuffixId(skillId, options.marketMarker);
      await rewriteSkillFrontmatterName(source, suffixId);
      await validateImportedSkillDirectory(source, suffixId);
      const suffixResult = await installSkillDirectory(
        source,
        path.join(sharedSkillRoot(), suffixId),
        { ...options, overwrite: true },
      );
      return toSkillInstallResult(suffixId, suffixResult);
    }
    const result = await installSkillDirectory(source, destination, options);
    return toSkillInstallResult(skillId, result);
  } catch (error) {
    if (!extracted) {
      return {
        ok: false,
        errorCode: "invalid_zip",
        ...(requestedId ? { id: requestedId } : {}),
        error: "技能安装包无效或无法解析。",
      };
    }
    return toSkillInstallError(error, requestedId);
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Asset-platform experts/teams → unified store (~/.mobilework/experts/installed)
//
// 资产 zip 不再投影进工作区：包目录是唯一真相源，agents 以 copy 发布到全局池
// （<opencodeConfigDir>/agents/），派生索引（.catalog-cache.json）记录身份与发布
// 产物，全局 config.json 顶层 permission.subagent 写委派 deny 基线。
// 见 docs/prd/unified-expert-store-global-agents.md §5/§6/§7。
// ---------------------------------------------------------------------------

function presetIsRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

// 与 my-experts.mjs 的 SLUG_RE 一致：包目录名全库统一口径。
const EXPERT_PACKAGE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** 规范化 slug 候选（presetSourceId / assetName / assetId）：合法则用，不合法返回空。 */
function normalizeAssetSlugHint(value) {
  if (typeof value !== "string") return "";
  const normalized = value.trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return EXPERT_PACKAGE_SLUG_RE.test(normalized) ? normalized : "";
}

function manifestRoleId(role) {
  if (!presetIsRecord(role)) return "";
  const id = typeof role.id === "string" && role.id.trim()
    ? role.id.trim()
    : typeof role.agent_id === "string" ? role.agent_id.trim() : "";
  return id;
}

/**
 * 让暂存目录里的包满足 catalog 的 manifest 口径（expert.json.slug 必须等于目录名，
 * 且能解析出 type / primaryAgentId）。老包没有 slug 或整个 expert.json 缺失时，从
 * opencode.json 的 agent 段与 agents/*.md 推导补齐——只补缺失字段，不改已有字段。
 */
/**
 * @returns {Promise<{ ok: true, error?: undefined } | { ok: false, error: string }>}
 */
async function normalizeAssetPackageManifest(source, slug, manifestJson, options) {
  const agentsDir = path.join(source, ".opencode", "agents");
  let agentIds = [];
  try {
    for (const entry of await readdir(agentsDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".md")) agentIds.push(entry.name.slice(0, -3));
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  agentIds.sort();
  if (agentIds.length === 0) {
    return { ok: false, error: "专家安装包缺少 Agent 文件。" };
  }

  // primary：opencode.json agent 段里 mode=primary 的第一个；缺省取第一个 .md。
  let primaryAgentId = "";
  const pkgConfigRaw = await readFileSafe(path.join(source, "opencode.json"));
  if (pkgConfigRaw) {
    let pkgConfig = null;
    try {
      pkgConfig = JSON.parse(pkgConfigRaw);
    } catch {
      return { ok: false, error: "专家安装包 opencode.json 解析失败。" };
    }
    if (presetIsRecord(pkgConfig) && presetIsRecord(pkgConfig.agent)) {
      for (const [agentId, definition] of Object.entries(pkgConfig.agent)) {
        if (presetIsRecord(definition) && definition.mode === "primary" && agentIds.includes(agentId)) {
          primaryAgentId = agentId;
          break;
        }
      }
    }
  }
  if (!primaryAgentId) primaryAgentId = agentIds[0];

  let dirty = !presetIsRecord(manifestJson);
  const manifest = dirty ? {} : { ...manifestJson };
  if (manifest.slug !== slug) {
    manifest.slug = slug;
    dirty = true;
  }
  if (manifest.type !== "team" && manifest.type !== "expert") {
    manifest.type = agentIds.length > 1 ? "team" : "expert";
    dirty = true;
  }
  if (typeof manifest.name !== "string" || !manifest.name.trim()) {
    manifest.name = (typeof options?.assetName === "string" && options.assetName.trim()) || slug;
    dirty = true;
  }
  const subagentIds = agentIds.filter((agentId) => agentId !== primaryAgentId);
  if (manifest.type === "team") {
    if (!manifestRoleId(manifest.primary_agent) && !manifestRoleId(manifest.agent)) {
      manifest.primary_agent = { id: primaryAgentId };
      dirty = true;
    }
    if (!Array.isArray(manifest.subagents)) {
      manifest.subagents = subagentIds.map((id) => ({ id }));
      dirty = true;
    }
  } else if (!manifestRoleId(manifest.agent) && !manifestRoleId(manifest.primary_agent)) {
    manifest.agent = { id: primaryAgentId };
    dirty = true;
  }
  if (dirty) {
    await writeFile(path.join(source, "expert.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  }
  return { ok: true };
}

/**
 * 按 assetId 在索引里找已安装条目（索引是派生物，读取失败时由调用方重建）。
 * 除 `installed`（市场安装）外也认 `personal`：上架成功的「我的专家」会把资产
 * assetId 绑到自己的条目上（bindPersonalExpertAssetId），市场召唤据此复用本地源，
 * 不再安装成第二条同 agentId 的 installed 条目（否则全局池冲突自撞）。
 */
function findInstalledEntryByAssetId(catalog, assetId) {
  for (const entry of Object.values(catalog?.entries ?? {})) {
    const installedLike = entry?.kind === "installed" || entry?.kind === "personal";
    if (installedLike && entry?.assetId === assetId) return entry;
  }
  return null;
}

/**
 * 云包接管同名 preset 槽位（builtin-preset-dynamic-update PRD §6.0「后写者胜」，
 * 云更新方向）。preset 与 installed 两种 kind 共享扁平 agent 池：同名 slug 的
 * preset 登记副本还在时，云安装会被 agent-id 冲突校验拒绝——而「eager 预置先装
 * 内置包、发送时再云更新」是状态 B 的常态时序。接管 = 删 preset 包目录 + 回收
 * 其池文件与索引条目；目录与条目都不存在时无需接管（幂等，容索引漂移）。
 *
 * @param {string} slug
 * @returns {Promise<{ ok: true, takenOver?: boolean, error?: undefined } | { ok: false, error: string }>}
 */
async function takeoverPresetSlotForAssetPackage(slug) {
  const presetDir = mobileworkExpertPackageDir("preset", slug);
  let catalog;
  try {
    catalog = await readExpertCatalogOrRebuild();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `专家索引读取失败：${message}` };
  }
  const hasEntry = `preset:${slug}` in (catalog?.entries ?? {});
  if (!hasEntry && !existsSync(presetDir)) return { ok: true };
  try {
    await rm(presetDir, { recursive: true, force: true });
    await unpublishExpertPackageFromStore({ kind: "preset", slug });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `内置专家包槽位回收失败：${message}` };
  }
  return { ok: true, takenOver: true };
}

/**
 * 「是否已安装」改读派生索引：按 assetId 命中 installed 条目且版本一致即已装。
 * 索引缺失/损坏时从磁盘全量重建（PRD §5.3：索引可删、可自愈）。
 * 统一存储是用户级目录，与工作区无关——签名不含 projectDir（PRD §12 通道收敛）。
 */
export async function inspectPresetAssetInstallation(assetId, packageVersion) {
  const normalizedAssetId = typeof assetId === "string" ? assetId.trim() : "";
  const normalizedVersion = typeof packageVersion === "string" ? packageVersion.trim() : "";
  if (!normalizedAssetId || !normalizedVersion) {
    return { ok: true, installed: false, reason: "identity-missing" };
  }
  let catalog;
  try {
    catalog = await readExpertCatalogOrRebuild();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, installed: false, reason: "catalog-read-failed", error: `专家索引读取失败：${message}` };
  }
  const entry = findInstalledEntryByAssetId(catalog, normalizedAssetId);
  if (!entry) return { ok: true, installed: false, reason: "catalog-entry-missing" };
  // 个人专家（我的专家）与资产同源：绑定 assetId 后即视为已安装，不比较云端版本——
  // 本地源包就是真相源，市场召唤直接复用，避免与 personal 槽位自撞。
  if (entry.kind === "personal") {
    return { ok: true, installed: true, primaryAgentId: entry.primaryAgentId };
  }
  if (entry.packageVersion !== normalizedVersion) {
    return { ok: true, installed: false, reason: "version-mismatch" };
  }
  return { ok: true, installed: true, primaryAgentId: entry.primaryAgentId };
}

/**
 * 把资产平台 assetId 回写到「我的专家」的 personal 条目：上架成功后调用，使市场
 * 召唤同一专家时按 assetId 命中并直接复用本地源，而不是下载安装成另一条 installed
 * 条目（两条目同 agentId 会被全局池冲突校验拒绝）。
 *
 * 已知残留（刻意不处理）：绑定只落在派生索引上，索引损坏重建时 assetId 不继承
 * （buildExpertCatalogFromDisk 不传 previous），届时市场召唤会退回安装路径。
 *
 * @param {string} slug
 * @param {string} assetId
 * @returns {Promise<{ ok: true, primaryAgentId: string } | { ok: false, errorCode: string, error: string }>}
 */
export async function bindPersonalExpertAssetId(slug, assetId) {
  const normalizedSlug = typeof slug === "string" ? slug.trim() : "";
  const normalizedAssetId = typeof assetId === "string" ? assetId.trim() : "";
  if (!normalizedSlug || !normalizedAssetId) {
    return { ok: false, errorCode: "invalid-catalog-id", error: "缺少专家 slug 或资产 assetId。" };
  }
  const packageDir = myExpertPackageDir(normalizedSlug);
  if (!packageDir) {
    return { ok: false, errorCode: "not-found", error: `未找到我的专家包：${normalizedSlug}` };
  }
  const entry = await upsertExpertCatalogEntry({
    kind: "personal",
    slug: normalizedSlug,
    packageDir,
    assetId: normalizedAssetId,
  });
  if (!entry) {
    return { ok: false, errorCode: "sync-failed", error: "专家索引写入失败。" };
  }
  return { ok: true, primaryAgentId: entry.primaryAgentId };
}

/**
 * 安装结果终检：索引在安装时已写入，这里只校验「索引条目与安装身份、运行态
 * primary Agent 三方一致」，不再回写任何账本。全局存储与工作区无关——
 * 签名不含 projectDir（PRD §12 通道收敛）。
 */
/**
 * 读取专家包头像（渲染层无文件系统权限，浮层按需经此取包目录头像）。
 * kind 为 personal/installed/preset；找不到或读不到一律返回空串。
 */
export async function readExpertAvatar(kind, slug) {
  try {
    const normalizedKind = typeof kind === "string" ? kind.trim() : "";
    const normalizedSlug = typeof slug === "string" ? slug.trim() : "";
    const validKind =
      normalizedKind === "personal" || normalizedKind === "installed" || normalizedKind === "preset";
    if (!validKind || !normalizedSlug) return { ok: true, avatarSrc: "" };
    const packageDir = normalizedKind === "personal"
      ? myExpertPackageDir(normalizedSlug)
      : mobileworkExpertPackageDir(normalizedKind, normalizedSlug);
    if (!packageDir || !existsSync(packageDir)) return { ok: true, avatarSrc: "" };
    const avatarSrc = await readPackageAvatar(packageDir);
    return { ok: true, avatarSrc };
  } catch {
    return { ok: true, avatarSrc: "" };
  }
}

export async function finalizePresetAssetInstallation(identity, runtimePrimaryAgentId) {
  const assetId = typeof identity?.assetId === "string" ? identity.assetId.trim() : "";
  const packageVersion = typeof identity?.packageVersion === "string" ? identity.packageVersion.trim() : "";
  const primaryAgentId = typeof identity?.primaryAgentId === "string" ? identity.primaryAgentId.trim() : "";
  const verifiedPrimaryAgentId = typeof runtimePrimaryAgentId === "string" ? runtimePrimaryAgentId.trim() : "";
  if (!assetId || !packageVersion || !primaryAgentId || verifiedPrimaryAgentId !== primaryAgentId) {
    return { ok: false, installed: false, error: "专家安装身份与运行态 Agent 不一致。" };
  }
  let catalog;
  try {
    catalog = await readExpertCatalogOrRebuild();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, installed: false, error: `专家索引读取失败：${message}` };
  }
  const entry = findInstalledEntryByAssetId(catalog, assetId);
  if (!entry || entry.packageVersion !== packageVersion || entry.primaryAgentId !== primaryAgentId) {
    return { ok: false, installed: false, error: "专家安装索引与安装结果不一致。" };
  }
  return { ok: true, installed: true, primaryAgentId: entry.primaryAgentId };
}

function isMyExpertsSource(source) {
  return source === "my-experts";
}

/**
 * preset 来源的安装 = copy 到 `experts/preset/<slug>/`（登记副本）后走统一发布。
 * 每次召唤都重新 copy：应用升级后 preset 内容随之刷新；内容未变时 sync 返回
 * "unchanged"。my-experts 来源走 personal 发布（expert-projection.mjs）。
 * projectDir 仅为 IPC 兼容保留，安装本身不再触碰工作区。
 *
 * 包内技能同样以预置包为权威：shared 目录已有同名技能时内容相同 skip、内容不同
 * 以包内容原子替换（overwrite: true，与资产包安装路径同一语义）。若沿用调用方
 * 默认的 overwrite=false，任何内容漂移（应用升级改包、资产安装覆写过同名技能）
 * 都会让该预置入口永久召唤失败且 UI 无覆盖入口可解。
 *
 * @returns {Promise<{ ok: true, primaryAgentId: string, error?: undefined } | { ok: false, error: string, primaryAgentId?: undefined }>}
 */
async function installExpertPackageFromSource(projectDir, slug, packageType, source, options) {
  if (!projectDir) return { ok: false, error: "缺少工作目录" };
  if (!EXPERT_PACKAGE_SLUG_RE.test(String(slug ?? "").trim())) {
    return { ok: false, error: `专家包标识无效：${slug}` };
  }
  if (isMyExpertsSource(source)) {
    return publishMyExpertPackage(slug);
  }
  const skillInstallOptions = { ...options, overwrite: true };

  const src = packageType === "team" ? teamPackageDir(slug) : expertPackageDir(slug);
  const label = packageType === "team" ? "专家团预置包" : "专家预置包";
  if (!src) return { ok: false, error: `未找到${label}：${slug}` };

  const dest = mobileworkExpertPackageDir("preset", slug);
  /** @type {import("./skill-filesystem.mjs").SkillOperationFailure | { ok: false, error: string, primaryAgentId?: undefined } | null} */
  let failure = null;
  try {
    await rm(dest, { recursive: true, force: true });
    await mkdir(dest, { recursive: true });
    await writeFile(path.join(dest, EXPERT_INSTALL_MARKER_FILE), `${new Date().toISOString()}\n`, "utf8");
    await cp(src, dest, { recursive: true, force: true });

    const skills = path.join(dest, ".opencode", "skills");
    const skillInstalls = [];
    if (existsSync(skills)) {
      const entries = await readdir(skills, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const skillSource = path.join(skills, entry.name);
        const destination = path.join(sharedSkillRoot(), entry.name);
        const preflight = await preflightSkillDirectory(skillSource, destination, skillInstallOptions);
        if (preflight.ok === false) {
          failure = preflight;
          break;
        }
        skillInstalls.push({ source: skillSource, destination });
      }
    }
    for (const skill of skillInstalls) {
      if (failure) break;
      const result = await installSkillDirectory(skill.source, skill.destination, skillInstallOptions);
      if (result.ok === false) failure = result;
    }

    if (!failure) {
      const synced = await syncExpertPackageToStore({ kind: "preset", slug, packageDir: dest });
      if (!synced.ok) {
        failure = { ok: false, error: synced.error };
      } else {
        await rm(path.join(dest, EXPERT_INSTALL_MARKER_FILE), { force: true });
        return { ok: true, primaryAgentId: synced.manifest.primaryAgentId };
      }
    }
  } catch (error) {
    failure = { ok: false, error: error instanceof Error ? error.message : "专家安装失败" };
  }
  await rm(dest, { recursive: true, force: true }).catch(() => undefined);
  return failure;
}

export async function installExpert(projectDir, expertSlug, source = "preset", options = {}) {
  return installExpertPackageFromSource(projectDir, expertSlug, "expert", source, options);
}

export async function installTeam(projectDir, teamSlug, source = "preset", options = {}) {
  return installExpertPackageFromSource(projectDir, teamSlug, "team", source, options);
}

export async function inspectMyExpert(slug) {
  return inspectMyExpertPackage(slug);
}

function expertManagerTransactionRuntime() {
  const root = skillPackageDir(EXPERT_MANAGER_SKILL_ID);
  if (!root) return null;
  const generatorPath = path.join(root, "scripts", "create_expert.py");
  const validatorPath = path.join(root, "scripts", "validate_expert.py");
  if (!existsSync(generatorPath) || !existsSync(validatorPath)) return null;
  return {
    generatorPath,
    validatorPath,
    pythonExecutable:
      process.env.UV_PYTHON
      || process.env.PYTHON
      || (process.platform === "win32" ? "python.exe" : "python3"),
  };
}

export async function prepareExpertManagerContext(slug, expectedRevision) {
  return expertManagerTransactions.prepareContext({ slug, expectedRevision });
}

export async function createExpertManagerProposal(slug, expectedRevision, proposal) {
  const runtime = expertManagerTransactionRuntime();
  if (!runtime) return { ok: false, errorCode: "manager-runtime-missing", error: "专家管理器 generator 或 validator 不可用" };
  return expertManagerTransactions.createProposal({ slug, expectedRevision, proposal }, runtime);
}

export async function describeExpertManagerProposal(proposalId) {
  return expertManagerTransactions.describeProposal({ proposalId });
}

export async function commitExpertManagerProposal(proposalId) {
  const runtime = expertManagerTransactionRuntime();
  if (!runtime) return { ok: false, errorCode: "manager-runtime-missing", error: "专家管理器 generator 或 validator 不可用" };
  return expertManagerTransactions.commitProposal({ proposalId }, runtime);
}

export async function cancelExpertManagerProposal(proposalId) {
  return expertManagerTransactions.cancelProposal({ proposalId });
}

/** 身份撤销后且原文件组排空后，删除尚未确认的旧提案。 */
export function clearExpertManagerProposals() { return expertManagerTransactions.clear(); }

export async function syncMyExpertPackage(projectDir, slug, expectedRevision, options = {}) {
  if (!projectDir) return { ok: false, error: "缺少工作目录" };
  if (typeof expectedRevision !== "string" || !expectedRevision.trim()) {
    return { ok: false, errorCode: "expected-revision-required", error: "同步我的专家包必须提供 expectedRevision" };
  }
  // copy 发布模型（expert-projection.mjs）：发布全局池 + 索引 + deny 基线，
  // 不再写工作区投影。
  return syncMyExpertProjection(projectDir, slug, expectedRevision, options);
}

/**
 * Resolve the expert/team package root inside an extracted asset-platform zip.
 * Supports flat packages and a single top-level folder.
 * @param {string} extractDir
 */
async function resolvePresetPackageRoot(extractDir) {
  const looksLikePackage = (dir) =>
    existsSync(path.join(dir, "expert.json")) ||
    existsSync(path.join(dir, "opencode.json")) ||
    existsSync(path.join(dir, ".opencode", "agents"));

  if (looksLikePackage(extractDir)) return extractDir;

  const entries = await readdir(extractDir, { withFileTypes: true });
  const dirs = entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(extractDir, entry.name));
  const matched = dirs.filter(looksLikePackage);
  if (matched.length === 1) return matched[0];
  if (matched.length > 1) {
    // Prefer a directory that has expert.json when multiple candidates exist.
    const withManifest = matched.find((dir) => existsSync(path.join(dir, "expert.json")));
    if (withManifest) return withManifest;
  }
  return null;
}

/**
 * 资产平台包 → 统一存储：experts/installed/<slug>/（真相源）→ 发布全局 agents
 * copy → 重写全局子智能体 deny 基线 → upsert 派生索引。不再写工作区投影与收据。
 *
 * 中途任何失败都回收已写产物（池文件 force 删除 + 包目录整体移除），不留半个包；
 * 旧版本不保留——下次召唤按索引判定已装但 verify 失败时会自然重装自愈。
 *
 * @returns {Promise<{ ok: true, primaryAgentId: string, error?: undefined } | { ok: false, error: string, primaryAgentId?: undefined }>}
 */
async function installAssetPackageToUnifiedStore(source, options) {
  const assetId = typeof options?.assetId === "string" ? options.assetId.trim() : "";
  const packageVersion = typeof options?.packageVersion === "string" ? options.packageVersion.trim() : "";

  // slug 解析（PRD §9 Phase 1）：expert.json.slug > presetSourceId > 规范化 assetName，
  // 最后以规范化 assetId 兜底。
  const manifestRaw = await readFileSafe(path.join(source, "expert.json"));
  let manifestJson = null;
  if (manifestRaw) {
    try {
      manifestJson = JSON.parse(manifestRaw);
      if (!presetIsRecord(manifestJson)) throw new Error("expert.json 顶层必须是对象");
    } catch (error) {
      const message = error instanceof Error ? error.message : "expert.json 解析失败";
      return { ok: false, error: `专家安装包清单无效：${message}` };
    }
  }
  let slug = typeof manifestJson?.slug === "string" ? manifestJson.slug.trim() : "";
  // catalog 以目录名为 slug 权威；expert.json.slug 若不能当目录名，这个包永远无法被索引。
  if (slug && !EXPERT_PACKAGE_SLUG_RE.test(slug)) {
    return { ok: false, error: `专家安装包 slug 无效：${slug}` };
  }
  if (!slug) {
    for (const hint of [options?.presetSourceId, options?.assetName, assetId]) {
      slug = normalizeAssetSlugHint(hint);
      if (slug) break;
    }
    if (!slug) return { ok: false, error: "无法确定专家包标识（slug）。" };
  }

  const normalized = await normalizeAssetPackageManifest(source, slug, manifestJson, options);
  if (normalized.ok === false) return normalized;
  const manifest = await readExpertPackageManifest(source, slug);
  if (!manifest) return { ok: false, error: "专家安装包清单（expert.json）无效。" };

  // 技能仍 copy 到共享目录；先 preflight，任何校验失败都不落盘。
  const skills = path.join(source, ".opencode", "skills");
  const skillInstalls = [];
  if (existsSync(skills)) {
    const entries = await readdir(skills, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillSource = path.join(skills, entry.name);
      const destination = path.join(sharedSkillRoot(), entry.name);
      const preflight = await preflightSkillDirectory(skillSource, destination, options);
      if (preflight.ok === false) return preflight;
      skillInstalls.push({ source: skillSource, destination });
    }
  }

  const dest = mobileworkExpertPackageDir("installed", slug);
  /** @type {import("./skill-filesystem.mjs").SkillOperationFailure | { ok: false, error: string, primaryAgentId?: undefined } | null} */
  let failure = null;
  try {
    await rm(dest, { recursive: true, force: true });
    await mkdir(dest, { recursive: true });
    await writeFile(path.join(dest, EXPERT_INSTALL_MARKER_FILE), `${new Date().toISOString()}\n`, "utf8");
    await cp(source, dest, { recursive: true, force: true });

    for (const skill of skillInstalls) {
      const result = await installSkillDirectory(skill.source, skill.destination, options);
      if (result.ok === false) {
        failure = result;
        break;
      }
    }

    if (!failure) {
      // 同名 preset 槽位接管（PRD §6.0 云更新方向）：必须先于冲突校验，否则
      // eager 预置已登记的 preset 副本会让本次云安装被 agent-id 冲突拒绝。
      const takeover = await takeoverPresetSlotForAssetPackage(slug);
      if (!takeover.ok) failure = { ok: false, error: takeover.error };
      if (!failure) {
        // 冲突校验 → publish 全局池 → deny 基线 → upsert 索引 → 旧版池文件回收。
        const synced = await syncExpertPackageToStore({
          kind: "installed",
          slug,
          packageDir: dest,
          assetId,
          packageVersion,
        });
        if (!synced.ok) failure = { ok: false, error: synced.error };
      }
    }
  } catch (error) {
    failure = { ok: false, error: error instanceof Error ? error.message : "专家安装失败" };
  }

  if (failure) {
    const failureCode = "errorCode" in failure ? failure.errorCode : "";
    console.warn(
      `[expert-install] 安装失败 slug=${slug} code=${failureCode || "-"} error=${failure.error || "-"}`,
    );
    await rm(dest, { recursive: true, force: true }).catch(() => undefined);
    return failure;
  }

  await rm(path.join(dest, EXPERT_INSTALL_MARKER_FILE), { force: true });
  return { ok: true, primaryAgentId: manifest.primaryAgentId };
}

/**
 * Install an expert/team package from zip bytes returned by the asset platform
 * install-package API into the unified expert store.
 *
 * projectDir 仅为召唤上下文（IPC 兼容）保留，安装本身不再触碰工作区。
 *
 * @returns {Promise<{ ok: true, primaryAgentId: string, error?: undefined } | { ok: false, error: string, primaryAgentId?: undefined }>}
 */
export async function installPresetZipPackage(projectDir, zipBytes, options = {}) {
  if (!projectDir) return { ok: false, error: "缺少工作目录" };
  if (!zipBytes || !(zipBytes.byteLength > 0 || zipBytes.length > 0)) {
    return { ok: false, error: "缺少安装包数据" };
  }

  const staging = await mkdtemp(path.join(os.tmpdir(), "mobilework-preset-zip-"));
  try {
    await extractZipToDirectory(zipBytes, staging);
    const source = await resolvePresetPackageRoot(staging);
    if (!source) {
      return { ok: false, error: "安装包中未找到专家/专家团包结构" };
    }
    return await installAssetPackageToUnifiedStore(source, options);
  } catch (error) {
    const message = error instanceof Error ? error.message : "安装包解析失败";
    return { ok: false, error: message };
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function readFileSafe(file) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Connectors → global MCP server registry (mcp-servers.mjs)
// ---------------------------------------------------------------------------

/**
 * Register (or update) a connector in the **global** MCP registry
 * (`~/.mobilework/mcp-servers.json`). `server` is the opencode mcp shape:
 * { type: "local"|"remote", command?: string[], url?, enabled }.
 *
 * 历史行为是写当前工作区 `.opencode/opencode.jsonc` 的 mcp 段,工具被工作区
 * 锁死(A 区连接、B 区不可用)。注册表现收敛为机器级单一事实源,生效走引擎
 * 运行时注入(server/direct 两链的 MOBILE_CODER_CONFIG_CONTENT 合并点),签名与
 * IPC 契约保持不变——渲染层 10 个调用点零改动。
 *
 * `projectDir` 仅为 IPC 兼容保留(createSkill 同款先例):判空后用于记录
 * `sourceWorkspaceId`(审计/展示),不再落任何工作区文件。
 */
export async function registerConnectorMcp(projectDir, serverName, server) {
  if (!projectDir) return { ok: false, error: "缺少工作目录" };

  // Dynamic request headers (e.g. 聚智) need a fresh signature per request, which
  // opencode's static header set can't produce. When the renderer marks a remote
  // MCP with `signing`, register the upstream + credentials into the local MCP
  // signing proxy and point opencode at its loopback url instead. See mcp-proxy.mjs.
  const written = await resolveSignedMcpServer(serverName, server);

  const sourceWorkspaceId = await resolveWorkspaceIdByPath(
    process.env.MOBILEWORK_SERVER_CONFIG ?? "",
    projectDir,
  );
  return upsertMcpServer(serverName, { server: written, sourceWorkspaceId });
}

/**
 * If `server.signing` is present and its protocol is supported, register the
 * upstream into the MCP signing proxy and return a server pointing at the
 * loopback url (with the transient `signing`/upstream headers stripped).
 * Otherwise strip any `signing` field and return the server unchanged.
 */
async function resolveSignedMcpServer(serverName, server) {
  const { signing, ...rest } = server ?? {};
  if (!signing || rest.type !== "remote" || !rest.url) return rest;
  if (!isSupportedProtocol(signing.protocol)) return rest;
  const proxyUrl = await upsertMcpProxyEntry(serverName, {
    upstreamUrl: rest.url,
    staticHeaders: signing.staticHeaders ?? {},
    protocol: signing.protocol,
    config: signing.config ?? {},
  });
  if (!proxyUrl) return rest; // proxy unavailable → fall back to the raw server
  // The proxy owns ALL custom headers (static + dynamic); opencode only needs
  // the loopback url. Drop headers so opencode doesn't double-send stale ones.
  const { headers: _drop, ...noHeaders } = rest;
  return { ...noHeaders, url: proxyUrl };
}

/**
 * 全局删除:注册表删条目(mcp-servers.mjs 负责清 workspaceOverrides 孤儿)+
 * 拆签名代理监听。注入按注册表现算,各工作区下一轮 reload 同步消失。
 * `projectDir` 同上,仅为 IPC 兼容保留。
 */
export async function removeConnectorMcp(projectDir, serverName) {
  // MCP 定义是机器级全局资产；projectDir 仅为旧 IPC 契约兼容参数，删除不能
  // 依赖当前是否恰好选中了本地工作区，否则模块页会出现“卡片消失但定义仍在”。
  // Tear down any signing-proxy listener bound to this connector.
  removeMcpProxyEntry(serverName);
  return removeMcpServer(serverName);
}

// ---------------------------------------------------------------------------
// Model providers → mobilework.jsonc provider entries (Phase 7)
// ---------------------------------------------------------------------------

/** TokenHub 上受支持的 GLM 模型:决定是否声明 thinking / modalities 等 TokenHub 专属能力。
 *  与 MODEL_CONTEXT_LIMITS 的 key 目前重合,但表达的是两件事(受支持 vs 窗口多大),
 *  给九天补窗口时前者不会跟着变,故不合并。 */
const TENCENT_GLM_MODELS = new Set(["glm-5", "glm-5.1", "glm-5.2", "glm-5-turbo"]);

function isTencentTokenHubUrl(baseUrl) {
  let hostname;
  try {
    hostname = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  return [
    "api.lkeap.cloud.tencent.com",
    "tokenhub.tencentmaas.com",
    "tokenhub-intl.tencentcloudmaas.com",
  ].includes(hostname);
}

// 中移网关侧会把思考内联为 <think>…</think> 下发的模型（实测：聚智 glm-5；
// MoMA 路由的 deepseek-r1/dsv4 实测不下发任何思考，故不在此列）。签名代理
// (model-proxy.mjs) 会把这些标签段实时改写为 reasoning_content delta。
const GATEWAY_THINKING_MODELS = new Set(["glm-5"]);

/**
 * 一个模型的 opencode 条目 = 通道相关能力 + 通道无关的窗口。
 *
 * 两者分开解析是这个函数的核心约束:reasoning / thinking / modalities 取决于**上游怎么
 * 下发**(网关侧的 <think> 要签名代理改写才有 reasoning_content,TokenHub 直接支持
 * thinking 参数),所以按通道分支声明是对的;而 limit 是模型自身属性,一旦掺进通道分支,
 * 就会出现「同一个模型换个接入方式窗口就变了」——这正是 #69770e1 早退分支造成的 bug。
 *
 * Visible for testing (engine.test.mjs exercises the contract per auth type).
 */
export function buildProviderModelEntry(provider, modelId, modelName) {
  const entry = {
    ...buildProviderModelChannelEntry(provider, modelId, modelName),
    limit: resolveModelLimit(modelId, provider.limit, provider.officialRemote === true),
  };
  // 用户声明的图片输入(多模态 VL 模型):把 "image" 合并进通道条目的 modalities。
  // OpenCode 见 modalities.input 含 "image" 时合成 capabilities.input.image=true,
  // 前端附件策略(prompt-attachment-parts)据此把聊天图片 base64 直传而非落盘。
  // 用户显式选择属于模型自身属性,所以在组合点合并,不进通道分支。
  if (provider.inputModality === "image") {
    entry.modalities = {
      ...entry.modalities,
      input: [...new Set([...(entry.modalities?.input ?? ["text"]), "image"])],
      output: entry.modalities?.output ?? ["text"],
    };
  }
  return entry;
}

/**
 * @typedef {{
 *   name?: string,
 *   reasoning?: boolean,
 *   interleaved?: { field: string },
 *   temperature?: boolean,
 *   tool_call?: boolean,
 *   modalities?: { input: string[], output: string[] },
 *   options?: { thinking: { type: string, budgetTokens: number } },
 * }} ProviderModelChannelEntry
 */

/** 通道相关能力:随 auth type / baseUrl 变化的那部分,不含 limit。 */
/** @returns {ProviderModelChannelEntry} */
function buildProviderModelChannelEntry(provider, modelId, modelName) {
  const entry = modelName ? { name: modelName } : {};
  // Auto is an engine alias; channel capabilities belong to its actual target.
  const capabilityModelId = provider.id === AUTO_PROVIDER_ID
    ? (provider.auth?.autoTargetModelId || modelId)
    : modelId;

  // 网关/聚智的思考模型：声明 reasoning + interleaved，让 OpenCode 保留
  // reasoning part，并在后续轮次把 reasoning_content 回填给上游（GLM 的
  // Agent 合同，与下方腾讯分支同理）。思考文本本身由签名代理改写得到。
  const authType = provider.auth?.type;
  if (
    (authType === "gateway" || authType === "juzhi") &&
    GATEWAY_THINKING_MODELS.has(String(capabilityModelId ?? "").trim().toLowerCase())
  ) {
    return {
      ...entry,
      reasoning: true,
      interleaved: { field: "reasoning_content" },
    };
  }

  if (!isTencentTokenHubUrl(provider.baseUrl)) return entry;
  if (!TENCENT_GLM_MODELS.has(modelLimitKey(capabilityModelId))) return entry;

  // GLM 的 Agent 合同是「保留思考 + 回填 reasoning_content」，不是关闭思考。
  // 显式预算避免依赖服务端默认值漂移；interleaved 让 OpenCode 在工具结果后的
  // 下一轮继续携带同一轮推理状态，而不是把 reasoning 当普通正文丢失。
  return {
    ...entry,
    reasoning: true,
    temperature: true,
    tool_call: true,
    interleaved: { field: "reasoning_content" },
    modalities: {
      input: ["text"],
      output: ["text"],
    },
    options: {
      thinking: {
        type: "enabled",
        budgetTokens: 8_192,
      },
    },
  };
}

/**
 * Write an OpenAI-compatible provider into mobilework.jsonc so domestic models
 * (DeepSeek/GLM/混元) become usable by the engine.
 * provider = { id, name, baseUrl, apiKey, models: string[] }
 *
 * The display `name` may use a "供应商 · 模型" convention (e.g.
 * "MoMA · Jiutian Lan 35b"): the part before " · " becomes the opencode
 * provider name (so models sharing it group under one header in the picker),
 * and the part after becomes the model entry's display name (so the picker
 * shows "Jiutian Lan 35b" instead of the raw upstream modelId). Names without
 * the separator fall back to using the whole name for both.
 */
/**
 * Build the opencode provider entry (npm/name/options/models) for a MobileWork
 * model. bearer (自定义静态 key) points at the real endpoint; panzhi/juzhi/gateway use
 * per-request signatures opencode can't produce, so their credentials go into
 * the local signing proxy and the entry points at the proxy loopback url.
 * Returns { ok:true, id, entry } or { ok:false, error } (proxy not ready).
 */
export function buildProviderEntry(provider) {
  const SEP = " · ";
  const fullName = provider.name ?? provider.id;
  const sepIndex = fullName.indexOf(SEP);
  const providerLabel = sepIndex >= 0 ? fullName.slice(0, sepIndex) : fullName;
  const modelLabel = sepIndex >= 0 ? fullName.slice(sepIndex + SEP.length) : fullName;
  const modelIds = provider.models ?? [provider.id];

  const authType = provider.auth?.type ?? "bearer";
  let baseURL = provider.baseUrl;
  let apiKey = provider.apiKey;
  if (authType === "panzhi" || authType === "juzhi" || authType === "gateway") {
    upsertProxyProvider(provider.id, {
      type: authType,
      upstreamUrl: provider.baseUrl,
      ...(provider.officialRemote ? { officialLimit: provider.limit } : {}),
      ...(authType === "panzhi"
        ? { appId: provider.auth.appId || "", appKey: provider.auth.appKey || "" }
        : authType === "gateway"
          ? {
              appId: provider.auth.appId || "",
              appKey: provider.auth.appKey || "",
              capability: provider.auth.capability || "",
              apiKey: provider.auth.apiKey || "",
              host: provider.auth.host || "",
              ...(provider.auth.moma ? { moma: true } : {}),
              ...(provider.id === AUTO_PROVIDER_ID && provider.auth.autoTargetModelId
                ? { autoTargetModelId: provider.auth.autoTargetModelId, autoTargetProviderId: provider.auth.autoTargetProviderId }
                : {}),
            }
          : {
            apiKey: provider.auth.apiKey || "",
            apiSecret: provider.auth.apiSecret || "",
            modelId: provider.auth.modelId || "",
            modelSource: provider.auth.modelSource || "private",
          }),
    });
    const pURL = proxyBaseUrl(provider.id);
    if (!pURL) return { ok: false, error: "模型签名代理未就绪，请稍后重试" };
    baseURL = pURL; // opencode → proxy; client appends /chat/completions → matches route
    apiKey = "proxy"; // placeholder; proxy ignores inbound auth and mints its own
  }

  const entry = {
    npm: "@ai-sdk/openai-compatible",
    name: providerLabel,
    // toolCallIndexFallback：mc-sdk-1023 批引擎的流式工具调用兼容开关。部分 OpenAI 兼容
    // 网关把非流式完整 tool_calls 塞进流式 delta 且缺必填 index，AI SDK 校验失败会让整轮
    // 对话中断（表现为「模型工具调不起」）。引擎侧默认关闭，这里对宿主登记的所有
    // OpenAI 兼容 provider（含走签名代理的网关类）统一开启；已带 index 的流原样透传。
    options: { baseURL, apiKey, toolCallIndexFallback: true },
    // A single model gets the friendly display name; multi-model providers keep
    // opencode's default (the modelId) since one label can't name them all.
    models: Object.fromEntries(modelIds.map((m) => [
      m,
      buildProviderModelEntry(provider, m, modelIds.length === 1 ? modelLabel : ""),
    ])),
  };
  return { ok: true, id: provider.id, entry };
}

/** Upsert a provider entry into a jsonc config file (created if missing). */
async function writeProviderEntryToConfigFile(file, id, entry) {
  await mkdir(path.dirname(file), { recursive: true });
  let text = existsSync(file) ? await readFile(file, "utf8") : "";
  if (!text.trim()) text = "{}";
  const edits = modify(text, ["provider", id], entry, {
    formattingOptions: { insertSpaces: true, tabSize: 2 },
  });
  await writeFile(file, applyEdits(text, edits), "utf8");
}

/**
 * Preserve the projection queue's concrete result type for this checkJs caller.
 *
 * 所有写 providers.jsonc 的路径都必须经过这里 —— 队列是唯一的串行点。注意它是
 * 链式 then 而不是可重入锁：在一个已入队的任务**内部**再次入队会自死锁，所以调用方
 * 要么整体入队一次，要么让内部的每个写操作各自入队，不要嵌套。
 *
 * @template T
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
export function enqueueEngineModelProjection(run) {
  return new Promise((resolve, reject) => {
    enqueueModelProjection(async () => {
      try {
        resolve(await run());
      } catch (error) {
        reject(error);
      }
    }).catch(reject);
  });
}

/**
 * Legacy per-workspace registration: writes the provider into the workspace's
 * mobilework.jsonc. Kept for the migration window; the global path below is the
 * new single source of truth (see registerGlobalModelProvider).
 */
export async function registerModelProvider(projectDir, provider) {
  if (!projectDir) return { ok: false, error: "缺少工作目录" };
  const built = buildProviderEntry(provider);
  if (!built.ok) return built;
  const file = await ensureMobileworkConfig(projectDir);
  await writeProviderEntryToConfigFile(file, built.id, built.entry);
  return { ok: true, path: file };
}

/**
 * Global registration: writes the provider into the single global providers.jsonc
 * (`configFile` is resolved once by runtime.mjs and shared with the server, so
 * dev/prod both agree on the path). This is the model provider's only landing
 * spot. Managed and fallback OpenCode runtimes read the file through
 * MOBILE_CODER_CONFIG so an instance reload sees later writes.
 */
export async function registerGlobalModelProvider(configFile, provider) {
  if (!configFile) return { ok: false, error: "缺少全局模型配置路径" };
  const built = buildProviderEntry(provider);
  if (!built.ok) return built;
  // 经台账登记后再写：否则这里写的条目对整份投影而言是「未登记」的，
  // 设置页下一次保存就会把它当成他人所有而报冲突。
  const result = await enqueueEngineModelProjection(() =>
    upsertModelProjection({
      providersPath: configFile,
      id: built.id,
      entry: built.entry,
      source: provider.officialRemote ? "remote-official" : provider.builtin ? "builtin" : "user",
    }),
  );
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, path: configFile };
}

/**
 * 一个模型是否应当投影进 providers.jsonc。
 *
 * bearer 模型的凭据在 `apiKey`；聚智/磐智的凭据在 `auth` 里（`apiKey` 恒为空，
 * baseURL 会被改写到本地签名代理），所以不能用 apiKey 是否非空来判断它们。
 */
export function isProjectableModel(model) {
  if (!model || model.enabled === false) return false;
  if (!String(model.baseUrl ?? "").trim()) return false;
  if (!String(model.modelId ?? "").trim()) return false;
  const authType = model.auth?.type ?? "bearer";
  if (authType === "panzhi" || authType === "juzhi" || authType === "gateway") return true;
  return Boolean(String(model.apiKey ?? "").trim());
}

/**
 * 把整份模型列表投影到全局 providers.jsonc（受台账托管的事务）。
 *
 * 与已废弃的 registerGlobalModelProvider 的关键差别：那个只会 upsert，从不删除，
 * 于是删掉的模型会永远滞留在 providers.jsonc 里、继续出现在模型选择器中。这里
 * 以整份列表为准做增删，并交由台账识别外部改动。
 *
 * 构建不出投影的模型（如签名代理未就绪）进入 retain：保持现状，不删。
 *
 * @returns {Promise<{ ok: true, changed: boolean, applied: string[], removed: string[], conflicts: string[], externallyModified: string[], error?: undefined, deferred?: { id: string, error: string }[] } | import("@openwork/types/model-errors").MobileWorkModelFailure | { ok: false, error: string, applied?: undefined }>}
 */
export async function projectGlobalModelProviders(configFile, models, revision, options = {}) {
  if (!configFile) return { ok: false, error: "缺少全局模型配置路径" };
  const list = Array.isArray(models) ? models : [];
  const desired = new Map();
  const retain = new Set();
  const deferred = [];

  for (const model of list) {
    if (!isProjectableModel(model)) continue;
    const built = buildProviderEntry({
      id: model.id,
      name: model.name,
      baseUrl: model.baseUrl,
      apiKey: model.apiKey,
      models: [model.modelId],
      ...(model.limit ? { limit: model.limit } : {}),
      ...(model.officialRemote ? { officialRemote: true } : {}),
      ...(model.auth ? { auth: model.auth } : {}),
      ...(model.inputModality ? { inputModality: model.inputModality } : {}),
    });
    if (!built.ok) {
      retain.add(model.id);
      deferred.push({ id: model.id, error: built.error });
      continue;
    }
    desired.set(built.id, {
      entry: built.entry,
      source: model.officialRemote ? "remote-official" : model.builtin ? "builtin" : "user",
    });
  }

  const result = await enqueueEngineModelProjection(() =>
    applyModelProjectionTransaction({
      providersPath: configFile,
      desired,
      retain,
      revision,
      force: options.force === true,
    }),
  );
  return deferred.length > 0 ? { ...result, deferred } : result;
}

/** 对账全局 providers.jsonc 与源列表；见 reconcileModelProjection。 */
export function reconcileGlobalModelProviders(configFile, { knownIds, builtinIds, retiredIds }) {
  if (!configFile) return Promise.resolve({ orphans: [], unrecoverable: [], modified: [], missing: [] });
  return reconcileModelProjection({ providersPath: configFile, knownIds, builtinIds, retiredIds });
}

/** 清除已下线的历史内置 provider；见 purgeModelProjections。 */
export function purgeGlobalModelProviders(configFile, ids) {
  if (!configFile) return Promise.resolve({ removed: [] });
  return enqueueEngineModelProjection(() => purgeModelProjections({ providersPath: configFile, ids }));
}

/**
 * Read the global providers.jsonc and return its `{ provider }` section as a
 * JSON string suitable for MOBILE_CODER_CONFIG_CONTENT. Used by the fallback host
 * runtimes (direct) which spawn opencode directly and can't rely
 * on the in-process server's runtime-config merge — injecting this as
 * MOBILE_CODER_CONFIG_CONTENT makes the global models visible there too.
 * Returns null when the file is missing or defines no providers (nothing to
 * inject), so callers can skip setting the env var entirely.
 */
export async function readGlobalProvidersContent(configFile) {
  if (!configFile || !existsSync(configFile)) return null;
  const text = await readFile(configFile, "utf8");
  if (!text.trim()) return null;
  const parsed = parseJsonc(text);
  const provider = parsed && typeof parsed === "object" ? parsed.provider : undefined;
  if (!provider || typeof provider !== "object" || Object.keys(provider).length === 0) return null;
  return JSON.stringify({ provider });
}
