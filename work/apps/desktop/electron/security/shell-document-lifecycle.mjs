import { setTimeout as delay } from "node:timers/promises";

export class ShellWindowClosedError extends Error {
  constructor() { super("Shell window closed"); this.name = "ShellWindowClosedError"; }
}

export const SHELL_RECOVERY_RETRY_DELAYS_MS = Object.freeze([0, 100, 500, 1_500]);

function deferred() {
  /** @type {(value?: unknown) => void} */ let resolve = () => {};
  let reject = (_error) => {};
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

/**
 * 一个窗口的一份文档生命周期。自有 loadURL 回执只结算所属操作；可信页面重新
 * 导航时交接给页面事件，不能用旧操作的 ERR_ABORTED 启动第三次导航。
 */
export function createShellDocumentLifecycle({
  loadDocument, canLoad, isTrustedDocument, beforeRecovery, afterRecovery,
  onExhausted, onAttemptFailed, onRecoveryError,
  wait = (ms, signal) => ms > 0 ? delay(ms, undefined, { signal }) : Promise.resolve(),
}) {
  const lifetime = new AbortController();
  let state = { phase: "unloaded", initialDocumentLoaded: false, initialPromise: null,
    recoveryPromise: null, pendingLoad: null, securityFailure: false };

  function active() { return !lifetime.signal.aborted && canLoad(); }
  function markLoaded() { state = { ...state, initialDocumentLoaded: true }; }

  function attemptLoad(source) {
    const pending = { ...deferred(), stage: "requested" };
    state = { ...state, pendingLoad: pending };
    // 先登记操作，再调用 Electron（其导航事件可以同步发出）。
    Promise.resolve().then(() => {
      if (!active() || state.pendingLoad !== pending) throw new Error("Window closed");
      return loadDocument(source);
    }).then(() => {
      if (state.pendingLoad === pending && pending.stage !== "handed-off") {
        if (isTrustedDocument()) pending.resolve();
        else pending.reject(new Error("Trusted document not loaded"));
      }
    }, (error) => {
      if (state.pendingLoad === pending && pending.stage !== "handed-off") pending.reject(error);
    });
    return pending.promise.finally(() => {
      if (state.pendingLoad === pending) state = { ...state, pendingLoad: null };
    });
  }

  function recover(reason, securityFailure = false) {
    if (!active()) return Promise.resolve(false);
    state = { ...state, securityFailure: state.securityFailure || securityFailure };
    if (state.recoveryPromise) return state.recoveryPromise;
    const operation = Promise.resolve().then(async () => {
      if (!active()) return false;
      beforeRecovery(reason);
      // 仅用户在原生恢复入口主动重试才会开启下一轮预算。
      do {
        state = { ...state, phase: "recovering" };
        for (const [index, ms] of SHELL_RECOVERY_RETRY_DELAYS_MS.entries()) {
          try {
            await wait(ms, lifetime.signal);
            if (!active()) return false;
            await attemptLoad(`recovery:${reason}`);
            if (!active()) return false;
            markLoaded();
            state = { ...state, phase: "ready" };
            afterRecovery(reason);
            return true;
          } catch (error) {
            if (!active()) return false;
            onAttemptFailed(error, index + 1, reason);
          }
        }
        state = { ...state, phase: "failed" };
        const choice = await Promise.race([
          onExhausted({ reason, securityFailure: state.securityFailure, signal: lifetime.signal }),
          closed.promise,
        ]);
        if (!active() || choice !== "retry") return false;
      } while (true);
    }).catch((error) => {
      if (active()) {
        state = { ...state, phase: "failed" };
        onRecoveryError(error);
      }
      return false;
    }).finally(() => {
      state = { ...state, recoveryPromise: null, securityFailure: false };
    });
    state = { ...state, phase: "recovering", recoveryPromise: operation };
    // 当前加载已被这次恢复接管，旧 Promise 只用于释放其等待者。
    state.pendingLoad?.reject(new Error("Document recovery took ownership"));
    return operation;
  }

  const closed = deferred();
  return {
    get phase() { return state.phase; },
    get initialDocumentLoaded() { return state.initialDocumentLoaded; },
    loadInitialDocument() {
      if (!state.initialPromise) {
        const promise = state.recoveryPromise ?? Promise.resolve().then(async () => {
          if (!active()) return false;
          state = { ...state, phase: "loading" };
          try {
            await attemptLoad("initial");
            if (!active()) return false;
            markLoaded();
            state = { ...state, phase: "ready" };
            return true;
          } catch {
            return recover("initial-load");
          }
        });
        state = { ...state, initialPromise: promise };
      }
      return state.initialPromise;
    },
    recover,
    navigationStarted() {
      const pending = state.pendingLoad;
      if (!active()) return;
      if (!pending) {
        if (state.phase === "ready") state = { ...state, phase: "navigating" };
        return;
      }
      pending.stage = pending.stage === "requested" ? "loading" : "handed-off";
    },
    documentLoaded() {
      if (active() && isTrustedDocument()) {
        state.pendingLoad?.resolve();
        if (state.phase === "navigating") state = { ...state, phase: "ready" };
      }
    },
    documentFailed(errorCode) {
      if (!active()) return;
      const pending = state.pendingLoad;
      if (pending) {
        // 错误事件和 Promise 结算同一个操作；取消由带操作身份的回执处理，
        // 避免旧导航的取消事件打断已接手的页面。
        if (errorCode !== -3) pending.reject(new Error(`Navigation failed: ${errorCode}`));
      } else if (errorCode !== -3 && state.phase === "navigating") {
        void recover("did-fail-load");
      }
    },
    networkServiceGone() {
      if (active() && !state.initialDocumentLoaded) {
        state.pendingLoad?.reject(new Error("Network Service exited before initial document"));
      }
    },
    close() {
      state = { ...state, phase: "closed" };
      lifetime.abort();
      state.pendingLoad?.reject(new Error("Window closed"));
      closed.resolve("closed");
    },
  };
}
