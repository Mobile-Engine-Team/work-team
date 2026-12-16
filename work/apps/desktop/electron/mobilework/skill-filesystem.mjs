import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { parse as parseYaml } from "yaml";
import { writeFileDurable } from "./atomic-write.mjs";
import { findSkillEntry, normalizeSkillEntry } from "@openwork/mobilework-paths/skill-entry";

import { mobileworkSkillsDir, mobileworkSkillsStagingDir } from "@openwork/mobilework-paths";
import {
  checkSkillMetadataViolation,
  SKILL_DESCRIPTION_MAX_LENGTH,
  SKILL_FRONTMATTER_PATTERN,
  SKILL_NAME_MAX_LENGTH,
  SKILL_NAME_PATTERN,
} from "@openwork/types/skill-metadata";
import { normalizeMobileWorkExtensionFailure } from "@openwork/types/extension-errors";

const skillFileScope = new AsyncLocalStorage();
/** 只包本地文件组；目标、暂存和回滚共同持有开始时的账号目录。 */
export function runInSkillFileScope(operation) {
  if (skillFileScope.getStore()) return operation();
  return skillFileScope.run({ root: mobileworkSkillsDir(), staging: mobileworkSkillsStagingDir() }, operation);
}
export function sharedSkillRoot() { return skillFileScope.getStore()?.root ?? mobileworkSkillsDir(); }

export async function pathExists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * 文件操作的注入面：只声明本模块实际用到的能力（mkdtemp 只按前缀建临时目录），
 * 收窄后测试可以注入简易替身。
 * @typedef {{
 *   cp: typeof cp,
 *   mkdir: typeof mkdir,
 *   mkdtemp: (prefix: string) => Promise<string>,
 *   readdir: typeof readdir,
 *   readFile: typeof readFile,
 *   rename: typeof rename,
 *   rm: typeof rm,
 *   stat: typeof stat,
 * }} SkillFileOps
 */

/** @type {SkillFileOps} */
const defaultFileOps = { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat };

/** @param {Partial<SkillFileOps> | undefined} overrides */
function fileOps(overrides) {
  return { ...defaultFileOps, ...overrides };
}

// User-facing message when a skill directory rename cannot complete because the
// files are still locked by another process (Windows: file watcher / search
// indexer / antivirus). The renderer shows this string verbatim.
export const SKILL_LOCKED_MESSAGE =
  "技能文件被占用，操作未能完成。可能有杀毒软件、文件索引服务或其他程序正在访问该技能目录，请关闭相关软件或稍等片刻后重试。";

// Windows can transiently fail a directory rename with EPERM/EACCES/EBUSY when a
// file watcher, search indexer, or antivirus briefly holds a handle on the freshly
// staged files — common right after an uninstall → reinstall of the same skill.
// These locks usually clear within a few hundred ms, so retry with backoff.
const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

/** @param {unknown} error */
function renameErrorCode(error) {
  if (error && typeof error === "object" && "code" in error) {
    const code = /** @type {{ code?: unknown }} */ (error).code;
    if (typeof code === "string") return code;
  }
  return undefined;
}

/**
 * Retry a directory remove with backoff for transient Windows lock errors.
 * When every attempt is exhausted on a lock error, throws a SkillLockedError;
 * non-lock errors are rethrown as-is immediately.
 * @param {{ rm: SkillFileOps["rm"] }} operations
 * @param {string} target
 * @param {number} [attempts]
 */
