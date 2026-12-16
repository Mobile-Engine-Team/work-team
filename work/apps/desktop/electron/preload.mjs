import { contextBridge, ipcRenderer, webUtils } from "electron";
import { invokeWithMobileWorkIpcBoundary } from "./ipc-error-boundary.mjs";
import {
  isTrustedShellDocumentUrl,
  shellDocumentPolicyFromArgv,
} from "./security/shell-document-policy.mjs";
import { BROWSER_API_GLOBAL, createBrowserApi } from "./ipc/browser.mjs";
import {
  normalizeShellStorageEntry,
  SHELL_STORAGE_MIGRATION_DONE,
  SHELL_STORAGE_MIGRATION_REQUEST,
} from "./mobilework/shell-storage-migration.mjs";

const NATIVE_MENU_OPEN_SETTINGS_EVENT = "openwork:native-menu:open-settings";
const NATIVE_MENU_TOGGLE_SIDEBAR_EVENT = "openwork:native-menu:toggle-sidebar";
const isBrowserPreload = process.argv.includes("--mobilework-preload-role=browser");
const shellDocumentPolicy = shellDocumentPolicyFromArgv(process.argv);
const trustedShellDocument = isTrustedShellDocumentUrl(
  globalThis.location?.href ?? "",
  shellDocumentPolicy,
);

async function invokeIpc(channel, ...args) {
  return invokeWithMobileWorkIpcBoundary(
    (targetChannel, ...targetArgs) => ipcRenderer.invoke(targetChannel, ...targetArgs),
    channel,
    ...args,
  );
}

function exposeBrowserBridge() {
  contextBridge.exposeInMainWorld(
    BROWSER_API_GLOBAL,
    createBrowserApi({ ipcRenderer, invoke: invokeIpc }),
  );
}

/**
 * 壳文档 origin 从 file:// 迁到 mobilework-shell:// 时，把旧 origin 的
 * localStorage 在主世界脚本执行前写入新 origin。只在打包壳文档（policy mode
 * packaged）执行；dev 的 Vite 文档跳过。失败不阻断启动。
 */
function seedShellStorageFromLegacyOrigin() {
  if (shellDocumentPolicy?.mode !== "packaged") return;
  try {
    const snapshot = ipcRenderer.sendSync(SHELL_STORAGE_MIGRATION_REQUEST);
    if (!snapshot || !Array.isArray(snapshot.entries) || snapshot.entries.length === 0) return;
    for (const entry of snapshot.entries) {
      const pair = normalizeShellStorageEntry(entry);
      if (!pair) continue;
      try {
        globalThis.localStorage.setItem(pair[0], pair[1]);
      } catch {
        // 单条写失败（配额/禁用）不阻断其余键，也不阻断启动。
      }
    }
    ipcRenderer.send(SHELL_STORAGE_MIGRATION_DONE);
  } catch {
    // 迁移是 best-effort：主进程未就绪/旧数据不可读时按无迁移继续。
  }
}

