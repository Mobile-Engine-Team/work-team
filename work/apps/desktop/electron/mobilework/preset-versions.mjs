// 内置 preset 动态更新的版本记录（docs/prd/builtin-preset-dynamic-update.md §3.3）。
//
// `~/.mobilework/preset-versions.json`（mobileworkPresetVersionsPath）记录每个
// assetId 的「已安装云包版本 + 最近检查时刻 + 连续失败次数」，是状态 B/C 判定的
// 本地运行时状态；manifest 的 version 是随安装器冻结的静态声明，双文件有意分离。
//
// 语义（与渲染层 preset-update-check.ts 的 PresetVersionRecord 对齐）：
// - `version`：已安装的云包版本，仅安装成功后推进（本模块只如实读写）；
// - `checkedAt`：最近一次检查完成时刻（成功与失败都推进）；
// - `failCount`：连续失败次数，检查成功清零。
// version 允许为空串（「检查过但从未装过云包」的失败退避记录）。
//
// 键 assetId 来自环境映射（preset-asset-mapping.mjs），同一 preset 在 uat/prod
// 下键不同，记录天然隔离。homeDir 约定同 expert-catalog.mjs：缺省走 os.homedir()
// （dev 下为重定向后的隔离 HOME），测试显式传入。

import { readFile, rename, rm } from "node:fs/promises";

import { mobileworkPresetVersionsPath } from "@openwork/mobilework-paths";

import { writeFileDurable } from "./atomic-write.mjs";
import { removeWithRetry, renameWithRetry } from "./skill-filesystem.mjs";

const presetFileOps = { rename, rm };

/**
 * 单条记录解析：version 非字符串 / checkedAt 非有限数字视为非法返回 null；
 * failCount 容错为非负整数（缺省 0）。version 允许空串。
 *
 * @param {unknown} value
 * @returns {{ version: string, checkedAt: number, failCount: number } | null}
 */
function parseRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = /** @type {{ version?: unknown, checkedAt?: unknown, failCount?: unknown }} */ (value);
  if (typeof raw.version !== "string") return null;
  if (typeof raw.checkedAt !== "number" || !Number.isFinite(raw.checkedAt)) return null;
  const failCount = typeof raw.failCount === "number" && Number.isInteger(raw.failCount) && raw.failCount >= 0
    ? raw.failCount
    : 0;
  return { version: raw.version.trim(), checkedAt: raw.checkedAt, failCount };
}

/**
 * 读全部版本记录。文件缺失 / 损坏 / 条目非法一律 fail-open 返回空对象
 * （记录非真相源：下次检查重判、下载缓存与目录 inspect 幂等自愈）。
 *
 * @param {{ homeDir?: string }} [options]
 * @returns {Promise<Record<string, { version: string, checkedAt: number, failCount: number }>>}
 */
export async function readPresetVersionRecords({ homeDir } = {}) {
  const file = mobileworkPresetVersionsPath(homeDir);
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return {};
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn(
      `[preset-versions] ${file} is corrupt; treating as empty (next check rewrites it)`,
      error instanceof Error ? error.message : String(error),
    );
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  /** @type {Record<string, { version: string, checkedAt: number, failCount: number }>} */
  const records = {};
  for (const [assetId, value] of Object.entries(parsed)) {
    const id = String(assetId ?? "").trim();
    const record = parseRecord(value);
    if (!id || !record) continue;
    records[id] = record;
  }
  return records;
}

/**
 * 原子写（落盘安全）：委托 writeFileDurable，rename/remove 走 Windows 瞬态锁
 * 重试变体（与 expert-catalog.mjs 同款教训）。
 *
 * @param {string} file
 * @param {string} content
 */
async function writeFileAtomic(file, content) {
  await writeFileDurable(file, content, {
    rename: (from, to) => renameWithRetry(presetFileOps, from, to),
    remove: (target) => removeWithRetry(presetFileOps, target),
  });
}

// 读-改-写 upsert 必须串行：checkPresetUpdates 对多个 asset 并行 writeRecord，
// 并发读改写会丢更新（后写者覆盖先写者的 key）。
let upsertChain = Promise.resolve();

/**
 * upsert 单条版本记录（读-改-写全量文件，进程内串行化）。非法输入直接抛错，
 * 由调用方（IPC）决定错误形态。
 *
 * @param {string} assetId
 * @param {{ version: string, checkedAt: number, failCount?: number }} record
 * @param {{ homeDir?: string }} [options]
 * @returns {Promise<{ version: string, checkedAt: number, failCount: number }>}
 */
export function writePresetVersionRecord(assetId, record, { homeDir } = {}) {
  const run = upsertChain.then(async () => {
    const id = String(assetId ?? "").trim();
    if (!id) throw new Error("assetId is required");
    const sanitized = parseRecord(record);
    if (!sanitized) {
      throw new Error("record must be { version: string, checkedAt: number, failCount: number }");
    }
    const records = await readPresetVersionRecords({ homeDir });
    records[id] = sanitized;
    await writeFileAtomic(mobileworkPresetVersionsPath(homeDir), `${JSON.stringify(records, null, 2)}\n`);
    return sanitized;
  });
  upsertChain = run.catch(() => undefined);
  return run;
}
