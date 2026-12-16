import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createShellDiagnostics } from "./shell-diagnostics.mjs";

function fixture({ loggerThrows = false } = {}) {
  const app = new EventEmitter();
  const entries = [];
  let currentWindow = null;
  const diagnostics = createShellDiagnostics({
    app, getMainWindow: () => currentWindow,
    fileLog: { log: (_scope, level, [_prefix, data]) => {
      if (loggerThrows) throw new Error("disk unavailable");
      entries.push({ level, ...data });
    } },
  });
  function window(id) {
    let destroyed = false;
    const contents = Object.assign(new EventEmitter(), {
      id: id * 10, isDestroyed: () => destroyed,
      isLoading: () => true, isLoadingMainFrame: () => true,
      isCrashed: () => false, getOSProcessId: () => 123,
      getURL: () => "https://user:secret@example.com/private?token=secret#secret",
      loadURL: () => Promise.resolve("loaded"),
    });
    const win = Object.assign(new EventEmitter(), {
      id, isDestroyed: () => destroyed, isVisible: () => true,
      destroy: () => { destroyed = true; win.emit("closed"); },
    });
    Object.defineProperty(win, "webContents", { get: () => {
      if (destroyed) throw new Error("Object has been destroyed");
      return contents;
    } });
    currentWindow = win;
    diagnostics.observeWindow(win);
    return { win, contents };
  }
  return { app, entries, diagnostics, window };
}

test("导航取消和新导航均保留，迟到失败不冒充当前导航结果", () => {
  const { window, entries, diagnostics } = fixture();
  const { win, contents } = window(1);
  diagnostics.observeWindow(win);
  contents.emit("did-start-navigation", {}, "https://example.com/old?secret", false, true, 10, 1);
  contents.emit("did-start-navigation", {}, "https://example.com/new?secret", false, true, 20, 2);
  contents.emit("did-fail-provisional-load", {}, -3, "ERR_ABORTED", "https://example.com/old?secret", true, 10, 1);
  contents.emit("dom-ready");
  contents.emit("did-finish-load");
  contents.emit("did-stop-loading");
  assert.equal(entries.filter((entry) => entry.event === "window-created").length, 1);
  const aborted = entries.find((entry) => entry.event === "did-fail-provisional-load");
  assert.equal(aborted.latestNavigation, 2);
  assert.equal(aborted.frameProcessId, 10);
  assert.equal(aborted.frameRoutingId, 1);
  assert.equal(aborted.errorCode, -3);
  assert.equal(aborted.level, "info");
  assert.deepEqual(entries.map((entry) => entry.sequence), entries.map((_, i) => i + 1));
  assert.equal(new Set(entries.map((entry) => entry.runId)).size, 1);
  assert.ok(entries.every((entry) => !Number.isNaN(Date.parse(entry.at)) && entry.elapsedMs >= 0));
  assert.ok(!JSON.stringify(entries).includes("secret"));
  assert.ok(!JSON.stringify(entries).includes("private"));
});

test("网络子进程事件关联当前窗口，未建窗和窗口销毁后也可记录", () => {
  const { app, entries, window } = fixture();
  const gone = { type: "Utility", serviceName: "network.mojom.NetworkService", name: "Network Service", reason: "crashed", exitCode: 9 };
  app.emit("child-process-gone", {}, gone);
  assert.equal(entries.at(-1).window, "absent");
  const { win } = window(1);
  app.emit("child-process-gone", {}, gone);
  assert.equal(entries.at(-1).windowId, 1);
  assert.equal(entries.at(-1).serviceName, gone.serviceName);
  win.destroy();
  app.emit("child-process-gone", {}, gone);
  assert.equal(entries.at(-1).window, "destroyed");
  assert.equal(entries.at(-1).windowId, 1);
  window(2);
  app.emit("child-process-gone", {}, gone);
  assert.equal(entries.at(-1).windowId, 2);
  app.emit("will-quit");
  assert.equal(app.listenerCount("child-process-gone"), 0);
});

test("iframe 不污染主导航序号，页内跳转不冒充新文档，关闭时只清除诊断订阅", () => {
  const { window, entries } = fixture();
  const { win, contents } = window(1);
  const businessListener = () => {};
  contents.on("dom-ready", businessListener);
  contents.emit("did-start-navigation", {}, "https://iframe.example", false, false, 30, 3);
  contents.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", "https://iframe.example", false, 30, 3);
  assert.equal(entries.length, 1);
  contents.emit("did-start-navigation", {}, "https://example.com/#hash", true, true, 20, 2);
  assert.equal(entries.at(-1).latestNavigation, 0);
  win.destroy();
  assert.equal(entries.at(-1).event, "closed");
  assert.equal(contents.listenerCount("did-start-navigation"), 0);
  assert.deepEqual(contents.listeners("dom-ready"), [businessListener]);
});

test("初始和恢复加载保持 Promise 与错误原值，日志失败不会改变结果", async () => {
  for (const loggerThrows of [false, true]) {
    const { window, entries, diagnostics } = fixture({ loggerThrows });
    const { win, contents } = window(1);
    const success = Promise.resolve("loaded");
    contents.loadURL = () => success;
    assert.equal(diagnostics.loadURL(win, "http://localhost:5177/?token=secret", "initial"), success);
    await success;
    const error = Object.assign(new Error("https://secret.example/?token=secret"), { code: "ERR_ABORTED", errno: -3 });
    const failure = Promise.reject(error);
    contents.loadURL = () => failure;
    assert.equal(diagnostics.loadURL(win, "http://localhost:5177/", "recovery"), failure);
    await assert.rejects(failure, (received) => received === error);
    contents.loadURL = () => { throw error; };
    assert.throws(() => diagnostics.loadURL(win, "file:///private/secret", "initial"), (received) => received === error);
    if (!loggerThrows) {
      const rejected = entries.filter((entry) => entry.event === "load-rejected");
      assert.equal(rejected.length, 2);
      assert.equal(rejected[0].source, "recovery");
      assert.equal(rejected[0].errorCode, "ERR_ABORTED");
      assert.ok(!JSON.stringify(entries).includes("secret"));
    }
  }
});

test("渲染崩溃与预加载异常保留元信息，错误内容和路径不会写入追踪", () => {
  const { window, entries } = fixture();
  const { contents } = window(1);
  contents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 11 });
  assert.equal(entries.at(-1).reason, "crashed");
  contents.emit("preload-error", {}, "/private/secret.mjs", new Error("token=secret"));
  assert.equal(entries.at(-1).errorName, "Error");
  assert.ok(!JSON.stringify(entries).includes("secret"));
});

test("激活与启动分别记录建窗请求，已有窗口仍加载时保留实际快照", () => {
  const { window, entries, diagnostics } = fixture();
  diagnostics.windowRequested(null, "activate");
  const { win } = window(1);
  diagnostics.windowRequested(win, "when-ready");
  assert.equal(entries[0].source, "activate");
  assert.equal(entries[0].window, "absent");
  assert.equal(entries.at(-1).source, "when-ready");
  assert.equal(entries.at(-1).windowId, 1);
  assert.equal(entries.at(-1).loadingMainFrame, true);
});
