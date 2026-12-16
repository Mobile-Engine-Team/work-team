// ── 打开安装包所在文件夹（手动安装入口） ───────────────────────────────
// 「去更新」的主进程实现:在系统文件管理器中打开安装包所在目录并尽量选中该包。
//
// 主路径:
//   - Windows / macOS → Electron shell.showItemInFolder(等价 explorer.exe
//     /select,<path> / open -R <path>,文件管理器中选中文件)。
//   - Linux → xdg-open 打开所在目录(「选中文件」依赖文件管理器实现,不保证;
//     回落 Electron shell 的 DBus ShowItems)。
//
// 命令构造是纯函数,shell / spawnImpl 全部注入,便于单测(不 import electron)。

import path from "node:path";
import { spawn } from "node:child_process";

/**
 * 注入的 spawn:只声明本模块实际用到的最小结构,真实 spawn(返回 ChildProcess)
 * 与测试桩都可赋值。
 * @typedef {(command: string, args: string[], options?: object) => {
 *   unref?: () => void,
 *   on: (event: string, handler: (...args: any[]) => void) => unknown,
 * }} UpdateSpawnImpl
 */

/**
 * 平台回落命令(纯函数)。
 * @param {string} platform process.platform 取值(darwin/win32/linux)
 * @param {string} filePath 安装包绝对路径
 * @returns {{ command: string, args: string[] }}
 */
export function buildRevealCommand(platform, filePath) {
  if (platform === "win32") {
    return { command: "explorer.exe", args: [`/select,${filePath}`] };
  }
  if (platform === "darwin") {
    return { command: "open", args: ["-R", filePath] };
  }
  return { command: "xdg-open", args: [path.dirname(filePath)] };
}

/** spawn 平台命令,返回 spawn 是否成功(err 事件即失败)。 */
function spawnReveal(command, args, spawnImpl) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok, detail) => {
      if (!settled) {
        settled = true;
        resolve(ok ? { ok: true } : { ok: false, detail });
      }
    };
    let child;
    try {
      child = spawnImpl(command, args, { detached: true, stdio: "ignore" });
    } catch (err) {
      finish(false, `${command}: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    child.on("error", (err) => finish(false, `${command}: ${err instanceof Error ? err.message : String(err)}`));
    child.on("spawn", () => {
      child.unref?.();
      finish(true);
    });
  });
}

/**
 * 打开安装包所在文件夹并尽量选中它。
 * @param {{
 *   filePath: string,
 *   platform?: string,
 *   shell?: { showItemInFolder: (fullPath: string) => void } | null,
 *   spawnImpl?: UpdateSpawnImpl,
 * }} options
 * @returns {Promise<{ ok: boolean, detail?: string }>}
 */
export async function revealPackageInFolder({ filePath, platform = process.platform, shell = null, spawnImpl = spawn }) {
  const showViaShell = () => {
    try {
      shell.showItemInFolder(filePath);
      return { ok: true };
    } catch (err) {
      return { ok: false, detail: `showItemInFolder failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  };

  if (platform === "linux") {
    // Linux 首选 xdg-open 打开所在目录;shell.showItemInFolder 走 DBus ShowItems,
    // 无 DBus 会话时静默失效,故不作为首选。
    const { command, args } = buildRevealCommand(platform, filePath);
    const result = await spawnReveal(command, args, spawnImpl);
    if (result.ok) return result;
    if (shell && typeof shell.showItemInFolder === "function") return showViaShell();
    return result;
  }

  if (shell && typeof shell.showItemInFolder === "function") {
    const result = showViaShell();
    if (result.ok) return result;
    // 主路径失败:继续回落平台命令。
  }
  const { command, args } = buildRevealCommand(platform, filePath);
  return spawnReveal(command, args, spawnImpl);
}
