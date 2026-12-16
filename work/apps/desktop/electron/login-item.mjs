// 开机启动（登录项）的唯一权威实现。
//
// 产品语义（设置 → 软件配置）：登录后只拉起后台服务（引擎 / 托盘），不弹主窗口。
// Electron 35 的 app.setLoginItemSettings 只覆盖 macOS / Windows；Linux（含统信 UOS
// arm64）必须自己写 XDG autostart。openAsHidden 仅 macOS 且 13+ 已失效。
//
// 路径：Linux autostart 必须落在系统用户 home 的 ~/.config/autostart，不得用
// prepareRuntimePaths 重定向后的 HOME / MobileWork 自管 XDG（那是 opencode 数据根）。

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/** Windows Run / Linux Exec 用来识别「登录拉起」的 argv 标记。 */
export const LOGIN_HIDDEN_FLAG = "--mw-login-hidden";

/**
 * @typedef {object} LoginItemSnapshot
 * @property {boolean} openAtLogin
 * @property {boolean} available
 * @property {boolean} packaged
 */

/**
 * @typedef {object} LoginItemDeps
 * @property {string} platform
 * @property {string[]} argv
 * @property {string} execPath
 * @property {boolean} isPackaged
 * @property {string} productName
 * @property {string} appId
 * @property {string} systemHomeDir
 * @property {(options?: object) => {
 *   openAtLogin?: boolean,
 *   wasOpenedAtLogin?: boolean,
 *   wasOpenedAsHidden?: boolean,
 *   executableWillLaunchAtLogin?: boolean,
 * }} getElectronLoginItemSettings
 * @property {(settings: object) => void} setElectronLoginItemSettings
 * @property {{
 *   mkdir?: typeof mkdir,
 *   readFile?: typeof readFile,
 *   rm?: typeof rm,
 *   writeFile?: typeof writeFile,
 * }} [fs]
 */

export function loginItemSnapshot({ openAtLogin, available, packaged }) {
  return {
    openAtLogin: openAtLogin === true,
    available: available === true,
    packaged: packaged === true,
  };
}

export function unpackagedLoginItemSnapshot() {
  return loginItemSnapshot({ openAtLogin: false, available: false, packaged: false });
}

export function linuxAutostartDir(systemHomeDir) {
  return path.join(systemHomeDir, ".config", "autostart");
}

export function linuxAutostartFilePath(systemHomeDir, appId) {
  return path.join(linuxAutostartDir(systemHomeDir), `${appId}.desktop`);
}

export function quoteDesktopExecArg(value) {
  return `"${String(value).replaceAll("\\", "\\\\").replaceAll("\"", "\\\"")}"`;
}