if (isBrowserPreload) {
  // browser.html receives only its dedicated API; guest webviews use a separate renderer.
  exposeBrowserBridge();
} else if (!trustedShellDocument) {
  ipcRenderer.send("mobilework:security:untrusted-shell-document");
} else {

  seedShellStorageFromLegacyOrigin();
  exposeBrowserBridge();

// ── OIDC result replay (preload-side buffer) ──────────────────────────────
// Even if the main process flushes the OIDC result at `did-finish-load`, the
// React AuthProvider may subscribe after that event. Preload buffers the last
// result and replays it on the first `onOidcResult` subscription call.
let pendingOidcResult = null;
const oidcSubscribers = new Set();

ipcRenderer.on("mobilework:oidc:result", (_event, payload) => {
  pendingOidcResult = payload;
  for (const callback of oidcSubscribers) {
    callback(payload);
  }
  // If at least one subscriber consumed the result, clear the buffer so it
  // won't be replayed again on the next subscription.
  if (oidcSubscribers.size > 0) {
    pendingOidcResult = null;
  }
});

function normalizePlatform(value) {
  if (value === "darwin" || value === "linux") return value;
  if (value === "win32") return "windows";
  return "linux";
}

function applyShellDocumentMarkers() {
  try {
    const root = document?.documentElement;
    if (!root) return false;

    root.dataset.openworkShell = "electron";
    root.classList.add("openwork-electron");
    if (process.platform === "darwin") {
      root.classList.add("openwork-platform-mac");
    } else if (process.platform === "win32") {
      root.classList.add("openwork-platform-windows");
    } else if (process.platform === "linux") {
      root.classList.add("openwork-platform-linux");
    }
    return true;
  } catch {
    return false;
  }
}

function notifyMenuOverlayDismiss() {
  ipcRenderer.send("mobilework:menu-overlay:dismiss");
}

function installMenuOverlayDismissListeners() {
  try {
    const target = window;
    target.addEventListener("pointerdown", notifyMenuOverlayDismiss, { capture: true });
    target.addEventListener("wheel", notifyMenuOverlayDismiss, { capture: true, passive: true });
    target.addEventListener("keydown", notifyMenuOverlayDismiss, { capture: true });
    return true;
  } catch {
    return false;
  }
}

contextBridge.exposeInMainWorld("__MOBILEWORK_ELECTRON__", {
  invokeDesktop(command, ...args) {
    return invokeIpc("mobilework:desktop", command, ...args);
  },
  // Electron 32+ removed `File.path`, so a dropped file/folder can only be
  // resolved to an absolute path through webUtils. Drag-and-drop import needs it.
  getPathForFile(file) {
    try {
      return webUtils.getPathForFile(file) || null;
    } catch {
      return null;
    }
  },
  shell: {
    openExternal(url) {
      return invokeIpc("mobilework:shell:openExternal", url);
    },
    relaunch() {
      return invokeIpc("mobilework:shell:relaunch");
    },
    quit() {
      return invokeIpc("mobilework:shell:quit");
    },
    openLogsDirectory() {
      return invokeIpc("mobilework:open-logs-directory");
    },
  },
  system: {
    getArchitectureInfo() {
      return invokeIpc("mobilework:system:architecture");
    },
    getMicrophoneStatus() {
      return invokeIpc("mobilework:system:microphoneStatus");
    },
    askMicrophoneAccess() {
      return invokeIpc("mobilework:system:askMicrophoneAccess");
    },
  },
  migration: {
    readSnapshot() {
      return invokeIpc("mobilework:migration:read");
    },
    ackSnapshot() {
      return invokeIpc("mobilework:migration:ack");
    },
  },
  autoUpdate: {
    getState() {
      return invokeIpc("mobilework:updater:getState");
    },
    /** options.apply=true：跳过「强更发现即停」，检查通过后直接开始下载（强更弹窗专用）。 */
    checkForUpdates(options) {
      return invokeIpc("mobilework:updater:checkForUpdates", options ?? {});
    },
    reveal() {
      return invokeIpc("mobilework:updater:reveal");
    },
    /** Windows「重启更新」：登记「客户端退出后启动安装包」，成功后由渲染层退出客户端。 */
    launchInstaller() {
      return invokeIpc("mobilework:updater:launchInstaller");
    },
    /** 渲染层通知主进程：登录成功且工作区全部加载完毕，可执行自动检查。 */
    notifyBootReady() {
      return invokeIpc("mobilework:updater:autoCheckReady");
    },
    /** Subscribe to the update coordinator's view state. */
    onState(callback) {
      const handler = (_event, data) => callback(data);
      ipcRenderer.on("mobilework:updater:state", handler);
      return () => {
        ipcRenderer.removeListener("mobilework:updater:state", handler);
      };
    },
  },
  browser: {
    show(bounds) { return invokeIpc("mobilework:browser:show", bounds); },
    hide() { return invokeIpc("mobilework:browser:hide"); },
    openUrl(url, provider, displayScope) { return invokeIpc("mobilework:browser:openUrl", url, provider, displayScope); },
    navigate(url) { return invokeIpc("mobilework:browser:navigate", url); },
    back() { return invokeIpc("mobilework:browser:back"); },
    forward() { return invokeIpc("mobilework:browser:forward"); },
    reload() { return invokeIpc("mobilework:browser:reload"); },
    setBounds(bounds) { return invokeIpc("mobilework:browser:bounds", bounds); },
    getState() { return invokeIpc("mobilework:browser:state"); },
    getStateForScope(scope) { return invokeIpc("mobilework:browser:stateForScope", scope); },
    activateScope(scope) { return invokeIpc("mobilework:browser:activateScope", scope); },
    createTab(url) { return invokeIpc("mobilework:browser:createTab", url); },
    closeTab(tabId) { return invokeIpc("mobilework:browser:closeTab", tabId); },
    closeAllTabs() { return invokeIpc("mobilework:browser:closeAllTabs"); },
    selectTab(tabId) { return invokeIpc("mobilework:browser:selectTab", tabId); },
    reorderTabs(tabIds) { return invokeIpc("mobilework:browser:reorderTabs", tabIds); },
    listTabs() { return invokeIpc("mobilework:browser:listTabs"); },
    destroy() { return invokeIpc("mobilework:browser:destroy"); },
    onStateChange(callback) {
      const handler = (_event, state) => callback(state);
      ipcRenderer.on("mobilework:browser:state", handler);
      return () => ipcRenderer.removeListener("mobilework:browser:state", handler);
    },
    onPanelOpened(callback) {
      const handler = (_event, state) => callback(state);
      ipcRenderer.on("mobilework:browser:panel-opened", handler);
      return () => ipcRenderer.removeListener("mobilework:browser:panel-opened", handler);
    },
    onPanelClosed(callback) {
      const handler = () => callback();
      ipcRenderer.on("mobilework:browser:panel-closed", handler);
      return () => ipcRenderer.removeListener("mobilework:browser:panel-closed", handler);
    },
  },
  menuOverlay: {
    /** Show a top-layer menu above native WebContentsViews. Resolves to item id or null. */
    show(request) { return invokeIpc("mobilework:menu-overlay:show", request); },
  },
  windowControl: {
    onCloseRequested(callback) {
      const handler = () => callback();
      ipcRenderer.on("mobilework:window-close-requested", handler);
      return () => ipcRenderer.removeListener("mobilework:window-close-requested", handler);
    },
    respondToClose(confirmed) {
      ipcRenderer.send("mobilework:window-close-response", confirmed === true);
    },
    getChromeState() {
      return invokeIpc("mobilework:desktop", "windowChrome", "state");
    },
    minimize() {
      return invokeIpc("mobilework:desktop", "windowChrome", "minimize");
    },
    toggleMaximize() {
      return invokeIpc("mobilework:desktop", "windowChrome", "toggleMaximize");
    },
    setRightPanelOpenMinimum(open) {
      return invokeIpc("mobilework:desktop", "setRightPanelOpenMinimum", open);
    },
    setGuideMinimumContentHeight(height) {
      return invokeIpc("mobilework:desktop", "setGuideMinimumContentHeight", height);
    },
    setGuideSidebarWidthMinimum(active) {
      return invokeIpc("mobilework:desktop", "setGuideSidebarWidthMinimum", active);
    },
    close() {
      return invokeIpc("mobilework:desktop", "windowChrome", "close");
    },
    onChromeState(callback) {
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on("mobilework:window-chrome", handler);
      return () => ipcRenderer.removeListener("mobilework:window-chrome", handler);
    },
  },
  meta: {
    platform: normalizePlatform(process.platform),
    version: process.versions.electron,
  },
});

// MobileWork local backend bridge (accounts, scoped store, ops metrics).
contextBridge.exposeInMainWorld("__MOBILEWORK__", {
  invoke(action, payload, context) {
    return invokeIpc("mobilework:invoke", action, payload, context);
  },
  onIdentityState(callback) {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on("mobilework:identity-state", handler);
    return () => ipcRenderer.removeListener("mobilework:identity-state", handler);
  },
  onRuntimeState(callback) {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on("mobilework:runtime-state", handler);
    return () => ipcRenderer.removeListener("mobilework:runtime-state", handler);
  },
  // 意见箱一键上报进度事件（payload: { requestId, phase }）。返回取消订阅函数。
  onFeedbackReportProgress(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("mobilework:feedback-report:progress", handler);
    return () => ipcRenderer.removeListener("mobilework:feedback-report:progress", handler);
  },
  // Asset download progress (payload: { downloadId, loaded, total|null }).
  // Returns an unsubscribe function.
  onAssetsDownloadProgress(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("assets:download-progress", handler);
    return () => ipcRenderer.removeListener("assets:download-progress", handler);
  },
  // OIDC callback result listener with pending replay.
  // Returns an unsubscribe function. The callback fires immediately with the
  // most recent result if the event arrived before subscription.
  onOidcResult(callback) {
    oidcSubscribers.add(callback);
    if (pendingOidcResult) {
      callback(pendingOidcResult);
      pendingOidcResult = null;
    }
    return () => {
      oidcSubscribers.delete(callback);
    };
  },
  // Auto-logout listener: fires when the main process logs out the session
  // automatically (token expired, refresh failed, assets gateway code:2).
  // The optional payload is a reason string to surface on the login page; the
  // renderer should reset to signed-out and return to the login page.
  onAutoLogout(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("mobilework:auth:auto-logout", handler);
    return () => {
      ipcRenderer.removeListener("mobilework:auth:auto-logout", handler);
    };
  },
  // MAF 会话级降级广播（payload: { sessions: string[] }）：任意送检点（引擎插件 /
  // 渲染层门控经主进程桥）把某会话判定为「MAF 连不上」后，主进程把当前降级集合推
  // 过来，渲染层据此在本会话后续**所有**送检前就跳过。Returns an unsubscribe function.
  onMafSessionDegraded(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("mobilework:maf:session-degraded", handler);
    return () => {
      ipcRenderer.removeListener("mobilework:maf:session-degraded", handler);
    };
  },
  // Seedance (A2A video generation) — dedicated channels (streaming + control).
  seedanceDiscover(payload) {
    return invokeIpc("mobilework:seedance:discover", payload);
  },
  seedanceStart(payload) {
    return invokeIpc("mobilework:seedance:start", payload);
  },
  seedanceCancel(payload) {
    return invokeIpc("mobilework:seedance:cancel", payload);
  },
  onSeedanceEvent(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("mobilework:seedance:event", handler);
    return () => ipcRenderer.removeListener("mobilework:seedance:event", handler);
  },

  // 数字员工召唤进度监听器
  onDigitalEmployeeSummonProgress(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("digitalEmployee:summon-progress", handler);
    return () => ipcRenderer.removeListener("digitalEmployee:summon-progress", handler);
  },

  // 外置组件（LibreOffice）按需下发：启动不下载，渲染层在真正需要预览/解析时才触发。
  // status 快照：{ installed, entry, componentsRoot, localVersion, cloudVersion, needsUpdate,
  //   addressConfigured, canProvision, provisioning, progress, lastFailure, resolveError }
  // provision 返回值：{ status: "installed"|"present"|"skipped"|"failed", mode: "install"|"update",
  //   reason?, url?, bytes?, version?, localVersion? }
  // 进度事件（payload）：{ phase: "downloading"|"extracting"|"installing"|"done"|"failed",
  //   percent: number | null, mode: "install"|"update" }，返回取消订阅函数。
  components: {
    getLibreofficeStatus() {
      return invokeIpc("mobilework:components:libreoffice-status");
    },
    provisionLibreoffice() {
      return invokeIpc("mobilework:components:provision-libreoffice");
    },
    onProvisionProgress(callback) {
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on("mobilework:components:provision-progress", handler);
      return () => ipcRenderer.removeListener("mobilework:components:provision-progress", handler);
    },
  },
});

ipcRenderer.on(NATIVE_MENU_OPEN_SETTINGS_EVENT, () => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(NATIVE_MENU_OPEN_SETTINGS_EVENT));
});

ipcRenderer.on(NATIVE_MENU_TOGGLE_SIDEBAR_EVENT, () => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(NATIVE_MENU_TOGGLE_SIDEBAR_EVENT));
});

if (!applyShellDocumentMarkers() && typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", applyShellDocumentMarkers, { once: true });
}

if (!installMenuOverlayDismissListeners() && typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", installMenuOverlayDismissListeners, { once: true });
}
}
