import { terminateSessionRun } from "./session-run-termination";

/**
 * Bridge a MAF-owned abort into the canonical generation lifecycle.
 *
 * MAF blocking/degradation has no normal assistant `message.completed`, so it
 * must submit an explicit output-terminal fact after the abort request settles.
 *
 * 停不掉时**不伪造 idle**：模型连接可能仍在跑，假完成比僵住更糟。但也不能无限期停在
 * `stopping` —— 那正是「正在思考…」转个不停的来源。改为有界确认：按节奏复查权威状态，
 * 仍确认不了就通过 `onStopUnconfirmed` 给出一个明确的可观测状态（调用方把它落成
 * 「引擎无响应」的恢复记录，用户至少拿得到「结束本次执行」这个出口）。
 */
export async function terminateMafSessionRun(input: {
  workspaceId: string;
  sessionId: string;
  generation: string | null;
  abort: () => Promise<boolean>;
  isSessionActive: () => Promise<boolean>;
  finalize: () => void;
  /** 有界确认全部失败后的出口。不传则维持旧行为（停在 stopping 等实时 idle）。 */
  onStopUnconfirmed?: (generation: string) => void;
  /** 仅供测试注入，缩短确认节奏。 */
  confirmDelaysMs?: readonly number[];
  sleep?: (delayMs: number) => Promise<void>;
}): Promise<"terminated" | "stale" | "unconfirmed"> {
  if (!input.generation) return "stale";
  return terminateSessionRun({
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    generation: input.generation,
    outcome: "policy-blocked",
    abort: input.abort,
    isSessionActive: input.isSessionActive,
    finalize: input.finalize,
    confirmDelaysMs: input.confirmDelaysMs,
    onStopUnconfirmed: input.onStopUnconfirmed,
    sleep: input.sleep,
  });
}
