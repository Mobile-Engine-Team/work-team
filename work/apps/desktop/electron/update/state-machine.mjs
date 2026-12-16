// ── Update lifecycle state machine ─────────────────────────────────────
// 客户端更新（下载手动安装）主进程状态机。客户端不自动安装：链路收敛为
// check → download → verify → downloaded（提示用户手动安装）。主进程状态机与
// 事务文件（transaction.mjs）是更新生命周期的单一事实源；renderer 只展示状态
// 和提交用户意图（打开安装包所在文件夹）。
//
// 迁移登记规则(与 runtime-lifecycle.mjs / quit-lifecycle.mjs 同一决策):
//   1. 每个事件的 target 固定,等于迁移图的右值 —— 任何来源状态下事件
//      都如实迁移到 target;
//   2. expectedFrom 只登记真实存在的来源状态;
//   3. 命中未登记的 (state, event) 组合时,warn 记录诊断后仍按 target 迁移
//      (warn-and-proceed),不抛错 —— 运行期钩子(记日志/告警)由
//      onUnexpectedTransition 承担;
//   4. 未知事件名是编程错误(调用点全是固定字符串),直接 throw,由测试兜底。
//
// 状态集合:
//   idle → checking → downloading → verifying → downloaded;
//   失败分支 failed(download-failed / verify-failed,重试经 check-begin 回到 checking)。
// downloaded / failed 由调用方经 restore("idle") 回到 idle；交接前发现安装包不可用时，
// 调用方经 restore("failed") 从 downloaded 进入可重试的失败态。

/**
 * @typedef {"idle"|"checking"|"downloading"|"verifying"|"downloaded"|"failed"} UpdateState
 */

/**
 * @typedef {"check-begin"|"check-idle"|"download-begin"|"download-done"|"download-failed"|"verify-done"|"verify-failed"} UpdateEvent
 */

/** @type {readonly UpdateState[]} */
export const UPDATE_STATES = Object.freeze([
  "idle",
  "checking",
  "downloading",
  "verifying",
  "downloaded",
  "failed",
]);

/** @type {readonly UpdateEvent[]} */
export const UPDATE_EVENTS = Object.freeze([
  "check-begin",
  "check-idle",
  "download-begin",
  "download-done",
  "download-failed",
  "verify-done",
  "verify-failed",
]);

/**
 * 合法迁移表:
 *   - check-begin:自动/手动检查,idle(或 failed 重试 / downloaded 重新检查)进入 checking。
 *   - check-idle:无更新/检查失败/名额已满,回到 idle。
 *   - download-begin:有合法新版本且可下载,开始下载。
 *   - download-done:下载完成,进入 verifying。
 *   - download-failed:网络/传输/磁盘错误,进入 failed。
 *   - verify-done:大小/整包 MD5 校验通过,进入 downloaded(提示用户手动安装)。
 *   - verify-failed:校验失败,进入 failed。
 * @type {Readonly<Record<string, { target: UpdateState, expectedFrom: readonly string[] }>>}
 */
export const UPDATE_TRANSITIONS = Object.freeze({
  "check-begin": {
    target: "checking",
    expectedFrom: Object.freeze(["idle", "failed", "downloaded"]),
  },
  "check-idle": {
    target: "idle",
    expectedFrom: Object.freeze(["checking"]),
  },
  "download-begin": {
    target: "downloading",
    expectedFrom: Object.freeze(["checking"]),
  },
  "download-done": {
    target: "verifying",
    expectedFrom: Object.freeze(["downloading"]),
  },
  "download-failed": {
    target: "failed",
    expectedFrom: Object.freeze(["downloading"]),
  },
  "verify-done": {
    target: "downloaded",
    expectedFrom: Object.freeze(["verifying"]),
  },
  "verify-failed": {
    target: "failed",
    expectedFrom: Object.freeze(["verifying"]),
  },
});

/**
 * 纯函数迁移。返回 { state, expected }:state 恒为事件的 target;expected 表示
 * (state, event) 组合是否已登记。
 * @param {string} state 合法取值见 UPDATE_STATES;未知状态按未登记处理(warn-and-proceed)
 * @param {string} event 合法取值见 UPDATE_EVENTS;未知事件 throw(编程错误)
 * @returns {{ state: UpdateState, expected: boolean }}
 */
export function reduceUpdate(state, event) {
  const transition = UPDATE_TRANSITIONS[event];
  if (!transition) {
    throw new TypeError(`Unknown update event: ${String(event)}`);
  }
  return {
    state: transition.target,
    expected: transition.expectedFrom.includes(state),
  };
}

/**
 * 创建更新状态机实例(工厂注入,与 quit-lifecycle/runtime-lifecycle 同风格)。
 * @param {{ onUnexpectedTransition?: (details: { from: string, event: string, to: UpdateState }) => void }} [options]
 */
export function createUpdateStateMachine({ onUnexpectedTransition } = {}) {
  /** @type {UpdateState} */
  let state = "idle";
  return {
    /** @returns {UpdateState} */
    get state() {
      return state;
    },
    /**
     * 经状态机迁移;未登记迁移 warn-and-proceed(见文件头决策说明)。
     * @param {string} event 合法取值见 UPDATE_EVENTS;未知事件 throw(编程错误)
     * @returns {UpdateState} 迁移后的状态
     */
    transition(event) {
      const next = reduceUpdate(state, event);
      if (!next.expected) {
        onUnexpectedTransition?.({ from: state, event, to: next.state });
      }
      state = next.state;
      return state;
    },
    /**
     * 启动恢复:直接置为指定状态(仅合法状态,用于从事务文件恢复生命周期,
     * 如重启后恢复 downloaded)。未知状态 throw(编程错误)。
     * @param {string} nextState
     * @returns {UpdateState}
     */
    restore(nextState) {
      if (!UPDATE_STATES.some((candidate) => candidate === nextState)) {
        throw new TypeError(`Unknown update state: ${String(nextState)}`);
      }
      state = /** @type {UpdateState} */ (nextState);
      return state;
    },
  };
}
