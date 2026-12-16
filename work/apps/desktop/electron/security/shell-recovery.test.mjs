import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";

// shell-recovery.mjs 顶层 ESM 命名导入 electron，经 module.register 钩子重定向到
// electron-stub-for-test.mjs（原因见 electron-hooks-for-test.mjs 头注释）。
// register 必须先于被测模块的 import 执行，故此处用动态 import。
import { app as electronAppStub, dialog as electronDialogStub, shell as electronShellStub } from "../ipc/electron-stub-for-test.mjs";

register("../ipc/electron-hooks-for-test.mjs", import.meta.url);

import { createDevelopmentShellDocumentPolicy } from "./shell-document-policy.mjs";

const { createShellRecovery } = await import("./shell-recovery.mjs");

const SHELL_DOCUMENT_URL = "http://127.0.0.1:5173/index.html";
const SHELL_DOCUMENT_POLICY = createDevelopmentShellDocumentPolicy(SHELL_DOCUMENT_URL);

/**
 * 结构桩：窗口销毁后读 webContents getter 抛 "Object has been destroyed"，
 * 与真实 BrowserWindow 的销毁语义一致 —— 这是「退出链后半段守卫还在被调用」
 * 回归用例的关键前提。导航事件按 Electron 语义注册在 webContents 上。
 */
function createStubMainWindow({ webContentsId = 7 } = {}) {
  const beforeRequestListeners = [];
  const navigationListeners = new Map();
  const windowOpenHandlers = [];
  const loadURLCalls = [];
  const sequence = [];
  let destroyed = false;
  let currentUrl = SHELL_DOCUMENT_URL;
  const webContents = {
    id: webContentsId,
    isDestroyed: () => destroyed,
    session: {
      webRequest: {
        onBeforeRequest: (listener) => beforeRequestListeners.push(listener),
      },
    },
    on: (event, listener) => {
      const listeners = navigationListeners.get(event) ?? [];
      listeners.push(listener);
      navigationListeners.set(event, listeners);
    },
    setWindowOpenHandler: (handler) => windowOpenHandlers.push(handler),
    stop: () => {},
    getURL: () => currentUrl,
    loadURL: async (url) => {
      loadURLCalls.push(url);
      sequence.push(`loadURL:${url}`);
      currentUrl = url;
    },
  };
  const win = {
    get webContents() {
      if (destroyed) throw new TypeError("Object has been destroyed");
      return webContents;
    },
    isDestroyed: () => destroyed,
    isVisible: () => true,
    hide: () => {
      sequence.push("hide");
    },
    show: () => {},
    destroy: () => {
      destroyed = true;
    },
  };
  const openWindow = (url) => windowOpenHandlers.at(-1)({ url });
  return { win, beforeRequestListeners, navigationListeners, windowOpenHandlers, openWindow, loadURLCalls, sequence };
}

const openedOsUrls = [];
electronShellStub.openExternal = async (url) => {
  openedOsUrls.push(url);
};

function createHarness({ loadShellDocument = undefined } = {}) {
  let quitting = false;
  const routedUrls = [];
  const openedExternalLinks = [];
  const hiddenBrowserSurfaces = [];
  const logEntries = [];
  const { win, beforeRequestListeners, navigationListeners, windowOpenHandlers, openWindow, loadURLCalls, sequence } = createStubMainWindow();
  const recovery = createShellRecovery({
    loadShellDocument,
    getMainWindow: () => win,
    fileLog: { log: (...args) => logEntries.push(args) },
    appName: "MobileWork",
    shellDocumentUrl: SHELL_DOCUMENT_URL,
    shellDocumentPolicy: SHELL_DOCUMENT_POLICY,
    getShellQuitState: () => ({ isQuitting: quitting, shutdownDocumentUrl: null }),
    setQuitting: () => { quitting = true; },
    createBrowserTab: (url) => routedUrls.push(url),
    openUserInitiatedExternalLink: (url) => openedExternalLinks.push(url),
    hideEmbeddedBrowserSurfaces: () => {
      hiddenBrowserSurfaces.push("hide");
      sequence.push("hideBrowserSurfaces");
    },
  });
  recovery.installMainWindowRequestGuard(win);
  recovery.installMainWindowNavigationGuards(win);
  const requestListener = beforeRequestListeners.at(-1);
  assert.equal(typeof requestListener, "function");
  const emitNavigation = (event, ...args) => {
    for (const listener of navigationListeners.get(event) ?? []) listener({ preventDefault: () => {} }, ...args);
  };
  const auditMessages = () =>
    logEntries
      .flatMap((entry) => entry.at(-1) ?? [])
      .filter((line) => typeof line === "string" && line.includes("[security] shell navigation"));
  return {
    recovery,
    win,
    requestListener,
    routedUrls,
    openedExternalLinks,
    hiddenBrowserSurfaces,
    loadURLCalls,
    sequence,
    navigationListeners,
    windowOpenHandlers,
    openWindow,
    emitNavigation,
    auditMessages,
  };
}

