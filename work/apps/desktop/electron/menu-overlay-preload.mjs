import { contextBridge, ipcRenderer } from "electron";

let latestRequest = null;
let showCallback = null;

ipcRenderer.on("mobilework:menu-overlay:show", (_event, request) => {
  latestRequest = request;
  showCallback?.(request);
});

contextBridge.exposeInMainWorld("__MOBILEWORK_MENU_OVERLAY__", {
  ready() {
    ipcRenderer.send("mobilework:menu-overlay:ready");
  },
  onShow(callback) {
    showCallback = callback;
    if (latestRequest) {
      callback(latestRequest);
    }
    return () => {
      if (showCallback === callback) {
        showCallback = null;
      }
    };
  },
  choose(requestId, itemId) {
    ipcRenderer.send("mobilework:menu-overlay:choose", { requestId, itemId });
  },
  close(requestId) {
    ipcRenderer.send("mobilework:menu-overlay:close", { requestId });
  },
});
