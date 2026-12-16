/**
 * Tracks which OpenCode directories have been "touched" (had at least one
 * request routed to them) since the current engine process (re)started.
 *
 * Why: opencode's `/instance/dispose` route boots the per-directory instance
 * first (middleware store.load) and only then tears it down. On a cold engine,
 * disposing a directory that was never requested forces a FULL instance boot
 * (config parse + plugin init, 60-120s+) just to throw it away — and the next
 * real request boots it again, doubling the stall. A directory untouched since
 * engine start has no instance at all, so dispose is a no-op in intent: its
 * first real request boots fresh and reads the latest config anyway.
 *
 * The set lives in the openwork-server process. It is reset by
 * `createManagedOpencodeServer` (managed-opencode.ts) whenever a new engine
 * process comes up, because an engine (re)start invalidates all instance state.
 * A fresh openwork-server process also starts with an empty set, which matches
 * a freshly spawned engine.
 */

import { engineDirectoryKey } from "./on-disk-directory.js";

const touchedDirectories = new Set<string>();

/**
 * 上游请求用的目录拼写（**传输值**，不是身份键）：OpenCode 按常规盘符路径
 * （`C:\Users\...`）存储/过滤 Windows 会话，而 Electron 可能把本地工作区持久化成
 * 扩展长度路径（`\\?\C:\Users\...`）；原样透传会让 OpenCode 返回空会话列表。
 * 只做「剥扩展前缀」这一件事——分隔符/大小写都不能改，否则就是改上游收到的参数。
 */
export function normalizeOpencodeDirectory(directory: string): string {
  if (process.platform === "win32") {
    return directory.replace(/^\\\\\?\\/, "").replace(/^\/\/\?\//, "");
  }
  return directory;
}

/**
 * 集合的**比较键**：目录身份口径（`engineDirectoryKey`：realpath + 磁盘真实大小写 + 平台折叠）。
 * 与传输值分开是必须的——同一物理目录可能以小写/别名拼写抵达（桌面端登记路径就是小写），
 * 用传输值当键会让一个目录占两条，reload 时多释放一次、activity 探测多扫一次。
 */
function touchedKey(directory: string): string {
  return engineDirectoryKey(directory);
}

export function markOpencodeDirectoryTouched(directory: string | null | undefined): void {
  const trimmed = directory?.trim() ?? "";
  if (!trimmed) return;
  touchedDirectories.add(touchedKey(trimmed));
}

/**
 * dispose 成功后移除 touched 标记。touched 的事实含义是「该目录可能有活
 * 实例，reload 时需要 dispose」——dispose 完成后该事实不再成立。不 unmark
 * 的话，activity 探测（touchedOnly 扇出）会在每次 reload 后把刚销毁的实例
 * 全部重新冷启动（dispose → 全量冷启动风暴的最后一条回路，2026-09-04 实证：
 * 切工作区触发 reload 后 1-2s 内 43 个实例被 activity 轮询重新拉起）。
 * dispose 失败的目标保持标记（实例可能仍存活，下轮 reload 还需重试）。
 */
export function unmarkOpencodeDirectory(directory: string | null | undefined): void {
  const trimmed = directory?.trim() ?? "";
  if (!trimmed) return;
  touchedDirectories.delete(touchedKey(trimmed));
}

export function hasOpencodeDirectoryBeenTouched(directory: string | null | undefined): boolean {
  const trimmed = directory?.trim() ?? "";
  if (!trimmed) return false;
  return touchedDirectories.has(touchedKey(trimmed));
}

export function resetTouchedOpencodeDirectories(): void {
  touchedDirectories.clear();
}
