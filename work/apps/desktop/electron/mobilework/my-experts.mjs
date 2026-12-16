// MobileWork user expert package reader (main process).
//
// Reads user-created expert/team packages from:
//   ~/.mobilework/experts/personal/<slug>/expert.json
// （统一存储的 personal kind，见 docs/prd/unified-expert-store-global-agents.md；
// 旧 ~/.mobilework/my-experts/ 由 migrateLegacyMyExpertsDir 一次性迁入。）
//
// home 归属无平台特判：homeDir 原样使用（dev 下是重定向后的虚拟 home，
// personal 与 catalog/全局池同根）；desktop runtime 另经
// MOBILEWORK_MY_EXPERTS_DIR env 显式注入解析结果。
//
// Bundled presets remain in presets.mjs; this module is intentionally narrow so
// the desktop app can distinguish installer-shipped assets from user-owned
// editable packages.

import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const MY_EXPERTS_SOURCE = "my-experts";

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PACKAGE_LOCK_SUFFIX = ".mobilework.lock";
const PACKAGE_LOCK_TIMEOUT_MS = 30_000;
const PACKAGE_LOCK_OWNER = "owner.json";
const PACKAGE_LOCK_UNPUBLISHED_OWNER = ".unpublished-owner";
const PACKAGE_LOCK_PROTOCOL_VERSION = 2;
const PACKAGE_LOCK_HEARTBEAT_MS = 1_000;
const PACKAGE_LOCK_STALE_MS = 30_000;
const PACKAGE_LOCK_OWNER_FIELDS = Object.freeze([
  "ownerToken",
  "pid",
  "createdAt",
  "heartbeatAt",
  "protocolVersion",
]);
const IMAGE_MIME = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".svg", "image/svg+xml"],
]);

/** 数据根目录（`<home>/.mobilework`）：personal 新址与 my-experts 旧址的共同上级。 */
function resolveMyExpertsBaseDir({
  homeDir = os.homedir(),
  platform = process.platform,
  dataDirName = ".mobilework",
} = {}) {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const rootName = String(dataDirName ?? "").trim() || ".mobilework";
  return pathApi.join(homeDir, rootName);
}

export function resolveMyExpertsDir({
  env = process.env,
  homeDir = os.homedir(),
  platform = process.platform,
  dataDirName = ".mobilework",
} = {}) {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const override = env.MOBILEWORK_MY_EXPERTS_DIR?.trim();
  if (override) {
    if (!pathApi.isAbsolute(override)) {
      throw new Error("MOBILEWORK_MY_EXPERTS_DIR must be an absolute path");
    }
    return pathApi.normalize(override);
  }

  return pathApi.join(
    resolveMyExpertsBaseDir({ homeDir, platform, dataDirName }),
    "experts",
    "personal",
  );
}

export function myExpertsDir() {
  return resolveMyExpertsDir();
}

/**
 * 一次性迁移：`~/.mobilework/my-experts/<slug>/` → `~/.mobilework/experts/personal/<slug>/`。
 *
 * 幂等：旧目录不存在或没有可迁移的包即 noop。只搬含 `expert.json` 的包目录
 * （锁目录 / 删除暂存等点开头条目跳过）；同 slug 冲突时保留旧目录副本并记入
 * conflicts，不覆盖新目录——对齐 #710 全局配置迁移的保守策略。
 * env 显式覆盖 MOBILEWORK_MY_EXPERTS_DIR 时与本实例的默认目录无关，直接 noop。
 */
