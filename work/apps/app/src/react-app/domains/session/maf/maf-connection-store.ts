// MAF 连接状态（会话级）。MAF 不可用时，本轮任务不是「被拦截」而是「暂停」——
// 内容没有违规，只是校验不了，所以既不能放行也不该给拒答话术。这里记录每个会话
// 当前处在暂停流程的哪一步，由 MafConnectionBar 呈现、由用户的选择推进：
//
//   ok ──首次超时──> timeout ──「重新连接」──> reconnecting ──成功──> ok（撤销已答内容并重答）
//                      │                            └──仍超时──> failed
//                      └──「结束本次任务」──> ok（+ abort）
//   failed ──「关闭校验」+ 二次确认──> ok（+ 本会话 bypass，后续不再送检）
//   failed ──「结束本次任务」──> ok（+ abort）
//
// 触发入口有两处，都是「静默重试耗尽 = MAF 连不上」之后：渲染层输出门控的
// onDegraded（event-router.ts），与插件输入面 fail-close 抛出的 degraded 话术
// （event-router.ts 的 session.error 处理）。
//
// bypass 是会话级且**只存在于内存**：重开应用即恢复校验。这是刻意的——「关闭校验」
// 是用户在特定故障下临时担下风险，不该悄悄变成永久配置。
//
// phases 会落到 localStorage：重启后仍能恢复暂停横幅，并让侧栏「执行失败」筛选
// 不把未解决的降级会话误算成「执行成功」。

import { create } from "zustand";
import { accountStorageKey, getIdentitySnapshot, subscribeIdentitySnapshot, subscribeIdentityRevocation } from "@/app/lib/execution-identity";

import { clearMafFilterFailure, hasMafFilterFailure, markMafFilterFailure } from "./maf-refusal-store";
import { runWithBudget } from "@/app/lib/backoff";

export type MafConnectionPhase = "timeout" | "reconnecting" | "failed";

export function mafConnectionKey(workspaceId: string, sessionId: string): string {
  return `${workspaceId}::${sessionId}`;
}

const PHASES_STORAGE_KEY = "mobilework.maf.connection-phases.v1";

function isMafConnectionPhase(value: unknown): value is MafConnectionPhase {
  return value === "timeout" || value === "reconnecting" || value === "failed";
}

/** 读盘；重启时把半途的 reconnecting 收成 failed，避免卡在无按钮的转圈态。 */
function readPersistedPhases(): Record<string, MafConnectionPhase> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(accountStorageKey(PHASES_STORAGE_KEY));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, MafConnectionPhase> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!key || !isMafConnectionPhase(value)) continue;
      out[key] = value === "reconnecting" ? "failed" : value;
    }
    return out;
  } catch {
    return {};
  }
}

