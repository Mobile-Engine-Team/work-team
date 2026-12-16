/**
 * 壳文档 origin 从 `file://` 迁到 `mobilework-shell://app` 时，旧 origin 的
 * localStorage 一次性搬到新 origin。
 *
 * 为什么必须迁：localStorage 里有服务器 token/端口、当前工作区、会话视图状态
 * 和一批偏好；origin 一变这些就全部读不到，用户会看到「登录还在、界面回到初始」。
 *
 * 流程：
 * 1. 主进程在创建主窗口前，用一个隐藏的 file:// 空白页读出旧 origin 的
 *    localStorage（Chromium 的 file:// 页面共享同一 origin 的 storage）。
 * 2. 壳 preload 在主世界脚本之前通过同步 IPC 拿到快照并写入新 origin；写完后
 *    send 一条 done，主进程落盘 marker，后续启动不再读旧 storage。
 *
 * 旧 origin 的数据不删除，回滚旧版本仍可用。本模块保持纯函数/常量，便于 preload
 * 导入而不拉进 Electron 主进程依赖。
 */

export const SHELL_STORAGE_MIGRATION_MARKER = "shell-storage-migration.v1.done";
export const SHELL_STORAGE_MIGRATION_REQUEST = "mobilework:shell-storage-migration";
export const SHELL_STORAGE_MIGRATION_DONE = "mobilework:shell-storage-migration-done";

/**
 * 解析隐藏页返回的 `Object.entries(localStorage)` JSON。
 *
 * 只接受 `[string, string]` 对；坏条目丢弃。整个 JSON 不可解析时返回 null，
 * 让调用方按「本次不迁移、下次重试」处理。
 *
 * @param {unknown} raw
 * @returns {[string, string][] | null}
 */
export function normalizeShellStorageEntries(raw) {
  if (typeof raw !== "string" || !raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  /** @type {[string, string][]} */
  const entries = [];
  for (const item of parsed) {
    if (!Array.isArray(item) || item.length !== 2) continue;
    const [key, value] = item;
    if (typeof key === "string" && typeof value === "string") {
      /** @type {[string, string]} */
      const pair = [key, value];
      entries.push(pair);
    }
  }
  return entries;
}

/**
 * 把快照写进目标 storage 的实现由 preload 内联（浏览器侧没有 Storage 类型可注入）；
 * 这里只保留同一条过滤规则，主进程与 preload 对「什么算合法条目」不会漂移。
 *
 * @param {unknown} entry
 * @returns {[string, string] | null}
 */
export function normalizeShellStorageEntry(entry) {
  if (!Array.isArray(entry) || entry.length !== 2) return null;
  const [key, value] = entry;
  if (typeof key !== "string" || typeof value !== "string") return null;
  /** @type {[string, string]} */
  const pair = [key, value];
  return pair;
}
