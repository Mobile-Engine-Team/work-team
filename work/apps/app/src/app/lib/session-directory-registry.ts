import { subscribeIdentityRevocation } from "./execution-identity";
/**
 * 会话真实目录注册表：`${workspaceId}:${sessionId}` → directory（trim 后的原始串）。
 *
 * opencode 的 pending 权限/提问挂在会话所在目录的实例上（默认工作区常见
 * per-session 子目录 `<root>/<dirId>`），按工作区 root 拉快照会拿到空列表。
 * 各写入源（SSE session.updated、快照 seed、路由挂载）把会话真实目录登记到这里，
 * 供唯一的快照读取路径 refreshPendingHitlRequests 解析；解析不到时该路径跳过读写，
 * 绝不用错误作用域的空列表覆盖缓存。
 */

const sessionDirectories = new Map<string, string>();
const pendingReads = new Map<string, Set<{ current: boolean }>>();

/** 只持有本次读取的资格；删除或改目录会撤销旧读取，结束即释放。 */
export function captureSessionDirectoryRead(workspaceId: string, sessionId: string) {
  const key = registryKey(workspaceId, sessionId);
  const owner = { current: true };
  const reads = pendingReads.get(key) ?? new Set<{ current: boolean }>();
  pendingReads.set(key, reads);
  reads.add(owner);
  return {
    isCurrent: () => owner.current,
    release: () => {
      reads.delete(owner);
      if (!reads.size && pendingReads.get(key) === reads) pendingReads.delete(key);
    },
  };
}

function revokePendingReads(key: string) {
  for (const read of pendingReads.get(key) ?? []) read.current = false;
  pendingReads.delete(key);
}

function registryKey(workspaceId: string, sessionId: string) {
  return `${workspaceId}:${sessionId}`;
}

export function registerSessionDirectory(workspaceId: string, sessionId: string, directory: string | null | undefined) {
  const trimmed = directory?.trim();
  if (!trimmed) return;
  const key = registryKey(workspaceId, sessionId);
  const current = sessionDirectories.get(key);
  if (current !== trimmed) revokePendingReads(key);
  sessionDirectories.set(key, trimmed);
}

export function resolveSessionDirectory(workspaceId: string, sessionId: string): string | null {
  return sessionDirectories.get(registryKey(workspaceId, sessionId)) ?? null;
}

export function forgetSessionDirectory(workspaceId: string, sessionId: string) {
  const key = registryKey(workspaceId, sessionId);
  revokePendingReads(key);
  sessionDirectories.delete(key);
}

/** 测试用：清空整张注册表。 */
export function resetSessionDirectoryRegistry() {
  for (const key of pendingReads.keys()) revokePendingReads(key);
  sessionDirectories.clear();
}

subscribeIdentityRevocation(resetSessionDirectoryRegistry);
