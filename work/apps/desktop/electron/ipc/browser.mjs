import {
  BROWSER_API_GLOBAL,
  INNER_BROWSER_CLEAR_SESSION_CACHE_CHANNEL,
  INNER_BROWSER_CERTIFICATE_STATE_CHANNEL,
  INNER_BROWSER_TRUST_CERTIFICATE_CHANNEL,
  INNER_BROWSER_CLOSE_PANEL_CHANNEL,
  INNER_BROWSER_CREATE_CHANNEL,
  INNER_BROWSER_DISPLAY_STATE_CHANNEL,
  INNER_BROWSER_GET_ZOOM_FACTOR_CHANNEL,
  INNER_BROWSER_ZOOM_FACTOR_CHANGED_CHANNEL,
  INNER_BROWSER_SYNC_PRESENTATION_CHANNEL,
  INNER_BROWSER_BEGIN_TAKEOVER_CHANNEL,
  INNER_BROWSER_ACK_INTERACTION_CHANNEL,
  INNER_BROWSER_STARTUP_READY_CHANNEL,
  INNER_BROWSER_DELETE_VIEW_CHANNEL,
  INNER_BROWSER_DOWNLOAD_CANCEL_CHANNEL,
  INNER_BROWSER_DOWNLOAD_DIRECTORY_CHANNEL,
  INNER_BROWSER_DOWNLOAD_UPDATED_CHANNEL,
  INNER_BROWSER_END_TAKEOVER_CHANNEL,
  INNER_BROWSER_FILE_CHOOSER_CHANNEL,
  INNER_BROWSER_FILE_CHOOSER_OPENED_CHANNEL,
  INNER_BROWSER_PAGE_DIALOG_OPENED_CHANNEL,
  INNER_BROWSER_PAGE_DIALOG_ANSWER_CHANNEL,
  INNER_BROWSER_NEW_TAB_REQUEST_CHANNEL,
  INNER_BROWSER_OPEN_EXTERNAL_LINK_CHANNEL,
  INNER_BROWSER_OPEN_URL_CHANNEL,
  INNER_BROWSER_OPENED_CHANNEL,
  INNER_BROWSER_REQUEST_ENLARGE_WINDOW_CHANNEL,
  INNER_BROWSER_REQUEST_MANUAL_TAKEOVER_CHANNEL,
  INNER_BROWSER_SYNC_TARGET_CHANNEL,
  INNER_BROWSER_TAB_COMMAND_CHANNEL,
  INNER_BROWSER_TAKEOVER_OVERLAY_VISIBILITY_CHANNEL,
  INNER_BROWSER_THINKING_MESSAGE_CHANNEL,
  INNER_BROWSER_TOGGLE_BASE_WINDOW_CHANNEL,
  INNER_BROWSER_TOGGLE_ENLARGE_WINDOW_CHANNEL,
  INNER_BROWSER_VIEW_BOUNDS_CHANGED_CHANNEL,
} from "../browser/constants.mjs";

// 保留原导出路径，避免影响 preload 和已有调用方。
export {
  BROWSER_API_GLOBAL,
  INNER_BROWSER_OPENED_CHANNEL,
};

