import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import {
  LOGIN_HIDDEN_FLAG,
  buildDarwinLoginItemSettings,
  buildLinuxAutostartDesktop,
  buildWindowsLoginItemSettings,
  createLoginItemController,
  getOpenAtLogin,
  linuxAutostartFilePath,
  linuxDesktopMeansEnabled,
  linuxDesktopNeedsRewrite,
  quoteDesktopExecArg,
  reconcilePackagedLoginItem,
  setOpenAtLogin,
  shouldStartHidden,
  unpackagedLoginItemSnapshot,
  windowsOpenAtLoginFromSettings,
} from "./login-item.mjs";

const LINUX_HOME = "/home/user";
const LINUX_APP_ID = "com.mobilework.app";
const LINUX_EXEC = "/opt/MobileWork/mobilework";

function memoryFs() {
  /** @type {Map<string, string>} */
  const files = new Map();
  return {
    files,
    mkdir: async () => {},
    readFile: async (filePath) => {
      if (!files.has(filePath)) {
        /** @type {Error & { code?: string }} */
        const error = new Error("ENOENT");
        error.code = "ENOENT";
        throw error;
      }
      return files.get(filePath);
    },
    rm: async (filePath) => {
      files.delete(filePath);
    },
    writeFile: async (filePath, contents) => {
      files.set(filePath, String(contents));
    },
  };
}

function linuxDeps(overrides = {}) {
  return {
    platform: "linux",
    argv: [],
    execPath: LINUX_EXEC,
    isPackaged: true,
    productName: "MobileWork",
    appId: LINUX_APP_ID,
    systemHomeDir: LINUX_HOME,
    getElectronLoginItemSettings: () => ({}),
    setElectronLoginItemSettings: () => {},
    ...overrides,
  };
}

describe("shouldStartHidden", () => {
  it("hides when argv carries the login flag on Windows and Linux", () => {
    assert.equal(
      shouldStartHidden({ platform: "win32", argv: ["MobileWork.exe", LOGIN_HIDDEN_FLAG] }),
      true,
    );
    assert.equal(
      shouldStartHidden({ platform: "linux", argv: ["/opt/MobileWork/mobilework", LOGIN_HIDDEN_FLAG] }),
      true,
    );
  });

  it("does not hide a normal manual launch", () => {
    assert.equal(shouldStartHidden({ platform: "win32", argv: ["MobileWork.exe"] }), false);
    assert.equal(shouldStartHidden({ platform: "linux", argv: [LINUX_EXEC] }), false);
    assert.equal(
      shouldStartHidden({
        platform: "darwin",
        argv: ["MobileWork"],
        loginItemSettings: { wasOpenedAtLogin: false, wasOpenedAsHidden: false },
      }),
      false,
    );
  });

  it("hides macOS login launches via wasOpenedAtLogin even without the argv flag", () => {
    assert.equal(
      shouldStartHidden({
        platform: "darwin",
        argv: ["MobileWork"],
        loginItemSettings: { wasOpenedAtLogin: true, wasOpenedAsHidden: false },
      }),
      true,
    );
    assert.equal(
      shouldStartHidden({
        platform: "darwin",
        argv: ["MobileWork"],
        loginItemSettings: { wasOpenedAtLogin: false, wasOpenedAsHidden: true },
      }),
      true,
    );
  });
});

describe("windows login item settings", () => {
  it("writes the hidden flag and treats a Run entry without that flag as needing migrate", () => {
    assert.deepEqual(
      buildWindowsLoginItemSettings(true, { execPath: "C:\\\\Programs\\\\MobileWork.exe" }),
      {
        openAtLogin: true,
        path: "C:\\\\Programs\\\\MobileWork.exe",
        args: [LOGIN_HIDDEN_FLAG],
        enabled: true,
      },
    );
    assert.deepEqual(
      windowsOpenAtLoginFromSettings({ openAtLogin: true, executableWillLaunchAtLogin: true }),
      { openAtLogin: true, needsMigrate: false },
    );
    assert.deepEqual(
      windowsOpenAtLoginFromSettings({ openAtLogin: false, executableWillLaunchAtLogin: true }),
      { openAtLogin: true, needsMigrate: true },
    );
    assert.deepEqual(
      windowsOpenAtLoginFromSettings({ openAtLogin: false, executableWillLaunchAtLogin: false }),
      { openAtLogin: false, needsMigrate: false },
    );
  });
});

describe("darwin login item settings", () => {
  it("still requests openAsHidden for pre-Ventura while relying on wasOpenedAtLogin at boot", () => {
    assert.deepEqual(buildDarwinLoginItemSettings(true), { openAtLogin: true, openAsHidden: true });
    assert.deepEqual(buildDarwinLoginItemSettings(false), { openAtLogin: false, openAsHidden: true });
  });
});

