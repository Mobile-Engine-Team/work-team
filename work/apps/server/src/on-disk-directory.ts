/**
 * 服务端的「目录身份」装配（fs 绑定）：realpath + **磁盘真实大小写** + 共享身份键。
 *
 * 为什么需要磁盘拼写归一：桌面端登记表把工作区路径归一小写（`normalizeWorkspaceKey`，为的是
 * mac/Linux 上大写路径不被误拒），引擎上报的却是磁盘真实大小写。在不区分大小写的平台上，身份键
 * 折叠大小写（`directoryComparisonKey`）就能对上；但 Linux 大小写敏感，折叠会把两个真实目录合并，
 * 因此刻意不折——两侧只能靠**重拼成磁盘拼写**收敛。这层就是那个重拼（逐层 readdir，best-effort）。
 *
 * 组合顺序：realpath（解符号链接）→ 磁盘拼写 → 规范形 + 平台折叠（包内）。
 * 结果按输入路径缓存：事件流按帧判定会反复问同一个目录（44+ 目录 × 每帧），readdir 不能每帧付。
 */
import { readdirSync } from "node:fs";

import {
  directoryComparisonKey,
  onDiskDirectorySpellingBestEffort,
} from "@openwork/mobilework-paths/directory-identity";

import { realpathBestEffort } from "./session-aggregate.js";

const spellingCache = new Map<string, string>();
/**
 * 每层目录的 readdir 结果缓存（`null` = 读不到）。批量场景（一次 reload 枚举 1000 个会话目录）
 * 里所有叶子共享同一批祖先，逐层 readdir 若每路径都真读盘，实测 1000 条要 12.6s；按层缓存后
 * 只剩「每个唯一祖先一次」+ 内存查表。
 */
const entriesCache = new Map<string, readonly string[] | null>();

function readDirectoryEntries(
  directory: string,
  options?: { refresh?: boolean },
): readonly string[] {
  if (!options?.refresh) {
    const cached = entriesCache.get(directory);
    if (cached === null) throw new Error(`ENOENT: ${directory}`);
    if (cached !== undefined) return cached;
  }
  try {
    const entries = readdirSync(directory);
    entriesCache.set(directory, entries);
    return entries;
  } catch (error) {
    entriesCache.set(directory, null);
    throw error;
  }
}

/**
 * 磁盘真实大小写（逐层 readdir 重拼）。任一层读不到（权限/不存在）→ 整条保持原拼写，
 * 与 `onDiskDirectorySpellingBestEffort` 的 best-effort 语义一致，不新增失败面。
 */
export function onDiskDirectorySpelling(directory: string): string {
  const cached = spellingCache.get(directory);
  if (cached !== undefined) return cached;
  const spelled = onDiskDirectorySpellingBestEffort(directory, readDirectoryEntries);
  spellingCache.set(directory, spelled);
  return spelled;
}

/**
 * 只有**本机绝对路径**才做 realpath + 磁盘拼写：
 * - 相对路径（测试夹具、调用方给的片段）语义本来就依赖 cwd，强解成绝对会把调用方认的目录换掉；
 * - 异平台形态（POSIX 上收到 `C:\ws`、Windows 上收到 `/ws`）不是本机路径，解析结果没有意义。
 * 这两种情况原样返回——与引入磁盘拼写归一之前的键语义一致。
 */
function isLocalAbsolutePath(directory: string): boolean {
  if (directory.startsWith("/")) return process.platform !== "win32";
  if (process.platform === "win32" && /^[a-zA-Z]:[\\/]/.test(directory)) return true;
  if (process.platform === "win32" && directory.startsWith("\\\\")) return true;
  return false;
}

/**
 * 引擎实例/工作区目录的**请求与展示拼写**：realpath → 磁盘真实大小写。
 * 发给引擎的 `?directory=`、诊断快照、touched 记录都用它，保证与引擎自己上报的拼写一致。
 */
export function engineDirectoryPath(directory: string): string {
  if (!isLocalAbsolutePath(directory)) return directory;
  return onDiskDirectorySpelling(realpathBestEffort(directory));
}

/** 引擎实例目录的**身份键**：{@link engineDirectoryPath} → 规范形 + 平台折叠。 */
export function engineDirectoryKey(directory: string, platform?: string): string {
  return directoryComparisonKey(engineDirectoryPath(directory), platform ? { platform } : {});
}

/** 注入给 `directoryWithin` / `findLongestOwningIndex` 的 `spelling`（与调用方的 realpath 组合）。 */
export function engineDirectorySpelling(directory: string): string {
  return onDiskDirectorySpelling(directory);
}

/**
 * 引擎重启后目录可能被删除/重建（大小写随之可能变化），缓存必须失效——与
 * `resetTouchedOpencodeDirectories` 同一时机调用。
 */
export function resetOnDiskDirectorySpellingCache(): void {
  spellingCache.clear();
  entriesCache.clear();
}
