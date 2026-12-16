import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { SessionStatus } from "@opencode-ai/sdk/v2/client";
import type { UIMessage } from "ai";
import type { ThreadStatus } from "@/lib/messages";

import {
  useSessionActivityStore,
  type RetryNetworkGate,
  type SessionActivityStatus,
  isRunningSessionActivityStatus,
} from "../status/session-activity-store";
import {
  isSessionRecoveryHaltedRun,
  sessionRecoveryKey,
  useSessionRecoveryStore,
  type SessionRecoveryRecord,
} from "../status/session-recovery-store";
import { statusKey, transcriptKey } from "../sync/sync-types";
import { deriveRenderedSessionMessages } from "./session-render-state";

export const IDLE_SESSION_STATUS: SessionStatus = { type: "idle" };
export const EMPTY_SESSION_TRANSCRIPT: UIMessage[] = [];

export function useSharedQueryState<T>(queryKey: readonly unknown[], fallback: T) {
  const query = useQuery<T, Error, T, readonly unknown[]>({
    queryKey,
    queryFn: async () => fallback,
    enabled: false,
  });
  return query.data ?? fallback;
}

export function deriveSessionRuntimePresentation(input: {
  activityStatus: SessionActivityStatus;
  liveStatus: SessionStatus;
  sending: boolean;
  /** 本轮的恢复记录。恢复判定「已中断/已放弃」时，运行中呈现必须让位给横幅。 */
  recovery?: Pick<SessionRecoveryRecord, "phase" | "pauseReason"> | null;
  /** 无网检测已本地结算：思考中 / 重试横幅让位给无网卡。 */
  retryNetworkGate?: RetryNetworkGate | null;
}): {
  activityRunning: boolean;
  chatStreaming: boolean;
  threadStatus: ThreadStatus;
} {
  // 恢复条已经在说「本轮到此为止」，同一屏就不能再有第二个说法。此前两者各读各的
  // store，于是「正在思考…」「停止」按钮与「执行已中断」横幅可以同时在场；run 机的
  // interrupted 终态负责让它真正结算，这里负责让呈现立刻收敛。
  // 无网 gate 同构：abort 可能因断网挂起，引擎仍报 retry，但本地已判定不可达。
  // 判据是「呈现为运行中」而非「占用引擎」：waiting 期引擎在等用户回答，reload 仍会
  // 打断本轮（故 isBusySessionActivityStatus 含它），但这里不能把等待画成流式输出。
  const halted = isSessionRecoveryHaltedRun(input.recovery) || input.retryNetworkGate != null;
  const activityRunning = !halted && isRunningSessionActivityStatus(input.activityStatus);
  const retrying = !halted && input.liveStatus.type === "retry";
  // chatStreaming 刻意不含 waiting：HITL 等待期引擎在等人，不产出，composer 应保持可交互。
  const chatStreaming = input.sending || activityRunning || retrying;
  // threadStatus 需要区分 waiting 与 ready：
  // - ready：引擎空闲、无 HITL 等待、本轮已完成 → UI 显示「已完成」
  // - streaming：引擎在跑 or HITL 等待 → UI 显示「执行中」
  // waiting 期 chatStreaming=false（composer 可交互），但 threadStatus 必须是 streaming
  // 否则消息列表会误判 run 已完成（runFinished = !isStreaming）。
  const waiting = !halted && input.activityStatus === "waiting";
  const threadStatus = input.sending
    ? "submitted"
    : retrying
      ? "retrying"
      : activityRunning || waiting
        ? "streaming"
        : "ready";
  return { activityRunning, chatStreaming, threadStatus };
}

/** The single React read model for one canonical conversation runtime. */
export function useSessionRuntimeState(input: {
  workspaceId: string;
  sessionId: string;
  snapshotStatus?: SessionStatus;
  sending: boolean;
}) {
  const activityStatus = useSessionActivityStore(
    (state) => state.statusesByWorkspaceId[input.workspaceId]?.[input.sessionId] ?? "idle",
  );
  const retryNetworkGate = useSessionActivityStore(
    (state) => state.recordsByWorkspaceId[input.workspaceId]?.[input.sessionId]?.retryNetworkGate ?? null,
  );
  const recovery = useSessionRecoveryStore(
    (state) => state.records[sessionRecoveryKey(input.workspaceId, input.sessionId)] ?? null,
  );
  const transcriptState = useSharedQueryState<UIMessage[]>(
    transcriptKey(input.workspaceId, input.sessionId),
    EMPTY_SESSION_TRANSCRIPT,
  );
  const liveStatus = useSharedQueryState(
    statusKey(input.workspaceId, input.sessionId),
    input.snapshotStatus ?? IDLE_SESSION_STATUS,
  );
  const presentation = deriveSessionRuntimePresentation({
    activityStatus,
    liveStatus,
    sending: input.sending,
    recovery,
    retryNetworkGate,
  });
  const renderedMessages = useMemo(
    () => deriveRenderedSessionMessages({ transcriptState }),
    [transcriptState],
  );

  return {
    activityStatus,
    retryNetworkGate,
    recovery,
    transcriptState,
    liveStatus,
    renderedMessages,
    ...presentation,
  };
}