export async function removeWithRetry(operations, target, attempts = 10) {
  for (let attempt = 0; ; attempt++) {
    try {
      await operations.rm(target, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = renameErrorCode(error);
      if (!code || !TRANSIENT_RENAME_CODES.has(code)) throw error;
      if (attempt >= attempts - 1) throw new SkillLockedError(error);
      await new Promise((resolve) => setTimeout(resolve, Math.min(100 * 2 ** attempt, 1000)));
    }
  }
}

async function destinationType(destination, operations) {
  try {
    return (await operations.stat(destination)).isDirectory() ? "directory" : "other";
  } catch (error) {
    if (error?.code === "ENOENT") return "missing";
    throw error;
  }
}

function isTransientSkillEntry(entry) {
  if (entry.name === "__pycache__") return entry.isDirectory();
  return entry.isFile() && (entry.name === ".DS_Store" || entry.name.endsWith(".pyc"));
}

function shouldCopySkillPath(source) {
  const name = path.basename(source);
  return name !== "__pycache__" && name !== ".DS_Store" && !name.endsWith(".pyc");
}

async function directoriesEqual(left, right, operations) {
  const [leftEntries, rightEntries] = (await Promise.all([
    operations.readdir(left, { withFileTypes: true }),
    operations.readdir(right, { withFileTypes: true }),
  ])).map((entries) => entries.filter((entry) => !isTransientSkillEntry(entry)));
  if (leftEntries.length !== rightEntries.length) return false;

  const rightByName = new Map(rightEntries.map((entry) => [entry.name, entry]));
  for (const leftEntry of leftEntries) {
    const rightEntry = rightByName.get(leftEntry.name);
    if (!rightEntry) return false;
    const leftPath = path.join(left, leftEntry.name);
    const rightPath = path.join(right, rightEntry.name);
    if (leftEntry.isDirectory() !== rightEntry.isDirectory() || leftEntry.isFile() !== rightEntry.isFile()) {
      return false;
    }
    if (leftEntry.isDirectory()) {
      if (!(await directoriesEqual(leftPath, rightPath, operations))) return false;
    } else if (leftEntry.isFile()) {
      const [leftContent, rightContent] = await Promise.all([operations.readFile(leftPath), operations.readFile(rightPath)]);
      if (!leftContent.equals(rightContent)) return false;
    } else {
      return false;
    }
  }
  return true;
}

export function skillIdFromDestination(destination) {
  const parts = String(destination).split(/[\\/]/).filter(Boolean);
  if (parts.at(-1)?.toLowerCase() === "skill.md") return parts.at(-2) ?? "";
  return parts.at(-1) ?? "";
}

/**
 * @typedef {{ ok: false, errorCode: string, id?: string, error: string } & import("@openwork/types/extension-errors").MobileWorkExtensionFailure} SkillOperationFailure
 */
/**
 * @typedef {{ ok: true, id: string, action: string, errorCode?: undefined, error?: undefined } | SkillOperationFailure} SkillInstallPublicResult
 */

/**
 * @param {string} destination
 * @returns {SkillOperationFailure}
 */
function conflict(destination) {
  const id = skillIdFromDestination(destination);
  return normalizeMobileWorkExtensionFailure({
    ok: false,
    errorCode: "skill_already_exists",
    id,
    error: `Skill already exists: ${id}`,
  });
}

export class SkillInstallError extends Error {
  /** @type {boolean | undefined} */
  userFacing;

  constructor(code, message, cause, recoveryPath) {
    super(message, { cause });
    this.code = code;
    if (recoveryPath) this.recoveryPath = recoveryPath;
  }
}

/**
 * 导入预检拒绝：message 是可直接展示给用户的具体不合规原因（哪条规则、
 * 实际值）。userFacing 标记让 toSkillInstallError 能把该原因透传到渲染层，
 * 而内部 requiredFiles 预检（message 含系统路径细节）仍走泛化文案。
 */
function preflightRejection(message, cause) {
  const error = new SkillInstallError("preflight-failed", message, cause);
  error.userFacing = true;
  return error;
}

/** Raised when a skill rename cannot complete because the files stay locked. */
export class SkillLockedError extends SkillInstallError {
  /** @param {unknown} cause */
  constructor(cause) {
    super("locked", SKILL_LOCKED_MESSAGE, cause);
  }
}

function publicSkillInstallAction(action) {
  if (action === "skip") return "unchanged";
  if (action === "replace") return "replaced";
  return "installed";
}

/**
 * Remove filesystem paths and internal staging actions from an install result
 * before it crosses the Electron bridge.
 * @param {string} id
 * @param {{ ok: boolean, action?: string, errorCode?: string, id?: string, error?: string }} result
 * @returns {SkillInstallPublicResult}
 */
export function toSkillInstallResult(id, result) {
  if (!result.ok) {
    return normalizeMobileWorkExtensionFailure({
      ok: false,
      errorCode: result.errorCode ?? "io_error",
      ...(result.id ? { id: result.id } : id ? { id } : {}),
      error: result.error || "技能安装失败，请稍后重试。",
    });
  }
  return {
    ok: true,
    id,
    action: publicSkillInstallAction(result.action),
  };
}

/**
 * invalid_skill 的用户可见文案：导入预检拒绝（userFacing）时透传具体不合规
 * 原因；历史调用方抛的裸 kebab-case Error 映射为名称规则说明；其余保持泛化。
 * @param {unknown} error
 */
function invalidSkillMessage(error) {
  if (error instanceof SkillInstallError && error.userFacing === true && error.message.trim()) {
    return error.message;
  }
  if (error instanceof Error && /skill name must be kebab-case/i.test(error.message)) {
    return "技能名称需为小写字母、数字或连字符（kebab-case，如 my-skill）。";
  }
  return "技能内容无效，请检查 SKILL.md 和技能目录后重试。";
}

/**
 * Convert thrown filesystem errors to a stable, path-free renderer contract.
 * @param {unknown} error
 * @param {string} [id]
 * @returns {SkillOperationFailure}
 */
export function toSkillInstallError(error, id) {
  const code = error instanceof SkillInstallError ? error.code : "";
  const invalidMetadata = code === "preflight-failed"
    || (error instanceof Error && /skill name must be kebab-case/i.test(error.message));
  const errorCode = code === "locked"
    ? "skill_locked"
    : invalidMetadata
      ? "invalid_skill"
      : "io_error";
  const message = errorCode === "skill_locked"
    ? SKILL_LOCKED_MESSAGE
    : errorCode === "invalid_skill"
      ? invalidSkillMessage(error)
      : "技能安装失败，请检查目录权限和磁盘空间后重试。";
  return normalizeMobileWorkExtensionFailure({
    ok: false,
    errorCode,
    ...(id ? { id } : {}),
    error: message,
  });
}

/**
 * Rename with backoff retry for transient Windows lock errors. When every attempt
 * is exhausted on a lock error, throws a {@link SkillLockedError} carrying a
 * user-facing message; non-lock errors are rethrown as-is immediately.
 * @param {{ rename: SkillFileOps["rename"] }} operations
 * @param {string} from
 * @param {string} to
 * @param {number} [attempts]
 */
export async function renameWithRetry(operations, from, to, attempts = 10) {
  for (let attempt = 0; ; attempt++) {
    try {
      await operations.rename(from, to);
      return;
    } catch (error) {
      const code = renameErrorCode(error);
      if (!code || !TRANSIENT_RENAME_CODES.has(code)) throw error;
      if (attempt >= attempts - 1) throw new SkillLockedError(error);
      await new Promise((resolve) => setTimeout(resolve, Math.min(100 * 2 ** attempt, 1000)));
    }
  }
}

function validateImportedSkillId(value) {
  const id = String(value ?? "").trim();
  if (!SKILL_NAME_PATTERN.test(id)) {
    throw preflightRejection(
      `技能名称 "${id}" 不合法：需为小写字母、数字或连字符（kebab-case，如 my-skill）。`,
    );
  }
  if (id.length > SKILL_NAME_MAX_LENGTH) {
    throw preflightRejection(
      `技能名称超过 ${SKILL_NAME_MAX_LENGTH} 字符上限（当前 ${id.length} 字符）。`,
    );
  }
  return id;
}

/**
 * 共享规则（@openwork/types/skill-metadata）→ 用户可见中文原因的映射。
 * @param {import("@openwork/types/skill-metadata").SkillMetadataViolation} violation
 */
function skillMetadataRejection(violation) {
  switch (violation.rule) {
    case "name-missing":
      return preflightRejection("SKILL.md 的 frontmatter 缺少 name 字段（技能名称）。");
    case "name-invalid":
      return preflightRejection(
        `技能名称 "${violation.value}" 不合法：需为小写字母、数字或连字符（kebab-case，如 my-skill）。`,
      );
    case "name-too-long":
      return preflightRejection(
        `技能名称超过 ${SKILL_NAME_MAX_LENGTH} 字符上限（当前 ${violation.actualLength} 字符）。`,
      );
    case "description-missing":
      return preflightRejection("SKILL.md 的 frontmatter 缺少 description 字段（技能描述）。");
    case "description-too-long":
      return preflightRejection(
        `技能描述（description）超过 ${SKILL_DESCRIPTION_MAX_LENGTH} 字符上限（当前 ${violation.actualLength} 字符），请精简后再导入。`,
      );
    default:
      return preflightRejection("技能内容无效，请检查 SKILL.md 和技能目录后重试。");
  }
}

/**
 * Validate user-uploaded skill metadata before any files are installed.
 *
 * 校验规则来自 @openwork/types/skill-metadata（desktop 预检与 server 列表/upsert
 * 的唯一事实来源）；这里只做 frontmatter 提取、YAML 解析与中文文案映射。
 * 预检与服务端不一致曾导致「文件写入成功但技能列表始终刷不出来」——服务端
 * parseSkillEntry 会丢弃不合规条目。拒绝信息（preflightRejection）原样展示给用户。
 * @param {string} root
 * @param {string} [expectedId]
 */
export async function validateImportedSkillDirectory(root, expectedId) {
  let content;
  try {
    const entry = await findSkillEntry(root);
    if (entry === null) throw new Error("缺少 SKILL.md");
    content = await readFile(entry, "utf8");
  } catch (error) {
    throw preflightRejection("技能文件夹中缺少必需的 SKILL.md 文件。", error);
  }

  return validateSkillContent(content, expectedId);
}

function validateSkillContent(content, expectedId) {
  const match = content.match(SKILL_FRONTMATTER_PATTERN);
  if (!match) {
    throw preflightRejection(
      "SKILL.md 缺少 YAML frontmatter（文件开头需用 --- 包裹 name、description 元数据）。",
    );
  }
  let frontmatter;
  try {
    frontmatter = parseYaml(match[1]);
  } catch (error) {
    const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
    throw preflightRejection(`SKILL.md 的 frontmatter 不是合法的 YAML：${detail}`);
  }
  if (!frontmatter || typeof frontmatter !== "object" || Array.isArray(frontmatter)) {
    throw preflightRejection("SKILL.md 的 frontmatter 不是合法的键值结构。");
  }

  const violation = checkSkillMetadataViolation({
    name: Reflect.get(frontmatter, "name"),
    description: Reflect.get(frontmatter, "description"),
  });
  if (violation) throw skillMetadataRejection(violation);

  // 通过 checkSkillMetadataViolation 后 name 必为合法 kebab-case 字符串。
  const metadataId = Reflect.get(frontmatter, "name");
  const id = expectedId ? validateImportedSkillId(expectedId) : metadataId;
  if (metadataId !== id) {
    throw preflightRejection(`SKILL.md 的 name（${metadataId}）与技能标识（${id}）不一致。`);
  }
  return { id };
}

/** 后缀目录里资产哈希的定长（截断会抬高不同资产撞同一后缀目录的概率）。 */
const MARKET_SUFFIX_HASH_LENGTH = 8;

/**
 * 市场安装与本地同名技能共存的目录后缀 ID：`baseId-<hash8>`（hash8 取资产
 * assetId 的 SHA-256 前 8 位十六进制）。assetId 本身可能很长不能直接作后缀；
 * 哈希后长度固定 8 字符，且同一资产确定性命中同一后缀目录（重复安装/版本
 * 更新幂等），不同资产基本不会互相覆盖。哈希定长不截断：截断会抬高同 baseId
 * 的不同资产撞同一后缀目录的概率，而该目录按 overwrite 静默替换、registry
 * 键也相同。产物满足 SKILL_NAME_PATTERN 与长度上限（baseId 过长到放不下完整
 * 哈希时拒绝安装）。
 * @param {string} baseId
 * @param {string} marker assetId
 * @returns {string}
 */
export function marketSkillSuffixId(baseId, marker) {
  const hash = createHash("sha256")
    .update(String(marker))
    .digest("hex")
    .slice(0, MARKET_SUFFIX_HASH_LENGTH);
  const room = SKILL_NAME_MAX_LENGTH - baseId.length - 1;
  if (room < MARKET_SUFFIX_HASH_LENGTH) {
    throw preflightRejection(`技能名称过长（${baseId}），无法安装市场副本。`);
  }
  const id = `${baseId}-${hash}`;
  if (!SKILL_NAME_PATTERN.test(id)) {
    throw preflightRejection(`无法为技能（${baseId}）生成合法的市场副本名称。`);
  }
  return id;
}

/**
 * frontmatter 块内的 name 行（捕获组 1=缩进，2=双引号值，3=单引号值，4=裸值）。
 * 带 `g`：一次扫出全部候选，再由调用方只在**缩进最小**的那一行落笔——根级 name 就是
 * 缩进最小的 name 行，块内嵌套的 `name:`（如 metadata 下）缩进更深，不得误改。
 */
const SKILL_NAME_LINE_PATTERN = /^([ \t]*)name:[ \t]*(?:"([^"\n]*)"|'([^'\n]*)'|([^\n]*?))[ \t]*$/gm;