test("首文档加载完成结果可供建窗调用方等待", async () => {
  const h = createHarness();
  const result = await h.recovery.loadInitialDocument(h.win);
  assert.equal(result, true);
  assert.deepEqual(h.loadURLCalls, [SHELL_DOCUMENT_URL]);
});

/** 让拦截分支 setImmediate 里的 fire-and-forget 收尾（路由/shell recovery）跑完。 */
function settleMacrotasks() {
  return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
}

test("回归：主窗口销毁后，同 session 上其它 webContents 的请求不再抛 Object has been destroyed", () => {
  const { win, requestListener } = createHarness();
  win.destroy();
  const decisions = [];
  assert.doesNotThrow(() =>
    requestListener(
      { webContentsId: 99, resourceType: "xhr", url: "https://example.com/api" },
      (decision) => decisions.push(decision),
    ),
  );
  assert.deepEqual(decisions, [{ cancel: false }]);
});

test("回归：拦截判定后窗口才销毁，setImmediate 收尾不再触碰窗口、不再路由", async () => {
  const { win, requestListener, routedUrls } = createHarness();
  const decisions = [];
  requestListener(
    { webContentsId: 7, resourceType: "mainFrame", url: "https://example.com/page" },
    (decision) => decisions.push(decision),
  );
  win.destroy();
  await settleMacrotasks();
  assert.deepEqual(decisions, [{ cancel: true }]);
  assert.deepEqual(routedUrls, []);
});

test("存活窗口：主窗口自身的非可信 mainFrame 请求仍被拦截并路由到内嵌浏览器 tab", async () => {
  const { requestListener, routedUrls } = createHarness();
  const decisions = [];
  requestListener(
    { webContentsId: 7, resourceType: "mainFrame", url: "https://example.com/page" },
    (decision) => decisions.push(decision),
  );
  assert.deepEqual(decisions, [{ cancel: true }]);
  await settleMacrotasks();
  assert.deepEqual(routedUrls, ["https://example.com/page"]);
});

test("存活窗口：非主窗口 webContents、可信文档与非 mainFrame 请求一律放行", () => {
  const { requestListener, routedUrls } = createHarness();
  const decisions = [];
  requestListener({ webContentsId: 99, resourceType: "mainFrame", url: "https://example.com/" }, (d) => decisions.push(d));
  requestListener({ webContentsId: 7, resourceType: "mainFrame", url: SHELL_DOCUMENT_URL }, (d) => decisions.push(d));
  requestListener({ webContentsId: 7, resourceType: "xhr", url: "https://example.com/api" }, (d) => decisions.push(d));
  assert.deepEqual(decisions, [{ cancel: false }, { cancel: false }, { cancel: false }]);
  assert.deepEqual(routedUrls, []);
});

test("用户点击的外链被 will-navigate 取消后转交侧栏内置浏览器，且不整页恢复", async () => {
  const { emitNavigation, openedExternalLinks, routedUrls, loadURLCalls, hiddenBrowserSurfaces } = createHarness();
  const url = "https://finance.eastmoney.com/a/202608143842138635.html";

  // will-navigate 先取消导航并转交渲染层。
  emitNavigation("will-navigate", url);
  assert.deepEqual(openedExternalLinks, [url]);
  assert.deepEqual(routedUrls, []);
  assert.deepEqual(loadURLCalls, []);

  // Chromium 先派发的 did-start-navigation 随后到达，不得触发路由或恢复。
  emitNavigation("did-start-navigation", url, false, true);
  await settleMacrotasks();
  assert.deepEqual(loadURLCalls, []);
  assert.deepEqual(routedUrls, []);
  assert.deepEqual(hiddenBrowserSurfaces, []);
});