export async function migrateLegacyMyExpertsDir({
  env = process.env,
  homeDir = os.homedir(),
  platform = process.platform,
  dataDirName = ".mobilework",
} = {}) {
  const noop = { status: "noop", moved: [], conflicts: [], target: null, legacy: null };
  if (env.MOBILEWORK_MY_EXPERTS_DIR?.trim()) return noop;

  const base = resolveMyExpertsBaseDir({ homeDir, platform, dataDirName });
  const target = resolveMyExpertsDir({ env, homeDir, platform, dataDirName });
  const legacy = path.join(base, "my-experts");

  let entries;
  try {
    entries = await readdir(legacy, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return noop;
    throw error;
  }

  const moved = [];
  const conflicts = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    if (!existsSync(path.join(legacy, entry.name, "expert.json"))) continue;
    const destination = path.join(target, entry.name);
    if (existsSync(destination)) {
      conflicts.push(entry.name);
      continue;
    }
    await mkdir(target, { recursive: true });
    await rename(path.join(legacy, entry.name), destination);
    moved.push(entry.name);
  }

  // 空了才删旧目录（剩下的是冲突包或锁/staging 残留，留给用户或下次启动）。
  await rmdir(legacy).catch(() => undefined);

  return {
    status: moved.length > 0 ? "migrated" : "noop",
    moved,
    conflicts,
    target,
    legacy,
  };
}

function safeSlug(value) {
  const slug = String(value || "").trim();
  return SLUG_RE.test(slug) ? slug : "";
}

export function myExpertPackageDir(slug) {
  const safe = safeSlug(slug);
  if (!safe) return null;
  const dir = path.join(myExpertsDir(), safe);
  return existsSync(path.join(dir, "expert.json")) ? dir : null;
}

export function myExpertPackageLockPath(slug) {
  const safe = safeSlug(slug);
  return safe ? path.join(myExpertsDir(), `.${safe}${PACKAGE_LOCK_SUFFIX}`) : null;
}

