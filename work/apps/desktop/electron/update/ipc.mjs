// ── Update subsystem IPC ────────────────────────────────────────────────
// 更新协调器（coordinator.mjs）的 IPC 注册（channel 命名遵循
// apps/desktop/AGENTS.md 白牌规则，一律 mobilework:*），是更新 IPC 的唯一注册点:
//   - mobilework:updater:getState        invoke → 当前视图状态
//   - mobilework:updater:checkForUpdates invoke → check() 结果(检查→下载→校验→上报)
//   - mobilework:updater:reveal          invoke → 打开安装包所在文件夹(手动安装)
//   - mobilework:updater:launchInstaller invoke → 登记「退出后启动安装包」
//     (Windows「重启更新」;登记成功后由渲染层退出客户端)
//   - mobilework:updater:state           push  → 状态订阅(renderer onState)
//   - mobilework:updater:autoCheckReady  invoke → 渲染层「登录成功且工作区全部
//     加载完毕」信号,触发一次自动检查(自动检查唯一入口,启动时不跑)

export const UPDATE_IPC_CHANNELS = Object.freeze({
  getState: "mobilework:updater:getState",
  check: "mobilework:updater:checkForUpdates",
  reveal: "mobilework:updater:reveal",
  launchInstaller: "mobilework:updater:launchInstaller",
  state: "mobilework:updater:state",
  autoCheckReady: "mobilework:updater:autoCheckReady",
});

/**
 * 本模块只用 electron 的最小结构（避免测试桩与完整 IpcMain/BrowserWindow 类型
 * 不匹配）。真实 ipcMain / BrowserWindow 均结构上满足。
 * @typedef {{ handle: (channel: string, listener: (...args: any[]) => any) => void }} UpdateIpcMain
 * @typedef {{ isDestroyed: () => boolean, webContents: { send: (channel: string, ...args: any[]) => void } | null }} UpdateWindow
 */

/**
 * 构造一个把视图状态推给 renderer 的 emit 回调（供 coordinator 的 emit 注入）。
 * @param {() => UpdateWindow | null | undefined} getMainWindow
 * @returns {(view: object) => void}
 */
export function makeStateEmitter(getMainWindow) {
  return (view) => {
    try {
      const win = typeof getMainWindow === "function" ? getMainWindow() : null;
      if (win?.webContents && !win.isDestroyed()) {
        win.webContents.send(UPDATE_IPC_CHANNELS.state, view);
      }
    } catch {
      /* 窗口可能已关闭，吞掉发送失败 */
    }
  };
}

/**
 * 注册更新协调器 IPC。
 * @param {{
 *   ipcMain: UpdateIpcMain,
 *   getMainWindow: () => UpdateWindow | null | undefined,
 *   coordinator: {
 *     getState: () => object,
   *     check: (options?: { trigger?: "auto" | "manual", apply?: boolean }) => Promise<object>,
 *     revealPackage: () => Promise<{ ok: boolean, detail?: string }>,
 *     launchInstaller: () => Promise<{ ok: boolean, detail?: string }>,
 *   },
 *   onAutoCheckReady?: () => void,
 * }} options
 * @returns {Readonly<Record<string, string>>} 注册的 channel 表
 */
export function registerUpdateIpc({ ipcMain, getMainWindow, coordinator, onAutoCheckReady }) {
  ipcMain.handle(UPDATE_IPC_CHANNELS.getState, () => coordinator.getState());
  ipcMain.handle(UPDATE_IPC_CHANNELS.check, (_event, payload) =>
    coordinator.check({
      trigger: "manual",
      // payload.apply=true 仅由强更弹窗「去更新/重新下载」使用：检查后直接进入下载。
      ...(payload?.apply === true ? { apply: true } : {}),
    }),
  );
  ipcMain.handle(UPDATE_IPC_CHANNELS.reveal, () => coordinator.revealPackage());
  // Windows「重启更新」：登记「客户端退出后启动安装包」；退出由渲染层在登记成功后
  // 执行（与非 Windows 的「打开安装包」同构）。
  ipcMain.handle(UPDATE_IPC_CHANNELS.launchInstaller, () => coordinator.launchInstaller());
  // 渲染层 boot ready（登录成功且工作区加载完毕）信号 → 触发自动检查。异步执行，
  // invoke 立即返回；renderer 不消费结果，失败只落主进程日志。
  ipcMain.handle(UPDATE_IPC_CHANNELS.autoCheckReady, () => {
    if (typeof onAutoCheckReady !== "function") return { ok: false, reason: "not-wired" };
    try {
      void onAutoCheckReady();
    } catch {
      /* 回调同步抛错不外泄到 IPC 层 */
    }
    return { ok: true };
  });
  return UPDATE_IPC_CHANNELS;
}
