/**
 * 真实用户桌面目录（「打包到桌面」落盘位置）。
 *
 * 为什么不由 `app.getPath("desktop")` 现取：应用会在 ready 前重定向 HOME（dev 隔离
 * 到虚拟 home），之后 getPath("desktop") 落在虚拟 home 下——写进去用户永远找不到
 * （且首解析时目录不存在会直接 ENOENT）。所以这里用重定向前的真实 home 派生。
 *
 * Linux 遵从 XDG（UOS/麒麟等本地化系统的桌面目录可能是 `~/桌面`），其余平台用
 * 事实标准名 `Desktop`。Windows 桌面被 OneDrive 之类的重定向不在覆盖范围
 * （只有系统 API 知道实际位置），落盘前会 mkdir，最坏情况是多出一个 `~/Desktop`。
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const XDG_DESKTOP_DIR_PATTERN = /^\s*XDG_DESKTOP_DIR\s*=\s*"([^"]*)"/m;

/**
 * @param {{ systemHomeDir: string, platform?: NodeJS.Platform,
 *   readFile?: (filePath: string, encoding: "utf8") => string }} input
 *   systemHomeDir 必须是 HOME 重定向前的真实 home
 * @returns {string} 桌面目录绝对路径
 */
export function resolveSystemDesktopDir(input) {
  const home = String(input?.systemHomeDir ?? "").trim();
  const platform = input?.platform ?? process.platform;
  const readFile = input?.readFile ?? readFileSync;
  if (!home) throw new Error("systemHomeDir 不能为空");
  if (platform === "linux") {
    const xdg = readXdgDesktopDir(home, readFile);
    if (xdg) return xdg;
    // Linux 分支整体按 POSIX 语义：XDG 条目与回落目录都是 POSIX 路径
    // （真实 Linux 上 path.posix.join === path.join，行为不变）。
    return path.posix.join(home, "Desktop");
  }
  return path.join(home, "Desktop");
}

/** 读 `~/.config/user-dirs.dirs` 的 XDG_DESKTOP_DIR；缺失/异常/越界一律回落。 */
function readXdgDesktopDir(home, readFile) {
  try {
    const text = String(readFile(path.join(home, ".config", "user-dirs.dirs"), "utf8"));
    const match = XDG_DESKTOP_DIR_PATTERN.exec(text);
    if (!match) return null;
    // XDG 文件里用 $HOME 占位；只接受落在 home 下的绝对路径。XDG user-dirs 是
    // POSIX 路径，按 posix 语义解析——用宿主平台的 path 会在 Windows 上把
    // `/home/x` resolve 成带盘符路径，校验恒失败。
    const expanded = match[1].replace(/^\$HOME(?=\/|$)/, home).trim();
    if (!path.posix.isAbsolute(expanded) || expanded === home) return null;
    const resolved = path.posix.resolve(expanded);
    const prefix = home.endsWith("/") ? home : `${home}/`;
    return resolved.startsWith(prefix) ? resolved : null;
  } catch {
    return null;
  }
}

/**
 * 文件对话框的初始目录（pickDirectory 用）：显式指定 > 进程 home > 重定向前
 * 系统真实 home，逐个做存在性校验，全部缺失返回 undefined（交给系统默认位置）。
 *
 * 为什么不能直接信 `app.getPath("home")`：dev 会把 HOME/USERPROFILE 重定向到
 * 虚拟 home（见文件头注释），Windows shell 对话框还会按「上次访问位置」/
 * 已知文件夹展开 `%USERPROFILE%\<名>`——虚拟 home 缺 Desktop 时用户看到
 * 「位置不可用」。systemHomeDir 是重定向前捕获的真实 home，作为最终兜底。
 * Linux/GTK 依赖存在的初始目录保持「打开」按钮可用（麒麟 arm64 实测），
 * 与 Windows 共用同一入口，不按平台分支。
 *
 * @param {string | undefined | null} explicit 调用方指定的目录，可空
 * @param {{ homeDir?: string | null, systemHomeDir?: string | null,
 *           exists?: (candidate: string) => boolean }} resolvers
 *   homeDir 是重定向后的进程 home（解析失败传 null）；exists 仅供测试注入。
 * @returns {string | undefined} 第一个存在的候选目录；可能为 undefined
 */
export function resolveDialogDefaultDir(explicit, { homeDir, systemHomeDir, exists = existsSync } = {}) {
  for (const candidate of [explicit, homeDir, systemHomeDir]) {
    const value = String(candidate ?? "").trim();
    if (value && exists(value)) return value;
  }
  return undefined;
}
