// 系统技能云更新通道（组 C）——「待应用」状态与 engineStart 前的应用（方案 v3）。
//
// 组 C = 必装系统技能去掉豁免的组 A（见 system-skill-policy.mjs）。渲染层对账
// 命中更新后只做「下载进主进程缓存 + 标记待应用」，字节落在 assets-proxy 的
// 磁盘缓存（scope=install-packages）。主进程在 engineStart **之前**把待应用项
// 幂等应用到共享技能目录——避免运行中重写被 opencode watcher 监听的目录
// （违反「引擎只启动一次」不变量）。
//
// 状态文件：`~/.mobilework/preset-skill-pending-apply.json`（数组）。条目形如
// `{ skillId, assetId, version, markedAt }`。assetId 未登记（空串）时不产生条目，
// 机制天然 inert。
//
// 全部 fail-open：状态文件缺失/损坏按空、缓存未命中/安装失败保留待应用项、
// 任何异常不阻断启动（下次启动或下次轮询自愈；inspect 与缓存写入幂等）。

import { readFile, rename, rm } from "node:fs/promises";

import { mobileworkPresetSkillPendingApplyPath } from "@openwork/mobilework-paths";

import { writeFileDurable } from "./atomic-write.mjs";
import { removeWithRetry, renameWithRetry } from "./skill-filesystem.mjs";
import { installSkillZipPackage } from "./engine.mjs";
import { readCachedInstallPackageZip } from "./assets-proxy.mjs";
import { writePresetVersionRecord } from "./preset-versions.mjs";

const pendingApplyFileOps = { rename, rm };

/** @typedef {{ skillId: string, assetId: string, version: string, markedAt: number }} PendingRequiredSkillApply */

/**
 * 单条待应用项解析：skillId / assetId 非空字符串、version 为字符串、markedAt
 * 为有限数字，任一不满足即视为非法返回 null。
 *
 * @param {unknown} value
 * @returns {PendingRequiredSkillApply | null}
 */
function parseEntry(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = /** @type {{ skillId?: unknown, assetId?: unknown, version?: unknown, markedAt?: unknown }} */ (value);
  const skillId = typeof raw.skillId === "string" ? raw.skillId.trim() : "";
  const assetId = typeof raw.assetId === "string" ? raw.assetId.trim() : "";
  if (!skillId || !assetId) return null;
  if (typeof raw.version !== "string") return null;
  if (typeof raw.markedAt !== "number" || !Number.isFinite(raw.markedAt)) return null;
  return { skillId, assetId, version: raw.version.trim(), markedAt: raw.markedAt };
}

/**
 * 读全部待应用项。文件缺失 / 损坏 / 条目非法一律 fail-open 返回空数组
 * （状态非真相源：下次轮询重新标记，缓存与安装幂等自愈）。
 *
 * @param {{ homeDir?: string }} [options]
 * @returns {Promise<PendingRequiredSkillApply[]>}
 */
export async function readPendingRequiredSkillApplies({ homeDir } = {}) {
  const file = mobileworkPresetSkillPendingApplyPath(homeDir);
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return [];
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn(
      `[required-skill-sync] ${file} is corrupt; treating as empty (next check rewrites it)`,
      error instanceof Error ? error.message : String(error),
    );
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const entries = [];
  for (const value of parsed) {
    const entry = parseEntry(value);
    if (entry) entries.push(entry);
  }
  return entries;
}

/**
 * 原子写（落盘安全）：委托 writeFileDurable，rename/remove 走 Windows 瞬态锁
 * 重试变体（与 preset-versions.mjs 同款教训）。
 *
 * @param {string} file
 * @param {string} content
 */
async function writeFileAtomic(file, content) {
  await writeFileDurable(file, content, {
    rename: (from, to) => renameWithRetry(pendingApplyFileOps, from, to),
    remove: (target) => removeWithRetry(pendingApplyFileOps, target),
  });
}

// 读-改-写必须串行：多个技能的标记/清除可能并发，并发读改写会丢更新。
/** @type {Promise<unknown>} */
let mutateChain = Promise.resolve();

/**
 * 把一次对状态文件的读-改-写排进串行链，返回该次操作的结果。
 * @template T
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
function enqueuePendingApplyMutation(run) {
  const queued = mutateChain.then(run);
  mutateChain = queued.catch(() => undefined);
  return queued;
}

/** 原子写整份待应用列表（路径与序列化集中一处，避免各写入点各写一遍）。 */
function writePendingApplies(homeDir, entries) {
  return writeFileAtomic(
    mobileworkPresetSkillPendingApplyPath(homeDir),
    `${JSON.stringify(entries, null, 2)}\n`,
  );
}

/**
 * 串行化的读-改-写。
 *
 * @param {(entries: PendingRequiredSkillApply[]) => PendingRequiredSkillApply[]} mutate
 * @param {{ homeDir?: string }} [options]
 * @returns {Promise<PendingRequiredSkillApply[]>}
 */
