// ipc.mjs：更新子系统 IPC 注册与状态推送的测试（stub ipcMain / 窗口）。

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { registerUpdateIpc, makeStateEmitter } from "./ipc.mjs";

/** 最小 ipcMain stub：记录 handle 注册，支持调用已注册 handler。 */
function makeFakeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) {
      handlers.set(channel, fn);
    },
  };
}

describe("registerUpdateIpc", () => {
  it("注册 6 个 channel(5 invoke + 1 状态推送)并转发到 coordinator 方法", async () => {
    const ipcMain = makeFakeIpcMain();
    const calls = [];
    const coordinator = {
      getState: () => ({ state: "idle" }),
      check: async () => {
        calls.push(["check"]);
        return { shouldUpdate: true };
      },
      revealPackage: async () => {
        calls.push(["revealPackage"]);
        return { ok: true };
      },
      launchInstaller: async () => {
        calls.push(["launchInstaller"]);
        return { ok: true };
      },
    };

    const channels = registerUpdateIpc({ ipcMain, getMainWindow: () => null, coordinator });

    // channel 清单显式列出（不与实现常量自比较）；state 为推送通道不经
    // ipcMain.handle 注册，invoke handler 应为 5 个。
    assert.deepEqual(Object.values(channels).sort(), [
      "mobilework:updater:autoCheckReady",
      "mobilework:updater:checkForUpdates",
      "mobilework:updater:getState",
      "mobilework:updater:launchInstaller",
      "mobilework:updater:reveal",
      "mobilework:updater:state",
    ]);
    assert.equal(ipcMain.handlers.size, 5);
    assert.deepEqual(await ipcMain.handlers.get("mobilework:updater:getState")(), { state: "idle" });
    assert.deepEqual(await ipcMain.handlers.get("mobilework:updater:checkForUpdates")(), {
      shouldUpdate: true,
    });
    assert.deepEqual(await ipcMain.handlers.get("mobilework:updater:reveal")(), { ok: true });
    assert.deepEqual(await ipcMain.handlers.get("mobilework:updater:launchInstaller")(), { ok: true });

    assert.deepEqual(calls, [["check"], ["revealPackage"], ["launchInstaller"]]);
  });

  it("autoCheckReady:异步触发 onAutoCheckReady 并立即返回 ok", async () => {
    const ipcMain = makeFakeIpcMain();
    let autoCheckCalls = 0;
    const coordinator = {
      getState: () => ({ state: "idle" }),
      check: async () => ({ shouldUpdate: false }),
      revealPackage: async () => ({ ok: true }),
      launchInstaller: async () => ({ ok: true }),
    };

    registerUpdateIpc({
      ipcMain,
      getMainWindow: () => null,
      coordinator,
      onAutoCheckReady: () => {
        autoCheckCalls += 1;
      },
    });

    const handler = ipcMain.handlers.get("mobilework:updater:autoCheckReady");
    assert.ok(handler, "autoCheckReady channel 应已注册");
    // invoke 立即返回；回调同步执行（真实回调是 async 的 fire-and-forget）。
    assert.deepEqual(await handler(), { ok: true });
    assert.equal(autoCheckCalls, 1);
  });

  it("autoCheckReady:未接线(onAutoCheckReady 缺失)→ ok:false 且不抛错", async () => {
    const ipcMain = makeFakeIpcMain();
    const coordinator = {
      getState: () => ({ state: "idle" }),
      check: async () => ({ shouldUpdate: false }),
      revealPackage: async () => ({ ok: true }),
      launchInstaller: async () => ({ ok: true }),
    };

    registerUpdateIpc({ ipcMain, getMainWindow: () => null, coordinator });

    assert.deepEqual(await ipcMain.handlers.get("mobilework:updater:autoCheckReady")(), {
      ok: false,
      reason: "not-wired",
    });
  });

  it("autoCheckReady:回调同步抛错不外泄到 IPC 层", async () => {
    const ipcMain = makeFakeIpcMain();
    const coordinator = {
      getState: () => ({ state: "idle" }),
      check: async () => ({ shouldUpdate: false }),
      revealPackage: async () => ({ ok: true }),
      launchInstaller: async () => ({ ok: true }),
    };

    registerUpdateIpc({
      ipcMain,
      getMainWindow: () => null,
      coordinator,
      onAutoCheckReady: () => {
        throw new Error("boom");
      },
    });

    assert.deepEqual(await ipcMain.handlers.get("mobilework:updater:autoCheckReady")(), {
      ok: true,
    });
  });
});

describe("makeStateEmitter", () => {
  it("把视图状态推给主窗口 webContents", () => {
    const sent = [];
    let windowRef = {
      isDestroyed: () => false,
      webContents: { send: (channel, data) => sent.push([channel, data]) },
    };
    const emit = makeStateEmitter(() => windowRef);
    emit({ state: "downloading", progress: { received: 1, total: 10 } });

    assert.deepEqual(sent, [
      ["mobilework:updater:state", { state: "downloading", progress: { received: 1, total: 10 } }],
    ]);
  });

  it("窗口已销毁 / 取不到窗口时静默", () => {
    const emitDestroyed = makeStateEmitter(() => ({ isDestroyed: () => true, webContents: null }));
    emitDestroyed({ state: "idle" });

    const emitNull = makeStateEmitter(() => null);
    emitNull({ state: "idle" });

    // 不抛即通过
    assert.ok(true);
  });
});
