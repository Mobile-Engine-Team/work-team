import type { QueryClient } from "@tanstack/react-query";
import type { SessionStatus } from "@opencode-ai/sdk/v2/client";

import { getSessionRecovery, isSessionRecoverySuppressedPhase } from "../status/session-recovery-store";
import { isLiveStatus } from "./event-router";
import { statusKey } from "./sync-types";

/**
 * 快照/对账回写会话 status 的唯一入口（SSE 事件与发送埋点不走这里——它们
 * 是实时信号，直接写缓存）。
 *
 * 快照里的 status 是「抓取时刻」的值，落到缓存时可能已陈旧（引擎刚翻 busy，
 * 或 SSE 的 session.status busy 已先一步到达）。缓存里的 live 状态
 * （busy/retry）只来自实时信号：发送埋点（seedOptimisticUserMessage）或
 * SSE 事件。规则：
 *
 * - 快照可以把 idle「点亮」为 live（他端在跑时快照是唯一信号）；
 * - 快照不得把 live「熄灭」为 idle —— 熄灭权只属于实时信号（SSE
 *   session.idle / 发送失败清理）。否则首发后的定时快照（seedLatestSnapshot）
 *   与挂载时的快照播种会把「思考中」打成 出现→消失→再出现 的闪烁。
 *
 * 唯一例外：恢复对账的权威结算（settlingMessageId 与当前 recovery 记录同
 * run）——重连后的新鲜抓取，允许熄灭。messageId 不匹配说明对账途中用户又
 * 发了新消息，缓存里的 live 属于更新的 run，仍跳过。
 *
 * 返回是否真正写入。false 表示快照 status 被判为陈旧，调用方不应再用它降
 * 级其它派生状态（如 seedSessionRun）。
 */
export function seedSnapshotSessionStatus(
  queryClient: QueryClient,
  workspaceId: string,
  sessionId: string,
  status: SessionStatus,
  options?: { settlingMessageId?: string },
): boolean {
  const key = statusKey(workspaceId, sessionId);
  const current = queryClient.getQueryData<SessionStatus>(key);
  if (isLiveStatus(current) && !isLiveStatus(status)) {
    const recovery = getSessionRecovery(workspaceId, sessionId);
    // 与 seedSessionState / reconciler 里 recoveringMessageId 同一口径：
    // exhausted / fatal / stopped / policy-blocked 的记录不再代表在跑的 run。
    const recoveryLive = recovery !== null
      && recovery.phase !== "exhausted"
      && recovery.phase !== "fatal"
      && !isSessionRecoverySuppressedPhase(recovery.phase);
    if (recoveryLive && recovery.messageId !== options?.settlingMessageId) {
      return false;
    }
  }
  queryClient.setQueryData(key, status);
  return true;
}