function mutatePendingApplies(mutate, { homeDir } = {}) {
  return enqueuePendingApplyMutation(async () => {
    const entries = await readPendingRequiredSkillApplies({ homeDir });
    const next = mutate(entries);
    await writePendingApplies(homeDir, next);
    return next;
  });
}

/**
 * 标记某个系统技能包「已预下载、待 engineStart 前应用」。按 skillId upsert
 * （同一技能已有条目时覆盖为最新 assetId/version）。非法输入直接抛错，由调用方
 * （IPC）决定错误形态。
 *
 * @param {{ skillId?: string, assetId?: string, version?: string, markedAt?: number }} input
 * @param {{ homeDir?: string }} [options]
 * @returns {Promise<PendingRequiredSkillApply>}
 */
export function markRequiredSkillPackagePendingApply(input, { homeDir } = {}) {
  return enqueuePendingApplyMutation(async () => {
    const entry = parseEntry({
      skillId: input?.skillId,
      assetId: input?.assetId,
      version: input?.version ?? "",
      markedAt: input?.markedAt ?? Date.now(),
    });
    if (!entry) {
      throw new Error("pending apply requires { skillId, assetId, version, markedAt }");
    }
    const entries = await readPendingRequiredSkillApplies({ homeDir });
    const next = entries.filter((item) => item.skillId !== entry.skillId);
    next.push(entry);
    await writePendingApplies(homeDir, next);
    return entry;
  });
}

/**
 * 清除某个系统技能的待应用项（应用成功后调用；不存在则无操作）。
 *
 * @param {string} skillId
 * @param {{ homeDir?: string }} [options]
 * @returns {Promise<void>}
 */
export function clearRequiredSkillPackageApply(skillId, { homeDir } = {}) {
  const id = String(skillId ?? "").trim();
  if (!id) return Promise.resolve();
  return mutatePendingApplies(
    (entries) => entries.filter((entry) => entry.skillId !== id),
    { homeDir },
  ).then(() => undefined);
}

/**
 * engineStart 前把待应用项幂等应用到共享技能目录：逐项读缓存 zip → 装到共享
 * 技能目录（overwrite:true）→ 写 preset-versions.json → 清待应用项。
 *
 * 失败（缓存未命中 / 非法 zip / 安装错误）保留待应用项、计入 failed，不抛错
 * （fail-open，不阻断启动；下次启动或重新标记后自愈）。
 *
 * 依赖只声明本函数实际用到的能力（安装只管成败、读缓存按 assetId/version 取字节、写记录返回值不看），
 * 这样测试可以注入极简替身，而不必伪造整个安装器/版本记录模块的返回类型。
 *
 * @param {{
 *   projectDir?: string,
 *   homeDir?: string,
 *   installSkillZip?: (projectDir: string, bytes: Uint8Array, options: { id: string, overwrite: boolean }) => Promise<{ ok: boolean, error?: string }>,
 *   readCachedZip?: (input: { assetId: string, version: string }) => Promise<Uint8Array | null>,
 *   writeRecord?: (assetId: string, record: { version: string, checkedAt: number, failCount: number }) => Promise<unknown>,
 *   now?: () => number,
 * }} [options]
 * @returns {Promise<{ ok: boolean, applied: string[], failed: string[] }>}
 */
export async function applyPendingRequiredSkillPackages(options = {}) {
  const homeDir = options.homeDir;
  const projectDir = options.projectDir;
  const installSkillZip = options.installSkillZip ?? installSkillZipPackage;
  const readCachedZip = options.readCachedZip ?? readCachedInstallPackageZip;
  const writeRecord = options.writeRecord ?? writePresetVersionRecord;
  const now = options.now ?? Date.now;

  const entries = await readPendingRequiredSkillApplies({ homeDir });
  const applied = [];
  const failed = [];
  for (const entry of entries) {
    let bytes;
    try {
      bytes = await readCachedZip({ assetId: entry.assetId, version: entry.version });
    } catch {
      bytes = null;
    }
    if (!bytes) {
      // 缓存未命中（被淘汰 / 尚未下载）：保留待应用项，等下次轮询重新下载。
      failed.push(entry.skillId);
      continue;
    }
    let result;
    try {
      result = await installSkillZip(projectDir, bytes, { id: entry.skillId, overwrite: true });
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!result?.ok) {
      failed.push(entry.skillId);
      continue;
    }
    await writeRecord(entry.assetId, {
      version: entry.version,
      checkedAt: now(),
      failCount: 0,
    }).catch(() => undefined);
    await clearRequiredSkillPackageApply(entry.skillId, { homeDir });
    applied.push(entry.skillId);
  }
  return { ok: failed.length === 0, applied, failed };
}