export function buildLinuxAutostartDesktop({ execPath, productName, appId }) {
  const exec = `${quoteDesktopExecArg(execPath)} ${LOGIN_HIDDEN_FLAG}`;
  return [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${productName}`,
    `Exec=${exec}`,
    "X-GNOME-Autostart-enabled=true",
    "Hidden=false",
    "Terminal=false",
    "StartupNotify=false",
    `X-MobileWork-AppId=${appId}`,
    "",
  ].join("\n");
}

export function linuxDesktopMeansEnabled(contents) {
  if (typeof contents !== "string" || contents.trim() === "") return false;
  if (/^Hidden\s*=\s*true\s*$/im.test(contents)) return false;
  if (/^X-GNOME-Autostart-enabled\s*=\s*false\s*$/im.test(contents)) return false;
  return true;
}

export function linuxDesktopNeedsRewrite(contents, execPath) {
  if (!linuxDesktopMeansEnabled(contents)) return false;
  return !contents.includes(execPath) || !contents.includes(LOGIN_HIDDEN_FLAG);
}

export function buildWindowsLoginItemSettings(enabled, { execPath }) {
  return {
    openAtLogin: enabled === true,
    path: execPath,
    args: [LOGIN_HIDDEN_FLAG],
    enabled: enabled === true,
  };
}

export function buildDarwinLoginItemSettings(enabled) {
  return {
    openAtLogin: enabled === true,
    openAsHidden: true,
  };
}

export function windowsOpenAtLoginFromSettings(settings) {
  if (settings?.openAtLogin === true) {
    return { openAtLogin: true, needsMigrate: false };
  }
  if (settings?.executableWillLaunchAtLogin === true) {
    return { openAtLogin: true, needsMigrate: true };
  }
  return { openAtLogin: false, needsMigrate: false };
}

/**
 * @param {{ platform?: string, argv?: string[], loginItemSettings?: { wasOpenedAtLogin?: boolean, wasOpenedAsHidden?: boolean } }} launch
 * @returns {boolean}
 */
export function shouldStartHidden({ platform, argv, loginItemSettings }) {
  if (Array.isArray(argv) && argv.includes(LOGIN_HIDDEN_FLAG)) return true;
  if (platform === "darwin") {
    return loginItemSettings?.wasOpenedAtLogin === true
      || loginItemSettings?.wasOpenedAsHidden === true;
  }
  return false;
}

function fsApi(deps) {
  return {
    mkdir: deps.fs?.mkdir ?? mkdir,
    readFile: deps.fs?.readFile ?? readFile,
    rm: deps.fs?.rm ?? rm,
    writeFile: deps.fs?.writeFile ?? writeFile,
  };
}

async function readLinuxAutostartContents(deps) {
  const filePath = linuxAutostartFilePath(deps.systemHomeDir, deps.appId);
  try {
    return await fsApi(deps).readFile(filePath, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function getLinuxOpenAtLogin(deps) {
  const contents = await readLinuxAutostartContents(deps);
  return {
    openAtLogin: linuxDesktopMeansEnabled(contents ?? ""),
    needsRewrite: contents ? linuxDesktopNeedsRewrite(contents, deps.execPath) : false,
  };
}

async function setLinuxOpenAtLogin(enabled, deps) {
  const filePath = linuxAutostartFilePath(deps.systemHomeDir, deps.appId);
  const io = fsApi(deps);
  if (!enabled) {
    await io.rm(filePath, { force: true });
    return;
  }
  await io.mkdir(linuxAutostartDir(deps.systemHomeDir), { recursive: true });
  await io.writeFile(
    filePath,
    buildLinuxAutostartDesktop({
      execPath: deps.execPath,
      productName: deps.productName,
      appId: deps.appId,
    }),
    "utf8",
  );
}

function readWindowsOpenAtLogin(deps) {
  return windowsOpenAtLoginFromSettings(
    deps.getElectronLoginItemSettings({
      path: deps.execPath,
      args: [LOGIN_HIDDEN_FLAG],
    }),
  );
}

export async function getOpenAtLogin(deps) {
  if (!deps.isPackaged) return unpackagedLoginItemSnapshot();
  if (deps.platform === "linux") {
    const linux = await getLinuxOpenAtLogin(deps);
    return loginItemSnapshot({
      openAtLogin: linux.openAtLogin,
      available: true,
      packaged: true,
    });
  }
  if (deps.platform === "win32") {
    const windows = readWindowsOpenAtLogin(deps);
    return loginItemSnapshot({
      openAtLogin: windows.openAtLogin,
      available: true,
      packaged: true,
    });
  }
  const settings = deps.getElectronLoginItemSettings();
  return loginItemSnapshot({
    openAtLogin: settings.openAtLogin === true,
    available: true,
    packaged: true,
  });
}

export async function setOpenAtLogin(enabled, deps) {
  if (!deps.isPackaged) return unpackagedLoginItemSnapshot();
  if (deps.platform === "linux") {
    await setLinuxOpenAtLogin(enabled, deps);
    return getOpenAtLogin(deps);
  }
  if (deps.platform === "win32") {
    deps.setElectronLoginItemSettings(buildWindowsLoginItemSettings(enabled, deps));
    if (!enabled) {
      // 旧版只写了无 args 的 Run 项；关掉时两边都清，避免残留开机弹窗。
      deps.setElectronLoginItemSettings({ openAtLogin: false, path: deps.execPath });
    }
    return getOpenAtLogin(deps);
  }
  deps.setElectronLoginItemSettings(buildDarwinLoginItemSettings(enabled));
  return getOpenAtLogin(deps);
}

export async function reconcilePackagedLoginItem(deps) {
  if (!deps.isPackaged) {
    return { ...unpackagedLoginItemSnapshot(), reconciled: false };
  }
  if (deps.platform === "darwin") {
    const current = await getOpenAtLogin(deps);
    return { ...current, reconciled: false };
  }
  if (deps.platform === "win32") {
    const windows = readWindowsOpenAtLogin(deps);
    if (!windows.openAtLogin || !windows.needsMigrate) {
      return { ...await getOpenAtLogin(deps), reconciled: false };
    }
    await setOpenAtLogin(true, deps);
    return { ...(await getOpenAtLogin(deps)), reconciled: true };
  }
  const linux = await getLinuxOpenAtLogin(deps);
  if (!linux.openAtLogin || !linux.needsRewrite) {
    return { ...await getOpenAtLogin(deps), reconciled: false };
  }
  await setOpenAtLogin(true, deps);
  return { ...(await getOpenAtLogin(deps)), reconciled: true };
}

export function createLoginItemController(deps) {
  return {
    get: () => getOpenAtLogin(deps),
    set: (enabled) => setOpenAtLogin(enabled, deps),
    reconcile: () => reconcilePackagedLoginItem(deps),
    shouldStartHidden: () => shouldStartHidden({
      platform: deps.platform,
      argv: deps.argv,
      loginItemSettings: deps.platform === "darwin"
        ? deps.getElectronLoginItemSettings()
        : null,
    }),
  };
}
