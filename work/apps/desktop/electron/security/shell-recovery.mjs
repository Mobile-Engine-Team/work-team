import { randomBytes } from "node:crypto";
import { app, dialog, shell } from "electron";
import {
  isAllowedExternalUrl,
  isHttpUrl,
  isLocalWindowOpenTarget,
} from "../browser-links.mjs";
import { isTrustedShellDocumentUrl } from "./shell-document-policy.mjs";
import { IPC_SENDER_ROLES } from "./trusted-ipc.mjs";
import { sanitizedUrlForLog } from "./url-log.mjs";
import { createShellDocumentLifecycle, SHELL_RECOVERY_RETRY_DELAYS_MS } from "./shell-document-lifecycle.mjs";

// 导航安全策略与每个窗口的文档生命周期共用恢复入口。
export function createShellRecovery({
  getMainWindow,
  fileLog,
  appName,
  shellDocumentUrl,
  shellDocumentPolicy,
  getShellQuitState,
  setQuitting,
  createBrowserTab,
  openUserInitiatedExternalLink,
  hideEmbeddedBrowserSurfaces,
  loadShellDocument = (win, _source) => win.webContents.loadURL(shellDocumentUrl),
}) {
  const windows = new WeakMap();

  function isCurrentWindow(win) {
    return getMainWindow() === win && !win.isDestroyed() && !win.webContents.isDestroyed() && !getShellQuitState().isQuitting;
  }

  function documentLifecycle(win) {
    if (!windows.has(win)) {
      const presentation = { restoreVisibility: false };
      const lifecycle = createShellDocumentLifecycle({
        canLoad: () => isCurrentWindow(win),
        loadDocument: (source) => loadShellDocument(win, source),
        isTrustedDocument: () => isTrustedShellDocumentUrl(win.webContents.getURL(), shellDocumentPolicy),
        beforeRecovery: (reason) => {
          presentation.restoreVisibility = win.isVisible();
          hideEmbeddedBrowserSurfacesSafely();
          win.hide();
          win.webContents.stop();
          auditShellNavigation(`recovery-started:${reason}`, shellDocumentUrl, shellNavigationCorrelationId());
        },
        afterRecovery: (reason) => {
          auditShellNavigation(`recovery-completed:${reason}`, shellDocumentUrl, shellNavigationCorrelationId(), "info");
          if (presentation.restoreVisibility) win.show();
        },
        onRecoveryError: (error) => handleBootstrapFailure(error?.message ?? String(error)),
        onAttemptFailed: (error, attempt, reason) => {
          fileLog.log("main", "error", [`[security] shell recovery attempt failed reason=${reason} attempt=${attempt}/${SHELL_RECOVERY_RETRY_DELAYS_MS.length} ${shellRecoveryErrorForLog(error)}`]);
        },
        onExhausted: async ({ securityFailure, signal }) => {
          if (securityFailure) {
            enterShellRecoveryFailureState(win);
            return "quit";
          }
          const { response } = await dialog.showMessageBox({
            type: "error", title: appName,
            message: "应用页面未能加载",
            detail: "可以重试加载页面，或重启客户端后再试。",
            buttons: ["重试", "重启客户端", "退出"], defaultId: 0, cancelId: 2, noLink: true,
          });
          if (signal.aborted || !isCurrentWindow(win)) return "closed";
          if (response === 0) return "retry";
          if (response === 1) app.relaunch();
          setQuitting();
          app.quit();
          return "quit";
        },
      });
      windows.set(win, lifecycle);
    }
    return windows.get(win);
  }

  const recentlyRoutedShellNavigations = new Map();
  // will-navigate 可取消、且先于它触发的 did-start-navigation 不可取消：记住刚被
  // will-navigate 拦下的导航，did-start 的恢复回调据此跳过整页恢复。
  const USER_NAVIGATION_HANDLED_TTL_MS = 2_000;
  const recentlyHandledUserNavigations = new Map();

  function isMainWindowAllowedNavigation(url) {
    const { isQuitting, shutdownDocumentUrl } = getShellQuitState();
    return (
      isTrustedShellDocumentUrl(url, shellDocumentPolicy) ||
      (isQuitting && typeof shutdownDocumentUrl === "string" && url === shutdownDocumentUrl)
    );
  }

  function shellNavigationCorrelationId() {
    return randomBytes(8).toString("hex");
  }

  function auditShellNavigation(action, url, correlationId, level = "warn") {
    fileLog.log("main", level, [
      `[security] shell navigation ${action} correlation=${correlationId} target=${sanitizedUrlForLog(url)}`,
    ]);
  }

  function routeBlockedMainWindowNavigation(rawUrl, correlationId) {
    const url = String(rawUrl ?? "");
    if (!/^https?:\/\//i.test(url)) return false;
    const previous = recentlyRoutedShellNavigations.get(url) ?? 0;
    if (Date.now() - previous < 2_000) return false;
    recentlyRoutedShellNavigations.set(url, Date.now());
    setTimeout(() => recentlyRoutedShellNavigations.delete(url), 2_000);
    createBrowserTab(url, { select: true });
    fileLog.log("main", "warn", [
      `[security] routed blocked shell navigation correlation=${correlationId} target=${sanitizedUrlForLog(url)}`,
    ]);
    return true;
  }

  function shellRecoveryErrorForLog(error) {
    const rawCode = typeof error?.code === "string" || Number.isFinite(error?.code)
      ? String(error.code)
      : "";
    const code = /^-?[a-z0-9_-]{1,64}$/i.test(rawCode) ? rawCode : "unknown";
    const name = typeof error?.name === "string" && /^[a-z0-9_-]{1,64}$/i.test(error.name)
      ? error.name
      : "Error";
    return `name=${name} code=${code}`;
  }

  /**
   * 渲染层主动发起的外部导航（典型来源：预览 PDF 内点击超链接）。
   * will-navigate 可取消，且 Chromium 先派发不可取消的 did-start-navigation：这里在
   * will-navigate 里登记“已取消、文档未变”，did-start 的恢复回调据此跳过整页恢复。
   * 可打开的外链同时转交渲染层，在所属任务侧栏的内置浏览器里新开标签打开。
   */
  function handleUserInitiatedNavigation(url, correlationId) {
    const firstInWindow = markUserNavigationHandled(url);
    if (!isHttpUrl(url)) {
      auditShellNavigation("user-navigation-ignored", url, correlationId, "info");
      return;
    }
    if (!firstInWindow) return;
    auditShellNavigation("external-link-deferred-to-side-browser", url, correlationId, "info");
    openUserInitiatedExternalLink(url, correlationId);
  }

  function markUserNavigationHandled(url) {
    const now = Date.now();
    const previous = recentlyHandledUserNavigations.get(url) ?? 0;
    recentlyHandledUserNavigations.set(url, now);
    setTimeout(() => {
      if (recentlyHandledUserNavigations.get(url) === now) recentlyHandledUserNavigations.delete(url);
    }, USER_NAVIGATION_HANDLED_TTL_MS);
    return now - previous >= USER_NAVIGATION_HANDLED_TTL_MS;
  }

  function wasUserNavigationHandled(url) {
    const handledAt = recentlyHandledUserNavigations.get(url);
    return typeof handledAt === "number" && Date.now() - handledAt < USER_NAVIGATION_HANDLED_TTL_MS;
  }

  function hideEmbeddedBrowserSurfacesSafely() {
    try {
      hideEmbeddedBrowserSurfaces();
    } catch (error) {
      fileLog.log("main", "warn", [
        `[security] hide embedded browser surfaces failed ${shellRecoveryErrorForLog(error)}`,
      ]);
    }
  }

  function enterShellRecoveryFailureState(win) {
    if (!isCurrentWindow(win)) return;
    fileLog.log("main", "error", ["[security] trusted document recovery exhausted"]);
    try { dialog.showErrorBox(appName, "应用无法恢复安全的页面，即将退出。请重新启动客户端。"); }
    finally { setQuitting(); win.destroy(); app.quit(); }
  }

  function recoverTrustedShellDocument(win, reason, blockedUrl, correlationId) {
    if (!isCurrentWindow(win)) return Promise.resolve(false);
    auditShellNavigation(`recovery-requested:${reason}`, blockedUrl, correlationId);
    return documentLifecycle(win).recover(reason, true);
  }

  function installMainWindowRequestGuard(win) {
    // 守卫挂在 session 上，主窗口销毁后仍会被调用（退出链后半段，同 session 的
    // 悬浮窗/录制面板/renderer 收尾请求还会落地）；销毁后读 win.webContents 会抛
    // "Object has been destroyed"。webContents id 单调分配、不与后续窗口撞号，
    // 安装期取一次即可，回调内不再触碰窗口对象。
    const guardedWebContentsId = win.webContents.id;
    win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      if (
        details.webContentsId !== guardedWebContentsId ||
        details.resourceType !== "mainFrame" ||
        isMainWindowAllowedNavigation(details.url)
      ) {
        callback({ cancel: false });
        return;
      }

      const correlationId = shellNavigationCorrelationId();
      callback({ cancel: true });
      auditShellNavigation("request-cancelled", details.url, correlationId);
      setImmediate(() => {
        // 拦截判定与 setImmediate 之间窗口可能刚好销毁：此时路由/恢复都失去意义。
        if (!isCurrentWindow(win)) return;
        routeBlockedMainWindowNavigation(details.url, correlationId);
        void recoverTrustedShellDocument(win, "request-guard", details.url, correlationId);
      });
    });
  }

  // new-window / will-navigate / did-start-navigation / did-navigate 四个守卫的
  // 注册体;main.mjs 在 createMainWindow 原位置调用,保持注册先后顺序不变。
  function installMainWindowNavigationGuards(win) {
    const lifecycle = documentLifecycle(win);
    win.webContents.on("did-finish-load", () => lifecycle.documentLoaded());
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (isMainWindowAllowedNavigation(url) || isLocalWindowOpenTarget(url)) {
        return { action: "allow" };
      }
      const correlationId = shellNavigationCorrelationId();
      // 外链只允许 http(s)+mailto 交给系统浏览器/邮件客户端（序号 61）；file:/
      // smb:/openwork:/任意自定义协议由系统注册处理器拉起本机应用，一律拒绝并
      // 留审计。拒绝分支不另记 new-window-denied，避免同一意图两条日志。
      if (isAllowedExternalUrl(url)) {
        auditShellNavigation("new-window-denied", url, correlationId);
        void shell.openExternal(url);
      } else {
        auditShellNavigation("new-window-blocked-protocol", url, correlationId);
      }
      return { action: "deny" };
    });

    win.webContents.on("will-navigate", (event, url) => {
      if (isMainWindowAllowedNavigation(url)) return;
      const correlationId = shellNavigationCorrelationId();
      event.preventDefault();
      auditShellNavigation("will-navigate-denied", url, correlationId);
      // 导航已被取消、可信文档未变：这是用户打开链接的意图。走“侧栏内置浏览器新开
      // 标签”，不做整页恢复，也不再走旧的隐藏浏览器 tab 路由。
      handleUserInitiatedNavigation(url, correlationId);
    });

    win.webContents.on("did-start-navigation", (_event, url, isInPlace, isMainFrame) => {
      if (!isCurrentWindow(win) || !isMainFrame || isInPlace) return;
      if (isMainWindowAllowedNavigation(url)) {
        lifecycle.navigationStarted();
        return;
      }
      const correlationId = shellNavigationCorrelationId();
      auditShellNavigation("did-start-navigation-detected", url, correlationId);
      setImmediate(() => {
        if (!isCurrentWindow(win)) return;
        // will-navigate 已同步取消该导航（文档未变）：它是用户点外链，不是需要
        // 恢复的可疑导航。程序化导航不触发 will-navigate，仍由下方兜底恢复。
        if (wasUserNavigationHandled(url)) {
          auditShellNavigation("recovery-suppressed:will-navigate-handled", url, correlationId, "info");
          return;
        }
        routeBlockedMainWindowNavigation(url, correlationId);
        void recoverTrustedShellDocument(win, "did-start-navigation", url, correlationId);
      });
    });

    win.webContents.on("did-navigate", (_event, url) => {
      if (isMainWindowAllowedNavigation(url)) return;
      const correlationId = shellNavigationCorrelationId();
      auditShellNavigation("did-navigate-invariant-failed", url, correlationId, "error");
      setImmediate(() => {
        if (!isCurrentWindow(win)) return;
        routeBlockedMainWindowNavigation(url, correlationId);
        void recoverTrustedShellDocument(win, "did-navigate-invariant", url, correlationId);
      });
    });

    win.webContents.on("did-fail-load", (_event, errorCode, _description, validatedURL, isMainFrame) => {
      if (isMainFrame && isMainWindowAllowedNavigation(validatedURL)) lifecycle.documentFailed(errorCode);
    });
  }

  function notifyMainWindowClosed(win) {
    windows.get(win)?.close();
  }

  function notifyQuitting() {
    const win = getMainWindow();
    if (win) windows.get(win)?.close();
  }

  function handleChildProcessGone(details) {
    if (details.type !== "Utility" || details.serviceName !== "network.mojom.NetworkService" || details.reason === "clean-exit") return;
    const win = getMainWindow();
    if (win && isCurrentWindow(win)) windows.get(win)?.networkServiceGone();
  }

  function loadInitialDocument(win) {
    return documentLifecycle(win).loadInitialDocument();
  }

  // preload 信任门:渲染层 preload 发现不可信文档时上报,主进程审计并触发恢复。
  function registerSecurityIpc({ ipcMain, logDeniedIpc }) {
    ipcMain.on("mobilework:security:untrusted-shell-document", (event) => {
      if (
        event.sender !== getMainWindow()?.webContents ||
        event.senderFrame !== event.sender.mainFrame
      ) {
        logDeniedIpc({
          channel: "mobilework:security:untrusted-shell-document",
          role: IPC_SENDER_ROLES.SHELL_MAIN,
          method: "on",
          senderId: Number.isInteger(event?.sender?.id) ? event.sender.id : null,
        });
        return;
      }
      const win = getMainWindow();
      const url = event.senderFrame.url;
      if (isMainWindowAllowedNavigation(url)) return;
      if (!documentLifecycle(win).initialDocumentLoaded && (!url || url === "about:blank")) return;
      const correlationId = shellNavigationCorrelationId();
      auditShellNavigation("preload-blocked-bridge", url, correlationId, "error");
      routeBlockedMainWindowNavigation(url, correlationId);
      void recoverTrustedShellDocument(win, "preload-trust-gate", url, correlationId);
    });
  }

  // 文档故障已在其生命周期处理；其他初始化失败不能通过刷新页面冒充恢复。
  function handleBootstrapFailure(message) {
    if (getShellQuitState().isQuitting) return;
    fileLog.log("main", "error", [`[boot] initialization failed: ${String(message).slice(0, 500)}`]);
    try { dialog.showErrorBox(appName, "客户端未能完成初始化，请重新启动后再试。"); }
    finally { setQuitting(); app.quit(); }
  }

  return {
    installMainWindowRequestGuard,
    installMainWindowNavigationGuards,
    notifyMainWindowClosed,
    loadInitialDocument,
    notifyQuitting,
    handleChildProcessGone,
    registerSecurityIpc,
    handleBootstrapFailure,
  };
}