function sleep(delayMs) {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

function utcNow() {
  return new Date().toISOString();
}

function hasExactFields(value, fields) {
  return isRecord(value) &&
    Object.keys(value).sort().join("\0") === [...fields].sort().join("\0");
}

function validTimestamp(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const epochMs = Date.parse(value);
  return Number.isFinite(epochMs) ? epochMs : null;
}

function lockOwner(value) {
  if (
    hasExactFields(value, PACKAGE_LOCK_OWNER_FIELDS) &&
    typeof value.ownerToken === "string" && value.ownerToken.length > 0 &&
    Number.isInteger(value.pid) && value.pid > 0 &&
    validTimestamp(value.createdAt) !== null &&
    validTimestamp(value.heartbeatAt) !== null &&
    value.protocolVersion === PACKAGE_LOCK_PROTOCOL_VERSION
  ) {
    return { ...value, kind: "v2" };
  }

  // Compatibility only for Python generators already running during the v2
  // rollout. New Electron and Python owners publish the exact v2 shape.
  if (
    isRecord(value) &&
    Number.isInteger(value.pid) && value.pid > 0 &&
    typeof value.token === "string" && value.token.length > 0 &&
    validTimestamp(value.startedAt) !== null
  ) {
    return {
      ownerToken: value.token,
      pid: value.pid,
      createdAt: value.startedAt,
      heartbeatAt: value.startedAt,
      protocolVersion: 1,
      kind: "legacy",
    };
  }
  return null;
}

async function readLockOwner(lockPath) {
  return lockOwner(await readJsonSafe(path.join(lockPath, PACKAGE_LOCK_OWNER)));
}

async function writeLockOwner(lockPath, owner) {
  const temporary = path.join(
    lockPath,
    `.${PACKAGE_LOCK_OWNER}.${owner.ownerToken}.${randomUUID()}.tmp`,
  );
  await writeFile(
    temporary,
    `${JSON.stringify(owner)}\n`,
    { encoding: "utf8", flag: "wx", mode: 0o600 },
  );
  try {
    await renameLockEntry(temporary, path.join(lockPath, PACKAGE_LOCK_OWNER));
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

function isStaleOwner(owner, staleAfterMs, nowMs = Date.now()) {
  const heartbeatMs = validTimestamp(owner?.heartbeatAt);
  return Boolean(
    owner &&
    heartbeatMs !== null &&
    nowMs - heartbeatMs >= staleAfterMs &&
    !isProcessAlive(owner.pid)
  );
}

function quarantineToken(value) {
  return String(value).replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 160) || "unknown";
}

async function writeUnpublishedLockOwner(lockPath, ownerToken) {
  await writeFile(
    path.join(lockPath, PACKAGE_LOCK_UNPUBLISHED_OWNER),
    `${ownerToken}\n`,
    { encoding: "utf8", flag: "wx", mode: 0o600 },
  );
}

async function unpublishedLockOwnerMatches(lockPath, ownerToken) {
  try {
    return await readFile(
      path.join(lockPath, PACKAGE_LOCK_UNPUBLISHED_OWNER),
      "utf8",
    ) === `${ownerToken}\n`;
  } catch {
    return false;
  }
}

const WINDOWS_LOCK_RETRYABLE_CODES = new Set(["EACCES", "EBUSY", "EPERM"]);
const WINDOWS_LOCK_MAX_RETRIES = 249;
const WINDOWS_LOCK_RETRY_DELAY_MS = 2;

/**
 * @param {() => Promise<void> | void} operation
 * @param {{
 *   platform?: NodeJS.Platform;
 *   sleepFor?: (delayMs: number) => Promise<void>;
 * }} [options]
 */
async function runWindowsLockOperation(operation, options = {}) {
  const platform = options.platform ?? process.platform;
  const sleepFor = options.sleepFor ?? sleep;
  for (let attempt = 0; ; attempt += 1) {
    try {
      await operation();
      return;
    } catch (error) {
      if (
        platform !== "win32" ||
        !WINDOWS_LOCK_RETRYABLE_CODES.has(error?.code) ||
        attempt >= WINDOWS_LOCK_MAX_RETRIES
      ) {
        throw error;
      }
      // Windows may briefly keep a lock entry open after a contender reads it.
      await sleepFor(WINDOWS_LOCK_RETRY_DELAY_MS);
    }
  }
}

/**
 * @param {string} source
 * @param {string} target
 * @param {{
 *   platform?: NodeJS.Platform;
 *   renameEntry?: (source: string, target: string) => Promise<void>;
 *   sleepFor?: (delayMs: number) => Promise<void>;
 * }} [options]
 */
export async function renameLockEntry(source, target, options = {}) {
  const renameEntry = options.renameEntry ?? rename;
  await runWindowsLockOperation(() => renameEntry(source, target), options);
}

/**
 * @param {string} target
 * @param {{
 *   platform?: NodeJS.Platform;
 *   removeEntry?: (target: string) => Promise<void>;
 *   sleepFor?: (delayMs: number) => Promise<void>;
 * }} [options]
 */
export async function removeLockQuarantine(target, options = {}) {
  const removeEntry = options.removeEntry ?? (
    (entry) => rm(entry, { recursive: true, force: false })
  );
  await runWindowsLockOperation(() => removeEntry(target), options);
}

async function cleanupUnpublishedLock(lockPath, owner) {
  const quarantinePath = `${lockPath}.unpublished-${quarantineToken(owner.ownerToken)}-${randomUUID()}`;
  try {
    await renameLockEntry(lockPath, quarantinePath);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  if (!await unpublishedLockOwnerMatches(quarantinePath, owner.ownerToken)) {
    const restored = await restoreQuarantine(lockPath, quarantinePath);
    const suffix = restored ? "，已恢复替换锁" : `，隔离保留于 ${path.basename(quarantinePath)}`;
    throw new Error(`专家包锁在 owner 发布前被替换${suffix}`);
  }
  await removeLockQuarantine(quarantinePath);
}

async function restoreQuarantine(lockPath, quarantinePath) {
  if (await pathEntry(lockPath)) return false;
  try {
    await renameLockEntry(quarantinePath, lockPath);
    return true;
  } catch {
    return false;
  }
}

async function quarantineOwnedLock(lockPath, expected, reason, validate) {
  const quarantinePath = `${lockPath}.${reason}-${quarantineToken(expected.ownerToken)}-${randomUUID()}`;
  try {
    await renameLockEntry(lockPath, quarantinePath);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }

  const moved = await readLockOwner(quarantinePath);
  if (!moved || moved.ownerToken !== expected.ownerToken || !validate(moved)) {
    const restored = await restoreQuarantine(lockPath, quarantinePath);
    const suffix = restored ? "，已恢复原锁" : `，隔离保留于 ${path.basename(quarantinePath)}`;
    throw new Error(`专家包锁在隔离期间发生变化${suffix}`);
  }
  return quarantinePath;
}

async function reclaimStaleLock(lockPath, staleAfterMs) {
  const owner = await readLockOwner(lockPath);
  if (!isStaleOwner(owner, staleAfterMs)) return false;
  const quarantinePath = await quarantineOwnedLock(
    lockPath,
    owner,
    "stale",
    (moved) => isStaleOwner(moved, staleAfterMs),
  );
  if (!quarantinePath) return true;
  await removeLockQuarantine(quarantinePath);
  return true;
}

function startLockHeartbeat(lockPath, owner, intervalMs) {
  let stopped = false;
  let timer = null;
  let inFlight = Promise.resolve();

  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      inFlight = (async () => {
        const current = await readLockOwner(lockPath);
        if (!current || current.kind !== "v2" || current.ownerToken !== owner.ownerToken) {
          stopped = true;
          return;
        }
        owner.heartbeatAt = utcNow();
        await writeLockOwner(lockPath, owner);
      })().catch(() => {
        stopped = true;
      }).finally(schedule);
    }, intervalMs);
    timer.unref?.();
  };
  schedule();

  return async () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    await inFlight;
  };
}

