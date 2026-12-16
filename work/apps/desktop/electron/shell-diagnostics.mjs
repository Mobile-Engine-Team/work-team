import { randomUUID } from "node:crypto";
import { sanitizedUrlForLog } from "./security/url-log.mjs";

// 只观察事件，不判定就绪、不刷新、不参与恢复。latestNavigation 是记录时最近的
// 主文档导航序号，不能据此把迟到的失败认作当前导航失败；需同时核对事件 URL/帧。
export function createShellDiagnostics({ app, fileLog, getMainWindow }) {
  const runId = randomUUID();
  const startedAt = performance.now();
  const windows = new WeakMap();
  let sequence = 0;
  let loadSequence = 0;

  function token(value) {
    return typeof value === "string" && /^[a-z0-9_. :+-]{1,120}$/i.test(value)
      ? value : null;
  }

  function snapshot(win) {
    if (!win) return { window: "absent" };
    const tracked = windows.get(win);
    const identity = tracked ? {
      windowId: tracked.windowId,
      webContentsId: tracked.webContentsId,
      latestNavigation: tracked.navigation,
    } : {};
    try {
      if (win.isDestroyed()) return { ...identity, window: "destroyed" };
      const contents = win.webContents;
      if (contents.isDestroyed()) return { ...identity, window: "contents-destroyed" };
      const url = contents.getURL();
      return {
        ...identity, window: "alive", visible: win.isVisible(),
        loading: contents.isLoading(), loadingMainFrame: contents.isLoadingMainFrame(),
        rendererPid: contents.getOSProcessId(), crashed: contents.isCrashed(),
        documentUrl: url ? sanitizedUrlForLog(url) : "<empty>",
      };
    } catch {
      return { ...identity, window: "unavailable" };
    }
  }

  function record(event, win, details = {}, level = "info") {
    try {
      fileLog.log("main", level, ["[shell-trace]", {
        runId, sequence: ++sequence, at: new Date().toISOString(),
        elapsedMs: Math.round(performance.now() - startedAt), mainPid: process.pid,
        event, ...snapshot(win), ...details,
      }]);
    } catch {
      // 诊断失败不得改变导航、恢复或退出结果。
    }
  }

  const childGone = (_event, details) => record("child-process-gone", getMainWindow(), {
    processType: token(details.type), serviceName: token(details.serviceName),
    processName: token(details.name), reason: token(details.reason), exitCode: details.exitCode,
  }, details.reason === "clean-exit" ? "info" : "error");
  app.on("child-process-gone", childGone);
  app.once("will-quit", () => app.removeListener("child-process-gone", childGone));

  function observeWindow(win) {
    if (windows.has(win)) return;
    const contents = win.webContents;
    const tracked = { windowId: win.id, webContentsId: contents.id, navigation: 0 };
    windows.set(win, tracked);
    const listeners = [];
    function on(target, event, callback) {
      target.on(event, callback);
      listeners.push(() => target.removeListener(event, callback));
    }
    on(contents, "did-start-navigation", (_event, url, isInPlace, isMainFrame, frameProcessId, frameRoutingId) => {
      if (!isMainFrame) return;
      if (!isInPlace) tracked.navigation += 1;
      record("did-start-navigation", win, {
        target: sanitizedUrlForLog(url), isInPlace, frameProcessId, frameRoutingId,
      });
    });
    on(contents, "did-redirect-navigation", (_event, url, isInPlace, isMainFrame, frameProcessId, frameRoutingId) => {
      if (isMainFrame) record("did-redirect-navigation", win, {
        target: sanitizedUrlForLog(url), isInPlace, frameProcessId, frameRoutingId,
      });
    });
    on(contents, "did-navigate", (_event, url, httpResponseCode) => {
      record("did-navigate", win, { target: sanitizedUrlForLog(url), httpResponseCode });
    });
    for (const event of ["did-fail-provisional-load", "did-fail-load"]) {
      on(contents, event, (_event, errorCode, errorDescription, validatedURL, isMainFrame, frameProcessId, frameRoutingId) => {
        if (isMainFrame) record(event, win, {
          target: sanitizedUrlForLog(validatedURL), errorCode,
          errorDescription: token(errorDescription), frameProcessId, frameRoutingId,
        }, errorCode === -3 ? "info" : "error");
      });
    }
    for (const event of ["did-start-loading", "dom-ready", "did-finish-load", "did-stop-loading", "responsive", "unresponsive"]) {
      on(contents, event, () => record(event, win, {}, event === "unresponsive" ? "warn" : "info"));
    }
    on(contents, "render-process-gone", (_event, details) => {
      record("render-process-gone", win, { reason: token(details.reason), exitCode: details.exitCode }, "error");
    });
    on(contents, "preload-error", (_event, _path, error) => {
      record("preload-error", win, { errorName: token(error?.name), errorCode: token(error?.code) }, "error");
    });
    for (const event of ["ready-to-show", "show", "hide"]) {
      on(win, event, () => record(event, win));
    }
    win.once("closed", () => {
      record("closed", win);
      for (const remove of listeners) remove();
      // WeakMap 不持有窗口；保留编号供关闭后才拒绝的 loadURL 回执关联。
    });
    record("window-created", win);
  }

  // 保留原 loadURL Promise 与原错误，单独观察结果；loadId 区分初始加载与恢复加载。
  function loadURL(win, url, source) {
    const loadId = ++loadSequence;
    const details = { loadId, source: token(source), target: sanitizedUrlForLog(url) };
    record("load-requested", win, details);
    function rejected(error) {
      record("load-rejected", win, {
        ...details, errorCode: token(String(error?.code ?? "")),
        errno: Number.isInteger(error?.errno) ? error.errno : null,
      }, "warn");
    }
    try {
      const pending = win.webContents.loadURL(url);
      void pending.then(() => record("load-resolved", win, details), rejected);
      return pending;
    } catch (error) {
      rejected(error);
      throw error;
    }
  }

  return {
    observeWindow, loadURL,
    windowRequested: (win, source) => record("window-requested", win, { source: token(source) }),
  };
}
