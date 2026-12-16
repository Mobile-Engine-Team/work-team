/**
 * SyncEngine 编排层迁移登记表（Slice 4 PR 4.5，warn-and-proceed）。
 *
 * 范式照 `shell/boot-state-model.ts` 的 BOOT_STEP_TRANSITIONS：逐维如实登记**当前
 * 代码真实发生**的迁移（含缺陷滞留态与刻意非对称，逐条注释），编排层在真实迁移点
 * 调 `reportSyncTransition` —— 未登记的迁移 warn 后**按原逻辑迁移、不抛错、不拦截**
 * （纯观测）。收紧为抛错/拒绝是后续阶段的事，跟进条件：warn 观察一个发版周期无真实
 * 命中。
 *
 * 登记口径说明：
 * - 每维状态来自读代码核实的载体（闭包变量 / RetryScheduler / SseConnection /
 *   per-entry desktopOffline / recovery store），不是「应有」设计。
 * - 「某分支不迁移」以显式自环登记并注释（如 onClose 被取代时连 offline 标志都不碰）。
 * - recovery-phase 维的写入守卫在 session-recovery-store.ts：除 suppressed
 *   （stopped / policy-blocked）与 messageId 失配外几乎所有写都受理，故非 suppressed
 *   态的出边很宽——这是现状如实，逐分支收窄是后续收紧工作。
 */

import type { SessionRecoveryPhase } from "../status/session-recovery-store";

// ---------------------------------------------------------------------------
// 维度 1：连接。载体 = startSync 闭包的 `connected` + SseConnection 内部态。
// draining = 编排层主动 abort（idle-timeout / 非 Windows offline / watchdog）后、
// onClose 尚未落地的在途掐断。
// ---------------------------------------------------------------------------
export type SyncConnectionState = "disconnected" | "connecting" | "connected" | "draining";

// ---------------------------------------------------------------------------
// 维度 2：重试。载体 = RetryScheduler（5 个方法语义差异刻意保留，勿统一）+
// markExhausted / markFatal 出口。
// ---------------------------------------------------------------------------
export type SyncRetryState = "idle" | "scheduled" | "firing" | "exhausted" | "fatal";

// ---------------------------------------------------------------------------
// 维度 3：桌面离线（仅 Windows 桌面端推进，其余平台恒 unknown）。载体 =
// `internetReachable` / `failedInternetProbes` / per-entry `offlineState.offlineConfirmed`。
// suspect = 探活连败未达确认阈值。
// ---------------------------------------------------------------------------
export type SyncDesktopOfflineState = "unknown" | "reachable" | "suspect" | "confirmed";

// ---------------------------------------------------------------------------
// 维度 4：探活。载体 = `internetProbeTimer` / `internetProbeInFlight`。
// ---------------------------------------------------------------------------
export type SyncProbeState = "stopped" | "running" | "in-flight";

// ---------------------------------------------------------------------------
// 维度 5：看门狗（session 粒度）。载体 = `classifyRunWatchdog`  verdict +
// watchdogConfirmedAliveAt / watchdogReconcileAt / watchdogInFlight。
// reconcile = 30s 阈值发起主动对账（只节流不标记，刻意）；stalled = 90s 且引擎
// 也不应答才 markExhausted。
// ---------------------------------------------------------------------------
export type SyncWatchdogState = "healthy" | "reconcile" | "stalled";

// ---------------------------------------------------------------------------
// 维度 6a：对账结算·staleSettlement（key = `${sessionId}:${generation}`）。
// 载体 = `staleSettlementInFlight` / `staleSettlementDone` 两个集合。
// ---------------------------------------------------------------------------
export type SyncStaleSettlementState = "open" | "in-flight" | "sealed";

// ---------------------------------------------------------------------------
// 维度 6b：对账结算·recovering 粘性集合（per-session 在/不在）。载体 =
// SessionReconciler 的 recovering Map（只增不减，刻意不现算——删除点全局仅
// markReconnected 与 stopRecovery 两处）。
// ---------------------------------------------------------------------------
export type SyncRecoveringState = "absent" | "present";

// ---------------------------------------------------------------------------
// 维度 6c：对账结算·recovery 相位。载体 = session-recovery-store 的记录；
// "none" = 无记录（clear 后 / 从未登记）。
// ---------------------------------------------------------------------------
export type SyncRecoveryPhaseState = SessionRecoveryPhase | "none";