/**
 * 把已校验技能目录内 SKILL.md frontmatter 的 name 行改写为 newId（市场副本落到
 * 后缀目录前调用：服务端 parseSkillEntry 要求 name 与目录名一致）。只替换
 * frontmatter 块内根级（缩进最小）的 name 行，原有引号风格（双引号/单引号/无引号）
 * 原样保留，其余内容不动。
 * @param {string} root
 * @param {string} newId
 */
export async function rewriteSkillFrontmatterName(root, newId) {
  const file = path.join(root, "SKILL.md");
  const content = await readFile(file, "utf8");
  const match = content.match(SKILL_FRONTMATTER_PATTERN);
  if (!match) {
    throw preflightRejection("SKILL.md 缺少 YAML frontmatter，无法安装市场副本。");
  }
  const frontmatter = match[1];
  const nameLines = [...frontmatter.matchAll(SKILL_NAME_LINE_PATTERN)];
  if (nameLines.length === 0) {
    throw preflightRejection("SKILL.md 缺少 name 字段，无法安装市场副本。");
  }
  const target = nameLines.reduce((min, line) => (line[1].length < min[1].length ? line : min));
  const quote = target[2] !== undefined ? "\"" : target[3] !== undefined ? "'" : "";
  // 按偏移拼接，不走 String.replace：newId 里的 `$` 不会被当成替换引用。
  const end = target.index + target[0].length;
  const rewritten = `${frontmatter.slice(0, target.index)}${target[1]}name: ${quote}${newId}${quote}${frontmatter.slice(end)}`;
  await writeFile(file, content.replace(match[1], () => rewritten), "utf8");
}

