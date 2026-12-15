const { contextBridge, ipcRenderer, webUtils } = require("electron");

/**
 * Desktop bridge for MobileWork UI embedded in work-team.
 *
 * Auth (SMS / SIM / OIDC) goes through `window.__MOBILEWORK__.invoke` — the
 * same channel as standalone MobileWork. Shell helpers stay on
 * `__MOBILEWORK_ELECTRON__`.
 */
const electronBridge = {
  meta: {
    platform: process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "linux",
    embedded: true,
    product: "MobileWork",
  },
  getPathForFile: (file) => webUtils.getPathForFile(file),
  invokeDesktop: (action, ...args) => ipcRenderer.invoke("personal-work:invoke", action, args),
  windowControl: {
    setRightPanelOpenMinimum: () => undefined,
    setGuideMinimumContentHeight: () => undefined,
    setGuideSidebarWidthMinimum: () => undefined,
    onCloseRequested: () => () => undefined,
  },
  autoUpdate: {
    notifyBootReady: async () => ({ ok: true, skipped: true }),
  },
  shell: {
    openExternal: (url) => ipcRenderer.invoke("personal-work:invoke", "shellOpenExternal", [url]),
  },
};

const mobileworkBridge = {
  // Match standalone MobileWork: same IPC channel name.
  invoke(action, payload, context) {
    return ipcRenderer.invoke("mobilework:invoke", action, payload, context);
  },
  onOidcResult(callback) {
    const handler = (_event, result) => callback(result);
    ipcRenderer.on("mobilework:oidc:result", handler);
    ipcRenderer.on("personal-work:oidc-result", handler);
    return () => {
      ipcRenderer.removeListener("mobilework:oidc:result", handler);
      ipcRenderer.removeListener("personal-work:oidc-result", handler);
    };
  },
  onIdentityState(callback) {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on("mobilework:identity-state", handler);
    ipcRenderer.on("personal-work:identity-state", handler);
    return () => {
      ipcRenderer.removeListener("mobilework:identity-state", handler);
      ipcRenderer.removeListener("personal-work:identity-state", handler);
    };
  },
  onRuntimeState(callback) {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on("mobilework:runtime-state", handler);
    ipcRenderer.on("personal-work:runtime-state", handler);
    return () => {
      ipcRenderer.removeListener("mobilework:runtime-state", handler);
      ipcRenderer.removeListener("personal-work:runtime-state", handler);
    };
  },
  onAutoLogout(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("mobilework:auto-logout", handler);
    ipcRenderer.on("personal-work:auto-logout", handler);
    return () => {
      ipcRenderer.removeListener("mobilework:auto-logout", handler);
      ipcRenderer.removeListener("personal-work:auto-logout", handler);
    };
  },
  onFeedbackReportProgress() {
    return () => undefined;
  },
  onAssetsDownloadProgress() {
    return () => undefined;
  },
  onMafSessionDegraded() {
    return () => undefined;
  },
};

contextBridge.exposeInMainWorld("__WORK_RESOURCES_DESKTOP__", electronBridge);
contextBridge.exposeInMainWorld("__WORK_RESOURCES_BRIDGE__", mobileworkBridge);
contextBridge.exposeInMainWorld("__WORK_RESOURCES__", {
  prepare: () => ipcRenderer.invoke("work-resources:prepare"),
  handoff: (drafts) => ipcRenderer.invoke("work-resources:handoff", drafts),
});
