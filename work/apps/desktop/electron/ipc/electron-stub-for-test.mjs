// "electron" 的 node:test 桩：只提供 case 簇模块在导入期/被测路径上用到的命名导出。
// 由 electron-hooks-for-test.mjs 的 resolve 钩子重定向至此，不要在生产代码中引用。
export const app = {
  getPath: () => "/tmp/electron-stub",
  getName: () => "electron-stub",
  getVersion: () => "0.0.0-test",
  isReady: () => true,
  whenReady: async () => {},
  on: () => {},
  quit: () => {},
  relaunch: () => {},
};
export const dialog = {
  showMessageBox: async (_options) => ({ response: 2 }),
  showErrorBox: (_title, _message) => {},
};
// system-cases 的剪贴板格式探测 case 只调 availableFormats/has（读文件路径用）。
export const clipboard = {
  availableFormats: () => [],
  has: () => false,
  readText: () => "",
  writeText: () => {},
};
export const net = {
  isOnline: () => true,
  fetch: async () => new Response("ok"),
};
export const screen = {
  getAllDisplays: () => [],
  getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
};
export const shell = {};
export const BrowserWindow = class {};
export const ipcMain = { handle: () => {}, on: () => {} };
export const nativeTheme = { themeSource: "system" };
