import { lstatSync, realpathSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, resolve, sep } from "node:path";

import { mobileworkWorkdirOwnershipPath } from "./index.mjs";
import { directoryComparisonIsCaseSensitive, directoryWithin } from "./directory-identity.mjs";

/**
 * 机器级工作目录属主账本：纯规则与文件 IO 的单一事实源
 * （docs/designs/windows-multi-account-isolation.md §5）。
 *
 * 桌面（legacy-claim 首登领取回填）与服务端（授权互斥执行）共用本模块，
 * 两侧禁止再写第二份规范化/判定算法。互斥三规则：
 * - occupied（R1）：候选 == 他人条目 —— A 已授权/创建的目录 B 不可再授权；
 * - inside_other（R2）：候选在他人条目之下 —— 不得授权他人树内部；
 * - covers_other（R3）：他人条目在候选之下 —— 不得授权罩住他人目录的祖先
 *   路径；「二者共用的父目录均不可授权」是 R3 的直接推论。
 * 同账号嵌套维持合法（默认根内建子工作区、自动化目录）。
 */

export const WORKDIR_OWNERSHIP_SCHEMA = 1;

/**
 * @typedef {Object} WorkdirOwnershipEntry
 * @property {string} path normalized absolute path
 * @property {string} ownerAccountId
 * @property {string} [workspaceId]
 * @property {"local"|"default"|"automation"|"relocate"|"migrate"} [origin]
 * @property {number} claimedAt
 */

function realpathWithMissingSuffix(value) {
  const missing = [];
  let current = value;
  while (true) {
    try {
      const existing = realpathSync(current);
      return missing.length > 0 ? resolve(existing, ...missing.reverse()) : existing;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      let absent = false;
      try {
        lstatSync(current);
      } catch (statError) {
        if (statError?.code !== "ENOENT") throw statError;
        absent = true;
      }
      if (!absent) throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      missing.push(basename(current));
      current = parent;
    }
  }
}

/** 已有路径解析真实目录；新路径只解析最近存在祖先，解析失败不放行。 */
export function normalizeOwnedPath(value) {
  const canonical = realpathWithMissingSuffix(resolve(value));
  return directoryComparisonIsCaseSensitive() ? canonical : canonical.toLowerCase();
}

/**
 * Find the first cross-account ownership conflict for `candidatePath` claimed
 * by `accountId`. Same-account entries (including the candidate itself) never
 * conflict: nesting inside one's own tree stays legal.
 * @param {string} candidatePath
 * @param {WorkdirOwnershipEntry[]} entries
 * @param {string} accountId
 * @returns {{ rule: "occupied" | "inside_other" | "covers_other", entry: WorkdirOwnershipEntry } | null}
 */
export function findOwnershipConflict(candidatePath, entries, accountId) {
  const candidate = normalizeOwnedPath(candidatePath);
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry.path !== "string" || !entry.path) continue;
    if (entry.ownerAccountId === accountId) continue;
    const owned = normalizeOwnedPath(entry.path);
    if (candidate === owned) return { rule: "occupied", entry };
    if (directoryWithin(candidate, owned, sep)) return { rule: "inside_other", entry };
    if (directoryWithin(owned, candidate, sep)) return { rule: "covers_other", entry };
  }
  return null;
}

/** 共享存储父目录及其祖先不能作为工作区，与账本是否已有条目无关。 */
export function isReservedWorkspaceParent(candidatePath, storageRoot) {
  return Boolean(storageRoot && directoryWithin(
    normalizeOwnedPath(storageRoot),
    normalizeOwnedPath(candidatePath),
    sep,
  ));
}

/** 历史条目与候选使用同一身份口径；误领的共享父目录条目不参与有效属主判定。 */
export function normalizeWorkdirOwnershipEntries(entries, storageRoot) {
  const normalized = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry.path !== "string" || !entry.path) continue;
    if (isReservedWorkspaceParent(entry.path, storageRoot)) continue;
    normalized.push({ ...entry, path: normalizeOwnedPath(entry.path) });
  }
  return normalized;
}

function findHistoricalOwnershipConflict(entries) {
  for (let index = 0; index < entries.length; index += 1) {
    const candidate = entries[index];
    const conflict = findOwnershipConflict(candidate.path, entries.slice(0, index), candidate.ownerAccountId);
    if (conflict) return conflict;
  }
  return null;
}

/**
 * 工作区准入的统一规则。历史版本可能误领整个共享父目录；这类无效条目
 * 不应继续阻止各账号在父目录下建立独立工作区，原有磁盘文件保持不动。
 */
export function findWorkspacePathConflict(candidatePath, entries, accountId, storageRoot) {
  if (isReservedWorkspaceParent(candidatePath, storageRoot)) {
    return { rule: "shared_parent", entry: null };
  }
  const normalizedEntries = normalizeWorkdirOwnershipEntries(entries, storageRoot);
  return findHistoricalOwnershipConflict(normalizedEntries)
    ?? findOwnershipConflict(candidatePath, normalizedEntries, accountId);
}

/**
 * Read ledger entries. Missing / corrupt / wrong-version files read as [] —
 * the first claim recreates the ledger.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<WorkdirOwnershipEntry[]>}
 */
export async function readWorkdirOwnershipEntries(env = process.env) {
  try {
    const parsed = JSON.parse(await readFile(mobileworkWorkdirOwnershipPath(env), "utf8"));
    if (parsed && parsed.version === WORKDIR_OWNERSHIP_SCHEMA && Array.isArray(parsed.entries)) {
      return parsed.entries;
    }
  } catch {
    // Missing / corrupt ledger = empty.
  }
  return [];
}

/**
 * Append/merge entries into the ledger (own entries for the same normalized
 * path are replaced; other accounts' entries are preserved untouched).
 * Atomic tmp+rename; per-process serialized. Desktop legacy-claim backfill is
 * the intended caller — the server-side store keeps its richer claim/release/
 * transfer semantics on top of the same file.
 * @param {WorkdirOwnershipEntry[]} newEntries
 * @param {NodeJS.ProcessEnv} [env]
 */
let appendTail = Promise.resolve();
export function appendWorkdirOwnershipEntries(newEntries, env = process.env) {
  const operation = async () => {
    const additions = Array.isArray(newEntries) ? newEntries : [];
    if (additions.length === 0) return;
    const existing = normalizeWorkdirOwnershipEntries(
      await readWorkdirOwnershipEntries(env),
      env.MOBILEWORK_WORKSPACE_STORAGE_ROOT,
    );
    const historyConflict = findHistoricalOwnershipConflict(existing);
    if (historyConflict) {
      throw new Error(`workdir ownership history conflict (${historyConflict.rule})`);
    }
    const byPath = new Map(existing.map((entry) => [entry.path, entry]));
    for (const entry of additions) {
      const normalized = normalizeOwnedPath(entry.path);
      const current = byPath.get(normalized);
      // 他人条目不覆盖：领取回填遇到已登记的其他账号条目时保留现状。
      if (current && current.ownerAccountId !== entry.ownerAccountId) continue;
      byPath.set(normalized, { ...entry, path: normalized });
    }
    const target = mobileworkWorkdirOwnershipPath(env);
    await mkdir(dirname(target), { recursive: true });
    const tmp = `${target}.tmp`;
    await writeFile(tmp, `${JSON.stringify({ version: WORKDIR_OWNERSHIP_SCHEMA, entries: [...byPath.values()] }, null, 2)}\n`, "utf8");
    try {
      await rename(tmp, target);
    } catch (error) {
      await rm(tmp, { force: true });
      throw error;
    }
  };
  const result = appendTail.then(operation, operation);
  appendTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
