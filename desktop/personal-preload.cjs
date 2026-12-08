const { contextBridge, ipcRenderer } = require("electron");

/**
 * Desktop bridge for MobileWork UI embedded in work-team.
 * Full standalone preload is not used here because shell-document policy binds
 * to the MobileWork window URL; this host serves work dist from a local port.
 */
const bridge = {
  meta: {
    platform: process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "linux",
    embedded: true,
    product: "MobileWork",
  },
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
};

contextBridge.exposeInMainWorld("__MOBILEWORK_ELECTRON__", bridge);
contextBridge.exposeInMainWorld("__MOBILEWORK_PERSONAL_EMBED__", true);
