import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, WebContentsView, session, shell } from "electron";
import {
  BROWSER_AUTOMATION_ID_PATTERN,
} from "@openwork/types/browser-automation-contract";
import {
  isHttpUrl,
  normalizeHttpBrowserUrl,
  shouldOpenBrowserTabTargetExternally,
} from "./browser-links.mjs";
import { normalizeEmbeddedBrowserUserAgent } from "./browser-user-agent.mjs";
import { isSameDocumentUrl } from "./security/shell-document-policy.mjs";
import { IPC_SENDER_ROLES } from "./security/trusted-ipc.mjs";
import { sanitizedUrlForLog } from "./security/url-log.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── Embedded browser panel ─────────────────────────────────────────────
// 内嵌浏览器面板 + 菜单浮层,从 main.mjs 整块拆出(零行为变化的纯代码搬运)。
// 面板状态全部收在工厂闭包内;main.mjs 只负责注入依赖(getMainWindow /
// sendToRenderer / fileLog / shellDocumentUrl)、
// 装配 authorizeIpcSender 角色判定,以及在原 IPC 区块位置调用 registerIpc。
export function createBrowserPanel({
  getMainWindow,
  sendToRenderer,
  fileLog,
  shellDocumentUrl,
}) {
  const browserTabs = new Map();
  let browserTabOrder = [];
  let activeBrowserTabId = null;
  let activeBrowserDisplayScope = null;
  let lastActiveBrowserDisplayScope = null;
  let browserActivationRevision = 0;
  let nextBrowserStateRevision = 0;
  const browserDisplayStateByProject = new Map();
  let browserViewVisible = false;
  let lastBrowserBounds = null;
  let browserTabCounter = 0;
  const BROWSER_DEFAULT_URL = "about:blank";
  const BROWSER_SESSION_PARTITION = "persist:openwork-browser";
  const MENU_OVERLAY_HTML = "overlay.html";
  const MENU_OVERLAY_WIDTH = 196;
  const MENU_OVERLAY_HEIGHT = 176;
  const MENU_OVERLAY_READY_TIMEOUT_MS = 2000;
  const MENU_OVERLAY_DOCUMENT_URL = new URL(
    MENU_OVERLAY_HTML,
    new URL(".", shellDocumentUrl),
  ).href;
  let menuOverlayView = null;
  let menuOverlayRequest = null;
  let menuOverlayReady = false;
  let menuOverlayReadyResolvers = [];
  let menuOverlayShowSerial = 0;
  let embeddedBrowserSession = null;

  function getEmbeddedBrowserSession() {
    if (embeddedBrowserSession) return embeddedBrowserSession;
    const browserSession = session.fromPartition(BROWSER_SESSION_PARTITION);
    browserSession.setUserAgent(normalizeEmbeddedBrowserUserAgent(
      browserSession.getUserAgent(),
      app.getName(),
    ));
    embeddedBrowserSession = browserSession;
    return embeddedBrowserSession;
  }

  function resetMenuOverlayReady({ resolvePending = false } = {}) {
    menuOverlayReady = false;
    if (resolvePending) {
      const resolvers = menuOverlayReadyResolvers.splice(0);
      for (const resolve of resolvers) resolve(false);
    }
  }

  function markMenuOverlayReady(view) {
    if (!view || view.webContents.isDestroyed()) return;
    menuOverlayReady = true;
    const resolvers = menuOverlayReadyResolvers.splice(0);
    for (const resolve of resolvers) resolve(true);
  }

  function waitForMenuOverlayReady(view) {
    if (menuOverlayReady) return Promise.resolve(true);
    return new Promise((resolve) => {
      let timer = null;
      const done = (ready) => {
        if (timer) clearTimeout(timer);
        menuOverlayReadyResolvers = menuOverlayReadyResolvers.filter((candidate) => candidate !== done);
        resolve(ready);
      };
      timer = setTimeout(() => done(false), MENU_OVERLAY_READY_TIMEOUT_MS);
      menuOverlayReadyResolvers.push(done);
      if (!view || view.webContents.isDestroyed()) done(false);
    });
  }

  function createBrowserTabId() {
    browserTabCounter += 1;
    return `tab_${Date.now().toString(36)}_${browserTabCounter.toString(36)}`;
  }

  function normalizeBrowserUrl(url, fallback = BROWSER_DEFAULT_URL) {
    const target = typeof url === "string" && url.trim() ? url.trim() : fallback;
    if (!target || target === "about:blank") return "about:blank";
    // Already a usable scheme (http/https/file/about/data/chrome…) — pass through.
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(target) || /^(about|data|chrome|blob):/i.test(target)) return target;
    // Local absolute paths → file:// URL (Windows drive paths and POSIX paths).
    if (/^[a-zA-Z]:[\\/]/.test(target)) return `file:///${target.replace(/\\/g, "/")}`;
    if (target.startsWith("/")) return `file://${target}`;
    // Otherwise treat as a bare web host and default to https.
    return `https://${target}`;
  }

  function normalizeBrowserDisplayScope(value) {
    if (value === null) return null;
    const projectId = typeof value?.scopeProjectId === "string" ? value.scopeProjectId.trim() : "";
    const scopeSessionId = typeof value?.scopeSessionId === "string" ? value.scopeSessionId.trim() : "";
    if (
      !BROWSER_AUTOMATION_ID_PATTERN.test(projectId) ||
      !BROWSER_AUTOMATION_ID_PATTERN.test(scopeSessionId)
    ) {
      throw new Error("Browser display scope is required.");
    }
    return Object.freeze({ projectId, scopeSessionId });
  }

  function sameBrowserDisplayScope(left, right) {
    return left === right || Boolean(
      left &&
      right &&
      left.projectId === right.projectId &&
      left.scopeSessionId === right.scopeSessionId,
    );
  }

  function browserDisplayState(scope, { create = false } = {}) {
    if (!scope) return null;
    let bySessionId = browserDisplayStateByProject.get(scope.projectId);
    if (!bySessionId && create) {
      bySessionId = new Map();
      browserDisplayStateByProject.set(scope.projectId, bySessionId);
    }
    let state = bySessionId?.get(scope.scopeSessionId) ?? null;
    if (!state && create) {
      state = { activeTabId: null, stateRevision: ++nextBrowserStateRevision };
      bySessionId.set(scope.scopeSessionId, state);
    }
    return state;
  }

  function browserTabIsPanelVisible(tab) {
    return Boolean(tab);
  }

  function browserTabsForDisplayScope(scope) {
    if (!scope) return [];
    return browserTabOrder
      .map((tabId) => browserTabs.get(tabId) ?? null)
      .filter((tab) => (
        tab &&
        !tab.view.webContents.isDestroyed() &&
        browserTabIsPanelVisible(tab) &&
        sameBrowserDisplayScope(tab.displayScope, scope)
      ));
  }

  function bumpBrowserDisplayState(scope, { selectFallback = false } = {}) {
    const state = browserDisplayState(scope, { create: true });
    if (!state) return null;
    state.stateRevision = ++nextBrowserStateRevision;
    const visibleTabIds = new Set(browserTabsForDisplayScope(scope).map((tab) => tab.tabId));
    if (state.activeTabId && !visibleTabIds.has(state.activeTabId)) {
      state.activeTabId = null;
    }
    if (selectFallback && !state.activeTabId) {
      state.activeTabId = visibleTabIds.values().next().value ?? null;
    }
    if (sameBrowserDisplayScope(scope, activeBrowserDisplayScope)) {
      activeBrowserTabId = state.activeTabId;
    }
    return state;
  }

  function selectBrowserTabForDisplayScope(scope, tabId) {
    const tab = browserTabs.get(tabId);
    if (!tab || !browserTabIsPanelVisible(tab) || !sameBrowserDisplayScope(tab.displayScope, scope)) {
      throw new Error(`Unknown browser tab: ${tabId}`);
    }
    const state = browserDisplayState(scope, { create: true });
    state.activeTabId = tabId;
    state.stateRevision = ++nextBrowserStateRevision;
    if (sameBrowserDisplayScope(scope, activeBrowserDisplayScope)) activeBrowserTabId = tabId;
    return tab;
  }

  async function openBrowserUrl(rawUrl, provider = "auto", rawDisplayScope = null) {
    const requestedProvider = String(provider || "auto").trim().toLowerCase();
    if (requestedProvider && requestedProvider !== "auto" && requestedProvider !== "builtin") {
      throw new Error(`Browser provider is not available yet: ${requestedProvider}`);
    }
    const url = normalizeHttpBrowserUrl(rawUrl);
    const displayScope = normalizeBrowserDisplayScope(rawDisplayScope);
    const tab = createBrowserTab("about:blank", { displayScope, select: true });
    try {
      await tab.view.webContents.loadURL(url);
      sendToRenderer("mobilework:browser:panel-opened", browserStatePayload(displayScope));
      return {
        provider: "builtin",
        tab_id: tab.tabId,
        url,
      };
    } catch (error) {
      closeBrowserTab(tab.tabId);
      throw error;
    }
  }

  function getBrowserTab(tabId = activeBrowserTabId) {
    return tabId ? browserTabs.get(tabId) ?? null : null;
  }

  function getActiveBrowserView() {
    return getBrowserTab()?.view ?? null;
  }

  function getActiveWebContents() {
    return getActiveBrowserView()?.webContents ?? null;
  }

  function getBrowserTabLabel(title, url) {
    if (title) {
      return title;
    }

    if (url && url !== "about:blank") {
      return url;
    }

    return "New tab";
  }

  function browserTabToPanelTab(tabId, tab) {
    const webContents = tab.view.webContents;
    const url = webContents.getURL();
    const title = webContents.getTitle();
    const isLoading = webContents.isLoading();

    return {
      id: tabId,
      type: "browser",
      label: getBrowserTabLabel(title, url),
      url,
      favicon: tab.favicon ?? null,
      status: isLoading ? "loading" : "ready",
      canGoBack: webContents.canGoBack(),
      canGoForward: webContents.canGoForward(),
    };
  }

  function listBrowserTabs(scope = activeBrowserDisplayScope) {
    return browserTabsForDisplayScope(scope).map((tab) => browserTabToPanelTab(tab.tabId, tab));
  }

  function browserStatePayload(scope = activeBrowserDisplayScope) {
    if (!scope) {
      return {
        activeTabId: null,
        activationRevision: browserActivationRevision,
        scopeProjectId: null,
        scopeSessionId: null,
        stateRevision: 0,
        tabs: [],
      };
    }
    const state = browserDisplayState(scope, { create: true });
    const tabs = listBrowserTabs(scope);
    const activeTabId = state.activeTabId && tabs.some((tab) => tab.id === state.activeTabId)
      ? state.activeTabId
      : null;
    return {
      activeTabId,
      activationRevision: browserActivationRevision,
      scopeProjectId: scope.projectId,
      scopeSessionId: scope.scopeSessionId,
      stateRevision: state.stateRevision,
      tabs,
    };
  }

  function sendBrowserStateForTab(tab) {
    if (!tab?.displayScope || !browserTabIsPanelVisible(tab)) return;
    bumpBrowserDisplayState(tab.displayScope);
    if (sameBrowserDisplayScope(tab.displayScope, activeBrowserDisplayScope)) sendBrowserState();
  }

  function normalizeMenuOverlayBounds(bounds) {
    const width = Math.max(1, Math.round(Number(bounds?.width) || MENU_OVERLAY_WIDTH));
    const height = Math.max(1, Math.round(Number(bounds?.height) || MENU_OVERLAY_HEIGHT));
    const x = Math.round(Number(bounds?.x) || 0);
    const y = Math.round(Number(bounds?.y) || 0);
    const [contentWidth, contentHeight] = getMainWindow()?.getContentSize?.() ?? [width, height];
    return {
      x: Math.min(Math.max(Number.isFinite(x) ? x : 0, 0), Math.max(contentWidth - width - 4, 0)),
      y: Math.min(Math.max(Number.isFinite(y) ? y : 0, 0), Math.max(contentHeight - height - 4, 0)),
      width,
      height,
    };
  }

  function normalizeMenuOverlayItems(items) {
    if (!Array.isArray(items)) return [];
    return items
      .slice(0, 20)
      .map((item, index) => {
        const id = String(item?.id ?? `item-${index}`).slice(0, 64);
        const label = String(item?.label ?? "").slice(0, 80);
        const iconName = item?.iconName;
        return {
          id,
          label,
          disabled: Boolean(item?.disabled),
          active: Boolean(item?.active),
          separatorBefore: Boolean(item?.separatorBefore),
          iconName: iconName === "copy" || iconName === "external" || iconName === "close"
            ? iconName
            : undefined,
          shortcut: typeof item?.shortcut === "string" ? item.shortcut.slice(0, 24) : undefined,
        };
      })
      .filter((item) => item.label.length > 0);
  }

  // 覆盖层文档 URL 与「信任的文档 URL」必须同源：两者都从 shellDocumentUrl 派生。
  // 曾在这里另拼 file:// 路径（loadFile），壳文档迁到 mobilework-shell:// 后
  // 加载地址与 MENU_OVERLAY_DOCUMENT_URL 不一致，被下面的 did-start-navigation
  // 越权判定关掉，菜单因此打不开。
  async function loadMenuOverlayRenderer(view) {
    await view.webContents.loadURL(MENU_OVERLAY_DOCUMENT_URL);
  }

  async function ensureMenuOverlayView() {
    if (menuOverlayView && !menuOverlayView.webContents.isDestroyed()) {
      return menuOverlayView;
    }

    const view = new WebContentsView({
      webPreferences: {
        // Electron only runs ESM preload scripts reliably with sandbox disabled.
        // Keep the bridge isolated and node-free for the React overlay document.
        backgroundThrottling: false,
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, "menu-overlay-preload.mjs"),
      },
    });
    view.setBackgroundColor?.("#00000000");
    view.setVisible?.(false);
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    view.webContents.on("will-navigate", (event, url) => {
      if (isSameDocumentUrl(url, MENU_OVERLAY_DOCUMENT_URL)) return;
      event.preventDefault();
      fileLog.log("main", "warn", [
        `[security] menu overlay navigation denied target=${sanitizedUrlForLog(url)}`,
      ]);
    });
    view.webContents.on("did-start-navigation", (_event, url, isInPlace, isMainFrame) => {
      if (!isMainFrame || isInPlace) return;
      resetMenuOverlayReady();
      if (isSameDocumentUrl(url, MENU_OVERLAY_DOCUMENT_URL)) return;
      fileLog.log("main", "error", [
        `[security] menu overlay navigation invariant failed target=${sanitizedUrlForLog(url)}`,
      ]);
      if (menuOverlayView === view) hideMenuOverlay();
      setImmediate(() => {
        if (!view.webContents.isDestroyed()) view.webContents.close();
      });
    });
    view.webContents.once("destroyed", () => {
      if (menuOverlayView !== view) return;
      // 视图在展示途中被关掉（导航越权、渲染进程崩溃）时必须结算在途请求，
      // 否则 shell 侧 waitMenuOverlay 永不返回，渲染层报 "reply was never sent"。
      const request = menuOverlayRequest;
      menuOverlayRequest = null;
      menuOverlayShowSerial += 1;
      if (typeof request?.settle === "function") {
        try {
          request.settle(null);
        } catch {
          // ignore settle errors from a closed caller
        }
      }
      menuOverlayView = null;
      resetMenuOverlayReady({ resolvePending: true });
    });

    menuOverlayView = view;
    resetMenuOverlayReady({ resolvePending: true });
    try {
      await loadMenuOverlayRenderer(view);
      return view;
    } catch (error) {
      // 加载失败不留坏 view：否则后续每次 show 都复用它、永远等不到 ready。
      console.warn("[menu-overlay] failed to load renderer", error);
      if (menuOverlayView === view) {
        menuOverlayView = null;
        menuOverlayRequest = null;
        resetMenuOverlayReady({ resolvePending: true });
      }
      if (!view.webContents.isDestroyed()) view.webContents.close();
      return null;
    }
  }

  function hideMenuOverlay(result = null) {
    const view = menuOverlayView;
    const request = menuOverlayRequest;
    menuOverlayShowSerial += 1;
    menuOverlayRequest = null;
    if (typeof request?.settle === "function") {
      try {
        request.settle(result);
      } catch {
        // ignore settle errors from a closed caller
      }
    }
    const mainWindow = getMainWindow();
    if (!view || !mainWindow) return;
    // 视图可能已随导航越权被关掉：此时再操作会抛 "Object has been destroyed"。
    if (view.webContents.isDestroyed()) return;
    try {
      view.setVisible?.(false);
      if (mainWindow.contentView.children.includes(view)) {
        mainWindow.contentView.removeChildView(view);
      }
    } catch {
      // already removed
    }
  }

  function bringMenuOverlayToTop(view) {
    const mainWindow = getMainWindow();
    if (!mainWindow) return;
    try {
      if (mainWindow.contentView.children.includes(view)) {
        mainWindow.contentView.removeChildView(view);
      }
    } catch {
      // already removed
    }
    mainWindow.contentView.addChildView(view);
  }

  /**
   * Present the top-layer menu overlay above any WebContentsView (browser included).
   * Optional `request.settle(result)` resolves shell invoke callers.
   */
  async function presentMenuOverlay(request) {
    if (!getMainWindow() || !request) return;
    const settle = (result) => {
      if (typeof request.settle !== "function") return;
      try {
        request.settle(result);
      } catch {
        // ignore settle errors from a closed caller
      }
    };
    const showSerial = menuOverlayShowSerial + 1;
    menuOverlayShowSerial = showSerial;
    const view = await ensureMenuOverlayView();
    if (!view || showSerial !== menuOverlayShowSerial || menuOverlayView !== view) {
      settle(null);
      return;
    }
    menuOverlayRequest = request;
    let ready = false;
    try {
      view.setBounds(request.bounds);
      view.setVisible?.(true);
      bringMenuOverlayToTop(view);
      ready = await waitForMenuOverlayReady(view);
    } catch (error) {
      console.warn("[menu-overlay] failed to present", error);
      settle(null);
      return;
    }
    if (
      showSerial !== menuOverlayShowSerial ||
      menuOverlayRequest !== request ||
      menuOverlayView !== view ||
      view.webContents.isDestroyed()
    ) {
      settle(null);
      return;
    }
    if (!ready) {
      console.warn("[menu-overlay] renderer did not signal readiness before show");
    }
    try {
      view.webContents.send("mobilework:menu-overlay:show", {
        id: request.id,
        source: request.source,
        variant: request.variant ?? "default",
        theme: request.theme === "dark" || request.theme === "light" ? request.theme : undefined,
        items: request.items,
      });
      view.webContents.focus();
    } catch (error) {
      console.warn("[menu-overlay] failed to send show request", error);
      hideMenuOverlay(null);
    }
  }

  /**
   * Shell-driven overlay menu (e.g. workbench mode switcher). Returns chosen item id or null.
   */
  function showShellMenuOverlay(payload) {
    hideMenuOverlay(null);
    const items = normalizeMenuOverlayItems(payload?.items);
    if (!getMainWindow() || items.length === 0) return Promise.resolve(null);
    const source = typeof payload?.source === "string" && payload.source.trim()
      ? payload.source.trim().slice(0, 32)
      : "shell";
    const variant = payload?.variant === "workbench" ? "workbench" : "default";
    const theme = payload?.theme === "dark" || payload?.theme === "light" ? payload.theme : undefined;
    const bounds = normalizeMenuOverlayBounds(payload?.bounds);
    return new Promise((resolve) => {
      void presentMenuOverlay({
        id: `shell-menu:${Date.now()}`,
        source,
        variant,
        theme,
        items,
        bounds,
        settle: resolve,
      });
    });
  }

  function handleMenuOverlayChoice(payload) {
    if (!payload || payload.requestId !== menuOverlayRequest?.id) return;
    hideMenuOverlay(String(payload.itemId ?? "") || null);
  }

  function createBrowserTab(
    url = "about:blank",
    { displayScope = activeBrowserDisplayScope, select = true } = {},
  ) {
    const tabId = createBrowserTabId();
    const browserSession = getEmbeddedBrowserSession();
    const view = new WebContentsView({
      webPreferences: {
        backgroundThrottling: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, "browser-content-preload.cjs"),
        session: browserSession,
      },
    });
    const tab = {
      displayScope,
      favicon: null,
      tabId,
      view,
    };
    browserTabs.set(tabId, tab);
    browserTabOrder.push(tabId);
    // Load about:blank immediately to preempt persistent-session restore.
    // Cookies live on the session object, not the document — they survive this.
    view.webContents.loadURL("about:blank");
    view.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
      if (isHttpUrl(targetUrl)) {
        createBrowserTab(targetUrl, { displayScope: tab.displayScope, select: true });
      } else if (shouldOpenBrowserTabTargetExternally(targetUrl)) {
        void shell.openExternal(targetUrl);
      }
      return { action: "deny" };
    });
    view.webContents.on("did-start-navigation", (_event, targetUrl, isInPlace, isMainFrame) => {
      if (
        isMainFrame &&
        !isInPlace &&
        targetUrl !== "about:blank" &&
        browserTabIsPanelVisible(tab) &&
        sameBrowserDisplayScope(tab.displayScope, activeBrowserDisplayScope)
      ) {
        sendToRenderer("mobilework:browser:panel-opened", browserStatePayload(tab.displayScope));
      }
    });
    view.webContents.on("did-navigate", () => sendBrowserStateForTab(tab));
    view.webContents.on("did-navigate-in-page", () => sendBrowserStateForTab(tab));
    view.webContents.on("page-title-updated", () => sendBrowserStateForTab(tab));
    view.webContents.on("page-favicon-updated", (_event, favicons) => {
      tab.favicon = Array.isArray(favicons) ? favicons[0] ?? null : null;
      sendBrowserStateForTab(tab);
    });
    view.webContents.on("did-start-loading", () => sendBrowserStateForTab(tab));
    view.webContents.on("did-stop-loading", () => sendBrowserStateForTab(tab));
    view.webContents.once("destroyed", () => {
      if (browserTabs.get(tabId) !== tab) return;
      browserTabs.delete(tabId);
      browserTabOrder = browserTabOrder.filter((id) => id !== tabId);
      if (tab.displayScope && browserTabIsPanelVisible(tab)) {
        bumpBrowserDisplayState(tab.displayScope);
        if (sameBrowserDisplayScope(tab.displayScope, activeBrowserDisplayScope)) sendBrowserState();
      }
    });
    if (browserTabIsPanelVisible(tab) && tab.displayScope) {
      if (select) {
        selectBrowserTabForDisplayScope(tab.displayScope, tabId);
        if (sameBrowserDisplayScope(tab.displayScope, activeBrowserDisplayScope)) {
          activeBrowserTabId = tabId;
          attachActiveBrowserView();
        }
      } else {
        bumpBrowserDisplayState(tab.displayScope);
      }
      if (sameBrowserDisplayScope(tab.displayScope, activeBrowserDisplayScope)) sendBrowserState();
    }
    const finalUrl = normalizeBrowserUrl(url, "about:blank");
    if (finalUrl !== "about:blank") {
      view.webContents.loadURL(finalUrl);
    }
    return tab;
  }

  function detachBrowserView(view) {
    const mainWindow = getMainWindow();
    if (!mainWindow || !view) return;
    try {
      if (mainWindow.contentView.children.includes(view)) {
        mainWindow.contentView.removeChildView(view);
      }
    } catch {
      // already removed
    }
  }

  function attachActiveBrowserView() {
    const mainWindow = getMainWindow();
    if (!mainWindow || !browserViewVisible) return;
    const view = getActiveBrowserView();
    if (!view) return;
    for (const tab of browserTabs.values()) {
      if (tab.view !== view) detachBrowserView(tab.view);
    }
    if (!mainWindow.contentView.children.includes(view)) {
      mainWindow.contentView.addChildView(view);
    }
    if (lastBrowserBounds && lastBrowserBounds.width > 0 && lastBrowserBounds.height > 0) {
      view.setBounds(lastBrowserBounds);
    }
  }

  function selectBrowserTab(tabId) {
    if (!activeBrowserDisplayScope) throw new Error(`Unknown browser tab: ${tabId}`);
    const tab = selectBrowserTabForDisplayScope(activeBrowserDisplayScope, tabId);
    hideMenuOverlay();
    const previousView = getActiveBrowserView();
    activeBrowserTabId = tabId;
    if (previousView && previousView !== getActiveBrowserView()) {
      detachBrowserView(previousView);
    }
    attachActiveBrowserView();
    sendBrowserState();
    return tab;
  }

  function closeBrowserTab(tabId = activeBrowserTabId) {
    const tab = getBrowserTab(tabId);
    if (!tab) return null;
    const displayScope = tab.displayScope;
    const wasPanelVisible = browserTabIsPanelVisible(tab);
    const scopeTabs = displayScope ? browserTabsForDisplayScope(displayScope) : [];
    const closingIndex = scopeTabs.findIndex((candidate) => candidate.tabId === tabId);
    const scopeState = displayScope ? browserDisplayState(displayScope, { create: true }) : null;
    const wasActiveInScope = scopeState?.activeTabId === tabId;
    detachBrowserView(tab.view);
    browserTabs.delete(tabId);
    browserTabOrder = browserTabOrder.filter((id) => id !== tabId);
    if (scopeState && wasPanelVisible) {
      const remainingTabs = browserTabsForDisplayScope(displayScope);
      if (wasActiveInScope) {
        scopeState.activeTabId =
          remainingTabs[Math.min(closingIndex, remainingTabs.length - 1)]?.tabId ??
          remainingTabs[closingIndex - 1]?.tabId ??
          null;
      }
      scopeState.stateRevision = ++nextBrowserStateRevision;
    }
    if (sameBrowserDisplayScope(displayScope, activeBrowserDisplayScope)) {
      activeBrowserTabId = scopeState?.activeTabId ?? null;
      if (activeBrowserTabId) {
        attachActiveBrowserView();
      } else if (wasPanelVisible) {
        hideBrowserView();
        sendToRenderer("mobilework:browser:panel-closed", browserStatePayload());
      }
    }
    try { tab.view.webContents.close(); } catch { /* already destroyed */ }
    if (sameBrowserDisplayScope(displayScope, activeBrowserDisplayScope)) sendBrowserState();
    return tabId;
  }

  function closeAllBrowserTabs() {
    const closedTabIds = browserTabsForDisplayScope(activeBrowserDisplayScope).map((tab) => tab.tabId);
    if (closedTabIds.length === 0) return [];
    hideMenuOverlay();
    for (const tabId of closedTabIds) closeBrowserTab(tabId);
    return closedTabIds;
  }

  function reorderBrowserTabs(tabIds) {
    const nextOrder = Array.isArray(tabIds) ? tabIds.map(String) : [];
    const currentScopeOrder = browserTabsForDisplayScope(activeBrowserDisplayScope).map((tab) => tab.tabId);
    if (nextOrder.length !== currentScopeOrder.length) {
      throw new Error("Tab order must include every open tab.");
    }
    if (new Set(nextOrder).size !== nextOrder.length) {
      throw new Error("Tab order must not contain duplicate tabs.");
    }
    const current = new Set(currentScopeOrder);
    if (nextOrder.some((tabId) => !current.has(tabId))) {
      throw new Error("Tab order contains an unknown tab.");
    }
    let nextIndex = 0;
    browserTabOrder = browserTabOrder.map((tabId) => (
      current.has(tabId) ? nextOrder[nextIndex++] : tabId
    ));
    if (activeBrowserDisplayScope) bumpBrowserDisplayState(activeBrowserDisplayScope);
    sendBrowserState();
    return listBrowserTabs();
  }

  function sendBrowserState() {
    sendToRenderer("mobilework:browser:state", browserStatePayload());
  }

  function revealBrowserPanel(scope = activeBrowserDisplayScope) {
    sendToRenderer("mobilework:browser:panel-opened", browserStatePayload(scope));
  }

  function activateBrowserScope(rawScope) {
    const scope = normalizeBrowserDisplayScope(rawScope);
    browserActivationRevision += 1;
    hideMenuOverlay();
    const previousView = getActiveBrowserView();
    activeBrowserDisplayScope = scope;
    if (scope) lastActiveBrowserDisplayScope = scope;
    const state = browserDisplayState(scope, { create: Boolean(scope) });
    if (scope && state) {
      const visibleTabIds = new Set(browserTabsForDisplayScope(scope).map((tab) => tab.tabId));
      if (
        (state.activeTabId && !visibleTabIds.has(state.activeTabId)) ||
        (!state.activeTabId && visibleTabIds.size > 0)
      ) {
        bumpBrowserDisplayState(scope, { selectFallback: true });
      }
    }
    activeBrowserTabId = state?.activeTabId ?? null;
    if (previousView && previousView !== getActiveBrowserView()) detachBrowserView(previousView);
    for (const tab of browserTabs.values()) {
      if (tab.tabId !== activeBrowserTabId) detachBrowserView(tab.view);
    }
    attachActiveBrowserView();
    return browserStatePayload(scope);
  }

  /**
   * Attach the browser view to the main window.
   * @param {object} bounds — { x, y, width, height }
   * @param {object} [opts]
   * @param {boolean} [opts.preloadDefault=false] - load default URL if the view has no URL
   * @param {boolean} [opts.ensureTab=false] - create a blank tab if needed
   */
  function attachBrowserView(bounds, { preloadDefault = false, ensureTab = false } = {}) {
    if (!getMainWindow()) return;
    lastBrowserBounds = bounds;
    browserViewVisible = true;
    if (ensureTab && !activeBrowserTabId) createBrowserTab("about:blank");
    const view = getActiveBrowserView();
    attachActiveBrowserView();
    if (bounds.width > 0 && bounds.height > 0) {
      view?.setBounds(bounds);
    }
    const url = view?.webContents.getURL();
    if (preloadDefault && (!url || url === "about:blank")) {
      view?.webContents.loadURL(BROWSER_DEFAULT_URL);
    }
    sendBrowserState();
  }

  function hideBrowserView() {
    hideMenuOverlay();
    browserViewVisible = false;
    if (!getMainWindow()) return;
    for (const tab of browserTabs.values()) {
      detachBrowserView(tab.view);
    }
  }

  function destroyBrowserView() {
    hideBrowserView();
    const overlayView = menuOverlayView;
    menuOverlayView = null;
    menuOverlayRequest = null;
    try { overlayView?.webContents.close(); } catch { /* already destroyed */ }
    const tabs = [...browserTabs.values()];
    browserTabs.clear();
    browserTabOrder = [];
    activeBrowserTabId = null;
    activeBrowserDisplayScope = null;
    lastActiveBrowserDisplayScope = null;
    browserDisplayStateByProject.clear();
    for (const tab of tabs) {
      try { tab.view.webContents.close(); } catch { /* already destroyed */ }
    }
    lastBrowserBounds = null;
    sendBrowserState();
  }

  // 注册全部内嵌浏览器 / 菜单浮层 IPC(channel 名与注册顺序保持原样)。
  function registerIpc({
    ipcMain,
    shellIpcMain,
    menuOverlayIpcMain,
    authorizeIpcSender,
    logDeniedIpc,
  }) {
    shellIpcMain.handle("mobilework:browser:show", (_event, bounds) => attachBrowserView(bounds));
    shellIpcMain.handle("mobilework:browser:hide", () => hideBrowserView());
    shellIpcMain.handle("mobilework:browser:openUrl", (_event, url, provider, displayScope) => (
      openBrowserUrl(url, provider, displayScope)
    ));
    shellIpcMain.handle("mobilework:browser:navigate", (_event, url) => {
      const view = getActiveBrowserView() ?? createBrowserTab("about:blank", { select: true }).view;
      view.webContents.loadURL(normalizeBrowserUrl(url));
    });
    shellIpcMain.handle("mobilework:browser:back", () => {
      const webContents = getActiveWebContents();
      if (webContents?.canGoBack()) webContents.goBack();
    });
    shellIpcMain.handle("mobilework:browser:forward", () => {
      const webContents = getActiveWebContents();
      if (webContents?.canGoForward()) webContents.goForward();
    });
    shellIpcMain.handle("mobilework:browser:reload", () => getActiveWebContents()?.reload());
    shellIpcMain.handle("mobilework:browser:bounds", (_event, bounds) => {
      lastBrowserBounds = bounds;
      const view = getActiveBrowserView();
      if (view && browserViewVisible && bounds.width > 0 && bounds.height > 0) {
        view.setBounds(bounds);
      }
    });
    shellIpcMain.handle("mobilework:browser:state", () => browserStatePayload());
    shellIpcMain.handle("mobilework:browser:stateForScope", (_event, scope) => (
      browserStatePayload(normalizeBrowserDisplayScope(scope))
    ));
    shellIpcMain.handle("mobilework:browser:activateScope", (_event, scope) => activateBrowserScope(scope));
    shellIpcMain.handle("mobilework:browser:createTab", (_event, url) => {
      const target = typeof url === "string" && url.trim() ? url : BROWSER_DEFAULT_URL;
      const tab = createBrowserTab(target, { select: true });
      return { tabId: tab.tabId };
    });
    shellIpcMain.handle("mobilework:browser:closeTab", (_event, tabId) => closeBrowserTab(tabId == null ? undefined : String(tabId)));
    shellIpcMain.handle("mobilework:browser:closeAllTabs", () => closeAllBrowserTabs());
    shellIpcMain.handle("mobilework:browser:selectTab", (_event, tabId) => selectBrowserTab(String(tabId ?? "")).tabId);
    shellIpcMain.handle("mobilework:browser:reorderTabs", (_event, tabIds) => reorderBrowserTabs(tabIds));
    shellIpcMain.handle("mobilework:browser:listTabs", () => listBrowserTabs());
    shellIpcMain.handle("mobilework:browser:destroy", () => destroyBrowserView());
    shellIpcMain.handle("mobilework:menu-overlay:show", (_event, payload) => showShellMenuOverlay(payload));
    menuOverlayIpcMain.on("mobilework:menu-overlay:ready", (event) => {
      if (event.sender !== menuOverlayView?.webContents) return;
      markMenuOverlayReady(menuOverlayView);
    });
    menuOverlayIpcMain.on("mobilework:menu-overlay:choose", (event, payload) => {
      if (event.sender !== menuOverlayView?.webContents) return;
      handleMenuOverlayChoice(payload);
    });
    menuOverlayIpcMain.on("mobilework:menu-overlay:close", (event, payload) => {
      if (event.sender !== menuOverlayView?.webContents) return;
      if (payload?.requestId && payload.requestId !== menuOverlayRequest?.id) return;
      hideMenuOverlay();
    });
    ipcMain.on("mobilework:menu-overlay:dismiss", (event) => {
      const authorized = authorizeIpcSender(event, IPC_SENDER_ROLES.SHELL_MAIN) ||
        authorizeIpcSender(event, IPC_SENDER_ROLES.BROWSER_TAB);
      if (!authorized) {
        logDeniedIpc({
          channel: "mobilework:menu-overlay:dismiss",
          role: "shell-main|browser-tab",
          method: "on",
          senderId: Number.isInteger(event?.sender?.id) ? event.sender.id : null,
        });
        return;
      }
      hideMenuOverlay();
    });
  }

  return {
    // 供 main.mjs 的 authorizeIpcSender 做 IPC sender 角色判定。
    listBrowserTabWebContents() {
      return [...browserTabs.values()]
        .map((tab) => tab.view.webContents)
        .filter((webContents) => !webContents.isDestroyed());
    },
    getMenuOverlayWebContents() {
      return menuOverlayView && !menuOverlayView.webContents.isDestroyed()
        ? [menuOverlayView.webContents]
        : [];
    },
    browserAutomationTargets: Object.freeze({
      list() {
        return browserTabOrder
          .map((tabId) => browserTabs.get(tabId))
          .filter((tab) => tab && !tab.view.webContents.isDestroyed())
          .map((tab) => ({ id: tab.tabId, active: tab.tabId === activeBrowserTabId }));
      },
      create(url) {
        const tab = createBrowserTab(url, {
          displayScope: activeBrowserDisplayScope ?? lastActiveBrowserDisplayScope,
          select: true,
        });
        return { id: tab.tabId };
      },
      activate(tabId) {
        const tab = browserTabs.get(tabId);
        if (!tab || tab.view.webContents.isDestroyed()) return false;
        if (tab.displayScope && !sameBrowserDisplayScope(tab.displayScope, activeBrowserDisplayScope)) {
          activateBrowserScope({
            scopeProjectId: tab.displayScope.projectId,
            scopeSessionId: tab.displayScope.scopeSessionId,
          });
        }
        if (tab.displayScope) {
          selectBrowserTab(tabId);
        } else {
          const previousView = getActiveBrowserView();
          activeBrowserDisplayScope = null;
          activeBrowserTabId = tabId;
          if (previousView && previousView !== tab.view) detachBrowserView(previousView);
          attachActiveBrowserView();
          sendBrowserState();
        }
        revealBrowserPanel(tab.displayScope);
        return true;
      },
      close(tabId) {
        return closeBrowserTab(tabId) !== null;
      },
      resolveWebContents(tabId) {
        const webContents = browserTabs.get(tabId)?.view.webContents ?? null;
        return webContents && !webContents.isDestroyed() ? webContents : null;
      },
    }),
    closeAutomationBrowserTabs() {
      const tabIds = [...browserTabs.keys()];
      for (const tabId of tabIds) closeBrowserTab(tabId);
      return tabIds.length;
    },
    menuOverlayDocumentUrl: MENU_OVERLAY_DOCUMENT_URL,
    // 供 main.mjs 的 routeBlockedMainWindowNavigation 把被拦截的 shell 导航路由成浏览器 tab。
    createBrowserTab,
    // 供壳整页恢复前隐藏原生视图：重载只重建渲染层，不重建主进程里的 WebContentsView。
    hideBrowserView,
    // 供 mainWindow 的 closed 钩子调用。
    destroyBrowserView,
    registerIpc,
  };
}