class SkillRecoveryError extends SkillInstallError {
  /**
   * @param {string} message
   * @param {unknown} cause
   * @param {string} recoveryPath
   * @param {unknown} restoreRenameError
   * @param {unknown} restoreCopyError
   */
  constructor(message, cause, recoveryPath, restoreRenameError, restoreCopyError) {
    super("recovery-failed", message, cause, recoveryPath);
    this.restoreRenameError = restoreRenameError;
    this.restoreCopyError = restoreCopyError;
  }
}

function installFailure(code, label, error) {
  const detail = error instanceof Error ? error.message : String(error);
  return new SkillInstallError(code, `${label}: ${detail}`, error);
}

/**
 * Validate files that must exist in a complete installed skill directory.
 * @param {string} root
 * @param {readonly string[]} requiredFiles
 * @param {SkillFileOps} operations
 */
export async function validateSkillDirectory(root, requiredFiles, operations = defaultFileOps) {
  for (const relative of requiredFiles) {
    const normalized = String(relative).replaceAll("\\", "/").replace(/^\/+/, "");
    if (!normalized || normalized.split("/").includes("..")) {
      throw new SkillInstallError("preflight-failed", `Invalid required skill path: ${relative}`);
    }
    const candidate = normalized === "SKILL.md"
      ? await findSkillEntry(root) ?? path.join(root, normalized)
      : path.join(root, normalized);
    let info;
    try {
      info = await operations.stat(candidate);
    } catch (error) {
      throw installFailure("preflight-failed", `Missing required skill file ${normalized}`, error);
    }
    if (!info.isFile()) {
      throw new SkillInstallError("preflight-failed", `Required skill path is not a file: ${normalized}`);
    }
  }
}

