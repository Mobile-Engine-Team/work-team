import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
/** @jsxImportSource react */
import { create } from "zustand";
import { formatMobileWorkError, type MobileWorkError } from "../../shared/errors/mobilework-error";

import { t } from "../../../../i18n";
import {
  beginSessionRun,
  canFinalizeSessionRun,
  completeSessionRun,
  idleSessionRun,
  isActiveSessionRunStatus,
  isLocalRunInProgress,
  isRetrySessionRunStatus,
  markSessionRunAssistantCompleted,
  markSessionRunCompacted,
  markSessionRunCompacting,
  markSessionRunFinalizing,
  markSessionRunInterrupted,
  markSessionRunOutput,
  markSessionRunPolicyBlocked,
  markSessionRunStopping,
  markSessionRunUserStopped,
  migrateSessionRunGeneration,
  observeSessionRunStatus,
  resumeInterruptedSessionRunFromOutput,
  seedSessionRunFromStatus,
  submitSessionRun,
  type SessionRunState,
  type SessionRunTerminationIntent,
} from "./session-run-machine";
import {
  resetSessionFailureCardDismissal,
  SESSION_FAILURE_CARD_SESSION_KEY,
} from "./session-failure-card-dismissal-store";
import {
  clearModelStreamWatch,
  migrateModelStreamWatchGeneration,
  startModelStreamWatch,
} from "./model-stream-watchdog";

export type SessionActivityStatus = "idle" | "thinking" | "responding" | "error" | "compacting" | "waiting";

/**
 * 「占用引擎、reload 会打断」的活动态判据(SSOT):thinking / responding / waiting /
 * compacting 算忙;idle / error 不算。reload 门禁(isWorkspaceBusy)、忙碌态对账
 * (reconcileWorkspaceBusy / applyPolledActivity)统一走这里,不再各自展开比较。
 *
 * **不要**拿它当「UI 呈现为运行中」的判据——那是 isRunningSessionActivityStatus。
 * 两者只差一个 waiting,合并会让 HITL 等待伪装成流式输出(见下)。
 */
export function isBusySessionActivityStatus(status: SessionActivityStatus): boolean {
  return status === "thinking"
    || status === "responding"
    || status === "waiting"
    || status === "compacting";
}

/** 消费逻辑运行的忙闲跳变；引擎的中途 idle 不会提前刷新任务结果。 */
export function subscribeWorkspaceActivitySettled(workspaceIds: readonly string[], onSettled: () => void) {
  return useSessionActivityStore.subscribe((state, previous) => {
    const settled = workspaceIds.some((workspaceId) => {
      const before = previous.statusesByWorkspaceId[workspaceId];
      const after = state.statusesByWorkspaceId[workspaceId];
      return before !== after && Object.entries(before ?? {}).some(([sessionId, status]) => (
        isBusySessionActivityStatus(status)
        && after?.[sessionId] !== undefined
        && !isBusySessionActivityStatus(after[sessionId])
      ));
    });
    if (settled) onSettled();
  });
}

/**
 * 「转录区呈现为运行中」的活动态判据(SSOT):thinking / responding / compacting 算
 * 运行中;waiting 刻意不算——HITL 等待期引擎在等人,不在产出。
 *
 * 与 isBusySessionActivityStatus(引擎占用 / reload 门禁)刻意分家:等待期 reload
 * 仍会打断本轮(故算 busy),但 UI 不该显示「正在思考」、不该按流式锁住 composer
 * 选择器与停止按钮(指南 §4.1 waiting 是展示覆盖态、§4.5 chatStreaming 不含
 * waiting)。曾因 busy 门禁 SSOT 收敛(#630)把两者合并,导致 waiting 被呈现成流式
 * 输出——两个事实只差一个状态,不等于是同一个事实。
 */
export function isRunningSessionActivityStatus(status: SessionActivityStatus): boolean {
  return status === "thinking"
    || status === "responding"
    || status === "compacting";
}

/**
 * 活跃（busy）会话计数——「退出前是否需要确认」等判定的唯一事实源。
 * 从 statusesByWorkspaceId 派生，与 isBusySessionActivityStatus 同口径（P1-5）。
 */
export function deriveBusySessionCount(
  statusesByWorkspaceId: Record<string, Record<string, SessionActivityStatus>>,
): number {
  let count = 0;
  for (const sessions of Object.values(statusesByWorkspaceId)) {
    for (const status of Object.values(sessions)) {
      if (isBusySessionActivityStatus(status)) count += 1;
    }
  }
  return count;
}

type SessionMessageRole = "assistant" | "system" | "user";

