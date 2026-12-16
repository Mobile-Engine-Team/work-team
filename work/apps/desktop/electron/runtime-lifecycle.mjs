// ── Runtime lifecycle state machine ────────────────────────────────────
// runtime.mjs 引擎/服务器生命周期的显式状态机(架构审查 P1;判别联合 +
// reduce 纯函数风格参考 apps/app/.../session-run-machine.ts,这边是 .mjs + JSDoc)。
//
// 状态集合(与原 lifecycleState 字符串取值一一对应):
//   idle      初始/全部停止后的稳态
//   cleaning  prepareFreshRuntime 正在清理(停子进程 + 清理 sidecar)
//   starting  engineStart 正在拉起 openwork server(含其托管的 opencode)
//   healthy   启动完成且可用(engineStart 复用守卫只认这个状态)
//   stopping  engineStop 正在停止
//   error     最近一次 engineStart / cleanup / stop 失败
//
// 迁移表登记规则(零行为变化硬约束):
//   原代码对 lifecycleState 是「无条件赋值」,对非法迁移完全容忍。因此:
//   1. 每个事件的 target 固定,等于原赋值右值 —— 任何来源状态下事件都如实迁移
//      到 target,与原代码结果逐字节一致;
//   2. expectedFrom 只登记当前代码路径里真实会发生的来源状态(全部公开入口都经
//      withRuntimeLifecycle 串行化,迁移不会跨操作交错,据此圈定);
//   3. 命中未登记的 (state, event) 组合时,warn 记录诊断后仍按 target 迁移
//      (warn-and-proceed),不抛错 —— 原代码本就容忍,抛错会把潜伏的真实非法
//      迁移变成用户可见故障。收紧为抛错是后续 Phase 的事,跟进条件:warn 通道
//      上线后观察期(建议一个发版周期)内没有出现真实命中的未登记迁移。
//   4. 未知事件名是编程错误(调用点全是固定字符串),直接 throw,由测试兜底。
//
// 变更记录(2026-08,项2):prepareFreshRuntime/engineStop 已加 try/catch,
// 中途抛错不再滞留 cleaning/stopping,而是经 cleanup-failed / stop-failed 迁往
// error。此前为这些滞留态登记的自循环(cleaning→cleaning、stopping→stopping)
// 与交叉(cleaning→stopping、stopping→cleaning)已从 expectedFrom 删除——
// 它们现属未登记迁移(warn-and-proceed,观察期后收紧)。

/**
 * @typedef {"idle"|"cleaning"|"starting"|"healthy"|"stopping"|"error"} RuntimeLifecycleState
 */

/**
 * @typedef {"cleanup-begin"|"cleanup-done"|"cleanup-failed"|"start-begin"|"start-succeeded"|"start-failed"|"stop-begin"|"stop-done"|"stop-failed"} RuntimeLifecycleEvent
 */

/** @type {readonly RuntimeLifecycleState[]} */
export const RUNTIME_LIFECYCLE_STATES = Object.freeze([
  "idle",
  "cleaning",
  "starting",
  "healthy",
  "stopping",
  "error",
]);

/** @type {readonly RuntimeLifecycleEvent[]} */
export const RUNTIME_LIFECYCLE_EVENTS = Object.freeze([
  "cleanup-begin",
  "cleanup-done",
  "cleanup-failed",
  "start-begin",
  "start-succeeded",
  "start-failed",
  "stop-begin",
  "stop-done",
  "stop-failed",
]);

/**
 * 合法迁移表。target = 代码的赋值右值;expectedFrom = 现有代码路径里真实发生的
 * 来源状态:
 *   - cleanup-begin:prepareFreshRuntime 可从 idle(常规)、healthy(不可复用的
 *     重启)、error(失败后重试)进入。cleaning/stopping 来源(旧滞留态)不再登记:
 *     修复后中途抛错走 cleanup-failed → error,不再滞留。
 *   - start-begin:engineStart 里 prepareFreshRuntime 成功后才执行,只会从 idle 进入。
 *   - stop-begin:engineStop 可对 idle/healthy/error 调用;cleaning/stopping 来源
 *     同理不再登记。
 *   - cleanup-failed / stop-failed:cleanup/stop 中途抛错的终态迁移(项2 新增,
 *     替代旧的滞留语义);error 态的重试路径(error → cleanup-begin)已登记。
 * @type {Readonly<Record<string, { target: RuntimeLifecycleState, expectedFrom: readonly string[] }>>}
 */
export const RUNTIME_LIFECYCLE_TRANSITIONS = Object.freeze({
  "cleanup-begin": {
    target: "cleaning",
    expectedFrom: Object.freeze(["idle", "healthy", "error"]),
  },
  "cleanup-done": {
    target: "idle",
    expectedFrom: Object.freeze(["cleaning"]),
  },
  "cleanup-failed": {
    target: "error",
    expectedFrom: Object.freeze(["cleaning"]),
  },
  "start-begin": {
    target: "starting",
    expectedFrom: Object.freeze(["idle"]),
  },
  "start-succeeded": {
    target: "healthy",
    expectedFrom: Object.freeze(["starting"]),
  },
  "start-failed": {
    target: "error",
    expectedFrom: Object.freeze(["starting"]),
  },
  "stop-begin": {
    target: "stopping",
    expectedFrom: Object.freeze(["idle", "healthy", "error"]),
  },
  "stop-done": {
    target: "idle",
    expectedFrom: Object.freeze(["stopping"]),
  },
  "stop-failed": {
    target: "error",
    expectedFrom: Object.freeze(["stopping"]),
  },
});

/**
 * 纯函数迁移。返回 { state, expected }:state 恒为事件的 target(与原无条件赋值
 * 一致);expected 表示 (state, event) 组合是否已登记。
 * @param {string} state 合法取值见 RUNTIME_LIFECYCLE_STATES;未知状态按未登记处理(warn-and-proceed)
 * @param {string} event 合法取值见 RUNTIME_LIFECYCLE_EVENTS;未知事件 throw(编程错误)
 * @returns {{ state: RuntimeLifecycleState, expected: boolean }}
 */
export function reduceLifecycle(state, event) {
  const transition = RUNTIME_LIFECYCLE_TRANSITIONS[event];
  if (!transition) {
    throw new TypeError(`Unknown runtime lifecycle event: ${String(event)}`);
  }
  return {
    state: transition.target,
    expected: transition.expectedFrom.includes(state),
  };
}

/**
 * 创建 runtime 生命周期状态机实例。
 * @param {{ onUnexpectedTransition?: (details: { from: RuntimeLifecycleState, event: string, to: RuntimeLifecycleState }) => void }} [options]
 */
export function createRuntimeLifecycle({ onUnexpectedTransition } = {}) {
  /** @type {RuntimeLifecycleState} */
  let state = "idle";
  return {
    /** @returns {RuntimeLifecycleState} */
    get state() {
      return state;
    },
    /**
     * 经状态机迁移;未登记迁移 warn-and-proceed(见文件头决策说明)。
     * @param {string} event 合法取值见 RUNTIME_LIFECYCLE_EVENTS;未知事件 throw(编程错误)
     * @returns {RuntimeLifecycleState} 迁移后的状态
     */
    transition(event) {
      const next = reduceLifecycle(state, event);
      if (!next.expected) {
        onUnexpectedTransition?.({ from: state, event, to: next.state });
      }
      state = next.state;
      return state;
    },
  };
}