/**
 * @typedef {{ ok: true, path: string, action: "install" | "replace" | "skip" } | SkillOperationFailure} SkillPreflightPlan
 */

/**
 * @param {string} source
 * @param {string} destination
 * @param {{ overwrite?: boolean, forceReplace?: boolean, fileOps?: Partial<SkillFileOps> }} [options]
 * @returns {Promise<SkillPreflightPlan>}
 */
export async function preflightSkillDirectory(source, destination, { overwrite = false, forceReplace = false, fileOps: overrides } = {}) {
  const operations = fileOps(overrides);
  const type = await destinationType(destination, operations);
  if (type === "missing") return { ok: true, path: destination, action: "install" };
  if (type !== "directory") return conflict(destination);
  if (overwrite && forceReplace) return { ok: true, path: destination, action: "replace" };
  if (await directoriesEqual(source, destination, operations)) {
    return { ok: true, path: destination, action: "skip" };
  }
  if (!overwrite) return conflict(destination);
  return { ok: true, path: destination, action: "replace" };
}

async function removeStagingDirectory(staging, operations) {
  try {
    await operations.rm(staging, { recursive: true, force: true });
  } catch {
    // Keep the original copy or replace failure as the caller-visible error.
  }
}

/** 残件清理阈值：单次安装最长几十秒，6h 不会误删另一实例进行中的安装。 */
const STAGING_STALE_MS = 6 * 60 * 60 * 1000;