export type MarkAssistantOutputOptions = {
  allowUnknownMessageRole?: boolean;
  /** 仅由 paused/interrupted recovery 提供，用新输出恢复被过早结算的同一轮。 */
  resumeInterruptedGeneration?: string;
};

/** 重试阈值处网络检测不通后置的 gate:渲染层据此在重试横幅消失后改挂「只留重新发送」的横幅。 */
export type RetryNetworkGate = {
  /** 检测不可达的目标(如内网 origin),不可用时为 null。 */
  target: string | null;
  checkedAt: number;
};

/**
 * 进行中的一次上下文压缩。只在 `run.contextPhase === "compacting"` 期间有意义 ——
 * 状态本身由 run 状态机持有,这里只挂随它生灭的附属数据。
 *
 * `auto` = 引擎按 token 阈值自己触发(或撞上游超限后补压缩);`manual` = 用户执行
 * `/compact`。两者的交代方式不同:自动压缩需要解释「为什么我的上下文被动了」,
 * 手动压缩用户自己知道。
 */
export type SessionCompaction = {
  reason: "auto" | "manual";
  /**
   * 本次压缩开始的本地时间。快照对账据此把「已完成的 summary 消息」归属到具体
   * 某次压缩（created >= startedAt 才算本次的产物）——一次会话可以压缩多轮，
   * 没有这个时间锚，旧 summary 会误清新一轮压缩的进行态。
   */
  startedAt: number;
};

type SessionActivityRecord = {
  run: SessionRunState;
  errorActive: boolean;
  errorMessage: string | null;
  errorPresentation?: MobileWorkError | null;
  compaction: SessionCompaction | null;
  /**
   * 「待确认」展示态（Slice 5.5）：这两个字段是 react-query pending HITL 缓存
   * （`permissionKey`/`questionKey`，sync-registry.hasUnansweredHitl 的同一份事实）的
   * **镜像**——每个写入点都与缓存写入点一一成对：event-router 的 asked/replied 事件
   * （setWaitingRequest）、refreshPendingHitlRequests 快照重播种（replaceWaitingRequests）、
   * hitl-reply 应答收口（clearWaitingRequest——成功/stale 清缓存卡时同步清镜像；
   * replied 事件只是幂等再清，不能单押它：stale 时引擎根本不发，断流窗口内会丢）。
   * 例外仅两处刻意的引擎真值覆盖：后台工作区轮询的合成 id（POLL_WAITING_ID，非选中
   * 工作区没有 SSE 也没有 pending 缓存，无法走缓存派生）与 run 生命周期终结清理
   * （beginRun / completeRun / reconcile / 轮询对账）。
   * **不要**在引擎 idle / 非活跃 status 处自动清零：permission.asked 后引擎立刻报
   * session.idle（工具调用停在服务端 Deferred 上），那样会把等待中的会话闪回
   * idle/thinking；真正的退出由 replied 事件或快照重播种镜像缓存完成。
   */
  waitingPermissionIds: string[];
  waitingQuestionIds: string[];
  messageRoles: Record<string, SessionMessageRole>;
  retryNetworkGate: RetryNetworkGate | null;
};

type SessionLike = {
  id: string;
  status?: unknown;
  state?: unknown;
  runStatus?: unknown;
};