export function createBrowserApi({ ipcRenderer, invoke }) {
  return {
    getCertificateTrustPrompt(tabId, revision) {
      return invoke(INNER_BROWSER_TRUST_CERTIFICATE_CHANNEL, { action: 'prepare', tabId, revision });
    },
    trustCertificate(tabId, revision, confirmationId) {
      return invoke(INNER_BROWSER_TRUST_CERTIFICATE_CHANNEL, { action: 'approve', tabId, revision, confirmationId });
    },
    onCertificateStateChanged(callback) {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on(INNER_BROWSER_CERTIFICATE_STATE_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_CERTIFICATE_STATE_CHANNEL, listener);
    },
    getDisplayState(windowId) {
      return invoke(INNER_BROWSER_DISPLAY_STATE_CHANNEL, windowId);
    },
    getZoomFactor(tabId) {
      return invoke(INNER_BROWSER_GET_ZOOM_FACTOR_CHANNEL, tabId);
    },
    onZoomFactorChanged(callback) {
      const listener = (_event, update) => callback(update);
      ipcRenderer.on(INNER_BROWSER_ZOOM_FACTOR_CHANGED_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_ZOOM_FACTOR_CHANGED_CHANNEL, listener);
    },
    syncBrowserPresentation(request) {
      return invoke(INNER_BROWSER_SYNC_PRESENTATION_CHANNEL, request);
    },
    browserStartupReady(windowId) {
      return invoke(INNER_BROWSER_STARTUP_READY_CHANNEL, windowId);
    },
    beginTakeover(windowId, expectedRevision) {
      return invoke(INNER_BROWSER_BEGIN_TAKEOVER_CHANNEL, { windowId, expectedRevision });
    },
    ackInteractionState(instanceId, revision) {
      return invoke(INNER_BROWSER_ACK_INTERACTION_CHANNEL, { instanceId, revision });
    },
    onDisplayStateChanged(callback) {
      const handler = (_event, state) => callback(state);
      ipcRenderer.on(INNER_BROWSER_DISPLAY_STATE_CHANNEL, handler);
      return () => ipcRenderer.removeListener(INNER_BROWSER_DISPLAY_STATE_CHANNEL, handler);
    },
    // 按会话创建或复用后台浏览器。
    createInnerBrowser(windowId) {
      return invoke(INNER_BROWSER_CREATE_CHANNEL, windowId);
    },

    openUrl(windowId, url) {
      // 工具侧打开 URL 时由主进程决定新建窗口或 tab。
      return invoke(INNER_BROWSER_OPEN_URL_CHANNEL, { windowId, url });
    },

    deleteView(windowId) {
      // 销毁该会话的透明宿主、原生 view、guest 和下载监听。
      return invoke(INNER_BROWSER_DELETE_VIEW_CHANNEL, windowId);
    },

    downloadDirectory(request) {
      // 统一承载目录读取、选择、单次下载恢复和开关设置。
      return invoke(INNER_BROWSER_DOWNLOAD_DIRECTORY_CHANNEL, request);
    },

    onDownloadDirectoryRequested(callback) {
      const listener = (_event, downloadId) => callback(downloadId);
      ipcRenderer.on(INNER_BROWSER_DOWNLOAD_DIRECTORY_CHANNEL, listener);
      // renderer 重载时释放监听，避免重复弹出目录选择器。
      return () => ipcRenderer.removeListener(INNER_BROWSER_DOWNLOAD_DIRECTORY_CHANNEL, listener);
    },

    cancelDownload(id) {
      // 取消动作需由主进程定位实际 DownloadItem。
      return invoke(INNER_BROWSER_DOWNLOAD_CANCEL_CHANNEL, id);
    },

    onDownloadUpdated(callback) {
      // 同一下载 id 会持续推送进度和最终状态。
      const listener = (_event, download) => callback(download);
      ipcRenderer.on(INNER_BROWSER_DOWNLOAD_UPDATED_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_DOWNLOAD_UPDATED_CHANNEL, listener);
    },

    fileChooser(action) {
      // 文件枚举和 file input 写入均转交主进程。
      return invoke(INNER_BROWSER_FILE_CHOOSER_CHANNEL, action);
    },

    onFileChooserOpened(callback) {
      // guest 的 file input 被 CDP 截获后，在 browser.html 中打开自定义选择器。
      const listener = (_event, request) => callback(request);
      ipcRenderer.on(INNER_BROWSER_FILE_CHOOSER_OPENED_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_FILE_CHOOSER_OPENED_CHANNEL, listener);
    },

    onPageDialogOpened(callback) {
      const listener = (_event, update) => callback(update);
      ipcRenderer.on(INNER_BROWSER_PAGE_DIALOG_OPENED_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_PAGE_DIALOG_OPENED_CHANNEL, listener);
    },

    answerPageDialog(requestId, accepted) {
      return invoke(INNER_BROWSER_PAGE_DIALOG_ANSWER_CHANNEL, requestId, accepted);
    },

    syncTarget(windowId, tabId, webContentsId) {
      // target 映射无需等待返回，使用单向消息降低 guest 挂载延迟。
      ipcRenderer.send(INNER_BROWSER_SYNC_TARGET_CHANNEL, {
        windowId,
        tabId,
        webContentsId,
      });
    },

    onTabCommand(callback) {
      // 主进程 CDPProxy 通过 MessagePort 请求创建、关闭或切换 tab。
      const listener = async (event, command) => {
        // 每条命令独占一个 port，用于关联请求与响应。
        const port = event.ports[0];
        if (!port) return;
        try {
          const value = await callback(command);
          port.postMessage({ ok: true, value });
        } catch (error) {
          port.postMessage({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        } finally {
          port.close();
        }
      };
      ipcRenderer.on(INNER_BROWSER_TAB_COMMAND_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_TAB_COMMAND_CHANNEL, listener);
    },

    toggleBaseWindow(windowId, visible, bounds, presentationOnly = false) {
      // 临时遮挡只同步显隐，普通调用仍负责在主窗口与后台宿主之间迁移。
      return invoke(INNER_BROWSER_TOGGLE_BASE_WINDOW_CHANNEL, { windowId, visible, bounds, presentationOnly });
    },

    toggleEnlargeWindow(windowId, windowStatus) {
      // 放大状态先交主进程，再定向通知对应会话 renderer。
      return invoke(INNER_BROWSER_TOGGLE_ENLARGE_WINDOW_CHANNEL, { windowId, windowStatus });
    },

    // 接收主进程的人工接管状态。
    onRequestManualTakeover(callback) {
      const listener = (_event, windowId, takeover) => callback(windowId, takeover);
      ipcRenderer.on(INNER_BROWSER_REQUEST_MANUAL_TAKEOVER_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_REQUEST_MANUAL_TAKEOVER_CHANNEL, listener);
    },
    // 打开成功后，通知会话 UI 展开所属任务的面板。
    onInnerBrowserOpened(callback) {
      const listener = (_event, windowId) => callback(windowId);
      ipcRenderer.on(INNER_BROWSER_OPENED_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_OPENED_CHANNEL, listener);
    },

    // 用户主动点击、但被壳导航守卫拦下的外链：交给会话侧栏的内置浏览器新开标签。
    onOpenExternalLink(callback) {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on(INNER_BROWSER_OPEN_EXTERNAL_LINK_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_OPEN_EXTERNAL_LINK_CHANNEL, listener);
    },

    // 工具侧销毁浏览器后，通知会话 UI 关闭对应面板。
    onCloseInnerBrowserPanel(callback) {
      const listener = (_event, windowId) => callback(windowId);
      ipcRenderer.on(INNER_BROWSER_CLOSE_PANEL_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_CLOSE_PANEL_CHANNEL, listener);
    },

    // 接收接管区域放大/恢复状态。
    onRequestEnlargeWindow(callback) {
      const listener = (_event, windowId, windowStatus) => callback(windowId, windowStatus);
      ipcRenderer.on(INNER_BROWSER_REQUEST_ENLARGE_WINDOW_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_REQUEST_ENLARGE_WINDOW_CHANNEL, listener);
    },

    // 接收指定会话的自动化过程消息。
    onThinkingMessage(callback) {
      const listener = (_event, windowId, message) => callback(windowId, message);
      ipcRenderer.on(INNER_BROWSER_THINKING_MESSAGE_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_THINKING_MESSAGE_CHANNEL, listener);
    },

    // 原生 view 尺寸变化后通知 renderer 重算显示比例。
    onBrowserViewBoundsChanged(callback) {
      const listener = (_event, bounds) => callback(bounds);
      ipcRenderer.on(INNER_BROWSER_VIEW_BOUNDS_CHANGED_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_VIEW_BOUNDS_CHANGED_CHANNEL, listener);
    },

    // 将网页 window.open 请求转换为内置 tab。
    onNewTabRequest(callback) {
      const listener = (_event, url) => callback(url);
      ipcRenderer.on(INNER_BROWSER_NEW_TAB_REQUEST_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_NEW_TAB_REQUEST_CHANNEL, listener);
    },

    // 请求主进程迁回真实 view，并恢复 renderer 视频镜像。
    endTakeover(windowId) {
      return invoke(INNER_BROWSER_END_TAKEOVER_CHANNEL, windowId);
    },

    // 原生 view 可交互时同步显示或隐藏接管遮罩。
    onTakeoverOverlayVisibility(callback) {
      const listener = (_event, show) => callback(show);
      ipcRenderer.on(INNER_BROWSER_TAKEOVER_OVERLAY_VISIBILITY_CHANNEL, listener);
      return () => ipcRenderer.removeListener(INNER_BROWSER_TAKEOVER_OVERLAY_VISIBILITY_CHANNEL, listener);
    },

    // 清理当前浏览器会话的存储和 HTTP 缓存。
    clearSessionCache() {
      return invoke(INNER_BROWSER_CLEAR_SESSION_CACHE_CHANNEL);
    },

  };
}
