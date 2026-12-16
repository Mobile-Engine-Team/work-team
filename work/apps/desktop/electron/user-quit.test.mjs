import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createQuitLifecycle } from "./quit-lifecycle.mjs";
import { createUserQuitHandler } from "./user-quit.mjs";

const source = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
function between(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `主进程接线片段缺失：${start}`);
  return source.slice(first, last);
}

// 执行实际主进程的托盘、亮窗、关闭与应答接线；仅替换原生窗口，不启动 Electron。
function createHarness(platform, preference = "minimize", activeCount = 1) {
  const calls = [];
  const handlers = new Map();
  const ipcHandlers = new Map();
  const lifecycle = createQuitLifecycle();
  let menu = [];
  let visible = false;
  let minimized = true;
  let restoreError = null;
  const mainWindow = {
    isDestroyed: () => false,
    isMinimized: () => minimized,
    restore: () => {
      if (restoreError) throw restoreError;
      minimized = false;
      calls.push("restore");
    },
    show: () => { visible = true; calls.push("show"); },
    focus: () => calls.push("focus"),
    hide: () => { visible = false; calls.push("hide"); },
    on: (name, handler) => handlers.set(name, handler),
    webContents: { send: (channel) => calls.push(channel) },
  };
  const context = vm.createContext({
    process: { platform },
    appTray: null,
    APP_NAME: "MobileWork",
    APP_ICON_IMAGE: { isEmpty: () => false, resize: () => ({ setTemplateImage() {} }) },
    Tray: class {
      setToolTip() {}
      setContextMenu(value) { menu = value; }
      on() {}
    },
    Menu: { buildFromTemplate: (value) => value },
    app: {
      dock: {
        show: async () => { calls.push("dock:show"); },
        hide: () => calls.push("dock:hide"),
      },
      quit: () => calls.push("quit"),
    },
    console: { warn: (...args) => calls.push(args) },
    mainWindow,
    quitLifecycle: lifecycle,
    activeSessionCount: activeCount,
    windowClosePref: preference,
    revealFromLoginHidden: () => calls.push("reveal"),
    createMainWindow: async () => mainWindow,
    persistMainWindowState: () => calls.push("persist"),
    createUserQuitHandler,
    shellIpcMain: { on: (name, handler) => ipcHandlers.set(name, handler) },
  });
  vm.runInContext([
    between("function ensureTray() {", "// Process-level CDP"),
    between("const requestUserQuit = createUserQuitHandler({", "const shellRecovery ="),
    between('  mainWindow.on("close", (event) => {', '  mainWindow.on("closed", () => {'),
    between('shellIpcMain.on("mobilework:window-close-response",', 'registerMigrationIpc({ app,'),
    "ensureTray();",
  ].join("\n"), context);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {
    calls,
    lifecycle,
    get visible() { return visible; },
    async trayQuit() { menu.find((item) => item.label === "退出").click(); await settle(); },
    async closeWindow() {
      handlers.get("close")({ preventDefault: () => calls.push("preventDefault") });
      await settle();
    },
    /** @param {boolean} confirmed @param {unknown} [sender] */
    respond(confirmed, sender = mainWindow.webContents) {
      ipcHandlers.get("mobilework:window-close-response")({ sender }, confirmed);
    },
    finishTasks() { context.activeSessionCount = 0; },
    failRestore() { restoreError = new Error("窗口恢复失败"); },
  };
}

