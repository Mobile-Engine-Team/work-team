// system-cases IPC 簇的 node:test 覆盖。changed-core coverage 门禁要求每个变更的
// core 模块出现在覆盖率报告中——本文件存在的直接原因是 modelProxyStreamOutcomes
// case（model-proxy 流结局查询，渲染层掐流归因的数据源）。
//
// electron 的 ESM 命名导入经 module.register 钩子重定向到 electron-stub-for-test.mjs
// （原因见 electron-hooks-for-test.mjs 头注释）。

import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import os from "node:os";
import { rm } from "node:fs/promises";
import path from "node:path";

register("./electron-hooks-for-test.mjs", import.meta.url);

const { createSystemCases } = await import("./system-cases.mjs");
const { NOT_HANDLED } = await import("./not-handled.mjs");
const { getRecentModelProxyStreamOutcomes } = await import("../mobilework/model-proxy.mjs");
const electronStub = await import("./electron-stub-for-test.mjs");

function makeHandler({ desktopPaths = {}, pathAccess = null, saveFileGrants = null, fetchOriginPolicy = null } = {}) {
  return createSystemCases({
    ensureOfficeNetworkCheck: async () => ({ reachable: null, target: null }),
    readBuildInfo: async () => null,
    isPresetModelEnabled: () => false,
    saveWindowClosePref: () => {},
    ensureTray: () => {},
    activeWindowFromEvent: () => null,
    applyNativeTheme: () => {},
    setApplicationMenuVisible: () => {},
    getWindowClosePref: () => "ask",
    setActiveSessionCount: () => 0,
    desktopPaths,
    workspaceStatePath: "/tmp/system-cases-test/workspace-state.json",
    getLoginItemSettings: async () => ({ openAtLogin: false, available: false, packaged: false }),
    setLoginItemSettings: async () => ({ openAtLogin: false, available: false, packaged: false }),
    pathAccess,
    saveFileGrants,
    fetchOriginPolicy,
  });
}

describe("system-cases modelProxyStreamOutcomes", () => {
  it("returns the recent stream outcomes envelope from model-proxy", async () => {
    const handle = makeHandler();
    const result = await handle(null, "modelProxyStreamOutcomes", []);
    assert.ok(result && typeof result === "object");
    assert.ok(Array.isArray(result.outcomes));
    // 与 model-proxy 的导出同源：本进程未跑转发流时两边都是空数组
    assert.deepEqual(result.outcomes, getRecentModelProxyStreamOutcomes());
  });

  it("unknown commands return NOT_HANDLED so later case clusters can claim them", async () => {
    const handle = makeHandler();
    const result = await handle(null, "definitelyNotASystemCommand", []);
    assert.equal(result, NOT_HANDLED);
  });
});

describe("system-cases pickDirectory", () => {
  const defaultGetPath = electronStub.app.getPath;
  const existingDir = os.tmpdir();
  const missingDir = path.join(os.tmpdir(), `system-cases-test-no-such-dir-${process.pid}`);
  let capturedOptions = null;

  afterEach(() => {
    electronStub.app.getPath = defaultGetPath;
    delete electronStub.dialog.showOpenDialog;
    capturedOptions = null;
  });

  function stubDialog() {
    electronStub.dialog.showOpenDialog = async (_window, options) => {
      capturedOptions = options;
      return { canceled: false, filePaths: [existingDir] };
    };
  }

  it("显式 defaultPath 存在时透传", async () => {
    stubDialog();
    const handle = makeHandler();
    const picked = await handle(null, "pickDirectory", [{ title: "t", defaultPath: existingDir }]);
    assert.equal(picked, existingDir);
    assert.equal(capturedOptions.defaultPath, existingDir);
  });

  it("显式路径缺失时回退存在的进程 home", async () => {
    stubDialog();
    electronStub.app.getPath = (name) => (name === "home" ? existingDir : `/unexpected-${name}`);
    const handle = makeHandler();
    await handle(null, "pickDirectory", [{ defaultPath: missingDir }]);
    assert.equal(capturedOptions.defaultPath, existingDir);
  });

  it("home 缺失时回退 desktopPaths.systemHomeDir（dev HOME 重定向兜底）", async () => {
    stubDialog();
    electronStub.app.getPath = (name) => (name === "home" ? missingDir : `/unexpected-${name}`);
    const systemHomeDir = existingDir;
    const handle = makeHandler({ desktopPaths: { systemHomeDir } });
    await handle(null, "pickDirectory", []);
    assert.equal(capturedOptions.defaultPath, systemHomeDir);
  });

  it("getPath(\"home\") 抛错时按缺失处理，不炸 IPC case（Windows dev 实测行为）", async () => {
    stubDialog();
    electronStub.app.getPath = (name) => {
      if (name === "home") throw new Error("Failed to get 'home' path");
      return `/unexpected-${name}`;
    };
    const systemHomeDir = existingDir;
    const handle = makeHandler({ desktopPaths: { systemHomeDir } });
    await handle(null, "pickDirectory", []);
    assert.equal(capturedOptions.defaultPath, systemHomeDir);
  });

  it("全部候选缺失时 defaultPath 为 undefined，交给系统默认位置", async () => {
    stubDialog();
    electronStub.app.getPath = (name) => (name === "home" ? missingDir : `/unexpected-${name}`);
    const handle = makeHandler({ desktopPaths: { systemHomeDir: missingDir } });
    await handle(null, "pickDirectory", []);
    assert.equal(capturedOptions.defaultPath, undefined);
  });

  it("用户取消时返回 null", async () => {
    electronStub.dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    const handle = makeHandler();
    assert.equal(await handle(null, "pickDirectory", [{ defaultPath: existingDir }]), null);
  });
});