/** 暂存目录名前缀；`mkdtemp` 在其后追加 6 位随机串。pruneStaleStaging 依赖此规则。 */
function stagingPrefix(destination) {
  return `.${path.basename(destination)}.mobilework-`;
}

/** Windows 路径大小写不敏感，比较安装池路径必须归一。 */
function sameDirectory(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * 暂存根：目标在安装池内时用池外同卷的 staging 根（池内的半成品会被 server 的
 * watcher 递归 watch、被指纹整池 readFile，Windows 上这些句柄会挡住激活 rename）；
 * 目标不在池内（单测、少量非池调用方）沿用目标同级目录 —— 统一改根会污染真实
 * `~/.mobilework` 并破坏既有用例。
 */
function stagingRootFor(destination) {
  const parent = path.dirname(path.resolve(destination));
  return sameDirectory(parent, sharedSkillRoot()) ? skillFileScope.getStore()?.staging ?? mobileworkSkillsStagingDir() : parent;
}

/**
 * 清理 staging 根下超过阈值的历史残件。池外残件不再随「删池」清掉，只能靠这里；
 * 清理自身失败（被占用）不阻断本次安装，留给下一次。
 */
async function pruneStaleStaging(root, operations) {
  let entries;
  try {
    entries = await operations.readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  const cutoff = Date.now() - STAGING_STALE_MS;
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(".") || !entry.name.includes(".mobilework-")) continue;
    const target = path.join(root, entry.name);
    try {
      const info = await operations.stat(target);
      if (info.mtimeMs < cutoff) await operations.rm(target, { recursive: true, force: true });
    } catch {
      // 被占用就留给下一次安装再清。
    }
  }
}

async function createStagingDirectory(destination, operations) {
  const parent = stagingRootFor(destination);
  try {
    await operations.mkdir(parent, { recursive: true });
    // 暂存根移到池外后，目标父目录（安装池）不再由上面这步顺带创建；
    // 激活 rename 要求它已存在。
    await operations.mkdir(path.dirname(destination), { recursive: true });
    await pruneStaleStaging(parent, operations);
    return await operations.mkdtemp(path.join(parent, stagingPrefix(destination)));
  } catch (error) {
    throw installFailure("copy-failed", "Failed to prepare skill staging directory", error);
  }
}

async function replaceSkillDirectory(staging, destination, operations) {
  const incoming = path.join(staging, "incoming");
  const backup = path.join(staging, "backup");
  try {
    await renameWithRetry(operations, destination, backup);
  } catch (error) {
    // The previous skill never moved, so it stays intact at `destination`.
    if (error instanceof SkillLockedError) {
      // Rename of the existing directory failed (likely locked by antivirus /
      // search indexer). Try to remove the destination instead and then do a
      // fresh install — on Windows, rm (NtDeleteFile) is more resilient to
      // open handles than rename (MoveFileExW).
      try {
        await removeWithRetry(operations, destination);
        // Old directory successfully removed — rename incoming to destination
        // (fresh install path).
        await renameWithRetry(operations, incoming, destination);
        await removeStagingDirectory(staging, operations);
        return;
      } catch (removeError) {
        // Both rename and remove failed — surface the original error.
        await removeStagingDirectory(staging, operations);
        throw error;
      }
    }
    await removeStagingDirectory(staging, operations);
    if (error instanceof SkillInstallError) throw error;
    throw installFailure("swap-failed", "Failed to stage the previous skill", error);
  }

  try {
    await renameWithRetry(operations, incoming, destination);
  } catch (error) {
    // Activation failed — restore the previous skill so the user keeps a working copy.
    try {
      await renameWithRetry(operations, backup, destination);
    } catch (renameError) {
      try {
        await operations.cp(backup, destination, { recursive: true });
      } catch (copyError) {
        const originalMessage = error instanceof Error ? error.message : String(error);
        throw new SkillRecoveryError(
          `Failed to restore skill after ${originalMessage}; recovery copy remains at ${backup}`,
          error,
          backup,
          renameError,
          copyError,
        );
      }
    }
    await removeStagingDirectory(staging, operations);
    if (error instanceof SkillInstallError) throw error;
    throw installFailure("swap-failed", "Failed to activate the staged skill", error);
  }

  await removeStagingDirectory(staging, operations);
}

