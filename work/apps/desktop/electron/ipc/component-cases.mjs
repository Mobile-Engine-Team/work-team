// 外置组件（LibreOffice）按需下发 IPC。
//
// 与 server 就绪解耦：启动**不**检查、也不下载组件（用户没用到文档预览/解析就不该吃几百 MB
// 流量），由渲染层在真正需要时经 invoke 触发，并靠推送通道同步进度。
//
// status 形状（渲染层据此决定文案/是否置灰）：
//   { installed: boolean, entry: string | null, componentsRoot: string | null,
//     localVersion: string | null, cloudVersion: string, needsUpdate: boolean,
//     addressConfigured: boolean, canProvision: boolean }
// provision 返回下发的终态（component-download.mjs#provisionComponent 的返回值）：
//   { status: "installed" | "present" | "skipped" | "failed", mode: "install" | "update",
//     reason?, url?, bytes?, version?, localVersion? }
// 进度推送（payload: { phase: "downloading"|"extracting"|"installing"|"done"|"failed",
//   percent: number | null, mode: "install"|"update" }）：
//   percent 为 null 表示总长度未知（或失败时保留上一次的数值，由渲染层自己保持）。

/** 进度推送通道（主进程 → 渲染层）。 */
export const COMPONENT_PROGRESS_CHANNEL = "mobilework:components:provision-progress";

export const COMPONENT_IPC = Object.freeze({
  libreofficeStatus: "mobilework:components:libreoffice-status",
  provisionLibreoffice: "mobilework:components:provision-libreoffice",
});

/**
 * 注册外置组件下发通道。
 * @param {{
 *   ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => void },
 *   componentService: {
 *     getLibreofficeStatus: () => unknown,
 *     provisionLibreoffice: () => Promise<unknown>,
 *   },
 * }} deps
 */
export function registerComponentIpc({ ipcMain, componentService }) {
  ipcMain.handle(COMPONENT_IPC.libreofficeStatus, () => componentService.getLibreofficeStatus());
  ipcMain.handle(COMPONENT_IPC.provisionLibreoffice, () => componentService.provisionLibreoffice());
}