type SessionActivityStore = {
  recordsByWorkspaceId: Record<string, Record<string, SessionActivityRecord>>;
  statusesByWorkspaceId: Record<string, Record<string, SessionActivityStatus>>;
  getStatus: (workspaceId: string, sessionId: string) => SessionActivityStatus;
  getSessionError: (workspaceId: string, sessionId: string) => string | null;
  getRun: (workspaceId: string, sessionId: string) => SessionRunState;
  beginRun: (workspaceId: string, sessionId: string, generation: string) => void;
  /** 同一逻辑 run 的身份随引擎插入的 user 消息前移（见 migrateSessionRunGeneration）。 */
  migrateRunGeneration: (workspaceId: string, sessionId: string, nextGeneration: string) => void;
  markRunSubmitted: (workspaceId: string, sessionId: string, generation: string) => void;
  markAssistantCompleted: (workspaceId: string, sessionId: string, parentMessageId?: string | null) => void;
  markRunStopping: (
    workspaceId: string,
    sessionId: string,
    generation: string,
    intent?: SessionRunTerminationIntent,
  ) => void;
  markRunPolicyBlocked: (workspaceId: string, sessionId: string) => void;
  /** 恢复流程判定本轮已中断且不会自动续跑（generation 必须匹配，防止陈旧记录误伤新一轮）。 */
  markRunInterrupted: (workspaceId: string, sessionId: string, generation: string) => void;
  markRunUserStopped: (workspaceId: string, sessionId: string) => void;
  markRunFinalizing: (workspaceId: string, sessionId: string, generation: string) => void;
  completeRun: (workspaceId: string, sessionId: string, generation?: string) => void;
  canFinalizeRun: (workspaceId: string, sessionId: string) => boolean;
  seedWorkspaceSessions: (workspaceId: string, sessions: SessionLike[]) => void;
  seedSessionRun: (workspaceId: string, sessionId: string, status: unknown, assistantOutput: boolean) => void;
  setRunStatus: (workspaceId: string, sessionId: string, status: unknown) => void;
  markMessageRole: (workspaceId: string, sessionId: string, messageId: string, role: SessionMessageRole) => void;
  /** 返回是否被当成本轮的一次助手输出；仅 paused/interrupted 可从已结束状态恢复。 */
  markAssistantOutput: (workspaceId: string, sessionId: string, messageId?: string, options?: MarkAssistantOutputOptions) => boolean;
  setWaitingRequest: (workspaceId: string, sessionId: string, kind: "permission" | "question", requestId: string, waiting: boolean) => void;
  replaceWaitingRequests: (workspaceId: string, sessionId: string, kind: "permission" | "question", requestIds: string[]) => void;
  /**
   * 按 requestId 清等待镜像 —— 不需要知道镜像挂在哪个会话键下（扫该工作区全部
   * 记录）。HITL 应答收口（hitl-reply）专用：渲染层应答后引擎不一定再发
   * replied 事件（stale/断流丢失），镜像不能单押事件通道。
   */
  clearWaitingRequest: (workspaceId: string, kind: "permission" | "question", requestId: string) => void;
  setError: (workspaceId: string, sessionId: string, message?: string, presentation?: MobileWorkError) => void;
  clearError: (workspaceId: string, sessionId: string) => void;
  setRetryNetworkGate: (workspaceId: string, sessionId: string, gate: RetryNetworkGate) => void;
  clearRetryNetworkGate: (workspaceId: string, sessionId: string) => void;
  getRetryNetworkGate: (workspaceId: string, sessionId: string) => RetryNetworkGate | null;
  /** 压缩开始。reason 区分自动触发与用户 `/compact`。 */
  beginCompaction: (workspaceId: string, sessionId: string, reason: SessionCompaction["reason"]) => void;
  /** 压缩结束（成功或 run 终止）。 */
  endCompaction: (workspaceId: string, sessionId: string) => void;
  getCompaction: (workspaceId: string, sessionId: string) => SessionCompaction | null;
  removeSession: (workspaceId: string, sessionId: string) => void;
  /**
   * 以引擎实时状态为准修正一个工作区的忙碌态:凡是本地标记为忙、但不在
   * `engineBusySessionIds`(引擎确认在跑/等待)里的会话,一律置回 idle。
   * 用于清除被中断 / 已删除会话残留、永远收不到 idle 事件的陈旧忙碌状态。
   */
  reconcileWorkspaceBusy: (workspaceId: string, engineBusySessionIds: ReadonlySet<string>) => void;
  /** 捕获本次重载拥有的运行，返回仅在实际重载成功时执行的收尾动作。 */
  beginWorkspaceReload: (workspaceId: string) => () => void;
  /**
   * 低频轮询兜底:对**非选中**工作区,用一次引擎快照(执行中 busyIds / 待确认
   * waitingIds)整体校准该工作区的活跃态——命中的置忙/置等待,其余本地忙碌态清回
   * idle。不改动 error 态(SSE 设置的报错跨工作区切换时保留)。选中工作区仍走 SSE。
   */
  applyPolledActivity: (
    workspaceId: string,
    busyIds: ReadonlySet<string>,
    waitingIds: ReadonlySet<string>,
  ) => void;
};

/** 轮询兜底给「待确认」会话打的合成等待 id;被选中后 SSE 会用真实 id 覆盖。 */
const POLL_WAITING_ID = "__poll_waiting__";

const createRecord = (): SessionActivityRecord => ({
  run: idleSessionRun(),
  errorActive: false,
  errorMessage: null,
  errorPresentation: null,
  compaction: null,
  waitingPermissionIds: [],
  waitingQuestionIds: [],
  messageRoles: {},
  retryNetworkGate: null,
});

function sessionRunStatus(session: SessionLike) {
  return session.status ?? session.state ?? session.runStatus;
}

function statusForRecord(record: SessionActivityRecord): SessionActivityStatus {
  if (record.errorActive) return "error";
  if (record.waitingPermissionIds.length > 0 || record.waitingQuestionIds.length > 0) return "waiting";
  if (record.run.contextPhase === "compacting") return "compacting";
  if (record.run.phase === "idle") return "idle";
  // "thinking" 的语义是「本轮还没有任何可见输出」——渲染层据此顶「正在思考…」动画。
  // 收尾中的三个阶段都已经越过了那一刻：responding 有输出，finalizing 在排空门控，
  // stopping 是正在停止（此前落在 thinking 分支，于是一次停不掉的 abort 会让
  // 「正在思考…」永远转下去，与「执行已中断」横幅同屏矛盾）。
  return record.run.phase === "responding"
    || record.run.phase === "finalizing"
    || record.run.phase === "stopping"
    ? "responding"
    : "thinking";
}

