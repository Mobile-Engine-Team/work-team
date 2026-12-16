// 组件 IPC：通道名与处理函数接线的守卫（通道名是渲染层契约，改一处必须两侧同步）。
import assert from "node:assert/strict";
import test from "node:test";

import { COMPONENT_IPC, COMPONENT_PROGRESS_CHANNEL, registerComponentIpc } from "./component-cases.mjs";

function createFakeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
  };
}

test("通道名固定，进度通道单独一条", () => {
  assert.equal(COMPONENT_IPC.libreofficeStatus, "mobilework:components:libreoffice-status");
  assert.equal(COMPONENT_IPC.provisionLibreoffice, "mobilework:components:provision-libreoffice");
  assert.equal(COMPONENT_PROGRESS_CHANNEL, "mobilework:components:provision-progress");
});

test("registerComponentIpc 只注册两条 invoke，并转发到 componentService", async () => {
  const ipcMain = createFakeIpcMain();
  const calls = [];
  const service = {
    getLibreofficeStatus: () => ({ installed: true, localVersion: "25.2.1.2" }),
    provisionLibreoffice: async () => {
      calls.push("provision");
      return { status: "installed", mode: "install" };
    },
  };
  registerComponentIpc({ ipcMain, componentService: service });

  assert.deepEqual([...ipcMain.handlers.keys()].sort(), [
    COMPONENT_IPC.libreofficeStatus,
    COMPONENT_IPC.provisionLibreoffice,
  ]);
  assert.deepEqual(await ipcMain.handlers.get(COMPONENT_IPC.libreofficeStatus)(), {
    installed: true,
    localVersion: "25.2.1.2",
  });
  assert.deepEqual(await ipcMain.handlers.get(COMPONENT_IPC.provisionLibreoffice)(), {
    status: "installed",
    mode: "install",
  });
  assert.deepEqual(calls, ["provision"]);
  // 进度是推送通道，不在这里注册 handle（主进程直接 send）。
  assert.equal(ipcMain.handlers.has(COMPONENT_PROGRESS_CHANNEL), false);
});
