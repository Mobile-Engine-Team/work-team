/**
 * A logical prompt run is wider than an engine busy/idle pulse.
 *
 * OpenCode may emit idle while it is still between title generation and the
 * assistant run. We therefore correlate lifecycle events with the stable user
 * message id and only finish after both terminal facts are true:
 *
 *   1. the output reached a terminal outcome, either normally or through a
 *      deliberate policy or user abort;
 *   2. the engine has reported idle and output finalization has completed.
 */
export type SessionRunPhase =
  | "idle"
  | "preparing"
  | "submitted"
  | "running"
  | "responding"
  | "stopping"
  | "finalizing";

/**
 * 一次 generation 的输出终局。
 *
 * `interrupted` 与 `policy-blocked` 都是「没有正常完成的 assistant 消息」，但成因
 * 相反：策略拦截是我们主动叫停，中断是这一轮没跑完。两者都必须是**终态** —— 少了
 * `interrupted` 这一档，被恢复判定为中断的 run 会永远停在 `pending`，
 * `canFinalizeSessionRun` 永假、run 永不结算，于是「正在思考…」与「执行已中断」
 * 横幅同屏矛盾，会话也不会被释放。
 */
export type SessionRunOutputOutcome =
  | "pending"
  | "completed"
  | "policy-blocked"
  | "interrupted"
  | "user-stopped";

export type SessionRunTerminationIntent = "policy-blocked" | "user-stopped";

/**
 * Context compaction is orthogonal to the run phase, not another phase.
 *
 * The engine can compact mid-run (the token threshold trips between steps, the
 * generation keeps going) or at a run boundary (a context overflow forces a
 * compact-and-retry). Either way the run's identity — its generation — does not
 * change, so modelling compaction as a phase would have to duplicate every
 * phase it can overlap with. It rides along as a second axis instead, and every
 * transition that ends a run resets it here rather than at each call site.
 */
export type SessionRunContextPhase = "normal" | "compacting";

export type SessionRunState = {
  generation: string | null;
  phase: SessionRunPhase;
  engineIdle: boolean;
  outputOutcome: SessionRunOutputOutcome;
  contextPhase: SessionRunContextPhase;
  terminationIntent: SessionRunTerminationIntent | null;
};

type NormalizedSessionRunStatus = "idle" | "running" | "retry";

export const idleSessionRun = (): SessionRunState => ({
  generation: null,
  phase: "idle",
  engineIdle: true,
  outputOutcome: "pending",
  contextPhase: "normal",
  terminationIntent: null,
});

function normalizeSessionRunStatus(status: unknown): NormalizedSessionRunStatus {
  if (typeof status === "string") {
    if (status === "busy" || status === "running") return "running";
    if (status === "retry") return "retry";
    return "idle";
  }

  if (!status || typeof status !== "object") return "idle";
  const type = "type" in status ? status.type : undefined;
  if (type === "busy" || type === "running") return "running";
  if (type === "retry") return "retry";
  return "idle";
}

export function isActiveSessionRunStatus(status: unknown): boolean {
  const normalized = normalizeSessionRunStatus(status);
  return normalized === "running" || normalized === "retry";
}

/** 引擎仍在重试脉冲上。无网 gate 期间这类状态不得把本地已结算的 run 重新点亮。 */
export function isRetrySessionRunStatus(status: unknown): boolean {
  return normalizeSessionRunStatus(status) === "retry";
}

/** 本地 run 状态机认为仍在进行中（轮询/快照对账不得提前清掉）。 */
export function isLocalRunInProgress(state: SessionRunState): boolean {
  return state.generation !== null && state.phase !== "idle";
}

export function beginSessionRun(generation: string): SessionRunState {
  return {
    generation,
    phase: "preparing",
    engineIdle: false,
    outputOutcome: "pending",
    contextPhase: "normal",
    terminationIntent: null,
  };
}

/**
 * 同一逻辑 run 的身份随引擎插入的 user 消息前移。
 *
 * 自动上下文压缩（auto compaction）会在 run 中段插入 synthetic user 消息
 * （compaction part / compaction_continue 续跑提示）并以其为后续 assistant 的
 * parentID 续跑。generation 若停在最初的真实 prompt，完成帧匹配
 * （markSessionRunAssistantCompleted 要求 parentID === generation）、recovery
 * 登记（registerRun 已跟随最新 user 消息）与 transcript 翻案分类三方身份就此
 * 分叉，run 永远拿不到 outputOutcome —— 「正在回复…」常驻的事故根因。
 *
 * 只许前移不许回退：opencode 消息 id 字典序即时间序（registerRun 同口径），
 * 回退会让迟到的旧帧改写新一轮身份。
 *
 * 迁移窗口是整个 run 存活期（live phases），**不看 outputOutcome**：压缩插入下一条
 * synthetic user 消息时，引擎会把上一段 assistant 以 finish=stop + time.completed
 * 收尾，该完成帧 parentID === 当时的 generation，于是 outputOutcome 在 run 中段就被
 * 提前锁成 completed（反向早结算）。若此时冻结 generation，后续 synthetic 续跑消息
 * 只有 registerRun 跟随、run 状态机不跟随，两方身份分叉，finalizer 的 recovery 守卫
 * （recovery.messageId !== generation → return）会把同 run 的漂移误判为更新一轮的
 * recovery 而永久空转——「正在回复…」常驻（见 fix-record
 * 2026-08-07-run-stuck-finalizing-generation-frozen-after-early-lock）。
 *
 * finalizing / stopping 拒绝迁移：旧 finalizer 不得跟随进更新一轮的身份（防劫持语义
 * 由 phase 承担，而非 outcome）。synthetic 续跑消息都到达于引擎 busy 的 live phase，
 * 窗口足够。
 */