async function releaseOwnedLock(lockPath, owner) {
  const current = await readLockOwner(lockPath);
  if (!current || current.kind !== "v2" || current.ownerToken !== owner.ownerToken) {
    throw new Error("专家包锁所有权已变化，拒绝删除活动锁");
  }
  const quarantinePath = await quarantineOwnedLock(
    lockPath,
    owner,
    "release",
    (moved) => moved.kind === "v2" && moved.ownerToken === owner.ownerToken,
  );
  if (!quarantinePath) {
    throw new Error("专家包锁在释放前消失");
  }
  await removeLockQuarantine(quarantinePath);
}

/**
 * Serialize readers and the Python generator on the sibling package lock.
 * The generator uses the exact same directory name before swapping a package.
 */
export async function withMyExpertPackageLock(slug, run, options = {}) {
  const lockPath = myExpertPackageLockPath(slug);
  if (!lockPath) throw new Error(`无效的专家包 slug：${slug}`);
  await mkdir(path.dirname(lockPath), { recursive: true });
  const timeoutMs = options.timeoutMs ?? PACKAGE_LOCK_TIMEOUT_MS;
  const heartbeatMs = options.heartbeatMs ?? PACKAGE_LOCK_HEARTBEAT_MS;
  const staleAfterMs = options.staleAfterMs ?? PACKAGE_LOCK_STALE_MS;
  const retryMs = options.retryMs ?? 50;
  if (!Number.isFinite(heartbeatMs) || heartbeatMs <= 0) {
    throw new Error("专家包锁 heartbeatMs 必须为正数");
  }
  if (!Number.isFinite(staleAfterMs) || staleAfterMs <= heartbeatMs) {
    throw new Error("专家包锁 staleAfterMs 必须大于 heartbeatMs");
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || !Number.isFinite(retryMs) || retryMs <= 0) {
    throw new Error("专家包锁 timeoutMs/retryMs 无效");
  }
  const startedAt = Date.now();
  const timestamp = utcNow();
  const owner = {
    ownerToken: randomUUID().replaceAll("-", ""),
    pid: process.pid,
    createdAt: timestamp,
    heartbeatAt: timestamp,
    protocolVersion: PACKAGE_LOCK_PROTOCOL_VERSION,
  };

  while (true) {
    try {
      await mkdir(lockPath, { mode: 0o700 });
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      if (await reclaimStaleLock(lockPath, staleAfterMs)) {
        continue;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        throw new Error(`等待专家包锁超时：${slug}`);
      }
      await sleep(retryMs);
      continue;
    }
    try {
      await writeUnpublishedLockOwner(lockPath, owner.ownerToken);
      await writeLockOwner(lockPath, owner);
      break;
    } catch (error) {
      await cleanupUnpublishedLock(lockPath, owner);
      throw error;
    }
  }

  const stopHeartbeat = startLockHeartbeat(lockPath, owner, heartbeatMs);
  try {
    return await run();
  } finally {
    await stopHeartbeat();
    await releaseOwnedLock(lockPath, owner);
  }
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

async function packageFiles(root, current = root) {
  const entries = await readdir(current, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (
      entry.name === ".git"
      || entry.name === "__pycache__"
      || entry.name === ".DS_Store"
      || entry.name.endsWith(".pyc")
    ) continue;
    const absolute = path.join(current, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`专家包不能包含符号链接：${path.relative(root, absolute)}`);
    }
    if (entry.isDirectory()) files.push(...await packageFiles(root, absolute));
    else if (entry.isFile()) files.push(absolute);
  }
  return files;
}

