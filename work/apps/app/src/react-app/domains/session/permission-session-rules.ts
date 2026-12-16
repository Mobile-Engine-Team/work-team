import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import { notifyHitlPresentation } from "./hitl-presentation";
/**
 * 会话规则集缓存（只读镜像）。
 *
 * 用途只有一个：判断「引擎里已有显式 deny」时，自动放行不得越过它（守则 HITL-10）。
 * 引擎在每次工具调用前都会按最新规则求值，deny 请求根本不会变成 pending；本缓存
 * 覆盖的是「请求已挂起、随后又被 deny」的窄窗口。
 *
 * 写入点：打开会话时（`ensureSessionAskRuleset`）与新建会话后的播种。
 * 不做持久化：应用重启后未打开的会话没有缓存，按「没有 deny」处理 —— 此时引擎
 * 的 live 求值已经保证 deny 生效。
 */
import type { SessionPermissionRuleset } from "./permission-ruleset";

const cache = new Map<string, SessionPermissionRuleset>();

function key(workspaceId: string, sessionId: string): string {
  return `${workspaceId}::${sessionId}`;
}

export function setCachedSessionRuleset(
  workspaceId: string,
  sessionId: string,
  ruleset: SessionPermissionRuleset,
): void {
  if (!workspaceId || !sessionId) return;
  cache.set(key(workspaceId, sessionId), ruleset);
  notifyHitlPresentation();
}

export function getCachedSessionRuleset(
  workspaceId: string,
  sessionId: string,
): SessionPermissionRuleset | undefined {
  if (!workspaceId || !sessionId) return undefined;
  return cache.get(key(workspaceId, sessionId));
}

export function clearCachedSessionRuleset(workspaceId: string, sessionId: string): void {
  if (cache.delete(key(workspaceId, sessionId))) notifyHitlPresentation();
}

export function __resetSessionRulesetCacheForTest(): void {
  cache.clear();
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  cache.clear();
  notifyHitlPresentation();
});