export function migrateSessionRunGeneration(
  state: SessionRunState,
  nextGeneration: string,
): SessionRunState {
  if (state.generation === null) return state;
  if (state.phase === "idle" || state.phase === "finalizing" || state.phase === "stopping") {
    return state;
  }
  if (!nextGeneration || nextGeneration <= state.generation) return state;
  return { ...state, generation: nextGeneration };
}

/**
 * The engine started compacting this session's context.
 *
 * Ignored for an idle run: a late or replayed `compaction.started` (SSE
 * reconnect, a delayed frame after the run already finished) must not light up
 * a finished session as busy — nothing would arrive afterwards to clear it.
 */
export function markSessionRunCompacting(state: SessionRunState): SessionRunState {
  if (state.phase === "idle") return state;
  return { ...state, contextPhase: "compacting" };
}

/** Compaction finished (or the run ended). Safe to apply to any state. */
export function markSessionRunCompacted(state: SessionRunState): SessionRunState {
  if (state.contextPhase === "normal") return state;
  return { ...state, contextPhase: "normal" };
}

export function submitSessionRun(state: SessionRunState, generation: string): SessionRunState {
  if (state.generation !== generation) return state;
  return { ...state, phase: "submitted", engineIdle: false };
}

export function markSessionRunBusy(state: SessionRunState): SessionRunState {
  return {
    ...state,
    phase: state.phase === "responding" || state.phase === "stopping"
      ? state.phase
      : "running",
    engineIdle: false,
  };
}

export function markSessionRunOutput(state: SessionRunState): SessionRunState {
  if (state.phase === "idle" || state.phase === "stopping") return state;
  return { ...state, phase: "responding" };
}

/**
 * A visible token disproves a paused/interrupted verdict for this generation.
 *
 * This is intentionally narrow: it only revives a run when the recovery that
 * reported `paused/interrupted` and the current run state refer to the same
 * generation. If the run identity has already migrated forward (auto compaction),
 * the token is treated as ordinary output for the current generation instead of
 * resurrecting the old one.
 */
export function resumeInterruptedSessionRunFromOutput(
  state: SessionRunState,
  generation: string,
): SessionRunState {
  if (!generation || state.phase === "stopping") return state;
  if (state.phase === "idle" && state.generation === null) {
    return { ...beginSessionRun(generation), phase: "responding" };
  }
  // The local run has already moved to a newer generation (e.g. auto compaction)
  // or this is a late event for a different run. Do not resurrect the stale
  // recovery; just record the visible output against the current generation.
  if (state.generation !== generation) return markSessionRunOutput(state);
  // A terminal outcome other than interrupted cannot be disproven by late output.
  // Fall back to normal output marking so we do not resurrect a completed run.
  if (state.outputOutcome !== "pending" && state.outputOutcome !== "interrupted") {
    return markSessionRunOutput(state);
  }
  return {
    ...state,
    phase: "responding",
    engineIdle: false,
    outputOutcome: "pending",
    terminationIntent: null,
  };
}

export function markSessionRunStopping(
  state: SessionRunState,
  generation: string,
  intent: SessionRunTerminationIntent = "policy-blocked",
): SessionRunState {
  if (
    state.generation !== generation
    || state.phase === "idle"
    || state.phase === "finalizing"
  ) return state;
  return { ...state, phase: "stopping", terminationIntent: intent };
}

export function markSessionRunAssistantCompleted(
  state: SessionRunState,
  parentMessageId: string | null | undefined,
): SessionRunState {
  if (!state.generation || state.generation !== parentMessageId) return state;
  return {
    ...state,
    outputOutcome: "completed",
    phase: state.engineIdle ? "finalizing" : state.phase,
  };
}

/**
 * A policy gate ended this generation without a normal completed assistant
 * message. The reason is part of the canonical run outcome so recovery can
 * distinguish a deliberate MAF stop from an accidental stream interruption.
 */
export function markSessionRunPolicyBlocked(state: SessionRunState): SessionRunState {
  if (!state.generation || state.phase === "idle") return state;
  return {
    ...state,
    outputOutcome: "policy-blocked",
    terminationIntent: "policy-blocked",
    phase: state.engineIdle ? "finalizing" : state.phase,
  };
}