export async function calculateMyExpertRevision(packageDir) {
  const hash = createHash("sha256");
  const files = (await packageFiles(packageDir))
    .map((file) => ({
      file,
      relative: path.relative(packageDir, file).split(path.sep).join("/"),
    }))
    .sort((left, right) => Buffer.compare(
      Buffer.from(left.relative, "utf8"),
      Buffer.from(right.relative, "utf8"),
    ));
  for (const { file, relative } of files) {
    const bytes = await readFile(file);
    hash.update(relative, "utf8");
    hash.update("\0");
    hash.update(String(bytes.byteLength), "utf8");
    hash.update("\0");
    hash.update(bytes);
    hash.update("\0");
  }
  return hash.digest("hex");
}

export async function inspectMyExpertPackage(slug) {
  const safe = safeSlug(slug);
  const packageDir = safe ? myExpertPackageDir(safe) : null;
  if (!safe) {
    return { ok: false, errorCode: "invalid-slug", error: `无效的专家包 slug：${slug}` };
  }
  if (!packageDir) {
    return { ok: false, errorCode: "not-found", error: `未找到我的专家包：${slug}` };
  }
  const raw = await readJsonSafe(path.join(packageDir, "expert.json"));
  if (!isRecord(raw) || raw.slug !== safe || (raw.type !== "expert" && raw.type !== "team")) {
    return { ok: false, error: `专家包 expert.json 无效：${safe}` };
  }
  const primary = raw.type === "team"
    ? raw.primary_agent
    : isRecord(raw.agent)
      ? raw.agent
      : raw.primary_agent;
  const primaryAgentId = roleId(primary);
  if (!primaryAgentId) return { ok: false, error: `专家包缺少主 Agent ID：${safe}` };
  return {
    ok: true,
    slug: safe,
    kind: raw.type,
    name: text(raw.name) || roleTitle(primary, safe),
    primaryAgentId,
    packageDir,
    revision: await calculateMyExpertRevision(packageDir),
  };
}

