// ── 启动已下载的安装包（Windows「重启更新」） ────────────────────────────
// 「重启更新」的主进程实现:登记「客户端完全退出之后再启动安装包」，由 Electron 的
// 重启助手进程在退出后拉起安装包（NSIS 向导），用户走完向导完成升级。
//
// 为什么不直接 spawn 安装包:客户端要先优雅退出（dispose 引擎/服务端 sidecar），而
// 安装器自己会 taskkill 运行中的客户端并清 $INSTDIR 下的残留进程（build/installer.nsh
// 的 customCheckAppRunning）—— 先起安装器会把收尾中的客户端硬杀，留下没释放的锁和
// sidecar。Electron 的 relauncher 助手进程会等本进程完全退出才拉起目标（main.mjs 的
// 「已安装新版本，立即重启」同款机制），顺序由它保证。
//
// Windows 专属能力:macOS/Linux 的按钮是「打开安装包」（打开所在文件夹、由用户手动
// 安装，见 reveal-package.mjs），非 win32 平台一律拒绝。
//
// relaunch 由调用方注入（真实实现是 app.relaunch），本模块不 import electron —— 便于单测。

/**
 * 登记「退出后启动安装包」。
 * @param {{
 *   filePath: string,
 *   platform?: string,
 *   relaunch?: ((options: { execPath: string, args: string[] }) => void) | null,
 * }} options
 * @returns {{ ok: boolean, detail?: string }}
 */
export function registerInstallerLaunch({ filePath, platform = process.platform, relaunch = null }) {
  if (platform !== "win32") {
    return { ok: false, detail: `installer launch is windows-only (platform=${platform})` };
  }
  if (typeof relaunch !== "function") {
    return { ok: false, detail: "relaunch is not wired" };
  }
  try {
    // args 必须显式给空数组:缺省会继承当前实例的命令行（deep-link、调试参数等），
    // 原样转给安装包属于意外输入。
    relaunch({ execPath: filePath, args: [] });
    return { ok: true };
  } catch (err) {
    return { ok: false, detail: `relaunch failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}