async function addSkillDirectory(staging, destination, operations) {
  const incoming = path.join(staging, "incoming");
  try {
    await renameWithRetry(operations, incoming, destination);
  } catch (error) {
    // Rename failed (likely transient lock on Windows from antivirus / search
    // indexer). Fall back to copy + delete which is more resilient: the source
    // files are already staged in `incoming`, so copying them to the destination
    // and then removing the staging directory achieves the same result.
    if (error instanceof SkillLockedError) {
      try {
        await operations.cp(incoming, destination, { recursive: true });
        await removeStagingDirectory(staging, operations);
        return;
      } catch (copyError) {
        // Both rename and copy failed — surface the original rename error
        // since it has the more specific "locked" message.
        await removeStagingDirectory(staging, operations);
        throw error;
      }
    }
    await removeStagingDirectory(staging, operations);
    if (error instanceof SkillInstallError) throw error;
    throw installFailure("swap-failed", "Failed to activate the staged skill", error);
  }

  await removeStagingDirectory(staging, operations);
}

/**
 * @param {string} source
 * @param {string} destination
 * @param {{ overwrite?: boolean, forceReplace?: boolean, requiredFiles?: readonly string[], fileOps?: Partial<SkillFileOps> }} [options]
 * @returns {Promise<SkillPreflightPlan>}
 */
export async function installSkillDirectory(source, destination, options = {}) {
  const operations = fileOps(options.fileOps);
  const requiredFiles = Array.isArray(options.requiredFiles) ? options.requiredFiles : [];
  const staging = await createStagingDirectory(destination, operations);
  const incoming = path.join(staging, "incoming");
  let preserveRecovery = false;
  try {
    try {
      await operations.cp(source, incoming, { recursive: true, filter: shouldCopySkillPath });
    } catch (error) {
      throw installFailure("copy-failed", "Failed to copy skill into staging", error);
    }
    await normalizeSkillEntry(incoming);
    await validateImportedSkillDirectory(incoming, path.basename(destination));
    await validateSkillDirectory(incoming, requiredFiles, operations);
    const plan = await preflightSkillDirectory(incoming, destination, { ...options, fileOps: operations });
    if (plan.ok && plan.action === "replace") await replaceSkillDirectory(staging, destination, operations);
    if (plan.ok && plan.action === "install") await addSkillDirectory(staging, destination, operations);
    return plan;
  } catch (error) {
    preserveRecovery = error instanceof SkillRecoveryError;
    throw error instanceof SkillInstallError
      ? error
      : installFailure("preflight-failed", "Failed to prepare skill package", error);
  } finally {
    if (!preserveRecovery) await removeStagingDirectory(staging, operations);
  }
}

/**
 * @param {string} destination
 * @param {string} content
 * @param {{ overwrite?: boolean }} [options]
 * @returns {Promise<{ ok: true, path: string, error?: undefined } | SkillOperationFailure>}
 */
export async function writeSharedSkillFile(destination, content, { overwrite = false } = {}) {
  const parent = path.dirname(destination);
  validateSkillContent(content, path.basename(parent));
  if ((await destinationType(parent, defaultFileOps)) === "other") return conflict(parent);
  if (existsSync(destination)) {
    if ((await readFile(destination, "utf8")) === content) {
      return { ok: true, path: destination };
    }
    if (!overwrite) return conflict(destination);
  }
  await mkdir(parent, { recursive: true });
  await writeFileDurable(destination, content);
  return { ok: true, path: destination };
}

export async function removeSharedSkill(destination) {
  if (existsSync(destination)) await rm(destination, { recursive: true, force: true });
}
