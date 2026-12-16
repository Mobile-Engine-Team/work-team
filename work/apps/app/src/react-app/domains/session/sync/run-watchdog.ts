/**
 * Run 级看门狗（会话流程重构 R14/R15）。
 *
 * 此前回合结束完全依赖引擎主动发 session.idle / session.status：引擎挂死且
 * 无事件时，唯一的兜底是 5 分钟流级看门狗，而它的 lastEventAt 是**工作区级**
 * ——同工作区其它会话的事件会把它喂饱，挂死的 run 永远等不到救援。
 * 本模块把「无生命迹象」判定细化到 session 粒度，只做纯判定；副作用
 * （主动对账 / 标记异常）由 session-sync 的 10s tick 执行。
 *
 * 防误报是设计核心：长工具调用（如 bash 跑几分钟）期间没有任何事件是**合法**
 * 的。所以 stalled 判定不直接标记，而是先做一次引擎对账——引擎可达即视为
 * 「安静的活 run」，重置生命迹象；只有引擎也不应答时才标记异常。
 *
 * 自动化任务不适用本判定：automation-runner 自己轮询 session.messages 判定
 * 完成（session-completion.ts，自带 stalled/timeout 预算），看门狗不干预。
 */

/** 30s 无生命迹象：主动做一次轻量对账（同会话 30s 节流）。 */
export const RUN_WATCHDOG_RECONCILE_AFTER_MS = 30_000;
/** 90s 无生命迹象且对账失败：标记异常（exhausted / idle-timeout）。 */
export const RUN_WATCHDOG_STALLED_AFTER_MS = 90_000;

export type RunWatchdogVerdict =
  | { kind: "healthy" }
  | { kind: "reconcile" }
  | { kind: "stalled" };

/**
 * @param lastSignOfLifeAt 该 session 最近一次生命迹象：任意会话级事件、
 *   run 开始时间、或一次确认引擎仍在跑的完成对账，取最大值。
 * @param now 当前时间戳。
 */
export function classifyRunWatchdog(input: {
  lastSignOfLifeAt: number;
  now: number;
  reconcileAfterMs?: number;
  stalledAfterMs?: number;
}): RunWatchdogVerdict {
  const reconcileAfterMs = input.reconcileAfterMs ?? RUN_WATCHDOG_RECONCILE_AFTER_MS;
  const stalledAfterMs = input.stalledAfterMs ?? RUN_WATCHDOG_STALLED_AFTER_MS;
  const silentFor = input.now - input.lastSignOfLifeAt;
  if (silentFor >= stalledAfterMs) return { kind: "stalled" };
  if (silentFor >= reconcileAfterMs) return { kind: "reconcile" };
  return { kind: "healthy" };
}