function updateWorkspaceStatus(
  statusesByWorkspaceId: Record<string, Record<string, SessionActivityStatus>>,
  workspaceId: string,
  sessionId: string,
  status: SessionActivityStatus,
) {
  const current = statusesByWorkspaceId[workspaceId] ?? {};
  if (current[sessionId] === status) return statusesByWorkspaceId;
  return {
    ...statusesByWorkspaceId,
    [workspaceId]: {
      ...current,
      [sessionId]: status,
    },
  };
}

function updateRecord(
  state: Pick<SessionActivityStore, "recordsByWorkspaceId" | "statusesByWorkspaceId">,
  workspaceId: string,
  sessionId: string,
  updater: (record: SessionActivityRecord) => SessionActivityRecord,
) {
  const workspaceRecords = state.recordsByWorkspaceId[workspaceId] ?? {};
  const nextRecord = updater(workspaceRecords[sessionId] ?? createRecord());
  const status = statusForRecord(nextRecord);
  return {
    recordsByWorkspaceId: {
      ...state.recordsByWorkspaceId,
      [workspaceId]: {
        ...workspaceRecords,
        [sessionId]: nextRecord,
      },
    },
    statusesByWorkspaceId: updateWorkspaceStatus(state.statusesByWorkspaceId, workspaceId, sessionId, status),
  };
}

function removeValue(values: string[], value: string) {
  return values.filter((item) => item !== value);
}

function addValue(values: string[], value: string) {
  return values.includes(value) ? values : [...values, value];
}

function applyRunStatusToRecord(
  record: SessionActivityRecord,
  status: unknown,
  options: {
    source: "snapshot" | "realtime";
    assistantOutput?: boolean;
    clearRetryNetworkGate?: boolean;
  },
): SessionActivityRecord {
  // 无网 gate 已本地结算：引擎 abort / SSE 可能因断网挂起，后续 retry/busy
  // 不得把思考中复活。新一轮只经 beginRun 清 gate。
  if (record.retryNetworkGate && isActiveSessionRunStatus(status)) {
    return record;
  }
  const runActive = isActiveSessionRunStatus(status);
  // HITL 等待守卫：存在待处理权限/提问时，引擎 idle 不是真正的 run 结束——
  // 工具调用停在服务端 Deferred 上，等用户拍板后恢复。状态机据此不误判为 finalizing。
  const waitingForApproval = record.waitingPermissionIds.length > 0 || record.waitingQuestionIds.length > 0;
  return {
    ...record,
    run: options.source === "snapshot"
      ? seedSessionRunFromStatus(record.run, status, options.assistantOutput ?? false)
      : observeSessionRunStatus(record.run, status, waitingForApproval),
    errorActive: runActive ? false : record.errorActive,
    errorMessage: runActive ? null : record.errorMessage,
    errorPresentation: runActive ? null : record.errorPresentation,
    // waitingPermissionIds / waitingQuestionIds 刻意不随非活跃 status 清零——它们是
    // pending HITL 缓存的镜像（见 record 字段注释），权限等待期的 session.idle 是
    // 合法暂停而非等待结束；在此清零就是 asked→idle 顺序下 waiting 闪烁的来源。
    retryNetworkGate: runActive && options.clearRetryNetworkGate
      ? null
      : record.retryNetworkGate,
  };
}

