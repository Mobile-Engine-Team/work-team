import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
/**
 * 确认队列（SRS v1.1 4.1.5）：同一时刻只呈现一个权限确认框，L3 优先，同级按到达顺序。
 *
 * 稳定激活是这里的关键：只在「当前没有激活项」时选一次，已激活的卡在应答/失效前
 * 不换人 —— 否则用户正读着 L2，后到的 L3 会把卡顶掉，点击落空。
 *
 * 队列只装权限卡。沙箱审批与提问面板在 `session-surface` 里按优先级串行
 * （沙箱审批恒为 L3，优先于 L2 权限卡；L3 权限卡优先于沙箱），见方案 D6。
 */
import type { PermissionLevel } from "@openwork/types/permission-levels";
import { permissionLevelRank } from "@openwork/types/permission-levels";

export type ConfirmationEntry = {
  id: string;
  level: PermissionLevel;
  receivedAt: number;
};

const activeBySession = new Map<string, string>();

function key(workspaceId: string, sessionId: string): string {
  return `${workspaceId}::${sessionId}`;
}

/**
 * 选出当前应显示的确认项。
 *
 * - 上一轮激活项仍在候选里 → 原样保留（稳定激活）；
 * - 否则取等级最高、同级最早到达的一项并记为激活项；
 * - 候选为空 → 清掉激活记录并返回 null。
 */
export function selectActiveConfirmation(
  workspaceId: string,
  sessionId: string,
  entries: readonly ConfirmationEntry[],
): ConfirmationEntry | null {
  if (entries.length === 0) {
    activeBySession.delete(key(workspaceId, sessionId));
    return null;
  }
  const sessionKey = key(workspaceId, sessionId);
  const active = activeBySession.get(sessionKey);
  if (active) {
    const stillThere = entries.find((entry) => entry.id === active);
    if (stillThere) return stillThere;
  }
  let best = entries[0]!;
  for (const entry of entries) {
    const rankDelta = permissionLevelRank(entry.level) - permissionLevelRank(best.level);
    if (rankDelta > 0 || (rankDelta === 0 && entry.receivedAt < best.receivedAt)) {
      best = entry;
    }
  }
  activeBySession.set(sessionKey, best.id);
  return best;
}

/** 某条确认被应答/失效后主动释放（缓存清理之外的第二道保险）。 */
export function releaseActiveConfirmation(
  workspaceId: string,
  sessionId: string,
  id: string,
): void {
  const sessionKey = key(workspaceId, sessionId);
  if (activeBySession.get(sessionKey) === id) activeBySession.delete(sessionKey);
}

export function __resetConfirmationQueueForTest(): void {
  activeBySession.clear();
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  activeBySession.clear();
});