/** Copy a locked package to an immutable temporary snapshot and verify its hash. */
export async function snapshotMyExpertPackage(slug, expectedRevision) {
  const inspected = await inspectMyExpertPackage(slug);
  if (!inspected.ok) return inspected;
  if (expectedRevision && inspected.revision !== expectedRevision) {
    return {
      ok: false,
      errorCode: "revision-conflict",
      error: `专家包已被更新，请基于最新版本重试：${slug}`,
      currentRevision: inspected.revision,
    };
  }
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), `mobilework-expert-${slug}-`));
  const snapshotDir = path.join(temporaryRoot, slug);
  try {
    await cp(inspected.packageDir, snapshotDir, { recursive: true, force: false, errorOnExist: true });
    const revision = await calculateMyExpertRevision(snapshotDir);
    if (revision !== inspected.revision) throw new Error(`专家包快照校验失败：${slug}`);
    return { ...inspected, snapshotDir, temporaryRoot };
  } catch (error) {
    await rm(temporaryRoot, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function pathEntry(target) {
  try {
    return await lstat(target);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

function operationError(error) {
  return error instanceof Error ? error.message : String(error);
}

/** Permanently remove one source package without touching installed projections. */
export async function deleteMyExpertPackage(input, options = {}) {
  const slug = safeSlug(input?.slug);
  if (!slug) {
    return { ok: false, errorCode: "invalid-slug", error: `无效的专家包 slug：${input?.slug ?? ""}` };
  }
  if (input?.expectedKind !== "expert" && input?.expectedKind !== "team") {
    return { ok: false, errorCode: "invalid-package-kind", error: `无效的专家包类型：${slug}` };
  }
  if (!text(input?.expectedRevision)) {
    return { ok: false, errorCode: "expected-revision-required", error: `缺少专家包修订：${slug}` };
  }

  const operations = {
    remove: options.operations?.remove ?? rm,
    restore: options.operations?.restore ?? ((source, target) =>
      cp(source, target, { recursive: true, force: false, errorOnExist: true })),
  };

  return withMyExpertPackageLock(slug, async () => {
    const root = myExpertsDir();
    const packageDir = path.join(root, slug);
    const entry = await pathEntry(packageDir);
    if (!entry) return { ok: true, action: "already-missing", slug, kind: input.expectedKind };
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      return { ok: false, errorCode: "invalid-package-path", error: `专家包路径无效：${slug}` };
    }

    const [rootPath, packagePath] = await Promise.all([realpath(root), realpath(packageDir)]);
    if (path.dirname(packagePath) !== rootPath) {
      return { ok: false, errorCode: "invalid-package-path", error: `专家包路径越界：${slug}` };
    }

    const inspected = await inspectMyExpertPackage(slug);
    if (!inspected.ok) return inspected;
    if (inspected.kind !== input.expectedKind) {
      return {
        ok: false,
        errorCode: "package-type-conflict",
        error: `专家包类型已变化，请刷新后重试：${slug}`,
      };
    }
    if (inspected.revision !== input.expectedRevision) {
      return {
        ok: false,
        errorCode: "revision-conflict",
        error: `专家包已被更新，请基于最新版本重试：${slug}`,
        currentRevision: inspected.revision,
      };
    }

    const snapshot = await snapshotMyExpertPackage(slug, input.expectedRevision);
    if (!snapshot.ok) return snapshot;
    const stagingDir = path.join(root, `.${slug}.mobilework-deleting-${randomUUID()}`);

    try {
      await rename(packageDir, stagingDir);
      await operations.remove(stagingDir, { recursive: true, force: false });
      if (await pathEntry(packageDir) || await pathEntry(stagingDir)) {
        throw new Error(`专家包删除校验失败：${slug}`);
      }
      await rm(snapshot.temporaryRoot, { recursive: true, force: true });
      return {
        ok: true,
        action: "deleted",
        slug,
        kind: inspected.kind,
        previousRevision: inspected.revision,
      };
    } catch (deleteError) {
      let recoveryError = null;
      try {
        const current = await pathEntry(packageDir);
        if (current) {
          if (current.isSymbolicLink() || !current.isDirectory()) {
            throw new Error(`恢复目标路径无效：${slug}`);
          }
        } else {
          if (await pathEntry(stagingDir)) {
            await operations.remove(stagingDir, { recursive: true, force: true });
          }
          await operations.restore(snapshot.snapshotDir, packageDir);
        }
        if (await calculateMyExpertRevision(packageDir) !== inspected.revision) {
          throw new Error(`专家包恢复校验失败：${slug}`);
        }
        if (await pathEntry(stagingDir)) {
          throw new Error(`专家包删除暂存目录清理失败：${slug}`);
        }
      } catch (error) {
        recoveryError = error;
      }

      if (recoveryError) {
        return {
          ok: false,
          errorCode: "recovery-failed",
          error: `删除失败且自动恢复失败：${operationError(deleteError)}；${operationError(recoveryError)}`,
          recoveryPath: snapshot.snapshotDir,
        };
      }
      await rm(snapshot.temporaryRoot, { recursive: true, force: true });
      return {
        ok: false,
        errorCode: "delete-failed",
        error: `删除失败，原专家包已恢复：${operationError(deleteError)}`,
      };
    }
  });
}

async function readJsonSafe(file) {
  try {
    const raw = await readFile(file, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function strings(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

function safePackageRelativeImage(rel) {
  const raw = text(rel);
  if (!raw || raw.includes("\0") || path.isAbsolute(raw)) return "";
  const normalized = path.normalize(raw).replace(/\\/g, "/");
  if (normalized === ".." || normalized.startsWith("../") || normalized.startsWith("/")) return "";
  const ext = path.extname(normalized).toLowerCase();
  return IMAGE_MIME.has(ext) ? normalized : "";
}

function isHttpUrl(value) {
  return /^https?:\/\//i.test(value);
}

async function avatarSrc(packageDir, avatarRef) {
  const raw = text(avatarRef);
  if (!raw) return "";
  if (isHttpUrl(raw)) return raw;

  const safe = safePackageRelativeImage(raw);
  if (!safe) return "";
  const file = path.join(packageDir, safe);
  const resolved = path.resolve(file);
  const root = path.resolve(packageDir);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) return "";
  if (!existsSync(resolved)) return "";

  try {
    const bytes = await readFile(resolved);
    const mime = IMAGE_MIME.get(path.extname(safe).toLowerCase());
    return mime ? `data:${mime};base64,${bytes.toString("base64")}` : "";
  } catch {
    return "";
  }
}

export async function readPackageAvatar(packageDir) {
  const raw = await readJsonSafe(path.join(packageDir, "expert.json"));
  if (!isRecord(raw)) return "";
  const agent = isRecord(raw.primary_agent) ? raw.primary_agent : raw.agent;
  const avatar = text(raw.avatar_url) || (isRecord(agent) ? text(agent.avatar_url) : "");
  return await avatarSrc(packageDir, avatar);
}

async function countPackageEntries(packageDir, subdir) {
  try {
    const entries = await readdir(path.join(packageDir, ".opencode", subdir), { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory() || entry.isFile()).length;
  } catch {
    return 0;
  }
}

function roleTitle(role, fallback) {
  if (!isRecord(role)) return fallback;
  return text(role.display_name) || text(role.name) || text(role.profession) || text(role.id) || fallback;
}

function roleId(role) {
  if (!isRecord(role)) return "";
  return safeSlug(role.id);
}

function roleName(role) {
  if (!isRecord(role)) return "";
  return text(role.name) || text(role.display_name);
}

function roleProfession(role) {
  if (!isRecord(role)) return "";
  return text(role.profession);
}

async function roleMember(role, packageDir, fallbackId, fallbackAvatar = "") {
  const id = roleId(role) || fallbackId;
  const avatar = (isRecord(role) ? text(role.avatar_url) : "") || fallbackAvatar || (id ? `avatars/${id}.png` : "");
  return {
    id,
    title: roleTitle(role, id),
    name: roleName(role),
    profession: roleProfession(role),
    avatar,
    avatarSrc: await avatarSrc(packageDir, avatar),
  };
}

async function toExpertCard(raw, packageDir, slug) {
  const agent = isRecord(raw.primary_agent) ? raw.primary_agent : raw.agent;
  const primaryAgentId = roleId(agent) || slug;
  const name = text(raw.name) || roleTitle(agent, slug);
  const avatar = text(raw.avatar_url) || (isRecord(agent) ? text(agent.avatar_url) : "");
  const skillCount = await countPackageEntries(packageDir, "skills");
  const profession = text(raw.profession) || (isRecord(agent) ? text(agent.profession) : "");

  return {
    id: slug,
    name,
    subtitle: text(raw.display_subtitle) || text(raw.subtitle) || profession,
    description: text(raw.display_description) || text(raw.description) || text(raw.summary),
    defaultPrompt: text(raw.default_prompt),
    quickPrompts: strings(raw.quick_prompts),
    tags: strings(raw.tags),
    category:
      text(raw.category_id) ||
      profession ||
      "custom",
    avatar,
    avatarSrc: await avatarSrc(packageDir, avatar),
    primaryAgentId,
    agentCount: 1,
    skillCount,
    source: MY_EXPERTS_SOURCE,
    packageDir,
    packageRevision: await calculateMyExpertRevision(packageDir),
  };
}

async function toTeamCard(raw, packageDir, slug) {
  const primary = raw.primary_agent;
  const subagentsRaw = Array.isArray(raw.subagents) ? raw.subagents : [];
  const subagents = [];
  for (const role of subagentsRaw) {
    const id = roleId(role);
    if (!id) continue;
    subagents.push(await roleMember(role, packageDir, id));
  }
  const avatar = text(raw.avatar_url) || (isRecord(primary) ? text(primary.avatar_url) : "");
  const skillCount = await countPackageEntries(packageDir, "skills");
  const primaryAgentId = roleId(primary) || slug;
  const primaryMember = await roleMember(primary, packageDir, primaryAgentId, avatar);

  return {
    slug,
    name: text(raw.name) || roleTitle(primary, slug),
    summary: text(raw.display_description) || text(raw.summary) || text(raw.description),
    defaultPrompt: text(raw.default_prompt),
    quickPrompts: strings(raw.quick_prompts),
    tags: strings(raw.tags),
    language: text(raw.language) || "zh",
    avatar,
    avatarSrc: await avatarSrc(packageDir, avatar),
    primaryAgentId,
    primaryTitle: roleTitle(primary, ""),
    primaryMember,
    subagents,
    memberCount: 1 + subagents.length,
    agentCount: 1 + subagents.length,
    skillCount,
    source: MY_EXPERTS_SOURCE,
    packageDir,
    packageRevision: await calculateMyExpertRevision(packageDir),
  };
}

async function readPackage(packageDir, dirSlug) {
  const raw = await readJsonSafe(path.join(packageDir, "expert.json"));
  if (!isRecord(raw)) return null;
  const slug = safeSlug(raw.slug);
  if (!slug || slug !== dirSlug) return null;

  if (raw.type === "expert") {
    return { type: "expert", item: await toExpertCard(raw, packageDir, slug) };
  }
  if (raw.type === "team") {
    return { type: "team", item: await toTeamCard(raw, packageDir, slug) };
  }
  return null;
}

export async function readMyExpertsManifest() {
  const root = myExpertsDir();
  if (!existsSync(root)) return { version: 1, experts: [], teams: [] };

  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return { version: 1, experts: [], teams: [] };
  }

  const experts = [];
  const teams = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dirSlug = safeSlug(entry.name);
    if (!dirSlug) continue;
    const packageDir = path.join(root, dirSlug);
    const result = await readPackage(packageDir, dirSlug);
    if (!result) continue;
    if (result.type === "expert") experts.push(result.item);
    else teams.push(result.item);
  }

  return {
    version: 1,
    experts: experts.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN")),
    teams: teams.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN")),
  };
}