export const useSessionActivityStore = create<SessionActivityStore>((set, get) => ({
  recordsByWorkspaceId: {},
  statusesByWorkspaceId: {},
  getStatus: (workspaceId, sessionId) => (
    get().statusesByWorkspaceId[workspaceId]?.[sessionId] ?? "idle"
  ),
  getSessionError: (workspaceId, sessionId) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();

    if (!workspace || !session) {
      return null;
    }

    const record = get().recordsByWorkspaceId[workspace]?.[session];

    if (!record?.errorActive) {
      return null;
    }

    return record.errorPresentation ? formatMobileWorkError(record.errorPresentation) : record.errorMessage;
  },
  getRun: (workspaceId, sessionId) => (
    get().recordsByWorkspaceId[workspaceId]?.[sessionId]?.run ?? idleSessionRun()
  ),
  beginRun: (workspaceId, sessionId, generation) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    const runGeneration = generation.trim();
    if (!workspace || !session || !runGeneration) return;
    clearModelStreamWatch(workspace, session);
    // 新一轮开始，上一条会话级错误已作废：它的「已处理」标记不能带到后面的错误上。
    resetSessionFailureCardDismissal(workspace, session, SESSION_FAILURE_CARD_SESSION_KEY);
    set((state) => updateRecord(state, workspace, session, (record) => ({
      ...record,
      run: beginSessionRun(runGeneration),
      errorActive: false,
      errorMessage: null,
      errorPresentation: null,
      waitingPermissionIds: [],
      waitingQuestionIds: [],
      retryNetworkGate: null,
    })));
  },
  migrateRunGeneration: (workspaceId, sessionId, nextGeneration) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    const runGeneration = nextGeneration.trim();
    if (!workspace || !session || !runGeneration) return;
    migrateModelStreamWatchGeneration(workspace, session, runGeneration);
    set((state) => updateRecord(state, workspace, session, (record) => ({
      ...record,
      run: migrateSessionRunGeneration(record.run, runGeneration),
    })));
  },
  markRunSubmitted: (workspaceId, sessionId, generation) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    const runGeneration = generation.trim();
    if (!workspace || !session || !runGeneration) return;
    startModelStreamWatch(workspace, session, runGeneration);
    set((state) => updateRecord(state, workspace, session, (record) => ({
      ...record,
      run: submitSessionRun(record.run, runGeneration),
    })));
  },
  markAssistantCompleted: (workspaceId, sessionId, parentMessageId) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return;
    set((state) => updateRecord(state, workspace, session, (record) => ({
      ...record,
      run: markSessionRunAssistantCompleted(record.run, parentMessageId),
    })));
  },
  markRunStopping: (workspaceId, sessionId, generation, intent) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    const runGeneration = generation.trim();
    if (!workspace || !session || !runGeneration) return;
    clearModelStreamWatch(workspace, session, runGeneration);
    set((state) => updateRecord(state, workspace, session, (record) => ({
      ...record,
      run: markSessionRunStopping(record.run, runGeneration, intent),
    })));
  },
  markRunPolicyBlocked: (workspaceId, sessionId) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return;
    clearModelStreamWatch(workspace, session);
    set((state) => updateRecord(state, workspace, session, (record) => ({
      ...record,
      run: markSessionRunPolicyBlocked(record.run),
    })));
  },
  markRunInterrupted: (workspaceId, sessionId, generation) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    const runGeneration = generation.trim();
    if (!workspace || !session || !runGeneration) return;
    clearModelStreamWatch(workspace, session, runGeneration);
    set((state) => updateRecord(state, workspace, session, (record) => (
      record.run.generation === runGeneration
        ? { ...record, run: markSessionRunInterrupted(record.run) }
        : record
    )));
  },
  markRunUserStopped: (workspaceId, sessionId) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return;
    set((state) => updateRecord(state, workspace, session, (record) => ({
      ...record,
      run: markSessionRunUserStopped(record.run),
    })));
  },
  markRunFinalizing: (workspaceId, sessionId, generation) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    const runGeneration = generation.trim();
    if (!workspace || !session || !runGeneration) return;
    set((state) => updateRecord(state, workspace, session, (record) => {
      const waitingForApproval = record.waitingPermissionIds.length > 0 || record.waitingQuestionIds.length > 0;
      return {
        ...record,
        run: markSessionRunFinalizing(record.run, runGeneration, waitingForApproval),
      };
    }));
  },
  completeRun: (workspaceId, sessionId, generation) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return;
    clearModelStreamWatch(workspace, session, generation);
    set((state) => updateRecord(state, workspace, session, (record) => ({
      ...record,
      run: completeSessionRun(record.run, generation),
      waitingPermissionIds: [],
      waitingQuestionIds: [],
    })));
  },
  canFinalizeRun: (workspaceId, sessionId) => {
    const record = get().recordsByWorkspaceId[workspaceId]?.[sessionId];
    if (!record) return false;
    const waitingForApproval = record.waitingPermissionIds.length > 0 || record.waitingQuestionIds.length > 0;
    return canFinalizeSessionRun(record.run, waitingForApproval);
  },
  seedWorkspaceSessions: (workspaceId, sessions) => {
    const id = workspaceId.trim();
    if (!id) return;
    set((state) => {
      let nextState = state;
      for (const session of sessions) {
        const sessionId = session.id.trim();
        if (!sessionId) continue;
        const status = sessionRunStatus(session);
        if (status === undefined || status === null) continue;
        nextState = {
          ...nextState,
          ...updateRecord(nextState, id, sessionId, (record) =>
            applyRunStatusToRecord(record, status, { source: "snapshot" }),
          ),
        };
      }
      return nextState;
    });
  },
  seedSessionRun: (workspaceId, sessionId, status, assistantOutput) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return;
    set((state) => updateRecord(state, workspace, session, (record) =>
      applyRunStatusToRecord(record, status, { source: "snapshot", assistantOutput }),
    ));
  },
  setRunStatus: (workspaceId, sessionId, status) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return;
    set((state) => updateRecord(state, workspace, session, (record) =>
      applyRunStatusToRecord(record, status, {
        source: "realtime",
        // busy 新一轮由 beginRun 清 gate；retry 续跑不得清，否则无网 abort
        // 卡住时后续 retry 事件会冲掉 gate、「思考中」复活。
        clearRetryNetworkGate: isActiveSessionRunStatus(status) && !isRetrySessionRunStatus(status),
      }),
    ));
  },
  markMessageRole: (workspaceId, sessionId, messageId, role) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    const message = messageId.trim();
    if (!workspace || !session || !message) return;
    set((state) => updateRecord(state, workspace, session, (record) => ({
      ...record,
      messageRoles: {
        ...record.messageRoles,
        [message]: role,
      },
    })));
  },
  markAssistantOutput: (workspaceId, sessionId, messageId, options) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    const message = messageId?.trim() ?? "";
    const resumeInterruptedGeneration = options?.resumeInterruptedGeneration?.trim();
    if (!workspace || !session) return false;
    // 判据先算再写：调用方（event-router.noteAssistantOutput）要拿这个结果决定
    // 「这是不是一次真的助手输出」，不能各自再实现一遍角色判据。
    const record = get().recordsByWorkspaceId[workspace]?.[session];
    if (!record || (record.run.phase === "idle" && !resumeInterruptedGeneration)) return false;
    if (message && record.messageRoles[message] && record.messageRoles[message] !== "assistant") return false;
    if (message && !record.messageRoles[message] && options?.allowUnknownMessageRole !== true) return false;
    set((state) => updateRecord(state, workspace, session, (current) => ({
      ...current,
      run: resumeInterruptedGeneration
        ? resumeInterruptedSessionRunFromOutput(current.run, resumeInterruptedGeneration)
        : markSessionRunOutput(current.run),
    })));
    return true;
  },
  setWaitingRequest: (workspaceId, sessionId, kind, requestId, waiting) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    const request = requestId.trim();
    if (!workspace || !session || !request) return;
    set((state) => updateRecord(state, workspace, session, (record) => {
      const key = kind === "permission" ? "waitingPermissionIds" : "waitingQuestionIds";
      return {
        ...record,
        [key]: waiting ? addValue(record[key], request) : removeValue(record[key], request),
      };
    }));
  },
  replaceWaitingRequests: (workspaceId, sessionId, kind, requestIds) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return;
    const ids = Array.from(new Set(requestIds.map((requestId) => requestId.trim()).filter(Boolean)));
    set((state) => updateRecord(state, workspace, session, (record) => ({
      ...record,
      [kind === "permission" ? "waitingPermissionIds" : "waitingQuestionIds"]: ids,
    })));
  },
  clearWaitingRequest: (workspaceId, kind, requestId) => {
    const workspace = workspaceId.trim();
    const request = requestId.trim();
    if (!workspace || !request) return;
    const key = kind === "permission" ? "waitingPermissionIds" : "waitingQuestionIds";
    set((state) => {
      const workspaceRecords = state.recordsByWorkspaceId[workspace];
      if (!workspaceRecords) return state;
      let next: Pick<SessionActivityStore, "recordsByWorkspaceId" | "statusesByWorkspaceId"> = state;
      let changed = false;
      for (const [sessionId, record] of Object.entries(workspaceRecords)) {
        if (!record[key].includes(request)) continue;
        next = updateRecord(next, workspace, sessionId, (current) => ({
          ...current,
          [key]: removeValue(current[key], request),
        }));
        changed = true;
      }
      return changed ? next : state;
    });
  },
  setError: (workspaceId, sessionId, message, presentation) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return;
    clearModelStreamWatch(workspace, session);
    // 新的一次会话级错误要重新出卡：上一次被用户处理过的标记只属于上一条错误。
    resetSessionFailureCardDismissal(workspace, session, SESSION_FAILURE_CARD_SESSION_KEY);
    set((state) => updateRecord(state, workspace, session, (record) => ({
      ...record,
      errorActive: true,
      errorMessage: presentation ? null : message || "Session failed",
      errorPresentation: presentation ?? null,
      run: idleSessionRun(),
    })));
  },
  clearError: (workspaceId, sessionId) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return;
    set((state) => updateRecord(state, workspace, session, (record) => ({
      ...record,
      errorActive: false,
      errorMessage: null,
      errorPresentation: null,
    })));
  },
  setRetryNetworkGate: (workspaceId, sessionId, gate) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return;
    set((state) => updateRecord(state, workspace, session, (record) => ({
      ...record,
      retryNetworkGate: gate,
      // 无网时 abort HTTP 可能永远等不到；本地立刻离开思考/忙碌，让无网卡顶上。
      errorActive: true,
      run: idleSessionRun(),
    })));
  },
  clearRetryNetworkGate: (workspaceId, sessionId) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return;
    set((state) => updateRecord(state, workspace, session, (record) => {
      if (!record.retryNetworkGate) return record;
      return { ...record, retryNetworkGate: null };
    }));
  },
  getRetryNetworkGate: (workspaceId, sessionId) => (
    get().recordsByWorkspaceId[workspaceId]?.[sessionId]?.retryNetworkGate ?? null
  ),
  beginCompaction: (workspaceId, sessionId, reason) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return;
    set((state) => updateRecord(state, workspace, session, (record) => {
      const run = markSessionRunCompacting(record.run);
      // 状态机拒绝了（run 已 idle，见 markSessionRunCompacting）：附属数据也不要挂，
      // 否则会留下一个没有状态支撑的孤儿。
      if (run === record.run) return record;
      return {
        ...record,
        run,
        compaction: { reason, startedAt: Date.now() },
        // 压缩开始说明这一轮还在跑：撤掉此前挂着的报错横幅。
        errorActive: false,
        errorMessage: null,
        errorPresentation: null,
      };
    }));
  },
  endCompaction: (workspaceId, sessionId) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return;
    set((state) => updateRecord(state, workspace, session, (record) => ({
      ...record,
      run: markSessionRunCompacted(record.run),
      compaction: null,
    })));
  },
  getCompaction: (workspaceId, sessionId) => {
    const record = get().recordsByWorkspaceId[workspaceId]?.[sessionId];
    // 以 run.contextPhase 为唯一判据：任何终止 run 的转移（completeRun / setError /
    // 引擎 idle / 轮询对账）都会把它归零，附属数据便随之失效，不需要在每个终止点
    // 再手写一次清理 —— 那正是重构前 `compacting` 布尔位散落 6 处的老问题。
    if (!record || record.run.contextPhase !== "compacting") return null;
    return record.compaction;
  },
  removeSession: (workspaceId, sessionId) => {
    const workspace = workspaceId.trim();
    const session = sessionId.trim();
    if (!workspace || !session) return;
    set((state) => {
      const workspaceRecords = state.recordsByWorkspaceId[workspace];
      const workspaceStatuses = state.statusesByWorkspaceId[workspace];
      if (!workspaceRecords?.[session] && !workspaceStatuses?.[session]) return state;
      const nextRecords = { ...(workspaceRecords ?? {}) };
      const nextStatuses = { ...(workspaceStatuses ?? {}) };
      delete nextRecords[session];
      delete nextStatuses[session];
      return {
        ...state,
        recordsByWorkspaceId: {
          ...state.recordsByWorkspaceId,
          [workspace]: nextRecords,
        },
        statusesByWorkspaceId: {
          ...state.statusesByWorkspaceId,
          [workspace]: nextStatuses,
        },
      };
    });
  },
  reconcileWorkspaceBusy: (workspaceId, engineBusySessionIds) => {
    const workspace = workspaceId.trim();
    if (!workspace) return;
    set((state) => {
      const statuses = state.statusesByWorkspaceId[workspace];
      if (!statuses) return state;
      let next: Pick<SessionActivityStore, "recordsByWorkspaceId" | "statusesByWorkspaceId"> = state;
      let changed = false;
      for (const [sessionId, status] of Object.entries(statuses)) {
        if (!isBusySessionActivityStatus(status) || engineBusySessionIds.has(sessionId)) continue;
        const record = state.recordsByWorkspaceId[workspace]?.[sessionId];
        if (record && isLocalRunInProgress(record.run)) continue;
        next = updateRecord(next, workspace, sessionId, (record) => ({
          ...record,
          run: idleSessionRun(),
          waitingPermissionIds: [],
          waitingQuestionIds: [],
          errorActive: false,
          errorMessage: null,
          errorPresentation: null,
        }));
        changed = true;
      }
      return changed ? next : state;
    });
  },
  beginWorkspaceReload: (workspaceId) => {
    const workspace = workspaceId.trim();
    const captured = get().recordsByWorkspaceId[workspace] ?? {};
    return () => {
      const current = get();
      const affected = Object.entries(captured).filter(([sessionId, original]) => {
        const record = current.recordsByWorkspaceId[workspace]?.[sessionId];
        const sameRun = original.run.generation === null
          ? record?.run === original.run
          : record?.run.generation === original.run.generation;
        return sameRun && isBusySessionActivityStatus(current.getStatus(workspace, sessionId));
      });
      // 结束旧运行已有的流监听；重载期间新建的运行不属于本事务。
      for (const [sessionId] of affected) clearModelStreamWatch(workspace, sessionId);
      set((state) => affected.reduce<Pick<SessionActivityStore, "recordsByWorkspaceId" | "statusesByWorkspaceId">>((next, [sessionId]) => updateRecord(next, workspace, sessionId, (record) => ({
        ...record,
        run: idleSessionRun(),
        waitingPermissionIds: [],
        waitingQuestionIds: [],
        errorActive: false,
        errorMessage: null,
        errorPresentation: null,
      })), state));
    };
  },
  applyPolledActivity: (workspaceId, busyIds, waitingIds) => {
    const workspace = workspaceId.trim();
    if (!workspace) return;
    set((state) => {
      let next: Pick<SessionActivityStore, "recordsByWorkspaceId" | "statusesByWorkspaceId"> = state;
      let changed = false;

      const active = new Set<string>([...busyIds, ...waitingIds]);
      // 命中的会话:置忙 / 置等待(待确认优先),清掉 error(现在在跑)。
      // 压缩态不动:引擎快照只有 busy/waiting 两档,不表达「正在压缩」,拿它去抹
      // SSE 已经建立的压缩态等于用信息更少的一方覆盖信息更多的一方(切走工作区再
      // 切回来,进行中的压缩就没了)。run 结束时状态机自己会归零。
      for (const sessionId of active) {
        const id = sessionId.trim();
        if (!id) continue;
        const waiting = waitingIds.has(sessionId);
        next = updateRecord(next, workspace, id, (record) => ({
          ...record,
          run: seedSessionRunFromStatus(record.run, { type: "busy" }, false),
          errorActive: false,
          errorMessage: null,
          errorPresentation: null,
          waitingPermissionIds: waiting ? [POLL_WAITING_ID] : [],
          waitingQuestionIds: [],
        }));
        changed = true;
      }

      // 其余本地仍标记忙 / 等待、但引擎已不认的会话:置回 idle(不动 error 态)。
      const statuses = next.statusesByWorkspaceId[workspace];
      if (statuses) {
        for (const [sessionId, status] of Object.entries(statuses)) {
          if (active.has(sessionId)) continue;
          if (!isBusySessionActivityStatus(status)) continue;
          const record = next.recordsByWorkspaceId[workspace]?.[sessionId];
          if (record && isLocalRunInProgress(record.run)) continue;
          next = updateRecord(next, workspace, sessionId, (record) => ({
            ...record,
            run: idleSessionRun(),
            waitingPermissionIds: [],
            waitingQuestionIds: [],
          }));
          changed = true;
        }
      }

      return changed ? next : state;
    });
  },
}));