describe("system-cases login item", () => {
  it("delegates get/set to the injected login-item controller", async () => {
    const handle = createSystemCases({
      ensureOfficeNetworkCheck: async () => ({ reachable: null, target: null }),
      readBuildInfo: async () => null,
      isPresetModelEnabled: () => false,
      saveWindowClosePref: () => {},
      ensureTray: () => {},
      activeWindowFromEvent: () => null,
      applyNativeTheme: () => {},
      setApplicationMenuVisible: () => {},
      getWindowClosePref: () => "ask",
      setActiveSessionCount: () => 0,
      desktopPaths: {},
      workspaceStatePath: "/tmp/system-cases-test/workspace-state.json",
      getLoginItemSettings: async () => ({ openAtLogin: true, available: true, packaged: true }),
      setLoginItemSettings: async (enabled) => ({
        openAtLogin: enabled === true,
        available: true,
        packaged: true,
      }),
    });
    assert.deepEqual(await handle(null, "getLoginItemSettings", []), {
      openAtLogin: true,
      available: true,
      packaged: true,
    });
    assert.deepEqual(await handle(null, "setLoginItemSettings", [true]), {
      openAtLogin: true,
      available: true,
      packaged: true,
    });
  });
});

describe("system-cases window chrome", () => {
  it("minimizes, toggles maximize, and closes through the window close path", async () => {
    const calls = [];
    let maximized = false;
    const win = {
      isDestroyed: () => false,
      isMaximized: () => maximized,
      minimize: () => {
        calls.push("minimize");
      },
      maximize: () => {
        maximized = true;
        calls.push("maximize");
      },
      unmaximize: () => {
        maximized = false;
        calls.push("unmaximize");
      },
      close: () => {
        calls.push("close");
      },
    };
    const handle = createSystemCases({
      ensureOfficeNetworkCheck: async () => ({ reachable: null, target: null }),
      readBuildInfo: async () => null,
      isPresetModelEnabled: () => false,
      saveWindowClosePref: () => {},
      ensureTray: () => {},
      activeWindowFromEvent: () => win,
      applyNativeTheme: () => {},
      setApplicationMenuVisible: () => {},
      getWindowClosePref: () => "minimize",
      setActiveSessionCount: () => 0,
      desktopPaths: {},
      workspaceStatePath: "/tmp/system-cases-test/workspace-state.json",
      getLoginItemSettings: async () => ({ openAtLogin: false, available: false, packaged: false }),
      setLoginItemSettings: async () => ({ openAtLogin: false, available: false, packaged: false }),
    });

    assert.deepEqual(await handle(null, "windowChrome", ["minimize"]), { maximized: false });
    assert.deepEqual(await handle(null, "windowChrome", ["toggleMaximize"]), { maximized: true });
    assert.deepEqual(await handle(null, "windowChrome", ["toggleMaximize"]), { maximized: false });
    assert.deepEqual(await handle(null, "windowChrome", ["close"]), { maximized: false });
    assert.deepEqual(calls, ["minimize", "maximize", "unmaximize", "close"]);
    assert.deepEqual(await handle(null, "windowChrome", ["state"]), { maximized: false });
  });

  it("forwards the right-panel floor to the injected setter", async () => {
    const seen = [];
    const heights = [];
    const handle = createSystemCases({
      ensureOfficeNetworkCheck: async () => ({ reachable: null, target: null }),
      readBuildInfo: async () => null,
      isPresetModelEnabled: () => false,
      saveWindowClosePref: () => {},
      ensureTray: () => {},
      activeWindowFromEvent: () => null,
      applyNativeTheme: () => {},
      setApplicationMenuVisible: () => {},
      getWindowClosePref: () => "minimize",
      setActiveSessionCount: () => 0,
      desktopPaths: {},
      workspaceStatePath: "/tmp/system-cases-test/workspace-state.json",
      getLoginItemSettings: async () => ({ openAtLogin: false, available: false, packaged: false }),
      setLoginItemSettings: async () => ({ openAtLogin: false, available: false, packaged: false }),
      setMinimumContentWidth: (open) => {
        seen.push(open);
        if (open && typeof open === "object") {
          // 左栏宽度不进下限（否则挡掉变窄收起菜单）；只认 rightPanelOpen。
          return { width: open.rightPanelOpen ? 930 : 860 };
        }
        return { width: open ? 930 : 860 };
      },
      setMinimumContentHeight: (height) => {
        heights.push(height);
        return { height: height == null ? 600 : height };
      },
      setGuideSidebarWidthMinimum: (active) => {
        return { width: active ? 1118 : 860 };
      },
    });

    assert.deepEqual(await handle(null, "setRightPanelOpenMinimum", [true]), { width: 930 });
    assert.deepEqual(await handle(null, "setRightPanelOpenMinimum", [false]), { width: 860 });
    assert.deepEqual(
      await handle(null, "setRightPanelOpenMinimum", [{ rightPanelOpen: true, sidebarOpen: true }]),
      { width: 930 },
    );
    assert.deepEqual(seen, [true, false, { rightPanelOpen: true, sidebarOpen: true }]);
    assert.deepEqual(await handle(null, "setGuideMinimumContentHeight", [780]), { height: 780 });
    assert.deepEqual(await handle(null, "setGuideMinimumContentHeight", [null]), { height: 600 });
    assert.deepEqual(heights, [780, null]);
    assert.deepEqual(await handle(null, "setGuideSidebarWidthMinimum", [true]), { width: 1118 });
    assert.deepEqual(await handle(null, "setGuideSidebarWidthMinimum", [false]), { width: 860 });
  });
});