const confirmation = "mobilework:window-close-requested";
for (const platform of ["win32", "darwin", "linux"]) {
  for (const preference of ["minimize", "quit"]) {
    test(`${platform}/${preference}：托盘退出先亮窗确认，取消保留任务，确认才退出`, async () => {
      const h = createHarness(platform, preference);
      await h.trayQuit();
      assert.equal(h.visible, true);
      assert.equal(h.lifecycle.phase, "quit-confirming");
      assert.deepEqual(h.calls, [
        "reveal", ...(platform === "darwin" ? ["dock:show"] : []),
        "restore", "show", "focus", confirmation,
      ]);
      h.respond(false);
      assert.equal(h.lifecycle.phase, "running");
      assert.ok(!h.calls.includes("quit"));
      await h.trayQuit();
      h.respond(true);
      assert.equal(h.lifecycle.phase, "quitting");
      assert.equal(h.calls.filter((call) => call === "quit").length, 1);
    });

    test(`${platform}/${preference}：没有执行中任务时托盘直接退出`, async () => {
      const h = createHarness(platform, preference, 0);
      await h.trayQuit();
      assert.deepEqual(h.calls, ["quit"]);
      assert.equal(h.lifecycle.phase, "quitting");
    });
  }

  test(`${platform}：关闭按钮仍按偏好隐藏或确认退出`, async () => {
    const minimized = createHarness(platform);
    await minimized.closeWindow();
    assert.deepEqual(minimized.calls, [
      "persist", "preventDefault", "hide", ...(platform === "darwin" ? ["dock:hide"] : []),
    ]);
    assert.equal(minimized.lifecycle.phase, "running");
    await minimized.trayQuit();
    assert.equal(minimized.visible, true);
    assert.ok(minimized.calls.includes(confirmation));

    const quit = createHarness(platform, "quit");
    await quit.closeWindow();
    assert.equal(quit.lifecycle.phase, "quit-confirming");
    assert.ok(!quit.calls.includes("quit"));
    quit.respond(true);
    assert.equal(quit.calls.at(-1), "quit");

    const idle = createHarness(platform, "quit", 0);
    await idle.closeWindow();
    assert.equal(idle.lifecycle.phase, "quitting");
    assert.ok(!idle.calls.includes(confirmation));
  });
}

test("连续点击不重复弹窗；任务结束不绕过尚未应答的确认", async () => {
  const h = createHarness("darwin");
  await Promise.all([h.trayQuit(), h.trayQuit()]);
  h.finishTasks();
  await h.trayQuit();
  assert.equal(h.calls.filter((call) => call === confirmation).length, 1);
  assert.ok(!h.calls.includes("quit"));
  h.respond(false);
  await h.trayQuit();
  assert.equal(h.calls.at(-1), "quit");
});

test("确认框随窗口隐藏后再次点托盘退出会恢复已有确认框", async () => {
  const h = createHarness("linux");
  await h.trayQuit();
  await h.closeWindow();
  assert.equal(h.visible, false);
  await h.trayQuit();
  assert.equal(h.visible, true);
  assert.equal(h.calls.filter((call) => call === confirmation).length, 1);
});

test("窗口恢复失败不退出，记录错误并解除确认在途", async () => {
  const h = createHarness("win32");
  h.failRestore();
  await h.trayQuit();
  assert.equal(h.lifecycle.phase, "running");
  assert.ok(!h.calls.includes("quit"));
  assert.ok(!h.calls.includes(confirmation));
  assert.ok(h.calls.some(Array.isArray));
});

test("忽略其他窗口与重复应答；已经进入退出流程时不再弹确认", async () => {
  const h = createHarness("win32");
  await h.trayQuit();
  h.respond(true, { send() {} });
  assert.equal(h.lifecycle.phase, "quit-confirming");
  h.respond(true);
  h.respond(true);
  await h.trayQuit();
  assert.equal(h.calls.filter((call) => call === confirmation).length, 1);
  assert.equal(h.calls.filter((call) => call === "quit").length, 1);
});

test("系统退出在亮窗期间发生时不投递迟到确认", async () => {
  const lifecycle = createQuitLifecycle();
  const calls = [];
  const quit = createUserQuitHandler({
    lifecycle,
    getActiveSessionCount: () => 1,
    showMainWindow: async () => { lifecycle.requestQuit(); },
    sendCloseConfirmation: () => calls.push("confirm"),
    quitApp: () => calls.push("quit"),
    onError: (error) => { throw error; },
  });
  await quit();
  assert.deepEqual(calls, []);
  assert.equal(lifecycle.phase, "quitting");
});
