import { runWithBudget } from "@/app/lib/backoff";

import { useSessionActivityStore } from "../status/session-activity-store";
import type { SessionRunTerminationIntent } from "../status/session-run-machine";
import { idleStatus } from "./sync-types";

export type SessionRunTerminationOutcome = SessionRunTerminationIntent;
export type SessionRunTerminationResult = "terminated" | "stale" | "unconfirmed";

/** 停止确认的重试节奏：引擎收下 abort 到状态翻成 idle 之间有真实延迟，一次查不到不代表没停。 */
const DEFAULT_STOP_CONFIRM_DELAYS_MS = [400, 1_200, 3_000] as const;

/** Stop one logical run and bridge the abort result into the canonical lifecycle. */
export async function terminateSessionRun(input: {
  workspaceId: string;
  sessionId: string;
  generation: string | null;
  outcome: SessionRunTerminationOutcome;
  abort: () => Promise<boolean>;
  confirmAuxiliaryStop?: () => Promise<boolean>;
  isSessionActive: () => Promise<boolean>;
  finalize: () => void | Promise<void>;
  /** 有界确认全部失败后的出口。不传则维持旧行为（停在 stopping 等实时 idle）。 */
  onStopUnconfirmed?: (generation: string) => void;
  /** 仅供测试注入，缩短确认节奏。 */
  confirmDelaysMs?: readonly number[];
  sleep?: (delayMs: number) => Promise<void>;
}): Promise<SessionRunTerminationResult> {
  const activity = useSessionActivityStore.getState();
  if (activity.getRun(input.workspaceId, input.sessionId).generation !== input.generation) {
    return "stale";
  }

  // Start the engine abort immediately, but do not publish a stopping intent
  // until any independent replay/recovery owner also confirms cancellation.
  // Otherwise a realtime idle could falsely finalize a run that the server is
  // still scheduled to replay.
  const earlyAbort = input.confirmAuxiliaryStop
    ? (async () => {
        try {
          return (await input.abort()) === true;
        } catch {
          return false;
        }
      })()
    : null;
  if (input.confirmAuxiliaryStop) {
    let auxiliaryStopConfirmed = false;
    try {
      auxiliaryStopConfirmed = (await input.confirmAuxiliaryStop()) === true;
    } catch {
      // Unknown is not stopped. Keep the current run available for another
      // explicit termination attempt.
    }
    if (!auxiliaryStopConfirmed) {
      await earlyAbort;
      const current = useSessionActivityStore.getState();
      return current.getRun(input.workspaceId, input.sessionId).generation === input.generation
        ? "unconfirmed"
        : "stale";
    }
  }

  if (input.generation) {
    activity.markRunStopping(input.workspaceId, input.sessionId, input.generation, input.outcome);
  }

  let abortAccepted = earlyAbort ? await earlyAbort : false;
  if (!earlyAbort) {
    try {
      abortAccepted = (await input.abort()) === true;
    } catch {
      // A timed-out request may still have reached the server. Confirm against
      // authoritative session status before deciding whether the run stopped.
    }
  }

  let stopConfirmed = abortAccepted;
  if (!stopConfirmed) {
    const delays = input.confirmDelaysMs ?? DEFAULT_STOP_CONFIRM_DELAYS_MS;
    // 第 1 次确认立即执行(前导 0),声明的 delay 是两次确认之间的间隔;
    // 确认总次数 = 1 + delays.length,与原手写循环逐字等价。
    const outcome = await runWithBudget<true | "stale">({
      label: "session-run-stop-confirm",
      delays: [0, ...delays],
      sleepFn: input.sleep,
      attempt: async () => {
        try {
          if (!(await input.isSessionActive())) return true;
        } catch {
          // Unknown is not idle: keep polling within the bounded schedule.
        }
        if (useSessionActivityStore.getState().getRun(input.workspaceId, input.sessionId).generation !== input.generation) {
          return "stale";
        }
        return undefined;
      },
    });
    if (outcome === "stale") return "stale";
    stopConfirmed = outcome === true;
  }

  const current = useSessionActivityStore.getState();
  if (current.getRun(input.workspaceId, input.sessionId).generation !== input.generation) {
    return "stale";
  }
  if (!stopConfirmed) {
    if (input.generation) input.onStopUnconfirmed?.(input.generation);
    return "unconfirmed";
  }

  if (input.generation) {
    if (input.outcome === "user-stopped") {
      current.markRunUserStopped(input.workspaceId, input.sessionId);
    } else {
      current.markRunPolicyBlocked(input.workspaceId, input.sessionId);
    }
  }
  current.setRunStatus(input.workspaceId, input.sessionId, idleStatus);
  await input.finalize();
  return "terminated";
}