// ---------------------------------------------------------------------------
// 维度 7：触发路由。触发维是事件流不是驻留态——from 恒为 "idle"（dispatch 入口），
// to 为路由结果；"dropped" = disposed/aborted 前置闸丢弃（4 条路由共用这一道闸，
// handleOffline / resumeConnection 内部的二次闸结果也归并到此，不单独设态）。
// ---------------------------------------------------------------------------
export type SyncTriggerState =
  | "idle"
  | "foreground"
  | "browser-online"
  | "browser-offline"
  | "probe-tick"
  | "dropped";

export type SyncTransitionStateMap = {
  connection: SyncConnectionState;
  retry: SyncRetryState;
  "desktop-offline": SyncDesktopOfflineState;
  probe: SyncProbeState;
  watchdog: SyncWatchdogState;
  "stale-settlement": SyncStaleSettlementState;
  recovering: SyncRecoveringState;
  "recovery-phase": SyncRecoveryPhaseState;
  trigger: SyncTriggerState;
};

export type SyncTransitionDimension = keyof SyncTransitionStateMap;

// 非 suppressed 相位（active/waiting/reconnecting/reconnected/paused/exhausted/fatal）
// 的出边全集：store 的写方法对非 suppressed 记录一律受理（schedule→waiting、
// markAttempt→reconnecting、markReconnected→reconnected、markPaused→paused、
// markExhausted→exhausted、markFatal→fatal、stop→stopped、registerRun 新一轮→active、
// markPolicyBlocked→policy-blocked、clear→none），加自环（messageId 失配 / 幂等重写
// 的 no-op 写）。逐分支收窄是后续收紧工作，本表只如实登记守卫语义。
const NON_SUPPRESSED_RECOVERY_TARGETS: readonly SyncRecoveryPhaseState[] = [
  "active",
  "waiting",
  "reconnecting",
  "reconnected",
  "paused",
  "exhausted",
  "fatal",
  "stopped",
  "policy-blocked",
  "none",
];

/**
 * 全维迁移登记表。表内容来自逐行读 session-sync.ts / retry-scheduler.ts /
 * connection.ts / session-recovery-store.ts / run-watchdog.ts 核实，逐条注释来源；
 * 刻意非对称与缺陷滞留态同样进表（标「刻意」/「滞留」），不是登记错误。
 */