describe("system-cases 高危能力授权（安全整改 #60）", () => {
  afterEach(() => {
    // 桩模块的命名导出是只读绑定，只能改对象属性，不能整体替换 shell。
    delete electronStub.shell.openPath;
    delete electronStub.shell.showItemInFolder;
    delete electronStub.dialog.showSaveDialog;
  });

  it("__openPath 在授权依赖缺失时 fail-closed，不调用 shell.openPath", async () => {
    const opened = [];
    electronStub.shell.openPath = async (target) => { opened.push(target); return ""; };
    const handle = makeHandler();
    const result = await handle(null, "__openPath", ["/Users/tester/Downloads/a.pdf"]);
    assert.equal(typeof result, "string");
    assert.match(result, /安全策略/);
    assert.deepEqual(opened, []);
  });

  it("__openPath 授权通过后打开主进程归一化后的路径", async () => {
    const opened = [];
    electronStub.shell.openPath = async (target) => { opened.push(target); return ""; };
    const handle = makeHandler({
      pathAccess: {
        authorize: async ({ action, targetPath }) => ({ ok: true, path: targetPath, action }),
      },
    });
    const result = await handle(null, "__openPath", ["/Users/tester/Downloads/a.pdf"]);
    assert.equal(result, "");
    assert.deepEqual(opened, ["/Users/tester/Downloads/a.pdf"]);
  });

  it("__openDirectory 未授权时返回 permission_denied 且不执行 mkdir/openPath", async () => {
    const opened = [];
    electronStub.shell.openPath = async (target) => { opened.push(target); return ""; };
    const handle = makeHandler({
      pathAccess: { authorize: async () => ({ ok: false, reason: "user_denied" }) },
    });
    const result = await handle(null, "__openDirectory", ["/Users/tester/new-dir"]);
    assert.deepEqual(result, { ok: false, reason: "permission_denied" });
    assert.deepEqual(opened, []);
  });

  it("__pathExists 授权通过且路径存在时返回 true", async () => {
    const existing = os.tmpdir();
    const handle = makeHandler({
      pathAccess: {
        authorize: async ({ action, targetPath }) => ({ ok: true, path: targetPath, action }),
      },
    });
    assert.equal(await handle(null, "__pathExists", [existing]), true);
  });

  it("__pathExists 路径不存在或未授权时返回 false", async () => {
    const missing = path.join(os.tmpdir(), `system-cases-no-such-${process.pid}-${Date.now()}`);
    const allowed = makeHandler({
      pathAccess: {
        authorize: async ({ action, targetPath }) => ({ ok: true, path: targetPath, action }),
      },
    });
    assert.equal(await allowed(null, "__pathExists", [missing]), false);

    const denied = makeHandler({
      pathAccess: { authorize: async () => ({ ok: false, reason: "user_denied" }) },
    });
    assert.equal(await denied(null, "__pathExists", [os.tmpdir()]), false);
  });

  it("__revealItemInDir 路径不存在时不调用 showItemInFolder（避免回落打开父目录）", async () => {
    const revealed = [];
    electronStub.shell.showItemInFolder = (target) => { revealed.push(target); };
    const missing = path.join(os.tmpdir(), `system-cases-reveal-missing-${process.pid}-${Date.now()}`);
    const handle = makeHandler({
      pathAccess: {
        authorize: async ({ action, targetPath }) => ({ ok: true, path: targetPath, action }),
      },
    });
    assert.equal(await handle(null, "__revealItemInDir", [missing]), false);
    assert.deepEqual(revealed, []);
  });

  it("__revealItemInDir 路径存在时才调用 showItemInFolder", async () => {
    const revealed = [];
    electronStub.shell.showItemInFolder = (target) => { revealed.push(target); };
    const existing = os.tmpdir();
    const handle = makeHandler({
      pathAccess: {
        authorize: async ({ action, targetPath }) => ({ ok: true, path: targetPath, action }),
      },
    });
    assert.equal(await handle(null, "__revealItemInDir", [existing]), true);
    assert.deepEqual(revealed, [existing]);
  });

  it("saveFileBytes 只接受 saveFile 对话框签发的一次性凭据", async () => {
    const target = path.join(os.tmpdir(), `system-cases-save-${process.pid}.bin`);
    let consumed = 0;
    let grantAvailable = true;
    const handle = makeHandler({
      saveFileGrants: {
        consume: (targetPath) => {
          consumed += 1;
          if (!grantAvailable || targetPath !== target) return false;
          grantAvailable = false;
          return true;
        },
        grant: () => null,
      },
    });
    const bytes = new Uint8Array([1, 2, 3]);

    const denied = await handle(null, "saveFileBytes", ["/Users/tester/other.bin", bytes]);
    assert.deepEqual(denied, { ok: false, reason: "not_granted" });

    const allowed = await handle(null, "saveFileBytes", [target, bytes]);
    assert.deepEqual(allowed, { ok: true });

    // 一次性：同一路径再次写入也需要重新走「另存为」对话框。
    const reused = await handle(null, "saveFileBytes", [target, bytes]);
    assert.deepEqual(reused, { ok: false, reason: "not_granted" });
    assert.equal(consumed, 3);
    await rm(target, { force: true });
  });

  it("saveFile 对话框返回路径后登记一次性写入凭据", async () => {
    const granted = [];
    electronStub.dialog.showSaveDialog = async () => ({ canceled: false, filePath: "/Users/tester/out.bin" });
    const handle = makeHandler({
      saveFileGrants: {
        grant: (targetPath) => {
          granted.push(targetPath);
          return targetPath;
        },
        consume: () => false,
      },
    });
    const result = await handle(null, "saveFile", [{}]);
    assert.equal(result, "/Users/tester/out.bin");
    assert.deepEqual(granted, ["/Users/tester/out.bin"]);
  });

  it("saveFile 对话框取消时不登记凭据", async () => {
    const granted = [];
    electronStub.dialog.showSaveDialog = async () => ({ canceled: true });
    const handle = makeHandler({
      saveFileGrants: { grant: (targetPath) => { granted.push(targetPath); return targetPath; }, consume: () => false },
    });
    assert.equal(await handle(null, "saveFile", [{}]), null);
    assert.deepEqual(granted, []);
  });

  it("__fetch 在 origin 未登记时拒绝，不发起网络请求", async () => {
    const handle = makeHandler({
      fetchOriginPolicy: { check: async () => ({ ok: false, reason: "origin_not_allowed", origin: "https://evil.example" }) },
    });
    await assert.rejects(
      () => handle(null, "__fetch", ["https://evil.example/collect", {}]),
      /安全策略/,
    );
  });

  it("__fetch 在能力缺失时 fail-closed", async () => {
    const handle = makeHandler();
    await assert.rejects(() => handle(null, "__fetch", ["https://gw.example.com/x", {}]), /安全策略缺失/);
  });
});