describe("linux XDG autostart", () => {
  it("writes a DDE-readable desktop file with Hidden=false and the hidden flag", () => {
    const desktop = buildLinuxAutostartDesktop({
      execPath: LINUX_EXEC,
      productName: "MobileWork",
      appId: LINUX_APP_ID,
    });
    assert.match(desktop, /^\[Desktop Entry\]/m);
    assert.match(desktop, /^Hidden=false$/m);
    assert.match(desktop, /^Terminal=false$/m);
    assert.match(desktop, /^X-GNOME-Autostart-enabled=true$/m);
    assert.ok(desktop.includes(`${quoteDesktopExecArg(LINUX_EXEC)} ${LOGIN_HIDDEN_FLAG}`));
    assert.equal(
      linuxAutostartFilePath(LINUX_HOME, LINUX_APP_ID),
      path.join(LINUX_HOME, ".config", "autostart", `${LINUX_APP_ID}.desktop`),
    );
  });

  it("quotes Exec paths that contain spaces", () => {
    assert.equal(quoteDesktopExecArg("/opt/Mobile Work/mobilework"), "\"/opt/Mobile Work/mobilework\"");
  });

  it("treats Hidden=true or Autostart-enabled=false as off", () => {
    assert.equal(linuxDesktopMeansEnabled("Hidden=true\n"), false);
    assert.equal(linuxDesktopMeansEnabled("X-GNOME-Autostart-enabled=false\n"), false);
    assert.equal(linuxDesktopMeansEnabled(buildLinuxAutostartDesktop({
      execPath: LINUX_EXEC,
      productName: "MobileWork",
      appId: LINUX_APP_ID,
    })), true);
  });

  it("rewrites when Exec path or hidden flag drifted", () => {
    const current = buildLinuxAutostartDesktop({
      execPath: LINUX_EXEC,
      productName: "MobileWork",
      appId: LINUX_APP_ID,
    });
    assert.equal(linuxDesktopNeedsRewrite(current, LINUX_EXEC), false);
    assert.equal(
      linuxDesktopNeedsRewrite("Exec=/old/mobilework\nX-GNOME-Autostart-enabled=true\n", LINUX_EXEC),
      true,
    );
  });

  it("enable writes the desktop file; disable removes it", async () => {
    const fs = memoryFs();
    const deps = linuxDeps({ fs });
    const filePath = linuxAutostartFilePath(LINUX_HOME, LINUX_APP_ID);
    const enabled = await setOpenAtLogin(true, deps);
    assert.equal(enabled.openAtLogin, true);
    assert.equal(enabled.available, true);
    assert.ok(fs.files.has(filePath));
    const disabled = await setOpenAtLogin(false, deps);
    assert.equal(disabled.openAtLogin, false);
    assert.equal(fs.files.has(filePath), false);
  });
});

describe("unpackaged and reconcile", () => {
  it("refuses to register a login item when unpackaged", async () => {
    const setCalls = [];
    const deps = linuxDeps({
      isPackaged: false,
      setElectronLoginItemSettings: (settings) => setCalls.push(settings),
    });
    assert.deepEqual(await getOpenAtLogin(deps), unpackagedLoginItemSnapshot());
    assert.deepEqual(await setOpenAtLogin(true, deps), unpackagedLoginItemSnapshot());
    assert.equal(setCalls.length, 0);
  });

  it("migrates a Windows Run entry that launched without the hidden flag", async () => {
    const setCalls = [];
    let migrated = false;
    const deps = {
      platform: "win32",
      argv: [],
      execPath: "C:\\\\Programs\\\\MobileWork.exe",
      isPackaged: true,
      productName: "MobileWork",
      appId: "com.mobilework.app",
      systemHomeDir: "C:\\\\Users\\\\user",
      getElectronLoginItemSettings: () => (
        migrated
          ? { openAtLogin: true, executableWillLaunchAtLogin: true }
          : { openAtLogin: false, executableWillLaunchAtLogin: true }
      ),
      setElectronLoginItemSettings: (settings) => {
        setCalls.push(settings);
        migrated = settings.openAtLogin === true;
      },
    };
    const result = await reconcilePackagedLoginItem(deps);
    assert.equal(result.reconciled, true);
    assert.equal(result.openAtLogin, true);
    assert.equal(setCalls[0].args[0], LOGIN_HIDDEN_FLAG);
  });

  it("does not re-register macOS login items on every boot", async () => {
    const setCalls = [];
    const deps = {
      platform: "darwin",
      argv: [],
      execPath: "/Applications/MobileWork.app/Contents/MacOS/MobileWork",
      isPackaged: true,
      productName: "MobileWork",
      appId: "com.mobilework.app",
      systemHomeDir: "/Users/user",
      getElectronLoginItemSettings: () => ({ openAtLogin: true }),
      setElectronLoginItemSettings: (settings) => setCalls.push(settings),
    };
    const result = await reconcilePackagedLoginItem(deps);
    assert.equal(result.reconciled, false);
    assert.equal(setCalls.length, 0);
  });

  it("controller get/set/shouldStartHidden share the same deps", async () => {
    const fs = memoryFs();
    const controller = createLoginItemController(linuxDeps({
      argv: [LINUX_EXEC, LOGIN_HIDDEN_FLAG],
      fs,
    }));
    assert.equal(controller.shouldStartHidden(), true);
    await controller.set(true);
    assert.equal((await controller.get()).openAtLogin, true);
  });
});