test("同一 URL 的重复用户点击只转交一次内置浏览器", () => {
  const { emitNavigation, openedExternalLinks } = createHarness();
  const url = "https://example.com/article";
  emitNavigation("will-navigate", url);
  emitNavigation("will-navigate", url);
  assert.deepEqual(openedExternalLinks, [url]);
});

test("程序化导航（没有 will-navigate）仍整页恢复，并在重载前隐藏内嵌浏览器原生视图", async () => {
  const { emitNavigation, routedUrls, loadURLCalls, hiddenBrowserSurfaces, sequence } = createHarness();
  const url = "https://example.com/programmatic";

  emitNavigation("did-start-navigation", url, false, true);
  await settleMacrotasks();

  assert.deepEqual(routedUrls, [url]);
  assert.deepEqual(hiddenBrowserSurfaces, ["hide"]);
  assert.deepEqual(loadURLCalls, [SHELL_DOCUMENT_URL]);
  // 隐藏发生在重载之前，避免被拦截网页在恢复后继续盖住界面。
  assert.ok(sequence.indexOf("hideBrowserSurfaces") < sequence.indexOf(`loadURL:${SHELL_DOCUMENT_URL}`));
});

test("不可打开的协议被用户点击时整页恢复同样被抑制", async () => {
  const { emitNavigation, openedExternalLinks, loadURLCalls } = createHarness();
  emitNavigation("will-navigate", "mailto:someone@example.com");
  emitNavigation("did-start-navigation", "mailto:someone@example.com", false, true);
  await settleMacrotasks();
  assert.deepEqual(openedExternalLinks, []);
  assert.deepEqual(loadURLCalls, []);
});

test("主窗口 window.open：http(s)/mailto 交系统打开，file:/smb:/自定义协议一律拒绝", () => {
  const { openWindow, auditMessages } = createHarness();
  openedOsUrls.length = 0;

  for (const url of [
    "https://example.com/article",
    "http://cmitoa.hq.cmcc/portal-new/index",
    "mailto:help@example.com",
  ]) {
    assert.deepEqual(openWindow(url), { action: "deny" });
  }
  assert.deepEqual(openedOsUrls, [
    "https://example.com/article",
    "http://cmitoa.hq.cmcc/portal-new/index",
    "mailto:help@example.com",
  ]);

  for (const url of [
    "file:///C:/Windows/notepad.exe",
    "file:///tmp/report.html",
    "smb://fileserver/share",
    "openwork://oidc/callback?code=1",
    "myapp://payload",
    "javascript:alert(1)",
  ]) {
    assert.deepEqual(openWindow(url), { action: "deny" });
  }
  assert.deepEqual(openedOsUrls, [
    "https://example.com/article",
    "http://cmitoa.hq.cmcc/portal-new/index",
    "mailto:help@example.com",
  ]);

  const messages = auditMessages();
  assert.equal(messages.filter((line) => line.includes("new-window-blocked-protocol")).length, 6);
  assert.ok(messages.some((line) => line.includes("new-window-blocked-protocol") && line.includes("file:<local-path-redacted>")));
  assert.ok(messages.some((line) => line.includes("new-window-blocked-protocol") && line.includes("smb:<content-redacted>")));
  assert.equal(messages.filter((line) => line.includes("new-window-denied")).length, 3);
});

test("主窗口 window.open：loopback 子窗口与可信壳文档仍放行，file: 不再开子窗口", () => {
  const { openWindow } = createHarness();
  openedOsUrls.length = 0;

  assert.deepEqual(openWindow(SHELL_DOCUMENT_URL), { action: "allow" });
  assert.deepEqual(openWindow("http://127.0.0.1:5173/settings"), { action: "allow" });
  assert.deepEqual(openWindow("http://localhost:5173/preview"), { action: "allow" });
  assert.deepEqual(openWindow("file:///tmp/report.html"), { action: "deny" });
  assert.deepEqual(openedOsUrls, []);
});