export function getSessionActivityStatusLabel(status: SessionActivityStatus) {
  if (status === "thinking") return t("session.assistant_thinking");
  if (status === "responding") return t("session.assistant_responding");
  if (status === "waiting") return t("session.assistant_waiting");
  if (status === "compacting") return t("session.assistant_compacting");
  if (status === "error") return t("session.assistant_error");
  return t("session.assistant_idle");
}

/**
 * 转录末尾活动指示器应展示的 activity 档位。
 *
 * | activity   | 底部文案（getSessionActivityStatusLabel） | 说明 |
 * |------------|----------------------------------------|------|
 * | thinking   | 思考中                                 | 已发出用户消息，尚无可见助手输出 |
 * | responding | 正在回复                               | 正文/工具卡已在流式输出或收尾中（含 finalizing / stopping） |
 * | waiting    | 等待确认                               | 权限或追问待用户处理 |
 *
 * 以下档位**不**走此指示器，由专用 UI 承担：
 * - compacting → CompactionProgressMessage
 * - error      → ErrorMessage / 会话错误卡
 * - idle       → 无指示
 *
 * 与 busy 判据 SSOT isBusySessionActivityStatus 刻意不同集（不含 compacting）——
 * 语义变体，勿收敛（方案 Slice 2 裁定保留）。
 *
 * 恢复条判定本轮已中断时，调用方须先排除（见 session-surface），避免与横幅同屏。
 */
export function shouldShowAssistantActivityIndicator(status: SessionActivityStatus): boolean {
  return status === "thinking" || status === "responding" || status === "waiting";
}

export function resolveAssistantActivityIndicatorStatus(
  status: SessionActivityStatus,
): SessionActivityStatus | null {
  return shouldShowAssistantActivityIndicator(status) ? status : null;
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
});