function writePersistedPhases(phases: Record<string, MafConnectionPhase>): void {
  if (typeof window === "undefined") return;
  try {
    const entries = Object.entries(phases);
    if (entries.length === 0) {
      window.localStorage.removeItem(accountStorageKey(PHASES_STORAGE_KEY));
      return;
    }
    window.localStorage.setItem(accountStorageKey(PHASES_STORAGE_KEY), JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // 配额满/隐私模式：放弃持久化，本轮内存态仍可用。
  }
}

interface MafConnectionState {
  /** 仅记录处在暂停流程中的会话；正常会话不在表里（等价于 ok）。 */
  phases: Record<string, MafConnectionPhase>;
  /** 已「关闭校验」的会话（用户确认担责）。 */
  bypassed: Record<string, true>;
  /**
   * 跨进程共享的「已关闭校验」会话，key = sessionId（sessionID 本身全局唯一，
   * 不带 workspace）。写入方是主进程广播：用户在暂停流程里点「关闭校验」后，
   * 渲染层经 maf:degrade-session 记入共享日志，主进程轮询到变化即推送全量集合
   * 过来（含本进程刚写的那条，幂等）。
   *
   * 与 `bypassed` 同为「本会话后续不再送检」，只是来源不同（本进程内存 / 跨进程
   * 日志广播），两者都只在本轮运行内有效，重开应用恢复校验。
   */
  degradedSessions: Record<string, true>;
  setPhase: (workspaceId: string, sessionId: string, phase: MafConnectionPhase) => void;
  clearPhase: (workspaceId: string, sessionId: string) => void;
  /** 只在会话停在 `timeout` 时收起横幅（见 clearStaleMafTimeout）。 */
  clearTimeoutPhase: (workspaceId: string, sessionId: string) => void;
  bypass: (workspaceId: string, sessionId: string) => void;
  /** 记下主进程广播来的「已关闭校验」会话（全量集合，幂等）。 */
  markSessionsDegraded: (sessionIds: readonly string[]) => void;
  /** 会话销毁时清理，避免 key 无限堆积。 */
  forget: (workspaceId: string, sessionId: string) => void;
  /**
   * 后台自动恢复：当会话进入 `timeout` 阶段时，定期探活 MAF 服务。
   * 探活成功则自动清除 timeout 横幅，让会话恢复。
   * 探活周期：10s → 30s → 60s（共 3 次），最后一次失败后不再重试。
   * 用户手动操作（重连/关闭校验/结束任务）会取消自动恢复。
   */
  scheduleRecovery: (
    workspaceId: string,
    sessionId: string,
    probe: () => Promise<boolean>,
    /** 测试用：注入短时间等待。生产路径不传。 */
    sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>,
  ) => void;
  /** 取消自动恢复（phase 离开 timeout 时自动调用）。 */
  cancelRecovery: (workspaceId: string, sessionId: string) => void;
}

function without<T>(map: Record<string, T>, key: string): Record<string, T> {
  if (!(key in map)) return map;
  const next = { ...map };
  delete next[key];
  return next;
}

/** 后台自动恢复探活的管理。key = workspaceId::sessionId，value = AbortController。 */
const recoveryControllers = new Map<string, AbortController>();

function cancelRecoveryInternal(key: string): void {
  const ac = recoveryControllers.get(key);
  if (ac) {
    ac.abort();
    recoveryControllers.delete(key);
  }
}

export const useMafConnectionStore = create<MafConnectionState>((set) => ({
  phases: readPersistedPhases(),
  bypassed: {},
  degradedSessions: {},
  setPhase: (workspaceId, sessionId, phase) =>
    set((state) => {
      const key = mafConnectionKey(workspaceId, sessionId);
      // 离开 timeout 阶段时取消自动恢复
      if (state.phases[key] === "timeout" && phase !== "timeout") {
        cancelRecoveryInternal(key);
      }
      const phases = { ...state.phases, [key]: phase };
      writePersistedPhases(phases);
      markMafFilterFailure(workspaceId, sessionId);
      return { phases };
    }),
  clearPhase: (workspaceId, sessionId) =>
    set((state) => {
      const key = mafConnectionKey(workspaceId, sessionId);
      cancelRecoveryInternal(key);
      const phases = without(state.phases, key);
      writePersistedPhases(phases);
      clearMafFilterFailure(workspaceId, sessionId);
      return { phases };
    }),
  clearTimeoutPhase: (workspaceId, sessionId) =>
    set((state) => {
      const key = mafConnectionKey(workspaceId, sessionId);
      if (state.phases[key] !== "timeout") return state;
      cancelRecoveryInternal(key);
      const phases = without(state.phases, key);
      writePersistedPhases(phases);
      clearMafFilterFailure(workspaceId, sessionId);
      return { phases };
    }),
  bypass: (workspaceId, sessionId) =>
    set((state) => {
      const key = mafConnectionKey(workspaceId, sessionId);
      cancelRecoveryInternal(key);
      // 关闭校验的同时收起状态栏：暂停流程到此结束。
      const phases = without(state.phases, key);
      writePersistedPhases(phases);
      clearMafFilterFailure(workspaceId, sessionId);
      return { bypassed: { ...state.bypassed, [key]: true }, phases };
    }),
  forget: (workspaceId, sessionId) =>
    set((state) => {
      const key = mafConnectionKey(workspaceId, sessionId);
      cancelRecoveryInternal(key);
      const phases = without(state.phases, key);
      writePersistedPhases(phases);
      clearMafFilterFailure(workspaceId, sessionId);
      return {
        phases,
        bypassed: without(state.bypassed, key),
        degradedSessions: without(state.degradedSessions, sessionId),
      };
    }),
  markSessionsDegraded: (sessionIds) =>
    set((state) => {
      const added = sessionIds.filter(
        (sessionId) => sessionId.length > 0 && state.degradedSessions[sessionId] !== true,
      );
      if (added.length === 0) return state;
      // 不做 markMafFilterFailure：「关闭校验」是用户担责，不是「本会话被拦」，
      // 不该进侧栏「执行失败」。
      return {
        degradedSessions: {
          ...state.degradedSessions,
          ...Object.fromEntries(added.map((id) => [id, true as const])),
        },
      };
    }),
  scheduleRecovery: (workspaceId, sessionId, probe, sleepFn?) => {
    const key = mafConnectionKey(workspaceId, sessionId);
    // 取消已有探活（幂等）
    cancelRecoveryInternal(key);

    const ac = new AbortController();
    recoveryControllers.set(key, ac);

    // fire-and-forget：后台探活环。runWithBudget 内部的 sleep 在 cancelRecovery
    // abort 时会以 AbortError 拒绝——取消是正常流程（重连/关闭校验/结束任务都会
    // 触发），必须接住，否则泄成 unhandled rejection。
    void runWithBudget({
      label: "maf-auto-recovery",
      delays: [10_000, 30_000, 60_000],
      signal: ac.signal,
      sleepFn,
      attempt: async () => {
        // 每次探活前确认仍处于 timeout 阶段
        const phase = getMafConnectionPhase(workspaceId, sessionId);
        if (phase !== "timeout") return "stopped";
        try {
          const ok = await probe();
          if (ac.signal.aborted || recoveryControllers.get(key) !== ac) return "stopped";
          if (ok) {
            clearStaleMafTimeout(workspaceId, sessionId);
            return "recovered";
          }
        } catch {
          // probe 抛错等同于不通，继续重试
        }
        return undefined;
      },
    }).catch(() => {
      // 取消（AbortError）与预算耗尽都无需上报。
    });
  },
  cancelRecovery: (workspaceId, sessionId) => {
    cancelRecoveryInternal(mafConnectionKey(workspaceId, sessionId));
  },
}));

/** 同步读取，供门控热路径使用（不能在 render 之外用 hook）。 */
export function getMafConnectionPhase(workspaceId: string, sessionId: string): MafConnectionPhase | null {
  return useMafConnectionStore.getState().phases[mafConnectionKey(workspaceId, sessionId)] ?? null;
}

/**
 * 侧栏筛选用：连接暂停中，或本地持久的 MAF 拦截至尚未被后续成功送检清掉。
 * 重启后 phases / filter-failure 都能让「执行失败」继续命中。
 */
export function isMafSidebarFailure(workspaceId: string, sessionId: string): boolean {
  return getMafConnectionPhase(workspaceId, sessionId) !== null
    || hasMafFilterFailure(workspaceId, sessionId);
}

/**
 * 送检确实通了，就把上一轮遗留的「连接超时」横幅收起来。
 *
 * `timeout` 是首次降级时置上的，此后只有用户点重连/关闭校验/结束任务才会清。于是
 * 一旦某轮偶发降级、用户没理会横幅直接发了下一条，而这条又送检成功，横幅就会一直
 * 挂着说「连不上」——与眼前正在正常回答的事实矛盾。
 *
 * 只清 `timeout`：`reconnecting` 和 `failed` 归用户主导的重连流程掌控，中途被后台
 * 的一次成功送检抹掉，会让「重新连接」按钮的结果无从显示。
 */
export function clearStaleMafTimeout(workspaceId: string, sessionId: string): void {
  const before = getMafConnectionPhase(workspaceId, sessionId);
  useMafConnectionStore.getState().clearTimeoutPhase(workspaceId, sessionId);
  // timeout 已由 clearTimeoutPhase 清掉筛选标记；无暂停态时也清（拒答落盘的筛选标记）。
  // 仍停在 reconnecting/failed 时不要清——侧栏应继续算执行失败。
  if (before === null || before === "timeout") {
    clearMafFilterFailure(workspaceId, sessionId);
  }
}

/** 该会话是否已不再送检：用户点过「关闭校验」（本进程内存，或经跨进程日志广播
 *  回来的同一事实）。同步读取，门控每片增量都要问。 */
export function isMafBypassed(workspaceId: string, sessionId: string): boolean {
  const state = useMafConnectionStore.getState();
  return state.bypassed[mafConnectionKey(workspaceId, sessionId)] === true
    || state.degradedSessions[sessionId] === true;
}

/**
 * MAF 自己发起的 abort 标记。
 *
 * 门控拦下内容后会调 abort 停掉本轮生成，引擎随之回一个 AbortError。那既不是
 * 引擎故障也不是用户点了「停止」,却会被 session.error 变成一条「已中止」错误
 * 消息 + 把会话标成「报错」——盖过了我们刚写好的拦截说明,用户看到的是系统出错
 * 而不是内容被拦。这里记一笔,让 session.error 认出这种自发 abort 并跳过。
 *
 * 只在内存里,且带 TTL + 消费即清:标记一旦错过对应的那次 AbortError,不能一直
 * 挂着把用户后来真正的「停止」也吞掉。
 */
const selfAbortAt = new Map<string, number>();

subscribeIdentityRevocation(() => {
  for (const key of recoveryControllers.keys()) cancelRecoveryInternal(key);
  selfAbortAt.clear();
  useMafConnectionStore.setState({ phases: {}, bypassed: {}, degradedSessions: {} });
});
let hydratedAccount: string | null = null;
subscribeIdentitySnapshot(() => {
  const state = getIdentitySnapshot();
  const account = state.phase === "idle" ? state.identity?.accountId ?? null : null;
  if (account && account !== hydratedAccount) useMafConnectionStore.setState({ phases: readPersistedPhases() });
  hydratedAccount = account;
});
const SELF_ABORT_TTL_MS = 15_000;

export function markMafSelfAbort(workspaceId: string, sessionId: string): void {
  selfAbortAt.set(mafConnectionKey(workspaceId, sessionId), Date.now());
}

/** 消费一次标记：命中且未过期返回 true。无论是否过期都清掉。 */
export function consumeMafSelfAbort(workspaceId: string, sessionId: string): boolean {
  const key = mafConnectionKey(workspaceId, sessionId);
  const at = selfAbortAt.get(key);
  if (at === undefined) return false;
  selfAbortAt.delete(key);
  return Date.now() - at <= SELF_ABORT_TTL_MS;
}