test("恢复耗尽显示原生选择，手动重试成功返回同一个建窗等待", async () => {
  const original = electronDialogStub.showMessageBox;
  const choices = [];
  let calls = 0;
  electronDialogStub.showMessageBox = async (options) => { choices.push(options); return { response: 0 }; };
  try {
    const h = createHarness({ loadShellDocument: async () => { if (++calls <= 5) throw new Error("offline"); } });
    assert.equal(await h.recovery.loadInitialDocument(h.win), true);
    assert.equal(calls, 6);
    assert.equal(choices.length, 1);
    assert.deepEqual(choices[0].buttons, ["重试", "重启客户端", "退出"]);
  } finally { electronDialogStub.showMessageBox = original; }
});

for (const response of [1, 2]) {
  test(`恢复耗尽选择 ${response === 1 ? "重启" : "退出"}，结束首文档等待`, async () => {
    const original = { ...electronDialogStub, ...electronAppStub };
    const actions = [];
    electronDialogStub.showMessageBox = async () => ({ response });
    electronAppStub.relaunch = () => actions.push("relaunch");
    electronAppStub.quit = () => actions.push("quit");
    try {
      const h = createHarness({ loadShellDocument: async () => { throw new Error("offline"); } });
      assert.equal(await h.recovery.loadInitialDocument(h.win), false);
      assert.deepEqual(actions, response === 1 ? ["relaunch", "quit"] : ["quit"]);
    } finally {
      electronDialogStub.showMessageBox = original.showMessageBox;
      electronAppStub.relaunch = original.relaunch;
      electronAppStub.quit = original.quit;
    }
  });
}

test("只接收 Network Service 的异常退出，其他子进程和正常退出不重载", async () => {
  const loads = [];
  const h = createHarness({ loadShellDocument: () => new Promise((resolve) => { loads.push(resolve); }) });
  const ready = h.recovery.loadInitialDocument(h.win);
  await settleMacrotasks();
  for (const details of [
    { type: "GPU", serviceName: "network.mojom.NetworkService", reason: "crashed" },
    { type: "Utility", serviceName: "other", reason: "crashed" },
    { type: "Utility", serviceName: "network.mojom.NetworkService", reason: "clean-exit" },
  ]) h.recovery.handleChildProcessGone(details);
  await settleMacrotasks(); assert.equal(loads.length, 1);
  h.recovery.handleChildProcessGone({ type: "Utility", serviceName: "network.mojom.NetworkService", reason: "crashed" });
  await settleMacrotasks(); assert.equal(loads.length, 2);
  loads[1](); assert.equal(await ready, true);
  h.recovery.handleChildProcessGone({ type: "Utility", serviceName: "network.mojom.NetworkService", reason: "crashed" });
  await settleMacrotasks(); assert.equal(loads.length, 2);
  loads[0]();
});

test("不可信导航的恢复耗尽仍安全退出，不提供继续访问不可信页面的入口", async () => {
  const originalMessage = electronDialogStub.showMessageBox;
  const originalError = electronDialogStub.showErrorBox;
  const originalQuit = electronAppStub.quit;
  const calls = [];
  electronDialogStub.showMessageBox = async () => { calls.push("unexpected-choice"); return { response: 0 }; };
  electronDialogStub.showErrorBox = () => calls.push("error");
  electronAppStub.quit = () => calls.push("quit");
  try {
    const h = createHarness({ loadShellDocument: async () => { throw new Error("unavailable"); } });
    h.emitNavigation("did-navigate", "https://untrusted.example/");
    await settleMacrotasks();
    assert.equal(await h.recovery.loadInitialDocument(h.win), false);
    assert.equal(h.win.isDestroyed(), true);
    assert.deepEqual(calls, ["error", "quit"]);
  } finally {
    electronDialogStub.showMessageBox = originalMessage;
    electronDialogStub.showErrorBox = originalError;
    electronAppStub.quit = originalQuit;
  }
});
