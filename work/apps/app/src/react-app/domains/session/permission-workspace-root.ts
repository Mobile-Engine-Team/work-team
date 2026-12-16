/**
 * 权限判定用的「当前空间」根目录。
 *
 * 子智能体的权限请求会上浮到根会话展示，但请求自带的是子会话 id；目录登记通常只
 * 有根会话那一份。先按请求会话解析，拿不到再沿父链回落 —— 拿不到根时判定层会按
 * 「证明不了在空间内」保守处理，不能因为查错会话把空间内编辑误判成越界。
 */
import { resolveSessionDirectory } from "@/app/lib/session-directory-registry";
import { resolveRootSessionId } from "@/app/lib/session-parent-registry";

export function resolvePermissionWorkspaceRoot(
  workspaceId: string,
  sessionId: string,
): string | null {
  if (!workspaceId || !sessionId) return null;
  const direct = resolveSessionDirectory(workspaceId, sessionId);
  if (direct) return direct;
  const root = resolveRootSessionId(workspaceId, sessionId);
  if (!root || root === sessionId) return null;
  return resolveSessionDirectory(workspaceId, root) ?? null;
}
