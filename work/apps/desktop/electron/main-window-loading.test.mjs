import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { ShellWindowClosedError } from "./security/shell-document-lifecycle.mjs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
const start = source.indexOf("function createMainWindow(");
const end = source.indexOf("\n// 壳 preload", start);
assert.ok(start >= 0 && end > start);

function deferred() {
  /** @type {(value?: unknown) => void} */
  let resolve = () => {};
  let reject = (_error) => {};
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function harness({ maximized = false, hidden = false } = {}) {
  const migration = deferred();
  const document = deferred();
  const loading = deferred();
  const recovery = deferred();
  const calls = [];
  const windows = [];
  const noop = () => {};
  class Window extends EventEmitter {
    webContents = new EventEmitter();
    setTitle = noop;
    destroyed = false;
    constructor() { super(); windows.push(this); }
    isDestroyed() { return this.destroyed; }
    isMinimized() { return false; }
    focus() { calls.push("focus"); }
    maximize() { calls.push("maximize"); }
    show() { calls.push("show"); }
    destroy() { this.destroyed = true; this.emit("closed"); }
    async loadURL() {
      calls.push("loadURL");
      loading.resolve();
      await document.promise;
      this.emit("ready-to-show");
    }
  }
  const { create, show } = runInNewContext(`
    let mainWindow = null;
    let mainWindowCreationPromise = null;
    let persistedMainWindowState = null;
    let minimumContentSizeRefreshTimer = null;
    let windowStatePersistTimer = null;
    ${source.slice(start, end)}
    ${source.slice(source.indexOf("async function showMainWindow() {"), source.indexOf("// Process-level CDP"))}
    ({ create: createMainWindow, show: showMainWindow });
  `, {
    ShellWindowClosedError,
    browserWindowManager: { createWindow: noop },
    createTrustedIpcMainFacade: noop, logDeniedIpc: noop, ipcMain: {}, IPC_SENDER_ROLES: { INNER_BROWSER: "browser" },
    path, __dirname: "/test", process: { platform: "darwin" }, console: { log: noop },
    shellDiagnostics: { windowRequested: noop, observeWindow: noop, loadURL: (win, url) => win.loadURL(url) },
    BrowserWindow: Window, screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({}) },
    resolveInitialMainWindowState: () => ({ bounds: {}, maximized }),
    macosVibrancyForCurrentTheme: () => "sidebar", IN_APP_PRODUCT_NAME: "MobileWork",
    APP_ICON_IMAGE: null, SHELL_DOCUMENT_POLICY_ARGUMENT: "test", SHELL_DOCUMENT_URL: "test://index.html",
    applyApplicationMenuVisibility: noop, applyMinimumContentSize: noop,
    shellRecovery: { installMainWindowRequestGuard: noop, installMainWindowNavigationGuards: noop,
      notifyMainWindowClosed: noop,
      loadInitialDocument: async (win) => {
        if (win.isDestroyed()) return false;
        try { await win.loadURL(); }
        catch { if (!await recovery.promise) return false; }
        calls.push("loaded");
        return true;
      } },
    browserPanel: { destroyBrowserView: noop },
    isDevToolsDisabled: () => false, isDevMode: true, loginHiddenLaunch: hidden,
    ensureShellStorageMigration: () => migration.promise, flushPendingOidcResult: noop,
    revealFromLoginHidden: noop,
    app: { dock: { hide: () => calls.push("dock-hide"), show: async () => {} } },
  });
  return { create, show, calls, windows, migration, document, loading, recovery };
}

test("重复激活等待同一份完整加载，不提前返回半成品窗口", async () => {
  const h = harness({ maximized: true });
  const first = h.create();
  const second = h.create();
  assert.equal(first, second);
  await Promise.resolve();
  assert.equal(h.windows.length, 1);
  assert.deepEqual(h.calls, []);
  h.migration.resolve();
  await h.loading.promise;
  let revealed = false;
  const activation = h.show().then(() => { revealed = true; });
  await Promise.resolve();
  assert.equal(revealed, false);
  assert.deepEqual(h.calls, ["loadURL"]);
  h.document.resolve();
  await activation;
  assert.deepEqual(h.calls, ["loadURL", "maximize", "show", "loaded", "show", "focus"]);
});

test("开机隐藏启动不因恢复最大化提前亮窗，关闭后可重建", async () => {
  const h = harness({ maximized: true, hidden: true });
  h.migration.resolve();
  h.document.resolve();
  const first = await h.create();
  assert.deepEqual(h.calls, ["loadURL", "dock-hide", "loaded"]);
  first.destroy();
  const second = await h.create();
  assert.notEqual(first, second);
  assert.equal(h.windows.length, 2);
});

test("加载失败传递给所有调用方，不把未加载窗口当成成功", async () => {
  const h = harness();
  h.migration.resolve();
  const first = h.create();
  const firstFailure = assert.rejects(first, /Shell window closed/);
  await h.loading.promise;
  const secondFailure = assert.rejects(h.create(), /Shell window closed/);
  h.document.reject(new Error("load failed"));
  h.recovery.resolve(false);
  await Promise.all([firstFailure, secondFailure]);
  await assert.rejects(h.create(), /Shell window closed/);
  assert.deepEqual(h.calls, ["loadURL"]);
});

test("首次加载失败后等待既有壳恢复；恢复成功后激活仍复用已就绪窗口", async () => {
  const h = harness();
  h.migration.resolve();
  const created = h.create();
  await h.loading.promise;
  h.document.reject(new Error("load failed"));
  let resolved = false;
  void created.then(() => { resolved = true; });
  await Promise.resolve();
  assert.equal(resolved, false);
  h.recovery.resolve(true);
  const win = await created;
  assert.equal(win, await h.create());
  assert.equal(h.windows.length, 1);
  assert.deepEqual(h.calls, ["loadURL", "loaded"]);
});

test("迁移失败属于初始化失败，不用重载页面冒充恢复", async () => {
  const h = harness();
  const created = h.create();
  const failed = assert.rejects(created, /migration failed/);
  h.migration.reject(new Error("migration failed"));
  await failed;
  assert.deepEqual(h.calls, []);
});

test("迁移期间关闭并重建，旧等待不加载或返回新窗口", async () => {
  const h = harness();
  const old = h.create();
  const cancelled = assert.rejects(old, /Shell window closed/);
  await Promise.resolve();
  h.windows[0].destroy();
  const next = h.create();
  h.migration.resolve(); h.document.resolve();
  await cancelled;
  const win = await next;
  assert.equal(win, h.windows[1]);
  assert.equal(await h.create(), win);
  assert.equal(h.calls.filter((call) => call === "loadURL").length, 1);
});