export const SYNC_TRANSITIONS: {
  [D in SyncTransitionDimension]: Readonly<
    Record<SyncTransitionStateMap[D], readonly SyncTransitionStateMap[D][]>
  >;
} = {
  connection: {
    disconnected: [
      // → disconnected：dispose 幂等；dispose/被取代后迟到的 onClose 分支不迁移（显式自环）。
      "disconnected",
      // → connecting：首连（startSync 起手 `void connect()`）/ beginRetry 重连。
      "connecting",
    ],
    connecting: [
      // → connecting：beginRetry 在握手窗口再抢一条（SseConnection.open 取代旧握手）；
      // 被取代连接的 onClose 不迁移（显式自环）。
      "connecting",
      // → connected：onOpen 握手成功。
      "connected",
      // → disconnected：握手失败/EOF 走 handleConnectionFailure；dispose。
      "disconnected",
      // → draining：握手窗口内被 abort（hasActiveController 含握手窗口——watchdog 尾部闸、
      // 非 Windows handleOffline）。
      "draining",
    ],
    connected: [
      // → connected：缺陷滞留——offline 期间 aborted 的 onClose 只清
      // desktopOfflineRetryInFlight，connected 标志与相位都不动（刻意保留现状）；
      // 被取代连接的 onClose 同样不迁移。
      "connected",
      // → disconnected：onClose 走故障分类（EOF/抛错）；dispose。
      "disconnected",
      // → draining：idle-timeout stale abort / 非 Windows offline abort / watchdog abort。
      "draining",
      // → connecting：滞留态（connected=true 但 controller 已死）下 beginRetry 的闸
      // `connected && hasActiveController()` 放过，直接重连。
      "connecting",
    ],
    draining: [
      // → draining：掐断在途时 onClose 的 offline-aborted / superseded 分支不迁移（滞留）。
      "draining",
      // → disconnected：掐断后 onClose 走故障分类（idle-timeout 重试等）；dispose。
      "disconnected",
      // → connecting：掐断在途（onClose 未落地）时 beginRetry 抢跑重连。
      "connecting",
    ],
  },
  retry: {
    idle: [
      // → idle：clearOnConnected 无定时器也 bump（刻意）；dispose。
      "idle",
      // → scheduled：连接失败后排期（scheduleRetry）。
      "scheduled",
      // → firing：retryNow / applyInternetRestored 手动立即 beginRetry。
      "firing",
      // → exhausted：handleOffline（非 Windows）时 failedAttempts 已到顶直接 markExhausted。
      "exhausted",
      // → fatal：首连（attempt=0）即判不可重试。
      "fatal",
    ],
    scheduled: [
      // → scheduled：cancelKeepingDeadline 保留 nextAt 不清 tracker 后再次排期（边角，如实）。
      "scheduled",
      // → firing：定时器触发 / takeIfDue 到期让渡 / retryNow 清排期后立即重试。
      "firing",
      // → idle：onOpen 的 clearOnConnected 作废残留排期；dispose。
      "idle",
      // → exhausted：同「scheduled→scheduled」边角下 cap 到顶 markExhausted。
      "exhausted",
    ],
    firing: [
      // → firing：retryNow 在连接在途时再抢一次（consumeForFire 不 bump，刻意）。
      "firing",
      // → scheduled：本次连接失败，故障分类后重排。
      "scheduled",
      // → exhausted：重试到顶 / 策略返回 null 延迟。
      "exhausted",
      // → fatal：故障分类不可重试。
      "fatal",
      // → idle：onOpen 握手成功清排期；dispose。
      "idle",
    ],
    exhausted: [
      // → exhausted：重复 markExhausted（幂等）。
      "exhausted",
      // → scheduled：到顶后连接继续失败仍再排期（现状如实，缺陷滞留候选，待观测收紧）。
      "scheduled",
      // → firing：retryNow 对 exhausted 记录清零 failedAttempts 后立即重试。
      "firing",
      // → idle：dispose。
      "idle",
    ],
    fatal: [
      // → fatal：重复 markFatal（幂等）。
      "fatal",
      // → scheduled：fatal 后连接继续失败仍再排期（同 exhausted→scheduled，现状如实）。
      "scheduled",
      // → firing：retryNow 对 fatal 记录清零后立即重试。
      "firing",
      // → idle：dispose。
      "idle",
    ],
  },
  "desktop-offline": {
    unknown: [
      // → unknown：dispose；探活空转（无活跃 run，不迁移）。
      "unknown",
      // → reachable：探活首次可达。
      "reachable",
      // → suspect：探活连败累计未达阈值。
      "suspect",
      // → confirmed：browser-offline 直接确认（Windows 分叉，刻意不先经 suspect）。
      "confirmed",
    ],
    reachable: [
      // → reachable：探活重复可达（幂等重写）。
      "reachable",
      // → suspect：探活开始连败。
      "suspect",
      // → confirmed：browser-offline / 连败达阈值。
      "confirmed",
      // → unknown：dispose。
      "unknown",
    ],
    suspect: [
      // → suspect：连败累计仍未达阈值。
      "suspect",
      // → confirmed：连败达确认阈值（isConfirmedDesktopInternetDisconnect）。
      "confirmed",
      // → reachable：探活恢复。
      "reachable",
      // → unknown：dispose。
      "unknown",
    ],
    confirmed: [
      // → confirmed：断网期间 browser-offline 重发 / 探活继续失败——只刷新倒计时呈现
      // （markDesktopOfflineWaiting），相位不迁移（刻意）。
      "confirmed",
      // → reachable：探活/browser-online 确认恢复（applyInternetRestored 统一转移）。
      "reachable",
      // → unknown：dispose 复位 per-entry 呈现态（offlineConfirmed=false）。
      "unknown",
    ],
  },
  probe: {
    stopped: [
      // → stopped：非 Windows 不安装探活定时器；dispose 幂等。
      "stopped",
      // → running：Windows 安装探活 interval。
      "running",
    ],
    running: [
      // → running：无活跃 run 且未确认断网时 tick 空转（不发起探活，不迁移）。
      "running",
      // → in-flight：探活发起（internetProbeInFlight=true）。
      "in-flight",
      // → stopped：dispose 拆定时器。
      "stopped",
    ],
    "in-flight": [
      // → in-flight：在途时 tick 被 inFlight 闸丢弃（不迁移）。
      "in-flight",
      // → running：finally 复位在途标志。
      "running",
    ],
  },
  watchdog: {
    healthy: [
      // → healthy：tick 判定健康（不迁移）。
      "healthy",
      // → reconcile：30s 无生命迹象，发起主动对账（只记节流不标记，刻意两级制）。
      "reconcile",
    ],
    reconcile: [
      // → reconcile：节流窗后再次对账；引擎自报 idle 交 settleStaleRun 权威结算时
      // 看门狗相位不变。
      "reconcile",
      // → healthy：引擎应答仍在跑（长工具调用等合法安静期），重置生命迹象。
      "healthy",
      // → stalled：90s 档且引擎也不应答才 markExhausted(run-stalled)。
      "stalled",
    ],
    stalled: [
      // → stalled：防御性自环（标记后记录相位转 exhausted，看门狗相位闸不再放行）。
      "stalled",
      // → reconcile：记录被外部改写回 active/waiting/reconnecting/reconnected（如
      // retryNow）后再次沉默，重新进入对账。
      "reconcile",
      // → healthy：记录被改写后拿到新生命迹象。
      "healthy",
    ],
  },
  "stale-settlement": {
    open: [
      // → in-flight：settleStaleRun 进入翻案（互斥 + 封盘闸均不在）。
      "in-flight",
    ],
    "in-flight": [
      // → in-flight：保留登记（当前代码无此路径的显式写，防御性自环）。
      "in-flight",
      // → sealed：拿到终局裁决（terminal）才封盘。
      "sealed",
      // → open：withheld（引擎不可达 / HITL 合法暂停 / 延迟复核）不封盘，finally 释放
      // 在途——允许后续再次进入翻案（刻意）。
      "open",
    ],
    sealed: [
      // → open：512 软上限批量清零（防长会话堆积）。
      "open",
    ],
  },
  recovering: {
    absent: [
      // → absent：stopRecovery 对不在集合的会话 delete（幂等）。
      "absent",
      // → present：retryNow / onSessionTracked / 离线期间新 run 登记入粘性集合。
      "present",
    ],
    present: [
      // → present：重复 set（幂等，集合只增不减的粘性语义）。
      "present",
      // → absent：stopRecovery 删除（全局唯二删除点之一；另一处 markReconnected 在
      // SessionReconciler 内部，未在本模块埋点）。
      "absent",
    ],
  },
  "recovery-phase": {
    none: [
      // → none：对缺失记录的 no-op 写 / 重复 clear。
      "none",
      // → active：registerRun 登记新一轮。
      "active",
    ],
    active: NON_SUPPRESSED_RECOVERY_TARGETS,
    waiting: NON_SUPPRESSED_RECOVERY_TARGETS,
    reconnecting: NON_SUPPRESSED_RECOVERY_TARGETS,
    reconnected: NON_SUPPRESSED_RECOVERY_TARGETS,
    paused: NON_SUPPRESSED_RECOVERY_TARGETS,
    exhausted: NON_SUPPRESSED_RECOVERY_TARGETS,
    fatal: NON_SUPPRESSED_RECOVERY_TARGETS,
    stopped: [
      // → stopped：suppressed 墓碑——一切相位写 no-op（刻意，迟到事件不得翻案）。
      "stopped",
      // → none：clear 移除记录。
      "none",
      // → active：registerRun 以更新的 messageId 覆盖墓碑（新一轮 run 的正当语义，
      // forceRetry 路径即 clear→registerRun）。
      "active",
    ],
    "policy-blocked": [
      // → policy-blocked：suppressed 墓碑，同上。
      "policy-blocked",
      // → none：clear。
      "none",
      // → active：registerRun 覆盖，同上。
      "active",
    ],
  },
  trigger: {
    idle: [
      // dispatch 的 4 条路由（前置闸通过）：
      "foreground",
      "browser-online",
      "browser-offline",
      "probe-tick",
      // 前置闸（disposed || controller.signal.aborted）丢弃：
      "dropped",
    ],
    // 触发维是事件流：以下状态只作为 to 出现，从不会作为 from 被报告（空条目保留
    // 结构完整性——每维每个状态都在表中有条目）。
    foreground: [],
    "browser-online": [],
    "browser-offline": [],
    "probe-tick": [],
    dropped: [],
  },
};

export function isExpectedSyncTransition<D extends SyncTransitionDimension>(
  dimension: D,
  from: SyncTransitionStateMap[D],
  to: SyncTransitionStateMap[D],
): boolean {
  const table: Readonly<Record<SyncTransitionStateMap[D], readonly SyncTransitionStateMap[D][]>> =
    SYNC_TRANSITIONS[dimension];
  return table[from].includes(to);
}

// 未登记迁移的告警通道：默认 console.warn（渲染层无 fileLog），测试经
// setSyncTransitionLogger 注入 spy。warn-and-proceed——告警只暴露、不拦截，
// 调用方按原逻辑继续迁移（见模块头注）。
type SyncTransitionLogger = (message: string) => void;
let transitionLogger: SyncTransitionLogger = (message) => console.warn(message);
export function setSyncTransitionLogger(logger: SyncTransitionLogger): void {
  transitionLogger = logger;
}

export function reportSyncTransition<D extends SyncTransitionDimension>(
  dimension: D,
  from: SyncTransitionStateMap[D],
  to: SyncTransitionStateMap[D],
): void {
  if (isExpectedSyncTransition(dimension, from, to)) return;
  transitionLogger(`[session-sync] unregistered ${dimension} transition: ${from} -> ${to}`);
}
