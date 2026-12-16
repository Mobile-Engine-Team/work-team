// 退出意图可重复，清理阶段只能前进；退出操作包含所有服务停止及遥测收尾。

/**
 * @typedef {"running"|"quit-confirming"|"quitting"|"disposing"|"exited"} QuitLifecyclePhase
 */

/** @type {readonly QuitLifecyclePhase[]} */
export const QUIT_LIFECYCLE_PHASES = Object.freeze([
  "running",
  "quit-confirming",
  "quitting",
  "disposing",
  "exited",
]);

/** @type {readonly string[]} */
export const QUIT_LIFECYCLE_EVENTS = Object.freeze([
  "quit-requested",
  "confirm-requested",
  "confirm-accepted",
  "confirm-rejected",
  "dispose-begin",
  "dispose-done",
  "hard-exit",
]);

/** @type {Readonly<Record<string, Partial<Record<QuitLifecyclePhase, QuitLifecyclePhase>>>>} */
export const QUIT_LIFECYCLE_TRANSITIONS = Object.freeze({
  "quit-requested": { running: "quitting", "quit-confirming": "quitting", quitting: "quitting", disposing: "disposing", exited: "exited" },
  "confirm-requested": { running: "quit-confirming" },
  "confirm-accepted": { "quit-confirming": "quitting" },
  "confirm-rejected": { "quit-confirming": "running" },
  "dispose-begin": { quitting: "disposing" },
  "dispose-done": { disposing: "exited", exited: "exited" },
  "hard-exit": { running: "exited", "quit-confirming": "exited", quitting: "exited", disposing: "exited", exited: "exited" },
});

/**
 * 非法事件记录告警并保持原阶段，不能靠覆盖状态假装迁移成功。
 * @param {QuitLifecyclePhase} state
 * @param {string} event
 * @returns {{ state: QuitLifecyclePhase, expected: boolean }}
 */
export function reduceQuitLifecycle(state, event) {
  const transition = QUIT_LIFECYCLE_TRANSITIONS[event];
  if (!transition) throw new TypeError(`Unknown quit lifecycle event: ${String(event)}`);
  const next = transition[state];
  return { state: next ?? state, expected: next !== undefined };
}

/**
 * 创建退出生命周期状态机实例(工厂注入,与 P0/P1 模块同风格)。
 * @param {{ onUnexpectedTransition?: (details: { from: QuitLifecyclePhase, event: string, to: QuitLifecyclePhase }) => void }} [options]
 */
export function createQuitLifecycle({ onUnexpectedTransition } = {}) {
  /** @type {QuitLifecyclePhase} */
  let phase = "running";
  /** @type {string | null} */
  let shutdownDocumentUrl = null;

  /** @param {string} event */
  function transition(event) {
    const next = reduceQuitLifecycle(phase, event);
    if (!next.expected) {
      onUnexpectedTransition?.({ from: phase, event, to: next.state });
    }
    phase = next.state;
    return phase;
  }

  return {
    /** @returns {QuitLifecyclePhase} */
    get phase() {
      return phase;
    },
    /** isQuitting:quit-confirming 阶段为 false(与原标志位语义一致)。 */
    get isQuitting() {
      return phase === "quitting" || phase === "disposing" || phase === "exited";
    },
    /** windowCloseConfirmationPending 等价物。 */
    get confirmationPending() {
      return phase === "quit-confirming";
    },
    /** runtimeDisposeInProgress 等价物。 */
    get disposeInProgress() {
      return phase === "disposing";
    },
    /** runtimeDisposedForQuit 等价物。 */
    get disposed() {
      return phase === "exited";
    },
    get shutdownDocumentUrl() {
      return shutdownDocumentUrl;
    },
    /** @param {string} url */
    setShutdownDocumentUrl(url) {
      shutdownDocumentUrl = url;
    },
    /** 所有「isQuitting = true」写入点(托盘/close-quit/confirmed/before-quit/recovery)。 */
    requestQuit() {
      transition("quit-requested");
    },
    /**
     * 用户退出且活跃会话 > 0:置确认在途。返回是否新发起(原代码的
     * !windowCloseConfirmationPending 防守——在途不重发)。
     * @returns {boolean}
     */
    requestCloseConfirmation() {
      if (phase === "quit-confirming") return false;
      if (phase !== "running") return false;
      transition("confirm-requested");
      return true;
    },
    /**
     * window-close-response 处理。返回是否受理(不在途一律忽略,
     * 与原 `!windowCloseConfirmationPending → return` 一致)。
     * @param {boolean} confirmed
     * @returns {boolean}
     */
    resolveCloseConfirmation(confirmed) {
      if (phase !== "quit-confirming") return false;
      transition(confirmed ? "confirm-accepted" : "confirm-rejected");
      return true;
    },
    /**
     * 整条退出编排的进入点。
     * @returns {"started"|"in-progress"|"done"}
     */
    beginDispose() {
      if (phase === "exited") return "done";
      if (phase === "disposing") return "in-progress";
      if (phase !== "quitting") throw new Error(`Cannot dispose before quit intent: ${phase}`);
      transition("dispose-begin");
      return "started";
    },
    /** dispose 链完成(含容错失败——退出不阻断,见 runtime.mjs dispose 的 catch)。 */
    finishDispose() {
      transition("dispose-done");
    },
    /** 第二个 SIGINT/SIGTERM 强退(process.exit 前置位)。 */
    hardExit() {
      transition("hard-exit");
    },
  };
}