/** The user explicitly ended this generation before normal assistant completion. */
export function markSessionRunUserStopped(state: SessionRunState): SessionRunState {
  if (!state.generation || state.phase === "idle") return state;
  return {
    ...state,
    outputOutcome: "user-stopped",
    terminationIntent: "user-stopped",
    phase: state.engineIdle ? "finalizing" : state.phase,
  };
}

/**
 * 恢复流程判定这一轮已经中断，且不会自动续跑（见 isSessionRecoveryHaltedRun）。
 *
 * 与 policy-blocked 同构地只在有 generation 且非 idle 时生效；已经拿到正常完成
 * 结局的 run 不被降级——迟到的恢复事件不能把一次成功的回合改写成中断。
 */
export function markSessionRunInterrupted(state: SessionRunState): SessionRunState {
  if (!state.generation || state.phase === "idle") return state;
  if (state.outputOutcome !== "pending") return state;
  return { ...state, outputOutcome: "interrupted", phase: "finalizing" };
}

/**
 * 引擎进入 idle 时的 run 状态转换。
 *
 * 引擎在 HITL 等待（权限确认 / 用户提问）期间会主动上报 idle——引擎没有在计算，
 * 但 run 也没有真的结束：工具调用停在服务端 Deferred 上，等用户拍板后恢复。
 * 此时若 outputOutcome 已被前一段 assistant 的完成帧锁成 completed，
 * 纯按 outputOutcome !== "pending" 推进 phase 到 finalizing，
 * 就会出现「等权限期间会话闪回已完成→用户批准后又回到执行中」的抖动。
 *
 * `waitingForApproval` 守卫：存在待处理 HITL 请求时，outputOutcome 虽已终局，
 * 但 phase 保持当前值不推进——真正的完成必须同时满足：
 *   1. outputOutcome 为终态（completed / policy-blocked / interrupted / user-stopped）
 *   2. 引擎 idle
 *   3. 无待处理 HITL 请求
 * 三者齐备才进入 finalizing。
 */
export function markSessionRunEngineIdle(
  state: SessionRunState,
  waitingForApproval: boolean = false,
): SessionRunState {
  if (state.phase === "idle") return state;
  // A run without a generation is an externally-started/legacy run. There is
  // no local prompt identity to correlate, so the engine idle remains its
  // terminal signal.
  if (state.generation === null) return idleSessionRun();
  const stopConfirmed = state.phase === "stopping";
  const outputOutcome = stopConfirmed && state.outputOutcome === "pending"
    ? state.terminationIntent ?? "policy-blocked"
    : state.outputOutcome;
  const shouldFinalize = outputOutcome !== "pending" && !waitingForApproval;
  return {
    ...state,
    engineIdle: true,
    outputOutcome,
    phase: shouldFinalize ? "finalizing" : state.phase,
  };
}

/**
 * Seed from a point-in-time snapshot. An idle snapshot cannot terminate an
 * identified local generation because a newer SSE event may already be live.
 */
export function seedSessionRunFromStatus(
  state: SessionRunState,
  status: unknown,
  assistantOutput: boolean,
): SessionRunState {
  if (!isActiveSessionRunStatus(status)) return state.generation ? state : idleSessionRun();
  const busy = markSessionRunBusy(state);
  return assistantOutput ? markSessionRunOutput(busy) : busy;
}

/** Apply a realtime engine status observation to the current generation. */
export function observeSessionRunStatus(
  state: SessionRunState,
  status: unknown,
  waitingForApproval: boolean = false,
): SessionRunState {
  return isActiveSessionRunStatus(status)
    ? markSessionRunBusy(state)
    : markSessionRunEngineIdle(state, waitingForApproval);
}

export function canFinalizeSessionRun(
  state: SessionRunState,
  waitingForApproval: boolean = false,
): boolean {
  if (state.generation === null || state.outputOutcome === "pending") return false;
  // HITL 等待守卫：引擎 idle 但存在待处理 HITL 请求时，不算真正完成。
  if (waitingForApproval) return false;
  // 中断是恢复流程的终局判定，而走到那一步往往正是因为引擎侧不会再有 idle 可等
  // （流断了、重试耗尽、引擎无响应）。此时仍要求 engineIdle，run 就永远结算不了，
  // 会话会带着「运行中」的标识僵在侧栏里。
  return state.engineIdle || state.outputOutcome === "interrupted" || state.outputOutcome === "user-stopped";
}

export function markSessionRunFinalizing(
  state: SessionRunState,
  generation: string,
  waitingForApproval: boolean = false,
): SessionRunState {
  if (state.generation !== generation || !canFinalizeSessionRun(state, waitingForApproval)) return state;
  return { ...state, phase: "finalizing" };
}

export function completeSessionRun(
  state: SessionRunState,
  generation?: string,
): SessionRunState {
  if (generation && state.generation !== generation) return state;
  return idleSessionRun();
}
